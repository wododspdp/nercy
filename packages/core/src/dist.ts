import type { Rng } from './rng.js';

/**
 * Time distributions. exponential is needed for the Markovian cases (M/M/1, Erlang C, the Kingman
 * baseline), lognormal is the default working shape (mean + CV), deterministic is the degenerate case.
 */
export type Dist =
  | { kind: 'exponential'; mean: number }
  | { kind: 'lognormal'; mean: number; cv: number }
  /**
   * Gamma by mean and cv — the shape used by queueing calculators. At cv = 1 it is EXACTLY the
   * exponential (Erlang C/A, M/M/c are exact), at cv = 1/√k — Erlang-k, at cv = 0 — exactly `mean`.
   * A lognormal with the same mean + cv pair is a different shape (fewer short values, longer tail): the
   * queueing delay differs (measured: M/M/3 at ρ=0.73 — 12% below Erlang), so the shape is chosen
   * explicitly rather than silently.
   */
  | { kind: 'gamma'; mean: number; cv: number }
  /**
   * Weibull by mean and cv (shape k from cv, scale from the mean). A common shape for repair, setup and
   * time-to-failure: at cv = 1 exactly the exponential, at cv < 1 a lighter tail, at cv > 1 (k < 1) a heavy
   * tail and a crowd of short values. One RNG draw (inverse CDF).
   */
  | { kind: 'weibull'; mean: number; cv: number }
  /**
   * EMPIRICAL time shape from log quantiles. `points` are `[q, x]` from q = 0 to q = 1; the inverse CDF is
   * linear interpolation (as for the shift `EmpiricalDist`). The points define the SHAPE, `mean` the scale:
   * a sampled x is multiplied by mean / (mean of the points). That way the lever "work 20% faster"
   * (`mean·k`) stays a lever, and the log's tail (share > 12 h) is not replaced by a lognormal tail. The
   * support is bounded to [x₀, x_max]·scale — time never exceeds the log maximum. One RNG draw.
   */
  | { kind: 'quantiles'; mean: number; points: Array<[number, number]> }
  | { kind: 'deterministic'; mean: number };

