/**
 * A DISTRIBUTION INSTEAD OF THREE NUMBERS.
 *
 * The engine collected the full `leadTimes` array but exposed only `leadMean` /
 * `leadP50` / `leadP95` — three numbers from which the shape cannot be
 * recovered. Per station it was worse: only `WqP50` / `WqP95`, with no raw
 * waits even in the export.
 *
 * 🔴 HOW p95 LIES. A quantile is a BOUNDARY, not a measure. It answers "how long
 * does the one who waits longer than 95 % of the others wait" and says NOTHING
 * about the 5 % beyond it: they may be 5 % at 6 seconds each, or 3 % at a
 * minute each. With bimodal service ("fast" + rare "heavy") the second hump
 * hides entirely behind p95, and the verdict "SLO met" is bought by not counting
 * part of the customers. The decision is made on the SHARE BEYOND A THRESHOLD,
 * not on p95 — the threshold comes from outside, because it is about the
 * business, not about statistics.
 *
 * ⚠ EVERYTHING HERE IS OBSERVATION, NOT PHYSICS. The only randomness in this
 * block is reservoir sampling, and it draws from a SEPARATE RNG stream (sub-seed
 * `'reservoir'`); otherwise the fingerprints that rely on bit-for-bit
 * reproducibility would shift.
 */
import type { Rng } from './rng.js';

/* ───────────────────────── Configuration ───────────────────────── */

/** Default number of histogram bins: enough to see a second hump without bloating the export. */
export const DEFAULT_HIST_BINS = 40;

/**
 * Upper limit on bins. Without it `bins: 1e7` would give an array of tens of MB
 * for EVERY replication — the same hole that `SERIES_POINT_BUDGET` closes for
 * telemetry.
 */
export const HIST_BINS_MAX = 10_000;

/** Default size of the per-station wait reservoir. */
export const DEFAULT_STATION_RESERVOIR = 1000;

/**
 * 🔴 A MEMORY GUARD, STATED AS A NUMBER. The full array of waits must not be
 * published: measured — R=50 / horizon=200 000 give 249 MB on leadTimes alone.
 * A reservoir of 1000 values × 8 stations × 50 replications is 400 000 numbers,
 * i.e. ~3.2 MB in memory and ~7 MB in JSON. The limit below keeps the worst case
 * (a hand-set `stationReservoir`) within the same bounds.
 */
export const STATION_RESERVOIR_MAX = 100_000;

/**
 * What to compute for the distribution. The `RunCfg.distribution` field is the
 * feature SWITCH: without it not a single new key appears in the result, and
 * the network runs bit-for-bit as before.
 */
export interface DistributionCfg {
  /** number of bins of the lead-time histogram (default `DEFAULT_HIST_BINS`) */
  bins?: number;
  /**
   * SLO thresholds: for each one the SHARE BEYOND THE THRESHOLD is computed.
   * Empty/not set — no shares at all (the threshold must come from outside; the
   * engine has no right to invent it).
   */
  slo?: number[];
  /**
   * Size of the wait-sample reservoir PER STATION (default
   * `DEFAULT_STATION_RESERVOIR`). `0` — do not collect a sample.
   */
  stationReservoir?: number;
}

/* ───────────────────────── Results ───────────────────────── */

/** Histogram + empirical CDF on the same edges. */
export interface Histogram {
  /** number of observations (the CDF denominator) */
  n: number;
  /** left edge of the first bin = sample minimum */
  lo: number;
  /** right edge of the last bin = sample maximum */
  hi: number;
  /** bin width; 0 — the whole sample is a single point (`hi === lo`) */
  width: number;
  /** right edges of the bins; `edges[bins-1]` equals `hi` EXACTLY (no accumulated error) */
  edges: number[];
  /**
   * Number of observations in bin i (Σ counts = n).
   *
   * 🔴 BINS ARE RIGHT-CLOSED: bin i is `(edges[i-1], edges[i]]`, and the first is
   * `[lo, edges[0]]` (the minimum has to land somewhere). An observation falling
   * EXACTLY on an edge goes to the LEFT bin — the one whose right edge equals it.
   *
   * This is not a matter of taste but consistency with `sloShare`: there a
   * violator is one STRICTLY above the threshold (`v > t`), so "within" means
   * `v ≤ t`. With left-closed bins (`[edges[i-1], edges[i])`) the same data would
   * give two DIFFERENT answers at an edge: for `histogram([0,1,2,3,4], 4)` with
   * threshold 2 the SLO report said "60 % within" while the CDF at edge 2 said
   * 40 %.
   */
  counts: number[];
  /**
   * Empirical CDF: `cdf[i]` is the share of observations `≤ edges[i]`; `cdf[bins-1] === 1`.
   *
   * INVARIANT the regression test relies on: if a threshold coincides with a bin
   * edge, `1 − cdf[i]` EQUALS `sloShare(values, edges[i], …).overAmongCompleted`
   * to the last bit. Two quantities on screen must be one quantity.
   */
  cdf: number[];
}

