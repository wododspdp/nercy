import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { mm1Net } from './builders.js';
import { mm1, checkAnalytic } from '@ops/analytic';

/**
 * Блокирующая валидация: DES M/M/1 против аналитики.
 * ρ=0.7, μ=1, λ=0.7. Допуск ±5% при большом N (Прил. E: analytic-класс на
 * стационарной величине; N велик → сэмплинг-ошибка мала).
 */
describe('DES M/M/1 vs аналитика (±5%)', () => {
  const lambda = 0.7;
  const mu = 1;
  const net = mm1Net(
    { kind: 'exponential', mean: 1 / lambda },
    { kind: 'exponential', mean: 1 / mu },
  );
  // horizon → ~120k прибытий; warmup отбрасывает переходный режим
  const res = simulate(net, { seed: 2024, warmup: 10_000, horizon: 180_000 });
  const th = mm1(lambda, mu);

  it(`Wq DES=${res.stations[0]!.Wq.toFixed(4)} vs ${th.Wq.toFixed(4)}`, () => {
    const c = checkAnalytic(res.stations[0]!.Wq, th.Wq, 0.05);
    expect(c.ok, c.detail).toBe(true);
  });

  it(`Lq DES=${res.stations[0]!.Lq.toFixed(4)} vs ${th.Lq.toFixed(4)}`, () => {
    const c = checkAnalytic(res.stations[0]!.Lq, th.Lq, 0.05);
    expect(c.ok, c.detail).toBe(true);
  });

  it(`ρ DES=${res.stations[0]!.rho.toFixed(4)} vs ${th.rho}`, () => {
    const c = checkAnalytic(res.stations[0]!.rho, th.rho, 0.05);
    expect(c.ok, c.detail).toBe(true);
  });

  it('число прибытий ≥ 100k (достаточная выборка)', () => {
    expect(res.departures).toBeGreaterThan(100_000);
  });
});
