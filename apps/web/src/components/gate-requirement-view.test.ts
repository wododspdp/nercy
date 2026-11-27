/**
 * SCREEN LOCK ON THE GATE REQUIREMENT.
 *
 * The screen promised "pass threshold ≥80 %", while in six blocks of fourteen that
 * means passing without a single mistake: with three tasks 80 % is reached only
 * at 3/3. The promise diverged from the truth, and a person learned that after submitting.
 *
 * The lock is on the VISIBLE text, not on the `gateNeeded` function: it would be
 * green even if the panel kept printing the percent. That is how this project
 * once kept `task-graph::layout` green while the component calling it lay unmounted.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GateRequirement } from './GatesPanel.js';
import { gradeGate, GATE_PASS, type GateAnswer } from '../logic/gate.js';
import type { Problem } from '@ops/tasks';
import { problemsOfBlock } from '@ops/solver';
import { PROBLEM_BANK } from '@ops/solver';
import { visibleText } from './Why.js';

const screen = (total: number): string =>
  visibleText(renderToStaticMarkup(createElement(GateRequirement, { total })));

describe('требование гейта названо числом', () => {
  it('блок из 3 задач: видно «3 из 3» и что ошибиться нельзя', () => {
    const t = screen(3);
    expect(t).toContain('3 из 3');
    expect(t).toContain('без единой ошибки');
  });

  it('блок из 7 задач: видно «6 из 7» и сколько можно ошибиться', () => {
    const t = screen(7);
    expect(t).toContain('6 из 7');
    expect(t).toContain('ошибиться 1');
  });

  it('блок из 2 задач: 2 из 2, тоже без ошибок', () => {
    expect(screen(2)).toContain('2 из 2');
    expect(screen(2)).toContain('без единой ошибки');
  });

  it('ни один реальный блок не показывает голый процент вместо числа', () => {
    for (const block of [...new Set(PROBLEM_BANK.map((p) => p.block))]) {
      const total = problemsOfBlock(block).length;
      expect(screen(total), `блок ${block}`).not.toContain(`${GATE_PASS * 100}%`);
    }
  });
});

/**
 * THE PRINTED NUMBER ↔ THE ENGINE VERDICT.
 *
 * The test "the number on screen equals the one the pass is computed by" was
 * CIRCULAR: it rendered a component that calls `gateNeeded` and compared the
 * printed value with `gateNeeded(total)` — a function with itself. The only live
 * locks were three hard-coded constants (3 → "3 of 3", 7 → "6 of 7",
 * 2 → "2 of 2"), and the mutation `gateNeeded` = `total === 5 ? 5 : ceil(...)` survived
 * THE WHOLE suite: the screen would print "5 of 5 needed — without a single
 * mistake", although `gradeGate` PASSES at 4 correct of 5.
 *
 * Here the number is READ FROM THE SCREEN by a regex and checked by ANOTHER route —
 * the real `gradeGate` on real bank tasks: with K−1 correct there must be no pass,
 * with K — there must. Neither side restates the other's formula.
 */
describe('экран не врёт: напечатанное K проверено вердиктом gradeGate', () => {
  /** K READ FROM THE SCREEN (not recomputed). */
  const printedNeed = (total: number): number => {
    const m = /нужно (\d+) из (\d+)/.exec(screen(total));
    expect(m, `экран блока из ${total} не назвал требование числом`).not.toBeNull();
    expect(Number(m![2]), `экран блока из ${total}: напечатанный размер блока`).toBe(total);
    return Number(m![1]);
  };

  const correctFor = (p: Problem): GateAnswer =>
    p.ask.kind === 'value' ? { value: p.answer!.value! }
      : p.ask.kind === 'order' ? { order: [...p.answer!.order!] }
        : { choice: p.answer!.choice! };
  const WRONG: GateAnswer = { value: -1e9, choice: 9_999, order: [] };
  const passesWith = (ps: Problem[], k: number): boolean => {
    const answers: Record<string, GateAnswer> = {};
    ps.forEach((p, i) => { answers[p.id] = i < k ? correctFor(p) : WRONG; });
    return gradeGate(ps, answers).passed;
  };

  it('блок любого размера 1..12: K с экрана сдаёт, K−1 не сдаёт', () => {
    for (let n = 1; n <= 12; n++) {
      const ps = PROBLEM_BANK.slice(0, n);
      expect(ps, `сцена блока из ${n} обязана существовать`).toHaveLength(n);
      const k = printedNeed(n);
      expect(passesWith(ps, k), `экран обещал ${k} из ${n} — движок обязан сдать`).toBe(true);
      expect(passesWith(ps, k - 1), `экран обещал ${k} из ${n} — ${k - 1} сдавать НЕЛЬЗЯ`).toBe(false);
    }
  });

  it('реальные блоки банка: напечатанное K — ровно граница вердикта', () => {
    for (const block of [...new Set(PROBLEM_BANK.map((p) => p.block))]) {
      const ps = problemsOfBlock(block);
      const k = printedNeed(ps.length);
      expect(passesWith(ps, k), `${block}: экран обещал ${k}/${ps.length}`).toBe(true);
      expect(passesWith(ps, k - 1), `${block}: ${k - 1}/${ps.length} сдавать НЕЛЬЗЯ`).toBe(false);
    }
  });

  it('фраза «без единой ошибки» появляется ровно тогда, когда одна ошибка валит', () => {
    for (const block of [...new Set(PROBLEM_BANK.map((p) => p.block))]) {
      const ps = problemsOfBlock(block);
      const saysNoMistakes = screen(ps.length).includes('без единой ошибки');
      expect(saysNoMistakes, `${block} (${ps.length} задач)`).toBe(!passesWith(ps, ps.length - 1));
    }
  });

  /**
   * AN EMPTY BLOCK. The `total <= 0` branch printed "pass threshold ≥80 %" — the very
   * bare percent the component was written to remove, and a false one too:
   * `gradeGate([], {})` never passes. The earlier lock "no block shows a bare
   * percent" iterated only over bank blocks (total > 0) and never looked into
   * this branch.
   */
  it('пустой блок: ни процента, ни обещания сдачи', () => {
    const t = screen(0);
    expect(t, 'голый процент в пустом блоке').not.toContain('%');
    expect(t).toMatch(/сдавать нечего/);
    expect(gradeGate([], {}).passed, 'контроль: движок пустой блок не сдаёт').toBe(false);
  });
});
