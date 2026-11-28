import { describe, it, expect } from 'vitest';
import {
  mm1, erlangB, erlangC, kingmanWq, pollaczekKhinchineWq, departureScv,
} from './queues.js';
import { checkExact } from './tolerance.js';

/**
 * Extended validation of queues (reference corpus §2.5–2.7): Pollaczek–Khinchine, the bounds of
 * departureScv, monotonicity of Erlang B, plus mutation repros of the formulas.
 */

describe('Pollaczek–Khinchine (M/G/1, корпус 2.6)', () => {
  it('Cs²=1 → ТОЧНО M/M/1: pkWq(λ, E[S], 1) ≡ mm1(λ, 1/E[S]).Wq (10 знаков)', () => {
    for (const [lambda, es] of [[0.7, 1], [0.5, 1.5], [0.3, 2], [0.9, 1]] as const) {
      expect(pollaczekKhinchineWq(lambda, es, 1)).toBeCloseTo(mm1(lambda, 1 / es).Wq, 10);
    }
  });
  it('Cs²=0 → M/D/1 (НЕЗАВИСИМАЯ форма Lq=ρ²/(2(1−ρ)), Wq=Lq/λ)', () => {
    for (const rho of [0.5, 0.7, 0.9] as const) {
      const lambda = rho; // E[S]=1
      const wqMD1 = (rho * rho) / (2 * (1 - rho)) / lambda;
      expect(checkExact(pollaczekKhinchineWq(lambda, 1, 0), wqMD1).ok).toBe(true);
    }
  });
  it('≡ kingmanWq(ρ, ca²=1, cs², E[S]) — независимая реализация той же точной формы', () => {
    for (const cs2 of [0, 0.5, 1, 2, 4] as const) {
      expect(checkExact(pollaczekKhinchineWq(0.6, 1.25, cs2), kingmanWq(0.75, 1, cs2, 1.25)).ok).toBe(true);
    }
  });
  it('МУТАЦИЯ-РЕПРО: формула БЕЗ множителя (1+Cs²)/2 дала бы при Cs²=0 значение ρ/(1−ρ)·E[S]=1.0 — ассерт что НЕ 1.0, а ровно 0.5', () => {
    const wrong = (0.5 / (1 - 0.5)) * 1; // = 1.0: ρ=0.5, E[S]=1 — the "M/M/1 answer" that ignores variance
    const got = pollaczekKhinchineWq(0.5, 1, 0); // M/D/1: exactly half of M/M/1
    expect(checkExact(got, 0.5).ok).toBe(true);
    expect(checkExact(got, wrong).ok).toBe(false); // 0.5 ≠ 1.0: determinism halves Wq
  });
  it('guard (стиль mm1): ρ = λ·E[S] ≥ 1 → throw; отрицательные входы → throw', () => {
    expect(() => pollaczekKhinchineWq(1, 1, 1)).toThrow(/нестационарно/);
    expect(() => pollaczekKhinchineWq(2, 1, 0)).toThrow(/нестационарно/);
    expect(() => pollaczekKhinchineWq(0, 1, 1)).toThrow();
    expect(() => pollaczekKhinchineWq(0.5, 1, -0.1)).toThrow();
  });
});

describe('departureScv: границы ρ (корпус 2.7: Cd² = (1−ρ²)·Ca² + ρ²·Cs² при c=1)', () => {
  it('ρ=0 → Cd² = Ca² (узел прозрачен: уходы = приходы)', () => {
    expect(checkExact(departureScv(0, 2.5, 0.3), 2.5).ok).toBe(true);
    expect(checkExact(departureScv(0, 0.4, 7), 0.4).ok).toBe(true);
  });
  it('ρ=1 → Cd² = Cs² (насыщение: уходы задаёт сервис)', () => {
    expect(checkExact(departureScv(1, 2.5, 0.3), 0.3).ok).toBe(true);
    expect(checkExact(departureScv(1, 0.4, 7), 7).ok).toBe(true);
  });
  it('МУТАЦИЯ-РЕПРО: неверная формула Cd²=(1−ρ)·Ca²+ρ²·Cs² при ρ=0.5, Ca²=2, Cs²=0 дала бы 1.0 — ассерт что ровно 1.5, НЕ 1.0', () => {
    const wrong = (1 - 0.5) * 2 + 0.25 * 0; // = 1.0 (ρ not squared)
    const got = departureScv(0.5, 2, 0);
    expect(checkExact(got, (1 - 0.25) * 2).ok).toBe(true); // 1.5
    expect(checkExact(got, wrong).ok).toBe(false);
  });
  it('guard: ρ вне [0,1] → throw (ρ=1 теперь ВАЛИДНАЯ граница)', () => {
    expect(() => departureScv(-0.1, 1, 1)).toThrow();
    expect(() => departureScv(1.01, 1, 1)).toThrow();
    expect(() => departureScv(1, 1, 1)).not.toThrow();
  });
});

describe('Erlang B (корпус 2.5): аналитика + монотонность', () => {
  it('c=1: B = a/(1+a) аналитически (B(1,1)=0.5, B(3,1)=0.75, B(0.25,1)=0.2)', () => {
    expect(checkExact(erlangB(1, 1), 0.5).ok).toBe(true);
    expect(checkExact(erlangB(3, 1), 0.75).ok).toBe(true);
    expect(checkExact(erlangB(0.25, 1), 0.2).ok).toBe(true);
  });
  it('монотонность по a (при c=2): больше нагрузки → больше блокировок', () => {
    const bs = [0.5, 1, 2, 4].map((a) => erlangB(a, 2));
    for (let i = 1; i < bs.length; i++) expect(bs[i]!).toBeGreaterThan(bs[i - 1]!);
  });
  it('монотонность по c (при a=2): больше серверов → меньше блокировок', () => {
    const bs = [1, 2, 3, 4].map((c) => erlangB(2, c));
    for (let i = 1; i < bs.length; i++) expect(bs[i]!).toBeLessThan(bs[i - 1]!);
  });
  it('санити: P(ждать) в M/M/c ≥ P(блокировки) в M/M/c/c при тех же a, c', () => {
    for (const [a, c] of [[1, 2], [2, 3], [3, 4]] as const) {
      expect(erlangC(a, c)).toBeGreaterThan(erlangB(a, c));
    }
  });
});
