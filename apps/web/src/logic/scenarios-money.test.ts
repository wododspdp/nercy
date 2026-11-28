/**
 * Money in variant comparison. Locks:
 *  1. a variant's profit is computed on ITS network (shifts, rates) and at the prices passed into the set — not on the base, not silently
 *     at training prices;
 *  2. a variant differing only in a rate is the same engine world: the difference is EXACT, the verdict is by sign, not "cannot be
 *     distinguished, add replications" (measured before the fix: −$4000 with the verdict "cannot be distinguished");
 *  3. exactness is not handed out where the world is different (another engine network, independent seeds);
 *  4. the "verdict on all metrics" family did not grow — profit is only in the single comparison;
 *  5. what is conditional in the money — in words, before the numbers.
 */
import { describe, it, expect } from 'vitest';
import { replicate, hashNetwork } from '@ops/core';
import { SANDBOX_SINK, toNetworkCfg, type SandboxNet } from './sandbox.js';
import {
  scenarioReport, scenarioMetric, compareScenarios, rankScenarios, runScenarioSet, multiMetricReport,
  SCENARIO_METRICS, COMPARE_METRICS, engineFingerprint, type ScenarioSpec,
} from './scenarios.js';
import { DEFAULT_ECONOMICS, evaluateRunEconomics, type EconomicsSpec } from './economics.js';
import { moneyNotes, compareRunCfg, SCENARIO_RUN } from './scenario-screen.js';
import { compareHeadline } from './compare-headline.js';

const one = (servers: number, rate?: number, serviceMean = 1): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{
    id: 'S1', label: 'Приёмка', serviceMean, serviceCv: 1, servers,
    ...(rate !== undefined ? { rate } : {}), out: [{ to: SANDBOX_SINK, prob: 1 }],
  }],
});

const RUN = { seed: 7, R: 10, warmup: 200, horizon: 2200, metric: 'profit' as const };
const WINDOW = RUN.horizon - RUN.warmup;
const set = (b: SandboxNet, a: SandboxNet = one(2, 1)): ScenarioSpec[] => [
  { id: 'a', label: 'база', net: a, baseline: true },
  { id: 'b', label: 'вариант', net: b },
];
const OWN: EconomicsSpec = {
  costPerServer: 4, costPerBufferSlot: 0.5, costOfDelayPerUnitTime: 2, revenuePerUnit: 25,
  slaBreachPenalty: 3, sloLeadTime: 8, costPerVisit: 0.1, lostPenalty: 60,
};

describe('Д2: прибыль варианта — по его сети и по ценам набора', () => {
  it('perRep = экономика КАЖДОЙ репликации этого варианта (его ставка), цены — переданные', () => {
    const specs = set(one(3, 2), one(2, 1));
    const run = runScenarioSet(specs, { ...RUN, economics: OWN });
    for (const s of specs) {
      const reps = replicate(toNetworkCfg(s.net), { seed: RUN.seed, R: RUN.R, warmup: RUN.warmup, horizon: RUN.horizon });
      const want = reps.map((r) => evaluateRunEconomics(s.net, r, OWN, RUN.warmup).profit);
      expect(run.scenarios.find((x) => x.id === s.id)!.perRep).toEqual(want);
    }
    expect(run.economics).toEqual(OWN);
  });

  it('без цен — учебные, и отчёт это помнит (подпись из отчёта)', () => {
    const run = runScenarioSet(set(one(2, 2)), RUN);
    expect(run.economics).toEqual(DEFAULT_ECONOMICS);
    const own = runScenarioSet(set(one(2, 2)), { ...RUN, economics: { ...DEFAULT_ECONOMICS, revenuePerUnit: 20 } });
    // revenue doubled — the base profit grew by exactly 10 × the delivered
    expect(own.scenarios[0]!.mean).toBeGreaterThan(run.scenarios[0]!.mean + 1000);
  });

  it('метрика названа деньгами: «больше — лучше», формат $, знаменатель про ставки вариантов', () => {
    const d = scenarioMetric('profit');
    expect(d.lowerIsBetter).toBe(false);
    expect(d.format!(-1234.4)).toBe('−$1\u00a0234');
    expect(d.denominator).toContain('свои у каждого варианта');
  });
});

