/**
 * RUN LENGTH AND REACHING STEADY STATE.
 *
 * ── The gap ──────────────────────────────────────────────────────────────────
 *
 * `warmup` and `R` are entered by a person. Left alone, the model is silent on
 * two things that decide whether the printed number means anything at all:
 *
 *  1. Did the system REACH steady state within the window. While the transient
 *     lasts, the window mean is a mean over the WARM-UP, not over the steady
 *     state. It is biased SYSTEMATICALLY (downwards for a queue starting empty),
 *     and no number of replications cures that bias: replications suppress
 *     NOISE, not BIAS.
 *  2. Was the precision ENOUGH. The half-width of the confidence interval may be
 *     larger than the very effect the person is about to discuss.
 *
 * Both answers are given here in WORDS and as a NUMBER, and when the precision
 * is unreachable — as a REFUSAL.
 *
 * ── What is here ─────────────────────────────────────────────────────────────
 *
 *  · `mser` — MSER-5 (White 1997; White, Cobb & Spratt 2000): the truncation
 *    point that minimises the estimated variance of the mean. The method has NO
 *    tunable threshold — it is an argmin, so it cannot be "tuned to the desired answer".
 *  · `welchTruncation` — Welch's procedure (Welch 1983): ensemble mean over
 *    replications → moving window → level-CROSSING rule (Fishman 1973).
 *    A second, structurally DIFFERENT route to the same number — they must agree.
 *  · `batchMeans` — batch means for ONE long run: an honest interval where
 *    observations are autocorrelated and the naive s/√n formula lies.
 *  · `sequentialMean` — sequential stopping: run replications until the
 *    half-width drops below the requested precision, and REFUSE HONESTLY if
 *    `maxR` was not enough.
 *
 * ── What these locks are NOT ─────────────────────────────────────────────────
 *
 * No function here is compared with a number computed FROM ITSELF. External
 * anchors the tests stand on (`runlength.test.ts`, `run-length.test.ts`):
 *
 *  · a series CONSTRUCTED with a known steady-state entry point
 *    (x_t = μ∞ + Δ·e^(−t/τ) + noise): the right answer is known BEFORE the method runs;
 *  · the M/M/1 closed form (`queues.mm1`): the estimate AFTER truncation must
 *    converge to the analytic steady state, and BEFORE it must be biased
 *    SYSTEMATICALLY in the direction physics predicts (empty start → underestimate);
 *  · the M/M/1 relaxation time τ = 1/(√μ − √λ)² (Morse 1955; Abate & Whitt 1988) —
 *    a published formula used NOWHERE in this file, hence usable as an
 *    independent scale of "how long a warm-up should last at all";
 *  · the exact variance of an AR(1) mean (a closed sum) — the COVERAGE of the
 *    batch-means interval and the NON-coverage of the naive one are measured against it.
 *
 * ── The denominator, stated explicitly ───────────────────────────────────────
 *
 * Steady-state diagnostics use the TIME AVERAGE of the observable (queue length,
 * number in system), NOT completed jobs. This is essential: a metric "over those
 * who got served" can be gamed — a configuration that loses jobs looks faster by
 * it. The time average also counts those still waiting.
 */
import { mean as meanOf, sampleSd, tCritical95, type Interval } from './stats.js';
import { lag1Autocorrelation } from './inference.js';
import { simReplications } from './markov.js';

/* ═══════════════════════ 0. shared verdict vocabulary ═══════════════════════ */

/**
 * Steady-state verdict. The string is machine-readable, `text` is for humans.
 *
 * `'not-reached'` does NOT mean "use a larger warmup": it means "there is no
 * plateau in the observed window at all", and it is the HORIZON that must grow,
 * not the truncated share.
 */
export type SteadyVerdict =
  /** no transient detected: nothing to cut */
  | 'steady-from-start'
  /** a warm-up was found and it ended within the window */
  | 'warmup-found'
  /** no plateau in the window — the window is shorter than the transient */
  | 'not-reached'
  /** too few observations for the method to mean anything */
  | 'too-short';

/* ═══════════════════════ 1. MSER-5 ═══════════════════════ */

/** MSER-5 batch size. Five comes from the original paper (White, Cobb & Spratt 2000). */
export const MSER_BATCH = 5;

/**
 * Minimum number of BATCHES below which MSER is not run.
 *
 * The threshold is stated as a number and calibrated by measurement
 * (`runlength.test.ts`, the "short series" scene): with 8 batches of pure white
 * noise the argmin lands in a random place in 40+ % of runs over 200 seeds — the
 * method answers with noise. At 10 and above the share of "found a warm-up
 * where there is none" drops to a few percent.
 */
export const MSER_MIN_BATCHES = 10;

/**
 * Maximum share of the series MSER is allowed to cut.
 *
 * One half is the standard search constraint. Without it the method has a
 * degenerate minimum: at d = m−1 ONE batch remains, the sum of squares is zero,
 * and the argmin always lands at the end of the series, cutting everything.
 */
