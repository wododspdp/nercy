/**
 * Registry of the Designer's layers. The array order is the card order.
 * `soon` layers are "coming soon" slots: the zone is always `none`, there are no figures.
 */
import type { LayerDef, LayerId, TargetKind } from './types.js';
import { flowLayer } from './flow.js';
import { financeLayer } from './finance.js';
import { systemsLayer } from './systems.js';
import { peopleLayer } from './people.js';
import { cyberLayer } from './cyber.js';

function soon(id: LayerId, name: string, color: string, stages: number[], targets: TargetKind[] = ['node']): LayerDef {
  return { id, name, color, stages, status: 'soon', targets, summary: () => [], zone: () => 'none' };
}

export const LAYERS: readonly LayerDef[] = [
  flowLayer,
  financeLayer,
  systemsLayer,
  peopleLayer,
  soon('opsec', 'Операционная безопасность', 'var(--layer-opsec, #d97706)', [9, 10]),
  soon('monitoring', 'Мониторинг', 'var(--layer-monitoring, #7c3aed)', [9]),
  cyberLayer,
  soon('legal', 'Юр', 'var(--layer-legal, #64748b)', []),
];

export function layerById(id: LayerId): LayerDef | undefined {
  return LAYERS.find((l) => l.id === id);
}