/** Gamma(shape a ≥ 1, scale 1) — Marsaglia–Tsang; deterministic for the same RNG. */
function gammaUnit(a: number, rng: Rng): number {
  const d = a - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = standardNormal(rng);
    const t = 1 + c * x;
    if (t <= 0) continue;
    const v = t * t * t;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** Standard normal via Box–Muller (deterministic, 2 draws). */
function standardNormal(rng: Rng): number {
  let u1 = rng();
  const u2 = rng();
  if (u1 < 1e-12) u1 = 1e-12;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/* ── Weibull by mean and cv ─────────────────────────────────────────── */

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
/** ln Γ(x) for x > 0 (Lanczos, g = 7) — the same formula as in the shape fitting (`fit-dist.ts`) */
export function lnGammaFn(x: number): number {
  const z = x - 1;
  let a = 0.99999999999980993;
  const t = z + 7.5;
  for (let i = 0; i < 8; i++) a += LANCZOS[i]! / (z + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Weibull cv for shape k: cv² = Γ(1+2/k)/Γ(1+1/k)² − 1 (strictly decreasing in k) */
export function weibullCv(k: number): number {
  const l1 = lnGammaFn(1 + 1 / k);
  const l2 = lnGammaFn(1 + 2 / k);
  return Math.sqrt(Math.max(0, Math.exp(l2 - 2 * l1) - 1));
}

/** bounds of shape k: cv(0.05) ≈ 4·10⁵, cv(10⁵) ≈ 1.3·10⁻⁵ — wider than any meaningful spread */
export const WEIBULL_K_LO = 0.05;
export const WEIBULL_K_HI = 1e5;
const weibullK = new Map<number, number>();
/**
 * Weibull shape k from cv — by bisection on ln k (cv(k) is monotone). Cached by cv: within a run a step has
 * one cv, and a bisection per draw would eat time. A cv outside [cv(k_hi), cv(k_lo)] is rejected loudly,
 * not replaced by "the nearest".
 */
export function weibullShapeFromCv(cv: number): number {
  const hit = weibullK.get(cv);
  if (hit !== undefined) return hit;
  if (!(Number.isFinite(cv) && cv > 0)) throw new Error(`Вейбулл: cv должен быть конечным > 0, получено ${cv}`);
  if (cv > weibullCv(WEIBULL_K_LO) || cv < weibullCv(WEIBULL_K_HI)) throw new Error(`Вейбулл: cv ${cv} вне доступного диапазона формы`);
  let lo = Math.log(WEIBULL_K_LO);
  let hi = Math.log(WEIBULL_K_HI);
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (weibullCv(Math.exp(m)) > cv) lo = m; else hi = m;
    if (hi - lo <= 1e-13) break;
  }
  const k = Math.exp((lo + hi) / 2);
  if (weibullK.size > 4096) weibullK.clear();
  weibullK.set(cv, k);
  return k;
}

/* ── Empirical shape from quantiles ─────────────────────────────────── */

/** Mean and cv of a piecewise-linear inverse CDF: E X = Σ Δq·(x₀+x₁)/2, E X² = Σ Δq·(x₀²+x₀x₁+x₁²)/3 */
export function quantilePointsMoments(points: ReadonlyArray<readonly [number, number]>): { mean: number; cv: number } {
  let m1 = 0;
  let m2 = 0;
  for (let i = 1; i < points.length; i++) {
    const [q0, x0] = points[i - 1]!;
    const [q1, x1] = points[i]!;
    const dq = q1 - q0;
    m1 += (dq * (x0 + x1)) / 2;
    m2 += (dq * (x0 * x0 + x0 * x1 + x1 * x1)) / 3;
  }
  const v = Math.max(0, m2 - m1 * m1);
  return { mean: m1, cv: m1 > 0 ? Math.sqrt(v) / m1 : 0 };
}

/** Value of the piecewise-linear inverse CDF at u ∈ [0, 1] (unscaled). */
export function quantilePointsAt(points: ReadonlyArray<readonly [number, number]>, u: number): number {
  for (let i = 1; i < points.length; i++) {
    const [q1, x1] = points[i]!;
    if (u <= q1) {
      const [q0, x0] = points[i - 1]!;
      return x0 + ((u - q0) / (q1 - q0)) * (x1 - x0);
    }
  }
  return points[points.length - 1]![1];
}

/**
 * Validation of the points of an empirical TIME shape: ≥ 2 points, q strictly increasing from 0 to 1, x
 * non-decreasing, x₀ ≥ 0, mean > 0. Returns the reason or undefined.
 */
export function quantilePointsProblem(points: unknown): string | undefined {
  const fin = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  if (!Array.isArray(points) || points.length < 2) return 'нужны хотя бы две точки [q, x]';
  for (let i = 0; i < points.length; i++) {
    const pt = points[i] as unknown;
    if (!Array.isArray(pt) || pt.length !== 2 || !fin(pt[0]) || !fin(pt[1])) return `точка ${i} должна быть парой конечных чисел [q, x]`;
    if (i > 0) {
      const prev = points[i - 1] as [number, number];
      if (!(pt[0] > prev[0])) return `q должен строго возрастать (точка ${i}: ${pt[0]} после ${prev[0]})`;
      if (pt[1] < prev[1]) return `x не может убывать (точка ${i}: ${pt[1]} после ${prev[1]})`;
    }
  }
  const p = points as Array<[number, number]>;
  if (p[0]![0] !== 0) return `первая точка должна быть q = 0 (минимум), получено q = ${p[0]![0]}`;
  if (p[p.length - 1]![0] !== 1) return `последняя точка должна быть q = 1 (максимум), получено q = ${p[p.length - 1]![0]}`;
  if (p[0]![1] < 0) return `время не бывает отрицательным: x при q = 0 равен ${p[0]![1]}`;
  if (!(quantilePointsMoments(p).mean > 0)) return 'среднее точек равно 0 — масштабировать нечего';
  return undefined;
}

/** Validation of a TIME distribution read from a file (kind, mean ≥ 0, cv, points). Returns the reason or undefined. */
export function timeDistProblem(d: unknown, opts: { allowZeroMean?: boolean } = {}): string | undefined {
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return 'распределение — объект {kind, mean, …}';
  const o = d as Record<string, unknown>;
  const k = o['kind'];
  if (k !== 'exponential' && k !== 'lognormal' && k !== 'gamma' && k !== 'weibull' && k !== 'quantiles' && k !== 'deterministic') return `неизвестный вид «${String(k)}»`;
  const m = o['mean'];
  if (!(typeof m === 'number' && Number.isFinite(m) && (opts.allowZeroMean === true ? m >= 0 : m > 0))) return `среднее ${String(m)} — нужно конечное ${opts.allowZeroMean === true ? '≥ 0' : '> 0'}`;
  if (k === 'lognormal' || k === 'gamma' || k === 'weibull') {
    const cv = o['cv'];
    if (!(typeof cv === 'number' && Number.isFinite(cv) && cv >= 0)) return `cv ${String(cv)} — нужно конечное ≥ 0`;
    if (k === 'weibull' && cv > 0 && (cv > weibullCv(WEIBULL_K_LO) || cv < weibullCv(WEIBULL_K_HI))) return `cv ${cv} вне диапазона формы Вейбулла`;
  }
  if (k === 'quantiles') return quantilePointsProblem(o['points']);
  return undefined;
}

const quantMean = new WeakMap<object, number>();

export function sample(d: Dist, rng: Rng): number {
  // jidoka: an unknown kind used to return undefined silently → a NaN event time
  // → "the simulation completed" with zero flow. Stop loudly instead.
  switch (d.kind) {
    default:
      throw new Error(`sample: неизвестное распределение ${JSON.stringify(d)}`);
    case 'deterministic':
      return d.mean;
    case 'exponential': {
      // mean = 1/rate; inverse-CDF
      let u = rng();
      if (u >= 1) u = 1 - 1e-12;
      return -Math.log(1 - u) * d.mean;
    }
    case 'lognormal': {
      if (d.cv <= 0) return d.mean;
      const s2 = Math.log(1 + d.cv * d.cv);
      const mu = Math.log(d.mean) - s2 / 2;
      const sigma = Math.sqrt(s2);
      return Math.exp(mu + sigma * standardNormal(rng));
    }
    case 'gamma': {
      if (d.cv <= 0) return d.mean;
      const k = 1 / (d.cv * d.cv);
      // cv ≲ 1e-154 → k = ∞ → ∞·0 = NaN; for k > 1e12 the spread is < 1e-6 of the mean — that is exactly mean
      if (!(k <= 1e12)) return d.mean;
      const scale = d.mean / k;
      // shape < 1: X(k) = X(k+1) · U^(1/k) (Marsaglia–Tsang) — the algorithm does not apply otherwise
      if (k < 1) return gammaUnit(k + 1, rng) * Math.pow(rng(), 1 / k) * scale;
      return gammaUnit(k, rng) * scale;
    }
    case 'weibull': {
      if (d.cv <= 0) return d.mean;
      const k = weibullShapeFromCv(d.cv);
      const lam = d.mean / Math.exp(lnGammaFn(1 + 1 / k));
      let u = rng();
      if (u >= 1) u = 1 - 1e-12;
      return lam * Math.pow(-Math.log(1 - u), 1 / k);
    }
    case 'quantiles': {
      let pm = quantMean.get(d.points);
      if (pm === undefined) {
        pm = quantilePointsMoments(d.points).mean;
        quantMean.set(d.points, pm);
      }
      return quantilePointsAt(d.points, rng()) * (d.mean / pm);
    }
  }
}

/* ══════════════ Non-stationary arrival rate λ(t) ══════════════ */

/**
 * Schedule step: rate `rate` applies on the half-open interval
 * [previous `until`, `until`). For the first step the left bound is 0.
 */
export interface RateStep {
  /** right bound of the step (strictly increasing along the array) */
  until: number;
  /** rate λ on the step, ≥ 0 */
  rate: number;
}

/**
 * Rate profile over time. Piecewise-constant (a schedule) or a wave.
 *
 * ⚠ `after` is an EXPLICIT choice, not a "somehow" default: a silent "and then
 * what?" in a schedule is exactly the kind of hole this project has been burned
 * by (a metric was computed over a window that does not exist). The default
 * `'zero'` means "the working day is over, no more arrivals".
 */
export type RateProfile =
  | {
      kind: 'piecewise';
      steps: RateStep[];
      /**
       * What happens after the last `until`:
       *  `'zero'`   — no more arrivals (DEFAULT);
       *  `'hold'`   — the last step's λ is held ("…then λ=8");
       *  `'repeat'` — the schedule cycles with period = the last `until`.
       */
      after?: 'zero' | 'hold' | 'repeat';
    }
  | {
      /** λ(t) = base + amp·sin(2π·t/period + phase); requires amp ≤ base (otherwise λ<0) */
      kind: 'sinusoid';
      base: number;
      amp: number;
      period: number;
      /** phase in radians, default 0 */
      phase?: number;
    };

/** Non-stationary Poisson process (NSPP) as a source specification. */
export interface NsppSpec {
  kind: 'nspp';
  profile: RateProfile;
}

/** What a source accepts: a stationary inter-arrival distribution OR λ(t). */
export type ArrivalSpec = Dist | NsppSpec;

/**
 * Profile validation. Loud (jidoka): a broken profile gives not "odd numbers"
 * but a hung or empty run, and that must be caught at the input.
 */
export function validateRateProfile(p: RateProfile): void {
  if (p.kind === 'sinusoid') {
    if (!(Number.isFinite(p.period) && p.period > 0)) {
      throw new Error(`rateProfile: sinusoid.period должен быть конечным > 0, получено ${p.period}`);
    }
    if (!(Number.isFinite(p.base) && p.base >= 0)) {
      throw new Error(`rateProfile: sinusoid.base должен быть конечным ≥ 0, получено ${p.base}`);
    }
    if (!(Number.isFinite(p.amp) && p.amp >= 0)) {
      throw new Error(`rateProfile: sinusoid.amp должен быть конечным ≥ 0, получено ${p.amp}`);
    }
    // clamping λ to zero silently is not allowed: it changes the mean rate and breaks
    // the check "number of arrivals ≈ integral of λ" without saying a word
    if (p.amp > p.base) {
      throw new Error(`rateProfile: sinusoid amp=${p.amp} > base=${p.base} → λ(t) уходит в минус; урежь амплитуду`);
    }
    if (!(p.base + p.amp > 0)) throw new Error('rateProfile: sinusoid тождественно нулевой — источник не породит ничего');
    if (p.phase !== undefined && !Number.isFinite(p.phase)) {
      throw new Error(`rateProfile: sinusoid.phase должен быть конечным, получено ${p.phase}`);
    }
    return;
  }
  const { steps } = p;
  if (steps.length === 0) throw new Error('rateProfile: piecewise.steps пуст');
  let prev = 0;
  let maxRate = 0;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    if (!(Number.isFinite(s.until) && s.until > prev)) {
      throw new Error(`rateProfile: piecewise.steps[${i}].until=${s.until} должен быть конечным и строго больше ${prev}`);
    }
    if (!(Number.isFinite(s.rate) && s.rate >= 0)) {
      throw new Error(`rateProfile: piecewise.steps[${i}].rate=${s.rate} должен быть конечным ≥ 0`);
    }
    prev = s.until;
    if (s.rate > maxRate) maxRate = s.rate;
  }
  if (maxRate <= 0) throw new Error('rateProfile: все ступени нулевые — источник не породит ничего');
}

/** Instantaneous rate λ(t). */
export function rateAt(p: RateProfile, t: number): number {
  if (!(t >= 0)) throw new Error(`rateAt: время ${t} вне [0, ∞)`);
  if (p.kind === 'sinusoid') {
    return p.base + p.amp * Math.sin((2 * Math.PI * t) / p.period + (p.phase ?? 0));
  }
  const steps = p.steps;
  const last = steps[steps.length - 1]!;
  let x = t;
  if (t >= last.until) {
    const after = p.after ?? 'zero';
    if (after === 'zero') return 0;
    if (after === 'hold') return last.rate;
    x = t % last.until; // 'repeat'
  }
  for (const s of steps) if (x < s.until) return s.rate;
  return last.rate; // unreachable for x < last.until, kept for totality
}

/**
 * Majorant on an interval: a pair `{ rate, until }` such that λ(s) ≤ rate for
 * all s ∈ [t, until). `until` may be `Infinity`.
 *
 * For a piecewise-constant profile the majorant is EXACT (equals λ on the
 * step) — so thinning rejects no points there, and with a single step the
 * stream coincides with the ordinary exponential one DRAW FOR DRAW.
 */
export function rateMajorantAt(p: RateProfile, t: number): { rate: number; until: number } {
  if (p.kind === 'sinusoid') {
    // global majorant: thinning efficiency = base/(base+amp) ≥ 0.5, since
    // validation requires amp ≤ base. A piecewise majorant would give more,
    // but also more code to find the sine maximum on a sub-interval
    return { rate: p.base + p.amp, until: Number.POSITIVE_INFINITY };
  }
  const steps = p.steps;
  const last = steps[steps.length - 1]!;
  const period = last.until;
  let base = 0;
  let x = t;
  if (t >= period) {
    const after = p.after ?? 'zero';
    if (after === 'zero') return { rate: 0, until: Number.POSITIVE_INFINITY };
    if (after === 'hold') return { rate: last.rate, until: Number.POSITIVE_INFINITY };
    const k = Math.floor(t / period);
    base = k * period;
    x = t - base;
  }
  for (const s of steps) if (x < s.until) return { rate: s.rate, until: base + s.until };
  return { rate: last.rate, until: base + period };
}

/** Maximum of λ over the whole profile (global majorant). */
export function maxRate(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base + p.amp;
  let m = 0;
  for (const s of p.steps) if (s.rate > m) m = s.rate;
  if ((p.after ?? 'zero') === 'zero') return m; // the tail is zero, the maximum does not grow
  return m;
}

/** ∫₀ˣ λ(s)ds — CLOSED form, no numerical integration. */
function cumulativeRate(p: RateProfile, x: number): number {
  if (p.kind === 'sinusoid') {
    const w = (2 * Math.PI) / p.period;
    const ph = p.phase ?? 0;
    return p.base * x + (p.amp / w) * (Math.cos(ph) - Math.cos(w * x + ph));
  }
  const steps = p.steps;
  const last = steps[steps.length - 1]!;
  const period = last.until;
  /** ∫ over one cycle up to y ∈ [0, period] */
  const within = (y: number): number => {
    let acc = 0;
    let prev = 0;
    for (const s of steps) {
      const hi = Math.min(y, s.until);
      if (hi > prev) acc += (hi - prev) * s.rate;
      if (y <= s.until) break;
      prev = s.until;
    }
    return acc;
  };
  if (x <= period) return within(x);
  const full = within(period);
  const after = p.after ?? 'zero';
  if (after === 'zero') return full;
  if (after === 'hold') return full + (x - period) * last.rate;
  const k = Math.floor(x / period);
  return k * full + within(x - k * period);
}

/**
 * Λ(a,b) = ∫ₐᵇ λ(t)dt — the EXPECTED number of arrivals on the interval.
 * This route is independent of the generator: thinning does not compute the
 * integral, so checking "how many arrived" against Λ really verifies something.
 */
export function integratedRate(p: RateProfile, a: number, b: number): number {
  if (!(a >= 0) || !(b >= a)) throw new Error(`integratedRate: требуется 0 ≤ a ≤ b, получено a=${a}, b=${b}`);
  return cumulativeRate(p, b) - cumulativeRate(p, a);
}

/** Mean rate λ̄ on the window [a,b]. */
export function meanRate(p: RateProfile, a: number, b: number): number {
  if (!(b > a)) throw new Error(`meanRate: требуется b > a, получено a=${a}, b=${b}`);
  return integratedRate(p, a, b) / (b - a);
}

/** Safety limit against an endless thinning loop (rejections + step transitions). */
export const THINNING_STEP_BUDGET = 1_000_000;

/**
 * Next arrival time of a NON-STATIONARY Poisson process, by the thinning
 * method (Lewis & Shedler, 1979) with a PIECEWISE majorant.
 *
 * Why not "draw Exp with mean 1/λ(t) right now": that produces a renewal
 * process, not a Poisson one. It coincides with an NSPP only where λ is
 * constant and is systematically wrong at transitions — the number of arrivals
 * stops being Poisson with mean Λ(a,b), and the whole verification rests on
 * exactly that.
 *
 * Why thinning rather than inverting Λ⁻¹: Λ⁻¹ has to be derived and coded anew
 * for EVERY kind of profile, while a single majorant suffices. And the majorant
 * used here is not global (its efficiency is λ̄/λmax — 40 % for the profile
 * "5/25/5") but piecewise: on a step it equals λ, so there is no rejection at
 * all.
 *
 * The exponential is NOT drawn piece by piece but as a "quota" E ~ Exp(1) that
 * is consumed by the integral of the majorant. This is exactly the same
 * process (memorylessness), but with one `rngExp` draw per candidate regardless
 * of how many boundaries are crossed — otherwise a sparse stream on a dense
 * schedule would exhaust the safety limit.
 *
 * Returns `Infinity` if there will be no more arrivals (the schedule ended).
 */
export function nextArrivalTime(p: RateProfile, from: number, rngExp: Rng, rngAcc: Rng): number {
  let t = from;
  const periodic = p.kind === 'piecewise' && (p.after ?? 'zero') === 'repeat';
  const period = periodic ? (p as { steps: RateStep[] }).steps[(p as { steps: RateStep[] }).steps.length - 1]!.until : 0;
  const cycleIntegral = periodic ? integratedRate(p, 0, period) : 0;

  for (let guard = 0; guard < THINNING_STEP_BUDGET; guard++) {
    // ── quota of the majorant process: 1 draw per candidate
    let u = rngExp();
    if (u >= 1) u = 1 - 1e-12;
    let e = -Math.log(1 - u);

    // fast-forward by whole cycles: ∫ of the majorant over a period does not depend on
    // the phase, so a sparse stream on a dense schedule does not walk boundaries one by one
    if (periodic && cycleIntegral > 0 && e > cycleIntegral) {
      const k = Math.floor(e / cycleIntegral);
      t += k * period;
      e -= k * cycleIntegral;
    }

    let cand = Number.NaN;
    for (let inner = 0; inner < THINNING_STEP_BUDGET; inner++) {
      const m = rateMajorantAt(p, t);
      if (m.rate > 0) {
        const capacity = m.rate * (m.until - t);
        if (e < capacity) {
          const c = t + e / m.rate;
          if (c < m.until) {
            cand = c;
            break;
          }
          // rounding put the candidate exactly on the boundary — treat it as a transition
        }
        e -= capacity;
      } else if (!Number.isFinite(m.until)) {
        return Number.POSITIVE_INFINITY; // the schedule ended for good
      }
      if (!(m.until > t)) {
        throw new Error(`nextArrivalTime: расписание не двигает время вперёд в t=${t} (потеря точности?)`);
      }
      t = m.until;
    }
    if (!Number.isFinite(cand)) {
      throw new Error(`nextArrivalTime: не нашёл кандидата за ${THINNING_STEP_BUDGET} шагов от t=${from}`);
    }

    // ── rejection: accept with probability λ(cand)/M
    const m = rateMajorantAt(p, cand);
    const lam = rateAt(p, cand);
    // on a piecewise-constant profile the majorant is EXACT → no draw is made at all,
    // and the stream coincides draw for draw with an ordinary exponential source
    if (lam >= m.rate || rngAcc() * m.rate < lam) return cand;
    t = cand;
  }
  throw new Error(`nextArrivalTime: предохранитель ${THINNING_STEP_BUDGET} исчерпан от t=${from}`);
}

/** Squared coefficient of variation of a distribution (for checking against Kingman). */
export function cvSquared(d: Dist): number {
  switch (d.kind) {
    case 'deterministic':
      return 0;
    case 'exponential':
      return 1;
    case 'lognormal':
    case 'gamma':
    case 'weibull':
      return d.cv * d.cv;
    case 'quantiles':
      return quantilePointsMoments(d.points).cv ** 2;
  }
}

export function distMean(d: Dist): number {
  return d.mean;
}

/* ══════════════ Arrival by appointment: distribution of the SHIFT (may be < 0) ══════════════ */

/**
 * Empirical distribution by quantiles: points `[q, x]`, q strictly increasing from 0 to 1
 * inclusive, x non-decreasing; the inverse CDF is LINEAR interpolation.
 *
 * Why this kind rather than "a shifted normal":
 *  1) the support is BOUNDED from below (`x` at q=0). The engine needs this: an early arrival
 *     A = T + L < T happens BEFORE the planned time, and time does not run backwards — the plan
 *     event is scheduled in advance, at T + min L. A normal distribution has min L = −∞, so it
 *     cannot be scheduled in advance;
 *  2) it is the direct format of a measurement: "more than 1 h early — 2%, median +1.2 h, more
 *     than 3 h late — 22%" gives points (0.02, −1), (0.5, 1.2), (0.78, 3); the tails are set
 *     explicitly by the user;
 *  3) it can be verified exactly: the sample quantile q_i converges exactly to x_i, with no
 *     numerical integration.
 */
export interface EmpiricalDist {
  kind: 'empirical';
  points: Array<[number, number]>;
}

/**
 * Shift distribution: a regular `Dist` (deterministic — any sign, exponential/lognormal — ≥ 0)
 * or an empirical one by quantiles. A separate type rather than a new kind in `Dist`: `Dist` holds
 * TIMES (service, inter-arrival), and a negative time there is an error that must not be lost.
 */
export type ShiftDist = Dist | EmpiricalDist;

/** Shift validation. Loud: a broken distribution gives not "odd numbers" but a false metric. */
export function validateShiftDist(d: ShiftDist): void {
  const fin = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x);
  switch (d?.kind) {
    case 'deterministic':
      if (!fin(d.mean)) throw new Error(`сдвиг deterministic: mean должен быть конечным числом, получено ${d.mean}`);
      return;
    case 'exponential':
      if (!(fin(d.mean) && d.mean > 0)) throw new Error(`сдвиг exponential: mean должен быть > 0, получено ${d.mean}`);
      return;
    case 'lognormal':
      if (!(fin(d.mean) && d.mean > 0)) throw new Error(`сдвиг lognormal: mean должен быть > 0, получено ${d.mean}`);
      if (!(fin(d.cv) && d.cv >= 0)) throw new Error(`сдвиг lognormal: cv должен быть ≥ 0, получено ${d.cv}`);
      return;
    case 'empirical': {
      const p = d.points;
      if (!Array.isArray(p) || p.length < 2) throw new Error('сдвиг empirical: нужны хотя бы две точки [q, x]');
      for (let i = 0; i < p.length; i++) {
        const pt = p[i];
        if (!Array.isArray(pt) || pt.length !== 2 || !fin(pt[0]) || !fin(pt[1])) {
          throw new Error(`сдвиг empirical: точка ${i} должна быть парой конечных чисел [q, x]`);
        }
        if (i > 0) {
          if (!(pt[0] > p[i - 1]![0])) throw new Error(`сдвиг empirical: q должен строго возрастать (точка ${i}: ${pt[0]} после ${p[i - 1]![0]})`);
          if (pt[1] < p[i - 1]![1]) throw new Error(`сдвиг empirical: x не может убывать (точка ${i}: ${pt[1]} после ${p[i - 1]![1]})`);
        }
      }
      if (p[0]![0] !== 0) throw new Error(`сдвиг empirical: первая точка должна быть q=0 (минимум сдвига), получено q=${p[0]![0]}`);
      if (p[p.length - 1]![0] !== 1) throw new Error(`сдвиг empirical: последняя точка должна быть q=1 (максимум сдвига), получено q=${p[p.length - 1]![0]}`);
      return;
    }
    default:
      throw new Error(`сдвиг: неизвестное распределение ${JSON.stringify(d)}`);
  }
}

/** Lower bound of the shift's support (the engine schedules the plan event in advance up to it). */
export function shiftDistMin(d: ShiftDist): number {
  if (d.kind === 'empirical') return d.points[0]![1];
  if (d.kind === 'deterministic') return d.mean;
  return 0;
}

/** Draw a shift. empirical — exactly one RNG call (inverse CDF). */
export function sampleShift(d: ShiftDist, rng: Rng): number {
  if (d.kind !== 'empirical') return sample(d, rng);
  return quantilePointsAt(d.points, rng());
}
