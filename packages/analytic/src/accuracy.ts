/**
 * Percentage forecast-accuracy metrics: MAPE and sMAPE.
 * They complement forecast.ts (the mae/mase family there is NOT duplicated).
 * Argument order: (actual, forecast) — as in the reference formulas (y, ŷ).
 */

/**
 * MAPE = (100/n)·Σ|y−ŷ|/|y|. In percent. NOT symmetric under swapping y↔ŷ.
 * Undefined at y=0 → NaN (documented behaviour, not a throw: same style as
 * mae() in forecast.ts — NaN on degenerate input).
 */
export function mape(actual: readonly number[], forecast: readonly number[]): number {
  const n = Math.min(actual.length, forecast.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const y = actual[i]!;
    if (y === 0) return NaN;
    s += Math.abs(y - forecast[i]!) / Math.abs(y);
  }
  return (100 / n) * s;
}

/**
 * sMAPE = (100/n)·Σ 2|y−ŷ|/(|y|+|ŷ|). In percent, range [0, 200].
 * Symmetric under swapping y↔ŷ. A term with y=ŷ=0 counts as 0 (convention).
 */
export function smape(actual: readonly number[], forecast: readonly number[]): number {
  const n = Math.min(actual.length, forecast.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const y = actual[i]!;
    const f = forecast[i]!;
    const denom = Math.abs(y) + Math.abs(f);
    if (denom > 0) s += (2 * Math.abs(y - f)) / denom;
  }
  return (100 / n) * s;
}