describe('🔴 Д2: только ставка → разница ТОЧНАЯ, вердикт по знаку', () => {
  it('дороже люди → «хуже» ровно на ставку × время, интервал — точка, совета «добавьте репликаций» нет', () => {
    const rep = scenarioReport(set(one(2, 2)), RUN);
    const p = rep.comparison.pairwise[0]!;
    expect(p.exact).toBe(true);
    expect(p.diff).toBeCloseTo(-1 * 2 * WINDOW, 6); // +1 to the rate × 2 people × the window
    expect(p.verdict).toBe('worse');
    expect(p.ci.lo).toBe(p.diff);
    expect(p.ci.hi).toBe(p.diff);
    expect(p.replicationsNeeded).toBeNull();
    const texts = rep.warnings.map((w) => w.text).join(' | ');
    expect(texts).toContain('разница ТОЧНАЯ');
    expect(texts).not.toContain('добавьте репликаций');
    expect(rep.ranking.strictOrder).toBe(true);
  });

  it('дешевле люди → «лучше»', () => {
    const p = scenarioReport(set(one(2, 0.5)), RUN).comparison.pairwise[0]!;
    expect(p.verdict).toBe('better');
    expect(p.diff).toBeCloseTo(0.5 * 2 * WINDOW, 6);
  });

  it('тот же мир и ноль разницы (метрика потока) → «различать нечего», а не «нужно R≈1»', () => {
    const p = scenarioReport(set(one(2, 2)), { ...RUN, metric: 'leadMean' }).comparison.pairwise[0]!;
    expect(p.exact).toBe(true);
    expect(p.diff).toBe(0);
    expect(p.verdict).toBe('indistinguishable');
    expect(p.replicationsNeeded).toBe(Infinity);
  });

  it('другая сеть движка — НЕ точная: вердикт по статистике', () => {
    const p = scenarioReport(set(one(3, 1)), RUN).comparison.pairwise[0]!;
    expect(p.exact).toBe(false);
    expect(p.ci.hi - p.ci.lo).toBeGreaterThan(0);
  });

  it('независимые сиды — НЕ точная, даже если сеть та же', () => {
    const run = runScenarioSet(set(one(2, 2)), { ...RUN, scheme: 'independent' });
    const p = compareScenarios(run).pairwise[0]!;
    expect(p.exact).toBe(false);
  });

  it('точность держится на ДВУХ условиях: тот же отпечаток движка И тот же сид', () => {
    const run = runScenarioSet(set(one(2, 2)), RUN);
    const [a, b] = run.scenarios;
    expect(a!.engineKey).toBeDefined();
    expect(a!.engineKey).toBe(b!.engineKey);
    const reseeded = { ...run, scenarios: [a!, { ...b!, seed: b!.seed + 1 }] };
    expect(compareScenarios(reseeded).pairwise[0]!.exact).toBe(false);
    const rekeyed = { ...run, scenarios: [a!, { ...b!, engineKey: 'другой' }] };
    expect(compareScenarios(rekeyed).pairwise[0]!.exact).toBe(false);
  });
});

describe('Д2: семья «по всем метрикам» не выросла', () => {
  it('пять метрик потока в семье, прибыль — только в списке одиночного сравнения', () => {
    expect(SCENARIO_METRICS.map((m) => m.id)).toEqual(['leadMean', 'leadP95', 'throughput', 'wip', 'lossShare']);
    expect(COMPARE_METRICS.map((m) => m.id)).toEqual([...SCENARIO_METRICS.map((m) => m.id), 'profit']);
    const multi = multiMetricReport(set(one(3, 1)), { ...RUN, R: 3 });
    expect(new Set(multi.verdicts.map((v) => v.metric)).has('profit' as never)).toBe(false);
  });
});

