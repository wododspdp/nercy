import { replicate, acrossReps, type RunResult } from '@ops/core';
import { passRateWithLoss } from './pass-rate.js';
import type { Task, Config } from '@ops/tasks';
import { solveTraffic } from './traffic.js';
import { estimateConfig } from './estimate.js';
import { buildNetwork, configCost, fullConfig } from './build-network.js';

export interface SolveOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** how many candidates from the analytic frontier to verify through DES */
  verifyLimit: number;
  /** safety cap on the enumeration size */
  maxEnum: number;
}

export const DEFAULT_SOLVE_OPTS: SolveOpts = {
  seed: 101,
  R: 20,
  warmup: 1_000,
  horizon: 8_000,
  verifyLimit: 10,
  maxEnum: 20_000,
};

export interface VerifiedPoint {
  config: Config;
  cost: number;
  /** representative p95 lead time (mean over replications) */
  p95: number;
  passRate: number;
  passes: boolean;
}

export interface SolveResult {
  solvable: boolean;
  best: VerifiedPoint | null;
  /** Pareto frontier cost×p95 (DES-verified), 5–8 points */
  frontier: Array<{ cost: number; p95: number }>;
  analyticFeasible: number;
  verified: VerifiedPoint[];
}

interface Dim {
  stationId: string;
  kind: 'servers' | 'buffer';
  values: number[];
}

function decisionDims(task: Task): Dim[] {
  const dims: Dim[] = [];
  for (const st of task.stations) {
    if (st.servers.max > st.servers.min) {
      dims.push({
        stationId: st.id,
        kind: 'servers',
        values: range(st.servers.min, st.servers.max),
      });
    }
    if (st.buffer && st.buffer.max > st.buffer.min) {
      dims.push({
        stationId: st.id,
        kind: 'buffer',
        values: range(st.buffer.min, st.buffer.max),
      });
    }
  }
  return dims;
}

function range(a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

function enumerateConfigs(task: Task, dims: Dim[], maxEnum: number): Config[] {
  let acc: Config[] = [fullConfig(task)];
  for (const dim of dims) {
    const next: Config[] = [];
    for (const base of acc) {
      for (const v of dim.values) {
        const c: Config = {
          servers: { ...base.servers },
          buffer: { ...base.buffer },
        };
        if (dim.kind === 'servers') c.servers[dim.stationId] = v;
        else c.buffer[dim.stationId] = v;
        next.push(c);
      }
    }
    acc = next;
    if (acc.length > maxEnum) {
      throw new Error(`solve: перебор ${acc.length} > maxEnum ${maxEnum} — сузьте диапазоны решений`);
    }
  }
  return acc;
}

/** Even subsample of k elements from a sorted array (endpoints included). */
function evenSample<T>(arr: T[], k: number): T[] {
  if (arr.length <= k) return arr;
  const out: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < k; i++) {
    const idx = Math.round((i * (arr.length - 1)) / (k - 1));
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(arr[idx]!);
    }
  }
  return out;
}

/** Pareto minimum: in ascending cost keep the points that strictly improve metric. */
function paretoMin<T>(items: T[], costOf: (t: T) => number, metricOf: (t: T) => number): T[] {
  const sorted = [...items].sort((a, b) => costOf(a) - costOf(b) || metricOf(a) - metricOf(b));
  const out: T[] = [];
  let best = Infinity;
  for (const it of sorted) {
    const m = metricOf(it);
    if (m < best - 1e-9) {
      out.push(it);
      best = m;
    }
  }
  return out;
}

function verify(task: Task, config: Config, opts: SolveOpts): VerifiedPoint {
  const net = buildNetwork(task, config);
  const results: RunResult[] = replicate(net, {
    seed: opts.seed,
    R: opts.R,
    warmup: opts.warmup,
    horizon: opts.horizon,
  });
  const pr = passRateWithLoss(results, task.slo.p95LeadTime, task.slo.maxLossRate);
  const p95 = acrossReps(results, (r) => r.leadP95).mean;
  const cost = configCost(task, config);
  return {
    config,
    cost,
    p95,
    passRate: pr,
    passes: pr >= task.slo.passRate && cost <= task.budget,
  };
}

/**
 * Solver: (a) solvability, (b) a ~min-cost configuration under the SLO, (c) the cost×p95 frontier.
 * Analytic filter (Kingman, no blocking) → DES verification of the shortlist.
 */
export function solveTask(task: Task, opts: SolveOpts = DEFAULT_SOLVE_OPTS): SolveResult {
  const lambda = solveTraffic(task);
  const dims = decisionDims(task);
  const configs = enumerateConfigs(task, dims, opts.maxEnum);

  // analytic filter: stable and within budget
  const feasible = configs
    .map((config) => ({ config, cost: configCost(task, config), est: estimateConfig(task, config, lambda) }))
    .filter((x) => x.est.stable && x.cost <= task.budget);

  if (feasible.length === 0) {
    return { solvable: false, best: null, frontier: [], analyticFeasible: 0, verified: [] };
  }

  // Shortlist for DES verification. The analytics is BLIND to buffers (blocking is
  // ignored at the estimation stage), so Pareto(cost, meanLead) would collapse all
  // buffers into the cheapest one. Solution: for EVERY cost level take the config
  // with the minimum analytic meanLead (best server sizing), then thin out evenly
  // by cost — this way buffers (different prices) are sure to reach DES.
  const byCost = new Map<number, (typeof feasible)[number]>();
  for (const x of feasible) {
    const cur = byCost.get(x.cost);
    if (!cur || x.est.meanLead < cur.est.meanLead) byCost.set(x.cost, x);
  }
  let shortlist = [...byCost.values()].sort((a, b) => a.cost - b.cost);
  if (shortlist.length > opts.verifyLimit) shortlist = evenSample(shortlist, opts.verifyLimit);

  const verified = shortlist.map((x) => verify(task, x.config, opts));
  const passing = verified.filter((v) => v.passes);

  const best = passing.length > 0 ? passing.reduce((a, b) => (b.cost < a.cost ? b : a)) : null;
  const frontier = paretoMin(
    verified.filter((v) => Number.isFinite(v.p95)),
    (v) => v.cost,
    (v) => v.p95,
  ).map((v) => ({ cost: v.cost, p95: v.p95 }));

  return { solvable: best !== null, best, frontier, analyticFeasible: feasible.length, verified };
}
