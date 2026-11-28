/**
 * Substitution point for running replications — without changing the numbers.
 *
 * Replication r = `simulate(cfg, {seed, replication: r, …})` has its own RNG stream by number; replications are independent. So they can
 * be computed anywhere (a Node thread pool, `cli/sim-pool.ts`) and assembled by number: the result is bit-identical to
 * sequential `replicate`. By default (browser, tests, any call without an explicit install) it is the plain `replicate` on this
 * thread; only the CLI installs a pool (`--workers`).
 *
 * Two entry points:
 *   • `replicateReps` — synchronous (scenario comparison, verdict flip, input spread call the engine synchronously);
 *   • `cliRepExecutor` — an asynchronous replication executor (`RepExecutor`) for the base run and the comparison top-up.
 */
import { replicate, type NetworkCfg, type ReplicateCfg, type RunResult } from '@ops/core';
import { syncExecutor, type RepExecutor } from './rep-pool.js';

export type SyncReplicator = (net: NetworkCfg, cfg: ReplicateCfg) => RunResult[];

let syncImpl: SyncReplicator = replicate;
let asyncImpl: RepExecutor | null = null;

/** R replications — like `replicate` (same order, same bytes), using the installed executor. */
export function replicateReps(net: NetworkCfg, cfg: ReplicateCfg): RunResult[] {
  return syncImpl(net, cfg);
}

/** CLI replication executor: the installed pool or the default `syncExecutor`. */
export function cliRepExecutor(): RepExecutor {
  return asyncImpl ?? syncExecutor;
}

/** Install a pool (both entry points); `null` — restore the default (sequential on this thread). */
export function setParallelReplication(p: { sync: SyncReplicator; exec: RepExecutor } | null): void {
  syncImpl = p?.sync ?? replicate;
  asyncImpl = p?.exec ?? null;
}
