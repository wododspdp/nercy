import { describe, it, expect } from 'vitest';
import { validateProblem } from '@ops/tasks';
import { checkExact, checkAnalytic } from '@ops/analytic';
import { solveProblem } from './problem-oracle.js';
import { PROBLEM_BANK } from './problem-bank.js';

describe('ProblemDSL: барьер инварианта «автор/LLM не задаёт value-эталон»', () => {
  const baseValue = {
    id: 'p', block: 'kingman', statement: 'M/M/1 λ=0.9, μ=1. Wq?',
    given: { lambda: 0.9, mu: 1 }, ask: { kind: 'value', expr: 'mm1.Wq' },
    principleTags: ['kingman'],
  };

  it('value-задача БЕЗ answer.value — валидна (oracle заполнит)', () => {
    expect(validateProblem(baseValue).ok).toBe(true);
  });

  it('value-задача С присланным answer.value → REJECT (эталон считает движок)', () => {
    const r = validateProblem({ ...baseValue, answer: { value: 9, toleranceRule: 'analytic' } });
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.path === 'answer.value')).toBe(true);
  });

  it('value без ask.expr → reject; expr без нужного given → reject', () => {
    expect(validateProblem({ ...baseValue, ask: { kind: 'value' } }).ok).toBe(false);
    expect(validateProblem({ ...baseValue, given: { lambda: 0.9 } }).ok).toBe(false); // no mu
  });

  it('неизвестный expr/блок/тег → reject (контролируемые словари)', () => {
    expect(validateProblem({ ...baseValue, ask: { kind: 'value', expr: 'made.up' } }).ok).toBe(false);
    expect(validateProblem({ ...baseValue, block: 'nope' }).ok).toBe(false);
    expect(validateProblem({ ...baseValue, principleTags: ['xxx'] }).ok).toBe(false);
  });

  it('statement > 5 строк → reject', () => {
    expect(validateProblem({ ...baseValue, statement: 'a\nb\nc\nd\ne\nf' }).ok).toBe(false);
  });
});

describe('ProblemDSL: choice-задача (ловушка) курируется', () => {
  const baseChoice = {
    id: 'c', block: 'kingman', statement: 'Применима ли M/M/1 при ρ=1.2?',
    given: { rho: 1.2 },
    ask: { kind: 'choice', options: ['Wq=6', 'Wq=−6', 'неприменимо (ρ≥1)'] },
    answer: { choice: 2, toleranceRule: 'exact' }, trap: true,
    principleTags: ['kingman'],
  };
  it('choice с options + answer.choice — валидна', () => {
    expect(validateProblem(baseChoice).ok).toBe(true);
  });
  it('choice без answer.choice → reject; choice вне диапазона → reject', () => {
    expect(validateProblem({ ...baseChoice, answer: { toleranceRule: 'exact' } }).ok).toBe(false);
    expect(validateProblem({ ...baseChoice, answer: { choice: 9 } }).ok).toBe(false);
  });
});

describe('oracle solveProblem: эталоны из @ops/analytic (ручной пересчёт)', () => {
  it('mm1.Wq(0.9,1)=9; mm1.L(0.5,1)=1; little.L(2,3)=6', () => {
    expect(checkExact(solveProblem({ lambda: 0.9, mu: 1 }, 'mm1.Wq'), 9).ok).toBe(true);
    expect(checkExact(solveProblem({ lambda: 0.5, mu: 1 }, 'mm1.L'), 1).ok).toBe(true);
    expect(checkExact(solveProblem({ lambda: 2, W: 3 }, 'little.L'), 6).ok).toBe(true);
  });
  it('erlangC(1.2,2)=0.45; pooling.ratio(0.6,1,2)=0.375; mmc.Wq(1.2,1,2)=0.5625', () => {
    expect(checkExact(solveProblem({ a: 1.2, c: 2 }, 'erlangC'), 0.45).ok).toBe(true);
    expect(checkExact(solveProblem({ lambda: 0.6, mu: 1, m: 2 }, 'pooling.ratio'), 0.375).ok).toBe(true);
    expect(checkExact(solveProblem({ lambda: 1.2, mu: 1, c: 2 }, 'mmc.Wq'), 0.5625).ok).toBe(true);
  });
  it('mm1k.pK(1,1,4)=0.2 (ρ=1 вырожденный); kingman.Wq(0.8,1,1,1)=4', () => {
    expect(checkExact(solveProblem({ lambda: 1, mu: 1, K: 4 }, 'mm1k.pK'), 0.2).ok).toBe(true);
    expect(checkExact(solveProblem({ rho: 0.8, ca2: 1, cs2: 1, tau: 1 }, 'kingman.Wq'), 4).ok).toBe(true);
  });
});

