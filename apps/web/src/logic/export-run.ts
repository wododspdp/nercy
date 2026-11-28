/**
 * Run export: JSON (full) and CSV (for a spreadsheet).
 *
 * PURE functions, no DOM. The rule: an export without the `seed`, the engine version and the
 * network hash is useless — the numbers cannot be reproduced, so there is nothing to argue about.
 */
import {
  ENGINE_VERSION, hashNetwork,
  type DistributionCfg, type LeadDistribution, type NetworkCfg, type RunResult, type SeriesPoint,
} from '@ops/core';
import { pooledLeadDist } from './dist-view.js';

/**
 * 🔴 THE EXPORT USED TO CONTAIN NOT A SINGLE NUMBER FROM THE SCREEN.
 *
 * The distribution panel shows the shape over the POOLED sample of all
 * replications (`pooledLeadDist`), while all three tables of the block were
 * written strictly PER REPLICATION — the pool was nowhere. The measured
 * discrepancy (Builder defaults, seed 42, bimodal scene): screen `p95 = 7.4493`
 * against replications {9.199, 6.595, 7.542, 8.575, 6.940}; screen `n = 17 452`
 * against {3536, 3506, 3543, 3422, 3445}; screen "share 3.048 %" against
 * {3.592, 2.424, 2.935, 3.098, 3.193} %. Meanwhile the caption under the panel
 * promised "the raw data and THE SAME SHAPE are in the export".
 *
 * The pool is written as a SEPARATE group of rows with the label `pool` in the
 * `replication` column — not as a "total" row and not as a replacement: both
 * quantities are legitimate and answer different questions ("how much in one
 * run" against "what is the shape over the whole measurement"). The label is
 * non-numeric on purpose: `-1` or `5` would mix with replication numbers when
 * sorting and summing in someone else's tool.
 */
export const POOL_LABEL = 'pool';

/**
 * Everything that affects the numbers must be here. There used to be a gap:
 * `maxVisits` changed throughput by 14% and dropped from 0 to 4699, while the
 * headers of the two runs were byte-identical — "reproduce from the export"
 * became impossible.
 */
export interface RunExportMeta {
  seed: number;
  replications: number;
  warmup: number;
  horizon: number;
  /** circulation fuse (affects dropped/throughput) */
  maxVisits?: number;
  /** DLQ node for requests cut by the fuse */
  dlqOnMaxVisits?: string;
  /** telemetry resolution: without it the series of a re-run will not match */
  telemetryBucket?: number;
  /** export timestamp; passed from outside — the module stays deterministic */
  exportedAt?: string;
  /** where the run comes from: a task, a challenge, the Builder */
  source?: string;
  /**
   * Setup of distribution observation. It does not touch the physics (locked by
   * `lead-dist.test.ts`: leadTimes are element-wise the same), but it fully
   * defines THE NUMBERS IN THE EXPORT: `bins` — the boundaries of the histogram
   * and CDF bins, `slo` — which thresholds are computed at all,
   * `stationReservoir` — which waits made it into the sample (drawn from a
   * separate RNG stream). So the field must be both in the header and in
   * `runHash`: without it two exports with DIFFERENT histograms would be
   * indistinguishable by the header — the same defect `maxVisits` and
   * `telemetryBucket` had.
   */
  distribution?: DistributionCfg;
  /**
   * The "nothing to measure on" flag — from the run result. It does NOT change
   * the physics and so is not part of `runHash` (`hashRun` drops it along with
   * the timestamp and the source), but it must be in the header: without it the
   * `meta.csv` of a garbage run is indistinguishable from an honest one.
   */
  scarce?: {
    observed: number;
    perReplication: number;
    threshold: number;
    affects: 'per-replication' | 'both';
  } | null;
}

/**
 * Run parameters in the form the engine accepts (for an exact re-run).
 *
 * 🔴 `replication` USED NOT TO BE PASSED, and a re-run from an export with
 * `replications: 3` in the header reproduced ONLY REPLICATION ZERO — the same
 * thing three times in a row. The engine is seeded by the pair
 * `(seed, replication)`; without the second member "repeat the run" means
 * "repeat a fraction of it".
 *
 * The index is a SEPARATE argument, not a header field: the header holds
 * `replications` (how many there are), and putting "which one" there too would
 * keep two different meanings in one field. A full re-run is the loop
 * `for (r = 0; r < meta.replications; r++) simulate(net, runCfgFromMeta(meta, r))`.
 * With `replication === undefined` the field does not appear at all — the
 * engine takes zero itself, and not a byte of the result changes for older calls.
 */
export function runCfgFromMeta(meta: RunExportMeta, replication?: number): {
  seed: number; warmup: number; horizon: number; replication?: number;
  maxVisits?: number; dlqOnMaxVisits?: string; telemetry?: { bucket: number };
  distribution?: DistributionCfg;
} {
  return {
    seed: meta.seed,
    warmup: meta.warmup,
    horizon: meta.horizon,
    ...(replication !== undefined ? { replication } : {}),
    ...(meta.maxVisits !== undefined ? { maxVisits: meta.maxVisits } : {}),
    ...(meta.dlqOnMaxVisits !== undefined ? { dlqOnMaxVisits: meta.dlqOnMaxVisits } : {}),
    ...(meta.telemetryBucket !== undefined ? { telemetry: { bucket: meta.telemetryBucket } } : {}),
    // without this a re-run from the export would give a run WITHOUT the distribution —
    // i.e. a different result under a byte-identical header
    ...(meta.distribution !== undefined ? { distribution: meta.distribution } : {}),
  };
}

export interface RunExport {
  kind: 'ops-architect/run-export';
  version: 1;
  /** `netHash` — over the network, `runHash` — over the network TOGETHER with the run parameters */
  engine: { version: string; netHash: string; runHash: string };
  run: RunExportMeta;
  net: NetworkCfg;
  /** aggregates per replication, as the engine returned them */
  replicationsData: RunResult[];
  /**
   * By default raw lead times are not duplicated in the JSON — they are exported
   * as a separate CSV anyway and take ~80% of the volume (run.json of a default
   * run: 0.88 MB, of which 0.71 MB is leadTimes; at R=50/horizon=200k — 249 MB).
   */
  leadTimesIncluded: boolean;
}

