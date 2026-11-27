import { describe, it, expect } from 'vitest';
import {
  expectedAttempts,
  retryLoadFactor,
  dlqShare,
  successShareByAttempt,
  effectiveRho,
  meanBackoffOfAttempt,
  expectedBackoffTime,
} from './retry.js';

/**
 * Анти-циркулярность (железное правило Ф6): каждую формулу проверяем ВТОРЫМ маршрутом —
 * реализация идёт через хвостовую сумму `Σ P(N ≥ k)`, тест — через определение `Σ k·P(N = k)`.
 */
function expectedAttemptsByDefinition(p: number, m: number): number {
  // N = min(G, m): при k < m — успех ровно на k-й (p^(k-1)(1−p)); при k = m — весь остаток p^(m-1)
  let e = 0;
  for (let k = 1; k <= m - 1; k++) e += k * Math.pow(p, k - 1) * (1 - p);
  e += m * Math.pow(p, m - 1);
  return e;
}

describe('Ф29 retry: замкнутые формы', () => {
  it('E[N] совпадает с прямым определением Σ k·P(N=k) (не сама с собой)', () => {
    for (const p of [0, 0.05, 0.2, 0.25, 0.5, 0.8]) {
      for (const m of [1, 2, 3, 5, 10]) {
        expect(expectedAttempts(p, m)).toBeCloseTo(expectedAttemptsByDefinition(p, m), 12);
      }
    }
  });

  it('ручные числа: p=0.25, m=3 → E[N]=1.3125, DLQ=0.015625', () => {
    expect(expectedAttempts(0.25, 3)).toBeCloseTo(1.3125, 12);
    expect(dlqShare(0.25, 3)).toBeCloseTo(0.015625, 12);
    // 1 + 0.25 + 0.0625 = 1.3125 — сумма вероятностей дойти до 1-й, 2-й и 3-й попытки
    expect(1 + 0.25 + 0.0625).toBeCloseTo(expectedAttempts(0.25, 3), 12);
  });

  it('распределение успеха по попыткам + DLQ = полная группа событий', () => {
    for (const p of [0.05, 0.25, 0.5]) {
      for (const m of [1, 3, 6]) {
        const shares = successShareByAttempt(p, m);
        expect(shares).toHaveLength(m);
        const sum = shares.reduce((a, b) => a + b, 0);
        expect(sum + dlqShare(p, m)).toBeCloseTo(1, 12);
      }
    }
  });

  it('без отказов повторов нет: p=0 → E[N]=1, DLQ=0', () => {
    expect(expectedAttempts(0, 5)).toBe(1);
    expect(dlqShare(0, 5)).toBe(0);
    expect(retryLoadFactor(0, 5)).toBe(1);
  });

  it('бесконечные попытки стремятся к 1/(1−p) — но конечные ВСЕГДА меньше', () => {
    const p = 0.25;
    expect(expectedAttempts(p, 40)).toBeCloseTo(1 / (1 - p), 10);
    // конечный лимит попыток режет нагрузку — и рождает DLQ; это не одно и то же с 1/(1−p)
    expect(expectedAttempts(p, 2)).toBeLessThan(1 / (1 - p));
  });

  it('наивная λ занижает загрузку ровно в E[N] раз', () => {
    // λ=0.75, μ=1, c=1: наивный ρ=0.75 «безопасен», а при 25% отказов система на грани
    const r = effectiveRho(0.75, 1, 1, 0.25, 40);
    expect(r.naive).toBeCloseTo(0.75, 12);
    expect(r.ratio).toBeCloseTo(1 / 0.75, 6);
    expect(r.effective).toBeCloseTo(1.0, 6); // ρ_эфф = 1 — перегрузка там, где наивный расчёт обещает запас 25%
  });

  it('backoff: const/expo/cap/jitter — ручные числа', () => {
    expect(meanBackoffOfAttempt({ kind: 'const', delay: 2 }, 5)).toBe(2);
    // expo base=1, factor=2: 1, 2, 4, 8 …
    expect(meanBackoffOfAttempt({ kind: 'expo', base: 1 }, 4)).toBe(8);
    expect(meanBackoffOfAttempt({ kind: 'expo', base: 1, cap: 5 }, 4)).toBe(5);
    // full jitter — равномерная на [0, capped]: среднее вдвое меньше пикового (Brooker, AWS)
    expect(meanBackoffOfAttempt({ kind: 'expo', base: 1, jitter: 'full' }, 4)).toBe(4);
  });

  it('ожидаемое время в backoff взвешено вероятностью дойти до попытки', () => {
    const p = 0.5;
    // const 2, m=3: 2·(1 + 0.5 + 0.25) = 3.5
    expect(expectedBackoffTime({ kind: 'const', delay: 2 }, p, 3)).toBeCloseTo(3.5, 12);
    // expo base=1: 1·1 + 0.5·2 + 0.25·4 = 3
    expect(expectedBackoffTime({ kind: 'expo', base: 1 }, p, 3)).toBeCloseTo(3, 12);
  });

  it('мусор на входе отбивается, а не считается', () => {
    expect(() => expectedAttempts(1, 3)).toThrow();
    expect(() => expectedAttempts(-0.1, 3)).toThrow();
    expect(() => expectedAttempts(0.5, 0)).toThrow();
    expect(() => expectedAttempts(0.5, 2.5)).toThrow();
    expect(() => effectiveRho(1, 0, 1, 0.2, 3)).toThrow();
  });
});
