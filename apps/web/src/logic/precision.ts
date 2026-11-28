/**
 * "Calculator" behaviour (owner requirement: stable and unambiguous): same inputs — same number.
 *
 * Measured (5 replications, window 8000): the same seed is bit-identical, but CHANGING THE SEED moved the workshop's
 * headline number by 8.8% (p95 27.5…30.0 h) — the screen would show one answer, then another. Therefore:
 *  1. the run itself adds replications until the headline numbers stop depending on the seed (precision ±1% by the 95%
 *     interval) — up to the replication and event caps; if it falls short, it says so;
 *  2. a number is printed only with the digits that hold when the seed changes (rounding unit ≥ 2·half-width).
 * Replications are added by continuing the numbering (same seed → same replications), so a rerun from an export (seed + number
 * of replications in the header) gives the same result.
 */
import { tCritical95 } from '@ops/analytic';
import { quantileSorted } from '@ops/core';

/**
 * Fewer than this many waiting observations on a step over the whole run — the step is "rare": the Summary does not name it
 * as "longest wait", and precision top-up does not chase it. 20 is the same threshold as `STATION_TAIL_MIN` of the step table
 * (below it p95 coincides with the maximum and the mean is a handful). One constant for both places (`system-headline.ts`
 * re-exports it).
 */
export const HEADLINE_WAIT_MIN_OBS = 20;

/** target: half-width of the 95% interval ≤ 1% of the number */
export const PRECISION_TARGET = 0.01;
/**
 * Tail (95 out of 100) — ±2%: measured on the workshop, p95 spread between replications is ~12%, ±1% needs ~530
 * replications. A tail quantile is inherently less precise than the mean; ±2% of 30 h is ±0.6 h.
 */
export const PRECISION_TARGET_TAIL = 0.02;
export const targetOf = (key: string): number => (key === 'leadP95' ? PRECISION_TARGET_TAIL : PRECISION_TARGET);
/** cap on replications the run adds by itself (and no more than PRECISION_EVENT_CAP events) */
export const PRECISION_MAX_REPS = 200;
/**
 * Replication cap for precision LOCK tests — the workshop (p95 ±2%) and the bank (±1%) do not reach the target within 200
 * replications on every seed. The target is untouched; the product default (UI/CLI) is PRECISION_MAX_REPS.
 * Not wired into the product: only tests set it via the store's `precisionMaxReps`.
 */
export const PRECISION_LOCK_MAX_REPS = 400;
/** The maximum number of significant digits `stableNum` writes (as hw → 0). */
export const STABLE_MAX_SIG = 6;
/** event cap for the whole top-up (measured: ~2–4 s) — a heavy network will not hang the tab */
export const PRECISION_EVENT_CAP = 20_000_000;
/**
 * Event cap for precision LOCK tests — in the same proportion as replications (400/200). Measured: the bank hit not
 * 400 replications but 20M events (~70k per replication → 287 replications). Not wired into the product (store: `precisionEventCap`).
 */
export const PRECISION_LOCK_EVENT_CAP = 40_000_000;
/**
 * Caps of the SLOW bank precision lock — 800 replications / 80M events
 * (measured: the bank needs 429…800 replications on seeds 1–5, ~70k events per replication). The test is outside the common run
 * (`pnpm test:slow`, ~10 min). Not wired into the product (store: `precisionMaxReps` / `precisionEventCap`).
 */
export const PRECISION_LOCK_SLOW_MAX_REPS = 800;
export const PRECISION_LOCK_SLOW_EVENT_CAP = 80_000_000;

export interface MetricPrecision {
  mean: number;
  /** half-width of the 95% interval of the mean across replications (absolute) */
  hw: number;
  /** hw / scale (|mean| by default) */
  rel: number;
  /** the scale precision is related to (waiting — to the typical flow time); absent — |mean| */
  scale?: number;
}

export interface RunPrecision {
  reps: number;
  /** the least precise headline quantity relative to ITS OWN target (excess = rel / target; ≤ 1 — reached) */
  worst: { key: string; rel: number; excess: number };
  met: boolean;
  /** why the target was not reached (replication / event cap) — null if it was */
  capped: string | null;
  byKey: Record<string, MetricPrecision>;
}

