/**
 * The hours lever edits a shift in WHOLE hours (`toHours`). A step with a fractional boundary (`until: 8.5`) was shifted
 * to a whole hour after an edit — in untouched hours too (silently another shift). Now — an honest refusal of the lever in words.
 * Whole boundaries and fractional breaks — as before.
 */
import { describe, it, expect } from 'vitest';
import { applyLever, leverOpProblem, leverProblems, type Lever } from './optimize.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const L = (id: string, ops: Lever['ops']): Lever => ({ id, cost: 1, ops });
type Sched = NonNullable<NonNullable<SandboxNet['resources']>[number]['staffing']>;
const netWith = (staffing: Sched): SandboxNet => ({
  source: { lambda: 0.35, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  resources: [
    { id: 'p', skills: { S: 1 }, staffing },
    { id: 'q', skills: { S: 1 }, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 21, servers: 1 }, { until: 24, servers: 0 }] } },
  ],
});
const LATE = L('поздно', [{ resource: 'p', hours: [[150, 152]], mode: 'present' }]);

describe('Б-460: дробная граница ступени смены — рычаг часов отказывает словами', () => {
  const HALF: Sched = { period: 24, steps: [{ until: 8.5, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] };

  it('until 8,5 — отказ с причиной (leverOpProblem, leverProblems и applyLever — одно и то же)', () => {
    const n = netWith(HALF);
    const why = leverOpProblem(n, LATE.ops[0]);
    expect(why).toContain('граница ступени смены не на целом часе (until: 8,5)');
    expect(why).toMatch(/^часы человека: /);
    expect(leverProblems(n, LATE)).toEqual([{ op: 0, text: why }]);
    expect(() => applyLever(n, LATE)).toThrow('граница ступени смены не на целом часе');
  });

  it('дробная граница только у ДРУГОГО человека — правка этого не отказывает', () => {
    const n = netWith({ period: 24, steps: [{ until: 9, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] });
    n.resources![1]!.staffing = HALF;
    expect(leverOpProblem(n, LATE.ops[0])).toBeNull();
    expect(() => applyLever(n, LATE)).not.toThrow();
  });

  it('целые границы и дробный перерыв — годна, как было; без расписания — годна', () => {
    const n = netWith({ period: 24, steps: [{ until: 9, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }], breaks: [{ from: 12.5, to: 13 }] } as Sched);
    expect(leverOpProblem(n, LATE.ops[0])).toBeNull();
    const bare = netWith(HALF);
    delete bare.resources![0]!.staffing;
    expect(leverOpProblem(bare, LATE.ops[0])).toBeNull();
  });

  it('несколько дробных границ — все названы', () => {
    const n = netWith({ period: 24, steps: [{ until: 8.5, servers: 0 }, { until: 20.25, servers: 1 }, { until: 24, servers: 0 }] });
    expect(leverOpProblem(n, LATE.ops[0])).toContain('until: 8,5, 20,25');
  });
});
