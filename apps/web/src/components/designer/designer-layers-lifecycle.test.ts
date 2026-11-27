/**
 * LIFE CYCLE OF LAYER VALUES — regression tests.
 *
 * Each test is a reproduction turned into a lock: it failed before the fix.
 * Dexie is real (fake-indexeddb), because two findings lived in storage
 * itself: a deleted network resurrected its values, and a draft was written to disk.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore, UNDO_MAX } from '../../sandbox-store.js';
import { db } from '../../db.js';
import { projectToCanvas } from '../../logic/layers/values.js';
import { DEFAULT_LAYERS_CONFIG } from '../../logic/layers/config.js';
import { layerById } from '../../logic/layers/registry.js';
import { buildLayerInput, ringSegments } from '../../logic/layers/view.js';
import { DEFAULT_ECONOMICS } from '../../logic/economics.js';
import { SANDBOX_SINK, SANDBOX_PRESETS as PRESETS, type SandboxNet } from '../../logic/sandbox.js';
import type { LayerId, LayerInput, StationMetrics } from '../../logic/layers/types.js';
import { LayerRing, flowConfigPatch } from './layers-ui.js';
import { CURATED } from '@ops/tasks';
import { fullConfig } from '@ops/solver';

const S = () => useSandboxStore.getState();
const fin = () => projectToCanvas(S().layerValues, S().systemId, 'finance');
const ids = () => S().net.stations.map((s) => s.id);
/** Let the Dexie write microtasks finish (the write is not awaited). */
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5)); };
const rows = async (systemId: string): Promise<string[]> =>
  (await db.layerValues.where('systemId').equals(systemId).toArray()).map((r) => `${r.targetId}=${JSON.stringify(r.fields)}`).sort();

async function fresh(): Promise<void> {
  S().reset();
  useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [] });
  await db.layerValues.clear();
  await db.sandboxNets.clear();
}

describe('значения не садятся на новый узел с тем же id — все пути исчезновения узла', () => {
  beforeEach(fresh);

  it('A: полный стек отката — откат ЧУЖОЙ правки не возвращает значения удалённому узлу', () => {
    S().addStation(null); S().addStation(null); // S1,S2,S3
    for (let i = 0; i < UNDO_MAX + 2; i++) S().setSource({ lambda: 0.3 + i * 0.001 });
    expect(S().undoStack.length).toBe(UNDO_MAX);
    S().setLayerField('finance', 'S2', 'unitCost', 777);
    S().removeStation('S2');
    S().setSource({ lambda: 0.9 });
    S().undo(); // only λ was undone — S2 is still removed
    expect(ids()).not.toContain('S2');
    expect(fin()['S2']).toBeUndefined();
    S().addStation(null); // a removed id is not reused — the new station is S4
    expect(ids()).not.toContain('S2');
    expect(ids()).toContain('S4');
    expect(fin()['S2']).toBeUndefined();
    expect(fin()['S4']).toBeUndefined();
  });

  it('B: откат ДОБАВЛЕНИЯ убирает узел — значения уходят в сироты, новый узел их не получает', () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 555);
    S().undo();
    expect(ids()).toEqual(['S1']);
    expect(fin()['S2']).toBeUndefined();
    S().addStation(null);
    // undo does not roll back the counter — the new station is S3, not S2
    expect(ids()).toEqual(['S1', 'S3']);
    expect(fin()['S2']).toBeUndefined();
    expect(fin()['S3']).toBeUndefined();
  });

  it('разборка параллели: значения ветки не переходят на ветку, собранную заново', () => {
    S().addStation(null);
    S().makeParallel('S2', 2);
    const branch = ids().find((x) => x !== 'S1' && x !== 'S2')!;
    S().setLayerField('finance', branch, 'unitCost', 11);
    S().unmakeParallel();
    expect(fin()[branch]).toBeUndefined();
    S().makeParallel('S2', 2);
    expect(ids()).toContain(branch);
    expect(fin()[branch]).toBeUndefined();
  });

  it('D: сироты не переживают «↺ Сброс» и не садятся на узел другой сети', () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 999);
    S().removeStation('S2');
    S().reset();
    expect(S().layerUndo).toEqual([]);
    S().addStation(null); S().setSource({ lambda: 0.4 });
    S().undo();
    expect(fin()['S2']).toBeUndefined();
  });

  it('откат удаления (сразу и через другие правки) возвращает значения ТОМУ ЖЕ узлу', () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 5);
    S().removeStation('S2');
    S().setSource({ lambda: 0.45 });
    S().undo(); // λ
    S().undo(); // removal
    expect(ids()).toContain('S2');
    expect(fin()).toEqual({ S2: { unitCost: 5 } });
  });
});

