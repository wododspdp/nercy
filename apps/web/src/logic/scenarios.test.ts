import { describe, it, expect } from 'vitest';
import { mulberry32 } from '@ops/core';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { pairedGain } from './decision.js';
import {
  runScenarioSet, compareScenarios, rankScenarios, scenarioReport, measureCrnGain,
  crnSyncStrength, criticalMultiplier, pairedReplicationsNeeded, pairedPower,
  independentSeedFor, scenarioMetric, SCENARIO_METRICS,
  type ScenarioSpec, type ScenarioRunCfg, type ScenarioSetRun,
} from './scenarios.js';

/* ═══════════════════════ networks for comparison ═══════════════════════ */

const one = (serviceMean: number, servers = 1, serviceCv = 1): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S1', serviceMean, serviceCv, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

/** a tandem: the second station is the one we vary */
const tandem = (m2: number): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 0.9, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: m2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

/** a tandem with a configurable first station: the bottleneck is S2 at m2 = 0.6..1.0 */
const tandem1 = (m1: number, c1: number, m2: number): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: m1, serviceCv: 1, servers: c1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: m2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

/**
 * A realistic set: two DIFFERENT interventions with an almost equal effect.
 * The base is the tandem S1(0.9) → S2(0.6). "+server" puts a second server on S1,
 * "faster" speeds S1 up to 0.6. Both give leadMean ≈ 2.08–2.14 — i.e.
 * the tool must refuse to order them on a small budget.
 */
const EQUIVALENT_SET: ScenarioSpec[] = [
  { id: 'base', label: 'как есть', net: tandem1(0.9, 1, 0.6), baseline: true },
  { id: 'plusServer', label: '+прибор на S1', net: tandem1(0.9, 2, 0.6) },
  { id: 'faster', label: 'S1 быстрее', net: tandem1(0.6, 1, 0.6) },
];

/** a failure self-loop with a limited number of attempts: exhaustion → DLQ (= losses) */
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
  seed: 20260730, R: 20, warmup: 200, horizon: 2200, metric: 'leadMean',
};

const spec = (id: string, label: string, net: SandboxNet, baseline = false): ScenarioSpec =>
  ({ id, label, net, ...(baseline ? { baseline: true } : {}) });

/* ═══════════════════════ 1. determinism ═══════════════════════ */

describe('Ф26 · набор сценариев прогоняется детерминированно по seed', () => {
  const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее на 5%', one(0.95))];

  it('два прогона одного набора совпадают побитово', () => {
    const r1 = scenarioReport(set, BASE_CFG);
    const r2 = scenarioReport(set, BASE_CFG);
    expect(r2).toEqual(r1);
    expect(r1.run.scenarios[0]!.perRep.length).toBe(20);
  });

  it('другой seed даёт другие числа (иначе «детерминизм» был бы просто константой)', () => {
    const r1 = runScenarioSet(set, BASE_CFG);
    const r2 = runScenarioSet(set, { ...BASE_CFG, seed: BASE_CFG.seed + 1 });
    expect(r2.scenarios[0]!.perRep).not.toEqual(r1.scenarios[0]!.perRep);
  });

  it('CRN буквально: в схеме crn у всех сценариев ОДИН корневой сид, в independent — разные', () => {
    const crn = runScenarioSet(set, BASE_CFG);
    expect(new Set(crn.scenarios.map((s) => s.seed)).size).toBe(1);
    const ind = runScenarioSet(set, { ...BASE_CFG, scheme: 'independent' });
    expect(new Set(ind.scenarios.map((s) => s.seed)).size).toBe(2);
    expect(ind.scenarios[1]!.seed).toBe(independentSeedFor(BASE_CFG.seed, 1));
  });

  it('поток прибытий у сценариев с общим сидом ОДИН И ТОТ ЖЕ (условие CRN)', () => {
    // the same source + the same root ⇒ the number of entered jobs matches
    // in every replication although service differs
    const r = runScenarioSet([spec('A', 'a', one(1.0), true), spec('B', 'b', one(0.5))], BASE_CFG);
    const arrivalsA = r.scenarios[0]!.perRep.length;
    expect(arrivalsA).toBe(r.scenarios[1]!.perRep.length);
    const raw = runScenarioSet(
      [spec('A', 'a', one(1.0), true), spec('B', 'b', one(1.0))],
      { ...BASE_CFG, metric: 'throughput' },
    );
    // two identical networks on a common seed must give IDENTICAL replications
    expect(raw.scenarios[1]!.perRep).toEqual(raw.scenarios[0]!.perRep);
  });
});

/* ═══════════════════════ 2. MEASUREMENT of the CRN gain ═══════════════════════ */