describe('Д2: что в деньгах условно — до чисел', () => {
  const nets = (b: SandboxNet, a: SandboxNet = one(2, 1)): Array<{ id: string; label: string; net: SandboxNet }> =>
    set(b, a).map((s) => ({ id: s.id, label: s.label, net: s.net }));

  it('не денежная метрика — молчит', () => {
    expect(moneyNotes(scenarioReport(set(one(2, 2)), { ...RUN, metric: 'leadMean' }), nets(one(2, 2)))).toEqual([]);
    expect(moneyNotes(null, nets(one(2, 2)))).toEqual([]);
  });

  it('учебные цены — названы', () => {
    const notes = moneyNotes(scenarioReport(set(one(2, 2)), RUN), nets(one(2, 2)));
    expect(notes.join(' ')).toContain('Цены не заданы');
  });

  it('свои цены и все ставки — пусто', () => {
    expect(moneyNotes(scenarioReport(set(one(2, 2)), { ...RUN, economics: OWN }), nets(one(2, 2)))).toEqual([]);
  });

  it('вариант без ставки назван по имени — и база без ставки тоже', () => {
    const r1 = scenarioReport(set(one(2)), { ...RUN, economics: OWN });
    const n1 = moneyNotes(r1, nets(one(2)));
    expect(n1).toHaveLength(1);
    expect(n1[0]).toContain('вариант — у 1 из 1');
    expect(n1[0]).not.toContain('база');
    expect(n1[0]).toContain('цене прибора 4');
    const n2 = moneyNotes(scenarioReport(set(one(2, 1), one(2)), { ...RUN, economics: OWN }), nets(one(2, 1), one(2)));
    expect(n2[0]).toContain('база — у 1 из 1');
  });
});

describe('Д2: вывод одной фразой — деньгами', () => {
  it('«$X → $Y», разница в долларах, без «в N раза»', () => {
    const rep = scenarioReport(set(one(2, 2)), RUN);
    const [line] = compareHeadline(rep.rows, rep.comparison.baselineId, scenarioMetric('profit'));
    expect(line!.tone).toBe('bad');
    expect(line!.text).toMatch(/прибыль за окно \$[\d\u00a0]+ → \$[\d\u00a0]+ \(меньше на \$4\u00a0000\)/);
    expect(line!.text).not.toContain('раза');
  });
});

describe('Д2: прогон сравнения получает цены Конструктора', () => {
  it('цены, сид и R — из живого стора; окно — своё', () => {
    const cfg = compareRunCfg({ seed: 11, replications: 1, economics: OWN }, 'profit');
    expect(cfg).toEqual({ seed: 11, R: 2, ...SCENARIO_RUN, metric: 'profit', economics: OWN });
  });
});

describe('Д2: заметки только о прогнанных', () => {
  it('сценарий с ошибкой сети не гонялся — о его ставке не говорим', () => {
    const broken: SandboxNet = { ...one(2), stations: one(2).stations.map((s) => ({ ...s, servers: 0 })) };
    const specs: ScenarioSpec[] = [...set(one(2, 1)), { id: 'c', label: 'сломанный', net: broken }];
    const rep = scenarioReport(specs, { ...RUN, economics: OWN });
    expect(rep.run.scenarios.find((x) => x.id === 'c')!.issues.length).toBeGreaterThan(0);
    expect(moneyNotes(rep, specs.map((x) => ({ id: x.id, label: x.label, net: x.net })))).toEqual([]);
  });
});

