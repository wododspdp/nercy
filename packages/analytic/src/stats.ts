/**
 * Statistical estimates and standard errors (for estimate mode and the problem set).
 * Exact closed forms; references for checking the player's estimates.
 */

export function mean(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Sample variance (unbiased, divisor n−1). */
export function sampleVariance(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return s / (n - 1);
}

export function sampleSd(xs: readonly number[]): number {
  return Math.sqrt(sampleVariance(xs));
}

/** SE of the mean: s / sqrt(n). */
export function seMean(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  return sampleSd(xs) / Math.sqrt(n);
}

/** CV estimate = s / x̄. */
export function estimateCv(xs: readonly number[]): number {
  return sampleSd(xs) / mean(xs);
}

/**
 * SE of the CV estimate (delta method, approximate for not-too-heavy tails):
 *   SE(ĈV) ≈ CV · sqrt( 1/(2(n−1)) + CV²/n ).
 * Shows that CV needs MORE data than the mean.
 */
export function seCv(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const cv = estimateCv(xs);
  return cv * Math.sqrt(1 / (2 * (n - 1)) + (cv * cv) / n);
}

export interface Interval {
  lo: number;
  hi: number;
}

/**
 * Confidence interval around an estimate: θ̂ ± z·SE.
 * z=2 (≈95% under the normal approximation) by default — consistent with the
 * ESTIMATE tolerance class (tolerance.checkEstimate, same z).
 */
export function confidenceInterval(thetaHat: number, se: number, z = 2): Interval {
  const half = z * Math.abs(se);
  return { lo: thetaHat - half, hi: thetaHat + half };
}

/**
 * Two-sided critical t values (95% level, t_{0.975, df}) — Student's table
 * (external anchor). For df>30 → z=1.959964 (normal approximation).
 * Only 95% is kept: it is the default CI and matches z=2 (≈95%) elsewhere.
 */
const T_CRIT_95: readonly number[] = [
  NaN,     // df=0 (none)
  12.7062, 4.3027, 3.1824, 2.7764, 2.5706, 2.4469, 2.3646, 2.3060, 2.2622, 2.2281,
  2.2010, 2.1788, 2.1604, 2.1448, 2.1314, 2.1199, 2.1098, 2.1009, 2.0930, 2.0860,
  2.0796, 2.0739, 2.0687, 2.0639, 2.0595, 2.0555, 2.0518, 2.0484, 2.0452, 2.0423,
];

/** Critical t (two-sided 95%) for df=n−1 degrees of freedom. */
export function tCritical95(df: number): number {
  if (df < 1) return NaN;
  if (df <= 30) return T_CRIT_95[df]!;
  return 1.959964; // df>30 → normal approximation
}

/**
 * Confidence interval for the MEAN of a SMALL sample (t distribution):
 * x̄ ± t_{0.975, n−1}·SE. For n>31 it converges to the z version, confidenceInterval.
 * For small n the t interval is WIDER than the z interval (it accounts for the
 * uncertainty of the estimate of s).
 */
export function confidenceIntervalT(xs: readonly number[]): Interval {
  const n = xs.length;
  const m = mean(xs);
  const se = seMean(xs);
  const t = tCritical95(n - 1);
  const half = t * se;
  return { lo: m - half, hi: m + half };
}

/** Quantile by linear interpolation (type R-7, the NumPy default). */
export function quantile(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0]!;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

/** Sorts a copy and returns the quantile. */
export function quantileUnsorted(xs: readonly number[], q: number): number {
  return quantile([...xs].sort((a, b) => a - b), q);
}

// ── Primitives for the mechanics pool (ground-truth reference) ───────────────

/** Fractional ranks with tie averaging (1-based). */
export function ranks(xs: readonly number[]): number[] {
  const idx = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const r = new Array<number>(xs.length);
  let k = 0;
  while (k < idx.length) {
    let j = k;
    while (j + 1 < idx.length && idx[j + 1]!.v === idx[k]!.v) j++;
    const avg = (k + j) / 2 + 1; // mean rank for the tie [k..j]
    for (let t = k; t <= j; t++) r[idx[t]!.i] = avg;
    k = j + 1;
  }
  return r;
}

/** Spearman correlation (Pearson on ranks, ties averaged). Range [-1,1]. */
export function spearman(x: readonly number[], y: readonly number[]): number {
  if (x.length !== y.length) throw new Error('spearman: длины не совпадают');
  const n = x.length;
  if (n < 2) return NaN;
  const rx = ranks(x), ry = ranks(y);
  const mx = mean(rx), my = mean(ry);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const ax = rx[i]! - mx, ay = ry[i]! - my;
    num += ax * ay; dx += ax * ax; dy += ay * ay;
  }
  if (dx === 0 || dy === 0) return 0; // no spread in the ranks
  return num / Math.sqrt(dx * dy);
}

/** Brier score for binary outcomes: mean((p−outcome)²). 0 = perfect, 0.25 = a coin flip. */
export function brierScore(probs: readonly number[], outcomes: readonly (0 | 1 | boolean)[]): number {
  if (probs.length !== outcomes.length) throw new Error('brier: длины не совпадают');
  if (probs.length === 0) return NaN;
  let s = 0;
  for (let i = 0; i < probs.length; i++) {
    const o = outcomes[i] === true ? 1 : outcomes[i] === false ? 0 : (outcomes[i] as number);
    s += (probs[i]! - o) * (probs[i]! - o);
  }
  return s / probs.length;
}

export interface CalibrationVerdict {
  hits: number;
  n: number;
  coverage: number;
  nominal: number;
  /** Wilson CI for the coverage share (does not collapse at p̂=0 or 1). */
  ciLo: number;
  ciHi: number;
  /** ok ⇔ the nominal level falls inside the coverage CI. */
  ok: boolean;
}

/**
 * Interval calibration: does the NOMINAL level (e.g. 0.8) fall inside the CI of
 * the observed coverage hits/n. WILSON (score) interval — unlike Wald it does
 * not degenerate at p̂=1 (all hits still leave uncertainty) and is stricter on
 * overconfidence from below. z=2 ≈ 95%. At n=8 the passing band is ≈5/8..8/8,
 * centred on 0.8.
 */
export function calibration(hits: number, n: number, nominal: number, z = 2): CalibrationVerdict {
  if (n <= 0) throw new Error('calibration: n должно быть > 0');
  const p = hits / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const ciLo = Math.max(0, center - half), ciHi = Math.min(1, center + half);
  return { hits, n, coverage: p, nominal, ciLo, ciHi, ok: nominal >= ciLo && nominal <= ciHi };
}