export interface RunExportOptions {
  /** include raw lead times right in the JSON (heavy — see `leadTimesIncluded`) */
  includeLeadTimes?: boolean;
}

/** Hash of the whole experiment: the network + everything that defines the run. */
export function hashRun(net: NetworkCfg, meta: RunExportMeta): string {
  // `scarce` is dropped along with the timestamp and the source: it is a property of
  // the RESULT, not a run parameter. Otherwise one and the same experiment would change
  // its hash depending on how many requests got through — and "repeat by hash" would break
  const { exportedAt: _t, source: _s, scarce: _sc, ...physics } = meta;
  return hashNetwork({ net, run: physics });
}

/** Full export: configuration + aggregates + series + everything needed for a re-run. */
export function buildRunExport(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
  opts: RunExportOptions = {},
): RunExport {
  const includeLeadTimes = opts.includeLeadTimes === true;
  return {
    kind: 'ops-architect/run-export',
    version: 1,
    engine: { version: ENGINE_VERSION, netHash: hashNetwork(net), runHash: hashRun(net, meta) },
    run: meta,
    net,
    replicationsData: includeLeadTimes ? results : results.map((r) => ({ ...r, leadTimes: [] })),
    leadTimesIncluded: includeLeadTimes,
  };
}

export function runExportToJson(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
  opts: RunExportOptions = {},
): string {
  return JSON.stringify(buildRunExport(net, results, meta, opts), null, 2);
}

/* ───────────────────────── CSV ───────────────────────── */

/**
 * Format guardrail: separator `,`, decimal point `.`, UTF-8 WITH BOM.
 * Without a BOM Excel opens Cyrillic in headers as garbage, and "exported → looked"
 * turns into "exported → fixed the encoding".
 */
const BOM = '﻿';

