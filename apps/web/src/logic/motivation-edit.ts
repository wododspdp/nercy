/**
 * Б-205 / Б-180 (23.11.2026): правка отделов, дохода ролей и людей из конструктора — чистые функции над сетью.
 * Не физика (как `setStationDepartment`): в движок и в хэш сценария не идёт; формат — тот же, что читает файл модели
 * (`departments[].income/requires/drawnFrom`, `resources[].department/income`) и считает `logic/motivation.ts`.
 * Пустое поле = поле убрано (а не 0): «не задано» и «ноль» в мотивации различаются (L040: оклад не задан — 0).
 */
import type { SandboxNet, DepartmentDef, RoleIncome, RolePiece, RoleRequires } from './sandbox.js';

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Доход без пустых полей. Пустой объект остаётся (доход «включён», оклад не задан — L040 скажет «считается 0»);
 * убрать доход — только явным undefined (кнопка ✕).
 */
export function cleanIncome(inc: RoleIncome | undefined): RoleIncome | undefined {
  if (inc === undefined) return undefined;
  const out: RoleIncome = {};
  if (isNum(inc.base)) out.base = inc.base;
  if (isNum(inc.roleBonusPct)) out.roleBonusPct = inc.roleBonusPct;
  const piece = (inc.piece ?? []).map(cleanPiece);
  if (piece.length > 0) out.piece = piece;
  return out;
}

function cleanPiece(p: RolePiece): RolePiece {
  const out: RolePiece = { step: p.step };
  if (isNum(p.perItem)) out.perItem = p.perItem;
  if (isNum(p.pctOfValue)) out.pctOfValue = p.pctOfValue;
  if (isNum(p.value)) out.value = p.value;
  if (isNum(p.share)) out.share = p.share;
  return out;
}

/** Требования роли без пустых полей; пустые — undefined. */
export function cleanRequires(r: RoleRequires | undefined): RoleRequires | undefined {
  if (r === undefined) return undefined;
  const out: RoleRequires = {};
  if (isNum(r.presence)) out.presence = r.presence;
  if ((r.offSteps ?? []).length > 0) out.offSteps = [...r.offSteps!];
  return Object.keys(out).length === 0 ? undefined : out;
}

/** Новый отдел с названием; id — `dep-N` (как у поля «Отдел» шага). */
export function addDepartment(net: SandboxNet, title: string): SandboxNet {
  const defs = net.departments ?? [];
  let k = defs.length + 1;
  while (defs.some((d) => d.id === `dep-${k}`)) k++;
  const t = title.trim();
  return { ...net, departments: [...defs, { id: `dep-${k}`, ...(t !== '' ? { title: t } : {}) }] };
}

/** Правка отдела: название, доход, требования, роль-источник. `undefined` в патче — поле убрать. */
export function updateDepartment(net: SandboxNet, id: string, patch: Partial<Pick<DepartmentDef, 'title' | 'income' | 'requires' | 'drawnFrom'>>): SandboxNet {
  const defs = net.departments ?? [];
  if (!defs.some((d) => d.id === id)) throw new Error(`отдела «${id}» нет в модели`);
  if (patch.drawnFrom !== undefined && patch.drawnFrom === id) throw new Error('роль-источник — не сама роль');
  if (patch.drawnFrom !== undefined && !defs.some((d) => d.id === patch.drawnFrom)) throw new Error(`отдела «${patch.drawnFrom}» нет в модели`);
  const departments = defs.map((d) => {
    if (d.id !== id) return d;
    const next: DepartmentDef & Record<string, unknown> = { ...d };
    // без trim: поле правится по букве — пробел между словами не должен съедаться
    if ('title' in patch) { const t = patch.title ?? ''; if (t.trim() === '') delete next.title; else next.title = t; }
    if ('income' in patch) { const v = cleanIncome(patch.income); if (v === undefined) delete next.income; else next.income = v; }
    if ('requires' in patch) { const v = cleanRequires(patch.requires); if (v === undefined) delete next.requires; else next.requires = v; }
    if ('drawnFrom' in patch) { if (patch.drawnFrom === undefined) delete next.drawnFrom; else next.drawnFrom = patch.drawnFrom; }
    return next;
  });
  return { ...net, departments };
}

/** Убрать отдел — и ссылки на него у шагов, людей, дорог и ролей (иначе осталась бы висячая ссылка). */
export function removeDepartment(net: SandboxNet, id: string): SandboxNet {
  const strip = <T extends { department?: string }>(x: T): T => {
    if (x.department !== id) return x;
    const { department: _d, ...rest } = x;
    return rest as T;
  };
  const departments = (net.departments ?? []).filter((d) => d.id !== id).map((d) => {
    if (d.drawnFrom !== id) return d;
    const { drawnFrom: _f, ...rest } = d;
    return rest;
  });
  const { departments: _old, ...base } = net;
  return {
    ...base,
    stations: net.stations.map(strip),
    ...(net.resources !== undefined ? { resources: net.resources.map(strip) } : {}),
    ...(net.transits !== undefined ? { transits: net.transits.map(strip) } : {}),
    ...(departments.length > 0 ? { departments } : {}),
  };
}

/** Б-180: домашний отдел человека (id отдела; undefined — не указан). */
export function setPersonDepartment(net: SandboxNet, personId: string, depId: string | undefined): SandboxNet {
  if (!(net.resources ?? []).some((r) => r.id === personId)) throw new Error(`человека «${personId}» нет в модели`);
  if (depId !== undefined && !(net.departments ?? []).some((d) => d.id === depId)) throw new Error(`отдела «${depId}» нет в модели`);
  const resources = net.resources!.map((r) => {
    if (r.id !== personId) return r;
    const { department: _d, ...rest } = r;
    return depId === undefined ? rest : { ...rest, department: depId };
  });
  return { ...net, resources };
}

/** Б-205: свой доход человека (перекрывает доход роли целиком); undefined или пустой — убрать. */
export function setPersonIncome(net: SandboxNet, personId: string, income: RoleIncome | undefined): SandboxNet {
  if (!(net.resources ?? []).some((r) => r.id === personId)) throw new Error(`человека «${personId}» нет в модели`);
  const v = cleanIncome(income);
  const resources = net.resources!.map((r) => {
    if (r.id !== personId) return r;
    const { income: _i, ...rest } = r;
    return v === undefined ? rest : { ...rest, income: v };
  });
  return { ...net, resources };
}
