/**
 * Node lenses. A lock on the main requirement: in different lenses a node
 * shows DIFFERENT things (the properties of its layer), and "Summary" shows layer dots, not frames.
 */
import { describe, it, expect } from 'vitest';
import type { LayerInput, StationMetrics } from './types.js';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';
import { lensView, lensStack, lensSetVisibility, worstZone, inLayer, nodeLayers, lensVisibility, type Lens } from './lens.js';
import { sideNodes, putSide, removeSide, moveSide, nextSideId, sideVisible } from './side.js';
import { keepNetTargets } from './system.js';
import type { LayerValues } from './types.js';
import { layerKey } from './types.js';
import { exportLayers, importLayersReport } from './system.js';
import { LAYERS } from './registry.js';
import { nodeDelayCost, nodeFailureCost, fmtMoney } from './finance.js';

const NET: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 2, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 0.9, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'anna', skills: { B: 1 } },
  ],
};

function input(stations: StationMetrics[] | null, resources: Array<{ id: string; utilization: number }> | null = null): LayerInput {
  return {
    systemId: 'draft', net: NET, stations, resources,
    bottleneckId: stations === null ? null : 'B',
    window: stations === null ? null : 1000,
    economics: DEFAULT_ECONOMICS, values: {}, config: DEFAULT_LAYERS_CONFIG,
  };
}
const RUN: StationMetrics[] = [
  { id: 'A', rho: 0.25, lq: 0.01, wq: 0.01, served: 1000 },
  { id: 'B', rho: 0.95, lq: 7.5, wq: 7.4, served: 990 },
];

const text = (v: ReturnType<typeof lensView>): string => v.lines.map((l) => `${l.label}=${l.value}`).join('; ');

describe('И5: линзы узла — у каждой своё содержимое', () => {
  it('один узел в разных линзах — разные строки (не одна карточка с другой рамкой)', () => {
    const inp = input(RUN, [{ id: 'anna', utilization: 0.9 }]);
    const views = (['flow', 'finance', 'people'] as Lens[]).map((l) => text(lensView(inp, 'B', l)));
    expect(new Set(views).size).toBe(3);
    for (const v of views) expect(v.length).toBeGreaterThan(0);
  });

  it('Поток: загрузка, ожидание, очередь из прогона; узкое место отмечено', () => {
    const v = lensView(input(RUN), 'B', 'flow');
    expect(text(v)).toBe('загрузка ρ=95%; ожидание Wq=7.4; очередь Lq=7.5; узкое место=да');
    expect(v.accent).toBe('red');
    expect(text(lensView(input(RUN), 'A', 'flow'))).toBe('загрузка ρ=25%; ожидание Wq=0.01; очередь Lq=0.01');
  });

  it('без прогона Поток честно говорит «нет», а не нули', () => {
    const v = lensView(input(null), 'A', 'flow');
    expect(text(v)).toBe('прогон=нет — нажми ▶');
    expect(v.accent).toBe('none');
  });

  it('Деньги: цена задержки = функция слоя (не пересчёт линзой)', () => {
    const inp = input(RUN);
    const v = lensView(inp, 'B', 'finance');
    const want = nodeDelayCost(inp, 'B')!;
    expect(want).toBeGreaterThan(0);
    expect(v.lines[0]!.label).toBe('цена задержки');
    expect(v.lines[0]!.value).toBe(`${fmtMoney(want)} в ед. времени`);
  });

  it('Люди: станция пула — кто работает и его загрузка; одиночка — «замены нет»', () => {
    const v = lensView(input(RUN, [{ id: 'anna', utilization: 0.9 }]), 'B', 'people');
    expect(text(v)).toBe('anna=загрузка 90%; замена=нет (автобус = 1)');
    expect(v.lines[0]!.zone).toBe('red');
  });

  it('Люди: станция со своими приборами — их число', () => {
    expect(text(lensView(input(RUN), 'A', 'people'))).toBe('исполнители=свои: 2');
  });

  it('И6: Сводка — без линз: только ожидание, загрузка и «узкое место»; точек нет; акцент — худшая зона по слоям', () => {
    const inp = input(RUN);
    const v = lensView(inp, 'B', 'summary');
    expect(v.dots).toEqual([]);
    expect(text(v)).toBe('ожидание=7.4; загрузка=95%; узкое место=да');
    const zones = LAYERS.filter((l) => l.status === 'active').map((l) => l.zone(inp, 'B'));
    expect(v.accent).toBe(worstZone(zones));
    expect(v.accent).toBe('red');
    expect(text(lensView(input(null), 'B', 'summary'))).toBe('');
  });

  it('Правила и Факт показывают узел как Сводка', () => {
    const inp = input(RUN);
    expect(lensView(inp, 'B', 'rules')).toEqual(lensView(inp, 'B', 'summary'));
    expect(lensView(inp, 'B', 'fact')).toEqual(lensView(inp, 'B', 'summary'));
  });

  it('худшая зона: красная > внимание > норма > нет данных', () => {
    expect(worstZone([])).toBe('none');
    expect(worstZone(['ok', 'none'])).toBe('ok');
    expect(worstZone(['ok', 'warn', 'none'])).toBe('warn');
    expect(worstZone(['warn', 'red', 'ok'])).toBe('red');
  });
});

