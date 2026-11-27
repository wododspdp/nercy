import { describe, it, expect } from 'vitest';
import { REF_PRINCIPLES } from '@ops/tasks';
import { detectRules, expectedFalseAlarmRate, arlShewhart } from '@ops/analytic';

/**
 * Ф30: СВЯЗКА «корпус ↔ движок».
 *
 * Баг, найденный аудитом, жил именно в зазоре: справочник учил правилу «три из
 * четырёх за 2 сигма», а реализация (когда её написали) считает «две из трёх» —
 * и ничто их не сверяло. Текст и код могут расходиться сколько угодно, пока
 * никто не заставит их отвечать на один и тот же вопрос.
 *
 * Здесь заставляем: пороги, названные в справочнике, обязаны быть теми же, что
 * срабатывают в `detectRules`.
 */
const wheeler = (): string => {
  const p = REF_PRINCIPLES.find((x) => x.id === 'p-wheeler-detection-rules');
  if (!p) throw new Error('в корпусе нет p-wheeler-detection-rules');
  return p.statement;
};

describe('Ф30: справочник и движок говорят ОДНО И ТО ЖЕ', () => {
  it('«две из трёх за 2σ»: корпус называет порог — движок его и применяет', () => {
    expect(wheeler()).toContain('Две из трёх подряд');
    const limits = { center: 0, sigma: 1 };
    // ровно две из трёх за 2σ с одной стороны → сигнал
    expect(detectRules([2.5, 0, 2.6], limits, ['twoOfThree2sigma'])).toHaveLength(1);
    // одна из трёх → не сигнал: порог именно «две», а не «любая»
    expect(detectRules([2.5, 0, 1.9], limits, ['twoOfThree2sigma'])).toHaveLength(0);
    // «три из четырёх» (прежняя ошибка корпуса) НЕ является правилом:
    // три точки за 2σ в окне из четырёх без двух ПОДРЯД-в-тройке не ловятся
    expect(detectRules([2.5, 0, 1.0, 2.6], limits, ['twoOfThree2sigma'])).toHaveLength(0);
  });

  it('«четыре из пяти за 1σ»: корпус и движок сходятся', () => {
    expect(wheeler()).toContain('Четыре из пяти подряд');
    const limits = { center: 0, sigma: 1 };
    expect(detectRules([1.2, 1.3, 0, 1.4, 1.5], limits, ['fourOfFive1sigma'])).toHaveLength(1);
    expect(detectRules([1.2, 1.3, 0, 0.5, 1.5], limits, ['fourOfFive1sigma'])).toHaveLength(0);
  });

  it('«восемь подряд»: корпус и движок сходятся, семи НЕ хватает', () => {
    expect(wheeler()).toContain('Восемь точек');
    const limits = { center: 0, sigma: 1 };
    expect(detectRules([0.1, 0.2, 0.1, 0.2, 0.1, 0.2, 0.1], limits, ['run8'])).toHaveLength(0);
    expect(detectRules([0.1, 0.2, 0.1, 0.2, 0.1, 0.2, 0.1, 0.2], limits, ['run8'])).toHaveLength(1);
  });

  it('«вне 3σ»: порог корпуса совпадает с ARL, который считает движок', () => {
    expect(wheeler()).toContain('вне 3-сигма');
    // 1/ARL(0) для правила 3σ обязано совпасть с частотой ложных тревог этого правила
    expect(expectedFalseAlarmRate(['beyond3sigma'])).toBeCloseTo(1 / arlShewhart(0), 12);
  });

  it('корпус перечисляет РОВНО четыре правила — столько же реализовано порогов', () => {
    const s = wheeler();
    for (const n of ['1)', '2)', '3)', '4)']) expect(s).toContain(n);
    expect(s).not.toContain('5)');
  });
});