export const MSER_MAX_DISCARD = 0.5;

export interface MserResult {
  /** batch size (5 = MSER-5) */
  batchSize: number;
  /** number of batches obtained from the series (the tail of an incomplete batch is dropped) */
  batches: number;
  /** number of OBSERVATIONS to cut from the start */
  truncateAt: number;
  /** number of batches to cut from the start */
  truncatedBatches: number;
  /** value of the MSER statistic at the minimum */
  statistic: number;
  /** the statistic at d=0 — "was it worth cutting at all" */
  statisticAtZero: number;
  /** mean AFTER truncation (this is the steady-state estimate) */
  meanAfter: number;
  /** mean of the TRUNCATED part; NaN if nothing was cut */
  meanBefore: number;
  /** share of the series that went to warm-up */
  discardedFraction: number;
  /**
   * The argmin hit the `MSER_MAX_DISCARD` cap — there is no plateau in the window.
   * This is NOT "cut half and carry on": it is "the window is shorter than the transient".
   */
  atCap: boolean;
  verdict: SteadyVerdict;
  text: string;
}

/**
 * MSER-d: the truncation point that minimises the estimated variance of the mean.
 *
 * From the batch means Z_1..Z_m, for each number of discarded batches d compute
 *
 *     MSER(d) = 1/(m−d)² · Σ_{i=d+1..m} (Z_i − Z̄(d))²,
 *
 * which up to the factor (m−d−1)/(m−d) is an estimate of Var(Z̄) — i.e. the
 * SQUARE of the interval half-width up to a constant. The minimum is the
 * bias-variance trade-off: cut too little — you drag the warm-up along, cut too
 * much — too little data is left.
 *
 * The method has no tunable threshold at all, which is its main virtue here:
 * there is nothing to tweak "towards the desired conclusion".
 */
export function mser(xs: readonly number[], opts: { batchSize?: number } = {}): MserResult {
  const b = Math.max(1, Math.floor(opts.batchSize ?? MSER_BATCH));
  const n = xs.length;
  const m = Math.floor(n / b);
  const empty = (verdict: SteadyVerdict, text: string): MserResult => ({
    batchSize: b,
    batches: m,
    truncateAt: 0,
    truncatedBatches: 0,
    statistic: NaN,
    statisticAtZero: NaN,
    meanAfter: n > 0 ? meanOf(xs) : NaN,
    meanBefore: NaN,
    discardedFraction: 0,
    atCap: false,
    verdict,
    text,
  });
  if (m < MSER_MIN_BATCHES) {
    return empty(
      'too-short',
      `MSER-${b}: из ${n} наблюдений вышло ${m} батчей при минимуме ${MSER_MIN_BATCHES} — ` +
        'на таком ряду метод отвечает шумом, а не диагнозом. Нужен более длинный горизонт ' +
        'или более мелкий бакет телеметрии.',
    );
  }

  // batch means
  const Z: number[] = [];
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (let j = 0; j < b; j++) s += xs[i * b + j]!;
    Z.push(s / b);
  }

  // suffix sums: sum and sum of squares of the tail Z[d..m-1]
  const suf = new Float64Array(m + 1);
  const suf2 = new Float64Array(m + 1);
  for (let d = m - 1; d >= 0; d--) {
    suf[d] = suf[d + 1]! + Z[d]!;
    suf2[d] = suf2[d + 1]! + Z[d]! * Z[d]!;
  }

  const dMax = Math.floor(m * MSER_MAX_DISCARD);
  const statAt = (d: number): number => {
    const k = m - d;
    if (k < 2) return Number.POSITIVE_INFINITY;
    const s = suf[d]!;
    const ss = suf2[d]! - (s * s) / k; // Σ(Z−Z̄)²
    return Math.max(0, ss) / (k * k);
  };

  let dStar = 0;
  let best = statAt(0);
  for (let d = 1; d <= dMax; d++) {
    const v = statAt(d);
    // strict "<" — on a tie the SMALLER truncation wins (we discard less)
    if (v < best) {
      best = v;
      dStar = d;
    }
  }

  const truncateAt = dStar * b;
  const after = xs.slice(truncateAt, m * b);
  const before = xs.slice(0, truncateAt);
  const atCap = dStar === dMax && dMax > 0;
  const meanAfter = meanOf(after);
  const meanBefore = before.length > 0 ? meanOf(before) : NaN;
  const discardedFraction = n > 0 ? truncateAt / n : 0;

  let verdict: SteadyVerdict;
  let text: string;
  if (atCap) {
    verdict = 'not-reached';
    text =
      `MSER-${b}: минимум упёрся в потолок усечения (${Math.round(MSER_MAX_DISCARD * 100)} % ряда). ` +
      'Значит плато в окне НЕТ: система не вышла на режим за наблюдённое время. ' +
      'Резать сильнее бессмысленно — увеличивать надо ГОРИЗОНТ, а не прогрев.';
  } else if (dStar === 0) {
    verdict = 'steady-from-start';
    text =
      `MSER-${b}: усечение не улучшает оценку (оптимум d=0). Переходного процесса в ряду не видно — ` +
      'прогрев можно не тратить.';
  } else {
    verdict = 'warmup-found';
    const dir = meanAfter > meanBefore ? 'ниже' : 'выше';
    text =
      `MSER-${b}: разгон занимает первые ${truncateAt} наблюдений (${(discardedFraction * 100).toFixed(1)} % ряда, ` +
      `${dStar} батчей из ${m}). На отрезанном куске среднее ${meanBefore.toFixed(3)} — ` +
      `${dir} режимного ${meanAfter.toFixed(3)}; это СМЕЩЕНИЕ, репликациями оно не лечится.`;
  }

  return {
    batchSize: b,
    batches: m,
    truncateAt,
    truncatedBatches: dStar,
    statistic: best,
    statisticAtZero: statAt(0),
    meanAfter,
    meanBefore,
    discardedFraction,
    atCap,
    verdict,
    text,
  };
}

