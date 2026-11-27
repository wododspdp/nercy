/**
 * "All layers" mode: a key node is one where the number of red layers reaches the threshold.
 *
 * Threshold = min(config.keyNodeMinRed, number of enabled ACTIVE layers): with two
 * enabled layers, requiring three red ones would mean there are never any key nodes.
 * `soon` layers count neither towards the threshold nor as red (their zone is always `none`).
 */
import type { LayerId, LayerInput, LayersConfig } from './types.js';
import { layerById } from './registry.js';

/**
 * Effective threshold. With 0 enabled active layers → 0, which means
 * "there are no key nodes" (see `keyNodes`); otherwise a value ≥ 1, even if
 * keyNodeMinRed < 1 in the config (otherwise every node would become key).
 */
export function effectiveKeyThreshold(config: LayersConfig, enabledActiveCount: number): number {
  if (enabledActiveCount <= 0) return 0;
  return Math.max(1, Math.min(config.keyNodeMinRed, enabledActiveCount));
}

/**
 * Layers that COUNT: enabled, active, deduplicated and with data. A layer without
 * data (`hasData` → false) is neutral — it counts neither towards the threshold nor as red
 * (disabling the "Systems" layer by default only hid this bug instead of fixing it).
 */
export function countedLayers(input: LayerInput, enabled: LayerId[]): LayerId[] {
  return [...new Set(enabled)].filter((id) => {
    const l = layerById(id);
    return l?.status === 'active' && (l.hasData === undefined || l.hasData(input));
  });
}

/** Layers (among the enabled active ones) in which node `targetId` is in the red zone. */
export function redLayersAt(input: LayerInput, enabled: LayerId[], targetId: string): LayerId[] {
  return countedLayers(input, enabled).filter((id) => layerById(id)!.zone(input, targetId) === 'red');
}

/**
 * Node threshold: only layers APPLICABLE to the node count — those whose zone is not `none`.
 * A layer that has data but is not about this node ("People" on a station with its own servers)
 * does not raise the node's threshold: otherwise a station outside the pool could never become key.
 * A node to which only one of several layers applies is not key — a key node is where layers converge.
 */
export function keyThresholdAt(input: LayerInput, enabled: LayerId[], targetId: string): number {
  const counted = countedLayers(input, enabled);
  const here = counted.filter((id) => layerById(id)!.zone(input, targetId) !== 'none').length;
  if (here < Math.min(2, counted.length)) return 0;
  return effectiveKeyThreshold(input.config, here);
}

/** Ids of the nodes whose number of red layers is ≥ the node threshold. */
export function keyNodes(input: LayerInput, enabled: LayerId[], nodeIds: string[]): string[] {
  return nodeIds.filter((id) => {
    const t = keyThresholdAt(input, enabled, id);
    return t > 0 && redLayersAt(input, enabled, id).length >= t;
  });
}