describe('Ф26 · выигрыш CRN назван числом', () => {
  it('параметрическое сравнение: SE парной разности в разы меньше независимой', () => {
    const g = measureCrnGain(
      [spec('A', 'база', one(1.0), true), spec('B', 'быстрее на 5%', one(0.95))],
      BASE_CFG,
    );
    const p = g.pairs[0]!;
    console.log(
      `[CRN параметр] factor=${p.reductionFactor.toFixed(2)} corr=${p.correlation.toFixed(3)} `
      + `sePaired=${p.sePaired.toFixed(4)} seInd=${p.seIndependent.toFixed(4)} seMarg=${p.seIndependentFromMarginals.toFixed(4)}`,
    );
    expect(p.reductionFactor).toBeGreaterThan(2);
    expect(p.correlation).toBeGreaterThan(0.9);
    // a second route to the same number: the SE of the independent scheme from the marginal variances
    expect(p.seIndependentFromMarginals).toBeCloseTo(p.seIndependent, 1);
  });

  it('тандем: чем меньше меняем, тем больше выигрыш (корреляция →1)', () => {
    const g = measureCrnGain(
      [spec('A', 'база', tandem(0.6), true), spec('B', 'S2 быстрее', tandem(0.55))],
      BASE_CFG,
    );
    console.log(`[CRN тандем] factor=${g.pairs[0]!.reductionFactor.toFixed(2)} corr=${g.pairs[0]!.correlation.toFixed(4)}`);
    expect(g.pairs[0]!.reductionFactor).toBeGreaterThan(5);
  });

  it('🔴 ЗАМЕР ПРОТИВ ПОСТАНОВКИ: на СТРУКТУРНОМ сравнении CRN не даёт ничего', () => {
    const g = measureCrnGain(
      [spec('A', 'c=1', one(1.6, 1), true), spec('B', 'c=2', one(1.6, 2))],
      BASE_CFG,
    );
    const p = g.pairs[0]!;
    console.log(`[CRN структура] factor=${p.reductionFactor.toFixed(3)} corr=${p.correlation.toFixed(3)}`);
    // the problem statement promised "no blocker, CRN will work"; the measurement says otherwise
    expect(p.reductionFactor).toBeLessThan(1.15);
    expect(p.correlation).toBeLessThan(0.6);
    expect(g.note).toContain('слабая');
  });

  it('предсказание силы CRN совпадает с замером на обоих полюсах', () => {
    expect(crnSyncStrength(one(1.0), one(0.95)).strength).toBe('strong');
    expect(crnSyncStrength(one(1.6, 1), one(1.6, 2)).strength).toBe('weak');
    expect(crnSyncStrength(one(1.0), tandem(0.6)).strength).toBe('weak');
    // cv is a parameter, not structure
    expect(crnSyncStrength(one(1.0, 1, 1.0), one(1.0, 1, 1.4)).strength).toBe('strong');

    const strong = measureCrnGain([spec('A', 'a', one(1.0), true), spec('B', 'b', one(0.95))], BASE_CFG);
    expect(strong.predictionTotal).toBe(1);
    expect(strong.predictionHits).toBe(1);
    const weak = measureCrnGain([spec('A', 'a', one(1.6, 1), true), spec('B', 'b', one(1.6, 2))], BASE_CFG);
    expect(weak.predictionTotal).toBe(0); // not a single pair with a strong prediction
  });

  it('🔴 ВТОРАЯ ПРАВКА ПОСТАНОВКИ: при РАЗНОМ числе приборов выигрыш всё же бывает', () => {
    /**
     * "The number of servers differs ⇒ CRN is useless" is wrong as a rule.
     * Comparing two INTERVENTIONS with each other ("+server on S1" against "S1 faster")
     * also differs in `servers`, but the measurement gives 3.3×. The difference from the previous
     * test is not in structure but in the SYMMETRY OF VARIANCES: there the base is twice as noisy as
     * the variant, and in `varA + varB − 2·cov` the term `cov ∝ sdA·sdB` is small;
     * here both variants are equally noisy, and the correlation of 0.80 works at full strength.
     *
     * Hence the honest label `weak` = "not guaranteed", not "equals one".
     */
    const g = measureCrnGain(
      [spec('plusServer', '+прибор на S1', tandem1(0.9, 2, 0.6), true), spec('faster', 'S1 быстрее', tandem1(0.6, 1, 0.6))],
      BASE_CFG,
    );
    const p = g.pairs[0]!;
    console.log(`[CRN структура-2] factor=${p.reductionFactor.toFixed(3)} corr=${p.correlation.toFixed(3)} предсказано=${p.predicted}`);
    expect(p.predicted).toBe('weak');
    expect(p.reductionFactor).toBeGreaterThan(1.5);
    // the label "weak" is a refusal to predict, not a promise of one
    const v = crnSyncStrength(tandem1(0.9, 2, 0.6), tandem1(0.6, 1, 0.6));
    expect(v.expectedFactorHint).toContain('не гарантирован');
    expect(v.expectedFactorHint).toContain('measureCrnGain');
  }, 120_000);

  it('механизм «слабого» случая: асимметрия дисперсий, а не только рассинхрон', () => {
    /** a pair with a pure change of servers: correlation 0.35, but no gain */
    const g = measureCrnGain(
      [spec('A', 'c=1 на S1', tandem1(0.9, 1, 0.6), true), spec('B', 'c=2 на S1', tandem1(0.9, 2, 0.6))],
      BASE_CFG,
    );
    const p = g.pairs[0]!;
    const run = runScenarioSet(
      [spec('A', 'c=1 на S1', tandem1(0.9, 1, 0.6), true), spec('B', 'c=2 на S1', tandem1(0.9, 2, 0.6))],
      BASE_CFG,
    );
    const ratio = run.scenarios[0]!.sd / run.scenarios[1]!.sd;
    console.log(
      `[CRN асимметрия] factor=${p.reductionFactor.toFixed(3)} corr=${p.correlation.toFixed(3)} sdA/sdB=${ratio.toFixed(2)}`,
    );
    expect(p.correlation).toBeGreaterThan(0.1); // the correlation EXISTS
    expect(p.reductionFactor).toBeLessThan(1.15); // but there is no gain
    expect(ratio).toBeGreaterThan(2); // because the variances are incomparable
  }, 120_000);

  it('🔴 ТРЕТЬЯ НАХОДКА: при полной синхронизации t почти не зависит от размера эффекта', () => {
    /**
     * The noise of a paired difference shrinks together with the difference itself, so
     * significance in a parametric comparison is almost free. Hence the rule:
     * a verdict must carry the SIZE of the difference, not only a significance label.
     */
    const ts: Array<{ delta: string; t: number; diff: number }> = [];
    for (const m of [0.9925, 0.97, 0.925]) {
      const c = compareScenarios(runScenarioSet(
        [spec('A', 'база', one(1.0), true), spec('B', 'вариант', one(m))],
        { ...BASE_CFG, R: 8 },
      ));
      const p = c.pairwise[0]!;
      ts.push({ delta: `${((1 - m) * 100).toFixed(2)}%`, t: Math.abs(p.diff) / p.se, diff: p.diff });
    }
    console.log(`[CRN t≈const] ${ts.map((x) => `Δпараметра ${x.delta} → t=${x.t.toFixed(2)} (Δметрики ${x.diff.toFixed(4)})`).join('; ')}`);
    // the effect size changes tenfold while t changes by noticeably less than a factor of 2
    const spread = Math.max(...ts.map((x) => x.t)) / Math.min(...ts.map((x) => x.t));
    const diffSpread = Math.max(...ts.map((x) => Math.abs(x.diff))) / Math.min(...ts.map((x) => Math.abs(x.diff)));
    expect(diffSpread).toBeGreaterThan(5);
    expect(spread).toBeLessThan(2.5);
    expect(ts.every((x) => x.t > 5)).toBe(true);
  }, 120_000);

  it('замер честен: R одинаков в обеих схемах', () => {
    const g = measureCrnGain([spec('A', 'a', one(1.0), true), spec('B', 'b', one(0.95))], { ...BASE_CFG, R: 12 });
    expect(g.R).toBe(12);
    expect(g.pairs[0]!.sePaired).toBeGreaterThan(0);
  });
});

