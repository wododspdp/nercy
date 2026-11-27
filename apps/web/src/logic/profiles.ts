import type { SimOpts } from './simulate-task.js';

/** Visible run: the player's debugging (R=20, no jitter). */
export const VISIBLE: SimOpts = { seed: 20_250_722, R: 20, warmup: 1_000, horizon: 8_000, jitter: 0 };

/**
 * Hidden "Submit" run: λ jitter ±10%, its own seed.
 *
 * THE WINDOW WAS WIDENED AND THE NUMBER OF REPLICATIONS REDUCED.
 * It used to be R=100, warmup 1 000, horizon 8 000 — and on a heavy tail the verdict was wrong.
 * The cause is not the interval estimator but the WINDOW LENGTH: per-replication p95 on a
 * short run is biased downward, and replications do not cure that — they suppress noise, while
 * bias is suppressed by length (exactly what `runlength.ts` is about). A hundred short
 * runs narrow the interval around a biased point, and it covers the truth less and
 * less often: coverage DROPS as R grows.
 *
 * MEASUREMENT at an EQUAL compute budget (scene — one station, lognormal cv=4, ρ=0.8;
 * truth 149.9 from a run with H=400 000; T=60 independent sets; median of the point):
 *
 *   R=100, window 1 000/8 000   bias −12.1 %   coverage 53.3 %   604 ms/set
 *   R= 25, window 2 000/32 000  bias  +1.5 %   coverage 95.0 %   685 ms/set
 *
 * On light scenes the trade does no harm either, it calibrates: ρ=0.85 cv=1.5 goes from 100 %
 * (the interval was wider than needed) to 95.0 %, exponential ρ=0.6 — from
 * 85.0 % to 93.3 %. The price of the trade is +13 % time, not fourfold: window
 * length was bought with the number of replications, not with extra compute.
 *
 * VISIBLE stays short ON PURPOSE: it is the player's debug run, where
 * response speed matters more. Its heavy-tail bias is not cured, and the
 * screen says so next to the interval.
 */
/*
 * R=20, NOT 25. The verdict is computed from the SHARE of
 * replications that met the SLO (`passRate` = k/R), and the task threshold is 0.9.
 * At R=25 the grid step is 0.04 and the value 0.90 is UNREACHABLE: the nearest above is
 * 23/25 = 0.92. So the pass threshold would silently tighten from 0.90 to 0.92 — for
 * all tasks at once and without a single line about it. At R=20 the grid is 0.05, and 18/20
 * gives exactly 0.90.
 * As a side effect the window became CHEAPER than before: 20 × 34 000 = 680 000 time units
 * versus 100 × 9 000 = 900 000.
 */
export const HIDDEN: SimOpts = { seed: 8_675_309, R: 20, warmup: 2_000, horizon: 32_000, jitter: 0.1 };

/**
 * Predict "Submit prediction": a seed SEPARATE from VISIBLE (practice). Otherwise the practice
 * run (VISIBLE) would reveal THE SAME p95 as the graded one — and the player would copy it
 * instead of predicting. Different seeds → the practice p95 is only an approximation of the graded one.
 */
export const PREDICT: SimOpts = { seed: 424_242, R: 20, warmup: 1_000, horizon: 8_000, jitter: 0 };
