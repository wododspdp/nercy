import { describe, it, expect } from 'vitest';
import { simplexMax, kktCertificate, activeConstraints } from './lp.js';

/**
 * INDEPENDENT route: the LP optimum lies at a vertex of the feasible
 * polytope, so enumerate all intersections of n constraints out of m+n
 * (including x_j ≥ 0), discard the infeasible ones and take the best. The
 * simplex method is not involved — otherwise the test would only prove that
 * the function agrees with itself.
 */
function bruteForceVertices(c: number[], A: number[][], b: number[]): { z: number; x: number[] } {
  const n = c.length;
  const rows: Array<{ a: number[]; rhs: number }> = [
    ...A.map((row, i) => ({ a: [...row], rhs: b[i]! })),
    ...Array.from({ length: n }, (_, j) => ({ a: Array.from({ length: n }, (_, k) => (k === j ? 1 : 0)), rhs: 0 })),
  ];
  const idx = rows.map((_, i) => i);
  const combos: number[][] = [];
  const pick = (start: number, acc: number[]): void => {
    if (acc.length === n) { combos.push([...acc]); return; }
    for (let i = start; i < idx.length; i++) pick(i + 1, [...acc, i]);
  };
  pick(0, []);

  let best = { z: Number.NEGATIVE_INFINITY, x: [] as number[] };
  for (const combo of combos) {
    // solve the n×n system by Gaussian elimination (own implementation — route independence)
    const M = combo.map((i) => [...rows[i]!.a, rows[i]!.rhs]);
    let singular = false;
    for (let col = 0; col < n && !singular; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
      if (Math.abs(M[piv]![col]!) < 1e-12) { singular = true; break; }
      [M[col], M[piv]] = [M[piv]!, M[col]!];
      const pv = M[col]![col]!;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r]![col]! / pv;
        for (let k = col; k <= n; k++) M[r]![k]! -= f * M[col]![k]!;
      }
    }
    if (singular) continue;
    const x = M.map((row, i) => row[n]! / row[i]!);
    // feasibility
    if (x.some((v) => v < -1e-7)) continue;
    let feasible = true;
    for (let i = 0; i < A.length; i++) {
      let lhs = 0;
      for (let j = 0; j < n; j++) lhs += A[i]![j]! * x[j]!;
      if (lhs > b[i]! + 1e-7) { feasible = false; break; }
    }
    if (!feasible) continue;
    const z = c.reduce((acc, cj, j) => acc + cj * x[j]!, 0);
    if (z > best.z) best = { z, x };
  }
  return best;
}

/** Wyndor Glass (Hillier & Lieberman, ch. 3) — the canonical LP anchor. */
const WYNDOR = {
  c: [3, 5],
  A: [[1, 0], [0, 2], [3, 2]],
  b: [4, 12, 18],
};

describe('Ф32: Wyndor Glass — три независимых маршрута к одному ответу', () => {
  it('симплекс даёт x*=(2,6), Z*=36', () => {
    const r = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    expect(r.status).toBe('optimal');
    expect(r.z).toBeCloseTo(36, 9);
    expect(r.x[0]).toBeCloseTo(2, 9);
    expect(r.x[1]).toBeCloseTo(6, 9);
  });

  it('МАРШРУТ 2 — перебор вершин: тот же Z*, без участия симплекса', () => {
    const brute = bruteForceVertices(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    expect(brute.z).toBeCloseTo(36, 9);
    expect(simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b).z).toBeCloseTo(brute.z, 9);
  });

  it('МАРШРУТ 3 — ручной вывод дуалей через комплементарную нежёсткость', () => {
    /**
     * Constraint 1 is inactive (x₁=2 < 4) ⇒ y₁=0.
     * x₁>0 ⇒ the dual constraint for x₁ is active: y₁ + 3y₃ = 3 ⇒ y₃ = 1.
     * x₂>0 ⇒ 2y₂ + 2y₃ = 5 ⇒ y₂ = 1.5.
     * Check: 4·0 + 12·1.5 + 18·1 = 36 = Z*.
     */
    const r = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    expect(r.dual[0]).toBeCloseTo(0, 9);
    expect(r.dual[1]).toBeCloseTo(1.5, 9);
    expect(r.dual[2]).toBeCloseTo(1, 9);
    const dualObj = WYNDOR.b.reduce((acc, bi, i) => acc + bi * r.dual[i]!, 0);
    expect(dualObj).toBeCloseTo(36, 9);
  });

  it('активные ограничения названы верно: первое НЕ упирается', () => {
    const r = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    expect(activeConstraints(WYNDOR.A, WYNDOR.b, r.x)).toEqual([1, 2]);
  });
});

