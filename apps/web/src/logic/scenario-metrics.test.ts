/**
 * Locks for the verdict on EVERY metric (`scenarios.ts`).
 *
 * The main danger here is a degenerate scene: a lock holds on a set
 * where the statement is true by chance. So every substantive lock
 * here is PAIRED: a scene where the mechanics says "significant" and a scene where THE SAME
 * mechanics says "cannot be distinguished". A one-sided lock (only "significant"
 * or only "cannot") passes for broken code too — the constant "always yes"
 * greens the first half, the constant "always no" the second.
 */
import { describe, it, expect } from 'vitest';
import { normInv, spearman } from '@ops/analytic';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import {
  runScenarioSet, runScenarioSetAllMetrics, compareAllMetrics, multiMetricReport,
  metricAgreement, minimalDetectableEffect, criticalMultiplier,
  SCENARIO_METRICS,
  type ScenarioSpec, type ScenarioRunCfg, type ScenarioMultiRun, type ScenarioSetRun,
  type ScenarioMetricId, type MetricPairVerdict,
} from './scenarios.js';

/* ═══════════════════════ networks ═══════════════════════ */

const one = (serviceMean: number, servers = 1, serviceCv = 1): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean, serviceCv, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

const tandem1 = (m1: number, c1: number, m2: number): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: m1, serviceCv: 1, servers: c1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: m2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

/** a failure self-loop: the fewer attempts, the faster — and the more losses */
const retryLoop = (maxAttempts: number): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    {
      id: 'S1', serviceMean: 1.2, serviceCv: 1, servers: 1,
      out: [
        { to: SANDBOX_SINK, prob: 0.6 },
        { to: 'S1', prob: 0.4, retry: { maxAttempts, backoff: { kind: 'const', delay: 0.3 } } },
      ],
    },
  ],
});

const BASE_CFG: ScenarioRunCfg = {
  seed: 20260730, R: 12, warmup: 200, horizon: 2200, metric: 'leadMean',
};

const spec = (id: string, label: string, net: SandboxNet, baseline = false): ScenarioSpec =>
  ({ id, label, net, ...(baseline ? { baseline: true } : {}) });

const pick = (vs: readonly MetricPairVerdict[], id: ScenarioMetricId, bId = 'B'): MetricPairVerdict =>
  vs.find((v) => v.metric === id && v.bId === bId)!;

/* ═══════════════════════ 1. five metrics — ONE run ═══════════════════════ */

describe('вердикт по метрикам · многометричный отчёт — тот же самый замер', () => {
  it('perRep каждой метрики побитово совпадает с помётричным runScenarioSet', () => {
    /**
     * Otherwise "time improved while flow dropped" could not be attributed to one
     * network: the metrics would be computed on different worlds.
     */
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.9))];
    const multi = runScenarioSetAllMetrics(set, BASE_CFG);
    for (const def of SCENARIO_METRICS) {
      const single = runScenarioSet(set, { ...BASE_CFG, metric: def.id });
      expect(multi.byMetric[def.id].scenarios.map((s) => s.perRep))
        .toEqual(single.scenarios.map((s) => s.perRep));
    }
  }, 120_000);

  it('у каждой метрики назван ЗНАМЕНАТЕЛЬ, и он попадает в текст вердикта', () => {
    // a metric over survivors is forbidden: the denominator is named on screen
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.85))],
      BASE_CFG,
    );
    for (const v of rep.verdicts) {
      expect(v.denominator.length).toBeGreaterThan(10);
      expect(v.text).toContain(`знаменатель: ${v.denominator}`);
    }
    // pass time is a metric over the DEPARTED: these are the survivors, and it is said aloud
    expect(pick(rep.verdicts, 'leadMean').denominator).toContain('УШЕДШИМ в сток');
    expect(pick(rep.verdicts, 'leadMean').denominator).toContain('застрявшие в знаменатель не входят');
    expect(pick(rep.verdicts, 'lossShare').denominator).toContain('от ВОШЕДШИХ заявок');
  }, 120_000);
});

/* ═══════════════════════ 2. PAIRED SCENES: an effect exists / no effect ═══════════════════════ */

