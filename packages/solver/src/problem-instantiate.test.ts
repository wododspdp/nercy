import { describe, it, expect } from 'vitest';
import { instantiateProblem } from './problem-instantiate.js';
import { PROBLEM_BANK } from './problem-bank.js';
import { solveProblem } from './problem-oracle.js';
import { validateProblem, type Problem } from '@ops/tasks';
import { mm1 } from '@ops/analytic';

/**
 * Problem parameterization (replayability): a problem TEMPLATE → an instance by seed.
 * The invariant "the author/LLM does not compute" must hold: the author only
 * sets bounds and step, the reference number is recomputed by the oracle each time.
 */

const byId = (id: string): Problem => {
  const p = PROBLEM_BANK.find((x) => x.id === id);
  if (!p) throw new Error(`нет задачи ${id}`);
  return p;
};

describe('instantiateProblem — детерминизм и корректность', () => {
  it('один и тот же (id, seed) даёт бит-в-бит одинаковый инстанс', () => {
    const t = byId('g-little-1');
    const a = instantiateProblem(t, 12345);
    const b = instantiateProblem(t, 12345);
    expect(a.problem.given).toEqual(b.problem.given);
    expect(a.problem.statement).toBe(b.problem.statement);
    expect(a.problem.answer?.value).toBe(b.problem.answer?.value);
  });

  it('разные сиды дают РАЗНЫЕ числа (иначе реиграбельности нет)', () => {
    const t = byId('g-little-1');
    const seen = new Set<string>();
    for (let s = 0; s < 40; s++) seen.add(JSON.stringify(instantiateProblem(t, s).problem.given));
    expect(seen.size, 'по 40 сидам должно быть много различных наборов').toBeGreaterThan(8);
  });

  it('ответ ПЕРЕСЧИТАН движком под новые числа, а не унаследован от шаблона', () => {
    const t = byId('g-little-1');
    for (let s = 0; s < 25; s++) {
      const { problem } = instantiateProblem(t, s);
      const expected = mm1(problem.given['lambda']!, problem.given['mu']!).L;
      expect(problem.answer?.value).toBeCloseTo(expected, 9);
    }
  });

  it('число в УСЛОВИИ совпадает с числом, по которому считал oracle', () => {
    // the main parameterization trap: the text shows the old λ, the reference uses the new one
    const t = byId('g-little-3');
    for (let s = 0; s < 25; s++) {
      const { problem } = instantiateProblem(t, s);
      const inText = problem.statement.match(/λ=([\d.]+)/)?.[1];
      expect(inText, `нет λ в тексте: ${problem.statement}`).toBeDefined();
      expect(Number(inText)).toBe(problem.given['lambda']);
      expect(problem.statement).not.toContain('{'); // no unresolved placeholder
    }
  });

  it('инстанс всегда осмыслен: ρ<1 и ответ конечен', () => {
    for (const id of ['g-little-1', 'g-little-3']) {
      for (let s = 0; s < 60; s++) {
        const { problem } = instantiateProblem(byId(id), s);
        const rho = problem.given['lambda']! / problem.given['mu']!;
        expect(rho, `сид ${s}: ρ=${rho}`).toBeLessThan(1);
        expect(Number.isFinite(problem.answer!.value!)).toBe(true);
        expect(problem.answer!.value!).toBeGreaterThan(0);
      }
    }
  });

  it('числа «круглые» — не 0.30000000000000004', () => {
    const t = byId('g-little-1');
    for (let s = 0; s < 40; s++) {
      for (const v of Object.values(instantiateProblem(t, s).problem.given)) {
        expect(String(v).replace('-', '').replace('.', '').length, `некрасивое число ${v}`).toBeLessThanOrEqual(5);
      }
    }
  });

  it('задача БЕЗ vary возвращается как раньше (обратная совместимость)', () => {
    const plain = PROBLEM_BANK.find((p) => !p.vary && p.ask.kind === 'value')!;
    const r = instantiateProblem(plain, 999);
    expect(r.varied).toBe(false);
    expect(r.problem.given).toEqual(plain.given);
  });

  it('инстанс не тащит поле vary (это свойство шаблона)', () => {
    expect(instantiateProblem(byId('g-little-1'), 7).problem.vary).toBeUndefined();
  });
});

