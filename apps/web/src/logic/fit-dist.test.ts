/**
 * Shape fitting: on samples of a known shape (seeded) its own shape wins and the parameters are recovered;
 * the tail is named; a constant and a small sample — no fit.
 */
import { describe, it, expect } from 'vitest';
import { mulberry32, sample } from '@ops/core';
import { fitShapes, gammaP, lnGamma, digamma, trigamma, qqTable, empQuantile, gammaShapeMle, weibullShapeMle, type ShapeKind } from './fit-dist.js';

const N = 3000;
const draw = (d: Parameters<typeof sample>[0], seed: number, n = N) => { const r = mulberry32(seed); return Array.from({ length: n }, () => sample(d, r)); };
const weib = (k: number, lam: number, seed: number, n = N) => { const r = mulberry32(seed); return Array.from({ length: n }, () => lam * Math.pow(-Math.log(1 - r()), 1 / k)); };
const rel = (a: number, b: number) => Math.abs(a / b - 1);

describe('П5.3: спецфункции', () => {
  it('lnΓ, ψ, ψ′, P(a, x) — по известным значениям', () => {
    expect(lnGamma(5)).toBeCloseTo(Math.log(24), 10);
    expect(lnGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 10);
    expect(lnGamma(0.25)).toBeCloseTo(1.2880225246980774, 9);
    expect(digamma(1)).toBeCloseTo(-0.5772156649015329, 10);
    expect(digamma(0.5)).toBeCloseTo(-1.9635100260214235, 10);
    expect(trigamma(1)).toBeCloseTo(Math.PI ** 2 / 6, 9);
    expect(trigamma(0.5)).toBeCloseTo(Math.PI ** 2 / 2, 9);
    // P(1, x) = 1 − e^{−x}; P(3, 2) (series) and P(2, 5) (continued fraction) — by the formula for integer a
    expect(gammaP(1, 0.7)).toBeCloseTo(1 - Math.exp(-0.7), 12);
    expect(gammaP(3, 2)).toBeCloseTo(1 - Math.exp(-2) * (1 + 2 + 2), 12);
    expect(gammaP(2, 5)).toBeCloseTo(1 - Math.exp(-5) * (1 + 5), 12);
    expect(gammaP(2, 0)).toBe(0);
    expect(empQuantile([1, 2, 3, 4], 0.5)).toBe(2.5);
  });

  it('МП-форма: гамма k = 3 по точному s; Вейбулл k = 1 у экспоненты', () => {
    const s = Math.log(3) - digamma(3);
    expect(gammaShapeMle(s)).toBeCloseTo(3, 8);
    expect(weibullShapeMle(draw({ kind: 'exponential', mean: 1 }, 9, 20000))).toBeCloseTo(1, 1);
  });
});

describe('П5.3: fitShapes — своя форма побеждает по AIC, параметры в 5%', () => {
  const cases: Array<[ShapeKind, number[], (p: Record<string, number>) => void]> = [
    ['exponential', draw({ kind: 'exponential', mean: 5 }, 1), (p) => expect(rel(p['mean']!, 5)).toBeLessThan(0.05)],
    ['gamma', draw({ kind: 'gamma', mean: 2, cv: 0.5 }, 2), (p) => { expect(rel(p['k']!, 4)).toBeLessThan(0.08); expect(rel(p['k']! * p['theta']!, 2)).toBeLessThan(0.05); }],
    ['lognormal', draw({ kind: 'lognormal', mean: 3, cv: 1.5 }, 3), (p) => expect(rel(p['sigma']!, Math.sqrt(Math.log(1 + 2.25)))).toBeLessThan(0.05)],
    ['weibull', weib(0.6, 2, 4), (p) => { expect(rel(p['k']!, 0.6)).toBeLessThan(0.05); expect(rel(p['lambda']!, 2)).toBeLessThan(0.08); }],
    ['weibull', weib(2.5, 1, 5), (p) => expect(rel(p['k']!, 2.5)).toBeLessThan(0.05)],
  ];
  for (const [kind, xs, check] of cases) {
    it(`${kind}: выбрана своя форма; не отвергается KS`, () => {
      const r = fitShapes(xs);
      expect(r.best.kind).toBe(kind);
      expect(r.best.fits).toBe(true);
      check(r.best.params);
      // candidates — in ascending AIC, four of them
      expect(r.candidates.map((c) => c.kind).sort()).toEqual(['exponential', 'gamma', 'lognormal', 'weibull']);
      for (let i = 1; i < r.candidates.length; i++) expect(r.candidates[i]!.aic).toBeGreaterThanOrEqual(r.candidates[i - 1]!.aic);
      // the mean of the shape ≈ the sample mean
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      expect(rel(r.best.mean, m)).toBeLessThan(0.05);
      // the quantile and the CDF agree
      for (const p of [0.1, 0.5, 0.95]) expect(r.best.cdf(r.best.quantile(p))).toBeCloseTo(p, 6);
      // KS — two-sided, recomputed independently: max over sample points of |F − i/n| and |(i+1)/n − F|
      const s = [...xs].sort((a, b) => a - b);
      let d = 0;
      s.forEach((x, i) => { const f = r.best.cdf(x); d = Math.max(d, f - i / s.length, (i + 1) / s.length - f); });
      expect(r.best.ks).toBeCloseTo(d, 12);
    });
  }
});