describe('вердикт по метрикам · ПАРА СЦЕН: «значимо» и «различить нельзя»', () => {
  /** MEASUREMENT of the scene with an effect: the station is 15% faster, R=12, seed 20260730 */
  const EFFECT = [spec('A', 'как есть', one(1.0), true), spec('B', 'станция на 15% быстрее', one(0.85))];

  it('СЦЕНА С ЭФФЕКТОМ: «лучше значимо» словами, с размером и полушириной', () => {
    const rep = multiMetricReport(EFFECT, BASE_CFG);
    const lead = pick(rep.verdicts, 'leadMean');
    console.log(`[эффект] ${rep.headline}`);
    console.log(`[эффект] ${lead.text}`);

    expect(lead.verdict).toBe('better');
    // measured numbers, not "approximately"
    expect(lead.diff).toBeCloseTo(-1.9808, 3);
    expect(lead.half).toBeCloseTo(0.4205, 3);
    expect(lead.baseMean).toBeCloseTo(4.3272, 3);
    expect(lead.relDiff).toBeCloseTo(-0.4578, 3);
    // the interval of the difference does NOT cover zero — the same statement from the other side
    expect(lead.ci.hi).toBeLessThan(0);
    expect(lead.text).toContain('ЛУЧШЕ ЗНАЧИМО');
    expect(lead.text).toContain('±');
    // and the budget promise: an effect of this size is distinguishable at R ≤ the current one
    expect(lead.replicationsForEffect).toBeLessThanOrEqual(BASE_CFG.R);

    // p95 and WIP are significant too; flow is not: the metrics are DIFFERENT, and so are the verdicts
    expect(pick(rep.verdicts, 'leadP95').verdict).toBe('better');
    expect(pick(rep.verdicts, 'wip').verdict).toBe('better');
    expect(pick(rep.verdicts, 'throughput').verdict).toBe('indistinguishable');
    expect(rep.multiplicity.findings).toBe(3);
  }, 120_000);

  it('ТА ЖЕ СЦЕНА: по потоку — «различить нельзя» с ЧИСЛОМ репликаций', () => {
    const rep = multiMetricReport(EFFECT, BASE_CFG);
    const th = pick(rep.verdicts, 'throughput');
    console.log(`[эффект/поток] ${th.text}`);
    expect(th.verdict).toBe('indistinguishable');
    expect(th.text).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
    // an answer "cannot" without a number of replications is useless — the number is named
    expect(th.replicationsForEffect).toBe(293);
    expect(th.text).toContain('нужно ≈293');
    expect(th.text).toContain('мощностью 80%');
    // and the inverse quantity: what is distinguishable at all on the current budget
    expect(th.mde).toBeCloseTo(0.0027, 4);
    expect(th.text).toContain('различим эффект от');
  }, 120_000);

  it('СЦЕНА БЕЗ ЭФФЕКТА (парная): две ОДИНАКОВЫЕ сети на разных потоках → «нельзя» ВЕЗДЕ', () => {
    /**
     * The difference is exactly zero by construction. If the verdict rested on anything
     * other than the threshold, it would fire here: the means do differ.
     */
    const set = [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))];
    const rep = multiMetricReport(set, { ...BASE_CFG, scheme: 'independent' });
    console.log(`[A/A] ${rep.headline}`);
    console.log(`[A/A] ${rep.budget.text}`);
    expect(rep.verdicts.every((v) => v.verdict === 'indistinguishable')).toBe(true);
    expect(rep.multiplicity.findings).toBe(0);
    expect(rep.headline).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
    // a naive look WOULD give an answer: the means differ on all metrics with spread
    const naive = rep.verdicts.filter((v) => v.diff !== 0).length;
    expect(naive).toBe(4);
    // and the budget is named by a number
    expect(rep.budget.forAny).toBe(46);
    expect(rep.budget.text).toContain('≈46');
  }, 120_000);

  it('A/A на ОБЩИХ потоках: Δ ровно ноль — и это НЕ «мало данных»', () => {
    const set = [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))];
    const rep = multiMetricReport(set, BASE_CFG);
    for (const v of rep.verdicts) {
      expect(v.diff).toBe(0);
      expect(v.verdict).toBe('indistinguishable');
      expect(v.text).toContain('РАЗНИЦЫ НЕТ');
      expect(v.replicationsForEffect).toBe(Infinity);
    }
    expect(rep.budget.hopeless.length).toBe(5);
    expect(rep.budget.forAny).toBeNull();
    expect(rep.budget.text).toContain('ни по одному нельзя назвать бюджет');
  }, 120_000);
});

/* ═══════════════════════ 3. THE "significant at least somewhere" TRAP ═══════════════════════ */

