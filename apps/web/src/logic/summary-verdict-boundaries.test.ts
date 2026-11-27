/**
 * 🔴 УСЛОВИЯ СДАЧИ, КОТОРЫЕ НЕ СТЕРЁГ НИКТО (проверка 17.09, мутационный аудит).
 *
 * На целевых 284 тестах выжили: `>=`→`>` у порога доли реплик, `<=`→`<` у бюджета,
 * снятие `&& withinBudget` из вердикта и выключенный джиттер λ на скрытом прогоне.
 * Каждое — реальный сценарий, а не косметика:
 *  - порог ровно 0.90 — это сетка R=20 (18/20), честный ответ живёт на кромке;
 *  - без бюджета сдавались 30 решений дороже бюджета в 13 задачах банка;
 *  - без джиттера «скрытые сиды» перестают отличаться от практики по λ.
 * Сцены — руками собранные репликации: граница задаётся ТОЧНО, не шумом движка.
 */
import { describe, it, expect } from 'vitest';
import type { RunResult } from '@ops/core';
import { CURATED, type Task } from '@ops/tasks';
import { configCost } from '@ops/solver';
import { summarize } from './summary.js';
import { simulateTask } from './simulate-task.js';
import { HIDDEN } from './profiles.js';

const cafe = CURATED.find((t) => t.id === 't1-little-cafe')!;
const good = { servers: { BAR: 2 }, buffer: {} };

/** R репликаций: первые `ok` укладываются в SLO, остальные — нет. Потерь нет. */
function reps(total: number, ok: number, slo: number): RunResult[] {
  return Array.from({ length: total }, (_, i) => ({
    leadP95: i < ok ? slo * 0.9 : slo * 1.5,
    leadMean: slo * 0.4,
    departures: 1000,
    dlqCount: 0,
    dropped: 0,
    stations: [],
  }) as unknown as RunResult);
}

describe('🔴 порог доли реплик включительный', () => {
  it('18 из 20 = ровно 0.90 → СДАНО', () => {
    const s = summarize(cafe, good, reps(20, 18, cafe.slo.p95LeadTime), 'hidden');
    expect(cafe.slo.passRate).toBe(0.9);
    expect(s.passRate).toBe(0.9);
    expect(s.pass).toBe(true);
  });

  it('контроль: 17 из 20 → не сдано', () => {
    expect(summarize(cafe, good, reps(20, 17, cafe.slo.p95LeadTime), 'hidden').pass).toBe(false);
  });
});

describe('🔴 бюджет входит в вердикт', () => {
  const cost = configCost(cafe, good);

  it('стоимость ровно в бюджет → сдано', () => {
    const t: Task = { ...cafe, budget: cost };
    const s = summarize(t, good, reps(20, 20, t.slo.p95LeadTime), 'hidden');
    expect(s.withinBudget).toBe(true);
    expect(s.pass).toBe(true);
  });

  it('на единицу дороже бюджета → НЕ сдано, хотя все реплики в SLO', () => {
    const t: Task = { ...cafe, budget: cost - 1 };
    const s = summarize(t, good, reps(20, 20, t.slo.p95LeadTime), 'hidden');
    expect(s.passRate).toBe(1);
    expect(s.withinBudget).toBe(false);
    expect(s.pass).toBe(false);
  });
});

describe('🔴 скрытый прогон действительно качает λ', () => {
  it('HIDDEN даёт другой поток прихода, чем тот же сид без джиттера, и в пределах ±джиттера', () => {
    expect(HIDDEN.jitter ?? 0).toBeGreaterThan(0);
    const opts = { ...HIDDEN, R: 6 };
    const withJ = simulateTask(cafe, good, opts);
    const noJ = simulateTask(cafe, good, { ...opts, jitter: 0 });
    const ratios = withJ.map((r, i) => r.arrivals / noJ[i]!.arrivals);
    // хотя бы одна реплика заметно отличается — иначе джиттер выключен
    expect(ratios.some((x) => Math.abs(x - 1) > 0.02)).toBe(true);
    // и ни одна не уходит за номинал ± джиттер с запасом на шум счёта
    for (const x of ratios) expect(Math.abs(x - 1)).toBeLessThan((HIDDEN.jitter ?? 0) + 0.05);
  });
});
