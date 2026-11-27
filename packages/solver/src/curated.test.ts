import { describe, it, expect } from 'vitest';
import { CURATED } from '@ops/tasks';
import { solveTask, DEFAULT_SOLVE_OPTS, type SolveResult } from './solve.js';
import { fullConfig, buildNetwork } from './build-network.js';
import { replicate, passRate } from '@ops/core';

/**
 * The solver runs over every curated task with PRODUCTION options (the test
 * must match production, otherwise the reference best.cost drifts).
 * Requirements for each task:
 *  - solvable (best≠null, passRate≥SLO, within budget);
 *  - NON-TRIVIAL: the starting min configuration does NOT meet the SLO;
 *  - the frontier is non-empty.
 */
const OPTS = DEFAULT_SOLVE_OPTS;

/** passRate of the starting (min) configuration — for the non-triviality check. */
function startPassRate(taskId: string): number {
  const task = CURATED.find((t) => t.id === taskId)!;
  const net = buildNetwork(task, fullConfig(task));
  const res = replicate(net, { seed: OPTS.seed, R: OPTS.R, warmup: OPTS.warmup, horizon: OPTS.horizon });
  return passRate(res, task.slo.p95LeadTime);
}

describe('curated pack: solvable + нетривиальность + фронтир', () => {
  const results = new Map<string, SolveResult>();
  for (const task of CURATED) results.set(task.id, solveTask(task, OPTS));

  it('таблица результатов (лог)', () => {
    for (const task of CURATED) {
      const r = results.get(task.id)!;
      // eslint-disable-next-line no-console
      console.log(
        `   [${task.id}] best.cost=${r.best?.cost ?? '—'}/${task.budget} ` +
          `p95=${r.best?.p95?.toFixed(2) ?? '—'}/${task.slo.p95LeadTime} pr=${r.best?.passRate?.toFixed(2) ?? '—'} ` +
          `front=${r.frontier.length} feas=${r.analyticFeasible}`,
      );
    }
    /*
     * The bank grew from 12 to 15: tasks were added for physics it lacked entirely —
     * retry with visible loss, a delay node and parallel assembly.
     * The count is pinned EXACTLY (not "≥ 12"): a silently dropped task is a quietly
     * lost topic, and nothing else would notice it.
     */
    expect(results.size).toBe(15);
  });

  for (const task of CURATED) {
    it(`${task.id}: solvable, best в бюджете (запас pr), фронтир непуст`, () => {
      const r = results.get(task.id)!;
      expect(r.solvable, `${task.id} не solvable`).toBe(true);
      expect(r.best!.cost).toBeLessThanOrEqual(task.budget);
      // margin: not on the 0.9 edge (stability of the reference answer)
      expect(r.best!.passRate, `${task.id} pr на кромке`).toBeGreaterThanOrEqual(task.slo.passRate + 0.02);
      expect(r.frontier.length).toBeGreaterThan(0);
    });
  }

  // non-triviality: the start must NOT pass (otherwise the task is empty)
  for (const task of CURATED) {
    it(`${task.id}: стартовая конфигурация НЕ проходит SLO`, () => {
      expect(startPassRate(task.id), `${task.id} тривиальна: старт проходит`).toBeLessThan(task.slo.passRate);
    });
  }
});
