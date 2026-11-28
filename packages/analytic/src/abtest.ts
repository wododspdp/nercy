/**
 * A/B testing: power, peeking, multiplicity, tail, money.
 *
 * ── Why this module exists when the statistics are already there ────────────
 *
 * The project already has intervals (`inference.ts`), SPC with ARL and false
 * alarms (`spc.ts`) and a simulator that can generate data with a KNOWN truth.
 * An A/B test is exactly the same machinery turned towards the "ship or do not
 * ship" decision. What is new here is not "compute a p-value" but five places
 * where people go wrong:
 *
 *  1. POWER. "Not significant" does not mean "no effect"; it means "we would
 *     not have seen it anyway". With a 10% baseline conversion and a 1 pp lift,
 *     a test with 1000 observations per arm has a power of ≈16% — in five cases
 *     out of six a real effect is declared absent.
 *  2. PEEKING. Stopping "as soon as it is significant" turns the nominal 5%
 *     into tens of percent. The number is measured by simulation, see
 *     `PEEKING_TYPE_I`.
 *  3. MULTIPLICITY. 20 metrics at α=0.05 give a 64.2% chance that at least one
 *     is "significant" by chance. Corrections fix this at the cost of power —
 *     and that cost is computed.
 *  4. TAIL ≠ MEAN. Conversion is a proportion; response time is a distribution
 *     with a tail. At cv≈2 the t-test on means and a p95 comparison diverge
 *     systematically: the mean is silent while the tail screams (and vice
 *     versa). This is where A/B meets queueing.
 *  5. SIGNIFICANT ≠ PROFITABLE. An effect can be reliable and still not pay
 *     for the rollout. The check is made at the BOUNDS of the effect interval,
 *     not at the point estimate.
 *
 * ── Anti-circularity ────────────────────────────────────────────────────────
 *
 * Power and the false-positive rate MUST NOT be checked with the same formula
 * that computes them. Hence a second, independent route:
 * `simulatePowerProportion` draws HONEST Bernoulli observations (one draw per
 * visitor, no normal approximation) and counts the share of runs where the
 * test fired. The gap between formula and simulation is a measured quantity,
 * stated as a number in the tests rather than hidden in a tolerance.
 *
 * The same holds for the Student distribution: `tCdf` is computed via the
 * incomplete beta function (continued fraction) and checked against the
 * PUBLISHED table `tCritical95` from `stats.ts` — two independent sources of
 * one truth.
 */
import { normCdf } from './spc.js';
import { normInv } from './newsvendor.js';
import { mean, sampleVariance, quantileUnsorted, type Interval } from './stats.js';
import { npv, cashFlowPayback } from './finance.js';

/* ═══════════════════════ 0. helpers: t-distribution ═══════════════════════ */

/**
 * ln Γ(x) — Lanczos (g=7). A copy of the private function in `inference.ts`.
 * Duplicated on purpose: exporting it for a single module would widen the
 * public contract needlessly. Accuracy ~1e-15.
 */
function lnGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const z = x - 1;
  let a = c[0]!;
  const t = z + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction for the incomplete beta function (Numerical Recipes, betacf). */
function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a,b). */
export function incompleteBeta(x: number, a: number, b: number): number {
  if (!(x >= 0 && x <= 1)) return NaN;
  if (x === 0) return 0;
  if (x === 1) return 1;
  const front = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  return x < (a + 1) / (a + b + 2)
    ? (front * betaContinuedFraction(a, b, x)) / a
    : 1 - (Math.exp(
      lnGamma(a + b) - lnGamma(a) - lnGamma(b) + b * Math.log(1 - x) + a * Math.log(x),
    ) * betaContinuedFraction(b, a, 1 - x)) / b;
}

/**
 * CDF of the Student distribution with `df` degrees of freedom.
 * Route: I_x(df/2, 1/2) at x = df/(df + t²) — independent of the `tCritical95`
 * table in `stats.ts`, so their agreement is a real cross-check.
 */
export function tCdf(t: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(t)) return NaN;
  const x = df / (df + t * t);
  const half = 0.5 * incompleteBeta(x, df / 2, 0.5);
  return t > 0 ? 1 - half : half;
}

