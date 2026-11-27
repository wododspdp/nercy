/// <reference lib="webworker" />
// a chunk of Monte Carlo samples of variables — off the main thread (engine.ts, monteCarloParallel)
import { evalMonteCarloChunk, type McChunk } from '../logic/vars/engine.js';

self.onmessage = (ev: MessageEvent) => {
  const { id, chunk } = ev.data as { id: number; chunk: McChunk };
  try {
    (self as unknown as Worker).postMessage({ id, ok: true, result: evalMonteCarloChunk(chunk) });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
