import { kingmanWqMultiServer, little, checkAnalytic, checkSim } from '@ops/analytic';
import { solveTraffic, estimateConfig } from '@ops/solver';
import type { Task, Config } from '@ops/tasks';
import type { Journal } from './grade.js';
import type { RunSummary } from './summary.js';

/**
 * Predict mode. The player PREDICTS the behaviour of a ready system BEFORE the run:
 * the chain ρ → Wq → CT → L → p95. The project invariant holds:
 *  - analytic steps (ρ, Wq, CT, L) — the reference comes from @ops/analytic (Kingman, Little);
 *  - p95 — only from DES (the engine), with a sim tolerance (a fixed tolerance is forbidden).
 * Errors propagate along the chain → the step check shows the FIRST divergent step.
 */

export type PredictStep = 'rho' | 'wq' | 'ct' | 'l' | 'p95';
export const PREDICT_STEPS: readonly PredictStep[] = ['rho', 'wq', 'ct', 'l', 'p95'] as const;

export const STEP_LABEL: Record<PredictStep, string> = {
  rho: 'ρ (загрузка узла)',
  wq: 'Wq (ожидание в очереди)',
  ct: 'CT (среднее время в системе)',
  l: 'L (среднее число в системе)',
  p95: 'p95 (95-й перцентиль lead time)',
};

export interface Worksheet {
  rho: number;
  wq: number;
  ct: number;
  l: number;
  p95: number;
}

/** Analytic reference for the steps ρ/Wq/CT/L (no DES). p95 is added after the run. */
export interface AnalyticTruth {
  /** focus station for ρ/Wq */
  station: string;
  rho: number;
  wq: number;
  ct: number;
  l: number;
}

/**
 * Reference for the analytic steps from @ops/analytic (Kingman per node + Little for the system).
 * Does NOT touch DES — can be computed before the run.
 */
export function analyticTruth(task: Task, config: Config): AnalyticTruth {
  const lambda = solveTraffic(task);
  const est = estimateConfig(task, config, lambda);
  const station = task.predictStationId ?? est.bottleneck ?? task.stations[0]!.id;
  const st = task.stations.find((s) => s.id === station)!;
  const c = config.servers[station] ?? st.servers.min;
  const mu = 1 / st.serviceMean;
  const li = lambda[station] ?? 0;
  const rho = li / (c * mu);
  const ca2 = task.demand.cv * task.demand.cv;
  const cs2 = st.serviceCv * st.serviceCv;
  // Wq goes through Kingman (NOT the exact mmc) ON PURPOSE: this way CT=Σ(Wq+τ) from estimateConfig
  // is consistent with this Wq step (same model). The gap to the exact M/M/c is ≤~3.4%
  // at ρ≤0.9 — absorbed by the ±10% tolerance. Chain consistency matters more.
  const wq = li > 0 && rho < 1 ? kingmanWqMultiServer(rho, ca2, cs2, st.serviceMean, c) : 0;
  const ct = est.meanLead;              // mean time in system (Kingman estimate)
  const l = little(task.demand.lambda, ct); // Little: L = λ·CT
  return { station, rho, wq, ct, l };
}

export interface StepVerdict {
  step: PredictStep;
  ok: boolean;
  predicted: number;
  truth: number;
  /** relative difference (for the UI) */
  relDiff: number;
  detail: string;
}

export interface WorksheetCheck {
  verdicts: StepVerdict[];
  /** the first divergent step (root of the error — the chain is "broken" after it) or null */
  firstDivergent: PredictStep | null;
  grade: Journal;
}

/**
 * Step check of a prediction. Tolerances:
 *  - ρ/Wq/CT/L — analytic class (relative ±10%);
 *  - p95 — sim class max(±10%, 2·SD between replications). A fixed tolerance is forbidden.
 * grade: 🟢 everything within tolerance; 🔴 a fundamental step diverged (ρ/Wq); 🟡 a late one (CT/L/p95).
 */
export function checkWorksheet(
  pred: Worksheet,
  truth: AnalyticTruth,
  p95Truth: number,
  p95Sd: number,
): WorksheetCheck {
  const verdicts: StepVerdict[] = [];
  const analytic: Array<[PredictStep, number, number]> = [
    ['rho', pred.rho, truth.rho],
    ['wq', pred.wq, truth.wq],
    ['ct', pred.ct, truth.ct],
    ['l', pred.l, truth.l],
  ];
  for (const [step, p, t] of analytic) {
    // non-finite reference (unstable system ρ≥1 → CT/L=∞): any FINITE prediction
    // is wrong (otherwise checkAnalytic(x,∞) gives ∞≤∞=true — a false pass).
    if (!Number.isFinite(t)) {
      verdicts.push({ step, ok: false, predicted: p, truth: t, relDiff: Infinity, detail: 'нестабильно (эталон ∞)' });
      continue;
    }
    const r = checkAnalytic(p, t);
    verdicts.push({ step, ok: r.ok, predicted: p, truth: t, relDiff: r.relDiff, detail: r.detail });
  }
  const rp = checkSim(pred.p95, p95Truth, p95Sd);
  verdicts.push({ step: 'p95', ok: rp.ok, predicted: pred.p95, truth: p95Truth, relDiff: rp.relDiff, detail: rp.detail });

  const firstDivergent = verdicts.find((v) => !v.ok)?.step ?? null;
  return { verdicts, firstDivergent, grade: gradePredict(firstDivergent) };
}

/** 🟢 accurate; 🔴 a root step (ρ/Wq) is wrong; 🟡 a late step diverged. */
export function gradePredict(firstDivergent: PredictStep | null): Journal {
  if (firstDivergent === null) return '🟢';
  if (firstDivergent === 'rho' || firstDivergent === 'wq') return '🔴';
  return '🟡';
}

/** Assembles the full reference (analytics + p95 from the DES summary) and checks the prediction. */
export function evaluatePrediction(
  task: Task,
  config: Config,
  pred: Worksheet,
  summary: RunSummary,
): { truth: AnalyticTruth; p95Truth: number; check: WorksheetCheck } {
  const truth = analyticTruth(task, config);
  const check = checkWorksheet(pred, truth, summary.p95, summary.p95Sd);
  return { truth, p95Truth: summary.p95, check };
}
