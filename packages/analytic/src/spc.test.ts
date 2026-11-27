import { describe, it, expect } from 'vitest';
import { E2, D4, xmrLimits, normCdf, dpmoFromSigma, sigmaFromDpmo } from './spc.js';
import { errorBudget, availabilityFromMtbf } from './sre.js';
import { mape, smape } from './accuracy.js';
import { normInv } from './newsvendor.js';
import { checkExact, checkAnalytic } from './tolerance.js';

/**
 * Validation of SPC / Six Sigma / SRE / forecast accuracy against EXTERNAL
 * anchors (in the style of textbook-tables.test.ts): published tables (the
 * MoreSteam conversion table, z-tables), an independent second route (Acklam
 * normInv ↔ Hart normCdf), hand-worked examples plus mutation repros for the
 * constants and formulas.
 */

describe('normCdf (Hart/West): z-таблица + независимый маршрут через normInv (Acklam)', () => {
  it('якоря z-таблицы: Φ(0)=0.5, Φ(1.959964)=0.975, Φ(−1.281552)=0.10', () => {
    expect(checkExact(normCdf(0), 0.5).ok).toBe(true);
    expect(checkExact(normCdf(1.959964), 0.975, 1e-6).ok).toBe(true);
    expect(checkExact(normCdf(-1.281552), 0.1, 1e-6).ok).toBe(true);
  });
  it('симметрия: Φ(z) + Φ(−z) = 1 (тождество, точно)', () => {
    for (const z of [0.3, 1, 2.5, 4.5, 6] as const) {
      expect(checkExact(normCdf(z) + normCdf(-z), 1).ok).toBe(true);
    }
  });
  it('перекрёстно с normInv (Acklam, ДРУГОЙ алгоритм): Φ(Φ⁻¹(p)) = p с точностью ≤1e-7', () => {
    for (const p of [0.001, 0.025, 0.1, 0.5, 0.9, 0.975, 0.999] as const) {
      expect(Math.abs(normCdf(normInv(p)) - p)).toBeLessThanOrEqual(1e-7);
    }
  });
  it('дальние хвосты (критично для DPMO): Φ(−4.5)=3.39767e-6, Φ(−6)=9.86588e-10', () => {
    // a polynomial A&S approximation with absolute error ~1e-7 would LIE here —
    // we check the RELATIVE accuracy of the tail (external table values).
    expect(checkAnalytic(normCdf(-4.5), 3.3976731e-6, 1e-4).ok).toBe(true);
    expect(checkAnalytic(normCdf(-6), 9.8658765e-10, 1e-4).ok).toBe(true);
  });
});

describe('Six Sigma: DPMO ↔ sigma level (MoreSteam conversion table, сдвиг 1.5σ)', () => {
  const table: Array<[sigma: number, dpmo: number, tol: number]> = [
    [6, 3.4, 0.05],
    [5, 233, 1],
    [4, 6210, 10],
    [3, 66807, 10],
  ];
  for (const [sigma, dpmo, tol] of table) {
    it(`dpmoFromSigma(${sigma}) = ${dpmoFromSigma(sigma).toFixed(3)} ≈ ${dpmo} (±${tol})`, () => {
      expect(Math.abs(dpmoFromSigma(sigma) - dpmo)).toBeLessThanOrEqual(tol);
    });
  }
  it('КАВЕРЗА корпуса: «чистые» 6σ БЕЗ сдвига ≈ 0.002 DPMO (Coskun & Ialongo), не 3.4', () => {
    // both tails: 2·Φ(−6)·1e6 = 0.0019732
    expect(Math.abs(dpmoFromSigma(6, 0) - 0.002)).toBeLessThanOrEqual(1e-4);
    // the 1.5σ shift is a convention: it inflates DPMO by ~3 orders of magnitude
    expect(dpmoFromSigma(6) / dpmoFromSigma(6, 0)).toBeGreaterThan(1000);
  });
  it('монотонность: DPMO строго убывает по sigma', () => {
    expect(dpmoFromSigma(3)).toBeGreaterThan(dpmoFromSigma(4));
    expect(dpmoFromSigma(4)).toBeGreaterThan(dpmoFromSigma(5));
    expect(dpmoFromSigma(5)).toBeGreaterThan(dpmoFromSigma(6));
  });
  it('sigmaFromDpmo — обратная: круговой прогон sigma→dpmo→sigma (1e-9)', () => {
    for (const s of [2, 3, 4.5, 6] as const) {
      expect(checkExact(sigmaFromDpmo(dpmoFromSigma(s)), s, 1e-9).ok).toBe(true);
    }
  });
  it('sigmaFromDpmo по табличным DPMO: 3.4→6.0, 233→5.0, 66807→3.0 (±0.01)', () => {
    expect(Math.abs(sigmaFromDpmo(3.4) - 6)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(sigmaFromDpmo(233) - 5)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(sigmaFromDpmo(66807) - 3)).toBeLessThanOrEqual(0.01);
  });
  it('guard: dpmo вне (0, 1e6) → throw', () => {
    expect(() => sigmaFromDpmo(0)).toThrow();
    expect(() => sigmaFromDpmo(1e6)).toThrow();
    expect(() => dpmoFromSigma(-1)).toThrow();
  });
});

