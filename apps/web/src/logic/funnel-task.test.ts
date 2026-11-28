import { describe, it, expect } from 'vitest';
import {
  generateFunnel, funnelTruth, gradeFunnel, simulateFunnel, FUNNEL_TOLERANCE, type FunnelRule,
} from './funnel-task.js';

const variance = (xs: number[]): number => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
};

describe('Ф30 · М30.1 воронка Деминга: эталон = алгебра, подтверждение = генератор', () => {
  it('АНТИ-ЦИРКУЛЯРНОСТЬ: симуляция на своём шуме сходится к формуле', () => {
    const sc = { sigma: 2, steps: 10, rules: [1, 2, 4] as FunnelRule[], context: '' };
    const truth = funnelTruth(sc);
    const v1 = variance(simulateFunnel(sc, 1, 40_000, 111));
    const v2 = variance(simulateFunnel(sc, 2, 40_000, 111));
    // rule 1: variance = σ² = 4
    expect(v1).toBeCloseTo(truth.variance[1], 0);
    // rule 2: EXACTLY twice as bad — not "slightly worse"
    expect(v2 / v1).toBeGreaterThan(1.8);
    expect(v2 / v1).toBeLessThan(2.2);
    expect(truth.ratioToBaseline[2]).toBe(2);
  });

  it('правило 4 — случайное блуждание: разброс растёт с числом шагов', () => {
    const at = (steps: number): number => {
      const sc = { sigma: 1, steps, rules: [4] as FunnelRule[], context: '' };
      // the variance of the POSITION after `steps` steps, over 400 independent runs
      const ends = Array.from({ length: 400 }, (_, k) => {
        const path = simulateFunnel(sc, 4, steps, 5000 + k * 31);
        return path[path.length - 1]!;
      });
      return variance(ends);
    };
    const v10 = at(10);
    const v40 = at(40);
    // Var(n) = n·σ² ⇒ quadrupling the steps quadruples the variance
    expect(v40 / v10).toBeGreaterThan(2.5);
    expect(v40 / v10).toBeLessThan(6);
  });

  it('ответ зависит И от σ, И от числа шагов — одного числа из условия не хватает', () => {
    for (const sigma of [0.5, 2, 17]) {
      const t = funnelTruth({ sigma, steps: 12, rules: [1, 2, 4], context: '' });
      // the variance ratios are still constant — which is why we do NOT ask for them
      expect(t.ratioToBaseline[2]).toBe(2);
      expect(t.ratioToBaseline[4]).toBe(12);
      // and the SD we ask for matches neither σ nor the number of steps
      expect(t.sd[2]).toBeCloseTo(sigma * Math.SQRT2, 9);
      expect(t.sd[4]).toBeCloseTo(sigma * Math.sqrt(12), 9);
      expect(t.sd[4]).not.toBeCloseTo(12, 3);
    }
  });

  it('🔴 ЧИТЕРЫ, найденные ревью: ни один не проходит (замер на сидах UI)', () => {
    /**
     * The first version asked for the RATIO and was readable off the statement 100% of the time: the reference for rule 2
     * was the constant 2.0, and the reference for rule 4 equalled the number of steps printed
     * in the statement. Now the SD in absolute units is asked — we check
     * EVERY strategy that used to pass.
     */
    const seeds = Array.from({ length: 300 }, (_, i) => (i + 1) * 613 + 29); // exactly what the UI produces
    const rate = (policy: (sc: ReturnType<typeof generateFunnel>) => Partial<Record<FunnelRule, number>>): number => {
      let passed = 0;
      for (const seed of seeds) {
        const sc = generateFunnel(seed);
        if (gradeFunnel(sc, policy(sc)).pass) passed++;
      }
      return passed / seeds.length;
    };
    // the strategy that broke the first version: "ratios" 1 / 2 / steps
    expect(rate((sc) => ({ 1: 1, 2: 2, 4: sc.steps }))).toBe(0);
    // "repeat the printed numbers": σ and the number of steps
    expect(rate((sc) => ({ 1: sc.sigma, 2: sc.sigma, 4: sc.steps }))).toBe(0);
    // "the intervention is neutral": σ everywhere
    expect(rate((sc) => ({ 1: sc.sigma, 2: sc.sigma, 4: sc.sigma }))).toBe(0);
    // "double everything"
    expect(rate((sc) => ({ 1: sc.sigma, 2: 2 * sc.sigma, 4: 2 * sc.sigma }))).toBe(0);
    // "confuse variance with spread" — a plausible error, does not pass either
    expect(rate((sc) => ({ 1: sc.sigma, 2: 2 * sc.sigma, 4: sc.steps * sc.sigma }))).toBe(0);
    // the HONEST route (σ, σ√2, σ√n) passes everywhere
    expect(rate((sc) => ({ 1: sc.sigma, 2: sc.sigma * Math.SQRT2, 4: sc.sigma * Math.sqrt(sc.steps) }))).toBe(1);
  });

  it('«вмешательство нейтрально» (везде σ) — провал с называнием механизма', () => {
    const sc = generateFunnel(701);
    const v = gradeFunnel(sc, { 1: sc.sigma, 2: sc.sigma, 4: sc.sigma });
    expect(v.pass).toBe(false);
    expect(v.hint).toMatch(/не нейтрально/);
    expect(v.hint).toMatch(/2σ²/);
  });

  it('честный ответ проходит, допуск ±10% работает в обе стороны', () => {
    const sc = generateFunnel(702);
    const t = funnelTruth(sc);
    expect(gradeFunnel(sc, { 1: t.sd[1], 2: t.sd[2], 4: t.sd[4] }).pass).toBe(true);
    const near = t.sd[4] * (1 + FUNNEL_TOLERANCE * 0.9);
    const far = t.sd[4] * (1 + FUNNEL_TOLERANCE * 1.5);
    expect(gradeFunnel(sc, { 1: t.sd[1], 2: t.sd[2], 4: near }).pass).toBe(true);
    expect(gradeFunnel(sc, { 1: t.sd[1], 2: t.sd[2], 4: far }).pass).toBe(false);
  });

  it('пропущенный, NaN и Infinity — провал, а не «засчитаем как верный»', () => {
    const sc = generateFunnel(703);
    const t = funnelTruth(sc);
    expect(gradeFunnel(sc, { 1: t.sd[1], 2: t.sd[2] }).pass).toBe(false);
    expect(gradeFunnel(sc, {}).pass).toBe(false);
    expect(gradeFunnel(sc, { 1: t.sd[1], 2: t.sd[2], 4: Number.POSITIVE_INFINITY }).pass).toBe(false);
    expect(gradeFunnel(sc, { 1: t.sd[1], 2: t.sd[2], 4: Number.NaN }).pass).toBe(false);
  });

  it('генератор даёт разные легенды и разные числа шагов', () => {
    const seeds = Array.from({ length: 50 }, (_, i) => 800 + i * 7);
    const scs = seeds.map(generateFunnel);
    expect(new Set(scs.map((s) => s.context)).size).toBeGreaterThan(1);
    expect(new Set(scs.map((s) => s.steps)).size).toBeGreaterThan(5);
  });
});