describe('Ф32: теневая цена — это ПРОИЗВОДНАЯ, а не число из таблицы', () => {
  /**
   * The only check proving that the duals are computed rather than just read
   * from some cell: increase the right-hand side and see whether the optimum
   * grew exactly by the shadow price.
   */
  it('увеличение b активного ограничения на δ поднимает Z* ровно на y·δ', () => {
    const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    for (const i of [1, 2]) {
      for (const delta of [0.5, 1]) {
        const b2 = [...WYNDOR.b];
        b2[i] += delta;
        const bumped = simplexMax(WYNDOR.c, WYNDOR.A, b2);
        expect(bumped.z - base.z).toBeCloseTo(base.dual[i]! * delta, 6);
      }
    }
  });

  it('увеличение НЕактивного ограничения не меняет ничего — и цена его нулевая', () => {
    const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    const b2 = [...WYNDOR.b];
    b2[0] += 5;
    expect(simplexMax(WYNDOR.c, WYNDOR.A, b2).z).toBeCloseTo(base.z, 9);
    expect(base.dual[0]).toBeCloseTo(0, 9);
  });

  it('reduced cost объясняет, почему переменная не вошла в план', () => {
    // add a third product that is deliberately unprofitable
    const c = [3, 5, 1];
    const A = [[1, 0, 1], [0, 2, 1], [3, 2, 4]];
    const b = [4, 12, 18];
    const r = simplexMax(c, A, b);
    expect(r.status).toBe('optimal');
    expect(r.x[2]).toBeCloseTo(0, 9);
    expect(r.reducedCosts[2]!).toBeLessThan(0);
    /**
     * A measurement, not an assertion: raising the objective coefficient exactly
     * by |reduced cost| makes the variable indifferent — the optimum does not
     * change, but an alternative optimum appears. Slightly higher — and it must
     * enter the basis, increasing Z*.
     */
    const gap = -r.reducedCosts[2]!;
    const atBreakEven = simplexMax([3, 5, 1 + gap], A, b);
    expect(atBreakEven.z).toBeCloseTo(r.z, 6);
    const above = simplexMax([3, 5, 1 + gap + 0.5], A, b);
    expect(above.z).toBeGreaterThan(r.z + 1e-6);
  });
});

describe('Ф32: KKT-сертификат — замена доверия к собственному коду', () => {
  it('на корректном решении сходятся все четыре условия', () => {
    const r = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    const k = kktCertificate(WYNDOR.c, WYNDOR.A, WYNDOR.b, r);
    expect(k.ok).toBe(true);
    expect(k.primalFeasible).toBe(true);
    expect(k.dualFeasible).toBe(true);
    expect(k.complementarySlackness).toBe(true);
    expect(k.strongDuality).toBe(true);
    expect(k.violations).toEqual([]);
    expect(k.primalObj).toBeCloseTo(k.dualObj, 9);
  });

  it('🔴 подделанное решение сертификат ОТВЕРГАЕТ — каждое условие по отдельности', () => {
    const r = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    // infeasible x
    const badX = kktCertificate(WYNDOR.c, WYNDOR.A, WYNDOR.b, { ...r, x: [10, 10] });
    expect(badX.primalFeasible).toBe(false);
    expect(badX.ok).toBe(false);
    // negative shadow price
    const badY = kktCertificate(WYNDOR.c, WYNDOR.A, WYNDOR.b, { ...r, dual: [-1, 1.5, 1] });
    expect(badY.dualFeasible).toBe(false);
    // non-zero price on an inactive constraint
    const badCs = kktCertificate(WYNDOR.c, WYNDOR.A, WYNDOR.b, { ...r, dual: [2, 1.5, 1] });
    expect(badCs.complementarySlackness).toBe(false);
    // diverging objectives
    const badZ = kktCertificate(WYNDOR.c, WYNDOR.A, WYNDOR.b, { ...r, dual: [0, 1.5, 2] });
    expect(badZ.strongDuality).toBe(false);
  });

  it('на СЛУЧАЙНЫХ задачах сертификат сходится всегда', () => {
    let a = 12345;
    const rnd = (): number => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; };
    let checked = 0;
    for (let t = 0; t < 300; t++) {
      const n = 2 + Math.floor(rnd() * 3);
      const m = 2 + Math.floor(rnd() * 3);
      const c = Array.from({ length: n }, () => 1 + rnd() * 9);
      const A = Array.from({ length: m }, () => Array.from({ length: n }, () => rnd() * 5));
      const b = Array.from({ length: m }, () => 5 + rnd() * 50);
      const r = simplexMax(c, A, b);
      if (r.status !== 'optimal') continue;
      const k = kktCertificate(c, A, b, r);
      expect(k.ok, `инстанс ${t}: ${k.violations.join('; ')}`).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(250);
  });

  it('сертификат не выдаёт заключение по неоптимальному статусу', () => {
    const unb = simplexMax([1], [[-1]], [5]);
    expect(unb.status).toBe('unbounded');
    const k = kktCertificate([1], [[-1]], [5], unb);
    expect(k.ok).toBe(false);
    expect(k.violations[0]).toMatch(/статус unbounded/);
  });
});

