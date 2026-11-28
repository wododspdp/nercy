import { describe, it, expect } from 'vitest';
import { layerKey, type LayerId, type LayerInput, type LayerValues, type LayersConfig, type StationMetrics } from './types.js';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { flowZone, flowSummary } from './flow.js';
import { financeFieldsFor, financeZone, nodeDelayCost, nodeFailureCost, financeSummary } from './finance.js';
import { LAYERS, layerById } from './registry.js';
import { effectiveKeyThreshold, keyNodes, redLayersAt, countedLayers } from './key-nodes.js';
import { canvasLayerData } from './view.js';
import { putSystemsItem } from './systems.js';
import { dropTarget, getFields, projectToCanvas, renameTarget, setField, valuesForSystem } from './values.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';

function netOf(n: number): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: Array.from({ length: n }, (_, i) => ({
      id: `S${i + 1}`,
      serviceMean: 1,
      serviceCv: 1,
      servers: 1,
      out: [{ to: i + 1 < n ? `S${i + 2}` : SANDBOX_SINK, prob: 1 }],
    })),
  };
}

const st = (id: string, rho: number, lq = 0, abandoned?: number): StationMetrics => ({
  id, rho, lq, wq: 0, served: 100, abandoned,
});

function input(over: Partial<LayerInput> & { n?: number } = {}): LayerInput {
  const n = over.n ?? 3;
  return {
    systemId: 'sys',
    net: netOf(n),
    stations: Array.from({ length: n }, (_, i) => st(`S${i + 1}`, 0.5)),
    bottleneckId: null,
    window: 100,
    economics: DEFAULT_ECONOMICS,
    values: {},
    config: DEFAULT_LAYERS_CONFIG,
    ...over,
  };
}

/* ── projection ─────────────────────────────────────────────────────────── */

describe('values: проекция на тот же id', () => {
  it('значение на S2 проецируется ровно на S2; другая система не видит', () => {
    let v: LayerValues = {};
    v = setField(v, 'sys', 'finance', 'S2', 'unitCost', 7);
    v = setField(v, 'other', 'finance', 'S3', 'unitCost', 9);
    const p = projectToCanvas(v, 'sys', 'finance');
    expect(Object.keys(p)).toEqual(['S2']);
    expect(p.S2).toEqual({ unitCost: 7 });
    expect(projectToCanvas(v, 'sys', 'flow')).toEqual({});
    const o = projectToCanvas(v, 'other', 'finance');
    expect(Object.keys(o)).toEqual(['S3']);
    expect(projectToCanvas(v, 'nobody', 'finance')).toEqual({});
  });

  it('«|» в имени системы или id узла не путает системы (ключ кодируется)', () => {
    let v: LayerValues = {};
    v = setField(v, 'a|flow|x', 'finance', 'S1', 'unitCost', 9);
    v = setField(v, 'a', 'finance', 'S|2', 'unitCost', 4);
    expect(projectToCanvas(v, 'a', 'finance')).toEqual({ 'S|2': { unitCost: 4 } });
    expect(projectToCanvas(v, 'a|flow|x', 'finance')).toEqual({ S1: { unitCost: 9 } });
    expect(Object.keys(valuesForSystem(v, 'a'))).toEqual([layerKey('a', 'finance', 'S|2')]);
  });

  it('setField иммутабелен; null удаляет поле, пустые поля удаляют ключ', () => {
    const v0: LayerValues = {};
    const v1 = setField(v0, 'sys', 'finance', 'S1', 'sod', true);
    expect(v0).toEqual({});
    expect(getFields(v1, 'sys', 'finance', 'S1')).toEqual({ sod: true });
    const v2 = setField(v1, 'sys', 'finance', 'S1', 'unitCost', 3);
    const v3 = setField(v2, 'sys', 'finance', 'S1', 'sod', null);
    expect(v3[layerKey('sys', 'finance', 'S1')]).toEqual({ unitCost: 3 });
    const v4 = setField(v3, 'sys', 'finance', 'S1', 'unitCost', undefined);
    expect(layerKey('sys', 'finance', 'S1') in v4).toBe(false);
    expect(v2[layerKey('sys', 'finance', 'S1')]).toEqual({ sod: true, unitCost: 3 });
  });

  it('valuesForSystem / renameTarget / dropTarget трогают только свою систему и цель', () => {
    let v: LayerValues = {};
    v = setField(v, 'sys', 'finance', 'S1', 'unitCost', 1);
    v = setField(v, 'sys', 'flow', 'S1', 'note', 'x');
    v = setField(v, 'sys', 'finance', 'S2', 'unitCost', 2);
    v = setField(v, 'other', 'finance', 'S1', 'unitCost', 5);
    expect(Object.keys(valuesForSystem(v, 'sys')).sort()).toEqual(
      [layerKey('sys', 'finance', 'S1'), layerKey('sys', 'finance', 'S2'), layerKey('sys', 'flow', 'S1')].sort(),
    );
    const r = renameTarget(v, 'sys', 'S1', 'N1');
    expect(projectToCanvas(r, 'sys', 'finance')).toEqual({ N1: { unitCost: 1 }, S2: { unitCost: 2 } });
    expect(projectToCanvas(r, 'sys', 'flow')).toEqual({ N1: { note: 'x' } });
    expect(projectToCanvas(r, 'other', 'finance')).toEqual({ S1: { unitCost: 5 } });
    const d = dropTarget(v, 'sys', 'S1');
    expect(projectToCanvas(d, 'sys', 'finance')).toEqual({ S2: { unitCost: 2 } });
    expect(projectToCanvas(d, 'sys', 'flow')).toEqual({});
    expect(projectToCanvas(d, 'other', 'finance')).toEqual({ S1: { unitCost: 5 } });
  });
});

