import { replicate } from '@ops/core';
import { passRateWithLoss } from './pass-rate.js';
import type { Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';
import { solveTask, DEFAULT_SOLVE_OPTS, type SolveOpts } from './solve.js';

/** Maximum configuration cost (all servers + buffers at max). */
export function maxConfigCost(task: Task): number {
  let cost = 0;
  for (const st of task.stations) {
    cost += st.servers.max * st.servers.costPerServer;
    if (st.buffer) cost += st.buffer.max * st.buffer.costPerUnit;
  }
  return cost;
}

export interface ScreenResult {
  accepted: boolean;
  solvable: boolean;
  /** the starting (min) configuration does NOT meet the SLO */
  nontrivial: boolean;
  /** "brute-force capacity" (the max configuration) exceeds the budget */
  bruteOvershoots: boolean;
  startPassRate: number;
  maxCost: number;
  reason: string;
}

/**
 * Task screening for the generation pipeline:
 *  - solvable (the solver finds a passing configuration within budget);
 *  - non-trivial (the starting min configuration does NOT meet the SLO);
 *  - throwing capacity at it does NOT fit the budget (the max configuration costs more than budget).
 * No LLM involved — engine/solver only.
 */
export function screenTask(task: Task, opts: SolveOpts = DEFAULT_SOLVE_OPTS): ScreenResult {
  const sol = solveTask(task, opts);
  const solvable = sol.solvable;

  const startRes = replicate(buildNetwork(task, fullConfig(task)), {
    seed: opts.seed,
    R: opts.R,
    warmup: opts.warmup,
    horizon: opts.horizon,
  });
  // "the start passes" must account for losses by the same rule as configuration
  // selection — otherwise the same verdict would say both "unsolvable" and
  // "trivial, the start passes" at once
  const startPassRate = passRateWithLoss(startRes, task.slo.p95LeadTime, task.slo.maxLossRate);
  const nontrivial = startPassRate < task.slo.passRate;

  const maxCost = maxConfigCost(task);
  const bruteOvershoots = maxCost > task.budget;

  const accepted = solvable && nontrivial && bruteOvershoots;
  const reasons: string[] = [];
  if (!solvable) reasons.push('нерешаема в бюджете');
  if (!nontrivial) reasons.push('тривиальна (старт проходит)');
  if (!bruteOvershoots) reasons.push('закидывание мощностью влезает в бюджет');

  return {
    accepted,
    solvable,
    nontrivial,
    bruteOvershoots,
    startPassRate,
    maxCost,
    reason: accepted ? 'принята' : reasons.join('; '),
  };
}
