/**
 * The engine HUNG on a schedule with fractional boundaries after the first cycle (the sales-team case, `net-wait`:
 * a day is the time unit, period 7, a shift from 0.4167 day = 10:00).
 *
 * Root cause: 7.4167 mod 7 = 0.41669999…96 < 0.4167 — at the moment of the shift change the phase fell just below the
 * step boundary, the previous step was picked (the person "did not come in"), and the next shift change came out as THE
 * SAME moment: the shift event rescheduled itself at one instant endlessly. Here — a minimal schedule, not the case model.
 *
 * Watchdog: the engine never spins events at a single moment without end — it fails loudly with the reason.
 */
import { describe, it, expect } from 'vitest';
import { simulate, nextChange, serversAt, SAME_TIME_EVENT_LIMIT, type NetworkCfg, type StaffingSchedule } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
/** period 7 days, on site every day from 0.4167 to 0.7917 */
const week: StaffingSchedule = {
  period: 7,
  steps: Array.from({ length: 7 }, (_, d) => [{ until: d + 0.4167, servers: 0 }, { until: d + 0.7917, servers: 1 }]).flat().concat([{ until: 7, servers: 0 }]),
};

describe('Б-868: пересменка на втором цикле при дробных границах', () => {
  it('следующая пересменка строго позже момента и ступень в момент пересменки — новая', () => {
    const t = 7 + 0.4167;
    expect(t % 7).toBeLessThan(0.4167); // that very rounding (a precondition of the reproduction)
    expect(nextChange(week, t)).toBeGreaterThan(t);
    expect(nextChange(week, t)).toBeCloseTo(7.7917, 9);
    expect(serversAt(week, t)).toBe(1); // the shift has started, not "not yet"
    expect(serversAt(week, 7 + 0.4)).toBe(0);
  });

  it('человек пула со сменой — прогон за 8 сут заканчивается и он работает на втором цикле', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(0.05), route: 'Q' },
        { id: 'Q', kind: 'station', servers: 1, staffedBy: 'pool', service: EXP(0.01), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      resources: [{ id: 'p', skills: { Q: 1 }, staffing: week }],
    } as NetworkCfg;
    const r7 = simulate(net, { seed: 1, warmup: 0, horizon: 7.3 });
    const r8 = simulate(net, { seed: 1, warmup: 0, horizon: 7.79 });
    expect(r8.departures).toBeGreaterThan(r7.departures + 3); // served during the shift 7.4167–7.79
  });

  it('станция со сменой — то же', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(0.05), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffing: week, service: EXP(0.01), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(net, { seed: 2, warmup: 0, horizon: 15 });
    expect(r.departures).toBeGreaterThan(0);
  });
});

describe('Б-868: граница цикла и страховка «строго позже»', () => {
  it('остаток чуть ниже конца периода — это начало следующего цикла (первая ступень)', () => {
    const t = 21 - 4e-15; // 20,999999999999996: t mod 7 ≈ 6,999999999999996
    expect(t % 7).toBeGreaterThan(6.9);
    const lastAtEnd: StaffingSchedule = { period: 7, steps: [{ until: 3, servers: 1 }, { until: 7, servers: 0 }] };
    const lastBefore: StaffingSchedule = { period: 7, steps: [{ until: 3, servers: 1 }, { until: 6, servers: 2 }] };
    expect(serversAt(lastAtEnd, t)).toBe(1);
    expect(serversAt(lastBefore, t)).toBe(1);
    expect(nextChange(lastAtEnd, t)).toBeCloseTo(24, 9);
    expect(nextChange(lastBefore, t)).toBeCloseTo(24, 9);
  });
  it('следующая пересменка строго позже t — и на далёких циклах, где шаг float больше допуска прижатия', () => {
    for (const k of [1, 3, 10, 1e3, 1e5, 1e7, 1e8, 1e9, 1e11, 1e12, 1e13]) {
      for (const st of week.steps) {
        const t = k * 7 + st.until;
        const n = nextChange(week, t);
        expect(n, `k=${k} until=${st.until}`).toBeGreaterThan(t);
        expect(nextChange(week, n), `k=${k} until=${st.until} (второй шаг)`).toBeGreaterThan(n);
      }
    }
  });
});

describe('Б-868: сторож продвижения времени', () => {
  it('миллион с лишним событий в РАЗНЫЕ моменты — законный прогон, сторож молчит', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(net, { seed: 3, warmup: 0, horizon: 600_000 });
    expect(r.arrivals + r.departures).toBeGreaterThan(SAME_TIME_EVENT_LIMIT);
  }, 120_000);
  it('пары событий в один момент (приход и конец работы совпадают) больше миллиона за прогон, но не подряд — сторож молчит', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1 }, out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 1_100_000 });
    expect(r.departures).toBeGreaterThan(SAME_TIME_EVENT_LIMIT);
  }, 120_000);
  it('предел — миллион событий подряд в один момент', () => {
    expect(SAME_TIME_EVENT_LIMIT).toBe(1_000_000);
  });
  it('мгновенная петля из дорог нулевого времени (раньше — вечный цикл) — отказ с причиной', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'A' },
        { id: 'A', kind: 'transit', time: { kind: 'deterministic', mean: 0 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'transit', time: { kind: 'deterministic', mean: 0 }, out: [{ to: 'A', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    } as NetworkCfg;
    let msg = '';
    try { simulate(net, { seed: 1, warmup: 0, horizon: 10 }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/simulate: время модели не движется — 1000000 событий подряд в момент [0-9.]+ \(дальше в тот же миг: (transit_done@[AB], ){0,8}transit_done@[AB]\)/);
  }, 60_000);
});
