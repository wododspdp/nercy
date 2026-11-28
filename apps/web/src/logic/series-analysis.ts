/**
 * SERIES ANALYSIS FOR THE SCREEN: what the mean has hidden.
 *
 * The heat map shows FRAMES, the charts show LINES. Neither answers the
 * question asked by the person making the decision: "how long was it bad, how
 * bad, and why a single mean cannot be trusted". Here the time series (with
 * per-class and per-resource slices) is turned into three numbers per node:
 *
 *   • share of the window above the overload threshold;
 *   • the longest and the deepest peak;
 *   • autocorrelation of the queue and how many times it widens the interval.
 *
 * The computation lives in `@ops/core/series-stats` (the engine part); here is
 * the per-node assembly, the slices and the WORDING. Numbers are not
 * recomputed: duplicating a formula for the screen would create a second
 * source of truth.
 */
import type { RunResult, SeriesPoint, OverloadStats, AutocorrSummary } from '@ops/core';
import {
  utilizationSeries, pointSeries, timeAverage, overloadStats, autocorrSummary,
} from '@ops/core';

/** Overload threshold. The same boundary as the "saturated" level of the heat map. */
export const OVERLOAD_THRESHOLD = 0.9;

/** Slice for one job class within a node. */
export interface ClassSlice {
  id: string;
  priority: number;
  /** mean queue of THIS class over the window */
  meanQueue: number;
  /** share of the node's total queue held by the class */
  queueShare: number;
  /** maximum of the class's mean queue over buckets */
  peakQueue: number;
  /** mean number of servers occupied by the class */
  meanBusy: number;
  arrivals: number;
  departures: number;
  /** share of the node's input flow */
  arrivalShare: number;
}

/** Slice for one worker within a node. */
export interface ResourceSlice {
  id: string;
  /** mean number of THIS node's jobs in the person's hands */
  meanBusy: number;
  /** maximum over buckets */
  peakBusy: number;
  /** share of the node's work carried by this person */
  workShare: number;
  /** share of the window when the person was more than 90% busy with this node */
  busyShare: number;
}

export interface NodeTransient {
  node: string;
  /** bucket length — without it a share of time is meaningless */
  bucket: number;
  /** mean utilization over the window: the very number that hides everything */
  meanUtilization: number;
  /** maximum utilization over buckets */
  peakUtilization: number;
  overload: OverloadStats;
  /**
   * 🔴 SHARE OF THE WINDOW WHEN THE STATION WAS CLOSED (capacity 0).
   *
   * Utilization is computed over SHIFT time: buckets without servers do not go
   * into the denominator. The convention is defensible (the same as for a
   * person's utilization), but without this number it turns into a lie: on the
   * "working day" scene half of the buckets are zero, 13.9 % of all the
   * station's work leaves the count with them, the panel hits the 1.00 ceiling
   * — while ρ by the shift plan in the export is 1.16, i.e. the system is
   * unstable. Both numbers are legitimate, but the screen must say which one it
   * shows.
   */
  closedShare: number;
  /** whether there were any buckets for which utilization was computed at all */
  hasLoad: boolean;
  meanQueue: number;
  peakQueue: number;
  /**
   * QUEUE PEAKS above the queue's own mean.
   *
   * 🔴 Why this is separate from `overload` although "peak depth" is already
   * there. Utilization by construction never exceeds one:
   * `(busy + blocked) / c ≤ 1`, so the depth of a ρ-peak ALWAYS hits 1.00 — as a
   * "how bad" metric it is empty. Measured on the tidal scene: the ρ depth is
   * exactly 1.000 both where the queue is 12 and where it is 223. Depth lives in
   * the queue, duration in the utilization; they must not be mixed into one
   * number.
   *
   * The threshold is the node's OWN mean: a "peak" here means "above its own
   * norm", not "above an absolute value", which a queue does not have.
   */
  queueSpikes: OverloadStats;
  /** how many times the worst bucket is heavier than the mean */
  peakToMean: number;
  /** autocorrelation of the QUEUE — the explanation why means are not enough */
  queueAcf: AutocorrSummary;
  byClass?: ClassSlice[];
  byResource?: ResourceSlice[];
  /**
   * VERDICT: the mean says "there is slack", the record says otherwise.
   * Computed, not declared: true exactly when the mean is below the threshold
   * while a noticeable amount of time was spent above it.
   */
  meanMisleads: boolean;
  summary: string;
}

/** Number format for captions: short and without pretending to precision. */
function num(x: number, digits = 2): string {
  return Number.isFinite(x) ? x.toFixed(digits) : '—';
}

function pct(x: number): string {
  return Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—';
}

/**
 * Analysis of the series of one run.
 *
 * @param servers nominal number of servers per node — the fallback denominator
 *   for networks without a shift schedule (with a schedule the capacity is taken
 *   from the point itself)
 */
