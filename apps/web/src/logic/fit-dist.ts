/**
 * FITTING THE SHAPE OF A TIME DISTRIBUTION TO A SAMPLE: exponential, gamma, lognormal, Weibull (+ constant).
 *
 * Why this is separate from `log-map.ts: fitDistribution`: that fit (exp/lognormal/constant by KS) is pinned by the
 * OCEL exam, so its output must not change. Here is the full candidate set plus a tail check.
 *
 *  - parameters are maximum-likelihood estimates (MLE): the mean for the exponential; μ, σ of the logs for the
 *    lognormal; for the gamma the shape k by Newton on ln k − ψ(k) = ln x̄ − mean(ln x) (start: Minka's
 *    approximation), scale x̄/k; for the Weibull the shape k by bisection of the monotone MLE equation, scale from k;
 *  - selection criterion: AIC = 2·(number of parameters) − 2·ln L (the default); ties are broken by the smaller KS;
 *  - every candidate gets KS and "not rejected at α = 0.05" (critical value 1.358/√n; the parameters are estimated
 *    from the same sample, so the test is LENIENT — Lilliefors is stricter). Best by AIC does not mean adequate —
 *    that is what the `fits` field is for;
 *  - TAIL: empirical p99/mean against the exponential (ln 100 ≈ 4.61): "light" (< 0.8 of the exponential),
 *    "like the exponential", "heavy" (> 1.25). With n < 100 the sample p99 is unreliable — the verdict uses p95 (ln 20).
 *    Separately: how much the chosen shape understates the log's p99 (more than 15% → a warning).
 * Zeros (duration 0) do not belong to continuous shapes — they are excluded with a note; negatives are refused.
 */
import { normInv } from '@ops/analytic';
import { ksCritical } from './log-map.js';

export type ShapeKind = 'deterministic' | 'exponential' | 'gamma' | 'lognormal' | 'weibull';
export const SHAPE_LABEL: Record<ShapeKind, string> = {
  deterministic: 'константа', exponential: 'экспонента', gamma: 'гамма', lognormal: 'логнормаль', weibull: 'Вейбулл',
};
export const FIT_MIN_N = 20;
/** thresholds of the "heavy" / "light" tail verdict — ratio to the exponential with the same mean */
export const TAIL_HEAVY = 1.25;
export const TAIL_LIGHT = 0.8;
/** understatement of the log's p99 by the chosen shape above which a warning is issued (%) */
export const TAIL_UNDER_PCT = 15;
/** with fewer observations the tail is judged by p95 instead of p99 */
export const TAIL_P99_MIN_N = 100;

export interface ShapeFit {
  kind: ShapeKind;
  /** shape parameters: exp {mean}; gamma {k, theta}; lognormal {mu, sigma}; weibull {k, lambda}; constant {value} */
  params: Record<string, number>;
  mean: number;
  cv: number;
  /** number of estimated parameters */
  nParams: number;
  logLik: number;
  aic: number;
  /** Kolmogorov–Smirnov: max |F_emp − F_shape| */
  ks: number;
  /** KS below the critical value (α = 0.05) — the shape is not rejected */
  fits: boolean;
  cdf: (x: number) => number;
  quantile: (p: number) => number;
}

export interface TailCheck {
  /** which quantile the verdict uses (p99 when n ≥ 100, otherwise p95) */
  by: 'p95' | 'p99';
  empP95: number;
  empP99: number;
  mean: number;
  /** (empirical quantile / mean) / (the same for the exponential) */
  ratio: number;
  verdict: 'лёгкий' | 'как у экспоненты' | 'тяжёлый';
  /** p99 of the chosen shape and its difference from the log's p99, % */
  fittedP99: number;
  p99GapPct: number;
  underestimates: boolean;
}

export interface ShapeReport {
  n: number;
  /** excluded from fitting continuous shapes (duration 0) */
  zeros: number;
  best: ShapeFit;
  /** all candidates in ascending AIC order */
  candidates: ShapeFit[];
  tail: TailCheck;
  notes: string[];
}

