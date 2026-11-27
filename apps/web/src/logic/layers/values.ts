/**
 * Чистые операции над `LayerValues` (плоская карта `system|layer|target` → поля).
 * Все функции иммутабельны: вход не меняется, возвращается новая карта.
 *
 * Ключ — ровно три части через `|`; система и цель закодированы
 * (`layerKey`), поэтому `|` в имени системы или id узла разбор не ломает.
 * Чужая система, битый ключ или неизвестный слой → null.
 */
import { layerKey, VALUE_NAMESPACES, type LayerFields, type ValueNs, type LayerValues } from './types.js';

/** Разбор ключа данной системы → слой и цель; null — ключ чужой. */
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
 * Записать поле. `null`/`undefined` удаляют поле; если полей не осталось —
 * удаляется и ключ (пустых записей в карте не бывает).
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

/** Только записи системы `systemId` (ключи как есть). */
export function valuesForSystem(values: LayerValues, systemId: string): LayerValues {
  const out: LayerValues = {};
  for (const [k, v] of Object.entries(values)) if (parseKeyFor(systemId, k) !== null) out[k] = v;
  return out;
}

/**
 * Переименование узла/ребра: все слои цели `from` переезжают на `to`.
 * Если у `to` уже были записи в том же слое — они ПЕРЕЗАПИСЫВАЮТСЯ записями `from`
 * (переименованный узел — это тот же объект, его данные главнее).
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

/** Удаление узла/ребра: все его записи во всех слоях этой системы. */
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
 * ПРОЕКЦИЯ слоя на холст: targetId → поля. Характеристика приходит на ТОТ ЖЕ
 * id узла, на котором записана; чужие системы и другие слои не видны.
 */
export function projectToCanvas(values: LayerValues, systemId: string, layer: ValueNs): Record<string, LayerFields> {
  const out: Record<string, LayerFields> = {};
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    if (p !== null && p.layer === layer) out[p.targetId] = v;
  }
  return out;
}
