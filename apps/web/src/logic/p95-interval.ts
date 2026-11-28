/**
 * p95 ESTIMATE ACROSS REPLICATIONS AND HONEST BOUNDS AROUND IT.
 *
 * ── What this interval covers and what it does NOT ───────────────────────────
 *
 * This is a t-interval on the MEAN of per-replication p95 values. Its target is
 * μ_R = E[p95 of one replication of THE SAME length], not the stationary p95 of
 * the system. The gap between μ_R and the stationary truth is the BIAS of a short
 * run, and replications do not cure it: they suppress noise, while bias is
 * suppressed by window length (`runlength.ts`, MSER/Welch — stated there too).
 *
 * MEASUREMENT (200 independent sets per scene, product window warmup 1 000 /
 * horizon 8 000 — the one set in `profiles.ts`; the scene is a single station,
 * service `mean` 1, λ sets ρ):
 *
 *   scene                     R     coverage of μ_R  coverage of TRUTH  half-width
 *   exp ρ=0.6 (truth 7.49,      5       89.5 %          91.5 %           0.69
 *   closed form W·ln20)        20       96.0 %          96.0 %           0.29
 *                             100       95.5 %          95.5 %           0.12
 *   ρ=0.85 cv=1.5               5       90.5 %          91.0 %          13.38
 *   (truth 34.61,              20       91.0 %          91.5 %           5.50
 *   long run H=400 000)       100       94.0 %          94.0 %           2.47
 *   cv=4 ρ=0.8                  5       83.5 %          79.0 %         103.21
 *   (truth 143.80,             20       84.5 %          76.0 %          46.80
 *   long run H=400 000)       100       87.5 %          70.5 %          21.26
 *
 * How to read it. The window bias in the first two scenes is negligible (+0.1 %
 * and +0.7 %), and coverage of the truth practically matches the nominal level.
 * On a heavy tail the window underestimates, and coverage of the TRUTH DROPS AS R
 * GROWS. That is expected: replications narrow the interval around a biased
 * point, so it reaches the truth less and less often.
 *
 * THIS FINDING IS ALREADY APPLIED TO THE VERDICT.
 * Since the bias is cured by window length, not by the estimator, the HIDDEN
 * grading profile was switched from 100 short runs to 25 long ones at an EQUAL
 * compute budget: on a heavy tail the bias went −12.1 % → +1.5 %, coverage
 * 53 % → 95 %, at +13 % run time (measurement and mutation lock —
 * `hidden-window-coverage.test.ts`; rationale — in `profiles.ts`).
 *
 * The table above was taken on the OLD window and is kept as is: it explains WHY
 * the profile was changed. The player's debug run (VISIBLE) deliberately stayed
 * short — response speed matters more there, and its heavy-tail bias is not
 * cured. So the on-screen caveat remains true and necessary.
 *
 * Separately: even for ITS OWN target the t-interval falls short of 95 % on a
 * heavy tail (83…88 %) — the per-replication p95 distribution is strongly
 * right-skewed. That is why the screen says "NOMINAL 95 %", not "95 %".
 *
 * Hence the product rule: next to the interval the screen SHOWS A CAVEAT that it
 * measures spread BETWEEN replications and does not cure short-run bias.
 * The lock on that caveat is in `p95-line-view.test.ts`; the lock on the coverage
 * and bias numbers is in `p95-interval.test.ts`.
 *
 * ── Degradations that used to reach the screen ───────────────────────────────
 *
 * Three were reproduced by rendering: R=1 → `[NaN; NaN]`, R=3 → a NEGATIVE lower
 * bound (17 of 150 measurements at ρ=0.85/cv=1.5), a replication with no
 * departures → `p95 NaN` across the whole summary. A negative bound is not
 * exotic: in the measurement above at R=5 it had to be clamped in 38 cases of
 * 200 at cv=4 and in 2 of 200 at ρ=0.85/cv=1.5. Time cannot be negative, and
 * "no interval" is not the same as "interval [NaN; NaN]". Here both cases are
 * named by a field rather than left silent.
 */
import { confidenceIntervalT } from '@ops/analytic';

/** Confidence level. The number lives HERE and must reach the SCREEN, not a `title`. */
export const P95_CI_LEVEL = 0.95;

export interface P95Estimate {
  /** mean over USABLE replications; NaN if there are none */
  p95: number;
  /** SD between usable replications (same semantics as `acrossReps`) */
  sd: number;
  /** bounds; both `NaN` — the interval is undefined (fewer than 2 usable) */
  ci: { lo: number; hi: number };
  /** how many replications were requested */
  replications: number;
  /** how many of them returned a FINITE p95 (the rest had no departures) */
  usable: number;
  /** confidence level (`P95_CI_LEVEL`) */
  level: number;
  /** the lower bound would have been negative and was clamped at zero */
  clampedAtZero: boolean;
}

/**
 * Mean p95 across replications plus a t-interval around it.
 *
 * Non-finite replications (a replication nobody departed from) are DROPPED, but
 * not silently: their count is visible as `replications − usable`, and the screen
 * must show it. Silent dropping would turn "nothing to measure on" into an
 * ordinary number.
 */
export function p95Estimate(perRep: readonly number[]): P95Estimate {
  const replications = perRep.length;
  const xs = perRep.filter((x) => Number.isFinite(x));
  const usable = xs.length;
  const base = { replications, usable, level: P95_CI_LEVEL, clampedAtZero: false };

  if (usable === 0) return { ...base, p95: NaN, sd: NaN, ci: { lo: NaN, hi: NaN } };

  let s = 0;
  for (const x of xs) s += x;
  const m = s / usable;
  // one replication: there is a mean but no spread — the interval is undefined
  if (usable < 2) return { ...base, p95: m, sd: 0, ci: { lo: NaN, hi: NaN } };

  let v = 0;
  for (const x of xs) v += (x - m) * (x - m);
  const sd = Math.sqrt(v / (usable - 1));

  const raw = confidenceIntervalT(xs);
  /*
   * CLAMP AT ZERO. With few replications t·SE easily exceeds the mean itself,
   * and the screen used to show "[-3.2; 71.0]". A negative flow time is impossible
   * for any spread — it is an arithmetic artifact, not an estimate, and must not
   * be shown as a bound. The clamp is NOT hidden: `clampedAtZero` means "so little
   * data that the interval ran into physics".
   */
  const clampedAtZero = raw.lo < 0;
  return {
    ...base,
    p95: m,
    sd,
    ci: { lo: clampedAtZero ? 0 : raw.lo, hi: raw.hi },
    clampedAtZero,
  };
}

/**
 * Whether the "difference from SLO is not proven" caveat is needed.
 *
 * The earlier condition `hi > slo && p95 <= slo` was ONE-SIDED — only a run that
 * "passed" got the caveat. The scene "point above SLO but the interval covers
 * SLO" stayed silent, although "failed" is just as unproven there.
 * Indistinguishability is symmetric: it means SLO lies INSIDE the interval.
 */
export function undecidedAgainstSlo(ci: { lo: number; hi: number }, slo: number): boolean {
  if (!Number.isFinite(ci.lo) || !Number.isFinite(ci.hi)) return false;
  return ci.lo <= slo && slo <= ci.hi;
}
