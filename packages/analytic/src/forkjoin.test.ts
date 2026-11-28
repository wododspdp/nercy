/**
 * Tests of the analytic layer of the join barrier.
 *
 * Discipline: NO test here checks the DES against an approximation as if it
 * were the truth. Only things with their own independent route are checked:
 *  · `H_n` — summation ↔ Euler asymptotic ↔ tabulated values;
 *  · `E[max]` — harmonic formula ↔ integral of the survival function;
 *  · the Nelson–Tantawi k=2 formula — its own limit ρ→0 (= H₂/μ) and the
 *    published multiplier range [1.375, 1.5];
 *  · the error of the harmonic approximation — the analytic solution of the boundary equation.
 */
import { describe, it, expect } from 'vitest';
import {
  harmonicNumber,
  harmonicAsymptotic,
  EULER_MASCHERONI,
  expectedMaxExponential,
  expectedMaxNumeric,
  expCdf,
  detCdf,
  lognormalCdf,
  forkJoinBounds,
  forkJoinK2MM1,
  forkJoinK2Penalty,
  parallelSpeedup,
  parallelEfficiency,
  harmonicApproxRelErrorK2,
  HARMONIC_APPROX_RHO_10PCT,
  HARMONIC_APPROX_ERROR_K2,
} from './forkjoin.js';

describe('Ф27 гармонические числа — три маршрута', () => {
  it('точные значения (табличные, независимый маршрут — рациональная арифметика)', () => {
    // H_2 = 3/2, H_3 = 11/6, H_4 = 25/12, H_5 = 137/60 — exact rational values
    expect(harmonicNumber(1)).toBe(1);
    expect(harmonicNumber(2)).toBeCloseTo(3 / 2, 15);
    expect(harmonicNumber(3)).toBeCloseTo(11 / 6, 15);
    expect(harmonicNumber(4)).toBeCloseTo(25 / 12, 15);
    expect(harmonicNumber(5)).toBeCloseTo(137 / 60, 15);
    expect(harmonicNumber(6)).toBeCloseTo(49 / 20, 15);
    expect(harmonicNumber(10)).toBeCloseTo(7381 / 2520, 15);
  });

  it('асимптотика Эйлера сходится к сумме: на n=1000 расхождение < 1e-9', () => {
    expect(Math.abs(harmonicAsymptotic(1000) - harmonicNumber(1000))).toBeLessThan(1e-9);
    expect(Math.abs(harmonicAsymptotic(100) - harmonicNumber(100))).toBeLessThan(1e-7);
  });

  it('ЗАМЕР поправил ожидание: с поправочными членами асимптотика на n=2 точна до 0.03 %', () => {
    // The initial assumption was that the asymptotic is wrong at small n. Measured: only the
    // LEADING term ln n + γ is off (−15.3 % at n=2); with the corrections 1/(2n) − 1/(12n²)
    // the error is already 0.031 %. So the asymptotic is kept as a second verification
    // ROUTE, not as a "bad approximation".
    const asym = harmonicAsymptotic(2);
    expect(asym).toBeCloseTo(1.499529512, 8);
    expect((asym - 1.5) / 1.5).toBeCloseTo(-0.000313659, 8);
    // the bare leading term — that one really is off
    const bare = Math.log(2) + EULER_MASCHERONI;
    expect((bare - 1.5) / 1.5).toBeCloseTo(-0.153091437, 7);
  });

  it('γ — опубликованное значение (OEIS A001620)', () => {
    expect(EULER_MASCHERONI).toBeCloseTo(0.57721566490153286, 15);
  });

  it('громко падает на нецелом и нулевом n', () => {
    expect(() => harmonicNumber(0)).toThrow(/целое n ≥ 1/);
    expect(() => harmonicNumber(2.5)).toThrow(/целое n ≥ 1/);
    expect(() => harmonicNumber(-3)).toThrow(/целое n ≥ 1/);
  });
});

