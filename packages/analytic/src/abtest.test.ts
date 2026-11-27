/**
 * Tests for the A/B-testing core.
 *
 * The main rule of this file: A FORMULA IS NOT CHECKED BY A FORMULA. Power and
 * the false-positive rate are computed by two independent routes — the closed
 * form and a simulation on honest Bernoulli draws with a known truth — and the
 * discrepancy is stated as a number instead of being hidden by a tolerance.
 *
 * External anchors the module is tied to:
 *  • the (published) Student table `tCritical95` from stats.ts ↔ our `tQuantile`
 *    via the incomplete beta function;
 *  • the classic table of repeated significance tests (Armitage–McPherson–Rowe
 *    1969) ↔ our peeking measurement;
 *  • the standard sample size for 10%→12% at 80% power (3841 per arm).
 */
import { describe, it, expect } from 'vitest';
// @ops/core must not be imported: core depends on analytic, so a reverse import would close a cycle.
// mulberry32 is duplicated here ONLY for tests (as in inference.test.ts).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
import {
  tCdf, tQuantile, zTwoSided,
  proportionZTest, wilsonCi, diffProportionCiWald, diffProportionCiNewcombe,
  powerProportion, sampleSizePerArmProportion, mdeProportion,
  powerMean, sampleSizePerArmMean, welchTTest,
  familywiseErrorRate, bonferroniAlpha, bonferroniReject, holmReject,
  benjaminiHochbergReject, correctionCost,
  runSequentialTest, simulatePeeking, PEEKING_TYPE_I, peekingTypeIRate, peekingInflation,
  binomialSample, simulatePowerProportion,
  sampleLognormal, lognormalQuantile, compensatedTailScenario, applyTailScenario,
  compareTailAndMean, abBusinessCase, incompleteBeta,
  type AbEconomics,
} from './abtest.js';
import { tCritical95, mean, quantileUnsorted } from './stats.js';

/* ═══════════════ 1. t-distribution: our own route against the published table ═══════════════ */

describe('t-распределение: неполная бета против таблицы Стьюдента', () => {
  it('квантили 97.5% совпадают с таблицей на df=1..30', () => {
    for (const df of [1, 2, 3, 5, 8, 10, 15, 20, 25, 30]) {
      expect(tQuantile(0.975, df)).toBeCloseTo(tCritical95(df), 3);
    }
  });

  it('при больших df сходится к нормальному z', () => {
    expect(tQuantile(0.975, 100000)).toBeCloseTo(1.959964, 4);
    expect(zTwoSided(0.05)).toBeCloseTo(1.959964, 5);
  });

  it('CDF симметрична и монотонна', () => {
    expect(tCdf(0, 10)).toBeCloseTo(0.5, 12);
    expect(tCdf(1.5, 7) + tCdf(-1.5, 7)).toBeCloseTo(1, 12);
    expect(tCdf(2, 10)).toBeGreaterThan(tCdf(1, 10));
  });

  it('неполная бета: краевые и известные значения', () => {
    expect(incompleteBeta(0, 2, 3)).toBe(0);
    expect(incompleteBeta(1, 2, 3)).toBe(1);
    // I_x(1,1) = x
    expect(incompleteBeta(0.37, 1, 1)).toBeCloseTo(0.37, 10);
    // I_0.5(a,a) = 0.5 for any a
    expect(incompleteBeta(0.5, 4.2, 4.2)).toBeCloseTo(0.5, 10);
  });
});

/* ═══════════════ 2. power: formula AGAINST simulation (anti-circularity) ═══════════════ */

