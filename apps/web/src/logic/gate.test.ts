import { describe, it, expect } from 'vitest';
import { PROBLEM_BANK, problemsOfBlock } from '@ops/solver';
import type { Problem } from '@ops/tasks';
import { gradeProblem, gradeGate, gateNeeded, GATE_PASS, type GateAnswer, type GateResult } from './gate.js';

const byId = (id: string) => PROBLEM_BANK.find((p) => p.id === id)!;

describe('gradeProblem: value (допуск Прил.E) и choice (индекс)', () => {
  it('value: точный ответ ok; в пределах ±10% ok; вне — нет', () => {
    const p = byId('g-kingman-1'); // mm1.Wq(0.9,1)=9
    expect(gradeProblem(p, { value: 9 })).toBe(true);
    expect(gradeProblem(p, { value: 8.5 })).toBe(true); // ~5.6% < 10%
    expect(gradeProblem(p, { value: 7 })).toBe(false); // ~22%
    expect(gradeProblem(p, {})).toBe(false); // no answer
  });
  it('choice (ловушка): верный индекс ok, иначе нет', () => {
    const t = byId('t-kingman-1'); // answer.choice=2 (not applicable)
    expect(gradeProblem(t, { choice: 2 })).toBe(true);
    expect(gradeProblem(t, { choice: 0 })).toBe(false);
    expect(gradeProblem(t, {})).toBe(false);
  });
});

describe('gradeGate: порог ≥80%', () => {
  // the block size changes when templates are added — the tests count FROM IT, not from 5
  const problems = problemsOfBlock('kingman');
  const N = problems.length;

  it('все верно → 100%, passed', () => {
    const answers: Record<string, GateAnswer> = {};
    for (const p of problems) {
      answers[p.id] = p.ask.kind === 'value' ? { value: p.answer!.value! } : { choice: p.answer!.choice! };
    }
    const r = gradeGate(problems, answers);
    expect(r.correct).toBe(N);
    expect(r.score).toBe(1);
    expect(r.passed).toBe(true);
  });

  /*
   * An honest name: the scene is NOT a boundary one. `Math.round(N*0.2)` at N=7 gives one
   * mistake, i.e. 85.7 % — the 0.8 boundary itself is checked by a separate block below.
   */
  it(`одна ошибка из ${N} (85.7%) → passed`, () => {
    const answers: Record<string, GateAnswer> = {};
    const wrong = Math.round(N * 0.2);
    problems.forEach((p, i) => {
      if (i < wrong) { answers[p.id] = { value: -999 }; return; }
      answers[p.id] = p.ask.kind === 'value' ? { value: p.answer!.value! } : { choice: p.answer!.choice! };
    });
    const r = gradeGate(problems, answers);
    expect(r.correct).toBe(N - wrong);
    expect(r.score).toBeCloseTo((N - wrong) / N, 6);
    expect(r.passed).toBe(true);
    expect(GATE_PASS).toBe(0.8);
  });

  it(`две ошибки из ${N} → НЕ passed`, () => {
    const answers: Record<string, GateAnswer> = {};
    problems.forEach((p, i) => {
      if (i < 2) { answers[p.id] = { value: -999, choice: 99 }; return; }
      answers[p.id] = p.ask.kind === 'value' ? { value: p.answer!.value! } : { choice: p.answer!.choice! };
    });
    const r = gradeGate(problems, answers);
    expect(r.passed).toBe(false);
  });
});

/**
 * THE THRESHOLD BOUNDARY.
 *
 * The test above was called "exactly the 80% threshold" but derives the scene from the threshold itself:
 * `wrong = Math.round(N * 0.2)` at N = 7 gives 1, i.e. 6/7 = 85.7 %. The boundary
 * was never checked, and the mutation `score >= GATE_PASS` → `score > GATE_PASS`
 * (a student with exactly 80 % gets "failed") survived the WHOLE suite.
 * Next to it stood `expect(GATE_PASS).toBe(0.8)` — it guards the constant but not
 * the comparison operator.
 *
 * So the scenes here are given by SET SIZE, not by arithmetic from the threshold:
 * 4 of 5 is exactly 0.8 for any value of the constant, 3 of 4 is the nearest
 * value below. Neither is recomputed if the threshold is changed.
 */
