import type { RunResult } from '@ops/core';
import type { Task, Config } from '@ops/tasks';
import { simulateTask, type SimOpts } from './simulate-task.js';

export interface RunRequest {
  task: Task;
  config: Config;
  opts: SimOpts;
}

export interface SimRunner {
  run(req: RunRequest): Promise<RunResult[]>;
  dispose(): void;
}

/** Synchronous runner (tests / fallback without a worker). */
export class SyncRunner implements SimRunner {
  async run(req: RunRequest): Promise<RunResult[]> {
    return simulateTask(req.task, req.config, req.opts);
  }
  dispose(): void {
    /* no-op */
  }
}

/** Runner on top of a Web Worker (production): DES off the UI thread (Run ≤2 s without freezing). */
export class WorkerRunner implements SimRunner {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: RunResult[]) => void; reject: (e: unknown) => void }>();

  constructor(worker: Worker) {
    this.worker = worker;
    this.worker.onmessage = (ev: MessageEvent) => {
      const { id, ok, results, error } = ev.data as {
        id: number;
        ok: boolean;
        results?: RunResult[];
        error?: string;
      };
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok && results) p.resolve(results);
      else p.reject(new Error(error ?? 'worker error'));
    };
  }

  run(req: RunRequest): Promise<RunResult[]> {
    const id = this.seq++;
    return new Promise<RunResult[]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, req });
    });
  }

  dispose(): void {
    this.worker.terminate();
    this.pending.clear();
  }
}

export type { Task, Config };