/* ── special functions ───────────────────────────────────────────────── */

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
/** ln Γ(x) for x > 0 (Lanczos, g = 7; no reflection — fit arguments are always positive) */
export function lnGamma(x: number): number {
  const z = x - 1;
  let a = 0.99999999999980993;
  const t = z + 7.5;
  for (let i = 0; i < 8; i++) a += LANCZOS[i]! / (z + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

export function digamma(x: number): number {
  let r = 0;
  while (x < 6) { r -= 1 / x; x += 1; }
  const f = 1 / (x * x);
  return r + Math.log(x) - 0.5 / x - f * (1 / 12 - f * (1 / 120 - f * (1 / 252 - f * (1 / 240 - f / 132))));
}

export function trigamma(x: number): number {
  let r = 0;
  while (x < 6) { r += 1 / (x * x); x += 1; }
  const f = 1 / (x * x);
  return r + 1 / x + f / 2 + (f / x) * (1 / 6 - f * (1 / 30 - f * (1 / 42 - f / 30)));
}

/** regularized lower incomplete gamma P(a, x) — series for x < a + 1, otherwise a continued fraction (Numerical Recipes) */
export function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let ap = a; let sum = 1 / a; let del = sum;
    for (let n = 0; n < 1000; n++) { ap += 1; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return Math.min(1, sum * Math.exp(-x + a * Math.log(x) - gln));
  }
  let b = x + 1 - a; let c = 1 / 1e-300; let d = 1 / b; let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.max(0, 1 - Math.exp(-x + a * Math.log(x) - gln) * h);
}

function erf(x: number): number {
  // Abramowitz–Stegun 7.1.26, error < 1.5e-7 (the same as in log-map.ts)
  const s = Math.sign(x); const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/** quantile of a monotone CDF by bisection on [0, hi] (hi grows while CDF(hi) < p) */
function invertCdf(cdf: (x: number) => number, p: number, scale: number): number {
  let lo = 0; let hi = Math.max(scale, 1e-12);
  for (let i = 0; i < 200 && cdf(hi) < p; i++) hi *= 2;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (cdf(m) < p) lo = m; else hi = m; if (hi - lo <= 1e-12 * hi) break; }
  return (lo + hi) / 2;
}

/** empirical quantile (type 7, like `quantileUnsorted`) of a sorted sample */
export function empQuantile(sorted: readonly number[], p: number): number {
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  return sorted[lo]! + (h - lo) * ((sorted[Math.min(lo + 1, sorted.length - 1)]!) - sorted[lo]!);
}

function ksStat(sorted: readonly number[], cdf: (x: number) => number): number {
  const n = sorted.length;
  let d = 0;
  for (let i = 0; i < n; i++) { const f = cdf(sorted[i]!); d = Math.max(d, Math.abs(f - i / n), Math.abs((i + 1) / n - f)); }
  return d;
}

/* ── MLE estimates ───────────────────────────────────────────────────── */

/** MLE shape of the gamma: ln k − ψ(k) = s, s = ln x̄ − mean(ln x) > 0 */
export function gammaShapeMle(s: number): number {
  let k = (3 - s + Math.sqrt((s - 3) ** 2 + 24 * s)) / (12 * s);
  for (let i = 0; i < 100; i++) {
    const f = Math.log(k) - digamma(k) - s;
    const step = f / (1 / k - trigamma(k));
    let next = k - step;
    if (!(next > 0)) next = k / 2;
    if (Math.abs(next - k) <= 1e-12 * k) { k = next; break; }
    k = next;
  }
  return k;
}

/** MLE shape of the Weibull: Σyᵏ ln y / Σyᵏ − 1/k − mean(ln y) = 0 (y is the sample divided by its geometric mean) */
export function weibullShapeMle(ys: readonly number[]): number {
  const lnY = ys.map(Math.log);
  const mlny = lnY.reduce((a, b) => a + b, 0) / ys.length;
  const g = (k: number) => {
    let s0 = 0; let s1 = 0;
    for (let i = 0; i < ys.length; i++) { const w = Math.exp(k * lnY[i]!); s0 += w; s1 += w * lnY[i]!; }
    return s1 / s0 - 1 / k - mlny;
  };
  let lo = 1e-3; let hi = 1;
  while (g(hi) < 0 && hi < 1e4) hi *= 2;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (g(m) < 0) lo = m; else hi = m; if (hi - lo <= 1e-12 * hi) break; }
  return (lo + hi) / 2;
}

/* ── fitting ─────────────────────────────────────────────────────────── */