describe('новая сеть — новая система (черновик)', () => {
  beforeEach(fresh);

  it('C: пресет из сохранённой сети — черновик; сохранённая система на диске цела', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 42);
    await S().saveNet('Моя');
    S().applyPreset(PRESETS[0]!.id);
    expect(S().systemId).toBe('draft');
    expect(fin()).toEqual({});
    S().setLayerField('finance', S().net.stations[0]!.id, 'unitCost', 1);
    await settle();
    expect(await rows('net:Моя')).toEqual(['S1={"unitCost":42}']);
  });

  it('F: импорт JSON без слоёв — значения прежней сети на импортированную не переезжают', () => {
    S().setLayerField('finance', 'S1', 'unitCost', 13);
    const obj = JSON.parse(S().exportJson());
    delete obj.layers;
    S().importJson(JSON.stringify(obj));
    expect(fin()).toEqual({});
  });

  it('импорт с меньшим набором слоёв ЗАМЕНЯЕТ значения, а не сливает', () => {
    S().addStation(null);
    S().setLayerField('finance', 'S1', 'unitCost', 1);
    S().setLayerField('finance', 'S2', 'unitCost', 2);
    const obj = JSON.parse(S().exportJson());
    obj.layers = { finance: { S1: { unitCost: 9 } } };
    S().importJson(JSON.stringify(obj));
    expect(fin()).toEqual({ S1: { unitCost: 9 } });
  });

  it('E: значения удалённого узла в выгрузку не попадают', () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 1);
    S().removeStation('S2');
    const j = JSON.parse(S().exportJson());
    expect(j.layers).toBeUndefined();
  });
});

describe('хранилище: Dexie v5', () => {
  beforeEach(fresh);

  it('черновик на диск не пишется — его сеть тоже не сохраняется', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 3);
    await settle();
    expect(await db.layerValues.count()).toBe(0);
  });

  it('сохранение сети переносит значения в её систему и пишет их на диск', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 3);
    await S().saveNet('A');
    await settle();
    expect(S().systemId).toBe('net:A');
    expect(await rows('net:A')).toEqual(['S1={"unitCost":3}']);
  });

  it('G: удалённая сеть не воскрешает значения в новой сети с тем же именем', async () => {
    S().addStation(null); S().addStation(null);
    S().setLayerField('finance', 'S3', 'unitCost', 333);
    await S().saveNet('A');
    await settle();
    await S().deleteNet('A');
    await settle();
    expect(await rows('net:A')).toEqual([]);
    S().reset();
    await S().saveNet('A');
    await settle();
    await S().loadNet('A');
    await settle();
    expect(fin()).toEqual({});
  });

  it('удаление ТЕКУЩЕЙ сохранённой сети оставляет значения на холсте черновиком', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 4);
    await S().saveNet('Д');
    S().setLayerField('finance', 'S1', 'unitCost', 6); // the edit is already in the saved system
    await S().deleteNet('Д');
    expect(S().systemId).toBe('draft');
    expect(fin()).toEqual({ S1: { unitCost: 6 } });
    expect(await rows('net:Д')).toEqual([]);
  });

  it('пересохранение под тем же именем заменяет значения, а не накладывает', async () => {
    S().addStation(null);
    S().setLayerField('finance', 'S1', 'unitCost', 1);
    S().setLayerField('finance', 'S2', 'unitCost', 2);
    await S().saveNet('B');
    await settle();
    S().reset(); // a draft, no values
    S().setLayerField('finance', 'S1', 'unitCost', 7);
    await S().saveNet('B');
    await settle();
    expect(await rows('net:B')).toEqual(['S1={"unitCost":7}']);
  });

  it('загрузка сохранённой сети переключает систему и поднимает значения с диска', async () => {
    S().setLayerField('finance', 'S1', 'approvalLimit', 100);
    await S().saveNet('C');
    await settle();
    S().reset();
    useSandboxStore.setState({ layerValues: {} }); // "after a reload": no memory
    await S().loadNet('C');
    await settle();
    expect(S().systemId).toBe('net:C');
    expect(fin()).toEqual({ S1: { approvalLimit: 100 } });
  });
});

