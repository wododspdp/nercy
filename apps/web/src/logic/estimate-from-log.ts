/**
 * Log records → model parameters with intervals and a diagnosis.
 *
 * Separation of duties: `import-log.ts` knows about CSV and nothing about
 * physics, `@ops/analytic/inference` knows about statistics and nothing about
 * logs, and this module brings the two together and decides WHAT EXACTLY we
 * are entitled to claim about the user's system.
 *
 * The main prohibition of the module: never pass time in system off as service
 * time. From `created_at → closed_at` we know W, but not τ. The substitution
 * would erase the queue (the very subject everything is computed for) and
 * understate utilisation.
 */
import {
  estimateArrivalRate, estimateServiceTime, estimateCvCi, interarrivals,
  checkStationarity, checkBurstiness, checkCensoring, checkThinData, checkAutocorrelation,
  type Estimate, type RateEstimate, type Diagnosis,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';
import type { LogRecord } from './import-log.js';
import type { ParamMark } from './param-marks.js';
import { markJournalNumbers } from './origin.js';
import {
  SANDBOX_SINK,
  type SandboxNet, type SandboxStation, type SandboxProvenance, type StationProvenance,
} from './sandbox.js';

export interface NodeEstimate {
  node: string;
  /** how many requests passed through the node */
  count: number;
  lambda: RateEstimate;
  /** τ — only when the log gives the moment work started or the duration */
  serviceMean?: Estimate;
  serviceCv?: Estimate;
  /** W = end − arrival: known more often than τ, but it is a DIFFERENT quantity */
  leadMean?: Estimate;
  /** cv of inter-arrival intervals: 1 for a Poisson input */
  arrivalCv?: Estimate;
  /**
   * Observed concurrency: the maximum number of requests served at one moment.
   * It is a LOWER bound on the number of servers — there may have been more, the
   * demand just never loaded them. It must not be passed off as an exact c.
   */
  observedConcurrency?: number;
  censored: number;
  diagnoses: Diagnosis[];
}

export interface LogEstimate {
  window: { from: number; to: number };
  nodes: NodeEstimate[];
  /** diagnoses at the level of the whole sample */
  diagnoses: Diagnosis[];
  totalRecords: number;
}

/**
 * Maximum number of concurrently served requests — a sweep line over start and
 * end events. Censored ones (started and not finished) count as busy until the
 * end of the window: discarding them would understate concurrency exactly at the peak.
 */
export function observedConcurrency(records: readonly LogRecord[], windowEnd: number): number {
  const events: Array<{ t: number; delta: number }> = [];
  for (const r of records) {
    if (r.start === undefined) continue;
    const end = r.end ?? windowEnd;
    if (end < r.start) continue;
    events.push({ t: r.start, delta: 1 });
    events.push({ t: end, delta: -1 });
  }
  if (events.length === 0) return 0;
  // at equal times release comes before occupation: otherwise an instant
  // handover "end of one = start of another" would count an extra server
  events.sort((a, b) => (a.t - b.t) || (a.delta - b.delta));
  let cur = 0;
  let max = 0;
  for (const e of events) {
    cur += e.delta;
    if (cur > max) max = cur;
  }
  return max;
}

export interface EstimateOptions {
  /** observation window; by default — from the first to the last event in the log */
  window?: { from: number; to: number };
  /** bootstrap seed: the estimates must be reproducible */
  seed?: number;
  bootstrapResamples?: number;
}

export function estimateFromLog(records: readonly LogRecord[], opts: EstimateOptions = {}): LogEstimate {
  const seed = opts.seed ?? 20260728;
  const resamples = opts.bootstrapResamples ?? 800;

  // window bounds — by a loop: spread in Math.min/max throws RangeError on logs
  // of ~120k records and up, and real exports are exactly that size (see import-log.ts)
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of records) {
    if (r.arrival < lo) lo = r.arrival;
    if (r.arrival > hi) hi = r.arrival;
    if (r.end !== undefined) {
      if (r.end < lo) lo = r.end;
      if (r.end > hi) hi = r.end;
    }
  }
  const window = opts.window ?? (records.length > 0 ? { from: lo, to: hi } : { from: 0, to: 0 });

  const byNode = new Map<string, LogRecord[]>();
  for (const r of records) {
    const list = byNode.get(r.node);
    if (list) list.push(r);
    else byNode.set(r.node, [r]);
  }

  const nodes: NodeEstimate[] = [];
  let salt = 0;
  for (const [node, recs] of byNode) {
    salt++;
    const arrivals = recs.map((r) => r.arrival);
    const services = recs.map((r) => r.service).filter((s): s is number => s !== undefined);
    const leads = recs.map((r) => r.lead).filter((s): s is number => s !== undefined);
    const censored = recs.filter((r) => r.censored).length;
    const diagnoses: Diagnosis[] = [];

    const lambda = estimateArrivalRate(arrivals, window);
    const thinLambda = checkThinData(lambda, `λ узла «${node}»`);
    if (thinLambda) diagnoses.push(thinLambda);

    const gaps = interarrivals(arrivals);
    const arrivalCv = gaps.length >= 2
      ? estimateCvCi(gaps, mulberry32(seed + salt * 101), { resamples })
      : undefined;

    const bursty = checkBurstiness(arrivals, mulberry32(seed + salt * 211));
    if (bursty) diagnoses.push(bursty);

    const nonstat = checkStationarity(arrivals, window);
    if (nonstat) diagnoses.push(nonstat);

    const cens = checkCensoring(services.length, censored);
    if (cens) diagnoses.push(cens);

    const serviceMean = services.length >= 2 ? estimateServiceTime(services) : undefined;
    if (serviceMean) {
      const thin = checkThinData(serviceMean, `τ узла «${node}»`);
      if (thin) diagnoses.push(thin);
      /**
       * A gap in the honesty diagnoses: intervals are built INSIDE the sample (t-CI,
       * bootstrap), and these formulas assume independent observations. In logs of
       * real systems service times are tied together by warm-up, batches and load —
       * and then the declared "95% interval" covers the truth noticeably less often
       * (measured: 68% at r₁=0.6). This must not be passed over in silence.
       */
      const auto = checkAutocorrelation(services, `τ узла «${node}»`);
      if (auto) diagnoses.push(auto);
    }
    const serviceCv = services.length >= 2
      ? estimateCvCi(services, mulberry32(seed + salt * 307), { resamples })
      : undefined;
    const leadMean = leads.length >= 2 ? estimateServiceTime(leads) : undefined;

    nodes.push({
      node,
      count: recs.length,
      lambda,
      ...(serviceMean ? { serviceMean } : {}),
      ...(serviceCv ? { serviceCv } : {}),
      ...(leadMean ? { leadMean } : {}),
      ...(arrivalCv ? { arrivalCv } : {}),
      ...(recs.some((r) => r.start !== undefined)
        ? { observedConcurrency: observedConcurrency(recs, window.to) }
        : {}),
      censored,
      diagnoses,
    });
  }

  nodes.sort((a, b) => b.count - a.count);
  return { window, nodes, diagnoses: [], totalRecords: records.length };
}

