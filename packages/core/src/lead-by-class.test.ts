/**
 * Lead time by class. Judges: priority shifts waiting around (the important class is faster),
 * the per-class departures sum to the total, the weighted mean equals the overall mean; without
 * the flag — the same numbers to the bit.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './sim.js';

const net: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.15 }, route: 'S',
      classes: [{ id: 'срочно', share: 0.3, priority: 1 }, { id: 'обычно', share: 0.7, priority: 2 }] },
    { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};
const RUN = { seed: 11, warmup: 500, horizon: 30_000 };

describe('У5: время прохода по классам', () => {
  const r = simulate(net, { ...RUN, telemetry: { bucket: 100, leadByClass: true } });
  const by = r.leadByClass!;

  it('важный класс проходит быстрее (приоритет перекладывает ожидание)', () => {
    expect(by.map((c) => c.id)).toEqual(['срочно', 'обычно']);
    expect(by[0]!.p95).toBeLessThan(by[1]!.p95);
  });

  it('Σ ушедших по классам = всем ушедшим; взвешенное среднее = общему среднему', () => {
    expect(by.reduce((a, c) => a + c.n, 0)).toBe(r.leadTimes.length);
    const all = r.leadTimes.reduce((a, b) => a + b, 0) / r.leadTimes.length;
    const w = by.reduce((a, c) => a + c.mean * c.n, 0) / r.leadTimes.length;
    expect(w).toBeCloseTo(all, 9);
  });

  it('без флага — поля нет и числа те же до бита', () => {
    const off: RunResult = simulate(net, { ...RUN, telemetry: { bucket: 100 } });
    expect(off.leadByClass).toBeUndefined();
    const { leadByClass: _x, ...rest } = r;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(off));
  });
});
