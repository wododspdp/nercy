/**
 * A DISTRIBUTION INSTEAD OF THREE NUMBERS in the Builder (screen part).
 *
 * The panel used to show `lead p50` and `lead p95` — two numbers from which the
 * shape cannot be reconstructed. Collected here is exactly what was missing to
 * make a decision: the histogram, the empirical CDF, P99 and the maximum, the
 * SHARE BEYOND THE THRESHOLD and the tail shape.
 *
 * 🔴 HOW p95 LIES. A quantile is a BOUNDARY, not a measure. "p95 = 7.7 at SLO 12"
 * means only "the boundary of five percent lies inside the SLO" and says NOTHING
 * about those percent themselves: there may be 5 % at 8 units each, or 3 % at a
 * hundred. The decision is made on the share beyond the threshold and on how
 * far the worst one went; p95 is good only as a boundary.
 *
 * ⚠ THE ENGINE COMPUTES THE NUMBERS. All quantities here come from `@ops/core`
 * functions (`leadDistribution`, `summarize`, `sloShare`) — the same ones that
 * are locked by the core tests and used by the export. The panel has no
 * arithmetic of its own: a second numeric stack would make a discrepancy with
 * the export indistinguishable from a bug.
 */
import {
  DEFAULT_HIST_BINS, DEFAULT_STATION_RESERVOIR, leadDistribution,
  type DistributionCfg, type Histogram, type LeadDistribution, type RunResult,
} from '@ops/core';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/* ───────────────────────── run setup ───────────────────────── */

/** Number of histogram bins in the Builder: the same as the core default. */
export const SANDBOX_HIST_BINS = DEFAULT_HIST_BINS;
/** Reservoir of waits per station — the raw material for the `station-waits.csv` export. */
export const SANDBOX_STATION_RESERVOIR = DEFAULT_STATION_RESERVOIR;

/**
 * Observation setup for the current SLO threshold.
 *
 * `threshold === null` — there is NO threshold, and the `slo` key does not
 * appear at all: the engine has no right to invent a threshold, and a reader of
 * the export should not have to tell "slo: []" from "slo not set".
 */
export function distCfgFor(threshold: number | null): DistributionCfg {
  return {
    bins: SANDBOX_HIST_BINS,
    stationReservoir: SANDBOX_STATION_RESERVOIR,
    ...(threshold !== null ? { slo: [threshold] } : {}),
  };
}

/** A threshold is accepted only if it is finite and ≥ 0 (as in `validateDistributionCfg`). */
export function normalizeThreshold(v: number | undefined): number | null {
  if (v === undefined || !Number.isFinite(v) || v < 0) return null;
  return v;
}

/**
 * Recomputing the shape for a NEW threshold without a re-run.
 *
 * The shape (`summarize`) and the sample of waits do not depend on the
 * threshold — only the shares do. So changing the threshold does not require
 * re-running the physics, but it MUST go over all replications: otherwise the
 * `slo.csv` export would keep the old threshold while the screen showed the new
 * one — and the header would lie.
 */
export function repsWithLeadDist(reps: RunResult[], cfg: DistributionCfg): RunResult[] {
  return reps.map((r) => ({ ...r, leadDist: leadDistribution(r.leadTimes, r.arrivals, cfg) }));
}

/**
 * The shape OVER ALL replications at once.
 *
 * The screen shows the pooled sample, not the first replication and not the
 * mean of their histograms: a second hump of 3 % of the flow is easy to take for
 * noise on one run, and bins with DIFFERENT boundaries (each replication has its
 * own minimum and maximum) cannot be averaged at all. The denominators add up
 * honestly: `n` is the sum of those who got through, `arrived` is the sum of arrivals.
 */
export function pooledLeadDist(reps: RunResult[], cfg: DistributionCfg): LeadDistribution {
  const all: number[] = [];
  let arrived = 0;
  for (const r of reps) {
    for (const lt of r.leadTimes) all.push(lt);
    arrived += r.arrivals;
  }
  return leadDistribution(all, arrived, cfg);
}

/* ───────────────── two p95s: which one and what for ───────────────── */

