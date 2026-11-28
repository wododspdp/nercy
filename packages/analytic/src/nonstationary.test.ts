/**
 * PSA as an APPROXIMATION. Only the maths of the approximation is checked here;
 * its ERROR against reality is measured in `@ops/core` (nonstationary.test.ts),
 * because the truth in the non-stationary regime is a simulation, not a formula.
 */
import { describe, it, expect } from 'vitest';
import {
  pointwiseStationaryWq,
  pointwiseStationaryLq,
  integrateNumeric,
  psaWindow,
  relaxationTime,
  psaQuasiStaticRatio,
  PSA_PERIOD_OVER_SERVICE_10PCT,
  PSA_BOUNDARY_MEASUREMENTS,
} from './nonstationary.js';
import { mm1, mmc, erlangB } from './queues.js';

describe('Ф25 PSA: поточечно-стационарное ожидание', () => {
  it('c=1 сводится к M/M/1 (независимая замкнутая форма ρ/(μ−λ))', () => {
    for (const lambda of [0.1, 0.5, 0.9, 0.95]) {
      expect(pointwiseStationaryWq(lambda, 1, 1)).toBeCloseTo(mm1(lambda, 1).Wq, 12);
    }
  });

  it('c>1 совпадает с Erlang C, ВОССТАНОВЛЕННОЙ ИЗ Erlang B — независимый маршрут', () => {
    // C = B / (1 − ρ(1−B)); erlangB is computed by a recursion without series sums,
    // so this is not a restatement of the same arithmetic but a second road to the same number
    for (const [lambda, mu, c] of [[3, 1, 4], [7.5, 1, 9], [0.6, 0.25, 3]] as Array<[number, number, number]>) {
      const a = lambda / mu;
      const rho = a / c;
      const B = erlangB(a, c);
      const C = B / (1 - rho * (1 - B));
      expect(pointwiseStationaryWq(lambda, mu, c)).toBeCloseTo(C / (c * mu - lambda), 10);
    }
  });

  it('совпадает с mmc() на тех же входах', () => {
    expect(pointwiseStationaryWq(3, 1, 4)).toBeCloseTo(mmc(3, 1, 4).Wq, 12);
  });

  it('ρ ≥ 1 → Infinity: это ответ «PSA неприменимо», а не сбой счёта', () => {
    expect(pointwiseStationaryWq(1, 1, 1)).toBe(Number.POSITIVE_INFINITY);
    expect(pointwiseStationaryWq(5, 1, 4)).toBe(Number.POSITIVE_INFINITY);
    expect(pointwiseStationaryLq(5, 1, 4)).toBe(Number.POSITIVE_INFINITY);
  });

  it('λ=0 → нулевое ожидание, без деления на ноль', () => {
    expect(pointwiseStationaryWq(0, 1, 1)).toBe(0);
    expect(pointwiseStationaryLq(0, 1, 1)).toBe(0);
  });

  it('Lq = λ·Wq (Литтл на мгновенной интенсивности)', () => {
    expect(pointwiseStationaryLq(0.7, 1, 1)).toBeCloseTo(0.7 * pointwiseStationaryWq(0.7, 1, 1), 12);
  });

  it('громко ругается на бессмысленные входы', () => {
    expect(() => pointwiseStationaryWq(1, 0, 1)).toThrow(/μ/);
    expect(() => pointwiseStationaryWq(1, 1, 1.5)).toThrow(/целое/);
    expect(() => pointwiseStationaryWq(-1, 1, 1)).toThrow(/λ/);
  });
});

describe('Ф25 численный интеграл', () => {
  it('Симпсон берёт синус точно в пределах своей сетки', () => {
    // ∫₀^P (b + a·sin(2πt/P)) dt = b·P (a full period)
    const P = 20;
    const f = (t: number) => 10 + 8 * Math.sin((2 * Math.PI * t) / P);
    expect(integrateNumeric(f, 0, P, 2000)).toBeCloseTo(200, 6);
  });

  it('полупериод: ∫₀^{P/2} = b·P/2 + a·P/π', () => {
    const P = 20;
    const f = (t: number) => 10 + 8 * Math.sin((2 * Math.PI * t) / P);
    expect(integrateNumeric(f, 0, P / 2, 2000)).toBeCloseTo(100 + (8 * P) / Math.PI, 6);
  });

  it('нулевая длина → 0; b < a → громко', () => {
    expect(integrateNumeric(() => 5, 3, 3)).toBe(0);
    expect(() => integrateNumeric(() => 5, 3, 1)).toThrow(/b ≥ a/);
  });
});

