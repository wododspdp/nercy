/**
 * Weibull by mean+cv and the empirical shape by quantiles — against EXACT properties, not against themselves.
 *  - Weibull: cv(k) by the closed Γ formula; at k = 2 cv = √(4/π − 1); median = λ·(ln 2)^(1/k); cv = 1 — the exponential;
 *  - quantiles: moments of the piecewise-linear inverse CDF — by a closed formula; the sample converges to the points;
 *  - both kinds — EXACTLY one RNG draw per value (neighbouring streams do not shift);
 *  - the old kinds — the same stream as before the change (a fingerprint of the first values).
 */
import { describe, it, expect } from 'vitest';
import {
  sample, cvSquared, weibullCv, weibullShapeFromCv, lnGammaFn, quantilePointsMoments, quantilePointsProblem,
  timeDistProblem, sampleShift, type Dist,
} from './dist.js';
import { mulberry32, type Rng } from './rng.js';
import { simulate } from './sim.js';
import { singleStationNet } from './builders.js';

const draw = (d: Dist, n: number, seed = 11): number[] => { const r = mulberry32(seed); return Array.from({ length: n }, () => sample(d, r)); };
const stats = (xs: number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
  return { m, cv: Math.sqrt(v) / m };
};
const q = (sorted: number[], p: number) => sorted[Math.floor(p * (sorted.length - 1))]!;
const counting = (seed: number): { rng: Rng; n: () => number } => {
  const base = mulberry32(seed);
  let n = 0;
  return { rng: () => { n++; return base(); }, n: () => n };
};

describe('Б-51: Вейбулл по mean+cv', () => {
  it('cv(k) — закрытая формула: k=1 → 1, k=2 → √(4/π−1), k=0,5 → √5', () => {
    expect(weibullCv(1)).toBeCloseTo(1, 10);
    expect(weibullCv(2)).toBeCloseTo(Math.sqrt(4 / Math.PI - 1), 10);
    expect(weibullCv(0.5)).toBeCloseTo(Math.sqrt(5), 9); // Γ(5)/Γ(3)² − 1 = 24/4 − 1 = 5
    expect(lnGammaFn(5)).toBeCloseTo(Math.log(24), 12);
  });

  it('форма по cv — обратная к cv(k): k(cv(k)) = k на 0,3…20', () => {
    for (const k of [0.3, 0.5, 1, 1.5, 2, 3.7, 20]) expect(weibullShapeFromCv(weibullCv(k)) / k).toBeCloseTo(1, 9);
    expect(() => weibullShapeFromCv(1e9)).toThrow(/вне доступного/);
    expect(() => weibullShapeFromCv(-1)).toThrow(/> 0/);
  });

  for (const cv of [0.3, 0.52, 1, 2]) {
    it(`cv=${cv}: среднее и cv выборки — заданные (±2% / ±4%)`, () => {
      const s = stats(draw({ kind: 'weibull', mean: 4, cv }, 300_000));
      expect(Math.abs(s.m - 4) / 4).toBeLessThan(0.02);
      expect(Math.abs(s.cv - cv) / cv).toBeLessThan(0.04);
      expect(cvSquared({ kind: 'weibull', mean: 4, cv })).toBeCloseTo(cv * cv, 12);
    });
  }

  it('k = 2 (cv = √(4/π−1)): медиана выборки = λ·√ln2 при λ = mean/Γ(1,5) (±1%)', () => {
    const cv = Math.sqrt(4 / Math.PI - 1);
    const xs = draw({ kind: 'weibull', mean: 3, cv }, 200_000).sort((a, b) => a - b);
    const lam = 3 / Math.exp(lnGammaFn(1.5));
    expect(Math.abs(q(xs, 0.5) / (lam * Math.sqrt(Math.LN2)) - 1)).toBeLessThan(0.01);
    expect(Math.abs(q(xs, 0.9) / (lam * Math.sqrt(-Math.log(0.1))) - 1)).toBeLessThan(0.01);
  });

  it('cv = 1 — экспонента: квантили 0,5 / 0,9 / 0,99 = −mean·ln(1−p) (±2%)', () => {
    const xs = draw({ kind: 'weibull', mean: 2, cv: 1 }, 300_000).sort((a, b) => a - b);
    for (const p of [0.5, 0.9, 0.99]) expect(Math.abs(q(xs, p) / (-2 * Math.log(1 - p)) - 1)).toBeLessThan(0.02);
  });

  it('cv = 0 — ровно среднее, без розыгрыша', () => {
    const c = counting(1);
    expect(sample({ kind: 'weibull', mean: 5, cv: 0 }, c.rng)).toBe(5);
    expect(c.n()).toBe(0);
  });

  it('один розыгрыш ГСЧ на значение', () => {
    const c = counting(3);
    for (let i = 0; i < 1000; i++) sample({ kind: 'weibull', mean: 1, cv: 1.7 }, c.rng);
    expect(c.n()).toBe(1000);
  });
});