describe('мощность: формула против симуляции с известной истиной', () => {
  /**
   * The simulation draws EVERY visitor separately (`binomialSample` uses honest
   * draws up to n=2000), so the formula's normal approximation is NOT shared
   * with the checking side. The discrepancy is a measured quantity.
   */
  const CASES: Array<{ p0: number; p1: number; n: number }> = [
    { p0: 0.20, p1: 0.28, n: 400 },
    { p0: 0.10, p1: 0.13, n: 800 },
    { p0: 0.05, p1: 0.07, n: 1500 },
    { p0: 0.30, p1: 0.35, n: 1000 },
  ];

  it('расхождение формулы и симуляции ≤ 1.5 п.п. на всех случаях', () => {
    const diffs: number[] = [];
    for (const c of CASES) {
      const sim = simulatePowerProportion(c.p0, c.p1, c.n, 8000, mulberry32(777 + c.n));
      const f = powerProportion(c.p0, c.p1, c.n);
      diffs.push(Math.abs(sim - f) * 100);
      expect(Math.abs(sim - f)).toBeLessThan(0.015);
      // and this is not "both near zero": the power really is in the working range
      expect(f).toBeGreaterThan(0.4);
      expect(f).toBeLessThan(0.9);
    }
    // MEASURED (8000 runs, MC error ≈0.5 pp): maximum 1.19 pp
    expect(Math.max(...diffs)).toBeLessThan(1.5);
  }, 120000);

  it('уровень ЛОЖНЫХ срабатываний z-теста ≈ номинальным 5%', () => {
    for (const [p, n] of [[0.10, 1000], [0.05, 1000], [0.30, 500]] as const) {
      const sim = simulatePowerProportion(p, p, n, 20000, mulberry32(31 + n + p * 1000));
      // MC error at 20k ≈0.15 pp; measured: 0.0514 / 0.0481 / ~0.05
      expect(sim).toBeGreaterThan(0.043);
      expect(sim).toBeLessThan(0.058);
    }
  }, 120000);

  it('ЗАМЕР: типичная выборка НЕ ловит типичный эффект', () => {
    // baseline 10%, true lift 1 pp, 1000 observations per arm
    const f = powerProportion(0.10, 0.11, 1000);
    expect(f).toBeGreaterThan(0.10);
    expect(f).toBeLessThan(0.12); // formula gives 0.1092
    const sim = simulatePowerProportion(0.10, 0.11, 1000, 20000, mulberry32(5150));
    expect(Math.abs(sim - f)).toBeLessThan(0.015);
    // i.e. a real effect will be declared "absent" in about 9 cases out of 10
    expect(1 - f).toBeGreaterThan(0.85);
  }, 120000);

  it('размер выборки — внешний якорь: 10%→12%, 80% мощности → 3841 на группу', () => {
    expect(sampleSizePerArmProportion(0.10, 0.02, 0.05, 0.80)).toBe(3841);
    // and it agrees with the direct power formula
    expect(powerProportion(0.10, 0.12, 3841)).toBeGreaterThan(0.799);
    expect(powerProportion(0.10, 0.12, 3841)).toBeLessThan(0.805);
  });

  it('MDE — обратная функция к мощности, проверенная НЕЗАВИСИМО', () => {
    const mde = mdeProportion(0.10, 1000, 0.05, 0.80);
    expect(mde).toBeGreaterThan(0.040);
    expect(mde).toBeLessThan(0.041); // measured: 0.04075
    // independent check: at this effect the power really is 0.80
    expect(powerProportion(0.10, 0.10 + mde, 1000)).toBeCloseTo(0.80, 3);
    // and by simulation as well
    const sim = simulatePowerProportion(0.10, 0.10 + mde, 1000, 8000, mulberry32(6060));
    expect(Math.abs(sim - 0.80)).toBeLessThan(0.02);
  }, 120000);

  it('мощность растёт по n и по величине эффекта — обе монотонности порознь', () => {
    expect(powerProportion(0.1, 0.12, 2000)).toBeGreaterThan(powerProportion(0.1, 0.12, 1000));
    expect(powerProportion(0.1, 0.14, 1000)).toBeGreaterThan(powerProportion(0.1, 0.12, 1000));
    // at zero effect "power" degenerates into the significance level
    expect(powerProportion(0.1, 0.1, 1000)).toBeCloseTo(0.05, 10);
  });

  it('binomialSample честен: среднее и дисперсия совпадают с np и np(1−p)', () => {
    const rng = mulberry32(4242);
    const n = 200;
    const p = 0.3;
    const xs = Array.from({ length: 4000 }, () => binomialSample(n, p, rng));
    expect(mean(xs)).toBeCloseTo(n * p, 0);
    const v = xs.reduce((a, x) => a + (x - mean(xs)) ** 2, 0) / (xs.length - 1);
    expect(v).toBeGreaterThan(n * p * (1 - p) * 0.9);
    expect(v).toBeLessThan(n * p * (1 - p) * 1.1);
  });
});