function csvCell(x: string | number): string {
  if (typeof x === 'number') {
    // NaN ("no observations") and ±∞ ("unbounded") are DIFFERENT things and must not be collapsed
    // into one empty cell: fmtMetric in the UI tells them apart, and the export must too
    if (Number.isFinite(x)) return String(x);
    if (Number.isNaN(x)) return '';
    return x > 0 ? 'Infinity' : '-Infinity';
  }
  // \r also breaks the row in half of the parsers — escaped along with \n
  return /[",\n\r]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}

function csvRows(header: string[], rows: Array<Array<string | number>>): string {
  return BOM + [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';
}

/** Reproducibility header — the same in every CSV: without it a table is anonymous. */
function metaRows(meta: RunExportMeta, netHash: string, runHash: string): Array<Array<string | number>> {
  const rows: Array<Array<string | number>> = [
    ['seed', meta.seed],
    ['replications', meta.replications],
    ['warmup', meta.warmup],
    ['horizon', meta.horizon],
  ];
  // parameters that change the numbers: written EXPLICITLY, including when not set —
  // the reader should not have to tell "no field" from "field at its default"
  rows.push(['maxVisits', meta.maxVisits ?? 'по умолчанию']);
  rows.push(['dlqOnMaxVisits', meta.dlqOnMaxVisits ?? 'нет']);
  rows.push(['telemetryBucket', meta.telemetryBucket ?? 'нет']);
  /**
   * Distribution setup — as three SEPARATE rows, not one "enabled". A histogram
   * on 8 bins and on 40 are different tables, threshold 12 and threshold 20 are
   * different shares, reservoir 100 and 1000 are different samples; a row
   * "distribution=yes" would distinguish none of these cases.
   * The threshold separator is `;`: a comma inside a cell would spill into the next column.
   */
  const d = meta.distribution;
  rows.push(['distBins', d === undefined ? 'нет' : d.bins ?? 'по умолчанию']);
  rows.push(['distSlo', d === undefined || (d.slo?.length ?? 0) === 0 ? 'нет' : d.slo!.join(';')]);
  rows.push(['distStationReservoir', d === undefined ? 'нет' : d.stationReservoir ?? 'по умолчанию']);
  /**
   * THE "NOTHING TO MEASURE ON" FLAG — IN THE HEADER.
   *
   * A comment in the store promised that the flag "goes into the export", but
   * the `meta.csv` of a garbage run was indistinguishable from an honest one:
   * the numbers in the files were the same, and nothing said that they were
   * computed from a handful of observations.
   *
   * It is ALWAYS written, including "нет" (no) — otherwise a missing row would
   * read as "an old-format file", not as "there were enough observations". Both
   * denominators are named: `observed` — the pooled sample, `perReplication` —
   * means over replications; a single verdict for the whole file would be a lie
   * (this is what `affects` is for).
   *
   * The flag is deliberately NOT part of `runHash`: it is a property of the
   * RESULT, not a run parameter, and does not change the physics — two runs with
   * the same physics must have the same hash.
   */
  const sc = meta.scarce;
  rows.push(['scarce', sc === undefined || sc === null ? 'нет' : 'да']);
  rows.push(['scarceObserved', sc == null ? '' : sc.observed]);
  rows.push(['scarcePerReplication', sc == null ? '' : sc.perReplication]);
  rows.push(['scarceThreshold', sc == null ? '' : sc.threshold]);
  rows.push(['scarceAffects', sc == null ? '' : sc.affects]);
  rows.push(['engineVersion', ENGINE_VERSION], ['netHash', netHash], ['runHash', runHash]);
  if (meta.source !== undefined) rows.push(['source', meta.source]);
  if (meta.exportedAt !== undefined) rows.push(['exportedAt', meta.exportedAt]);
  return rows;
}

/** The "run header" table — what makes the numbers reproducible. */
export function metaCsv(net: NetworkCfg, meta: RunExportMeta): string {
  return csvRows(['key', 'value'], metaRows(meta, hashNetwork(net), hashRun(net, meta)));
}

/**
 * Per-node table: one row = station × replication.
 *
 * `WqP99` and `WqMax` are CONDITIONAL columns, like the engine fields
 * themselves. Always emitting them would print two empty columns on every run
 * without observation; never emitting them would silently lose the very thing
 * the block was made for (the tail).
 *
 * 🔴 THE `abandoned` COLUMN USED TO BE MISSING ALTOGETHER. The whole tail of a
 * station (`Wq`, `WqP50`, `WqP95`, `WqP99`, `WqMax`) is computed OVER THOSE WHO
 * WAITED IT OUT — the array of waits is filled when service starts, and someone
 * who left out of impatience is not in it. Next to `served` there was only
 * `served`, so "WqMax = 5.0" read as "nobody waited longer than five",
 * although the measurement gives 38.3 % abandoned and a `WqMax` pressed right
 * against the patience. The column is conditional on the same criterion as the
 * engine field: no patience in the network — no column.
 */
export function stationsCsv(net: NetworkCfg, results: RunResult[]): string {
  /**
   * Staffing comes from the NETWORK: the metrics do not have it, only the actual capacity.
   *
   * ⚠ For a station ON A POOL the `servers` config field is dead (the interface
   * greys it out with the caption "не действует: люди из пула" — not in effect,
   * people come from the pool), and printing it would pass off as the
   * denominator a number on which the panel was once wrong by a factor of three
   * (occupancy 2.401 against the true 0.800). So pool stations have no staffing —
   * only actual capacity.
   */
  const staffOf = new Map<string, number>();
  for (const n of net.nodes) {
    if (n.kind !== 'station') continue;
    if ((n as { staffedBy?: string }).staffedBy === 'pool') continue;
    staffOf.set(n.id, n.servers);
  }
  const tail = results.some((r) => r.stations.some((st) => st.WqP99 !== undefined));
  const loss = results.some((r) => r.stations.some((st) => st.abandoned !== undefined));
  // actual capacity is printed only where it differs from staffing:
  // with shift schedules (of the station OR of pool people) the denominator is the actual one.
  // Staffing comes from the NETWORK (the metrics do not have it), so the comparison is against it
  const anyMean = results.some((r) => r.stations.some(
    (st) => st.serversMean !== undefined && st.serversMean !== staffOf.get(st.id),
  ));
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const st of r.stations) {
      rows.push([
        /**
         * 🔴 THE DENOMINATOR USED TO BE IN NO CSV.
         *
         * The series gives `busy` and `blocked` in UNITS OF SERVERS, and occupancy is
         * `(busy + blocked) / c`. The number `c` was nowhere in the export: someone
         * computing "from the table" got 2.4 instead of 0.8 at a station with
         * three servers — an error of exactly `c` times. The original test did not
         * catch it because the only scene had `c = 1`, where the division does nothing.
         *
         * `serversMean` is the ACTUAL mean capacity over the window: with shifts
         * (both of the station and of pool people) staffing and the actual value
         * diverge, and the denominator is the actual one. The column is conditional:
         * without schedules it equals staffing and would be a duplicate.
         */
        rep, st.id, staffOf.get(st.id) ?? Number.NaN,
        ...(anyMean ? [st.serversMean ?? Number.NaN] : []),
        st.rho, st.Lq, st.Wq, st.WqP50, st.WqP95,
        ...(tail ? [st.WqP99 ?? Number.NaN, st.WqMax ?? Number.NaN] : []),
        st.blockedShare, st.served,
        // the denominator of the tail: served — those who waited it out, abandoned — those who are
        // NOT in Wq*/WqMax. Without the second number the first reads as "everyone"
        ...(loss ? [st.abandoned ?? Number.NaN] : []),
        st.delayContribution,
      ]);
    }
  });
  return csvRows(
    [
      'replication', 'node', 'servers',
      ...(anyMean ? ['serversMean'] : []),
      'rho', 'Lq', 'Wq', 'WqP50', 'WqP95',
      ...(tail ? ['WqP99', 'WqMax'] : []),
      'blockedShare', 'served',
      ...(loss ? ['abandoned'] : []),
      'delayContribution',
    ],
    rows,
  );
}

/* ─────────────── a distribution instead of three numbers ─────────────── */

/**
 * The SHAPE of lead time: one row = replication × quantity (long format).
 *
 * The export used to give raw lead times and three aggregates in `run.json`.
 * The shape could be reconstructed from the raw data — but only by someone who
 * knows that p95 is a boundary, not a measure. Here it is computed by THE SAME
 * code as on screen (`@ops/core.summarize`), so the table and the panel cannot diverge.
 *
 * `null` — if the distribution was not computed (conditional, like `classes.csv`).
 *
 * `pooled` — the shape over the POOLED sample (what is on screen). Written as a
 * group of rows with the label `pool`; see `POOL_LABEL`.
 */
export function leadDistCsv(results: RunResult[], pooled?: LeadDistribution): string | null {
  const rows: Array<Array<string | number>> = [];
  const shape = (tag: string | number, d: LeadDistribution): void => {
    const metrics: Array<[string, number]> = [
      ['n', d.n],
      ['mean', d.mean],
      ['sd', d.sd],
      ['p50', d.p50],
      ['p90', d.p90],
      ['p95', d.p95],
      ['p99', d.p99],
      ['max', d.max],
      ['skewness', d.skewness],
      ['tailRatio', d.tailRatio],
    ];
    for (const [metric, value] of metrics) rows.push([tag, metric, value]);
  };
  results.forEach((r, rep) => {
    if (r.leadDist !== undefined) shape(rep, r.leadDist);
  });
  if (rows.length === 0) return null;
  if (pooled !== undefined) shape(POOL_LABEL, pooled);
  return csvRows(['replication', 'metric', 'value'], rows);
}

/**
 * HISTOGRAM + EMPIRICAL CDF on the same boundaries: one row = a bin.
 *
 * Both `lo` and `hi` are printed, because a "bin boundary" without the other
 * boundary is a point, not an interval: from one edge you can neither draw the
 * bar nor know its width (for a degenerate sample it is zero).
 */
