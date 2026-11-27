/**
 * TRANSIENT STATISTICS OF A SERIES: what the mean does not show.
 *
 * The telemetry series answers "what happened on average". Decisions are not
 * made on that: a system with ρ̄ = 0.62 may spend a third of the window
 * overloaded and another third idle, and both thirds are hidden in one number.
 * Three things are computed here that the aggregates do not contain:
 *
 *  1. **Share of time in overload** (`ρ(t) > threshold`) — how much of the
 *     window the system spent where the queue does not drain.
 *  2. **Duration and depth of peaks** — a 5-minute overload and a 5-hour
 *     overload call for DIFFERENT decisions (buffer versus capacity), yet they
 *     are indistinguishable in the mean.
 *  3. **Autocorrelation of the queue** — it explains WHY means are not enough:
 *     neighbouring observations are not independent, and a confidence interval
 *     computed by the formula for independent ones is narrower than the real
 *     one.
 *
 * ⚠ THE MAIN CAVEAT. A series point is the AVERAGE over a bucket, not an
 * instantaneous snapshot. So "share of time in overload" here is the share of
 * BUCKETS, weighted by their duration. A peak shorter than a bucket is averaged
 * away: the coarser the bucket, the less overload is visible. This is not a
 * computation defect but a property of the resolution, which is why the value
 * is always returned TOGETHER with the bucket it was measured with (`bucket` in
 * `OverloadStats`) — a number without its resolution is meaningless.
 *
 * Pure functions: no DOM, no RNG, no second numeric stack.
 */
import type { SeriesPoint } from './sim.js';

/** A point "value in effect on the interval [t, t+dt)". */
export interface LoadPoint {
  t: number;
  dt: number;
  value: number;
}

/**
 * Node utilization over time: `(busy + blocked) / c(t)`.
 *
 * 🔴 The numerator is the SUM of busy and blocked. The opposite was once a
 * bug: while the colour was computed from `busy` alone, a blocked node (the
 * true bottleneck) showed "has slack" in 98 frames out of 100 — a server
 * holding finished work at a closed door takes nobody and is not free.
 *
 * 🔴 The denominator is the capacity AT THAT MOMENT (`point.servers`, if the
 * series carries it), not the headcount. Same bug family: a station with a
 * headcount of 7 and a shift of 2 servers at ρ = 0.915 was shown as 0.239,
 * i.e. "free".
 *
 * @param servers fallback number of servers for networks without a shift schedule
 */
export function utilizationSeries(
  series: readonly SeriesPoint[],
  node: string,
  servers?: number,
): LoadPoint[] {
  const out: LoadPoint[] = [];
  for (const p of series) {
    if (p.node !== node) continue;
    const c = p.servers ?? servers;
    if (c === undefined) {
      throw new Error(
        `utilizationSeries: не задано число приборов узла «${node}» — ρ(t) посчитать не из чего`,
      );
    }
    /**
     * 🔴 A ZERO SHIFT USED TO CRASH THE WHOLE SCREEN.
     *
     * `c === 0` is not missing data but a STATE OF THE SYSTEM: at night there
     * are no servers (the "+ working day" preset sets `servers: 0` from 22 to
     * 8). The former guard `!(c > 0)` did not distinguish "no denominator was
     * passed" from "there was no capacity", and series analysis THREW on any
     * network with a zero shift. The app has no ErrorBoundary — the whole
     * render crashed, i.e. the numbers the export is checked against did not
     * exist at all.
     *
     * Such buckets contribute nothing to utilization: the share is taken of
     * SHIFT time, not calendar time — the same convention as
     * `ResourceMetrics.utilization` ("worked half a shift without a pause" is
     * not "20 % loaded"). The absence of capacity itself is visible through
     * the `servers` channel in the series and the export.
     */
    if (c === 0) continue;
    /**
     * 🔴 The former guard `!(c > 0)` also caught garbage, and separating "there
     * was no capacity" from "no denominator was passed" lost a third case:
     * `c = NaN` gave `value: NaN`, `c = -2` gave utilization −0.5, and both
     * passed silently. A negative or undefined number of servers does not
     * exist — it is a data error, not a state of the system.
     */
    if (!(c > 0)) {
      throw new Error(
        `utilizationSeries: у узла «${node}» число приборов ${String(c)} — это не мощность`,
      );
    }
    out.push({ t: p.t, dt: p.dt, value: (p.busy + p.blocked) / c });
  }
  return out;
}