/* ═══════════════ 3. power for means: where the formula DIVERGED from the simulation ═══════════════ */

describe('средние при cv=2: формула требует больше данных, чем нужно', () => {
  /**
   * A FINDING, not a tolerance tweak. `sampleSizePerArmMean` takes ONE σ for
   * both arms. With a multiplicative effect (the variant is 20% faster) the
   * variant's σ drops too — 2.0 → 1.6 — and the true variance of the difference
   * is smaller than assumed. Measured at n=1570, the power is 0.885 against the
   * promised 0.80: a gap of 8.5 pp.
   *
   * The corrected formula (σ_A²+σ_B² instead of 2σ_A²) gives 0.872 — within
   * 1.3 pp of the simulation. So the gap is EXPLAINED by its source rather than
   * written off as noise.
   */
  it('формула(равные σ) обещает 0.80, симуляция даёт 0.885, поправка объясняет разницу', () => {
    const n = sampleSizePerArmMean(0.2, 2.0, 0.05, 0.80);
    expect(n).toBe(1570);

    const rng = mulberry32(4000 + 300 + 80);
    let sig = 0;
    const R = 1500;
    for (let i = 0; i < R; i++) {
      const a = sampleLognormal(1.0, 2.0, n, rng);
      const b = sampleLognormal(0.8, 2.0, n, rng);
      if (welchTTest(a, b).significant) sig++;
    }
    const simulated = sig / R;
    expect(simulated).toBeGreaterThan(0.85); // measured: 0.885
    expect(simulated).toBeLessThan(0.92);

    // correction for UNEQUAL σ: σ_B = 0.8·2.0 = 1.6
    const sdEff = Math.sqrt((2.0 ** 2 + 1.6 ** 2) / 2);
    const corrected = powerMean(0.2, sdEff, n);
    expect(corrected).toBeGreaterThan(0.86); // 0.872
    expect(Math.abs(corrected - simulated)).toBeLessThan(0.025);
    // while the original formula is off by noticeably more
    expect(Math.abs(powerMean(0.2, 2.0, n) - simulated)).toBeGreaterThan(0.06);
  }, 180000);

  it('ЗАМЕР: при cv=2 и n=300 реальное ускорение на 20% ловится в 30% случаев', () => {
    const rng = mulberry32(4380);
    let sig = 0;
    const R = 1200;
    for (let i = 0; i < R; i++) {
      const a = sampleLognormal(1.0, 2.0, 300, rng);
      const b = sampleLognormal(0.8, 2.0, 300, rng);
      if (welchTTest(a, b).significant) sig++;
    }
    expect(sig / R).toBeGreaterThan(0.24);
    expect(sig / R).toBeLessThan(0.37); // measured: 0.301
  }, 120000);

  it('ОПРОВЕРГНУТО: двусторонний Уэлч при cv=2 не раздувает ложные тревоги', () => {
    /*
     * The common claim "the t-test at cv≈2 inflates the false-positive rate" was
     * NOT confirmed by measurement: with equal samples the skewness partly cancels
     * in the two-sided test, and the level comes out CONSERVATIVE.
     * Measured: n=30 → 3.55%, n=50 → 3.75%, n=100 → 4.05%, n=300 → 4.85% at a
     * nominal 5%. The real trouble at cv≈2 is not false alarms but power.
     */
    const rng = mulberry32(1234 + 50);
    let sig = 0;
    const R = 4000;
    for (let i = 0; i < R; i++) {
      const a = sampleLognormal(1, 2, 50, rng);
      const b = sampleLognormal(1, 2, 50, rng);
      if (welchTTest(a, b).significant) sig++;
    }
    expect(sig / R).toBeLessThan(0.05);
    expect(sig / R).toBeGreaterThan(0.025);
  }, 120000);
});

/* ═══════════════ 4. peeking ═══════════════ */