/* ─────────────────── from estimates to a network that can be run ─────────────────── */

export class InsufficientDataError extends Error {}

export interface NetFromLogResult {
  net: SandboxNet;
  /** what is ASSUMED here rather than measured: to be shown next to the network, not in a footnote */
  assumptions: string[];
}

/**
 * A network from estimates. The topology is NOT inferred from logs: the order
 * of nodes is a chain in descending order of flow, and this is explicitly
 * declared an assumption. Automatically inferring the graph from the sequence
 * of events is a separate topic with a high risk of silent nonsense.
 */
/**
 * Rounding to 4 significant digits. An estimate with a ±20% interval does not
 * have fifteen significant digits — printing them creates a false impression of
 * precision, and numeric noise like 2.7e-15 shows on a node as "cv≈0.0000000000000027".
 */
function sig4(x: number): number {
  if (!Number.isFinite(x) || x === 0) return 0;
  const mag = Math.pow(10, 3 - Math.floor(Math.log10(Math.abs(x))));
  return Math.round(x * mag) / mag;
}

/**
 * The cv of deterministic service is zero, but the sample SD of identical
 * numbers gives not 0 but ~5e-16 — the remainder of subtracting close floats.
 * Rounding to significant digits does not change the order of magnitude, so the
 * noise is suppressed by a threshold: a cv below 1e-6 is physically
 * indistinguishable from zero (a spread of one millionth of the mean).
 */
const CV_NOISE_FLOOR = 1e-6;

function cleanCv(x: number): number {
  if (!Number.isFinite(x)) return 1;
  return Math.abs(x) < CV_NOISE_FLOOR ? 0 : sig4(x);
}

