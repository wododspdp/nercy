/**
 * THE SYSTEM AND THE LIFE CYCLE OF LAYER VALUES.
 *
 * Pure functions for the store: which `systemId` the current network has, what to do with
 * the values of a deleted node, how layer values travel into the JSON export
 * and which keys to rewrite in Dexie.
 *
 * ⚠ What exactly a "system" is remains an open question.
 * Current convention: a draft → 'draft', a task's network → 'task:<id>',
 * a saved network → 'net:<name>'. Change it here, in one place.
 */
import { layerFieldSecret, looksLikeSecret, SECRET_GUARDED_NS } from '../secrets.js';
import type { SandboxNet } from '../sandbox.js';
import { layerKey, isSideId, VALUE_NAMESPACES, type LayerFields, type ValueNs, type LayerValues } from './types.js';
import { parseKeyFor, valuesForSystem } from './values.js';

export const DRAFT_SYSTEM = 'draft';
export const systemIdForTask = (taskId: string): string => `task:${taskId}`;
export const systemIdForNet = (name: string): string => `net:${name}`;


/** Layer snapshot for undo: the system and its values at that moment. */
export interface LayerSnapshot {
  systemId: string;
  values: LayerValues;
  /**
   * The snapshot was taken at the BOUNDARY of a new network (preset, scene, import, open, task):
   * the current values belong to another network, and undo restores the snapshot as is.
   * Without the flag, "current values win" carried a price of the new network over to the node
   * with the same name in the old one.
   */
  boundary: boolean;
}

/** Values of system `from` under the name `to` (other systems are not touched). */
export function rekeySystem(values: LayerValues, from: string, to: string): LayerValues {
  if (from === to) return values;
  return dropSystem(copySystem(dropSystem(values, to), from, to), from);
}

/**
 * Save and delete rename the system — in the undo snapshots too: otherwise undo after
 * a save saw a "foreign" system and threw away live edits.
 */
export function rekeySnapshots(snaps: readonly LayerSnapshot[], from: string, to: string): LayerSnapshot[] {
  return snaps.map((sn) => (sn.systemId === from ? { ...sn, systemId: to, values: rekeySystem(sn.values, from, to) } : sn));
}

/** System-level and period-level targets — every network has them. */
export const SYSTEM_TARGET = '@system';
export const PERIOD_TARGET = '@period';

/** Edge id "from>to" — does not depend on the order of edges in the list (stable edge ids). */
/**
 * ONLY "%" and ">" are escaped: an id like "ROAD1>PICKUP" stays as it was
 * (edge values saved before escaping was introduced remain compatible),
 * and ">" inside a node id does not break parsing.
 */
const escEnd = (s: string): string => s.replace(/%/g, '%25').replace(/>/g, '%3E');
const unescEnd = (s: string): string => s.replace(/%3E/gi, '>').replace(/%25/g, '%');

/**
 * For PARALLEL edges (several edges from one node to the same node — for example,
 * "urgent" and "regular" S1→S2) the pair of ends is ambiguous: the target is "from>to>key".
 * A single edge is still "from>to" (saved values remain compatible).
 * The price: an edge that became parallel (or stopped being parallel) changes its target —
 * its values are cut off (`keepNetTargets`) and can be brought back by undo; they never
 * move silently to another edge.
 */
export const edgeTargetId = (from: string, to: string, key?: string): string =>
  `${escEnd(from)}>${escEnd(to)}${key === undefined ? '' : `>${escEnd(key)}`}`;

/** The ends (and the key of a parallel edge) from a target id. */
export function parseEdgeTargetId(id: string): { from: string; to: string; key?: string } | null {
  const parts = id.split('>');
  if (parts.length !== 2 && parts.length !== 3) return null;
  return {
    from: unescEnd(parts[0]!),
    to: unescEnd(parts[1]!),
    ...(parts.length === 3 ? { key: unescEnd(parts[2]!) } : {}),
  };
}

/** Target label for the screen: an edge — "from → to" (+ the key of a parallel one), anything else — as is. */
export function targetLabel(id: string): string {
  const e = id.includes('>') ? parseEdgeTargetId(id) : null;
  return e === null ? id : `${e.from} → ${e.to}${e.key === undefined ? '' : ` (${e.key})`}`;
}

