/**
 * The layer mechanism at the store and screen level: projection onto the same id,
 * the red zone from the config, key nodes, orphaned values of a removed
 * node, layers in the JSON export, rings and cards.
 *
 * Pure layer logic — `logic/layers/layers.test.ts`, the Dexie migration —
 * `db-migration.test.ts`. Here — the junction of logic with the store and the view.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore } from '../../sandbox-store.js';
import { sandboxLayout } from '../SandboxPanel.js';
import { layerKey, type LayerId, type LayerInput, type StationMetrics } from '../../logic/layers/types.js';
import { DEFAULT_LAYERS_CONFIG } from '../../logic/layers/config.js';
import { projectToCanvas } from '../../logic/layers/values.js';
import { LAYERS, layerById } from '../../logic/layers/registry.js';
import { canvasLayerData, decorateNodes, ringSegments } from '../../logic/layers/view.js';
import { DEFAULT_ECONOMICS } from '../../logic/economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../../logic/sandbox.js';
import { LayerRing, LayerSectionsView } from './layers-ui.js';

/** Reset of the network + layers: `reset()` (the reset button) does NOT touch layer values. */
function fresh(): void {
  useSandboxStore.getState().reset();
  useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft' });
}

const ON_BOTH: Record<LayerId, boolean> = { flow: true, finance: true, opsec: false, monitoring: false, cyber: false, legal: false, systems: false, people: false };

function chain(n: number): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: Array.from({ length: n }, (_, i) => ({
      id: `S${i + 1}`, serviceMean: 1, serviceCv: 1, servers: 1,
      out: [{ to: i + 1 < n ? `S${i + 2}` : SANDBOX_SINK, prob: 1 }],
    })),
  };
}

function input(stations: StationMetrics[] | null, over: Partial<LayerInput> = {}): LayerInput {
  return {
    systemId: 'sys', net: chain(5), stations, bottleneckId: null, window: 100,
    economics: DEFAULT_ECONOMICS, values: {}, config: DEFAULT_LAYERS_CONFIG, ...over,
  };
}

const m = (id: string, rho: number, lq = 0): StationMetrics => ({ id, rho, lq, wq: 0, served: 100 });
/** S1 is overloaded and has the longest queue (red in both layers), S2 — only ρ. */
const RUN = [m('S1', 0.9, 8), m('S2', 0.88, 0.1), m('S3', 0.3, 0.2), m('S4', 0.2, 0.1), m('S5', 0.1, 0)];

describe('проекция на тот же id — через стор', () => {
  beforeEach(() => fresh());

  it('значение, записанное на узел, видно на нём и только на нём', () => {
    const st = useSandboxStore.getState();
    st.setLayerField('finance', 'S1', 'unitCost', 7);
    const { layerValues, systemId } = useSandboxStore.getState();
    expect(projectToCanvas(layerValues, systemId, 'finance')).toEqual({ S1: { unitCost: 7 } });
    expect(projectToCanvas(layerValues, systemId, 'flow')).toEqual({});
  });

  it('инспектор узла показывает ЕГО значение, соседний — цену сети', () => {
    const net = chain(2);
    const values = { [layerKey('sys', 'finance', 'S2')]: { unitCost: 7 } };
    const onS2 = renderToStaticMarkup(createElement(LayerSectionsView, {
      input: input(null, { net, values }), nodeId: 'S2', active: 'finance', layersOn: ON_BOTH, onField: () => {},
    }));
    const onS1 = renderToStaticMarkup(createElement(LayerSectionsView, {
      input: input(null, { net, values }), nodeId: 'S1', active: 'finance', layersOn: ON_BOTH, onField: () => {},
    }));
    expect(onS2).toMatch(/<input[^>]*value="7"/);
    expect(onS1).not.toMatch(/<input[^>]*value="7"/);
    // the inherited price is a placeholder in an EMPTY field, not a value: otherwise "own" cannot be told from "network"
    expect(onS1).toMatch(new RegExp(`<input[^>]*placeholder="${DEFAULT_ECONOMICS.costPerVisit} \\(сеть\\)"[^>]*value=""`));
  });

  it('слои не двигают узлы: позиции и id на холсте те же в любом слое', () => {
    const net = chain(5);
    const layout = sandboxLayout(net, null, {});
    const a = decorateNodes(layout.nodes, canvasLayerData(input(RUN, { net }), ON_BOTH, true), 'flow');
    const b = decorateNodes(layout.nodes, canvasLayerData(input(RUN, { net }), { ...ON_BOTH, finance: false }, false), 'finance');
    expect(a.map((n) => [n.id, n.position])).toEqual(layout.nodes.map((n) => [n.id, n.position]));
    expect(b.map((n) => [n.id, n.position])).toEqual(layout.nodes.map((n) => [n.id, n.position]));
  });
});

