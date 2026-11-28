/**
 * Batch (trip) — a transit mode. Acceptance: "batch up to N: released exactly N at a time".
 * Everything is deterministic: arrivals every 1, travel time 0 (or 2) — the time in
 * system of every item is computed by hand.
 *
 * Equal-time convention (as everywhere in the core: events of the same instant run in
 * the order they were scheduled): an item arriving EXACTLY at the moment of a departure
 * by timeout or schedule goes with the NEXT trip — this trip is already closed.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type BatchCfg } from './sim.js';

function net(batch: BatchCfg | undefined, travel = 0): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'B' },
      { id: 'B', kind: 'transit', time: { kind: 'deterministic', mean: travel }, out: [{ to: 'SINK', prob: 1 }], ...(batch ? { batch } : {}) },
      { id: 'SINK', kind: 'sink' },
    ],
  } as NetworkCfg;
}

const run = (n: NetworkCfg, horizon = 40) => simulate(n, { seed: 1, warmup: 0, horizon });

describe('Ф8: партия', () => {
  it('до N=5: выпуск ровно по 5 — время ожидания 4,3,2,1,0 по кругу; рейсов ровно ⌊n/5⌋', () => {
    const r = run(net({ size: 5 }));
    // items are created at 1,2,3…; a batch leaves at 5,10,15… — they waited 4,3,2,1,0
    const expected: number[] = [];
    for (let k = 1; k <= 40; k++) if (Math.ceil(k / 5) * 5 <= 40) expected.push(Math.ceil(k / 5) * 5 - k);
    expect(r.leadTimes).toEqual(expected);
    const t = r.transits![0]!;
    expect(t.batches).toBe(8);
    expect(t.meanBatch).toBe(5);
  });

  it('до T=3 от первой: партия уходит через 3 после первой, сколько бы ни набралось', () => {
    const r = run(net({ size: 100, timeout: 3 }), 20);
    // the first at 1 → release at 4: 1,2,3 go (the one arriving at 4 goes with the next trip) → waited 3,2,1;
    // 4 is the first of the next batch → release at 7 …
    expect(r.leadTimes.slice(0, 9)).toEqual([3, 2, 1, 3, 2, 1, 3, 2, 1]);
    expect(r.transits![0]!.meanBatch).toBe(3);
  });

  it('по рейсу каждые 4 (первый в 4): уходит всё, что набралось к отправлению, + время в пути 2', () => {
    const r = run(net({ period: 4 }, 2), 30);
    // the trip at 4 takes 1,2,3 → at the sink at 6: times 5,4,3; the trip at 8 takes 4..7 → at 10: 6,5,4,3 …
    expect(r.leadTimes.slice(0, 11)).toEqual([5, 4, 3, 6, 5, 4, 3, 6, 5, 4, 3]);
    expect(r.transits![0]!.batches).toBe(7); // trips at 4, 8, …, 28
  });

  it('таймаут УШЕДШЕЙ партии не выпускает следующую раньше срока (эхо)', () => {
    // N=3, T=10: batches leave by N at 3, 6, 9 …; the timeout of the first one (at 11) would catch batch {10} —
    // without the batch-number check it would leave alone after 1. Correct — all wait 2,1,0
    const r = run(net({ size: 3, timeout: 10 }), 30);
    expect(r.leadTimes).toEqual(Array.from({ length: 30 }, (_, i) => 2 - (i % 3)));
  });

  it('без поля — дорога прежняя; мусор в правиле — громко', () => {
    expect(run(net(undefined, 2)).leadTimes.every((x) => x === 2)).toBe(true);
    expect(() => run(net({}))).toThrow(/хотя бы один выпуск/);
    expect(() => run(net({ size: 2.5 }))).toThrow(/size — целое/);
    expect(() => run(net({ timeout: 0 }))).toThrow(/timeout и period/);
    expect(() => run(net({ size: 3, offset: 2 }))).toThrow(/offset без period/);
    // a batch larger than the capacity with no timeout/trip schedule is a permanent jam — rejected loudly
    const stuck = net({ size: 3 });
    (stuck.nodes[1] as { capacity?: number }).capacity = 2;
    expect(() => run(stuck)).toThrow(/не наберётся/);
    (stuck.nodes[1] as { batch?: object }).batch = { size: 3, timeout: 5 };
    expect(() => run(stuck)).not.toThrow();
  });
});

describe('Ф8 × справочник (06.11): ожидание рейса при выпуске по размеру — время (N−1)/(2λ), число (N−1)/2', () => {
  // The ENGINE verifies the formula. A transit's heldMean is the mean NUMBER waiting for a trip (heldInt / window),
  // while the waiting TIME is measured independently: lead time minus travel time (1).
  it.each([[5, 2], [8, 1], [3, 4]])('N=%i, λ=%i: время и число ждущих в полосе ±5%%', (N, lam) => {
    const cfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lam }, route: 'B' },
        { id: 'B', kind: 'transit', time: { kind: 'deterministic', mean: 1 }, out: [{ to: 'SINK', prob: 1 }], batch: { size: N } },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(cfg, { seed: 7, warmup: 200, horizon: 60_000 });
    const t = r.transits![0]!;
    expect(t.meanBatch).toBe(N);
    const wait = r.leadTimes.reduce((a, x) => a + x, 0) / r.leadTimes.length - 1;
    const W = (N - 1) / (2 * lam);
    expect(Math.abs(wait - W) / W).toBeLessThan(0.05);
    expect(Math.abs(t.heldMean! - (N - 1) / 2) / ((N - 1) / 2)).toBeLessThan(0.05);
  });
});
