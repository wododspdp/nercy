import { sample, mulberry32, hashSeed, type Dist, type Rng } from '@ops/core';
import { mean, sampleSd, estimateCv, checkEstimate } from '@ops/analytic';
import type { Task, Config } from '@ops/tasks';

/**
 * Bootstrap SE of a statistic: resample with replacement B times → SD of the estimates. Distribution-free,
 * catches a heavy tail (the normal-theory seCv understates the SE for a lognormal with a
 * high CV — band coverage fell to ~43% instead of 95%). Deterministic (fixed seed).
 */
export function bootstrapSe(xs: readonly number[], stat: (a: number[]) => number, seed = 987654321, B = 600): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const rng = mulberry32(seed);
  const stats: number[] = [];
  for (let b = 0; b < B; b++) {
    const rs: number[] = new Array(n);
    for (let i = 0; i < n; i++) rs[i] = xs[Math.floor(rng() * n)]!;
    stats.push(stat(rs));
  }
  return sampleSd(stats);
}

/**
 * Estimate mode. The engine HIDES the true λ/μ/CV; what goes out is a sample of
 * observations (inter-arrival times, service times). The player ESTIMATES λ̂/μ̂/ĈV/ρ̂ from data.
 * The ESTIMATE check: |θ̂ − θ| ≤ z·SE(θ̂,n), z=2. A fixed tolerance is forbidden —
 * the band depends on n (little data → large SE → lower achievable precision).
 * Only the engine knows the truth (the generator parameter), not the LLM.
 */

export type EstimateParam = 'lambda' | 'mu' | 'cv' | 'rho';
export const ESTIMATE_PARAMS: readonly EstimateParam[] = ['lambda', 'mu', 'cv', 'rho'] as const;
/**
 * Only λ̂/μ̂/ρ̂ are GRADED — their z·SE band is honestly calibrated (coverage ~95%,
 * tested). ĈV is NOT graded (informational): the CV estimate of a heavy-tailed lognormal at
 * small n is biased and its SE does not give 95% coverage by ANY formula (bootstrap → ~45%).
 * ĈV is shown with a wide band — that is the lesson "CV needs robust methods / lots of
 * data", but without a FALSE pass.
 */
export const GRADED_PARAMS: readonly EstimateParam[] = ['lambda', 'mu', 'rho'] as const;
export const ESTIMATE_LABEL: Record<EstimateParam, string> = {
  lambda: 'λ̂ (темп прихода)',
  mu: 'μ̂ (темп сервиса)',
  cv: 'ĈV (вариабельность — оценка, не в зачёт)',
  rho: 'ρ̂ (загрузка)',
};

export interface EstimateTruth {
  lambda: number; mu: number; cv: number; c: number; rho: number;
}
export interface EstimateSample {
  interarrivals: number[];
  services: number[];
  n: number;
  c: number;
}
export interface EstimateWorksheet {
  lambda: number; mu: number; cv: number; rho: number;
}

function draw(d: Dist, n: number, rng: Rng): number[] {
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(sample(d, rng));
  return xs;
}

/**
 * Generates a HIDDEN sample from the task's distributions (a single-station estimate task).
 * Returns the sample (shown to the player) and truth (kept by the engine, not shown by the UI).
 */
export function generateEstimateSample(
  task: Task, config: Config, seed: number, n = 50,
): { sample: EstimateSample; truth: EstimateTruth } {
  const st = task.stations[0]!;
  const c = config.servers[st.id] ?? st.servers.min;
  const lambda = task.demand.lambda;
  const mu = 1 / st.serviceMean;
  const cv = st.serviceCv;
  const arr: Dist = { kind: 'lognormal', mean: 1 / lambda, cv: task.demand.cv > 0 ? task.demand.cv : 1 };
  const svc: Dist = { kind: 'lognormal', mean: st.serviceMean, cv: cv > 0 ? cv : 1 };
  const interarrivals = draw(arr, n, mulberry32(hashSeed(seed, 'arr')));
  const services = draw(svc, n, mulberry32(hashSeed(seed, 'svc')));
  return {
    sample: { interarrivals, services, n, c },
    truth: { lambda, mu, cv, c, rho: lambda / (c * mu) },
  };
}

export interface EstimateHat {
  lambda: number; mu: number; cv: number; rho: number;
  seLambda: number; seMu: number; seCv: number; seRho: number;
}

/**
 * The "correct" estimates from the sample + their SE (the precision reference). Rates are 1/mean
 * (delta method: SE(1/x̄)=λ̂·CV_x/√n). ρ̂ — error propagation of λ̂, μ̂.
 */
export function sampleEstimates(s: EstimateSample): EstimateHat {
  const mA = mean(s.interarrivals), sdA = sampleSd(s.interarrivals);
  const mS = mean(s.services), sdS = sampleSd(s.services);
  const lambda = 1 / mA;
  const mu = 1 / mS;
  const cv = estimateCv(s.services);
  const rho = lambda / (s.c * mu);
  const seLambda = lambda * (sdA / mA) / Math.sqrt(s.n); // SE(1/x̄), delta method (calibrated)
  const seMu = mu * (sdS / mS) / Math.sqrt(s.n);
  // SE(ĈV) — BOOTSTRAP (not the normal-theory seCv): the heavy tail of a lognormal
  // breaks the normal approximation (band coverage fell to ~43%). The bootstrap is honest.
  const seCvVal = bootstrapSe(s.services, estimateCv);
  const relL = seLambda / lambda, relM = seMu / mu;
  const seRho = rho * Math.sqrt(relL * relL + relM * relM); // error propagation
  return { lambda, mu, cv, rho, seLambda, seMu, seCv: seCvVal, seRho };
}

export interface EstimateVerdict {
  param: EstimateParam;
  ok: boolean;
  /** whether it counts towards the grade (ĈV does not, it is informational). */
  graded: boolean;
  answer: number;
  truth: number;
  se: number;
  band: number; // z·SE
}
export interface EstimateCheck {
  verdicts: EstimateVerdict[];
  /** passed ⇔ all GRADED ones (λ/μ/ρ) are within the band. ĈV has no effect. */
  allOk: boolean;
  hat: EstimateHat; // the correct estimates (for the debrief)
}

/**
 * Checks the player's estimates against the TRUTH with tolerance z·SE (SE from the sample).
 * z=2 (≈95%). Small n → large SE → a wider band (the achievable precision is honest).
 */
export function checkEstimates(
  ws: EstimateWorksheet, s: EstimateSample, truth: EstimateTruth, z = 2,
): EstimateCheck {
  const hat = sampleEstimates(s);
  const rows: Array<[EstimateParam, number, number, number]> = [
    ['lambda', ws.lambda, truth.lambda, hat.seLambda],
    ['mu', ws.mu, truth.mu, hat.seMu],
    ['cv', ws.cv, truth.cv, hat.seCv],
    ['rho', ws.rho, truth.rho, hat.seRho],
  ];
  const verdicts: EstimateVerdict[] = rows.map(([param, answer, th, se]) => {
    const chk = checkEstimate(answer, th, se, z);
    const graded = (GRADED_PARAMS as readonly string[]).includes(param);
    return { param, ok: chk.ok, graded, answer, truth: th, se, band: chk.band };
  });
  // passed ⇔ all GRADED ones are within the band (ĈV is informational and has no effect)
  const allOk = verdicts.filter((v) => v.graded).every((v) => v.ok);
  return { verdicts, allOk, hat };
}
