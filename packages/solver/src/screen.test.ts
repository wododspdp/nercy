import { describe, it, expect } from 'vitest';
import { CURATED, validateTask } from '@ops/tasks';
import { screenTask, maxConfigCost } from './screen.js';

const OPTS = { seed: 101, R: 12, warmup: 800, horizon: 6_000, verifyLimit: 12, maxEnum: 20_000 };

describe('screenTask (гейт генерации)', () => {
  it('нормальная задача принимается (solvable+нетривиальна+закидывание > бюджета)', () => {
    const cafe = CURATED.find((t) => t.id === 't1-little-cafe')!;
    const r = screenTask(cafe, OPTS);
    expect(r.solvable).toBe(true);
    expect(r.nontrivial).toBe(true);
    expect(r.bruteOvershoots).toBe(true); // max 4×100=400 > budget 250
    expect(r.accepted).toBe(true);
  });

  it('тривиальная (старт проходит) отклоняется', () => {
    // the budget is huge, the start is already min=2 servers under light load → passes
    const raw = {
      id: 'gen-trivial', tier: 1, title: 'x', domain: 'classic', narrative: 'a',
      source: { id: 'SRC', route: 'A' },
      stations: [{ id: 'A', serviceMean: 0.3, out: [{ to: 'OUT', prob: 1 }], servers: { min: 2, max: 4, costPerServer: 100 } }],
      demand: { lambda: 0.5, cv: 1 },
      slo: { p95LeadTime: 20 },
      budget: 100_000,
      principleTags: ['little'],
    };
    const task = validateTask(raw).task!;
    const r = screenTask(task, OPTS);
    expect(r.nontrivial).toBe(false);
    expect(r.accepted).toBe(false);
    expect(r.reason).toContain('тривиальна');
  });

  it('закидывание мощностью влезает в бюджет → отклоняется', () => {
    // t2-frontier-tradeoff: max 5×100=500 == budget 500 (not >)
    const ft = CURATED.find((t) => t.id === 't2-frontier-tradeoff')!;
    const r = screenTask(ft, OPTS);
    expect(maxConfigCost(ft)).toBe(500);
    expect(r.bruteOvershoots).toBe(false);
    expect(r.accepted).toBe(false);
  });
});