export function analyzeSeries(
  result: RunResult,
  servers: Record<string, number>,
  opts: { threshold?: number; maxLag?: number } = {},
): NodeTransient[] {
  const series = result.series ?? [];
  if (series.length === 0) return [];
  const threshold = opts.threshold ?? OVERLOAD_THRESHOLD;
  const nodes: string[] = [];
  for (const p of series) if (!nodes.includes(p.node)) nodes.push(p.node);

  const out: NodeTransient[] = [];
  for (const node of nodes) {
    const util = utilizationSeries(series, node, servers[node]);
    const queue = pointSeries(series, node, (p) => p.qLen);
    const overload = overloadStats(util, threshold);
    const queueAcf = autocorrSummary(queue, opts.maxLag);
    const meanQueue = timeAverage(queue);
    const peakQueue = queue.reduce((a, p) => Math.max(a, p.value), 0);
    const queueSpikes = overloadStats(queue, meanQueue);
    const meanUtilization = overload.mean;
    const nodePts = series.filter((p) => p.node === node);
    const st = result.stations.find((s) => s.id === node);

    // share of time when the station was CLOSED (capacity 0): buckets without servers do not
    // go into utilization, and without this number the 1.00 ceiling on screen contradicts ρ>1
    const nodeWindow = nodePts.reduce((a, p) => a + p.dt, 0);
    const closedShare = nodeWindow > 0
      ? nodePts.reduce((a, p) => a + ((p.servers ?? servers[node]) === 0 ? p.dt : 0), 0) / nodeWindow
      : 0;

    const byClass = sliceByClass(nodePts, st?.byClass, result.windowLen, meanQueue);
    const byResource = sliceByResource(nodePts, result, node);

    const meanMisleads = meanUtilization < threshold && overload.share > 0.05;
    out.push({
      node,
      bucket: overload.bucket,
      meanUtilization,
      peakUtilization: overload.max,
      overload,
      closedShare,
      hasLoad: util.length > 0,
      meanQueue,
      peakQueue,
      queueSpikes,
      peakToMean: meanQueue > 0 ? peakQueue / meanQueue : NaN,
      queueAcf,
      ...(byClass !== undefined ? { byClass } : {}),
      ...(byResource !== undefined ? { byResource } : {}),
      meanMisleads,
      summary: summarize(node, meanUtilization, overload, queueSpikes, meanQueue, queueAcf, meanMisleads, threshold, closedShare, util.length > 0),
    });
  }
  return out;
}

function sliceByClass(
  pts: SeriesPoint[],
  meta: RunResult['stations'][number]['byClass'],
  windowLen: number,
  meanQueue: number,
): ClassSlice[] | undefined {
  const first = pts[0];
  if (first?.qLenByClass === undefined || meta === undefined) return undefined;
  const k = first.qLenByClass.length;
  const out: ClassSlice[] = [];
  let arrTotal = 0;
  for (const p of pts) arrTotal += p.arrivals;
  for (let i = 0; i < k; i++) {
    let qInt = 0;
    let bInt = 0;
    let peak = 0;
    let arr = 0;
    let dep = 0;
    for (const p of pts) {
      const q = p.qLenByClass?.[i] ?? 0;
      qInt += q * p.dt;
      bInt += (p.busyByClass?.[i] ?? 0) * p.dt;
      if (q > peak) peak = q;
      arr += p.arrivalsByClass?.[i] ?? 0;
      dep += p.departuresByClass?.[i] ?? 0;
    }
    const meanQ = windowLen > 0 ? qInt / windowLen : NaN;
    out.push({
      id: meta[i]?.id ?? `класс ${i + 1}`,
      priority: meta[i]?.priority ?? i,
      meanQueue: meanQ,
      // share of the total queue: the denominator is NAMED, not implied
      queueShare: meanQueue > 0 ? meanQ / meanQueue : NaN,
      peakQueue: peak,
      meanBusy: windowLen > 0 ? bInt / windowLen : NaN,
      arrivals: arr,
      departures: dep,
      arrivalShare: arrTotal > 0 ? arr / arrTotal : NaN,
    });
  }
  return out;
}

function sliceByResource(pts: SeriesPoint[], result: RunResult, node: string): ResourceSlice[] | undefined {
  const first = pts[0];
  if (first?.busyByResource === undefined || result.resources === undefined) return undefined;
  const k = first.busyByResource.length;
  const totals: number[] = new Array<number>(k).fill(0);
  const peaks: number[] = new Array<number>(k).fill(0);
  const busyTime: number[] = new Array<number>(k).fill(0);
  let window = 0;
  for (const p of pts) {
    window += p.dt;
    for (let i = 0; i < k; i++) {
      const v = p.busyByResource?.[i] ?? 0;
      totals[i]! += v * p.dt;
      if (v > peaks[i]!) peaks[i] = v;
      if (v > 0.9) busyTime[i]! += p.dt;
    }
  }
  const grand = totals.reduce((a, b) => a + b, 0);
  const out: ResourceSlice[] = [];
  for (let i = 0; i < k; i++) {
    out.push({
      id: result.resources[i]?.id ?? `исполнитель ${i + 1}`,
      meanBusy: window > 0 ? totals[i]! / window : NaN,
      peakBusy: peaks[i]!,
      workShare: grand > 0 ? totals[i]! / grand : NaN,
      busyShare: window > 0 ? busyTime[i]! / window : NaN,
    });
  }
  /*
   * A person who did not work at the node FOR A SINGLE SECOND is NOT dropped
   * from the slice: zero here is an answer ("never assigned here"), while a
   * missing row would read as "no data". Different things.
   */
  return out;
}

