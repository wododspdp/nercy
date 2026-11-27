/**
 * Idle time and overtime in money. The judges:
 *  - idle + (worked − overtime) = plan; idle money = idle × rate (exactly);
 *  - plan = the denominator of the engine's ρ: worked ≈ λ·τ·window (all arrived work is done) — an independent reconciliation;
 *  - an 8-of-24 shift under overload: ρ > 1 → overtime > 0, price × multiplier;
 *  - a shared pool and pool people are named, not computed as zero.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { peopleMoney } from './people-money.js';
import { payroll } from './payroll.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const run = (net: SandboxNet, horizon = 2400, warmup = 240): RunResult[] => {
  const cfg = toNetworkCfg(net);
  return [0, 1, 2, 3].map((r) => simulate(cfg, { seed: 5, replication: r, warmup, horizon: warmup + horizon }));
};

describe('П6 6.3: простой и переработки', () => {
  it('два прибора при ρ≈0.4: простой = план − факт, деньги = простой × ставка; факт ≈ λ·τ·окно', () => {
    const net: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 2, rate: 15, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = run(net);
    const m = peopleMoney(net, reps, 1, 240)!;
    const l = m.lines[0]!;
    const win = reps[0]!.windowLen;
    expect(l.paid).toBe(2 * win);
    expect(l.paid).toBe(payroll(net, win, 1, 240).lines[0]!.paid);
    const idleByHand = reps.reduce((a, r) => a + (l.paid - r.stations[0]!.rho * l.paid), 0) / reps.length;
    expect(l.idle).toBeCloseTo(idleByHand, 9);
    expect(l.overtime).toBe(0);
    expect(l.idleCost).toBeCloseTo(idleByHand * 15, 9);
    expect(l.idle + l.busy - l.overtime).toBeCloseTo(l.paid, 9);
    expect(Math.abs(l.busy / (0.8 * 1 * win) - 1)).toBeLessThan(0.05);
    expect(m.idleCost).toBe(l.idleCost);
    expect(m.overtimeCost).toBe(0);
    expect(m.notes.join(' ')).not.toMatch(/учебной цене/);
  });

  it('смена 8 из 24: план — по сменам (= знаменатель ρ движка), факт ≈ λ·τ·окно', () => {
    const net: SandboxNet = {
      source: { lambda: 0.2, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, rate: 10, out: [{ to: SANDBOX_SINK, prob: 1 }],
        staffing: { steps: [{ until: 8, servers: 2 }, { until: 24, servers: 0 }], period: 24 } }],
    };
    const reps = run(net);
    const l = peopleMoney(net, reps, 1, 240)!.lines[0]!;
    const win = reps[0]!.windowLen;
    expect(l.paid).toBeCloseTo(2 * 8 * (win / 24), 9);
    expect(Math.abs(l.busy / (0.2 * 1 * win) - 1)).toBeLessThan(0.05);
  });

  it('перегруз в смену: ρ > 1 → переработка > 0 и стоит ставка × коэффициент', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: 'S', serviceMean: 4, serviceCv: 0.5, servers: 1, rate: 10, out: [{ to: SANDBOX_SINK, prob: 1 }],
        staffing: { steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }], period: 24 } }],
    };
    const reps = run(net, 480, 48);
    expect(reps.every((r) => r.stations[0]!.rho > 1)).toBe(true);
    const m1 = peopleMoney(net, reps, 1, 48)!;
    const m15 = peopleMoney(net, reps, 1, 48, 1.5)!;
    const l = m1.lines[0]!;
    expect(l.overtime).toBeGreaterThan(0);
    expect(l.idle).toBe(0);
    expect(l.overtimeCost).toBeCloseTo(l.overtime * 10, 9);
    expect(m15.overtimeCost).toBeCloseTo(l.overtime * 10 * 1.5, 9);
    expect(m1.notes.join(' ')).toMatch(/нижняя граница/);
  });

  it('без ставки — учебная цена и заметка; общий пул и люди пула — названы', () => {
    const own: SandboxNet = { source: { lambda: 0.5, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const m = peopleMoney(own, run(own), 3, 240)!;
    expect(m.lines[0]!.rate).toBe(3);
    expect(m.notes.join(' ')).toMatch(/учебной цене/);
    const pooled: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'B', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      resources: [{ id: 'R1', skills: { A: 1, B: 1 }, rate: 20 }],
    };
    const p = peopleMoney(pooled, run(pooled), 1, 240)!;
    expect(p.lines.length).toBe(0);
    expect(p.notes.join(' ')).toMatch(/люди пула/);
    // a pool person is not "a step without data": they do not get into the list of unallocated steps
    expect(p.notes.join(' ')).not.toMatch(/не разложено/);
  });

  it('контур «+люди на шаг» — назван: его люди вне плана смен', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      rules: [{ id: 'R1', watch: { kind: 'queue', station: 'S' }, above: 3, below: 0, react: { kind: 'staff', station: 'S', add: 1 } }] as SandboxNet['rules'],
    };
    const plain: SandboxNet = { source: net.source, stations: net.stations };
    expect(peopleMoney(net, run(plain), 1, 240)!.notes.join(' ')).toMatch(/контуром/);
    expect(peopleMoney(plain, run(plain), 1, 240)!.notes.join(' ')).not.toMatch(/контуром/);
  });

  it('станция без загрузки (NaN) — названа, а не посчитана; битый коэффициент — ошибка; пустой прогон — нет ответа', () => {
    const net: SandboxNet = { source: { lambda: 0.5, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const reps = run(net);
    const broken = reps.map((r) => ({ ...r, stations: r.stations.map((s) => ({ ...s, rho: Number.NaN })) }));
    const m = peopleMoney(net, broken, 1, 240)!;
    expect(m.lines.length).toBe(0);
    expect(m.notes.join(' ')).toMatch(/не разложено.*S/);
    expect(() => peopleMoney(net, reps, 1, 240, -1)).toThrow();
    expect(peopleMoney(net, [], 1, 240)).toBeUndefined();
  });
});
