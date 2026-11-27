/**
 * И5 — БОКОВЫЕ УЗЛЫ (владелец 06.11: «мастер-слой просто отражает физический процесс
 * по порядку, но могут быть сайд-узлы, которые проявляются только на своей линзе —
 * важны, например, в финансах, но не так важны для физического мира»).
 *
 * Боковой узел — НЕ станция: в сеть (`SandboxNet`) не входит, движок его не видит,
 * прогон старой и новой сети бит-в-бит. Живёт в значениях слоёв (пространство
 * `lenses`, цель `side:<n>`) — сохраняется, экспортируется и откатывается вместе
 * со слоями. Виден только в линзе своего слоя; связан с физическими шагами.
 *
 * «Поток» — МАСТЕР-слой (физика): боковых узлов в нём нет.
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
  /** физические шаги (id станций), с которыми связан */
  links: string[];
  /**
   * И6 (владелец 06.11): «если боковой узел начинает влиять на параметры других слоёв —
   * в них он тоже становится видимым». Слои, на которые влияет (кроме своего и «Потока»).
   */
  affects: LayerId[];
  x: number;
  y: number;
}

export { SIDE_PREFIX, isSideId };

/** Слои, в которых бывают боковые узлы: активные, кроме мастер-слоя. */
export function sideLayers(): LayerId[] {
  return LAYERS.filter((l) => l.status === 'active' && l.id !== MASTER_LAYER).map((l) => l.id);
}

/** Боковые узлы системы. Битая запись (нет слоя/имени, слой «Поток» или не тот) не показывается. */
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

/** Следующий id: больше всех существующих (удалённый номер не переиспользуется, пока выше есть живые). */
export function nextSideId(values: LayerValues, systemId: string): string {
  const prefix = layerKey(systemId, 'lenses', SIDE_PREFIX);
  let max = 0;
  for (const k of Object.keys(values)) if (k.startsWith(prefix)) max = Math.max(max, Number(k.slice(prefix.length)) || 0);
  return `${SIDE_PREFIX}${max + 1}`;
}

/** Записать узел целиком (поля, которых нет в `n`, не остаются). */
export function putSide(values: LayerValues, systemId: string, n: SideNode): LayerValues {
  if (!sideLayers().includes(n.layer)) throw new Error(`боковой узел в слое «${n.layer}» нельзя: «Поток» — мастер-слой физики`);
  // ревью И5: связи — JSON-массивом (id станции может содержать запятую — «A,B» разваливался на две связи)
  const bad = n.affects.filter((l) => !sideLayers().includes(l) || l === n.layer);
  if (bad.length > 0) throw new Error(`«влияет на»: ${bad.join(', ')} — нельзя (свой слой или «Поток»-физика)`);
  const fields: LayerFields = { layer: n.layer, label: n.label, links: JSON.stringify(n.links), x: n.x, y: n.y,
    ...(n.affects.length > 0 ? { affects: JSON.stringify(n.affects) } : {}) };
  // ревью И5 (MED): название — свободный текст, уходит в экспорт и git; секрет — отказ при записи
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
 * Виден ли боковой узел. Линзы слоёв: свой слой или слой, на который влияет.
 * Без линз («Сводка», «Правила», «Факт»): только если связан хотя бы с одним живым шагом —
 * «поверхностный взгляд» показывает то, что взаимодействует с процессом.
 */
export function sideVisible(n: SideNode, lenses: readonly LayerId[], stationIds: ReadonlySet<string>): boolean {
  if (lenses.length === 0) return n.links.some((t) => stationIds.has(t));
  return lenses.includes(n.layer) || n.affects.some((l) => lenses.includes(l));
}

/** Сдвиг (драг) — только координаты. */
export function moveSide(values: LayerValues, systemId: string, id: string, x: number, y: number): LayerValues {
  // ревью И5: сдвиг удалённого узла не должен рождать мусорную запись {x, y}
  if (values[layerKey(systemId, 'lenses', id)] === undefined) return values;
  return setField(setField(values, systemId, 'lenses', id, 'x', x), systemId, 'lenses', id, 'y', y);
}
