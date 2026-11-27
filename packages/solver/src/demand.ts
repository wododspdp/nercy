import { mulberry32, type Rng } from '@ops/core';
import type { DemandSpec } from '@ops/tasks';

/**
 * DemandDSL behaviour: generates an observed demand series from a DemandSpec.
 * The TRUTH (the deterministic pattern level(t)) stays with the engine — only the
 * noisy actual goes out; the player infers the pattern and forecasts. Piecewise-constant
 * λ / trend / weekly seasonality (profile + sinusoid) / spikes (marketing events).
 */

/** Standard normal (Box–Muller) from the RNG. */
function normal(rng: Rng): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Base level: piecewise-constant (segments) ∨ trend (base+slope·t) ∨ 1. */
function baseLevel(spec: DemandSpec, t: number): number {
  if (spec.segments && spec.segments.length > 0) {
    let lvl = spec.segments[0]!.lambda;
    for (const seg of spec.segments) if (t >= seg.from) lvl = seg.lambda;
    return lvl;
  }
  if (spec.trend) return spec.trend.base + spec.trend.slope * t;
  return 1;
}

/** Seasonal multiplier: weekly profile × (1 + sinAmp·sin(2πt/sinPeriod)). */
function seasonalMult(spec: DemandSpec, t: number): number {
  let m = 1;
  const s = spec.seasonal;
  if (s?.weekly && s.weekly.length > 0) m *= s.weekly[t % s.weekly.length]!;
  if (s?.sinAmp && s.sinPeriod) m *= 1 + s.sinAmp * Math.sin((2 * Math.PI * t) / s.sinPeriod);
  return m;
}

export interface DemandSeries {
  /** noisy observed demand (exposed to the player) */
  actual: number[];
  /** deterministic true pattern (kept by the engine; the UI hides it until the debrief) */
  truthLevel: number[];
}

/** Generates a series of length horizon. Deterministic in seed. */
export function demandSeries(spec: DemandSpec, horizon: number, seed: number): DemandSeries {
  const rng = mulberry32(seed);
  const actual: number[] = [];
  const truthLevel: number[] = [];
  const cv = spec.cv ?? 1;
  for (let t = 0; t < horizon; t++) {
    let level = baseLevel(spec, t) * seasonalMult(spec, t);
    for (const sp of spec.spikes ?? []) if (t === sp.at) level += sp.magnitude;
    truthLevel.push(level);
    const noisy = level * (1 + cv * 0.15 * normal(rng)); // mild multiplicative noise
    actual.push(Math.max(0, noisy));
  }
  return { actual, truthLevel };
}
