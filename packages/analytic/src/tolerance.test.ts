import { describe, it, expect } from 'vitest';
import { checkExact, checkAnalytic, checkSim, checkEstimate, checkPinnedBand } from './tolerance.js';

describe('модуль допусков (Прил. E)', () => {
  it('exact: ловит расхождение за eps', () => {
    expect(checkExact(1.0, 1.0).ok).toBe(true);
    expect(checkExact(1.0, 1.0 + 1e-6).ok).toBe(false);
  });

  it('analytic: ±10% относительный', () => {
    expect(checkAnalytic(109, 100).ok).toBe(true);
    expect(checkAnalytic(111, 100).ok).toBe(false);
  });

  it('sim: полоса = max(10%·E, 2·SD)', () => {
    // E=100, SD=20 → band = max(10, 40) = 40
    expect(checkSim(135, 100, 20).ok).toBe(true);
    expect(checkSim(145, 100, 20).ok).toBe(false);
    // with a small SD the 10% term dominates
    expect(checkSim(109, 100, 1).ok).toBe(true);
    expect(checkSim(112, 100, 1).ok).toBe(false);
  });

  it('estimate: |θ̂−θ| ≤ 2·SE', () => {
    expect(checkEstimate(10.4, 10, 0.25).ok).toBe(true); // 1.6·SE
    expect(checkEstimate(10.6, 10, 0.25).ok).toBe(false); // 2.4·SE
  });

  it('pinned: относительное расхождение в закреплённой полосе', () => {
    expect(checkPinnedBand(1.2, 1.0, 0.3).ok).toBe(true); // 20% ∈ [0,30%]
    expect(checkPinnedBand(1.4, 1.0, 0.3).ok).toBe(false); // 40% > 30%
  });
});
