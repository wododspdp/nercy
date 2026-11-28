import { describe, it, expect } from 'vitest';
import { splitCaseKinds, OTHER_KIND } from './case-kinds.js';

describe('Ф6: виды случаев — 80 % + прочее', () => {
  it('ручной подсчёт: 50+20+10 = 80 % → три вида, хвост из двух — «прочее» со списком', () => {
    const s = splitCaseKinds({ обычный: 50, срочный: 20, рецептурный: 10, возврат: 12, претензия: 8 });
    // by volume: regular 50, urgent 20, return 12 → 82 % ≥ 80 %
    expect(s.kinds.map((k) => k.id)).toEqual(['обычный', 'срочный', 'возврат']);
    expect(s.other).toEqual({ id: OTHER_KIND, count: 18, share: 0.18, members: ['рецептурный', 'претензия'] });
    expect(s.kinds.reduce((a, k) => a + k.share, 0) + s.other!.share).toBeCloseTo(1, 12);
  });

  it('ровно 80 % — граница: виды, давшие ровно 80 %, и хватит', () => {
    const s = splitCaseKinds({ а: 50, б: 30, в: 10, г: 10 });
    expect(s.kinds.map((k) => k.id)).toEqual(['а', 'б']);
    expect(s.other?.members).toEqual(['в', 'г']);
  });

  it('равный объём — по имени; хвост из одного вида остаётся видом; ноль — не вид', () => {
    const s = splitCaseKinds({ б: 40, а: 40, в: 20, г: 0 });
    expect(s.kinds.map((k) => k.id)).toEqual(['а', 'б', 'в']);
    expect(s.other).toBeUndefined();
    expect(s.zero).toEqual(['г']); // the zero kind is named, not silently dropped
  });

  it('громко: отрицательное, имя «прочее», покрытие вне (0;1]', () => {
    expect(() => splitCaseKinds({ а: -1 })).toThrow(/≥ 0/);
    expect(() => splitCaseKinds({ [OTHER_KIND]: 3 })).toThrow(/занято/);
    expect(() => splitCaseKinds({ а: 1 }, 0)).toThrow(/покрытие/);
    expect(splitCaseKinds({})).toEqual({ kinds: [], total: 0, zero: [] });
  });
});