/** Series of an arbitrary point value (queue, arrivals, departures) for one node. */
export function pointSeries(
  series: readonly SeriesPoint[],
  node: string,
  pick: (p: SeriesPoint) => number,
): LoadPoint[] {
  const out: LoadPoint[] = [];
  for (const p of series) if (p.node === node) out.push({ t: p.t, dt: p.dt, value: pick(p) });
  return out;
}

/** Window average weighted by bucket duration (the exact mean). */
export function timeAverage(pts: readonly LoadPoint[]): number {
  let num = 0;
  let den = 0;
  for (const p of pts) {
    num += p.value * p.dt;
    den += p.dt;
  }
  return den > 0 ? num / den : NaN;
}

/** One overload episode: a continuous stretch where the value stayed above the threshold. */
export interface Episode {
  from: number;
  to: number;
  /** episode duration = Σ dt of its buckets */
  duration: number;
  /** DEPTH: maximum of the value within the episode (e.g. ρ = 1.34) */
  depth: number;
  /**
   * AREA of the excess `∫(value − threshold)dt`. It is this, not the depth,
   * that measures "how much work piled up beyond capacity": ρ = 1.02 for a day
   * is more debt than ρ = 2.0 for a minute.
   */
  excessArea: number;
  /** how many buckets the episode spans (resolution matters more than it seems) */
  buckets: number;
}

export interface OverloadStats {
  threshold: number;
  /** bucket duration the stats were measured with; without it the share is meaningless */
  bucket: number;
  /** total time above the threshold */
  time: number;
  /** length of the observation window */
  total: number;
  /** share of the window above the threshold */
  share: number;
  episodes: Episode[];
  /** the LONGEST episode (not the deepest) */
  longest: Episode | null;
  /** the DEEPEST episode */
  deepest: Episode | null;
  /** the episode with the largest accumulated overload (area) */
  heaviest: Episode | null;
  /** window mean — the very number that hides all of this */
  mean: number;
  /** maximum over buckets */
  max: number;
}

/**
 * Episodes above the threshold + the share of time spent in them.
 *
 * The default threshold 0.9 is the same boundary as "saturated" in the heat
 * map (`heatOf`): above it the queue grows non-linearly by Kingman, and the
 * capacity margin is gone.
 *
 * Neighbouring buckets are merged into one episode only if they are REALLY
 * adjacent: a gap in time (a filtered series, different runs) breaks the
 * episode. Otherwise two half-hour overloads a day apart would count as one
 * day-long overload.
 */
export function overloadStats(pts: readonly LoadPoint[], threshold = 0.9): OverloadStats {
  const episodes: Episode[] = [];
  let cur: Episode | null = null;
  let time = 0;
  let total = 0;
  let max = -Infinity;
  let prevEnd: number | null = null;
  for (const p of pts) {
    total += p.dt;
    if (p.value > max) max = p.value;
    const above = p.value > threshold;
    const contiguous = prevEnd !== null && Math.abs(p.t - prevEnd) <= 1e-9 * Math.max(1, Math.abs(p.t));
    if (above) {
      time += p.dt;
      if (cur === null || !contiguous) {
        cur = { from: p.t, to: p.t + p.dt, duration: p.dt, depth: p.value, excessArea: (p.value - threshold) * p.dt, buckets: 1 };
        episodes.push(cur);
      } else {
        cur.to = p.t + p.dt;
        cur.duration += p.dt;
        cur.buckets++;
        if (p.value > cur.depth) cur.depth = p.value;
        cur.excessArea += (p.value - threshold) * p.dt;
      }
    } else {
      cur = null;
    }
    prevEnd = p.t + p.dt;
  }
  const pickBy = (key: (e: Episode) => number): Episode | null => {
    let best: Episode | null = null;
    for (const e of episodes) if (best === null || key(e) > key(best)) best = e;
    return best;
  };
  return {
    threshold,
    bucket: pts.length > 0 ? pts[0]!.dt : NaN,
    time,
    total,
    share: total > 0 ? time / total : NaN,
    episodes,
    longest: pickBy((e) => e.duration),
    deepest: pickBy((e) => e.depth),
    heaviest: pickBy((e) => e.excessArea),
    mean: timeAverage(pts),
    max: episodes.length > 0 || pts.length > 0 ? max : NaN,
  };
}

/**
 * The longest PREFIX of the series with an equal step.
 *
 * Autocorrelation is defined on a uniform grid; the last bucket of the window
 * is almost always shorter than the rest (`horizon − warmup` is rarely a
 * multiple of `bucket`), and including it silently would give the tail the
 * weight of a full bucket. The function returns how many points were dropped —
 * silent truncation is forbidden here.
 */