/**
 * 🔴 SHARE BEYOND SLO — AND ITS DENOMINATOR.
 *
 * The "survivor metric" defect has recurred FOUR times in this project, so the
 * share is published as TWO numbers with explicitly named denominators:
 *  • `overAmongCompleted` — among those that REACHED the sink within the window.
 *    Whoever abandoned, went to the DLQ or is still in transit is not included —
 *    and that is exactly the survivor metric which must not be trusted alone;
 *  • `overAmongArrivedWorstCase` — among ALL that ARRIVED within the window, with
 *    every non-completed one counted as a VIOLATOR. This is an UPPER BOUND, not
 *    an estimate: some of the non-completed are simply still in the system and
 *    will make it in time.
 * The truth is between them; both must be shown.
 */
export interface SloShare {
  /** the threshold (the same one given from outside) */
  threshold: number;
  /** observations above the threshold (strictly `>`), among the completed */
  over: number;
  /** denominator #1: reached the sink within the window */
  completed: number;
  /** denominator #2: arrived into the system within the window */
  arrived: number;
  /**
   * `arrived − completed`. May be NEGATIVE: the window is not a cohort, some of
   * the departed entered before `warmup`. A negative value signals that the
   * cohort interpretation does not work here; it is not an error.
   */
  notCompleted: number;
  /** `over / completed`; NaN if nothing completed */
  overAmongCompleted: number;
  /** `(over + max(0, notCompleted)) / arrived`; NaN if nothing arrived */
  overAmongArrivedWorstCase: number;
}

/** Shape of the distribution of one quantity. */
export interface DistributionSummary {
  n: number;
  mean: number;
  /** sample standard deviation (denominator n−1); NaN for n < 2 */
  sd: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  /** sample maximum — "the worst case that actually happened" */
  max: number;
  /**
   * Skewness (Fisher–Pearson g₁ from population moments):
   * `g₁ = (Σ(x−m)³/n) / (Σ(x−m)²/n)^{3/2}`. NaN for n < 3 or zero spread.
   * For a lognormal with coefficient of variation `c` theory gives `3c + c³` —
   * that is what the regression test checks (an independent route, not the
   * formula verified against itself).
   */
  skewness: number;
  /**
   * `p99 / p50` — how many times the tail is longer than the middle. NaN when
   * `p50 = 0`. This is the quantity that tells "everyone waits about the same"
   * (≈2) from "there is a second hump" (tens), while the mean and p95 may
   * coincide.
   */
  tailRatio: number;
  hist: Histogram;
}

/** Lead-time summary + shares beyond the thresholds. */
export interface LeadDistribution extends DistributionSummary {
  /** one element per threshold from `DistributionCfg.slo`; empty if there are no thresholds */
  slo: SloShare[];
}

/**
 * A uniform subsample of a station's waits. Published INSTEAD of the full
 * array — see `STATION_RESERVOIR_MAX`.
 */
export interface WaitSample {
  /** how many waits were observed IN TOTAL (the denominator; the sample is not it) */
  seen: number;
  /** reservoir size (the maximum that could be kept) */
  capacity: number;
  /**
   * The values. When `seen ≤ capacity` this is the whole population, otherwise
   * a uniform sample WITHOUT replacement (algorithm R).
   */
  values: number[];
}

/* ───────────────────────── Computations ───────────────────────── */

/**
 * Quantile of an ALREADY sorted array (linear interpolation, type 7).
 * Shared by the engine and the distribution block — otherwise a station's
 * `WqP95` and the distribution's `p95` would be computed by two different
 * formulas and diverge for no reason.
 */
export function quantileSorted(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0]!;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

