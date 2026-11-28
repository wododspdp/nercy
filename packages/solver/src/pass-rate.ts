import type { RunResult } from '@ops/core';

/**
 * LOSS-AWARE PASS RATE.
 *
 * The core `passRate` counts the share of replications where `leadP95 ≤ SLO`.
 * While losses did not exist, that was enough. Once the dead-letter queue
 * appeared, the metric gained a lever in the WRONG direction: p95 is taken over
 * SURVIVORS, so the less capacity there is, the more requests drop out — and
 * the shorter the p95 of those that remain.
 *
 * Measured on a legitimate task (validation clean):
 *   cost 40 → p95 4.374, 34.5 % of demand lost   ← the solver called this BEST
 *   cost 85 → p95 4.070, 0.0 % lost
 * The p95 difference is 7 %, the price difference 2.1 times. The frontier was
 * written into the task, and a person who avoided losses got "passed, but 2.1×
 * more expensive".
 *
 * This is a recurring class of defect in this project: a METRIC OVER SURVIVORS.
 * A lost request did not meet the SLO, full stop.
 *
 * A replication passes only if BOTH hold: p95 is within the SLO AND the loss
 * share does not exceed the one stated by the author (`slo.maxLossRate`,
 * default 0).
 *
 * REJECTION AT ENTRY ("no room", `dropped`) is a loss too. Earlier only the
 * dead-letter queue was counted, and a single station with buffer 0 at λ=0.9
 * rejected 44 % of demand — while the solver called it the best solution and
 * the student passed. Same "metric over survivors" class, a different entry.
 */
export function lossShare(r: Pick<RunResult, 'departures' | 'dlqCount' | 'dropped'>): number {
  const потеряно = r.dlqCount + r.dropped;
  const всего = r.departures + потеряно;
  return всего > 0 ? потеряно / всего : 0;
}

export function passRateWithLoss(results: RunResult[], sloP95: number, maxLossRate: number): number {
  if (results.length === 0) return 0;
  let ok = 0;
  for (const r of results) {
    if (r.leadP95 > sloP95) continue;
    if (lossShare(r) > maxLossRate + 1e-9) continue;
    ok++;
  }
  return ok / results.length;
}
