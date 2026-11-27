/**
 * ЭКРАННЫЙ ЗАМОК НА ТРЕБОВАНИЕ ГЕЙТА (аудит 15.09).
 *
 * Экран обещал «порог сдачи ≥80 %», а в шести блоках из четырнадцати это
 * означает пройти без единой ошибки: при трёх задачах 80 % достигается только
 * на 3/3. Обещание расходилось с правдой, и человек узнавал об этом после сдачи.
 *
 * Замок стоит на ВИДИМОМ тексте, а не на функции `gateNeeded`: она была бы
 * зелёной и в том случае, если бы панель продолжала печатать процент. Ровно так
 * этот проект уже держал зелёным `task-graph::layout`, пока звавший его
 * компонент лежал несмонтированным.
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
 * НАПЕЧАТАННОЕ ЧИСЛО ↔ ВЕРДИКТ ДВИЖКА (независимое ревью 15.09).
 *
 * Тест «число на экране совпадает с тем, по которому считается сдача» был
 * ЦИРКУЛЯРЕН: он рендерил компонент, который зовёт `gateNeeded`, и сверял
 * напечатанное с `gateNeeded(total)` — то есть функцию с самой собой. Живыми
 * замками оставались три вписанные константы (3 → «3 из 3», 7 → «6 из 7»,
 * 2 → «2 из 2»), и мутация `gateNeeded` = `total === 5 ? 5 : ceil(...)` пережила
 * ВЕСЬ набор из 4544 тестов: экран напечатал бы «нужно 5 из 5 — без единой
 * ошибки», хотя `gradeGate` при 4 верных из 5 СДАЁТ.
 *
 * Здесь число ВЫЧИТЫВАЕТСЯ ИЗ ЭКРАНА регуляркой и проверяется ЧУЖИМ маршрутом —
 * настоящим `gradeGate` на настоящих задачах банка: при K−1 верных сдачи быть не
 * должно, при K — должна. Ни одна сторона не пересказывает формулу другой.
 */
describe('экран не врёт: напечатанное K проверено вердиктом gradeGate', () => {
  /** K, ПРОЧИТАННОЕ С ЭКРАНА (а не посчитанное заново). */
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
   * ПУСТОЙ БЛОК. Ветка `total <= 0` печатала «порог сдачи ≥80 %» — тот самый
   * голый процент, ради снятия которого компонент и писался, и вдобавок ложный:
   * `gradeGate([], {})` не сдаётся никогда. Прежний замок «ни один блок не
   * показывает голый процент» перебирал только блоки банка (total > 0) и в эту
   * ветку не заглядывал ни разу.
   */
  it('пустой блок: ни процента, ни обещания сдачи', () => {
    const t = screen(0);
    expect(t, 'голый процент в пустом блоке').not.toContain('%');
    expect(t).toMatch(/сдавать нечего/);
    expect(gradeGate([], {}).passed, 'контроль: движок пустой блок не сдаёт').toBe(false);
  });
});