describe('Ф25 psaWindow', () => {
  const mu = 1;
  const c = 1;

  it('на ПОСТОЯННОЙ λ вырождается в стационар: обе средние равны Wq из mmc', () => {
    const r = psaWindow(() => 0.7, mu, c, 0, 100);
    expect(r.wqPerCustomer).toBeCloseTo(mmc(0.7, mu, c).Wq, 10);
    expect(r.wqPerTime).toBeCloseTo(mmc(0.7, mu, c).Wq, 10);
    expect(r.meanLambda).toBeCloseTo(0.7, 12);
    expect(r.saturated).toBe(false);
  });

  it('среднее ПО КЛИЕНТАМ ≠ среднее ПО ВРЕМЕНИ: заявок больше там, где и ждут дольше', () => {
    const P = 100;
    const lam = (t: number) => 0.6 + 0.3 * Math.sin((2 * Math.PI * t) / P);
    const r = psaWindow(lam, mu, c, 0, P);
    // customer weighting must give MORE: λ and Wq are positively correlated
    expect(r.wqPerCustomer).toBeGreaterThan(r.wqPerTime);
    expect(r.wqPerCustomer / r.wqPerTime).toBeGreaterThan(1.1);
  });

  it('неравенство Йенсена: PSA на волне > стационар на λ̄ — вот откуда завышение', () => {
    const P = 100;
    const lam = (t: number) => 0.6 + 0.3 * Math.sin((2 * Math.PI * t) / P);
    const r = psaWindow(lam, mu, c, 0, P);
    const flat = mmc(0.6, mu, c).Wq;
    expect(r.meanLambda).toBeCloseTo(0.6, 6);
    expect(r.wqPerCustomer).toBeGreaterThan(flat);
    // measured: in the fast limit DES tends to `flat`, while PSA stays at this number
    expect(r.wqPerCustomer / flat).toBeGreaterThan(2);
  });

  it('пик, достающий до ρ=1, помечается saturated и даёт ∞', () => {
    const P = 100;
    const lam = (t: number) => 0.6 + 0.45 * Math.sin((2 * Math.PI * t) / P);
    const r = psaWindow(lam, mu, c, 0, P);
    expect(r.saturated).toBe(true);
    expect(r.peakRho).toBeGreaterThan(1);
    expect(r.wqPerCustomer).toBe(Number.POSITIVE_INFINITY);
  });

  it('громко ругается на кривое окно, сетку и отрицательную λ', () => {
    expect(() => psaWindow(() => 1, mu, c, 5, 5)).toThrow(/t1 > t0/);
    expect(() => psaWindow(() => 1, mu, c, 0, 1, 1)).toThrow(/panels/);
    expect(() => psaWindow(() => -1, mu, c, 0, 1)).toThrow(/≥ 0/);
  });
});

describe('Ф25 время релаксации и граница PSA', () => {
  it('релаксация растёт при ρ → 1 (именно поэтому PSA врёт тем дольше, чем выше загрузка)', () => {
    const a = relaxationTime(0.6, 1);
    const b = relaxationTime(0.8, 1);
    const c2 = relaxationTime(0.95, 1);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c2);
    expect(a).toBeCloseTo(1 / (1 - Math.sqrt(0.6)) ** 2, 10);
  });

  it('psaQuasiStaticRatio = период / релаксация', () => {
    expect(psaQuasiStaticRatio(1400, 0.6, 1)).toBeCloseTo(1400 / relaxationTime(0.6, 1), 10);
  });

  it('громко ругается на ρ вне [0,1) и τ ≤ 0', () => {
    expect(() => relaxationTime(1, 1)).toThrow(/0 ≤ ρ < 1/);
    expect(() => relaxationTime(0.5, 0)).toThrow(/τ > 0/);
  });

  it('таблица замеров пришпилена ЧИСЛАМИ и опорный сценарий согласован с константой', () => {
    const ref = PSA_BOUNDARY_MEASUREMENTS.find((m) => m.label === 'PSA_REF');
    expect(ref).toBeDefined();
    expect(ref!.periodOverServiceAt10pct).toBe(PSA_PERIOD_OVER_SERVICE_10PCT);
    // the main point of the table: there is NO single constant — the spread is almost an order of magnitude
    const finite = PSA_BOUNDARY_MEASUREMENTS.filter((m) => Number.isFinite(m.periodOverServiceAt10pct));
    const lo = Math.min(...finite.map((m) => m.periodOverServiceAt10pct));
    const hi = Math.max(...finite.map((m) => m.periodOverServiceAt10pct));
    expect(hi / lo).toBeGreaterThanOrEqual(5);
    // a scenario whose peak reaches ρ=1 is out of scope at ANY period
    expect(PSA_BOUNDARY_MEASUREMENTS.some((m) => m.periodOverServiceAt10pct === Number.POSITIVE_INFINITY)).toBe(true);
  });
});