/**
 * Wording. Every statement is backed by a NUMBER — otherwise it is decoration,
 * not a conclusion: "the system is overloaded" without a share of time and a
 * depth decides nothing.
 */
function summarize(
  node: string,
  mean: number,
  o: OverloadStats,
  spikes: OverloadStats,
  meanQueue: number,
  acf: AutocorrSummary,
  misleads: boolean,
  threshold: number,
  closedShare: number,
  hasLoad: boolean,
): string {
  const parts: string[] = [];
  /**
   * 🔴 "THRESHOLD NOT EXCEEDED" UNDER A FULL QUEUE. If the whole window fell on a
   * closed shift there are no utilization points at all, and the `else` branch
   * used to print good news where there is no data: "threshold 0.90 never
   * exceeded" with a queue of 182. The export on the same scene puts NaN — the
   * interpretations must agree.
   */
  if (!hasLoad) {
    parts.push(
      `${node}: занятость НЕ ПОСЧИТАНА — станция закрыта всё окно `
      + `(мощность 0). Это «нет данных», а не «нагрузки не было».`,
    );
    return parts.join(' · ');
  }
  parts.push(`${node}: средняя занятость ${num(mean)}`);
  if (closedShare > 0) {
    // the convention is stated AS A NUMBER: otherwise the 1.00 ceiling on screen contradicts ρ>1 in the export
    parts.push(
      `считано от СМЕННОГО времени: ${pct(closedShare)} окна станция закрыта `
      + `(ρ по плану смен — в таблице узлов и в stations.csv, он может быть > 1)`,
    );
  }
  if (o.share > 0) {
    parts.push(
      `выше ${num(threshold, 2)} — ${pct(o.share)} окна (${o.episodes.length} эпизод(ов), `
      + `самый длинный ${num(o.longest?.duration ?? 0, 1)} ед. времени)`,
    );
  } else {
    parts.push(`порог ${num(threshold, 2)} не пробит ни разу`);
  }
  if (spikes.deepest !== null) {
    // DEPTH is taken from the queue: for utilization it always hits 1.00
    parts.push(
      `очередь в среднем ${num(meanQueue, 1)}, в пике ${num(spikes.deepest.depth, 1)} `
      + `(×${num(meanQueue > 0 ? spikes.deepest.depth / meanQueue : NaN, 1)}), `
      + `выше своей нормы ${pct(spikes.share)} времени, худший наплыв копил `
      + `${num(spikes.heaviest?.excessArea ?? 0, 0)} заявко-единиц сверх нормы за `
      + `${num(spikes.heaviest?.duration ?? 0, 0)} ед. времени`,
    );
  }
  if (misleads) {
    parts.push(
      `⚠ средняя обманывает: она ниже порога, а ${pct(o.share)} окна система стояла выше него`,
    );
  }
  if (acf.n >= 20) {
    parts.push(
      `автокорреляция очереди r₁=${num(acf.r1)}, память ${acf.memoryLag ?? '>' + String(acf.acf.length - 1)} бакет(ов): `
      + `${acf.n} наблюдений несут информации как ${Math.round(acf.effectiveN)} независимых, `
      + `честный интервал в ${num(acf.ciWidening, 1)}× шире наивного`,
    );
  }
  return parts.join('; ') + '.';
}

/**
 * Nodes where the mean misleads go to the screen first. Order: by share of
 * time in overload, not by the mean (otherwise the list would again be headed
 * by what is already visible in the totals table).
 */
export function misleadingFirst(rows: NodeTransient[]): NodeTransient[] {
  return [...rows].sort((a, b) => {
    if (a.meanMisleads !== b.meanMisleads) return a.meanMisleads ? -1 : 1;
    return b.overload.share - a.overload.share;
  });
}

/**
 * Note about resolution. The share of time in overload DEPENDS on the bucket: a
 * peak shorter than the bucket is averaged away. This must not be passed over —
 * a number without its resolution reads as physical truth, while it is also
 * about the instrument.
 */
export function resolutionNote(bucket: number): string {
  const d = bucket < 1 ? 3 : 1;
  return (
    `Доля времени считается по бакетам длиной ${bucket.toFixed(d)}: точка ряда — СРЕДНЕЕ за бакет, `
    + 'и пик короче бакета в неё усредняется. Мельче бакет — больше перегруза видно; '
    + 'сравнивать доли между прогонами можно только при одинаковом бакете.'
  );
}
