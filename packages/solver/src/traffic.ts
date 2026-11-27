import type { Task } from '@ops/tasks';

/**
 * Traffic equations: λ_i for every station.
 * λ_i = ext_i + Σ_j λ_j · p(j→i). Solved by fixed-point iteration (handles
 * Router loops as long as the total return probability is < 1).
 */
/**
 * EFFECTIVE return share on an edge with a retry policy.
 *
 * A retry self-loop is NOT an infinite cycle: `maxAttempts` cuts it off and
 * diverts the flow to the dead-letter queue. Using the bare `prob`, the
 * equations give λ/(1−p) and overstate the load the more, the higher the
 * failure share.
 *
 * Measured (p=0.9, maxAttempts=1): node λ from the equations was 8.0 against an
 * actual 1.52 — a 5.25-fold overstatement. The consequence was not
 * "inaccuracy": the solver cut ALL configurations on ρ≥1 and declared the task
 * unsolvable, although the starting configuration met the SLO with a margin
 * (p95 = 6.45 at SLO = 30).
 *
 * The formula is the sum of a geometric progression truncated at m+1 passes;
 * the same one as in the constructor (`effectiveRetryProb`).
 */
function probOf(e: { to: string; prob: number; retry?: { maxAttempts: number } }, from: string): number {
  if (e.retry === undefined || e.to !== from) return e.prob;
  const p = e.prob;
  if (!(p > 0) || p >= 1) return p;
  const series = (1 - Math.pow(p, e.retry.maxAttempts + 1)) / (1 - p);
  return 1 - 1 / series;
}

export function solveTraffic(task: Task): Record<string, number> {
  /**
   * Delay nodes take part in the equations ON A PAR with stations. A transit
   * neither creates nor loses flow — it carries it — but without it in the system
   * of equations a station BEHIND the transit would get λ = 0, and that is not
   * "no data" but the direct claim "nothing arrives here": ρ = 0, the bottleneck
   * is named wrongly, and configurations would be selected on a wrong estimate.
   *
   * The λ of the transit itself is also a meaningful number: it is the entry
   * rate, and by Little's law it yields the mean number of units IN TRANSIT
   * (λ·meanTime).
   */
  const ids = [...task.stations.map((s) => s.id), ...(task.transits ?? []).map((t) => t.id)];
  const lambda: Record<string, number> = {};
  for (const id of ids) lambda[id] = 0;

  const ext: Record<string, number> = {};
  for (const id of ids) ext[id] = 0;
  ext[task.source.route] = (ext[task.source.route] ?? 0) + task.demand.lambda;

  for (let iter = 0; iter < 500; iter++) {
    const next: Record<string, number> = {};
    for (const id of ids) next[id] = ext[id]!;
    for (const st of task.stations) {
      const lj = lambda[st.id]!;
      for (const e of st.out) {
        if (next[e.to] !== undefined) next[e.to] += lj * probOf(e, st.id);
      }
    }
    for (const tr of task.transits ?? []) {
      const lj = lambda[tr.id]!;
      for (const e of tr.out) {
        if (next[e.to] !== undefined) next[e.to] += lj * e.prob;
      }
    }
    let maxDiff = 0;
    for (const id of ids) {
      maxDiff = Math.max(maxDiff, Math.abs(next[id]! - lambda[id]!));
      lambda[id] = next[id]!;
    }
    if (maxDiff < 1e-12) break;
  }
  return lambda;
}
