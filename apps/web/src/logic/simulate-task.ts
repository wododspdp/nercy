import { simulate, hashSeed, type RunResult } from '@ops/core';
import { buildNetwork } from '@ops/solver';
import type { Task, Config } from '@ops/tasks';

export interface SimOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** λ jitter across replications (hidden seeds ±jitter). 0 → no jitter. */
  jitter?: number;
  /**
   * Telemetry for reviewing a task: without it the Trainer can neither replay
   * the recording of a jam nor draw charts — those tools would exist only in the Constructor.
   */
  telemetry?: { bucket: number };
}

/** Deterministic λ jitter multiplier for replication r, in [1−j, 1+j]. */
function jitterFactor(seed: number, r: number, jitter: number): number {
  const frac = hashSeed(seed, 'jitter', r) / 4294967296;
  return 1 + jitter * (2 * frac - 1);
}

/**
 * Runs a task with a configuration: R replications.
 * Shared entry point for the Web Worker and the synchronous runner (identical result).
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