describe('красная зона — функция слоя, порог из конфига', () => {
  it('Поток: ρ=0.88 красный при пороге 0.85 и НЕ красный при 0.9 из конфига', () => {
    const flow = layerById('flow')!;
    expect(flow.zone(input(RUN), 'S2')).toBe('red');
    const cfg = { ...DEFAULT_LAYERS_CONFIG, flow: { rhoRed: 0.9, rhoWarn: 0.7 } };
    expect(flow.zone(input(RUN, { config: cfg }), 'S2')).toBe('warn');
  });

  it('без прогона кольцо серое (none), а не зелёное', () => {
    const segs = ringSegments(input(null), ON_BOTH, 'S1');
    expect(segs.map((s) => s.zone)).toEqual(['none', 'none']);
  });

  it('порог в сторе меняется инструментом слоя', () => {
    useSandboxStore.getState().setLayersConfig({ flow: { rhoRed: 0.95, rhoWarn: 0.8 } });
    expect(useSandboxStore.getState().layersConfig.flow.rhoRed).toBe(0.95);
    useSandboxStore.getState().setLayersConfig({ flow: DEFAULT_LAYERS_CONFIG.flow });
  });
});

describe('ключевые узлы в режиме «Все слои»', () => {
  it('N=3 при двух включённых слоях → порог 2: ключевой только узел, красный в ОБОИХ', () => {
    const d = canvasLayerData(input(RUN), ON_BOTH, true);
    expect(d.threshold).toBe(2);
    expect(Object.keys(d.key)).toEqual(['S1']);
    expect(d.key['S1']!.sort()).toEqual(['finance', 'flow']);
  });

  it('выключили Финансы → порог 1: ключевые все красные по Потоку', () => {
    const d = canvasLayerData(input(RUN), { ...ON_BOTH, finance: false }, true);
    expect(d.threshold).toBe(1);
    expect(Object.keys(d.key).sort()).toEqual(['S1', 'S2']);
  });

  it('режим выключен — ключевых нет, кольца есть', () => {
    const d = canvasLayerData(input(RUN), ON_BOTH, false);
    expect(d.key).toEqual({});
    expect(d.rings['S1']!.map((s) => s.zone)).toEqual(['red', 'red']);
  });

  it('«скоро»-слой не включается и в кольце не бывает', () => {
    useSandboxStore.getState().toggleLayer('legal');
    expect(useSandboxStore.getState().layersOn.legal).toBe(false);
    const segs = ringSegments(input(RUN), { ...ON_BOTH, legal: true, opsec: true }, 'S1');
    expect(segs.map((s) => s.layer)).toEqual(['flow', 'finance']);
  });
});

describe('удалённый узел: значения отсекаются, undo возвращает', () => {
  beforeEach(() => fresh());

  it('новая станция с тем же id НЕ получает чужих цен', () => {
    const st = useSandboxStore.getState();
    st.addStation('S1');
    expect(useSandboxStore.getState().net.stations.map((s) => s.id)).toEqual(['S1', 'S2']);
    st.setLayerField('finance', 'S2', 'failureCost', 500);
    useSandboxStore.getState().removeStation('S2');
    useSandboxStore.getState().addStation('S1');
    const s = useSandboxStore.getState();
    // a removed id is not reused — the new station is S3, and neither S2 nor it has a price
    expect(s.net.stations.map((x) => x.id)).toEqual(['S1', 'S3']);
    expect(projectToCanvas(s.layerValues, s.systemId, 'finance')['S2']).toBeUndefined();
    // values of a removed node hang nowhere: only undo (the snapshot) can bring them back
    expect(Object.keys(projectToCanvas(s.layerValues, s.systemId, 'finance'))).toEqual([]);
  });

  it('откат удаления возвращает значения на узел', () => {
    const st = useSandboxStore.getState();
    st.addStation('S1');
    st.setLayerField('finance', 'S2', 'failureCost', 500);
    useSandboxStore.getState().removeStation('S2');
    useSandboxStore.getState().undo();
    const s = useSandboxStore.getState();
    expect(s.net.stations.map((x) => x.id)).toContain('S2');
    expect(projectToCanvas(s.layerValues, s.systemId, 'finance')).toEqual({ S2: { failureCost: 500 } });
  });
});