/**
 * References of the SPC / inventory / LP blocks are checked against PUBLISHED
 * numbers, not against what the engine returned: the truth comes from an
 * independent source (Hillier & Lieberman for Wyndor, Champ & Woodall for ARL,
 * the algebra of Deming's funnel, a manual derivation by complementary
 * slackness), otherwise the test would compare the code with itself.
 *
 * The same checks act as a mutation lock: a broken function in spc.ts /
 * inventory.ts / lp.ts must turn red here, otherwise the problems check nothing.
 */
describe('Ф43 oracle: эталоны новых блоков против независимых источников', () => {
  const WYNDOR = { n: 2, m: 3, c0: 3, c1: 5, a00: 1, a01: 0, b0: 4, a10: 0, a11: 2, b1: 12, a20: 3, a21: 2, b2: 18 };

  it('SPC: ARL(0)=370.4 и ARL(1)=43.9 (опубликованные значения карты Шухарта)', () => {
    expect(checkAnalytic(solveProblem({ delta: 0 }, 'spc.arl'), 370.4, 1e-3).ok).toBe(true);
    expect(checkAnalytic(solveProblem({ delta: 1 }, 'spc.arl'), 43.9, 1e-2).ok).toBe(true);
  });

  it('SPC: воронка Деминга — правило 2 даёт РОВНО 2σ² (алгебра, не замер)', () => {
    expect(checkExact(solveProblem({ rule: 2, sigma2: 4, steps: 1 }, 'spc.funnelVar'), 8).ok).toBe(true);
    expect(checkExact(solveProblem({ rule: 1, sigma2: 4, steps: 1 }, 'spc.funnelVar'), 4).ok).toBe(true);
  });

  it('SPC: Cpk и Ppk на ОДНОМ ряде расходятся 1.58 против 0.87 (ручной пересчёт)', () => {
    const s = [20, 22, 21, 23, 22, 28, 29, 27];
    // σ_within = mR̄/1.128 = 2.142857/1.128 = 1.8997; X̄ = 24
    // Cpk = (35−24)/(3·1.8997) and (24−15)/(3·1.8997) → min = 1.5792
    expect(checkAnalytic(solveProblem({ lsl: 15, usl: 35 }, 'spc.cpk', s), 1.5792, 1e-3).ok).toBe(true);
    // σ_overall = √(84/7) = 3.4641 → Ppk = 9/(3·3.4641) = 0.86603
    expect(checkAnalytic(solveProblem({ lsl: 15, usl: 35 }, 'spc.ppk', s), 0.86603, 1e-4).ok).toBe(true);
  });

  it('Запасы: якорь Ф31 воспроизводится — CSL 92.1% и fill rate 99.75% из ОДНОЙ политики', () => {
    const anchor = { demandMean: 2500, sigmaDemand: 500, leadMean: 2, sigmaLead: 0, orderQty: 10000, ss: 1000 };
    expect(checkAnalytic(solveProblem(anchor, 'inv.csl'), 0.9213504, 1e-5).ok).toBe(true);
    expect(checkAnalytic(solveProblem(anchor, 'inv.fillRate'), 0.9974873, 1e-5).ok).toBe(true);
    // σ_DDLT = σ_D·√L = 500·√2 — closed form for a stable lead time
    expect(checkExact(solveProblem(anchor, 'inv.sigmaDDLT'), 500 * Math.SQRT2, 1e-9).ok).toBe(true);
  });

  it('Запасы: σ_L занижает запас в 5.1 раза (305.94 против 60), EOQ ровно 1.25 при 2Q*', () => {
    const withLead = solveProblem({ leadMean: 9, sigmaDemand: 20, demandMean: 100, sigmaLead: 3 }, 'inv.sigmaDDLT');
    const ignored = solveProblem({ leadMean: 9, sigmaDemand: 20, demandMean: 100, sigmaLead: 0 }, 'inv.sigmaDDLT');
    expect(checkExact(ignored, 60, 1e-9).ok).toBe(true);
    expect(checkAnalytic(withLead / ignored, 5.099, 1e-3).ok).toBe(true);
    expect(checkExact(solveProblem({ q: 200, qStar: 100 }, 'inv.eoqCostRatio'), 1.25).ok).toBe(true);
    expect(checkExact(solveProblem({ q: 50, qStar: 100 }, 'inv.eoqCostRatio'), 1.25).ok).toBe(true);
  });

  it('ЛП: Wyndor Z*=36, y*=(0, 1.5, 1) — Hillier & Lieberman гл. 3', () => {
    expect(checkExact(solveProblem(WYNDOR, 'lp.z'), 36, 1e-9).ok).toBe(true);
    expect(checkExact(solveProblem({ ...WYNDOR, i: 0 }, 'lp.dual'), 0, 1e-9).ok).toBe(true);
    expect(checkExact(solveProblem({ ...WYNDOR, i: 1 }, 'lp.dual'), 1.5, 1e-9).ok).toBe(true);
    expect(checkExact(solveProblem({ ...WYNDOR, i: 2 }, 'lp.dual'), 1, 1e-9).ok).toBe(true);
    // strong duality by an independent calculation: bᵀy = 4·0 + 12·1.5 + 18·1 = 36
    expect(4 * 0 + 12 * 1.5 + 18 * 1).toBe(36);
  });

  it('ЛП: теневая цена — производная, а не множитель (δ=8 даёт 9, а не 12)', () => {
    // within the range (δ≤6) the gain is linear in y₂=1.5; beyond it the basis changes
    expect(checkExact(solveProblem({ ...WYNDOR, i: 1, delta: 4 }, 'lp.deltaZ'), 6, 1e-9).ok).toBe(true);
    expect(checkExact(solveProblem({ ...WYNDOR, i: 1, delta: 8 }, 'lp.deltaZ'), 9, 1e-9).ok).toBe(true);
    // a non-binding constraint: relaxing it is useless by any amount
    expect(checkExact(solveProblem({ ...WYNDOR, i: 0, delta: 5 }, 'lp.deltaZ'), 0, 1e-9).ok).toBe(true);
  });

  it('ЛП: reduced cost объясняет невхождение продукта (−3 при марже выше вошедшего)', () => {
    const lp = {
      n: 3, m: 3, c0: 5, c1: 4, c2: 3,
      a00: 2, a01: 3, a02: 1, b0: 5,
      a10: 4, a11: 1, a12: 2, b1: 11,
      a20: 3, a21: 4, a22: 2, b2: 8,
    };
    // duals (1, 0, 1); column x₂ = (3,1,4) → Aᵀy = 7 > c₂ = 4 ⇒ rc = 4 − 7 = −3
    expect(checkExact(solveProblem({ ...lp, j: 1 }, 'lp.reducedCost'), -3, 1e-9).ok).toBe(true);
    // x₁ and x₃ are basic ⇒ reduced cost = 0
    expect(checkExact(solveProblem({ ...lp, j: 0 }, 'lp.reducedCost'), 0, 1e-9).ok).toBe(true);
    expect(checkExact(solveProblem({ ...lp, j: 2 }, 'lp.reducedCost'), 0, 1e-9).ok).toBe(true);
  });

  it('ЛП: недостающий коэффициент — ошибка, а не молчаливый ноль', () => {
    const broken = { ...WYNDOR } as Record<string, number>;
    delete broken['a21'];
    expect(() => solveProblem(broken, 'lp.z')).toThrow(/a21/);
  });
});