describe('Ф27 E[max] — гармоническая форма ↔ интеграл функции выживания', () => {
  it('экспоненциальные ветви: два независимых маршрута сходятся до 1e-6', () => {
    const mean = 1.0;
    for (const n of [1, 2, 3, 4, 5, 8]) {
      const closed = expectedMaxExponential(n, mean);
      const numeric = expectedMaxNumeric(Array.from({ length: n }, () => expCdf(mean)), 60 * mean, 40_000);
      expect(Math.abs(numeric - closed)).toBeLessThan(1e-6);
    }
  });

  it('масштаб линеен по среднему: E[max] = mean·H_n', () => {
    expect(expectedMaxExponential(3, 2.5)).toBeCloseTo(2.5 * (11 / 6), 12);
  });

  it('РАВНЫЕ средние, разный разброс → E[max] различается в РАЗЫ (замер по k=2,4,8)', () => {
    const rep = <T>(x: T, k: number): T[] => Array.from({ length: k }, () => x);
    const rows: Array<[number, number, number, number, number]> = [];
    for (const k of [2, 4, 8]) {
      const det = expectedMaxNumeric(rep(detCdf(1), k), 40, 40_000);
      const ex = expectedMaxNumeric(rep(expCdf(1), k), 120, 400_000);
      const l3 = expectedMaxNumeric(rep(lognormalCdf(1, 3), k), 4000, 4_000_000);
      const l5 = expectedMaxNumeric(rep(lognormalCdf(1, 5), k), 20_000, 8_000_000);
      rows.push([k, det, ex, l3, l5]);
      // the mean of each branch is exactly 1.0 in ALL four sets — only the spread changes
      // (the deterministic CDF is discontinuous, so Simpson gives 0.9997 rather than exactly 1.0)
      expect(det).toBeCloseTo(1.0, 3);
      // strict ordering by spread: cv=0 < cv=1 < cv=3 < cv=5
      expect(ex).toBeGreaterThan(det);
      expect(l3).toBeGreaterThan(ex);
      expect(l5).toBeGreaterThan(l3);
    }
    // the NUMBERS of the lesson: assembly time at equal means of 1.0
    const [, d2, e2, l32, l52] = rows[0]!;
    expect(e2).toBeCloseTo(1.5, 3);
    expect(l32).toBeCloseTo(1.7167, 3);
    expect(l52).toBeCloseTo(1.7982, 3);
    const [, d4, e4, l34, l54] = rows[1]!;
    expect(e4).toBeCloseTo(2.0833, 3);
    expect(l34).toBeCloseTo(2.8266, 3);
    expect(l54).toBeCloseTo(3.1196, 3);
    const [, d8, e8, l38, l58] = rows[2]!;
    expect(e8).toBeCloseTo(2.7179, 3);
    expect(l38).toBeCloseTo(4.4737, 3);
    expect(l58).toBeCloseTo(5.2202, 3);
    // "several times" stated as a number: k=4 → ×2.83, k=8 → ×5.22 at THE SAME mean
    expect(l34 / d4).toBeGreaterThan(2.5);
    expect(l58 / d8).toBeGreaterThan(5.0);
    void d2, void l52, void e2, void l32, void e4, void l54, void e8, void l38;
  });

  it('интеграл занижает из-за отброшенного хвоста — направление ошибки названо', () => {
    // a short upper limit cuts the tail; the value must be BELOW the exact one
    const short = expectedMaxNumeric([expCdf(1), expCdf(1)], 2, 40_000);
    expect(short).toBeLessThan(1.5);
  });

  it('громко падает на пустом наборе и нефизичном пределе', () => {
    expect(() => expectedMaxNumeric([], 10)).toThrow(/хотя бы один CDF/);
    expect(() => expectedMaxNumeric([expCdf(1)], 0)).toThrow(/upper > 0/);
    expect(() => expCdf(0)).toThrow(/mean > 0/);
    expect(() => lognormalCdf(1, 0)).toThrow(/cv > 0/);
  });
});

