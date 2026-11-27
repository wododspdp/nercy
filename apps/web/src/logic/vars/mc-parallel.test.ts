/** Monte Carlo in chunks (workers) — the same result as on the main thread, to the bit. */
import { describe, it, expect } from 'vitest';
import { scaleNet } from '../scale-net.js';
import { buildModel, monteCarloFor, monteCarloParallel, evalMonteCarloChunk, type McExecutor } from './engine.js';
import { instKey } from './graph.js';
import type { InputRecord, VarDef } from './types.js';

const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'>): VarDef => ({ name: d.id, meaning: '', ...d });
const defs: VarDef[] = [
  v({ id: 'step_time', unit: 'ч', scope: 'node', kind: 'input' }),
  v({ id: 'hour_cost', unit: 'деньги/ч', scope: 'system', kind: 'input' }),
  v({ id: 'step_cost', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time * system.hour_cost' }),
  v({ id: 'total', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'sum(nodes.step_cost)' }),
];
const rng = (b: number, t: number, w: number): InputRecord => ({ value: { kind: 'range', range: { best: b, typical: t, worst: w } }, sources: [] });
const net = scaleNet({ stations: 40, people: 0, lambda: 2 });
const inputs = new Map<string, InputRecord>([
  [instKey({ varId: 'step_time', target: '@system' }), rng(0.5, 1, 2)],
  [instKey({ varId: 'hour_cost', target: '@system' }), rng(10, 12, 20)],
  [instKey({ varId: 'step_time', target: 'S3' }), rng(-1, 1, 3)], // часть розыгрышей — «провал» формулы? нет: отрицательное время законно
]);
const total = instKey({ varId: 'total', target: '@system' });

/** "Workers": chunks through structuredClone (as postMessage does), in a different completion order. */
const fake = (parallel: number): McExecutor => ({
  parallel,
  evalChunk: async (c) => {
    const copy = structuredClone(c);
    await new Promise((r) => setTimeout(r, (copy.xs.length * 7) % 5));
    return structuredClone(evalMonteCarloChunk(copy));
  },
});

describe('Ф5а: Монте-Карло переменных кусками', () => {
  it('1, 3 и 7 «воркеров» — тот же P50/P90/mean/failed, что monteCarloFor, до бита', async () => {
    const ref = monteCarloFor(buildModel(defs, net), inputs, total, { n: 500, seed: 3 });
    for (const p of [1, 3, 7]) {
      expect(await monteCarloParallel(defs, net, inputs, total, { n: 500, seed: 3 }, fake(p))).toEqual(ref);
    }
  });

  it('без диапазонов — сразу точка, воркеры не зовутся', async () => {
    const plain = new Map([...inputs].map(([k, r]) => [k, { ...r, value: { kind: 'number' as const, value: 2 } }]));
    let called = 0;
    const spy: McExecutor = { parallel: 4, evalChunk: async (c) => { called++; return evalMonteCarloChunk(c); } };
    const r = await monteCarloParallel(defs, net, plain, total, { n: 500, seed: 3 }, spy);
    expect(called).toBe(0);
    expect(r).toMatchObject({ n: 1, failed: 0 });
  });
});

describe('Ф5а: рефакторинг МК не сдвинул числа', () => {
  it('monteCarloFor = прежняя схема «monteCarlo(вводы-диапазоны, f)» с тем же сидом, до бита', async () => {
    const { monteCarlo } = await import('./montecarlo.js');
    const { computeAll } = await import('./engine.js');
    const model = buildModel(defs, net);
    const ranged = Object.fromEntries([...inputs].filter(([, r]) => r.value.kind === 'range').map(([k, r]) => [k, (r.value as { range: { best: number; typical: number; worst: number } }).range]));
    const base = computeAll(model, inputs);
    const old = monteCarlo(ranged, (x) => {
      const vals = computeAll(model, inputs, { prev: base, changed: Object.keys(x), overrides: new Map(Object.entries(x)) });
      const val = vals.get(total)!;
      return typeof val === 'number' ? val : val;
    }, { n: 300, seed: 5 });
    expect(monteCarloFor(model, inputs, total, { n: 300, seed: 5 })).toEqual(old);
  });

  it('свод: null, ошибка, ∞ и NaN — провалы, в квантили не идут', async () => {
    const { summarizeMonteCarlo } = await import('./montecarlo.js');
    const r = summarizeMonteCarlo([3, null, Infinity, NaN, { code: 'parse', message: 'x' } as never, 1]);
    expect(r).toEqual({ p50: 2, p90: 2.8, mean: 2, n: 6, failed: 4 });
  });
});
