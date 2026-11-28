import { simulate, type NetworkCfg, type RunResult, type AppointmentMetrics } from './sim.js';
import type { DistributionCfg } from './distribution.js';

export interface ReplicateCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** guard against infinite rework loops: maximum visits per entity */
  maxVisits?: number;
  /** DLQ node for entities cut off by the `maxVisits` guard */
  dlqOnMaxVisits?: string;
  /**
   * Lead-time distribution and wait sampling (see `RunCfg`). Passed to EVERY
   * replication: shapes can be compared only when all replications share the
   * same SLO thresholds and the same number of bins.
   */
  distribution?: DistributionCfg;
}

/** R independent replications (replication r → its own sub-seed). */
export function replicate(net: NetworkCfg, cfg: ReplicateCfg): RunResult[] {
  const out: RunResult[] = [];
  for (let r = 0; r < cfg.R; r++) {
    out.push(
      simulate(net, {
        seed: cfg.seed,
        replication: r,
        warmup: cfg.warmup,
        horizon: cfg.horizon,
        maxVisits: cfg.maxVisits,
        dlqOnMaxVisits: cfg.dlqOnMaxVisits,
        // the key is added ONLY when the feature is requested: `distribution: undefined`
        // in a RunCfg object is harmless for the engine, but it makes it easy to
        // lose the conditionality at the caller's level
        ...(cfg.distribution !== undefined ? { distribution: cfg.distribution } : {}),
      }),
    );
  }
  return out;
}

/** p95 lead time of each replication. */
export function p95PerReplication(results: RunResult[]): number[] {
  return results.map((r) => r.leadP95);
}

/**
 * PASS criterion (design); the cost part is added by the caller:
 * pass_rate = share of replications with p95 ≤ SLO.
 */
export function passRate(results: RunResult[], sloP95: number): number {
  if (results.length === 0) return 0;
  let ok = 0;
  for (const r of results) if (r.leadP95 <= sloP95) ok++;
  return ok / results.length;
}

/** Mean and SD of a quantity across replications (for the simulation tolerance). */
export function acrossReps(results: RunResult[], pick: (r: RunResult) => number): { mean: number; sd: number } {
  const xs = results.map(pick);
  const n = xs.length;
  if (n === 0) return { mean: NaN, sd: NaN };
  const m = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean: m, sd: 0 };
  const v = xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1);
  return { mean: m, sd: Math.sqrt(v) };
}

/**
 * Arrival by appointment: "lateness against the plan" across replications — the same way as lead time
 * by class (`leadByClass` in the sandbox store): p50/p95/mean/shares are the MEAN over the replications
 * where the quantity is defined (n > 0); n and arrived are the mean per replication; min/max are the
 * extremes over all. Groups are matched by id (the order is the same in all replications — the config
 * sets it). `undefined` — the run has no items arriving by appointment.
 */
export function latenessAcrossReps(results: RunResult[]): AppointmentMetrics[] | undefined {
  const first = results[0]?.appointment;
  if (first === undefined) return undefined;
  const R = results.length;
  const avg = (xs: number[]): number => {
    const ok = xs.filter((x) => Number.isFinite(x));
    return ok.length > 0 ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
  };
  return first.map((g0) => {
    const gs = results.map((r) => r.appointment?.find((g) => g.id === g0.id));
    const pick = (f: (g: AppointmentMetrics) => number): number[] => gs.map((g) => (g !== undefined && g.n > 0 ? f(g) : NaN));
    const mins = pick((g) => g.min).filter((x) => Number.isFinite(x));
    const maxs = pick((g) => g.max).filter((x) => Number.isFinite(x));
    return {
      id: g0.id,
      station: g0.station,
      at: g0.at,
      arrived: gs.reduce((a, g) => a + (g?.arrived ?? 0), 0) / R,
      n: gs.reduce((a, g) => a + (g?.n ?? 0), 0) / R,
      mean: avg(pick((g) => g.mean)),
      p50: avg(pick((g) => g.p50)),
      p95: avg(pick((g) => g.p95)),
      min: mins.length > 0 ? Math.min(...mins) : NaN,
      max: maxs.length > 0 ? Math.max(...maxs) : NaN,
      shares: g0.shares.map((s0, i) => ({ threshold: s0.threshold, share: avg(pick((g) => g.shares[i]?.share ?? NaN)) })),
    };
  });
}