export function leadHistCsv(results: RunResult[], pooled?: LeadDistribution): string | null {
  const rows: Array<Array<string | number>> = [];
  const bins = (tag: string | number, h: LeadDistribution['hist']): void => {
    for (let i = 0; i < h.counts.length; i++) {
      const lo = i === 0 ? h.lo : h.edges[i - 1]!;
      rows.push([
        tag, i, lo, h.edges[i]!, h.counts[i]!,
        // share in the bin: without it two replications with different n cannot be compared
        h.n > 0 ? h.counts[i]! / h.n : Number.NaN,
        h.cdf[i]!,
      ]);
    }
  };
  results.forEach((r, rep) => {
    if (r.leadDist !== undefined) bins(rep, r.leadDist.hist);
  });
  if (rows.length === 0) return null;
  /**
   * The pool matters especially here: each replication has ITS OWN bin boundaries
   * (its own minimum and maximum), so row-wise averaging is impossible — the
   * screen's histogram can be reconstructed from this file ONLY from the `pool` rows.
   */
  if (pooled !== undefined) bins(POOL_LABEL, pooled.hist);
  return csvRows(['replication', 'bin', 'lo', 'hi', 'count', 'share', 'cdf'], rows);
}

/**
 * SHARE BEYOND THE THRESHOLD — with BOTH denominators (see `SloShare` in the
 * core): "among those who got through" is a survivor metric, and alone it lies
 * on networks with losses.
 *
 * `null` — if no thresholds were set. The export has no more right to invent a
 * threshold than the engine does: it is about the business, not about statistics.
 */
export function sloCsv(results: RunResult[], pooled?: LeadDistribution): string | null {
  const rows: Array<Array<string | number>> = [];
  const shares = (tag: string | number, d: LeadDistribution): void => {
    for (const s of d.slo) {
      rows.push([
        tag, s.threshold, s.over, s.completed, s.arrived, s.notCompleted,
        s.overAmongCompleted, s.overAmongArrivedWorstCase,
      ]);
    }
  };
  results.forEach((r, rep) => {
    if (r.leadDist !== undefined) shares(rep, r.leadDist);
  });
  if (rows.length === 0) return null;
  // this is the number the panel prints as "за SLO … % дошедших" (beyond SLO, % of those who got
  // through) — before the pool it was not in the export, and there was NOTHING to check the screen against
  if (pooled !== undefined) shares(POOL_LABEL, pooled);
  return csvRows(
    ['replication', 'threshold', 'over', 'completed', 'arrived', 'notCompleted',
      'overAmongCompleted', 'overAmongArrivedWorstCase'],
    rows,
  );
}

/**
 * RAW STATION WAITS — a reservoir sample with THE DENOMINATOR IN EVERY ROW.
 *
 * `seen` and `capacity` are repeated on every row on purpose: the table is
 * almost always filtered by node, and a denominator moved to a separate file
 * or to the header is lost at the first filtering — and without it "1000
 * values" read as "that is how many there were", although 360 000 observations
 * stand behind them.
 *
 * A station that had NO waits AT ALL still produces a row: `seen = 0` and empty
 * `index`/`wait`. Skipping it would erase the difference between "nobody
 * waited" and "the station is not in the run".
 */
export function stationWaitsCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  let any = false;
  results.forEach((r, rep) => {
    for (const st of r.stations) {
      const ws = st.waitSample;
      if (ws === undefined) continue;
      any = true;
      if (ws.values.length === 0) {
        rows.push([rep, st.id, ws.seen, ws.capacity, Number.NaN, Number.NaN]);
        continue;
      }
      ws.values.forEach((w, i) => rows.push([rep, st.id, ws.seen, ws.capacity, i, w]));
    }
  });
  if (!any) return null;
  return csvRows(['replication', 'node', 'seen', 'capacity', 'index', 'wait'], rows);
}

/**
 * 🔴 THE EXPORT LOOKED COMPLETE BUT WAS CLASS-BLIND.
 *
 * `run.json` contained `byClass` and `abandonedCls`, while `stations.csv` — the
 * one made "for Excel" (BOM, comma, point) — did not. A person exported the
 * "per-node table", opened it in a familiar tool and silently lost both the
 * breakdown by class and the abandonments: exactly the quantities the block was made for.
 *
 * A separate file rather than columns in `stations.csv`: a station has one row
 * per replication, a class has its own, and mixing different units of
 * observation in one table forces the reader to filter it by hand.
 *
 * There is NO file at all if the network has no classes (conditional, like the engine fields).
 */
/**
 * Delay nodes go into a SEPARATE file, not columns in `stations.csv`.
 *
 * The unit of observation is different there: a station has a queue and
 * utilisation, a transit does not, and a common table would force printing
 * zeros in those columns. A zero reads as "free" although the quantity does
 * not exist — the same defect as "utilisation with a shared pool". The
 * precedent for the split is `classes.csv`.
 */
export function transitsCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const t of r.transits ?? []) {
      rows.push([rep, t.id, t.inTransitMean, t.inTransitVar, t.meanTime, t.entered, t.exited, t.blockedMean]);
    }
  });
  if (rows.length === 0) return null;
  return csvRows(
    ['replication', 'node', 'inTransitMean', 'inTransitVar', 'meanTime', 'entered', 'exited', 'blockedMean'],
    rows,
  );
}

export function classesCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const st of r.stations) {
      for (const c of st.byClass ?? []) {
        rows.push([
          rep, st.id, c.id, c.priority, c.Wq, c.WqP95, c.served,
          c.abandonedCls ?? Number.NaN,
        ]);
      }
    }
  });
  if (rows.length === 0) return null;
  return csvRows(
    ['replication', 'node', 'class', 'priority', 'Wq', 'WqP95', 'served', 'abandoned'],
    rows,
  );
}

