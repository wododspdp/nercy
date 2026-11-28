/**
 * A place with a capacity ("the cell is full") — the transit `capacity` mode.
 * Acceptance: "when full — blocking/refusal exactly at capacity". Everything is
 * deterministic; expectations are computed by hand (equal-time convention —
 * events of the same instant run in scheduling order: a load scheduled earlier
 * leaves before a new one tries to enter).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';

describe('Ф8: место с вместимостью', () => {
  it('источник → место (вместимость 3, лежит 10): отказ ровно при 3 внутри', () => {
    const net = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'P' },
        { id: 'P', kind: 'transit', time: { kind: 'deterministic', mean: 10 }, capacity: 3, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 40 });
    // 1,2,3 enter → the place is full until 11; at 11 the first leaves and the one arriving at 11 enters … — 12 accepted out of 40
    expect(r.transits![0]!.entered).toBe(12);
    expect(r.transits![0]!.refusedIn).toBe(28);
    expect(r.dropped).toBe(28);
    expect(r.leadTimes).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10]); // left by 40: those that entered at 1..3, 11..13, 21..23
    expect(r.transits![0]!.inTransitMean).toBeLessThanOrEqual(3);
  });

  it('шаг → место (вместимость 2, лежит 5): шаг блокируется ровно при 2 внутри', () => {
    const net = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1 }, out: [{ to: 'P', prob: 1 }] },
        { id: 'P', kind: 'transit', time: { kind: 'deterministic', mean: 5 }, capacity: 2, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 24 });
    // by hand: 1→place at 2 (leaves at 7), 2→3 (8); the 3rd is ready at 4 — the place is full, the step holds it until 7;
    // the 4th 7→8 enters at 8 … time in system in pairs: 6,6,9,9,12,12,15,15
    expect(r.leadTimes).toEqual([6, 6, 9, 9, 12, 12, 15, 15]);
    // the step stays blocked over 4–7, 9–12, 14–17, 19–22: 12 out of 24 — exactly half
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare).toBe(0.5);
    expect(r.transits![0]!.refusedIn).toBe(0); // inside the network — blocking, not refusal
  });

  it('ждущий разгрузки груз занимает ячейку: место → занятый шаг без буфера', () => {
    const net = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'P' },
        { id: 'P', kind: 'transit', time: { kind: 'deterministic', mean: 1 }, capacity: 2, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 5 }, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg;
    // by hand: 1 → B (busy until 7); 2 and 3 have arrived, but B is busy — they wait for unloading IN the cells;
    // arrivals 4, 5, 6 — the place is full (2 waiting for unloading) → refusal; 7 — B is free, 2 has left, 7 enters
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 7 });
    expect(r.transits![0]!.refusedIn).toBe(3);
  });

  it('без поля — вместимость ∞ (как было); мусор — громко', () => {
    const net = (capacity?: number) => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'P' },
        { id: 'P', kind: 'transit', time: { kind: 'deterministic', mean: 10 }, out: [{ to: 'SINK', prob: 1 }], ...(capacity !== undefined ? { capacity } : {}) },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg);
    expect(simulate(net(), { seed: 1, warmup: 0, horizon: 40 }).dropped).toBe(0);
    expect(() => simulate(net(0), { seed: 1, warmup: 0, horizon: 5 })).toThrow(/вместимость/);
    expect(() => simulate(net(1.5), { seed: 1, warmup: 0, horizon: 5 })).toThrow(/вместимость/);
  });
});