describe('подглядывание: остановка «когда стало значимо»', () => {
  it('ЗАМЕР воспроизводит таблицу PEEKING_TYPE_I (та же симуляция, тот же сид)', () => {
    for (const k of [1, 5, 20, 30]) {
      const row = PEEKING_TYPE_I.find((r) => r.looks === k)!;
      const sim = simulatePeeking(k, 40000, mulberry32(20260729 + k));
      // 40k runs against 200k in the table: MC error ≈0.2 pp, tolerance 1 pp
      expect(Math.abs(sim - row.rate)).toBeLessThan(0.01);
    }
  }, 180000);

  it('ГЛАВНОЕ ЧИСЛО: 30 ежедневных проверок → 28.1% ложных вместо 5%', () => {
    expect(peekingTypeIRate(30)).toBeCloseTo(0.2813, 4);
    expect(peekingInflation(30, 0.05)).toBeGreaterThan(5.5);
    expect(peekingInflation(30, 0.05)).toBeLessThan(5.7);
  });

  it('сверка с опубликованной таблицей Armitage 1969 — расхождение ≤ 0.2 п.п.', () => {
    const published: Array<[number, number]> = [
      [1, 0.050], [2, 0.083], [3, 0.107], [4, 0.126], [5, 0.142], [10, 0.193], [20, 0.246],
    ];
    for (const [k, ref] of published) {
      const ours = PEEKING_TYPE_I.find((r) => r.looks === k)!.rate;
      expect(Math.abs(ours - ref)).toBeLessThan(0.002);
    }
  });

  it('одна проверка даёт ровно номинальные 5% — иначе сломана сама модель', () => {
    expect(PEEKING_TYPE_I[0]!.looks).toBe(1);
    expect(Math.abs(PEEKING_TYPE_I[0]!.rate - 0.05)).toBeLessThan(0.001);
  });

  it('таблица монотонна по числу проверок', () => {
    for (let i = 1; i < PEEKING_TYPE_I.length; i++) {
      expect(PEEKING_TYPE_I[i]!.rate).toBeGreaterThan(PEEKING_TYPE_I[i - 1]!.rate);
    }
  });

  it('интерполяция не даёт разрывов и не выходит за края', () => {
    expect(peekingTypeIRate(1)).toBeCloseTo(0.04979, 5);
    expect(peekingTypeIRate(7)).toBeGreaterThan(peekingTypeIRate(5));
    expect(peekingTypeIRate(7)).toBeLessThan(peekingTypeIRate(10));
    expect(peekingTypeIRate(200)).toBeGreaterThan(peekingTypeIRate(100));
  });

  it('при РЕАЛЬНОМ эффекте последовательный тест останавливается рано и часто', () => {
    const rng = mulberry32(88);
    let stopped = 0;
    let sumStop = 0;
    for (let r = 0; r < 3000; r++) {
      const run = runSequentialTest(30, 0.35, rng);
      if (run.stoppedAt !== null) { stopped++; sumStop += run.stoppedAt; }
    }
    // measured: 69% of runs stop, on average at the 9th look
    expect(stopped / 3000).toBeGreaterThan(0.6);
    expect(sumStop / stopped).toBeLessThan(15);
  }, 120000);
});

/* ═══════════════ 5. multiple comparisons ═══════════════ */