/**
 * Series in the LONG format `replication,t,node,metric,value` — this is how pivot
 * tables and charts are built in any tool without rearranging columns by hand.
 *
 * 🔴 THE SERIES USED TO BE EXPORTED WITHOUT A DENOMINATOR AND WITHOUT BLOCKING.
 *
 * `qLen/busy/arrivals/departures` were exported, while the screen computes
 * occupancy as `(busy + blocked) / c(t)` — the very `blocked` channel whose
 * absence once made the heat map paint a blocked node as "free" (Lq=300,
 * blocking 53 %, "there is headroom" in 98 frames out of 100). A person who
 * exported the series reproduced the same defect on it: the table gave
 * `busy/c`, and not one number on the screen matched.
 *
 * `servers` is the same debt on the denominator side: with a shift schedule
 * capacity changes over time, and dividing by the "staffed c" from the header
 * gives an occupancy of 0.239 for a jammed station (measured). The metric is
 * emitted ONLY for points where the field exists: a network without a schedule
 * does not have it in the series itself, and a column of zeros next to a
 * non-zero `busy` would be a lie, not missing data.
 */
export function seriesCsv(results: RunResult[]): string {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    for (const p of r.series ?? []) {
      const metrics: Array<[string, number]> = [
        ['qLen', p.qLen],
        ['busy', p.busy],
        ['blocked', p.blocked],
        ['arrivals', p.arrivals],
        ['departures', p.departures],
      ];
      if (p.servers !== undefined) metrics.push(['servers', p.servers]);
      for (const [metric, value] of metrics) rows.push([rep, p.t, p.dt, p.node, metric, value]);
    }
  });
  return csvRows(['replication', 't', 'dt', 'node', 'metric', 'value'], rows);
}

/**
 * SERIES BREAKDOWNS BY CLASS AND BY PERFORMER — in a separate file.
 *
 * Separate rather than columns in `series.csv`, for the same reason as
 * `classes.csv`: the unit of observation differs. In `series.csv` a row is
 * "node × moment", here it is "node × moment × class (or person)", and mixing
 * them forces the reader to filter the table by hand — and anyone who does not
 * will count each bucket as many times as there are classes.
 *
 * ⚠ `sliceKind` is a separate column, not a prefix in the name: a class and a
 * person are DIFFERENT entities with ids that look alike, and merging them into
 * one column would silently add the queue of class "vip" to the work of performer "vip".
 *
 * The units are deliberately the same as in the core: `busyByResource` counts
 * JOBS of this node in the person's hands (not person-time), so its sum over
 * people matches `busy + blocked`, not `busy`.
 *
 * `null` — if the series has no breakdowns at all (a network without classes and without a pool).
 */
export function seriesSlicesCsv(results: RunResult[]): string | null {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => {
    /**
     * Class names are taken FROM THE SAME PLACE the breakdown panel takes them
     * (`series-analysis.ts` → `st.byClass[i].id`), and for THE SAME station: the
     * index in the series is the priority order, and substituting our own
     * numbering here would give a table in which a class is named differently than
     * on screen. No metadata — the index stays, not an invented name.
     */
    const classIdsOf = new Map<string, Array<string | number>>();
    for (const st of r.stations) {
      if (st.byClass !== undefined) classIdsOf.set(st.id, st.byClass.map((c) => c.id));
    }
    const resourceIds = r.resources?.map((x) => x.id);
    for (const p of r.series ?? []) {
      const classIds = classIdsOf.get(p.node);
      const cls: Array<[string, number[] | undefined]> = [
        ['qLen', p.qLenByClass],
        ['busy', p.busyByClass],
        ['arrivals', p.arrivalsByClass],
        ['departures', p.departuresByClass],
      ];
      for (const [metric, arr] of cls) {
        if (arr === undefined) continue;
        arr.forEach((v, i) => {
          rows.push([rep, p.t, p.dt, p.node, 'class', classIds?.[i] ?? i, metric, v]);
        });
      }
      p.busyByResource?.forEach((v, i) => {
        rows.push([rep, p.t, p.dt, p.node, 'resource', resourceIds?.[i] ?? i, 'busy', v]);
      });
    }
  });
  if (rows.length === 0) return null;
  return csvRows(
    ['replication', 't', 'dt', 'node', 'sliceKind', 'slice', 'metric', 'value'],
    rows,
  );
}

/** Raw lead times — a ready sample for your own histograms and quantiles. */
export function leadTimesCsv(results: RunResult[]): string {
  const rows: Array<Array<string | number>> = [];
  results.forEach((r, rep) => r.leadTimes.forEach((lt, i) => rows.push([rep, i, lt])));
  return csvRows(['replication', 'index', 'leadTime'], rows);
}

/** How many entities the series counted per node — for reconciling with the aggregates. */
export function seriesDeparturesByNode(results: RunResult[]): Record<string, number> {
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const r of results) {
    for (const p of r.series ?? []) out[p.node] = (out[p.node] ?? 0) + p.departures;
  }
  return out;
}

/**
 * What to export: file name → LAZY content.
 *
 * Lazy, because the panel rebuilds the list on EVERY render, while exactly one
 * file is needed — the one that was clicked.
 *
 * 🔴 LAZINESS WAS DECLARED BUT NOT IMPLEMENTED. The earlier code called
 * `classesCsv`, `leadDistCsv`, `leadHistCsv`, `sloCsv` and `stationWaitsCsv`
 * IMMEDIATELY — five full passes over the data before a single click — and put
 * the finished string into the closure. At R=5 × 8 stations × reservoir 1000
 * that is ~40 000 CSV rows per render. The reason was that "is there a file"
 * was decided by `!== null`, i.e. it required computing the content. Now
 * presence is determined by a CHEAP sign in the data (`some(...)`), and the
 * string is built inside `content()`.
 */
