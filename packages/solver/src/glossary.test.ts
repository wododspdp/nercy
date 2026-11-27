import { describe, it, expect } from 'vitest';
import { GLOSSARY } from '@ops/tasks';
import {
  mm1, mmc, erlangC, kingmanWq, poolingComparison, little,
  criticalFractile, eoq, newsvendorNormal, normInv,
  seasonalNaive, pinballLoss, simReplications, birthDeathMM1, stationaryDistribution,
} from '@ops/analytic';

const byId = (id: string) => {
  const e = GLOSSARY.find((x) => x.id === id);
  expect(e, `запись ${id} должна существовать в глоссарии`).toBeTruthy();
  return e!;
};

/**
 * Checks the string e.formula as SHOWN to the user (not only the engine recomputation).
 * A typo in the displayed formula (e.g. ρ/(1+ρ)) must fail the test.
 */
describe('глоссарий: видимые строки формул совпадают с эталоном', () => {
  const EXPECT: Record<string, string[]> = {
    little: ['L = λ·W'],
    utilization: ['ρ = λ/μ'],
    cv: ['CV = σ/среднее'],
    kingman: ['(Ca²+Cs²)/2', 'ρ/(1−ρ)'],
    mm1: ['Wq = ρ/(μ−λ)', 'L = ρ/(1−ρ)', 'W = 1/(μ−λ)'],
    'mmc-erlangc': ['Wq = P/(c·μ−λ)'],
    'critical-fractile': ['CR = Cu/(Cu+Co)'],
    newsvendor: ['Q* = μ + z·σ'],
    eoq: ['EOQ = √(2·D·S/H)'],
    'safety-stock': ['SS = z·σ_D·√L', 'ROP = d̄·L + SS'],
    mase: ['MASE = mean|e_t|'],
    'replications-ci': ['(z·σ/E)²'],
    'birth-death': ['πₙ = ρⁿ(1−ρ)'],
    stationary: ['π = πP', 'Σπ = 1'],
    oee: ['Availability × Performance × Quality'],
    cpk: ['(USL−LSL)/6σ', '(USL−μ)/3σ'],
    takt: ['Доступное время / Спрос'],
    'throughput-accounting': ['T = Выручка − TVC'],
  };
  for (const [id, subs] of Object.entries(EXPECT)) {
    it(`${id}: formula содержит ключевые подстроки`, () => {
      const f = byId(id).formula ?? '';
      for (const s of subs) expect(f, `${id}.formula="${f}"`).toContain(s);
    });
  }
});

/** Checks the numeric value of the formulas against the @ops/analytic engine (the project reference). */
describe('глоссарий ↔ движок: формулы не врут численно', () => {
  it('little: L = λ·W', () => { expect(little(3, 2)).toBeCloseTo(6, 10); });

  it('mm1: Wq=ρ/(μ−λ), L=ρ/(1−ρ), согласован с Литтлом', () => {
    const lambda = 4, mu = 5, r = mm1(lambda, mu), rho = lambda / mu;
    expect(r.Wq).toBeCloseTo(rho / (mu - lambda), 10);
    expect(r.L).toBeCloseTo(rho / (1 - rho), 10);
    expect(little(lambda, r.W)).toBeCloseTo(r.L, 9);
    expect(r.rho).toBeCloseTo(0.8, 12);
  });

  it('mmc/erlangC: Wq = P(ожид.)/(c·μ−λ)', () => {
    const lambda = 7, mu = 3, c = 3;
    const p = erlangC(lambda / mu, c);
    expect(mmc(lambda, mu, c).Wq).toBeCloseTo(p / (c * mu - lambda), 9);
  });

  it('kingman VUT: Wq ≈ ((Ca²+Cs²)/2)·(ρ/(1−ρ))·τ', () => {
    const rho = 0.8, ca2 = 1.5, cs2 = 0.5, tau = 2;
    expect(kingmanWq(rho, ca2, cs2, tau)).toBeCloseTo(((ca2 + cs2) / 2) * (rho / (1 - rho)) * tau, 10);
  });

  it('pooling: Wq(пул) < Wq(раздельно) при равной ρ', () => {
    const r = poolingComparison(2, 3, 3); // ρ=2/3
    expect(r.wqPooled).toBeLessThan(r.wqSeparate);
    expect(r.ratio).toBeLessThan(1);
  });

  it('critical-fractile: CR = Cu/(Cu+Co)', () => {
    expect(criticalFractile(8, 2)).toBeCloseTo(0.8, 12);
  });

  it('newsvendor: Q* = μ + z·σ, z = Φ⁻¹(CR)', () => {
    const mu = 100, sigma = 20, Cu = 8, Co = 2;
    const z = normInv(criticalFractile(Cu, Co));
    expect(newsvendorNormal(mu, sigma, Cu, Co)).toBeCloseTo(mu + z * sigma, 8);
  });

  it('eoq: EOQ = √(2·D·S/H)', () => {
    expect(eoq(1200, 50, 6)).toBeCloseTo(Math.sqrt((2 * 1200 * 50) / 6), 8);
  });

  it('seasonal-naive: ŷ_{t+h} = y_{t+h−m}', () => {
    const hist = [10, 20, 30, 40]; // period=2
    expect(seasonalNaive(hist, 2, 2)).toEqual([30, 40]);
  });

  it('pinball: асимметричный штраф по квантилю τ', () => {
    // under-forecast (y>ŷ) at τ=0.9 is penalized more than an over-forecast of the same size
    const under = pinballLoss(110, 100, 0.9);
    const over = pinballLoss(90, 100, 0.9);
    expect(under).toBeCloseTo(10 * 0.9, 10);
    expect(over).toBeCloseTo(10 * 0.1, 10);
    expect(under).toBeGreaterThan(over);
  });

  it('replications-ci: n ≈ (z·σ/E)²', () => {
    const z = 1.96, sigma = 5, E = 1;
    expect(simReplications(z, sigma, E)).toBe(Math.ceil((z * sigma / E) ** 2));
  });

  it('birth-death: M/M/1 πₙ = ρⁿ(1−ρ)', () => {
    const rho = 0.6;
    expect(birthDeathMM1(rho, 0)).toBeCloseTo(1 - rho, 12);
    expect(birthDeathMM1(rho, 3)).toBeCloseTo(rho ** 3 * (1 - rho), 12);
  });

  it('stationary: π = πP, Σπ = 1', () => {
    const P = [[0.7, 0.3], [0.4, 0.6]];
    const pi = stationaryDistribution(P);
    expect(pi[0]! + pi[1]!).toBeCloseTo(1, 10);
    // πP = π
    const pP0 = pi[0]! * P[0]![0]! + pi[1]! * P[1]![0]!;
    expect(pP0).toBeCloseTo(pi[0]!, 10);
  });
});