/* ═══════════════════════ 2. Welch's procedure ═══════════════════════ */

/**
 * Ensemble mean over replications: ȳ_i = (1/R)·Σ_r Y_{r,i}.
 *
 * Series of DIFFERENT length are trimmed to the shortest — otherwise the tail
 * would be averaged over fewer replications than the start, and "convergence"
 * at the end would be an artefact of a shrinking denominator.
 */
export function welchAverage(reps: readonly (readonly number[])[]): number[] {
  const R = reps.length;
  if (R === 0) return [];
  let m = Infinity;
  for (const r of reps) m = Math.min(m, r.length);
  if (!Number.isFinite(m) || m <= 0) return [];
  const out: number[] = [];
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (const r of reps) s += r[i]!;
    out.push(s / R);
  }
  return out;
}

/**
 * Welch's moving average with window w: a symmetric window of 2w+1; at the left
 * edge the window SHRINKS (2i+1), and the last w points are NOT defined and not
 * returned — exactly as in the original. Returning a "smoothed tail" from a
 * truncated window would create a false droop of the curve at the right edge
 * and shift the crossing point.
 */
export function movingAverage(xs: readonly number[], w: number): number[] {
  const n = xs.length;
  const win = Math.max(0, Math.floor(w));
  if (n === 0) return [];
  if (win === 0) return [...xs];
  const out: number[] = [];
  const last = n - win; // indices 0..last-1
  for (let i = 0; i < last; i++) {
    const half = Math.min(win, i);
    let s = 0;
    for (let k = -half; k <= half; k++) s += xs[i + k]!;
    out.push(s / (2 * half + 1));
  }
  return out;
}

/**
 * Minimum number of level crossings for the curve to be called a PLATEAU.
 *
 * One crossing is just "arrived"; a monotone warm-up cut off by the horizon
 * also gives one. A plateau differs in that the curve CROSSES the level BACK
 * AND FORTH. The threshold is calibrated by measurement (`runlength.test.ts`):
 * on a pure linear ramp without a plateau the mean number of crossings is 1.0,
 * on white noise — dozens.
 */
export const WELCH_MIN_CROSSINGS = 2;

/**
 * Half-width of the NOISE BAND around the steady-state level, in SDs of the plateau itself.
 *
 * Why NOT "the first level crossing" (Fishman's rule taken literally). A
 * measurement on the engine ruled it out: on a 4-station tandem at ρ=0.5, where
 * there is practically no transient (E[L(t)] measured at R=200: the very first
 * bucket is within −2 % of the Jackson L), the first-crossing rule reported
 * "warm-up 100…2950" on five seeds out of five. The cause is mechanical: the
 * smoothed curve starts randomly above or below the level, and one EXCURSION
 * passes before the first crossing, whose length equals not the warm-up but the
 * smoothing window. The method measures its own window and calls it warm-up.
 *
 * The BAND-ENTRY rule has no such error: on a plateau the zeroth point is
 * already within ±2 SD with probability ~95 %, and the answer is honestly zero.
 * With a real warm-up the answer gets the right operational meaning: "the
 * moment from which the warm-up is INDISTINGUISHABLE FROM NOISE" — exactly the
 * point after which further cutting is pointless.
 *
 * Two SDs, not one: at ±1 SD the share of false "found a warm-up" on a pure
 * plateau is ~32 % by construction of the normal distribution. Both thresholds
 * are measured in `runlength.test.ts`, the "band calibration" scene.
 */
export const WELCH_BAND_SD = 2;

