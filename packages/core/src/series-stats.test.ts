/**
 * Tests for transient statistics.
 *
 * ⚠ ANTI-CIRCULARITY. No quantity here is checked against a number computed
 * BY ITSELF. The routes are independent:
 *   • autocorrelation — processes with KNOWN autocorrelation (white noise → 0,
 *     deterministic periodicity → peaks, AR(1) with φ → φ^k) plus a check of lag 1 against
 *     a FOREIGN implementation, `lag1Autocorrelation` from `@ops/analytic`;
 *   • overload share and peaks — series computed BY HAND on paper.
 */
import { describe, it, expect } from 'vitest';
import {
  utilizationSeries, pointSeries, timeAverage, overloadStats, autocorrelation,
  autocorrSummary, equalStepValues, type LoadPoint,
} from './series-stats.js';
import type { SeriesPoint } from './sim.js';
import { mulberry32 } from './rng.js';
import { lag1Autocorrelation } from '@ops/analytic';

/** A series of given values with step 1 — a "paper" input. */
const ramp = (values: number[], step = 1): LoadPoint[] =>
  values.map((value, i) => ({ t: i * step, dt: step, value }));

/** Standard normal via Box–Muller: white noise SPECIFICALLY is needed. */
function whiteNoise(n: number, seed: number): number[] {
  const rng = mulberry32(seed);
  const out: number[] = [];
  while (out.length < n) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1));
    out.push(r * Math.cos(2 * Math.PI * u2));
    if (out.length < n) out.push(r * Math.sin(2 * Math.PI * u2));
  }
  return out;
}

/** AR(1): x_t = φ·x_{t−1} + ε. Theory: ρ_k = φ^k. */
function ar1(n: number, phi: number, seed: number): number[] {
  const eps = whiteNoise(n, seed);
  const out: number[] = [];
  let x = 0;
  for (let i = 0; i < n; i++) {
    x = phi * x + eps[i]!;
    out.push(x);
  }
  return out;
}

describe('Ф51-Б5: автокорреляция — процессы с ИЗВЕСТНЫМ ответом', () => {
  it('белый шум: r₁ и все лаги внутри полосы шума ±2/√n', () => {
    const xs = whiteNoise(4_000, 20260805);
    const acf = autocorrelation(xs, 20);
    const noise = 2 / Math.sqrt(xs.length);
    expect(acf[0]).toBe(1);
    for (let k = 1; k <= 20; k++) {
      expect(Math.abs(acf[k]!)).toBeLessThan(noise);
    }
    // NUMBER: the maximum over 20 lags
    const worst = Math.max(...acf.slice(1).map(Math.abs));
    expect(worst).toBeLessThan(0.032); // noise threshold = 0.0316
  });

  it('детерминированная периодика: пики РОВНО на кратных периоду', () => {
    // a cosine with period 12: theory gives ρ_k = cos(2πk/12)
    const period = 12;
    const xs = Array.from({ length: 1_200 }, (_, i) => Math.cos((2 * Math.PI * i) / period));
    const acf = autocorrelation(xs, 24);
    for (const k of [12, 24]) expect(acf[k]!).toBeGreaterThan(0.95); // maximum at the period
    for (const k of [6, 18]) expect(acf[k]!).toBeLessThan(-0.95); // antiphase
    expect(acf[3]!).toBeCloseTo(Math.cos((2 * Math.PI * 3) / period), 2); // ≈ 0
  });

  it('AR(1): ρ_k = φ^k — внешняя теорема, а не наш же счёт', () => {
    const phi = 0.8;
    const xs = ar1(60_000, phi, 424242);
    const acf = autocorrelation(xs, 6);
    for (let k = 1; k <= 6; k++) {
      expect(acf[k]!).toBeCloseTo(phi ** k, 1);
    }
    // NUMBER: measured r₁ against the theoretical 0.8
    expect(Math.abs(acf[1]! - phi)).toBeLessThan(0.02);
  });

  it('лаг 1 совпадает с ЧУЖОЙ реализацией из @ops/analytic (побитово)', () => {
    for (const seed of [1, 7, 99]) {
      const xs = ar1(3_000, 0.6, seed);
      expect(autocorrelation(xs, 3)[1]!).toBe(lag1Autocorrelation(xs));
    }
  });

  it('постоянный ряд: нулевая корреляция, а не выдуманная единица', () => {
    const acf = autocorrelation(new Array<number>(100).fill(5), 3);
    expect(acf[0]).toBe(1);
    expect(acf[1]).toBe(0);
  });
});

