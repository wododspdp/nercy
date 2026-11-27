import { demandSeries } from '@ops/solver';
import { scoreForecast, seasonalNaive, type ForecastScore, type QuantileForecast } from '@ops/analytic';
import type { DemandSpec } from '@ops/tasks';

/**
 * F-режим (Ф11): дана история спроса → игрок прогнозирует горизонт точкой + интервалом.
 * Истину (паттерн) держит движок; скоринг кодом (MASE/pinball vs сезонный наивный).
 * Упрощение MVP ввода: точка p50 по шагам + симметричная полуширина w → p10=p50−w, p90=p50+w
 * (per-step асимметрия — доработка позже; метрики честные).
 */

export interface FTask {
  id: string;
  title: string;
  narrative: string; // легенда (всплеск помечен)
  spec: DemandSpec;
  trainLen: number;
  horizon: number;
  period: number;
  seed: number;
}

export interface FData {
  history: number[]; // наблюдаемо игроку
  actual: number[]; // факт горизонта (движок держит до сдачи)
}

/** История + факт горизонта из DemandSpec (движок генерит). */
export function generateFData(task: FTask): FData {
  const s = demandSeries(task.spec, task.trainLen + task.horizon, task.seed);
  return { history: s.actual.slice(0, task.trainLen), actual: s.actual.slice(task.trainLen) };
}

/** Сезонный наивный прогноз (бейслайн-подсказка) на горизонт. */
export function baselineForecast(task: FTask, history: number[]): number[] {
  return seasonalNaive(history, task.period, task.horizon);
}

/** Оценивает прогноз игрока (точки p50 + полуширина w) против факта. */
export function scoreF(task: FTask, point: number[], halfWidth: number, data: FData): ForecastScore {
  const quant: QuantileForecast[] = point.map((p) => ({ p10: p - halfWidth, p50: p, p90: p + halfWidth }));
  return scoreForecast(point, quant, data.actual, history(task, data), task.period);
}

function history(_task: FTask, data: FData): number[] {
  return data.history;
}

export const F_TASKS: FTask[] = [
  {
    id: 'f-trend',
    title: 'F: растущий спрос (тренд)',
    narrative: 'Спрос стабильно растёт неделя к неделе. Сезонности почти нет.\nСпрогнозируй следующие 7 дней (точка + интервал).\nБей сезонный наивный бейслайн (MASE<1).',
    spec: { kind: 'spec', trend: { base: 20, slope: 0.8 }, cv: 1 },
    trainLen: 28, horizon: 7, period: 7, seed: 101,
  },
  {
    id: 'f-seasonal',
    title: 'F: недельная сезонность',
    narrative: 'Есть недельный профиль: будни выше, выходные ниже.\nБаза ~30. Спрогнозируй следующую неделю.\nНаивный бейслайн уже ловит сезон — нужно быть не хуже.',
    spec: { kind: 'spec', trend: { base: 30, slope: 0 }, seasonal: { weekly: [1.1, 1.1, 1.1, 1.2, 1.2, 0.6, 0.5] }, cv: 1 },
    trainLen: 35, horizon: 7, period: 7, seed: 202,
  },
  {
    id: 'f-spike',
    title: 'F: сезон + маркетинг-всплеск',
    narrative: 'Недельный профиль + анонсирована акция на 3-й день горизонта (всплеск!).\nПланка сдачи — побить наивный бейслайн (он всплеск НЕ знает).\nУчёт всплеска РЕЗКО роняет pinball (сравни в разборе) — используй известную инфу.',
    spec: {
      kind: 'spec', trend: { base: 25, slope: 0.2 },
      seasonal: { weekly: [1, 1, 1, 1, 1.1, 0.7, 0.6] },
      spikes: [{ at: 38, magnitude: 30, label: 'акция' }], cv: 1,
    },
    trainLen: 35, horizon: 7, period: 7, seed: 303,
  },
  {
    id: 'f-decline',
    title: 'F: спад + сезонность',
    narrative: 'Спрос ПАДАЕТ неделя к неделе (отток), но недельный профиль сохраняется.\nБаза ~50, тренд вниз. Спрогнозируй следующую неделю.\nНаивный бейслайн повторит прошлую неделю — он не видит спада.',
    spec: { kind: 'spec', trend: { base: 50, slope: -0.4 }, seasonal: { weekly: [1.2, 1.1, 1, 1, 1, 0.8, 0.9] }, cv: 1 },
    trainLen: 35, horizon: 7, period: 7, seed: 404,
  },
];
