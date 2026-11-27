import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { singleStationNet } from './builders.js';
import { mmc, mm1k, checkAnalytic } from '@ops/analytic';

/**
 * Закрывает пробел ревью (HIGH): мультисерверная станция c>1 в DES не имела
 * числового оракула. DES M/M/2 vs Erlang-C.
 */
describe('DES M/M/2 vs аналитика (±6%)', () => {
  const lambda = 1.2;
  const mu = 1; // на сервер; 2 сервера → ρ = 0.6
  const net = singleStationNet(
    { kind: 'exponential', mean: 1 / lambda },
    { kind: 'exponential', mean: 1 / mu },
    2,
  );
  const res = simulate(net, { seed: 4242, warmup: 20_000, horizon: 400_000 });
  const th = mmc(lambda, mu, 2);

  it(`Wq DES=${res.stations[0]!.Wq.toFixed(4)} vs ${th.Wq.toFixed(4)}`, () => {
    const c = checkAnalytic(res.stations[0]!.Wq, th.Wq, 0.06);
    expect(c.ok, c.detail).toBe(true);
  });
  it(`Lq DES=${res.stations[0]!.Lq.toFixed(4)} vs ${th.Lq.toFixed(4)}`, () => {
    const c = checkAnalytic(res.stations[0]!.Lq, th.Lq, 0.06);
    expect(c.ok, c.detail).toBe(true);
  });
  it(`ρ DES=${res.stations[0]!.rho.toFixed(4)} vs ${th.rho.toFixed(4)}`, () => {
    const c = checkAnalytic(res.stations[0]!.rho, th.rho, 0.05);
    expect(c.ok, c.detail).toBe(true);
  });
});

/**
 * Закрывает пробел ревью (HIGH): конечная ёмкость / отказ по заполнению не имели
 * числового оракула. DES M/M/1/K (loss) vs аналитика: throughput и доля потерь.
 * inputCap = K−1 (очередь), +1 на сервере → системная ёмкость K.
 */
describe('DES M/M/1/K loss vs аналитика (±5%)', () => {
  const lambda = 1.2;
  const mu = 1; // ρ = 1.2 (перегруз, но конечная система стационарна)
  const K = 5;
  const net = singleStationNet(
    { kind: 'exponential', mean: 1 / lambda },
    { kind: 'exponential', mean: 1 / mu },
    1,
    K - 1,
  );
  const res = simulate(net, { seed: 71, warmup: 20_000, horizon: 400_000 });
  const th = mm1k(lambda, mu, K);
  const offered = res.departures + res.dropped;
  const desLoss = res.dropped / offered;

  it(`throughput DES=${res.throughput.toFixed(4)} vs ${th.throughput.toFixed(4)}`, () => {
    const c = checkAnalytic(res.throughput, th.throughput, 0.05);
    expect(c.ok, c.detail).toBe(true);
  });
  it(`доля потерь DES=${desLoss.toFixed(4)} vs pK=${th.pK.toFixed(4)}`, () => {
    const c = checkAnalytic(desLoss, th.pK, 0.05);
    expect(c.ok, c.detail).toBe(true);
  });
  it('потери реально происходят (dropped > 0)', () => {
    expect(res.dropped).toBeGreaterThan(0);
  });
});