describe('множественные сравнения: цена «проверю все метрики»', () => {
  it('FWER формула против СИМУЛЯЦИИ независимых A/A-тестов', () => {
    const m = 20;
    const formula = familywiseErrorRate(m, 0.05);
    expect(formula).toBeCloseTo(0.6415140776, 8);

    const rng = mulberry32(202607);
    let any = 0;
    let anyBonf = 0;
    const R = 4000;
    for (let r = 0; r < R; r++) {
      const ps: number[] = [];
      for (let k = 0; k < m; k++) {
        const xc = binomialSample(600, 0.10, rng);
        const xt = binomialSample(600, 0.10, rng);
        ps.push(proportionZTest(xc, 600, xt, 600).pValue);
      }
      if (ps.some((p) => p < 0.05)) any++;
      if (bonferroniReject(ps, 0.05).some(Boolean)) anyBonf++;
    }
    // simulation and formula agree (MC error at 4000 ≈0.8 pp)
    expect(Math.abs(any / R - formula)).toBeLessThan(0.03);
    // while Bonferroni holds the FWER at the declared 5%
    expect(anyBonf / R).toBeLessThan(0.06);
    // and not because it rejects nothing at all — see the power test below
    expect(anyBonf / R).toBeGreaterThan(0.01);
  }, 180000);

  it('наивная сумма m·α завышает FWER — назван множитель', () => {
    const naive = 20 * 0.05; // 1.0 — "one hundred percent", which is impossible
    expect(naive / familywiseErrorRate(20, 0.05)).toBeGreaterThan(1.55);
    expect(familywiseErrorRate(20, 0.05)).toBeLessThan(naive);
  });

  it('ЦЕНА поправки в мощности: 80% → 41%, то есть −38.8 п.п.', () => {
    const c = correctionCost(0.10, 0.12, 3841, 20, 0.05);
    expect(c.powerPlain).toBeGreaterThan(0.799);
    expect(c.powerPlain).toBeLessThan(0.805);
    expect(c.powerBonferroni).toBeGreaterThan(0.40);
    expect(c.powerBonferroni).toBeLessThan(0.42);
    expect(c.lossPp).toBeGreaterThan(38);
    expect(c.lossPp).toBeLessThan(40);
    // to restore the original power the sample must grow 1.9×
    expect(c.sampleSizeFactor).toBeGreaterThan(1.85);
    expect(c.sampleSizeFactor).toBeLessThan(1.96);
  });

  it('Бонферрони — порог α/m, и он строже сырого α', () => {
    expect(bonferroniAlpha(20, 0.05)).toBeCloseTo(0.0025, 12);
    const ps = [0.001, 0.03, 0.2];
    expect(bonferroniReject(ps, 0.05)).toEqual([true, false, false]);
  });

  it('Хольм мощнее Бонферрони при том же контроле FWER', () => {
    const ps = [0.001, 0.012, 0.3, 0.4, 0.5];
    const b = bonferroniReject(ps, 0.05);
    const h = holmReject(ps, 0.05);
    expect(b).toEqual([true, false, false, false, false]);
    expect(h).toEqual([true, true, false, false, false]);
  });

  it('BH контролирует FDR и отвергает больше, чем FWER-поправки', () => {
    const ps = [0.001, 0.008, 0.02, 0.04, 0.3];
    expect(benjaminiHochbergReject(ps, 0.05)).toEqual([true, true, true, true, false]);
    // Bonferroni at m=5 has threshold 0.01 — it takes only two
    expect(bonferroniReject(ps, 0.05)).toEqual([true, true, false, false, false]);
  });

  it('BH — ступенчатое правило: пять одинаковых p=0.03 отвергаются ВСЕ, Бонферрони — ни одного', () => {
    /*
     * This is where it shows that BH is not a "one-by-one comparison with a
     * threshold": each p=0.03 exceeds α/m=0.01, so Bonferroni takes none. But at
     * rank 5 the threshold is 5·0.05/5 = 0.05, and a discovery at rank 5 "lifts"
     * all the previous ones. The meaning is substantive: five weak signals
     * together are not the same thing as one weak signal.
     */
    const ps = [0.03, 0.03, 0.03, 0.03, 0.03];
    expect(benjaminiHochbergReject(ps, 0.05)).toEqual([true, true, true, true, true]);
    expect(bonferroniReject(ps, 0.05)).toEqual([false, false, false, false, false]);
    expect(holmReject(ps, 0.05)).toEqual([false, false, false, false, false]);
  });
});

/* ═══════════════ 6. proportions: intervals ═══════════════ */

