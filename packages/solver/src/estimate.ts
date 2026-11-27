import { kingmanWqMultiServer } from '@ops/analytic';
import type { Task, Config } from '@ops/tasks';

export interface EstimateResult {
  stable: boolean;
  /** оценка среднего lead time (сумма по станциям с учётом visit ratio) */
  meanLead: number;
  /** максимальная утилизация по узлам */
  rhoMax: number;
  /** узел-бутылочное горлышко (макс. вклад Wq·visitRatio) */
  bottleneck: string | null;
}

/**
 * Аналитическая оценка конфигурации (Кингман по узлам, блокировки игнорируются —
 * этап оценки). Быстрый фильтр решаемости и ориентир для поиска. Точный p95 — DES.
 */
export function estimateConfig(
  task: Task,
  config: Config,
  lambda: Record<string, number>,
): EstimateResult {
  const ca2 = task.demand.cv * task.demand.cv; // грубо: SCV входа одинаков по узлам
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
   * 🔴 Ф54-tr (найдено независимым ревью, HIGH): ВРЕМЯ В ПУТИ ВХОДИТ В ВРЕМЯ ЦИКЛА.
   *
   * Цикл выше идёт только по станциям, поэтому дорога не вносила ничего.
   * В predict-режиме этот `meanLead` — ЭТАЛОН, с которым сверяется ответ
   * человека. Замер ревьюера: эталон CT = 2.44 при замере DES 7.29, и человек,
   * ответивший ВЕРНО (7.295), получал «расхождение 198 %» и жёлтый вердикт.
   * Рядом на том же экране стоял p95 = 12.8 — эталон противоречил сам себе.
   *
   * У дороги нет очереди и нет мощности, поэтому вклад — ровно `meanTime`,
   * взвешенный долей заявок, которые по ней едут (visit ratio).
   */
  for (const tr of task.transits ?? []) {
    const li = lambda[tr.id] ?? 0;
    const visitRatio = task.demand.lambda > 0 ? li / task.demand.lambda : 0;
    meanLead += visitRatio * tr.meanTime;
  }
  return { stable: true, meanLead, rhoMax, bottleneck };
}
