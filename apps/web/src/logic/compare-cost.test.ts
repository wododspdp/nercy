/**
 * Cost estimate of `ops compare` before the long part — events per part, the combination budget, a log line.
 */
import { describe, it, expect } from 'vitest';
import { compareCost, compareCostLine } from './compare-cost.js';
import { estimateEventCount, exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { JOINT_EVENT_BUDGET, VERDICT_SAMPLES } from './robustness.js';
import { opsCompare } from '../cli/ops-more.js';

const mm = (servers: number, tau: number, params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(params ? { params } : {}),
});
const P = { 'source.lambda': { tag: 'assumed' as const, lo: 0.28, hi: 0.32 }, 'source.cv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 }, 'S1.serviceCv': { tag: 'assumed' as const, lo: 1, hi: 1 } };

describe('🔴 Б-840: оценка цены ops compare', () => {
  it('события по частям: сравнение на R, края (1 + 2·вилок) на min(R, 30), сочетания — худшее, не больше бюджета', () => {
    const nets = [mm(1, 1, P), mm(2, 1.7, P)];
    const ev = (R: number) => nets.reduce((t, n) => t + estimateEventCount(n, 4000, R), 0);
    const c = compareCost(nets, { horizon: 4000, R: 200 });
    // a point range (lo = hi) is not a range
    expect(c.ranged).toBe(2);
    expect(c.events.compare).toBe(ev(200));
    expect(c.events.edges).toBe(5 * ev(30));
    // 1 pair × 2 corners × 1 variant + 16 sample sets
    expect(c.events.joint).toBe((2 + VERDICT_SAMPLES) * ev(30));
    expect(c.jointCut).toBe(false);
    const tight = compareCost(nets, { horizon: 4000, R: 200, jointBudget: ev(30) });
    expect(tight.events.joint).toBe(ev(30));
    expect(tight.jointCut).toBe(true);
    // R below 30 — the edges run on R
    expect(compareCost(nets, { horizon: 4000, R: 8 }).events.edges).toBe(5 * ev(8));
    // no ranges — neither edges nor combinations
    expect(compareCost([mm(1, 1), mm(2, 1.7)], { horizon: 4000, R: 10 }).events).toMatchObject({ edges: 0, joint: 0 });
    expect(JOINT_EVENT_BUDGET).toBe(30_000_000);
  });

  it('строка: по скорости базы; дольше 2 мин — чем сократить; бюджет — «часть не проверено»; нет скорости — так и сказано', () => {
    const c = { ranged: 8, events: { compare: 14.5e6, edges: 37e6, joint: 30e6 }, jointCut: true };
    const line = compareCostLine(c, 220_000);
    expect(line).toMatch(/^ops compare: оценка по скорости базы \(220\s000 событий\/с\): сравнение ≈ 66 с, края 8 вилок ≈ 2,8 мин, сочетания ≤ 2,3 мин \(упрутся в бюджет — часть «не проверено»\) — итого ≈ 6,2 мин \(грубо, ±50 %/);
    expect(line).toContain('сократить: --joint-budget 0 (без сочетаний), --R n (без добора точности)');
    const short = compareCostLine({ ranged: 0, events: { compare: 1e6, edges: 0, joint: 0 }, jointCut: false }, 1e6);
    expect(short).toContain('сравнение ≈ 1 с — итого ≈ 1 с');
    expect(short).not.toContain('сократить');
    expect(compareCostLine(c, 0)).toContain('оценка времени — нет');
    expect(compareCostLine(c, Infinity)).toContain('оценка времени — нет');
  });

  it('ops compare пишет оценку в лог до долгой части; без лога — молчит; числа сравнения те же', async () => {
    const files = [{ text: exportSandbox(mm(1, 1, P)), file: 'a.json' }, { text: exportSandbox(mm(2, 1.7, P)), file: 'b.json' }];
    const RUN = { net: 'a.json', out: '-', full: false, seed: 5, replications: 8, warmup: 300, horizon: 4000, metric: 'leadMean' as const };
    const logs: string[] = [];
    const a = await opsCompare(files, RUN, (s) => logs.push(s));
    const b = await opsCompare(files, RUN);
    expect(logs.filter((l) => l.startsWith('ops compare: оценка'))).toHaveLength(1);
    expect(JSON.stringify(a.result)).toBe(JSON.stringify(b.result));
  }, 180_000);
});