describe('граница гейта: ровно 80% сдано, чуть ниже — нет', () => {
  const bank = problemsOfBlock('kingman');
  const answersFor = (ps: typeof bank, wrongCount: number): Record<string, GateAnswer> => {
    const answers: Record<string, GateAnswer> = {};
    ps.forEach((p, i) => {
      if (i < wrongCount) { answers[p.id] = { value: -999, choice: 99 }; return; }
      answers[p.id] = p.ask.kind === 'value' ? { value: p.answer!.value! } : { choice: p.answer!.choice! };
    });
    return answers;
  };

  it('4 из 5 = ровно 0.8 → СДАНО (граница включительна)', () => {
    const ps = bank.slice(0, 5);
    expect(ps).toHaveLength(5); // the scene must exist, not silently degenerate
    const r = gradeGate(ps, answersFor(ps, 1));
    expect(r.score).toBe(0.8);
    expect(r.passed).toBe(true);
  });

  it('3 из 4 = 0.75 → не сдано (ближайшее значение снизу)', () => {
    const ps = bank.slice(0, 4);
    expect(ps).toHaveLength(4);
    const r = gradeGate(ps, answersFor(ps, 1));
    expect(r.score).toBe(0.75);
    expect(r.passed).toBe(false);
  });

});

/**
 * THE BLOCK REQUIREMENT — BY BEHAVIOUR, NOT BY EQUALITY WITH ITSELF.
 *
 * The test "the actual block requirement is named as a number" that stood here guarded
 * nothing:
 *   • it defined `exact` ITSELF as `need(n) === n` and then checked
 *     `expect(t.exact).toBe(t.need === t.n)` — i.e. X === X;
 *   • `maxAllOrNothing < minForgiving` is arithmetically forced for any threshold
 *     (ceil is monotone), i.e. green for a broken implementation as well;
 *   • it rewrote `need` LOCALLY and did NOT import `gateNeeded` — `gate.ts`
 *     was not locked by this file at all.
 * The price: the mutation `gateNeeded` = `total === 5 ? 5 : ceil(...)` survived the whole suite.
 *
 * Here the lock compares TWO INDEPENDENT ROUTES: the number that `gateNeeded`
 * NAMES and the verdict that `gradeGate` DELIVERS on real tasks with
 * real answers. K correct must pass, K−1 must not. The formula is not
 * rewritten anywhere: if they diverge, this test fails.
 */
describe('gateNeeded ↔ gradeGate: названное число совпадает с вердиктом', () => {
  const correctFor = (p: Problem): GateAnswer =>
    p.ask.kind === 'value' ? { value: p.answer!.value! }
      : p.ask.kind === 'order' ? { order: [...p.answer!.order!] }
        : { choice: p.answer!.choice! };
  /** certainly wrong for ANY kind of task (value, index, permutation) */
  const WRONG: GateAnswer = { value: -1e9, choice: 9_999, order: [] };

  const verdictWithCorrect = (ps: Problem[], k: number): GateResult => {
    const answers: Record<string, GateAnswer> = {};
    ps.forEach((p, i) => { answers[p.id] = i < k ? correctFor(p) : WRONG; });
    return gradeGate(ps, answers);
  };
  const blocks = (): string[] => [...new Set(PROBLEM_BANK.map((p) => p.block))];

  it('блок ЛЮБОГО размера 1..12: K сдаётся, K−1 не сдаётся', () => {
    for (let n = 1; n <= 12; n++) {
      const ps = PROBLEM_BANK.slice(0, n);
      expect(ps, `сцена блока из ${n} обязана существовать`).toHaveLength(n);
      const k = gateNeeded(n);
      expect(k, `блок ${n}: требование в границах`).toBeGreaterThan(0);
      expect(k, `блок ${n}: требование в границах`).toBeLessThanOrEqual(n);
      expect(verdictWithCorrect(ps, k).passed, `${k} из ${n} обязано сдаваться`).toBe(true);
      expect(verdictWithCorrect(ps, k - 1).passed, `${k - 1} из ${n} сдаваться НЕ должно`).toBe(false);
    }
  });

  it('РЕАЛЬНЫЕ блоки банка: то же требование, проверенное вердиктом', () => {
    for (const block of blocks()) {
      const ps = problemsOfBlock(block);
      const k = gateNeeded(ps.length);
      expect(verdictWithCorrect(ps, k).passed, `${block}: ${k}/${ps.length} обязано сдаваться`).toBe(true);
      expect(verdictWithCorrect(ps, k - 1).passed, `${block}: ${k - 1}/${ps.length} сдаваться НЕ должно`).toBe(false);
    }
  });

  it('«без единой ошибки» — это ВЕРДИКТ движка, а не пересказ формулы', () => {
    const allOrNothing: string[] = [];
    for (const block of blocks()) {
      const ps = problemsOfBlock(block);
      // on the left — the claim of gateNeeded, on the right — the behaviour of gradeGate with ONE mistake
      const claimsNoMistakes = gateNeeded(ps.length) === ps.length;
      const oneMistakePasses = verdictWithCorrect(ps, ps.length - 1).passed;
      expect(claimsNoMistakes, `${block} (${ps.length} задач)`).toBe(!oneMistakePasses);
      if (claimsNoMistakes) allOrNothing.push(`${block} (${ps.length})`);
    }
    expect(allOrNothing.length, `требуют безошибочного прохода: ${allOrNothing.sort().join(', ')}`).toBeGreaterThan(0);
  });

  it('пустой блок: требование 0, и движок его НЕ сдаёт — сдавать нечего', () => {
    expect(gateNeeded(0)).toBe(0);
    expect(gradeGate([], {}).passed).toBe(false);
  });

  it('порог GATE_PASS не переписан молча', () => {
    expect(GATE_PASS).toBe(0.8);
  });
});

