import { describe, it, expect } from 'vitest';
import { spearman, ranks, brierScore, calibration } from './stats.js';

describe('ranks: дробные ранги с усреднением связок', () => {
  it('без связок — 1..n', () => {
    expect(ranks([10, 30, 20])).toEqual([1, 3, 2]);
  });
  it('связки усредняются', () => {
    // [5,5,9] → ranks of the first two = (1+2)/2 = 1.5, the third = 3
    expect(ranks([5, 5, 9])).toEqual([1.5, 1.5, 3]);
  });
});

describe('spearman: ранговая корреляция', () => {
  it('монотонно возрастающая связь → +1', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1, 10);
  });
  it('монотонно убывающая → −1', () => {
    expect(spearman([1, 2, 3, 4], [40, 30, 20, 10])).toBeCloseTo(-1, 10);
  });
  it('нелинейная, но монотонная связь → +1 (ловит ранг, не линию)', () => {
    expect(spearman([1, 2, 3, 4], [1, 4, 9, 16])).toBeCloseTo(1, 10);
  });
  it('перестановка среднего порядка < 1', () => {
    // true order [1,2,3,4], the player swapped 2↔3
    const r = spearman([1, 2, 3, 4], [1, 3, 2, 4]);
    expect(r).toBeLessThan(1);
    expect(r).toBeGreaterThan(0.5);
  });
  it('нет разброса рангов → 0', () => {
    expect(spearman([1, 2, 3], [5, 5, 5])).toBe(0);
  });
});

describe('brierScore', () => {
  it('идеальные уверенные прогнозы → 0', () => {
    expect(brierScore([1, 0, 1], [1, 0, 1])).toBeCloseTo(0, 12);
  });
  it('«монетка» 0.5 → 0.25', () => {
    expect(brierScore([0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0])).toBeCloseTo(0.25, 12);
  });
  it('уверенно и НЕВЕРНО → 1 (максимальный штраф)', () => {
    expect(brierScore([1, 0], [0, 1])).toBeCloseTo(1, 12);
  });
  it('принимает boolean-исходы', () => {
    expect(brierScore([1, 0], [true, false])).toBeCloseTo(0, 12);
  });
});

describe('calibration: номинал в биномиальном CI покрытия', () => {
  it('идеальное покрытие 8/10 при номинале 0.8 → ok', () => {
    const v = calibration(8, 10, 0.8);
    expect(v.coverage).toBeCloseTo(0.8, 10);
    expect(v.ok).toBe(true);
  });
  it('переуверенность 2/10 при номинале 0.8 → НЕ ok', () => {
    const v = calibration(2, 10, 0.8);
    expect(v.ok).toBe(false);
    expect(v.coverage).toBeCloseTo(0.2, 10);
  });
  it('малая выборка не наказывается зря (широкий CI)', () => {
    // 2/3 at a nominal 0.8: the CI is wide, the nominal is inside → ok
    expect(calibration(2, 3, 0.8).ok).toBe(true);
  });
  it('n=0 бросает', () => {
    expect(() => calibration(0, 0, 0.8)).toThrow();
  });
});
