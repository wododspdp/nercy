import { acrossReps, type RunResult } from '@ops/core';
import { configCost, passRateWithLoss } from '@ops/solver';
import { p95Estimate } from './p95-interval.js';
import type { Task, Config } from '@ops/tasks';
import { lostCount, type LossBasis } from './losses.js';

/**
 * What the trainer task summary counts as a loss: dead-letter queue + rejection at the entrance, WITHOUT those who
 * left without waiting. This is the definition of `lossShare` from `@ops/solver` (pass-rate.ts) that the verdict uses
 * (`passRateWithLoss`) — the "lost" line must match what the task is failed for. It is NOT the economics basis
 * (`ECONOMICS_LOSS_BASIS` = 'all', including those who left): trainer tasks have no patience (`TaskDSL` does not
 * know it), so the numbers do not diverge today, but the definitions differ — and if patience appears in tasks,
 * both places (the solver verdict and this summary) must be changed together.
 */
export const TASK_LOSS_BASIS: LossBasis = 'dropped+dlq';

export interface StationView {
  id: string;
  rho: number;
  Lq: number;
  WqP95: number;
  blockedShare: number;
  delayContribution: number;
  servers: number;
  buffer?: number;
}

export interface RunSummary {
  kind: 'visible' | 'hidden';
  pass: boolean;
  passRate: number;
  p95: number;
  /** SD of p95 across replications — for the sim tolerance (predict mode) */
  p95Sd: number;
  /**
   * CONFIDENCE INTERVAL for p95 (t-interval over replications, 95 %).
   *
   * The main number of the product used to be shown as a bare mean. Measured on
   * thirty replications (ρ=0.85, cv=1.5): mean 34.92 with min 30.53 and max
   * 47.20 — a spread of almost 1.5×. The user saw one number and had no way to
   * know that it would move on the next run; the decision "within SLO or not"
   * was made from a point lying inside its own noise.
   *
   * The interval is computed by `@ops/analytic` (t with n−1 degrees of freedom):
   * the core stays free of statistics — a project invariant, the core is pure.
   *
   * 🔴 WHAT THIS INTERVAL DOES NOT DO. Its target is the mean p95 of a
   * replication of THE SAME length, not the stationary p95 of the system.
   * Coverage of the truth measured over 200 sets per scene, in the product
   * window (warmup 1 000, horizon 8 000): exponential ρ=0.6 → 91.5/96.0/95.5 %
   * at R=5/20/100; ρ=0.85 cv=1.5 → 91.0/91.5/94.0 %; heavy tail cv=4 ρ=0.8 →
   * 79.0/76.0/70.5 %. On the heavy tail the coverage DROPS as R grows: a short
   * window gives a downward-biased estimate (−6.5 %), and the interval around
   * it shrinks. Replications suppress noise; the bias is suppressed by the
   * window length. So the "95 %" label on screen is called NOMINAL and stands
   * NEXT to the caveat that this is the spread BETWEEN replications (see
   * `p95-interval.ts` and `P95Line`), not a guarantee about the truth.
   */
  p95Ci: { lo: number; hi: number };
  /** how many replications are behind the interval — without it the width says nothing */
  replications: number;
  /**
   * Confidence level of the interval. The field is OPTIONAL only for the sake
   * of hand-written summaries in tests of neighbouring modules; `summarize`
   * always fills it (covered by `p95-interval.test.ts`).
   */
  p95CiLevel?: number;
  /**
   * "NOT ENOUGH DATA" FLAG. Present ONLY when something is wrong with the
   * interval: fewer usable replications than requested, fewer than two, or the
   * lower bound hit zero. The presence of the field is the warning itself — the
   * screen must show it (R=1 used to give `[NaN; NaN]`, R=3 a negative bound, a
   * replication without departures `p95 NaN`, and none of the three was named).
   */
  p95Weak?: { usable: number; clampedAtZero: boolean };
  slo: number;
  cost: number;
  budget: number;
  withinBudget: boolean;
  stations: StationView[];
  /** node with the largest contribution to the delay — the engine's ground truth for the diagnosis */
  bottleneck: string | null;
  /**
   * 🔴 TRAVEL AND LOSSES USED TO BE MISSING FROM THE SCREEN.
   *
   * Measured on a task with a transit leg: the user was shown two green nodes
   * (ρ=0.40) and p95=12.8, while 69 % of the cycle time came from the transit,
   * which did not exist in the table. It could not be named the bottleneck in
   * principle: `bottleneck` was chosen among stations only.
   *
   * The fields are CONDITIONAL: a task without transit/losses does not have
   * them, and the panels stay the same.
   */
  transits?: Array<{ id: string; meanTime: number; inTransitMean: number; share: number }>;
  /** how many jobs were lost (dead-letter queue + rejection at the entrance) and what share of those that passed it is */
  loss?: { count: number; share: number; maxAllowed: number };
}