export interface WelchTruncationResult {
  /** smoothing half-window */
  window: number;
  /** length of the original ensemble series */
  points: number;
  /** smoothed curve (length points − window) */
  smoothed: number[];
  /** steady-state level: mean of the SECOND half of the smoothed curve */
  level: number;
  /** plateau SD (second half of the smoothed curve) — the noise band is built from it */
  plateauSd: number;
  /** half-width of the noise band: `WELCH_BAND_SD`·plateauSd */
  band: number;
  /** how many times the smoothed curve crossed the level (a sign of a PLATEAU, not a slope) */
  crossings: number;
  /** number of OBSERVATIONS to cut: the first ENTRY of the curve into the noise band */
  truncateAt: number;
  /** mean of the ensemble series after truncation */
  meanAfter: number;
  verdict: SteadyVerdict;
  text: string;
}

/**
 * Welch's procedure: ensemble mean over replications → moving window →
 * first ENTRY of the smoothed curve into the noise band around the steady-state level.
 *
 * Note: classical Welch is a GRAPHICAL procedure: a person looks at the curve
 * and points at where it "settled". We automate it as "the curve entered
 * ±`WELCH_BAND_SD` SD of its steady-state level" — see the detailed discussion
 * at `WELCH_BAND_SD`, which also explains why NOT the first crossing.
 *
 * This is a structurally DIFFERENT algorithm from MSER (which minimises the
 * estimated variance of the mean and knows nothing about a level) — which is
 * why the two answers can cross-check each other.
 *
 * The level and SD are taken over the SECOND half of the smoothed curve. If the
 * system has not reached steady state, the second half is a slope too, the
 * level is underestimated, the band entry would be found early and the verdict
 * would be falsely optimistic. Hence a second, separate check: the plateau must
 * CROSS its level back and forth at least `WELCH_MIN_CROSSINGS` times.
 */
export function welchTruncation(
  reps: readonly (readonly number[])[],
  opts: { window?: number } = {},
): WelchTruncationResult {
  const avg = welchAverage(reps);
  const n = avg.length;
  // default window: 1/20 of the series. Welch advises w ≤ m/4; we take noticeably
  // less because the ensemble has already reduced the noise by √R, and extra
  // smoothing blurs exactly the boundary we are looking for
  const w = Math.max(1, Math.floor(opts.window ?? Math.max(1, Math.floor(n / 20))));
  const empty = (verdict: SteadyVerdict, text: string): WelchTruncationResult => ({
    window: w,
    points: n,
    smoothed: [],
    level: NaN,
    plateauSd: NaN,
    band: NaN,
    crossings: 0,
    truncateAt: 0,
    meanAfter: n > 0 ? meanOf(avg) : NaN,
    verdict,
    text,
  });
  if (n < 4 * w + 4) {
    return empty(
      'too-short',
      `Уэлч: ряд из ${n} точек при полуокне ${w} — сглаживать нечего (нужно ≥ ${4 * w + 4}). ` +
        'Увеличь горизонт или уменьши бакет.',
    );
  }

  const smoothed = movingAverage(avg, w);
  const half = Math.floor(smoothed.length / 2);
  const plateau = smoothed.slice(half);
  const level = meanOf(plateau);
  const plateauSd = sampleSd(plateau);
  // degenerate case (a deterministic series): the band is zero, but a floating-point
  // comparison with zero gives false negatives — use a machine epsilon
  const band = Math.max(WELCH_BAND_SD * (Number.isFinite(plateauSd) ? plateauSd : 0), 1e-12);

  // level crossings — a separate check "this is a plateau, not a slope"
  let crossings = 0;
  let prev = Math.sign(smoothed[0]! - level);
  for (let i = 1; i < smoothed.length; i++) {
    const s = Math.sign(smoothed[i]! - level);
    if (s !== 0 && prev !== 0 && s !== prev) crossings++;
    if (s !== 0) prev = s;
  }

  const head = { window: w, points: n, smoothed, level, plateauSd, band, crossings };

  if (crossings < WELCH_MIN_CROSSINGS) {
    return {
      ...head,
      truncateAt: 0,
      meanAfter: meanOf(avg),
      verdict: 'not-reached',
      text:
        `Уэлч: сглаженная кривая пересекла свой уровень ${crossings} раз при минимуме ` +
        `${WELCH_MIN_CROSSINGS}. Это не плато, а склон: система не вышла на режим за окно. ` +
        'Увеличивать надо ГОРИЗОНТ.',
    };
  }

  // first ENTRY into the noise band around the level
  let enter = -1;
  for (let i = 0; i < smoothed.length; i++) {
    if (Math.abs(smoothed[i]! - level) <= band) {
      enter = i;
      break;
    }
  }
  if (enter < 0) {
    return {
      ...head,
      truncateAt: 0,
      meanAfter: meanOf(avg),
      verdict: 'not-reached',
      text:
        `Уэлч: кривая ни разу не вошла в полосу ±${band.toFixed(3)} вокруг уровня ` +
        `${level.toFixed(3)} — режима в окне нет. Увеличивать надо ГОРИЗОНТ.`,
    };
  }

  const truncateAt = enter;
  const meanAfter = meanOf(avg.slice(truncateAt));
  if (truncateAt === 0) {
    return {
      ...head,
      truncateAt: 0,
      meanAfter,
      verdict: 'steady-from-start',
      text:
        `Уэлч: кривая с первой же точки внутри шумовой полосы ±${band.toFixed(3)} вокруг уровня ` +
        `${level.toFixed(3)} (${crossings} пересечений) — разгона не видно.`,
    };
  }
  return {
    ...head,
    truncateAt,
    meanAfter,
    verdict: 'warmup-found',
    text:
      `Уэлч: ансамблевая кривая (R=${reps.length}, полуокно ${w}) входит в шумовую полосу ` +
      `±${band.toFixed(3)} вокруг уровня ${level.toFixed(3)} на ${truncateAt}-й точке из ${n}. ` +
      `До этого разгон ОТЛИЧИМ от шума, после — нет; дальше ${crossings} пересечений уровня, это плато.`,
  };
}

