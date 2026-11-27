import { describe, it, expect } from 'vitest';
import { CURATED } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import { buildExplainInput, fallbackReview } from './explain-input.js';
import type { RunSummary } from './summary.js';

const cafe = { ...CURATED.find((t) => t.id === 't1-little-cafe')!, frontier: [{ cost: 200, p95: 3 }, { cost: 300, p95: 2 }] };

const summary: RunSummary = {
  kind: 'hidden', pass: true, passRate: 1, p95: 3.1, p95Sd: 0.2, p95Ci: { lo: 2.9, hi: 3.3 }, replications: 5, slo: 8, cost: 400, budget: 250, withinBudget: false,
  bottleneck: 'BAR',
  stations: [{ id: 'BAR', rho: 0.4, Lq: 0.1, WqP95: 0.8, blockedShare: 0, delayContribution: 685, servers: 2 }],
};

describe('buildExplainInput', () => {
  it('топ-узлы по вкладу, дифф с фронтиром, источники принципов', () => {
    const input = buildExplainInput(cafe, { servers: { BAR: 4 }, buffer: {} }, summary, null);
    expect(input.topNodes[0]!.id).toBe('BAR');
    expect(input.task.sources.length).toBe(cafe.principleTags.length);
    // the player spent 400, the cheap frontier point with p95≤8 = 200 → 2× costlier
    expect(input.frontierDiff).not.toBeNull();
    expect(input.frontierDiff!.ratio).toBe(2);
    expect(input.metrics.pass).toBe(true);
  });

  it('LLM не участвует: fallbackReview даёт факты движка', () => {
    const input = buildExplainInput(cafe, fullConfig(cafe), summary, null);
    const text = fallbackReview(input);
    expect(text).toContain('Физика:');
    expect(text).toContain('Теория:');
    expect(text.split('\n').length).toBeLessThanOrEqual(12);
  });
});
