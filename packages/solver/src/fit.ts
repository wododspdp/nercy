import { replicate, acrossReps, type NetworkCfg } from '@ops/core';

/**
 * Fit-скоринг (Ф10, M3). Модель игрока прогоняется и сравнивается с истинной
 * моделью движка по НАБЛЮДАЕМЫМ агрегатам (system throughput + CT p50/p95), допуск
 * от разброса репликаций (Прил.E sim: max(±10%, 2·SD)). Сравнение ПО МЕТРИКАМ, не по
 * изоморфизму графа → эквивалентные структуры принимаются, кривые (слитые узлы /
 * потерянная петля / лишний сервер) дают ДРУГИЕ метрики и фейлят.
 *
 * Истину знает движок (истинная NetworkCfg), не игрок/LLM.
 */

export interface FitOpts {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
}

export interface MetricStat {
  mean: number;
  sd: number; // SD между репликациями
}

export interface FitObservables {
  throughput: MetricStat;
  ctP50: MetricStat;
  ctP95: MetricStat;
  /** отсортированные утилизации станций — СТРУКТУРНЫЙ дискриминатор (используется в fitScore) */
  stationRhos: number[];
  nodeCount: number;
}

/** Наблюдаемые агрегаты модели по R репликациям. */
export function fitObservables(net: NetworkCfg, opts: FitOpts): FitObservables {
  const rs = replicate(net, { seed: opts.seed, R: opts.R, warmup: opts.warmup, horizon: opts.horizon });
  const thr = acrossReps(rs, (r) => r.throughput);
  const p50 = acrossReps(rs, (r) => r.leadP50);
  const p95 = acrossReps(rs, (r) => r.leadP95);
  // средние rho станций (по репликациям), отсортированы — структурно-агностично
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
  /** fit прошёл ⇔ все наблюдаемые агрегаты в полосе */
  fit: boolean;
  /** штраф парсимонии: лишние узлы против эталона (для ранжирования, не блок) */
  parsimonyPenalty: number;
}

/** Полоса Прил.E sim: max(rel·|truth|, kSD·SD_truth). */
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
 * Вердикт по вектору загрузок станций (отсортированные rho). СТРУКТУРНЫЙ дискриминатор:
 * throughput среди устойчивых сетей ≡ λ (инертен), system-CT можно случайно подогнать —
 * а неверные ПО-СТАНЦИОННЫЕ нагрузки (лишний сервер, слитые/лишние узлы) ловятся здесь.
 * Разное число станций → структурное расхождение (fail). Элементы — допуск sim.
 */
function rhoVerdict(cand: number[], truth: number[]): MetricVerdict {
  if (cand.length !== truth.length) {
    return { metric: 'stationRhos', ok: false, candidate: cand.length, truth: truth.length, band: 0, relDiff: Infinity };
  }
  let maxRel = 0; let ok = true;
  for (let i = 0; i < truth.length; i++) {
    const band = Math.max(0.10 * Math.abs(truth[i]!), 0.05); // 10% или абс. пол 0.05
    const diff = Math.abs(cand[i]! - truth[i]!);
    if (diff > band) ok = false;
    maxRel = Math.max(maxRel, truth[i] === 0 ? diff : diff / Math.abs(truth[i]!));
  }
  return { metric: 'stationRhos', ok, candidate: cand.length, truth: truth.length, band: 0, relDiff: maxRel };
}

/**
 * Оценивает КАНДИДАТА (модель игрока) против ИСТИННОЙ модели движка.
 * truthObs — наблюдаемые истинной модели (hold-out сид, движок). candidate прогоняется
 * на ДРУГОМ сиде. Fit ⇔ throughput + CT(p50/p95) + вектор загрузок станций в полосе.
 * Парсимония — отдельно. Сравнение по МЕТРИКАМ (вкл. per-station rho), не изоморфизму.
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
