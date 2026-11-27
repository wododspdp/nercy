import { mulberry32, type Rng } from '@ops/core';
import type { DemandSpec } from '@ops/tasks';

/**
 * Поведение DemandDSL (Ф11): генерит ряд наблюдаемого спроса из DemandSpec.
 * ИСТИНУ (детерминированный паттерн level(t)) держит движок — наружу идёт зашумлённый
 * actual, игрок инферит паттерн и прогнозирует. Кусочно-постоянная λ / тренд /
 * недельная сезонность (профиль + синусоида) / всплески (маркетинг-события).
 */

/** Стандартная нормаль (Box–Muller) из RNG. */
function normal(rng: Rng): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Базовый уровень: кусочно-постоянный (segments) ∨ тренд (base+slope·t) ∨ 1. */
function baseLevel(spec: DemandSpec, t: number): number {
  if (spec.segments && spec.segments.length > 0) {
    let lvl = spec.segments[0]!.lambda;
    for (const seg of spec.segments) if (t >= seg.from) lvl = seg.lambda;
    return lvl;
  }
  if (spec.trend) return spec.trend.base + spec.trend.slope * t;
  return 1;
}

/** Сезонный множитель: недельный профиль × (1 + sinAmp·sin(2πt/sinPeriod)). */
function seasonalMult(spec: DemandSpec, t: number): number {
  let m = 1;
  const s = spec.seasonal;
  if (s?.weekly && s.weekly.length > 0) m *= s.weekly[t % s.weekly.length]!;
  if (s?.sinAmp && s.sinPeriod) m *= 1 + s.sinAmp * Math.sin((2 * Math.PI * t) / s.sinPeriod);
  return m;
}

export interface DemandSeries {
  /** зашумлённый наблюдаемый спрос (наружу игроку) */
  actual: number[];
  /** детерминированный истинный паттерн (движок держит; UI не показывает до разбора) */
  truthLevel: number[];
}

/** Генерит ряд длиной horizon. Детерминирован по seed. */
export function demandSeries(spec: DemandSpec, horizon: number, seed: number): DemandSeries {
  const rng = mulberry32(seed);
  const actual: number[] = [];
  const truthLevel: number[] = [];
  const cv = spec.cv ?? 1;
  for (let t = 0; t < horizon; t++) {
    let level = baseLevel(spec, t) * seasonalMult(spec, t);
    for (const sp of spec.spikes ?? []) if (t === sp.at) level += sp.magnitude;
    truthLevel.push(level);
    const noisy = level * (1 + cv * 0.15 * normal(rng)); // мягкий мультипликативный шум
    actual.push(Math.max(0, noisy));
  }
  return { actual, truthLevel };
}
