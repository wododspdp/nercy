import { simulate, hashSeed } from '@ops/core';
import { passRateWithLoss } from './pass-rate.js';
import type { Task, Config } from '@ops/tasks';
import { buildNetwork } from './build-network.js';

export interface JitterVerifyOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** ±jitter множитель λ по репликациям (как hidden-зачёт) */
  jitter: number;
}

/**
 * Проверка конфигурации на hidden-подобном профиле (λ-джиттер): pass_rate.
 * Нужна, чтобы screen (грубый, без джиттера) не признавал решаемой задачу,
 * которая валится на боевом hidden-прогоне — иначе solutionExists лжёт.
 */
export function passRateJitter(task: Task, config: Config, opts: JitterVerifyOpts): number {
  const results = [];
  for (let r = 0; r < opts.R; r++) {
    const f = 1 + opts.jitter * (2 * (hashSeed(opts.seed, 'jverify', r) / 4294967296) - 1);
    const t = { ...task, demand: { ...task.demand, lambda: task.demand.lambda * f } };
    results.push(
      simulate(buildNetwork(t, config), {
        seed: opts.seed,
        replication: r,
        warmup: opts.warmup,
        horizon: opts.horizon,
      }),
    );
  }
  // Ф54-rt: тот же учёт потерь, что и в solve — иначе hidden-зачёт и отбор
  // конфигураций судили бы по РАЗНЫМ правилам
  return passRateWithLoss(results, task.slo.p95LeadTime, task.slo.maxLossRate);
}