/** Edges of the network with their value targets; parallel ones differ by key. */
export function edgeTargetsOf(net: SandboxNet): Array<{ from: string; to: string; target: string }> {
  const out: Array<{ from: string; to: string; target: string }> = [];
  const holders: Array<{ id: string; out: Array<{ to: string; key?: string }> }> = [
    ...net.stations, ...(net.transits ?? []), ...(net.joins ?? []),
    ...(net.forks ?? []).map((f) => ({ id: f.id, out: f.branches.map((b) => ({ to: b })) })),
  ];
  for (const h of holders) {
    const n = new Map<string, number>();
    for (const e of h.out) n.set(e.to, (n.get(e.to) ?? 0) + 1);
    for (const e of h.out) {
      const parallel = (n.get(e.to) ?? 0) > 1;
      out.push({ from: h.id, to: e.to, target: edgeTargetId(h.id, e.to, parallel ? e.key : undefined) });
    }
  }
  return out;
}

/**
 * All targets that values may be attached to in this network: nodes
 * (stations, roads, forks, joins), edges, pool people, the system, the period.
 * Whatever is not here is "gone", and its values are cut off.
 */
export function nodeIds(net: SandboxNet): Set<string> {
  const ids = new Set<string>([SYSTEM_TARGET, PERIOD_TARGET]);
  for (const x of [...net.stations, ...(net.transits ?? []), ...(net.forks ?? []), ...(net.joins ?? [])]) ids.add(x.id);
  for (const e of edgeTargetsOf(net)) ids.add(e.target);
  for (const r of net.resources ?? []) ids.add(r.id);
  return ids;
}

/**
 * Values of the system — only for nodes that exist in the network. When a node is gone
 * (deletion, undo of an addition, dismantling of a parallel block) its values are cut off:
 * `freshId` hands the deleted id to a new station, and someone else's prices would stick to it
 * (id-stability.test.ts, block g). Only undo can bring them back — from a snapshot.
 * Nothing cut off → the same object (a subscriber sees "no changes").
 */
export function keepNetTargets(values: LayerValues, systemId: string, net: SandboxNet): LayerValues {
  const ids = nodeIds(net);
  let changed = false;
  const out: LayerValues = {};
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    // a side node is its own target (by design it is not in the network) and is never cut off
    if (p !== null && !ids.has(p.targetId) && !(p.layer === 'lenses' && isSideId(p.targetId))) { changed = true; continue; }
    out[k] = v;
  }
  return changed ? out : values;
}

/** Drop all values of the system (a new network in the draft, a deleted saved network). */
export function dropSystem(values: LayerValues, systemId: string): LayerValues {
  return Object.fromEntries(Object.entries(values).filter(([k]) => parseKeyFor(systemId, k) === null));
}

/** A copy of one system's values under another id (saving a draft under a name). */
export function copySystem(values: LayerValues, from: string, to: string): LayerValues {
  if (from === to) return values;
  const next: LayerValues = { ...values };
  for (const [k, v] of Object.entries(valuesForSystem(values, from))) {
    const p = parseKeyFor(from, k)!;
    next[layerKey(to, p.layer, p.targetId)] = { ...v };
  }
  return next;
}

/** Export: `{ layer: { target: fields } }` — without systemId; the system is set on load. */
export type LayersExport = Partial<Record<ValueNs, Record<string, LayerFields>>>;

export function exportLayers(values: LayerValues, systemId: string): LayersExport {
  const out: LayersExport = {};
  for (const [k, v] of Object.entries(valuesForSystem(values, systemId))) {
    const p = parseKeyFor(systemId, k)!;
    guardLayerSecrets(p.layer, v, 'экспорт остановлен');
    (out[p.layer] ??= {})[p.targetId] = { ...v };
  }
  return out;
}

/**
 * "Registry" and "Systems" hold no secrets (models go to git). Writing a field that looks like a secret is
 * refused (`prefix`); the message names the layer, the field and the kind of finding, WITHOUT the value. Data
 * written before this check existed stops the export.
 */
export function guardLayerSecrets(layer: string, fields: LayerFields, prefix: string): void {
  if (!(SECRET_GUARDED_NS as readonly string[]).includes(layer)) return;
  for (const [f, v] of Object.entries(fields)) {
    const hit = layerFieldSecret(f, v);
    if (hit === null) continue;
    // refused because of the field name itself — the name is always hidden, by the same detector
    const name = hit.path === '' && hit.what.startsWith('имя поля') ? '(имя скрыто)' : `«${f}»`;
    throw new Error(`${prefix} — слой «${layer}», запись ${name}${hit.path === '' ? '' : `, поле «${hit.path}»`}: ${hit.what}. Секреты не храним — уберите значение (защитный отказ, значение не показано)`);
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isPrim = (x: unknown): x is number | string | boolean =>
  typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x));

