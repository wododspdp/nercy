/**
 * "Random free performer by weights" (`dispatch: { mode: 'weighted' }`).
 * Judges:
 *  - external: in a nearly empty system (an arrival every 50, work 1) both people are almost always free,
 *    and the draw decides the share — B's share ≈ w_B / (w_A + w_B) = 0.75 (std. error ≈ 0.007 on ~4000 items);
 *  - structural: weight 0 = "only if there is nobody else" — the same as a priority list with that person last,
 *    TO THE BIT (the draw uses its own RNG stream and decides nothing when only one weight is positive);
 *  - control: without the field and under the earlier modes the numbers are unchanged (the template-lock /
 *    determinism tests cover that separately).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './sim.js';

const LONG = { seed: 20261125, warmup: 2000, horizon: 202000 };

function net(dispatch?: Record<string, unknown>, gap = 50, speedB = 1, people = ['A', 'B']): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: gap }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }], ...(dispatch ? { dispatch } : {}) } as NetworkCfg['nodes'][number],
      { id: 'SINK', kind: 'sink' },
    ],
    resources: people.map((id) => ({ id, skills: { S: id === 'B' ? speedB : 1 } })),
  };
}
const served = (r: RunResult, id: string): number => r.resources!.find((x) => x.id === id)!.served;
const share = (r: RunResult, id: string): number => served(r, id) / r.resources!.reduce((a, x) => a + x.served, 0);

describe('Б-273: случайный свободный по весам', () => {
  it('доля = вес / Σ весов, когда свободны оба (B вес 3, A вес 1 → B ≈ 0.75)', () => {
    const r = simulate(net({ mode: 'weighted', weights: { B: 3 } }), LONG);
    expect(Math.abs(share(r, 'B') - 0.75)).toBeLessThan(0.03);
    // control: "first free" gives almost everything to the first by rank (A) — B's share is small
    const def = simulate(net(), LONG);
    expect(share(def, 'B')).toBeLessThan(0.05);
  });

  it('доля управляется весом монотонно: 0.25 / 0.5 / 0.75', () => {
    const s = [1 / 3, 1, 3].map((w) => share(simulate(net({ mode: 'weighted', weights: { B: w } }), LONG), 'B'));
    expect(Math.abs(s[0]! - 0.25)).toBeLessThan(0.03);
    expect(Math.abs(s[1]! - 0.5)).toBeLessThan(0.03);
    expect(Math.abs(s[2]! - 0.75)).toBeLessThan(0.03);
  });

  it('вес 0 = «только если больше никого нет» — до бита как список приоритета с ним последним', () => {
    const busy = { seed: 7, warmup: 100, horizon: 20000 };
    const w0 = simulate(net({ mode: 'weighted', weights: { A: 0 } }, 0.8), busy);
    const pri = simulate(net({ mode: 'priority', order: ['B', 'A'] }, 0.8), busy);
    expect(w0.leadTimes).toEqual(pri.leadTimes);
    expect(served(w0, 'A')).toBeGreaterThan(0); // under load A does work after all — when B is busy
  });

  it('order — первыми до розыгрыша: C в порядке берёт почти всё при пустой системе', () => {
    const r = simulate(net({ mode: 'weighted', weights: { B: 3 }, order: ['C'] }, 50, 1, ['A', 'B', 'C']), LONG);
    expect(share(r, 'C')).toBeGreaterThan(0.95);
  });

  it('скорость не решает: быстрый B (×2) при равных весах берёт ≈ половину, а не всё', () => {
    const r = simulate(net({ mode: 'weighted', weights: {} }, 50, 2), LONG);
    expect(Math.abs(share(r, 'B') - 0.5)).toBeLessThan(0.03);
    const def = simulate(net(undefined, 50, 2), LONG);
    expect(share(def, 'B')).toBeGreaterThan(0.95);
  });

  it('детерминизм: тот же seed — те же числа; другой seed — другие', () => {
    const d = { mode: 'weighted', weights: { B: 2 } };
    const a = simulate(net(d, 2), { seed: 3, warmup: 10, horizon: 3000 });
    const b = simulate(net(d, 2), { seed: 3, warmup: 10, horizon: 3000 });
    const c = simulate(net(d, 2), { seed: 4, warmup: 10, horizon: 3000 });
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(served(b, 'B')).toBe(served(a, 'B'));
    expect(c.leadTimes).not.toEqual(a.leadTimes);
  });
});

describe('Б-273: проверки — отказ до прогона', () => {
  const run = (d: Record<string, unknown>) => () => simulate(net(d), { seed: 1, warmup: 0, horizon: 100 });
  it('веса: не объект, чужой человек, минус, NaN, все нули', () => {
    expect(run({ mode: 'weighted', weights: [1, 2] })).toThrow(/веса — объект/);
    expect(run({ mode: 'weighted' })).toThrow(/веса — объект/);
    expect(run({ mode: 'weighted', weights: { X: 1 } })).toThrow(/«X» нет среди людей с навыком/);
    expect(run({ mode: 'weighted', weights: { A: -1 } })).toThrow(/вес «A» = -1/);
    expect(run({ mode: 'weighted', weights: { A: Number.NaN } })).toThrow(/вес «A» = NaN/);
    expect(run({ mode: 'weighted', weights: { A: 0, B: 0 } })).toThrow(/у всех вне порядка вес 0/);
  });
  it('порядок: чужой, повтор, не список', () => {
    expect(run({ mode: 'weighted', weights: {}, order: ['X'] })).toThrow(/«X» нет среди людей/);
    expect(run({ mode: 'weighted', weights: {}, order: ['A', 'A'] })).toThrow(/дважды/);
    expect(run({ mode: 'weighted', weights: {}, order: 'A' })).toThrow(/порядок — список/);
  });
  it('конечный буфер — отказ; бесконечный — можно', () => {
    const capped = net({ mode: 'weighted', weights: { B: 2 } });
    (capped.nodes[1] as { inputCap?: number }).inputCap = 3;
    expect(() => simulate(capped, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/конечном буфере/);
    expect(run({ mode: 'weighted', weights: { B: 2 } })).not.toThrow();
  });
});
