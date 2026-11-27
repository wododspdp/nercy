import { describe, it, expect } from 'vitest';
import { parseNumInput, significantDigits, numInputStep } from './num-input.js';
import { showNum, shownScale, shownUnit } from '../components/designer/vars-ui.js';

describe('Ф5: поле числа — без тихого «1,5» → 1', () => {
  it('запятая — громко, с подсказкой; не 1 и не 15', () => {
    const p = parseNumInput('1,5');
    expect(p.ok).toBe(false);
    expect(!p.ok && p.reason).toMatch(/через точку \(1\.5\)/);
    expect(parseNumInput('1,500').ok).toBe(false);
  });

  it('мусор после числа — не число (parseFloat давал 12)', () => {
    expect(parseNumInput('12abc').ok).toBe(false);
    expect(parseNumInput('1.2.3').ok).toBe(false);
    expect(parseNumInput('').ok).toBe(false);
  });

  it('законные записи', () => {
    for (const [t, v] of [['1.5', 1.5], [' 42 ', 42], ['-0.25', -0.25], ['.5', 0.5], ['1e3', 1000], ['5.', 5], ['+7', 7]] as const) {
      expect(parseNumInput(t)).toEqual({ ok: true, value: v });
    }
  });

  it('целое поле: дробь и экспонента — отказ', () => {
    expect(parseNumInput('3', true)).toEqual({ ok: true, value: 3 });
    expect(parseNumInput('3.5', true).ok).toBe(false);
    expect(parseNumInput('1e3', true).ok).toBe(false);
  });

  it('больше 15 значащих цифр — громко; 15 — можно; нули по краям не считаются', () => {
    expect(significantDigits('123456789012345')).toBe(15);
    expect(significantDigits('0.000123')).toBe(3);
    expect(significantDigits('1200')).toBe(2);
    expect(parseNumInput('123456789012345').ok).toBe(true);
    const p = parseNumInput('1234567890123456');
    expect(p.ok).toBe(false);
    expect(!p.ok && p.reason).toMatch(/15 значащих/);
    expect(parseNumInput('1e400').ok).toBe(false);
  });
});

describe('Ф5: показ ставки', () => {
  it('ставка в долях «1/год» — на экране «5 %/год»; прочие единицы как были', () => {
    expect(showNum(0.05, '1/год')).toBe('5 %/год');
    expect(showNum(0.012, '1 / мес')).toBe('1.2 %/мес');
    expect(showNum(0.2, '%')).toBe('20 %');
    expect(showNum(3, 'ч')).toBe('3 ч');
    // ревью утра 29.09: копейки от 1000 и мелкие цены не съедаются; двоичный хвост — снимается
    const sp = (s: string): string => s.replace(/\s/g, ' ');
    expect(sp(showNum(1234.56, 'деньги'))).toBe('1 234.56 деньги');
    expect(sp(showNum(-100000000.01, 'деньги'))).toBe('-100 000 000.01 деньги');
    expect(sp(showNum(12345.5, 'деньги'))).toBe('12 345.5 деньги');
    expect(showNum(0.0045, 'деньги/шт')).toBe('0.0045 деньги/шт');
    expect(showNum(0.049999999999999996, 'деньги/мес')).toBe('0.05 деньги/мес');
    expect(sp(showNum(80662.20000000001, 'деньги/год'))).toBe('80 662.2 деньги/год');
    expect(showNum(2, '1/шт')).toBe('2 1/шт');
  });
});

describe('ревью Ф5 HIGH-2: набор «1,5» по буквам не оставляет в модели «1»', () => {
  it('каждый шаг: валидный префикс уходит, отказ возвращает значение до правки', () => {
    const was = 2;
    const steps = ['1', '1,', '1,5'].map((t) => numInputStep(t, false, was));
    expect(steps[0]).toEqual({ commit: 1, bad: null });
    expect(steps[1]!.commit).toBe(2);
    expect(steps[2]!.commit).toBe(2);
    expect(steps[2]!.bad).toMatch(/не принято, осталось 2/);
    expect(numInputStep('12abc', false, undefined)).toMatchObject({ commit: undefined });
    expect(numInputStep('1234567890123456', false, 7).commit).toBe(7);
    expect(numInputStep('', false, 7)).toEqual({ commit: undefined, bad: null });
  });
});

describe('ревью Ф5 MED-5: ввод ставки в тех же единицах, что показ', () => {
  it('«1/год»: показ 5 %/год, ввод ×100, подпись %/год; «1/шт» и «ч» — как было', () => {
    expect(shownScale('1/год')).toBe(100);
    expect(shownUnit('1/год')).toBe('%/год');
    expect(shownScale('%')).toBe(100);
    expect(shownScale('1/шт')).toBe(1);
    expect(shownScale('ч')).toBe(1);
    expect(shownUnit('ч')).toBe('ч');
  });
});
