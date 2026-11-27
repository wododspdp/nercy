/**
 * Б-868 / Б-800 — движок ВИС на расписании с дробными границами после первого цикла (sales-team case, `net-wait`:
 * сутки — единица времени, период 7, смена с 0,4167 сут = 10:00).
 *
 * Корень: 7,4167 mod 7 = 0,41669999…96 < 0,4167 — в момент пересменки фаза ложилась под границу ступени, ступень бралась
 * прежняя (человек «не вышел»), а следующая пересменка выходила ТЕМ ЖЕ моментом: событие смены планировало само себя
 * в один миг бесконечно. Здесь — минимальное расписание, а не модель кейса.
 *
 * Сторож: движок никогда не крутит события в одном моменте без конца — громкий отказ с причиной.
 */
import { describe, it, expect } from 'vitest';
import { simulate, nextChange, serversAt, SAME_TIME_EVENT_LIMIT, type NetworkCfg, type StaffingSchedule } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
/** период 7 сут, каждый день с 0,4167 по 0,7917 — на месте */
const week: StaffingSchedule = {
  period: 7,
  steps: Array.from({ length: 7 }, (_, d) => [{ until: d + 0.4167, servers: 0 }, { until: d + 0.7917, servers: 1 }]).flat().concat([{ until: 7, servers: 0 }]),
};

describe('Б-868: пересменка на втором цикле при дробных границах', () => {
  it('следующая пересменка строго позже момента и ступень в момент пересменки — новая', () => {
    const t = 7 + 0.4167;
    expect(t % 7).toBeLessThan(0.4167); // то самое округление (предусловие репро)
    expect(nextChange(week, t)).toBeGreaterThan(t);
    expect(nextChange(week, t)).toBeCloseTo(7.7917, 9);
    expect(serversAt(week, t)).toBe(1); // смена началась, а не «ещё нет»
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
    expect(r8.departures).toBeGreaterThan(r7.departures + 3); // в смене 7,4167–7,79 обслуживал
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