/**
 * ANTI-LESSON. A problem where the typical misconception passes the grader
 * credits exactly what it is aimed against. Here we measure that the NAIVE
 * answer FAILS — a condition for the problem to be meaningful, not decoration.
 */
describe('Ф43 анти-урок: наивный ответ не должен проходить допуск ±10%', () => {
  const truth = (id: string): number => PROBLEM_BANK.find((p) => p.id === id)!.answer!.value!;

  it('UCL: наивное X̄+3s по общему СКО проваливается на ряде со сдвигом', () => {
    const s = PROBLEM_BANK.find((p) => p.id === 's-spc-1')!.sample!;
    const mean = s.reduce((a, b) => a + b, 0) / s.length;
    const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / (s.length - 1));
    expect(checkAnalytic(mean + 3 * sd, truth('s-spc-1')).ok, 'наивный UCL проходит грейдер').toBe(false);
  });

  it('CSL ↔ fill rate: подмена ОДНОЙ метрики другой валится в ОБЕ стороны', () => {
    const csl = truth('s-inv-2');
    const fill = truth('s-inv-3');
    expect(checkAnalytic(csl, fill).ok, 'CSL засчитан за fill rate').toBe(false);
    expect(checkAnalytic(fill, csl).ok, 'fill rate засчитан за CSL').toBe(false);
  });

  it('σ_DDLT: расчёт без разброса срока поставки проваливается', () => {
    const naive = solveProblem({ leadMean: 9, sigmaDemand: 20, demandMean: 100, sigmaLead: 0 }, 'inv.sigmaDDLT');
    expect(checkAnalytic(naive, truth('s-inv-1')).ok).toBe(false);
  });

  it('EOQ: «ошибся вдвое — заплатил вдвое» проваливается (истина 1.25)', () => {
    expect(checkAnalytic(2, truth('s-inv-5')).ok).toBe(false);
  });

  it('Воронка: «вмешательство ничего не меняет, останется σ²» проваливается', () => {
    expect(checkAnalytic(4, truth('s-spc-5')).ok).toBe(false);
  });

  it('Cpk ↔ Ppk: подмена одного индекса другим валится в обе стороны', () => {
    expect(checkAnalytic(truth('s-spc-3'), truth('s-spc-2')).ok).toBe(false);
    expect(checkAnalytic(truth('s-spc-2'), truth('s-spc-3')).ok).toBe(false);
  });

  it('Теневая цена: линейная экстраполяция y·δ = 12 проваливается (истина 9)', () => {
    expect(checkAnalytic(1.5 * 8, truth('s-lp-4')).ok).toBe(false);
  });

  it('Теневые цены Wyndor различимы между собой (нельзя ответить одним числом)', () => {
    const y1 = truth('s-lp-2');
    const y2 = truth('s-lp-3');
    expect(checkAnalytic(y1, y2).ok).toBe(false);
    expect(checkAnalytic(y2, y1).ok).toBe(false);
  });
});

