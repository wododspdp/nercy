/// <reference lib="webworker" />
import { simulateTask } from '../logic/simulate-task.js';
import type { RunRequest } from '../logic/runner.js';

self.onmessage = (ev: MessageEvent) => {
  const { id, req } = ev.data as { id: number; req: RunRequest };
  try {
    const results = simulateTask(req.task, req.config, req.opts);
    (self as unknown as Worker).postMessage({ id, ok: true, results });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