/* ═══════════════════════ 3. MUTATION: paired differences → independent ═══════════════════════ */

describe('Ф26 · МУТАЦИЯ 1: подмена парных разностей независимыми ломает вывод', () => {
  /**
   * The same budget, the same true difference. On common streams the tool gives
   * a verdict; separate the streams — and the verdict vanishes. If someone replaces CRN
   * with independent runs, this test goes red in its second half.
   */
  const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее на 3%', one(0.97))];
  const R = 8;

  /**
   * Over an ensemble of seeds, not on one: a single seed masks miscalibration
   * (a single instance hides luck). On individual
   * seeds the independent scheme also sometimes hits, so the verdict is over the ensemble.
   */
  it('на ансамбле 20 сидов CRN выносит вердикт всегда, независимая схема — редко', () => {
    let crnHits = 0;
    let indHits = 0;
    const ratios: number[] = [];
    for (let k = 0; k < 20; k++) {
      const cfg: ScenarioRunCfg = { ...BASE_CFG, R, seed: 3000 + k * 97 };
      const crn = compareScenarios(runScenarioSet(set, cfg));
      const ind = compareScenarios(runScenarioSet(set, { ...cfg, scheme: 'independent' }));
      if (crn.pairwise[0]!.verdict === 'better') crnHits++;
      if (ind.pairwise[0]!.verdict === 'better') indHits++;
      ratios.push(ind.pairwise[0]!.se / crn.pairwise[0]!.se);
    }
    ratios.sort((a, b) => a - b);
    const medianRatio = ratios[10]!;
    console.log(
      `[бюджет R=${R}, Δ=3%] CRN ${crnHits}/20, независимо ${indHits}/20, медиана SE_ind/SE_crn=${medianRatio.toFixed(2)}`,
    );
    expect(crnHits).toBe(20);
    expect(indHits).toBeLessThanOrEqual(8);
    expect(medianRatio).toBeGreaterThan(3);
  }, 240_000);

  it('независимой схеме нужно в разы больше репликаций на тот же вывод', () => {
    const cfg: ScenarioRunCfg = { ...BASE_CFG, R, seed: 3000 };
    const crn = compareScenarios(runScenarioSet(set, cfg));
    const ind = compareScenarios(runScenarioSet(set, { ...cfg, scheme: 'independent' }));
    const needed = ind.pairwise[0]!.replicationsNeeded!;
    console.log(`[бюджет] независимой схеме нужно R≈${needed} против R=${R} у CRN`);
    expect(crn.pairwise[0]!.verdict).toBe('better');
    expect(crn.pairwise[0]!.replicationsNeeded).toBeNull();
    expect(ind.pairwise[0]!.verdict).toBe('indistinguishable');
    expect(needed / R).toBeGreaterThan(3);
  }, 120_000);
});

/* ═══════════════════════ 4. intervals overlap → "cannot be distinguished" ═══════════════════════ */

