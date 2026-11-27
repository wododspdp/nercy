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
    expect(gradeProblem(p, {})).toBe(false); // нет ответа
  });
  it('choice (ловушка): верный индекс ok, иначе нет', () => {
    const t = byId('t-kingman-1'); // answer.choice=2 (неприменимо)
    expect(gradeProblem(t, { choice: 2 })).toBe(true);
    expect(gradeProblem(t, { choice: 0 })).toBe(false);
    expect(gradeProblem(t, {})).toBe(false);
  });
});

describe('gradeGate: порог ≥80%', () => {
  // размер блока меняется при доборе шаблонов — тесты считают ОТ НЕГО, а не от 5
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
   * Название честное: сцена НЕ граничная. `Math.round(N*0.2)` при N=7 даёт одну
   * ошибку, то есть 85.7 %, — саму границу 0.8 проверяет отдельный блок ниже.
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
 * ГРАНИЦА ПОРОГА (аудит 15.09).
 *
 * Тест выше называется «ровно порог 80%», но сцену выводит из самого порога:
 * `wrong = Math.round(N * 0.2)` при N = 7 даёт 1, то есть 6/7 = 85.7 %. Граница
 * не проверялась ни разу, и мутация `score >= GATE_PASS` → `score > GATE_PASS`
 * (студент с ровно 80 % получает «не сдал») пережила ВЕСЬ набор из 4460 тестов.
 * Рядом стоял `expect(GATE_PASS).toBe(0.8)` — он стережёт константу, но не
 * оператор сравнения.
 *
 * Поэтому сцены здесь заданы РАЗМЕРОМ НАБОРА, а не арифметикой от порога:
 * 4 из 5 — это ровно 0.8 при любом значении константы, 3 из 4 — ближайшее
 * значение снизу. Ни одна из них не пересчитывается, если порог поменяют.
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
    expect(ps).toHaveLength(5); // сцена обязана существовать, а не молча выродиться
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
 * ТРЕБОВАНИЕ БЛОКА — ПОВЕДЕНИЕМ, А НЕ РАВЕНСТВОМ С СОБОЙ (независимое ревью 15.09).
 *
 * Тест «фактическое требование блока названо числом», стоявший здесь, не стерёг
 * ничего:
 *   • `exact` он САМ определял как `need(n) === n`, а потом проверял
 *     `expect(t.exact).toBe(t.need === t.n)` — то есть X === X;
 *   • `maxAllOrNothing < minForgiving` арифметически вынуждено при любом пороге
 *     (ceil монотонен), то есть зелено и у сломанной реализации;
 *   • `need` он переписывал ЛОКАЛЬНО и НЕ импортировал `gateNeeded` — `gate.ts`
 *     этим файлом не был заперт вообще.
 * Цена: мутация `gateNeeded` = `total === 5 ? 5 : ceil(...)` пережила весь набор.
 *
 * Здесь замок сверяет ДВА НЕЗАВИСИМЫХ МАРШРУТА: число, которое НАЗЫВАЕТ
 * `gateNeeded`, и вердикт, который ВЫНОСИТ `gradeGate` на настоящих задачах с
 * настоящими ответами. K верных обязано сдаваться, K−1 — нет. Формула нигде не
 * переписана: разойдутся — падает этот тест.
 */
describe('gateNeeded ↔ gradeGate: названное число совпадает с вердиктом', () => {
  const correctFor = (p: Problem): GateAnswer =>
    p.ask.kind === 'value' ? { value: p.answer!.value! }
      : p.ask.kind === 'order' ? { order: [...p.answer!.order!] }
        : { choice: p.answer!.choice! };
  /** заведомо неверно для ЛЮБОГО вида задачи (значение, индекс, перестановка) */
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
      // слева — заявление gateNeeded, справа — поведение gradeGate при ОДНОЙ ошибке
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
 * ДЫРЫ, НАЙДЕННЫЕ ОППОНЕНТОМ (аудит 15.09, второй круг).
 *
 * Три мутации `gate.ts` пережили весь набор из 2136 тестов: «пустой блок сдан»,
 * «order-задачи всегда верны» и «exact молча смягчён до ±10 %». Первые две —
 * про вердикт над человеком, третья — про то, чем этот вердикт считается.
 * Ни одна не была закрыта, потому что тесты проверяли только value и choice.
 */
describe('гейт: вердикт над человеком заперт целиком', () => {
  it('🔴 пустой блок НЕ считается сданным (ноль задач — нечего сдавать)', () => {
    const r = gradeGate([], {});
    expect(r.total).toBe(0);
    expect(r.score).toBe(0);
    expect(r.passed).toBe(false);
  });

  it('🔴 order: неверный порядок шагов — не зачёт', () => {
    const p = byId('s-dv-1'); // «расставь шаги вывода L=λ·W»
    const truth = p.answer!.order!;
    expect(gradeProblem(p, { order: [...truth] })).toBe(true);
    // перестановка двух соседних шагов — уже другой вывод
    const swapped = [...truth];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    expect(gradeProblem(p, { order: swapped })).toBe(false);
    // короче/длиннее и пустой ответ — тоже не зачёт
    expect(gradeProblem(p, { order: truth.slice(0, -1) })).toBe(false);
    expect(gradeProblem(p, {})).toBe(false);
  });

  /*
   * Ветка `exact` для value в банке НЕ ВСТРЕЧАЕТСЯ: все 50 value-задач идут с
   * правилом 'analytic' (осознанная поблажка под ручной счёт, см. шапку gate.ts),
   * а 'exact' стоит только у choice и order. Поэтому сцена собрана руками — иначе
   * мутация «exact → analytic» останется невидимой просто потому, что в данных
   * нет входа в эту ветку. Тест на данных стерёг бы данные, а не код.
   */
  it('🔴 toleranceRule exact не смягчается до аналитического допуска', () => {
    const base = byId('g-kingman-1');
    const truth = base.answer!.value!;
    const exact = { ...base, answer: { ...base.answer!, toleranceRule: 'exact' as const } };
    const analytic = { ...base, answer: { ...base.answer!, toleranceRule: 'analytic' as const } };

    expect(gradeProblem(exact, { value: truth }), 'точный ответ').toBe(true);
    // 5 % мимо: внутри ±10 % (analytic) — и это КОНТРОЛЬ, что сцена вообще живая
    expect(gradeProblem(analytic, { value: truth * 1.05 }), 'analytic: 5% прощает').toBe(true);
    expect(gradeProblem(exact, { value: truth * 1.05 }), 'exact: 5% не прощает').toBe(false);
  });

  it('в банке сегодня НЕТ value-задач с exact — если появятся, поблажка ±10% к ним не применится', () => {
    // наблюдение, а не требование: оно объясняет, почему сцена выше синтетическая
    const exactValues = PROBLEM_BANK.filter((q) => q.ask.kind === 'value' && q.answer?.toleranceRule === 'exact');
    expect(exactValues.map((q) => q.id)).toEqual([]);
  });
});
