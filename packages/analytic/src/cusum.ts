/**
 * TWO-SIDED CUSUM with a threshold set for a given false-alarm share over the whole horizon.
 *
 * Why not a Shewhart chart (`spc.ts`): a "3 σ" chart catches a 0.5–1 σ shift in 44–155 points on average (ARL), CUSUM
 * with k = 0.5 — in 10–17; for the twin a point is a log window (a week), and "seeing it before the owner does" means
 * within a few windows.
 *
 * The input is a standardized series z (≈ N(0, 1) with independent points while the process is unchanged). The
 * threshold h is chosen NOT from an ARL table but for the owner's question: "the probability of at least one false
 * alarm over T windows on any of M series ≤ α". Per series — α₁ = 1 − (1 − α)^(1/M) (Šidák: no worse for positively
 * dependent series); h is the (1 − α₁)-quantile of max_t max(S⁺, S⁻) over T points, by Monte Carlo on N(0, 1) with
 * its own seed (deterministic).
 *
 * S⁺_t = max(0, S⁺_{t−1} + z_t − k), S⁻_t = max(0, S⁻_{t−1} − z_t − k). The alarm is the first t where S⁺ or S⁻ > h;
 * the shift start is the window after the last zero of the sum that fired (Page's change-point estimate).
 */

/** reference value k: optimal for a shift of 2k = 1 σ */
export const CUSUM_K = 0.5;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** N(0, 1) by Box–Muller from a uniform generator */
export function normalStream(seed: number): () => number {
  const u = rng(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let a = u(); while (a <= 1e-300) a = u();
    const b = u();
    const r = Math.sqrt(-2 * Math.log(a));
    spare = r * Math.sin(2 * Math.PI * b);
    return r * Math.cos(2 * Math.PI * b);
  };
}

export interface CusumStep { up: number; down: number }

/** path of both sums; null in the series is a window without data: the sums do not change */
export function cusumPath(z: ReadonlyArray<number | null>, k = CUSUM_K): CusumStep[] {
  let up = 0; let down = 0;
  return z.map((x) => {
    if (x !== null) { up = Math.max(0, up + x - k); down = Math.max(0, down - x - k); }
    return { up, down };
  });
}

/** max_t max(S⁺, S⁻) of the series */
export function cusumMax(z: ReadonlyArray<number | null>, k = CUSUM_K): number {
  let up = 0; let down = 0; let m = 0;
  for (const x of z) {
    if (x === null) continue;
    up = Math.max(0, up + x - k); down = Math.max(0, down - x - k);
    if (up > m) m = up; if (down > m) m = down;
  }
  return m;
}

export interface CusumNull { T: number; k: number; sims: number; seed: number; /** sorted max-statistics under the null */ sorted: Float64Array }

const NULL_CACHE = new Map<string, CusumNull>();

/** distribution of the max-statistic over T independent N(0, 1) (Monte Carlo, deterministic by seed) */
export function cusumNull(T: number, o: { k?: number; sims?: number; seed?: number } = {}): CusumNull {
  const k = o.k ?? CUSUM_K; const sims = o.sims ?? 20000; const seed = o.seed ?? 20261127;
  if (!(Number.isInteger(T) && T >= 1)) throw new Error(`cusumNull: T — целое ≥ 1, получено ${T}`);
  const key = `${T}|${k}|${sims}|${seed}`;
  const hit = NULL_CACHE.get(key);
  if (hit !== undefined) return hit;
  const g = normalStream(seed);
  const out = new Float64Array(sims);
  for (let s = 0; s < sims; s++) {
    let up = 0; let down = 0; let m = 0;
    for (let t = 0; t < T; t++) {
      const x = g();
      up = Math.max(0, up + x - k); down = Math.max(0, down - x - k);
      if (up > m) m = up; if (down > m) m = down;
    }
    out[s] = m;
  }
  out.sort();
  const r = { T, k, sims, seed, sorted: out };
  NULL_CACHE.set(key, r);
  return r;
}

/** false-alarm share for ONE series given an overall α over M series (Šidák) */
export const perSeriesAlpha = (alpha: number, M: number): number => 1 - Math.pow(1 - alpha, 1 / Math.max(1, M));

/** threshold h: P(max-statistic > h | no shift) ≤ α₁ over T points */
export function cusumThreshold(T: number, alpha1: number, o: { k?: number; sims?: number; seed?: number } = {}): number {
  if (!(alpha1 > 0 && alpha1 < 1)) throw new Error(`cusumThreshold: доля ложных тревог в (0, 1), получено ${alpha1}`);
  const n = cusumNull(T, o);
  const i = Math.min(n.sims - 1, Math.ceil((1 - alpha1) * n.sims) - 1);
  return n.sorted[Math.max(0, i)]!;
}

/** P(max-statistic ≥ x | no shift) from the same Monte Carlo (with a +1 correction: never 0) */
export function cusumNullP(T: number, x: number, o: { k?: number; sims?: number; seed?: number } = {}): number {
  const n = cusumNull(T, o);
  let lo = 0; let hi = n.sims;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (n.sorted[mid]! < x) lo = mid + 1; else hi = mid; }
  return (n.sims - lo + 1) / (n.sims + 1);
}

export interface CusumAlarm {
  /** index of the alarm window (0 — the first) */
  at: number;
  /** estimated shift start: the window after the last zero of the sum that fired */
  from: number;
  dir: 'up' | 'down';
  /** value of the sum at the moment of the alarm */
  stat: number;
}

/** first alarm of the series, or null */
export function cusumDetect(z: ReadonlyArray<number | null>, h: number, k = CUSUM_K): CusumAlarm | null {
  let up = 0; let down = 0; let lastUp0 = -1; let lastDown0 = -1;
  for (let t = 0; t < z.length; t++) {
    const x = z[t];
    if (x === null || x === undefined) continue;
    up = Math.max(0, up + x - k); down = Math.max(0, down - x - k);
    if (up === 0) lastUp0 = t;
    if (down === 0) lastDown0 = t;
    if (up > h || down > h) {
      const dir = up > h && (up >= down) ? 'up' : 'down';
      return { at: t, from: (dir === 'up' ? lastUp0 : lastDown0) + 1, dir, stat: dir === 'up' ? up : down };
    }
  }
  return null;
}

/**
 * Shift-start estimate over the WHOLE series (MLE for a mean shift with a known null): τ ≤ `upTo` maximizing
 * dir·Σ_{t ≥ τ} z_t / √(number of points from τ). The last zero of Page's sum (`cusumDetect.from`) on a noisy series
 * often falls before the true start — then the "fresh window" of recalibration would mix the old regime with the new.
 */
export function changePointMle(z: ReadonlyArray<number | null>, upTo: number, dir: 'up' | 'down'): number {
  const sg = dir === 'up' ? 1 : -1;
  let best = 0; let bestV = -Infinity; let sum = 0; let n = 0;
  for (let t = z.length - 1; t >= 0; t--) {
    const x = z[t];
    if (x !== null && x !== undefined) { sum += x; n++; }
    if (t <= upTo && n > 0) { const v = (sg * sum) / Math.sqrt(n); if (v >= bestV) { bestV = v; best = t; } }
  }
  return best;
}
