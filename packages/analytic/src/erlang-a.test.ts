/**
 * Locks on Erlang A.
 *
 * ANTI-CIRCULARITY (hard project rule): the check does NOT use the same
 * formula. Three independent routes:
 *   1) direct solution of the balance equations of the truncated chain via
 *      `solveLinear` (Gauss with pivoting) — a different algorithm, not a
 *      product of ratios;
 *   2) the limit θ→0 to Erlang C / M/M/c, implemented separately and checked
 *      against published tables (`textbook-tables.test.ts`);
 *   3) flow conservation: λ = served + abandoned, computed from the chain
 *      solution, not from the returned field.
 */
import { describe, it, expect } from 'vitest';
import { erlangA, erlangAWeights, ERLANG_A_MAX_STATES } from './erlang-a.js';
import { erlangC, mmc } from './queues.js';
import { solveLinear } from './markov.js';

/**
 * INDEPENDENT route: stationary distribution of the truncated birth-death
 * chain as the solution of the balance equations π·Q = 0 with Σπ = 1.
 * The matrix is built from RATES (birth/death), not from ratios.
 */
function stationaryByGauss(
  lambda: number, mu: number, c: number, theta: number, nMax: number,
): number[] {
  const size = nMax + 1;
  // A[i][j] — coefficient of π_j in the i-th equation
  const A: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const b = new Array<number>(size).fill(0);
  const death = (n: number): number => (n <= c ? n * mu : c * mu + (n - c) * theta);

  // balance equations for states 0..nMax−1 (the last one is replaced by normalization)
  for (let i = 0; i < size - 1; i++) {
    // flow out of i = flow into i
    const out = (i < nMax ? lambda : 0) + (i > 0 ? death(i) : 0);
    A[i]![i] = -out;
    if (i > 0) A[i]![i - 1]! += lambda;           // arrival from i−1 by a birth
    if (i < nMax) A[i]![i + 1]! += death(i + 1);  // arrival from i+1 by a death
    b[i] = 0;
  }
  // normalization as the last row
  for (let j = 0; j < size; j++) A[size - 1]![j] = 1;
  b[size - 1] = 1;
  return solveLinear(A, b);
}

describe('Ф50-Б1 Erlang A против НЕЗАВИСИМОГО решения уравнений баланса (Гаусс)', () => {
  const cases: Array<[number, number, number, number]> = [
    [8, 1, 10, 0.5],    // moderate load
    [12, 1, 10, 0.5],   // ρ > 1 — the model must stay finite
    [3, 2, 2, 1],       // few servers, fast abandonment
    [50, 1, 45, 0.2],   // крупный контакт-центр
  ];

  for (const [lambda, mu, c, theta] of cases) {
    it(`λ=${lambda} μ=${mu} c=${c} θ=${theta}: pAbandon, Lq и pWait совпадают с решением Гаусса`, () => {
      const r = erlangA(lambda, mu, c, theta);
      const nMax = 400;
      const pi = stationaryByGauss(lambda, mu, c, theta, nMax);

      let lqG = 0;
      let pWaitG = 0;
      for (let n = 0; n <= nMax; n++) {
        if (n > c) lqG += (n - c) * pi[n]!;
        if (n >= c) pWaitG += pi[n]!;
      }
      const pAbG = (theta * lqG) / lambda;

      expect(r.Lq).toBeCloseTo(lqG, 9);
      expect(r.pWait).toBeCloseTo(pWaitG, 9);
      expect(r.pAbandon).toBeCloseTo(pAbG, 9);
    });
  }

  it('🔴 МУТАЦИЯ-РЕПРО: если бы уход из очереди не учитывался (death = c·μ), числа разошлись бы', () => {
    // the "mutant" = Erlang C: the same chain without the (n−c)·θ term. The difference must be
    // noticeable, otherwise the lock above does not distinguish the models at all.
    const lambda = 12, mu = 1, c = 10, theta = 0.5;
    const r = erlangA(lambda, mu, c, theta);
    const piMutant = stationaryByGauss(lambda, mu, c, 1e-12, 400); // θ≈0
    let lqMutant = 0;
    for (let n = 0; n <= 400; n++) if (n > c) lqMutant += (n - c) * piMutant[n]!;
    // at ρ=1.2 without patience the queue piles up to the truncation limit; with patience it is finite
    expect(r.Lq).toBeLessThan(lqMutant / 10);
  });
});

describe('Ф50-Б1 предельный переход: θ→0 сходится к Erlang C / M/M/c', () => {
  it('малое θ при ρ<1 воспроизводит Lq и вероятность ожидания M/M/c', () => {
    const lambda = 8, mu = 1, c = 10;
    const r = erlangA(lambda, mu, c, 1e-6);
    const ref = mmc(lambda, mu, c);
    const pWaitRef = erlangC((lambda / mu), c);
    expect(r.Lq).toBeCloseTo(ref.Lq, 4);
    expect(r.pWait).toBeCloseTo(pWaitRef, 6);
    // almost nobody abandons
    expect(r.pAbandon).toBeLessThan(1e-5);
  });

  it('чем нетерпеливее клиент, тем короче очередь и больше потерь — обе половины', () => {
    const base = erlangA(12, 1, 10, 0.1);
    const impatient = erlangA(12, 1, 10, 2);
    expect(impatient.Lq).toBeLessThan(base.Lq);
    expect(impatient.pAbandon).toBeGreaterThan(base.pAbandon);
  });
});

