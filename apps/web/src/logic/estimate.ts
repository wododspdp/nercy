import { sample, mulberry32, hashSeed, type Dist, type Rng } from '@ops/core';
import { mean, sampleSd, estimateCv, checkEstimate } from '@ops/analytic';
import type { Task, Config } from '@ops/tasks';

/**
 * Bootstrap-SE статистики: ресэмпл с возвращением B раз → SD оценок. Distribution-free,
 * ловит тяжёлый хвост (нормально-теоретический seCv занижает SE для лог-нормали с
 * высоким CV — покрытие полосы падало до ~43% вместо 95%). Детерминирован (фикс-сид).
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
 * Estimate-режим (Ф9, срез 1). Движок СКРЫВАЕТ истинные λ/μ/CV, наружу — выборка
 * наблюдений (межприходы, времена сервиса). Игрок ОЦЕНИВАЕТ λ̂/μ̂/ĈV/ρ̂ по данным.
 * Проверка ESTIMATE (Прил.E): |θ̂ − θ| ≤ z·SE(θ̂,n), z=2. Фикс-допуск запрещён —
 * полоса зависит от n (мало данных → большой SE → достижимая точность ниже).
 * Истину знает только движок (генератор-параметр), не LLM.
 */

export type EstimateParam = 'lambda' | 'mu' | 'cv' | 'rho';
export const ESTIMATE_PARAMS: readonly EstimateParam[] = ['lambda', 'mu', 'cv', 'rho'] as const;
/**
 * ГРЕЙДЯТСЯ только λ̂/μ̂/ρ̂ — у них полоса z·SE честно калибрована (покрытие ~95%,
 * тест). ĈV НЕ грейдится (informational): оценка CV тяжёлохвостой лог-нормали при
 * малом n смещена и её SE не даёт 95% покрытия НИ по одной формуле (bootstrap→~45%).
 * Показываем ĈV с широкой полосой — это и есть урок «CV нужны робастные методы/много
 * данных», но без ЛОЖНОГО зачёта. Отклонение от §9 ради честности допуска (Прил.E).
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
 * Генерирует СКРЫТУЮ выборку из распределений задачи (одностанционная estimate-задача).
 * Возвращает выборку (наружу игроку) и truth (движок держит, UI не показывает).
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
 * «Правильные» оценки из выборки + их SE (эталон точности). Ставки — 1/среднее
 * (delta-метод: SE(1/x̄)=λ̂·CV_x/√n). ρ̂ — распространение ошибки λ̂,μ̂.
 */
export function sampleEstimates(s: EstimateSample): EstimateHat {
  const mA = mean(s.interarrivals), sdA = sampleSd(s.interarrivals);
  const mS = mean(s.services), sdS = sampleSd(s.services);
  const lambda = 1 / mA;
  const mu = 1 / mS;
  const cv = estimateCv(s.services);
  const rho = lambda / (s.c * mu);
  const seLambda = lambda * (sdA / mA) / Math.sqrt(s.n); // SE(1/x̄), delta-метод (калибр. ✓)
  const seMu = mu * (sdS / mS) / Math.sqrt(s.n);
  // SE(ĈV) — BOOTSTRAP (не нормально-теоретический seCv): тяжёлый хвост лог-нормали
  // ломает нормальное приближение (покрытие полосы падало до ~43%). Bootstrap честен.
  const seCvVal = bootstrapSe(s.services, estimateCv);
  const relL = seLambda / lambda, relM = seMu / mu;
  const seRho = rho * Math.sqrt(relL * relL + relM * relM); // распространение
  return { lambda, mu, cv, rho, seLambda, seMu, seCv: seCvVal, seRho };
}

export interface EstimateVerdict {
  param: EstimateParam;
  ok: boolean;
  /** идёт ли в зачёт (ĈV — нет, informational). */
  graded: boolean;
  answer: number;
  truth: number;
  se: number;
  band: number; // z·SE
}
export interface EstimateCheck {
  verdicts: EstimateVerdict[];
  /** сдано ⇔ все ГРЕЙДЯЩИЕСЯ (λ/μ/ρ) в полосе. ĈV не влияет. */
  allOk: boolean;
  hat: EstimateHat; // корректные оценки (для разбора)
}

/**
 * Проверяет оценки игрока против ИСТИНЫ по допуску z·SE (SE — из выборки).
 * z=2 (≈95%). Малое n → большой SE → шире полоса (достижимая точность честна).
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
  // сдано ⇔ все ГРЕЙДЯЩИЕСЯ в полосе (ĈV informational, не влияет)
  const allOk = verdicts.filter((v) => v.graded).every((v) => v.ok);
  return { verdicts, allOk, hat };
}
