/**
 * The person-hours lever.
 *  • unrolling a day into a week does not merge steps of UNTOUCHED hours across the day boundary / the original step boundaries
 *    (otherwise the presence < 1 draw and the presRng stream change);
 *  • breaks (`staffing.breaks`) are not lost: untouched ones stay as they were, those hit by the edit — only where the person is present;
 *  • a model not in hours (`costs.unitsPerWeek` ≠ 168) — the hours lever refuses in words.
 * The input is the real engine (`simulate`) on a real sandbox network; the lever goes through `applyLever`.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { applyLever, leverOpProblem, type Lever } from './optimize.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const L = (id: string, ops: Lever['ops']): Lever => ({ id, cost: 1, ops });
type Sched = NonNullable<NonNullable<SandboxNet['resources']>[number]['staffing']>;
const netWith = (staffing: Sched, extra: Partial<SandboxNet> = {}): SandboxNet => ({
  source: { lambda: 0.35, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  resources: [
    { id: 'night', skills: { S: 1 }, staffing },
    { id: 'day', skills: { S: 1 }, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 21, servers: 1 }, { until: 24, servers: 0 }] } },
  ],
  ...extra,
});
/** run fingerprint: horizon 140 h — the edited hours (Friday+, ≥ 150) never come */
const print = (x: SandboxNet): string => JSON.stringify([0, 1, 2, 3].map((r) => {
  const o = simulate(toNetworkCfg(x), { seed: 7, replication: r, warmup: 20, horizon: 140 });
  return [o.leadP95, o.leadMean, o.throughput, o.stations.map((s) => [s.Wq, s.served]), o.resources?.map((p) => p.utilization)];
}));
const LATE = L('поздно', [{ resource: 'night', hours: [[150, 152]], mode: 'onCall', response: 0.5 }]);
const steps = (x: SandboxNet) => x.resources![0]!.staffing!;

describe('Б-383: недельная правка суточной смены — нетронутые часы бит-в-бит', () => {
  // night: 21–24 and 0–9 present with probability 0.7 — in a week these are adjacent identical steps across midnight
  const NIGHT: Sched = { period: 24, steps: [{ until: 9, servers: 1, presence: 0.7 }, { until: 21, servers: 0 }, { until: 24, servers: 1, presence: 0.7 }] };

  it('правка за горизонтом прогона: расписание стало недельным, числа движка — как у базы', () => {
    const n = netWith(NIGHT);
    const v = applyLever(n, LATE);
    expect(steps(v).period).toBe(168);
    // midnight is a step boundary, as in the daily cycle (21–24 and 0–9 of the next day are not merged)
    expect(steps(v).steps.some((s) => s.until === 24)).toBe(true);
    expect(steps(v).steps.some((s) => s.until === 33)).toBe(true);
    expect(print(v)).toBe(print(n));
  });

  it('исходные границы ступеней внутри суток тоже сохраняются (две одинаковые ступени подряд)', () => {
    const twin: Sched = { period: 24, steps: [{ until: 6, servers: 1, presence: 0.8 }, { until: 12, servers: 1, presence: 0.8 }, { until: 24, servers: 0 }] };
    const n = netWith(twin);
    const v = applyLever(n, LATE);
    expect(steps(v).steps.filter((s) => s.until < 24).map((s) => s.until)).toEqual([6, 12]);
    expect(print(v)).toBe(print(n));
  });

  it('последняя ступень кончается до конца суток — граница цикла (полночь) тоже сохраняется', () => {
    const short: Sched = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 21, servers: 1, presence: 0.7 }] };
    const n = netWith(short);
    const v = applyLever(n, LATE);
    expect(steps(v).steps.slice(0, 4).map((s) => s.until)).toEqual([9, 21, 24, 33]);
    expect(print(v)).toBe(print(n));
  });

  it('задетые правкой часы склеиваются по новым ячейкам (как было): daily 20–22 и 6–8 на дневной смене', () => {
    const day: Sched = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] };
    const v = applyLever(netWith(day), L('вечер', [{ resource: 'night', hours: [[20, 22]], daily: true, mode: 'present' }]));
    expect(steps(v)).toEqual({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 22, servers: 1 }, { until: 24, servers: 0 }] });
    const am = applyLever(netWith(day), L('утро', [{ resource: 'night', hours: [[6, 8]], daily: true, mode: 'present' }]));
    expect(steps(am)).toEqual({ period: 24, steps: [{ until: 6, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] });
  });
});