/**
 * 🔴 ONE SCREEN HAD TWO DIFFERENT p95s UNDER ONE NAME.
 *
 * `SandboxRunResult.leadP95` is `mean(reps.map(r => r.leadP95))`, the MEAN OF
 * PER-REPLICATION QUANTILES. `leadDist.p95` is the QUANTILE OF THE POOLED SAMPLE.
 * Both were printed as "p95", one right above the other.
 *
 * MEASUREMENT (bimodal scene, Builder defaults, seed 42):
 *   mean over replications  7.7701   (replications: 9.199, 6.595, 7.542, 8.575, 6.940)
 *   pooled quantile         7.4493
 *   discrepancy             4.31 %
 * AND THE RANKING IS THE OPPOSITE: by the replication mean the bimodal one is
 * worse (7.7701 against 7.6299), by the pool — the twin (7.4493 against 7.6417).
 * So the top line of the screen refuted the paradox the panel below it proves.
 *
 * WHY THE POOL IS RIGHT FOR THE SLO VERDICT:
 *  1. The SLO question is about the FLOW OF CUSTOMERS ("what share did not get
 *     what was promised"), not about "what is the typical p95 of one run". The
 *     direct empirical estimate of the former is the quantile of the whole sample.
 *  2. The point of the block is to compare the BOUNDARY and the SHARE BEYOND IT.
 *     They must not be computed on DIFFERENT samples: then "p95 inside the SLO,
 *     but 3 % beyond the threshold" could be an artifact of comparing two
 *     different numbers rather than a property of the network. The share is
 *     computed on the pool — so the boundary must be on the pool too.
 *  3. The mean of per-replication quantiles estimates a DIFFERENT quantity —
 *     `E[p95 of one finite-length run]` — and for a heavy tail it is biased
 *     relative to the population p95 (measured: 4.31 %).
 *
 * WHY `sloRepsOk` STAYS ON THE PER-REPLICATION p95: it answers the question
 * "how many RUNS made it", and that question has no other raw material. Its
 * on-screen label says exactly that — "реплик с p95≤SLO: 4/5" (replications
 * with p95≤SLO) — so the name and the quantity match. Moving it to the pool
 * would break the question itself.
 */
export const SANDBOX_P95_NOTE =
  'Два p95 — РАЗНЫЕ величины: «ср.по репликациям» — среднее квантилей R прогонов, '
  + '«объединённой выборки» — квантиль всех наблюдений сразу. Расходятся тем сильнее, '
  + 'чем тяжелее хвост (замер на бимодальной сцене: 7.77 против 7.45, 4.3 %), и могут '
  + 'ранжировать сети ПРОТИВОПОЛОЖНО. Вердикт SLO и доля за порогом считаются по '
  + 'объединённой выборке — граница и доля обязаны приходить из одной выборки.';

/* ───────────────────────── output for the screen ───────────────────────── */

/**
 * 🔴 MATERIALITY THRESHOLD OF THE DISAGREEMENT — THE SHARE.
 *
 * The "conclusions differ" banner used to light up on `p95 ≤ threshold && over > 0`,
 * i.e. ALMOST ALWAYS when the boundary is inside the SLO: any live network has
 * at least one observation beyond the threshold. Proof of the defect: on the
 * UNIMODAL twin at SLO 20 the banner was on for 9 seeds out of 10, shouting
 * about "8 observations, 0.036 %". The loudest banner of the panel carried no information.
 *
 * THE MEASUREMENT that set the number (Builder defaults, SLO 20, 10 seeds):
 *   bimodal scene   share 2.88…3.23 %      worst 4.03…7.60 × threshold
 *   unimodal twin   share 0.0000…0.3214 %  worst 0.91…2.08 × threshold
 * The 0.5 % threshold lies BETWEEN them with a margin of 5.8× downwards and 1.6× upwards.
 */
export const DISAGREE_MIN_SHARE = 0.005;

/**
 * 🔴 MATERIALITY THRESHOLD — THE TAIL. A second way into the same banner,
 * because "0.01 % of customers wait fifty times longer than promised" is
 * material although the share is negligible. The share alone would hide such a case.
 * From the same measurement: bimodal 4.03…7.60, twin 0.91…2.08 — the threshold 3 is in between.
 */
export const DISAGREE_MIN_WORST = 3;

/**
 * Two conclusions about one network: by the p95 boundary and by the share
 * beyond the threshold. They are COMPARED, not one chosen: the point of the
 * block is that they diverge on bimodal service.
 */
export interface SloVerdict {
  threshold: number;
  /** p95 ≤ threshold — "met by p95" */
  p95Ok: boolean;
  p95: number;
  /** margin (or overshoot) of the boundary relative to the threshold, as a fraction: (threshold − p95)/threshold */
  p95Slack: number;
  /** share beyond the threshold among those who GOT THROUGH (NaN — nobody got through) */
  overShare: number;
  /** upper bound: those who did not get through are counted as violators */
  overShareWorst: number;
  /** how many observations are beyond the threshold and out of how many */
  over: number;
  completed: number;
  /** how many times the worst one exceeded the threshold (max / threshold) */
  worstRatio: number;
  /**
   * 🔴 THE CONCLUSIONS DIFFER AND THE DISAGREEMENT IS MATERIAL: the boundary is
   * inside the SLO, while beyond it there is either a NOTICEABLE share
   * (`≥ DISAGREE_MIN_SHARE`) or someone who went FAR (`worstRatio ≥ DISAGREE_MIN_WORST`).
   * Without a materiality threshold this flag was true almost always — see the doc on the constants.
   */
  disagree: boolean;
  /**
   * Someone is beyond the threshold, but few and not far. We do not keep silent
   * about it (the numbers are on screen anyway) but do not shout either: a quiet
   * line instead of a red banner.
   */
  disagreeMinor: boolean;
}

