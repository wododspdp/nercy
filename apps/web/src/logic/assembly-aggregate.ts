/**
 * Aggregate of assembly (join) metrics over replications (React-free).
 *
 * It lives in its own module for two reasons. First, the project rule: logic
 * goes in `logic/*`, without React. The second matters more: while this
 * arithmetic lived inside the store, a test could only check ITS OWN copy of the
 * formula and would therefore agree with any bug in the product. Exactly such a
 * bug was caught by a live measurement.
 *
 * What was wrong. A replication that assembled no request within the window
 * returns `assemblyMean = 0` and was averaged on a par with the others, whereas
 * branch times were averaged only over arrivals. On screen: assembly 2542
 * against a slowest branch of 2689 — a number OUTSIDE the `max ≤ assembly ≤ Σ`
 * frame that the panel itself draws, and a caption "0.97× longer", i.e. the
 * assembly looked FASTER than a branch — the opposite of the lesson. The
 * understatement reached −80% (5528 → 1106).
 *
 * Principles of the aggregate:
 *  • assembly time is weighted by the number of ASSEMBLED parents: a
 *    replication without assemblies has nothing to say about assembly time and
 *    gets no vote;
 *  • a branch's time is averaged over ITS OWN observations (`branchSojournCount`);
 *  • the branch count is the maximum over replications, not taken from
 *    replication zero (otherwise "0 branches");
 *  • no data → `NaN`, not 0. Zero would mean "assembly is instant" — the most
 *    dangerous lie possible, because it looks like a good result.
 */
import type { RunResult, JoinMetrics } from '@ops/core';

export interface AggregatedJoin {
  id: string;
  /** parents assembled, summed over replications; 0 → times = NaN */
  assembled: number;
  assemblyMean: number;
  assemblyP95: number;
  /** indexed by branch; NaN — the branch was not observed within the window */
  branchSojournMean: number[];
  branchWaitMean: number;
  lateBranches: number;
  orphanBranches: number;
}

/** ids of join barriers seen in AT LEAST one replication (not only in replication zero). */
export function joinIdsOf(reps: readonly RunResult[]): string[] {
  const seen: string[] = [];
  for (const r of reps) {
    for (const j of r.joins ?? []) if (!seen.includes(j.id)) seen.push(j.id);
  }
  return seen;
}

function plainMean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function aggregateJoins(reps: readonly RunResult[]): AggregatedJoin[] {
  return joinIdsOf(reps).map((id) => {
    const mine = reps.flatMap((r) => (r.joins ?? []).filter((j) => j.id === id));
    const withAssembly = mine.filter((j) => j.assembled > 0 && Number.isFinite(j.assemblyMean));
    const k = mine.reduce((m, j) => Math.max(m, j.branchSojournMean.length), 0);
    const total = withAssembly.reduce((a, j) => a + j.assembled, 0);

    const weighted = (pick: (j: JoinMetrics) => number): number => {
      if (total === 0) return NaN;
      return withAssembly.reduce((a, j) => a + pick(j) * j.assembled, 0) / total;
    };

    return {
      id,
      assembled: total,
      assemblyMean: weighted((j) => j.assemblyMean),
      assemblyP95: weighted((j) => j.assemblyP95),
      branchSojournMean: Array.from({ length: k }, (_, i) => {
        let num = 0;
        let den = 0;
        for (const j of mine) {
          const c = j.branchSojournCount[i] ?? 0;
          const v = j.branchSojournMean[i];
          if (c > 0 && v !== undefined && Number.isFinite(v)) { num += v * c; den += c; }
        }
        return den > 0 ? num / den : NaN;
      }),
      branchWaitMean: weighted((j) => j.branchWaitMean),
      // counters are a plain mean OVER REPLICATIONS: "how many of these happen per run"
      lateBranches: plainMean(mine.map((j) => j.lateBranches)),
      orphanBranches: plainMean(mine.map((j) => j.orphanBranches)),
    };
  });
}
