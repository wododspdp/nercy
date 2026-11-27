/**
 * Variant comparison — on the Summary's window and with automatic precision top-up.
 *
 * With its own window (22000) and 5 replications the comparison showed the workshop's "as is" at 31.2 h against
 * 30 h in the Summary — the same number differing between two screens. Therefore:
 *  - window and seed are the Summary's; replication r is the same `simulate(seed, replication r)`, so for "as is"
 *    the first replications match the Summary bit for bit;
 *  - replications run through the run executor (workers) — the tab does not freeze;
 *  - replications are added until EVERY difference is resolved: "better/worse" is significant, or the difference
 *    interval is already ≤ the target (±1%, tail ±2%) of the base — "practically equal"; and until the base itself
 *    is as precise as in the Summary. The caps are the same as the Summary's.
 */
import { toNetworkCfg, validateSandbox, estimateEventCount } from './sandbox.js';
import { runReplications, type RepExecutor } from './rep-pool.js';
import {
  scenarioReport, multiMetricReport, SCENARIO_METRICS, scenarioMetric, type ScenarioSpec, type ScenarioReport, type MultiMetricReport,
  type CompareMetricId, type PrecomputedReps,
} from './scenarios.js';
import { metricPrecision, maxRepsByEvents, nextReps, targetOf, PRECISION_MIN_REPS, PRECISION_MAX_REPS } from './precision.js';
import type { EconomicsSpec } from './economics.js';
import { quantileSorted, type RunResult } from '@ops/core';

export interface CompareAutoCfg {
  seed: number;
  warmup: number;
  horizon: number;
  metric: CompareMetricId;
  economics: EconomicsSpec;
  /** where to start (at least 10); usually the number of replications the Summary needed */
  startR?: number;
  /** false — exactly startR replications, no top-up (the R field was set explicitly) */
  auto?: boolean;
}

export interface ComparePrecision {
  reps: number;
  met: boolean;
  /** what remains unresolved if the cap was reached */
  note: string;
  /**
   * What to PRINT in the value column — the same estimator and the same replications as the Summary (the first
   * `display.R`): p95 is a quantile of the pooled sample, the rest is the mean over replications. The verdict uses
   * all replications. (Averaging p95 over replications gave "28" in the Summary and "30" in the comparison —
   * workshop, seed 3.)
   */
  display: { R: number; value: Record<string, number> };
}

/** Metric value over the first R replications — using the Summary's estimator (p95 — pooled sample). */
export function displayValue(reps: readonly RunResult[], R: number, metric: CompareMetricId, pick: (r: RunResult) => number): number {
  const head = reps.slice(0, R);
  if (head.length === 0) return NaN;
  if (metric === 'leadP95') {
    const all: number[] = [];
    for (const r of head) for (const x of r.leadTimes) all.push(x);
    if (all.length === 0) return NaN;
    all.sort((a, b) => a - b);
    return quantileSorted(all, 0.95);
  }
  return head.reduce((a, r) => a + pick(r), 0) / head.length;
}

/** Precision target for a comparison metric: tail (p95) — ±2%, the rest — ±1%. */
export const compareTarget = (metric: CompareMetricId): number => targetOf(metric);

/**
 * How many replications are needed in total given a finished report (≤ R — enough). A pure function: the top-up
 * decision can be tested without runs.
 */
export function compareNeed(report: ScenarioReport, metric: CompareMetricId, R: number): { want: number; unresolved: string[] } {
  const target = compareTarget(metric);
  const base = report.run.scenarios.find((s) => s.id === report.run.baselineId);
  if (base === undefined || base.perRep.length === 0) return { want: R, unresolved: [] };
  const scale = Math.abs(base.mean);
  const unresolved: string[] = [];
  let want = R;
  // the base is near zero (no losses, profit ≈ 0) — "±1% of zero" is undefined; topping up to the cap is
  // pointless — say so and stop
  if (!(scale > 0)) {
    const open = report.rows.filter((r) => r.id !== base.id && r.verdict === 'indistinguishable' && !(r.ciHi - r.ciLo === 0));
    return { want: R, unresolved: open.map((r) => `«${r.label}»: база около нуля — точность в процентах не определена`) };
  }
  // the base — as in the Summary
  const bp = metricPrecision(base.perRep);
  const baseExcess = scale > 0 ? bp.hw / scale / target : 0;
  if (baseExcess > 1) { unresolved.push(`база «${base.label}» ±${(100 * bp.hw / scale).toFixed(1)}%`); want = Math.max(want, nextReps(R, baseExcess, Number.MAX_SAFE_INTEGER)); }
  for (const row of report.rows) {
    if (row.id === base.id || row.verdict === 'not-run' || row.verdict === 'better' || row.verdict === 'worse') continue;
    // "indistinguishable", but the difference interval is already narrower than the target — practically equal, resolved.
    // (`diff` is the difference itself; the half-width comes from the interval bounds)
    const half = (row.ciHi - row.ciLo) / 2;
    if (Number.isFinite(half) && half <= target * scale) continue;
    unresolved.push(`«${row.label}» против базы`);
    const need = row.replicationsNeeded !== null && Number.isFinite(row.replicationsNeeded) ? row.replicationsNeeded : R * 2;
    // the difference interval shrinks as ~1/√R — how many are needed for it to reach the target (with a zero effect, significance never comes)
    const shrink = Number.isFinite(half) && scale > 0 ? Math.ceil(R * (half / (target * scale)) ** 2 * 1.2) : R * 2;
    want = Math.max(want, Math.min(need, shrink), R + 5);
  }
  return { want, unresolved };
}

