/**
 * У4 — СЦЕНЫ ПО ШАБЛОНУ (план universal-tools, механизм 10). private reference case: 12 файлов сцен
 * (3 города × 2 сезона × как есть/как надо) собирались своим скриптом. Здесь — одна сеть-
 * шаблон и оси; каждая сцена — сочетание значений осей, значение оси — правки чисел.
 *
 *   { "kind": "ops-scenes", "version": 1,
 *     "axes": [
 *       { "name": "сезон", "values": { "пик": [], "межсезонье": [{ "scale": "source.lambda", "by": 0.33 }] } },
 *       { "name": "вариант", "values": { "как есть": [], "как надо": [{ "set": "SENIOR.serviceMean", "value": 0.1 }] } } ] }
 *
 * Правки — те же пути, что метки У2 (`S1.serviceMean`, `source.lambda`…); λ при профиле
 * масштабируется вместе с профилем (`withParam`). Порядок сцен — декартово произведение
 * в порядке осей и значений (детерминирован).
 * ⚠ Порядок значений оси — порядок ключей JSON-объекта: ключи-целые («2», «10») JavaScript
 * ставит первыми по возрастанию. Нужен свой порядок — давайте значениям нечисловые имена.
 */

/** Потолок числа сцен (ревью У4: 100×100×100 = 10⁶ прогонов подряд). */
export const MAX_SCENES = 500;
import type { SandboxNet } from './sandbox.js';
import { paramValue, withParam } from './param-marks.js';

export type SceneOp = { set: string; value: number } | { scale: string; by: number };
export interface SceneAxis { name: string; values: Array<{ name: string; ops: SceneOp[] }> }
export interface SceneSet { axes: SceneAxis[] }
export interface Scene { name: string; coords: Record<string, string>; net: SandboxNet }

/** Разбор набора; ошибка — громко, с местом (набор сцен — вход пакетного прогона, тихий пропуск недопустим). */
export function parseSceneSet(text: string): SceneSet {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('набор сцен: это не JSON'); }
  const o = raw as Record<string, unknown>;
  if (o === null || typeof o !== 'object' || o['kind'] !== 'ops-scenes') throw new Error('набор сцен: ожидался { "kind": "ops-scenes", "axes": [...] }');
  if (!Array.isArray(o['axes']) || o['axes'].length === 0) throw new Error('набор сцен: нужна хотя бы одна ось в "axes"');
  const axes: SceneAxis[] = (o['axes'] as unknown[]).map((a, i) => {
    const ax = a as Record<string, unknown>;
    if (typeof ax?.['name'] !== 'string' || ax['name'] === '') throw new Error(`ось ${i + 1}: нет имени`);
    const vals = ax['values'];
    if (vals === null || typeof vals !== 'object' || Array.isArray(vals) || Object.keys(vals).length === 0) throw new Error(`ось «${ax['name']}»: нужны значения { "имя": [правки] }`);
    return {
      name: ax['name'],
      values: Object.entries(vals as Record<string, unknown>).map(([vn, ops]) => {
        if (!Array.isArray(ops)) throw new Error(`ось «${ax['name']}», значение «${vn}»: правки — массивом`);
        return { name: vn, ops: ops.map((op, k) => parseOp(op, `«${ax['name']}=${vn}», правка ${k + 1}`)) };
      }),
    };
  });
  const names = axes.map((a) => a.name);
  if (new Set(names).size !== names.length) throw new Error('набор сцен: имена осей повторяются');
  return { axes };
}

function parseOp(op: unknown, where: string): SceneOp {
  const o = op as Record<string, unknown>;
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (o !== null && typeof o === 'object' && typeof o['set'] === 'string' && num(o['value'])) return { set: o['set'], value: o['value'] };
  if (o !== null && typeof o === 'object' && typeof o['scale'] === 'string' && num(o['by']) && o['by'] > 0) return { scale: o['scale'], by: o['by'] };
  throw new Error(`${where}: ожидалось { "set": путь, "value": число } или { "scale": путь, "by": число > 0 }`);
}

