import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { tandemNet } from './builders.js';
import { checkAnalytic } from '@ops/analytic';

/**
 * Тождество Литтла на произвольной сети (2-станционный тандем): L = λ·W, ±3%.
 * λ = throughput, W = средний lead time, L = среднее число в системе.
 */
describe('Литтл на сети (±3%)', () => {
  const lambda = 0.6;
  const net = tandemNet({ kind: 'exponential', mean: 1 / lambda }, [
    { kind: 'exponential', mean: 1 / 1.0 }, // μ=1.0, ρ=0.6
    { kind: 'exponential', mean: 1 / 1.25 }, // μ=1.25, ρ=0.48
  ]);
  const res = simulate(net, { seed: 77, warmup: 10_000, horizon: 200_000 });

  it(`L=${res.Lsystem.toFixed(4)} ≈ λ·W=${(res.throughput * res.leadMean).toFixed(4)}`, () => {
    const predicted = res.throughput * res.leadMean;
    const c = checkAnalytic(res.Lsystem, predicted, 0.03);
    expect(c.ok, c.detail).toBe(true);
  });
});