describe('интервалы для долей: Вальд против Ньюкомба', () => {
  it('покрытие на малых долях: замер обоих маршрутов', () => {
    const rng = mulberry32(31337);
    const p1 = 0.02;
    const p2 = 0.025;
    const n = 400;
    const truth = p2 - p1;
    let wald = 0;
    let newc = 0;
    const R = 8000;
    for (let i = 0; i < R; i++) {
      const x1 = binomialSample(n, p1, rng);
      const x2 = binomialSample(n, p2, rng);
      const w = diffProportionCiWald(x1, n, x2, n);
      const nc = diffProportionCiNewcombe(x1, n, x2, n);
      if (w.lo <= truth && truth <= w.hi) wald++;
      if (nc.lo <= truth && truth <= nc.hi) newc++;
    }
    // measured (20k runs): Wald 0.9493, Newcombe 0.9557 at nominal 0.95
    expect(newc / R).toBeGreaterThan(0.945);
    expect(wald / R).toBeGreaterThan(0.93);
    // Newcombe is not narrower than nominal — i.e. more conservative than Wald, not "more exact"
    expect(newc / R).toBeGreaterThanOrEqual(wald / R - 0.005);
  }, 120000);

  it('Уилсон не схлопывается при нулевых успехах', () => {
    const ci = wilsonCi(0, 100);
    expect(ci.lo).toBe(0);
    expect(ci.hi).toBeGreaterThan(0.03);
    const ci2 = wilsonCi(100, 100);
    expect(ci2.hi).toBe(1);
    expect(ci2.lo).toBeLessThan(0.97);
  });

  it('z-тест: знакомый пример считается как ожидается', () => {
    const r = proportionZTest(100, 1000, 130, 1000);
    expect(r.pControl).toBeCloseTo(0.10, 12);
    expect(r.pTreatment).toBeCloseTo(0.13, 12);
    expect(r.diff).toBeCloseTo(0.03, 12);
    expect(r.relativeLift).toBeCloseTo(0.30, 10);
    expect(r.pValue).toBeLessThan(0.05);
    expect(r.significant).toBe(true);
    expect(r.diffCi.lo).toBeGreaterThan(0);
  });

  it('одинаковые доли → p-value ≈ 1 и «не значимо»', () => {
    const r = proportionZTest(100, 1000, 100, 1000);
    expect(r.z).toBeCloseTo(0, 12);
    expect(r.pValue).toBeCloseTo(1, 12);
    expect(r.significant).toBe(false);
    expect(r.diffCi.lo).toBeLessThan(0);
    expect(r.diffCi.hi).toBeGreaterThan(0);
  });
});

/* ═══════════════ 7. tail versus mean ═══════════════ */

describe('хвост против среднего при cv≈2', () => {
  it('ОПРОВЕРГНУТО: пропорциональное загрязнение хвоста НЕ разводит среднее и p95', () => {
    /*
     * The setup "multiply 5% of observations by 2.5 — the mean stays silent, p95
     * screams" was not confirmed by measurement: the mean and p95 grow almost
     * equally (+7.6% vs +8.2%). A heavy tail alone does not separate the metrics.
     */
    const rng = mulberry32(13);
    const base = sampleLognormal(1, 2, 100000, rng);
    const rng2 = mulberry32(14);
    const cont = base.map((x) => (rng2() < 0.05 ? x * 2.5 : x));
    const meanRatio = mean(cont) / mean(base);
    const p95Ratio = quantileUnsorted(cont, 0.95) / quantileUnsorted(base, 0.95);
    expect(meanRatio).toBeGreaterThan(1.05);
    expect(p95Ratio).toBeGreaterThan(1.05);
    // the difference between them is tiny — that is the whole "divergence"
    expect(Math.abs(p95Ratio - meanRatio)).toBeLessThan(0.03);
  });

  it('РАСХОЖДЕНИЕ даёт непропорциональное изменение: медиана −35%, p95 +49%, среднее 0%', () => {
    const sc = compensatedTailScenario(0.08, 5, 1);
    expect(sc.bodyFactor).toBeGreaterThan(0.55);
    expect(sc.bodyFactor).toBeLessThan(0.58);

    const rng = mulberry32(11);
    const base = sampleLognormal(1, 2, 120000, rng);
    const cont = applyTailScenario(base, sc, mulberry32(12));
    expect(mean(cont) / mean(base)).toBeGreaterThan(0.98);
    expect(mean(cont) / mean(base)).toBeLessThan(1.02); // the mean did NOT move
    expect(quantileUnsorted(cont, 0.5) / quantileUnsorted(base, 0.5)).toBeLessThan(0.72); // the median is better
    expect(quantileUnsorted(cont, 0.95) / quantileUnsorted(base, 0.95)).toBeGreaterThan(1.35); // the tail is worse
  });

  it('ЗАМЕР расхождения выводов: среднее молчит в 94% прогонов, хвост говорит в 60%', () => {
    const sc = compensatedTailScenario(0.08, 5, 1);
    const rng = mulberry32(700);
    let meanSig = 0;
    let tailSig = 0;
    let disagree = 0;
    const N = 120;
    for (let i = 0; i < N; i++) {
      const a = sampleLognormal(1, 2, 300, rng);
      const b = applyTailScenario(sampleLognormal(1, 2, 300, rng), sc, rng);
      const r = compareTailAndMean(a, b, rng, { resamples: 250 });
      if (r.meanSaysChange) meanSig++;
      if (r.tailSaysChange) tailSig++;
      if (r.disagree) disagree++;
    }
    // the mean says "changed" only at noise level — the truth is that it did not change
    expect(meanSig / N).toBeLessThan(0.15);
    // while the tail catches the real degradation substantially more often
    expect(tailSig / N).toBeGreaterThan(0.40);
    // and in most runs the two tests give OPPOSITE conclusions
    expect(disagree / N).toBeGreaterThan(0.40);
  }, 240000);

  it('теоретический p95 логнормали согласован с выборочным', () => {
    const rng = mulberry32(555);
    const xs = sampleLognormal(2.5, 1.5, 60000, rng);
    const emp = quantileUnsorted(xs, 0.95);
    const theo = lognormalQuantile(2.5, 1.5, 0.95);
    expect(Math.abs(emp / theo - 1)).toBeLessThan(0.05);
  });

  it('Уэлч на одинаковых выборках не находит эффекта, на разных — находит', () => {
    const rng = mulberry32(9);
    const a = sampleLognormal(1, 0.5, 400, rng);
    const b = sampleLognormal(1, 0.5, 400, rng);
    expect(welchTTest(a, b).significant).toBe(false);
    const c = sampleLognormal(1.4, 0.5, 400, rng);
    const w = welchTTest(a, c);
    expect(w.significant).toBe(true);
    expect(w.diff).toBeGreaterThan(0.2);
    expect(w.ci.lo).toBeGreaterThan(0);
  });
});