describe('XmR (Wheeler): ручной пример + мутация-репро констант', () => {
  // values = [10, 12, 11, 13]: X̄ = 11.5; mR = |2|,|1|,|2| → mR̄ = 5/3.
  const r = xmrLimits([10, 12, 11, 13]);
  it('X̄ = 11.5, mR̄ = 5/3 (ручной расчёт)', () => {
    expect(checkExact(r.xBar, 11.5).ok).toBe(true);
    expect(checkExact(r.mrBar, 5 / 3).ok).toBe(true);
  });
  it('UCL = X̄ + 2.66·mR̄ = 15.93333; LCL = 7.06667; mR-UCL = 3.268·mR̄ = 5.44667', () => {
    expect(checkExact(r.ucl, 11.5 + 2.66 * (5 / 3)).ok).toBe(true);
    expect(checkExact(r.lcl, 11.5 - 2.66 * (5 / 3)).ok).toBe(true);
    expect(checkExact(r.mrUcl, 3.268 * (5 / 3)).ok).toBe(true);
  });
  it('ТОЖДЕСТВО (точно): UCL − X̄ == 2.66·mR̄ и UCL−LCL == 2·2.66·mR̄', () => {
    expect(r.ucl - r.xBar).toBe(2.66 * r.mrBar);
    expect(checkExact(r.ucl - r.lcl, 2 * 2.66 * r.mrBar).ok).toBe(true);
  });
  it('МУТАЦИЯ-РЕПРО: опечатка в константах Уилера сразу валит тест', () => {
    expect(E2).toBe(2.66);   // = 3/d2, d2 = 1.128 at n=2 (reference corpus §2.12)
    expect(D4).toBe(3.268);
    // check against the definition E2 = 3/d2 (independent route, table rounding)
    expect(Math.abs(E2 - 3 / 1.128)).toBeLessThanOrEqual(0.001);
  });
  it('константный ряд: mR̄=0 → все пределы схлопываются в X̄', () => {
    const c = xmrLimits([7, 7, 7]);
    expect(c.mrBar).toBe(0);
    expect(c.ucl).toBe(7);
    expect(c.lcl).toBe(7);
    expect(c.mrUcl).toBe(0);
  });
  it('guard: < 2 точек → throw', () => {
    expect(() => xmrLimits([1])).toThrow();
    expect(() => xmrLimits([])).toThrow();
  });
});

describe('MAPE / sMAPE (корпус 2.11)', () => {
  it('MAPE: y=100, ŷ=110 → 10%; НЕ симметрична (y=110, ŷ=100 → 9.0909%)', () => {
    expect(checkExact(mape([100], [110]), 10).ok).toBe(true);
    expect(checkExact(mape([110], [100]), 1000 / 110).ok).toBe(true); // 9.0909…
  });
  it('sMAPE: y=100, ŷ=110 → 2·10/210·100 = 9.52381%', () => {
    expect(checkExact(smape([100], [110]), 2000 / 210).ok).toBe(true);
  });
  it('sMAPE СИММЕТРИЧНА: smape(y,ŷ) == smape(ŷ,y) (точно, на нескольких парах)', () => {
    const a = [100, 50, 80];
    const f = [110, 40, 100];
    expect(smape(a, f)).toBe(smape(f, a));
    expect(mape(a, f)).not.toBe(mape(f, a)); // while MAPE is not (contrast)
  });
  it('идеальный прогноз → обе метрики 0; потолок sMAPE = 200 (y>0, ŷ=0)', () => {
    expect(mape([5, 10], [5, 10])).toBe(0);
    expect(smape([5, 10], [5, 10])).toBe(0);
    expect(checkExact(smape([5], [0]), 200).ok).toBe(true);
  });
  it('вырожденные входы: y=0 → MAPE=NaN; пустые ряды → NaN; sMAPE(0,0)=0', () => {
    expect(Number.isNaN(mape([0], [1]))).toBe(true);
    expect(Number.isNaN(mape([], []))).toBe(true);
    expect(Number.isNaN(smape([], []))).toBe(true);
    expect(smape([0], [0])).toBe(0);
  });
});

describe('SRE (корпус 2.15): error budget + availability', () => {
  it('errorBudget(0.999) = 0.001; errorBudget(0.99) = 0.01', () => {
    expect(checkExact(errorBudget(0.999), 0.001).ok).toBe(true);
    expect(checkExact(errorBudget(0.99), 0.01).ok).toBe(true);
  });
  it('availability = MTBF/(MTBF+MTTR): 999/(999+1) = 0.999; 99/(99+1) = 0.99', () => {
    expect(checkExact(availabilityFromMtbf(999, 1), 0.999).ok).toBe(true);
    expect(checkExact(availabilityFromMtbf(99, 1), 0.99).ok).toBe(true);
  });
  it('связка: errorBudget(availability) = MTTR/(MTBF+MTTR) (тождество)', () => {
    expect(checkExact(errorBudget(availabilityFromMtbf(99, 1)), 1 / 100).ok).toBe(true);
  });
  it('MTTR=0 → availability=1; guards: slo вне [0,1] / mtbf≤0 → throw', () => {
    expect(availabilityFromMtbf(5, 0)).toBe(1);
    expect(() => errorBudget(1.1)).toThrow();
    expect(() => errorBudget(-0.1)).toThrow();
    expect(() => availabilityFromMtbf(0, 1)).toThrow();
    expect(() => availabilityFromMtbf(10, -1)).toThrow();
  });
});