describe('И5: скорость линз и эквивалентность ускоренной зоны «Денег»', () => {
  const big = (N: number, P: number, seed: number): LayerInput => {
    let x = seed;
    const rnd = (): number => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
    const stations = Array.from({ length: N }, (_, i) => ({ id: `S${i}`, serviceMean: 1, serviceCv: 1, servers: 1,
      staffedBy: 'pool' as const, out: [{ to: i + 1 < N ? `S${i + 1}` : SANDBOX_SINK, prob: 1 }] }));
    const resources = Array.from({ length: P }, (_, k) => ({ id: `p${k}`, skills: Object.fromEntries(stations.filter((_, i) => i % P === k).map((s) => [s.id, 1])) }));
    // ties on purpose: queues and abandonments from a small set of values
    const run = stations.map((s) => ({ id: s.id, rho: 0.5, lq: [0, 1, 1, 2, 5][Math.floor(rnd() * 5)]!, wq: 1, served: 100, abandoned: [0, 0, 3, 3][Math.floor(rnd() * 4)]! }));
    return { systemId: 'draft', net: { source: { lambda: 0.5, cv: 1 }, stations, resources }, stations: run,
      resources: resources.map((r) => ({ id: r.id, utilization: 0.6 })), bottleneckId: 'S5', window: 1000,
      economics: DEFAULT_ECONOMICS, values: {}, config: DEFAULT_LAYERS_CONFIG };
  };

  /** The judge is the earlier brute-force implementation, independent of the cache. */
  function naiveFinanceZone(inp: LayerInput, id: string): string {
    const ids = inp.net.stations.map((s) => s.id).filter((x) => inp.stations!.some((m) => m.id === x));
    if (!ids.includes(id)) return 'none';
    const fin = (v: number | null): number => (v !== null && Number.isFinite(v) ? v : 0);
    const delay = (x: string): number => fin(nodeDelayCost(inp, x));
    const fail = (x: string): number => fin(nodeFailureCost(inp, x));
    const rank = (m: (x: string) => number): number => ids.filter((x) => m(x) > m(id)).length;
    const n = ids.length; const share = inp.config.finance.topShare;
    const top = (k: number): boolean => (delay(id) > 0 && rank(delay) < k) || (fail(id) > 0 && rank(fail) < k);
    if (top(Math.max(1, Math.ceil(share * n)))) return 'red';
    if (top(Math.max(1, Math.ceil(2 * share * n)))) return 'warn';
    return 'ok';
  }

  it('зона «Денег» = перебор на каждом узле (3 сети с ничьими, 60 узлов)', () => {
    const fin = LAYERS.find((l) => l.id === 'finance')!;
    for (const seed of [1, 2, 3]) {
      const inp = big(60, 7, seed);
      const zones = inp.net.stations.map((s) => fin.zone(inp, s.id));
      expect(zones).toEqual(inp.net.stations.map((s) => naiveFinanceZone(inp, s.id)));
      expect(new Set(zones).size).toBeGreaterThan(1); // the scene is not degenerate
    }
  });

  it('300 узлов × 80 людей: каждая линза для всех узлов — быстрее 150 мс (замер 06.11: Деньги 354 → 31 мс, Сводка 229 → 19 мс)', () => {
    const inp = big(300, 80, 7);
    for (const lens of ['summary', 'flow', 'finance', 'people'] as Lens[]) {
      const t0 = performance.now();
      for (const s of inp.net.stations) lensView(inp, s.id, lens);
      const ms = performance.now() - t0;
      console.log(`[линза ${lens}] 300 × 80: ${ms.toFixed(0)} мс`);
      expect(ms, lens).toBeLessThan(150);
    }
  });

  it('строк в линзе не больше 6 — узел не выше шага раскладки', () => {
    const inp = big(30, 9, 4);
    for (const lens of ['summary', 'flow', 'finance', 'people', 'systems', 'cyber'] as Lens[]) {
      for (const s of inp.net.stations) expect(lensView(inp, s.id, lens).lines.length).toBeLessThanOrEqual(6);
    }
  });
});