export function sloVerdict(d: LeadDistribution, threshold: number): SloVerdict | null {
  const s = d.slo.find((x) => x.threshold === threshold);
  if (s === undefined) return null;
  // THE BOUNDARY IS INCLUSIVE: the promise "≤ T" is kept at exactly T too. The same
  // convention as `sloShare` (a violator is strictly `> T`) and the bin CDF;
  // the mutation `<=` → `<` would declare someone who made it exactly on time a violator
  const p95Ok = d.p95 <= threshold;
  const worstRatio = threshold > 0 ? d.max / threshold : Number.NaN;
  /*
   * MATERIALITY. `over > 0` by itself means nothing: one observation beyond the
   * threshold can almost always be found. The disagreement is material if a
   * noticeable SHARE is beyond the threshold or someone went FAR. A NaN share
   * (nobody got through) compares as false — and rightly so: there is nothing to judge.
   */
  const material = s.overAmongCompleted >= DISAGREE_MIN_SHARE || worstRatio >= DISAGREE_MIN_WORST;
  return {
    threshold,
    p95Ok,
    p95: d.p95,
    p95Slack: threshold > 0 ? (threshold - d.p95) / threshold : Number.NaN,
    overShare: s.overAmongCompleted,
    overShareWorst: s.overAmongArrivedWorstCase,
    over: s.over,
    completed: s.completed,
    worstRatio,
    // "met by the boundary", someone is beyond the threshold, AND there really are
    // many of them or they really are far — exactly the case where a decision by p95
    // is bought by not counting some of the customers
    disagree: p95Ok && s.over > 0 && material,
    disagreeMinor: p95Ok && s.over > 0 && !material,
  };
}

/**
 * How unlike "everyone waits about the same" the distribution is.
 * A separate function, because the caption for the tail shape must be tied to a
 * number, not a feeling: `tailRatio` (P99/P50) and skewness are the very
 * quantities that separate networks whose p95 coincided.
 */
export function tailShapeNote(d: LeadDistribution): string {
  if (!Number.isFinite(d.tailRatio)) return 'форма хвоста не определена (медиана ноль или наблюдений нет)';
  if (d.tailRatio >= 10) return 'хвост в разы длиннее середины — это не шум, а второй режим работы';
  if (d.tailRatio >= 4) return 'хвост заметно длиннее середины';
  return 'хвост короткий: середина и хвост одного порядка';
}

/** A histogram bar ready for drawing (boundaries + share). */
export interface HistBar {
  i: number;
  lo: number;
  hi: number;
  count: number;
  /** share of observations in the bin (0 for an empty sample) */
  share: number;
  /** empirical CDF at the bin's right boundary */
  cdf: number;
}

export function histBars(h: Histogram): HistBar[] {
  const out: HistBar[] = [];
  for (let i = 0; i < h.counts.length; i++) {
    out.push({
      i,
      lo: i === 0 ? h.lo : h.edges[i - 1]!,
      hi: h.edges[i]!,
      count: h.counts[i]!,
      share: h.n > 0 ? h.counts[i]! / h.n : 0,
      cdf: h.cdf[i]!,
    });
  }
  return out;
}

/* ───────────────────────── scenes for comparison ───────────────────────── */

/**
 * 🔴 THE POINT OF THE BLOCK — A SCENE WHERE p95 DOES NOT TELL NETWORKS APART BUT THE SHARE DOES.
 *
 * Bimodal service: almost the whole flow is served fast, while 3 % goes to a
 * "hard case" with a fixed 25 units (cv=0). The second mode takes 3 % and fits
 * entirely inside the 5 % that p95 says nothing about — so on screen it is
 * visible only through the histogram and the share beyond the threshold.
 *
 * ⚠ THE WORDING WAS CORRECTED BY MEASUREMENT — see the doc on `unimodalTwinScene`.
 * It used to say here and in the tests "p95 ranks the twin WORSE", which was
 * true ONLY at seed 42: over 10 seeds the sign of the difference flips in 6 of 10.
 * The claim of the block is now what holds on EVERY seed: by p95 the networks
 * are INDISTINGUISHABLE, by the share beyond the threshold they differ by tens
 * and hundreds of times.
 */
