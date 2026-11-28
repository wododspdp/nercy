/**
 * Editing departments, role income and people from the builder — pure functions over the network.
 * Not physics (like `setStationDepartment`): none of it goes to the engine or the scenario hash; the format is the one
 * the model file uses (`departments[].income/requires/drawnFrom`, `resources[].department/income`) and `logic/motivation.ts` computes from.
 * An empty field = the field is removed (not 0): "not set" and "zero" differ in motivation (L040: salary not set — counted as 0).
 */
import type { SandboxNet, DepartmentDef, RoleIncome, RolePiece, RoleRequires } from './sandbox.js';

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Income without empty fields. An empty object stays (income is "enabled", the salary is not set — L040 will say "counted as 0");
 * income is removed only by an explicit undefined (the ✕ button).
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

/** Role requirements without empty fields; empty — undefined. */
export function cleanRequires(r: RoleRequires | undefined): RoleRequires | undefined {
  if (r === undefined) return undefined;
  const out: RoleRequires = {};
  if (isNum(r.presence)) out.presence = r.presence;
  if ((r.offSteps ?? []).length > 0) out.offSteps = [...r.offSteps!];
  return Object.keys(out).length === 0 ? undefined : out;
}

/** A new department with a title; the id is `dep-N` (as in the step's "Department" field). */
export function addDepartment(net: SandboxNet, title: string): SandboxNet {
  const defs = net.departments ?? [];
  let k = defs.length + 1;
  while (defs.some((d) => d.id === `dep-${k}`)) k++;
  const t = title.trim();
  return { ...net, departments: [...defs, { id: `dep-${k}`, ...(t !== '' ? { title: t } : {}) }] };
}

/** Edits a department: title, income, requirements, source role. `undefined` in the patch removes the field. */
export function updateDepartment(net: SandboxNet, id: string, patch: Partial<Pick<DepartmentDef, 'title' | 'income' | 'requires' | 'drawnFrom'>>): SandboxNet {
  const defs = net.departments ?? [];
  if (!defs.some((d) => d.id === id)) throw new Error(`отдела «${id}» нет в модели`);
  if (patch.drawnFrom !== undefined && patch.drawnFrom === id) throw new Error('роль-источник — не сама роль');
  if (patch.drawnFrom !== undefined && !defs.some((d) => d.id === patch.drawnFrom)) throw new Error(`отдела «${patch.drawnFrom}» нет в модели`);
  const departments = defs.map((d) => {
    if (d.id !== id) return d;
    const next: DepartmentDef & Record<string, unknown> = { ...d };
    // no trim: the field is edited letter by letter — a space between words must not be swallowed
    if ('title' in patch) { const t = patch.title ?? ''; if (t.trim() === '') delete next.title; else next.title = t; }
    if ('income' in patch) { const v = cleanIncome(patch.income); if (v === undefined) delete next.income; else next.income = v; }
    if ('requires' in patch) { const v = cleanRequires(patch.requires); if (v === undefined) delete next.requires; else next.requires = v; }
    if ('drawnFrom' in patch) { if (patch.drawnFrom === undefined) delete next.drawnFrom; else next.drawnFrom = patch.drawnFrom; }
    return next;
  });
  return { ...net, departments };
}

/** Removes a department — and the references to it from steps, people, roads and roles (otherwise a dangling reference would remain). */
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

/** A person's home department (a department id; undefined — not specified). */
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

/** A person's own income (overrides the role income entirely); undefined or empty — remove. */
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
