/**
 * Tests for steady-state diagnostics and run length.
 *
 * THE MAIN RULE OF THIS FILE: no lock compares a function with a number computed
 * FROM ITSELF. Each method is checked via a route that knows nothing about it:
 *
 *  1. A SERIES WITH A KNOWN ANSWER. The series is built as
 *     x_t = μ∞ + Δ·e^(−t/τ) + noise: both the asymptote μ∞ and the warm-up scale
 *     τ are known BEFORE the method runs. What is checked is not "the method
 *     returned what it returned" but "the estimate AFTER truncation is closer to
 *     μ∞ than the estimate without truncation" — a comparison with EXTERNAL truth.
 *
 *  2. EXACT VARIANCE OF AN AR(1) MEAN. Var(X̄ₙ) = σ²/n²·[n + 2Σ(n−k)φᵏ] —
 *     a closed sum from Cov(Xᵢ,Xⱼ)=σ²φ^|i−j|. The COVERAGE of the intervals is
 *     measured against it: batch means versus the naive s/√n. The truth
 *     (mean = 0) is given by construction, not estimated.
 *
 *  3. THE CLASSICAL SAMPLE-SIZE FORMULA n = ⌈(z·σ/E)²⌉ (Law & Kelton) — where the
 *     sequential procedure stops is measured against it.
 *
 *  A NEGATIVE CONTROL is mandatory everywhere: on a series WITHOUT a warm-up the
 *  diagnostics must stay silent. Otherwise "found a warm-up" means nothing — a
 *  method that always cuts something is indistinguishable from a broken one.
 *
 *  All shares are measured over a SET OF SEEDS: a single seed masks a dishonest tolerance.
 */
import { describe, it, expect } from 'vitest';
import {
  mser, MSER_BATCH, MSER_MIN_BATCHES, MSER_MAX_DISCARD,
  welchTruncation, welchAverage, movingAverage, WELCH_MIN_CROSSINGS,
  batchMeans, BATCH_MEANS_MIN_SIZE,
  sequentialMean, SEQ_MAX_R, BATCH_CORR_TIME_FACTOR,
  warmupAdvice,
} from './runlength.js';
import { mean as meanOf } from './stats.js';

/* ── RNG for tests. @ops/core must not be imported (core depends on analytic). ── */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box–Muller: a standard normal from two uniforms. */
function normalGen(rng: () => number): () => number {
  let spare: number | null = null;
  return function (): number {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = rng();
    if (u <= 0) u = 1e-12;
    const r = Math.sqrt(-2 * Math.log(u));
    const th = 2 * Math.PI * rng();
    spare = r * Math.sin(th);
    return r * Math.cos(th);
  };
}

/**
 * A SCENE WITH A KNOWN ANSWER: exponential approach to an asymptote.
 * x_t = mu + delta·exp(−t/tau) + N(0, sd).
 * The truth is known BEFORE the method: asymptote = mu, the warm-up lasts about 4–5·tau.
 */
function transientSeries(
  n: number,
  rng: () => number,
  o: { mu: number; delta: number; tau: number; sd: number },
): number[] {
  const nrm = normalGen(rng);
  const out: number[] = [];
  for (let t = 0; t < n; t++) out.push(o.mu + o.delta * Math.exp(-t / o.tau) + o.sd * nrm());
  return out;
}

/** AR(1): X_t = phi·X_{t−1} + eps, eps ~ N(0, sdEps). Starts in the stationary distribution. */
function ar1Series(n: number, phi: number, sdEps: number, rng: () => number): number[] {
  const nrm = normalGen(rng);
  const sdMarg = sdEps / Math.sqrt(1 - phi * phi);
  let x = sdMarg * nrm();
  const out: number[] = [];
  for (let t = 0; t < n; t++) {
    x = phi * x + sdEps * nrm();
    out.push(x);
  }
  return out;
}

/**
 * EXACT variance of an AR(1) mean — an EXTERNAL ANCHOR derived from
 * Cov(Xᵢ,Xⱼ)=σ²φ^|i−j|, not from the module's code:
 *   Var(X̄ₙ) = σ²/n² · [ n + 2·Σ_{k=1..n−1} (n−k)·φᵏ ].
 */
function ar1ExactVarMean(n: number, phi: number, sdEps: number): number {
  const sigma2 = (sdEps * sdEps) / (1 - phi * phi);
  let s = 0;
  for (let k = 1; k < n; k++) s += (n - k) * Math.pow(phi, k);
  return (sigma2 / (n * n)) * (n + 2 * s);
}

