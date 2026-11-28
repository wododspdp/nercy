/**
 * Regression locks for PSA (the arithmetic of the approximation).
 *
 * The cross-check against DES lives in `@ops/core` (`staffing.test.ts`):
 * analytic cannot import core — the reverse import would close a dependency cycle.
 */
import { describe, it, expect } from 'vitest';
import { psaSchedule, averagingTrap, PSA_MIN_STEP_SERVICES, type ScheduleShape } from './staffing-psa.js';
import { mmc } from './queues.js';

/** Two long shifts: 50 time units with 3 servers, 50 with 2. */
const LONG: ScheduleShape = { period: 100, steps: [{ until: 50, servers: 3 }, { until: 100, servers: 2 }] };

describe('Ф50-Б2 PSA: взвешивание по ВРЕМЕНИ, а не по числу ступеней', () => {
  it('Lq = сумма Lq ступеней, взвешенная длительностью', () => {
    const r = psaSchedule(LONG, 1.5, 1);
    const expected = (mmc(1.5, 1, 3).Lq * 50 + mmc(1.5, 1, 2).Lq * 50) / 100;
    expect(r.applicable).toBe(true);
    expect(r.Lq).toBeCloseTo(expected, 12);
  });

  it('🔴 МУТАЦИЯ-РЕПРО: невзвешенное среднее дало бы ДРУГОЕ число при неравных ступенях', () => {
    const skewed: ScheduleShape = { period: 100, steps: [{ until: 90, servers: 3 }, { until: 100, servers: 2 }] };
    const r = psaSchedule(skewed, 1.5, 1);
    const weighted = (mmc(1.5, 1, 3).Lq * 90 + mmc(1.5, 1, 2).Lq * 10) / 100;
    const flat = (mmc(1.5, 1, 3).Lq + mmc(1.5, 1, 2).Lq) / 2;
    expect(r.Lq).toBeCloseTo(weighted, 12);
    // a short heavy step must not weigh as much as a long light one
    expect(Math.abs(r.Lq - flat)).toBeGreaterThan(0.05);
  });

  it('средняя мощность считается по времени: 3·50 + 2·50 из 100 = 2.5', () => {
    expect(psaSchedule(LONG, 1.5, 1).meanServers).toBeCloseTo(2.5, 12);
  });

  it('хвост периода без ступеней участвует как «никого нет»', () => {
    // the steps only cover 0..50 while the period is 100 — the second half is empty
    const half: ScheduleShape = { period: 100, steps: [{ until: 50, servers: 4 }] };
    const r = psaSchedule(half, 1, 1);
    expect(r.meanServers).toBeCloseTo(2, 12);      // 4·50/100
    expect(r.applicable).toBe(false);              // an empty step = overload
    expect(r.overloadedSteps).toContain(1);
  });
});

describe('Ф50-Б2 PSA обязана ОТКАЗЫВАТЬСЯ там, где врёт качественно', () => {
  it('перегруженная ступень → applicable=false и названная причина', () => {
    const night: ScheduleShape = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 24, servers: 2 }] };
    const r = psaSchedule(night, 1.5, 1);
    expect(r.applicable).toBe(false);
    expect(r.reason).toMatch(/ρ ≥ 1/);
    expect(Number.isNaN(r.Lq)).toBe(true); // NO number, rather than "roughly infinity"
  });

  it('короткая смена → applicable=false: равновесие внутри смены не наступает', () => {
    // a shift of length 5 at μ=1 is 5 services, below the threshold
    const short: ScheduleShape = { period: 10, steps: [{ until: 5, servers: 3 }, { until: 10, servers: 3 }] };
    const r = psaSchedule(short, 1.5, 1);
    expect(r.applicable).toBe(false);
    expect(r.reason).toMatch(new RegExp(String(PSA_MIN_STEP_SERVICES)));
  });

  it('положительный контроль: длинные ненагруженные смены — приближение применимо', () => {
    expect(psaSchedule(LONG, 1.5, 1).applicable).toBe(true);
  });
});

describe('Ф50-Б2 ловушка усреднения: «в среднем 2.5 прибора» усыпляет', () => {
  it('расписание даёт очередь длиннее, чем ровная станция той же средней мощности', () => {
    const t = averagingTrap(LONG, 1.5, 1);
    expect(t.naiveServers).toBe(3);          // ceil(2.5) — the naive model gets a head start
    expect(t.psaLq).toBeGreaterThan(t.naiveLq);
    expect(t.ratio).toBeGreaterThan(1);
  });

  it('число названо: на этом расписании разрыв больше чем вдвое', () => {
    // pinned as a NUMBER: "we documented that the approximation is worse" is not a check
    expect(averagingTrap(LONG, 1.5, 1).ratio).toBeGreaterThan(2);
  });
});
