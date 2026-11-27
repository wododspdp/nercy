/**
  * SCENES FROM A TEMPLATE. private reference case: 12 scene files
  * (3 cities × 2 seasons × as-is/to-be) were assembled by a custom script. Here — one template
  * network and axes; each scene is a combination of axis values, and an axis value is a list of number edits.
 *
 *   { "kind": "ops-scenes", "version": 1,
 *     "axes": [
  *       { "name": "season", "values": { "peak": [], "off-season": [{ "scale": "source.lambda", "by": 0.33 }] } },
  *       { "name": "variant", "values": { "as-is": [], "to-be": [{ "set": "SENIOR.serviceMean", "value": 0.1 }] } } ] }
 *
  * Edits use the same paths as parameter marks (`S1.serviceMean`, `source.lambda`…); with a profile, λ
  * is scaled together with the profile (`withParam`). Scene order is the Cartesian product
  * in the order of axes and values (deterministic).
  * ⚠ The order of axis values is the key order of the JSON object: JavaScript puts integer keys ("2", "10")
  * first, ascending. If you need your own order, give the values non-numeric names.
 */

/** Cap on the number of scenes (100×100×100 would be 10⁶ runs in a row). */
export const MAX_SCENES = 500;
import type { SandboxNet } from './sandbox.js';
import { paramValue, withParam } from './param-marks.js';

export type SceneOp = { set: string; value: number } | { scale: string; by: number };
export interface SceneAxis { name: string; values: Array<{ name: string; ops: SceneOp[] }> }
export interface SceneSet { axes: SceneAxis[] }
export interface Scene { name: string; coords: Record<string, string>; net: SandboxNet }

/** Parses a scene set; errors are loud and located (a scene set is the input of a batch run, silent skipping is unacceptable). */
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
  * Number paths of THIS network that can be set or scaled (so the hint is not the same "S1.serviceMean…"
  * for every network). Only existing numbers (`paramValue` is defined); order — steps, source, people.
 */
export function netPaths(net: SandboxNet): string[] {
  const out: string[] = [];
  for (const s of net.stations) {
    out.push(`${s.id}.serviceMean`, `${s.id}.serviceCv`, `${s.id}.servers`);
    if (s.out.length > 1) for (const e of s.out) out.push(`${s.id}.to.${e.to}`);
  }
  out.push('source.lambda', 'source.cv');
  for (const r of net.resources ?? []) out.push(`person.${r.id}.rate`);
    // routes, resource places, patience are lever numbers too (present in the network — present in the hint)
  for (const t of net.transits ?? []) out.push(`${t.id}.meanTime`, `${t.id}.capacity`);
  for (const a of net.assets ?? []) out.push(`asset.${a.id}.capacity`);
  out.push('source.patienceMean');
  for (const s of net.stations) out.push(`${s.id}.patienceMean`);
  return [...new Set(out)].filter((p) => paramValue(net, p) !== undefined);
}

/** The "paths of this network: …" line for an error — at most 12 paths. */
export function netPathsHint(net: SandboxNet): string {
  const ps = netPaths(net);
  return `пути этой сети: ${ps.slice(0, 12).join(', ')}${ps.length > 12 ? `, … (всего ${ps.length})` : ''}`;
}

/** Applies edits; a path missing from the network is an error (a typo must not silently yield "the same" scene). */
export function applyOps(net: SandboxNet, ops: readonly SceneOp[], where = ''): SandboxNet {
  let n = net;
  for (const op of ops) {
      // `{set, to}` instead of `{set, value}` used to silently set undefined — now rejected with the expected form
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

/** All scenes: Cartesian product of the axes. A scene name is the values joined with " · ". */
export function expandScenes(template: SandboxNet, set: SceneSet): Scene[] {
    // the cap is checked BEFORE building the combinations (otherwise 10⁶ objects would be built just to refuse)
  const total = set.axes.reduce((n, a) => n * a.values.length, 1);
  if (total > MAX_SCENES) throw new Error(`набор сцен: ${total} сочетаний — больше потолка ${MAX_SCENES}; уменьшите оси`);
  let acc: Array<{ coords: Record<string, string>; ops: Array<{ where: string; ops: SceneOp[] }> }> = [{ coords: {}, ops: [] }];
  for (const ax of set.axes) {
    acc = acc.flatMap((c) => ax.values.map((v) => ({
      coords: { ...c.coords, [ax.name]: v.name },
      ops: [...c.ops, { where: `${ax.name}=${v.name}`, ops: v.ops }],
    })));
  }
    // names are joined with " · " — a name collision (values containing " · ") is a refusal, not two rows with the same name
  const names = acc.map((c) => set.axes.map((a) => c.coords[a.name]).join(' · '));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new Error(`набор сцен: имя сцены «${dup}» повторяется — уберите « · » из имён значений`);
  return acc.map((c) => ({
    name: set.axes.map((a) => c.coords[a.name]).join(' · '),
    coords: c.coords,
    net: c.ops.reduce((n, o) => applyOps(n, o.ops, o.where), template),
  }));
}