/**
 * The row limit beyond which a file MUST NOT BE BUILT.
 *
 * Measured (`seriesSlicesCsv`, bucket 70, R=10 scaled to R=50):
 *
 * | network | rows at R=50 | size | build |
 * |---|---|---|---|
 * | 3 stations × 2 classes | 120 000 | 4.7 MB | 38 ms |
 * | 8 × 5 | 800 000 | 31.2 MB | 265 ms |
 * | 20 × 8 | 3 200 000 | 125.7 MB | 721 ms |
 *
 * There is nowhere to put 126 MB: the file is not downloaded but placed into a
 * text field and the clipboard — the tab stalls, and the `catch` around the
 * clipboard says "буфер недоступен" (clipboard unavailable), i.e. the user
 * gets a FALSE cause. Besides, 0.88 MB in `run.json` was already judged
 * unacceptable once.
 *
 * The threshold is not a round number but the point where our own price stops
 * being tolerable: 800 000 rows (31 MB, a quarter of a second to build and as
 * much to paste into the field) are still served; the next step of the
 * measurement is already 3.2 million and 126 MB.
 */
export const EXPORT_ROWS_HARD_LIMIT = 800_000;

/**
 * Excel's sheet row limit — an EXTERNAL anchor, not our estimate (the
 * documented limit of the format for whose sake the BOM is put into the CSV).
 *
 * 🔴 It is NO LONGER USED on screen and cannot be — it is ABOVE our serving
 * threshold (800 000), i.e. a file that would not open in Excel is not served
 * by us at all. The warning branch was unreachable by construction. The
 * constant is kept as a reference point for future thresholds and as a
 * reminder of why the serving threshold is set lower.
 */
export const EXCEL_ROW_LIMIT = 1_048_576;

/**
 * THE `run.json` GATE USED TO BE IN THE WRONG UNITS AND WAS UNREACHABLE.
 *
 * JSON has no rows, and data elements (series points plus stations) were
 * counted as its "rows". Measurement: 1010 such elements = 592 605 bytes, i.e.
 * **587 B per element** (three scenes gave 583.7 / 586.7 / 586.9 — a spread
 * under one percent). With a threshold of 800 000 "rows" the refusal would
 * come at ~450 MB, whereas the gate was set for the sake of 31 MB. On top of
 * that, the number on the button was a plain lie: "1010 rows" with 21 957
 * physical lines in the file.
 *
 * The price is NOT invented anew — we take the one already accepted and
 * convert it into the units this file is measured in. Our own measurement on
 * the gated CSVs: at the limit of 800 000 rows `lead-times.csv` weighs 19.7 MB,
 * `series.csv` — 24.1 MB, `station-waits.csv` — 26.6 MB. Hence 25 MB — the same
 * "tolerable", said in bytes, not a new threshold out of thin air.
 */
export const EXPORT_BYTES_HARD_LIMIT = 25 * 1024 * 1024;

/**
 * 🔴 THERE USED TO BE A CONSTANT `JSON_BYTES_PER_ELEMENT = 600` HERE — and it UNDERSTATED.
 *
 * It was measured on three similar scenes (583.7 / 586.7 / 586.9 B per element,
 * "a spread under one percent") — and that was not a sign of reliability but a
 * sign that the family of scenes was too narrow. A wider re-measurement:
 *
 * | scene                                        | B/element |
 * |----------------------------------------------|----------:|
 * | Builder default                              |     583.8 |
 * | Builder presets                              |   484–565 |
 * | `stationReservoir: 50` (the old test's scene)|     309.9 |
 * | **`stationReservoir: 1000` — the live store**| **877.4** |
 * | **a network with three request classes**     |  **1043.9** |
 * | no telemetry, full reservoir                 |  1 208 962 |
 *
 * Repro: a network of 4 stations × 4 classes, 107 replications — the button
 * printed "~24.7 MB" at a 25 MB threshold, the file weighed **41.6 MB**, and
 * there was no refusal. The gate let through exactly what it stands for. The
 * cause is structural: `series.length + stations.length` sees neither
 * `waitSample.values` (up to 1000 numbers per station), nor `leadDist`, nor
 * the per-class breakdowns inside every series point.
 *
 * THE CURE IS NOT A NEW CONSTANT BUT A SAMPLE FROM THIS VERY RUN. The price of
 * a series point is obtained by serialising a sample of `SERIES_SAMPLE` points;
 * the rest of the replication body (stations with samples, distributions,
 * resources, rules) is serialised whole: it is small and structurally diverse.
 * The estimate thus follows the structure by itself and does not require
 * anyone to remember a new field.
 */
const SERIES_SAMPLE = 64;

/**
 * 🔴 A SECOND ITERATION OF THE SAME MISTAKE.
 *
 * The sample used to be the FIRST 64 points. But series points go "bucket ×
 * node", and with N stations the first 64 points cover `ceil(64/N)` buckets:
 * with 31 stations that is THREE buckets out of a hundred, i.e. 3 % of the
 * window. Everything that changes over time (a λ(t) profile, warm-up from
 * zero, a growing queue) is not in the sample; nor are nodes after the 64th.
 *
 * Repro (31 stations, a λ(t) profile, warmup 0, horizon 20 000, R=37 — the run
 * is ALLOWED by the event budget): the button says "~23.8 MB", no refusal, the
 * actual size is 25.6 MB at a limit of 25. Separately: 200 stations where nodes
 * after the 64th have Cyrillic names of ~100 characters → estimate/actual
 * 0.685, actual 33.8 MB.
 *
 * And the "14 structurally different scenes" of the first check varied only
 * RUN parameters on ONE network — the same narrow-family mistake, one level up.
 *
 * The cure: the sample is UNIFORM over the whole series, including the last
 * point (the end of the window is more expensive than the start — time values
 * are longer), and its size grows with the number of stations: otherwise the
 * nodes simply do not fit into it.
 */
function sampleIndices(total: number, want: number): number[] {
  const k = Math.min(total, Math.max(2, want));
  if (k >= total) return Array.from({ length: total }, (_, i) => i);
  return Array.from({ length: k }, (_, i) => Math.round((i * (total - 1)) / (k - 1)));
}

/**
 * A small margin ON TOP of the exact accounting — for the difference "first
 * points of the series against the rest" (numbers at the end of the window are
 * longer: 7412.5 against 12.5). From a measurement on 10 scenes: after
 * accounting for indentation the worst estimate/actual ratio was 0.997, the
 * best 1.019; a 5 % margin moves the worst case to 1.047 — the estimate DOES
 * NOT UNDERSTATE on any scene and does not overstate twofold.
 */
