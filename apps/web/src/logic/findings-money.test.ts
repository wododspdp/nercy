/**
 * Money on findings. The judges:
 *  - two INDEPENDENT routes to the same sum: by class (Σ price·λ_k·Wq_k) and by station (price·Lq) —
 *    with one price for all classes Little's law requires them to match;
 *  - the breakdown by waiting cause is a breakdown of the same sum (Σ = queue total);
 *  - step skip: price × marked leavers / window × week — checked against the run counter;
 *  - prices are not physics: a run with and without prices gives bit-identical numbers.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { moneyOfFindings, parseCosts } from './findings-money.js';
import { exportSandbox, importSandbox, hashableNet, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { opsRunScene } from '../cli/ops-run.js';

const W = 40000;
const reps = (net: SandboxNet, telemetry?: { waitCause?: boolean; bucket?: number }): RunResult[] => {
  const cfg = toNetworkCfg(net);
  return [0, 1, 2, 3, 4, 5].map((r) => simulate(cfg, { seed: 11, replication: r, warmup: 500, horizon: 500 + W, ...(telemetry ? { telemetry: { bucket: 100, ...telemetry } } : {}) }));
};

const base = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

describe('У12: деньги на находках', () => {
  it('две дороги к одной сумме: по классам (Σ цена·λ_k·Wq_k) ≈ по станции (цена·Lq) — закон Литтла', () => {
    const plain: SandboxNet = { ...base(), costs: { waitPerHour: { '*': 10 } } };
    const cls: SandboxNet = { ...plain, source: { ...plain.source, classes: [{ id: 'P', share: 0.6, priority: 1 }, { id: 'R', share: 0.4, priority: 1 }] } };
    const a = moneyOfFindings(plain, reps(plain), W)!;
    const b = moneyOfFindings(cls, reps(cls), W)!;
    // different random numbers (classes draw their own stream) — compare with a noise tolerance, not bit-for-bit
    expect(Math.abs(b.total.perWeek / a.total.perWeek - 1)).toBeLessThan(0.1);
    // by station: exactly 10 · mean Lq · 168
    const rs = reps(plain);
    const lq = rs.reduce((x, r) => x + r.stations[0]!.Lq, 0) / rs.length;
    expect(a.total.perWeek).toBeCloseTo(10 * lq * 168, 6);
  });

  it('разбивка по причинам ожидания — это та же сумма (Σ причин = сумма очереди), не новая находка', () => {
    const n: SandboxNet = { ...base(), costs: { waitPerHour: { '*': 10 } } };
    n.stations[0]!.staffing = { period: 24, steps: [{ until: 16, servers: 1 }, { until: 24, servers: 0 }] };
    n.source.lambda = 0.4;
    const m = moneyOfFindings(n, reps(n, { waitCause: true }), W)!;
    const s = m.lines.find((l) => l.subject === 'S')!;
    const sum = Object.values(s.byCause!).reduce((x, y) => x + (y ?? 0), 0);
    expect(sum).toBeCloseTo(s.perWeek, 6);
    expect(s.byCause!.offShift!).toBeGreaterThan(0); // the night gap in the shift costs money
    expect(m.total.perWeek).toBeCloseTo(s.perWeek, 6); // the breakdown did not double the total
  });

  it('пропуск шага: цена × ушедших с меткой / окно × неделя; классы без цены и чужая метка — в заметках', () => {
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1, classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] },
      stations: [
        { id: 'GIVE', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 0.8 }, { to: 'SKIP', prob: 0.2, tag: 'без акта' }] },
        { id: 'SKIP', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      costs: { waitPerHour: { P: 5 }, perTag: { 'без акта': 40, 'опечатка': 1 } },
    };
    const rs = reps(n);
    const m = moneyOfFindings(n, rs, W)!;
    const tag = m.lines.find((l) => l.kind === 'tag')!;
    const departed = rs.reduce((x, r) => x + r.tagged!.find((t) => t.tag === 'без акта')!.departed, 0) / rs.length;
    expect(tag.perWeek).toBeCloseTo(40 * (departed / W) * 168, 6);
    expect(m.notes.join(' ')).toMatch(/класса «R» нет цены/);
    expect(m.notes.join(' ')).toMatch(/метка «опечатка» в прогоне не встречается/);
    expect(m.lines[0]!.perWeek).toBeGreaterThanOrEqual(m.lines[m.lines.length - 1]!.perWeek); // expensive ones on top
  });

  it('потери: цена × (ушли не дождавшись + отброшены + DLQ) / окно', () => {
    const n: SandboxNet = { ...base(), costs: { perLost: 100 } };
    n.stations[0]!.inputCap = 2;
    n.source.lambda = 1.2;
    const rs = reps(n);
    const m = moneyOfFindings(n, rs, W)!;
    const lost = rs.reduce((x, r) => x + r.dropped + r.dlqCount + (r.abandoned ?? 0), 0) / rs.length;
    expect(m.lines[0]!.kind).toBe('lost');
    expect(m.lines[0]!.perWeek).toBeCloseTo(100 * (lost / W) * 168, 6);
  });

  it('ревью HIGH: с уходом недождавшихся дорога по классам не теряет их ожидание (раньше −40%)', () => {
    const mk = (cls: boolean): SandboxNet => ({
      source: { lambda: 0.95, cv: 1, patienceMean: 2, ...(cls ? { classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] } : {}) },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      costs: { waitPerHour: { '*': 10 } },
    });
    const plain = moneyOfFindings(mk(false), reps(mk(false)), W)!;
    const cls = moneyOfFindings(mk(true), reps(mk(true)), W)!;
    expect(Math.abs(cls.total.perWeek / plain.total.perWeek - 1)).toBeLessThan(0.1);
    expect(cls.notes.join(' ')).toMatch(/ушла, не дождавшись/);
  });

  it('ревью MED: одна репликация — разброс неизвестен (NaN), а не ложное «[m; m]»; заметки о единицах и неоценённом', () => {
    const n: SandboxNet = { ...base(), costs: { waitPerHour: { '*': 10 } }, transits: [] };
    const one = moneyOfFindings(n, reps(n).slice(0, 1), W)!;
    expect(Number.isNaN(one.total.lo)).toBe(true);
    expect(one.notes.join(' ')).toMatch(/единица модели принята за час/);
    const withRules = { ...n, rules: [{ id: 'r1', watch: { station: 'S', metric: 'queue' }, above: 5, below: 2 }] } as unknown as SandboxNet;
    expect(moneyOfFindings(withRules, reps(n), W)!.notes.join(' ')).toMatch(/не оценено: удержание правилами/);
    const set = moneyOfFindings({ ...n, costs: { ...n.costs, unitsPerWeek: 168 } }, reps(n), W)!;
    expect(set.notes.join(' ')).not.toMatch(/единица модели принята/);
  });

  it('цены — не физика: в хэш плана не входят; импорт/экспорт без потерь; битые названы', () => {
    const n: SandboxNet = { ...base(), costs: { currency: '₾', waitPerHour: { '*': 10 }, perLost: 50 } };
    expect(JSON.stringify(hashableNet(n))).toBe(JSON.stringify(hashableNet(base())));
    expect(importSandbox(exportSandbox(n)).net.costs).toEqual(n.costs);
    const w: string[] = [];
    expect(parseCosts({ waitPerHour: { '*': -1, P: 3 }, perLost: 'много', unitsPerWeek: 0 }, w)).toEqual({ waitPerHour: { P: 3 } });
    expect(w).toHaveLength(3);
  });

  it('прогон хранилища: деньги в результате (и в ops run); без цен — поля нет; цены не меняют числа прогона', async () => {
    const opts = { out: '-', full: false, replications: 3, seed: 5, warmup: 100, horizon: 5100 } as const;
    const withCosts = await opsRunScene(exportSandbox({ ...base(), costs: { currency: '₾', waitPerHour: { '*': 10 } } }), 'c.json', { net: 'c.json', ...opts });
    const without = await opsRunScene(exportSandbox(base()), 'p.json', { net: 'p.json', ...opts });
    expect(withCosts.doc.result!.money!.total.perWeek).toBeGreaterThan(0);
    expect(withCosts.doc.result!.money!.currency).toBe('₾');
    expect(without.doc.result!.money).toBeUndefined();
    expect(withCosts.doc.result!.leadP95).toBe(without.doc.result!.leadP95);
  });
});