export function bimodalScene(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [
      {
        id: 'S1', label: 'обычное обслуживание', serviceMean: 1, serviceCv: 1, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 0.97 }, { to: 'S2', prob: 0.03 }],
      },
      {
        // cv = 0 — deterministic work: the "hard case" takes exactly 25
        id: 'S2', label: 'тяжёлый случай', serviceMean: 25, serviceCv: 0, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
    ],
  };
}

/**
 * THE UNIMODAL TWIN: one station, no second mode. λ is chosen so that p95
 * MATCHES the bimodal scene — otherwise the comparison would prove the obvious
 * ("worse on every metric is worse") rather than that p95 and the share beyond
 * the threshold answer DIFFERENT questions.
 *
 * 🔴 THERE USED TO BE A CLAIM HERE THAT HELD ON ONE SEED. The previous wording
 * promised "p95: the twin is WORSE, +2.6 %" and backed it with one run at seed 42.
 * A MEASUREMENT OVER 10 SEEDS (Builder defaults: R=5, warm-up 1000, horizon 8000,
 * SLO 20) showed that the sign of the difference is NOT STABLE:
 *
 *   seed     p95 bimod.  p95 twin     ratio       share>20 bimod. share>20 twin
 *      42      7.4493      7.6417      1.0258       3.0484 %       0.0362 %
 *       7      7.1896      7.2963      1.0148       3.0491 %       0.0181 %
 *      11      8.0396      8.3303      1.0362       2.8845 %       0.2580 %
 *     100      7.4305      7.8282      1.0535       3.0141 %       0.0000 %
 *       1      7.9431      7.8915      0.9935 ←     3.0801 %       0.1182 %
 *       2      8.4387      8.2157      0.9736 ←     3.2293 %       0.3214 %
 *       3      7.2636      7.1553      0.9851 ←     3.0410 %       0.1133 %
 *    2026      8.0554      8.0423      0.9984 ←     3.0016 %       0.0045 %
 *     555      8.1052      7.9520      0.9811 ←     2.9437 %       0.1239 %
 *   31337      8.7959      8.0431      0.9144 ←     3.0659 %       0.1446 %
 *
 * The arrow marks a sign FLIP — 6 seeds out of 10. The claimed "+2.6 %" lies
 * inside the spread: the bimodal scene's own p95 wanders over 7.19…8.80 (±10 %).
 * Means over 10 seeds: 7.871 against 7.840 — a 0.4 % difference; the paired
 * confidence interval of the difference COVERS ZERO.
 *
 * WHAT HOLDS ON EVERY SEED (and is locked in `dist-view.test.ts`):
 *  • by p95 the networks are INDISTINGUISHABLE — the ratio is within 0.914…1.054, the sign is undefined;
 *  • by the share beyond threshold 20 they differ by 10…∞ times: 2.88…3.23 % against
 *    0.0000…0.3214 %. THIS is the point of the block — not "p95 lies about the
 *    order" but "p95 does not answer the question at all, and the share does".
 *
 * λ = 0.63, not 0.615 as in the core, because in the Builder the inter-arrival
 * time is LOGNORMAL (cv=1), not exponential: at λ=0.615 the twin is noticeably
 * less loaded and would win on p95 systematically, i.e. p95 and the share would
 * say THE SAME THING and the scene would stop showing anything. λ here
 * calibrates the EQUALITY of p95 (7.871 against 7.840 on average over 10
 * seeds) rather than fitting the sign to one seed — and the equality was
 * checked on a SEPARATE set of seeds that took no part in the tuning.
 */
export function unimodalTwinScene(): SandboxNet {
  return {
    source: { lambda: 0.63, cv: 1 },
    stations: [
      {
        id: 'S1', label: 'одногорбый близнец', serviceMean: 1, serviceCv: 1, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
    ],
  };
}

export interface DistScene {
  id: string;
  label: string;
  note: string;
  make: () => SandboxNet;
}

export const DIST_SCENES: readonly DistScene[] = [
  {
    id: 'bimodal',
    label: '⛰⛰ Бимодальная',
    note: '97 % быстро + 3 % «тяжёлый случай» по 25 — вторая горка целиком прячется за p95',
    make: bimodalScene,
  },
  {
    id: 'unimodal-twin',
    label: '⛰ Одногорбый близнец',
    // "even slightly worse" was removed: the sign of the p95 difference flips with the seed
    // (6 of 10). The only stable fact is that by p95 the networks are INDISTINGUISHABLE
    note: 'p95 такой же, как у бимодальной (разница внутри шума), но второго режима нет — сравни долю за порогом',
    make: unimodalTwinScene,
  },
];