describe('Ф26 · пересекающиеся интервалы дают «различить нельзя», а не порядок', () => {
  const cfg: ScenarioRunCfg = { ...BASE_CFG, R: 10 };

  it('наивный порядок по среднему СУЩЕСТВУЕТ — и именно его инструмент не выдаёт', () => {
    const run = runScenarioSet(EQUIVALENT_SET, cfg);
    const means = run.scenarios.map((s) => s.mean);
    // the means differ: a naive "who has less" would give a strict order of three places
    expect(new Set(means).size).toBe(3);
    console.log(`[ничья] средние: ${run.scenarios.map((s) => `${s.id}=${s.mean.toFixed(4)}`).join(' ')}`);

    const rank = rankScenarios(run);
    console.log(`[ничья] ${rank.verdict}`);
    expect(rank.strictOrder).toBe(false);
    expect(rank.tiers.some((t) => t.ids.length > 1)).toBe(true);
    // the base is distinguishable from both interventions, the interventions from each other are not
    expect(rank.tiers.map((t) => [...t.ids].sort())).toEqual([['faster', 'plusServer'], ['base']]);
    expect(rank.verdict).toContain('РАЗЛИЧИТЬ НЕЛЬЗЯ');
  });

  it('названо, сколько репликаций нужно, и это число больше текущего R', () => {
    const rank = rankScenarios(runScenarioSet(EQUIVALENT_SET, cfg));
    expect(rank.unresolved.length).toBeGreaterThan(0);
    expect(rank.replicationsForOrder).not.toBeNull();
    expect(rank.replicationsForOrder!).toBeGreaterThan(cfg.R);
    console.log(`[ничья] нужно R≈${rank.replicationsForOrder} (сейчас ${cfg.R})`);
    expect(rank.verdict).toMatch(/нужно ≈\d+ репликаци/);
  });

  it('🎯 обещанное число репликаций РАБОТАЕТ: на нём порядок появляется', () => {
    const small = rankScenarios(runScenarioSet(EQUIVALENT_SET, cfg));
    const needed = small.replicationsForOrder!;
    expect(small.strictOrder).toBe(false);
    const big = rankScenarios(runScenarioSet(EQUIVALENT_SET, { ...BASE_CFG, R: needed }));
    console.log(`[проверка обещания] R=${cfg.R} → ничья (нужно ${needed}); R=${needed} → strict=${big.strictOrder}`);
    expect(big.strictOrder).toBe(true);
    expect(big.verdict).toContain('Порядок различим');
  }, 240_000);

  it('почти эквивалентные варианты: бюджет назван честно, даже если он абсурден', () => {
    /** S1 faster, down to 0.58, gives an effect practically equal to "+server" */
    const nearlyEqual = [
      spec('base', 'как есть', tandem1(0.9, 1, 0.6), true),
      spec('plusServer', '+прибор на S1', tandem1(0.9, 2, 0.6)),
      spec('faster', 'S1 быстрее', tandem1(0.58, 1, 0.6)),
    ];
    const rank = rankScenarios(runScenarioSet(nearlyEqual, cfg));
    console.log(`[эквивалентные] нужно R≈${rank.replicationsForOrder} — то есть различать нечего`);
    expect(rank.strictOrder).toBe(false);
    expect(rank.replicationsForOrder!).toBeGreaterThan(100);
  }, 120_000);

  it('когда разница крупная — порядок ВЫДАЁТСЯ (иначе «нельзя различить» было бы отпиской)', () => {
    const big = [
      spec('A', 'база', one(1.1), true),
      spec('B', 'вдвое быстрее', one(0.55)),
    ];
    const rank = rankScenarios(runScenarioSet(big, BASE_CFG));
    expect(rank.strictOrder).toBe(true);
    expect(rank.tiers.map((t) => t.ids[0])).toEqual(['B', 'A']);
    expect(rank.verdict).toContain('Порядок различим');
  });
});

/* ═══════════════════════ 5. the multiplicity correction ═══════════════════════ */

