import { simulate, hashSeed, type RunResult } from '@ops/core';
import { buildNetwork } from '@ops/solver';
import type { Task, Config } from '@ops/tasks';

export interface SimOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** джиттер λ по репликациям (hidden-сиды ±jitter). 0 → без джиттера. */
  jitter?: number;
  /**
   * Ф21-телеметрия для разбора задачи: без неё в Тренажёре нельзя ни посмотреть
   * запись затора, ни построить графики — инструменты v4 жили только в Конструкторе.
   */
  telemetry?: { bucket: number };
}

/** Детерминированный джиттер-множитель λ для репликации r ∈ [1−j, 1+j]. */
function jitterFactor(seed: number, r: number, jitter: number): number {
  const frac = hashSeed(seed, 'jitter', r) / 4294967296;
  return 1 + jitter * (2 * frac - 1);
}

/**
 * Прогон задачи с конфигурацией: R репликаций.
 * Общая точка для Web Worker и синхронного раннера (одинаковый результат).
 */
export function simulateTask(task: Task, config: Config, opts: SimOpts): RunResult[] {
  const out: RunResult[] = [];
  const jitter = opts.jitter ?? 0;
  for (let r = 0; r < opts.R; r++) {
    const t =
      jitter > 0
        ? { ...task, demand: { ...task.demand, lambda: task.demand.lambda * jitterFactor(opts.seed, r, jitter) } }
        : task;
    const net = buildNetwork(t, config);
    out.push(
      simulate(net, {
        seed: opts.seed,
        replication: r,
        warmup: opts.warmup,
        horizon: opts.horizon,
        ...(opts.telemetry ? { telemetry: opts.telemetry } : {}),
      }),
    );
  }
  return out;
}