/** Student quantile: the t such that tCdf(t, df) = p. Bisection (the CDF is monotone). */
export function tQuantile(p: number, df: number): number {
  if (!(df > 0) || !(p > 0 && p < 1)) return NaN;
  let lo = -1e3;
  let hi = 1e3;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Two-sided critical z for level α: z_{1−α/2}. */
export function zTwoSided(alpha: number): number {
  if (!(alpha > 0 && alpha < 1)) throw new Error('zTwoSided: α в (0,1)');
  return normInv(1 - alpha / 2);
}

/* ═══════════════════════ 1. proportions: test, intervals ═══════════════════════ */

export interface ProportionTestResult {
  /** observed control proportion */
  pControl: number;
  /** observed treatment proportion */
  pTreatment: number;
  /** absolute difference of proportions (treatment − control) */
  diff: number;
  /** relative lift as a fraction of the baseline (NaN at a zero baseline) */
  relativeLift: number;
  z: number;
  pValue: number;
  significant: boolean;
  /** interval on the DIFFERENCE of proportions (Newcombe, see `diffProportionCiNewcombe`) */
  diffCi: Interval;
}

/**
 * Two-sided z-test for the difference of two proportions with a POOLED
 * variance estimate (the standard form under H₀: p₁ = p₂).
 *
 * Also returns an interval on the difference — because "significant / not
 * significant" without an effect size is an indicator light, not a decision.
 */
export function proportionZTest(
  xControl: number, nControl: number,
  xTreatment: number, nTreatment: number,
  alpha = 0.05,
): ProportionTestResult {
  if (!(nControl > 0 && nTreatment > 0)) throw new Error('proportionZTest: n > 0');
  const p1 = xControl / nControl;
  const p2 = xTreatment / nTreatment;
  const pPool = (xControl + xTreatment) / (nControl + nTreatment);
  const se = Math.sqrt(pPool * (1 - pPool) * (1 / nControl + 1 / nTreatment));
  const z = se > 0 ? (p2 - p1) / se : 0;
  const pValue = 2 * (1 - normCdf(Math.abs(z)));
  return {
    pControl: p1,
    pTreatment: p2,
    diff: p2 - p1,
    relativeLift: p1 > 0 ? (p2 - p1) / p1 : NaN,
    z,
    pValue,
    significant: pValue < alpha,
    diffCi: diffProportionCiNewcombe(xControl, nControl, xTreatment, nTreatment, 1 - alpha),
  };
}

/**
 * Wilson (score) interval for a single proportion. Unlike Wald it does not
 * collapse at x=0 or x=n and keeps nominal coverage at small n.
 */
export function wilsonCi(x: number, n: number, level = 0.95): Interval {
  if (!(n > 0)) return { lo: NaN, hi: NaN };
  const z = zTwoSided(1 - level);
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

/** Wald interval on the difference of proportions — the one everybody uses, and which under-covers. */
export function diffProportionCiWald(
  x1: number, n1: number, x2: number, n2: number, level = 0.95,
): Interval {
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const z = zTwoSided(1 - level);
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return { lo: p2 - p1 - z * se, hi: p2 - p1 + z * se };
}

/**
 * Newcombe's hybrid score interval on the difference of proportions: the
 * bounds are assembled from the WILSON intervals of each proportion.
 *
 * Why a second route: at small proportions (and conversions are almost always
 * small) the Wald interval is systematically narrower than nominal — the
 * tests measure by how much. Newcombe keeps coverage at both p≈0.02 and n≈200.
 */
export function diffProportionCiNewcombe(
  x1: number, n1: number, x2: number, n2: number, level = 0.95,
): Interval {
  const a = wilsonCi(x1, n1, level);
  const b = wilsonCi(x2, n2, level);
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const lo = (p2 - p1) - Math.sqrt((p2 - b.lo) ** 2 + (a.hi - p1) ** 2);
  const hi = (p2 - p1) + Math.sqrt((b.hi - p2) ** 2 + (p1 - a.lo) ** 2);
  return { lo, hi };
}

/* ═══════════════════════ 2. power and MDE ═══════════════════════ */

/**
 * Power of the two-sided test of two proportions with `nPerArm` in each arm:
 *
 *   power = Φ( (|δ|·√n − z_{1−α/2}·√(2·p̄·q̄)) / √(p₀q₀ + p₁q₁) ),  p̄ = (p₀+p₁)/2.
 *
 * A normal-approximation formula (pooled variance under H₀, separate under
 * H₁). Its CORRECTNESS is checked by simulation, not taken on faith:
 * see `simulatePowerProportion` and the tests.
 */
export function powerProportion(
  pControl: number, pTreatment: number, nPerArm: number, alpha = 0.05,
): number {
  if (!(nPerArm > 0)) return NaN;
  const delta = Math.abs(pTreatment - pControl);
  if (delta === 0) return alpha; // at zero effect "power" = the significance level
  const pBar = (pControl + pTreatment) / 2;
  const sdNull = Math.sqrt(2 * pBar * (1 - pBar));
  const sdAlt = Math.sqrt(pControl * (1 - pControl) + pTreatment * (1 - pTreatment));
  if (!(sdAlt > 0)) return 1;
  const z = zTwoSided(alpha);
  return normCdf((delta * Math.sqrt(nPerArm) - z * sdNull) / sdAlt);
}

/**
 * Sample size PER ARM to detect the absolute effect `absoluteMde`:
 *
 *   n = ⌈ [z_{1−α/2}·√(2p̄q̄) + z_power·√(p₀q₀ + p₁q₁)]² / δ² ⌉
 *
 * External anchor: p₀=0.10, δ=0.02, α=0.05, power=0.80 → 3841 per arm —
 * matches standard sample-size calculators.
 */
export function sampleSizePerArmProportion(
  pControl: number, absoluteMde: number, alpha = 0.05, power = 0.8,
): number {
  const delta = Math.abs(absoluteMde);
  if (!(delta > 0)) return Infinity;
  const pTreatment = Math.min(1, Math.max(0, pControl + delta));
  const pBar = (pControl + pTreatment) / 2;
  const sdNull = Math.sqrt(2 * pBar * (1 - pBar));
  const sdAlt = Math.sqrt(pControl * (1 - pControl) + pTreatment * (1 - pTreatment));
  const num = zTwoSided(alpha) * sdNull + normInv(power) * sdAlt;
  return Math.ceil((num * num) / (delta * delta));
}

/**
 * The inverse problem: the minimum (absolute) effect detectable with the given
 * power at the sample size ALREADY available. Bisection on δ — `powerProportion`
 * increases monotonically in δ.
 *
 * This is the number missing from a "no effect" conclusion: if the design's
 * MDE is 3 pp and the business expected 1 pp, the test could not have answered
 * the question at all.
 */
export function mdeProportion(
  pControl: number, nPerArm: number, alpha = 0.05, power = 0.8,
): number {
  if (!(nPerArm > 0)) return NaN;
  let lo = 0;
  let hi = Math.max(1e-9, 1 - pControl - 1e-9);
  if (powerProportion(pControl, pControl + hi, nPerArm, alpha) < power) return NaN;
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2;
    if (powerProportion(pControl, pControl + mid, nPerArm, alpha) < power) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Power of the two-sided test of a DIFFERENCE OF MEANS with a known (common) σ. */
export function powerMean(delta: number, sd: number, nPerArm: number, alpha = 0.05): number {
  if (!(nPerArm > 0) || !(sd > 0)) return NaN;
  const ncp = (Math.abs(delta) * Math.sqrt(nPerArm)) / (sd * Math.SQRT2);
  return normCdf(ncp - zTwoSided(alpha));
}

/** Sample size per arm for a difference of means: n = 2(z_{1−α/2}+z_power)²σ²/δ². */
export function sampleSizePerArmMean(
  delta: number, sd: number, alpha = 0.05, power = 0.8,
): number {
  if (!(delta !== 0) || !(sd > 0)) return Infinity;
  const k = zTwoSided(alpha) + normInv(power);
  return Math.ceil((2 * k * k * sd * sd) / (delta * delta));
}

/* ═══════════════════════ 3. means with a tail: Welch ═══════════════════════ */

export interface WelchResult {
  meanControl: number;
  meanTreatment: number;
  diff: number;
  t: number;
  /** Welch–Satterthwaite degrees of freedom (fractional) */
  df: number;
  pValue: number;
  significant: boolean;
  ci: Interval;
}

/**
 * Welch's test (two-sample t without the equal-variance assumption).
 *
 * This is the test usually applied to response times — and exactly where it
 * misleads: at cv≈2 the distribution is skewed, the mean is estimated poorly,
 * and operationally the tail is what matters. The function computes what it is
 * asked for; the divergence from p95 is shown by `compareTailAndMean`.
 */
export function welchTTest(
  control: readonly number[], treatment: readonly number[], alpha = 0.05,
): WelchResult {
  const n1 = control.length;
  const n2 = treatment.length;
  const m1 = mean(control);
  const m2 = mean(treatment);
  if (n1 < 2 || n2 < 2) {
    return {
      meanControl: m1, meanTreatment: m2, diff: m2 - m1,
      t: NaN, df: NaN, pValue: NaN, significant: false, ci: { lo: NaN, hi: NaN },
    };
  }
  const v1 = sampleVariance(control) / n1;
  const v2 = sampleVariance(treatment) / n2;
  const se = Math.sqrt(v1 + v2);
  const t = se > 0 ? (m2 - m1) / se : 0;
  const df = se > 0
    ? ((v1 + v2) ** 2) / ((v1 * v1) / (n1 - 1) + (v2 * v2) / (n2 - 1))
    : n1 + n2 - 2;
  const pValue = 2 * (1 - tCdf(Math.abs(t), df));
  const tc = tQuantile(1 - alpha / 2, df);
  return {
    meanControl: m1,
    meanTreatment: m2,
    diff: m2 - m1,
    t,
    df,
    pValue,
    significant: pValue < alpha,
    ci: { lo: m2 - m1 - tc * se, hi: m2 - m1 + tc * se },
  };
}

/* ═══════════════════════ 4. multiple comparisons ═══════════════════════ */

/**
 * Probability of AT LEAST ONE false positive among m independent tests:
 * FWER = 1 − (1−α)^m. At m=20, α=0.05 it is 0.641514 — the familiar "check 20
 * metrics and one is significant by chance".
 *
 * ⚠ Independence is an assumption. Product metrics are correlated, and then
 * the real FWER is BELOW this bound. The number here is an upper estimate for
 * the independent case, and the simulation in the tests runs exactly that
 * case, to compare like with like. The naive sum of marginal probabilities m·α
 * (0.05·20 = 1.0) overstates; the same substitution overstated ARL-based
 * false-alarm rates by 1.73× elsewhere in this project.
 */
export function familywiseErrorRate(m: number, alpha = 0.05): number {
  if (!(m >= 1)) return NaN;
  return 1 - (1 - alpha) ** m;
}

/** Bonferroni threshold: α/m. */
export function bonferroniAlpha(m: number, alpha = 0.05): number {
  if (!(m >= 1)) return NaN;
  return alpha / m;
}

/** Bonferroni: reject H₀ where p < α/m. */
export function bonferroniReject(pValues: readonly number[], alpha = 0.05): boolean[] {
  const thr = bonferroniAlpha(pValues.length, alpha);
  return pValues.map((p) => p < thr);
}

/** Holm (step-down): uniformly more powerful than Bonferroni with the same FWER control. */
export function holmReject(pValues: readonly number[], alpha = 0.05): boolean[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<boolean>(m).fill(false);
  for (let k = 0; k < m; k++) {
    if (order[k]!.p < alpha / (m - k)) out[order[k]!.i] = true;
    else break; // step-down: once one is not rejected, nothing after it is rejected
  }
  return out;
}

/**
 * Benjamini–Hochberg: controls the SHARE OF FALSE discoveries among the
 * rejected (FDR), not the probability of at least one error. Reject p_(k) when
 * p_(k) ≤ k·α/m, up to and including the largest such k.
 *
 * The difference from Bonferroni is substantive: FWER guards against "even
 * one" error and is therefore expensive in power; FDR tolerates an α share of
 * junk among the discoveries and is therefore cheaper. Which to choose depends
 * on the cost of an error, not on taste.
 */
export function benjaminiHochbergReject(pValues: readonly number[], alpha = 0.05): boolean[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<boolean>(m).fill(false);
  let kMax = -1;
  for (let k = 0; k < m; k++) if (order[k]!.p <= ((k + 1) * alpha) / m) kMax = k;
  for (let k = 0; k <= kMax; k++) out[order[k]!.i] = true;
  return out;
}

export interface CorrectionCost {
  /** power without correction */
  powerPlain: number;
  /** power at threshold α/m */
  powerBonferroni: number;
  /** power loss in percentage points */
  lossPp: number;
  /** factor by which the sample must grow to restore the original power */
  sampleSizeFactor: number;
}

/**
 * The COST of a multiplicity correction in power — the part left unsaid by the
 * advice "just divide α by the number of metrics".
 */
export function correctionCost(
  pControl: number, pTreatment: number, nPerArm: number, m: number, alpha = 0.05,
): CorrectionCost {
  const plain = powerProportion(pControl, pTreatment, nPerArm, alpha);
  const corrected = powerProportion(pControl, pTreatment, nPerArm, bonferroniAlpha(m, alpha));
  const delta = Math.abs(pTreatment - pControl);
  const nPlain = sampleSizePerArmProportion(pControl, delta, alpha, plain);
  const nCorrected = sampleSizePerArmProportion(pControl, delta, bonferroniAlpha(m, alpha), plain);
  return {
    powerPlain: plain,
    powerBonferroni: corrected,
    lossPp: (plain - corrected) * 100,
    sampleSizeFactor: nCorrected / nPlain,
  };
}

/* ═══════════════════════ 5. peeking ═══════════════════════ */

/**
 * One run of a sequential test: `looks` evenly spaced checks as data
 * accumulates. The statistic is modelled as Z_k = S_k/√k, where S_k is the sum
 * of k independent standard information increments (the Brownian accumulation
 * model — exactly the one that yields the classic table of repeated
 * significance tests).
 *
 * `driftPerLook` is the effect in units of a standard increment: 0 = no effect
 * (A/A), >0 = a real effect.
 */
export interface SequentialRun {
  /** look number (1-based) at which the threshold was first crossed; null — never crossed */
  stoppedAt: number | null;
  /** value of the statistic at the stop (or at the last look) */
  zAtStop: number;
  /** value of the statistic at the LAST look (what would be seen by waiting to the end) */
  zFinal: number;
}

function standardNormal(rng: () => number): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function runSequentialTest(
  looks: number, driftPerLook: number, rng: () => number, alpha = 0.05,
): SequentialRun {
  const z = zTwoSided(alpha);
  let s = 0;
  let stoppedAt: number | null = null;
  let zAtStop = 0;
  let zk = 0;
  for (let k = 1; k <= looks; k++) {
    s += standardNormal(rng) + driftPerLook;
    zk = s / Math.sqrt(k);
    if (stoppedAt === null && Math.abs(zk) > z) {
      stoppedAt = k;
      zAtStop = zk;
    }
  }
  return { stoppedAt, zAtStop: stoppedAt === null ? zk : zAtStop, zFinal: zk };
}

/**
 * MEASUREMENT of the false-positive rate with `looks` peeks (A/A, no effect).
 * The returned number is a frequency, not a formula: the share of runs that
 * crossed the threshold at least once.
 */
export function simulatePeeking(
  looks: number, runs: number, rng: () => number, alpha = 0.05,
): number {
  let hits = 0;
  for (let r = 0; r < runs; r++) {
    if (runSequentialTest(looks, 0, rng, alpha).stoppedAt !== null) hits++;
  }
  return hits / runs;
}

/**
 * MEASURED table: false-positive rate with K peeks, α=0.05.
 *
 * The numbers come from `simulatePeeking(K, 200000, mulberry32(20260729 + K))`
 * — i.e. from SIMULATION, not a formula. The standard error at 200k runs is
 * ≈0.0008, so the fourth digit is already noise.
 *
 * THE KEY NUMBER: with 30 daily peeks, **28.1%** of runs with no effect at all
 * cross the 5% threshold. That is 5.6 times the declared level.
 *
 * Check against an external source: the classic table of repeated significance
 * tests (Armitage, McPherson & Rowe, JRSS-A 1969) gives 1→0.05, 2→0.083,
 * 3→0.107, 4→0.126, 5→0.142, 10→0.193, 20→0.246. Our measurement differs by at
 * most 0.2 pp at every point — two independent sources of one truth agree.
 */
export const PEEKING_TYPE_I: readonly { looks: number; rate: number }[] = [
  { looks: 1, rate: 0.04979 },
  { looks: 2, rate: 0.08341 },
  { looks: 3, rate: 0.10781 },
  { looks: 4, rate: 0.12781 },
  { looks: 5, rate: 0.14039 },
  { looks: 10, rate: 0.19217 },
  { looks: 15, rate: 0.22656 },
  { looks: 20, rate: 0.24643 },
  { looks: 30, rate: 0.28130 },
  { looks: 50, rate: 0.32304 },
  { looks: 100, rate: 0.37428 },
];

/**
 * False-positive rate with K peeks — interpolation of the MEASURED table
 * (linear in log K: the growth of α with the number of looks is close to
 * logarithmic). Beyond the right edge of the table we extrapolate with the
 * same slope.
 */
export function peekingTypeIRate(looks: number): number {
  if (!(looks >= 1)) return NaN;
  const t = PEEKING_TYPE_I;
  if (looks <= t[0]!.looks) return t[0]!.rate;
  const last = t[t.length - 1]!;
  if (looks >= last.looks) {
    const prev = t[t.length - 2]!;
    const slope = (last.rate - prev.rate) / (Math.log(last.looks) - Math.log(prev.looks));
    return last.rate + slope * (Math.log(looks) - Math.log(last.looks));
  }
  for (let i = 1; i < t.length; i++) {
    const a = t[i - 1]!;
    const b = t[i]!;
    if (looks <= b.looks) {
      const w = (Math.log(looks) - Math.log(a.looks)) / (Math.log(b.looks) - Math.log(a.looks));
      return a.rate + w * (b.rate - a.rate);
    }
  }
  return last.rate;
}

/**
 * How many times peeking inflates the declared significance level.
 * With 30 daily looks and a nominal 5% it is ≈5.6×.
 */
export function peekingInflation(looks: number, alpha = 0.05): number {
  return peekingTypeIRate(looks) / alpha;
}

/* ═══════════════════════ 6. honest data generation ═══════════════════════ */

/**
 * Bernoulli sample: `n` independent draws with probability `p`.
 *
 * Up to n=2000 we draw HONESTLY, one draw per observation. This is essential
 * for anti-circularity: if the number of successes were generated by a normal
 * approximation, the simulation would share an assumption with the formula
 * under test and "confirm" it tautologically. Above 2000 a normal
 * approximation is used (documented); the power checks in the tests stay
 * below that threshold.
 */
export function binomialSample(n: number, p: number, rng: () => number): number {
  if (!(n > 0)) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return n;
  if (n <= 2000) {
    let k = 0;
    for (let i = 0; i < n; i++) if (rng() < p) k++;
    return k;
  }
  const m = n * p;
  const s = Math.sqrt(n * p * (1 - p));
  return Math.min(n, Math.max(0, Math.round(m + s * standardNormal(rng))));
}

/**
 * MEASUREMENT of power: `runs` honest A/B runs with a KNOWN truth, and the
 * share of those where the test declared significance.
 *
 * With pTreatment = pControl this measures the FALSE-positive rate (it should
 * come out ≈α; a deviation is a finding about the quality of the normal
 * approximation, not a reason to adjust the tolerance).
 */
export function simulatePowerProportion(
  pControl: number, pTreatment: number, nPerArm: number,
  runs: number, rng: () => number, alpha = 0.05,
): number {
  let hits = 0;
  for (let r = 0; r < runs; r++) {
    const xc = binomialSample(nPerArm, pControl, rng);
    const xt = binomialSample(nPerArm, pTreatment, rng);
    if (proportionZTest(xc, nPerArm, xt, nPerArm, alpha).significant) hits++;
  }
  return hits / runs;
}

/** Lognormal parameters from a given mean and cv. */
export function lognormalParams(meanValue: number, cv: number): { mu: number; sigma: number } {
  const s2 = Math.log(1 + cv * cv);
  return { mu: Math.log(meanValue) - s2 / 2, sigma: Math.sqrt(s2) };
}

/** Theoretical quantile of a lognormal with the given mean and cv. */
export function lognormalQuantile(meanValue: number, cv: number, q: number): number {
  const { mu, sigma } = lognormalParams(meanValue, cv);
  return Math.exp(mu + sigma * normInv(q));
}

/** Sample from a lognormal with the given mean and cv. */
export function sampleLognormal(
  meanValue: number, cv: number, n: number, rng: () => number,
): number[] {
  const { mu, sigma } = lognormalParams(meanValue, cv);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) out[i] = Math.exp(mu + sigma * standardNormal(rng));
  return out;
}

/* ═══════════════════════ 6b. the "body versus tail" scenario ═══════════════════════ */

/**
 * Scenario of a change that moves the BODY and the TAIL in OPPOSITE directions:
 * a share `missShare` of observations gets an additive `penalty` (cache miss,
 * retry, timeout), the rest are sped up by a factor of `bodyFactor`.
 */
export interface TailScenario {
  bodyFactor: number;
  missShare: number;
  penalty: number;
}

/**
 * Picks `bodyFactor` so that the MEAN does not change at all:
 *   (1−q)·f·m + q·(m + c) = m  ⇒  f = (1 − q·(1 + c/m)) / (1 − q).
 *
 * ⚠ MEASUREMENT REFUTED THE OBVIOUS SETUP. The first version built the
 * mean-vs-p95 divergence through MULTIPLICATIVE tail contamination (5% of
 * observations ×2.5). No divergence appeared: at cv≈2 such contamination
 * raises the mean (+7.6%) and p95 (+8.2%) almost EQUALLY — both tests say the
 * same thing and both are equally blind. A heavy tail alone does not separate
 * the mean from the quantile.
 *
 * Only a DISPROPORTIONATE change separates them: the body one way, the tail
 * the other. This is exactly the cache/retry pattern — "the median improved by
 * 35%, p95 grew 1.5×, the mean did not move". Measured: at q=0.08, c=5·m the
 * true mean is ×1.001, the median ×0.65, p95 ×1.49; the t-test on means
 * declares a change in 6% of runs (i.e. at noise level), the p95 comparison
 * in 60%.
 */
export function compensatedTailScenario(
  missShare: number, penaltyInMeans: number, meanValue = 1,
): TailScenario {
  if (!(missShare > 0 && missShare < 1)) throw new Error('compensatedTailScenario: q в (0,1)');
  const c = penaltyInMeans * meanValue;
  return {
    bodyFactor: (1 - missShare * (1 + c / meanValue)) / (1 - missShare),
    missShare,
    penalty: c,
  };
}

/** Applies the scenario to a sample: misses get the additive penalty, the rest get the multiplier. */
export function applyTailScenario(
  base: readonly number[], sc: TailScenario, rng: () => number,
): number[] {
  return base.map((x) => (rng() < sc.missShare ? x + sc.penalty : x * sc.bodyFactor));
}

/* ═══════════════════════ 7. tail versus mean ═══════════════════════ */

export interface TailVsMeanResult {
  meanControl: number;
  meanTreatment: number;
  /** p-value of Welch's t-test on the MEANS */
  meanPValue: number;
  meanSaysChange: boolean;
  p95Control: number;
  p95Treatment: number;
  /** ratio of the treatment p95 to the control p95 */
  p95Ratio: number;
  /** bootstrap interval of the p95 ratio */
  p95RatioCi: Interval;
  tailSaysChange: boolean;
  /** the conclusions from the mean and from the tail CONTRADICT each other */
  disagree: boolean;
}

/**
 * Compares two samples from TWO different angles: the mean (Welch's t-test)
 * and the tail (p95 ratio with a bootstrap interval).
 *
 * Why this is not pedantry: a user waits for a response, not for the mean
 * response. A change where the mean time did not move but p95 doubled is a
 * degradation that the t-test on means will call "no effect". And conversely:
 * at cv≈2 the mean fluctuates so much that a "significant" shift of the mean
 * may change nothing in what the user feels.
 *
 * The p95-ratio interval is a bootstrap (both groups resampled independently),
 * because there is no analytic interval for a ratio of quantiles under an
 * unknown distribution.
 */
export function compareTailAndMean(
  control: readonly number[], treatment: readonly number[],
  rng: () => number, opts: { alpha?: number; resamples?: number } = {},
): TailVsMeanResult {
  const alpha = opts.alpha ?? 0.05;
  const B = opts.resamples ?? 800;
  const w = welchTTest(control, treatment, alpha);
  const p95a = quantileUnsorted(control, 0.95);
  const p95b = quantileUnsorted(treatment, 0.95);
  const n1 = control.length;
  const n2 = treatment.length;
  const ratios: number[] = [];
  const bufA = new Array<number>(n1);
  const bufB = new Array<number>(n2);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < n1; i++) bufA[i] = control[Math.floor(rng() * n1) % n1]!;
    for (let i = 0; i < n2; i++) bufB[i] = treatment[Math.floor(rng() * n2) % n2]!;
    const ra = quantileUnsorted(bufA, 0.95);
    const rb = quantileUnsorted(bufB, 0.95);
    if (ra > 0 && Number.isFinite(rb)) ratios.push(rb / ra);
  }
  ratios.sort((a, b) => a - b);
  const ci: Interval = ratios.length > 1
    ? { lo: quantileUnsorted(ratios, alpha / 2), hi: quantileUnsorted(ratios, 1 - alpha / 2) }
    : { lo: NaN, hi: NaN };
  const tailSaysChange = Number.isFinite(ci.lo) && Number.isFinite(ci.hi)
    && (ci.lo > 1 || ci.hi < 1);
  return {
    meanControl: w.meanControl,
    meanTreatment: w.meanTreatment,
    meanPValue: w.pValue,
    meanSaysChange: w.significant,
    p95Control: p95a,
    p95Treatment: p95b,
    p95Ratio: p95a > 0 ? p95b / p95a : NaN,
    p95RatioCi: ci,
    tailSaysChange,
    disagree: w.significant !== tailSaysChange,
  };
}