/* ═══════════════════════ 3. batch means (ONE long run) ═══════════════════════ */

/** Default number of batches: 20–30 is the Law & Kelton recommendation, we take 20. */
export const BATCH_MEANS_DEFAULT_K = 20;

/** Minimum observations per batch: shorter — the batch means are certainly correlated. */
export const BATCH_MEANS_MIN_SIZE = 10;

/**
 * A batch must cover at least this many CORRELATION TIMES of the raw series.
 *
 * Why a second check when there is r₁ over the batch means: that check has
 * little POWER. The white-noise threshold 2/√k at k=20 is 0.45, and the estimate
 * of r₁ from twenty numbers is itself noise. The check on the RAW series stands
 * on n observations, not k, so it is more deterministic. The correlation time
 * is estimated with the AR(1) approximation: t_corr = (1+r₁)/(1−r₁).
 *
 * The factor 10 is calibrated by a COVERAGE MEASUREMENT, not picked by taste
 * (`runlength.test.ts`, the threshold calibration scene, 300 seeds per scene):
 *
 *   batch 11.2·t_corr → coverage 94.7 % (nominal 95) → guard silent (10 % of seeds)
 *   batch  0.9·t_corr → coverage 84.7 %              → guard fires (100 % of seeds)
 *
 * On the breaking scene the r₁ check over batch means alone would fire in 22 %
 * of seeds versus 100 % — this difference is why the second check was added.
 */
export const BATCH_CORR_TIME_FACTOR = 10;

export interface BatchMeansResult {
  /** number of batches */
  batches: number;
  /** observations per batch */
  batchSize: number;
  /** observations used (the tail of an incomplete batch is dropped) */
  used: number;
  mean: number;
  /** SE of the mean OVER BATCHES: s_batch/√k */
  se: number;
  /** t_{0.975,k−1}·SE */
  halfWidth: number;
  ci: Interval;
  /** lag-1 autocorrelation of the BATCH MEANS (not of the raw observations) */
  lag1: number;
  /** lag-1 autocorrelation of the RAW observations — the correlation time is estimated from it */
  lag1Raw: number;
  /** estimated correlation time of the raw series, in observations: (1+r₁)/(1−r₁) */
  corrTime: number;
  /** batchSize / corrTime — how many times the batch is longer than the process memory */
  batchesPerCorrTime: number;
  /** BOTH checks passed: |r₁| ≤ 2/√k AND batch ≥ `BATCH_CORR_TIME_FACTOR`·t_corr */
  independent: boolean;
  /** half-width by the NAIVE formula s_raw/√n (the one that lies on an autocorrelated series) */
  naiveHalfWidth: number;
  /** how many times the honest half-width is wider than the naive one */
  inflation: number;
  /** a non-empty string = the interval cannot be trusted, and here is why */
  warning?: string;
  text: string;
}

/**
 * Batch means: an honest interval for the MEAN of ONE long run.
 *
 * Why at all: there may be no replications (one long run is cheaper than R
 * short ones — the warm-up is paid for once). But neighbouring observations
 * within a run are AUTOCORRELATED, and the naive s/√n formula gives an interval
 * narrower than the real one — measured in `inference.checkAutocorrelation`: at
 * r₁=0.6 the "95 % interval" covers the truth in 68 % of cases. Batch means fix
 * this by averaging within a long batch: the correlation BETWEEN batches drops,
 * and an ordinary t-interval can be computed over them.
 *
 * We do NOT correct the interval silently: `inflation` reports BY WHAT FACTOR
 * the naive formula would have lied, and `independent`/`warning` say whether
 * this one can be trusted either.
 */
