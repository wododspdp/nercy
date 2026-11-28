/**
 * Locks on the assembly AGGREGATE over replications.
 *
 * The defect was not in the engine but in the averaging. A replication that assembled not a single
 * job in the window gives assemblyMean = 0 and went into the mean on a par with
 * the rest, while branch times were averaged only over those that arrived. On screen
 * this gave an assembly of 2542 against the slowest branch at 2689 — a number OUTSIDE the bounds
 * the panel itself draws, and the caption "0.97× longer", i.e. the assembly looked
 * FASTER than a branch. The understatement reached −80%.
 *
 * What is locked here is the invariant, not the implementation: `max_i W_i ≤ W_assembly ≤ Σ_i W_i`.
 * It is derived independently of the aggregator code (see @ops/analytic/forkjoin), so
 * the test cannot "agree" with a wrong averaging.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { aggregateJoins } from './assembly-aggregate.js';
import { makeParallel, toNetworkCfg, type SandboxNet, SANDBOX_SINK } from './sandbox.js';

function netWith(lambda: number, serviceMean: number): SandboxNet {
  const base: SandboxNet = {
    source: { lambda, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean, serviceCv: 0.8, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
  return makeParallel(base, 'S1', 2);
}

function run(net: SandboxNet, reps: number, horizon: number): RunResult[] {
  const cfg = toNetworkCfg(net);
  const out: RunResult[] = [];
  for (let r = 0; r < reps; r++) {
    out.push(simulate(cfg, { seed: 42, replication: r, warmup: Math.round(horizon / 8), horizon }));
  }
  return out;
}

describe('агрегат сборки не выходит за собственную рамку', () => {
  it('здоровый прогон: max_i W_i ≤ сборка ≤ Σ_i W_i', () => {
    const reps = run(netWith(0.3, 1), 5, 8000);
    const a = aggregateJoins(reps).find((x) => x.id === 'JS1')!;
    expect(a.assembled).toBeGreaterThan(0);
    const known = a.branchSojournMean.filter((x) => Number.isFinite(x));
    expect(known).toHaveLength(2);
    const slowest = Math.max(...known);
    const sum = known.reduce((x, y) => x + y, 0);
    expect(a.assemblyMean).toBeGreaterThanOrEqual(slowest * 0.999);
    expect(a.assemblyMean).toBeLessThanOrEqual(sum * 1.001);
  });

  it('РЕЖИМ ДЕФЕКТА: часть репликаций без сборок — рамка всё равно держится', () => {
    /*
     * Exactly the case that was caught: a slow branch at a sparse flow →
     * in some replications nothing is assembled within the window. A naive mean over ALL
     * replications (including zeros) dropped the assembly below the slowest branch.
     */
    const reps = run(netWith(0.01, 3000), 5, 8000);
    const perRep = reps.map((r) => (r.joins ?? []).find((j) => j.id === 'JS1'));
    const empty = perRep.filter((j) => j !== undefined && j.assembled === 0).length;
    expect(empty).toBeGreaterThan(0); // the scene is reproduced, not assumed

    const a = aggregateJoins(reps).find((x) => x.id === 'JS1')!;
    const known = a.branchSojournMean.filter((x) => Number.isFinite(x));
    if (a.assembled > 0 && known.length === 2) {
      const slowest = Math.max(...known);
      expect(a.assemblyMean).toBeGreaterThanOrEqual(slowest * 0.999);
    }

    // and we show WHY the naive mean was wrong: it is below the honest one
    const naive = perRep.reduce((s, j) => s + (j?.assemblyMean ?? 0), 0) / perRep.length;
    if (a.assembled > 0) expect(naive).toBeLessThan(a.assemblyMean);
  });

  it('число ветвей берётся МАКСИМУМОМ по репликациям, а не из нулевой', () => {
    // with rare assembly a zero replication may have no branches at all —
    // hence the screen showed "0 branches" and the bounds "∞ ≤ assembly ≤ 0.00"
    const reps = run(netWith(0.01, 7000), 5, 8000);
    const lens = reps.map((r) => (r.joins ?? []).find((j) => j.id === 'JS1')?.branchSojournMean.length ?? 0);
    const a = aggregateJoins(reps).find((x) => x.id === 'JS1')!;
    expect(a.branchSojournMean.length).toBe(Math.max(...lens));
    expect(a.branchSojournMean.length).toBeGreaterThan(0);
  });

  it('нет сборок вообще → NaN («нет данных»), а НЕ ноль', () => {
    const reps = run(netWith(0.005, 50_000), 3, 4000);
    const a = aggregateJoins(reps).find((x) => x.id === 'JS1')!;
    if (a.assembled === 0) {
      expect(Number.isNaN(a.assemblyMean)).toBe(true);
      // a zero here would mean "the assembly is instant" — the most dangerous lie possible
      expect(a.assemblyMean).not.toBe(0);
    }
  });

  it('ветвь БЕЗ наблюдений даёт NaN, а не 0 — иначе «средняя ветвь» врёт вниз', () => {
    // the mutation "den > 0 ? num/den : 0" survived: the scene was not reproduced by
    // any test. A zero here pulls the mean branch down, and the assembly again
    // comes out "longer than the mean" for a false reason.
    const fake = (counts: number[], means: number[]): RunResult => ({
      joins: [{
        id: 'J', assembled: 5, branchesAbsorbed: 10, lateBranches: 0, orphanBranches: 0,
        branchSojournMean: means, branchSojournCount: counts,
        branchWaitMean: 0, assemblyMean: 100, assemblyP50: 100, assemblyP95: 100,
        Lbarrier: 0, LblockedOut: 0,
      }],
    } as unknown as RunResult);
    const a = aggregateJoins([fake([5, 0], [40, 0])]).find((x) => x.id === 'J')!;
    expect(a.branchSojournMean[0]).toBeCloseTo(40, 9);
    expect(Number.isNaN(a.branchSojournMean[1]!)).toBe(true);
    expect(a.branchSojournMean[1]).not.toBe(0);
  });

  it('барьер, отсутствующий в НУЛЕВОЙ репликации, всё равно попадает в агрегат', () => {
    // the mutation "joinIdsOf only from replication zero" survived: a barrier
    // that did not fire in the first replication would vanish from the report entirely
    const rep = (ids: string[]): RunResult => ({
      joins: ids.map((id) => ({
        id, assembled: 3, branchesAbsorbed: 6, lateBranches: 0, orphanBranches: 0,
        branchSojournMean: [10, 12], branchSojournCount: [3, 3],
        branchWaitMean: 1, assemblyMean: 14, assemblyP50: 14, assemblyP95: 18,
        Lbarrier: 0, LblockedOut: 0,
      })),
    } as unknown as RunResult);
    const got = aggregateJoins([rep(['JA']), rep(['JA', 'JB'])]).map((x) => x.id);
    expect(got).toContain('JA');
    expect(got).toContain('JB');
  });

  it('взвешивание по assembled, а не простое среднее по репликациям', () => {
    // synthetic: two replications with different weights; a plain mean would give 150,
    // the weighted one — 110 (9 assemblies of 100 and 1 of 200)
    const fake = (assembled: number, assemblyMean: number): RunResult => ({
      joins: [{
        id: 'J', assembled, branchesAbsorbed: assembled * 2, lateBranches: 0, orphanBranches: 0,
        branchSojournMean: [assemblyMean, assemblyMean], branchSojournCount: [assembled, assembled],
        branchWaitMean: 0, assemblyMean, assemblyP50: assemblyMean, assemblyP95: assemblyMean,
        Lbarrier: 0, LblockedOut: 0,
      }],
    } as unknown as RunResult);
    const a = aggregateJoins([fake(9, 100), fake(1, 200)]).find((x) => x.id === 'J')!;
    expect(a.assemblyMean).toBeCloseTo(110, 9);
    expect(a.assemblyMean).not.toBeCloseTo(150, 1);
  });
});
