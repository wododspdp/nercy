/**
 * Estimating model parameters FROM the user's MEASUREMENTS.
 *
 * This is the inverse problem. The rest of `analytic` answers "given λ and τ,
 * what will the queue be". This module answers the reverse: "given a log, what
 * are the system's λ, τ, cv, and HOW SURE ARE WE".
 *
 * Rule: an estimate without an interval is a fabrication presented as a fact.
 * λ̂=1.23 from 180 observations looks like a measurement, but on another day
 * it would be 1.05 or 1.44. So the output is always the triple
 * "value + interval + n", and no function returns a bare number.
 *
 * No dependencies, on purpose: `@ops/core` depends on `@ops/analytic`, so a
 * reverse import would close a cycle. The RNG for the bootstrap is passed as a
 * parameter — determinism is the caller's job (mulberry32 from core).
 */
import { mean, sampleSd, quantile, tCritical95, seMean, type Interval } from './stats.js';

/** An estimate with an interval. `n` — how many observations it is built on (the interval is unreadable without it). */
export interface Estimate {
  value: number;
  ci: Interval;
  n: number;
}

/* ──────────────────── incomplete gamma and the χ² quantile ────────────────────
 *
 * Needed for the EXACT interval of a Poisson rate. The normal approximation
 * λ̂ ± 2·√N/T gives a negative lower bound at small N (N=3 → lower bound of
 * −0.46 events per unit time), and a rate cannot be negative. So it is
 * computed via χ², following Garwood.
 */

/** ln Γ(x), Lanczos approximation (g=7, n=9). Accuracy ~1e-15 on the range needed. */
function lnGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) {
    // reflection formula: Γ(x)Γ(1−x) = π/sin(πx)
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  }
  const z = x - 1;
  let a = c[0]!;
  const t = z + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/**
 * Regularized lower incomplete gamma P(a,x) = γ(a,x)/Γ(a).
 * Series for x < a+1, continued fraction otherwise (Numerical Recipes, gser/gcf).
 */
function regularizedGammaP(a: number, x: number): number {
  if (x < 0 || a <= 0) return NaN;
  if (x === 0) return 0;
  if (x < a + 1) {
    // series expansion
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let i = 0; i < 500; i++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
  }
  // continued fraction for Q(a,x), then P = 1 − Q
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
  return 1 - q;
}

/** CDF of the χ² distribution with df degrees of freedom. */
export function chiSquareCdf(x: number, df: number): number {
  if (df <= 0) return NaN;
  if (x <= 0) return 0;
  return regularizedGammaP(df / 2, x / 2);
}

/**
 * χ² quantile: the x such that CDF(x, df) = p. Bisection — the CDF is monotone,
 * and speed does not matter here (a handful of calls, not millions).
 */
