import { describe, it, expect } from 'vitest';
import {
  lag1Autocorrelation, effectiveSampleSize, checkAutocorrelation, estimateServiceTime,
} from './inference.js';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function normalStream(seed: number): () => number {
  const rng = mulberry32(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    const u = Math.max(1e-12, rng()), v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}

/** AR(1): x = mu + phi(x_prev - mu) + eps. Истинное среднее = mu при любом phi. */
function ar1(seed: number, n: number, mu: number, phi: number, sd: number): number[] {
  const next = normalStream(seed);
  const out: number[] = [];
  let x = mu;
  for (let i = 0; i < n; i++) {
    x = mu + phi * (x - mu) + sd * next();
    out.push(x);
  }
  return out;
}

const coverage = (phi: number, trials = 400, n = 200): number => {
  const MU = 10, SD = 2;
  let covered = 0;
  for (let t = 0; t < trials; t++) {
    const est = estimateServiceTime(ar1(1000 + t * 7, n, MU, phi, SD));
    if (est.ci.lo <= MU && MU <= est.ci.hi) covered++;
  }
  return covered / trials;
};

describe('Ф40/аудит v5: автокоррелированные наблюдения ломают покрытие интервала', () => {
  /**
   * Дыра, которую нашёл аудит ресёрча: t-интервал и бутстрап предполагают
   * НЕЗАВИСИМЫЕ наблюдения, а логи реальных систем такими не бывают. Ниже —
   * ЗАМЕР, а не опасение.
   */
  it('ЗАМЕР: покрытие 95%-интервала падает с 96% до 51% с ростом автокорреляции', () => {
    expect(coverage(0)).toBeGreaterThan(0.92);    // замер: 96.0% — независимые данные в порядке
    expect(coverage(0.3)).toBeLessThan(0.90);     // замер: 84.8%
    expect(coverage(0.6)).toBeLessThan(0.75);     // замер: 68.0%
    expect(coverage(0.8)).toBeLessThan(0.60);     // замер: 51.2% — «95%» стало монеткой
  }, 300_000);

  it('детектор ловит то, что ломает покрытие, и молчит там, где не ломает', () => {
    const clean = ar1(42, 200, 10, 0, 2);
    const dirty = ar1(42, 200, 10, 0.6, 2);
    expect(checkAutocorrelation(clean, 'τ')).toBeNull();
    const d = checkAutocorrelation(dirty, 'τ')!;
    expect(d).not.toBeNull();
    expect(d.code).toBe('autocorrelated');
    expect(d.level).toBe('stop');
    expect(d.message).toMatch(/автокоррелированы/);
    // сообщение обязано нести ЧИСЛА, с которыми можно спорить
    expect(d.message).toMatch(/r₁=0\.[0-9]{2}/);
    expect(d.message).toMatch(/у́же реального/);
    expect(d.message).toMatch(/независимых/);
  });

  it('r₁ считается верно: проверка на конструкциях с известным ответом', () => {
    // строго чередующийся ряд → сильная ОТРИЦАТЕЛЬНАЯ корреляция
    const alt = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? 1 : -1));
    expect(lag1Autocorrelation(alt)).toBeLessThan(-0.9);
    // монотонный ряд → сильная положительная
    const ramp = Array.from({ length: 100 }, (_, i) => i);
    expect(lag1Autocorrelation(ramp)).toBeGreaterThan(0.9);
    // константа → корреляции нет (и деления на ноль тоже)
    expect(lag1Autocorrelation(new Array(50).fill(7))).toBe(0);
    expect(lag1Autocorrelation([1, 2])).toBe(0);
  });

  it('эффективный размер выборки: 200 при r₁=0.6 — это как 50 независимых', () => {
    expect(effectiveSampleSize(200, 0.6)).toBeCloseTo(50, 6);
    expect(effectiveSampleSize(200, 0)).toBe(200);
    // отрицательная корреляция НЕ засчитывается как бонус — остаёмся консервативны
    expect(effectiveSampleSize(200, -0.5)).toBe(200);
    expect(effectiveSampleSize(200, 0.999)).toBeGreaterThanOrEqual(2);
  });

  it('на коротком ряде детектор молчит: там сама оценка r₁ — шум', () => {
    expect(checkAutocorrelation(ar1(1, 15, 10, 0.8, 2), 'τ')).toBeNull();
  });

  it('слабая корреляция — предупреждение, сильная — стоп', () => {
    const weak = checkAutocorrelation(ar1(7, 400, 10, 0.15, 2), 'τ');
    if (weak) expect(weak.level).toBe('warn');
    expect(checkAutocorrelation(ar1(7, 400, 10, 0.7, 2), 'τ')!.level).toBe('stop');
  });
});
