/**
 * Regression tests for shifts.
 *
 * Two levels: schedule arithmetic (pure, verifiable on paper) and the physics in
 * the engine. The main physics test is the utilization DENOMINATOR: ∫c(t)dt,
 * computed by the simulator event by event, must match the analytic integral
 * over the steps. These are two DIFFERENT routes to one number.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type StaffingSchedule } from './sim.js';
import {
  validateStaffing, serversAt, nextChange, capacityIntegral, meanServers, StaffingError,
} from './staffing.js';
import { replicate, acrossReps } from './replicate.js';
import { psaSchedule } from '@ops/analytic';

/** "7 on staff = 3 on shift": a day = 24, daytime 8–18 three servers, evening 18–22 one, night zero. */
const DAY: StaffingSchedule = {
  period: 24,
  steps: [
    { until: 8, servers: 0 },
    { until: 18, servers: 3 },
    { until: 22, servers: 1 },
    { until: 24, servers: 0 },
  ],
};

describe('Ф50-Б2 арифметика расписания', () => {
  it('кто в смене: границы ступеней принадлежат СЛЕДУЮЩЕЙ ступени', () => {
    expect(serversAt(DAY, 0)).toBe(0);
    expect(serversAt(DAY, 7.99)).toBe(0);
    expect(serversAt(DAY, 8)).toBe(3);      // at exactly 8 the shift has already started
    expect(serversAt(DAY, 17.99)).toBe(3);
    expect(serversAt(DAY, 18)).toBe(1);
    expect(serversAt(DAY, 22)).toBe(0);
    expect(serversAt(DAY, 24 + 9)).toBe(3); // the next day — the same cycle
  });

  it('следующая пересменка', () => {
    expect(nextChange(DAY, 0)).toBe(8);
    expect(nextChange(DAY, 8)).toBe(18);
    expect(nextChange(DAY, 23)).toBe(24);
    expect(nextChange(DAY, 24)).toBe(32);
  });

  it('без периода расписание одноразовое: после последней ступени приборов НЕТ', () => {
    const once: StaffingSchedule = { steps: [{ until: 10, servers: 2 }] };
    expect(serversAt(once, 5)).toBe(2);
    expect(serversAt(once, 10)).toBe(0);   // silently extending the shift = night work
    expect(nextChange(once, 5)).toBe(10);
    expect(nextChange(once, 10)).toBe(Infinity);
  });

  it('∫c dt за сутки = 3·10 + 1·4 = 34, средняя мощность 34/24', () => {
    expect(capacityIntegral(DAY, 0, 24)).toBeCloseTo(34, 12);
    expect(meanServers(DAY, 0, 24)).toBeCloseTo(34 / 24, 12);
    // over three days — exactly three times as much, with no accumulated phase error
    expect(capacityIntegral(DAY, 0, 72)).toBeCloseTo(102, 12);
  });

  it('интеграл по КУСКУ внутри ступени и через границу', () => {
    expect(capacityIntegral(DAY, 9, 10)).toBeCloseTo(3, 12);
    expect(capacityIntegral(DAY, 17, 19)).toBeCloseTo(3 * 1 + 1 * 1, 12);
    expect(capacityIntegral(DAY, 20, 26)).toBeCloseTo(1 * 2 + 0 * 2 + 0 * 2, 12);
  });

  it('битое расписание отвергается ГРОМКО, а не считается', () => {
    expect(() => validateStaffing({ steps: [] })).toThrow(StaffingError);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: 1 }, { until: 5, servers: 2 }] })).toThrow(/строго рас/);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: 1.5 }] })).toThrow(/целое/);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: -1 }] })).toThrow(/целое/);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: 0 }] })).toThrow(/НИКОГДА/);
    expect(() => validateStaffing({ period: 4, steps: [{ until: 5, servers: 1 }] })).toThrow(/короче/);
  });
});

/* ───────────────────────── physics ───────────────────────── */