export function batchMeans(
  xs: readonly number[],
  opts: { batches?: number } = {},
): BatchMeansResult {
  const n = xs.length;
  const kWant = Math.max(2, Math.floor(opts.batches ?? BATCH_MEANS_DEFAULT_K));
  const size = Math.floor(n / kWant);
  const bad = (text: string): BatchMeansResult => ({
    batches: 0,
    batchSize: size,
    used: 0,
    mean: n > 0 ? meanOf(xs) : NaN,
    se: NaN,
    halfWidth: NaN,
    ci: { lo: NaN, hi: NaN },
    lag1: NaN,
    lag1Raw: NaN,
    corrTime: NaN,
    batchesPerCorrTime: NaN,
    independent: false,
    naiveHalfWidth: NaN,
    inflation: NaN,
    warning: text,
    text,
  });
  if (size < BATCH_MEANS_MIN_SIZE) {
    return bad(
      `Батч-средние: ${n} наблюдений на ${kWant} батчей — по ${size} штук при минимуме ` +
        `${BATCH_MEANS_MIN_SIZE}. Такие батчи заведомо скоррелированы, интервал по ним был бы ` +
        'таким же враньём, как наивный. Нужен более длинный прогон.',
    );
  }

  const k = kWant;
  const used = k * size;
  const Z: number[] = [];
  for (let i = 0; i < k; i++) {
    let s = 0;
    for (let j = 0; j < size; j++) s += xs[i * size + j]!;
    Z.push(s / size);
  }

  const m = meanOf(Z);
  const sdB = sampleSd(Z);
  const se = sdB / Math.sqrt(k);
  const t = tCritical95(k - 1);
  const halfWidth = t * se;
  const raw = xs.slice(0, used);
  const naiveHalfWidth = tCritical95(used - 1) * (sampleSd(raw) / Math.sqrt(used));
  const inflation = naiveHalfWidth > 0 ? halfWidth / naiveHalfWidth : NaN;
  const r1 = lag1Autocorrelation(Z);
  const thr = 2 / Math.sqrt(k);
  const batchOk = Math.abs(r1) <= thr;

  // the second, POWERFUL check — on the raw series (see BATCH_CORR_TIME_FACTOR)
  const r1Raw = lag1Autocorrelation(raw);
  const rClamped = Math.min(Math.max(r1Raw, 0), 0.999);
  const corrTime = (1 + rClamped) / (1 - rClamped);
  const batchesPerCorrTime = corrTime > 0 ? size / corrTime : Infinity;
  const lengthOk = batchesPerCorrTime >= BATCH_CORR_TIME_FACTOR;
  const independent = batchOk && lengthOk;

  /*
   * The SIDE of the error depends on the SIGN, and always saying "too narrow"
   * would be a lie in half the cases. Positive correlation between batches makes
   * the interval TOO NARROW (its "95 %" is not 95 %), negative makes it TOO WIDE.
   * The latter is not harmless either: an overly wide interval hides a real
   * difference and turns the conclusion into "cannot tell apart" where one can.
   */
  const parts: string[] = [];
  if (!lengthOk) {
    parts.push(
      `батч ${size} наблюдений против времени корреляции ${corrTime.toFixed(1)} (r₁ сырого ряда ` +
        `${r1Raw.toFixed(2)}) — это лишь ${batchesPerCorrTime.toFixed(1)}× при норме ` +
        `${BATCH_CORR_TIME_FACTOR}×. Интервал ЗАНИЖЕН: он у́же настоящего. Нужен прогон длиннее ` +
        `примерно в ${Math.max(2, Math.ceil(BATCH_CORR_TIME_FACTOR / Math.max(batchesPerCorrTime, 0.01)))} раз ` +
        `(батч должен стать ≥ ${Math.ceil(BATCH_CORR_TIME_FACTOR * corrTime)} наблюдений)`,
    );
  }
  if (!batchOk) {
    parts.push(
      r1 > 0
        ? `r₁ самих батч-средних ${r1.toFixed(2)} при пороге ${thr.toFixed(2)} — соседние батчи тянут ` +
          'в одну сторону, интервал ЗАНИЖЕН'
        : `r₁ самих батч-средних ${r1.toFixed(2)} при пороге −${thr.toFixed(2)} — батчи ЧЕРЕДУЮТСЯ: ` +
          `в ряду ЦИКЛ с периодом около двух батчей (${2 * size} наблюдений), и его размах ушёл в ` +
          'разброс. Интервал ЗАВЫШЕН — это не «ошибка в безопасную сторону»: слишком широкий ' +
          'интервал прячет реальную разницу. Цикл надо не усреднять, а моделировать явно ' +
          '(нестационарный источник), либо брать батч кратным периоду',
    );
  }
  const warning = independent ? undefined : `батчи не независимы — ${parts.join('; ')}.`;

  const text =
    `Батч-средние: ${k} батчей по ${size} наблюдений. Среднее ${m.toFixed(3)}, ` +
    `полуширина 95 % ±${halfWidth.toFixed(3)}. Наивная формула s/√n дала бы ±${naiveHalfWidth.toFixed(3)} — ` +
    `${Number.isFinite(inflation) ? `в ${inflation.toFixed(1)} раза у́же` : 'несопоставимо'}, ` +
    'и именно на эту величину она бы соврала.' +
    (warning !== undefined ? ` ⚠ ${warning}` : '');

  return {
    batches: k,
    batchSize: size,
    used,
    mean: m,
    se,
    halfWidth,
    ci: { lo: m - halfWidth, hi: m + halfWidth },
    lag1: r1,
    lag1Raw: r1Raw,
    corrTime,
    batchesPerCorrTime,
    independent,
    naiveHalfWidth,
    inflation,
    ...(warning !== undefined ? { warning } : {}),
    text,
  };
}