describe('вердикт по метрикам · поправка на СЕМЬЮ, а не на сценарии', () => {
  /**
   * The scene is chosen by measurement: "+a server on a non-bottleneck" gives an effect whose
   * t-statistic lies STRICTLY BETWEEN the threshold of one comparison (2.365) and the threshold
   * of a family of five metrics (3.499). Exactly the case where "significance" is born
   * from the number of axes checked, not from the physics.
   */
  const WINDOW = [
    spec('A', 'как есть', tandem1(0.15, 1, 1.0), true),
    spec('B', '+прибор на не-горлышке', tandem1(0.15, 2, 1.0)),
  ];
  const CFG: ScenarioRunCfg = { ...BASE_CFG, R: 8 };

  it('🔴 t в ОКНЕ между порогами: без поправки на метрики — находка, с поправкой — нет', () => {
    const rep = multiMetricReport(WINDOW, CFG);
    const m = rep.multiplicity;
    const lead = pick(rep.verdicts, 'leadMean');
    const wip = pick(rep.verdicts, 'wip');
    console.log(
      `[ловушка] m=${m.comparisons} порог ${m.criticalPlain.toFixed(3)}→${m.criticalAdjusted.toFixed(3)}; `
      + `leadMean t=${lead.tStat.toFixed(3)}, wip t=${wip.tStat.toFixed(3)}; `
      + `находок: с поправкой ${m.findings}, только по сценариям ${m.findingsIfMetricsIgnored}, без поправки ${m.findingsUncorrected}`,
    );

    // the family: 1 variant × 5 metrics
    expect(m.scenariosCompared).toBe(1);
    expect(m.metricsCompared).toBe(5);
    expect(m.comparisons).toBe(5);
    expect(m.alphaAdjusted).toBeCloseTo(0.01, 12);
    expect(m.criticalPlain).toBeCloseTo(2.3646242516, 6);
    expect(m.criticalAdjusted).toBeCloseTo(3.4994832973, 6);

    // MEASURED: both t lie strictly inside the window
    expect(lead.tStat).toBeCloseTo(2.794, 2);
    expect(lead.tStat).toBeGreaterThan(m.criticalPlain);
    expect(lead.tStat).toBeLessThan(m.criticalAdjusted);
    expect(wip.tStat).toBeGreaterThan(m.criticalPlain);
    expect(wip.tStat).toBeLessThan(m.criticalAdjusted);

    // ⇒ the verdict is "cannot be distinguished", and the flag "would pass without correction" is raised
    expect(lead.verdict).toBe('indistinguishable');
    expect(lead.significantWithoutMultiplicity).toBe(true);
    expect(wip.verdict).toBe('indistinguishable');
    expect(wip.significantWithoutMultiplicity).toBe(true);

    // the price is named by a number: 0 findings against 2
    expect(m.findings).toBe(0);
    expect(m.findingsUncorrected).toBe(2);
    /**
     * ⚠ THE KEY NUMBER OF THE LOCK. There is ONE variant here, so "a correction only for
     * scenarios" = no correction. If the family size is computed as (k−1)
     * instead of (k−1)·M, the threshold drops from 3.499 to 2.365 and both findings return.
     */
    expect(m.findingsIfMetricsIgnored).toBe(2);
    expect(rep.warnings.some((w) => w.text.includes('Ловушка «хоть где-то значимо»'))).toBe(true);
    expect(rep.headline).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
  }, 120_000);

  it('ПАРНАЯ ПОЛОВИНА: на крупном эффекте та же поправка находку НЕ отбирает', () => {
    /**
     * Without this half the lock would pass for code that simply always says
     * "cannot be distinguished": a threshold raised to infinity greens the previous
     * test entirely.
     */
    const rep = multiMetricReport(
      [spec('A', 'как есть', one(1.0), true), spec('B', 'вдвое быстрее', one(0.5))],
      CFG,
    );
    const lead = pick(rep.verdicts, 'leadMean');
    console.log(`[ловушка/парная] t=${lead.tStat.toFixed(2)} > ${rep.multiplicity.criticalAdjusted.toFixed(3)} → «${lead.verdict}»`);
    expect(lead.tStat).toBeGreaterThan(rep.multiplicity.criticalAdjusted);
    expect(lead.verdict).toBe('better');
    expect(rep.multiplicity.findings).toBeGreaterThan(0);
    expect(rep.multiplicity.findings).toBe(rep.multiplicity.findingsUncorrected);
    expect(rep.headline).toContain('Поправка ничего не отобрала');
  }, 120_000);

  it('размер семьи растёт с числом вариантов: (k−1)·M, а не k−1 и не M', () => {
    const three = [
      spec('A', 'база', one(1.0), true), spec('B', 'b', one(0.97)), spec('C', 'c', one(0.94)),
    ];
    const rep = multiMetricReport(three, BASE_CFG);
    expect(rep.multiplicity.scenariosCompared).toBe(2);
    expect(rep.multiplicity.comparisons).toBe(10);
    expect(rep.multiplicity.alphaAdjusted).toBeCloseTo(0.005, 12);
    // FWER without correction at 10 comparisons is 40.1%, not 5%
    expect(rep.multiplicity.fwerUncorrected).toBeCloseTo(1 - 0.95 ** 10, 12);
    expect(rep.multiplicity.fwerUncorrected).toBeCloseTo(0.4013, 4);
    expect(rep.multiplicity.note).toContain('40.1%');
    // the price in replications = (threshold with correction / threshold without)²
    expect(rep.multiplicity.replicationFactor)
      .toBeCloseTo(rep.multiplicity.thresholdFactor ** 2, 12);
  }, 120_000);

  it('Holm не слабее Бонферрони на той же семье', () => {
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'b', one(0.9)), spec('C', 'c', one(0.99))],
      BASE_CFG,
    );
    expect(rep.multiplicity.holmFindings).toBeGreaterThanOrEqual(rep.multiplicity.findings);
    for (const v of rep.verdicts) {
      if (v.verdict !== 'indistinguishable') expect(v.holmRejects).toBe(true);
    }
  }, 120_000);
});

