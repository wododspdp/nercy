/**
 * WHAT TO DRAW FOR LAYERS — pure logic for rings and cards.
 *
 * The ring around a node: one segment per ENABLED active layer; the segment
 * colour = the state of the layer at this node. Layers are not reduced to one number —
 * their units differ; the only thing they share is the zone scale.
 */
import type { SandboxRunResult } from '../../sandbox-store.js';
import type { SandboxNet } from '../sandbox.js';
import type { EconomicsSpec } from '../economics.js';
import type { LayerId, LayerInput, LayerValues, LayersConfig, StationMetrics, Zone } from './types.js';
import { LAYERS } from './registry.js';
import { keyNodes, redLayersAt, effectiveKeyThreshold, countedLayers } from './key-nodes.js';

/** Zone colour — the existing state-text tokens (`styles.css`). */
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
  /** layer colour — marks whose segment it is */
  layerColor: string;
  zone: Zone;
}

/** Layers that actually take part: active and enabled, in registry order. */
export function enabledLayers(on: Record<LayerId, boolean>): LayerId[] {
  return LAYERS.filter((l) => l.status === 'active' && on[l.id]).map((l) => l.id);
}

export function ringSegments(input: LayerInput, on: Record<LayerId, boolean>, nodeId: string): RingSegment[] {
  return LAYERS.filter((l) => l.status === 'active' && on[l.id]).map((l) => ({
    layer: l.id, name: l.name, layerColor: l.color, zone: l.zone(input, nodeId),
  }));
}

/** Builds the layer input from the store state — once per frame, for all nodes. */
export function buildLayerInput(s: {
  systemId: string;
  net: SandboxNet;
  result: SandboxRunResult | null;
  warmup: number;
  horizon: number;
  economics: EconomicsSpec;
  layerValues: LayerValues;
  layersConfig: LayersConfig;
  /** layer fields taken from variables (`financeFromVars`) */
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
    // the bottleneck is taken from the RECORD, as in the Builder (heatmap.ts: on a mismatch
    // trust the record — the aggregate does not see jobs stuck at the horizon)
    resources: s.result === null ? null : (s.result.perResource ?? []).map((r) => ({ id: r.id, utilization: r.utilization })),
    bottleneckId: s.result?.agreement.bySeries ?? null,
    window: s.result === null ? null : Math.max(0, s.horizon - s.warmup),
    economics: s.economics,
    values: s.layerValues,
    config: s.layersConfig,
    ...(s.bound !== undefined ? { bound: s.bound } : {}),
  };
}

/** Rings and key nodes for all stations of the network — what goes into the `data` of canvas nodes. */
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
 * A layer is projected onto THE SAME canvas node: positions and ids are not touched; the ring
 * and the key-node flag are added to the `data` of a station node.
 */
export function decorateNodes<N extends { id: string; type?: string; position: { x: number; y: number }; data: Record<string, unknown> }>(
  nodes: N[],
  layerData: { rings: Record<string, RingSegment[]>; key: Record<string, LayerId[]> },
  /** the highlighted ring layer; null — none (the cross-layer "Summary" view) */
  active: LayerId | null,
  /** whether to show flow data (ρ/Lq/Wq) on the node; yes by default */
  flowView = true,
): N[] {
  return nodes.map((nd) => (nd.type === 'sand'
    ? { ...nd, data: { ...nd.data, ring: layerData.rings[nd.id] ?? [], keyLayers: layerData.key[nd.id] ?? [], active, flowView } }
    : nd));
}