export function equalStepValues(pts: readonly LoadPoint[]): { values: number[]; step: number; dropped: number } {
  if (pts.length === 0) return { values: [], step: NaN, dropped: 0 };
  const step = pts[0]!.dt;
  const values: number[] = [];
  let i = 0;
  for (; i < pts.length; i++) {
    const p = pts[i]!;
    if (Math.abs(p.dt - step) > 1e-9 * Math.max(1, step)) break;
    values.push(p.value);
  }
  return { values, step, dropped: pts.length - i };
}

/**
 * Autocorrelation function `r_k`, k = 0…maxLag (r₀ ≡ 1).
 *
 * The estimator is BIASED (the denominator is the full sum of squares, the
 * numerator a sum over n−k pairs): this is the standard form whose
 * autocovariance matrix is positive definite, and exactly the one used in
 * `@ops/analytic` (`lag1Autocorrelation`) — at lag 1 both implementations must
 * agree to the bit, and a test verifies this by an independent route.
 */
export function autocorrelation(xs: readonly number[], maxLag: number): number[] {
  const n = xs.length;
  const kMax = Math.max(0, Math.min(Math.floor(maxLag), n - 1));
  if (n < 3) return kMax >= 0 ? new Array<number>(kMax + 1).fill(0).map((_, k) => (k === 0 ? 1 : 0)) : [];
  let mean = 0;
  for (const x of xs) mean += x;
  mean /= n;
  let den = 0;
  for (const x of xs) den += (x - mean) * (x - mean);
  const out: number[] = [];
  for (let k = 0; k <= kMax; k++) {
    if (!(den > 0)) {
      // constant series: there is no correlation NOT because the values are
      // independent but because there is no spread. Zero at lag ≥1 is more honest than a made-up one
      out.push(k === 0 ? 1 : 0);
      continue;
    }
    let num = 0;
    for (let i = k; i < n; i++) num += (xs[i]! - mean) * (xs[i - k]! - mean);
    out.push(num / den);
  }
  return out;
}

export interface AutocorrSummary {
  /** number of observations used (without the tail bucket) */
  n: number;
  /** points of unequal step that were dropped */
  dropped: number;
  /** r₁ — "how similar the current bucket is to the previous one" */
  r1: number;
  /** the whole ACF, k = 0…maxLag */
  acf: number[];
  /** white-noise significance threshold ±2/√n */
  noise: number;
  /**
   * Integrated autocorrelation time `τ = 1 + 2·Σ r_k` over the initial
   * POSITIVE sequence (the window is cut at the first r_k ≤ 0 — Geyer's
   * device: beyond that only noise enters the sum).
   */
  tau: number;
  /** effective number of independent observations `n / τ` */
  effectiveN: number;
  /**
   * How many times the honest confidence interval is WIDER than the naive one:
   * `√(n/n_eff)`. This is the answer to "why means are not enough": 400 buckets
   * at τ = 12 carry as much information as 33 independent ones, and "±2%" is
   * really "±7%".
   */
  ciWidening: number;
  /**
   * The first lag at which the correlation drops below the noise — "after how
   * many buckets the system forgets its state". null if it does not forget
   * within the window.
   */
  memoryLag: number | null;
}

/**
 * Autocorrelation summary of a series (usually the queue).
 *
 * @param maxLag how many lags to compute; default n/4 — beyond that the estimate is itself noise
 */
export function autocorrSummary(pts: readonly LoadPoint[], maxLag?: number): AutocorrSummary {
  const { values, dropped } = equalStepValues(pts);
  const n = values.length;
  const kMax = Math.max(1, Math.floor(maxLag ?? Math.max(1, n / 4)));
  const acf = autocorrelation(values, kMax);
  const r1 = acf[1] ?? 0;
  const noise = n > 0 ? 2 / Math.sqrt(n) : NaN;
  let tau = 1;
  for (let k = 1; k < acf.length; k++) {
    const r = acf[k]!;
    if (!(r > 0)) break;
    tau += 2 * r;
  }
  let memoryLag: number | null = null;
  for (let k = 1; k < acf.length; k++) {
    if (Math.abs(acf[k]!) < noise) {
      memoryLag = k;
      break;
    }
  }
  const effectiveN = tau > 0 ? n / tau : NaN;
  return {
    n,
    dropped,
    r1,
    acf,
    noise,
    tau,
    effectiveN,
    ciWidening: effectiveN > 0 ? Math.sqrt(n / effectiveN) : NaN,
    memoryLag,
  };
}