export function chiSquareQuantile(p: number, df: number): number {
  if (df <= 0 || p < 0 || p > 1) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  // widen the upper bound until it covers p
  let hi = Math.max(df, 1);
  while (chiSquareCdf(hi, df) < p && hi < 1e12) hi *= 2;
  let lo = 0;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (chiSquareCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ──────────────────── arrival rate λ ──────────────────── */

/**
 * EXACT interval of a Poisson rate (Garwood 1936) from the number of events
 * `count` over the observation time `window`:
 *   lo = χ²_{α/2}(2N) / (2T),   hi = χ²_{1−α/2}(2N+2) / (2T).
 *
 * At N=0 the lower bound is honestly zero — "no events" does not mean "the
 * rate is zero", it means "the upper bound is this".
 *
 * Checked against tables: N=10, T=1 → (4.795, 18.390) — matches the reference
 * values of the exact Poisson interval.
 */
export function poissonRateCi(count: number, window: number, level = 0.95): Interval {
  if (window <= 0 || count < 0) return { lo: NaN, hi: NaN };
  const alpha = 1 - level;
  const lo = count === 0 ? 0 : chiSquareQuantile(alpha / 2, 2 * count) / (2 * window);
  const hi = chiSquareQuantile(1 - alpha / 2, 2 * count + 2) / (2 * window);
  return { lo, hi };
}

export interface RateEstimate extends Estimate {
  /** length of the observation window used */
  window: number;
  /** the window was given by the user (true) or derived from the first and last event */
  windowGiven: boolean;
}

/**
 * Arrival rate from arrival timestamps.
 *
 * A subtlety that quietly inflates λ by tens of percent. If the observation
 * window is not given, it is tempting to take T = t_max − t_min and λ̂ = N/T.
 * That is BIASED: the window is shrunk exactly to the outermost events, i.e.
 * to a segment that is known to have events at both ends. The unbiased
 * estimate in this case is (N−1)/(t_max − t_min): N events have exactly N−1
 * gaps between them. At N=200 the difference is 0.5%, at N=6 — already 20%.
 *
 * Hence: window given → N/T; not given → (N−1)/(t_max−t_min) and the flag
 * `windowGiven: false`, so that the UI can say so out loud.
 */
export function estimateArrivalRate(
  arrivals: readonly number[],
  window?: { from: number; to: number },
  level = 0.95,
): RateEstimate {
  const n = arrivals.length;
  if (window) {
    const T = window.to - window.from;
    if (T <= 0) return { value: NaN, ci: { lo: NaN, hi: NaN }, n, window: T, windowGiven: true };
    return { value: n / T, ci: poissonRateCi(n, T, level), n, window: T, windowGiven: true };
  }
  if (n < 2) return { value: NaN, ci: { lo: NaN, hi: NaN }, n, window: NaN, windowGiven: false };
  const sorted = [...arrivals].sort((a, b) => a - b);
  const T = sorted[n - 1]! - sorted[0]!;
  if (T <= 0) return { value: NaN, ci: { lo: NaN, hi: NaN }, n, window: T, windowGiven: false };
  // there are N−1 intervals, and the confidence interval is also built on N−1 "events"
  return { value: (n - 1) / T, ci: poissonRateCi(n - 1, T, level), n, window: T, windowGiven: false };
}

/** Inter-arrival intervals (in increasing time order). */
export function interarrivals(arrivals: readonly number[]): number[] {
  const sorted = [...arrivals].sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 1; i < sorted.length; i++) out.push(sorted[i]! - sorted[i - 1]!);
  return out;
}

/* ──────────────────── service time τ and its cv ──────────────────── */

/**
 * Mean service time with a t-interval.
 * t rather than z: at n<30 the z-interval is narrower than the true one because
 * it pretends s is known exactly. On small samples that is precisely the error
 * this module exists to prevent.
 */
export function estimateServiceTime(durations: readonly number[]): Estimate {
  const n = durations.length;
  if (n < 2) return { value: n === 1 ? durations[0]! : NaN, ci: { lo: NaN, hi: NaN }, n };
  const m = mean(durations);
  const half = tCritical95(n - 1) * seMean(durations);
  return { value: m, ci: { lo: m - half, hi: m + half }, n };
}

/**
 * Percentile bootstrap: resample with replacement B times and take the
 * percentiles of the statistic. Needed for cv, which has no honest analytic
 * interval under an unknown distribution: the delta method (`seCv` in stats.ts)
 * assumes light tails, while service times are almost always skewed, and on
 * them the delta interval is systematically NARROWER than the truth.
 *
 * `rng` comes from outside: the module stays deterministic and does not pull in @ops/core.
 */
export function bootstrapCi(
  xs: readonly number[],
  stat: (sample: readonly number[]) => number,
  rng: () => number,
  opts: { resamples?: number; level?: number } = {},
): Interval {
  const n = xs.length;
  const B = opts.resamples ?? 2000;
  const level = opts.level ?? 0.95;
  if (n < 2) return { lo: NaN, hi: NaN };
  const stats: number[] = [];
  const buf = new Array<number>(n);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n; i++) buf[i] = xs[Math.floor(rng() * n) % n]!;
    const s = stat(buf);
    // failed resamples are not replaced with zero: a silently swallowed NaN would
    // shift the percentiles towards zero and narrow the interval
    if (Number.isFinite(s)) stats.push(s);
  }
  if (stats.length < 2) return { lo: NaN, hi: NaN };
  stats.sort((a, b) => a - b);
  const alpha = 1 - level;
  return { lo: quantile(stats, alpha / 2), hi: quantile(stats, 1 - alpha / 2) };
}

/** Coefficient of variation with a bootstrap interval. */
export function estimateCvCi(
  durations: readonly number[],
  rng: () => number,
  opts: { resamples?: number; level?: number } = {},
): Estimate {
  const n = durations.length;
  const cv = (xs: readonly number[]): number => sampleSd(xs) / mean(xs);
  if (n < 2) return { value: NaN, ci: { lo: NaN, hi: NaN }, n };
  return { value: cv(durations), ci: bootstrapCi(durations, cv, rng, opts), n };
}