export function fitShapes(xs: readonly number[]): ShapeReport {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.some((x) => x < 0)) throw new Error('подбор формы: отрицательное время в выборке');
  if (v.length < FIT_MIN_N) throw new Error(`подбор формы: ${v.length} наблюдений — нужно ≥ ${FIT_MIN_N}`);
  const n = v.length;
  const sorted = [...v].sort((a, b) => a - b);
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const notes: string[] = [];
  const crit = ksCritical(n);
  const allSame = sorted[n - 1]! - sorted[0]! <= 1e-9 * Math.max(1, Math.abs(mean));
  const empP95 = empQuantile(sorted, 0.95);
  const empP99 = empQuantile(sorted, 0.99);
  const tailOf = (best: ShapeFit): TailCheck => {
    const by: 'p95' | 'p99' = n >= TAIL_P99_MIN_N ? 'p99' : 'p95';
    const ratio = mean > 0 ? ((by === 'p99' ? empP99 : empP95) / mean) / Math.log(by === 'p99' ? 100 : 20) : NaN;
    const verdict = !(ratio > TAIL_LIGHT) ? 'лёгкий' : ratio > TAIL_HEAVY ? 'тяжёлый' : 'как у экспоненты';
    const fittedP99 = best.quantile(0.99);
    const p99GapPct = empP99 > 0 ? (fittedP99 / empP99 - 1) * 100 : 0;
    return { by, empP95, empP99, mean, ratio, verdict, fittedP99, p99GapPct, underestimates: p99GapPct < -TAIL_UNDER_PCT };
  };

  if (allSame) {
    const c = sorted[0]!;
    const det: ShapeFit = { kind: 'deterministic', params: { value: mean }, mean, cv: 0, nParams: 1, logLik: Infinity, aic: -Infinity, ks: 0, fits: true, cdf: (x) => (x < c ? 0 : 1), quantile: () => c };
    notes.push('все значения одинаковы — константа; непрерывные формы не подбираются');
    return { n, zeros: 0, best: det, candidates: [det], tail: tailOf(det), notes };
  }

  const pos = v.filter((x) => x > 0);
  const zeros = n - pos.length;
  if (zeros > 0) notes.push(`${zeros} нулевых длительностей не вошли в подбор непрерывных форм (у них плотность в нуле не определена)`);
  if (pos.length < FIT_MIN_N) throw new Error(`подбор формы: положительных значений ${pos.length} — нужно ≥ ${FIT_MIN_N}`);
  const m = pos.length;
  const ps = [...pos].sort((a, b) => a - b);
  const pmean = pos.reduce((a, b) => a + b, 0) / m;
  const lnx = pos.map(Math.log);
  const sumLn = lnx.reduce((a, b) => a + b, 0);
  const mln = sumLn / m;
  const out: ShapeFit[] = [];
  const add = (kind: ShapeKind, params: Record<string, number>, fmean: number, cv: number, nParams: number, logLik: number, cdf: (x: number) => number, quantile: (p: number) => number) => {
    const ks = ksStat(ps, cdf);
    out.push({ kind, params, mean: fmean, cv, nParams, logLik, aic: 2 * nParams - 2 * logLik, ks, fits: ks < crit, cdf, quantile });
  };

  // exponential
  add('exponential', { mean: pmean }, pmean, 1, 1, -m * Math.log(pmean) - m, (x) => (x <= 0 ? 0 : 1 - Math.exp(-x / pmean)), (p) => -pmean * Math.log(1 - p));

  // lognormal
  const sd = Math.sqrt(lnx.reduce((a, b) => a + (b - mln) ** 2, 0) / m);
  if (sd > 0) {
    add('lognormal', { mu: mln, sigma: sd }, Math.exp(mln + sd * sd / 2), Math.sqrt(Math.exp(sd * sd) - 1), 2,
      -sumLn - m * Math.log(sd) - (m / 2) * Math.log(2 * Math.PI) - m / 2,
      (x) => (x <= 0 ? 0 : 0.5 * (1 + erf((Math.log(x) - mln) / (sd * Math.SQRT2)))),
      (p) => Math.exp(mln + sd * normInv(p)));
  }

  // gamma
  const s = Math.log(pmean) - mln;
  if (s > 0) {
    const k = gammaShapeMle(s);
    const th = pmean / k;
    add('gamma', { k, theta: th }, pmean, 1 / Math.sqrt(k), 2,
      (k - 1) * sumLn - (m * pmean) / th - m * k * Math.log(th) - m * lnGamma(k),
      (x) => gammaP(k, x / th), (p) => invertCdf((x) => gammaP(k, x / th), p, pmean));
  }

  // Weibull (scaled by the geometric mean — no overflow in xᵏ)
  const gm = Math.exp(mln);
  const k = weibullShapeMle(pos.map((x) => x / gm));
  let sk = 0;
  for (const x of pos) sk += Math.pow(x / gm, k);
  const lam = gm * Math.pow(sk / m, 1 / k);
  let sumPow = 0;
  for (const x of pos) sumPow += Math.pow(x / lam, k);
  const g1 = Math.exp(lnGamma(1 + 1 / k));
  const g2 = Math.exp(lnGamma(1 + 2 / k));
  add('weibull', { k, lambda: lam }, lam * g1, Math.sqrt(Math.max(0, g2 / (g1 * g1) - 1)), 2,
    m * Math.log(k) - m * k * Math.log(lam) + (k - 1) * sumLn - sumPow,
    (x) => (x <= 0 ? 0 : 1 - Math.exp(-Math.pow(x / lam, k))), (p) => lam * Math.pow(-Math.log(1 - p), 1 / k));

  out.sort((a, b) => (a.aic - b.aic) || (a.ks - b.ks));
  const best = out[0]!;
  if (!best.fits) notes.push(`лучшая по AIC форма «${SHAPE_LABEL[best.kind]}» всё же отвергается KS (${best.ks.toFixed(3)} ≥ ${crit.toFixed(3)}) — ни одна форма из набора не описывает выборку; смотрите график и таблицу квантилей`);
  if (best.kind === 'weibull' && best.params['k']! < 1) notes.push(`Вейбулл с формой k = ${best.params['k']!.toFixed(2)} < 1 — хвост тяжелее экспоненты`);
  // the engine supports the Weibull (shape: weibull by mean and cv) — the shape is transferred to the model by `ops apply-fit`
  if (best.kind === 'weibull') notes.push('Вейбулл переносится в схему: ops apply-fit (shape: weibull, среднее и cv шага)');
  const tail = tailOf(best);
  if (tail.verdict === 'тяжёлый') notes.push(`тяжёлый хвост: ${tail.by} журнала в ${(tail.ratio).toFixed(2)} раза дальше от среднего, чем у экспоненты — среднее и p95 модели чувствительны к редким долгим случаям`);
  if (tail.underestimates) notes.push(`выбранная форма занижает хвост: p99 формы ${+tail.fittedP99.toPrecision(3)} против ${+tail.empP99.toPrecision(3)} в журнале (${tail.p99GapPct.toFixed(0)}%)`);
  // when the parametric shapes miss the tail or are rejected, a shape built from the log's quantiles is available
  if ((tail.underestimates || !best.fits) && n >= EMP_MIN_N) notes.push('форма по квантилям журнала сохраняет хвост как в данных: ops apply-fit --shape quantiles');
  if (n < TAIL_P99_MIN_N) notes.push(`наблюдений ${n} < ${TAIL_P99_MIN_N}: хвост оценён по p95, p99 по выборке ненадёжен`);
  return { n, zeros, best, candidates: out, tail, notes };
}