/** Overall replication cap per VARIANT: events of all variants per replication count against the shared top-up budget. */
export function compareCap(specs: readonly ScenarioSpec[], horizon: number, floor: number): number {
  let perRep = 0;
  for (const s of specs) {
    try { perRep += estimateEventCount(s.net, horizon, 1); } catch { /* a degenerate network — validation will reject it */ }
  }
  return maxRepsByEvents(perRep, floor);
}

export async function autoCompare(
  specs: readonly ScenarioSpec[],
  cfg: CompareAutoCfg,
  exec: RepExecutor,
  onProgress?: (text: string) => void,
  withAllMetrics = false,
  // replications of the final result (per scenario, exactly `precision.reps`) — allow a second metric (losses) without a new run
): Promise<{ report: ScenarioReport; multi: MultiMetricReport | null; precision: ComparePrecision; reps: PrecomputedReps }> {
  const auto = cfg.auto !== false;
  const startR = Math.max(auto ? PRECISION_MIN_REPS : 1, Math.trunc(cfg.startR ?? PRECISION_MIN_REPS));
  const cap = auto ? Math.max(startR, compareCap(specs, cfg.horizon, startR)) : startR;
  // only those passing validation: the report rejects the rest itself (with a reason), there is no point running them
  const valid = specs.filter((s) => validateSandbox(s.net, { horizon: cfg.horizon, replications: startR, eventBudget: Infinity }).every((i) => i.severity !== 'error'));
  const reps = new Map<string, RunResult[]>(valid.map((s) => [s.id, []]));
  const runCfg = (R: number) => ({ seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, metric: cfg.metric, economics: cfg.economics });
  const fill = async (R: number): Promise<void> => {
    for (const s of valid) {
      const have = reps.get(s.id)!;
      if (have.length >= R) continue;
      const runs = Array.from({ length: R - have.length }, (_, k) => ({ seed: cfg.seed, replication: have.length + k, warmup: cfg.warmup, horizon: cfg.horizon }));
      const base = have.length;
      onProgress?.(`«${s.label}»: повторы ${base}/${R}…`);
      have.push(...await runReplications(toNetworkCfg(s.net), runs, exec, (d) => onProgress?.(`«${s.label}»: повторы ${base + d}/${R}…`)));
    }
  };
  // "verdict across all metrics" — top-up and "resolved" for EACH of the five (profit is not part of the family)
  const metrics: CompareMetricId[] = withAllMetrics ? SCENARIO_METRICS.map((m) => m.id) : [cfg.metric];
  let R = startR;
  for (;;) {
    await fill(R);
    const pre: PrecomputedReps = reps;
    const report = scenarioReport(specs, runCfg(R), pre);
    let wantAll = R;
    const unresolved: string[] = [];
    if (auto) {
      for (const m of metrics) {
        const rep = m === cfg.metric ? report : scenarioReport(specs, { ...runCfg(R), metric: m }, pre);
        const need = compareNeed(rep, m, R);
        wantAll = Math.max(wantAll, need.want);
        for (const u of need.unresolved) unresolved.push(withAllMetrics ? `${scenarioMetric(m).label}: ${u}` : u);
      }
    }
    const want = Math.min(cap, wantAll);
    if (want <= R) {
      const met = unresolved.length === 0;
      const note = met ? '' : `не решено: ${unresolved.join('; ')} — ${want >= wantAll ? 'больше повторов не поможет' : cap >= PRECISION_MAX_REPS ? `потолок ${PRECISION_MAX_REPS} повторов` : `потолок ${cap} повторов по событиям`}`;
      const multi = withAllMetrics ? multiMetricReport(specs, runCfg(R), pre) : null;
      const pick = scenarioMetric(cfg.metric).pick;
      const ctxOf = (s: ScenarioSpec) => ({ net: s.net, warmup: cfg.warmup, economics: cfg.economics });
      const value: Record<string, number> = {};
      for (const s of valid) value[s.id] = displayValue(reps.get(s.id)!, startR, cfg.metric, (r) => pick(r, ctxOf(s)));
      return { report, multi, precision: { reps: R, met, note, display: { R: startR, value } }, reps: pre };
    }
    R = want;
  }
}