/**
 * Loading values from JSON. An allow-list as in `importSandbox`: an unknown layer
 * or a non-primitive in a field is an error with a reason, not a silent skip.
 */
/**
 * Namespace checks on import: a layer registers its own check — the import calls it on the result and
 * refuses the WHOLE import. A registry rather than a direct import: the layer's module itself depends on this file (a module cycle).
 */
export const NS_CHECKS: Partial<Record<ValueNs, (values: LayerValues, systemId: string) => void>> = {};
/**
 * Refusals are local rather than "all or nothing": namespace cleaning on import — broken records
 * are dropped, the rest is accepted; a protective refusal (a secret) is still an exception.
 */
export const NS_CLEAN: Partial<Record<ValueNs, (values: LayerValues, systemId: string) => { values: LayerValues; dropped: string[] }>> = {};
/**
 * Protective check (the detector is logic/secrets.ts, no registration needed): before ANYTHING is dropped,
 * the dropped part is checked — if it looks like a secret, the WHOLE import is refused and the value does not go into the message.
 */
function guardSecret(...parts: unknown[]): void {
  for (const p of parts) {
    const t = typeof p === 'string' ? p : JSON.stringify(p) ?? '';
    if (looksLikeSecret(t) !== null) throw new Error('импорт отклонён — в отбрасываемой части значение похоже на секрет (защитный отказ, значение не показано)');
  }
}

/** Layer import: an unreadable structure (not an object) is refused; a broken field/node/layer is dropped and named in `dropped`. */
export function importLayersReport(raw: unknown, systemId: string): { values: LayerValues; dropped: string[] } {
  if (raw === undefined) return { values: {}, dropped: [] };
  if (!isObj(raw)) throw new Error('слои: ожидался объект { слой: { узел: поля } }');
  let out: LayerValues = {};
  const dropped: string[] = [];
  for (const [layer, targets] of Object.entries(raw)) {
    if (!(VALUE_NAMESPACES as readonly string[]).includes(layer)) { guardSecret(layer, targets); dropped.push(`неизвестный слой «${layer}»`); continue; }
    if (!isObj(targets)) { guardSecret(targets); dropped.push(`слой «${layer}»: ожидался объект узлов`); continue; }
    for (const [target, fields] of Object.entries(targets)) {
      if (!isObj(fields)) { guardSecret(target, fields); dropped.push(`«${layer}/${target}»: ожидался объект полей`); continue; }
      const clean: LayerFields = {};
      for (const [f, v] of Object.entries(fields)) {
        if (!isPrim(v)) { guardSecret(target, f, v); dropped.push(`«${layer}/${target}.${f}»: значение не число/строка/да-нет`); continue; }
        clean[f] = v;
      }
      if (Object.keys(clean).length > 0) out[layerKey(systemId, layer as ValueNs, target)] = clean;
    }
  }
  for (const clean of Object.values(NS_CLEAN)) {
    if (clean === undefined) continue;
    const r = clean(out, systemId);
    out = r.values;
    dropped.push(...r.dropped);
  }
  for (const check of Object.values(NS_CHECKS)) check?.(out, systemId);
  // a secret in "Registry"/"Systems" — the WHOLE import is refused (protective, like the cyber layer)
  for (const [k, v] of Object.entries(out)) {
    const p = parseKeyFor(systemId, k);
    if (p !== null) guardLayerSecrets(p.layer, v, 'импорт отклонён');
  }
  return { values: out, dropped };
}

/** Layer import without a report (compatibility): the same as `importLayersReport(...).values`. */
export function importLayers(raw: unknown, systemId: string): LayerValues {
  return importLayersReport(raw, systemId).values;
}

/** Which keys of the system to write and which to delete in Dexie after an edit. */
export function diffSystem(prev: LayerValues, next: LayerValues, systemId: string): { put: string[]; del: string[] } {
  const a = valuesForSystem(prev, systemId);
  const b = valuesForSystem(next, systemId);
  const put = Object.keys(b).filter((k) => a[k] !== b[k]);
  const del = Object.keys(a).filter((k) => !(k in b));
  return { put, del };
}
