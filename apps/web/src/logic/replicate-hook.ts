/**
 * U3-П12 (Б-845): точка подмены прогона повторов — без смены чисел.
 *
 * Повтор r = `simulate(cfg, {seed, replication: r, …})` — свой поток ГСЧ по номеру, повторы независимы. Поэтому их можно
 * считать где угодно (пул потоков Node, `cli/sim-pool.ts`) и собирать по номеру: результат бит-в-бит тот же, что у
 * `replicate` подряд. По умолчанию (браузер, тесты, любой вызов без явной установки) — прежний `replicate` в этом
 * потоке; пул ставит только CLI (`--workers`).
 *
 * Два входа:
 *   • `replicateReps` — синхронный (сравнение сценариев, переворот вердикта, разброс входа зовут движок синхронно);
 *   • `cliRepExecutor` — асинхронный исполнитель реплик (`RepExecutor`) для прогона базы и добора сравнения.
 */
import { replicate, type NetworkCfg, type ReplicateCfg, type RunResult } from '@ops/core';
import { syncExecutor, type RepExecutor } from './rep-pool.js';

export type SyncReplicator = (net: NetworkCfg, cfg: ReplicateCfg) => RunResult[];

let syncImpl: SyncReplicator = replicate;
let asyncImpl: RepExecutor | null = null;

/** R повторов — как `replicate` (тот же порядок, те же байты), исполнитель — установленный. */
export function replicateReps(net: NetworkCfg, cfg: ReplicateCfg): RunResult[] {
  return syncImpl(net, cfg);
}

/** Исполнитель реплик CLI: установленный пул или прежний `syncExecutor`. */
export function cliRepExecutor(): RepExecutor {
  return asyncImpl ?? syncExecutor;
}

/** Поставить пул (оба входа); `null` — вернуть прежнее (подряд в этом потоке). */
export function setParallelReplication(p: { sync: SyncReplicator; exec: RepExecutor } | null): void {
  syncImpl = p?.sync ?? replicate;
  asyncImpl = p?.exec ?? null;
}
