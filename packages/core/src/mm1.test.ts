import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { mm1Net } from './builders.js';
import { mm1, checkAnalytic } from '@ops/analytic';

/**
 * Blocking validation: DES M/M/1 against the analytic result.
 * ρ=0.7, μ=1, λ=0.7. Tolerance ±5% at large N (analytic-class check on a
 * stationary quantity; N is large → the sampling error is small).
 */
describe('DES M/M/1 vs аналитика (±5%)', () => {
  const lambda = 0.7;
  const mu = 1;
  const net = mm1Net(
    { kind: 'exponential', mean: 1 / lambda },
    { kind: 'exponential', mean: 1 / mu },
  );
  // horizon → ~120k arrivals; warmup discards the transient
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