describe('БАРЬЕР ИНВАРИАНТА при параметризации', () => {
  it('vary на choice-задаче отбраковывается (её ответ курируется вручную)', () => {
    const choice = PROBLEM_BANK.find((p) => p.ask.kind === 'choice')!;
    const v = validateProblem({ ...choice, vary: { lambda: { min: 1, max: 2, step: 0.5 } } });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('только для value-задач');
  });

  it('vary без плейсхолдера в тексте отбраковывается (условие разойдётся с эталоном)', () => {
    const t = byId('g-little-1');
    const v = validateProblem({ ...t, statement: 'M/M/1: λ=0.5, μ=1.' }); // the numbers are hard-coded, there is no {lambda}
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('нет плейсхолдера');
  });

  it('vary по ключу, которого нет в given, отбраковывается', () => {
    const t = byId('g-little-1');
    const v = validateProblem({ ...t, statement: `${t.statement} {ghost}`, vary: { ...t.vary, ghost: { min: 1, max: 2, step: 1 } } });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('нечего варьировать');
  });

  it('дефолтный given вне диапазона vary отбраковывается', () => {
    const t = byId('g-little-1');
    const v = validateProblem({ ...t, vary: { ...t.vary, lambda: { min: 5, max: 9, step: 1 } } });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('вне диапазона');
  });

  it('автор НЕ может подсунуть ответ в шаблоне (барьер value жив)', () => {
    const t = byId('g-little-1');
    const v = validateProblem({ ...t, answer: { value: 42, toleranceRule: 'analytic' } });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('oracle');
  });
});

describe('дыры, найденные адверсарным ревью cb9f8ff', () => {
  it('H1: markov-шаблон с «вероятностью» вне [0,1] не даёт мусорный эталон', () => {
    // before the fix: 74 of 200 seeds gave π0 = −0.75 / 1.5 — a finite number
    // that passed Number.isFinite and became the "correct answer"
    const tpl = {
      id: 'probe-markov', block: 'markov',
      statement: 'Цепь: p00={p00}, p11=0.7.', goal: 'Найди π0.',
      given: { p00: 0.5, p11: 0.7 },
      vary: { p00: { min: 0.1, max: 1.7, step: 0.2 } },
      ask: { kind: 'value', expr: 'markov.pi0' },
      principleTags: ['little'],
    } as unknown as Problem;
    const v = validateProblem(tpl);
    expect(v.ok, `шаблон обязан пройти схему, чтобы проверить рантайм: ${JSON.stringify(v.issues)}`).toBe(true);
    for (let s = 0; s < 200; s++) {
      const val = instantiateProblem(v.problem!, s).problem.answer?.value;
      if (val === undefined) continue;
      expect(val, `сид ${s}: π0=${val} вне [0,1] — это не вероятность`).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(1);
    }
  });

  it('H2: vary по ключу, не влияющему на эталон, отбраковывается', () => {
    // "λ={lambda}, W={W}" with expr=mm1.L: the player computes L=λ·W from the shown W
    // and fails, because the oracle computed from λ and μ
    const t = byId('g-little-1');
    const v = validateProblem({
      ...t,
      given: { ...t.given, W: 3 },
      statement: 'M/M/1: λ={lambda}, μ={mu}. Заявлено W={W} ч.',
      vary: { ...t.vary, W: { min: 1, max: 5, step: 1 } },
    });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('REQUIRED_GIVEN');
  });

  it('M3: плейсхолдер в context отбраковывается (подстановка только в statement/goal)', () => {
    const t = byId('g-little-1');
    const v = validateProblem({ ...t, context: 'Поток {lambda} гостей/мин.' });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('context');
  });

  it('M3: плейсхолдер без соответствующего vary отбраковывается', () => {
    const t = byId('g-little-1');
    const v = validateProblem({ ...t, statement: `${t.statement} Ещё {ghost}.` });
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v.issues)).toContain('ghost');
  });

  it('M4: ни один инстанс не попадает в допуск ±10% от ДЕФОЛТНОГО ответа', () => {
    // otherwise an answer memorized last time passes on the "new" numbers
    for (const id of ['g-little-1', 'g-little-2', 'g-little-3']) {
      const t = byId(id);
      const def = t.answer!.value!;
      for (let s = 0; s < 150; s++) {
        const { problem, varied } = instantiateProblem(t, s);
        if (!varied) continue;
        const v = problem.answer!.value!;
        expect(
          Math.abs(v - def) > 0.1 * Math.abs(def),
          `${id} сид ${s}: эталон ${v} в допуске от дефолтного ${def} — заученный ответ пройдёт`,
        ).toBe(true);
      }
    }
  });
});

