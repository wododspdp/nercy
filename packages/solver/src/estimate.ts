import { kingmanWqMultiServer } from '@ops/analytic';
import type { Task, Config } from '@ops/tasks';

export interface EstimateResult {
  stable: boolean;
  /** estimate of mean lead time (sum over stations weighted by visit ratio) */
  meanLead: number;
  /** maximum utilization across nodes */
  rhoMax: number;
  /** bottleneck node (max contribution Wq·visitRatio) */
  bottleneck: string | null;
}

/**
 * Analytic estimate of a configuration (Kingman per node, blocking ignored — this
 * is the estimation stage). A fast solvability filter and a guide for the search.
 * The exact p95 comes from DES.
 */
export function estimateConfig(
  task: Task,
  config: Config,
  lambda: Record<string, number>,
): EstimateResult {
  const ca2 = task.demand.cv * task.demand.cv; // rough: the arrival SCV is the same at every node
  let meanLead = 0;
  let rhoMax = 0;
  let bottleneck: string | null = null;
  let maxContribution = -Infinity;

  for (const st of task.stations) {
    const c = config.servers[st.id] ?? st.servers.min;
    const mu = 1 / st.serviceMean;
    const li = lambda[st.id] ?? 0;
    const rho = li / (c * mu);
    if (rho >= 1) {
      return { stable: false, meanLead: Infinity, rhoMax: rho, bottleneck: st.id };
    }
    rhoMax = Math.max(rhoMax, rho);
    const cs2 = st.serviceCv * st.serviceCv;
    const wq = li > 0 ? kingmanWqMultiServer(rho, ca2, cs2, st.serviceMean, c) : 0;
    const visitRatio = li / task.demand.lambda;
    const contribution = visitRatio * wq;
    meanLead += visitRatio * (wq + st.serviceMean);
    if (contribution > maxContribution) {
      maxContribution = contribution;
      bottleneck = st.id;
    }
  }
  /**
   * TRANSIT TIME IS PART OF CYCLE TIME.
   *
   * The loop above only walks stations, so a transit used to contribute nothing.
   * In predict mode this `meanLead` is the REFERENCE the person's answer is
   * compared with. Measured: reference CT = 2.44 against a DES measurement of
   * 7.29, so a person who answered CORRECTLY (7.295) got "198 % discrepancy" and
   * a yellow verdict. Next to it on the same screen stood p95 = 12.8 — the
   * reference contradicted itself.
   *
   * A transit has no queue and no capacity, so its contribution is exactly
   * `meanTime`, weighted by the share of requests that travel it (visit ratio).
   */
  for (const tr of task.transits ?? []) {
    const li = lambda[tr.id] ?? 0;
    const visitRatio = task.demand.lambda > 0 ? li / task.demand.lambda : 0;
    meanLead += visitRatio * tr.meanTime;
  }
  return { stable: true, meanLead, rhoMax, bottleneck };
}
