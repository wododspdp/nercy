/**
 * The second run of the "cost of a presence shortfall" for one role failed — that is a reason attached to THAT role, not a refusal of the whole
 * `ops report --presence-gap`. The refusal is the real engine text (`simulate`: the event log limit `EVENT_LOG_MAX`);
 * only the moment of the refusal is substituted (the second run); the main run and the plan come from the real producer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EVENT_LOG_MAX } from '@ops/core';
import type { SandboxNet } from './sandbox.js';

const fail = vi.hoisted(() => ({ calls: 0, failOn: new Set<number>() }));
vi.mock('./departments.js', async (orig) => {
  const real = await orig<typeof import('./departments.js')>();
  return {
    ...real,
    departmentsRun: (net: SandboxNet, run: Parameters<typeof real.departmentsRun>[1]) => {
      const k = fail.calls++;
      if (fail.failOn.has(k)) throw new Error(`simulate: журнал событий модели больше ${EVENT_LOG_MAX} визитов — сократите окно или репликации`);
      return real.departmentsRun(net, run);
    },
  };
});

const { departmentsRun } = await import('./departments.js');
const { presenceGapRun } = await import('./report-sections.js');
const { presenceGapLines } = await import('./motivation.js');
const { RENTAL_LIKE } = await import('./motivation-rental.fixture.js');

/** as in `motivation-presence-gap.test.ts`: the senior works 7 h out of 24 and is present during the shift with probability 0.5; 25 % is required; the branch needs 50 % (no shortfall) */
const PRES: SandboxNet = {
  ...RENTAL_LIKE,
  departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, requires: { ...d.requires, presence: 0.25 } } : d.id === 'branch' ? { ...d, requires: { presence: 0.5 } } : d)),
  resources: RENTAL_LIKE.resources!.map((r) => (r.id === 's1' ? { ...r, staffing: { steps: [{ until: 7, servers: 1, presence: 0.5 }, { until: 24, servers: 0 }], period: 24 } } : r)),
};
const RUNW = { seed: 5, replications: 4, warmup: 100, horizon: 3000 };

describe('цена недобора: второй прогон роли упал — причина у роли, отчёт жив', () => {
  beforeEach(() => { fail.calls = 0; fail.failOn.clear(); });

  it('отказ второго прогона → reason у роли «второй прогон не удался: …», чисел «после» нет; другие роли на месте', () => {
    const dep = departmentsRun(PRES, RUNW); // call 0 — the main run
    const ok = presenceGapRun(PRES, dep, RUNW); // call 1 — the senior's second run
    expect(ok.roles[0]!.reason).toBeNull();
    fail.failOn.add(2);
    const r = presenceGapRun(PRES, dep, RUNW); // call 2 — the refusal
    expect(r.roles).toHaveLength(1);
    const g = r.roles[0]!;
    expect(g.role).toBe('senior');
    expect(g.reason).toBe(`второй прогон не удался: simulate: журнал событий модели больше ${EVENT_LOG_MAX} визитов — сократите окно или репликации`);
    expect([g.presenceAfter, g.lossPerWeekAfter, g.moneyPerWeek, g.moneyReason]).toEqual([null, null, null, null]);
    expect(g.lossPerWeekBefore).toBe(ok.roles[0]!.lossPerWeekBefore);
    expect(g.people).toEqual(ok.roles[0]!.people);
    expect(r.noGap.map((x) => x.role)).toEqual(['branch']);
    expect(presenceGapLines(r, (i) => i)[0]).toMatch(/^«Старший»: на месте \d+ % при нужном 25 % — цена недобора не оценена: второй прогон не удался: simulate: журнал событий/);
  }, 120_000);
});