describe('И5: свой набор слоёв у узла (владелец 06.11)', () => {
  const sys = 'draft';
  const off = (node: string, layer: string): Record<string, Record<string, boolean>> => ({ [layerKey(sys, 'lenses', node)]: { [layer]: false } });
  // SRC → A → B → C → SINK, and no direct A → C
  const E = [
    { id: 'e0', source: 'SRC', target: 'A' }, { id: 'e1', source: 'A', target: 'B' },
    { id: 'e2', source: 'B', target: 'C' }, { id: 'e3', source: 'C', target: 'SINK' },
  ];
  const IDS = ['A', 'B', 'C'];

  it('без записей узел во всех слоях (поведение до И5)', () => {
    expect(inLayer({}, sys, 'A', 'finance')).toBe(true);
    expect(nodeLayers({}, sys, 'A')).toEqual(LAYERS.filter((l) => l.status === 'active').map((l) => l.id));
    const v = lensVisibility(IDS, E, {}, sys, 'finance');
    expect([...v.hidden]).toEqual([]);
    expect(v.keepEdges.size).toBe(4);
    expect(v.bypass).toEqual([]);
  });

  it('снятый слой: узел скрыт только в линзе этого слоя', () => {
    const vals = off('B', 'finance');
    expect(inLayer(vals, sys, 'B', 'finance')).toBe(false);
    expect(inLayer(vals, sys, 'B', 'flow')).toBe(true);
    expect([...lensVisibility(IDS, E, vals, sys, 'finance').hidden]).toEqual(['B']);
    expect([...lensVisibility(IDS, E, vals, sys, 'flow').hidden]).toEqual([]);
    for (const l of ['summary', 'rules', 'fact'] as Lens[]) expect(lensVisibility(IDS, E, vals, sys, l).hidden.size).toBe(0);
  });

  it('связи — только между видимыми; путь через скрытый — перемычка «через N»', () => {
    const v = lensVisibility(IDS, E, off('B', 'finance'), sys, 'finance');
    expect([...v.keepEdges].sort()).toEqual(['e0', 'e3']);
    expect(v.bypass).toEqual([{ source: 'A', target: 'C', via: 1 }]);
  });

  it('два скрытых подряд — одна перемычка «через 2»; прямая связь не дублируется', () => {
    const vals = { ...off('B', 'people'), ...off('C', 'people') };
    const v = lensVisibility(IDS, E, vals, sys, 'people');
    expect(v.bypass).toEqual([{ source: 'A', target: 'SINK', via: 2 }]);
    const withDirect = [...E, { id: 'e4', source: 'A', target: 'C' }];
    expect(lensVisibility(IDS, withDirect, off('B', 'people'), sys, 'people').bypass).toEqual([]);
  });

  it('перемычка — по КРАТЧАЙШЕМУ пути через скрытые: A→B→D и A→B→C→D дают «через 1»', () => {
    const E2 = [
      { id: 'x1', source: 'A', target: 'B' }, { id: 'x2', source: 'B', target: 'D' },
      { id: 'x3', source: 'B', target: 'C' }, { id: 'x4', source: 'C', target: 'D' },
    ];
    const vals = { ...off('B', 'people'), ...off('C', 'people') };
    expect(lensVisibility(['A', 'B', 'C', 'D'], E2, vals, sys, 'people').bypass).toEqual([{ source: 'A', target: 'D', via: 1 }]);
  });

  it('И6: цвет Сводки — худшая зона только по слоям узла (снятый слой не красит)', () => {
    const base = input(RUN);
    const fin = LAYERS.find((l) => l.id === 'finance')!;
    expect(fin.zone(base, 'B')).toBe('red');
    const others = LAYERS.filter((l) => l.status === 'active' && l.id !== 'finance').map((l) => l.zone(base, 'B'));
    const inp = { ...base, values: off('B', 'finance') };
    expect(lensView(inp, 'B', 'summary').accent).toBe(worstZone(others));
  });

  it('пространство «lenses» переживает экспорт → импорт слоёв', () => {
    const vals = off('B', 'finance');
    const back = importLayersReport(exportLayers(vals, sys), sys);
    expect(back.dropped).toEqual([]);
    expect(inLayer(back.values, sys, 'B', 'finance')).toBe(false);
  });
});

