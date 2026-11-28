import { describe, expect, it } from 'vitest';
import {
  monteCarlo,
  mulberry32,
  quantileSorted,
  sampleRange3,
  sumP50P90,
  triangularQuantile,
} from './montecarlo';
import type { Range3, VarError } from './types';

describe('ГСЧ и выборка', () => {
  it('mulberry32 детерминирован по seed и лежит в [0,1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(Array.from({ length: 1000 }, () => b())).toEqual(xs);
    expect(c()).not.toBe(xs[0]);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('вырожденные: все три равны → это число', () => {
    expect(sampleRange3({ best: 7, typical: 7, worst: 7 }, mulberry32(1))).toBe(7);
  });

  it('typical вне [min,max] → domain; best/worst в любом порядке', () => {
    expect((sampleRange3({ best: 1, typical: 5, worst: 3 }, mulberry32(1)) as VarError).code).toBe('domain');
    const rnd = mulberry32(3);
    for (let i = 0; i < 1000; i++) {
      const v = sampleRange3({ best: 10, typical: 4, worst: 2 }, rnd) as number;
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThanOrEqual(10);
    }
  });

  it('квантиль тип 7: интерполяция', () => {
    expect(quantileSorted([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantileSorted([0, 10], 0.9)).toBe(9);
    expect(quantileSorted([], 0.5)).toBeNaN();
  });
});

describe('monteCarlo', () => {
  const r: Range3 = { best: 0, typical: 2, worst: 10 };

  it('детерминирован по seed; другой seed — другой результат', () => {
    const f = (x: Record<string, number>) => x.a + x.b;
    const inp = { a: r, b: { best: 1, typical: 1, worst: 3 } };
    const one = monteCarlo(inp, f, { seed: 7 });
    expect(monteCarlo(inp, f, { seed: 7 })).toEqual(one);
    expect(monteCarlo(inp, f, { seed: 8 }).p50).not.toBe(one.p50);
    // the order of object keys does not matter
    expect(monteCarlo({ b: inp.b, a: inp.a }, f, { seed: 7 })).toEqual(one);
    expect(one.n).toBe(5000);
  });

  it('P50/P90 треугольного совпадают с аналитикой', () => {
    // analytics for a=0, c=2, b=10: F(c)=0.2;
    //   P50 = 10 − √(0.5·10·8) = 10 − √40 ≈ 3.6754
    //   P90 = 10 − √(0.1·10·8) = 10 − √8  ≈ 7.1716
    const p50 = 10 - Math.sqrt(40);
    const p90 = 10 - Math.sqrt(8);
    expect(triangularQuantile(r, 0.5)).toBeCloseTo(p50, 12);
    expect(triangularQuantile(r, 0.9)).toBeCloseTo(p90, 12);
    const res = monteCarlo({ a: r }, (x) => x.a, { n: 20000, seed: 11 });
    expect(Math.abs(res.p50 - p50)).toBeLessThan(0.08);
    expect(Math.abs(res.p90 - p90)).toBeLessThan(0.08);
    expect(Math.abs(res.mean - 4)).toBeLessThan(0.05); // (0+2+10)/3
    expect(res.failed).toBe(0);
  });

  it('ошибки выборок считаются в failed', () => {
    const res = monteCarlo(
      { a: { best: 0, typical: 5, worst: 10 } },
      (x) => (x.a < 5 ? { code: 'domain', message: 'меньше пяти' } : x.a),
      { n: 4000, seed: 5 },
    );
    expect(res.failed).toBeGreaterThan(1600);
    expect(res.failed).toBeLessThan(2400);
    expect(res.p50).toBeGreaterThanOrEqual(5);
    const allBad = monteCarlo({ a: { best: 0, typical: 20, worst: 10 } }, (x) => x.a, { n: 100, seed: 1 });
    expect(allBad.failed).toBe(100);
    expect(allBad.p50).toBeNaN();
  });
});

describe('sumP50P90 — сумма по реестру', () => {
  it('P90 суммы ≤ сумма худших (худшие не складываются)', () => {
    const items: Array<Range3 | number> = [
      { best: 10, typical: 20, worst: 60 },
      { best: 5, typical: 8, worst: 30 },
      { best: 100, typical: 120, worst: 300 },
      50,
      { best: 0, typical: 1, worst: 9 },
    ];
    const s = sumP50P90(items, { seed: 3 });
    expect(s.sumWorst).toBe(60 + 30 + 300 + 50 + 9);
    expect(s.p90).toBeLessThan(s.sumWorst);
    expect(s.p50).toBeLessThan(s.p90);
    // P90 of a sum and the sum of the items' P90 are different things: P90 of the sum is smaller
    const sumOfP90 = items.reduce<number>(
      (acc, it) => acc + (typeof it === 'number' ? it : triangularQuantile(it, 0.9)),
      0,
    );
    expect(s.p90).toBeLessThan(sumOfP90);
  });
});