/* ── Flow ────────────────────────────────────────────────────────────── */

describe('Поток: зона', () => {
  it('ρ=0.85 → red, 0.84 → warn, 0.69 → ok (дефолтный конфиг)', () => {
    const inp = input({ stations: [st('S1', 0.85), st('S2', 0.84), st('S3', 0.69)] });
    expect(flowZone(inp, 'S1')).toBe('red');
    expect(flowZone(inp, 'S2')).toBe('warn');
    expect(flowZone(inp, 'S3')).toBe('ok');
  });

  it('узкое место с очередью красное даже при низком ρ', () => {
    const inp = input({ stations: [st('S1', 0.1, 0.5), st('S2', 0.2), st('S3', 0.3)], bottleneckId: 'S1' });
    expect(flowZone(inp, 'S1')).toBe('red');
    expect(flowZone(inp, 'S2')).toBe('ok');
  });

  it('«узкое место» без очереди не красит: здоровая система не краснеет (ревью Ф-П2)', () => {
    const inp = input({ stations: [st('S1', 0.05, 0), st('S2', 0.05, 0), st('S3', 0.05, 0)], bottleneckId: 'S1' });
    expect(flowZone(inp, 'S1')).toBe('ok');
  });

  it('нет прогона / не станция / станции нет в прогоне → none', () => {
    expect(flowZone(input({ stations: null }), 'S1')).toBe('none');
    const inp = input({ stations: [st('S1', 0.99)] });
    expect(flowZone(inp, 'S2')).toBe('none');
    expect(flowZone(inp, 'SRC')).toBe('none');
    expect(flowZone(inp, 'SINK')).toBe('none');
    expect(flowSummary(input({ stations: null }))).toEqual([{ label: 'Поток', value: 'нет прогона' }]);
  });

  it('порог берётся из конфига, а не из кода', () => {
    const stations = [st('S1', 0.8), st('S2', 0.5), st('S3', 0.1)];
    const strict: LayersConfig = { ...DEFAULT_LAYERS_CONFIG, flow: { rhoRed: 0.75, rhoWarn: 0.4 } };
    expect(flowZone(input({ stations }), 'S1')).toBe('warn');
    expect(flowZone(input({ stations, config: strict }), 'S1')).toBe('red');
    expect(flowZone(input({ stations }), 'S2')).toBe('ok');
    expect(flowZone(input({ stations, config: strict }), 'S2')).toBe('warn');
  });

  it('summary: макс ρ, узкое место, число красных', () => {
    const inp = input({ stations: [st('S1', 0.9), st('S2', 0.3), st('S3', 0.2, 0.4)], bottleneckId: 'S3' });
    expect(flowSummary(inp).map((f) => f.value)).toEqual(['90% (S1)', 'S3', '2']);
  });
});

/* ── Finance ──────────────────────────────────────────────────────────── */