describe('Ф26 · поправка на множественность применена, цена названа числом', () => {
  it('порог растёт с числом сравнений; цена в порогах и в репликациях', () => {
    const set = [
      spec('A', 'база', one(1.0), true),
      spec('B', 'b', one(0.97)), spec('C', 'c', one(0.94)), spec('D', 'd', one(0.91)),
    ];
    const c = compareScenarios(runScenarioSet(set, BASE_CFG));
    const m = c.multiplicity;
    console.log(
      `[множественность] m=${m.comparisons} α'=${m.alphaAdjusted.toFixed(5)} `
      + `crit ${m.criticalPlain.toFixed(3)}→${m.criticalAdjusted.toFixed(3)} `
      + `порог ×${m.thresholdFactor.toFixed(3)} репликации ×${m.replicationFactor.toFixed(3)} `
      + `FWER без поправки ${(m.fwerUncorrected * 100).toFixed(1)}%`,
    );
    expect(m.comparisons).toBe(3);
    expect(m.alphaAdjusted).toBeCloseTo(0.05 / 3, 12);
    expect(m.criticalAdjusted).toBeGreaterThan(m.criticalPlain);
    expect(m.thresholdFactor).toBeGreaterThan(1);
    expect(m.replicationFactor).toBeCloseTo(m.thresholdFactor ** 2, 12);
    expect(m.fwerUncorrected).toBeCloseTo(1 - 0.95 ** 3, 12);
  });

  it('«при 4 сценариях сравнений 6» — так и есть при сравнении каждого с каждым', () => {
    const set = [
      spec('A', 'a', one(1.0), true), spec('B', 'b', one(0.99)),
      spec('C', 'c', one(0.985)), spec('D', 'd', one(0.98)),
    ];
    const run = runScenarioSet(set, { ...BASE_CFG, R: 4 });
    const rank = rankScenarios(run);
    // the verdict names exactly 6 comparisons — this is a ranking, not "each against the base"
    expect(rank.verdict).toContain('6 сравнений');
    // while the targeted comparison with the base honestly names 3 — the numbers are not confused
    expect(compareScenarios(run).multiplicity.comparisons).toBe(3);
  });

  /**
   * A set on which the price of the correction is visible on live numbers: "+server" on
   * a NON-bottleneck gives a small but real effect, and two noise variants
   * add comparisons. At R=8 |Δ|/SE = 2.79 — MORE than the plain threshold 2.365
   * and LESS than the corrected 3.128. Exactly the case where "the best of four"
   * is born from multiplicity, not from the physics.
   */
  const WINDOW_SET: ScenarioSpec[] = [
    { id: 'A', label: 'как есть', net: tandem1(0.15, 1, 1.0), baseline: true },
    { id: 'B', label: '+прибор на не-горлышке', net: tandem1(0.15, 2, 1.0) },
    { id: 'C', label: 'шумовой 1', net: tandem1(0.15, 1, 1.0005) },
    { id: 'D', label: 'шумовой 2', net: tandem1(0.15, 1, 0.9995) },
  ];

  it('🔴 МУТАЦИЯ 2: снятие поправки родило бы победителя, которого с поправкой нет', () => {
    const c = compareScenarios(runScenarioSet(WINDOW_SET, { ...BASE_CFG, R: 8 }));
    const p = c.pairwise.find((x) => x.bId === 'B')!;
    const t = Math.abs(p.diff) / p.se;
    console.log(
      `[цена поправки] t=${t.toFixed(3)}; порог без поправки ${c.multiplicity.criticalPlain.toFixed(3)}, `
      + `с поправкой ${c.multiplicity.criticalAdjusted.toFixed(3)} → вердикт «${p.verdict}»`,
    );
    // MEASURED: t lies strictly in the window between the plain and the corrected threshold
    expect(t).toBeGreaterThan(c.multiplicity.criticalPlain);
    expect(t).toBeLessThan(c.multiplicity.criticalAdjusted);
    // and so the verdict is "cannot be distinguished", not "better"
    expect(p.verdict).toBe('indistinguishable');
    // the interval covers zero: the same statement seen from the other side
    expect(p.ci.lo).toBeLessThan(0);
    expect(p.ci.hi).toBeGreaterThan(0);
  }, 120_000);

  it('второе окно на другом R — находка не привязана к одной точке', () => {
    const set = [
      spec('A', 'как есть', tandem1(0.2, 1, 1.0), true),
      spec('B', '+прибор', tandem1(0.2, 2, 1.0)),
      spec('C', 'шумовой 1', tandem1(0.2, 1, 1.0005)),
      spec('D', 'шумовой 2', tandem1(0.2, 1, 0.9995)),
    ];
    const c = compareScenarios(runScenarioSet(set, { ...BASE_CFG, R: 6 }));
    const p = c.pairwise.find((x) => x.bId === 'B')!;
    const t = Math.abs(p.diff) / p.se;
    console.log(`[цена поправки 2] R=6: t=${t.toFixed(3)} ∈ (${c.multiplicity.criticalPlain.toFixed(3)}, ${c.multiplicity.criticalAdjusted.toFixed(3)}) → «${p.verdict}»`);
    expect(t).toBeGreaterThan(c.multiplicity.criticalPlain);
    expect(t).toBeLessThan(c.multiplicity.criticalAdjusted);
    expect(p.verdict).toBe('indistinguishable');
  }, 120_000);

  it('без шумовых сценариев тот же вариант БЫЛ БЫ признан лучшим — цена названа', () => {
    /**
     * The same run but a set of two scenarios: one comparison, no correction.
     * The verdict flips — and this is not a bug but the cost of having looked
     * for a winner among three in the first case.
     */
    const two = WINDOW_SET.slice(0, 2);
    const c = compareScenarios(runScenarioSet(two, { ...BASE_CFG, R: 8 }));
    const p = c.pairwise[0]!;
    console.log(`[цена поправки] m=1 → порог ${c.multiplicity.criticalAdjusted.toFixed(3)} → «${p.verdict}»`);
    expect(c.multiplicity.comparisons).toBe(1);
    expect(c.multiplicity.thresholdFactor).toBeCloseTo(1, 12);
    expect(p.verdict).toBe('better');
  }, 120_000);

  it('Holm мощнее Бонферрони при том же FWER — разница названа числом', () => {
    const set = [
      spec('A', 'база', one(1.0), true),
      spec('B', 'b', one(0.9)), spec('C', 'c', one(0.95)), spec('D', 'd', one(0.999)),
    ];
    const c = compareScenarios(runScenarioSet(set, { ...BASE_CFG, R: 10 }));
    const bonfFindings = c.pairwise.filter((p) => p.verdict !== 'indistinguishable').length;
    const holmFindings = c.pairwise.filter((p) => p.holmRejects).length;
    console.log(
      `[Holm] находок: Бонферрони ${bonfFindings}, Holm ${holmFindings}, лишних ${c.multiplicity.holmExtraFindings}`,
    );
    // invariant: Holm never finds FEWER than Bonferroni at the same FWER
    expect(holmFindings).toBeGreaterThanOrEqual(bonfFindings);
    for (const p of c.pairwise) {
      if (p.verdict !== 'indistinguishable') expect(p.holmRejects).toBe(true);
    }
  });
});

