/**
 * A PERSON'S AVAILABILITY IS MORE THAN "PRESENT / ABSENT".
 *  - `presence`: on every shift step the person shows up with probability p. The judge is the share
 *    of time "on site" (`availableShare`), which with hourly steps is ≈ p (9600 draws, σ≈0.005).
 *  - `onCall`: off shift the person takes work after a response delay. Judges: the response is
 *    exactly its value per call (deterministic), there are fewer calls than items (back-to-back
 *    work needs no response), and a call SHORTENS the night wait versus "simply off shift".
 *  - without the fields — the previous numbers to the bit (the full core test suite guards that;
 *    here is an explicit scene "presence: 1" ≡ "no field").
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type StaffingSchedule, type RunResult } from './sim.js';

const RUN = { seed: 20261106, warmup: 240, horizon: 24 * 400 };

function pooled(staffing?: StaffingSchedule, extra: Record<string, unknown> = {}, mean = 2): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'R1', skills: { S: 1 }, ...(staffing ? { staffing } : {}), ...extra }],
  };
}
const res = (r: RunResult) => r.resources!.find((x) => x.id === 'R1')!;

describe('У6: вероятность «на месте»', () => {
  it('часовые ступени с presence 0.7 — человек на месте ≈ 70% времени', () => {
    const r = simulate(pooled({ period: 1, steps: [{ until: 1, servers: 1, presence: 0.7 }] }), RUN);
    expect(Math.abs(res(r).availableShare! - 0.7)).toBeLessThan(0.02);
  });

  it('presence 1 — те же числа, что без поля (бит-в-бит)', () => {
    const base = simulate(pooled({ period: 24, steps: [{ until: 16, servers: 1 }, { until: 24, servers: 0 }] }), RUN);
    const one = simulate(pooled({ period: 24, steps: [{ until: 16, servers: 1, presence: 1 }, { until: 24, servers: 0 }] }), RUN);
    expect(one.leadTimes).toEqual(base.leadTimes);
    expect(res(one)).toEqual(res(base));
  });

  it('отсутствие видно в ожидании: presence 0.5 — ожидание больше, чем у всегда выходящего', () => {
    const full = simulate(pooled({ period: 24, steps: [{ until: 24, servers: 1 }] }), RUN);
    const half = simulate(pooled({ period: 24, steps: [{ until: 24, servers: 1, presence: 0.5 }] }), RUN);
    expect(half.stations[0]!.Wq).toBeGreaterThan(full.stations[0]!.Wq * 3);
  });
});

describe('У6: дежурство «по звонку»', () => {
  const NIGHT_OFF: StaffingSchedule = { period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }] };
  const NIGHT_CALL: StaffingSchedule = { period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } }] };

  it('отклик — ровно 0.5 ч на вызов; вызовы есть; поле только у дежурящего', () => {
    const m = res(simulate(pooled(NIGHT_CALL), RUN));
    expect(m.calls!).toBeGreaterThan(500);
    expect(m.callTime!).toBeCloseTo(m.calls! * 0.5, 9);
    expect(res(simulate(pooled(NIGHT_OFF), RUN)).calls).toBeUndefined();
  });

  it('работа подряд — без нового отклика: вызовов меньше, чем обслуженных вне смены', () => {
    // round-the-clock on-call duty, dense flow: some items find the person already working
    const m = res(simulate(pooled({ period: 24, steps: [{ until: 24, servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } }] }, {}, 1), RUN));
    expect(m.calls!).toBeLessThan(m.served * 0.8);
    expect(m.calls!).toBeGreaterThan(m.served * 0.2);
  });

  it('вызов сокращает ночное ожидание против «просто нет в смене»', () => {
    const off = simulate(pooled(NIGHT_OFF), RUN);
    const call = simulate(pooled(NIGHT_CALL), RUN);
    expect(call.stations[0]!.Wq).toBeLessThan(off.stations[0]!.Wq / 3);
  });
});

describe('У6: замки на путь', () => {
  it('розыгрыш на СТАРТЕ: одна бесконечная ступень с presence 0.5 — по сидам выходит ≈ половина', () => {
    let present = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const r = simulate(pooled({ steps: [{ until: 1e9, servers: 1, presence: 0.5 }] }), { seed, warmup: 0, horizon: 50 });
      if (res(r).availableShare! > 0.5) present++;
    }
    expect(present).toBeGreaterThan(160);
    expect(present).toBeLessThan(240);
  });

  it('отклик входит в работу: время в системе растёт на величину отклика', () => {
    const allDay = (d: number): StaffingSchedule => ({ period: 24, steps: [{ until: 24, servers: 0, onCall: { kind: 'deterministic', mean: d } }] });
    const mean = (r: RunResult) => r.leadTimes.reduce((a, b) => a + b, 0) / r.leadTimes.length;
    const d0 = simulate(pooled(allDay(0), {}, 10), RUN);
    const d2 = simulate(pooled(allDay(2), {}, 10), RUN);
    expect(mean(d2) - mean(d0)).toBeGreaterThan(1.8);
  });
});

describe('У6: проверки — отказ до прогона', () => {
  it('presence вне (0; 1]', () => {
    expect(() => simulate(pooled({ period: 24, steps: [{ until: 24, servers: 1, presence: 0 }] }), RUN)).toThrow(/вероятность «на месте» 0/);
    expect(() => simulate(pooled({ period: 24, steps: [{ until: 24, servers: 1, presence: 1.2 }] }), RUN)).toThrow(/вероятность «на месте» 1.2/);
  });
  it('«по звонку» при смене — отказ', () => {
    expect(() => simulate(pooled({ period: 24, steps: [{ until: 24, servers: 1, onCall: { kind: 'deterministic', mean: 1 } }] }), RUN)).toThrow(/только вне смены/);
  });
  it('у станции (не человека) — отказ', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }], staffing: { period: 24, steps: [{ until: 24, servers: 1, presence: 0.5 }] } },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, RUN)).toThrow(/задаются человеку из пула/);
  });
  it('«по звонку» с несколькими делами в руках — отказ', () => {
    expect(() => simulate(pooled(NIGHT_CALL_FOR_MULTI, { concurrency: 2 }), RUN)).toThrow(/несколькими делами/);
  });
  it('только дежурство, без смен — допустимо (не «никогда нет приборов»)', () => {
    expect(() => simulate(pooled({ period: 24, steps: [{ until: 24, servers: 0, onCall: { kind: 'exponential', mean: 0.3 } }] }), RUN)).not.toThrow();
  });
});

const NIGHT_CALL_FOR_MULTI: StaffingSchedule = { period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } }] };

describe('У6: находки ревью', () => {
  const onCallOnly: StaffingSchedule = { period: 24, steps: [{ until: 24, servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } }] };
  const withNeighbour = (multi: boolean): NetworkCfg => {
    const n = pooled(onCallOnly, {}, 1);
    if (multi) {
      n.nodes.push({ id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 50 }, route: 'T' });
      n.nodes.push({ id: 'T', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] });
      n.resources!.push({ id: 'R2', skills: { T: 1 }, concurrency: 2 });
    }
    return n;
  };

  it('HIGH: многозадачность соседа по пулу не ломает «подряд без отклика» у дежурного', () => {
    const solo = res(simulate(withNeighbour(false), RUN));
    const mixed = res(simulate(withNeighbour(true), RUN));
    // the share of calls among taken items is the same physics, the neighbour does not change it
    expect(mixed.calls! / mixed.served).toBeLessThan(0.8);
    expect(Math.abs(mixed.calls! / mixed.served - solo.calls! / solo.served)).toBeLessThan(0.05);
  });

  it('MED: дежурство — не смена: «на месте» = смена + работа по вызову, а не всё дежурство', () => {
    const night: StaffingSchedule = { period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } }] };
    const m = res(simulate(pooled(night, {}, 10), RUN));
    // shift 8/24 = 0.333 plus rare night work (λ=0.1, ~1 h per call) — far from 1
    expect(m.availableShare!).toBeGreaterThan(0.36);
    expect(m.availableShare!).toBeLessThan(0.5);
    expect(m.utilization).toBeLessThanOrEqual(1);
  });
});

describe('связность присутствия (presenceBlock)', () => {
  const hourly: StaffingSchedule = { period: 1, steps: [{ until: 1, servers: 1, presence: 0.5 }] };
  it('блок 24 ч: в одних сутках человек либо весь день на месте, либо весь день нет', () => {
    const shares: number[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const r = simulate(pooled(hourly, { presenceBlock: 24 }), { seed, warmup: 0, horizon: 24 });
      shares.push(res(r).availableShare!);
    }
    expect(shares.every((s) => s === 0 || s === 1)).toBe(true);
    const on = shares.filter((s) => s === 1).length;
    expect(on).toBeGreaterThan(15);
    expect(on).toBeLessThan(45);
  });

  it('средняя доля «на месте» та же, а ожидание — заметно больше, чем у «мигающего» по часу', () => {
    const blink = simulate(pooled(hourly), RUN);
    const daily = simulate(pooled(hourly, { presenceBlock: 24 }), RUN);
    expect(Math.abs(res(daily).availableShare! - 0.5)).toBeLessThan(0.06);
    expect(daily.stations[0]!.Wq).toBeGreaterThan(blink.stations[0]!.Wq * 3);
  });

  it('без поля — те же числа до бита; поле без вероятности «на месте» и длина ≤ 0 — отказ', () => {
    const a = simulate(pooled(hourly), RUN);
    const b = simulate(pooled(hourly), RUN);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(() => simulate(pooled({ period: 24, steps: [{ until: 24, servers: 1 }] }, { presenceBlock: 24 }), RUN)).toThrow(/вероятности «на месте» в расписании нет/);
    expect(() => simulate(pooled(hourly, { presenceBlock: 0 }), RUN)).toThrow(/длина блока > 0/);
  });
});

describe('связность: ступень через границу блока (ревью)', () => {
  it('ступень на всю неделю с presence 0.5 и блоком 24 — решение каждые сутки, а не раз в неделю', () => {
    // one step for the whole week: without events at block boundaries the weekly "on site" share would be 0 or 1
    const weekLong: StaffingSchedule = { period: 168, steps: [{ until: 168, servers: 1, presence: 0.5 }] };
    const shares: number[] = [];
    for (let seed = 1; seed <= 40; seed++) {
      shares.push(res(simulate(pooled(weekLong, { presenceBlock: 24 }), { seed, warmup: 0, horizon: 168 })).availableShare!);
    }
    // per day: 7 independent decisions → the share is a multiple of 1/7 and almost always strictly between 0 and 1
    expect(shares.filter((x) => x > 0 && x < 1).length).toBeGreaterThan(30);
  });
});