describe('слои: логика, закреплённая ревью', () => {
  const chain = (n: number): SandboxNet => ({
    source: { lambda: 0.5, cv: 1 },
    stations: Array.from({ length: n }, (_, i) => ({
      id: `S${i + 1}`, serviceMean: 1, serviceCv: 1, servers: 1,
      out: [{ to: i + 1 < n ? `S${i + 2}` : SANDBOX_SINK, prob: 1 }],
    })),
  });
  const m = (id: string, rho: number, lq: number): StationMetrics => ({ id, rho, lq, wq: 0, served: 100 });
  const inp = (stations: StationMetrics[], over: Partial<LayerInput> = {}): LayerInput => ({
    systemId: 'sys', net: chain(stations.length), stations, bottleneckId: null, window: 100,
    economics: DEFAULT_ECONOMICS, values: {}, config: DEFAULT_LAYERS_CONFIG, ...over,
  });

  it('узкое место — по записи (bySeries), как в Конструкторе', () => {
    const result = { perStation: [], agreement: { bySeries: 'S2', byAggregate: 'S1' } } as never;
    const i = buildLayerInput({
      systemId: 's', net: chain(2), result, warmup: 0, horizon: 10,
      economics: DEFAULT_ECONOMICS, layerValues: {}, layersConfig: DEFAULT_LAYERS_CONFIG,
    });
    expect(i.bottleneckId).toBe('S2');
  });

  it('I: одинаковые узлы — одинаковая зона Финансов', () => {
    const i = inp([m('S1', 0.5, 1), m('S2', 0.5, 1), m('S3', 0.5, 1)]);
    const z = ['S1', 'S2', 'S3'].map((id) => layerById('finance')!.zone(i, id));
    // equal — and all the MOST expensive: all are red, not "equally not red"
    expect(z).toEqual(['red', 'red', 'red']);
  });

  it('K: NaN в прогоне не отнимает красную зону у самого дорогого', () => {
    const i = inp([m('S1', 0.5, Number.NaN), m('S2', 0.5, 5), m('S3', 0.5, 1)]);
    expect(layerById('finance')!.zone(i, 'S2')).toBe('red');
    expect(layerById('finance')!.zone(i, 'S1')).not.toBe('red');
  });

  it('порог «внимание» не теряется при правке порога «красной»', () => {
    const cfg = { ...DEFAULT_LAYERS_CONFIG, flow: { rhoRed: 0.85, rhoWarn: 0.6 } };
    expect(flowConfigPatch(cfg, { rhoRed: 0.9 }).flow).toEqual({ rhoRed: 0.9, rhoWarn: 0.6 });
    expect(flowConfigPatch(cfg, { keyNodeMinRed: 2 })).toEqual({ keyNodeMinRed: 2, flow: cfg.flow });
  });
});