describe('Ф27 границы max ≤ W_join ≤ Σ — без всякого эталона', () => {
  it('на неравных ветвях границы совпадают с max и суммой', () => {
    const b = forkJoinBounds([0.5, 2.0, 1.25]);
    expect(b.lower).toBe(2.0);
    expect(b.upper).toBeCloseTo(3.75, 12);
  });

  it('одна ветвь → границы СХОДЯТСЯ в точку (барьер прозрачен)', () => {
    const b = forkJoinBounds([1.7]);
    expect(b.lower).toBe(1.7);
    expect(b.upper).toBe(1.7);
  });

  it('E[max] экспоненциальных ветвей лежит СТРОГО внутри границ (иначе тест вырожден)', () => {
    const means = [1, 1, 1];
    const b = forkJoinBounds(means);
    const em = expectedMaxExponential(3, 1);
    expect(em).toBeGreaterThan(b.lower); // 1.8333 > 1
    expect(em).toBeLessThan(b.upper); // 1.8333 < 3
  });

  it('громко падает на пустом и отрицательном', () => {
    expect(() => forkJoinBounds([])).toThrow(/хотя бы один/);
    expect(() => forkJoinBounds([1, -0.5])).toThrow(/должно быть ≥ 0/);
  });
});

describe('Ф27 точное k=2 (Flatto–Hahn / Nelson–Tantawi 1988)', () => {
  it('предел ρ→0 совпадает с H₂/μ, выведенным ДРУГИМ маршрутом', () => {
    const mu = 1;
    const t0 = forkJoinK2MM1(1e-12, mu);
    expect(t0).toBeCloseTo(harmonicNumber(2) / mu, 10);
    expect(t0).toBeCloseTo(expectedMaxExponential(2, 1 / mu), 10);
  });

  it('множитель штрафа лежит в опубликованном диапазоне [1.375, 1.5] и ПАДАЕТ с ρ', () => {
    expect(forkJoinK2Penalty(0)).toBeCloseTo(1.5, 12);
    expect(forkJoinK2Penalty(0.999999)).toBeCloseTo(1.375, 6);
    let prev = Infinity;
    for (const r of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 0.95]) {
      const p = forkJoinK2Penalty(r);
      expect(p).toBeLessThan(prev);
      prev = p;
    }
  });

  it('T₂ = штраф × время отклика M/M/1 — тождество, проверяемое поэлементно', () => {
    for (const [lam, mu] of [[0.5, 1], [0.6, 1], [0.8, 1], [1.5, 4]] as const) {
      const mm1 = 1 / (mu - lam);
      expect(forkJoinK2MM1(lam, mu)).toBeCloseTo(forkJoinK2Penalty(lam / mu) * mm1, 12);
    }
  });

  it('якорь λ=0.6, μ=1: T₂ = 11.4/3.2 = 3.5625 ровно', () => {
    expect(forkJoinK2MM1(0.6, 1)).toBeCloseTo(3.5625, 12);
  });

  it('насыщение ρ≥1 → ∞, а не «правдоподобное число»', () => {
    expect(forkJoinK2MM1(1, 1)).toBe(Infinity);
    expect(forkJoinK2MM1(2, 1)).toBe(Infinity);
    expect(() => forkJoinK2MM1(0.5, 0)).toThrow(/mu > 0/);
    expect(() => forkJoinK2MM1(-1, 1)).toThrow(/lambda ≥ 0/);
    expect(() => forkJoinK2Penalty(1)).toThrow(/0 ≤ rho < 1/);
  });
});

