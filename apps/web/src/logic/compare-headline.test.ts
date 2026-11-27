/** The comparison conclusion in one phrase. The verdict comes from the report (the same statistics); here only the presentation. */
import { describe, it, expect } from 'vitest';
import { compareHeadline } from './compare-headline.js';

const metric = { label: 'p95 времени прохода', lowerIsBetter: true };
const base = { id: 'A', label: 'Как есть', mean: 30.8201, verdict: 'baseline' };

describe('compareHeadline', () => {
  it('лучше — было → стало, во сколько раз, без 4 знаков после запятой (замер CDP: 30,8 → 7,8)', () => {
    const h = compareHeadline([base, { id: 'B', label: 'Вариант 1', mean: 7.7814, verdict: 'better' }], 'A', metric);
    expect(h).toEqual([{ id: 'B', tone: 'good', text: 'Вариант 1 лучше: p95 времени прохода 30,8 → 7,8 (в 4 раза меньше)' }]);
  });
  it('хуже — так и сказано, тон предупреждения', () => {
    const h = compareHeadline([base, { id: 'B', label: 'Вариант 2', mean: 45, verdict: 'worse' }], 'A', metric);
    expect(h[0]).toMatchObject({ tone: 'bad', text: 'Вариант 2 хуже: p95 времени прохода 30,8 → 45 (в 1,5 раза больше)' });
  });
  it('малая разница — «на N», а не «в 1 раз»', () => {
    const h = compareHeadline([base, { id: 'B', label: 'В', mean: 29.5, verdict: 'better' }], 'A', metric);
    expect(h[0]!.text).toBe('В лучше: p95 времени прохода 30,8 → 29,5 (меньше на 1,3)');
  });
  it('различить нельзя — словами и сколько повторов нужно; без числа — без хвоста', () => {
    expect(compareHeadline([base, { id: 'B', label: 'В', mean: 30, verdict: 'indistinguishable', replicationsNeeded: 46 }], 'A', metric)[0])
      .toMatchObject({ tone: 'neutral', text: 'В: разница не видна на этой точности (30,8 → 30) — чтобы различить, нужно ≈46 повторов' });
    expect(compareHeadline([base, { id: 'B', label: 'В', mean: 30, verdict: 'indistinguishable', replicationsNeeded: null }], 'A', metric)[0]!.text)
      .toBe('В: разница не видна на этой точности (30,8 → 30)');
  });
  it('нет базы или база не измерена — нет вывода (не выдумывать)', () => {
    expect(compareHeadline([{ id: 'B', label: 'В', mean: 1, verdict: 'better' }], 'A', metric)).toEqual([]);
    expect(compareHeadline([{ ...base, mean: NaN }, { id: 'B', label: 'В', mean: 1, verdict: 'better' }], 'A', metric)).toEqual([]);
  });
});
