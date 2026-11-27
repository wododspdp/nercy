/**
 * Блок 2 (раскладка, ночь 30.09; план docs/plans/block2-layout.md): вкладки слева — «Сводка» и слои.
 *
 * Чистая логика без DOM: какие вкладки, какие 2–3 цифры у каждой, какие слои видны на холсте.
 * Слои НЕ наслаиваются: во вкладке слоя на холсте — только он; сквозной вид — только «Сводка».
 */
import type { SandboxNet } from '../../logic/sandbox.js';
import type { LayerFigure, LayerId, LayerInput } from '../../logic/layers/types.js';
import { LAYERS } from '../../logic/layers/registry.js';

export type DesignerTab = 'summary' | 'flow' | 'finance' | 'systems' | 'people' | 'cyber' | 'rules' | 'fact';

export interface TabDef {
  id: DesignerTab;
  name: string;
  /** слой, который вкладка показывает на холсте; у «Сводки», «Правил», «Факта» — нет */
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

/** Слои «скоро» — в конце списка, неактивны. */
export const SOON_LAYERS = LAYERS.filter((l) => l.status === 'soon');

/** Какие слои включены на холсте для вкладки: слой — только он; «Сводка» — все активные; прочие — ни одного. */
export function layersOnFor(tab: DesignerTab): Record<LayerId, boolean> {
  const on = Object.fromEntries(LAYERS.map((l) => [l.id, false])) as Record<LayerId, boolean>;
  const def = DESIGNER_TABS.find((t) => t.id === tab);
  if (tab === 'summary') for (const l of LAYERS) on[l.id] = l.status === 'active';
  else if (def?.layer !== undefined) on[def.layer] = true;
  return on;
}

/**
 * Что вкладка кладёт на холст (ревью блока 2, M5 — разводка вкладок стережётся тестом): слои колец, сквозной
 * вид (ключевые узлы), выделенный слой кольца, данные потока на узле (только «Поток» и «Сводка»).
 * Объекты — неизменные на вкладку (стабильны для useMemo).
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

/** 2–3 ключевые цифры вкладки: у слоя — первые три из его сводки; у «Правил» и «Факта» — счётчики. */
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
      // ревью L5: порог ключевого узла снова виден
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
