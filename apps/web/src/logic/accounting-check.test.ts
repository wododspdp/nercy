/**
 * Reconciliation with accounting. The judges:
 *  - the model is brought to the period of the actuals (value / window × period) — a manual recount;
 *  - a discrepancy beyond tolerance is NAMED (understates / overstates, by how much), within tolerance — "matches";
 *  - the model's money comes from the same evaluateEconomics as the screen (payroll = serverCost, revenue = revenue);
 *  - broken input is named and discarded.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { parseAccounting, reconcileWithAccounting, modelMoneyForAccounting, DEFAULT_TOLERANCE } from './accounting-check.js';
import { evaluateEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

describe('П6 6.4: сверка с бухгалтерией', () => {
  const model = { payroll: 1000, revenue: 5000, window: 100 }; // per week (168): payroll 1680, revenue 8400

  it('приведение к периоду и вердикт: ФОТ занижен на 30% — назван; выручка в допуске — сходится', () => {
    const r = reconcileWithAccounting(model, { period: 168, payroll: 2400, revenue: 8000, label: 'неделю 45', currency: '₾' });
    const pay = r.lines.find((l) => l.item === 'payroll')!;
    const rev = r.lines.find((l) => l.item === 'revenue')!;
    expect(pay.model).toBeCloseTo(1680, 9);
    expect(pay.diff).toBeCloseTo(-720, 9);
    expect(pay.share).toBeCloseTo(-0.3, 9);
    expect(pay.ok).toBe(false);
    expect(pay.text).toMatch(/ФОТ за неделю 45: модель 1\s680 ₾ против факта 2\s400 ₾ — РАСХОДИТСЯ: модель занижает на 30\.0% \(допуск 10%\)/);
    expect(rev.model).toBeCloseTo(8400, 9);
    expect(rev.ok).toBe(true);
    expect(rev.text).toMatch(/сходится \(расхождение 5\.0% в допуске 10%\)/);
    expect(r.ok).toBe(false);
    expect(r.tolerance).toBe(DEFAULT_TOLERANCE);
  });

  it('завышение названо; свой допуск', () => {
    const over = reconcileWithAccounting(model, { period: 168, revenue: 6000 });
    expect(over.lines[0]!.text).toMatch(/завышает на 40\.0%/);
    expect(over.ok).toBe(false);
    const wide = reconcileWithAccounting(model, { period: 168, payroll: 2400, tolerance: 0.35 });
    expect(wide.ok).toBe(true);
    expect(wide.lines.length).toBe(1);
  });

  it('ровно в допуске — «сходится»; ноль в бухгалтерии при деньгах в модели — расходится, названо', () => {
    const exact = reconcileWithAccounting({ payroll: 3, revenue: 0, window: 1 }, { period: 1, payroll: 4, tolerance: 0.25 });
    expect(exact.lines[0]!.share).toBe(-0.25);
    expect(exact.lines[0]!.ok).toBe(true);
    const zero = reconcileWithAccounting(model, { period: 168, revenue: 0 });
    expect(zero.lines[0]!.share).toBe(Number.POSITIVE_INFINITY);
    expect(zero.lines[0]!.ok).toBe(false);
    expect(zero.lines[0]!.text).toMatch(/в бухгалтерии ноль/);
    const bothZero = reconcileWithAccounting({ payroll: 0, revenue: 0, window: 1 }, { period: 1, revenue: 0 });
    expect(bothZero.lines[0]!.share).toBe(0);
    expect(bothZero.ok).toBe(true);
    expect(() => reconcileWithAccounting({ payroll: 1, revenue: 1, window: 0 }, { period: 1, payroll: 1 })).toThrow();
  });

  it('деньги модели — тем же evaluateEconomics, что экран денег', () => {
    const net: SandboxNet = { source: { lambda: 0.8, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 2, rate: 12, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const cfg = toNetworkCfg(net);
    const reps = [0, 1, 2].map((r) => simulate(cfg, { seed: 3, replication: r, warmup: 100, horizon: 1100 }));
    const m = modelMoneyForAccounting(net, reps, DEFAULT_ECONOMICS, 100);
    const e = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 100);
    expect(m).toEqual({ payroll: e.serverCost, revenue: e.revenue, window: 1000 });
    expect(m.payroll).toBeCloseTo(2 * 12 * 1000, 9);
    expect(() => modelMoneyForAccounting(net, [], DEFAULT_ECONOMICS)).toThrow(/нет репликаций/);
  });

  it('parseAccounting: годный ввод; битые поля названы и отброшены; без периода или сумм — нет сверки', () => {
    const w: string[] = [];
    expect(parseAccounting({ period: 168, payroll: 2400, revenue: 8000, label: 'неделя', currency: '₾', tolerance: 0.2 }, w))
      .toEqual({ period: 168, payroll: 2400, revenue: 8000, label: 'неделя', currency: '₾', tolerance: 0.2 });
    expect(w).toEqual([]);
    expect(parseAccounting(undefined, w)).toBeUndefined();
    expect(parseAccounting(null, w)).toBeUndefined();
    expect(w).toEqual([]);

    const w2: string[] = [];
    expect(parseAccounting([], w2)).toBeUndefined();
    expect(parseAccounting({ payroll: 1 }, w2)).toBeUndefined();
    expect(parseAccounting({ period: 0, payroll: 1 }, w2)).toBeUndefined();
    expect(parseAccounting({ period: 168 }, w2)).toBeUndefined();
    expect(w2.length).toBe(4);
    expect(w2[0]).toMatch(/не объект/);
    // an array with "fields" is still not an actuals object
    expect(parseAccounting(Object.assign([], { period: 168, payroll: 1 }), [])).toBeUndefined();

    const w3: string[] = [];
    expect(parseAccounting({ period: 168, payroll: -5, revenue: 10, tolerance: 1.5 }, w3)).toEqual({ period: 168, revenue: 10 });
    expect(w3.join(' ')).toMatch(/payroll = -5/);
    expect(w3.join(' ')).toMatch(/tolerance = 1\.5/);
    const w4: string[] = [];
    expect(parseAccounting({ period: 168, payroll: 0, tolerance: 0 }, w4)).toEqual({ period: 168, payroll: 0 });
    expect(w4.length).toBe(1);
  });
});