/**
 * HOLES FOUND BY AN ADVERSARIAL AUDIT.
 *
 * Three mutations of `gate.ts` survived the whole suite: "an empty block is passed",
 * "order tasks are always correct" and "exact silently relaxed to ±10 %". The first two are
 * about the verdict on a person, the third — about what that verdict is computed from.
 * None was covered, because the tests checked only value and choice.
 */
describe('гейт: вердикт над человеком заперт целиком', () => {
  it('🔴 пустой блок НЕ считается сданным (ноль задач — нечего сдавать)', () => {
    const r = gradeGate([], {});
    expect(r.total).toBe(0);
    expect(r.score).toBe(0);
    expect(r.passed).toBe(false);
  });

  it('🔴 order: неверный порядок шагов — не зачёт', () => {
    const p = byId('s-dv-1'); // "order the steps of deriving L=λ·W"
    const truth = p.answer!.order!;
    expect(gradeProblem(p, { order: [...truth] })).toBe(true);
    // swapping two adjacent steps is already a different derivation
    const swapped = [...truth];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    expect(gradeProblem(p, { order: swapped })).toBe(false);
    // shorter/longer and an empty answer do not pass either
    expect(gradeProblem(p, { order: truth.slice(0, -1) })).toBe(false);
    expect(gradeProblem(p, {})).toBe(false);
  });

  /*
   * The `exact` branch for value does NOT OCCUR in the bank: all 50 value tasks use
   * the 'analytic' rule (a deliberate allowance for hand calculation, see the header of gate.ts),
   * and 'exact' is only on choice and order. So the scene is built by hand — otherwise
   * the mutation "exact → analytic" would stay invisible simply because the data
   * has no entry into this branch. A test on the data would guard the data, not the code.
   */
  it('🔴 toleranceRule exact не смягчается до аналитического допуска', () => {
    const base = byId('g-kingman-1');
    const truth = base.answer!.value!;
    const exact = { ...base, answer: { ...base.answer!, toleranceRule: 'exact' as const } };
    const analytic = { ...base, answer: { ...base.answer!, toleranceRule: 'analytic' as const } };

    expect(gradeProblem(exact, { value: truth }), 'точный ответ').toBe(true);
    // 5 % off: inside ±10 % (analytic) — the CONTROL that the scene is alive at all
    expect(gradeProblem(analytic, { value: truth * 1.05 }), 'analytic: 5% прощает').toBe(true);
    expect(gradeProblem(exact, { value: truth * 1.05 }), 'exact: 5% не прощает').toBe(false);
  });

  it('в банке сегодня НЕТ value-задач с exact — если появятся, поблажка ±10% к ним не применится', () => {
    // an observation, not a requirement: it explains why the scene above is synthetic
    const exactValues = PROBLEM_BANK.filter((q) => q.ask.kind === 'value' && q.answer?.toleranceRule === 'exact');
    expect(exactValues.map((q) => q.id)).toEqual([]);
  });
});