export const JSON_ESTIMATE_MARGIN = 1.05;

const utf8Len = (s: string): number => new TextEncoder().encode(s).length;
const lineCount = (s: string): number => s.split('\n').length;

/**
 * The weight of a fragment inside the finished file: the fragment itself plus
 * the indentation it lacks when serialised on its own. `JSON.stringify(x, null, 2)`
 * puts the fragment at depth zero, while in the file it lies deeper — each of
 * its lines carries `2 × depth` extra spaces. This is computed EXACTLY, not as
 * a margin: fitting a coefficient was precisely what made the earlier estimate understate.
 */
function nestedBytes(fragment: string, depth: number): number {
  return utf8Len(fragment) + lineCount(fragment) * 2 * depth;
}

/** Estimate of the weight of `run.json` WITHOUT building the JSON itself — from a sample of the run. */
export function estimateJsonBytes(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
): number {
  if (results.length === 0) return 0;
  // header: the network and the run parameters in full — they are always small
  let total = utf8Len(JSON.stringify({
    kind: 'ops-architect/run-export', version: 1,
    // the hashes are computed FOR REAL: empty strings understated the header by their length
    engine: { version: ENGINE_VERSION, netHash: hashNetwork(net), runHash: hashRun(net, meta) },
    run: meta, net, leadTimesIncluded: false,
  }, null, 2));
  for (const r of results) {
    /* Raw lead times are not duplicated in the JSON, but the KEY stays in the file
     (`"leadTimes": []`), and dropping it from the estimate means understating: on
     the scene "one station, nothing else" the ratio was exactly 0.999 — below the actual size. */
    const { series, ...rest } = { ...r, leadTimes: [] };
    // the replication body is an element of the `replicationsData` array: two levels deeper
    total += nestedBytes(JSON.stringify(rest, null, 2), 2);
    const pts = series?.length ?? 0;
    if (pts > 0) {
      // the sample size grows with the number of stations: points go "bucket × node", and on
      // a wide network a small sample would see neither late buckets nor distant nodes
      const picked = sampleIndices(pts, SERIES_SAMPLE + 4 * r.stations.length)
        .map((i) => series![i]!);
      // series points lie one more level deeper — inside this element's `series`
      const sample = nestedBytes(JSON.stringify(picked, null, 2), 3);
      total += (sample / picked.length) * pts;
    }
  }
  return Math.ceil(total * JSON_ESTIMATE_MARGIN);
}

/**
 * Heavier than the limit? ONE function for both the file and the button.
 *
 * 🔴 The comparison used to be written twice — in `runExportFiles` and in
 * `ExportButtons`. The mutation `>` → `>=` survived the suite, and right at the
 * boundary the screen and the file contradicted each other: the button printed
 * "25.0 MB" without ⛔ while the content returned a refusal. As long as a
 * condition lives in two places, they will diverge.
 */
export function tooHeavyForExport(bytes: number): boolean {
  return bytes > EXPORT_BYTES_HARD_LIMIT;
}

/** Refusal text for a file measured by weight, not by rows. */
export function tooHeavyRefusal(name: string, bytes: number): string {
  const mb = (bytes / 1048576).toFixed(1);
  const limitMb = (EXPORT_BYTES_HARD_LIMIT / 1048576).toFixed(0);
  return `⛔ ${name} не собран: ~${mb} МБ.\n`
    + `Предел выгрузки — ${limitMb} МБ: файл не скачивается, а кладётся в поле и в `
    + `буфер обмена, и на таком объёме вкладка встаёт.\n`
    + `Что сделать: уменьшить число репликаций, увеличить бакет телеметрии `
    + `(меньше точек ряда) или взять подмножество станций и прогнать отдельно.`;
}

/**
 * A cheap estimate of the row counts of the series files — WITHOUT building the rows.
 *
 * The breakdown structure is constant for the whole run, so the weight of a
 * point is taken from the first bucket (one point per node) and multiplied by
 * the number of buckets: O(stations) instead of O(all points), let alone concatenation.
 */
export function estimateSeriesRows(results: RunResult[]): { series: number; slices: number } {
  let series = 0;
  let slices = 0;
  for (const r of results) {
    const pts = r.series ?? [];
    if (pts.length === 0) continue;
    const nodes = Math.max(1, r.stations.length);
    const buckets = pts.length / nodes;
    let perBucketSeries = 0;
    let perBucketSlices = 0;
    for (const p of pts.slice(0, nodes)) {
      perBucketSeries += 5 + (p.servers !== undefined ? 1 : 0);
      perBucketSlices += 4 * (p.qLenByClass?.length ?? 0) + (p.busyByResource?.length ?? 0);
    }
    series += perBucketSeries * buckets;
    slices += perBucketSlices * buckets;
  }
  return { series: Math.round(series), slices: Math.round(slices) };
}

/** Refusal text instead of a giant file: the reason + what to do. */
export function tooBigRefusal(name: string, rows: number): string {
  const mln = (rows / 1e6).toFixed(2);
  return `⛔ ${name} не собран: ~${rows.toLocaleString('ru-RU')} строк (${mln} млн).\n`
    + `Предел выгрузки — ${EXPORT_ROWS_HARD_LIMIT.toLocaleString('ru-RU')} строк: файл не скачивается, `
    + `а кладётся в поле и в буфер обмена, и на таком объёме вкладка встаёт.\n`
    + `Что сделать: уменьшить число репликаций, увеличить бакет телеметрии `
    + `(меньше точек ряда) или взять подмножество станций и прогнать отдельно.`;
}


/**
 * A gated file: the row count is known BEFORE building; beyond the limit — a refusal.
 *
 * 🔴 THE LIMIT USED TO STAND ON THE LIGHTEST FILE. Only `series*.csv` had a
 * gate (0.77 MB in the measurement), while next to it `lead-times.csv` —
 * **959 662 rows / 24.5 MB**, i.e. ABOVE its own threshold — and a 2.8 MB
 * `run.json` were served without a number, a warning or a refusal. A click on
 * them puts all of it into the text field and the clipboard: the very scenario
 * the gate was made against.
 */
