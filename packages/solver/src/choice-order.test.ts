/**
 * 🔴 АНТИ-ГЕЙМИНГ: ПОЗИЦИЯ ВЕРНОГО ВАРИАНТА НЕ ДОЛЖНА БЫТЬ ПОДСКАЗКОЙ.
 *
 * ЗАМЕР БАНКА (21 задача с выбором, по три варианта): верный стоял вторым в 16
 * случаях, третьим в пяти, ПЕРВЫМ — ни разу. Стратегия «всегда второй» давала
 * 76.2 % без знания предмета против 33 % случайного угадывания, а правило
 * «первый никогда не верен» выучивается с двух задач.
 *
 * Тренажёр, где три четверти набираются, не читая условие, измеряет не
 * понимание, а память о вёрстке банка.
 */
import { describe, it, expect } from 'vitest';
import { PROBLEM_BANK } from './problem-bank.js';
import { instantiateProblem } from './problem-instantiate.js';

const CHOICE = PROBLEM_BANK.filter((p) => p.ask.kind === 'choice');
const SEEDS = Array.from({ length: 30 }, (_, i) => i + 1);

describe('сцена не вырождена', () => {
  it('в банке есть задачи с выбором, и их не одна', () => {
    expect(CHOICE.length).toBeGreaterThan(10);
  });

  it('🔴 РЕПРО ДЕФЕКТА: в САМОМ БАНКЕ позиция верного варианта перекошена', () => {
    /* Это и есть замер «до»: без перемешивания стратегия «всегда один и тот же
       номер» проходит намного лучше случайной. Проверяем банк как данные — если
       кто-то однажды выровняет банк руками, тест это заметит и скажет, что
       перекоса больше нет. */
    const raw: Record<number, number> = {};
    for (const p of CHOICE) {
      const k = p.answer!.choice!;
      raw[k] = (raw[k] ?? 0) + 1;
    }
    const best = Math.max(...Object.values(raw));
    expect(best / CHOICE.length).toBeGreaterThan(0.5); // перекос в исходных данных реален
  });
});

describe('🔴 после инстанцирования позиция ничего не значит', () => {
  const counts: Record<number, number> = {};
  let total = 0;
  for (const p of CHOICE) {
    for (const seed of SEEDS) {
      const k = instantiateProblem(p, seed).problem.answer!.choice!;
      counts[k] = (counts[k] ?? 0) + 1;
      total += 1;
    }
  }

  it('«всегда один и тот же номер» больше не бьёт случайное угадывание', () => {
    const best = Math.max(...Object.values(counts));
    const nOpts = 3; // в банке у всех задач три варианта
    // 0.45 — не «красивое число», а потолок с запасом на шум при 630 инстансах:
    // равномерность дала бы 1/3, прежний перекос — 0.76
    expect(best / total).toBeLessThan(0.45);
    expect(best / total).toBeGreaterThan(1 / nOpts - 0.1); // и не перекос в другую сторону
  });

  it('🔴 ПЕРВЫЙ вариант перестал быть «никогда не верным»', () => {
    expect(counts[0] ?? 0).toBeGreaterThan(total * 0.2);
  });

  it('используются ВСЕ позиции, а не две из трёх', () => {
    expect(Object.keys(counts).sort()).toEqual(['0', '1', '2']);
  });
});

describe('перемешивание честное, а не «подвинули ответ»', () => {
  it('🔴 текст верного варианта тот же — переставлены варианты, а не подменён ответ', () => {
    for (const p of CHOICE) {
      const rightText = p.ask.options![p.answer!.choice!]!;
      for (const seed of [1, 7, 42]) {
        const inst = instantiateProblem(p, seed).problem;
        expect(inst.ask.options![inst.answer!.choice!]).toBe(rightText);
      }
    }
  });

  it('набор вариантов сохраняется целиком — ничего не потеряно и не добавлено', () => {
    for (const p of CHOICE) {
      const inst = instantiateProblem(p, 5).problem;
      expect([...inst.ask.options!].sort()).toEqual([...p.ask.options!].sort());
    }
  });

  it('детерминизм: один и тот же (id, seed) — тот же порядок', () => {
    for (const p of CHOICE.slice(0, 5)) {
      const a = instantiateProblem(p, 11).problem;
      const b = instantiateProblem(p, 11).problem;
      expect(a.ask.options).toEqual(b.ask.options);
      expect(a.answer!.choice).toBe(b.answer!.choice);
    }
  });

  it('разные сиды дают РАЗНЫЙ порядок хотя бы у части задач', () => {
    const differs = CHOICE.filter((p) => {
      const a = instantiateProblem(p, 1).problem.ask.options!.join('|');
      const b = instantiateProblem(p, 2).problem.ask.options!.join('|');
      return a !== b;
    });
    expect(differs.length).toBeGreaterThan(CHOICE.length / 2);
  });
});