describe('Ф51-Б5: сводка автокорреляции честна про разрешение и про интервал', () => {
  it('хвостовой бакет другой длины ОТБРАСЫВАЕТСЯ и об этом сообщается', () => {
    const pts: LoadPoint[] = [...ramp([1, 2, 3, 4]), { t: 4, dt: 0.3, value: 9 }];
    const { values, step, dropped } = equalStepValues(pts);
    expect(values).toEqual([1, 2, 3, 4]);
    expect(step).toBe(1);
    expect(dropped).toBe(1);
    expect(autocorrSummary(pts).n).toBe(4);
    expect(autocorrSummary(pts).dropped).toBe(1);
  });

  it('на AR(1) эффективное n падает предсказуемо: τ ≈ (1+φ)/(1−φ)', () => {
    const phi = 0.8;
    const s = autocorrSummary(ramp(ar1(20_000, phi, 5)), 200);
    // the external formula for the integrated time of AR(1): (1+φ)/(1−φ) = 9
    expect(s.tau).toBeGreaterThan(7);
    expect(s.tau).toBeLessThan(11);
    expect(s.effectiveN).toBeLessThan(s.n / 7);
    expect(s.ciWidening).toBeGreaterThan(2.6); // √9 = 3
  });

  it('на белом шуме τ ≈ 1 и интервал не расширяется', () => {
    const s = autocorrSummary(ramp(whiteNoise(5_000, 31337)), 100);
    expect(s.tau).toBeLessThan(1.3);
    expect(s.ciWidening).toBeLessThan(1.15);
    expect(s.memoryLag).toBe(1); // forgets instantly
  });
});

describe('Ф51-Б5: перегруз и пики — ряд, посчитанный руками', () => {
  /** 10 buckets of 1: three in a row above 0.9, then a dip, then two above. */
  const hand = ramp([0.5, 0.95, 1.2, 1.0, 0.4, 0.4, 0.4, 0.91, 1.5, 0.2]);

  it('доля времени в перегрузе = 5/10, эпизодов два', () => {
    const s = overloadStats(hand, 0.9);
    expect(s.time).toBe(5);
    expect(s.total).toBe(10);
    expect(s.share).toBe(0.5);
    expect(s.episodes.length).toBe(2);
  });

  it('длительность и глубина пиков названы отдельно', () => {
    const s = overloadStats(hand, 0.9);
    expect(s.longest!.duration).toBe(3);
    expect(s.longest!.depth).toBeCloseTo(1.2, 12);
    expect(s.deepest!.depth).toBeCloseTo(1.5, 12);
    expect(s.deepest!.duration).toBe(2); // the deepest is NOT the longest
    // excess area: (0.05+0.3+0.1)·1 = 0.45 versus (0.01+0.6)·1 = 0.61
    expect(s.episodes[0]!.excessArea).toBeCloseTo(0.45, 12);
    expect(s.episodes[1]!.excessArea).toBeCloseTo(0.61, 12);
    expect(s.heaviest).toBe(s.episodes[1]); // the SHORT but deep one is heavier
  });

  it('среднее прячет перегруз: 0.746 против «половину времени выше 0.9»', () => {
    const s = overloadStats(hand, 0.9);
    expect(s.mean).toBeCloseTo(0.746, 12);
    expect(s.mean).toBeLessThan(0.9); // the mean says "there is slack"
    expect(s.share).toBe(0.5); // yet for half the window there was none
  });

  it('разрыв во времени РВЁТ эпизод (два прогона не склеиваются в один пик)', () => {
    const broken: LoadPoint[] = [
      { t: 0, dt: 1, value: 1.1 },
      { t: 1, dt: 1, value: 1.1 },
      { t: 100, dt: 1, value: 1.1 }, // a gap
    ];
    const s = overloadStats(broken, 0.9);
    expect(s.episodes.length).toBe(2);
    expect(s.episodes[0]!.duration).toBe(2);
    expect(s.time).toBe(3);
  });

  it('порог строгий: ровно на пороге — это НЕ перегруз', () => {
    expect(overloadStats(ramp([0.9, 0.9]), 0.9).time).toBe(0);
    expect(overloadStats(ramp([0.9000001]), 0.9).time).toBe(1);
  });

  it('бакеты разной длины взвешиваются длительностью, а не штукой', () => {
    const pts: LoadPoint[] = [
      { t: 0, dt: 9, value: 0.1 },
      { t: 9, dt: 1, value: 2.0 },
    ];
    const s = overloadStats(pts, 0.9);
    expect(s.share).toBeCloseTo(0.1, 12); // not 0.5 "one bucket out of two"
    expect(s.mean).toBeCloseTo(0.29, 12);
  });
});

