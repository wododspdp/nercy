/**
 * Core: calendar, breaks within a shift, "finish the queue". The judges are known answers:
 *  - a break as a single entry = the same hand-written steps, the whole result bit-for-bit (toEqual);
 *  - a holiday: during closed hours not a single arrival and not a single start of work; arrivals outside the
 *    holiday are the same points as without a calendar (same RNG); capacity over the window = headcount × (window − closed);
 *  - "finish the queue": after the shift ends the queue goes down to 0 and the tail's wait is bounded; once the
 *    queue is cleared, people leave (a night arrival waits for the morning).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type StaffingSchedule } from './index.js';
import { expandBreaks, capacityIntegral, calendarClosed, serversAt } from './staffing.js';

const exp = (mean: number) => ({ kind: 'exponential' as const, mean });

const one = (staffing: StaffingSchedule | undefined, extra: Record<string, unknown> = {}, servers = 3): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: exp(1 / 2), route: 'S' },
    { id: 'S', kind: 'station', servers, service: exp(1), ...(staffing ? { staffing } : {}), ...extra, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
} as NetworkCfg);

const RUN = { seed: 7, warmup: 0, horizon: 24 * 40 };

describe('П2.3 перерывы: одна запись = ручные ступени бит-в-бит', () => {
  it('обед 13–14 (все уходят) = ступени 8/13/14/20', () => {
    const a = simulate(one({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 3 }], breaks: [{ from: 13, to: 14 }] }), RUN);
    const b = simulate(one({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 13, servers: 3 }, { until: 14, servers: 0 }, { until: 20, servers: 3 }] }), RUN);
    expect(a.departures).toBeGreaterThan(1000);
    expect(a).toEqual(b);
  });

  it('обед по очереди (1 остаётся) через стык ступеней = одна ступень перерыва', () => {
    const s: StaffingSchedule = {
      period: 24,
      steps: [{ until: 8, servers: 0 }, { until: 13, servers: 3 }, { until: 20, servers: 2 }],
      breaks: [{ from: 12.5, to: 13.5, servers: 1 }, { from: 16, to: 16.5 }],
    };
    const manual: StaffingSchedule = {
      period: 24,
      steps: [
        { until: 8, servers: 0 }, { until: 12.5, servers: 3 }, { until: 13.5, servers: 1 },
        { until: 16, servers: 2 }, { until: 16.5, servers: 0 }, { until: 20, servers: 2 },
      ],
    };
    expect(expandBreaks(s).steps).toEqual(manual.steps);
    expect(capacityIntegral(s, 0, 24 * 3)).toBe(capacityIntegral(manual, 0, 24 * 3));
    expect(simulate(one(s), RUN)).toEqual(simulate(one(manual), RUN));
  });

  it('перерыв человека пула = ручные ступени бит-в-бит', () => {
    const pool = (st: StaffingSchedule): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: exp(1), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: exp(1), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [
        { id: 'a', skills: { S: 1 }, staffing: st },
        { id: 'b', skills: { S: 1 } },
      ],
    } as NetworkCfg);
    const a = simulate(pool({ period: 24, steps: [{ until: 20, servers: 1 }], breaks: [{ from: 12, to: 13 }] }), RUN);
    const b = simulate(pool({ period: 24, steps: [{ until: 12, servers: 1 }, { until: 13, servers: 0 }, { until: 20, servers: 1 }] }), RUN);
    expect(a).toEqual(b);
  });

  it('правка перерывов того же объекта расписания видна сразу (кэш развёртки не врёт)', () => {
    const s: StaffingSchedule = { period: 24, steps: [{ until: 20, servers: 3 }], breaks: [{ from: 13, to: 14 }] };
    expect(serversAt(s, 13.5)).toBe(0);
    s.breaks = [{ from: 15, to: 16 }];
    expect(serversAt(s, 13.5)).toBe(3);
    expect(serversAt(s, 15.5)).toBe(0);
    s.steps = [{ until: 20, servers: 2 }];
    expect(serversAt(s, 13.5)).toBe(2);
  });

  it('у человека пула на перерыве только 0 или 1', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: exp(1), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: exp(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'a', skills: { S: 1 }, staffing: { period: 24, steps: [{ until: 20, servers: 1 }], breaks: [{ from: 12, to: 13, servers: 2 }] } }],
    } as NetworkCfg;
    expect(() => simulate(net, RUN)).toThrow(/только 0/);
  });

  it('кривой перерыв — громкий отказ', () => {
    const bad = (breaks: StaffingSchedule['breaks']) => () => simulate(one({ period: 24, steps: [{ until: 20, servers: 3 }], breaks }), RUN);
    expect(bad([{ from: 14, to: 13 }])).toThrow(/from < to/);
    expect(bad([{ from: 12, to: 14 }, { from: 13, to: 15 }])).toThrow(/не пересекаться/);
    expect(bad([{ from: 19, to: 21 }])).toThrow(/позже последней ступени/);
    expect(bad([{ from: 12, to: 13, servers: 1.5 }])).toThrow(/целое/);
  });
});

describe('П2.3 календарь: праздник — приходов 0 и людей 0', () => {
  const HOL: [number, number] = [24 * 3, 24 * 4]; // the fourth day (day 3 from the start)
  const inHol = (t: number) => t >= HOL[0] && t < HOL[1];
  const LOG = { ...RUN, telemetry: { bucket: 24, eventLog: true } };

  for (const [name, staffing] of [
    ['станция без смен (штат 3)', undefined],
    ['станция со сменами', { period: 24, steps: [{ until: 8, servers: 1 }, { until: 20, servers: 3 }, { until: 24, servers: 1 }] }],
  ] as const) {
    it(`${name}: в праздник ни прихода, ни начала работы; остальные приходы — те же точки`, () => {
      const base = simulate(one(staffing as StaffingSchedule | undefined), LOG);
      const cal = simulate({ ...one(staffing as StaffingSchedule | undefined), calendar: { closedDays: [3] } }, LOG);
      const logC = cal.eventLog!;
      expect(logC.filter((e) => inHol(e.arrival))).toEqual([]);
      expect(logC.filter((e) => inHol(e.start))).toEqual([]);
      // arrivals outside the holiday are exactly the same moments as without a calendar
      // (the log is written on completion — compare sorted moments, without the tail near the horizon)
      const early = (log: typeof logC) => log.map((e) => e.arrival).filter((t) => !inHol(t) && t < 24 * 20).sort((x, y) => x - y);
      expect(early(logC)).toEqual(early(base.eventLog!));
      expect(early(logC).length).toBeGreaterThan(500);
      // after the holiday work goes on: the closure ends, people come back
      expect(logC.filter((e) => e.start >= HOL[1] && e.start < HOL[1] + 24).length).toBeGreaterThan(20);
    });
  }

  it('мощность за окно = штат × (окно − праздник): люди 0 ровно в эти часы', () => {
    const r = simulate({ ...one(undefined), calendar: { closed: [HOL] } }, RUN);
    const st = r.stations.find((s) => s.id === 'S')!;
    expect(st.serversMean! * RUN.horizon).toBeCloseTo(3 * (RUN.horizon - 24), 6);
  });

  it('человек пула в праздник не работает', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: exp(1), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: exp(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'a', skills: { S: 1 } }],
      calendar: { closedDays: [3] },
    } as NetworkCfg;
    const log = simulate(net, LOG).eventLog!;
    expect(log.filter((e) => inHol(e.start))).toEqual([]);
    expect(log.filter((e) => inHol(e.arrival))).toEqual([]);
    expect(log.filter((e) => e.start >= HOL[1] && e.start < HOL[1] + 24).length).toBeGreaterThan(10);
  });

  it('закрытые дни и интервалы сливаются; кривой календарь — громкий отказ', () => {
    expect(calendarClosed({ closedDays: [2, 1], closed: [[10, 30], [47, 50]] })).toEqual([[10, 72]]);
    expect(calendarClosed({ closedDays: [0], day: 168 })).toEqual([[0, 168]]);
    expect(() => calendarClosed({})).toThrow(/ни одного/);
    expect(() => calendarClosed({ closedDays: [-1] })).toThrow(/целое ≥ 0/);
    expect(() => calendarClosed({ closed: [[5, 5]] })).toThrow(/from < to/);
    expect(() => calendarClosed({ closedDays: [1], day: 0 })).toThrow(/длина суток/);
  });
});

describe('П2.3 / Б-29: доработать очередь после конца смены', () => {
  // a clinic: appointments 8–21, towards the evening the flow exceeds capacity; rare arrivals at night
  const clinic = (finish: boolean): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source', route: 'S',
        interarrival: { kind: 'nspp', profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 8, rate: 0.05 }, { until: 17, rate: 2.5 }, { until: 21, rate: 4 }, { until: 24, rate: 0.05 }] } },
      },
      {
        id: 'S', kind: 'station', servers: 3, service: exp(1),
        staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 21, servers: 3 }] },
        ...(finish ? { finishQueue: true } : {}),
        out: [{ to: 'SINK', prob: 1 }],
      },
      { id: 'SINK', kind: 'sink' },
    ],
  } as NetworkCfg);
  const LOG = { seed: 11, warmup: 0, horizon: 24 * 30, telemetry: { bucket: 24, eventLog: true } };
  const day = (t: number) => t - Math.floor(t / 24) * 24;

  it('без поля пришедший к концу смены ждёт утра; с полем хвост ограничен и очередь доходит до 0', () => {
    const off = simulate(clinic(false), LOG).eventLog!;
    const on = simulate(clinic(true), LOG).eventLog!;
    const dayVisits = (log: typeof on) => log.filter((e) => day(e.arrival) >= 8 && day(e.arrival) < 21);
    const maxWait = (log: typeof on) => Math.max(...dayVisits(log).map((e) => e.start - e.arrival));
    expect(maxWait(off)).toBeGreaterThan(10); // waited until the morning
    expect(maxWait(on)).toBeLessThan(8); // finished in the evening (the tail is hours, not a night)
    // the day's queue is cleared the night of the same day — no daytime item is left for the next morning
    const toMorning = (log: typeof on) => dayVisits(log).filter((e) => e.start - Math.floor(e.arrival / 24) * 24 >= 24 + 8).length;
    expect(toMorning(on)).toBe(0);
    expect(toMorning(off)).toBeGreaterThan(30);
  });

  it('разобрав очередь, люди уходят: ночной приход ждёт утра (не 24/7)', () => {
    const on = simulate(clinic(true), LOG).eventLog!;
    // an arrival deep in the night (after 23 — by then the evening queue is long cleared)
    const night = on.filter((e) => day(e.arrival) >= 23 || day(e.arrival) < 7);
    expect(night.length).toBeGreaterThan(10);
    expect(night.every((e) => day(e.start) >= 8 && day(e.start) < 21)).toBe(true);
  });

  it('очередь к концу смены пуста — поле ничего не меняет, весь результат бит-в-бит (никто не остаётся «на всякий случай»)', () => {
    const quiet = (finish: boolean): NetworkCfg => {
      const n = clinic(finish);
      const src = n.nodes[0] as { interarrival: unknown };
      // appointments until 18, by 21 the queue is long cleared; a rare night arrival waits for the morning
      src.interarrival = { kind: 'nspp', profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 8, rate: 0.1 }, { until: 18, rate: 1.5 }, { until: 24, rate: 0.1 }] } };
      return n;
    };
    const a = simulate(quiet(false), LOG);
    const b = simulate(quiet(true), LOG);
    expect(a.eventLog!.filter((e) => day(e.arrival) >= 21 || day(e.arrival) < 8).length).toBeGreaterThan(20);
    expect(b).toEqual(a);
  });

  it('мощность растёт ровно на сверхурочные (они в знаменателе загрузки)', () => {
    const a = simulate(clinic(false), { seed: 11, warmup: 0, horizon: 24 * 30 }).stations[0]!;
    const b = simulate(clinic(true), { seed: 11, warmup: 0, horizon: 24 * 30 }).stations[0]!;
    expect(a.serversMean!).toBeCloseTo((3 * 13) / 24, 6);
    expect(b.serversMean!).toBeGreaterThan(a.serversMean! + 0.05);
  });

  it('недопустимые сочетания — громкий отказ', () => {
    expect(() => simulate(one(undefined, { finishQueue: true }), RUN)).toThrow(/без смен/);
    expect(() => simulate(one(undefined, { finishQueue: 'yes' }), RUN)).toThrow(/да\/нет/);
    const pooled: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: exp(1), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', finishQueue: true, service: exp(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'a', skills: { S: 1 }, staffing: { period: 24, steps: [{ until: 20, servers: 1 }] } }],
    } as NetworkCfg;
    expect(() => simulate(pooled, RUN)).toThrow(/из пула/);
    const shift = { period: 24, steps: [{ until: 20, servers: 3 }] };
    expect(() => simulate({ ...one(shift, { finishQueue: true }), rules: [{ id: 'R', when: { kind: 'queue', station: 'S', above: 5 }, then: { kind: 'staff', station: 'S', add: 1 } }] } as NetworkCfg, RUN)).toThrow(/«\+люди»/);
    expect(() => simulate(one(shift, { finishQueue: true }), RUN)).not.toThrow();
    // with a calendar a station without shifts gets an end of work — the field is meaningful
    expect(() => simulate({ ...one(undefined, { finishQueue: true }), calendar: { closedDays: [2] } }, RUN)).not.toThrow();
  });
});