export function metricPrecision(xs: readonly number[]): MetricPrecision {
  const v = xs.filter((x) => Number.isFinite(x));
  const n = v.length;
  if (n === 0) return { mean: NaN, hw: NaN, rel: NaN };
  const m = v.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean: m, hw: Infinity, rel: Infinity };
  const s2 = v.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  const hw = tCritical95(n - 1) * Math.sqrt(s2 / n);
  return { mean: m, hw, rel: m !== 0 ? hw / Math.abs(m) : hw === 0 ? 0 : Infinity };
}

/** A run replication — only what is needed for the precision of the headline numbers. */
export interface PrecisionRep {
  leadP50: number;
  leadP95: number;
  throughput: number;
  /** `served` — waiting observations on the step per replication (the "rare" step threshold, as in the Summary) */
  stations: ReadonlyArray<{ id: string; Wq: number; served?: number }>;
  /** flow times of the replication — for the quantile of the POOLED sample (the Summary prints it) */
  leadTimes?: readonly number[];
}

/**
 * The Summary prints the quantile of the POOLED sample, while spread is known from per-replication quantiles.
 * Precision is around the printed number: the difference "pooled − mean" is added to the half-width of the mean across
 * replications (measured: workshop p95 −0.43%). The estimate is conservative: it is no less than the gap between the two estimates.
 */
function pooledAround(p: MetricPrecision, pooled: number): MetricPrecision {
  if (!Number.isFinite(pooled) || !Number.isFinite(p.mean)) return p;
  const hw = p.hw + Math.abs(pooled - p.mean);
  return { mean: pooled, hw, rel: pooled !== 0 ? hw / Math.abs(pooled) : hw === 0 ? 0 : Infinity };
}

/**
 * Headline numbers of the Summary: flow time (typical / 95 out of 100), output, waiting at the step with the longest wait.
 * The step for waiting is chosen by the mean over all replications — the same one the Summary names.
 */
export function headlinePrecision(reps: readonly PrecisionRep[]): Record<string, MetricPrecision> {
  const out: Record<string, MetricPrecision> = {
    leadP50: metricPrecision(reps.map((r) => r.leadP50)),
    leadP95: metricPrecision(reps.map((r) => r.leadP95)),
    throughput: metricPrecision(reps.map((r) => r.throughput)),
  };
  if (reps.length > 0 && reps.every((r) => r.leadTimes !== undefined)) {
    let n = 0;
    for (const r of reps) n += r.leadTimes!.length;
    const all = new Float64Array(n);
    let k = 0;
    for (const r of reps) for (const x of r.leadTimes!) all[k++] = x;
    all.sort();
    const sorted = Array.from(all);
    if (sorted.length > 0) {
      out.leadP50 = pooledAround(out.leadP50!, quantileSorted(sorted, 0.5));
      out.leadP95 = pooledAround(out.leadP95!, quantileSorted(sorted, 0.95));
    }
  }
  const ids = reps[0]?.stations.map((s) => s.id) ?? [];
  /*
   * The step for waiting is THE SAME one the Summary names: a step with fewer than HEADLINE_WAIT_MIN_OBS observations over
   * the whole run is "rare" and is not chosen as the headline (the top-up used to chase a private reference case step with 3
   * observations per replication — a number the Summary does not even print). All steps rare or no observation counts — as
   * before (the Summary behaves the same: NaN < threshold is false).
   */
  let best: { id: string; p: MetricPrecision } | null = null;
  let bestThin: { id: string; p: MetricPrecision } | null = null;
  for (const id of ids) {
    const at = reps.map((r) => r.stations.find((s) => s.id === id));
    const p = metricPrecision(at.map((s) => s?.Wq ?? NaN));
    if (!(Number.isFinite(p.mean) && p.mean > 0)) continue;
    const obs = at.reduce((a, s) => a + (s?.served ?? NaN), 0);
    if (obs < HEADLINE_WAIT_MIN_OBS) { if (bestThin === null || p.mean > bestThin.p.mean) bestThin = { id, p }; }
    else if (best === null || p.mean > best.p.mean) best = { id, p };
  }
  if (best === null) best = bestThin;
  /*
   * Measured (clinic): waiting 0.1 h at a flow time of 0.42 h — ±1% of the waiting ITSELF was not reached even in 100
   * replications, although for the answer that is hundredths of an hour. Waiting precision is relative to the system's TIME SCALE
   * (typical flow time), not to the waiting itself: "0.1 h ± 0.004" is already an answer.
   */
  if (best !== null) {
    const scale = Math.max(best.p.mean, Number.isFinite(out.leadP50!.mean) ? out.leadP50!.mean : 0);
    out[`wq:${best.id}`] = { ...best.p, rel: scale > 0 ? best.p.hw / scale : best.p.rel, scale };
  }
  return out;
}

