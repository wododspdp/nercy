/**
 * Фаза 8: место с вместимостью («ячейка забита») — режим дороги `capacity`.
 * DoD: «при заполнении — блокировка/отказ ровно по вместимости». Всё
 * детерминировано; ожидания посчитаны руками (соглашение о равном времени —
 * события одного момента в порядке постановки: груз, заведённый раньше, уходит
 * раньше, чем новый пытается войти).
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
    // входят 1,2,3 → место полно до 11; в 11 уходит первая и входит пришедшая в 11 … — 12 приняты из 40
    expect(r.transits![0]!.entered).toBe(12);
    expect(r.transits![0]!.refusedIn).toBe(28);
    expect(r.dropped).toBe(28);
    expect(r.leadTimes).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10]); // ушли к 40: вошедшие в 1..3, 11..13, 21..23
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
    // руками: 1→место в 2 (уйдёт 7), 2→3 (8); 3-я готова в 4 — место полно, шаг держит её до 7;
    // 4-я 7→8 входит в 8 … время в системе парами: 6,6,9,9,12,12,15,15
    expect(r.leadTimes).toEqual([6, 6, 9, 9, 12, 12, 15, 15]);
    // шаг стоит заблокированным 4–7, 9–12, 14–17, 19–22: 12 из 24 — ровно половина
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare).toBe(0.5);
    expect(r.transits![0]!.refusedIn).toBe(0); // внутри сети — блокировка, не отказ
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
    // руками: 1 → B (занят до 7); 2 и 3 доехали, но B занят — ждут разгрузки В ячейках;
    // приходы 4, 5, 6 — место полно (2 ждут разгрузки) → отказ; 7 — B освободился, 2 ушла, 7 входит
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
