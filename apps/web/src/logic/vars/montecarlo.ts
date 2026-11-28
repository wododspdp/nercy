/**
 * MONTE CARLO: three points → sample → P50/P90. Deterministic for a given seed.
 *
 * The three-point distribution is triangular: min = min(best,worst), mode = typical,
 * max = max(best,worst). The direction of "worst" is not guessed: for costs the worst is
 * the larger value, for revenue the smaller; P50/P90 are percentiles in ASCENDING order of value.
 *
 * QUANTILE (method): the sample is sorted ascending, h = (m−1)·p, where m is the number of
 * SUCCESSFUL draws; value = x[⌊h⌋] + (h−⌊h⌋)·(x[⌊h⌋+1] − x[⌊h⌋]), i.e. linear
 * interpolation between order statistics (Hyndman–Fan type 7, the default in R and
 * numpy). No successful draw at all → p50/p90/mean = NaN (see failed).
 */
import type { Range3, VarError } from './types';

/** mulberry32 RNG: 32-bit state, period 2³², uniform on [0,1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isErr(v: unknown): v is VarError {
  return typeof v === 'object' && v !== null && typeof (v as VarError).code === 'string';
}

/** Three-point check: finite, typical ∈ [min,max]. */
export function checkRange3(r: Range3): VarError | null {
  if (![r.best, r.typical, r.worst].every(Number.isFinite)) {
    return { code: 'domain', message: `три точки не конечны: ${r.best}/${r.typical}/${r.worst}` };
  }
  const a = Math.min(r.best, r.worst);
  const b = Math.max(r.best, r.worst);
  if (r.typical < a || r.typical > b) {
    return { code: 'domain', message: `типичное ${r.typical} вне [${a}, ${b}]` };
  }
  return null;
}

/**
 * One draw from the triangular distribution by the inverse CDF.
 * All three equal → that number (rnd is still called exactly once, so the random
 * stream is not shifted by degenerate inputs).
 */
export function sampleRange3(r: Range3, rnd: () => number): number | VarError {
  const u = rnd();
  const bad = checkRange3(r);
  if (bad) return bad;
  const a = Math.min(r.best, r.worst);
  const b = Math.max(r.best, r.worst);
  const c = r.typical;
  if (a === b) return a;
  const fc = (c - a) / (b - a);
  return u < fc ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c));
}

/** Analytic quantile of the triangular distribution (to cross-check the sample). */
export function triangularQuantile(r: Range3, p: number): number {
  const a = Math.min(r.best, r.worst);
  const b = Math.max(r.best, r.worst);
  const c = r.typical;
  if (a === b) return a;
  const fc = (c - a) / (b - a);
  return p < fc ? a + Math.sqrt(p * (b - a) * (c - a)) : b - Math.sqrt((1 - p) * (b - a) * (b - c));
}

/** Type 7 quantile of a SORTED array. */
export function quantileSorted(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const h = (xs.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, xs.length - 1);
  return xs[lo] + (h - lo) * (xs[hi] - xs[lo]);
}

export interface MonteCarloResult {
  p50: number;
  p90: number;
  mean: number;
  /** total number of draws made */
  n: number;
  /** how many of them failed (input error or f error) */
  failed: number;
}

export interface MonteCarloOpts {
  n?: number;
  seed: number;
}

/**
 * Runs f over n draws of the inputs. Inputs are drawn in the order of SORTED names, so
 * the result does not depend on object key order. A numeric input is a constant
 * (no random number is spent on it). An input draw error, an f error or a
 * non-finite result → the draw counts toward failed and is excluded from the quantiles.
 */
export function monteCarlo(
  inputs: Record<string, Range3 | number>,
  f: (x: Record<string, number>) => number | VarError,
  opts: MonteCarloOpts,
): MonteCarloResult {
  const xs = sampleMonteCarloInputs(inputs, opts);
  return summarizeMonteCarlo(xs.map((x) => (x === null ? null : f(x))));
}

/**
 * Input draws SEPARATED from evaluation: exactly the same RNG stream as in
 * `monteCarlo` (names sorted, a number consumes no random value). A draw with
 * an input error is `null`. Draws can be evaluated anywhere (workers, in
 * chunks): `summarizeMonteCarlo` over the indices gives a bit-identical result.
 */
export function sampleMonteCarloInputs(
  inputs: Record<string, Range3 | number>,
  opts: MonteCarloOpts,
): Array<Record<string, number> | null> {
  const n = opts.n ?? 5000;
  const rnd = mulberry32(opts.seed);
  const names = Object.keys(inputs).sort();
  const out: Array<Record<string, number> | null> = [];
  for (let i = 0; i < n; i++) {
    const x: Record<string, number> = {};
    let bad = false;
    for (const name of names) {
      const inp = inputs[name];
      if (typeof inp === 'number') {
        x[name] = inp;
        continue;
      }
      const v = sampleRange3(inp, rnd);
      if (isErr(v)) bad = true;
      else x[name] = v;
    }
    out.push(bad ? null : x);
  }
  return out;
}

/** Summarizes draws in index order: error/non-finite/null → failed. */
export function summarizeMonteCarlo(ys: ReadonlyArray<number | VarError | null>): MonteCarloResult {
  const ok: number[] = [];
  let failed = 0;
  for (const y of ys) {
    if (y === null || isErr(y) || !Number.isFinite(y)) {
      failed++;
      continue;
    }
    ok.push(y);
  }
  ok.sort((p, q) => p - q);
  const mean = ok.length ? ok.reduce((s, v) => s + v, 0) / ok.length : NaN;
  return { p50: quantileSorted(ok, 0.5), p90: quantileSorted(ok, 0.9), mean, n: ys.length, failed };
}

/**
 * Sum over a registry by Monte Carlo: P50/P90 of the SUM, not the sum of item P90s.
 * The worst scenarios of the items do not all happen at once, so P90 of the sum ≤ the sum
 * of the worst values (max(best,worst)). sumTypical and sumWorst are returned for comparison.
 */
export function sumP50P90(
  items: Array<Range3 | number>,
  opts: { n?: number; seed?: number } = {},
): MonteCarloResult & { sumTypical: number; sumWorst: number } {
  const inputs: Record<string, Range3 | number> = {};
  // names with leading zeros: sorting by name = registry order
  const w = String(items.length).length;
  items.forEach((it, i) => {
    inputs[`i${String(i).padStart(w, '0')}`] = it;
  });
  const res = monteCarlo(
    inputs,
    (x) => Object.values(x).reduce((s, v) => s + v, 0),
    { n: opts.n, seed: opts.seed ?? 1 },
  );
  let sumTypical = 0;
  let sumWorst = 0;
  for (const it of items) {
    if (typeof it === 'number') {
      sumTypical += it;
      sumWorst += it;
    } else {
      sumTypical += it.typical;
      sumWorst += Math.max(it.best, it.worst);
    }
  }
  return { ...res, sumTypical, sumWorst };
}
