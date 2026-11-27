import { describe, it, expect } from 'vitest';
import { mm1, little, mmc, mmck, erlangC, erlangB, kingmanWq, mgInfinity } from './queues.js';
import { criticalFractile, eoq, newsvendorNormal, normInv } from './newsvendor.js';
import { checkExact } from './tolerance.js';

describe('M/M/1 закрытые формы (точно)', () => {
  it('ρ=0.5, μ=1, λ=0.5 → учебные значения', () => {
    const r = mm1(0.5, 1);
    expect(checkExact(r.rho, 0.5).ok).toBe(true);
    expect(checkExact(r.L, 1).ok).toBe(true);
    expect(checkExact(r.Lq, 0.5).ok).toBe(true);
    expect(checkExact(r.W, 2).ok).toBe(true);
    expect(checkExact(r.Wq, 1).ok).toBe(true);
  });

  it('тождество Литтла на M/M/1: L = λ·W и Lq = λ·Wq (точно)', () => {
    const lambda = 0.7;
    const r = mm1(lambda, 1);
    expect(checkExact(little(lambda, r.W), r.L).ok).toBe(true);
    expect(checkExact(little(lambda, r.Wq), r.Lq).ok).toBe(true);
  });

  it('нестационарность ρ≥1 → ошибка', () => {
    expect(() => mm1(1.2, 1)).toThrow();
  });
});

describe('Кингман (VUT)', () => {
  it('сводится к M/M/1 точно при Ca²=Cs²=1', () => {
    const lambda = 0.8;
    const mu = 1;
    const r = mm1(lambda, mu);
    const wq = kingmanWq(r.rho, 1, 1, 1 / mu);
    expect(checkExact(wq, r.Wq).ok).toBe(true);
  });

  it('M/G/1 (Поллачек–Хинчин) — Кингман точен при Ca²=1', () => {
    // ρ=0.7, μ=1, cs²=0.25 → Wq = 0.7/0.3 · (1+0.25)/2 · 1
    const wq = kingmanWq(0.7, 1, 0.25, 1);
    expect(checkExact(wq, (0.7 / 0.3) * ((1 + 0.25) / 2)).ok).toBe(true);
  });
});

describe('M/M/c (Erlang C)', () => {
  it('c=1 сводится к M/M/1', () => {
    const r1 = mm1(0.6, 1);
    const rc = mmc(0.6, 1, 1);
    expect(checkExact(rc.Wq, r1.Wq).ok).toBe(true);
    expect(checkExact(erlangC(0.6, 1), 0.6).ok).toBe(true); // P(wait)=ρ at c=1
  });

  it('erlangC(a=1.2, c=2) = 0.45 (числовой пин ряда, c≥2)', () => {
    // by hand: sum=2.2, top=1.8 → 1.8/4.0 = 0.45
    expect(checkExact(erlangC(1.2, 2), 0.45).ok).toBe(true);
    expect(checkExact(mmc(1.2, 1, 2).pWait, 0.45).ok).toBe(true);
    expect(checkExact(mmc(1.2, 1, 2).Wq, 0.5625).ok).toBe(true);
  });

  it('🔴 большая нагрузка: ряд не переполняется (было NaN при c≈1000)', () => {
    /**
     * A direct `a^n/n!` at a=1000 overflows to Infinity, and `Infinity/Infinity`
     * gave NaN — `mmc(1000, 1, 1001).Lq` silently returned NaN instead of a number.
     * Found when sweeping the number of servers into the thousands.
     */
    for (const [lambda, c] of [[1000, 1001], [1000, 1100], [5000, 5100]] as const) {
      const m = mmc(lambda, 1, c);
      expect(Number.isFinite(m.Lq)).toBe(true);
      expect(Number.isFinite(m.pWait)).toBe(true);
      expect(m.pWait).toBeGreaterThan(0);
      expect(m.pWait).toBeLessThanOrEqual(1);
    }
    // and monotonicity holds: more servers → shorter queue
    expect(mmc(1000, 1, 1100).Lq).toBeLessThan(mmc(1000, 1, 1010).Lq);

    // cross-check via an INDEPENDENT route (Erlang B by recursion):
    // C = B / (1 − ρ(1 − B)) — erlangC does not use this formula
    const a = 1000;
    const c = 1050;
    const B = erlangB(a, c);
    const rho = a / c;
    expect(erlangC(a, c)).toBeCloseTo(B / (1 - rho * (1 - B)), 9);
  });

  it('🔴 M/M/c/K: вероятности образуют распределение (Σp_n = 1) при большой нагрузке', () => {
    /**
     * After the weights were normalised, `p0` was computed as `1/sum` although
     * `t[0]` was no longer one — the true p0 multiplied by maxT was returned
     * (at a=8, c=4, K=30 — off by a factor of 1.15e10). The other metrics were
     * right because the factor cancelled, and the only anchor (`mmck(0.5,1,1,3)`,
     * a<1) was blind: there maxT = t[0] = 1.
     *
     * We check not the field but the INVARIANT: the distribution reconstructed
     * from the docstring must sum to one.
     */
    for (const [lambda, c, K] of [[2.4, 3, 10], [3, 2, 2], [5, 2, 15], [8, 4, 30], [0.5, 1, 3]] as const) {
      const r = mmck(lambda, 1, c, K);
      // p_n = p0 · a^n/n! (n ≤ c) and p0 · a^n/(c!·c^(n−c)) (n > c)
      let sum = r.p0;
      let t = 1;
      for (let n = 1; n <= K; n++) {
        t = (t * lambda) / Math.min(n, c);
        sum += r.p0 * t;
      }
      expect(sum).toBeCloseTo(1, 9);
      expect(r.p0).toBeGreaterThan(0);
      expect(r.p0).toBeLessThanOrEqual(1);
      expect(r.pBlock).toBeLessThanOrEqual(1);
    }
  });

  it('pooling: объединённая очередь M/M/2 режет Wq против двух раздельных M/M/1', () => {
    // Separate: two independent flows λ=0.6, each on its own server μ=1 (two queues).
    // Pool: one merged flow λ=1.2 on 2 servers μ=1 (one queue, M/M/2).
    const separate = mm1(0.6, 1).Wq; // 1.5
    const pooled = mmc(1.2, 1, 2).Wq; // 0.5625
    expect(pooled).toBeLessThan(separate);
  });
});