function net(staffing?: StaffingSchedule, servers = 3): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 2 }, route: 'S' },
      {
        id: 'S', kind: 'station', servers,
        service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        ...(staffing ? { staffing } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const RUN = { seed: 777, warmup: 0, horizon: 240 } as const; // 10 days

describe('Ф50-Б2 знаменатель загрузки: ∫c dt двумя независимыми маршрутами', () => {
  it('серверо-время из движка совпадает с аналитическим интегралом по ступеням', () => {
    const r = simulate(net(DAY), RUN);
    const s = r.stations[0]!;
    // the engine returns the mean; the analytics — an integral over the steps, computed differently
    expect(s.serversMean! * (RUN.horizon - RUN.warmup)).toBeCloseTo(capacityIntegral(DAY, 0, 240), 9);
    expect(s.serversMean!).toBeCloseTo(34 / 24, 9);
    expect(s.serversMax).toBe(3);
  });

  it('🔴 средняя мощность ПРЯЧЕТ провал: та же ρ, другая очередь', () => {
    // 34/24 = 1.4167 servers on average. Compare with a STATIONARY station of the
    // same mean capacity — but c must be an integer there, so bracket it with 1 and 2
    const withShifts = simulate(net(DAY), RUN).stations[0]!;
    const flat1 = simulate(net(undefined, 1), RUN).stations[0]!;
    const flat2 = simulate(net(undefined, 2), RUN).stations[0]!;
    // with shifts the queue builds up in OFF hours, and it is longer than at a flat
    // station with greater capacity
    expect(withShifts.Lq).toBeGreaterThan(flat2.Lq);
    expect(withShifts.rho).toBeGreaterThan(0);
    expect(flat1.Lq).toBeGreaterThan(0);
  });

  it('🔴 ЗАМЕР ПОПРАВИЛ ОЖИДАНИЕ: при сменах ρ > 1 законна — это ПЕРЕРАБОТКА', () => {
    /**
     * ρ ≤ 1 was expected, wrongly. An item taken at 17:59 with three servers
     * finishes at 18:05, when only one remains by schedule: the server-time
     * actually worked GOES BEYOND the planned one. The denominator is the plan
     * and the numerator is the fact, so a ratio above one means work beyond the
     * shift, and hiding it (for example, dividing by max(plan, fact)) would erase
     * a real operational fact from the screen.
     */
    const r = simulate(net(DAY), RUN);
    const rho = r.stations[0]!.rho;
    expect(rho).toBeGreaterThan(1);
    expect(rho).toBeLessThan(1.2); // but the overtime is moderate, not "severalfold"
  });

  it('положительный контроль: без сокращений смены ρ ≤ 1', () => {
    // a constant schedule = the same station as without one: overtime has nowhere to come from
    const flat: StaffingSchedule = { steps: [{ until: 1e9, servers: 3 }] };
    expect(simulate(net(flat), RUN).stations[0]!.rho).toBeLessThanOrEqual(1);
  });
});

describe('Ф50-Б2 сокращение смены не отнимает начатую работу', () => {
  it('заявка, взятая до пересменки, доигрывается — труд не исчезает в 18:00', () => {
    /**
     * A deterministic scene: service 5, the shift ends at 3.
     * The item enters at 1, starts service at once, and ends at 6, already "at night".
     * If work were taken away, the item would never leave.
     */
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 1 },
        {
          id: 'S', kind: 'station', servers: 1,
          service: { kind: 'deterministic', mean: 5 },
          out: [{ to: 'SINK', prob: 1 }],
          staffing: { steps: [{ until: 3, servers: 1 }] },
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 50 });
    expect(r.departures).toBe(1);
    expect(r.leadTimes[0]).toBeCloseTo(5, 9); // no waiting, the work was finished
  });

  it('после закрытия смены НОВЫЕ заявки не начинают обслуживание', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 5 },
        {
          id: 'S', kind: 'station', servers: 1,
          service: { kind: 'deterministic', mean: 0.5 },
          out: [{ to: 'SINK', prob: 1 }],
          staffing: { steps: [{ until: 2.5, servers: 1 }] }, // working only until 2.5
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 50 });
    // arrivals at 1,2,3,4,5 — only the first two get served in time
    expect(r.departures).toBe(2);
    expect(r.stations[0]!.Lq).toBeGreaterThan(0); // the rest stay in the queue forever
  });

  it('расширение смены немедленно разбирает очередь', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 3 },
        {
          id: 'S', kind: 'station', servers: 1,
          service: { kind: 'deterministic', mean: 0.5 },
          out: [{ to: 'SINK', prob: 1 }],
          // closed until 10, then open: all three wait and are served after 10
          staffing: { steps: [{ until: 10, servers: 0 }, { until: 100, servers: 3 }] },
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 50 });
    expect(r.departures).toBe(3);
    // all three waited for the opening: the first waited 9, the second 8, the third 7
    expect(r.stations[0]!.Wq).toBeCloseTo((9 + 8 + 7) / 3, 9);
  });
});

describe('Ф50-Б2 совместимость: сеть без расписания не меняется ни на бит', () => {
  it('полей serversMean/serversMax НЕТ вовсе', () => {
    const s = simulate(net(undefined, 3), RUN).stations[0]!;
    expect(s.serversMean).toBeUndefined();
    expect(s.serversMax).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(s, 'serversMean')).toBe(false);
  });

  it('поля появляются РОВНО при расписании', () => {
    const s = simulate(net(DAY), RUN).stations[0]!;
    expect(typeof s.serversMean).toBe('number');
    expect(typeof s.serversMax).toBe('number');
  });

  it('расписание не трогает ГСЧ: поток приходов тот же, что без него', () => {
    expect(simulate(net(DAY), RUN).arrivals).toBe(simulate(net(undefined, 3), RUN).arrivals);
  });
});

/* ─────────── PSA versus DES: the cost of the approximation is MEASURED, not declared ─────────── */