describe('И5: мастер-слой, боковые узлы, несколько линз (владелец 06.11)', () => {
  const sys = 'draft';
  const E = [
    { id: 'e0', source: 'SRC', target: 'A' }, { id: 'e1', source: 'A', target: 'B' },
    { id: 'e2', source: 'B', target: 'C' }, { id: 'e3', source: 'C', target: 'SINK' },
  ];
  const IDS = ['A', 'B', 'C'];
  const offs = (pairs: Array<[string, string]>): LayerValues => {
    const v: LayerValues = {};
    for (const [n, l] of pairs) v[layerKey(sys, 'lenses', n)] = { ...(v[layerKey(sys, 'lenses', n)] ?? {}), [l]: false };
    return v;
  };

  it('«Поток» — мастер-слой: снять узел с него нельзя, он виден всегда', () => {
    const v = offs([['B', 'flow']]);
    expect(inLayer(v, sys, 'B', 'flow')).toBe(true);
    expect(lensVisibility(IDS, E, v, sys, 'flow').hidden.size).toBe(0);
  });

  it('несколько линз: узел скрыт, только если не состоит НИ в одной', () => {
    const v = offs([['B', 'finance'], ['C', 'finance'], ['C', 'people']]);
    const both = lensSetVisibility(IDS, E, v, sys, ['finance', 'people']);
    expect([...both.hidden]).toEqual(['C']);
    expect(both.bypass).toEqual([{ source: 'B', target: 'SINK', via: 1 }]);
    expect([...lensSetVisibility(IDS, E, v, sys, ['finance']).hidden].sort()).toEqual(['B', 'C']);
  });

  it('несколько линз: у узла блок на каждую линзу, где он состоит; выключили — блок пропал', () => {
    const inp = { ...input(RUN, [{ id: 'anna', utilization: 0.5 }]), values: offs([['A', 'finance']]) };
    const two = lensStack(inp, 'B', ['flow', 'people']);
    expect(two.sections!.map((x) => x.layer)).toEqual(['flow', 'people']);
    expect(two.sections![0]!.lines).toEqual(lensView(inp, 'B', 'flow').lines);
    expect(two.accent).toBe(worstZone(two.sections!.map((x) => x.zone)));
    // A is not in "Money" — it has no "Money" block
    expect(lensStack(inp, 'A', ['flow', 'finance']).sections!.map((x) => x.layer)).toEqual(['flow']);
    // a single lens — the plain view without blocks
    expect(lensStack(inp, 'B', ['people'])).toEqual(lensView(inp, 'B', 'people'));
  });

  it('боковой узел: запись → чтение; id растёт; «Поток» запрещён; битая запись не показывается', () => {
    let v: LayerValues = {};
    const id1 = nextSideId(v, sys);
    expect(id1).toBe('side:1');
    v = putSide(v, sys, { id: id1, layer: 'finance', label: 'Согласование бюджета', links: ['A', 'B'], affects: [], x: 10, y: 20 });
    expect(nextSideId(v, sys)).toBe('side:2');
    expect(sideNodes(v, sys)).toEqual([{ id: 'side:1', layer: 'finance', label: 'Согласование бюджета', links: ['A', 'B'], affects: [], x: 10, y: 20 }]);
    expect(() => putSide(v, sys, { id: 'side:9', layer: 'flow', label: 'x', links: [], affects: [], x: 0, y: 0 })).toThrow(/мастер-слой/);
    v = moveSide(v, sys, 'side:1', 5, 6);
    expect(sideNodes(v, sys)[0]).toMatchObject({ x: 5, y: 6 });
    v[layerKey(sys, 'lenses', 'side:7')] = { layer: 'flow', label: 'битый' };
    expect(sideNodes(v, sys).map((n) => n.id)).toEqual(['side:1']);
    expect(sideNodes(removeSide(v, sys, 'side:1'), sys).map((n) => n.id)).toEqual([]);
  });

  it('боковой узел не отсекается как «пропавшая цель» и переживает экспорт → импорт', () => {
    const v = putSide({}, sys, { id: 'side:1', layer: 'people', label: 'Дежурный', links: ['A'], affects: [], x: 0, y: 0 });
    const net = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(sideNodes(keepNetTargets(v, sys, net), sys)).toHaveLength(1);
    const back = importLayersReport(exportLayers(v, sys), sys);
    expect(back.dropped).toEqual([]);
    expect(sideNodes(back.values, sys)[0]).toMatchObject({ label: 'Дежурный', links: ['A'] });
  });

});

