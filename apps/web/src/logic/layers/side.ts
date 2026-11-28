/**
 * SIDE NODES: the master layer simply mirrors the physical process in order, but there may be side nodes that
 * appear only in their own lens — important, say, in finance but not so important for the physical world.
 *
 * A side node is NOT a station: it is not part of the network (`SandboxNet`), the engine does not see it, and
 * runs of the old and the new network are bit-for-bit identical. It lives in the layer values (namespace
 * `lenses`, target `side:<n>`) — it is saved, exported and rolled back together with
 * the layers. It is visible only in the lens of its layer and is linked to physical steps.
 *
 * "Flow" is the MASTER layer (the physics): it has no side nodes.
 */
import { layerKey, SIDE_PREFIX, isSideId, type LayerFields, type LayerId, type LayerValues } from './types.js';
import { LAYERS } from './registry.js';
import { setField } from './values.js';
import { layerFieldSecret } from '../secrets.js';

export const MASTER_LAYER: LayerId = 'flow';

export interface SideNode {
  /** `side:<n>` */
  id: string;
  layer: LayerId;
  label: string;
  /** physical steps (station ids) it is linked to */
  links: string[];
  /**
   * If a side node starts to affect parameters of other layers, it becomes visible in them too.
   * The layers it affects (other than its own and "Flow").
   */
  affects: LayerId[];
  x: number;
  y: number;
}

export { SIDE_PREFIX, isSideId };

/** Layers that may have side nodes: the active ones except the master layer. */
export function sideLayers(): LayerId[] {
  return LAYERS.filter((l) => l.status === 'active' && l.id !== MASTER_LAYER).map((l) => l.id);
}

/** Side nodes of a system. A broken record (no layer/name, the "Flow" layer or a wrong one) is not shown. */
export function sideNodes(values: LayerValues, systemId: string): SideNode[] {
  const prefix = `${layerKey(systemId, 'lenses', SIDE_PREFIX)}`;
  const allowed = new Set(sideLayers());
  const out: SideNode[] = [];
  for (const [k, f] of Object.entries(values)) {
    if (!k.startsWith(prefix)) continue;
    const id = decodeURIComponent(k.slice(layerKey(systemId, 'lenses', '').length));
    const layer = f['layer'];
    const label = f['label'];
    if (typeof layer !== 'string' || !allowed.has(layer as LayerId) || typeof label !== 'string') continue;
    const links = parseLinks(f['links']);
    const affects = parseLinks(f['affects']).filter((l): l is LayerId => allowed.has(l as LayerId) && l !== layer);
    const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    out.push({ id, layer: layer as LayerId, label, links, affects, x: num(f['x'], 0), y: num(f['y'], 0) });
  }
  return out.sort((a, b) => sideNo(a.id) - sideNo(b.id));
}

function parseLinks(v: unknown): string[] {
  if (typeof v !== 'string' || v === '') return [];
  try {
    const a: unknown = JSON.parse(v);
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

const sideNo = (id: string): number => Number(id.slice(SIDE_PREFIX.length)) || 0;

/** Next id: greater than all existing ones (a deleted number is not reused while live higher ones exist). */
export function nextSideId(values: LayerValues, systemId: string): string {
  const prefix = layerKey(systemId, 'lenses', SIDE_PREFIX);
  let max = 0;
  for (const k of Object.keys(values)) if (k.startsWith(prefix)) max = Math.max(max, Number(k.slice(prefix.length)) || 0);
  return `${SIDE_PREFIX}${max + 1}`;
}

/** Writes the node as a whole (fields absent from `n` do not survive). */
export function putSide(values: LayerValues, systemId: string, n: SideNode): LayerValues {
  if (!sideLayers().includes(n.layer)) throw new Error(`боковой узел в слое «${n.layer}» нельзя: «Поток» — мастер-слой физики`);
  // links are stored as a JSON array (a station id may contain a comma — "A,B" used to fall apart into two links)
  const bad = n.affects.filter((l) => !sideLayers().includes(l) || l === n.layer);
  if (bad.length > 0) throw new Error(`«влияет на»: ${bad.join(', ')} — нельзя (свой слой или «Поток»-физика)`);
  const fields: LayerFields = { layer: n.layer, label: n.label, links: JSON.stringify(n.links), x: n.x, y: n.y,
    ...(n.affects.length > 0 ? { affects: JSON.stringify(n.affects) } : {}) };
  // the name is free text that goes to exports and git; a secret is refused on write
  for (const [f, v] of Object.entries(fields)) {
    const hit = layerFieldSecret(f, v);
    if (hit !== null) throw new Error(`похоже на секрет в «${f}»${hit.path ? ` (${hit.path})` : ''}: ${hit.what} — не сохраняю`);
  }
  return { ...values, [layerKey(systemId, 'lenses', n.id)]: fields };
}

export function removeSide(values: LayerValues, systemId: string, id: string): LayerValues {
  const next = { ...values };
  delete next[layerKey(systemId, 'lenses', id)];
  return next;
}

/**
 * Whether a side node is visible. Layer lenses: its own layer or a layer it affects.
 * Without lenses ("Summary", "Rules", "Fact"): only if it is linked to at least one live step —
 * the "quick look" shows what interacts with the process.
 */
export function sideVisible(n: SideNode, lenses: readonly LayerId[], stationIds: ReadonlySet<string>): boolean {
  if (lenses.length === 0) return n.links.some((t) => stationIds.has(t));
  return lenses.includes(n.layer) || n.affects.some((l) => lenses.includes(l));
}

/** Move (drag) — coordinates only. */
export function moveSide(values: LayerValues, systemId: string, id: string, x: number, y: number): LayerValues {
  // moving a deleted node must not create a junk {x, y} record
  if (values[layerKey(systemId, 'lenses', id)] === undefined) return values;
  return setField(setField(values, systemId, 'lenses', id, 'x', x), systemId, 'lenses', id, 'y', y);
}