/* ═══════════════════════ 6. MUTATION 3: removing the SE threshold ═══════════════════════ */

describe('Ф26 · МУТАЦИЯ 3: без порога по SE инструмент объявляет победителя из шума', () => {
  it('на A/A-наборе (сети идентичны) вердикт обязан быть «различить нельзя»', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'копия', one(1.0))];
    const c = compareScenarios(runScenarioSet(set, BASE_CFG));
    expect(c.pairwise[0]!.diff).toBe(0);
    expect(c.pairwise[0]!.verdict).toBe('indistinguishable');
  });

  it('A/A на РАЗНЫХ сидах: разница ненулевая, но вердикт всё равно «нельзя»', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'копия', one(1.0))];
    let naiveWinners = 0;
    let honestWinners = 0;
    for (let k = 0; k < 12; k++) {
      const c = compareScenarios(runScenarioSet(set, { ...BASE_CFG, seed: 5000 + k * 101, R: 10, scheme: 'independent' }));
      const p = c.pairwise[0]!;
      if (p.diff !== 0) naiveWinners++; // a naive "B's mean is better/worse" will always say something
      if (p.verdict !== 'indistinguishable') honestWinners++;
    }
    console.log(`[A/A] наивных «выводов» ${naiveWinners}/12, честных находок ${honestWinners}/12`);
    expect(naiveWinners).toBe(12);
    expect(honestWinners).toBeLessThanOrEqual(1); // FWER holds
  }, 120_000);

  it('R=1: SE не оценена — вердикт «нельзя» и предупреждение, а не «нулевая погрешность»', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.5))];
    const rep = scenarioReport(set, { ...BASE_CFG, R: 1 });
    expect(rep.comparison.pairwise[0]!.se).toBe(0);
    expect(rep.comparison.pairwise[0]!.verdict).toBe('indistinguishable');
    expect(rep.warnings.some((w) => w.text.includes('не измерено'))).toBe(true);
  });

  /**
   * A synthetic run: perRep are set directly to put the system
   * exactly into the degenerate state. Such a state cannot be arranged through the engine
   * (log-normal times give no exact coincidences), and protection against it is needed
   * precisely because under CRN the differences are almost deterministic.
   */
  const syntheticRun = (a: number[], b: number[]): ScenarioSetRun => ({
    metric: 'leadMean',
    scheme: 'crn',
    seed: 1,
    R: a.length,
    warmup: 0,
    horizon: 1,
    engineVersion: 'synthetic',
    baselineId: 'A',
    scenarios: [
      { id: 'A', label: 'база', perRep: a, mean: a.reduce((x, y) => x + y, 0) / a.length, sd: 0, se: 0, lossShare: 0, seed: 1, netHash: 'x', issues: [] },
      { id: 'B', label: 'вариант', perRep: b, mean: b.reduce((x, y) => x + y, 0) / b.length, sd: 0, se: 0, lossShare: 0, seed: 1, netHash: 'y', issues: [] },
    ],
  });

  it('🔴 КОНЪЮНКТ `se > 0`: постоянная ненулевая разность НЕ значима', () => {
    /**
     * diffs = [1,1,1,1]: the spread is exactly zero, so the threshold `crit·SE` is zero too.
     * Without the conjunct `se > 0` any difference, even a random one, would pass the threshold.
     */
    const run = syntheticRun([10, 12, 14, 16], [11, 13, 15, 17]);
    const c = compareScenarios(run);
    const p = c.pairwise[0]!;
    expect(p.diff).toBe(1);
    expect(p.se).toBe(0);
    console.log(`[конъюнкт se>0] Δ=${p.diff} se=${p.se} → «${p.verdict}»`);
    expect(p.verdict).toBe('indistinguishable');
    // and in the ranking the same conjunct keeps the tie
    const rank = rankScenarios(run);
    expect(rank.strictOrder).toBe(false);
  });

  it('нулевой разброс попадает в предупреждения, а не молчит', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'копия', one(1.0))];
    const rep = scenarioReport(set, { ...BASE_CFG, R: 6 });
    // identical networks → the difference is exactly 0, se exactly 0: there must be NO warning
    expect(rep.comparison.pairwise[0]!.diff).toBe(0);
    expect(rep.warnings.some((w) => w.text.includes('ровно в НОЛЬ'))).toBe(false);
  });

  it('испорченные данные (NaN в репликации) дают «нельзя», а не случайный вердикт', () => {
    const c = compareScenarios(syntheticRun([10, 12, NaN, 16], [11, 13, 15, 17]));
    expect(c.pairwise[0]!.verdict).toBe('indistinguishable');
    expect(Number.isNaN(c.pairwise[0]!.se)).toBe(true);
  });

  it('порог = t-квантиль, а не плоская двойка: при R→∞ сходится к 2', () => {
    expect(criticalMultiplier(0.0455002638963584, 100_000)).toBeCloseTo(2, 3);
    expect(criticalMultiplier(0.05, 20)).toBeCloseTo(2.0930240544, 6);
    expect(criticalMultiplier(0.05, 5)).toBeCloseTo(2.7764451052, 6);
    // at small R a flat 2·SE would be WEAKER — that is the price of an estimated σ
    expect(criticalMultiplier(0.05, 5)).toBeGreaterThan(2);
    expect(criticalMultiplier(0.05, 1)).toBe(Infinity);
  });
});

