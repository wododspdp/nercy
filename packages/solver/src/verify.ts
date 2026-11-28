import { simulate, hashSeed } from '@ops/core';
import { passRateWithLoss } from './pass-rate.js';
import type { Task, Config } from '@ops/tasks';
import { buildNetwork } from './build-network.js';

export interface JitterVerifyOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** ±jitter multiplier on λ across replications (as in the hidden grading run) */
  jitter: number;
}

/**
 * Checks a configuration on a hidden-like profile (λ jitter): pass_rate.
 * Needed so that screen (coarse, no jitter) does not accept as solvable a task
 * that fails on the real hidden run — otherwise solutionExists lies.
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
  // the same loss accounting as in solve — otherwise the hidden grading run and
  // configuration selection would judge by DIFFERENT rules
  return passRateWithLoss(results, task.slo.p95LeadTime, task.slo.maxLossRate);
}
