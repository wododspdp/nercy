/**
 * Regression tests for confirmed interactions between features written independently of each other
 * (pace, calendar/finishing the queue, restart on preemption, shared assets).
 * Every test fails on the code before the corresponding fix.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const DET = (mean: number) => ({ kind: 'deterministic' as const, mean });

describe('ревью П2: взаимодействия фич ядра', () => {
  it('темп шага (П2.2) работает и на шаге из пула: темп 3 при ровном времени = время × 3 бит-в-бит', () => {
    const mk = (mean: number, pace?: number): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(2), route: 'S' },
        {
          id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: DET(mean),
          ...(pace !== undefined ? { servicePace: { period: 24, steps: [{ until: 24, factor: pace }] } } : {}),
          out: [{ to: 'OUT', prob: 1 }],
        },
        { id: 'OUT', kind: 'sink' },
      ],
      resources: [{ id: 'p1', skills: { S: 1 } }],
    } as NetworkCfg);
    const run = { seed: 5, warmup: 50, horizon: 5000 };
    const paced = simulate(mk(0.5, 3), run);
    expect(paced).toEqual(simulate(mk(1.5), run));
    expect(paced.stations[0]!.rho).toBeGreaterThan(simulate(mk(0.5), run).stations[0]!.rho * 2.5);
  });

  it('«доработать очередь» (П2.3) с не ограничивающим кабинетом (П2.5) = без кабинета бит-в-бит', () => {
    const mk = (needs: boolean): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.5), route: 'S' },
        {
          id: 'S', kind: 'station', servers: 2, service: EXP(1), finishQueue: true,
          staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 16, servers: 2 }] },
          ...(needs ? { needs: ['room'] } : {}),
          out: [{ to: 'OUT', prob: 1 }],
        },
        { id: 'OUT', kind: 'sink' },
      ],
      ...(needs ? { assets: [{ id: 'room', capacity: 2 }] } : {}),
    } as NetworkCfg);
    const run = { seed: 3, warmup: 0, horizon: 24 * 30, telemetry: { bucket: 24, eventLog: true } };
    const { assets: _a, ...withRoom } = simulate(mk(true), run);
    expect(isDeepStrictEqual(withRoom as RunResult, simulate(mk(false), run))).toBe(true);
  });

  it('«доработать очередь» + узкий кабинет: свободный, но без кабинета сверхурочный уходит (freeOwn, не freeServers)', () => {
    // 2 people, a room for one: after the queue is cleared the second (without a room) must not "sit" until morning.
    // Measured with the fix: serversMean 1.3997; before the fix (by freeServers) — 1.4448. The threshold is in between.
    const net = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.2), route: 'S' },
        {
          id: 'S', kind: 'station', servers: 2, service: EXP(0.6), finishQueue: true, needs: ['room'],
          staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 16, servers: 2 }] }, out: [{ to: 'OUT', prob: 1 }],
        },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    const st = simulate(net, { seed: 3, warmup: 0, horizon: 24 * 30 }).stations[0] as unknown as { serversMean: number };
    expect(st.serversMean).toBeLessThan(1.42);
  });

  it('обед ресурса (breaks.servers) больше ёмкости — громкая ошибка, а не «занято 4 из 1»', () => {
    const net = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'S' },
        { id: 'S', kind: 'station', servers: 4, service: EXP(0.5), needs: ['room'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'room', capacity: 1, schedule: { period: 24, steps: [{ until: 24, servers: 1 }], breaks: [{ from: 10, to: 14, servers: 4 }] } }],
    } as NetworkCfg;
    expect(() => simulate(net, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/больше ёмкости/);
  });

  it('Б-2.3/5 (решение владельца 22.11.2026): обед соблюдается и при «доработать очередь» — стартов в обед нет', () => {
    // shift 8–20, lunch 12–13 (0 people), λ = 1.8 with two at 1 h each — there is always a queue by lunch
    const net = (finishQueue: boolean): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.8), route: 'S' },
        {
          id: 'S', kind: 'station', servers: 2, service: EXP(1), finishQueue,
          staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 2 }, { until: 24, servers: 0 }], breaks: [{ from: 12, to: 13 }] },
          out: [{ to: 'OUT', prob: 1 }],
        },
        { id: 'OUT', kind: 'sink' },
      ],
    } as NetworkCfg);
    const run = { seed: 4, warmup: 0, horizon: 24 * 20, telemetry: { bucket: 24, eventLog: true } };
    const lunchStarts = (r: RunResult) => r.eventLog!.filter((e) => e.node === 'S' && (e.start % 24) >= 12 && (e.start % 24) < 13).length;
    const r = simulate(net(true), run);
    expect(lunchStarts(r)).toBe(0);
    expect(lunchStarts(simulate(net(false), run))).toBe(0);
    // while the end of the shift is still extended by "finish the queue": there are starts after 20:00
    expect(r.eventLog!.filter((e) => e.node === 'S' && (e.start % 24) >= 20).length).toBeGreaterThan(0);
  });

  it('потеря времени на перезапуске (П2.4) не бывает < 0 на краю прогрева', () => {
    const net = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'S',
          classes: [
            { id: 'hi', share: 0.5, priority: 1, service: EXP(0.3) },
            { id: 'lo', share: 0.5, priority: 2, service: EXP(1) },
          ],
        },
        { id: 'S', kind: 'station', servers: 1, service: EXP(1), preemption: 'repeat', preemptionSetup: 3, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg;
    let min = 0;
    for (let s = 1; s <= 200; s++) min = Math.min(min, simulate(net, { seed: s, warmup: 30, horizon: 31 }).stations[0]!.preemptLost!);
    expect(min).toBeGreaterThanOrEqual(0);
  });
});