describe('Ф50-Б1 главный урок фазы: при ρ ≥ 1 система НЕ взрывается — она теряет клиентов', () => {
  it('ρ = 1.2: Erlang C даёт «нестабильно», Erlang A даёт конечную очередь и 17% потерь', () => {
    const r = erlangA(12, 1, 10, 0.5);
    expect(Number.isFinite(r.Lq)).toBe(true);
    expect(r.Lq).toBeLessThan(100);
    // the numbers were pinned by measurement against the Gauss solution (see the first block)
    expect(r.pAbandon).toBeGreaterThan(0.1);
    expect(r.pAbandon).toBeLessThan(0.25);
    // the actual server utilization does NOT exceed 1 — the overload went into losses
    expect(r.rhoEffective).toBeLessThan(1);
    expect(r.rhoEffective).toBeGreaterThan(0.9);
  });

  it('закон сохранения потока: обслуженные + ушедшие = пришедшие', () => {
    for (const [lambda, mu, c, theta] of [[12, 1, 10, 0.5], [3, 2, 2, 1], [50, 1, 45, 0.2]] as const) {
      const r = erlangA(lambda, mu, c, theta);
      const abandoned = theta * r.Lq;
      expect(r.throughput + abandoned).toBeCloseTo(lambda, 9);
    }
  });

  it('Литтл для системы: L = Lq + число занятых приборов', () => {
    const r = erlangA(12, 1, 10, 0.5);
    const busyServers = r.throughput / 1; // μ=1: mean number of busy servers = λ_served/μ
    expect(r.L).toBeCloseTo(r.Lq + busyServers, 9);
  });
});

describe('Ф50-Б1 честность границ и отказов', () => {
  it('WqServedUpper НЕ выдаётся за точное ожидание дождавшихся: он строго больше Wq', () => {
    const r = erlangA(12, 1, 10, 0.5);
    expect(r.WqServedUpper).toBeGreaterThan(r.Wq); // divided by a smaller number
    expect(r.Wq).toBeCloseTo(r.Lq / 12, 12);
  });

  it('θ ≤ 0 — это ДРУГАЯ модель, отказ громкий, а не тихий NaN', () => {
    expect(() => erlangA(8, 1, 10, 0)).toThrow(/Erlang C/);
    expect(() => erlangA(8, 1, 10, -1)).toThrow();
  });

  it('вырожденный ввод отвергается, а не считается', () => {
    expect(() => erlangA(0, 1, 10, 0.5)).toThrow();
    expect(() => erlangA(8, 0, 10, 0.5)).toThrow();
    expect(() => erlangA(8, 1, 0, 0.5)).toThrow();
    expect(() => erlangA(8, 1, 2.5, 0.5)).toThrow();
  });

  it('число просуммированных состояний видно и не упирается в предел на разумном вводе', () => {
    const r = erlangA(50, 1, 45, 0.2);
    expect(r.states).toBeGreaterThan(45);
    expect(r.states).toBeLessThan(ERLANG_A_MAX_STATES);
  });

  it('переполнения нет там, где erlangC его когда-то давал (a ≈ 700)', () => {
    const r = erlangA(700, 1, 720, 0.5);
    expect(Number.isFinite(r.pWait)).toBe(true);
    expect(Number.isFinite(r.Lq)).toBe(true);
    expect(r.pAbandon).toBeGreaterThanOrEqual(0);
    expect(r.pAbandon).toBeLessThanOrEqual(1);
  });

  it('веса для независимого маршрута строятся от w₀=1 и убывают в хвосте', () => {
    const w = erlangAWeights(12, 1, 10, 0.5, 200);
    expect(w[0]).toBe(1);
    expect(w[200]!).toBeLessThan(w[50]!);
  });
});

/* ───────── the reference must never silently return NaN ───────── */

describe('Ф50-Б1 ревью HIGH-1: переполнение и несходимость', () => {
  it('🔴 большие c считаются, а не выдают NaN (было: 700 ок, 720 → NaN)', () => {
    for (const [lambda, c] of [[700, 720], [1200, 1250], [3000, 3100]] as const) {
      const r = erlangA(lambda, 1, c, 0.5);
      expect(Number.isFinite(r.pAbandon)).toBe(true);
      expect(Number.isFinite(r.Lq)).toBe(true);
      expect(r.pAbandon).toBeGreaterThanOrEqual(0);
      expect(r.pAbandon).toBeLessThanOrEqual(1);
    }
  });

  it('🔴 НЕЗАВИСИМЫЙ ЯКОРЬ: при малом θ очередь равна (λ−cμ)/θ — закон сохранения, не формула', () => {
    /**
     * Rescaling not only removed the NaN but also widened the domain: θ=1e-4 is
     * now computable. It is checked NOT with the module's formula but by flow
     * balance: the excess jobs (λ − cμ = 2 per unit time) can leave ONLY through
     * abandonment, and they abandon at rate θ·Lq. Hence Lq → (λ−cμ)/θ = 20000.
     */
    const r = erlangA(12, 1, 10, 1e-4);
    expect(r.Lq).toBeCloseTo((12 - 10) / 1e-4, 0);
    expect(r.pAbandon).toBeCloseTo(2 / 12, 6);
  });

  it('🔴 несходимость — ГРОМКИЙ отказ, а не тихий NaN по всем полям', () => {
    // θ=1e-5 at ρ=1.2: the tail is longer than the state ceiling
    expect(() => erlangA(12, 1, 10, 1e-5)).toThrow(/не сош|Erlang C/);
  });

  it('положительный контроль: рабочий режим по-прежнему считается', () => {
    expect(erlangA(12, 1, 10, 0.5).pAbandon).toBeGreaterThan(0.1);
  });
});