describe('Финансы', () => {
  const ramp = (n: number): StationMetrics[] => Array.from({ length: n }, (_, i) => st(`S${i + 1}`, 0.5, i + 1));

  it('top 20%: при 5 станциях ровно 1 красная, при 10 — ровно 2', () => {
    const i5 = input({ n: 5, stations: ramp(5) });
    const z5 = i5.net.stations.map((s) => financeZone(i5, s.id));
    expect(z5.filter((z) => z === 'red')).toHaveLength(1);
    expect(financeZone(i5, 'S5')).toBe('red');
    expect(financeZone(i5, 'S4')).toBe('warn');
    expect(financeZone(i5, 'S3')).toBe('ok');
    const i10 = input({ n: 10, stations: ramp(10) });
    const red10 = i10.net.stations.map((s) => s.id).filter((id) => financeZone(i10, id) === 'red');
    expect(red10).toEqual(['S9', 'S10']);
  });

  it('красный и по цене сбоев, а не только по задержке', () => {
    const stations = [st('S1', 0.5, 5), st('S2', 0.5, 1), st('S3', 0.5, 2), st('S4', 0.5, 3), st('S5', 0.5, 4, 10)];
    stations[4]!.lq = 0;
    const inp = input({ n: 5, stations });
    expect(financeZone(inp, 'S1')).toBe('red'); // top by delay
    expect(financeZone(inp, 'S5')).toBe('red'); // top by failures
  });

  it('наследование от EconomicsSpec и переопределение на узле', () => {
    let values: LayerValues = {};
    values = setField(values, 'sys', 'finance', 'S2', 'delayCostRate', 10);
    values = setField(values, 'sys', 'finance', 'S2', 'sod', true);
    const inp = input({ values, stations: [st('S1', 0.5, 2, 4), st('S2', 0.5, 2, 4), st('S3', 0.5)] });
    const f1 = financeFieldsFor(inp, 'S1');
    expect(f1.delayCostRate).toBe(DEFAULT_ECONOMICS.costOfDelayPerUnitTime);
    // the price of a lost job — as for the losses of the money screen: revenue + loss price (training: 10 + 45 = 55)
    expect(f1.failureCost).toBe(DEFAULT_ECONOMICS.revenuePerUnit + DEFAULT_ECONOMICS.lostPenalty);
    expect(f1.unitCost).toBe(DEFAULT_ECONOMICS.costPerVisit);
    expect(f1.inherited).toEqual({ unitCost: true, delayCostRate: true, failureCost: true });
    expect(f1.approvalLimit).toBeNull();
    expect(f1.sod).toBeNull();
    const f2 = financeFieldsFor(inp, 'S2');
    expect(f2.delayCostRate).toBe(10);
    expect(f2.inherited.delayCostRate).toBe(false);
    expect(f2.sod).toBe(true);
    expect(nodeDelayCost(inp, 'S1')).toBe(DEFAULT_ECONOMICS.costOfDelayPerUnitTime * 2);
    expect(nodeDelayCost(inp, 'S2')).toBe(20);
    expect(nodeFailureCost(inp, 'S1')).toBe(((DEFAULT_ECONOMICS.revenuePerUnit + DEFAULT_ECONOMICS.lostPenalty) * 4) / 100);
    // the window is unknown → the loss price per run, without division
    expect(nodeFailureCost({ ...inp, window: null }, 'S1')).toBe((DEFAULT_ECONOMICS.revenuePerUnit + DEFAULT_ECONOMICS.lostPenalty) * 4);
    // another spec — another inherited value
    const eco = { ...DEFAULT_ECONOMICS, costOfDelayPerUnitTime: 1 };
    expect(nodeDelayCost({ ...inp, economics: eco }, 'S1')).toBe(2);
    expect(nodeDelayCost({ ...inp, economics: eco }, 'S2')).toBe(20);
  });

  it('нулевые значения не красные', () => {
    const inp = input({ n: 5, stations: Array.from({ length: 5 }, (_, i) => st(`S${i + 1}`, 0.9, 0, 0)) });
    for (const s of inp.net.stations) expect(financeZone(inp, s.id)).toBe('ok');
    expect(financeSummary(inp).map((f) => f.value)).toEqual(['$0', '—', '0']);
  });

  it('нет прогона → none; порог topShare из конфига', () => {
    expect(financeZone(input({ stations: null }), 'S1')).toBe('none');
    const cfg: LayersConfig = { ...DEFAULT_LAYERS_CONFIG, finance: { topShare: 0.4 } };
    const inp = input({ n: 5, stations: ramp(5), config: cfg });
    expect(inp.net.stations.filter((s) => financeZone(inp, s.id) === 'red')).toHaveLength(2);
  });
});

/* ── the registry and key nodes ───────────────────────────────────────────── */

describe('реестр', () => {
  it('порядок, статусы, soon-слои немые', () => {
    // "Systems" is an active layer right after "Finance"
    expect(LAYERS.map((l) => l.id)).toEqual(['flow', 'finance', 'systems', 'people', 'opsec', 'monitoring', 'cyber', 'legal']);
    expect(LAYERS.filter((l) => l.status === 'active').map((l) => l.id)).toEqual(['flow', 'finance', 'systems', 'people', 'cyber']);
    expect(layerById('cyber')!.targets).toEqual(['node', 'edge']);
    const inp = input({ stations: [st('S1', 0.99)] });
    for (const l of LAYERS.filter((x) => x.status === 'soon')) {
      expect(l.zone(inp, 'S1')).toBe('none');
      expect(l.summary(inp)).toEqual([]);
    }
  });
});

