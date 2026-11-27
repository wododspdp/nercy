/**
 * U2-П2 (Б-505): синтетика журнала с исполнителями — модель пула с заданными скоростями и визиты ДВИЖКА
 * (`modelLogCsv` полный — тот же журнал, что пишет `ops visits`). Без многозадачности — раздача «дольше всех без
 * работы» (работа достаётся каждому); с ней — по умолчанию (idle с несколькими делами в руках не поддержан).
 */
import { modelLogCsv } from '../backtest.js';
import { visitLogRep } from '../org-view.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';

export function poolNet(speeds: Record<string, number>, opts: { lambda?: number; concurrency?: Record<string, number> } = {}): SandboxNet {
  return {
    source: { lambda: opts.lambda ?? 0.8, cv: 1 },
    stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', shape: 'gamma', out: [{ to: SANDBOX_SINK, prob: 1 }], ...(opts.concurrency === undefined ? { dispatch: { mode: 'idle' as const } } : {}) }],
    resources: Object.entries(speeds).map(([id, s]) => ({ id, skills: { S: s }, ...(opts.concurrency?.[id] !== undefined ? { concurrency: opts.concurrency[id] } : {}) })),
  };
}
export function journalOf(net: SandboxNet, hours = 3000, seed = 11): string {
  return modelLogCsv(visitLogRep(net, { seed, warmup: 50, horizon: 50 + hours }, 0), { full: true });
}
