import { replicate } from '@ops/core';
import { passRateWithLoss } from './pass-rate.js';
import type { Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';
import { solveTask, DEFAULT_SOLVE_OPTS, type SolveOpts } from './solve.js';

/** Максимальная стоимость конфигурации (все серверы+буферы по max). */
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
  /** стартовая (min) конфигурация НЕ проходит SLO */
  nontrivial: boolean;
  /** «тупое закидывание мощностью» (max-конфиг) выходит за бюджет */
  bruteOvershoots: boolean;
  startPassRate: number;
  maxCost: number;
  reason: string;
}

/**
 * Скрининг задачи для пайплайна генерации (Прил. A требования):
 *  - solvable (solver находит проходящую конфигурацию в бюджете);
 *  - нетривиальна (стартовая min НЕ проходит SLO);
 *  - закидывание мощностью НЕ пробивает бюджет (max-конфиг дороже budget).
 * LLM не участвует — только движок/solver.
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
  // Ф54-rt: «старт проходит» обязано учитывать потери тем же правилом, что и
  // отбор конфигураций — иначе один и тот же вердикт скажет «нерешаема» и
  // «тривиальна, старт проходит» одновременно (замер ревью)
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
