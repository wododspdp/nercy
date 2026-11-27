import { describe, expect, it } from 'vitest';
import { addSnapshot, confidenceOf, pointValue, sourcesDisagree, valueAt } from './values';
import type { Snapshot } from './types';

describe('pointValue', () => {
  it('число, три точки → typical, ряд → последний по дате', () => {
    expect(pointValue({ kind: 'number', value: 3 })).toBe(3);
    expect(pointValue({ kind: 'range', range: { best: 1, typical: 2, worst: 9 } })).toBe(2);
    expect(
      pointValue({
        kind: 'series',
        points: [
          { date: '2026-03-01', value: 30 },
          { date: '2026-05-01', value: 50 },
          { date: '2026-04-01', value: 40 },
        ],
      }),
    ).toBe(50);
    expect(pointValue({ kind: 'series', points: [] })).toBeNaN();
  });
});

describe('confidenceOf', () => {
  it('0–1 источник → draft', () => {
    expect(confidenceOf([])).toBe('draft');
    expect(confidenceOf([{ kind: 'interview' }])).toBe('draft');
  });
  it('два источника одного вида — всё ещё draft', () => {
    expect(confidenceOf([{ kind: 'interview', note: 'Аня' }, { kind: 'interview', note: 'Боря' }])).toBe('draft');
  });
  it('≥2 разных вида или хоть один log → confirmed', () => {
    expect(confidenceOf([{ kind: 'interview' }, { kind: 'document' }])).toBe('confirmed');
    expect(confidenceOf([{ kind: 'log' }])).toBe('confirmed');
  });
  it('decided перекрывает всё', () => {
    expect(confidenceOf([], true)).toBe('decided');
    expect(confidenceOf([{ kind: 'log' }], true)).toBe('decided');
  });
});

describe('sourcesDisagree', () => {
  const v = (x: number) => ({ source: { kind: 'interview' as const }, value: { kind: 'number' as const, value: x } });
  it('разброс > порога → расхождение; ≤ порога — нет', () => {
    const d = sourcesDisagree([v(100), v(130)], 0.2);
    expect(d.spread).toBeCloseTo(30 / 130, 12);
    expect(d.disagree).toBe(true);
    expect(sourcesDisagree([v(100), v(110)], 0.2).disagree).toBe(false);
    // exactly at the threshold — not a disagreement (strictly greater)
    expect(sourcesDisagree([v(80), v(100)], 0.2).disagree).toBe(false);
  });
  it('меньше двух значений, нули — без расхождения', () => {
    expect(sourcesDisagree([v(5)], 0.1).disagree).toBe(false);
    expect(sourcesDisagree([v(0), v(0)], 0.1).disagree).toBe(false);
  });
  it('три точки сравниваются по typical', () => {
    const r = { source: { kind: 'document' as const }, value: { kind: 'range' as const, range: { best: 1, typical: 100, worst: 500 } } };
    expect(sourcesDisagree([r, v(100)], 0.01).disagree).toBe(false);
  });
});

describe('снимки', () => {
  it('addSnapshot: порядок по дате, та же дата — замена, вход не мутируется', () => {
    const s0: Snapshot[] = [{ date: '2026-02-01', value: 2 }];
    let s = addSnapshot(s0, { date: '2026-01-01', value: 1 });
    s = addSnapshot(s, { date: '2026-03-01', value: 3 });
    s = addSnapshot(s, { date: '2026-02-01', value: 20 });
    expect(s).toEqual([
      { date: '2026-01-01', value: 1 },
      { date: '2026-02-01', value: 20 },
      { date: '2026-03-01', value: 3 },
    ]);
    expect(s0).toEqual([{ date: '2026-02-01', value: 2 }]);
  });
  it('valueAt: последний снимок ≤ даты; раньше первого — undefined', () => {
    const s: Snapshot[] = [
      { date: '2026-01-01', value: 1 },
      { date: '2026-03-01', value: 3 },
    ];
    expect(valueAt(s, '2025-12-31')).toBeUndefined();
    expect(valueAt(s, '2026-01-01')).toBe(1);
    expect(valueAt(s, '2026-02-15')).toBe(1);
    expect(valueAt(s, '2026-09-28')).toBe(3);
  });
});
