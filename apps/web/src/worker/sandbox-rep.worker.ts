/// <reference lib="webworker" />
// Фаза 5а: одна реплика прогона песочницы — вне главного потока (logic/rep-pool.ts)
import { simulate, type NetworkCfg, type RunCfg } from '@ops/core';

self.onmessage = (ev: MessageEvent) => {
  const { id, cfg, run } = ev.data as { id: number; cfg: NetworkCfg; run: RunCfg };
  try {
    const result = simulate(cfg, run);
    (self as unknown as Worker).postMessage({ id, ok: true, result });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