describe('Ф51-Б5: ρ(t) из ряда — знаменатель и числитель названы', () => {
  const pt = (over: Partial<SeriesPoint>): SeriesPoint => ({
    t: 0, dt: 1, node: 'A', qLen: 0, busy: 0, blocked: 0, arrivals: 0, departures: 0, ...over,
  });

  it('заблокированный сервер входит в занятость (урок Ф23)', () => {
    const s = utilizationSeries([pt({ busy: 1, blocked: 3 })], 'A', 4);
    expect(s[0]!.value).toBe(1); // not 0.25 "there is slack"
  });

  it('делится на МОЩНОСТЬ МОМЕНТА, если ряд её несёт', () => {
    // headcount 7, 2 on shift: this used to give 0.239 instead of 0.915
    const s = utilizationSeries([pt({ busy: 1.83, servers: 2 })], 'A', 7);
    expect(s[0]!.value).toBeCloseTo(0.915, 12);
  });

  it('без числа приборов — ГРОМКАЯ ошибка, а не тихая единица', () => {
    expect(() => utilizationSeries([pt({ busy: 3 })], 'A')).toThrow(/не задано число приборов/);
  });

  /**
   * 🔴 "NO denominator was PASSED" and "there WAS NO capacity" are different things, and
   * the guard `!(c > 0)` did not tell them apart. A night shift (`servers: 0`, exactly the
   * "+ working day" preset) crashed series analysis, and the app has no ErrorBoundary —
   * the whole screen went down, i.e. the numbers the export is checked against did not
   * exist at all.
   */
  it('нулевая МОЩНОСТЬ — состояние системы: бакет не идёт в знаменатель', () => {
    const ночь = utilizationSeries([pt({ busy: 0, servers: 0 })], 'A', 3);
    expect(ночь).toHaveLength(0); // not a throw and not Infinity

    // a mixed day: only shift time counts, as with a person's utilization
    const сутки = utilizationSeries([
      pt({ t: 0, dt: 8, busy: 0, servers: 0 }),
      pt({ t: 8, dt: 10, busy: 1.5, servers: 3 }),
      pt({ t: 18, dt: 6, busy: 0, servers: 0 }),
    ], 'A', 3);
    expect(сутки).toHaveLength(1);
    expect(сутки[0]!.value).toBeCloseTo(0.5, 12);

    // 🔴 and finishing service into a zero shift does not give infinity
    expect(utilizationSeries([pt({ busy: 0.4, servers: 0 })], 'A', 3)).toHaveLength(0);
  });

  it('pointSeries и timeAverage дают то же взвешенное среднее, что и агрегат', () => {
    const series = [pt({ t: 0, dt: 3, qLen: 2 }), pt({ t: 3, dt: 1, qLen: 10 })];
    const q = pointSeries(series, 'A', (p) => p.qLen);
    expect(timeAverage(q)).toBeCloseTo((2 * 3 + 10) / 4, 12);
  });
});