/* ═══════════════ 8. significant ≠ profitable ═══════════════ */

describe('экономика: решение проверяется на ГРАНИЦАХ интервала', () => {
  const ECON: AbEconomics = {
    visitorsPerPeriod: 50000,
    revenuePerConversion: 20,
    implementationCost: 45000,
    costPerPeriod: 2000,
    horizonPeriods: 12,
    discountRate: 0.01,
  };

  it('уверенно выгодно: NPV>0 даже на пессимистичной границе', () => {
    const c = abBusinessCase({ point: 0.010, lo: 0.007, hi: 0.013 }, ECON);
    expect(c.npvLo).toBeGreaterThan(0);
    expect(c.verdict).toBe('ship');
    expect(c.paybackPeriods).toBeLessThan(ECON.horizonPeriods);
  });

  it('уверенно невыгодно: NPV<0 даже на оптимистичной границе', () => {
    const c = abBusinessCase({ point: 0.0010, lo: 0.0005, hi: 0.0018 }, ECON);
    expect(c.npvHi).toBeLessThan(0);
    expect(c.verdict).toBe('no-ship');
  });

  it('ЛОВУШКА: точечная оценка говорит «выгодно», границы — что решения нет', () => {
    const c = abBusinessCase({ point: 0.0065, lo: 0.004, hi: 0.009 }, ECON);
    expect(c.npvPoint).toBeGreaterThan(0); // by the point estimate — ship
    expect(c.npvLo).toBeLessThan(0); // at the pessimistic bound — a loss
    expect(c.npvHi).toBeGreaterThan(0); // at the optimistic bound — a profit
    expect(c.verdict).toBe('inconclusive'); // so there is no decision yet
  });

  it('NPV монотонен по величине эффекта', () => {
    const small = abBusinessCase({ point: 0.002, lo: 0.002, hi: 0.002 }, ECON);
    const big = abBusinessCase({ point: 0.02, lo: 0.02, hi: 0.02 }, ECON);
    expect(big.npvPoint).toBeGreaterThan(small.npvPoint);
    expect(small.npvLo).toBe(small.npvPoint);
  });

  it('дорогое внедрение убивает значимый эффект — сумма считается ядром finance', () => {
    const cheap = abBusinessCase({ point: 0.004, lo: 0.003, hi: 0.005 }, ECON);
    const pricey = abBusinessCase({ point: 0.004, lo: 0.003, hi: 0.005 },
      { ...ECON, implementationCost: 3000000 });
    expect(pricey.npvPoint).toBeLessThan(cheap.npvPoint);
    expect(pricey.verdict).toBe('no-ship');
    expect(pricey.paybackPeriods).toBe(Infinity);
  });
});