describe('И5: находки ревью', () => {
  const sys = 'draft';
  it('секрет в названии бокового узла — отказ при записи и при импорте', () => {
    const tok = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    expect(() => putSide({}, sys, { id: 'side:1', layer: 'finance', label: `токен ${tok}`, links: [], affects: [], x: 0, y: 0 })).toThrow(/секрет/);
    const raw = { lenses: { 'side:1': { layer: 'finance', label: tok, links: '[]', x: 0, y: 0 } } };
    expect(() => importLayersReport(raw, sys)).toThrow();
  });

  it('id станции с запятой — связь цела (JSON-массив, не «a,b»)', () => {
    const v = putSide({}, sys, { id: 'side:1', layer: 'people', label: 'x', links: ['A,B', 'C'], affects: [], x: 0, y: 0 });
    expect(sideNodes(v, sys)[0]!.links).toEqual(['A,B', 'C']);
  });

  it('сдвиг удалённого бокового узла не рождает запись', () => {
    expect(moveSide({}, sys, 'side:5', 1, 2)).toEqual({});
  });

  it('возврат в узел через скрытый — отметка на узле, а не исчезновение', () => {
    const E3 = [{ id: 'a', source: 'A', target: 'B' }, { id: 'b', source: 'B', target: 'C' }, { id: 'c', source: 'B', target: 'A' }];
    const vals = { [layerKey(sys, 'lenses', 'B')]: { people: false } };
    const v = lensVisibility(['A', 'B', 'C'], E3, vals, sys, 'people');
    expect(v.bypass).toEqual([{ source: 'A', target: 'C', via: 1 }]);
    expect(v.loops).toEqual([{ node: 'A', via: 1 }]);
  });

  it('кэш «Денег» замечает подмену поля входа (не отдаёт старую зону)', () => {
    const fin = LAYERS.find((l) => l.id === 'finance')!;
    const inp = input(RUN);
    const before = inp.net.stations.map((s) => fin.zone(inp, s.id));
    inp.values = { [layerKey(inp.systemId, 'finance', 'A')]: { delayCostRate: 1e6 } };
    const after = inp.net.stations.map((s) => fin.zone(inp, s.id));
    const fresh = { ...inp };
    expect(after).toEqual(inp.net.stations.map((s) => fin.zone(fresh, s.id)));
    expect(after).not.toEqual(before);
  });
});

