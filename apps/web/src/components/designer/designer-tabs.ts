/**
 * Tabs on the left — the summary and the layers.
 *
 * Pure logic without DOM: which tabs, which 2–3 figures each has, which layers are visible on the canvas.
 * Layers do NOT stack: in a layer tab the canvas shows only that layer; the cross-layer view is only in the summary.
 */
import type { SandboxNet } from '../../logic/sandbox.js';
import type { LayerFigure, LayerId, LayerInput } from '../../logic/layers/types.js';
import { LAYERS } from '../../logic/layers/registry.js';

export type DesignerTab = 'summary' | 'flow' | 'finance' | 'systems' | 'people' | 'cyber' | 'rules' | 'fact';

export interface TabDef {
  id: DesignerTab;
  name: string;
  /** the layer the tab shows on the canvas; the summary, rules and fact tabs have none */
  layer?: LayerId;
  color: string;
}

const LAYER_NAME: Partial<Record<LayerId, string>> = { flow: 'Поток', finance: 'Деньги', systems: 'Системы', people: 'Люди', cyber: 'Кибер' };

export const DESIGNER_TABS: readonly TabDef[] = [
  { id: 'summary', name: 'Сводка', color: 'var(--ink-2)' },
  ...(['flow', 'finance', 'systems', 'people', 'cyber'] as const).map((id) => ({
    id, name: LAYER_NAME[id]!, layer: id, color: LAYERS.find((l) => l.id === id)!.color,
  })),
  { id: 'rules', name: 'Правила', color: 'var(--ink-2)' },
  { id: 'fact', name: 'Факт по данным', color: 'var(--ink-2)' },
];

/** "Coming soon" layers — at the end of the list, inactive. */
export const SOON_LAYERS = LAYERS.filter((l) => l.status === 'soon');

/** Which layers are enabled on the canvas for a tab: a layer — only itself; the summary — all active ones; others — none. */
export function layersOnFor(tab: DesignerTab): Record<LayerId, boolean> {
  const on = Object.fromEntries(LAYERS.map((l) => [l.id, false])) as Record<LayerId, boolean>;
  const def = DESIGNER_TABS.find((t) => t.id === tab);
  if (tab === 'summary') for (const l of LAYERS) on[l.id] = l.status === 'active';
  else if (def?.layer !== undefined) on[def.layer] = true;
  return on;
}

/**
 * What a tab puts on the canvas (the tab wiring is guarded by a test): ring layers, the cross-layer
 * view (key nodes), the highlighted ring layer, flow data on a node (only the flow and summary tabs).
 * The objects are immutable per tab (stable for useMemo).
 */
export interface CanvasArgs { on: Record<LayerId, boolean>; allLayers: boolean; active: LayerId | null; flowView: boolean }
const ARGS = new Map<DesignerTab, CanvasArgs>();
export function canvasArgsFor(tab: DesignerTab): CanvasArgs {
  let a = ARGS.get(tab);
  if (a === undefined) {
    const layer = DESIGNER_TABS.find((t) => t.id === tab)?.layer ?? null;
    a = { on: layersOnFor(tab), allLayers: tab === 'summary', active: layer, flowView: tab === 'summary' || tab === 'flow' };
    ARGS.set(tab, a);
  }
  return a;
}

/** 2–3 key figures of a tab: for a layer — the first three of its summary; for the rules and fact tabs — counters. */
export function tabFigures(tab: DesignerTab, input: LayerInput, net: SandboxNet, keyNodes: number, keyThreshold?: number): LayerFigure[] {
  const def = DESIGNER_TABS.find((t) => t.id === tab);
  if (def?.layer !== undefined) {
    const l = LAYERS.find((x) => x.id === def.layer);
    return l?.status === 'active' ? l.summary(input).slice(0, 3) : [];
  }
  if (tab === 'summary') {
    return [
      { label: 'узлов', value: String(net.stations.length) },
      { label: 'ключевых узлов', value: String(keyNodes) },
      // the key-node threshold is visible again
      ...(keyThreshold !== undefined ? [{ label: 'ключевой: в красной ≥', value: `${keyThreshold} слоёв` }] : []),
    ];
  }
  if (tab === 'rules') {
    const rules = net.rules ?? [];
    return [{ label: 'правил', value: String(rules.length) }];
  }
  const p = net.provenance;
  return p === undefined
    ? [{ label: 'из лога', value: 'нет' }]
    : [{ label: 'записей лога', value: String(p.records) }, { label: 'допущений', value: String(p.assumptions.length) }];
}
