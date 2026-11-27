/**
 * The lens node, node layers, the inspector. Pure views are rendered on the server.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { LensNodeView, LensStationNode, NodeLayersEditorView, designerNodeTypes } from './layers-ui.js';
import { DesignerInspectorView, DESIGNER_LAYOUT_STEP } from './DesignerPanel.js';
import { sandboxLayoutPositions, LAYOUT_STEP, SANDBOX_PRESETS } from '../../logic/sandbox.js';
import type { LensView } from '../../logic/layers/lens.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', '..', 'styles.css'), 'utf-8');

const FLOW: LensView = { accent: 'red', dots: [], lines: [
  { label: 'загрузка ρ', value: '95%', zone: 'red' }, { label: 'ожидание Wq', value: '7.4' },
] };
const SUMMARY: LensView = { accent: 'warn', lines: [], dots: [
  { layer: 'flow', name: 'Поток', zone: 'ok' }, { layer: 'people', name: 'Люди', zone: 'warn' },
] };

describe('И5: узел-линза', () => {
  it('на холсте Проектировщика — узел-линза, а не кольцо', () => {
    expect(designerNodeTypes.sand).toBe(LensStationNode);
  });

  it('линза слоя: строки слоя, акцент зоны; точек нет', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, { id: 'B', label: 'Очень длинное название шага', params: 'τ=1', view: FLOW, selected: false }));
    expect(html).toContain('data-zone="red"');
    expect(html).toContain('<dt>');
    expect(html).toMatch(/загрузка ρ<\/dt><dd>95%<\/dd>/);
    expect(html).not.toContain('lensnode__dots');
    // the full name is in the tooltip (on the canvas it is truncated with an ellipsis)
    expect(html).toContain('title="Очень длинное название шага"');
  });

  it('Сводка: точки слоёв вместо строк и рамок', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: 'τ=1', view: SUMMARY, selected: true }));
    expect(html).toContain('lensnode__dots');
    expect(html).toMatch(/data-layer="people" data-zone="warn"/);
    expect(html).not.toContain('lensnode__lines');
    expect(html).not.toContain('layer-ring');
    expect(html).toContain('lensnode sel');
  });

  it('ключевой узел помечен', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: '', view: SUMMARY, selected: false, keyLayers: ['flow', 'people'] }));
    expect(html).toContain('⚑ ключевой · 2 в красной');
  });

  it('ширина узла фиксирована и меньше шага раскладки Проектировщика — узлы не налезают', () => {
    const w = Number(/\.lensnode \{[^}]*width: (\d+)px/.exec(css)![1]);
    expect(w).toBe(250);
    expect(DESIGNER_LAYOUT_STEP.x - w).toBeGreaterThanOrEqual(40);
    // the name is visible in full — it wraps (not cut); the card grows, and node spacing
    // accounts for the name lines (logic/canvas-spacing.ts lensCardHeight)
    expect(css).toMatch(/\.lensnode__title \{[^}]*white-space: normal/);
    expect(css).not.toMatch(/\.lensnode__title \{[^}]*text-overflow: ellipsis/);
  });

  it('шаг раскладки Проектировщика — свой; Конструктор — прежний (210 × 120)', () => {
    expect(LAYOUT_STEP).toEqual({ x: 210, y: 120 });
    const net = SANDBOX_PRESETS.find((p) => p.id === 'preset-tandem3')!.make();
    const a = sandboxLayoutPositions(net);
    const b = sandboxLayoutPositions(net, {}, DESIGNER_LAYOUT_STEP);
    expect(a['S2']!.x - a['S1']!.x).toBe(210);
    expect(b['S2']!.x - b['S1']!.x).toBe(DESIGNER_LAYOUT_STEP.x);
    // positions saved by dragging are untouched
    expect(sandboxLayoutPositions(net, { S1: { x: 7, y: 9 } }, DESIGNER_LAYOUT_STEP)['S1']).toEqual({ x: 7, y: 9 });
  });
});

describe('И5: слои узла в инспекторе', () => {
  it('галочки по активным слоям, счёт «N из M»', () => {
    const html = renderToStaticMarkup(createElement(NodeLayersEditorView, { onToggle: () => {}, layers: [
      { id: 'flow', name: 'Поток', color: 'red', on: true }, { id: 'finance', name: 'Деньги', color: 'green', on: false },
    ] }));
    expect(html).toContain('1 из 2');
    expect(html).toMatch(/type="checkbox" disabled="" checked=""\/>Поток<span class="muted"> · мастер<\/span>/);
    expect(html).toMatch(/type="checkbox"\/>Деньги/);
  });

  it('инспектор во вкладке без слоя: параметры узла раскрыты (не столбик пустых заголовков)', () => {
    const open = renderToStaticMarkup(createElement(DesignerInspectorView, { selectedId: 'B', onClear: () => {}, nodeOpen: true }));
    expect(open).toMatch(/data-sec="node" open=""/);
    const closed = renderToStaticMarkup(createElement(DesignerInspectorView, { selectedId: 'B', onClear: () => {}, nodeOpen: false }));
    expect(closed).not.toMatch(/data-sec="node" open/);
  });
});

describe('И5: боковой узел — вне физики', () => {
  it('прогон хранилища с боковым узлом и без — одни и те же числа станций', async () => {
    const { useSandboxStore } = await import('../../sandbox-store.js');
    const { putSide } = await import('../../logic/layers/side.js');
    const st = useSandboxStore.getState();
    st.reset();
    st.applyPreset('preset-tandem3');
    st.setReplications(2);
    await useSandboxStore.getState().run();
    const a = JSON.stringify(useSandboxStore.getState().result!.perStation);
    useSandboxStore.setState((s) => ({ layerValues: putSide(s.layerValues, s.systemId, { id: 'side:1', layer: 'finance', label: 'Бюджет', links: ['S1', 'S2'], affects: [], x: 0, y: 0 }) }));
    await useSandboxStore.getState().run();
    const b = JSON.stringify(useSandboxStore.getState().result!.perStation);
    expect(b).toBe(a);
    expect(a.length).toBeGreaterThan(50);
  });
});

describe('И5: несколько линз и боковой узел в интерфейсе', () => {
  it('шаг по вертикали растёт с числом линз — высокий узел не налезает на нижнего (CDP: 0 наложений при 1…5 линзах)', async () => {
    const { designerStep, LENS_BLOCK_H } = await import('./DesignerPanel.js');
    expect(designerStep(0)).toEqual(DESIGNER_LAYOUT_STEP);
    expect(designerStep(1)).toEqual(DESIGNER_LAYOUT_STEP);
    expect(designerStep(3).y).toBe(DESIGNER_LAYOUT_STEP.y + 2 * LENS_BLOCK_H);
    // an unselected node — a row per lens (measured ≈ +23 px); full blocks — only for the selected one (over its neighbours)
    expect(LENS_BLOCK_H).toBeGreaterThanOrEqual(24);
    expect(LENS_BLOCK_H).toBeLessThan(60);
  });

  it('вкладка слоя, не текущая, — кнопка «+»; нажатая — «✓»; у текущей и у не-слоёв кнопки нет', async () => {
    const { DesignerTabsView } = await import('./DesignerPanel.js');
    const html = renderToStaticMarkup(createElement(DesignerTabsView, { active: 'flow', figures: {}, onSelect: () => {}, extra: ['people'], onToggleExtra: () => {} }));
    expect(html).not.toContain('data-plus="flow"');
    expect(html).toMatch(/aria-pressed="true" data-plus="people"[^>]*>✓</);
    expect(html).toMatch(/aria-pressed="false" data-plus="finance"[^>]*>\+</);
    for (const t of ['summary', 'rules', 'fact']) expect(html).not.toContain(`data-plus="${t}"`);
    expect(html).toContain('dtab-wrap dtab-wrap--extra');
  });

  it('узел с несколькими линзами — блок на линзу с названием вкладки', () => {
    const view: LensView = { accent: 'red', lines: [], dots: [], sections: [
      { layer: 'flow', name: 'Поток', zone: 'ok', lines: [{ label: 'ожидание Wq', value: '1' }] },
      { layer: 'finance', name: 'Финансы', zone: 'red', lines: [{ label: 'цена задержки', value: '$1' }] },
    ] };
    // selected — full blocks
    const html = renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: '', view, selected: true }));
    expect(html.match(/class="lensnode__sec"/g)).toHaveLength(2);
    expect(html).toContain('Деньги');
    expect(html).not.toContain('Финансы');
    // unselected — compact: a row per lens, up to 2 figure chips, no blocks
    const compact = renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: '', view, selected: false }));
    expect(compact).not.toContain('lensnode__sec');
    expect(compact.match(/class="lensnode__row"/g)).toHaveLength(2);
    expect(compact).toMatch(/title="цена задержки">\$1</);
    expect(compact).toContain('Деньги');
  });

  it('инструмент «◇ Боковой узел» — только когда передан (вкладка слоя, кроме «Потока»)', async () => {
    const { DesignerTopBarView } = await import('./DesignerPanel.js');
    const base = { tab: 'finance' as const, bottom: null, onBottom: () => {}, onSelectTool: () => {}, message: null, numbers: null, issues: null };
    expect(renderToStaticMarkup(createElement(DesignerTopBarView, { ...base, onAddSide: () => {} }))).toContain('data-tool="add-side"');
    expect(renderToStaticMarkup(createElement(DesignerTopBarView, base))).not.toContain('data-tool="add-side"');
    const { sideLayers } = await import('../../logic/layers/side.js');
    expect(sideLayers()).not.toContain('flow');
  });

  it('боковой узел на холсте: пунктир цветом слоя, «вне физики»; редактор — имя, связи, удаление', async () => {
    const { SideNodeView, SideNodeEditorView } = await import('./layers-ui.js');
    const node = { id: 'side:1', layer: 'finance' as const, label: 'Возврат залога', links: ['SENIOR'], affects: [], x: 0, y: 0 };
    const v = renderToStaticMarkup(createElement(SideNodeView, { node, selected: false }));
    expect(v).toContain('вне физики');
    expect(v).toContain('Деньги');
    expect(v).toContain('связан: SENIOR');
    const e = renderToStaticMarkup(createElement(SideNodeEditorView, { node, stations: [{ id: 'SENIOR' }, { id: 'LATE' }], onChange: () => {}, onRemove: () => {} }));
    expect(e).toMatch(/checked=""\/>SENIOR/);
    expect(e).toMatch(/type="checkbox"\/>LATE/);
    expect(e).toContain('Удалить боковой узел');
    // "affects" — checkboxes for other layers (not its own, not the flow)
    expect(e).toContain('Влияет на слои');
    expect(e).toContain('data-affects="people"');
    expect(e).not.toContain('data-affects="finance"');
    expect(e).not.toContain('data-affects="flow"');
    const withAff = renderToStaticMarkup(createElement(SideNodeView, { node: { ...node, affects: ['people'] }, selected: false }));
    expect(withAff).toContain('Деньги → Люди');
  });
});

describe('И5: находки ревью (виды)', () => {
  it('связь с удалённым шагом в редакторе — отмечена «шаг удалён» и снимается', async () => {
    const { SideNodeEditorView } = await import('./layers-ui.js');
    const node = { id: 'side:1', layer: 'finance' as const, label: 'x', links: ['SENIOR'], affects: [], x: 0, y: 0 };
    const e = renderToStaticMarkup(createElement(SideNodeEditorView, { node, stations: [{ id: 'LATE' }], onChange: () => {}, onRemove: () => {} }));
    expect(e).toMatch(/node-layers__item--gone"><input type="checkbox" checked=""\/>SENIOR · шаг удалён/);
  });

  it('возврат через скрытые — отметка «↺ возврат через N» на узле', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, { id: 'A', params: '', view: FLOW, selected: false, loopVia: 2 }));
    expect(html).toContain('↺ возврат через 2');
  });

  it('обёртки вкладок не притворяются элементами списка вкладок', async () => {
    const { DesignerTabsView } = await import('./DesignerPanel.js');
    const html = renderToStaticMarkup(createElement(DesignerTabsView, { active: 'flow', figures: {}, onSelect: () => {}, extra: [], onToggleExtra: () => {} }));
    expect(html).toMatch(/<div role="presentation" class="dtab-wrap/);
  });
});

describe('И6: вёрстка и связи', () => {
  it('сток и источник — по центру соседей; сохранённые позиции не трогаются', async () => {
    const { centerEnds } = await import('./DesignerPanel.js');
    const layout = { nodes: [
      { id: 'SRC', position: { x: 0, y: 40 } }, { id: 'A', position: { x: 300, y: 200 } },
      { id: 'B', position: { x: 600, y: 100 } }, { id: 'C', position: { x: 600, y: 300 } }, { id: 'SINK', position: { x: 900, y: 40 } },
    ], edges: [{ source: 'SRC', target: 'A' }, { source: 'B', target: 'SINK' }, { source: 'C', target: 'SINK' }] };
    const out = centerEnds(layout, {});
    expect(out.nodes.find((n) => n.id === 'SINK')!.position).toEqual({ x: 900, y: 200 });
    expect(out.nodes.find((n) => n.id === 'SRC')!.position).toEqual({ x: 0, y: 200 });
    const kept = centerEnds(layout, { SINK: { x: 900, y: 40 } });
    expect(kept.nodes.find((n) => n.id === 'SINK')!.position).toEqual({ x: 900, y: 40 });
  });

  it('инструмент вкладки — значок из названия, без второго «🛠»', async () => {
    const { DesignerTopBarView } = await import('./DesignerPanel.js');
    const html = renderToStaticMarkup(createElement(DesignerTopBarView, { tab: 'flow', bottom: null, onBottom: () => {}, onSelectTool: () => {}, message: null, numbers: null, issues: null }));
    expect(html).not.toContain('🛠');
    expect(html).toMatch(/dtool__label">Пороги потока</);
  });
});

describe('UX-аудит 06.11: имя шага — заголовок узла', () => {
  it('названный шаг: сначала имя, код — после; без имени — только код', () => {
    const named = renderToStaticMarkup(createElement(LensNodeView, { id: 'S2', label: 'Проверка', params: 'τ=1', view: undefined, selected: false }));
    expect(named).toMatch(/class="lensnode__head lensnode__head--named"><span class="lensnode__title" title="Проверка">Проверка<\/span><span class="lensnode__id">S2<\/span>/);
    const bare = renderToStaticMarkup(createElement(LensNodeView, { id: 'S2', params: 'τ=1', view: undefined, selected: false }));
    expect(bare).toMatch(/class="lensnode__head"><span class="lensnode__id">S2<\/span>/);
  });
});

describe('С4 (хвост): причина ожидания на узле холста — ссылка в карточку', () => {
  it('строка линзы с ref рисуется кнопкой-ссылкой (nodrag), без ref — текстом', () => {
    const view = { accent: 'warn', lines: [{ label: 'ждут, потому что', value: 'нет в смене 62%', ref: 't-wait-cause' }, { label: 'загрузка ρ', value: '40%' }], dots: [] } as unknown as LensView;
    const h = renderToStaticMarkup(createElement(LensNodeView, { id: 'S2', params: 'τ=1', view, selected: false }));
    expect(h).toMatch(/<dd><button type="button" class="reflink nodrag" data-ref="t-wait-cause"[^>]*>нет в смене 62%<\/button><\/dd>/);
    expect(h).toMatch(/<dd>40%<\/dd>/);
  });
});

describe('UX-аудит 07.11: «＋ шаг после» прямо на холсте', () => {
  const mk = (selected: boolean, onAddAfter?: () => void) => renderToStaticMarkup(createElement(LensNodeView, {
    id: 'B', label: 'Сборка', params: 'τ=1', view: FLOW, selected, ...(onAddAfter ? { onAddAfter } : {}),
  }));
  it('у выбранного узла — кнопка; не тащит узел (nodrag); подписана по шагу', () => {
    const html = mk(true, () => {});
    expect(html).toMatch(/<button[^>]*class="lensnode__add nodrag"[^>]*>＋ шаг после<\/button>/);
    expect(html).toContain('aria-label="добавить шаг после Сборка"');
  });
  it('у невыбранного — нет; без обработчика — нет', () => {
    expect(mk(false, () => {})).not.toContain('lensnode__add');
    expect(mk(true)).not.toContain('lensnode__add');
  });
});