describe('И6: боковой узел влияет на другие слои; Сводка — связанные с процессом', () => {
  const sys = 'draft';
  const n = { id: 'side:1', layer: 'finance' as const, label: 'Бюджет', links: ['A'], affects: ['people' as const], x: 0, y: 0 };
  const ids = new Set(['A', 'B']);

  it('виден в своей линзе и в линзах влияния; в прочих — нет', () => {
    expect(sideVisible(n, ['finance'], ids)).toBe(true);
    expect(sideVisible(n, ['people'], ids)).toBe(true);
    expect(sideVisible(n, ['systems'], ids)).toBe(false);
    expect(sideVisible(n, ['flow'], ids)).toBe(false);
    expect(sideVisible(n, ['flow', 'people'], ids)).toBe(true);
  });

  it('Сводка (без линз): виден, только если связан с живым шагом', () => {
    expect(sideVisible(n, [], ids)).toBe(true);
    expect(sideVisible({ ...n, links: [] }, [], ids)).toBe(false);
    expect(sideVisible({ ...n, links: ['ZZ'] }, [], ids)).toBe(false);
  });

  it('«влияет на» — запись/чтение; свой слой и «Поток» запрещены', () => {
    const v = putSide({}, sys, n);
    expect(sideNodes(v, sys)[0]!.affects).toEqual(['people']);
    expect(() => putSide({}, sys, { ...n, affects: ['flow'] })).toThrow(/Поток/);
    expect(() => putSide({}, sys, { ...n, affects: ['finance'] })).toThrow(/свой слой/);
  });
});

describe('И6: Сводка у станции общего пула', () => {
  it('загрузка — самого загруженного человека на шаге (а не «общий пул»)', () => {
    const pool = RUN.map((m) => (m.id === 'B' ? { ...m, rho: NaN } : m));
    const v = lensView(input(pool, [{ id: 'anna', utilization: 0.9 }]), 'B', 'summary');
    expect(v.lines[1]).toEqual({ label: 'загрузка anna', value: '90%' });
  });
});

describe('И6: сводка слоя «Поток» без NaN', () => {
  it('ρ общего пула не попадает в «макс. загрузку» и не печатается как NaN%', async () => {
    const { flowSummary } = await import('./flow.js');
    const pool = RUN.map((m) => ({ ...m, rho: NaN }));
    const f = flowSummary(input(pool));
    expect(f[0]!.value).toBe('общий пул → Люди');
    expect(JSON.stringify(f)).not.toContain('NaN');
    expect(flowSummary(input(RUN))[0]!.value).toBe('95% (B)');
  });
});

describe('У3: главная причина ожидания в линзе «Поток»', () => {
  it('самая большая доля; «нет в смене» ≥ 30% — внимание; без ожидания или причин — строки нет', async () => {
    const { mainWaitCause } = await import('./lens.js');
    expect(mainWaitCause({ wq: 1, waitCause: { offShift: 0.62, busy: 0.38, blocked: 0, other: 0 } })).toEqual({ label: 'ждут, потому что', value: 'нет в смене 62%', ref: 't-wait-cause', zone: 'warn' });
    expect(mainWaitCause({ wq: 1, waitCause: { offShift: 0.1, busy: 0.9, blocked: 0, other: 0 } })).toEqual({ label: 'ждут, потому что', value: 'все заняты 90%', ref: 't-wait-cause' });
    expect(mainWaitCause({ wq: 0, waitCause: { offShift: 1, busy: 0, blocked: 0, other: 0 } })).toBeNull();
    expect(mainWaitCause({ wq: 1 })).toBeNull();
    const withCause = RUN.map((m) => (m.id === 'B' ? { ...m, waitCause: { offShift: 0.7, busy: 0.3, blocked: 0, other: 0 } } : m));
    expect(text(lensView(input(withCause), 'B', 'flow'))).toContain('ждут, потому что=нет в смене 70%');
  });
});