/* ═══════════════════════ 4. FALSE POSITIVES — by a number ═══════════════════════ */

describe('вердикт по метрикам · доля ложных срабатываний на ОДИНАКОВЫХ сценариях', () => {
  it('🔴 A/A по ДВУМ ансамблям сидов: доля ложных срабатываний названа числом', () => {
    /**
     * The difference between the scenarios is exactly zero BY CONSTRUCTION (the networks are identical), the seeds
     * are separated. Everything the verdict "finds" here is false. One seed proves
     * nothing (a single instance hides luck), so there is not one
     * ensemble but two independent ones: 40 + 40 sets.
     *
     * MEASURED (80 sets, R=10, 5 metrics = 320 measured cells):
     *  • sets with at least one finding: WITH CORRECTION 3/80 = 3.8% at a nominal
     *    5% — FWER holds; WITHOUT CORRECTION 14/80 = 17.5%, i.e. roughly every
     *    sixth A/A set would produce a "conclusion";
     *  • false CELLS: with correction 6/320 = 1.9% at a nominal α′ = 1%,
     *    without correction 24/320 = 7.5% at a nominal 5%.
     *
     * ⚠ An honest caveat the measurement revealed: both with and without correction the share
     * of exceedances comes out 1.5–1.9 times above nominal. The correction cures
     * MULTIPLICITY, not non-normality: at R=10 paired differences have
     * heavy tails, and the t-threshold does not cover them. The overall level of a set still
     * stays under nominal because the metrics are correlated and false findings
     * CLUSTER in the same sets (6 cells fell on 3 sets).
     */
    const set = [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))];
    const ensembles = [
      { name: 'A', seeds: Array.from({ length: 40 }, (_, k) => 7000 + k * 131) },
      { name: 'Б', seeds: Array.from({ length: 40 }, (_, k) => 900_001 + k * 7919) },
    ];
    let setsCorrected = 0;
    let setsUncorrected = 0;
    let cellsCorrected = 0;
    let cellsUncorrected = 0;
    let cellsMeasured = 0;
    for (const ens of ensembles) {
      let c = 0;
      let u = 0;
      for (const seed of ens.seeds) {
        const rep = multiMetricReport(set, { ...BASE_CFG, R: 10, seed, scheme: 'independent' });
        if (rep.multiplicity.findings > 0) c++;
        if (rep.multiplicity.findingsUncorrected > 0) u++;
        cellsCorrected += rep.multiplicity.findings;
        cellsUncorrected += rep.multiplicity.findingsUncorrected;
        cellsMeasured += rep.verdicts.filter((v) => v.se > 0).length;
      }
      console.log(`[ложные · ансамбль ${ens.name}] наборов с находкой: с поправкой ${c}/40, без поправки ${u}/40`);
      setsCorrected += c;
      setsUncorrected += u;
    }
    const total = ensembles.reduce((a, e) => a + e.seeds.length, 0);
    console.log(
      `[ложные · ИТОГО ${total} наборов] с поправкой ${setsCorrected}/${total} = `
      + `${(setsCorrected / total * 100).toFixed(1)}% (номинал 5%), без поправки ${setsUncorrected}/${total} = `
      + `${(setsUncorrected / total * 100).toFixed(1)}%; ячеек: с поправкой ${cellsCorrected}/${cellsMeasured} = `
      + `${(cellsCorrected / cellsMeasured * 100).toFixed(1)}% (номинал 1%), без поправки ${cellsUncorrected}/${cellsMeasured} = `
      + `${(cellsUncorrected / cellsMeasured * 100).toFixed(1)}% (номинал 5%)`,
    );

    // 320 measured cells: 5 metrics × 80 sets minus the degenerate ones (no losses)
    expect(cellsMeasured).toBe(320);
    // the correction keeps the set level near nominal (measured 3/80; the lock threshold is 8)
    expect(setsCorrected).toBeLessThanOrEqual(8);
    // and it is not decorative: without it there are several times more findings (measured 14/80)
    expect(setsUncorrected).toBeGreaterThanOrEqual(10);
    expect(setsUncorrected).toBeGreaterThan(setsCorrected * 2);
    expect(cellsUncorrected).toBeGreaterThan(cellsCorrected * 2);
  }, 600_000);

  it('ПАРНАЯ ПОЛОВИНА: на РЕАЛЬНОМ эффекте тот же ансамбль находит его всегда', () => {
    /**
     * Otherwise the previous lock would pass for code that never finds
     * anything: "0% false" is achieved by refusing to answer.
     */
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'на 10% быстрее', one(0.9))];
    const SEEDS = 20;
    let hits = 0;
    for (let k = 0; k < SEEDS; k++) {
      const rep = multiMetricReport(set, { ...BASE_CFG, R: 10, seed: 7000 + k * 131 });
      if (pick(rep.verdicts, 'leadMean').verdict === 'better') hits++;
    }
    console.log(`[мощность] реальный эффект найден в ${hits}/${SEEDS} наборах`);
    expect(hits).toBe(SEEDS);
  }, 240_000);
});

