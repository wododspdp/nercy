/**
 * CUSUM of the twin. The judge is an INDEPENDENT N(0, 1) stream (a different seed than the threshold Monte Carlo):
 * the share of families with a false alarm ≈ α, and a 1 σ shift is caught within a handful of points.
 */
import { describe, it, expect } from 'vitest';
import { changePointMle, cusumDetect, cusumMax, cusumNullP, cusumPath, cusumThreshold, normalStream, perSeriesAlpha, CUSUM_K } from './cusum.js';

describe('U3-П8: CUSUM — суммы и тревога', () => {
  it('путь по определению Пейджа; null не двигает суммы', () => {
    expect(cusumPath([1, null, 1, -3], 0.5)).toEqual([{ up: 0.5, down: 0 }, { up: 0.5, down: 0 }, { up: 1, down: 0 }, { up: 0, down: 2.5 }]);
    expect(cusumMax([1, null, 1, -3], 0.5)).toBe(2.5);
  });
  it('тревога: первое окно над порогом; начало — после последнего нуля; направление', () => {
    const z = [0, 0, -1, 2, 2, 2, 2];
    const a = cusumDetect(z, 4)!;
    expect(a).toMatchObject({ dir: 'up', from: 3, at: 5 }); // sums: 0,0,0,1.5,3,4.5 → alarm in window 5
    expect(cusumDetect(z.map((x) => -x), 4)).toMatchObject({ dir: 'down', from: 3, at: 5 });
    expect(cusumDetect([0, 0, 0], 4)).toBeNull();
  });
  it('Шидак: α₁ на ряд из общей α', () => {
    expect(perSeriesAlpha(0.05, 1)).toBeCloseTo(0.05, 12);
    expect(1 - Math.pow(1 - perSeriesAlpha(0.05, 6), 6)).toBeCloseTo(0.05, 12);
  });
  it('порог растёт с длиной журнала и строже при меньшей α; p-значение монотонно', () => {
    expect(cusumThreshold(40, 0.01)).toBeGreaterThan(cusumThreshold(10, 0.01));
    expect(cusumThreshold(20, 0.001)).toBeGreaterThan(cusumThreshold(20, 0.05));
    expect(cusumNullP(20, 1)).toBeGreaterThan(cusumNullP(20, 3));
    expect(cusumNullP(20, 1e9)).toBeGreaterThan(0);
  });
});

describe('U3-П8: CUSUM — ложные тревоги и задержка на независимой синтетике', () => {
  const M = 6; const T = 20; const alpha = 0.05; const FAM = 3000;
  const h = cusumThreshold(T, perSeriesAlpha(alpha, M));
  it(`стационарный ряд: доля семейств (${M} рядов × ${T} точек) с ложной тревогой ≈ α = ${alpha}`, () => {
    const g = normalStream(777);
    let fa = 0;
    for (let f = 0; f < FAM; f++) {
      let any = false;
      for (let s = 0; s < M; s++) { const z = Array.from({ length: T }, () => g()); if (cusumDetect(z, h) !== null) any = true; }
      if (any) fa++;
    }
    const rate = fa / FAM; // SE ≈ 0,004
    expect(rate).toBeLessThanOrEqual(alpha + 0.012);
    expect(rate).toBeGreaterThanOrEqual(alpha - 0.02); // not "over-cautious down to zero"
  });
  // measured (seed 4242, 1000 series, h for α = 5 % over 6 series): 1 σ within 12 points — 64 %, within 32 — 98 %
  // (median 12); 1.5 σ — 98 % (median 6); 2 σ — 99.8 % (median 4, p90 — 6). Shift start — median exactly 8.
  const delays = (T2: number, shift: number) => {
    const h2 = cusumThreshold(T2, perSeriesAlpha(alpha, M));
    const g = normalStream(4242);
    const d: number[] = []; const froms: number[] = []; let caught = 0; const N = 1000;
    for (let i = 0; i < N; i++) {
      const z = Array.from({ length: T2 }, (_x, t) => g() + (t >= 8 ? shift : 0));
      const a = cusumDetect(z, h2);
      if (a !== null && a.at >= 8) { caught++; d.push(a.at - 8 + 1); froms.push(a.from); }
    }
    d.sort((x, y) => x - y); froms.sort((x, y) => x - y);
    return { caught: caught / N, med: d[d.length >> 1]!, p90: d[Math.floor(d.length * 0.9)]!, fromMed: froms[froms.length >> 1]! };
  };
  it('сдвиг на 2 σ с точки 8 (T = 20): ловится в ≥ 99 %, медиана задержки ≤ 4, 90 % — за ≤ 6 точек; начало — 8', () => {
    const r = delays(20, 2);
    expect(r.caught).toBeGreaterThanOrEqual(0.99);
    expect(r.med).toBeLessThanOrEqual(4); expect(r.p90).toBeLessThanOrEqual(6);
    expect(r.fromMed).toBe(8);
  });
  it('сдвиг на 1 σ: за 12 точек — меньшинство не поймано (честная мощность), за 32 точки — ≥ 95 %', () => {
    const short = delays(20, 1); const long = delays(40, 1);
    expect(short.caught).toBeGreaterThan(0.5); expect(short.caught).toBeLessThan(0.8);
    expect(long.caught).toBeGreaterThanOrEqual(0.95); expect(long.med).toBeLessThanOrEqual(13);
    expect(CUSUM_K).toBe(0.5);
  });
});

describe('U3-П8: начало сдвига по всему ряду', () => {
  it('ОМП: ступень с точки 8 — 8; шумный «ранний ноль» Пейджа не тянет оценку назад', () => {
    const z = [0, 0, 0.8, 0.9, 0.7, 0.6, 0.5, 0.6, 2, 2, 2, 2, 2];
    expect(changePointMle(z, 12, 'up')).toBe(8);
    expect(cusumDetect(z, 3)!.from).toBe(2); // Page: the sum has not been reset to zero since point 2
    expect(changePointMle(z.map((x) => -x), 12, 'down')).toBe(8);
    expect(changePointMle(z, 5, 'up')).toBeLessThanOrEqual(5); // no later than the alarm
  });
});