describe('весь банк остаётся валидным после введения vary', () => {
  it('каждая задача банка инстанцируется и её эталон сходится с oracle', () => {
    for (const t of PROBLEM_BANK) {
      if (t.ask.kind !== 'value' || !t.ask.expr) continue;
      const { problem } = instantiateProblem(t, 2026);
      if (t.sample) continue; // sample exprs compute from the sample, not from given
      const expected = solveProblem(problem.given, t.ask.expr);
      expect(problem.answer?.value, `задача ${t.id}`).toBeCloseTo(expected, 9);
    }
  });
});

describe('АНТИ-УРОК: наивное заблуждение не должно проходить грейдер', () => {
  /**
   * A content review found a blocker: g-little-5 teaches "λ_eff ≠ input λ", but
   * in 27.5% of instances the answer "input λ" (exactly that misconception) fell
   * within the ±10% tolerance — the problem credited the wrong understanding.
   *
   * Generalization: if a problem has a KNOWN naive mistake, instances must be
   * generated so that it does NOT pass. Otherwise the trainer reinforces the
   * misconception instead of breaking it.
   */
  const TOL = 0.1;
  const passesAs = (guess: number, truth: number): boolean =>
    Math.abs(guess - truth) <= TOL * Math.abs(truth);

  it('throughput при потерях: ответ «входной λ» не проходит ни на одном сиде', () => {
    const t = byId('g-little-5');
    let leaks = 0;
    for (let s = 0; s < 200; s++) {
      const { problem } = instantiateProblem(t, s);
      const truth = problem.answer!.value!;
      // naive: "what came in went out"
      if (passesAs(problem.given['lambda']!, truth)) leaks++;
    }
    expect(leaks, `наивный ответ прошёл в ${leaks}/200 инстансов — задача учит неверному`).toBe(0);
  });

  it('задача не сводится к «ответ = μ»: есть заметная доля отличимых инстансов', () => {
    // IMPORTANT: "throughput ≈ μ" under overload is not a misconception but correct
    // physics (the server is busy almost all the time). So we require not "never"
    // but that a substantial share of instances DEMAND a real calculation; otherwise
    // the problem degenerates into plugging in μ.
    const t = byId('g-little-5');
    let distinguishable = 0;
    for (let s = 0; s < 200; s++) {
      const { problem } = instantiateProblem(t, s);
      if (!passesAs(problem.given['mu']!, problem.answer!.value!)) distinguishable++;
    }
    expect(
      distinguishable / 200,
      `только ${distinguishable}/200 инстансов отличимы от μ — задача вырождается в подстановку`,
    ).toBeGreaterThan(0.25);
  });

  it('параметризация ЖИВАЯ: у каждой задачи с vary есть ≥5 различных инстансов', () => {
    // g-toc-5 once had a DEAD vary: 200/200 seeds fell back to the default
    // (the anti-memorization filter rejected the whole range), and the tests missed it
    for (const t of PROBLEM_BANK) {
      if (!t.vary || Object.keys(t.vary).length === 0) continue;
      const seen = new Set<string>();
      let varied = 0;
      for (let s = 0; s < 60; s++) {
        const r = instantiateProblem(t, s);
        if (r.varied) varied++;
        seen.add(JSON.stringify(r.problem.given));
      }
      expect(seen.size, `${t.id}: всего ${seen.size} различных инстансов — vary почти мёртв`).toBeGreaterThanOrEqual(5);
      expect(varied, `${t.id}: параметризация не сработала ни разу (фолбэк на дефолт)`).toBeGreaterThan(0);
    }
  });
});