/* ═══════════════════════ 5. MUTATION LOCKS on the threshold conjuncts ═══════════════════════ */

describe('вердикт по метрикам · оба конъюнкта порога несут вес', () => {
  /**
   * A synthetic run: perRep are set directly to put the system into
   * a degenerate state unreachable through the engine (log-normal
   * times give no exact coincidences).
   */
  const syntheticMulti = (a: number[], b: number[]): ScenarioMultiRun => {
    const mk = (id: string, label: string, xs: number[]): ScenarioSetRun['scenarios'][number] => ({
      id, label, perRep: xs, mean: xs.reduce((p, q) => p + q, 0) / xs.length,
      sd: 0, se: 0, lossShare: 0, seed: 1, netHash: id, issues: [],
    });
    const run = (metric: ScenarioMetricId): ScenarioSetRun => ({
      metric, scheme: 'crn', seed: 1, R: a.length, warmup: 0, horizon: 1,
      engineVersion: 'synthetic', baselineId: 'A',
      scenarios: [mk('A', 'база', a), mk('B', 'вариант', b)],
    });
    return {
      scheme: 'crn', seed: 1, R: a.length, warmup: 0, horizon: 1,
      engineVersion: 'synthetic', baselineId: 'A',
      byMetric: Object.fromEntries(SCENARIO_METRICS.map((m) => [m.id, run(m.id)])) as Record<ScenarioMetricId, ScenarioSetRun>,
    };
  };

  it('🔴 КОНЪЮНКТ `se > 0`: постоянная НЕнулевая разность значимой НЕ считается', () => {
    /**
     * diffs = [1,1,1,1,1,1]: the spread is exactly zero ⇒ the half-width is zero. Without this
     * conjunct any difference would pass, including a random one.
     */
    const rep = compareAllMetrics(syntheticMulti([10, 12, 14, 16, 11, 13], [11, 13, 15, 17, 12, 14]));
    const v = pick(rep.verdicts, 'leadMean');
    console.log(`[конъюнкт se>0] Δ=${v.diff} se=${v.se} half=${v.half} → «${v.verdict}»`);
    expect(v.diff).toBe(1);
    expect(v.se).toBe(0);
    expect(v.half).toBe(0);
    expect(v.verdict).toBe('indistinguishable');
    // and "no data" is NaN with a caption, not a zero
    expect(Number.isNaN(v.mde)).toBe(true);
    expect(Number.isNaN(v.replicationsForEffect)).toBe(true);
    expect(v.text).toContain('НЕ ИЗМЕРЕН');
    expect(v.text).toContain('не «нулевая погрешность»');
    expect(rep.budget.unmeasured.length).toBe(5);
  });

  it('🔴 КОНЪЮНКТ `|Δ| > half`: разница ВНУТРИ интервала значимой НЕ считается', () => {
    /**
     * The paired half of the previous one: there is spread (se > 0) but the difference is small.
     * If the second conjunct is removed, a verdict appears here.
     */
    const small = compareAllMetrics(syntheticMulti(
      [10, 12, 14, 16, 11, 13],
      [10.4, 11.6, 14.5, 15.5, 11.4, 12.6],
    ));
    const v = pick(small.verdicts, 'leadMean');
    console.log(`[конъюнкт |Δ|>half] Δ=${v.diff.toFixed(4)} half=${v.half.toFixed(4)} → «${v.verdict}»`);
    expect(v.se).toBeGreaterThan(0);
    expect(Math.abs(v.diff)).toBeLessThan(v.half);
    expect(v.verdict).toBe('indistinguishable');

    // PAIRED: the same mechanics on a larger difference gives a verdict
    const big = compareAllMetrics(syntheticMulti(
      [10, 12, 14, 16, 11, 13],
      [8.4, 9.6, 12.5, 13.5, 9.4, 10.6],
    ));
    const w = pick(big.verdicts, 'leadMean');
    console.log(`[конъюнкт |Δ|>half парно] Δ=${w.diff.toFixed(4)} half=${w.half.toFixed(4)} → «${w.verdict}»`);
    expect(Math.abs(w.diff)).toBeGreaterThan(w.half);
    expect(w.verdict).toBe('better');
  });

  it('направление «лучше» задаёт метрика, а не знак разности', () => {
    const rep = compareAllMetrics(syntheticMulti(
      [10, 12, 14, 16, 11, 13],
      [8.4, 9.6, 12.5, 13.5, 9.4, 10.6],
    ));
    // one and the same negative Δ: for time it is "better", for flow "worse"
    expect(pick(rep.verdicts, 'leadMean').diff).toBeLessThan(0);
    expect(pick(rep.verdicts, 'leadMean').verdict).toBe('better');
    expect(pick(rep.verdicts, 'throughput').diff).toBeLessThan(0);
    expect(pick(rep.verdicts, 'throughput').verdict).toBe('worse');
  });

  it('R=1: SE не оценена — «нельзя» и подпись, а не «нулевая погрешность»', () => {
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'вдвое быстрее', one(0.5))],
      { ...BASE_CFG, R: 1 },
    );
    for (const v of rep.verdicts) expect(v.verdict).toBe('indistinguishable');
    expect(rep.warnings.some((w) => w.text.includes('не измерено'))).toBe(true);
    expect(criticalMultiplier(0.01, 1)).toBe(Infinity);
  }, 120_000);
});

