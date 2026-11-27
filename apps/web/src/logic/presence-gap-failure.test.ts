/**
 * Ревью волны 2: второй прогон «цены недобора присутствия» одной роли упал — это причина у ЭТОЙ роли, а не отказ всего
 * `ops report --presence-gap`. Отказ — настоящий текст движка (`simulate`: предел журнала событий `EVENT_LOG_MAX`);
 * подменён только момент отказа (второй прогон), основной прогон и план — настоящий производитель.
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

/** как в `motivation-presence-gap.test.ts`: старший 7 ч из 24, на месте в смене с вероятностью 0,5; нужно 25 %; филиалу — 50 % (недобора нет) */
const PRES: SandboxNet = {
  ...RENTAL_LIKE,
  departments: RENTAL_LIKE.departments!.map((d) => (d.id === 'senior' ? { ...d, requires: { ...d.requires, presence: 0.25 } } : d.id === 'branch' ? { ...d, requires: { presence: 0.5 } } : d)),
  resources: RENTAL_LIKE.resources!.map((r) => (r.id === 's1' ? { ...r, staffing: { steps: [{ until: 7, servers: 1, presence: 0.5 }, { until: 24, servers: 0 }], period: 24 } } : r)),
};
const RUNW = { seed: 5, replications: 4, warmup: 100, horizon: 3000 };

describe('цена недобора: второй прогон роли упал — причина у роли, отчёт жив', () => {
  beforeEach(() => { fail.calls = 0; fail.failOn.clear(); });

  it('отказ второго прогона → reason у роли «второй прогон не удался: …», чисел «после» нет; другие роли на месте', () => {
    const dep = departmentsRun(PRES, RUNW); // вызов 0 — основной прогон
    const ok = presenceGapRun(PRES, dep, RUNW); // вызов 1 — второй прогон старшего
    expect(ok.roles[0]!.reason).toBeNull();
    fail.failOn.add(2);
    const r = presenceGapRun(PRES, dep, RUNW); // вызов 2 — отказ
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
