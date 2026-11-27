import { kingmanWqMultiServer, little, checkAnalytic, checkSim } from '@ops/analytic';
import { solveTraffic, estimateConfig } from '@ops/solver';
import type { Task, Config } from '@ops/tasks';
import type { Journal } from './grade.js';
import type { RunSummary } from './summary.js';

/**
 * Predict-режим (Ф7). Игрок ПРЕДСКАЗЫВАЕТ поведение готовой системы ДО прогона:
 * цепочка ρ → Wq → CT → L → p95. Инвариант проекта держится:
 *  - аналитические шаги (ρ, Wq, CT, L) — эталон из @ops/analytic (Kingman, Little);
 *  - p95 — только из DES (движок), sim-допуск (Прил.E: фикс-допуск запрещён).
 * Ошибки распространяются по цепочке → степ-чек показывает ПЕРВЫЙ разошедшийся шаг.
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

/** Аналитический эталон шагов ρ/Wq/CT/L (без DES). p95 добавляется после прогона. */
export interface AnalyticTruth {
  /** фокусная станция для ρ/Wq */
  station: string;
  rho: number;
  wq: number;
  ct: number;
  l: number;
}

/**
 * Эталон аналитических шагов из @ops/analytic (Kingman по узлу + Little по системе).
 * НЕ трогает DES — можно посчитать до прогона.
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
  // Wq — через Kingman (НЕ точный mmc), СОЗНАТЕЛЬНО: так CT=Σ(Wq+τ) из estimateConfig
  // согласована с этим шагом Wq (та же модель). Расхождение с точным M/M/c ≤~3.4%
  // при ρ≤0.9 — поглощается допуском ±10%. Согласованность цепочки важнее.
  const wq = li > 0 && rho < 1 ? kingmanWqMultiServer(rho, ca2, cs2, st.serviceMean, c) : 0;
  const ct = est.meanLead;              // среднее время в системе (оценка Кингмана)
  const l = little(task.demand.lambda, ct); // Little: L = λ·CT
  return { station, rho, wq, ct, l };
}

export interface StepVerdict {
  step: PredictStep;
  ok: boolean;
  predicted: number;
  truth: number;
  /** относит. расхождение (для UI) */
  relDiff: number;
  detail: string;
}

export interface WorksheetCheck {
  verdicts: StepVerdict[];
  /** первый разошедшийся шаг (корень ошибки — дальше цепочка «сломана») или null */
  firstDivergent: PredictStep | null;
  grade: Journal;
}

/**
 * Степ-чек прогноза. Допуски Прил.E:
 *  - ρ/Wq/CT/L — analytic-класс (относит. ±10%);
 *  - p95 — sim-класс max(±10%, 2·SD между репликациями). Фикс-допуск запрещён.
 * grade: 🟢 всё в допуске; 🔴 разошёлся фундаментальный шаг (ρ/Wq); 🟡 поздний (CT/L/p95).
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
    // нефинитный эталон (нестабильная система ρ≥1 → CT/L=∞): любой КОНЕЧНЫЙ прогноз
    // неверен (checkAnalytic(x,∞) иначе даёт ∞≤∞=true — ложный проход).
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

/** 🟢 точно; 🔴 корневой шаг (ρ/Wq) неверен; 🟡 разошёлся поздний шаг. */
export function gradePredict(firstDivergent: PredictStep | null): Journal {
  if (firstDivergent === null) return '🟢';
  if (firstDivergent === 'rho' || firstDivergent === 'wq') return '🔴';
  return '🟡';
}

/** Собирает полный эталон (аналитика + p95 из сводки DES) и проверяет прогноз. */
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