/* ──────────────────── jidoka: when the estimate lies ──────────────────── */

export type DiagnosisLevel = 'ok' | 'warn' | 'stop';

export interface Diagnosis {
  code: 'nonstationary' | 'bursty' | 'censored' | 'thin' | 'autocorrelated';
  level: DiagnosisLevel;
  message: string;
  /** the number the verdict is based on — so that there is something to argue with */
  detail: number;
}

/**
 * Stationarity of the flow: split the window into `parts` equal pieces, compute
 * λ in each and check whether the confidence intervals of the extremes overlap.
 *
 * Why: a single λ exists only for a stationary flow. If there are 40 jobs per
 * hour in the morning and 90 in the evening, "65 on average" describes NO real
 * hour, and M/M/c on such an average underestimates the peak queue (see
 * nonstationary.ts).
 *
 * The verdict is by NON-OVERLAP of intervals, not by the difference of point
 * estimates: on small pieces the points always jitter, and a "differ by 2×"
 * threshold would give a lamp that is always on.
 */
export function checkStationarity(
  arrivals: readonly number[],
  window: { from: number; to: number },
  parts = 4,
): Diagnosis | null {
  const T = window.to - window.from;
  if (T <= 0 || parts < 2 || arrivals.length < parts * 2) return null;
  const width = T / parts;
  const rates: Interval[] = [];
  for (let k = 0; k < parts; k++) {
    const a = window.from + k * width;
    const b = a + width;
    const cnt = arrivals.filter((t) => t >= a && t < b).length;
    rates.push(poissonRateCi(cnt, width));
  }
  let maxLo = -Infinity;
  let minHi = Infinity;
  let loK = 0;
  let hiK = 0;
  rates.forEach((r, k) => {
    if (r.lo > maxLo) { maxLo = r.lo; loK = k; }
    if (r.hi < minHi) { minHi = r.hi; hiK = k; }
  });
  if (maxLo <= minHi) return null; // the intervals overlap — a single λ is plausible
  const ratio = maxLo / Math.max(minHi, 1e-12);
  return {
    code: 'nonstationary',
    level: 'stop',
    message:
      `Поток нестационарен: интенсивность в куске ${loK + 1} и в куске ${hiK + 1} ` +
      `различается заведомо (интервалы не пересекаются). Единого λ у этих данных нет — ` +
      `среднее не описывает ни один реальный период.`,
    detail: ratio,
  };
}

/**
 * Burstiness: cv of inter-arrival intervals. A Poisson flow has cv=1.
 * At cv≫1 jobs arrive in bursts, and Erlang C underestimates the queue several
 * times over — the formula assumes the flow is "spread out".
 */
export function checkBurstiness(arrivals: readonly number[], rng: () => number): Diagnosis | null {
  const gaps = interarrivals(arrivals);
  if (gaps.length < 10) return null;
  const est = estimateCvCi(gaps, rng, { resamples: 500 });
  if (!Number.isFinite(est.ci.lo) || !Number.isFinite(est.ci.hi)) return null;
  if (est.ci.lo > 1) {
    return {
      code: 'bursty',
      level: 'warn',
      message:
        `Поток пачечный: cv межприбытий ${est.value.toFixed(2)} (интервал ` +
        `${est.ci.lo.toFixed(2)}–${est.ci.hi.toFixed(2)}) заведомо больше 1. ` +
        `Формулы для пуассоновского входа занизят очередь — считать по Кингману.`,
      detail: est.value,
    };
  }
  if (est.ci.hi < 1) {
    return {
      code: 'bursty',
      level: 'warn',
      message:
        `Поток регулярнее пуассоновского: cv ${est.value.toFixed(2)} (интервал ` +
        `${est.ci.lo.toFixed(2)}–${est.ci.hi.toFixed(2)}) заведомо меньше 1. ` +
        `Пуассоновские формулы ЗАВЫСЯТ очередь — оценка будет пессимистичной.`,
      detail: est.value,
    };
  }
  return null;
}

/**
 * Right censoring: jobs started within the window and not finished by its end.
 * Dropping them from the τ sample means systematically dropping THE LONGEST
 * ones and getting an optimistic mean. "Metric over survivors" is a recurring
 * defect class in this project, so the censored share is always computed and
 * shown.
 */