describe('кольцо: геометрия', () => {
  const on: Record<LayerId, boolean> = { flow: true, finance: true, opsec: false, monitoring: false, cyber: false, legal: false, systems: false, people: false };
  const segs = ringSegments({
    systemId: 's', net: { source: { lambda: 1, cv: 1 }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] },
    stations: null, bottleneckId: null, window: null, economics: DEFAULT_ECONOMICS, values: {}, config: DEFAULT_LAYERS_CONFIG,
  }, on, 'S1');

  it('сегменты не накладываются: каждый короче контура и со своим сдвигом', () => {
    const html = renderToStaticMarkup(createElement(LayerRing, { segments: segs, active: 'flow' }));
    const dash = [...html.matchAll(/stroke-dasharray="([\d.]+) ([\d.]+)"/g)].map((x) => Number(x[1]));
    const off = [...html.matchAll(/stroke-dashoffset="(-?[\d.]+)"/g)].map((x) => Number(x[1]));
    expect(dash).toHaveLength(2);
    for (const d of dash) expect(d).toBeLessThan(50);
    expect(new Set(off).size).toBe(2);
  });

  it('сегмент активного слоя толще остальных', () => {
    const html = renderToStaticMarkup(createElement(LayerRing, { segments: segs, active: 'finance' }));
    const w = Object.fromEntries([...html.matchAll(/data-layer="(\w+)"[^>]*stroke-width="(\d+)"/g)].map((x) => [x[1], Number(x[2])]));
    expect(w['finance']).toBeGreaterThan(w['flow']!);
  });
});

describe('повторное ревью Ф-П2: значения ведут себя как сеть, откат несёт снимок слоёв', () => {
  beforeEach(fresh);

  it('R1: несохранённые правки на диск не пишутся — после загрузки у нового узла нет чужих цен', async () => {
    await S().saveNet('A'); // S1
    S().addStation(null); // S2 — the network is not re-saved
    S().setLayerField('finance', 'S2', 'unitCost', 222);
    await settle();
    expect(await rows('net:A')).toEqual([]);
    S().reset();
    await S().loadNet('A');
    expect(ids()).toEqual(['S1']);
    expect(fin()).toEqual({});
    S().addStation(null);
    expect(fin()['S2']).toBeUndefined();
  });

  it('R1: значения на диске для узлов, которых нет в сохранённой сети, при загрузке отсекаются', async () => {
    await S().saveNet('A');
    await db.layerValues.put({ key: 'net%3AA|finance|S9', systemId: 'net:A', layerId: 'finance', targetId: 'S9', fields: { unitCost: 9 }, ts: 1 });
    S().reset(); // loading from ANOTHER system: the load itself must cut values off, not the subscription
    await S().loadNet('A');
    expect(fin()).toEqual({});
  });

  it('R2: пресет → «↶» возвращает черновику его значения', () => {
    S().setLayerField('finance', 'S1', 'unitCost', 5);
    S().applyPreset(PRESETS[0]!.id);
    expect(fin()).toEqual({});
    S().undo();
    expect(S().systemId).toBe('draft');
    expect(fin()).toEqual({ S1: { unitCost: 5 } });
  });

  it('R3: «📂» → «↶» возвращает черновую сеть в систему черновика, сохранённое на диске цело', async () => {
    S().addStation(null); S().addStation(null);
    S().setLayerField('finance', 'S3', 'unitCost', 333);
    await S().saveNet('A');
    await settle();
    S().reset();
    await S().loadNet('A');
    S().undo();
    expect(S().systemId).toBe('draft');
    expect(ids()).toEqual(['S1']);
    expect(await rows('net:A')).toEqual(['S3={"unitCost":333}']);
    S().setLayerField('finance', 'S1', 'unitCost', 1); // an edit of the draft does not go into another system
    await settle();
    expect(await rows('net:A')).toEqual(['S3={"unitCost":333}']);
  });

  it('R4: пресет → «↶» → «💾» под тем же именем сохраняет значения сети, а не стирает', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 42);
    await S().saveNet('M');
    const presets = (await import('../../logic/sandbox.js')).SANDBOX_PRESETS;
    S().applyPreset(presets[0]!.id);
    S().undo();
    expect(S().systemId).toBe('net:M');
    await S().saveNet('M');
    await settle();
    expect(await rows('net:M')).toEqual(['S1={"unitCost":42}']);
  });

  it('«↶» чужой правки сети не отменяет правки слоёв, сделанные после неё', () => {
    S().setLayerField('finance', 'S1', 'unitCost', 3); // this value will get into the snapshot
    S().setSource({ lambda: 0.4 });
    S().setLayerField('finance', 'S1', 'unitCost', 8);
    S().undo(); // undo of λ — the snapshot knows 3, but the live node keeps 8
    expect(fin()).toEqual({ S1: { unitCost: 8 } });
  });

  it('сохранение и удаление сети не ломают откат удаления узла', async () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 2);
    S().removeStation('S2');
    await S().saveNet('Z');
    S().undo();
    expect(ids()).toContain('S2');
    expect(fin()['S2']).toEqual({ unitCost: 2 });
  });

  it('сеть задачи пересобирается из условия — значения добавленных узлов отсекаются', () => {
    const task = CURATED[0]!;
    S().loadFromTask(task, fullConfig(task));
    expect(S().systemId).toBe(`task:${task.id}`);
    const before = ids();
    S().addStation(null);
    const added = ids().find((x) => !before.includes(x))!;
    S().setLayerField('finance', added, 'unitCost', 77);
    S().setLayerField('finance', before[0]!, 'unitCost', 5);
    S().reset(); // left for the draft: on return the task load itself must cut values off
    S().loadFromTask(task, fullConfig(task)); // the same task again: the added node is gone
    expect(fin()).toEqual({ [before[0]!]: { unitCost: 5 } });
    S().addStation(null);
    expect(fin()[added]).toBeUndefined();
  });
});

