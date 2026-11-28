/**
 * DECIMAL ALIGNMENT for "+ − ×": money is computed exactly, not "within a known error".
 *
 * A binary float does not store 449.06 exactly, so 449.06 + 5901.39 − 6314.45 gives 36.00000000000091.
 * The exact sum of numbers with k and m decimal places has at most max(k, m) places;
 * the exact product has at most k + m. So the result is rounded to that many places.
 * This is not an approximation: it restores the exact decimal value that the binary
 * representation distorted in the last bits.
 *
 * Limits (no alignment there; the number is left as is):
 *   · more than 10 decimal places in the result: non-terminating fractions of the canonical units
 *     (min = 1/60 h, month = 730 h); there the formula result is rounded to the formula's precision (engine.ts);
 *   · |x| ≥ 1e15: toFixed runs out of significant digits;
 *   · the difference from the binary result exceeds the tolerance: the operands were not "clean"
 *     decimals (a Monte Carlo sample, a division result), so they are left untouched.
 * Division and analytic functions are not aligned (a quotient has no finite decimal form).
 */

const MAX_DEC = 10;
const MAX_ABS = 1e15;

/** Decimal places in the shortest representation of a number: 449.06 → 2, 1e-7 → 7, 1.5e3 → 0. */
export function decimals(x: number): number | undefined {
  if (!Number.isFinite(x)) return undefined;
  const m = /^-?(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(x));
  if (m === null) return undefined;
  const frac = m[2]?.length ?? 0;
  const exp = m[3] !== undefined ? Number(m[3]) : 0;
  return Math.max(0, frac - exp);
}

function align(r: number, k: number | undefined, tol: number): number {
  if (k === undefined || k > MAX_DEC || !Number.isFinite(r) || Math.abs(r) >= MAX_ABS) return r;
  const q = Number(r.toFixed(k));
  if (Math.abs(r - q) > tol) return r;
  return q === 0 ? 0 : q;
}

/** a + b, restoring the exact decimal result. */
export function decAdd(a: number, b: number): number {
  const da = decimals(a);
  const db = decimals(b);
  const k = da === undefined || db === undefined ? undefined : Math.max(da, db);
  return align(a + b, k, (Math.abs(a) + Math.abs(b)) * 1e-12);
}

/** a − b, restoring the exact decimal result. */
export function decSub(a: number, b: number): number {
  return decAdd(a, -b);
}

/** a × b, restoring the exact decimal result. */
export function decMul(a: number, b: number): number {
  const da = decimals(a);
  const db = decimals(b);
  const k = da === undefined || db === undefined ? undefined : da + db;
  return align(a * b, k, Math.abs(a * b) * 1e-12);
}