describe('Б-507: эмпирическая форма по квантилям', () => {
  const pts: Array<[number, number]> = [[0, 0.5], [0.5, 1], [0.9, 3], [0.99, 10], [1, 20]];

  it('моменты — закрытая формула (среднее 1,91; E X² — по Δq·(x₀²+x₀x₁+x₁²)/3)', () => {
    const m = quantilePointsMoments(pts);
    // Σ Δq·(x₀+x₁)/2 = 0,5·0,75 + 0,4·2 + 0,09·6,5 + 0,01·15 = 0,375 + 0,8 + 0,585 + 0,15
    expect(m.mean).toBeCloseTo(1.91, 12);
    const ex2 = 0.5 * (0.25 + 0.5 + 1) / 3 + 0.4 * (1 + 3 + 9) / 3 + 0.09 * (9 + 30 + 100) / 3 + 0.01 * (100 + 200 + 400) / 3;
    expect(m.cv).toBeCloseTo(Math.sqrt(ex2 - 1.91 ** 2) / 1.91, 12);
    expect(cvSquared({ kind: 'quantiles', mean: 7, points: pts })).toBeCloseTo(m.cv ** 2, 12);
  });

  it('масштаб = mean / среднее точек: выборка при mean = среднему точек сходится к точкам; при 2× — растянута вдвое', () => {
    const base = quantilePointsMoments(pts).mean;
    const xs = draw({ kind: 'quantiles', mean: base, points: pts }, 200_000).sort((a, b) => a - b);
    expect(Math.abs(q(xs, 0.5) - 1)).toBeLessThan(0.01);
    expect(Math.abs(q(xs, 0.85) - 2.75)).toBeLessThan(0.02); // 1 + (0,35/0,4)·2
    expect(Math.abs(stats(xs).m / base - 1)).toBeLessThan(0.01);
    expect(xs[0]!).toBeGreaterThanOrEqual(0.5);
    expect(xs[xs.length - 1]!).toBeLessThanOrEqual(20);
    // share beyond the threshold: P(X > 10) = 1 − 0.99 = 1% — the log's tail is preserved
    expect(Math.abs(xs.filter((x) => x > 10).length / xs.length - 0.01)).toBeLessThan(0.001);
    const ys = draw({ kind: 'quantiles', mean: 2 * base, points: pts }, 1000);
    const zs = draw({ kind: 'quantiles', mean: base, points: pts }, 1000);
    for (let i = 0; i < 1000; i++) expect(ys[i]! / zs[i]!).toBeCloseTo(2, 12);
  });

  it('один розыгрыш ГСЧ на значение; тот же поток, что у сдвига по тем же точкам', () => {
    const c = counting(5);
    for (let i = 0; i < 500; i++) sample({ kind: 'quantiles', mean: 1, points: pts }, c.rng);
    expect(c.n()).toBe(500);
    const a = mulberry32(9);
    const b = mulberry32(9);
    const base = quantilePointsMoments(pts).mean;
    for (let i = 0; i < 200; i++) expect(sample({ kind: 'quantiles', mean: base, points: pts }, a)).toBeCloseTo(sampleShift({ kind: 'empirical', points: pts }, b), 12);
  });

  it('проверка точек: каждый запрет — своей причиной', () => {
    expect(quantilePointsProblem(pts)).toBeUndefined();
    expect(quantilePointsProblem([[0, 1]])).toMatch(/две точки/);
    expect(quantilePointsProblem([[0, 1], [0, 2], [1, 3]])).toMatch(/строго возрастать/);
    expect(quantilePointsProblem([[0, 2], [0.5, 1], [1, 3]])).toMatch(/не может убывать/);
    expect(quantilePointsProblem([[0.1, 1], [1, 3]])).toMatch(/q = 0/);
    expect(quantilePointsProblem([[0, 1], [0.9, 3]])).toMatch(/q = 1/);
    expect(quantilePointsProblem([[0, -1], [1, 3]])).toMatch(/отрицательным/);
    expect(quantilePointsProblem([[0, 0], [1, 0]])).toMatch(/среднее точек/);
    expect(quantilePointsProblem([[0, 1], [1, Number.NaN]])).toMatch(/конечных/);
  });

  it('timeDistProblem: виды, среднее, cv, точки; ноль среднего — только по разрешению', () => {
    expect(timeDistProblem({ kind: 'weibull', mean: 1, cv: 0.5 })).toBeUndefined();
    expect(timeDistProblem({ kind: 'weibull', mean: 1 })).toMatch(/cv/);
    expect(timeDistProblem({ kind: 'weibull', mean: 1, cv: 1e9 })).toMatch(/Вейбулла/);
    expect(timeDistProblem({ kind: 'quantiles', mean: 1, points: [[0, 1]] })).toMatch(/две точки/);
    expect(timeDistProblem({ kind: 'beta', mean: 1 })).toMatch(/неизвестный/);
    expect(timeDistProblem({ kind: 'exponential', mean: 0 })).toMatch(/> 0/);
    expect(timeDistProblem({ kind: 'exponential', mean: 0 }, { allowZeroMean: true })).toBeUndefined();
    expect(timeDistProblem({ kind: 'gamma', mean: 1, cv: 1 })).toBeUndefined();
  });
});