describe('Ф32: патологии не притворяются решениями', () => {
  it('неограниченная задача возвращает статус, а не число', () => {
    const r = simplexMax([1, 1], [[-1, 0]], [3]);
    expect(r.status).toBe('unbounded');
    expect(r.x).toEqual([]);
  });

  it('вырожденная задача завершается (правило Бланда), а не крутится вечно', () => {
    // three constraints intersect at one point — classic degeneracy
    const c = [2, 1];
    const A = [[1, 1], [1, 1], [2, 1]];
    const b = [4, 4, 6];
    const r = simplexMax(c, A, b);
    expect(r.status).toBe('optimal');
    expect(kktCertificate(c, A, b, r).ok).toBe(true);
    // the iteration count is finite and small — not "stopped at the limit"
    expect(r.iterations).toBeLessThan(20);
  });

  it('нулевая цель и нулевые коэффициенты не роняют решатель', () => {
    const r = simplexMax([0, 0], [[1, 1]], [5]);
    expect(r.status).toBe('optimal');
    expect(r.z).toBeCloseTo(0, 12);
    expect(r.dual.every((y) => Math.abs(y) < 1e-9)).toBe(true);
  });

  it('мусор на входе отбивается ошибкой, а не молчаливым NaN', () => {
    expect(() => simplexMax([1], [], [])).toThrow(/хотя бы одно ограничение/);
    expect(() => simplexMax([1], [[1]], [1, 2])).toThrow(/длину/);
    expect(() => simplexMax([1], [[1, 2]], [1])).toThrow(/не совпадает/);
    expect(() => simplexMax([1], [[1]], [-1])).toThrow(/b ≥ 0/);
    expect(() => simplexMax([NaN], [[1]], [1])).toThrow(/конечными/);
  });

  it('альтернативные оптимумы: пинится Z*, а не x* (иначе тест ломает смена pivot)', () => {
    // the objective is parallel to a constraint — infinitely many optima
    const c = [1, 1];
    const A = [[1, 1]];
    const b = [10];
    const r = simplexMax(c, A, b);
    expect(r.z).toBeCloseTo(10, 9);
    expect(r.x[0]! + r.x[1]!).toBeCloseTo(10, 9);
    expect(kktCertificate(c, A, b, r).ok).toBe(true);
  });
});

describe('Ф32: согласие с независимым перебором вершин на случайных задачах', () => {
  it('Z* совпадает на 150 инстансах', () => {
    let a = 777;
    const rnd = (): number => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; };
    let compared = 0;
    for (let t = 0; t < 150; t++) {
      const n = 2;
      const m = 2 + Math.floor(rnd() * 2);
      const c = Array.from({ length: n }, () => 1 + rnd() * 9);
      const A = Array.from({ length: m }, () => Array.from({ length: n }, () => 0.5 + rnd() * 4));
      const b = Array.from({ length: m }, () => 5 + rnd() * 30);
      const r = simplexMax(c, A, b);
      if (r.status !== 'optimal') continue;
      const brute = bruteForceVertices(c, A, b);
      expect(r.z, `инстанс ${t}`).toBeCloseTo(brute.z, 6);
      compared++;
    }
    expect(compared).toBeGreaterThan(140);
  });
});