/* ═══════════════════════ 4. sequential stopping ═══════════════════════ */

/** Minimum replications before the first check: on 2–4 points the estimate of s is itself noise. */
export const SEQ_MIN_R = 5;

/** Default cap on replications. Reaching it is a REFUSAL, not a quiet mean. */
export const SEQ_MAX_R = 200;

export interface SequentialTarget {
  kind: 'abs' | 'rel';
  value: number;
}

export interface SequentialStep {
  R: number;
  mean: number;
  halfWidth: number;
}

export interface SequentialResult {
  /** THE MAIN FIELD: the precision was achieved. false — the number cannot be trusted */
  achieved: boolean;
  /** how many replications were actually run */
  R: number;
  mean: number;
  sd: number;
  /** t_{0.975,R−1}·s/√R at the moment of stopping */
  halfWidth: number;
  /** halfWidth / |mean|; NaN when mean=0 */
  relative: number;
  ci: Interval;
  target: SequentialTarget;
  /** how many replications the formula ⌈(z·σ/E)²⌉ would require at the achieved σ */
  projectedR: number | null;
  values: number[];
  /** the "R → half-width" trajectory: shows whether it is FALLING at all */
  history: SequentialStep[];
  /** a non-empty string = the precision was NOT achieved, with the numbers */
  refusal?: string;
  text: string;
}

/**
 * Sequential stopping on the achieved half-width.
 *
 * Runs replications one at a time (`next(r)` returns the metric value of
 * replication r) and after each one, starting from `minR`, computes the
 * half-width of the t-interval. Stops as soon as the half-width is no larger
 * than the target.
 *
 * ── Honest refusal ───────────────────────────────────────────────────────────
 *
 * If the target is not reached within `maxR`, the function does NOT return
 * "just the mean": `achieved: false`, a `refusal` with numbers, and
 * `projectedR` — how many replications would be needed. A silent mean here is
 * the most expensive answer possible: a person would decide on a number whose
 * precision nobody checked.
 *
 * ── What we do NOT claim ─────────────────────────────────────────────────────
 *
 * The actual coverage of a sequential procedure's interval is BELOW nominal:
 * stopping happens at a moment when the sample σ happened to be small. This is
 * a known property (Law & Kelton, ch. 9), not an implementation defect; coverage
 * over 400 repetitions is measured in `runlength.test.ts`. So the precision
 * target is about the WIDTH of the interval, not a guarantee of 95 % coverage.
 *
 * And this is an interval around the MEAN OVER REPLICATIONS. If each replication
 * is itself biased by an untrimmed warm-up, a converging interval converges to
 * a BIASED number and lies confidently. Precision and correctness are different
 * things; MSER/Welch first, then this.
 */