function gated(
  name: string,
  rows: number,
  build: () => string,
): { name: string; content: () => string; rows: number } {
  return {
    name,
    rows,
    content: () => (rows > EXPORT_ROWS_HARD_LIMIT ? tooBigRefusal(name, rows) : build()),
  };
}

export function runExportFiles(
  net: NetworkCfg,
  results: RunResult[],
  meta: RunExportMeta,
): Array<{ name: string; content: () => string; rows?: number; bytes?: number }> {
  // rows are counted from array lengths — cheap and exact, unlike
  // building the rows just to find out whether they are worth building
  const leadRows = results.reduce((a, r) => a + r.leadTimes.length, 0);
  const waitRows = results.reduce(
    (a, r) => a + r.stations.reduce(
      (b, st) => b + (st.waitSample === undefined ? 0 : Math.max(1, st.waitSample.values.length)), 0,
    ), 0,
  );
  // JSON has no rows — it is measured by WEIGHT (see EXPORT_BYTES_HARD_LIMIT): the earlier
  // count in "rows" gave a refusal only at ~450 MB and printed on the button a number
  // that is not in the file
  const jsonBytes = estimateJsonBytes(net, results, meta);
  const files: Array<{ name: string; content: () => string; rows?: number; bytes?: number }> = [
    {
      name: 'run.json',
      bytes: jsonBytes,
      content: () => (tooHeavyForExport(jsonBytes)
        ? tooHeavyRefusal('run.json', jsonBytes)
        : runExportToJson(net, results, meta)),
    },
    { name: 'meta.csv', content: () => metaCsv(net, meta) },
    { name: 'stations.csv', content: () => stationsCsv(net, results) },
    gated('lead-times.csv', leadRows, () => leadTimesCsv(results)),
  ];
  // the breakdown by class is a separate file, and only when there are classes
  if (results.some((r) => r.stations.some((st) => (st.byClass?.length ?? 0) > 0))) {
    files.push({ name: 'classes.csv', content: () => classesCsv(results) ?? '' });
  }
  // transits get their own file, and only when the network has them
  if (results.some((r) => (r.transits?.length ?? 0) > 0)) {
    files.push({ name: 'transits.csv', content: () => transitsCsv(results) ?? '' });
  }
  /**
   * The distribution shape — as four tables, not columns in `stations.csv`. Each
   * has its own unit of observation (replication × quantity, a bin, a threshold,
   * a single wait), and mixing them in one file forces the reader to pick it
   * apart by hand.
   *
   * The pool is computed ONCE per export and only if someone asks for it: it
   * rebuilds the pooled sample (tens of thousands of numbers), and doing that
   * three times — for three tables — would trade one piece of wasted work for
   * another. The setup is taken from the HEADER: the pool must be computed with
   * exactly the `cfg` recorded in `meta.csv`, otherwise the table would again
   * diverge from the header.
   */
  let poolCache: LeadDistribution | undefined;
  const pool = (): LeadDistribution | undefined => {
    if (meta.distribution === undefined) return undefined;
    poolCache ??= pooledLeadDist(results, meta.distribution);
    return poolCache;
  };
  const hasDist = results.some((r) => r.leadDist !== undefined);
  if (hasDist) {
    files.push(
      { name: 'lead-dist.csv', content: () => leadDistCsv(results, pool()) ?? '' },
      { name: 'lead-hist.csv', content: () => leadHistCsv(results, pool()) ?? '' },
    );
  }
  if (results.some((r) => (r.leadDist?.slo.length ?? 0) > 0)) {
    files.push({ name: 'slo.csv', content: () => sloCsv(results, pool()) ?? '' });
  }
  if (results.some((r) => r.stations.some((st) => st.waitSample !== undefined))) {
    files.push(gated('station-waits.csv', waitRows, () => stationWaitsCsv(results) ?? ''));
  }
  const hasSeries = results.some((r) => (r.series?.length ?? 0) > 0);
  const est = hasSeries ? estimateSeriesRows(results) : { series: 0, slices: 0 };
  if (hasSeries) {
    /* 🔴 The condition used to stand HERE separately from `gated()`, and the
     mutation "turn the gate off" survived the whole suite — the same "a condition
     lives twice" defect that was already folded into one function for the WEIGHT gate. */
    files.push(gated('series.csv', est.series, () => seriesCsv(results)));
  }
  /**
   * Series breakdowns — in their own file, and only when the series has them.
   *
   * ⚠ The check looks at THE FIRST BUCKET, not the first point and not the whole series.
   *
   * The first point is NOT enough: `busyByResource` exists only for POOL
   * stations, and in a network whose first station has its own servers, checking
   * the first point would declare "no breakdowns" for a series full of them.
   *
   * 🔴 The whole series is EXPENSIVE, and expensive exactly in the common case
   * (measured): the pass stops at the first hit, so for networks WITH breakdowns
   * it is O(1), and for ordinary ones it is full. On 20 stations × R=50 that is
   * 100 000 points and **0.498 ms against 0.004 ms (×115) ON EVERY RENDER**, and
   * 53 renders were measured per run (the store writes a message on every
   * replication). So the price was paid exactly where there is no file.
   *
   * The first bucket contains exactly one point per node, so the first
   * `stations.length` points cover ALL nodes, including a pool one that is not
   * first: the check became O(stations) and stayed exact.
   */
  if (results.some((r) => (r.series ?? []).slice(0, Math.max(1, r.stations.length)).some(
    (p) => p.qLenByClass !== undefined || p.busyByResource !== undefined,
  ))) {
    files.push({
      name: 'series-slices.csv',
      rows: est.slices,
      content: () => (est.slices > EXPORT_ROWS_HARD_LIMIT
        ? tooBigRefusal('series-slices.csv', est.slices)
        : seriesSlicesCsv(results) ?? ''),
    });
  }
  return files;
}

export type { SeriesPoint };