/* ── empirical shape (quantiles of the log) ─────────────────────────── */

/** with fewer observations no empirical shape is built: the tail would be the random maximum of a couple of records */
export const EMP_MIN_N = 50;
/** quantile grid; 0 and 1 are the log's minimum and maximum (the support of the shape) */
export const EMP_GRID = [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.975, 0.99, 1] as const;
/** with n ≥ 1000 the tail is denser: 0.995 and 0.999 are added */
export const EMP_GRID_TAIL_N = 1000;

/**
 * Points `[q, x]` of the empirical shape from a sample: type-7 quantiles on the `EMP_GRID` grid (6 significant digits).
 * Refused with a reason: too few observations, a negative time, all values equal (that is a constant, not a shape).
 */
export function empiricalPoints(xs: readonly number[]): { points: Array<[number, number]> } | { refused: string } {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.some((x) => x < 0)) return { refused: 'отрицательное время в выборке' };
  if (v.length < EMP_MIN_N) return { refused: `${v.length} наблюдений — для формы по квантилям нужно ≥ ${EMP_MIN_N} (иначе хвост — случайный максимум)` };
  const sorted = [...v].sort((a, b) => a - b);
  if (sorted[sorted.length - 1]! - sorted[0]! <= 1e-9 * Math.max(1, Math.abs(sorted[0]!))) return { refused: 'все значения одинаковы — это константа, а не форма' };
  const grid: number[] = [...EMP_GRID];
  if (v.length >= EMP_GRID_TAIL_N) grid.splice(grid.indexOf(0.99) + 1, 0, 0.995, 0.999);
  const points: Array<[number, number]> = [];
  for (const q of grid) {
    const x = +empQuantile(sorted, q).toPrecision(6);
    // x is non-decreasing by construction; rounding may make neighbours equal — that is legitimate (a flat segment)
    points.push([q, Math.max(x, points.length > 0 ? points[points.length - 1]![1] : x)]);
  }
  return { points };
}

/** "Data versus fitted" quantiles for the report table. */
export const QQ_PROBS = [0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99] as const;
export function qqTable(xs: readonly number[], fit: ShapeFit): Array<{ p: number; data: number; fitted: number }> {
  const sorted = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return QQ_PROBS.map((p) => ({ p, data: empQuantile(sorted, p), fitted: fit.quantile(p) }));
}
