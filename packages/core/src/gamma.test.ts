/**
 * The "gamma by mean+cv" shape — checked against EXACT properties, not against itself.
 * cv = 1 is exactly the exponential: quantiles converge to −mean·ln(1−q); with k = 1/cv² the sample mean and cv are the given ones.
 */
import { describe, it, expect } from 'vitest';
import { sample, cvSquared, type Dist } from './dist.js';
import { mulberry32 } from './rng.js';
import { simulate } from './sim.js';
import { singleStationNet } from './builders.js';
import { mmc } from '@ops/analytic';

const draw = (d: Dist, n: number, seed = 7): number[] => { const r = mulberry32(seed); return Array.from({ length: n }, () => sample(d, r)); };
const stats = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
  return { m, cv: Math.sqrt(v) / m };
};

describe('гамма по mean+cv', () => {
  for (const cv of [0.25, 0.5, 1, 2]) {
    it(`cv=${cv}: среднее и cv выборки — заданные (±2% / ±3%)`, () => {
      const s = stats(draw({ kind: 'gamma', mean: 3, cv }, 400_000));
      expect(Math.abs(s.m - 3) / 3).toBeLessThan(0.02);
      expect(Math.abs(s.cv - cv) / cv).toBeLessThan(0.03);
      expect(cvSquared({ kind: 'gamma', mean: 3, cv })).toBeCloseTo(cv * cv, 12);
    });
  }

  it('cv=1 — ровно экспонента: квантили 0.1…0.99 = −mean·ln(1−q) (±2%); логнормаль cv=1 — НЕ экспонента', () => {
    const xs = draw({ kind: 'gamma', mean: 2, cv: 1 }, 400_000).sort((a, b) => a - b);
    const ln = draw({ kind: 'lognormal', mean: 2, cv: 1 }, 400_000).sort((a, b) => a - b);
    const q = (arr: number[], p: number) => arr[Math.floor(p * (arr.length - 1))]!;
    for (const p of [0.1, 0.25, 0.5, 0.75, 0.9, 0.99]) {
      const exact = -2 * Math.log(1 - p);
      expect(Math.abs(q(xs, p) - exact) / exact, `q${p}`).toBeLessThan(0.02);
    }
    // guard that the comparison is not vacuous: a lognormal with the same pair has different short times (q0.1 ≈ 0.49 vs 0.21);
    // their medians nearly coincide (2%) — the difference cannot be seen there
    expect(Math.abs(q(ln, 0.1) - -2 * Math.log(0.9)) / (-2 * Math.log(0.9))).toBeGreaterThan(0.5);
  });

  it('cv=0 — ровно mean; все значения > 0 и конечны при малой форме (cv=3)', () => {
    expect(draw({ kind: 'gamma', mean: 1.5, cv: 0 }, 10).every((x) => x === 1.5)).toBe(true);
    expect(draw({ kind: 'gamma', mean: 1, cv: 3 }, 100_000).every((x) => Number.isFinite(x) && x >= 0)).toBe(true);
  });

  it('DES M/M/3 на гамме cv=1 — Эрланг C (±5%)', () => {
    const net = singleStationNet({ kind: 'gamma', mean: 1 / 2.2, cv: 1 }, { kind: 'gamma', mean: 1, cv: 1 }, 3);
    const th = mmc(2.2, 1, 3);
    for (const seed of [3, 17]) {
      const s = simulate(net, { seed, warmup: 2_000, horizon: 300_000 }).stations[0]!;
      expect(Math.abs(s.Wq - th.Wq) / th.Wq, `Wq ${s.Wq.toFixed(4)} vs ${th.Wq.toFixed(4)}`).toBeLessThan(0.05);
    }
  }, 120_000);
});