/**
 * Б-24: пути чисел ЭТОЙ сети, которые можно поставить или умножить (было — одна и та же подсказка «S1.serviceMean…»
 * для любой сети). Только существующие числа (`paramValue` определён); порядок — шаги, источник, люди.
 */
export function netPaths(net: SandboxNet): string[] {
  const out: string[] = [];
  for (const s of net.stations) {
    out.push(`${s.id}.serviceMean`, `${s.id}.serviceCv`, `${s.id}.servers`);
    if (s.out.length > 1) for (const e of s.out) out.push(`${s.id}.to.${e.to}`);
  }
  out.push('source.lambda', 'source.cv');
  for (const r of net.resources ?? []) out.push(`person.${r.id}.rate`);
  // U2-П9 (Б-863): дороги, места ресурсов, терпение — тоже числа рычага (есть в сети — есть в подсказке)
  for (const t of net.transits ?? []) out.push(`${t.id}.meanTime`, `${t.id}.capacity`);
  for (const a of net.assets ?? []) out.push(`asset.${a.id}.capacity`);
  out.push('source.patienceMean');
  for (const s of net.stations) out.push(`${s.id}.patienceMean`);
  return [...new Set(out)].filter((p) => paramValue(net, p) !== undefined);
}

/** Строка «пути этой сети: …» для ошибки — не больше 12 путей. */
export function netPathsHint(net: SandboxNet): string {
  const ps = netPaths(net);
  return `пути этой сети: ${ps.slice(0, 12).join(', ')}${ps.length > 12 ? `, … (всего ${ps.length})` : ''}`;
}

/** Применить правки; путь, которого нет в сети, — ошибка (опечатка не должна молча дать «ту же» сцену). */
export function applyOps(net: SandboxNet, ops: readonly SceneOp[], where = ''): SandboxNet {
  let n = net;
  for (const op of ops) {
    // Б-24: `{set, to}` вместо `{set, value}` молча ставил undefined — теперь отказ с формой
    if (!('set' in op && typeof op.value === 'number' && Number.isFinite(op.value)) && !('scale' in op && typeof op.by === 'number' && op.by > 0)) {
      throw new Error(`${where}: правка ${JSON.stringify(op)} — ожидалось { "set": путь, "value": число } или { "scale": путь, "by": число > 0 }`);
    }
    const path = 'set' in op ? op.set : op.scale;
    const cur = paramValue(n, path);
    if (cur === undefined) throw new Error(`${where}: в сети нет «${path}» (${netPathsHint(n)})`);
    n = withParam(n, path, 'set' in op ? op.value : cur * op.by);
  }
  return n;
}

/** Все сцены: декартово произведение осей. Имя сцены — значения через « · ». */
export function expandScenes(template: SandboxNet, set: SceneSet): Scene[] {
  // потолок — ДО построения сочетаний (иначе 10⁶ объектов строились бы ради отказа)
  const total = set.axes.reduce((n, a) => n * a.values.length, 1);
  if (total > MAX_SCENES) throw new Error(`набор сцен: ${total} сочетаний — больше потолка ${MAX_SCENES}; уменьшите оси`);
  let acc: Array<{ coords: Record<string, string>; ops: Array<{ where: string; ops: SceneOp[] }> }> = [{ coords: {}, ops: [] }];
  for (const ax of set.axes) {
    acc = acc.flatMap((c) => ax.values.map((v) => ({
      coords: { ...c.coords, [ax.name]: v.name },
      ops: [...c.ops, { where: `${ax.name}=${v.name}`, ops: v.ops }],
    })));
  }
  // ревью У4: имена склеиваются через « · » — совпадение имён (значения с « · » внутри) — отказ, а не две строки с одним именем
  const names = acc.map((c) => set.axes.map((a) => c.coords[a.name]).join(' · '));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new Error(`набор сцен: имя сцены «${dup}» повторяется — уберите « · » из имён значений`);
  return acc.map((c) => ({
    name: set.axes.map((a) => c.coords[a.name]).join(' · '),
    coords: c.coords,
    net: c.ops.reduce((n, o) => applyOps(n, o.ops, o.where), template),
  }));
}
