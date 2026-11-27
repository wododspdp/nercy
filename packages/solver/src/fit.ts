import { replicate, acrossReps, type NetworkCfg } from '@ops/core';

/**
 * Fit scoring. The player's model is run and compared with the engine's true
 * model on OBSERVABLE aggregates (system throughput + CT p50/p95); the tolerance
 * comes from the replication spread (SIM class: max(±10%, 2·SD)). The comparison
 * is BY METRICS, not by graph isomorphism → equivalent structures are accepted,
 * wrong ones (merged nodes / lost loop / extra server) give DIFFERENT metrics
 * and fail.
 *
 * The truth is known to the engine (the true NetworkCfg), not to the player/LLM.
 */

export interface FitOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
}

export interface MetricStat {
  mean: number;
  sd: number; // SD across replications
}

export interface FitObservables {
  throughput: MetricStat;
  ctP50: MetricStat;
  ctP95: MetricStat;
  /** sorted station utilizations — the STRUCTURAL discriminator (used in fitScore) */
  stationRhos: number[];
  nodeCount: number;
}

/** Observable aggregates of a model over R replications. */
export function fitObservables(net: NetworkCfg, opts: FitOpts): FitObservables {
  const rs = replicate(net, { seed: opts.seed, R: opts.R, warmup: opts.warmup, horizon: opts.horizon });
  const thr = acrossReps(rs, (r) => r.throughput);
  const p50 = acrossReps(rs, (r) => r.leadP50);
  const p95 = acrossReps(rs, (r) => r.leadP95);
  // mean station rho (over replications), sorted — structure-agnostic
  const stationIds = new Set<string>();
  for (const r of rs) for (const s of r.stations) stationIds.add(s.id);
  const rhos: number[] = [];
  for (const id of stationIds) {
    rhos.push(acrossReps(rs, (r) => r.stations.find((s) => s.id === id)?.rho ?? 0).mean);
  }
  rhos.sort((a, b) => a - b);
  return {
    throughput: { mean: thr.mean, sd: thr.sd },
    ctP50: { mean: p50.mean, sd: p50.sd },
    ctP95: { mean: p95.mean, sd: p95.sd },
    stationRhos: rhos,
    nodeCount: stationIds.size,
  };
}

export interface MetricVerdict {
  metric: string;
  ok: boolean;
  candidate: number;
  truth: number;
  band: number;
  relDiff: number;
}

export interface FitResult {
  verdicts: MetricVerdict[];
  /** fit passed ⇔ all observable aggregates are within the band */
  fit: boolean;
  /** parsimony penalty: extra nodes versus the reference (for ranking, not blocking) */
  parsimonyPenalty: number;
}

/** SIM-class band: max(rel·|truth|, kSD·SD_truth). */
function simBand(truthMean: number, truthSd: number, rel = 0.1, kSD = 2): number {
  return Math.max(rel * Math.abs(truthMean), kSD * Math.abs(truthSd));
}

function metricVerdict(metric: string, cand: number, t: MetricStat): MetricVerdict {
  const band = simBand(t.mean, t.sd);
  const absDiff = Math.abs(cand - t.mean);
  return {
    metric, ok: absDiff <= band, candidate: cand, truth: t.mean, band,
    relDiff: t.mean === 0 ? absDiff : absDiff / Math.abs(t.mean),
  };
}

/**
 * Verdict on the vector of station loads (sorted rho). The STRUCTURAL discriminator:
 * throughput across stable networks ≡ λ (inert), system CT can be matched by accident —
 * while wrong PER-STATION loads (extra server, merged/extra nodes) are caught here.
 * A different number of stations → structural mismatch (fail). Elements use the SIM tolerance.
 */
function rhoVerdict(cand: number[], truth: number[]): MetricVerdict {
  if (cand.length !== truth.length) {
    return { metric: 'stationRhos', ok: false, candidate: cand.length, truth: truth.length, band: 0, relDiff: Infinity };
  }
  let maxRel = 0; let ok = true;
  for (let i = 0; i < truth.length; i++) {
    const band = Math.max(0.10 * Math.abs(truth[i]!), 0.05); // 10% or an absolute floor of 0.05
    const diff = Math.abs(cand[i]! - truth[i]!);
    if (diff > band) ok = false;
    maxRel = Math.max(maxRel, truth[i] === 0 ? diff : diff / Math.abs(truth[i]!));
  }
  return { metric: 'stationRhos', ok, candidate: cand.length, truth: truth.length, band: 0, relDiff: maxRel };
}

/**
 * Scores a CANDIDATE (the player's model) against the engine's TRUE model.
 * truthObs — observables of the true model (hold-out seed, engine). The candidate
 * is run on a DIFFERENT seed. Fit ⇔ throughput + CT(p50/p95) + the station load
 * vector are within the band. Parsimony is separate. Comparison is by METRICS
 * (incl. per-station rho), not isomorphism.
 */
export function fitScore(candidate: NetworkCfg, truthObs: FitObservables, opts: FitOpts): FitResult {
  const c = fitObservables(candidate, opts);
  const verdicts = [
    metricVerdict('throughput', c.throughput.mean, truthObs.throughput),
    metricVerdict('ctP50', c.ctP50.mean, truthObs.ctP50),
    metricVerdict('ctP95', c.ctP95.mean, truthObs.ctP95),
    rhoVerdict(c.stationRhos, truthObs.stationRhos),
  ];
  const fit = verdicts.every((v) => v.ok);
  const parsimonyPenalty = Math.max(0, c.nodeCount - truthObs.nodeCount);
  return { verdicts, fit, parsimonyPenalty };
}
