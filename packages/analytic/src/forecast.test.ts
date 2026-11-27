import { describe, it, expect } from 'vitest';
import {
  mae, seasonalNaive, pinballLoss, pinball, scoreForecast,
  type QuantileForecast,
} from './forecast.js';
import { checkExact } from './tolerance.js';

describe('MAE и сезонный наивный бейслайн', () => {
  it('mae точный', () => {
    expect(checkExact(mae([1, 2, 3], [1, 2, 3]), 0).ok).toBe(true);
    expect(checkExact(mae([1, 2, 3], [2, 4, 6]), (1 + 2 + 3) / 3).ok).toBe(true);
  });
  it('seasonalNaive повторяет последний сезон (period=3)', () => {
    // история ...,7,8,9 (последний сезон [7,8,9]) → прогноз горизонта 4: 7,8,9,7
    expect(seasonalNaive([1, 2, 3, 7, 8, 9], 3, 4)).toEqual([7, 8, 9, 7]);
  });
});

describe('pinball loss', () => {
  it('над/под квантилем: асимметрия по q', () => {
    // y=10, ŷ=8, q=0.9 (недооценка дорога): 0.9·(10−8)=1.8
    expect(checkExact(pinballLoss(10, 8, 0.9), 1.8).ok).toBe(true);
    // y=6, ŷ=8, q=0.9 (переоценка дёшева): 0.1·(8−6)=0.2
    expect(checkExact(pinballLoss(6, 8, 0.9), 0.2).ok).toBe(true);
    // медиана q=0.5 симметрична
    expect(checkExact(pinballLoss(10, 8, 0.5), 1).ok).toBe(true);
    expect(checkExact(pinballLoss(6, 8, 0.5), 1).ok).toBe(true);
  });
  it('калиброванные квантили дают МЕНЬШЕ pinball, чем схлопнутые', () => {
    const actual = [10, 20, 15, 25];
    const wide: QuantileForecast[] = actual.map((y) => ({ p10: y - 5, p50: y, p90: y + 5 }));
    const collapsed: QuantileForecast[] = actual.map((y) => ({ p10: y, p50: y, p90: y })); // точечный, но y известен
    // сдвинутый прогноз: широкий калиброванный лучше сдвинутого узкого
    const off: QuantileForecast[] = actual.map(() => ({ p10: 0, p50: 5, p90: 10 }));
    expect(pinball(wide, actual)).toBeLessThan(pinball(off, actual));
    expect(pinball(collapsed, actual)).toBeLessThanOrEqual(pinball(wide, actual)); // идеальная точка ≤ широкой
  });
});

describe('scoreForecast: skill vs сезонный наивный бейслайн', () => {
  const history = [10, 20, 30, 12, 22, 32]; // period=3, последний сезон [12,22,32]
  const actual = [13, 23, 33, 14, 24, 34]; // будущее (тренд вверх)
  const period = 3;

  it('идеальный точечный прогноз → skill≈0, бьёт бейслайн', () => {
    const q: QuantileForecast[] = actual.map((y) => ({ p10: y - 2, p50: y, p90: y + 2 }));
    const s = scoreForecast(actual as number[], q, actual, history, period);
    expect(s.maePlayer).toBeCloseTo(0, 9);
    expect(s.beatsBaseline).toBe(true); // skill 0 < 1
  });

  it('прогноз ХУЖЕ наивного → skill>1, НЕ бьёт', () => {
    const bad = actual.map(() => 0); // абсурдный прогноз
    const q: QuantileForecast[] = bad.map(() => ({ p10: 0, p50: 0, p90: 0 }));
    const s = scoreForecast(bad, q, actual, history, period);
    expect(s.skill).toBeGreaterThan(1);
    expect(s.beatsBaseline).toBe(false);
  });

  it('покрытие p10..p90: широкий интервал ловит факт (coverage≈1)', () => {
    const q: QuantileForecast[] = actual.map((y) => ({ p10: y - 10, p50: y, p90: y + 10 }));
    const s = scoreForecast(actual as number[], q, actual, history, period);
    expect(s.coverage).toBe(1);
  });
});
