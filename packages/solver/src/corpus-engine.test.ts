import { describe, it, expect } from 'vitest';
import { REF_PRINCIPLES } from '@ops/tasks';
import { detectRules, expectedFalseAlarmRate, arlShewhart } from '@ops/analytic';

/**
 * THE "corpus ↔ engine" LINK.
 *
 * A bug found by an audit lived exactly in this gap: the reference taught the
 * rule "three of four beyond 2 sigma", while the implementation (once written)
 * counts "two of three" — and nothing cross-checked them. Text and code can
 * diverge indefinitely until something forces them to answer the same question.
 *
 * Here we force them: the thresholds named in the reference must be the same
 * ones that fire in `detectRules`.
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
    // exactly two of three beyond 2σ on one side → a signal
    expect(detectRules([2.5, 0, 2.6], limits, ['twoOfThree2sigma'])).toHaveLength(1);
    // one of three → no signal: the threshold is "two", not "any"
    expect(detectRules([2.5, 0, 1.9], limits, ['twoOfThree2sigma'])).toHaveLength(0);
    // "three of four" (the former corpus error) is NOT a rule:
    // three points beyond 2σ in a window of four, without two of them inside one triple, are not caught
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
    // 1/ARL(0) for the 3σ rule must equal the false-alarm rate of that rule
    expect(expectedFalseAlarmRate(['beyond3sigma'])).toBeCloseTo(1 / arlShewhart(0), 12);
  });

  it('корпус перечисляет РОВНО четыре правила — столько же реализовано порогов', () => {
    const s = wheeler();
    for (const n of ['1)', '2)', '3)', '4)']) expect(s).toContain(n);
    expect(s).not.toContain('5)');
  });
});