/* ═══════════════════════ 6. BUDGET: the promise is checked by a run ═══════════════════════ */

describe('вердикт по метрикам · названное число репликаций РАБОТАЕТ', () => {
  it('🎯 на обещанном R вердикт появляется, на прежнем — нет', () => {
    /**
     * The number of replications is not a decoration of the report. If the promise "R≈N is needed" is not
     * checked by a run, it turns into a figure nobody verified.
     */
    const WINDOW = [
      spec('A', 'как есть', tandem1(0.15, 1, 1.0), true),
      spec('B', '+прибор на не-горлышке', tandem1(0.15, 2, 1.0)),
    ];
    const small = multiMetricReport(WINDOW, { ...BASE_CFG, R: 8 });
    const need = pick(small.verdicts, 'leadMean').replicationsForEffect;
    expect(pick(small.verdicts, 'leadMean').verdict).toBe('indistinguishable');
    expect(Number.isFinite(need)).toBe(true);

    const big = multiMetricReport(WINDOW, { ...BASE_CFG, R: need });
    const after = pick(big.verdicts, 'leadMean');
    console.log(`[обещание] R=8 → «нельзя» (нужно ${need}); R=${need} → «${after.verdict}» (t=${after.tStat.toFixed(3)})`);
    expect(after.verdict).not.toBe('indistinguishable');
  }, 240_000);

  it('бюджет назван честно, даже когда он абсурден', () => {
    const rep = multiMetricReport(
      [spec('A', 'сеть', one(1.0), true), spec('B', 'та же сеть', one(1.0))],
      { ...BASE_CFG, scheme: 'independent' },
    );
    // on A/A the observed difference is pure noise, and the honest budget is huge
    expect(rep.budget.forAll!).toBeGreaterThan(10_000);
    expect(rep.budget.forAny!).toBeLessThan(rep.budget.forAll!);
    expect(rep.budget.text).toContain('Чтобы закрыть ВСЕ');
  }, 120_000);
});

/* ═══════════════════════ 7. MDE: reconciliation with the closed form ═══════════════════════ */

