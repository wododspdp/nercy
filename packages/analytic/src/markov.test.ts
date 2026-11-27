import { describe, it, expect } from 'vitest';
import { solveLinear, stationaryDistribution, birthDeathMM1, simReplications } from './markov.js';
import { checkExact } from './tolerance.js';

describe('solveLinear: Гаусс', () => {
  it('2x2 система: [[2,1],[1,3]]x=[3,5] → x=[0.8,1.4]', () => {
    const x = solveLinear([[2, 1], [1, 3]], [3, 5]);
    expect(checkExact(x[0]!, 0.8, 1e-9).ok).toBe(true);
    expect(checkExact(x[1]!, 1.4, 1e-9).ok).toBe(true);
  });
});

describe('stationaryDistribution: πP=π, Σπ=1 (точный чек)', () => {
  it('2 состояния P=[[0.7,0.3],[0.4,0.6]] → π=[4/7,3/7]', () => {
    const pi = stationaryDistribution([[0.7, 0.3], [0.4, 0.6]]);
    expect(checkExact(pi[0]!, 4 / 7, 1e-9).ok).toBe(true);
    expect(checkExact(pi[1]!, 3 / 7, 1e-9).ok).toBe(true);
  });
  it('3 состояния: π·P = π и Σπ=1 (самосогласованность)', () => {
    const P = [[0.5, 0.3, 0.2], [0.1, 0.6, 0.3], [0.2, 0.2, 0.6]];
    const pi = stationaryDistribution(P);
    expect(checkExact(pi.reduce((a, b) => a + b, 0), 1, 1e-9).ok).toBe(true);
    // πP == π
    for (let j = 0; j < 3; j++) {
      const piPj = pi.reduce((a, _, i) => a + pi[i]! * P[i]![j]!, 0);
      expect(checkExact(piPj, pi[j]!, 1e-9).ok).toBe(true);
    }
    for (const p of pi) expect(p).toBeGreaterThanOrEqual(0);
  });
  it('симметричная 2-состояния P=[[0.5,0.5],[0.5,0.5]] → π=[0.5,0.5]', () => {
    const pi = stationaryDistribution([[0.5, 0.5], [0.5, 0.5]]);
    expect(checkExact(pi[0]!, 0.5, 1e-9).ok).toBe(true);
  });
});

describe('birth-death → M/M/1: π_n = ρ^n(1−ρ)', () => {
  it('ρ=0.5: π0=0.5, π1=0.25, π2=0.125', () => {
    expect(checkExact(birthDeathMM1(0.5, 0), 0.5).ok).toBe(true);
    expect(checkExact(birthDeathMM1(0.5, 1), 0.25).ok).toBe(true);
    expect(checkExact(birthDeathMM1(0.5, 2), 0.125).ok).toBe(true);
  });
  it('Σ_n π_n = 1 (геометрический ряд)', () => {
    let s = 0; for (let n = 0; n < 200; n++) s += birthDeathMM1(0.7, n);
    expect(checkExact(s, 1, 1e-6).ok).toBe(true);
  });
});

describe('simReplications: n=⌈(z·σ/E)²⌉ (Law & Kelton)', () => {
  it('z=2, σ=5, E=1 → ⌈100⌉=100; E=2 → 25', () => {
    expect(simReplications(2, 5, 1)).toBe(100);
    expect(simReplications(2, 5, 2)).toBe(25);
  });
  it('дробное → округление ВВЕРХ: z=1.96,σ=3,E=1 → ⌈34.57⌉=35', () => {
    expect(simReplications(1.96, 3, 1)).toBe(35);
  });
});