describe('Б-383/Б-445: перерывы при правке часов', () => {
  const LUNCH: Sched = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 21, servers: 1, presence: 0.9 }, { until: 24, servers: 0 }], breaks: [{ from: 13, to: 14 }] };

  it('правка за горизонтом: перерывы перенесены на каждые сутки недели — числа как у базы', () => {
    const n = netWith(LUNCH);
    const v = applyLever(n, LATE);
    expect(steps(v).period).toBe(168);
    expect(steps(v).breaks).toEqual(Array.from({ length: 7 }, (_, d) => ({ from: 13 + 24 * d, to: 14 + 24 * d })));
    expect(print(v)).toBe(print(n));
  });

  it('daily-правка вне обеда — перерыв как был, расписание суточное', () => {
    const v = applyLever(netWith(LUNCH), L('утро', [{ resource: 'night', hours: [[8, 9]], daily: true, mode: 'present' }]));
    expect(steps(v)).toEqual({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 9, servers: 1 }, { until: 21, servers: 1, presence: 0.9 }, { until: 24, servers: 0 }], breaks: [{ from: 13, to: 14 }] });
  });

  it('правка задела обед: перерыв остаётся только там, где человек на месте', () => {
    // 13–14 became "on call" — no lunch on site; 12–14 on site — lunch stays
    const call = applyLever(netWith(LUNCH), L('вызов', [{ resource: 'night', hours: [[13, 15]], daily: true, mode: 'onCall' }]));
    expect(steps(call).breaks).toBeUndefined();
    const half = applyLever(netWith({ ...LUNCH, breaks: [{ from: 12.5, to: 14.5, servers: 0 }] }), L('полвызова', [{ resource: 'night', hours: [[14, 15]], daily: true, mode: 'onCall' }]));
    expect(steps(half).breaks).toEqual([{ from: 12.5, to: 14, servers: 0 }]);
    const head = applyLever(netWith({ ...LUNCH, breaks: [{ from: 12.5, to: 14.5, servers: 0 }] }), L('вызов-12', [{ resource: 'night', hours: [[12, 13]], daily: true, mode: 'onCall' }]));
    expect(steps(head).breaks).toEqual([{ from: 13, to: 14.5, servers: 0 }]);
    // on Monday the lunch is hit, on other days it is not
    const mon = applyLever(netWith(LUNCH), L('пн', [{ resource: 'night', hours: [[13, 14]], mode: 'onCall' }]));
    expect(steps(mon).breaks).toEqual(Array.from({ length: 6 }, (_, d) => ({ from: 13 + 24 * (d + 1), to: 14 + 24 * (d + 1) })));
  });
});

describe('Б-383: модель не в часах — рычаг часов отказывает словами', () => {
  const DAYS: Sched = { period: 7, steps: [{ until: 5, servers: 1 }, { until: 7, servers: 0 }] };
  it('costs.unitsPerWeek = 7 (дни): часы человека и найм с часами — отказ с причиной', () => {
    const n = netWith(DAYS, { costs: { unitsPerWeek: 7 } });
    const op = { resource: 'night', hours: [[1, 2]] as Array<[number, number]>, mode: 'present' as const };
    expect(leverOpProblem(n, op)).toMatch(/costs\.unitsPerWeek = 7.*часы рычага — часы недели \(168\)/);
    expect(() => applyLever(n, L('x', [op]))).toThrow(/costs\.unitsPerWeek = 7/);
    expect(leverOpProblem(n, { hire: { id: 'h', like: 'night', hours: [[1, 2]] } })).toMatch(/costs\.unitsPerWeek = 7/);
    // a hire without hours (a copy of the template's schedule) is valid; a model in hours (168 / not set) is valid
    expect(leverOpProblem(n, { hire: { id: 'h', like: 'night' } })).toBeNull();
    expect(leverOpProblem(netWith(DAYS, { costs: { unitsPerWeek: 168 } }), op)).toBeNull();
    expect(leverOpProblem(netWith(DAYS), op)).toBeNull();
  });
});
