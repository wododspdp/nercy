/**
 * A STEP'S OWN PATIENCE (`StationCfg.patience`). Verified against known answers.
 *
 *  - a single step with its own patience (the source has none) — exact Erlang A (M/M/c+M): abandonment share and Lq;
 *  - the second step of a tandem with its own patience: the output of M/M/c without abandonment is Poisson (Burke) — the second step is Erlang A;
 *  - waiting at a step with its own patience does NOT spend the source's shared budget: after a long queue at the first
 *    step the second one abandons per Erlang A from a FRESH budget (if the budget were spent, almost all who waited would leave);
 *  - a network without the field is unchanged (not a single new field in the result; no patience — no `abandoned`).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './index.js';
import { erlangA } from '@ops/analytic';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const RUN = { warmup: 2_000, horizon: 42_000 };

describe('U2-П9 (Б-861): своё терпение шага — эталон Erlang A', () => {
  it('один шаг, λ=12 μ=1 c=10, своё терпение θ=0,5 (у источника нет) — уходы и Lq по формуле', () => {
    const truth = erlangA(12, 1, 10, 0.5);
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 12), route: 'S' },
        { id: 'S', kind: 'station', servers: 10, service: EXP(1), patience: EXP(2), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    };
    const ab: number[] = []; const lq: number[] = [];
    for (const seed of [1, 2, 3, 4]) {
      const r = simulate(net, { ...RUN, seed });
      ab.push((r.abandoned ?? 0) / r.arrivals);
      lq.push(r.stations[0]!.Lq);
    }
    expect(Math.abs(mean(ab) - truth.pAbandon) / truth.pAbandon).toBeLessThan(0.05);
    expect(Math.abs(mean(lq) - truth.Lq) / truth.Lq).toBeLessThan(0.06);
  });

  it('тандем: S1 (M/M/2 без ухода) → S2 со своим терпением — у S2 Erlang A по Бёрку', () => {
    const truth = erlangA(1.8, 1, 2, 1); // S2: λ=1.8, c=2, patience 1
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.8), route: 'S1' },
        { id: 'S1', kind: 'station', servers: 2, service: EXP(1), out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', kind: 'station', servers: 2, service: EXP(1), patience: EXP(1), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    };
    const ab: number[] = [];
    for (const seed of [5, 6, 7, 8]) {
      const r = simulate(net, { ...RUN, seed });
      const s1 = r.stations.find((s) => s.id === 'S1')!;
      const s2 = r.stations.find((s) => s.id === 'S2')!;
      expect(s1.abandoned).toBe(0); // S1 has no patience of its own, and neither does the source
      ab.push(s2.abandoned! / (s2.served + s2.abandoned!));
    }
    expect(Math.abs(mean(ab) - truth.pAbandon) / truth.pAbandon).toBeLessThan(0.06);
  });

  it('🔴 ожидание шага со своим терпением общий бюджет не тратит: S2 уходит по Erlang A от свежего бюджета', () => {
    // S1: M/M/1 at ρ=0.9 (Wq ≈ 9) with its own "almost infinite" patience; the source budget is exp(2)
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.9), patience: EXP(2), route: 'S1' },
        { id: 'S1', kind: 'station', servers: 1, service: EXP(1), patience: { kind: 'deterministic', mean: 1e6 }, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', kind: 'station', servers: 1, service: EXP(1 / 1.2), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    };
    const truth = erlangA(0.9, 1.2, 1, 0.5);
    const ab: number[] = []; const wq1: number[] = [];
    for (const seed of [21, 22, 23, 24]) {
      const r = simulate(net, { ...RUN, horizon: 82_000, seed });
      const s1 = r.stations.find((s) => s.id === 'S1')!;
      const s2 = r.stations.find((s) => s.id === 'S2')!;
      wq1.push(s1.Wq);
      expect(s1.abandoned).toBe(0);
      ab.push(s2.abandoned! / (s2.served + s2.abandoned!));
    }
    expect(mean(wq1)).toBeGreaterThan(6); // items at S1 really do wait long — were the budget spent, almost all would leave
    expect(Math.abs(mean(ab) - truth.pAbandon) / truth.pAbandon).toBeLessThan(0.08);
  });

  it('без поля — у сети без терпения полей ухода нет (флаг не включается)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.5), route: 'S' },
        { id: 'S', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    };
    const r = simulate(net, { ...RUN, horizon: 5_000, seed: 1 });
    expect(r.abandoned).toBeUndefined();
    expect(r.stations[0]!.abandoned).toBeUndefined();
  });
});
