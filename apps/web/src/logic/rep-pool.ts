/**
 * Scale 200+: sandbox run replications in parallel in workers.
 *
 * Measured: a 202-node network takes 6.3 s per replication, R=5 — 32 s of a frozen tab
 * (the run was on the main thread). Replications are independent (each has its own RNG
 * stream by replication number) — they spread over cores without changing numbers: the
 * result of replication r is the same in a worker and on the main thread, order is preserved.
 *
 * The executor is injected from outside: in the browser — a worker pool; in tests and without
 * Worker — the synchronous `simulate` with a macrotask between replications (as before).
 */
import { simulate, type NetworkCfg, type RunCfg, type RunResult } from '@ops/core';

export interface RepExecutor {
  /** how many replications can run at the same time */
  readonly parallel: number;
  run(cfg: NetworkCfg, run: RunCfg): Promise<RunResult>;
}

/** Main thread: one at a time, with a macrotask (the tab breathes between replications). */
export const syncExecutor: RepExecutor = {
  parallel: 1,
  async run(cfg, run) {
    await new Promise((r) => setTimeout(r, 0));
    return simulate(cfg, run);
  },
};

/**
 * Run the replications `runs`, at most `exec.parallel` at once. Results come in
 * the order of `runs`. The first replication error is the error of the whole run (loud),
 * with no partial result.
 */
export async function runReplications(
  cfg: NetworkCfg,
  runs: readonly RunCfg[],
  exec: RepExecutor,
  onDone?: (done: number, total: number) => void,
): Promise<RunResult[]> {
  const out: RunResult[] = new Array(runs.length);
  let next = 0;
  let done = 0;
  let failed = false;
  const lane = async (): Promise<void> => {
    // after the first error no new replications are taken — workers are not kept busy for nothing
    while (next < runs.length && !failed) {
      const i = next++;
      try {
        out[i] = await exec.run(cfg, runs[i]!);
      } catch (e) {
        failed = true;
        throw e;
      }
      done++;
      onDone?.(done, runs.length);
    }
  };
  const lanes = Math.max(1, Math.min(exec.parallel, runs.length));
  await Promise.all(Array.from({ length: lanes }, lane));
  return out;
}

/**
 * A "request → response" worker pool: each worker takes one job at a time.
 * Protocol: to the worker `{ id, ...payload }`, back `{ id, ok, result | error }`.
 *
 * A crashed worker (module failed to load, out of memory,
 * transfer error) is NOT returned to the pool — a new one is created in its place;
 * otherwise the next call would hang forever. A job can be cancelled (`signal`) before
 * it has been sent to a worker.
 */
export class WorkerPool {
  readonly size: number;
  private idle: Worker[] = [];
  private waiters: Array<(w: Worker) => void> = [];
  private seq = 0;

  constructor(private readonly make: () => Worker, size: number) {
    this.size = Math.max(1, size);
    for (let i = 0; i < this.size; i++) this.idle.push(make());
  }

  private take(): Promise<Worker> {
    const w = this.idle.pop();
    return w !== undefined ? Promise.resolve(w) : new Promise((r) => this.waiters.push(r));
  }

  private give(w: Worker): void {
    const next = this.waiters.shift();
    if (next !== undefined) next(w);
    else this.idle.push(w);
  }

  async call<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let w = await this.take();
    if (signal?.aborted === true) {
      this.give(w);
      throw new Error('отменено');
    }
    const id = ++this.seq;
    let dead = false;
    try {
      return await new Promise<T>((resolve, reject) => {
        const off = (): void => {
          w.removeEventListener('message', onMsg);
          w.removeEventListener('error', onErr);
          w.removeEventListener('messageerror', onMsgErr);
        };
        const onMsg = (ev: MessageEvent): void => {
          const d = ev.data as { id: number; ok: boolean; result?: T; error?: string };
          if (d.id !== id) return;
          off();
          if (d.ok) resolve(d.result as T);
          else reject(new Error(d.error ?? 'ошибка в воркере'));
        };
        const onErr = (ev: ErrorEvent): void => {
          off();
          dead = true;
          reject(new Error(`воркер упал: ${ev.message}`));
        };
        const onMsgErr = (): void => {
          off();
          dead = true;
          reject(new Error('воркер: ответ не передаётся (messageerror)'));
        };
        w.addEventListener('message', onMsg);
        w.addEventListener('error', onErr);
        w.addEventListener('messageerror', onMsgErr);
        try {
          w.postMessage({ id, ...payload });
        } catch (e) {
          off();
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    } finally {
      if (dead) {
        w.terminate();
        w = this.make();
      }
      this.give(w);
    }
  }
}

/** Run replications via the `sandbox-rep.worker.ts` worker pool. */
export class WorkerPoolExecutor implements RepExecutor {
  readonly parallel: number;
  constructor(private readonly pool: WorkerPool) {
    this.parallel = pool.size;
  }
  run(cfg: NetworkCfg, run: RunCfg): Promise<RunResult> {
    return this.pool.call<RunResult>({ cfg, run });
  }
}