export function worstOf(byKey: Record<string, MetricPrecision>): { key: string; rel: number; excess: number } {
  let worst = { key: '', rel: 0, excess: 0 };
  for (const [key, p] of Object.entries(byKey)) {
    const rel = Number.isNaN(p.rel) ? 0 : p.rel; // NaN — the quantity does not exist at all (nobody got through): precision is not about it
    const excess = rel / targetOf(key);
    if (excess > worst.excess) worst = { key, rel, excess };
  }
  return worst;
}

/**
 * How many replications in total are needed to reach the target (estimate by √R), with a 20% margin; at least doubling
 * plus 5 and at most the cap. Deterministic: depends only on the replications already computed.
 */
/**
 * With fewer than 10 replications precision is not declared: on 5 replications the spread estimate itself wanders ~±50% (measured: the warehouse
 * "reached" the target in 5 while the output of neighbouring seeds differed by 2.7%).
 */
export const PRECISION_MIN_REPS = 10;

export function nextReps(current: number, excess: number, maxReps: number): number {
  if (current < PRECISION_MIN_REPS) return Math.min(maxReps, Math.max(PRECISION_MIN_REPS, excess > 1 && Number.isFinite(excess) ? Math.ceil(current * excess ** 2 * 1.2) : PRECISION_MIN_REPS));
  if (!(excess > 1)) return current;
  const need = Number.isFinite(excess) ? Math.ceil(current * excess ** 2 * 1.2) : current * 2;
  return Math.min(maxReps, Math.max(current + 5, need));
}

/** Replication cap by events: how many replications PRECISION_EVENT_CAP affords at the given cost of one. */
export function maxRepsByEvents(eventsPerRep: number, floor: number, maxReps: number = PRECISION_MAX_REPS, eventCap: number = PRECISION_EVENT_CAP): number {
  if (!(eventsPerRep > 0)) return maxReps;
  return Math.max(floor, Math.min(maxReps, Math.floor(eventCap / eventsPerRep)));
}

/**
 * Rounding unit — the smallest power of 10 not less than `min` (i.e. from min to 10·min).
 * Two earlier variants were rejected:
 *  1) "series 1–2–5, not less than min" — with unit 2, p95 29.00 printed as "28", 29.01 as "30", next to "Details: 29.0":
 *     a unit of 2 or 5 prints an integer that differs from ordinary rounding of the value — it reads as an error;
 *  2) "the nearest power of 10" gave a unit SMALLER than 2·hw (down to 0.63·hw) — the workshop waiting printed as
 *     3.9 / 4.0 / 4.1 on different seeds. Chosen: powers of 10 only AND unit ≥ 2·hw (p95 29 → "30" is more honest).
 * Exact powers of 10 are their own unit: `Math.log10` in V8 is exact on 1e-20…1e20 (checked), no correction needed.
 */
export function roundingUnit(min: number): number {
  return 10 ** Math.ceil(Math.log10(min));
}

/**
 * The half-width used to choose digits. Measured: digits from the ACTUAL half-width jumped between seeds
 * ("0.8" ↔ "0.82") — noise picked the format. So when the target is reached, digits come from the TARGET (±1% of the scale) and depend
 * only on the number itself; when not reached — from the actual one (honestly coarser).
 */