/* ═══════════════════════ 8. significant ≠ profitable ═══════════════════════ */

export interface AbEconomics {
  /** visitors per period (after rollout: both groups combined, i.e. all traffic) */
  visitorsPerPeriod: number;
  /** revenue per conversion */
  revenuePerConversion: number;
  /** one-off implementation cost (a positive number) */
  implementationCost: number;
  /** fixed cost per period after the rollout */
  costPerPeriod: number;
  /** horizon in periods */
  horizonPeriods: number;
  /** discount rate per period */
  discountRate: number;
}

export type AbBusinessVerdict = 'ship' | 'no-ship' | 'inconclusive';

export interface AbBusinessCase {
  /** NPV at the POINT estimate of the effect — the number people usually stop at */
  npvPoint: number;
  /** NPV at the pessimistic bound of the effect interval */
  npvLo: number;
  /** NPV at the optimistic bound */
  npvHi: number;
  /** payback at the point estimate, in periods (Infinity — never pays back) */
  paybackPeriods: number;
  /**
   * `ship` — profitable even at the pessimistic bound;
   * `no-ship` — loss-making even at the optimistic bound;
   * `inconclusive` — the sign of NPV changes inside the interval; there is not
   * enough data for an ECONOMIC conclusion (as opposed to a statistical one).
   */
  verdict: AbBusinessVerdict;
}