describe('третье ревью Ф-П2: границы новой сети и переименование системы', () => {
  beforeEach(fresh);

  it('Н1: 💾 → правка → 💾 → «↶» → 💾 не откатывает сохранённое на диске', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 1);
    S().addStation(null);
    await S().saveNet('A');
    S().setLayerField('finance', 'S1', 'unitCost', 5);
    await S().saveNet('A');
    S().undo();
    expect(S().systemId).toBe('net:A');
    expect(fin()['S1']).toEqual({ unitCost: 5 });
    await S().saveNet('A');
    await settle();
    expect(await rows('net:A')).toEqual(['S1={"unitCost":5}']);
  });

  it('Н2: 🗑 текущей → правка в черновике → «↶» — правка на месте и пишется в черновик', async () => {
    await S().saveNet('A');
    S().addStation(null);
    await S().deleteNet('A');
    S().setLayerField('finance', 'S1', 'unitCost', 7);
    S().undo();
    expect(S().systemId).toBe('draft');
    expect(fin()).toEqual({ S1: { unitCost: 7 } });
  });

  it('Н3: черновик → пресет → правка → «↶» — у старого S1 его цена, а не цена пресета', () => {
    S().setLayerField('finance', 'S1', 'unitCost', 100);
    S().applyPreset(PRESETS[0]!.id);
    S().setLayerField('finance', 'S1', 'unitCost', 999);
    S().undo();
    expect(fin()).toEqual({ S1: { unitCost: 100 } });
  });

  it('Н3: то же через импорт JSON', () => {
    S().setLayerField('finance', 'S1', 'unitCost', 100);
    const obj = JSON.parse(S().exportJson());
    delete obj.layers;
    S().importJson(JSON.stringify(obj));
    S().setLayerField('finance', 'S1', 'unitCost', 999);
    S().undo();
    expect(fin()).toEqual({ S1: { unitCost: 100 } });
  });

  it('Н4: 📂 той же сети → «↶» возвращает и несохранённые значения', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 10);
    await S().saveNet('A');
    S().setLayerField('finance', 'S1', 'unitCost', 50);
    S().setSource({ lambda: 0.41 });
    await S().loadNet('A');
    expect(fin()).toEqual({ S1: { unitCost: 10 } });
    S().undo();
    expect(S().net.source.lambda).toBe(0.41);
    expect(fin()).toEqual({ S1: { unitCost: 50 } });
  });

  it('Н5: правка во время 💾 не уезжает на диск с сетью, где её узла нет', async () => {
    S().addStation(null);
    const saving = S().saveNet('R');
    S().removeStation('S2');
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 42);
    await saving;
    await settle();
    expect(await rows('net:R')).toEqual([]);
  });

  it('M9: 📂 сбрасывает несохранённые значения узлов, у которых нет записи на диске', async () => {
    await S().saveNet('A');
    S().setLayerField('finance', 'S1', 'unitCost', 3); // not saved
    await S().loadNet('A');
    expect(fin()).toEqual({});
  });

  it('M15: 🗑 текущей не подмешивает старый черновик', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 1);
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 2);
    await S().saveNet('A'); // the values moved to net:A
    useSandboxStore.setState({ layerValues: { ...S().layerValues, 'draft|finance|S2': { unitCost: 666 } } });
    S().setLayerField('finance', 'S2', 'unitCost', undefined);
    await S().deleteNet('A');
    expect(fin()).toEqual({ S1: { unitCost: 1 } });
  });

  it('M22: импорт из сохранённой системы не тащит значения узлов, которых нет в сети', async () => {
    S().addStation(null);
    S().setLayerField('finance', 'S2', 'unitCost', 2);
    await S().saveNet('A');
    const obj = JSON.parse(S().exportJson());
    obj.net.stations = obj.net.stations.filter((st: { id: string }) => st.id === 'S1');
    obj.net.stations[0].out = [{ to: SANDBOX_SINK, prob: 1 }];
    S().importJson(JSON.stringify(obj));
    expect(S().systemId).toBe('draft');
    expect(fin()).toEqual({});
  });

  it('снимков отката не больше, чем элементов стека (без утечки)', () => {
    for (let i = 0; i < UNDO_MAX + 5; i++) S().setSource({ lambda: 0.3 + i * 0.001 });
    expect(S().layerUndo.length).toBe(S().undoStack.length);
  });
});

