/**
 * ROUTING BY TIME. The judges are shares by construction: with Poisson arrivals the share of
 * items that hit a window equals the window's share of the cycle.
 *  - "night 22–6 → NIGHT, day 6–22 → DAY" → NIGHT gets ≈ 8/24;
 *  - at night an edge "to the senior" (a window) next to a shared 50/50 → to the senior ≈ 0.5 · 8/24;
 *  - a window over the whole cycle = no window, bit-for-bit numbers.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './sim.js';

const RUN = { seed: 20261106, warmup: 240, horizon: 24 * 2000 };

function net(gate: NetworkCfg['nodes'][number] extends infer N ? (N extends { out: infer O } ? O : never) : never, withClasses = false): NetworkCfg {
  const st = (id: string) => ({ id, kind: 'station' as const, servers: 3, service: { kind: 'exponential' as const, mean: 0.2 }, out: [{ to: 'SINK', prob: 1 }] });
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'GATE', ...(withClasses ? { classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] } : {}) },
      { id: 'GATE', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 0.1 }, out: gate },
      st('NIGHT'), st('DAY'),
      { id: 'SINK', kind: 'sink' },
    ],
  };
}
const served = (r: RunResult, id: string) => r.stations.find((s) => s.id === id)!.served;
const NIGHT = { period: 24, windows: [[22, 6]] as Array<[number, number]> };
const DAY = { period: 24, windows: [[6, 22]] as Array<[number, number]> };

describe('У8: маршрут по времени', () => {
  it('ночь 22–6 → NIGHT, день → DAY: доля NIGHT ≈ 8/24', () => {
    const r = simulate(net([{ to: 'NIGHT', prob: 0.5, when: NIGHT }, { to: 'DAY', prob: 0.5, when: DAY }]), RUN);
    const n = served(r, 'NIGHT'); const d = served(r, 'DAY');
    expect(Math.abs(n / (n + d) - 8 / 24)).toBeLessThan(0.01);
  });

  it('ночное ребро рядом с общим 50/50: ночью делятся пополам, днём — все в общий', () => {
    const r = simulate(net([{ to: 'NIGHT', prob: 0.5, when: NIGHT }, { to: 'DAY', prob: 0.5 }]), RUN);
    const n = served(r, 'NIGHT'); const d = served(r, 'DAY');
    expect(Math.abs(n / (n + d) - 0.5 * 8 / 24)).toBeLessThan(0.01);
  });

  it('окна, покрывающие весь цикл, — те же числа, что без окон (до бита)', () => {
    const plain = simulate(net([{ to: 'NIGHT', prob: 0.3 }, { to: 'DAY', prob: 0.7 }]), RUN);
    const full = simulate(net([{ to: 'NIGHT', prob: 0.3, when: { period: 24, windows: [[0, 24]] } }, { to: 'DAY', prob: 0.7 }]), RUN);
    expect(full.leadTimes).toEqual(plain.leadTimes);
  });

  it('неделя (цикл 168): выходные Сб–Вс (120–168) — в NIGHT ≈ 2/7', () => {
    const wk = (w: Array<[number, number]>) => ({ period: 168, windows: w });
    const r = simulate(net([{ to: 'NIGHT', prob: 1, when: wk([[120, 168]]) }, { to: 'DAY', prob: 1, when: wk([[0, 120]]) }]), RUN);
    const n = served(r, 'NIGHT'); const d = served(r, 'DAY');
    expect(Math.abs(n / (n + d) - 2 / 7)).toBeLessThan(0.015);
  });
});

describe('У8: проверки — отказ до прогона', () => {
  const run = (out: Parameters<typeof net>[0], cls = false) => () => simulate(net(out, cls), { seed: 1, warmup: 0, horizon: 50 });
  it('дыра во времени: в какой-то час некуда идти — отказ с моментом', () => {
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [[22, 6]] } }, { to: 'DAY', prob: 0.5, when: { period: 24, windows: [[8, 22]] } }]))
      .toThrow(/узел «GATE»: в момент ≈7 \(цикл 24\) некуда идти/);
  });
  it('дыра у одного класса (другому ребро закрыто списком) — отказ с классом', () => {
    expect(run([{ to: 'NIGHT', prob: 0.5, classes: ['P'] }, { to: 'DAY', prob: 0.5, when: DAY }], true))
      .toThrow(/классу «R» некуда идти/);
  });
  it('разные циклы на развилке, пустые окна, окно вне цикла, с = до', () => {
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [[0, 12]] } }, { to: 'DAY', prob: 0.5, when: { period: 168, windows: [[0, 168]] } }])).toThrow(/цикл 168, а у соседнего ребра 24/);
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [] } }, { to: 'DAY', prob: 0.5 }])).toThrow(/окон нет/);
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [[20, 30]] } }, { to: 'DAY', prob: 0.5 }])).toThrow(/окно \[20,30\]/);
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [[5, 5]] } }, { to: 'DAY', prob: 0.5 }])).toThrow(/окно \[5,5\]/);
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 0, windows: [[0, 1]] } }, { to: 'DAY', prob: 0.5 }])).toThrow(/цикл 0/);
    // [24, 0] used to pass validation and never opened — a silently dead edge
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [[24, 0]] } }, { to: 'DAY', prob: 0.5 }])).toThrow(/окно \[24,0\]/);
    // while [20, 24] and [0, 6] are legitimate edges of the cycle
    expect(run([{ to: 'NIGHT', prob: 0.5, when: { period: 24, windows: [[20, 24], [0, 6]] } }, { to: 'DAY', prob: 0.5 }])).not.toThrow();
  });
});