describe('вердикт по метрикам · MDE проверен НЕЗАВИСИМОЙ формулой', () => {
  /**
   * MDE is computed by bisection over the power function from `@ops/analytic`.
   * Checking it with the same function is self-checking, so the reference is written out
   * separately: δ = (z_{1−α/2} + z_power)·σ_d/√R.
   */
  const closedForm = (sdDiff: number, R: number, alpha: number, power: number): number =>
    (normInv(1 - alpha / 2) + normInv(power)) * sdDiff / Math.sqrt(R);

  it('совпадает с закрытой формой на пяти точках — расхождение пинится ЧИСЛОМ', () => {
    /**
     * The divergence is not zero, and this is not sloppiness. Bisection solves
     * the equation `normCdf(ncp − z) = power` exactly, while the reference is written through
     * `normInv`; `normCdf` and `normInv` are different approximations and are not exact
     * inverses of each other. The round-trip residue is what shows: ≈3.4·10⁻¹⁰ relative.
     * The number is named here rather than described in words in a code comment.
     */
    const worst: number[] = [];
    for (const [sd, R, alpha, power] of [
      [1, 12, 0.01, 0.8], [2.5, 8, 0.05, 0.8], [0.3, 40, 0.005, 0.9],
      [10, 5, 0.0125, 0.8], [0.001, 100, 0.01, 0.75],
    ] as const) {
      const got = minimalDetectableEffect(sd, R, alpha, power);
      const want = closedForm(sd, R, alpha, power);
      worst.push(Math.abs(got - want) / want);
      expect(got).toBeCloseTo(want, 8);
    }
    const maxRel = Math.max(...worst);
    console.log(`[MDE] максимальное ОТНОСИТЕЛЬНОЕ расхождение с закрытой формой ${maxRel.toExponential(2)}`);
    expect(maxRel).toBeLessThan(1e-9);
    // and it is not zero: the two formulas are really independent, not one and the same
    expect(maxRel).toBeGreaterThan(0);
  });

  it('масштаб верен: вчетверо больше репликаций → вдвое меньший различимый эффект', () => {
    // if the formula had R instead of √R, this ratio would be 4, not 2
    const a = minimalDetectableEffect(1, 10, 0.01, 0.8);
    const b = minimalDetectableEffect(1, 40, 0.01, 0.8);
    console.log(`[MDE] R=10 → ${a.toFixed(4)}; R=40 → ${b.toFixed(4)}; отношение ${(a / b).toFixed(6)}`);
    expect(a / b).toBeCloseTo(2, 9);
  });

  it('MDE строже порога вердикта: всё, что выше MDE, различено. Разрыв назван числом', () => {
    /**
     * The decision threshold is a t-quantile (power 50% exactly at the threshold), while MDE is the effect
     * size for power 80% under the NORMAL approximation. The ratio
     * MDE/(crit·SE) at R=12 and α'=0.01 equals 1.100 — this is not an error but the price
     * of moving from "we will see it in half of the cases" to "we will see it in 80%".
     */
    const rep = multiMetricReport(
      [spec('A', 'как есть', one(1.0), true), spec('B', 'станция на 15% быстрее', one(0.85))],
      BASE_CFG,
    );
    const measured = rep.verdicts.filter((v) => v.se > 0);
    expect(measured.length).toBeGreaterThan(0);
    const ratios = measured.map((v) => v.mde / (rep.multiplicity.criticalAdjusted * v.se));
    console.log(`[MDE/порог] ${ratios.map((r) => r.toFixed(4)).join(' ')}`);
    for (const r of ratios) expect(r).toBeCloseTo(1.1001, 3);
    for (const v of measured) {
      if (Math.abs(v.diff) >= v.mde) expect(v.verdict).not.toBe('indistinguishable');
    }
  }, 120_000);

  it('неизмеренный разброс → MDE = NaN, а не ноль', () => {
    expect(Number.isNaN(minimalDetectableEffect(0, 12, 0.01, 0.8))).toBe(true);
    expect(Number.isNaN(minimalDetectableEffect(1, 1, 0.01, 0.8))).toBe(true);
    // a zero would mean "any effect is distinguishable" — exactly the opposite
    expect(minimalDetectableEffect(1, 12, 0.01, 0.8)).toBeGreaterThan(0);
  });
});

/* ═══════════════════════ 8. CONSISTENCY of metrics (spearman) ═══════════════════════ */

