/**
 * The single tolerance module. The only source of comparison rules.
 *
 * Classes of quantities:
 *  - EXACT      — exact identities/closed forms (Little's law, steady-state M/M/1, newsvendor).
 *                 A discrepancy is a bug. The tolerance is machine eps.
 *  - ANALYTIC   — analytic quantities (ρ, Wq, L): relative ±10% (configurable).
 *  - SIM        — simulated quantities (p95 etc.): max(±10%, 2×SD across replications).
 *  - ESTIMATE   — estimates from data: |θ̂ − θ| ≤ z·SE(θ̂, n), z=2 by default.
 *
 * FORBIDDEN: a fixed absolute tolerance on a quantity whose precision depends
 * on n or R. Use SIM or ESTIMATE for those.
 */

export interface ToleranceResult {
  ok: boolean;
  actual: number;
  expected: number;
  /** absolute discrepancy |actual − expected| */
  absDiff: number;
  /** relative discrepancy |actual − expected| / |expected| (NaN if expected=0) */
  relDiff: number;
  /** the threshold the verdict was made by (same units as absDiff) */
  band: number;
  rule: 'exact' | 'analytic' | 'sim' | 'estimate';
  detail: string;
}

/** EXACT — an exact identity/closed form. A deviation beyond eps is a bug. */
export function checkExact(actual: number, expected: number, eps = 1e-9): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  // tolerance = eps absolute OR relative (whichever is larger) — robust to scale
  const band = Math.max(eps, eps * Math.abs(expected));
  return {
    ok: absDiff <= band,
    actual, expected, absDiff, relDiff, band,
    rule: 'exact',
    detail: `exact: |Δ|=${absDiff.toExponential(3)} ≤ ${band.toExponential(3)}`,
  };
}

/** ANALYTIC — relative tolerance (default ±10%). */
export function checkAnalytic(actual: number, expected: number, rel = 0.10): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const band = rel * Math.abs(expected);
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  return {
    ok: absDiff <= band,
    actual, expected, absDiff, relDiff, band,
    rule: 'analytic',
    detail: `analytic: rel=${(relDiff * 100).toFixed(2)}% ≤ ${(rel * 100).toFixed(0)}%`,
  };
}

/**
 * SIM — a simulated quantity against its expectation.
 * Band = max(rel·|expected|, kSD·SD). SD is the spread across replications.
 */
export function checkSim(
  actual: number,
  expected: number,
  sdBetweenReps: number,
  rel = 0.10,
  kSD = 2,
): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const band = Math.max(rel * Math.abs(expected), kSD * Math.abs(sdBetweenReps));
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  return {
    ok: absDiff <= band,
    actual, expected, absDiff, relDiff, band,
    rule: 'sim',
    detail: `sim: |Δ|=${absDiff.toPrecision(4)} ≤ max(${(rel * 100).toFixed(0)}%·E, ${kSD}·SD=${(kSD * sdBetweenReps).toPrecision(4)})`,
  };
}

/** ESTIMATE — an estimate from data: |θ̂ − θ| ≤ z·SE. */
export function checkEstimate(
  thetaHat: number,
  theta: number,
  se: number,
  z = 2,
): ToleranceResult {
  const absDiff = Math.abs(thetaHat - theta);
  const band = z * Math.abs(se);
  const relDiff = theta === 0 ? absDiff : absDiff / Math.abs(theta);
  return {
    ok: absDiff <= band,
    actual: thetaHat, expected: theta, absDiff, relDiff, band,
    rule: 'estimate',
    detail: `estimate: |Δ|=${absDiff.toPrecision(4)} ≤ ${z}·SE=${band.toPrecision(4)} (${(absDiff / (se || 1)).toFixed(2)}·SE)`,
  };
}

/**
 * PINNED — the discrepancy between an approximation and ground truth within a
 * band FIXED IN ADVANCE (not "documented and forgotten" but a number in a test).
 * Checks lo ≤ relDiff ≤ hi. Usually lo=0; hi is the known error limit of the approximation.
 */
export function checkPinnedBand(
  actual: number,
  expected: number,
  relHi: number,
  relLo = 0,
): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  return {
    ok: relDiff >= relLo && relDiff <= relHi,
    actual, expected, absDiff, relDiff, band: relHi * Math.abs(expected),
    rule: 'analytic',
    detail: `pinned: rel=${(relDiff * 100).toFixed(2)}% в [${(relLo * 100).toFixed(0)}%, ${(relHi * 100).toFixed(0)}%]`,
  };
}