function meanBy(rs: RunResult[], stationId: string, pick: (m: RunResult['stations'][number]) => number): number {
  let s = 0;
  let n = 0;
  for (const r of rs) {
    const st = r.stations.find((x) => x.id === stationId);
    if (st) {
      s += pick(st);
      n++;
    }
  }
  return n > 0 ? s / n : 0;
}

/** Aggregates replications into a summary for the UI and the diagnosis. */
export function summarize(
  task: Task,
  config: Config,
  results: RunResult[],
  kind: 'visible' | 'hidden',
): RunSummary {
  /*
   * 🔴 The verdict uses THE SAME criterion as the solver. A bare `passRate`
   * looked only at the p95 of survivors — a task losing 40.8 % of the demand
   * got "PASSED", and the `slo.maxLossRate` limit was not involved at all.
   */
  const pr = passRateWithLoss(results, task.slo.p95LeadTime, task.slo.maxLossRate);
  /*
   * The point, the interval and the "not enough data" flag come FROM ONE place
   * (`p95Estimate`), from one and the same set of usable replications. The
   * mean used to come from `acrossReps` and the interval from a separate call
   * on the raw array: with a replication without departures they diverged
   * (mean NaN, interval NaN) and both stayed silent.
   */
  const est = p95Estimate(results.map((r) => r.leadP95));
  const p95 = est.p95;
  const p95Ci = est.ci;
  const p95Weak = est.usable < est.replications || est.usable < 2 || est.clampedAtZero
    ? { usable: est.usable, clampedAtZero: est.clampedAtZero }
    : undefined;
  // mean cycle time — the denominator for "what share the transit takes"
  const leadMean = acrossReps(results, (r) => r.leadMean).mean;
  const cost = configCost(task, config);
  const withinBudget = cost <= task.budget;

  const stations: StationView[] = task.stations.map((st) => ({
    id: st.id,
    rho: meanBy(results, st.id, (m) => m.rho),
    Lq: meanBy(results, st.id, (m) => m.Lq),
    WqP95: meanBy(results, st.id, (m) => m.WqP95),
    blockedShare: meanBy(results, st.id, (m) => m.blockedShare),
    delayContribution: meanBy(results, st.id, (m) => m.delayContribution),
    servers: config.servers[st.id] ?? st.servers.min,
    ...(st.buffer ? { buffer: config.buffer[st.id] ?? st.buffer.min } : {}),
  }));

  let bottleneck: string | null = null;
  let maxContribution = -Infinity;
  for (const s of stations) {
    if (s.delayContribution > maxContribution) {
      maxContribution = s.delayContribution;
      bottleneck = s.id;
    }
  }

  /*
   * Contribution of a transit to the cycle time: the share "how much of the
   * mean lead time it took". Without this number the user sees p95 and does not
   * see the cause.
   */
  const transitViews = (task.transits ?? []).map((tr) => {
    const meanTime = meanTransit(results, tr.id, (m) => m.meanTime);
    return {
      id: tr.id,
      meanTime,
      inTransitMean: meanTransit(results, tr.id, (m) => m.inTransitMean),
      share: leadMean > 0 ? meanTime / leadMean : NaN,
    };
  });
  // loss of a trainer task uses the `TASK_LOSS_BASIS` basis (see its comment: the same one the verdict uses)
  const lost = results.reduce((a, r) => a + lostCount(r, TASK_LOSS_BASIS), 0) / Math.max(1, results.length);
  const departures = results.reduce((a, r) => a + r.departures, 0) / Math.max(1, results.length);
  const прошли = lost + departures;

  return {
    kind,
    pass: pr >= task.slo.passRate && withinBudget,
    passRate: pr,
    p95,
    p95Sd: est.sd,
    p95Ci,
    replications: est.replications,
    p95CiLevel: est.level,
    ...(p95Weak !== undefined ? { p95Weak } : {}),
    slo: task.slo.p95LeadTime,
    cost,
    budget: task.budget,
    withinBudget,
    stations,
    bottleneck,
    ...(transitViews.length > 0 ? { transits: transitViews } : {}),
    ...(lost > 0
      ? { loss: { count: lost, share: прошли > 0 ? lost / прошли : 0, maxAllowed: task.slo.maxLossRate } }
      : {}),
  };
}

/** Mean over replications for a TRANSIT metric (its metrics are conditional — they may be absent). */
function meanTransit(rs: RunResult[], id: string, pick: (m: NonNullable<RunResult['transits']>[number]) => number): number {
  let s = 0;
  let n = 0;
  for (const r of rs) {
    const tr = r.transits?.find((x) => x.id === id);
    if (tr === undefined) continue;
    s += pick(tr);
    n++;
  }
  return n > 0 ? s / n : NaN;
}