function npvOfLift(absoluteLift: number, econ: AbEconomics): number {
  const perPeriod = absoluteLift * econ.visitorsPerPeriod * econ.revenuePerConversion
    - econ.costPerPeriod;
  const flows: number[] = [-econ.implementationCost];
  for (let t = 0; t < econ.horizonPeriods; t++) flows.push(perPeriod);
  return npv(econ.discountRate, flows);
}

/**
 * Economic verdict on an A/B test.
 *
 * The key point: the decision is checked at the BOUNDS of the effect interval,
 * not at the point estimate (a recommendation must hold at the edges of the
 * measurement). A significant effect with NPV<0 at the optimistic bound means
 * "do not ship", however many stars stand next to the p-value.
 */
export function abBusinessCase(
  lift: { point: number; lo: number; hi: number }, econ: AbEconomics,
): AbBusinessCase {
  const npvPoint = npvOfLift(lift.point, econ);
  const npvLo = npvOfLift(lift.lo, econ);
  const npvHi = npvOfLift(lift.hi, econ);
  const perPeriod = lift.point * econ.visitorsPerPeriod * econ.revenuePerConversion
    - econ.costPerPeriod;
  const flows: number[] = [-econ.implementationCost];
  for (let t = 0; t < econ.horizonPeriods; t++) flows.push(perPeriod);
  const pb = cashFlowPayback(flows, econ.discountRate);
  const verdict: AbBusinessVerdict = npvLo > 0 ? 'ship' : npvHi < 0 ? 'no-ship' : 'inconclusive';
  return { npvPoint, npvLo, npvHi, paybackPeriods: pb.periods, verdict };
}
