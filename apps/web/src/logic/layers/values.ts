/**
 * Pure operations on `LayerValues` (a flat map `system|layer|target` → fields).
 * All functions are immutable: the input is not changed, a new map is returned.
 *
 * A key is exactly three parts joined by `|`; the system and the target are encoded
 * (`layerKey`), so `|` in a system name or a node id does not break parsing.
 * A foreign system, a broken key or an unknown layer → null.
 */
import { layerKey, VALUE_NAMESPACES, type LayerFields, type ValueNs, type LayerValues } from './types.js';

/** Parses a key of the given system → layer and target; null — the key is foreign. */
export function parseKeyFor(systemId: string, key: string): { layer: ValueNs; targetId: string } | null {
  const parts = key.split('|');
  if (parts.length !== 3) return null;
  const [sys, layer, target] = parts as [string, string, string];
  let sysId: string;
  let targetId: string;
  try {
    sysId = decodeURIComponent(sys);
    targetId = decodeURIComponent(target);
  } catch {
    return null;
  }
  if (sysId !== systemId) return null;
  if (!(VALUE_NAMESPACES as readonly string[]).includes(layer)) return null;
  return { layer: layer as ValueNs, targetId };
}

export function getFields(
  values: LayerValues,
  systemId: string,
  layer: ValueNs,
  targetId: string,
): LayerFields | undefined {
  return values[layerKey(systemId, layer, targetId)];
}

/**
 * Writes a field. `null`/`undefined` delete the field; if no fields remain,
 * the key is deleted too (the map never holds empty records).
 */
export function setField(
  values: LayerValues,
  systemId: string,
  layer: ValueNs,
  targetId: string,
  field: string,
  value: number | string | boolean | null | undefined,
): LayerValues {
  const key = layerKey(systemId, layer, targetId);
  const fields: LayerFields = { ...(values[key] ?? {}) };
  if (value === null || value === undefined) delete fields[field];
  else fields[field] = value;
  const next: LayerValues = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}

/** Only the records of system `systemId` (keys as they are). */
export function valuesForSystem(values: LayerValues, systemId: string): LayerValues {
  const out: LayerValues = {};
  for (const [k, v] of Object.entries(values)) if (parseKeyFor(systemId, k) !== null) out[k] = v;
  return out;
}

/**
 * Renaming a node/edge: all layers of target `from` move to `to`.
 * If `to` already had records in the same layer, they are OVERWRITTEN by the records of `from`
 * (a renamed node is the same object, so its data wins).
 */
export function renameTarget(values: LayerValues, systemId: string, from: string, to: string): LayerValues {
  if (from === to) return { ...values };
  const next: LayerValues = { ...values };
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.targetId !== from) continue;
    delete next[k];
    next[layerKey(systemId, p.layer, to)] = v;
  }
  return next;
}

/** Deleting a node/edge: all its records in all layers of this system. */
export function dropTarget(values: LayerValues, systemId: string, targetId: string): LayerValues {
  const next: LayerValues = {};
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    if (p !== null && p.targetId === targetId) continue;
    next[k] = v;
  }
  return next;
}

/**
 * PROJECTION of a layer onto the canvas: targetId → fields. A characteristic arrives at THE SAME
 * node id it is stored under; other systems and other layers are not visible.
 */
export function projectToCanvas(values: LayerValues, systemId: string, layer: ValueNs): Record<string, LayerFields> {
  const out: Record<string, LayerFields> = {};
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    if (p !== null && p.layer === layer) out[p.targetId] = v;
  }
  return out;
}