export function displayHw(p: MetricPrecision | undefined, met: boolean, key: string): number | undefined {
  if (p === undefined || !Number.isFinite(p.mean)) return undefined;
  const scale = p.scale ?? Math.abs(p.mean);
  return met ? targetOf(key) * scale : p.hw;
}

/**
 * A number with the digits that hold when the seed changes: the rounding unit is a power of 10 not less than 2·hw.
 * Without a precision estimate — as before (1 decimal).
 */
export function stableNum(x: number, hw: number | undefined, fallbackDigits = 1): string {
  if (!Number.isFinite(x)) return '—';
  if (hw === undefined || !(hw > 0) || !Number.isFinite(hw)) {
    return x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : fallbackDigits, minimumFractionDigits: 0 });
  }
  let unit = roundingUnit(2 * hw);
  let digits = Math.max(0, -Math.floor(Math.log10(unit) + 1e-9));
  /*
   * hw → 0 (replications matched up to floating-point noise) gave a unit of 1e-17 and dozens of digits, and hw < 5e-101 —
   * a RangeError in toLocaleString (more than 100 digits). Precision finer than STABLE_MAX_SIG significant digits is not written:
   * the unit is no finer than 10^(order − SIG + 1). Ordinary half-widths (≥ 1e-6 of the number) never touch this bound.
   */
  const ax = Math.abs(x);
  const capDigits = ax > 0 ? Math.max(0, STABLE_MAX_SIG - 1 - Math.floor(Math.log10(ax))) : STABLE_MAX_SIG;
  if (digits > capDigits) { digits = capDigits; unit = 10 ** -capDigits; }
  /*
   * Noise larger than the number itself (unit 10 for a waiting of
   * 4.34) — rounding erased ALL significant digits and a non-zero value printed as "0". When the unit exceeds the number, print two significant
   * digits: the number is unreliable but not zero (the unreliability is stated by the run precision).
   */
  if (ax > 0 && unit > ax) {
    unit = 10 ** (Math.floor(Math.log10(ax)) - 1);
    digits = Math.max(0, -Math.floor(Math.log10(unit) + 1e-9));
  }
  const v = Math.round(x / unit) * unit;
  // trailing zeros are written: "0.10" and "0.09" have the same precision; "0.1" next to "0.09" read as a different one
  return v.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/**
 * Top-up outcome: the target is reached only if the worst quantity is within its target AND there are at least 10 replications
 * (with fewer the spread estimate itself is unreliable — a heavy network that hit the event cap is not declared
 * "precise"). If not reached, the reason is named.
 */
export function precisionVerdict(reps: number, byKey: Record<string, MetricPrecision>, cap: number, maxReps: number = PRECISION_MAX_REPS): RunPrecision {
  const worst = worstOf(byKey);
  // nobody reached the exit — there is no flow time, and "precise" above dashes would be a lie
  const nobody = !Number.isFinite(byKey['leadP50']?.mean ?? NaN);
  const met = !nobody && !(worst.excess > 1) && reps >= PRECISION_MIN_REPS;
  return {
    reps, worst, met, byKey,
    capped: met ? null : nobody ? 'никто не дошёл до выхода — мерить нечего'
      : cap < maxReps ? `сеть тяжёлая — потолок ${cap} повторов по событиям` : `потолок ${maxReps} повторов`,
  };
}

/** "precision ±1%" in words — for the run caption. */
export function precisionNote(p: RunPrecision): string {
  const pctTxt = (r: number): string => `${r < 0.001 ? '<0,1' : (Math.ceil(r * 1000) / 10).toLocaleString('ru-RU')}%`;
  if (p.met) return `точность главных чисел — в пределах цели ±1% (хвост ±2%), ${p.reps} повторов`;
  return `точность ±${pctTxt(p.worst.rel)} — цель ±${targetOf(p.worst.key) * 100}% не достигнута: ${p.capped ?? 'потолок'} (${p.reps} повторов)`;
}