describe('🔴 ревью 8e6fa8e (HIGH-1): порядок ключей значим для движка — «точно» не раздаётся по канонизированному хэшу', () => {
  /** a job collects marks x and y; at the fork the weight is by the FIRST matching mark in the key order of `probByTag` */
  const tagged = (w: Record<string, number>, w2: Record<string, number>): SandboxNet => ({
    source: { lambda: 0.5, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1, tag: 'x' }] },
      { id: 'S2', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1, tag: 'y' }] },
      { id: 'S3', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [
        { to: SANDBOX_SINK, prob: 0.5, probByTag: w }, { to: 'S4', prob: 0.5, probByTag: w2 }] },
      { id: 'S4', serviceMean: 1.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  });
  const xy = tagged({ x: 0.9, y: 0.1 }, { x: 0.1, y: 0.9 });
  const yx = tagged({ y: 0.1, x: 0.9 }, { y: 0.9, x: 0.1 });

  it('сцена не вырождена: канонизированный хэш одинаков, движок — нет', () => {
    expect(hashNetwork(toNetworkCfg(xy))).toBe(hashNetwork(toNetworkCfg(yx)));
    const r = runScenarioSet(set(yx, xy), { ...RUN, metric: 'leadMean' });
    expect(Math.abs(r.scenarios[1]!.mean - r.scenarios[0]!.mean)).toBeGreaterThan(1);
  });

  it('отпечаток движка различает порядок ключей', () => {
    expect(engineFingerprint(toNetworkCfg(xy))).not.toBe(engineFingerprint(toNetworkCfg(yx)));
    expect(engineFingerprint(toNetworkCfg(xy))).toBe(engineFingerprint(toNetworkCfg(tagged({ x: 0.9, y: 0.1 }, { x: 0.1, y: 0.9 }))));
  });

  it('разница по статистике: не «точная», интервал не точка, предупреждения «ТОЧНАЯ» нет', () => {
    for (const metric of ['leadMean', 'profit'] as const) {
      const rep = scenarioReport(set(yx, xy), { ...RUN, metric });
      const p = rep.comparison.pairwise[0]!;
      expect(p.exact).toBe(false);
      expect(p.ci.hi - p.ci.lo).toBeGreaterThan(0);
      expect(rep.warnings.map((w) => w.text).join(' ')).not.toContain('ТОЧНАЯ');
    }
  });

  it('второй замок: тот же ключ и сид, но разности шумят — НЕ точная (ключ соврал → статистика)', () => {
    const run = runScenarioSet(set(one(3, 1)), RUN);
    const [a, b] = run.scenarios;
    const forged = { ...run, scenarios: [a!, { ...b!, engineKey: a!.engineKey! }] };
    const p = compareScenarios(forged).pairwise[0]!;
    expect(p.exact).toBe(false);
    expect(p.ci.hi - p.ci.lo).toBeGreaterThan(0);
  });

  it('прогон кладёт в сценарий ИМЕННО отпечаток с порядком ключей', () => {
    const r = runScenarioSet(set(yx, xy), { ...RUN, metric: 'leadMean' });
    expect(r.scenarios[0]!.engineKey).toBe(engineFingerprint(toNetworkCfg(xy)));
    expect(r.scenarios[1]!.engineKey).toBe(engineFingerprint(toNetworkCfg(yx)));
  });

  it('ранжирование: поддельный общий ключ при шумных разностях не даёт «порядок различим»', () => {
    // the same key and seed, the differences are NOISY around a tiny mean — statistics does not distinguish them;
    // without the second lock "exact" would declare both a verdict and an order
    const run = runScenarioSet(set(one(2, 1)), { ...RUN, metric: 'leadMean' });
    const [a, b] = run.scenarios;
    const noisy = a!.perRep.map((x, i) => x + (i % 2 === 0 ? 0.01 : -0.009));
    const forged = { ...run, scenarios: [a!, { ...b!, perRep: noisy, mean: noisy.reduce((u, v) => u + v, 0) / noisy.length }] };
    expect(a!.engineKey).toBe(b!.engineKey);
    expect(rankScenarios(forged).strictOrder).toBe(false);
    expect(compareScenarios(forged).pairwise[0]!.verdict).toBe('indistinguishable');
  });

  it('один повтор: постоянство разностей не проверить — «точно» не объявляется', () => {
    expect(compareScenarios(runScenarioSet(set(one(2, 2)), { ...RUN, R: 1 })).pairwise[0]!.exact).toBe(false);
    expect(compareScenarios(runScenarioSet(set(one(2, 2)), { ...RUN, R: 2 })).pairwise[0]!.exact).toBe(true);
  });

  it('у точной пары «отвергнуто» следует вердикту (LOW-5)', () => {
    expect(scenarioReport(set(one(2, 2)), RUN).comparison.pairwise[0]!.holmRejects).toBe(true);
    expect(scenarioReport(set(one(2, 1)), RUN).comparison.pairwise[0]!.holmRejects).toBe(false);
  });
});

describe('ревью 8e6fa8e (MED-2): окно сравнения названо рядом с деньгами', () => {
  const nets = set(one(2, 2)).map((s) => ({ id: s.id, label: s.label, net: s.net }));
  it('окно Конструктора другое — сказано числами, что суммы не сравнивать напрямую', () => {
    const notes = moneyNotes(scenarioReport(set(one(2, 2)), { ...RUN, economics: OWN }), nets, { warmup: 1000, horizon: 8000 });
    expect(notes).toEqual([
      `Суммы — за окно сравнения ${WINDOW} ед. времени (прогрев 200, горизонт 2200); сводка Конструктора считает за 7000 — с её суммами напрямую не сравнивать.`,
    ]);
  });
  it('окна совпали — молчит; один край разный — говорит', () => {
    const rep = scenarioReport(set(one(2, 2)), { ...RUN, economics: OWN });
    expect(moneyNotes(rep, nets, { warmup: 200, horizon: 2200 })).toEqual([]);
    expect(moneyNotes(rep, nets, { warmup: 200, horizon: 3000 })).toHaveLength(1);
    expect(moneyNotes(rep, nets, { warmup: 100, horizon: 2200 })).toHaveLength(1);
  });
});
