/**
 * A TRANSIT INSIDE A PARALLEL BRANCH ("cutting in parallel with purchasing from a supplier").
 *
 *  - one branch starts with a transit, the other is a station with spare servers: assembly = max(exp(1), exp(2)),
 *    E[max] = 1 + 2 − 1/(1 + 0.5) = 2.333 (without queues the cycle time is exactly this maximum);
 *  - a branch "station → transit → join" gives the same number (a transit inside a branch is pass-through);
 *  - a branch "transit → exit" bypassing the join is rejected BEFORE the run (previously only caught at runtime).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const DET = (mean: number) => ({ kind: 'deterministic' as const, mean });
const RUN = { seed: 3, warmup: 1_000, horizon: 61_000 };
const EMAX = 1 + 2 - 1 / (1 + 0.5);

const net = (supplyFirst: boolean): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.3), route: 'F' },
    { id: 'F', kind: 'fork', branches: supplyFirst ? ['CUT', 'SUP'] : ['CUT', 'BUY'] },
    { id: 'CUT', kind: 'station', servers: 100, service: EXP(1), out: [{ to: 'J', prob: 1 }] },
    ...(supplyFirst ? [] : [{ id: 'BUY', kind: 'station' as const, servers: 100, service: DET(1e-9), out: [{ to: 'SUP', prob: 1 }] }]),
    { id: 'SUP', kind: 'transit', time: EXP(2), out: [{ to: 'J', prob: 1 }] },
    { id: 'J', kind: 'join', out: [{ to: 'OUT', prob: 1 }] },
    { id: 'OUT', kind: 'sink' },
  ],
} as NetworkCfg);

describe('U2-П9 (Б-862): дорога в ветви параллели', () => {
  it('ветвь начинается дорогой — время сборки = E[max(exp(1), exp(2))] = 2,333', () => {
    const r = simulate(net(true), RUN);
    expect(r.forkJoin!.abortedParents).toBe(0);
    expect(Math.abs(r.leadMean - EMAX) / EMAX).toBeLessThan(0.03);
  });
  it('ветвь «станция → дорога → барьер» — то же число', () => {
    const r = simulate(net(false), RUN);
    expect(Math.abs(r.leadMean - EMAX) / EMAX).toBeLessThan(0.03);
  });
  it('ветвь «дорога → выход» мимо барьера — отказ до прогона', () => {
    const n = net(true);
    (n.nodes.find((x) => x.id === 'SUP') as { out: Array<{ to: string; prob: number }> }).out = [{ to: 'J', prob: 0.9 }, { to: 'OUT', prob: 0.1 }];
    expect(() => simulate(n, { ...RUN, warmup: 0, horizon: 10 })).toThrow(/ветвь «SUP» fork'а «F» может дойти до sink «OUT», минуя барьер/);
  });
});