describe('финальное ревью Ф-П2: стык с диском', () => {
  beforeEach(fresh);
  afterEach(() => vi.restoreAllMocks());

  it('1: сбой чтения при «📂» — сеть не загружается, ошибка названа; «💾» потом не стирает диск', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 42);
    await S().saveNet('A');
    S().reset();
    const spy = vi.spyOn(db.layerValues, 'where').mockImplementationOnce(() => { throw new Error('диск недоступен'); });
    await S().loadNet('A');
    expect(spy).toHaveBeenCalled();
    expect(S().message).toContain('не удалась');
    expect(S().systemId).toBe('draft'); // network "A" is not open — so there is nothing to overwrite it with an empty one
    await settle();
    expect(await rows('net:A')).toEqual(['S1={"unitCost":42}']);
  });

  it('2: сбой записи значений при «💾» — не «сохранена», и на диске прежнее целиком', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 1);
    await S().saveNet('A');
    S().setLayerField('finance', 'S1', 'unitCost', 2);
    vi.spyOn(db.layerValues, 'bulkPut').mockImplementationOnce((() => Promise.reject(new Error('QuotaExceededError'))) as never);
    await S().saveNet('A');
    expect(S().message).toContain('не удалось');
    await settle();
    expect(await rows('net:A')).toEqual(['S1={"unitCost":1}']);
  });

  it('3: два «💾» одного имени подряд — на диске ровно последний снимок', async () => {
    S().addStation(null);
    S().setLayerField('finance', 'S1', 'unitCost', 1);
    S().setLayerField('finance', 'S2', 'unitCost', 2);
    const first = S().saveNet('A');
    S().setLayerField('finance', 'S2', 'unitCost', undefined);
    const second = S().saveNet('A');
    await Promise.all([first, second]);
    await settle();
    expect(await rows('net:A')).toEqual(['S1={"unitCost":1}']);
  });

  it('4: импорт во время «💾» — импортированная сеть остаётся черновиком', async () => {
    S().setLayerField('finance', 'S1', 'unitCost', 42);
    const obj = JSON.parse(S().exportJson());
    obj.layers = { finance: { S1: { unitCost: 999 } } };
    const saving = S().saveNet('A');
    S().importJson(JSON.stringify(obj));
    await saving;
    expect(S().systemId).toBe('draft');
    expect(fin()).toEqual({ S1: { unitCost: 999 } });
    await settle();
    expect(await rows('net:A')).toEqual(['S1={"unitCost":42}']);
  });
});