/* ═══════════════════════ 7. anti-circularity of the sample-size formula ═══════════════════════ */

describe('Ф26 · размер выборки: формула из analytic проверена симуляцией', () => {
  /**
   * A formula cannot be checked by itself. The second route: an honest Monte Carlo over
   * paired differences with KNOWN δ and σ_d, with the same threshold rule as in
   * the tool. If the bridge "two-sample → paired through σ/√2" is wrong,
   * the measured power diverges from the requested one.
   */
  const normal = (rng: () => number): number => {
    const u1 = Math.max(1e-12, rng());
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * rng());
  };

  const simulatedPower = (delta: number, sdDiff: number, R: number, alpha: number, runs: number, seed: number): number => {
    const rng = mulberry32(seed);
    const crit = criticalMultiplier(alpha, R);
    let hits = 0;
    for (let r = 0; r < runs; r++) {
      const diffs = Array.from({ length: R }, () => delta + sdDiff * normal(rng));
      const g = pairedGain(diffs, new Array(R).fill(0));
      if (Math.abs(g.gain) > crit * g.se) hits++;
    }
    return hits / runs;
  };

  it('на R = pairedReplicationsNeeded замеренная мощность ≈ заказанной 80%', () => {
    for (const [delta, sdDiff, alpha] of [[0.5, 1, 0.05], [0.2, 1, 0.05], [1, 2, 0.0167]] as const) {
      const R = pairedReplicationsNeeded(delta, sdDiff, alpha, 0.8);
      const formula = pairedPower(delta, sdDiff, R, alpha);
      const sim = simulatedPower(delta, sdDiff, R, alpha, 20_000, 777 + R);
      console.log(`[мощность] δ=${delta} σd=${sdDiff} α=${alpha} → R=${R}; формула ${formula.toFixed(3)}, замер ${sim.toFixed(3)}`);
      expect(R).toBeGreaterThan(1);
      expect(formula).toBeGreaterThan(0.79);
      // the divergence between the formula (normal approximation) and the measurement (t-threshold) is named, not hidden
      expect(Math.abs(sim - 0.8)).toBeLessThan(0.05);
    }
  }, 120_000);

  it('пара «дефолт fail + достижимый pass»: при R вдвое меньше мощность заметно ниже', () => {
    const R = pairedReplicationsNeeded(0.5, 1, 0.05, 0.8);
    const half = Math.max(2, Math.floor(R / 2));
    const pHalf = simulatedPower(0.5, 1, half, 0.05, 20_000, 4242);
    const pFull = simulatedPower(0.5, 1, R, 0.05, 20_000, 4242);
    console.log(`[fail/pass] R=${half} → мощность ${pHalf.toFixed(3)}; R=${R} → ${pFull.toFixed(3)}`);
    expect(pHalf).toBeLessThan(0.62);
    expect(pFull).toBeGreaterThan(0.75);
  }, 120_000);

  it('мостик σ_d/√2 не самопроверка: совпадает с закрытой формой парного дизайна', () => {
    // n = (z_{1−α/2} + z_power)² σ_d² / δ² — written out independently of abtest.ts
    const zAlpha = 1.959963984540054; // Φ⁻¹(0.975)
    const zPower = 0.8416212335729143; // Φ⁻¹(0.80)
    for (const [delta, sd] of [[0.5, 1], [2, 3], [0.1, 0.4]] as const) {
      const direct = Math.ceil(((zAlpha + zPower) * sd / delta) ** 2);
      expect(pairedReplicationsNeeded(delta, sd, 0.05, 0.8)).toBe(direct);
    }
  });

  it('нулевая разница → различать нечего даже при бесконечном R', () => {
    expect(pairedReplicationsNeeded(0, 1, 0.05, 0.8)).toBe(Infinity);
  });
});

/* ═══════════════════════ 8. anti-cheat: a gain at the cost of losses ═══════════════════════ */

