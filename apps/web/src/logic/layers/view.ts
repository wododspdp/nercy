/**
 * ЧТО РИСОВАТЬ ПО СЛОЯМ (Ф-П2) — чистая логика для колец и карточек.
 *
 * Кольцо вокруг узла: по сегменту на каждый ВКЛЮЧЁННЫЙ активный слой, цвет
 * сегмента = состояние слоя на этом узле. Слои в одно число не сводятся —
 * у них разные единицы; общая у них только шкала зон.
 */
import type { SandboxRunResult } from '../../sandbox-store.js';
import type { SandboxNet } from '../sandbox.js';
import type { EconomicsSpec } from '../economics.js';
import type { LayerId, LayerInput, LayerValues, LayersConfig, StationMetrics, Zone } from './types.js';
import { LAYERS } from './registry.js';
import { keyNodes, redLayersAt, effectiveKeyThreshold, countedLayers } from './key-nodes.js';

/** Цвет зоны — существующие токены текста состояния (`styles.css`). */
export const ZONE_COLOR: Record<Zone, string> = {
  none: 'var(--line-strong)',
  ok: 'var(--good-text)',
  warn: 'var(--caution-text)',
  red: 'var(--crit-text)',
};

export const ZONE_LABEL: Record<Zone, string> = {
  none: 'нет данных',
  ok: 'норма',
  warn: 'внимание',
  red: 'красная зона',
};

export interface RingSegment {
  layer: LayerId;
  name: string;
  /** цвет слоя — отметка, чей сегмент */
  layerColor: string;
  zone: Zone;
}

/** Слои, которые реально участвуют: активные и включённые, в порядке реестра. */
export function enabledLayers(on: Record<LayerId, boolean>): LayerId[] {
  return LAYERS.filter((l) => l.status === 'active' && on[l.id]).map((l) => l.id);
}

export function ringSegments(input: LayerInput, on: Record<LayerId, boolean>, nodeId: string): RingSegment[] {
  return LAYERS.filter((l) => l.status === 'active' && on[l.id]).map((l) => ({
    layer: l.id, name: l.name, layerColor: l.color, zone: l.zone(input, nodeId),
  }));
}

/** Сборка входа слоёв из состояния стора — один раз на кадр, для всех узлов. */
export function buildLayerInput(s: {
  systemId: string;
  net: SandboxNet;
  result: SandboxRunResult | null;
  warmup: number;
  horizon: number;
  economics: EconomicsSpec;
  layerValues: LayerValues;
  layersConfig: LayersConfig;
  /** Фаза 10: поля слоёв из переменных (`financeFromVars`) */
  bound?: LayerInput['bound'];
}): LayerInput {
  const stations: StationMetrics[] | null = s.result === null
    ? null
    : s.result.perStation.map((p) => ({
      id: p.id, rho: p.rho, lq: p.lq, wq: p.wq, served: p.served,
      ...(p.abandoned !== undefined ? { abandoned: p.abandoned } : {}),
      ...(p.waitCause !== undefined ? { waitCause: p.waitCause } : {}),
      ...(p.arrivedOffShift !== undefined ? { arrivedOffShift: p.arrivedOffShift } : {}),
    }));
  return {
    systemId: s.systemId,
    net: s.net,
    stations,
    // узкое место — по ЗАПИСИ, как в Конструкторе (heatmap.ts: при расхождении
    // верить записи — агрегат не видит застрявших на горизонте); ревью Ф-П2
    resources: s.result === null ? null : (s.result.perResource ?? []).map((r) => ({ id: r.id, utilization: r.utilization })),
    bottleneckId: s.result?.agreement.bySeries ?? null,
    window: s.result === null ? null : Math.max(0, s.horizon - s.warmup),
    economics: s.economics,
    values: s.layerValues,
    config: s.layersConfig,
    ...(s.bound !== undefined ? { bound: s.bound } : {}),
  };
}

/** Кольца и ключевые узлы для всех станций сети — то, что уходит в `data` узлов холста. */
export function canvasLayerData(
  input: LayerInput,
  on: Record<LayerId, boolean>,
  allLayers: boolean,
): { rings: Record<string, RingSegment[]>; key: Record<string, LayerId[]>; threshold: number } {
  const ids = input.net.stations.map((s) => s.id);
  const enabled = enabledLayers(on);
  const rings: Record<string, RingSegment[]> = {};
  for (const id of ids) rings[id] = ringSegments(input, on, id);
  const key: Record<string, LayerId[]> = {};
  if (allLayers) for (const id of keyNodes(input, enabled, ids)) key[id] = redLayersAt(input, enabled, id);
  return { rings, key, threshold: effectiveKeyThreshold(input.config, countedLayers(input, enabled).length) };
}

/**
 * Слой проецируется на ТОТ ЖЕ узел холста: позиции и id не трогаются, в `data`
 * узла-станции дописываются кольцо и признак ключевого узла.
 */
export function decorateNodes<N extends { id: string; type?: string; position: { x: number; y: number }; data: Record<string, unknown> }>(
  nodes: N[],
  layerData: { rings: Record<string, RingSegment[]>; key: Record<string, LayerId[]> },
  /** выделенный слой кольца; null — ни один (сквозной вид «Сводки», блок 2) */
  active: LayerId | null,
  /** блок 2: показывать ли на узле данные потока (ρ/Lq/Wq); по умолчанию — да */
  flowView = true,
): N[] {
  return nodes.map((nd) => (nd.type === 'sand'
    ? { ...nd, data: { ...nd.data, ring: layerData.rings[nd.id] ?? [], keyLayers: layerData.key[nd.id] ?? [], active, flowView } }
    : nd));
}
