/**
 * Non-stationary demand: the pointwise stationary approximation (PSA) and ITS LIMIT.
 *
 * The main thing to understand about this file: there is NO reference here.
 * Kingman, Sakasegawa, Erlang C are stationary formulas. With λ(t) they stop
 * being the truth and must not replace a measurement. PSA is an approximation
 * with a measured domain of validity; everything it returns is marked as an
 * approximation. The truth in the non-stationary regime is DES with
 * replications (`@ops/core`).
 *
 * Why the module does not know the `RateProfile` type from `@ops/core`: it takes
 * λ as a plain function `(t) => number`. This keeps analytic independent of the
 * engine, so "closed form vs simulation" stays a comparison of two independent codes.
 *
 * Source of the method: Green, Kolesar & Whitt, "Coping with Time-Varying Demand
 * When Setting Staffing Requirements" (POM 2007) — PSA/SIPP and where they fail.
 */

/** Arrival rate function λ(t) ≥ 0. */
export type RateFn = (t: number) => number;

/**
 * Stationary Wq of M/M/c at the INSTANTANEOUS rate λ.
 * Returns `Infinity` for ρ ≥ 1 — this is not a "computation error" but the PSA
 * answer itself: the approximation cannot describe a temporary overload. A real
 * system with ρ(t) > 1 over part of the period lives on just fine (measured: DES
 * gives a finite Wq where PSA gives ∞), so `Infinity` here signals "PSA does not apply".
 */
export function pointwiseStationaryWq(lambda: number, mu: number, c: number): number {
  if (!(mu > 0)) throw new Error(`pointwiseStationaryWq: μ должно быть > 0, получено ${mu}`);
  if (!(Number.isInteger(c) && c >= 1)) throw new Error(`pointwiseStationaryWq: c — целое ≥ 1, получено ${c}`);
  if (!(lambda >= 0)) throw new Error(`pointwiseStationaryWq: λ ≥ 0, получено ${lambda}`);
  if (lambda === 0) return 0;
  const a = lambda / mu;
  const rho = a / c;
  if (rho >= 1) return Number.POSITIVE_INFINITY;
  // Erlang C normalised by the last term (same arithmetic as in queues.ts: a direct
  // a^n/n! overflows). The duplication is deliberate: the module must stay
  // independent of the stationary reference, or the cross-check becomes circular.
  let r = 1;
  let sum = 0;
  for (let n = c; n >= 1; n--) {
    r = (r * n) / a;
    sum += r;
  }
  const pWait = 1 / (1 + (1 - rho) * sum);
  return pWait / (c * mu - lambda);
}

/** Stationary Lq at the instantaneous λ (for comparison with a telemetry series). */
export function pointwiseStationaryLq(lambda: number, mu: number, c: number): number {
  const wq = pointwiseStationaryWq(lambda, mu, c);
  return wq === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : lambda * wq;
}

/** Numerical integral (composite Simpson's rule) — an independent route to Λ(a,b). */
export function integrateNumeric(f: RateFn, a: number, b: number, panels = 2000): number {
  if (!(b >= a)) throw new Error(`integrateNumeric: требуется b ≥ a, получено a=${a}, b=${b}`);
  if (b === a) return 0;
  const n = panels % 2 === 0 ? panels : panels + 1; // Simpson's rule needs an even number of panels
  const h = (b - a) / n;
  let s = f(a) + f(b);
  for (let i = 1; i < n; i++) s += (i % 2 === 1 ? 4 : 2) * f(a + i * h);
  return (s * h) / 3;
}

export interface PsaResult {
  /**
   * Waiting time AVERAGED OVER CUSTOMERS: ∫λ(t)·Wq(λ(t))dt / ∫λ(t)dt.
   * This is the quantity the simulator computes (`StationMetrics.Wq` is a mean
   * over jobs). A plain TIME average would give a systematically different
   * number: there are more jobs where λ is higher, and waiting is higher there too.
   */
  wqPerCustomer: number;
  /** The same, averaged over time — for comparison with telemetry series. */
  wqPerTime: number;
  /** Mean rate λ̄ over the window. */
  meanLambda: number;
  /** Maximum instantaneous utilisation ρ(t) = λ(t)/(c·μ) on the grid. */
  peakRho: number;
  /** true if ρ(t) ≥ 1 anywhere → PSA returns ∞ and DOES NOT APPLY. */
  saturated: boolean;
}

/**
 * PSA on the window [t0, t1]: apply the stationary formula to the instantaneous λ(t).
 * The grid is the midpoints of `panels` equal segments (midpoint rule: it never
 * touches the window ends, where a periodic profile has a seam).
 */