describe('слои едут в JSON-выгрузке', () => {
  beforeEach(() => fresh());

  it('экспорт → импорт сохраняет значения слоёв на тех же узлах', () => {
    useSandboxStore.getState().setLayerField('finance', 'S1', 'approvalLimit', 1000);
    const text = useSandboxStore.getState().exportJson();
    expect(JSON.parse(text).layers).toEqual({ finance: { S1: { approvalLimit: 1000 } } });
    useSandboxStore.getState().setLayerField('finance', 'S1', 'approvalLimit', undefined);
    useSandboxStore.getState().importJson(text);
    const s = useSandboxStore.getState();
    expect(projectToCanvas(s.layerValues, s.systemId, 'finance')).toEqual({ S1: { approvalLimit: 1000 } });
  });

  it('битые слои (01.10: «всё или ничего» → локально) — сеть и годные значения загружены, битое отброшено и названо', () => {
    useSandboxStore.getState().setLayerField('finance', 'S1', 'unitCost', 3);
    const good = JSON.parse(useSandboxStore.getState().exportJson());
    const bad = JSON.stringify({ ...good, layers: { magic: { S1: { x: 1 } }, finance: { S1: { unitCost: 3, junk: null } } } });
    useSandboxStore.getState().importJson(bad);
    const s = useSandboxStore.getState();
    expect(s.message).toContain('📥 Импорт: сеть загружена');
    expect(s.message).toContain('⚠ Слои: не загружено 2 — неизвестный слой «magic»; «finance/S1.junk»: значение не число/строка/да-нет');
    expect(projectToCanvas(s.layerValues, s.systemId, 'finance')).toEqual({ S1: { unitCost: 3 } });
    // an unreadable layer structure is still refused as a whole, the network is untouched
    const before = s.net;
    useSandboxStore.getState().importJson(JSON.stringify({ ...good, layers: [1] }));
    expect(useSandboxStore.getState().message).toContain('⛔ Импорт отклонён');
    expect(useSandboxStore.getState().net).toBe(before);
  });

  it('без значений слоёв выгрузка сети прежняя, без поля layers', () => {
    expect('layers' in JSON.parse(useSandboxStore.getState().exportJson())).toBe(false);
  });
});

describe('вид: кольцо и карточки', () => {
  it('кольцо — по сегменту на слой, цвет = состояние слоя на узле', () => {
    const segs = ringSegments(input(RUN), ON_BOTH, 'S3');
    const html = renderToStaticMarkup(createElement(LayerRing, { segments: segs, active: 'flow' }));
    const rects = [...html.matchAll(/data-layer="(\w+)" data-zone="(\w+)"/g)].map((x) => [x[1], x[2]]);
    expect(rects).toEqual([['flow', 'ok'], ['finance', segs[1]!.zone]]);
    expect(html).toContain('Поток: норма');
  });

  it('нет включённых слоёв — кольца нет', () => {
    expect(renderToStaticMarkup(createElement(LayerRing, { segments: [], active: 'flow' }))).toBe('');
  });

  it('сводка слоя «Поток» — не меньше двух цифр (их показывает вкладка слоя)', () => {
    expect(layerById('flow')!.summary(input(RUN)).length).toBeGreaterThanOrEqual(2);
  });

  it('слот «Юр» есть и помечен «скоро» в секциях инспектора; компактный инспектор его прячет', () => {
    const legal = LAYERS.find((l) => l.id === 'legal')!;
    expect(legal.status).toBe('soon');
    const props = { input: input(RUN), nodeId: 'S1', active: null, layersOn: ON_BOTH, onField: () => {} };
    const html = renderToStaticMarkup(createElement(LayerSectionsView, props));
    const sec = html.slice(html.indexOf('data-layer="legal"'));
    expect(sec.slice(0, sec.indexOf('</summary>'))).toContain('скоро');
    expect(renderToStaticMarkup(createElement(LayerSectionsView, { ...props, hideSoon: true }))).not.toContain('data-layer="legal"');
  });
});