/** Configuration check — loud (jidoka): a broken setting must fail at start. */
export function validateDistributionCfg(cfg: DistributionCfg): void {
  if (cfg.bins !== undefined) {
    if (!Number.isInteger(cfg.bins) || cfg.bins < 1 || cfg.bins > HIST_BINS_MAX) {
      throw new Error(
        `distribution.bins должен быть целым в [1, ${HIST_BINS_MAX}], получено ${cfg.bins}`,
      );
    }
  }
  if (cfg.stationReservoir !== undefined) {
    if (
      !Number.isInteger(cfg.stationReservoir)
      || cfg.stationReservoir < 0
      || cfg.stationReservoir > STATION_RESERVOIR_MAX
    ) {
      throw new Error(
        `distribution.stationReservoir должен быть целым в [0, ${STATION_RESERVOIR_MAX}], получено ${cfg.stationReservoir}`,
      );
    }
  }
  for (const t of cfg.slo ?? []) {
    // a NaN threshold would silently give "0 violators out of 12000" — i.e. a made-up green report
    if (!Number.isFinite(t) || t < 0) {
      throw new Error(`distribution.slo: порог должен быть конечным ≥ 0, получено ${t}`);
    }
  }
}

/**
 * Equal-width histogram over the sample's [min, max] range.
 *
 * ⚠ The edges come FROM THE DATA rather than from outside: a histogram with a
 * cut-off tail is exactly the lie this block is meant to cure.
 *
 * ⚠ Bins are RIGHT-CLOSED (`(edges[i-1], edges[i]]`, the first is `[lo, edges[0]]`) —
 * see the doc of `Histogram.counts`: otherwise the CDF at an edge and the share
 * beyond a threshold give different answers on the same data.
 */
export function histogram(sorted: number[], bins: number): Histogram {
  const n = sorted.length;
  if (n === 0) {
    return { n: 0, lo: NaN, hi: NaN, width: NaN, edges: [], counts: [], cdf: [] };
  }
  const lo = sorted[0]!;
  const hi = sorted[n - 1]!;
  const counts = new Array<number>(bins).fill(0);
  const edges = new Array<number>(bins).fill(0);
  if (hi === lo) {
    // degenerate sample: ZERO width, everything in the first bin. Stretching the
    // range "for looks" would draw a spread that does not exist
    for (let i = 0; i < bins; i++) edges[i] = lo;
    counts[0] = n;
    const cdf = new Array<number>(bins).fill(1);
    return { n, lo, hi, width: 0, edges, counts, cdf };
  }
  const width = (hi - lo) / bins;
  for (let i = 0; i < bins; i++) edges[i] = lo + width * (i + 1);
  // the last edge is EXACTLY the maximum: accumulated error would otherwise leave
  // the maximum "beyond" the histogram, and the last bin's cdf would not be one
  edges[bins - 1] = hi;
  for (const x of sorted) {
    // RIGHT-CLOSED: `ceil(…) − 1` puts an exact hit on an edge into the LEFT
    // bin. `floor(…)` would put it into the right one — and `cdf[i]` would be the
    // share STRICTLY below the edge, diverging from `sloShare` (which uses `v > t`).
    // The minimum gives −1 (the first bin is closed on the left), the maximum gives bins: clamp.
    let k = Math.ceil((x - lo) / width) - 1;
    if (k < 0) k = 0;
    if (k >= bins) k = bins - 1;
    counts[k]!++;
  }
  const cdf = new Array<number>(bins).fill(0);
  let acc = 0;
  for (let i = 0; i < bins; i++) {
    acc += counts[i]!;
    cdf[i] = acc / n;
  }
  return { n, lo, hi, width, edges, counts, cdf };
}