describe('ключевые узлы', () => {
  it('порог = min(N, включённых активных); 0 включённых → 0', () => {
    expect(effectiveKeyThreshold(DEFAULT_LAYERS_CONFIG, 2)).toBe(2);
    expect(effectiveKeyThreshold(DEFAULT_LAYERS_CONFIG, 5)).toBe(3);
    expect(effectiveKeyThreshold(DEFAULT_LAYERS_CONFIG, 0)).toBe(0);
    expect(effectiveKeyThreshold({ ...DEFAULT_LAYERS_CONFIG, keyNodeMinRed: 0 }, 2)).toBe(1);
  });

  // S5: red in Flow (ρ) and in Finance (the costliest) → key.
  // S1: red only in Flow (a bottleneck with a small queue) → not key.
  const both = (): LayerInput =>
    input({
      n: 5,
      stations: [st('S1', 0.1, 0.01), st('S2', 0.1, 1), st('S3', 0.1, 2), st('S4', 0.1, 3), st('S5', 0.95, 4)],
      bottleneckId: 'S1',
    });
  const ids = ['SRC', 'S1', 'S2', 'S3', 'S4', 'S5', 'SINK'];

  it('N=3 при двух включённых активных → порог 2: ключевой только красный в обоих', () => {
    const inp = both();
    expect(redLayersAt(inp, ['flow', 'finance'], 'S5')).toEqual(['flow', 'finance']);
    expect(redLayersAt(inp, ['flow', 'finance'], 'S1')).toEqual(['flow']);
    expect(keyNodes(inp, ['flow', 'finance'], ids)).toEqual(['S5']);
  });

  it('0 включённых → пусто', () => {
    expect(keyNodes(both(), [], ids)).toEqual([]);
  });

  it('soon-слои не считаются: flow+все soon → порог 1', () => {
    const inp = both();
    expect(keyNodes(inp, ['flow', 'opsec', 'monitoring', 'cyber', 'legal'], ids)).toEqual(['S1', 'S5']);
    expect(keyNodes(inp, ['opsec', 'cyber'], ids)).toEqual([]);
  });

  it('решение 29.09: «Системы» без данных — серый и вне порога; с данными — считается', () => {
    const inp = both();
    const all: LayerId[] = ['flow', 'finance', 'systems'];
    // without systems: the layer is neutral — threshold 2, S5 (red in Flow and Finance) is key
    expect(layerById('systems')!.zone(inp, 'S5')).toBe('none');
    expect(countedLayers(inp, all)).toEqual(['flow', 'finance']);
    expect(keyNodes(inp, all, ids)).toEqual(['S5']);
    expect(canvasLayerData(inp, { flow: true, finance: true, systems: true } as Record<LayerId, boolean>, true).threshold).toBe(2);
    expect(canvasLayerData(inp, { flow: true, finance: true, systems: true } as Record<LayerId, boolean>, true).rings.S5!.find((r) => r.layer === 'systems')!.zone).toBe('none');
    // systems are described (a manual transfer between critical ones on S5): the layer counts — threshold 3, S5 is red three times
    let v: LayerValues = {};
    v = putSystemsItem(v, 'sys', 'system', { id: 'crm', name: 'CRM', owner: 'x', criticality: 'high' });
    v = putSystemsItem(v, 'sys', 'system', { id: 'acc', name: 'Учёт', owner: 'y', criticality: 'high' });
    const withS5 = { ...inp, values: putSystemsItem(v, 'sys', 'iface', { id: 'i1', from: 'crm', to: 'acc', method: 'manual', node: 'S5' }) };
    expect(countedLayers(withS5, all)).toEqual(all);
    expect(keyNodes(withS5, all, ids)).toEqual(['S5']);
    // systems are described but S5 has no findings: threshold 3, two reds are not enough
    const elsewhere = { ...inp, values: putSystemsItem(v, 'sys', 'iface', { id: 'i1', from: 'crm', to: 'acc', method: 'manual', node: 'S2' }) };
    expect(layerById('systems')!.zone(elsewhere, 'S5')).toBe('ok');
    expect(keyNodes(elsewhere, all, ids)).toEqual([]);
    // broken systems data is also "no data", it does not raise the threshold
    const broken = { ...inp, values: putSystemsItem({}, 'sys', 'iface', { id: 'x', from: 'A', to: 'B', method: 'chat', node: 'S5' }) };
    expect(keyNodes(broken, all, ids)).toEqual(['S5']);
  });
});