describe('вердикт по метрикам · спорят ли метрики между собой', () => {
  it('🔴 СПОР: меньше попыток = быстрее, но потерь больше → ρ = −1 и предупреждение', () => {
    const set = [
      spec('A', '12 попыток', retryLoop(12), true),
      spec('B', '4 попытки', retryLoop(4)),
      spec('C', '1 попытка', retryLoop(1)),
    ];
    const rep = multiMetricReport(set, { ...BASE_CFG, R: 10, horizon: 4000, warmup: 400 });
    console.log(`[спор] ${rep.agreement.text}`);
    expect(rep.agreement.scenarios).toBe(3);
    expect(rep.agreement.conflicts.length).toBe(6);
    expect(rep.agreement.medianRho).toBe(-1);
    expect(rep.agreement.minRho).toBe(-1);
    expect(rep.agreement.text).toContain('СПОРЯТ');
    // a specific pair: time against loss share
    const pair = rep.agreement.pairs.find(
      (p) => (p.a === 'leadMean' && p.b === 'lossShare') || (p.a === 'lossShare' && p.b === 'leadMean'),
    )!;
    expect(pair.rho).toBe(-1);
    // and this is brought to the person, not left as a number in the report
    expect(rep.warnings.some((w) => w.text.includes('ПРОТИВОПОЛОЖНО'))).toBe(true);
    expect(rep.warnings.some((w) => w.text.includes('РАЗМЕН'))).toBe(true);
    expect(rep.warnings.some((w) => w.text.includes('БОЛЬШЕЙ доле потерь'))).toBe(true);
  }, 240_000);

  it('ПАРНАЯ ПОЛОВИНА: где метрики согласны, спор НЕ выдумывается', () => {
    const set = [
      spec('A', 'как есть', one(1.0), true),
      spec('B', 'быстрее на 10%', one(0.9)),
      spec('C', 'быстрее на 20%', one(0.8)),
    ];
    const rep = multiMetricReport(set, BASE_CFG);
    console.log(`[согласие] ${rep.agreement.text}`);
    expect(rep.agreement.conflicts.length).toBe(0);
    expect(rep.agreement.medianRho).toBe(1);
    expect(rep.agreement.text).toContain('согласны');
    expect(rep.warnings.some((w) => w.text.includes('ПРОТИВОПОЛОЖНО'))).toBe(false);
  }, 120_000);

  it('метрика без разброса и метрика без подкреплённого порядка ИСКЛЮЧЕНЫ и НАЗВАНЫ', () => {
    const set = [
      spec('A', 'как есть', one(1.0), true),
      spec('B', 'быстрее на 10%', one(0.9)),
      spec('C', 'быстрее на 20%', one(0.8)),
    ];
    const rep = multiMetricReport(set, BASE_CFG);
    // no losses anywhere → no rank at all
    expect(rep.agreement.flatMetrics).toContain('lossShare');
    // flow at the same λ hardly changes: the order by it is a coin toss
    console.log(`[исключения] flat=${rep.agreement.flatMetrics.join(',')} unsupported=${rep.agreement.unsupportedMetrics.join(',')}`);
    expect(rep.agreement.unsupportedMetrics).toContain('throughput');
    expect(rep.agreement.text).toContain('неподкреплённые');
    // only metrics with a supported order are left
    const used = new Set(rep.agreement.pairs.flatMap((p) => [p.a, p.b]));
    expect(used.has('lossShare')).toBe(false);
    expect(used.has('throughput')).toBe(false);
    expect(rep.agreement.pairs.length).toBe(3);
  }, 120_000);

  it('🔴 сценариев меньше трёх → ρ НЕ ОПРЕДЕЛЕНА (NaN с подписью), а не «полное согласие»', () => {
    /**
     * On two points a rank correlation is always exactly ±1 — a property of the sample
     * length. Reporting "ρ = 1, the metrics agree" here would present
     * an artifact as a conclusion.
     */
    const rep = multiMetricReport(
      [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.85))],
      BASE_CFG,
    );
    expect(rep.agreement.scenarios).toBe(2);
    expect(rep.agreement.pairs).toEqual([]);
    expect(Number.isNaN(rep.agreement.medianRho)).toBe(true);
    expect(Number.isNaN(rep.agreement.minRho)).toBe(true);
    expect(rep.agreement.text).toContain('НЕ ОПРЕДЕЛЕНА');
    // and this is what spearman equals on two points — which is why it must not be called here
    expect(spearman([1, 2], [5, 9])).toBe(1);
    expect(spearman([1, 2], [9, 5])).toBe(-1);
  }, 120_000);

  it('ориентация «лучше» учтена: время инвертируется перед ранжированием', () => {
    /**
     * If the `lowerIsBetter` inversion is removed, "time" and "flow" start to disagree on
     * a set where they actually agree — faster service means both
     * less time and (weakly) more flow.
     */
    const set = [
      spec('A', 'как есть', one(1.4), true),
      spec('B', 'быстрее', one(1.1)),
      spec('C', 'ещё быстрее', one(0.8)),
    ];
    const multi = runScenarioSetAllMetrics(set, BASE_CFG);
    const agree = metricAgreement(multi);
    const leadWip = agree.pairs.find(
      (p) => (p.a === 'leadMean' && p.b === 'wip') || (p.a === 'wip' && p.b === 'leadMean'),
    )!;
    // both metrics are "lower is better": after the inversion both grow in the same direction
    const leadMeans = multi.byMetric.leadMean.scenarios.map((s) => s.mean);
    const wipMeans = multi.byMetric.wip.scenarios.map((s) => s.mean);
    console.log(`[ориентация] lead=${leadMeans.map((x) => x.toFixed(3)).join(',')} wip=${wipMeans.map((x) => x.toFixed(3)).join(',')} ρ=${leadWip.rho}`);
    expect(leadWip.rho).toBe(1);
    // the raw (unoriented) rank of time against the oriented rank of flow
    const thMeans = multi.byMetric.throughput.scenarios.map((s) => s.mean);
    expect(spearman(leadMeans, thMeans)).toBe(-spearman(leadMeans.map((x) => -x), thMeans));
  }, 120_000);
});