describe('Newsvendor / EOQ', () => {
  it('критический фрактиль', () => {
    expect(checkExact(criticalFractile(3, 1), 0.75).ok).toBe(true);
  });
  it('newsvendor normal: фрактиль 0.5 → заказ = μ', () => {
    expect(checkExact(newsvendorNormal(100, 20, 1, 1), 100, 1e-6).ok).toBe(true);
  });
  it('normInv в хвостах (Acklam, не только p=0.5)', () => {
    expect(checkExact(normInv(0.975), 1.959963985, 1e-4).ok).toBe(true);
    expect(checkExact(normInv(0.99), 2.326347874, 1e-4).ok).toBe(true);
    expect(checkExact(normInv(0.995), 2.575829304, 1e-4).ok).toBe(true);
    expect(checkExact(normInv(0.025), -1.959963985, 1e-4).ok).toBe(true);
    // symmetry
    expect(checkExact(normInv(0.1), -normInv(0.9), 1e-6).ok).toBe(true);
  });
  it('EOQ: D=1000,K=10,h=2 → sqrt(10000)=100', () => {
    expect(checkExact(eoq(1000, 10, 2), 100).ok).toBe(true);
  });
});

/**
 * Cross-validation with SimPy: `rho` in M/M/c/K is the OFFERED load and may be
 * ≥ 1, while the simulator reports the CARRIED utilisation. In the comparison
 * scenario they were 1.2 vs 0.883, and a direct comparison would read as "a 36%
 * engine error". The test keeps the distinction explicit so that the
 * `rhoActual` field cannot be lost quietly.
 */
describe('M/M/c/K: предложенная нагрузка против реализованной', () => {
  it('при перегрузке rho ≥ 1, а rhoActual строго меньше 1', () => {
    const r = mmck(2.4, 1, 2, 5); // offered ρ = 1.2
    expect(r.rho).toBeGreaterThan(1);
    expect(r.rhoActual).toBeLessThan(1);
    expect(r.rhoActual).toBeGreaterThan(0);
  });

  it('реализованная загрузка считается по ПРИНЯТОМУ потоку', () => {
    const lambda = 2.4; const mu = 1; const c = 2; const K = 5;
    const r = mmck(lambda, mu, c, K);
    // independent route: λ·(1−pBlock)/(c·μ)
    expect(r.rhoActual).toBeCloseTo((lambda * (1 - r.pBlock)) / (c * mu), 12);
    // and it is NOT the same as the offered load
    expect(Math.abs(r.rho - r.rhoActual)).toBeGreaterThan(0.3);
  });

  it('без потерь обе величины совпадают — различие берётся именно из потерь', () => {
    const r = mmck(0.5, 1, 1, 200); // large capacity, pBlock ≈ 0
    expect(r.pBlock).toBeLessThan(1e-9);
    expect(r.rhoActual).toBeCloseTo(r.rho, 9);
  });
});

describe('Ф53: M/G/∞ — узел без очереди', () => {
  it('L = λ·E[S] (Литтл при бесконечных приборах)', () => {
    expect(mgInfinity(0.8, 5).L).toBeCloseTo(4, 12);
    expect(mgInfinity(2, 12).L).toBeCloseTo(24, 12);
  });

  it('🔴 дисперсия РАВНА среднему — распределение пуассоновское (Такач)', () => {
    /* This is the second independent route for checking the engine. A "drop the
       variance" mutation survived the core locks: those compared the simulator's
       MEASUREMENT, while the reference itself was not pinned by anything. */
    for (const [lam, s] of [[0.8, 5], [2, 12], [0.1, 100]] as Array<[number, number]>) {
      const r = mgInfinity(lam, s);
      expect(r.variance).toBe(r.L);
      expect(r.variance).toBeGreaterThan(0);
    }
  });

  it('ожидания в очереди НЕТ, а время в системе = время в пути', () => {
    const r = mgInfinity(0.8, 5);
    expect(r.Wq).toBe(0);
    expect(r.W).toBe(5);
  });

  it('вырожденный вход отвергается громко, а не считается', () => {
    expect(() => mgInfinity(0, 5)).toThrow();
    expect(() => mgInfinity(-1, 5)).toThrow();
    expect(() => mgInfinity(0.8, -1)).toThrow();
  });
});