function median(xs: readonly number[]): number {
  const a = [...xs].sort((p, q) => p - q);
  const n = a.length;
  if (n === 0) return NaN;
  return n % 2 === 1 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2;
}

/* ═══════════════════════════════════════════════════════════════════════════
   1. MSER — truncation
   ═══════════════════════════════════════════════════════════════════════════ */

describe('MSER: точка усечения', () => {
  it('ЯКОРЬ №1 — усечение приближает оценку к ИЗВЕСТНОЙ асимптоте, а без него смещение систематическое', () => {
    const MU = 10;
    const DELTA = -8; // starts at 2, like an empty queue — from below
    const TAU = 60;
    const N = 1200;
    let closer = 0;
    let biasNoCutSum = 0;
    let biasCutSum = 0;
    const SEEDS = 40;
    for (let s = 0; s < SEEDS; s++) {
      const xs = transientSeries(N, mulberry32(1000 + s), { mu: MU, delta: DELTA, tau: TAU, sd: 0.4 });
      const r = mser(xs);
      const naive = meanOf(xs);
      const cut = r.meanAfter;
      biasNoCutSum += naive - MU;
      biasCutSum += cut - MU;
      if (Math.abs(cut - MU) < Math.abs(naive - MU)) closer++;
    }
    const biasNoCut = biasNoCutSum / SEEDS;
    const biasCut = biasCutSum / SEEDS;
    // eslint-disable-next-line no-console
    console.log(
      `[MSER якорь] смещение БЕЗ усечения ${biasNoCut.toFixed(4)}, ПОСЛЕ усечения ${biasCut.toFixed(4)}; ` +
        `усечение помогло в ${closer}/${SEEDS} сидов`,
    );
    // the bias without truncation is SYSTEMATIC and downwards (start below the asymptote)
    expect(biasNoCut).toBeLessThan(-0.1);
    // after truncation the absolute bias drops at least fourfold
    expect(Math.abs(biasCut)).toBeLessThan(Math.abs(biasNoCut) / 4);
    // and it is not the luck of a single seed
    expect(closer).toBeGreaterThanOrEqual(Math.ceil(SEEDS * 0.9));
  });

  it('ЯКОРЬ №1б — найденная точка усечения лежит в окрестности известного масштаба разгона', () => {
    const TAU = 60;
    const N = 1200;
    const cuts: number[] = [];
    for (let s = 0; s < 40; s++) {
      const xs = transientSeries(N, mulberry32(2000 + s), { mu: 10, delta: -8, tau: TAU, sd: 0.4 });
      cuts.push(mser(xs).truncateAt);
    }
    const med = median(cuts);
    // eslint-disable-next-line no-console
    console.log(`[MSER точка] медиана усечения ${med} наблюдений при τ=${TAU} (это ${(med / TAU).toFixed(1)}·τ)`);
    // an exponential warm-up ends at 3–8 τ: after 3τ the residual bias is 5 % of Δ,
    // after 8τ — 0.03 %. The method must land in this corridor, not at 0 and not at the end
    expect(med).toBeGreaterThanOrEqual(2 * TAU);
    expect(med).toBeLessThanOrEqual(9 * TAU);
  });

  it('ОТРИЦАТЕЛЬНЫЙ КОНТРОЛЬ — на ряду БЕЗ разгона метод почти всегда молчит', () => {
    const N = 1200;
    let quiet = 0;
    const cuts: number[] = [];
    const SEEDS = 60;
    for (let s = 0; s < SEEDS; s++) {
      const rng = mulberry32(3000 + s);
      const nrm = normalGen(rng);
      const xs: number[] = [];
      for (let t = 0; t < N; t++) xs.push(10 + 0.4 * nrm());
      const r = mser(xs);
      cuts.push(r.truncateAt);
      if (r.truncateAt <= 0.05 * N) quiet++;
    }
    // eslint-disable-next-line no-console
    console.log(
      `[MSER контроль] на белом шуме молчит в ${quiet}/${SEEDS} сидов, медиана усечения ${median(cuts)} из ${N}`,
    );
    // the threshold 0.05·N is explicit: 5 % of the series is an affordable price if the method is wrong
    expect(quiet).toBeGreaterThanOrEqual(Math.ceil(SEEDS * 0.8));
    expect(median(cuts)).toBeLessThanOrEqual(0.05 * N);
  });

  it('РАЗЛИЧАЕТ выход на режим от его отсутствия: на монотонной рампе — вердикт not-reached', () => {
    const N = 1200;
    let notReached = 0;
    for (let s = 0; s < 20; s++) {
      const rng = mulberry32(4000 + s);
      const nrm = normalGen(rng);
      const xs: number[] = [];
      for (let t = 0; t < N; t++) xs.push(0.01 * t + 0.4 * nrm()); // keeps growing and never settles
      const r = mser(xs);
      if (r.verdict === 'not-reached' && r.atCap) notReached++;
    }
    // eslint-disable-next-line no-console
    console.log(`[MSER рампа] «не вышла на режим» в ${notReached}/20 сидов`);
    expect(notReached).toBe(20);
  });

  it('вердикты РАЗНЫЕ на трёх сценах — метод не отвечает одним словом на всё', () => {
    const rampRng = mulberry32(77);
    const nrmR = normalGen(rampRng);
    const ramp: number[] = [];
    for (let t = 0; t < 1200; t++) ramp.push(0.01 * t + 0.4 * nrmR());
    const flatRng = mulberry32(78);
    const nrmF = normalGen(flatRng);
    const flat: number[] = [];
    for (let t = 0; t < 1200; t++) flat.push(10 + 0.4 * nrmF());
    const trans = transientSeries(1200, mulberry32(79), { mu: 10, delta: -8, tau: 60, sd: 0.4 });

    expect(mser(ramp).verdict).toBe('not-reached');
    expect(mser(flat).verdict).toBe('steady-from-start');
    expect(mser(trans).verdict).toBe('warmup-found');
  });

  it('короткий ряд — ОТКАЗ «мало данных», а не случайный ответ', () => {
    const xs = transientSeries((MSER_MIN_BATCHES - 1) * MSER_BATCH, mulberry32(5), {
      mu: 10, delta: -8, tau: 60, sd: 0.4,
    });
    const r = mser(xs);
    expect(r.verdict).toBe('too-short');
    expect(r.truncateAt).toBe(0);
    expect(r.text).toContain('шумом');
    // and the number of batches is stated in the text, not hidden
    expect(r.text).toContain(String(MSER_MIN_BATCHES));
  });

  it('ПОСТОЯННЫЙ ряд: статистика равна нулю ВЕЗДЕ — ничья должна решаться в пользу МЕНЬШЕГО усечения', () => {
    // A lock against "ties go to the larger truncation": on continuous data exact
    // ties never happen, so replacing `<` with `<=` is indistinguishable there.
    // Here it is distinguishable: MSER(d)=0 for ANY d, and the weak rule throws
    // away half the series for nothing.
    const xs = new Array<number>(1000).fill(7);
    const r = mser(xs);
    expect(r.truncateAt).toBe(0);
    expect(r.verdict).toBe('steady-from-start');
    expect(r.meanAfter).toBeCloseTo(7, 12);
    expect(r.statistic).toBe(0);
    expect(r.statisticAtZero).toBe(0);
  });

  it('потолок усечения соблюдается: больше половины ряда метод не отрезает', () => {
    const rng = mulberry32(6);
    const nrm = normalGen(rng);
    const xs: number[] = [];
    for (let t = 0; t < 1000; t++) xs.push(0.05 * t + 0.1 * nrm());
    const r = mser(xs);
    expect(r.discardedFraction).toBeLessThanOrEqual(MSER_MAX_DISCARD + 1e-9);
    expect(r.atCap).toBe(true);
  });

  it('текст вердикта называет ЧИСЛА, а не «многовато»', () => {
    const xs = transientSeries(1200, mulberry32(7), { mu: 10, delta: -8, tau: 60, sd: 0.4 });
    const r = mser(xs);
    expect(r.text).toContain(String(r.truncateAt));
    expect(r.text).toContain(r.meanAfter.toFixed(3));
    expect(r.text).toContain('СМЕЩЕНИЕ');
  });

  it('meanBefore/meanAfter — разные концы ряда, а не одно и то же число', () => {
    const xs = transientSeries(1200, mulberry32(8), { mu: 10, delta: -8, tau: 60, sd: 0.4 });
    const r = mser(xs);
    expect(r.truncatedBatches).toBeGreaterThan(0);
    // the warm-up starts from below → the truncated part is LOWER on average
    expect(r.meanBefore).toBeLessThan(r.meanAfter - 0.2);
    // and it is exactly the mean of the truncated part
    expect(r.meanBefore).toBeCloseTo(meanOf(xs.slice(0, r.truncateAt)), 10);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   2. Welch — a second, independent route
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Уэлч: ансамблевое сглаживание', () => {
  it('welchAverage режет по КОРОТЧАЙШЕЙ репликации — знаменатель не должен падать к хвосту', () => {
    const a = welchAverage([[1, 2, 3, 4], [3, 4, 5], [5, 6, 7, 8, 9]]);
    expect(a).toEqual([3, 4, 5]);
  });

  it('movingAverage: окно симметрично, у левого края сжимается, последние w точек НЕ возвращаются', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7];
    const s = movingAverage(xs, 2);
    expect(s.length).toBe(xs.length - 2);
    expect(s[0]).toBeCloseTo(1, 10);           // the window shrinks to the point itself
    expect(s[1]).toBeCloseTo((1 + 2 + 3) / 3, 10);
    expect(s[2]).toBeCloseTo((1 + 2 + 3 + 4 + 5) / 5, 10);
    expect(s[4]).toBeCloseTo((3 + 4 + 5 + 6 + 7) / 5, 10);
  });

  it('ДВА РАЗНЫХ АЛГОРИТМА сходятся: Уэлч и MSER дают усечение одного порядка', () => {
    const TAU = 60;
    const N = 1200;
    const reps: number[][] = [];
    for (let r = 0; r < 10; r++) {
      reps.push(transientSeries(N, mulberry32(9000 + r), { mu: 10, delta: -8, tau: TAU, sd: 0.8 }));
    }
    const w = welchTruncation(reps);
    const m = mser(welchAverage(reps));
    // eslint-disable-next-line no-console
    console.log(`[схождение] Уэлч ${w.truncateAt}, MSER ${m.truncateAt} (τ=${TAU})`);
    expect(w.verdict).toBe('warmup-found');
    expect(m.verdict).toBe('warmup-found');
    // "same order" = a ratio within 4× in either direction
    const ratio = Math.max(w.truncateAt, m.truncateAt) / Math.max(1, Math.min(w.truncateAt, m.truncateAt));
    expect(ratio).toBeLessThanOrEqual(4);
  });

  it('ОТРИЦАТЕЛЬНЫЙ КОНТРОЛЬ — на ряду без разгона Уэлч не режет', () => {
    const reps: number[][] = [];
    for (let r = 0; r < 10; r++) {
      const nrm = normalGen(mulberry32(9500 + r));
      const xs: number[] = [];
      for (let t = 0; t < 1200; t++) xs.push(10 + 0.8 * nrm());
      reps.push(xs);
    }
    const w = welchTruncation(reps);
    // eslint-disable-next-line no-console
    console.log(`[Уэлч контроль] усечение ${w.truncateAt} из 1200, пересечений ${w.crossings}`);
    expect(w.truncateAt).toBeLessThanOrEqual(0.05 * 1200);
    expect(w.crossings).toBeGreaterThanOrEqual(WELCH_MIN_CROSSINGS);
  });

  it('на монотонной рампе — «плато нет», а не «разгон кончился в начале»', () => {
    const reps: number[][] = [];
    for (let r = 0; r < 10; r++) {
      const nrm = normalGen(mulberry32(9700 + r));
      const xs: number[] = [];
      for (let t = 0; t < 1200; t++) xs.push(0.01 * t + 0.4 * nrm());
      reps.push(xs);
    }
    const w = welchTruncation(reps);
    expect(w.verdict).toBe('not-reached');
    expect(w.crossings).toBeLessThan(WELCH_MIN_CROSSINGS);
    expect(w.text).toContain('ГОРИЗОНТ');
  });

  it('порог WELCH_MIN_CROSSINGS откалиброван замером: рампа ~1 пересечение, шум — десятки', () => {
    const nrmR = normalGen(mulberry32(31));
    const ramp: number[] = [];
    for (let t = 0; t < 1200; t++) ramp.push(0.01 * t + 0.4 * nrmR());
    const nrmF = normalGen(mulberry32(32));
    const flat: number[] = [];
    for (let t = 0; t < 1200; t++) flat.push(10 + 0.4 * nrmF());
    const cRamp = welchTruncation([ramp]).crossings;
    const cFlat = welchTruncation([flat]).crossings;
    // eslint-disable-next-line no-console
    console.log(`[порог пересечений] рампа ${cRamp}, шум ${cFlat}, порог ${WELCH_MIN_CROSSINGS}`);
    expect(cRamp).toBeLessThan(WELCH_MIN_CROSSINGS);
    expect(cFlat).toBeGreaterThanOrEqual(5 * WELCH_MIN_CROSSINGS);
  });

  it('короткий ряд — ОТКАЗ, а не выдуманное усечение', () => {
    const w = welchTruncation([[1, 2, 3, 4, 5, 6]], { window: 3 });
    expect(w.verdict).toBe('too-short');
    expect(w.truncateAt).toBe(0);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   3. Batch means — against the EXACT AR(1) variance
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Батч-средние: честный интервал на одном длинном прогоне', () => {
  it('ЯКОРЬ №2 — генератор AR(1) сходится с ТОЧНОЙ формулой дисперсии среднего', () => {
    const N = 500;
    const PHI = 0.8;
    const SD = 1;
    const REPS = 4000;
    const means: number[] = [];
    for (let r = 0; r < REPS; r++) means.push(meanOf(ar1Series(N, PHI, SD, mulberry32(11000 + r))));
    const empVar = meanOf(means.map((m) => m * m)) - Math.pow(meanOf(means), 2);
    const exact = ar1ExactVarMean(N, PHI, SD);
    // eslint-disable-next-line no-console
    console.log(`[AR(1) якорь] эмпирическая Var(X̄)=${empVar.toFixed(5)}, точная формула ${exact.toFixed(5)}`);
    expect(empVar / exact).toBeGreaterThan(0.88);
    expect(empVar / exact).toBeLessThan(1.12);
  });

  it('ЯКОРЬ №2б — покрытие: наивный s/√n ВРЁТ, батч-средние — нет', () => {
    const N = 2000;
    const PHI = 0.8;
    const SD = 1;
    const REPS = 400;
    let covBatch = 0;
    let covNaive = 0;
    let inflSum = 0;
    for (let r = 0; r < REPS; r++) {
      const xs = ar1Series(N, PHI, SD, mulberry32(12000 + r));
      const b = batchMeans(xs);
      inflSum += b.inflation;
      if (b.ci.lo <= 0 && 0 <= b.ci.hi) covBatch++;
      if (b.mean - b.naiveHalfWidth <= 0 && 0 <= b.mean + b.naiveHalfWidth) covNaive++;
    }
    const pB = covBatch / REPS;
    const pN = covNaive / REPS;
    // eslint-disable-next-line no-console
    console.log(
      `[покрытие φ=${PHI}] батч-средние ${(pB * 100).toFixed(1)} %, наивный s/√n ${(pN * 100).toFixed(1)} % ` +
        `при номинале 95 %; средняя расширяющая поправка ×${(inflSum / REPS).toFixed(2)}`,
    );
    // the truth (mean = 0) is given BY CONSTRUCTION, not estimated — this is what makes the lock external
    expect(pN).toBeLessThan(0.75);          // the naive interval is certainly not 95 %
    expect(pB).toBeGreaterThan(0.85);       // batch means are close to nominal
    expect(pB - pN).toBeGreaterThan(0.15);  // the difference is beyond the noise of 400 repetitions
    expect(inflSum / REPS).toBeGreaterThan(1.5);
  });

  it('на НЕЗАВИСИМЫХ наблюдениях поправка исчезает — метод не «всегда расширяет»', () => {
    const nrm = normalGen(mulberry32(13));
    const xs: number[] = [];
    for (let t = 0; t < 2000; t++) xs.push(nrm());
    const b = batchMeans(xs);
    // eslint-disable-next-line no-console
    console.log(`[контроль iid] поправка ×${b.inflation.toFixed(2)}, r₁ батчей ${b.lag1.toFixed(3)}`);
    expect(b.inflation).toBeGreaterThan(0.6);
    expect(b.inflation).toBeLessThan(1.6);
    expect(b.independent).toBe(true);
  });

  it('говорит вслух, когда батчи ЕЩЁ скоррелированы — на 50 сидах, а не на одном', () => {
    // φ=0.98 → correlation time ≈99 observations; with 20 batches of 15 observations
    // a batch is 6.6 times SHORTER than the process memory
    let caught = 0;
    let caughtByBatchR1 = 0;
    for (let s = 0; s < 50; s++) {
      const b = batchMeans(ar1Series(300, 0.98, 1, mulberry32(14000 + s)));
      if (!b.independent) caught++;
      if (Math.abs(b.lag1) > 2 / Math.sqrt(20)) caughtByBatchR1++;
    }
    // eslint-disable-next-line no-console
    console.log(
      `[детектор корреляции] поймал в ${caught}/50 сидов; ОДНА ЛИШЬ проверка по r₁ батч-средних ` +
        `поймала бы ${caughtByBatchR1}/50 — вот зачем вторая проверка по сырому ряду`,
    );
    expect(caught).toBe(50);
    // the r₁ check over batch means also fires often on THIS scene, but not
    // always — it is random, while the batch-length check is deterministic
    expect(caughtByBatchR1).toBeLessThan(50);
    const one = batchMeans(ar1Series(300, 0.98, 1, mulberry32(14000)));
    expect(one.warning).toBeDefined();
    expect(one.warning!).toContain('ЗАНИЖЕН');
  });

  it('ЦИКЛ в ряду: r₁ сырого мал, а батчи ЧЕРЕДУЮТСЯ — ловит вторая проверка, и сторона ошибки другая', () => {
    /*
     * A scene the correlation-time check does NOT SEE at all: strong noise hides
     * the cycle in the raw r₁, while batch averaging removes the noise and exposes
     * the cycle. Period 200 = exactly two batches of 100 → the batch means alternate ±.
     * This is normal in the domain: shifts, a daily profile, a weekly cycle.
     */
    const n = 2000;
    let caughtByLength = 0;
    let caught = 0;
    let sample: ReturnType<typeof batchMeans> | null = null;
    for (let s = 0; s < 30; s++) {
      const nrm = normalGen(mulberry32(16000 + s));
      const xs: number[] = [];
      for (let t = 0; t < n; t++) xs.push(Math.sin((2 * Math.PI * t) / 200) + 3 * nrm());
      const b = batchMeans(xs, { batches: 20 });
      if (!b.independent) caught++;
      if (b.batchesPerCorrTime < 10) caughtByLength++;
      if (sample === null) sample = b;
    }
    // eslint-disable-next-line no-console
    console.log(
      `[цикл] поймано ${caught}/30; ОДНА ЛИШЬ проверка по длине батча поймала бы ${caughtByLength}/30 ` +
        `(r₁ сырого ${sample!.lag1Raw.toFixed(3)} → «памяти нет», r₁ батчей ${sample!.lag1.toFixed(2)})`,
    );
    expect(caught).toBe(30);
    // this hole is exactly why the r₁ conjunct over batch means sits next to the length check
    expect(caughtByLength).toBe(0);
    expect(sample!.lag1).toBeLessThan(-2 / Math.sqrt(20));
    // and the SIDE of the error is named correctly: here the interval is TOO WIDE, not too narrow
    expect(sample!.warning!).toContain('ЗАВЫШЕН');
    expect(sample!.warning!).toContain('ЦИКЛ');
    expect(sample!.warning!).not.toContain('ЗАНИЖЕН');
  });

  it('КАЛИБРОВКА порога BATCH_CORR_TIME_FACTOR: гард краснеет ровно там, где покрытие проваливается', () => {
    // two scenes of one family, differing ONLY in the batch / correlation-time ratio
    const scenes = [
      { name: 'батч ≫ памяти', n: 2000, phi: 0.8 },   // t_corr≈9, batch 100 → 11×
      { name: 'батч ≈ памяти', n: 1000, phi: 0.97 },  // t_corr≈66, батч 50 → 0.8×
    ];
    const out: string[] = [];
    const flags: boolean[] = [];
    const covs: number[] = [];
    for (const sc of scenes) {
      let cov = 0;
      let flagged = 0;
      let weakOnly = 0;
      let ratio = 0;
      const REPS = 300;
      for (let s = 0; s < REPS; s++) {
        const b = batchMeans(ar1Series(sc.n, sc.phi, 1, mulberry32(15000 + s)));
        if (b.ci.lo <= 0 && 0 <= b.ci.hi) cov++;
        if (!b.independent) flagged++;
        if (Math.abs(b.lag1) > 2 / Math.sqrt(b.batches)) weakOnly++;
        ratio += b.batchesPerCorrTime;
      }
      covs.push(cov / REPS);
      flags.push(flagged / REPS > 0.5);
      out.push(
        `${sc.name}: батч/t_corr ${(ratio / REPS).toFixed(1)}×, покрытие ${((cov / REPS) * 100).toFixed(1)} %, ` +
          `гард краснеет в ${((flagged / REPS) * 100).toFixed(0)} % сидов ` +
          `(одна лишь проверка по r₁ батчей — в ${((weakOnly / REPS) * 100).toFixed(0)} %)`,
      );
    }
    // eslint-disable-next-line no-console
    console.log(`[калибровка ${BATCH_CORR_TIME_FACTOR}×] ${out.join(' | ')}`);
    // the honest scene: coverage at nominal AND the guard is silent
    expect(covs[0]!).toBeGreaterThan(0.9);
    expect(flags[0]!).toBe(false);
    // the breaking scene: coverage has collapsed AND the guard fires
    expect(covs[1]!).toBeLessThan(0.9);
    expect(flags[1]!).toBe(true);
  });

  it('короткий ряд — ОТКАЗ с числом, а не интервал из воздуха', () => {
    const xs = ar1Series(20 * (BATCH_MEANS_MIN_SIZE - 1), 0.5, 1, mulberry32(15));
    const b = batchMeans(xs);
    expect(b.batches).toBe(0);
    expect(Number.isNaN(b.halfWidth)).toBe(true);
    expect(b.warning).toBeDefined();
    expect(b.text).toContain(String(BATCH_MEANS_MIN_SIZE));
  });

  it('полуширина = t·s_batch/√k — сверено с ручным счётом по тем же батчам', () => {
    const xs: number[] = [];
    for (let i = 0; i < 400; i++) xs.push(i % 7); // a deterministic series
    const b = batchMeans(xs, { batches: 20 });
    // recomputed by hand WITHOUT calling the function
    const size = 20;
    const Z: number[] = [];
    for (let i = 0; i < 20; i++) {
      let s = 0;
      for (let j = 0; j < size; j++) s += xs[i * size + j]!;
      Z.push(s / size);
    }
    const m = Z.reduce((a, c) => a + c, 0) / 20;
    const v = Z.reduce((a, c) => a + (c - m) * (c - m), 0) / 19;
    const half = 2.0930 * Math.sqrt(v / 20); // t_{0.975,19} from Student's t table
    expect(b.mean).toBeCloseTo(m, 12);
    expect(b.halfWidth).toBeCloseTo(half, 6);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   4. Sequential stopping
   ═══════════════════════════════════════════════════════════════════════════ */

describe('Последовательная остановка', () => {
  it('ОСТАНАВЛИВАЕТСЯ по достигнутой полуширине и не зовёт next дальше', () => {
    const nrm = normalGen(mulberry32(21));
    let calls = 0;
    const r = sequentialMean(
      () => {
        calls++;
        return 10 + nrm();
      },
      { targetHalfWidth: 0.5, maxR: SEQ_MAX_R },
    );
    expect(r.achieved).toBe(true);
    expect(r.halfWidth).toBeLessThanOrEqual(0.5);
    expect(calls).toBe(r.R);
    expect(r.R).toBeLessThan(SEQ_MAX_R);
    expect(r.refusal).toBeUndefined();
  });

  it('ЯКОРЬ №3 — точка остановки согласуется с классической ⌈(z·σ/E)²⌉', () => {
    // σ=1, E=0.5 → n = (1.96/0.5)² = 15.4. The sequential procedure on average stops
    // SLIGHTLY EARLIER: it stops at a moment when the sample s happens to be small.
    // A known property, not a defect — we check the ORDER of magnitude.
    const Rs: number[] = [];
    for (let s = 0; s < 200; s++) {
      const nrm = normalGen(mulberry32(22000 + s));
      Rs.push(sequentialMean(() => 10 + nrm(), { targetHalfWidth: 0.5 }).R);
    }
    const med = median(Rs);
    const formula = Math.ceil(Math.pow(1.959964 / 0.5, 2));
    // eslint-disable-next-line no-console
    console.log(`[остановка] медиана R=${med}, формула ⌈(z·σ/E)²⌉=${formula}`);
    expect(med).toBeGreaterThanOrEqual(formula * 0.5);
    expect(med).toBeLessThanOrEqual(formula * 2);
  });

  it('ЧЕСТНЫЙ ОТКАЗ: недостижимая точность → achieved=false и число нужных репликаций', () => {
    const nrm = normalGen(mulberry32(23));
    const r = sequentialMean(() => 100 + 10 * nrm(), { targetHalfWidth: 0.1, maxR: 200 });
    // eslint-disable-next-line no-console
    console.log(
      `[отказ] R=${r.R}, полуширина ±${r.halfWidth.toFixed(3)} при цели ±0.1, нужно ≈${r.projectedR}`,
    );
    expect(r.achieved).toBe(false);
    expect(r.R).toBe(200);
    expect(r.refusal).toBeDefined();
    expect(r.refusal!).toContain('НЕ ДОСТИГНУТА');
    expect(r.refusal!).toContain('200');
    // an EXTERNAL check of the required R: (1.96·10/0.1)² = 38416
    expect(r.projectedR).not.toBeNull();
    expect(r.projectedR!).toBeGreaterThan(30_000);
    expect(r.projectedR!).toBeLessThan(50_000);
    // the mean is shown but marked as unfit for a decision
    expect(Number.isFinite(r.mean)).toBe(true);
    expect(r.text).toContain('нельзя');
  });

  it('отказ НЕ срабатывает там, где точность реально достижима — контроль на той же метрике', () => {
    const nrm = normalGen(mulberry32(24));
    const r = sequentialMean(() => 100 + 10 * nrm(), { targetHalfWidth: 3, maxR: 200 });
    expect(r.achieved).toBe(true);
    expect(r.refusal).toBeUndefined();
    expect(r.R).toBeLessThan(200);
  });

  it('относительная цель: полуширина в процентах от среднего', () => {
    const nrm = normalGen(mulberry32(25));
    const r = sequentialMean(() => 50 + 5 * nrm(), { targetRelative: 0.02, maxR: 500 });
    expect(r.achieved).toBe(true);
    expect(r.relative).toBeLessThanOrEqual(0.02);
  });

  it('относительная цель при среднем ≈0 — ОТКАЗ с объяснением, а не вечный цикл', () => {
    const r = sequentialMean(() => 0, { targetRelative: 0.01, maxR: 500 });
    expect(r.achieved).toBe(false);
    expect(r.refusal!).toContain('абсолютную');
    expect(r.R).toBeLessThan(500);
  });

  it('история показывает, ПАДАЕТ ли полуширина', () => {
    const nrm = normalGen(mulberry32(26));
    const r = sequentialMean(() => 100 + 10 * nrm(), { targetHalfWidth: 0.1, maxR: 60 });
    expect(r.history.length).toBeGreaterThan(10);
    const first = r.history[0]!.halfWidth;
    const last = r.history[r.history.length - 1]!.halfWidth;
    expect(last).toBeLessThan(first);
    expect(r.history[r.history.length - 1]!.R).toBe(r.R);
  });

  it('обе цели сразу или ни одной — ошибка, а не молчаливый дефолт', () => {
    expect(() => sequentialMean(() => 1, {})).toThrow(/РОВНО одну/);
    expect(() => sequentialMean(() => 1, { targetHalfWidth: 1, targetRelative: 0.1 })).toThrow(/РОВНО одну/);
    expect(() => sequentialMean(() => 1, { targetHalfWidth: 0 })).toThrow(/> 0/);
    expect(() => sequentialMean(() => 1, { targetHalfWidth: NaN })).toThrow(/> 0/);
  });

  it('ЗАМЕР честности: покрытие последовательного интервала НИЖЕ номинала — и это сказано в доках', () => {
    let cov = 0;
    const REPS = 400;
    for (let s = 0; s < REPS; s++) {
      const nrm = normalGen(mulberry32(27000 + s));
      const r = sequentialMean(() => nrm(), { targetHalfWidth: 0.5 });
      if (r.ci.lo <= 0 && 0 <= r.ci.hi) cov++;
    }
    const p = cov / REPS;
    // eslint-disable-next-line no-console
    console.log(`[покрытие последовательного] ${(p * 100).toFixed(1)} % при номинале 95 %`);
    // the figure is pinned by the lock: if it ever exceeds 95 %, the procedure has
    // changed and the documented claim ("coverage is below nominal") is stale
    expect(p).toBeLessThan(0.95);
    expect(p).toBeGreaterThan(0.6);
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   5. Warm-up advice — IN WORDS
   ═══════════════════════════════════════════════════════════════════════════ */

describe('warmupAdvice: вердикт словами', () => {
  it('не хватает — говорит ВО СКОЛЬКО РАЗ', () => {
    const a = warmupAdvice(6500, 1000, 'warmup-found');
    expect(a.enough).toBe(false);
    expect(a.ratio).toBeCloseTo(6.5, 10);
    expect(a.text).toContain('6.5');
    expect(a.text).toContain('НЕ ХВАТАЕТ');
    expect(a.text).toContain('СМЕЩЕНИЕ');
  });

  it('хватает — говорит про запас, а не молчит', () => {
    const a = warmupAdvice(200, 1000, 'warmup-found');
    expect(a.enough).toBe(true);
    expect(a.text).toContain('хватает');
    expect(a.text).toContain('5.0');
  });

  it('не вышла на режим — прогрев тут ни при чём, увеличивать ГОРИЗОНТ', () => {
    const a = warmupAdvice(4000, 8000, 'not-reached');
    expect(a.enough).toBe(false); // formally 8000 ≥ 4000, but the verdict overrides it
    expect(a.text).toContain('ГОРИЗОНТ');
    expect(a.text).toContain('НЕ ВЫШЛА');
  });

  it('мало данных — честное «оценить не удалось»', () => {
    const a = warmupAdvice(0, 1000, 'too-short');
    expect(a.text).toContain('не удалось');
  });

  it('нулевой прогрев при ненулевой рекомендации — ratio бесконечен, текст не ломается', () => {
    const a = warmupAdvice(500, 0, 'warmup-found');
    expect(a.ratio).toBe(Infinity);
    expect(a.text).toContain('∞');
  });
});