export function sequentialMean(
  next: (r: number) => number,
  cfg: {
    targetHalfWidth?: number;
    targetRelative?: number;
    minR?: number;
    maxR?: number;
  },
): SequentialResult {
  const minR = Math.max(2, Math.floor(cfg.minR ?? SEQ_MIN_R));
  const maxR = Math.max(minR, Math.floor(cfg.maxR ?? SEQ_MAX_R));
  const absTarget = cfg.targetHalfWidth;
  const relTarget = cfg.targetRelative;
  if ((absTarget === undefined) === (relTarget === undefined)) {
    throw new Error('sequentialMean: задай РОВНО одну цель — targetHalfWidth или targetRelative');
  }
  const target: SequentialTarget =
    absTarget !== undefined ? { kind: 'abs', value: absTarget } : { kind: 'rel', value: relTarget! };
  if (!(target.value > 0) || !Number.isFinite(target.value)) {
    throw new Error(`sequentialMean: цель точности должна быть конечным числом > 0, получено ${target.value}`);
  }

  const values: number[] = [];
  const history: SequentialStep[] = [];
  let achieved = false;
  let m = NaN;
  let sd = NaN;
  let half = NaN;

  for (let r = 0; r < maxR; r++) {
    values.push(next(r));
    const nR = values.length;
    if (nR < minR) continue;
    m = meanOf(values);
    sd = sampleSd(values);
    half = tCritical95(nR - 1) * (sd / Math.sqrt(nR));
    history.push({ R: nR, mean: m, halfWidth: half });
    const goal = target.kind === 'abs' ? target.value : Math.abs(m) * target.value;
    // a "relative" target at mean ≈0 is unreachable by construction — do not spin the loop in vain
    if (target.kind === 'rel' && !(Math.abs(m) > 0)) break;
    if (Number.isFinite(half) && half <= goal) {
      achieved = true;
      break;
    }
  }

  const R = values.length;
  if (R > 0 && history.length === 0) {
    // did not even reach minR (maxR < minR cannot happen, but R could be 0)
    m = meanOf(values);
    sd = R >= 2 ? sampleSd(values) : NaN;
    half = R >= 2 ? tCritical95(R - 1) * (sd / Math.sqrt(R)) : NaN;
  }
  const relative = Math.abs(m) > 0 ? half / Math.abs(m) : NaN;
  const goalAbs = target.kind === 'abs' ? target.value : Math.abs(m) * target.value;
  const projectedR =
    Number.isFinite(sd) && sd > 0 && Number.isFinite(goalAbs) && goalAbs > 0
      ? simReplications(1.959964, sd, goalAbs)
      : null;

  const ci: Interval = { lo: m - half, hi: m + half };
  const goalText =
    target.kind === 'abs'
      ? `±${target.value}`
      : `±${(target.value * 100).toFixed(1)} % от среднего (сейчас это ±${goalAbs.toFixed(3)})`;

  if (achieved) {
    return {
      achieved: true,
      R,
      mean: m,
      sd,
      halfWidth: half,
      relative,
      ci,
      target,
      projectedR,
      values,
      history,
      text:
        `Точность достигнута на R=${R} (потолок ${maxR}): среднее ${m.toFixed(3)}, ` +
        `полуширина ±${half.toFixed(3)} при цели ${goalText}. ` +
        'Дальнейшие репликации сузят интервал как 1/√R — то есть вчетверо больше прогонов ради вдвое у́же.',
    };
  }

  const refusal =
    target.kind === 'rel' && !(Math.abs(m) > 0)
      ? `ТОЧНОСТЬ НЕ ДОСТИГНУТА: относительная цель бессмысленна при среднем ${m.toFixed(3)} ≈ 0 — ` +
        'задай абсолютную полуширину.'
      : `ТОЧНОСТЬ НЕ ДОСТИГНУТА за R=${R}: полуширина ±${half.toFixed(3)} при цели ${goalText}` +
        (projectedR !== null
          ? `. По формуле ⌈(z·σ/E)²⌉ при σ=${sd.toFixed(3)} нужно ≈${projectedR} репликаций — ` +
            `это в ${(projectedR / Math.max(1, R)).toFixed(1)} раза больше потолка.`
          : '.') +
        ' Среднее показано, но решение по нему принимать нельзя: интервал шире заявленной точности.';

  return {
    achieved: false,
    R,
    mean: m,
    sd,
    halfWidth: half,
    relative,
    ci,
    target,
    projectedR,
    values,
    history,
    refusal,
    text: refusal,
  };
}

/* ═══════════════════════ 5. warm-up advice ═══════════════════════ */

export interface WarmupAdvice {
  /** recommended warm-up, in the same units as `configured` */
  recommended: number;
  /** what the user has set now */
  configured: number;
  /** recommended / configured; Infinity when configured=0 and recommended>0 */
  ratio: number;
  /** the configured warm-up is enough */
  enough: boolean;
  verdict: SteadyVerdict;
  text: string;
}

/**
 * Compare the recommendation with what the person entered by hand and SAY IT IN WORDS.
 *
 * "warmup 1000" means nothing by itself; what matters is its RATIO to how much
 * is needed.
 */
export function warmupAdvice(
  recommended: number,
  configured: number,
  verdict: SteadyVerdict,
): WarmupAdvice {
  const ratio = configured > 0 ? recommended / configured : recommended > 0 ? Infinity : 1;
  const enough = verdict !== 'not-reached' && configured >= recommended;
  let text: string;
  if (verdict === 'too-short') {
    text =
      'Прогрев оценить не удалось: ряд слишком короток для диагностики. ' +
      'Число на экране получено с ЗАДАННЫМ прогревом, и никто не проверял, что его хватило.';
  } else if (verdict === 'not-reached') {
    text =
      `⛔ Система НЕ ВЫШЛА НА РЕЖИМ за окно. Прогрев ${configured} тут ни при чём: плато нет вовсе, ` +
      'резать нечего. Увеличивай ГОРИЗОНТ — иначе меряешь разгон и называешь его режимом.';
  } else if (enough) {
    text =
      `✅ Прогрева хватает: нужно ≈${fmt(recommended)}, задано ${fmt(configured)} ` +
      `(запас ${configured > 0 ? (configured / Math.max(recommended, 1e-9)).toFixed(1) : '—'}×).`;
  } else {
    text =
      `⚠ Прогрева НЕ ХВАТАЕТ: диагностика требует ≈${fmt(recommended)}, задано ${fmt(configured)} — ` +
      `это в ${Number.isFinite(ratio) ? ratio.toFixed(1) : '∞'} раза больше заданного. ` +
      'Разница уходит в СМЕЩЕНИЕ оценки, а смещение репликациями не лечится.';
  }
  return { recommended, configured, ratio, enough, verdict, text };
}

function fmt(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return Math.abs(x) >= 100 ? Math.round(x).toLocaleString('ru-RU') : x.toFixed(1);
}