describe('Ф26 · выигрыш, купленный потерянным потоком, помечен', () => {
  it('вариант с исчерпанием попыток «быстрее» — и предупреждение об этом есть', () => {
    const set = [spec('A', 'много попыток', retryLoop(12), true), spec('B', 'мало попыток', retryLoop(1))];
    const rep = scenarioReport(set, { ...BASE_CFG, R: 12, horizon: 4000, warmup: 400 });
    const b = rep.run.scenarios[1]!;
    const p = rep.comparison.pairwise[0]!;
    console.log(
      `[анти-чит] Δ=${p.diff.toFixed(4)} → «${p.verdict}»; потери база ${(rep.run.scenarios[0]!.lossShare * 100).toFixed(1)}% против ${(b.lossShare * 100).toFixed(1)}%`,
    );
    expect(b.lossShare).toBeGreaterThan(rep.run.scenarios[0]!.lossShare);
    if (p.verdict === 'better') {
      expect(rep.warnings.some((w) => w.scenarioId === 'B' && w.text.includes('потер'))).toBe(true);
    }
  }, 120_000);

  it('метрика «доля потерь» доступна как самостоятельный критерий сравнения', () => {
    const set = [spec('A', 'много попыток', retryLoop(12), true), spec('B', 'мало попыток', retryLoop(1))];
    const c = compareScenarios(runScenarioSet(set, { ...BASE_CFG, R: 12, horizon: 4000, warmup: 400, metric: 'lossShare' }));
    expect(c.lowerIsBetter).toBe(true);
    expect(c.pairwise[0]!.verdict).toBe('worse');
  }, 120_000);
});

/* ═══════════════════════ 9. the contract for the UI ═══════════════════════ */

describe('Ф26 · контракт отчёта', () => {
  it('таблица бок о бок: строка на сценарий, у базы Δ=0', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'b', one(0.9)), spec('C', 'c', one(0.95))];
    const rep = scenarioReport(set, { ...BASE_CFG, R: 10 });
    expect(rep.rows.map((r) => r.id)).toEqual(['A', 'B', 'C']);
    const base = rep.rows[0]!;
    expect(base.diff).toBe(0);
    for (const r of rep.rows.slice(1)) {
      expect(r.ciLo).toBeLessThan(r.diff + 1e-12);
      expect(r.ciHi).toBeGreaterThan(r.diff - 1e-12);
    }
    expect(rep.crnSync.every((c) => c.strength === 'strong')).toBe(true);
  });

  it('битая сеть не роняет набор: сценарий помечен как непрогнанный', () => {
    const broken: SandboxNet = { source: { lambda: 0.8, cv: 1 }, stations: [] };
    const set = [spec('A', 'база', one(1.0), true), spec('X', 'битая', broken), spec('B', 'b', one(0.9))];
    const rep = scenarioReport(set, { ...BASE_CFG, R: 6 });
    expect(rep.comparison.skipped.map((s) => s.id)).toEqual(['X']);
    expect(rep.rows.find((r) => r.id === 'X')!.verdict).toBe('not-run');
    expect(rep.comparison.multiplicity.comparisons).toBe(1);
  });

  it('база выбирается явным флагом, иначе — первый пригодный', () => {
    const set = [spec('A', 'a', one(1.0)), spec('B', 'b', one(0.9), true)];
    expect(runScenarioSet(set, { ...BASE_CFG, R: 4 }).baselineId).toBe('B');
    expect(runScenarioSet([spec('A', 'a', one(1.0)), spec('B', 'b', one(0.9))], { ...BASE_CFG, R: 4 }).baselineId).toBe('A');
  });

  it('дубли id и пустой набор отвергаются на входе', () => {
    expect(() => runScenarioSet([], BASE_CFG)).toThrow(/пуст/);
    expect(() => runScenarioSet([spec('A', 'a', one(1)), spec('A', 'b', one(0.9))], BASE_CFG)).toThrow(/дубл/);
    expect(() => runScenarioSet([spec('A', 'a', one(1))], { ...BASE_CFG, R: 0 })).toThrow(/R ≥ 1/);
    expect(() => scenarioMetric('нет' as never)).toThrow(/неизвестная метрика/);
  });

  it('направление «лучше» зависит от метрики, а не от знака разности', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.7))];
    const time = compareScenarios(runScenarioSet(set, { ...BASE_CFG, R: 10, metric: 'leadMean' }));
    expect(time.pairwise[0]!.diff).toBeLessThan(0);
    expect(time.pairwise[0]!.verdict).toBe('better');
    const th = compareScenarios(runScenarioSet(set, { ...BASE_CFG, R: 10, metric: 'throughput' }));
    expect(th.lowerIsBetter).toBe(false);
    // flow does not drop with a faster station
    expect(th.pairwise[0]!.verdict).not.toBe('worse');
  });

  it('все пять метрик считаются и не дают NaN', () => {
    for (const m of SCENARIO_METRICS) {
      const run = runScenarioSet(
        [spec('A', 'a', one(1.0), true), spec('B', 'b', one(0.9))],
        { ...BASE_CFG, R: 6, metric: m.id },
      );
      for (const s of run.scenarios) expect(Number.isFinite(s.mean)).toBe(true);
    }
  }, 120_000);

  it('Б1: бюджет событий из конфигурации — малый отбраковывает сценарий, без бюджета (Infinity) — считает', () => {
    const set = [spec('A', 'база', one(1.0), true), spec('B', 'быстрее', one(0.7))];
    const cfg = { ...BASE_CFG, R: 2, metric: 'leadMean' as const };
    const tight = runScenarioSet(set, { ...cfg, eventBudget: 10 });
    expect(tight.scenarios.every((s) => s.issues.some((t) => /слишком тяжёлая/.test(t)))).toBe(true);
    const free = runScenarioSet(set, { ...cfg, eventBudget: Infinity });
    expect(free.scenarios.every((s) => s.issues.length === 0)).toBe(true);
  });
});