describe('PROBLEM_BANK: value-задачи + ловушки, полное условие + вывод', () => {
  const value = PROBLEM_BANK.filter((p) => p.ask.kind === 'value');
  const traps = PROBLEM_BANK.filter((p) => p.trap);

  it('73 задачи: 50 value (oracle) + 16 ловушек + choice/order блоки', () => {
    // extra templates: the theory blocks grew from 3 to 5 value problems each
    // (repetition without fresh structures degenerates into recognition).
    // Plus 15 value problems and 6 traps for the SPC / inventory / LP blocks.
    expect(PROBLEM_BANK.length).toBe(73);
    expect(value.length).toBe(50);
    expect(traps.length).toBe(16);
    expect(PROBLEM_BANK.filter((p) => p.block === 'forecasting').length).toBe(3);
    expect(PROBLEM_BANK.filter((p) => p.block === 'markov').length).toBe(3);
    expect(PROBLEM_BANK.filter((p) => p.block === 'derivations').length).toBe(2);
    expect(PROBLEM_BANK.filter((p) => p.block === 'sim-literacy').length).toBe(3);
    expect(PROBLEM_BANK.filter((p) => p.ask.kind === 'order').length).toBe(2);
  });
  it('value: числовой эталон от oracle; ловушки: choice-индекс в диапазоне', () => {
    for (const p of value) expect(Number.isFinite(p.answer?.value ?? NaN)).toBe(true);
    for (const p of traps) {
      expect(p.ask.kind).toBe('choice');
      expect(p.answer?.choice).toBeLessThan(p.ask.options!.length);
    }
  });
  it('5 теорминимум-блоков: 5 value + 2 ловушки = 7; задачник: statistics/newsvendor по 3', () => {
    for (const block of ['little', 'kingman', 'pooling', 'buffer', 'toc']) {
      const b = PROBLEM_BANK.filter((p) => p.block === block);
      expect(b.length, `блок ${block}`).toBe(7);
      expect(b.filter((p) => p.trap).length).toBe(2);
      // the additions must be STRUCTURALLY different: at least 3 distinct reference formulas
      const exprs = new Set(b.filter((x) => !x.trap).map((x) => x.ask.expr));
      expect(exprs.size, `блок ${block}: шаблоны отличаются только числами`).toBeGreaterThanOrEqual(3);
    }
    expect(PROBLEM_BANK.filter((p) => p.block === 'statistics').length).toBe(3);
    expect(PROBLEM_BANK.filter((p) => p.block === 'newsvendor').length).toBe(3);
  });
  it('полное УСЛОВИЕ: у каждой context + goal + takeaway (вывод-черновик)', () => {
    for (const p of PROBLEM_BANK) {
      expect(p.context && p.context.length > 0).toBeTruthy();
      expect(p.goal && p.goal.length > 0).toBeTruthy();
      expect(p.takeaway && p.takeaway.length > 0).toBeTruthy();
    }
  });
  it('эталон-стабилен: g-kingman-1 = mm1.Wq(0.9,1) = 9', () => {
    expect(checkExact(PROBLEM_BANK.find((x) => x.id === 'g-kingman-1')!.answer!.value!, 9).ok).toBe(true);
  });
  it('sample-oracle (статистика): mean=6, sd=√10, seMean(10..18)=√2', () => {
    expect(checkExact(solveProblem({}, 'stats.mean', [2, 4, 6, 8, 10]), 6).ok).toBe(true);
    expect(checkExact(solveProblem({}, 'stats.sampleSd', [2, 4, 6, 8, 10]), Math.sqrt(10)).ok).toBe(true);
    expect(checkExact(solveProblem({}, 'stats.seMean', [10, 12, 14, 16, 18]), Math.sqrt(2), 1e-9).ok).toBe(true);
    expect(PROBLEM_BANK.find((x) => x.id === 's-stat-1')!.answer!.value).toBe(6);
  });
  it('Ф14 oracle: markov π0(0.7,0.6)=4/7; birthdeath(0.5,2)=0.125; sim.replications(2,5,1)=100', () => {
    expect(checkExact(solveProblem({ p00: 0.7, p11: 0.6 }, 'markov.pi0'), 4 / 7, 1e-9).ok).toBe(true);
    expect(checkExact(solveProblem({ rho: 0.5, n: 2 }, 'birthdeath.pn'), 0.125).ok).toBe(true);
    expect(checkExact(solveProblem({ z: 2, sigma: 5, E: 1 }, 'sim.replications'), 100).ok).toBe(true);
    // the bank filled the markov value from the engine
    expect(checkExact(PROBLEM_BANK.find((x) => x.id === 's-mk-3')!.answer!.value!, 0.125).ok).toBe(true);
  });
  it('Ф43: три новых блока по 7 задач (5 value + 2 ловушки), формулы разные', () => {
    for (const block of ['spc', 'inventory', 'lp']) {
      const b = PROBLEM_BANK.filter((p) => p.block === block);
      expect(b.length, `блок ${block}`).toBe(7);
      expect(b.filter((p) => p.trap).length, `ловушки блока ${block}`).toBe(2);
      // a block of one formula with different numbers is not a topic but a single template
      const exprs = new Set(b.filter((x) => !x.trap).map((x) => x.ask.expr));
      expect(exprs.size, `блок ${block}: шаблоны отличаются только числами`).toBeGreaterThanOrEqual(3);
      // the topic must equal the FIRST principle tag: today.ts takes the topic of a
      // gate episode as principleTags[0], otherwise a passed block stays "new" forever
      for (const p of b) expect(p.principleTags[0], `${p.id}: тема эпизода`).toBe(block);
    }
  });

  it('Ф14 order: деривации имеют курируемую перестановку (валидна)', () => {
    for (const p of PROBLEM_BANK.filter((x) => x.ask.kind === 'order')) {
      const ord = p.answer!.order!;
      expect(ord.length).toBe(p.ask.steps!.length);
      expect([...ord].sort((a, b) => a - b)).toEqual(ord.map((_, i) => i)); // a permutation of 0..n−1
    }
  });
});
