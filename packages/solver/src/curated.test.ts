import { describe, it, expect } from 'vitest';
import { CURATED } from '@ops/tasks';
import { solveTask, DEFAULT_SOLVE_OPTS, type SolveResult } from './solve.js';
import { fullConfig, buildNetwork } from './build-network.js';
import { replicate, passRate } from '@ops/core';

/**
 * Solver прогоняется по всем 12 curated ПРОДовыми опциями (HIGH-1 ревью:
 * тест обязан совпадать с прод, иначе эталонный best.cost плывёт).
 * Требования ТЗ на каждую задачу:
 *  - solvable (best≠null, passRate≥SLO, в бюджете);
 *  - НЕТРИВИАЛЬНА: стартовая min-конфигурация НЕ проходит SLO;
 *  - фронтир непуст.
 */
const OPTS = DEFAULT_SOLVE_OPTS;

/** passRate стартовой (min) конфигурации — для проверки нетривиальности. */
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
     * Ф54: банк вырос с 12 до 15 — добавлены задачи на физику, которой в нём не
     * было вовсе: повтор с видимой потерей, узел-задержка и параллельная сборка.
     * Число держится ЖЁСТКО (а не «≥ 12»): молча выпавшая задача — это тихо
     * потерянная тема, и заметить её иначе нечем.
     */
    expect(results.size).toBe(15);
  });

  for (const task of CURATED) {
    it(`${task.id}: solvable, best в бюджете (запас pr), фронтир непуст`, () => {
      const r = results.get(task.id)!;
      expect(r.solvable, `${task.id} не solvable`).toBe(true);
      expect(r.best!.cost).toBeLessThanOrEqual(task.budget);
      // запас: не на кромке 0.9 (HIGH-1 — устойчивость эталонного ответа)
      expect(r.best!.passRate, `${task.id} pr на кромке`).toBeGreaterThanOrEqual(task.slo.passRate + 0.02);
      expect(r.frontier.length).toBeGreaterThan(0);
    });
  }

  // нетривиальность: старт НЕ должен проходить (иначе задача пустая)
  for (const task of CURATED) {
    it(`${task.id}: стартовая конфигурация НЕ проходит SLO`, () => {
      expect(startPassRate(task.id), `${task.id} тривиальна: старт проходит`).toBeLessThan(task.slo.passRate);
    });
  }
});