export function checkCensoring(completed: number, censored: number): Diagnosis | null {
  const total = completed + censored;
  if (total === 0 || censored === 0) return null;
  const share = censored / total;
  return {
    code: 'censored',
    level: share > 0.05 ? 'stop' : 'warn',
    message:
      `${censored} из ${total} заявок (${(share * 100).toFixed(1)}%) не завершились до конца окна. ` +
      `Они исключены из оценки времени обслуживания — а это самые долгие заявки, ` +
      `поэтому τ занижено.`,
    detail: share,
  };
}

/** Thin data: the interval is wider than the estimate itself — there is a number but no knowledge. */
export function checkThinData(est: Estimate, what: string): Diagnosis | null {
  if (est.n === 0) return null;
  const width = est.ci.hi - est.ci.lo;
  if (!Number.isFinite(width) || est.value === 0) {
    return { code: 'thin', level: 'stop', message: `${what}: данных не хватает даже на интервал (n=${est.n}).`, detail: est.n };
  }
  const rel = width / Math.abs(est.value);
  if (rel < 0.5) return null;
  return {
    code: 'thin',
    level: rel > 1 ? 'stop' : 'warn',
    message:
      `${what}: интервал ${(rel * 100).toFixed(0)}% от оценки (n=${est.n}). ` +
      `Решения на таком числе принимать нельзя — нужно больше наблюдений.`,
    detail: rel,
  };
}

/* ─────────── autocorrelation: the interval is narrower than it seems ─────────── */

/**
 * First-order (lag-1) autocorrelation of a sample.
 *
 * Why it is here: the t-interval and the bootstrap assume INDEPENDENT
 * observations. In logs of real systems service times are almost never
 * independent — they are tied by warm-up, fatigue, batches, shared load. Each
 * next observation carries less new information than the formula assumes, and
 * the interval comes out narrower than the real one.
 */
export function lag1Autocorrelation(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const d = xs[i]! - m;
    den += d * d;
    if (i > 0) num += d * (xs[i - 1]! - m);
  }
  return den > 0 ? num / den : 0;
}

/**
 * Effective sample size under AR(1) autocorrelation: `n_eff = n·(1−r₁)/(1+r₁)`.
 *
 * The meaning is direct: 200 observations with r₁=0.6 carry as much information
 * as 50 independent ones. The formula is classic (Bartlett's correction); at
 * r₁≤0 negative correlation is not "rewarded" — n is returned so that the
 * estimate stays conservative.
 */
export function effectiveSampleSize(n: number, r1: number): number {
  if (!(n > 0)) return 0;
  if (!(r1 > 0)) return n;
  const capped = Math.min(r1, 0.99);
  return Math.max(2, (n * (1 - capped)) / (1 + capped));
}

/**
 * Detector: the observations are autocorrelated, so the stated interval is
 * narrower than the real one.
 *
 * The significance threshold is the standard `±2/√n` for white noise. The
 * numbers in the message are not rhetorical but MEASURED (see
 * `inference-autocorr.test.ts`): on an AR(1) sample of 200 points the 95%
 * interval of the mean covers the truth in **84.8%** of cases at r₁=0.3, in
 * **68.0%** at 0.6 and in **51.2%** at 0.8. With strong autocorrelation a
 * "95% interval" is effectively a coin flip.
 *
 * The interval is NOT silently corrected: replacing the width by a model
 * formula would pass off an assumption as a measurement. The tool must say by
 * how much it is off and name the effective sample size.
 */
export function checkAutocorrelation(xs: readonly number[], what: string): Diagnosis | null {
  const n = xs.length;
  if (n < 20) return null; // on short series the r₁ estimate itself is noise
  const r1 = lag1Autocorrelation(xs);
  const threshold = 2 / Math.sqrt(n);
  if (r1 <= threshold) return null;
  const nEff = effectiveSampleSize(n, r1);
  const widen = Math.sqrt(n / nEff);
  return {
    code: 'autocorrelated',
    level: r1 > 0.3 ? 'stop' : 'warn',
    message:
      `${what}: наблюдения автокоррелированы (r₁=${r1.toFixed(2)} при пороге ${threshold.toFixed(2)}). ` +
      `Формулы интервала предполагают независимость, поэтому он ${widen.toFixed(1)}× у́же реального: ` +
      `${n} наблюдений несут информации примерно как ${Math.round(nEff)} независимых. ` +
      'Замер: при r₁=0.6 «95%-интервал» накрывает истину лишь в 68% случаев.',
    detail: r1,
  };
}