export function netFromEstimates(est: LogEstimate): NetFromLogResult {
  const usable = est.nodes.filter((n) => n.serviceMean !== undefined && n.serviceMean.value > 0);
  if (usable.length === 0) {
    throw new InsufficientDataError(
      'Время обслуживания из этого лога не выводится. Есть только момент поступления ' +
      '(и, возможно, завершения) — а это время В СИСТЕМЕ, в нём сидит ожидание в очереди. ' +
      'Нужна колонка «взято в работу» либо готовая длительность обработки.',
    );
  }

  const assumptions: string[] = [];
  /*
   * id = the first 24 characters of the name; names with a common beginning used
   * to merge into ONE id (an invalid network). Now — `…_2`, `…_3` in the order of
   * the FULL names (not by volume: volume changes from log to log, and the ids
   * would swap places along with the values). Every renaming goes into the assumptions.
   */
  const idOf = new Map<string, string>();
  const byPrefix = new Map<string, string[]>();
  for (const n of usable) {
    const p = n.node.slice(0, 24);
    byPrefix.set(p, [...(byPrefix.get(p) ?? []), n.node]);
  }
  const taken = new Set(byPrefix.keys());
  for (const [p, names] of byPrefix) {
    const sorted = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    sorted.forEach((name, k) => {
      if (k === 0) { idOf.set(name, p); return; }
      let m = k + 1;
      let id = `${p.slice(0, 24 - `_${m}`.length)}_${m}`;
      while (taken.has(id)) { m++; id = `${p.slice(0, 24 - `_${m}`.length)}_${m}`; }
      taken.add(id);
      idOf.set(name, id);
      assumptions.push(`«${name}» и «${sorted[0]}» совпадают в первых 24 символах — у «${name}» id «${id}».`);
    });
  }
  const stations: SandboxStation[] = usable.map((n, i) => {
    const servers = Math.max(1, n.observedConcurrency ?? 1);
    if (n.observedConcurrency === undefined) {
      assumptions.push(`«${n.node}»: число приборов принято за 1 — в логе нет момента взятия в работу.`);
    } else {
      assumptions.push(
        `«${n.node}»: приборов ${servers} — это НАБЛЮДЁННЫЙ максимум одновременных обработок, ` +
        `то есть оценка снизу. Реальных могло быть больше, если спрос их не загрузил.`,
      );
    }
    return {
      id: idOf.get(n.node)!,
      serviceMean: sig4(n.serviceMean!.value),
      serviceCv: cleanCv(n.serviceCv?.value ?? 1),
      servers,
      out: [{ to: i + 1 < usable.length ? idOf.get(usable[i + 1]!.node)! : SANDBOX_SINK, prob: 1 }],
    };
  });

  if (usable.length > 1) {
    assumptions.push(
      `Порядок узлов (${usable.map((n) => n.node).join(' → ')}) — ДОПУЩЕНИЕ по объёму потока, ` +
      `а не вывод из данных. Маршруты задайте сами.`,
    );
  }
  const head = usable[0]!;
  if (head.serviceCv === undefined) {
    assumptions.push('cv обслуживания принят за 1 (экспоненциальное) — в логе не хватило данных на оценку.');
  }
  if (head.arrivalCv === undefined) {
    assumptions.push('cv входящего потока принят за 1 (пуассоновский) — данных на оценку не хватило.');
  }

  /**
   * Intervals travel on together with the points.
   *
   * `sig4(...)` used to be the end of the road: the network carried the value
   * away and lost both the interval width and the n it was built on. A decision
   * artifact computed on such a network would repeat exactly the defect the
   * honesty diagnoses were written against — "an estimate without an interval is
   * a fiction that looks like a fact" — only one level up and already in dollars.
   */
  const provenance: SandboxProvenance = {
    kind: 'log-import',
    records: est.totalRecords,
    window: est.window,
    stations: usable.map((n, i) => {
      const p: StationProvenance = { id: stations[i]!.id, logNode: n.node, records: n.count };
      if (n.serviceMean) p.serviceMean = n.serviceMean;
      if (n.serviceCv) p.serviceCv = n.serviceCv;
      if (n.arrivalCv) p.arrivalCv = n.arrivalCv;
      p.lambda = n.lambda;
      if (n.observedConcurrency !== undefined) p.observedConcurrency = n.observedConcurrency;
      return p;
    }),
    assumptions,
    diagnoses: [...est.diagnoses, ...usable.flatMap((n) => n.diagnoses)],
  };

  // placeholders (people 1, spread 1) are marked "not set" right at the number, not only in the assumptions text
  const params: Record<string, ParamMark> = {};
  usable.forEach((n, i) => {
    const id = stations[i]!.id;
    if (n.observedConcurrency === undefined) params[`${id}.servers`] = { tag: 'gap', source: 'журнал: нет момента взятия в работу' };
    if (n.serviceCv === undefined) params[`${id}.serviceCv`] = { tag: 'gap', source: 'журнал: разброс не из чего оценить' };
  });
  if (head.arrivalCv === undefined) params['source.cv'] = { tag: 'gap', source: 'журнал: разброс прихода не из чего оценить' };

  return {
    // numbers the log did estimate are marked "measured · log" (the "not set" placeholders are handled above)
    net: markJournalNumbers({
      source: { lambda: sig4(head.lambda.value), cv: cleanCv(head.arrivalCv?.value ?? 1), route: stations[0]!.id },
      stations,
      provenance,
      ...(Object.keys(params).length > 0 ? { params } : {}),
    }),
    assumptions,
  };
}