describe('Ф50-Б2 PSA ↔ DES', () => {
  /** Two LONG shifts without overload — the regime where the approximation must work. */
  const LONG: StaffingSchedule = { period: 100, steps: [{ until: 50, servers: 3 }, { until: 100, servers: 2 }] };

  const mmcNet = (staffing: StaffingSchedule, lambda: number): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S' },
      {
        id: 'S', kind: 'station', servers: 3,
        service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        staffing,
      },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('в применимом режиме PSA сходится с замером — расхождение НАЗВАНО числом', () => {
    const truth = psaSchedule(LONG, 1.5, 1);
    expect(truth.applicable).toBe(true);
    const rs = replicate(mmcNet(LONG, 1.5), { seed: 4242, R: 6, warmup: 2_000, horizon: 22_000 });
    const lq = acrossReps(rs, (r) => r.stations[0]!.Lq);
    const rel = Math.abs(lq.mean - truth.Lq) / truth.Lq;
    /**
     * 🔴 THE MEASUREMENT CORRECTED THE EXPECTATION (again). The assumption was
     * "PSA underestimates because it does not know about queue carry-over" — in
     * fact it OVERESTIMATES: measured DES 0.960 versus PSA 1.083, i.e. +11.4%.
     *
     * The reason: the system enters the heavy shift (c=2, ρ=0.75) with a SHORT
     * queue inherited from the light one (c=3), and for most of the shift the
     * queue is still growing towards its stationary level without reaching it.
     * The stationary formula takes the final level in full — hence the
     * overshoot. The opposite effect on the light shift is weaker because the
     * queue's response to load is convex.
     *
     * PINNED BY A NUMBER: both the sign and the order of magnitude, not merely "documented".
     */
    expect(rel).toBeGreaterThan(0.05); // the gap REALLY exists — not "a formula against itself"
    expect(rel).toBeLessThan(0.25);
    expect(lq.mean).toBeLessThan(truth.Lq); // PSA systematically OVERESTIMATES on long shifts
  });

  it('🔴 там, где PSA отказывается, DES даёт КОНЕЧНУЮ очередь — отказ не пустая осторожность', () => {
    // a night without servers: the stationary formula gives infinity on this step
    const withNight: StaffingSchedule = {
      period: 24,
      steps: [{ until: 8, servers: 0 }, { until: 18, servers: 3 }, { until: 24, servers: 1 }],
    };
    const psa = psaSchedule(withNight, 1.5, 1);
    expect(psa.applicable).toBe(false);
    expect(Number.isNaN(psa.Lq)).toBe(true);

    const r = simulate(mmcNet(withNight, 1.5), { seed: 9, warmup: 0, horizon: 2_400 });
    expect(Number.isFinite(r.stations[0]!.Lq)).toBe(true);
    expect(r.stations[0]!.Lq).toBeGreaterThan(0);
  });
});

/* ───────── tests for mutations that used to survive ───────── */

describe('Ф50-Б2 мутации из отчёта ревью', () => {
  it('🔴 М1: blockedShare при сменах делится на ОТРАБОТАННОЕ серверо-время', () => {
    /**
     * Previously no test built a network with BOTH a schedule AND
     * blocking, so the `blockedShare` ternary could be replaced by the former
     * denominator with impunity.
     *
     * 🔴 AND THE FIRST VERSION OF THIS TEST WAS DECORATION TOO: it compared
     * `blockedShare` with a value COMPUTED FROM ITSELF — such an inequality holds
     * for any value. The mutation was not caught. Here the pin comes from a
     * MEASUREMENT: staff 4, on shift 1 on average, so the former denominator
     * would understate the share exactly fourfold (1.72 → 0.43).
     */
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.5 }, route: 'A' },
        {
          id: 'A', kind: 'station', servers: 4,
          service: { kind: 'exponential', mean: 0.3 },
          out: [{ to: 'B', prob: 1 }],
          staffing: { period: 24, steps: [{ until: 6, servers: 4 }, { until: 24, servers: 0 }] },
        },
        { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: { kind: 'exponential', mean: 2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 3, warmup: 0, horizon: 960 });

    const a = r.stations.find((s) => s.id === 'A')!;
    expect(a.serversMean).toBeCloseTo(1, 9);
    // measured: 1.7202 with the correct denominator, 0.43 with the "staff" one
    expect(a.blockedShare).toBeGreaterThan(1.2);
    expect(a.blockedShare).toBeLessThan(2.5);
  });

  it('🔴 М2: serversMax — это ПИК расписания, а не поле `servers`', () => {
    // the former test ran on a network where servers and the step maximum coincided (3 and 3)
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        {
          id: 'S', kind: 'station', servers: 1, // staff is LESS than the schedule peak
          service: { kind: 'exponential', mean: 0.5 },
          out: [{ to: 'SINK', prob: 1 }],
          staffing: { period: 10, steps: [{ until: 5, servers: 4 }, { until: 10, servers: 2 }] },
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 100 });
    expect(r.stations[0]!.serversMax).toBe(4);
    expect(r.stations[0]!.serversMean).toBeCloseTo(3, 6);
  });
});