describe('старые виды — поток ГСЧ бит-в-бит', () => {
  it('отпечаток первых значений логнормали/гаммы/экспоненты (seed 42) не сдвинулся', () => {
    const fp = (d: Dist) => draw(d, 5, 42).map((x) => x.toPrecision(15)).join(',');
    // pinned before the Weibull and quantile kinds were added
    expect(fp({ kind: 'lognormal', mean: 2, cv: 0.8 })).toBe(FP_LOGNORMAL);
    expect(fp({ kind: 'gamma', mean: 2, cv: 0.8 })).toBe(FP_GAMMA);
    expect(fp({ kind: 'exponential', mean: 2 })).toBe(FP_EXP);
  });
});

describe('Б-51 в движке: M/G/1 с Вейбуллом — Поллачек–Хинчин', () => {
  it('Wq по P-K = ρ·E[S]·(1+cv²)/(2(1−ρ)) (±7%)', () => {
    const cv = 1.6;
    const lam = 0.7;
    const net = singleStationNet({ kind: 'exponential', mean: 1 / lam }, { kind: 'weibull', mean: 1, cv });
    const pk = (lam * 1 * (1 + cv * cv)) / (2 * (1 - lam));
    const wq = simulate(net, { seed: 3, horizon: 400_000, warmup: 5_000 }).stations[0]!.Wq;
    expect(Math.abs(wq / pk - 1), `Wq ${wq.toFixed(3)} vs P-K ${pk.toFixed(3)}`).toBeLessThan(0.07);
  }, 120_000);
});

const FP_LOGNORMAL = '0.797148527823997,1.28887161105608,0.427627452660360,0.700027047455006,1.07618639402800';
const FP_GAMMA = '0.569134853538734,2.22525256206207,0.446154767138772,1.57416639564521,1.22221331597036';
const FP_EXP = '1.83810785156200,1.18946749256908,3.82739044309859,2.21571402816129,0.384292681617034';
