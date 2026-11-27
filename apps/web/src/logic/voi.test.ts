/**
 * Value of information for a decision (`voi.ts`). The flip scene (the same as in robustness.test / ops-report-vs):
 * the base is one fast craftsman (τ = 1), the variant is two slow ones (τ = 1.7); at a low flow the variant is worse, at a high one —
 * better. The flow is an assumption with a range 0.2…0.9 (now 0.3). Step S2, shared by both, has a wide range and moves the result
 * more than the flow but does not change the choice: by span S2 would come first, by value of information — the flow.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { decide, nForHalfWidth, regretOf, sampleSizeFor, valueOfInformation, voiCandidates, voiStop, VOI_N_MAX, type Decided, type VoiExcluded, type VoiReport, type VoiStopIn } from './voi.js';
import type { ScenarioReport, ScenarioSpec } from './scenarios.js';
import { numWord } from './robustness.js';

const M = { tag: 'measured' as const };
const scene = (servers: number, tau: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', label: 'Мастер', serviceMean: tau, serviceCv: 1, servers, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', label: 'Выдача', serviceMean: 5, serviceCv: 0.5, servers: 25, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  params: {
    'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.9 },
    'source.cv': M, 'S1.serviceMean': M, 'S1.serviceCv': M, 'S2.serviceCv': M, 'S2.servers': M,
    'S2.serviceMean': { tag: 'assumed', lo: 2, hi: 20 },
  },
});
const SPECS: ScenarioSpec[] = [
  { id: 'base', label: 'один быстрый', net: scene(1, 1), baseline: true },
  { id: 'var', label: 'два медленных', net: scene(2, 1.7) },
];
const CFG = { seed: 5, R: 8, warmup: 300, horizon: 4000, metric: 'leadMean' as const, minEffectPct: 5 };

describe('U2-П1 voi: решение и что мерить', () => {
  const r = valueOfInformation(SPECS, CFG) as VoiReport;
  it('рекомендация как у compare: при λ = 0,3 вариант хуже — оставить базу', () => {
    expect('refused' in r).toBe(false);
    expect(r.decision!.id).toBe('base');
    expect(r.alternatives.map((a) => a.verdict)).toEqual(['база', 'не рекомендовано']);
  });
  it('мерить первым — поток (он меняет выбор), а не S2 (двигает итог сильнее, выбор не меняет)', () => {
    expect(r.measureFirst).toBe('source.lambda');
    expect(r.spreadOrder[0]).toBe('S2.serviceMean');
    const lam = r.items.find((x) => x.path === 'source.lambda')!;
    const s2 = r.items.find((x) => x.path === 'S2.serviceMean')!;
    expect(lam.evppi).toBeGreaterThan(0);
    expect(lam.switchShare).toBeGreaterThan(0);
    expect(lam.edges.hi).toBe('var');
    expect(s2.evppi).toBe(0);
    expect(s2.switchShare).toBe(0);
    expect(s2.spread).toBeGreaterThan(lam.spread);
    expect(s2.sample.n).toBe(0);
    expect(r.items[0]!.path).toBe('source.lambda');
  });
  it('порог выбора — между числом и верхним краем, объём — формула потока', () => {
    const lam = r.items.find((x) => x.path === 'source.lambda')!;
    expect(lam.threshold!.side).toBe('hi');
    expect(lam.threshold!.at).toBeGreaterThan(0.3);
    expect(lam.threshold!.at).toBeLessThan(0.9);
    expect(lam.threshold!.beyond).toBe('var');
    expect(lam.threshold!.holdsUpTo).toBeLessThan(lam.threshold!.flipsAt);
    // how many arrivals: the 95 % CI of the relative estimate of λ (interval cv 1) is narrower than (threshold − 0.3)/0.3
    // λ̂ = 1/ḡ: the relative half-width is taken from the threshold λₜ (the interval bound does not cross the threshold)
    const rel = (lam.threshold!.at - 0.3) / lam.threshold!.at;
    expect(lam.sample.n).toBe(nForHalfWidth(1, rel));
    expect(lam.sample.unit).toMatch(/приходов/);
    expect(lam.rangeBasis).toBe('mark');
  });
  it('стоп по цене: выбор меняется лишь в хвосте вилки — ожидаемая потеря меньше порога 5 % — мерить не окупается', () => {
    const lam = r.items.find((x) => x.path === 'source.lambda')!;
    const material = Math.abs(r.alternatives[0]!.mean) * 0.05;
    expect(lam.evppi).toBeLessThan(material);
    expect(r.joint!.valid).toBe(16);
    expect(r.joint!.switchShare).toBeGreaterThan(0);
    expect(r.joint!.evpi).toBeLessThanOrEqual(material);
    expect(r.stop.stop).toBe(true);
    expect(r.stop.why).toMatch(/^дальше мерить не окупается: ожидаемая потеря от выбора без замеров \(EVPI все вилки сразу\)/);
    // "measure first" is named anyway: if measuring, then this one
    expect(r.measureFirst).toBe('source.lambda');
  });
  it('тот же выбор при пороге 1 %: потеря больше порога — мерить окупается, первым поток', () => {
    const q = valueOfInformation(SPECS, { ...CFG, minEffectPct: 1 }) as VoiReport;
    expect(q.stop.stop).toBe(false);
    expect(q.stop.why).toMatch(/^мерить окупается: source\.lambda/);
    expect(q.measureFirst).toBe('source.lambda');
  });
  it('измеренные числа и люди без вилки — вне счёта с причиной', () => {
    const kinds = new Map(r.excluded.map((e) => [e.path, e.kind]));
    expect(kinds.get('S1.serviceMean')).toBe('measured');
    expect(kinds.get('S1.servers')).toBe('structural');
    expect(r.items.map((x) => x.path).sort()).toEqual(['S2.serviceMean', 'source.lambda']);
  });
  it('детерминизм по сиду: второй расчёт бит-в-бит', () => {
    expect(JSON.stringify(valueOfInformation(SPECS, CFG))).toBe(JSON.stringify(r));
  });
  it('стоп «не окупается»: вилка потока узкая (0,25…0,35) — выбор нигде не меняется', () => {
    const narrow = SPECS.map((s) => ({ ...s, net: { ...s.net, params: { ...s.net.params, 'source.lambda': { tag: 'assumed' as const, lo: 0.25, hi: 0.35 }, 'S2.serviceMean': M } } }));
    const q = valueOfInformation(narrow, CFG) as VoiReport;
    expect(q.measureFirst).toBeNull();
    expect(q.stop.stop).toBe(true);
    expect(q.stop.why).toMatch(/^дальше мерить не окупается/);
    expect(q.items.every((x) => x.evppi === 0)).toBe(true);
  });
  it('рекомендован вариант — порог существенности стопа от среднего БАЗЫ (как у правила решения), не от итога варианта', () => {
    const swapped: ScenarioSpec[] = [{ ...SPECS[1]!, baseline: true }, { ...SPECS[0]!, baseline: undefined }];
    const q = valueOfInformation(swapped, CFG) as VoiReport;
    expect(q.decision!.id).toBe('base');
    const baseMean = q.alternatives.find((a) => a.id === 'var')!.mean;
    const recMean = q.alternatives.find((a) => a.id === 'base')!.mean;
    expect(Math.abs(baseMean - recMean)).toBeGreaterThan(0.01 * baseMean);
    expect(q.stop.why).toContain(`порога существенности ${numWord(Math.abs(baseMean) * 0.05)}`);
  });
  it('один вариант — развилки нет: ценность для решения не определена, только размах', () => {
    const q = valueOfInformation([SPECS[0]!], CFG) as VoiReport;
    expect(q.decision).toBeNull();
    expect(q.measureFirst).toBeNull();
    expect(q.joint).toBeNull();
    expect(q.stop.stop).toBe(false);
    expect(q.stop.why).toMatch(/^развилки нет/);
    expect(q.items.every((x) => x.evppiRel === null && x.sample.n === null)).toBe(true);
  });
});

describe('U2-П1 voi: кандидаты', () => {
  it('без вилки — допущение ±25 %, доли внутри 0…1; ноль и cv при профиле — вне счёта', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1, route: 'A', profile: { kind: 'piecewise', steps: [{ until: 12, rate: 1 }, { until: 24, rate: 1 }] } },
      stations: [{ id: 'A', label: 'A', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 0.9 }, { to: 'A', prob: 0.1 }] }],
    } as SandboxNet;
    const ex: VoiExcluded[] = [];
    const c = voiCandidates(net, 'leadMean', 0.25, ex);
    const m = new Map(c.map((x) => [x.path, x]));
    expect(m.get('A.serviceMean')).toMatchObject({ lo: 0.375, hi: 0.625, basis: 'default' });
    expect(m.get('source.lambda')).toMatchObject({ lo: 0.75, hi: 1.25 });
    expect(m.get('A.to.SINK')!.hi).toBe(1);
    const why = new Map(ex.map((e) => [e.path, e.kind]));
    expect(why.get('source.cv')).toBe('dead');
    expect(why.get('A.serviceCv')).toBe('unmovable');
    expect(why.get('A.servers')).toBe('structural');
  });
});

describe('U2-П1 voi: объём выборки', () => {
  const net = SPECS[0]!.net;
  it('t-поправка: наименьшее n, при котором t·σ/√n ≤ δ (не колеблется 6↔7)', () => {
    expect(nForHalfWidth(1, 1)).toBe(7);
    expect(nForHalfWidth(1, 0.2)).toBe(97);
  });
  it('время шага: σ = cv·μ; поток: относительная; доля: биномиальная с полом n·p ≥ 10', () => {
    expect(sampleSizeFor(net, 'S1.serviceMean', 1, 0.2).n).toBe(97);
    expect(sampleSizeFor(net, 'source.lambda', 0.3, 0.03).n).toBe(385);
    // threshold 1.25 at λ = 1: half-width 0.25/1.25 = 0.2 (not 0.25)
    expect(sampleSizeFor(net, 'source.lambda', 1, 0.25, 1.25).n).toBe(nForHalfWidth(1, 0.2));
    expect(sampleSizeFor(net, 'source.lambda', 1, 0.25, 0.75).n).toBe(nForHalfWidth(1, 0.25 / 0.75));
    const two: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, out: [{ to: 'S2', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.7 }] }, net.stations[1]!] };
    expect(sampleSizeFor(two, 'S1.to.S2', 0.3, 0.05).n).toBe(323);
    const s = sampleSizeFor(two, 'S1.to.S2', 0.3, 0.3);
    expect(s.n).toBe(34);
    expect(s.conditions.join(' ')).toMatch(/поднято до 34/);
  });
  it('отказы с причиной: люди, разброс, порог в числе, граница выбора, cv = 0', () => {
    expect(sampleSizeFor(net, 'S1.servers', 1, 0.5).refused).toMatch(/пересчитывают/);
    expect(sampleSizeFor(net, 'S1.serviceCv', 1, 0.5).refused).toMatch(/нормальность/);
    expect(sampleSizeFor(net, 'S1.serviceMean', 1, 0).refused).toMatch(/равноценны/);
    expect(sampleSizeFor(net, 'S1.serviceMean', 1, 0.001).refused).toMatch(new RegExp(`больше ${VOI_N_MAX}`));
    const flat: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, serviceCv: 0 }, net.stations[1]!] };
    expect(sampleSizeFor(flat, 'S1.serviceMean', 1, 0.2).refused).toMatch(/cv = 0/);
    expect(sampleSizeFor(net, 'S1.serviceMean', 1, 0.2).n).not.toBeNull();
  });
  it('форма «по квантилям» — σ из мёртвого cv не берётся: отказ', () => {
    const q: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, shape: 'quantiles' } as SandboxNet['stations'][number], net.stations[1]!] };
    expect(sampleSizeFor(q, 'S1.serviceMean', 1, 0.2).refused).toMatch(/по квантилям/);
  });
  it('cv > 1 — не меньше 30 наблюдений', () => {
    const heavy: SandboxNet = { ...net, stations: [{ ...net.stations[0]!, serviceCv: 2 }, net.stations[1]!] };
    const s = sampleSizeFor(heavy, 'S1.serviceMean', 1, 5);
    expect(s.n).toBe(30);
  });
});

describe('U2-П1 voi: замки решения, потери и стопа (мутации)', () => {
  const row = (id: string, mean: number, diff: number, verdict: string) => ({ id, label: id, mean, diff, ciLo: 0, ciHi: 0, verdict, lossShare: 0, replicationsNeeded: null });
  const rep = {
    rows: [row('b', 10, 0, 'indistinguishable'), row('v', 9.8, -0.2, 'better')],
    run: { scenarios: [{ id: 'b', mean: 10, perRep: [10, 10] }, { id: 'v', mean: 9.8, perRep: [9.8, 9.8] }] },
  } as unknown as ScenarioReport;
  it('решение: значимо лучше, но меньше порога существенности — оставить базу (как compare)', () => {
    expect(decide(rep, 'b', true, 5).id).toBe('b');
    expect(decide(rep, 'b', true, 1).id).toBe('v');
  });
  const dd = (v: number[]): Decided => ({ id: 'v', sign: -1, means: new Map(), per: new Map([['b', [10, 10, 10, 10]], ['v', v]]), keys: new Map(), baseMean: 10 });
  it('потеря: только значимая парная разность; в шуме — 0 и «мягко»', () => {
    expect(regretOf(dd([9, 11, 8, 11.5]), 'b')).toEqual({ regret: 0, soft: true });
    const r = regretOf(dd([9, 9.1, 8.9, 9]), 'b');
    expect(r.soft).toBe(false);
    expect(r.regret).toBeCloseTo(1, 12);
    expect(regretOf({ ...dd([9, 9, 9, 9]), id: 'b' }, 'b')).toEqual({ regret: 0, soft: false });
  });
  const X: VoiStopIn = {
    hasDecision: true, candidates: 2, joint: { samples: 16, valid: 16, switchShare: 0, evpi: 0, evpiRel: 0 }, maxItem: 0, anySwitch: false,
    material: 1, best: null, unit: 'ч', minEffectPct: 5, decisionLabel: 'база', capped: 0, R: 8,
  };
  it('стоп (1): выбор нигде не меняется', () => {
    expect(voiStop(X)).toMatchObject({ stop: true, why: expect.stringMatching(/^дальше мерить не окупается: ни одно число/) });
  });
  it('стоп (2): меняется, но потеря ≤ порога; каждый конъюнкт нужен', () => {
    const cost = /^дальше мерить не окупается: ожидаемая потеря/;
    expect(voiStop({ ...X, anySwitch: true, maxItem: 0.5 }).why).toMatch(cost);
    expect(voiStop({ ...X, maxItem: 0.5 }).why).toMatch(cost);
    expect(voiStop({ ...X, joint: { ...X.joint!, switchShare: 0.1, evpi: 0.5 } }).why).toMatch(cost);
    // the joint loss exceeds the threshold — measure (one at a time is not enough)
    expect(voiStop({ ...X, joint: { ...X.joint!, switchShare: 0.3, evpi: 2 }, maxItem: 0.5, anySwitch: true }).stop).toBe(false);
    // the loss of one number exceeds the threshold — measure it
    const b = voiStop({ ...X, joint: { ...X.joint!, switchShare: 0.1, evpi: 0.5 }, maxItem: 2, anySwitch: true, best: { path: 'p', evppi: 2, n: 40 } });
    expect(b).toEqual({ stop: false, why: 'мерить окупается: p — ожидаемая потеря без замера 2 ч (порог существенности 1); после 40 наблюдений пересчитайте' });
  });
  it('выбор меняется, а потеря в шуме — «не различить, поднимите --R», не стоп; лимит сетки — не стоп', () => {
    expect(voiStop({ ...X, anySwitch: true })).toMatchObject({ stop: false, why: expect.stringMatching(/^не различить: .*R = 8\) — поднимите --R/) });
    expect(voiStop({ ...X, joint: { ...X.joint!, switchShare: 0.2, evpi: 0 } }).stop).toBe(false);
    expect(voiStop({ ...X, capped: 2 })).toMatchObject({ stop: false, why: expect.stringMatching(/лимит сетки, ещё 2/) });
    expect(voiStop({ ...X, capped: 2, maxItem: 0.5, anySwitch: true })).toMatchObject({ stop: false, why: expect.stringMatching(/лимит сетки/) });
  });
  it('без развилки и без чисел', () => {
    expect(voiStop({ ...X, hasDecision: false }).stop).toBe(false);
    expect(voiStop({ ...X, candidates: 0 })).toEqual({ stop: true, why: 'неизмеренных живых чисел нет — мерить нечего' });
  });
});