export function psaWindow(lambda: RateFn, mu: number, c: number, t0: number, t1: number, panels = 4000): PsaResult {
  if (!(t1 > t0)) throw new Error(`psaWindow: требуется t1 > t0, получено t0=${t0}, t1=${t1}`);
  if (!(Number.isInteger(panels) && panels >= 2)) throw new Error(`psaWindow: panels — целое ≥ 2, получено ${panels}`);
  const dt = (t1 - t0) / panels;
  let num = 0;
  let den = 0;
  let timeSum = 0;
  let peakRho = 0;
  let saturated = false;
  for (let i = 0; i < panels; i++) {
    const t = t0 + (i + 0.5) * dt;
    const l = lambda(t);
    if (!(l >= 0)) throw new Error(`psaWindow: λ(${t}) = ${l} — интенсивность должна быть ≥ 0`);
    const rho = l / (c * mu);
    if (rho > peakRho) peakRho = rho;
    if (rho >= 1) saturated = true;
    const wq = pointwiseStationaryWq(l, mu, c);
    num += l * wq;
    den += l;
    timeSum += wq;
  }
  return {
    wqPerCustomer: den > 0 ? num / den : 0,
    wqPerTime: timeSum / panels,
    meanLambda: den / panels,
    peakRho,
    saturated,
  };
}

/**
 * M/M/1 relaxation time (order of magnitude): τ_rel ≈ τ / (1 − √ρ)².
 * This is the time scale over which the queue APPROACHES its steady state after
 * a load change. PSA silently assumes this scale is zero.
 */
export function relaxationTime(rho: number, meanServiceTime: number): number {
  if (!(meanServiceTime > 0)) throw new Error(`relaxationTime: τ > 0, получено ${meanServiceTime}`);
  if (!(rho >= 0 && rho < 1)) throw new Error(`relaxationTime: требуется 0 ≤ ρ < 1, получено ${rho}`);
  const d = 1 - Math.sqrt(rho);
  return meanServiceTime / (d * d);
}

/**
 * MEASURED limit of PSA validity for the REFERENCE scenario `PSA_REF`:
 * the "wave period / service time" ratio below which the error exceeds 10 %.
 *
 * `PSA_REF` = sine with λ̄=0.6, amplitude 0.3 (ρ(t) swings 0.30…0.90), M/M/1, τ=1.
 * Measurement (R=32, window ≥16 periods): P/τ=400 → +22.5 %, 800 → +15.1 %,
 * 1200 → +12.5 %, 1600 → +9.4 %, 4000 → +2.0 %. The 10 % threshold ≈ **P/τ 1400**.
 *
 * This is NOT a universal constant. Neighbouring scenarios spread over almost an
 * order of magnitude (see `PSA_BOUNDARY_MEASUREMENTS`): at half the amplitude the
 * threshold drops below 400, at ρ̄=0.8 it goes beyond 2000. Using this number as
 * "a rule for any system" is a mistake.
 */
export const PSA_PERIOD_OVER_SERVICE_10PCT = 1400;

/** One boundary measurement: scenario → the P/τ at which the PSA error falls to 10 %. */
export interface PsaBoundaryMeasurement {
  label: string;
  meanLambda: number;
  amplitude: number;
  /** ρ(t) at the trough and at the peak of the wave */
  rhoRange: [number, number];
  /**
   * P/τ at which the PSA error crosses 10 % from above.
   * `Infinity` — PSA does not apply at ANY period (ρ(t) reaches 1).
   */
  periodOverServiceAt10pct: number;
}

/**
 * Table of measurements: why there is no single constant. The numbers come from
 * DES runs (M/M/1, τ=1, sine), see `packages/core/src/nonstationary.test.ts`.
 * Kept in code, not only in prose: an approximation must be pinned by a NUMBER
 * in a test, otherwise it is "documented" and forgotten.
 */
export const PSA_BOUNDARY_MEASUREMENTS: readonly PsaBoundaryMeasurement[] = [
  { label: 'PSA_REF', meanLambda: 0.6, amplitude: 0.3, rhoRange: [0.3, 0.9], periodOverServiceAt10pct: 1400 },
  { label: 'мягкая волна', meanLambda: 0.6, amplitude: 0.15, rhoRange: [0.45, 0.75], periodOverServiceAt10pct: 400 },
  { label: 'высокая загрузка', meanLambda: 0.8, amplitude: 0.15, rhoRange: [0.65, 0.95], periodOverServiceAt10pct: 2200 },
  { label: 'пик достаёт до 1', meanLambda: 0.6, amplitude: 0.45, rhoRange: [0.15, 1.05], periodOverServiceAt10pct: Number.POSITIVE_INFINITY },
];

/**
 * How many times the wave period exceeds the queue's relaxation time.
 *
 * Intended as a universal criterion "PSA applies if the ratio is large". The
 * measurement did NOT confirm this: at the 10 % boundary the ratio was ≈71
 * (PSA_REF), ≈24 (high load) and <20 (mild wave) — a 3.5× spread. So the value
 * is kept as an ORDER-of-magnitude estimate, not a criterion: no threshold
 * common to all scenarios (in units of service time) was found by measurement.
 */
export function psaQuasiStaticRatio(period: number, rhoMean: number, meanServiceTime: number): number {
  if (!(period > 0)) throw new Error(`psaQuasiStaticRatio: период > 0, получено ${period}`);
  return period / relaxationTime(rhoMean, meanServiceTime);
}