describe('блок 2: вкладки слоёв — слои не наслаиваются', () => {
  it('во вкладке слоя на холсте включён только он; в «Сводке» — все активные; в «Правилах»/«Факте» — ни одного', async () => {
    const { layersOnFor } = await import('./designer-tabs.js');
    const on = (t: Parameters<typeof layersOnFor>[0]) => Object.entries(layersOnFor(t)).filter(([, v]) => v).map(([k]) => k).sort();
    expect(on('flow')).toEqual(['flow']);
    expect(on('people')).toEqual(['people']);
    expect(on('summary')).toEqual(['cyber', 'finance', 'flow', 'people', 'systems']);
    expect(on('rules')).toEqual([]);
    expect(on('fact')).toEqual([]);
  });

  it('у вкладки не больше трёх цифр; «Факт по данным» говорит, собрана ли сеть из лога', async () => {
    const { tabFigures, DESIGNER_TABS } = await import('./designer-tabs.js');
    const { buildLayerInput } = await import('../../logic/layers/view.js');
    const st = useSandboxStore.getState();
    const input = buildLayerInput({ systemId: st.systemId, net: st.net, result: st.result, warmup: st.warmup, horizon: st.horizon, economics: st.economics, layerValues: st.layerValues, layersConfig: st.layersConfig, bound: { finance: {}, errors: [] } } as never);
    for (const t of DESIGNER_TABS) expect(tabFigures(t.id, input, st.net, 0).length).toBeLessThanOrEqual(3);
    expect(tabFigures('fact', input, st.net, 0)).toEqual([{ label: 'из лога', value: 'нет' }]);
    const withLog = { ...st.net, provenance: { kind: 'log-import' as const, records: 1200, window: { from: 0, to: 1 }, stations: [], assumptions: ['a', 'b'], diagnoses: [] } };
    expect(tabFigures('fact', input, withLog, 0)).toEqual([{ label: 'записей лога', value: '1200' }, { label: 'допущений', value: '2' }]);
  });

  it('инспектор: раскрыта только секция активного слоя; без слоя — ни одна; «скоро» скрыты', async () => {
    const { LayerSectionsView } = await import('./layers-ui.js');
    const { buildLayerInput } = await import('../../logic/layers/view.js');
    const st = useSandboxStore.getState();
    const input = buildLayerInput({ systemId: st.systemId, net: st.net, result: st.result, warmup: st.warmup, horizon: st.horizon, economics: st.economics, layerValues: st.layerValues, layersConfig: st.layersConfig, bound: { finance: {}, errors: [] } } as never);
    const id = st.net.stations[0]!.id;
    const html = (active: 'people' | null) => renderToStaticMarkup(createElement(LayerSectionsView, { input, nodeId: id, active, layersOn: st.layersOn, onField: () => {}, hideSoon: true }));
    expect((html('people').match(/ open=""/g) ?? []).length).toBe(1);
    expect(html('people')).toMatch(/<details class="panel layer-sec" open="" data-layer="people"/);
    expect(html(null)).not.toContain(' open=""');
    expect(html(null)).not.toContain('data-layer="opsec"'); // "coming soon" is hidden; the cyber layer is an active layer;
  });
});

describe('блок 2, ревью: разводка вкладок на холст (M5) и данные потока только в «Потоке»/«Сводке» (H1)', () => {
  it('canvasArgsFor: слой — только он, без сквозного вида; «Сводка» — сквозной вид без выделенного слоя; данные потока — только «Поток» и «Сводка»', async () => {
    const { canvasArgsFor } = await import('./designer-tabs.js');
    const on = (t: Parameters<typeof canvasArgsFor>[0]) => Object.entries(canvasArgsFor(t).on).filter(([, v]) => v).map(([k]) => k).sort();
    expect(canvasArgsFor('flow')).toMatchObject({ allLayers: false, active: 'flow', flowView: true });
    expect(on('flow')).toEqual(['flow']);
    expect(canvasArgsFor('finance')).toMatchObject({ allLayers: false, active: 'finance', flowView: false });
    expect(canvasArgsFor('people')).toMatchObject({ allLayers: false, active: 'people', flowView: false });
    expect(canvasArgsFor('summary')).toMatchObject({ allLayers: true, active: null, flowView: true });
    expect(canvasArgsFor('rules')).toMatchObject({ allLayers: false, active: null, flowView: false });
    expect(on('rules')).toEqual([]);
    expect(canvasArgsFor('fact')).toMatchObject({ allLayers: false, active: null, flowView: false });
    expect(canvasArgsFor('flow')).toBe(canvasArgsFor('flow')); // stable for useMemo
  });

  it('decorateNodes передаёт узлу выделенный слой (или null) и флаг данных потока', () => {
    const st = useSandboxStore.getState();
    const layout = sandboxLayout(st.net, null, {});
    const data = { rings: {}, key: {} };
    const a = decorateNodes(layout.nodes, data, null, false).find((n) => n.type === 'sand')!;
    expect(a.data).toMatchObject({ active: null, flowView: false });
    const b = decorateNodes(layout.nodes, data, 'flow').find((n) => n.type === 'sand')!;
    expect(b.data).toMatchObject({ active: 'flow', flowView: true });
  });
});
