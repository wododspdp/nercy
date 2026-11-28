import { describe, it, expect } from 'vitest';
import type { DemandSpec } from '@ops/tasks';
import { demandSeries } from './demand.js';

const TREND: DemandSpec = { kind: 'spec', trend: { base: 10, slope: 0.5 }, cv: 1 };
const SEASONAL: DemandSpec = { kind: 'spec', trend: { base: 20, slope: 0 }, seasonal: { weekly: [1, 1, 1, 1, 1.5, 0.5, 0.5] }, cv: 1 };
const SPIKE: DemandSpec = { kind: 'spec', trend: { base: 10, slope: 0 }, spikes: [{ at: 5, magnitude: 40, label: 'промо' }], cv: 1 };

describe('demandSeries: детерминизм + наблюдаемость паттернов', () => {
  it('один сид → идентичный ряд; другой → другой', () => {
    expect(demandSeries(TREND, 20, 7).actual).toEqual(demandSeries(TREND, 20, 7).actual);
    expect(demandSeries(TREND, 20, 7).actual).not.toEqual(demandSeries(TREND, 20, 8).actual);
  });

  it('тренд: истинный уровень растёт (level[19] > level[0])', () => {
    const s = demandSeries(TREND, 20, 7);
    expect(s.truthLevel[19]!).toBeGreaterThan(s.truthLevel[0]!);
    expect(s.truthLevel[0]!).toBe(10); // base
    expect(s.truthLevel[10]!).toBe(15); // 10 + 0.5·10
  });

  it('сезонность: пик недели (t≡4) выше провала (t≡5) в истинном уровне', () => {
    const s = demandSeries(SEASONAL, 14, 3);
    expect(s.truthLevel[4]!).toBeGreaterThan(s.truthLevel[5]!); // 1.5 vs 0.5
    expect(s.truthLevel[4]!).toBe(30); // 20·1.5
  });

  it('всплеск: истинный уровень в t=5 подскакивает', () => {
    const s = demandSeries(SPIKE, 12, 1);
    expect(s.truthLevel[5]!).toBe(50); // 10 + 40
    expect(s.truthLevel[4]!).toBe(10);
    expect(s.truthLevel[6]!).toBe(10);
  });

  it('actual зашумлён вокруг истины, но неотрицателен', () => {
    const s = demandSeries(SEASONAL, 50, 42);
    for (const a of s.actual) expect(a).toBeGreaterThanOrEqual(0);
    // mean of actual ≈ mean of truth (the noise is multiplicative, mean~0)
    const ma = s.actual.reduce((x, y) => x + y, 0) / s.actual.length;
    const mt = s.truthLevel.reduce((x, y) => x + y, 0) / s.truthLevel.length;
    expect(Math.abs(ma - mt) / mt).toBeLessThan(0.15);
  });
});