/** Shape of the distribution of an array of values (the array is NOT mutated). */
export function summarize(values: number[], bins: number = DEFAULT_HIST_BINS): DistributionSummary {
  const n = values.length;
  const sorted = [...values].sort((a, b) => a - b);
  if (n === 0) {
    return {
      n: 0, mean: NaN, sd: NaN, p50: NaN, p90: NaN, p95: NaN, p99: NaN, max: NaN,
      skewness: NaN, tailRatio: NaN, hist: histogram(sorted, bins),
    };
  }
  let s = 0;
  for (const x of values) s += x;
  const mean = s / n;
  let m2 = 0;
  let m3 = 0;
  for (const x of values) {
    const d = x - mean;
    m2 += d * d;
    m3 += d * d * d;
  }
  // SAMPLE standard deviation: denominator n−1 (Bessel), not n. The difference
  // shows only on a SMALL sample — the test uses `[0, 10]`: the correct 7.0711
  // versus 5 from the population formula. On 500 000 observations both give the
  // same value, which is why the mutant `m2/(n−1)` → `m2/n` survived all earlier
  // tests: none of them had a small sample.
  const sd = n > 1 ? Math.sqrt(m2 / (n - 1)) : NaN;
  const varPop = m2 / n;
  /**
   * ⚠ There is deliberately NO second conjunct here. `varPop === 0` means all
   * values equal the mean, so `m3 === 0` as well, and the expression itself
   * yields `0 / 0 = NaN` — exactly what is needed. The former guard
   * `varPop > 0` was DEAD code: both of its branches returned NaN and no
   * mutation could kill it, while the comment next to it claimed it "catches
   * division by zero". The zero-spread test lives in `distribution.test.ts` and
   * checks the RESULT (NaN), not the presence of a line.
   */
  const skewness = n > 2 ? (m3 / n) / Math.pow(varPop, 1.5) : NaN;
  const p50 = quantileSorted(sorted, 0.5);
  const p99 = quantileSorted(sorted, 0.99);
  return {
    n,
    mean,
    sd,
    p50,
    p90: quantileSorted(sorted, 0.9),
    p95: quantileSorted(sorted, 0.95),
    p99,
    max: sorted[n - 1]!,
    skewness,
    // division by zero would give Infinity, but "the middle is instantaneous" is
    // not "the tail is infinite": the quantity is simply undefined in that case
    tailRatio: p50 > 0 ? p99 / p50 : NaN,
    hist: histogram(sorted, bins),
  };
}

/** Share beyond a threshold with BOTH denominators — see the doc of `SloShare`. */
export function sloShare(values: number[], threshold: number, arrived: number): SloShare {
  let over = 0;
  for (const v of values) if (v > threshold) over++;
  const completed = values.length;
  const notCompleted = arrived - completed;
  return {
    threshold,
    over,
    completed,
    arrived,
    notCompleted,
    overAmongCompleted: completed > 0 ? over / completed : NaN,
    overAmongArrivedWorstCase: arrived > 0 ? (over + Math.max(0, notCompleted)) / arrived : NaN,
  };
}

/** Full lead-time summary: shape + shares beyond the thresholds. */
export function leadDistribution(
  leadTimes: number[],
  arrived: number,
  cfg: DistributionCfg,
): LeadDistribution {
  const bins = cfg.bins ?? DEFAULT_HIST_BINS;
  return {
    ...summarize(leadTimes, bins),
    slo: (cfg.slo ?? []).map((t) => sloShare(leadTimes, t, arrived)),
  };
}

/**
 * Reservoir sampling (Vitter's algorithm R) — a uniform sample of fixed size
 * from a stream of UNKNOWN length, in one pass and without storing the stream.
 *
 * ⚠ The RNG is a SEPARATE stream. Using the shared one would shift all
 * subsequent service and routing draws, and the bit-for-bit reproducibility
 * behind the sha256 fingerprints in `forkjoin.test.ts` and `telemetry.test.ts`
 * would collapse merely from TURNING observation ON.
 */
export class Reservoir {
  readonly capacity: number;
  private readonly rng: Rng;
  private readonly buf: number[] = [];
  private n = 0;

  constructor(capacity: number, rng: Rng) {
    this.capacity = capacity;
    this.rng = rng;
  }

  /** how many values have passed through the sampler IN TOTAL */
  get seen(): number {
    return this.n;
  }

  offer(x: number): void {
    this.n++;
    if (this.capacity <= 0) return;
    if (this.buf.length < this.capacity) {
      this.buf.push(x);
      return;
    }
    // index in [0, n): if it lands inside the reservoir — replace; otherwise the value is dropped.
    // The probability of staying is the same for each of the n values — that is what uniform means
    const j = Math.floor(this.rng() * this.n);
    if (j < this.capacity) this.buf[j] = x;
  }

  toSample(): WaitSample {
    return { seen: this.n, capacity: this.capacity, values: [...this.buf] };
  }
}