describe('Ф27 ошибка гармонического приближения — граница названа ЧИСЛОМ', () => {
  it('граница 10 % найдена аналитически и подтверждена обратной подстановкой', () => {
    // 12(1−ρ)/(12−ρ) = 0.9 ⇒ ρ = 1.2/11.1
    expect(HARMONIC_APPROX_RHO_10PCT).toBeCloseTo(0.10810810810810811, 15);
    // independent check: plug into the formula and get EXACTLY −10 %
    expect(harmonicApproxRelErrorK2(HARMONIC_APPROX_RHO_10PCT)).toBeCloseTo(-0.1, 12);
  });

  it('таблица пинов сходится с формулой во всех точках', () => {
    for (const { rho, relError } of HARMONIC_APPROX_ERROR_K2) {
      expect(harmonicApproxRelErrorK2(rho)).toBeCloseTo(relError, 6);
    }
  });

  it('приближение ЗАНИЖАЕТ и тем сильнее, чем выше ρ — знак и монотонность', () => {
    let prev = 1;
    for (const r of [0.05, 0.1, 0.3, 0.5, 0.8, 0.9]) {
      const e = harmonicApproxRelErrorK2(r);
      expect(e).toBeLessThan(0); // underestimates
      expect(e).toBeLessThan(prev); // and monotonically worse
      prev = e;
    }
    // at ρ=0.5 it underestimates by a factor of two, at ρ=0.8 — by a factor of five
    expect(harmonicApproxRelErrorK2(0.5)).toBeCloseTo(-0.478261, 5);
    expect(harmonicApproxRelErrorK2(0.8)).toBeCloseTo(-0.785714, 5);
  });

  it('при ρ=0 приближение ТОЧНОЕ (иначе проверка знака была бы вырожденной)', () => {
    expect(harmonicApproxRelErrorK2(0)).toBeCloseTo(0, 12);
  });
});

describe('Ф27 распараллеливание при НЕИЗМЕННОЙ суммарной работе', () => {
  it('ускорение n/H_n — сублинейно, и это замер, а не мнение', () => {
    expect(parallelSpeedup(1)).toBeCloseTo(1, 12);
    expect(parallelSpeedup(2)).toBeCloseTo(1.333333, 5);
    expect(parallelSpeedup(4)).toBeCloseTo(1.92, 5);
    expect(parallelSpeedup(8)).toBeCloseTo(2.9434954, 6);
    expect(parallelSpeedup(16)).toBeCloseTo(4.7327071, 6);
    // 8 branches give 2.94×, not 8× — a 63 % loss
    expect(parallelSpeedup(8) / 8).toBeLessThan(0.4);
  });

  it('КПД = 1/H_n падает монотонно: 100 % → 67 % → 48 % → 37 % → 30 %', () => {
    const eff = [1, 2, 4, 8, 16].map(parallelEfficiency);
    expect(eff[0]).toBeCloseTo(1.0, 12);
    expect(eff[1]).toBeCloseTo(0.666667, 5);
    expect(eff[2]).toBeCloseTo(0.48, 5);
    expect(eff[3]).toBeCloseTo(0.3679369, 6);
    expect(eff[4]).toBeCloseTo(0.2957942, 6);
    for (let i = 1; i < eff.length; i++) expect(eff[i]!).toBeLessThan(eff[i - 1]!);
  });

  it('W_join при неизменной суммарной работе ПАДАЕТ (τ·H_n/n), а не растёт', () => {
    // the initial assumption was growth — the measurement says the opposite
    const tau = 1;
    const w = [1, 2, 4, 8].map((n) => expectedMaxExponential(n, tau / n));
    expect(w[0]).toBeCloseTo(1.0, 12);
    expect(w[1]).toBeCloseTo(0.75, 12);
    expect(w[2]).toBeCloseTo(0.520833, 5);
    expect(w[3]).toBeCloseTo(0.339732, 5);
    for (let i = 1; i < w.length; i++) expect(w[i]!).toBeLessThan(w[i - 1]!);
  });

  it('а при неизменной работе НА ВЕТВЬ — растёт: H_n, ×2.93 от 1 к 10 ветвям', () => {
    const tau = 1;
    const w = [1, 2, 3, 5, 10].map((n) => expectedMaxExponential(n, tau));
    expect(w[0]).toBeCloseTo(1.0, 12);
    expect(w[1]).toBeCloseTo(1.5, 12);
    expect(w[2]).toBeCloseTo(1.833333, 5);
    expect(w[4]).toBeCloseTo(2.928968, 5);
    expect(w[4]! / w[0]!).toBeCloseTo(2.928968, 5);
  });
});