describe('П5.3: хвост', () => {
  it('логнормаль σ ≈ 1,2 — «тяжёлый», названо в заметках; гамма cv 0,5 — «лёгкий»; экспонента — «как у экспоненты»', () => {
    const heavy = fitShapes(draw({ kind: 'lognormal', mean: 1, cv: 1.8 }, 7));
    expect(heavy.tail.by).toBe('p99');
    expect(heavy.tail.verdict).toBe('тяжёлый');
    expect(heavy.tail.ratio).toBeGreaterThan(1.25);
    expect(heavy.notes.some((n) => n.startsWith('тяжёлый хвост'))).toBe(true);
    expect(fitShapes(draw({ kind: 'gamma', mean: 1, cv: 0.5 }, 8)).tail.verdict).toBe('лёгкий');
    const e = fitShapes(draw({ kind: 'exponential', mean: 1 }, 9));
    expect(e.tail.verdict).toBe('как у экспоненты');
    expect(e.notes.some((n) => n.startsWith('тяжёлый хвост'))).toBe(false);
  });

  it('Вейбулл k < 1 назван «хвост тяжелее экспоненты» и «переносится в схему» (Б-51: движок знает Вейбулла)', () => {
    const r = fitShapes(weib(0.6, 2, 4));
    expect(r.notes.some((n) => /Вейбулл с формой k = 0\.\d+ < 1 — хвост тяжелее экспоненты/.test(n))).toBe(true);
    expect(r.notes.some((n) => n.startsWith('Вейбулл переносится в схему: ops apply-fit'))).toBe(true);
    expect(fitShapes(weib(2.5, 1, 5)).notes.some((n) => n.includes('< 1 — хвост'))).toBe(false);
  });

  it('форма занижает хвост журнала: гамма с 3% выбросов ×3 — p99 формы ниже p99 выборки на 15…60%, предупреждение', () => {
    const r0 = mulberry32(11);
    const xs = draw({ kind: 'gamma', mean: 1, cv: 0.3 }, 10).map((x) => (r0() < 0.03 ? x * 3 : x));
    const r = fitShapes(xs);
    expect(r.tail.underestimates).toBe(true);
    // a moderate understatement (≈ −30%): the 15% threshold catches it, not only a gross one
    expect(r.tail.p99GapPct).toBeLessThan(-15);
    expect(r.tail.p99GapPct).toBeGreaterThan(-60);
    expect(r.notes.some((n) => n.startsWith('выбранная форма занижает хвост'))).toBe(true);
    expect(fitShapes(draw({ kind: 'exponential', mean: 1 }, 9)).tail.underestimates).toBe(false);
  });

  it('n < 100 — хвост по p95 с пометкой; n ≥ 100 — по p99', () => {
    const small = fitShapes(draw({ kind: 'exponential', mean: 1 }, 12, 60));
    expect(small.tail.by).toBe('p95');
    expect(small.notes.some((n) => n.startsWith('наблюдений 60 < 100'))).toBe(true);
    expect(fitShapes(draw({ kind: 'exponential', mean: 1 }, 12, 100)).tail.by).toBe('p99');
  });
});

describe('П5.3: края', () => {
  it('константа — одна «константа», без непрерывных форм; < 20 — отказ; отрицательное — отказ', () => {
    const c = fitShapes(Array.from({ length: 30 }, () => 0.25));
    expect(c.best.kind).toBe('deterministic');
    expect(c.candidates).toHaveLength(1);
    expect(c.best.quantile(0.99)).toBe(0.25);
    expect(() => fitShapes([1, 2, 3])).toThrow(/3 наблюдений — нужно ≥ 20/);
    expect(() => fitShapes([...Array.from({ length: 25 }, (_, i) => i + 1), -1])).toThrow(/отрицательное/);
  });

  it('нули исключаются из непрерывных форм с пометкой; без положительных ≥ 20 — отказ', () => {
    const xs = [...draw({ kind: 'exponential', mean: 1 }, 13, 200), 0, 0, 0];
    const r = fitShapes(xs);
    expect(r.zeros).toBe(3);
    expect(r.notes.some((n) => n.startsWith('3 нулевых длительностей'))).toBe(true);
    expect(Number.isFinite(r.best.aic)).toBe(true);
    expect(() => fitShapes([...Array.from({ length: 25 }, () => 0), 1, 2])).toThrow(/положительных значений 2/);
  });

  it('ни одна форма не подходит (смесь двух далёких пиков) — лучшая по AIC названа «отвергается KS»', () => {
    const r0 = mulberry32(14);
    const xs = Array.from({ length: 2000 }, () => (r0() < 0.5 ? 1 : 10) * (0.95 + 0.1 * r0()));
    const r = fitShapes(xs);
    expect(r.best.fits).toBe(false);
    expect(r.notes.some((n) => n.includes('всё же отвергается KS'))).toBe(true);
  });

  it('таблица «данные против подобранного»: 7 квантилей, у своей формы расхождение малое', () => {
    const xs = draw({ kind: 'gamma', mean: 2, cv: 0.5 }, 2);
    const t = qqTable(xs, fitShapes(xs).best);
    expect(t.map((r) => r.p)).toEqual([0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99]);
    for (const r of t.slice(0, 6)) expect(rel(r.fitted, r.data)).toBeLessThan(0.05);
  });
});
