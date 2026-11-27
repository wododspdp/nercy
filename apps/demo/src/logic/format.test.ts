import { describe, expect, it } from 'vitest';
import { CURRENCIES } from '../config/estimates.js';
import {
  compact,
  formatHoursRange,
  formatMoneyRange,
  formatPercentRange,
  isBelowStep,
  mulRange,
  roundRange,
  roundSignificant,
} from './format.js';

const USD = CURRENCIES[0]!;

describe('округление вилки', () => {
  it('расширяет: низ вниз, верх вверх', () => {
    const r = roundRange({ low: 1234, high: 5678 }, 100);
    expect(r.low).toBeLessThanOrEqual(1234);
    expect(r.high).toBeGreaterThanOrEqual(5678);
    expect(r).toEqual({ low: 1200, high: 5700 });
  });

  it('вилка не схлопывается в точку, даже когда границы рядом', () => {
    const r = roundRange({ low: 1010, high: 1020 }, 100);
    expect(r.high).toBeGreaterThan(r.low);
  });

  /**
   * 🔴 ТЕСТ ПЕРЕПИСАН: прежняя версия САНКЦИОНИРОВАЛА дефект. Она требовала
   * поднимать низ до шага — и на входе $1,04–2,59 страница показывала
   * «$100–200», завышение низа в 96 раз. Замок закреплял ложь, поэтому ревью
   * нашло её, а тесты молчали.
   */
  it('низ округляется честно и может стать нулём — выдумывать сумму нельзя', () => {
    expect(roundRange({ low: 12, high: 40 }, 100).low).toBe(0);
    expect(roundRange({ low: 1.04, high: 2.59 }, 100).low).toBe(0);
  });

  it('мельче шага валюты — это отдельное состояние, а не округление вверх', () => {
    expect(isBelowStep({ low: 1.04, high: 2.59 }, 100)).toBe(true);
    expect(isBelowStep({ low: 40, high: 140 }, 100)).toBe(false);
    // шкала валюты не должна менять вердикт: 2,59 USD и 7 GEL — одна и та же мелочь
    expect(isBelowStep({ low: 2.8, high: 7 }, 250)).toBe(true);
  });
});

describe('запись чисел', () => {
  it('тысячи пишутся компактно и с запятой', () => {
    expect(compact(940)).toBe('940');
    expect(compact(3400)).toBe('3,4k');
    expect(compact(12400)).toBe('12k');
  });

  it('деньги — всегда диапазон с одним символом валюты', () => {
    const s = formatMoneyRange({ low: 3000, high: 6000 }, USD);
    expect(s).toBe('$3–6k');
    expect(s.split('$')).toHaveLength(2);
  });

  /**
   * 🔴 ЗАМОК НА ПОРЯДОК ЧИСЛА. Дефект был найден замером на боевом пути: в
   * рублях уже у средней компании выходило «₽4240–9635k», а на максимуме
   * «₽38385–86010k». Суффикс один на всю вилку, поэтому глаз читает границы в
   * разных порядках — «38 тысяч — 86 миллионов». Замок стережёт не наличие
   * буквы «M», а свойство: перед суффиксом НЕ БЫВАЕТ числа в тысячу и больше.
   */
  it('миллионы пишутся миллионами, а не тысячами тысяч', () => {
    expect(compact(1_000_000)).toBe('1M');
    expect(compact(2_579_250)).toBe('2,6M');
    expect(compact(38_385_000)).toBe('38M');
    // переход между ступенями решается ПОСЛЕ округления: 999 500 → «1000k» → «1M»
    expect(compact(999_500)).toBe('1M');
    expect(compact(999_499)).toBe('999k');
  });

  /**
   * Сетка кончается на десяти миллиардах осознанно: замеренный максимум этой
   * страницы — ₽86 010 000 (все симптомы, 60 человек, 600 заявок, чек 1,8 млн,
   * при потолке в половину выручки), запас к границе сетки — стократный.
   * Выше миллиардов ступени нет, и обещать там читаемую запись честнее не тут,
   * а новой ступенью — если пресеты когда-нибудь вырастут.
   */
  it('перед суффиксом никогда не стоит число в тысячу и больше', () => {
    for (let степень = 3; степень <= 10; степень++) {
      for (const множитель of [1, 1.5, 2.6, 9.99, 99.5, 999.4, 999.6]) {
        const значение = множитель * Math.pow(10, степень);
        if (значение > 1e10) continue; // выше десяти миллиардов ступени нет — см. комментарий
        const текст = compact(значение);
        const число = Number(текст.replace(/[kMB]$/, '').replace(',', '.'));
        expect(число, `${значение} → «${текст}»`).toBeLessThan(1000);
      }
    }
  });

  it('суффикс тысяч схлопывается только когда он общий', () => {
    // разные порядки: убрать «k» у нижней границы значило бы соврать в 1000 раз
    expect(formatMoneyRange({ low: 940, high: 3400 }, USD)).toBe('$940–3,4k');
    expect(formatMoneyRange({ low: 12400, high: 31000 }, USD)).toBe('$12–31k');
    // разные ступени крупных чисел — суффиксы обязаны остаться оба
    expect(formatMoneyRange({ low: 425_000, high: 1_020_000 }, USD)).toBe('$425k–1M');
    expect(formatMoneyRange({ low: 1_151_500, high: 2_579_250 }, USD)).toBe('$1,2–2,6M');
  });

  it('часы округляются целыми и остаются диапазоном', () => {
    expect(formatHoursRange({ low: 12.2, high: 18.9 })).toBe('12–19');
    expect(formatHoursRange({ low: 4.1, high: 4.2 })).toBe('4–5');
  });

  it('доли показываются процентами', () => {
    expect(formatPercentRange({ low: 0.12, high: 0.22 })).toBe('12–22%');
    expect(formatPercentRange({ low: 0.3, high: 0.3 })).toBe('30%');
  });

  it('значащие цифры срезают ложную точность перевода валют', () => {
    expect(roundSignificant(810, 2)).toBe(810);
    expect(roundSignificant(27000, 2)).toBe(27000);
    expect(roundSignificant(1234, 2)).toBe(1200);
    expect(roundSignificant(0, 2)).toBe(0);
  });
});

describe('арифметика вилок', () => {
  it('произведение берёт низ на низ и верх на верх', () => {
    expect(mulRange({ low: 2, high: 3 }, { low: 10, high: 20 })).toEqual({ low: 20, high: 60 });
  });
});
