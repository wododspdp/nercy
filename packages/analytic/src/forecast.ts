/**
 * Скоринг прогноза (Ф11, F-режим). Чистые функции. Эталон = ФАКТИЧЕСКИЙ ряд (движок),
 * не LLM. Метрики документированы:
 *  - MAE — средняя абсолютная ошибка точечного прогноза;
 *  - сезонный наивный БЕЙСЛАЙН — повтор последнего сезона (period);
 *  - skill = MAE(игрок)/MAE(бейслайн); < 1 ⇔ прогноз БЬЁТ наивный (условие сдачи);
 *  - pinball loss — квантильная ошибка (p10/p50/p90); ниже = калиброваннее.
 */

export function mae(forecast: readonly number[], actual: readonly number[]): number {
  const n = Math.min(forecast.length, actual.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.abs(forecast[i]! - actual[i]!);
  return s / n;
}

/**
 * Сезонный наивный прогноз: повтор последнего полного сезона (period) на horizon шагов.
 * forecast[i] = history[len − period + (i mod period)].
 */
export function seasonalNaive(history: readonly number[], period: number, horizon: number): number[] {
  const len = history.length;
  if (len < period) throw new Error('seasonalNaive: история короче периода');
  const out: number[] = [];
  for (let i = 0; i < horizon; i++) out.push(history[len - period + (i % period)]!);
  return out;
}

/** Pinball (квантильная) потеря для одного наблюдения и квантиля q∈(0,1). */
export function pinballLoss(y: number, yHat: number, q: number): number {
  return y >= yHat ? q * (y - yHat) : (1 - q) * (yHat - y);
}

export interface QuantileForecast { p10: number; p50: number; p90: number; }

/** Средняя pinball по горизонту × квантилям {0.1,0.5,0.9}. */
export function pinball(quant: readonly QuantileForecast[], actual: readonly number[]): number {
  const n = Math.min(quant.length, actual.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const y = actual[i]!;
    s += pinballLoss(y, quant[i]!.p10, 0.1) + pinballLoss(y, quant[i]!.p50, 0.5) + pinballLoss(y, quant[i]!.p90, 0.9);
  }
  return s / (n * 3);
}

export interface ForecastScore {
  maePlayer: number;
  maeBaseline: number;
  /** skill = MAE(игрок)/MAE(бейслайн); < 1 ⇔ бьёт наивный ПО ТОЧКЕ (для отображения) */
  skill: number;
  beatsBaseline: boolean;
  pinball: number;
  /** pinball сезонного наивного бейслайна с интервалом ±1.28·σ_истории */
  pinballBaseline: number;
  /** покрытие p10..p90 фактом (номинал 0.8) */
  coverage: number;
  /**
   * ГЛАВНЫЙ вердикт сдачи: pinball игрока < pinball наивного бейслайна. Одна метрика
   * ловит И точку (p50), И интервал (p10/p90). Устраняет тривиализацию (глухой bias
   * не бьёт наивный на всплеске; мусорный/переширокий интервал даёт высокий pinball).
   */
  pass: boolean;
}

/** σ приростов истории (для наивного интервала): устойчивая мера волатильности. */
function historyVolatility(history: readonly number[]): number {
  if (history.length < 2) return 1;
  const diffs: number[] = [];
  for (let i = 1; i < history.length; i++) diffs.push(history[i]! - history[i - 1]!);
  const m = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const v = diffs.reduce((a, b) => a + (b - m) * (b - m), 0) / Math.max(1, diffs.length - 1);
  return Math.sqrt(v);
}

/**
 * Оценивает прогноз игрока против ФАКТА. Главный вердикт — pinball игрока против
 * pinball НАИВНОГО ВЕРОЯТНОСТНОГО бейслайна (сезонный наивный p50 ± 1.28·σ). Точка и
 * интервал в одной метрике: чтобы «побить», нужен реальный навык (учёт всплеска,
 * калиброванная ширина), а не глухой bias-сдвиг.
 */
export function scoreForecast(
  playerPoint: readonly number[],
  quant: readonly QuantileForecast[],
  actual: readonly number[],
  history: readonly number[],
  period: number,
): ForecastScore {
  const horizon = actual.length;
  const baseline = seasonalNaive(history, period, horizon);
  const vol = historyVolatility(history);
  const z = 1.2816; // p10/p90 при нормальном приближении
  const baseQuant: QuantileForecast[] = baseline.map((b) => ({ p10: b - z * vol, p50: b, p90: b + z * vol }));

  const maePlayer = mae(playerPoint, actual);
  const maeBaseline = mae(baseline, actual);
  const skill = maeBaseline === 0 ? (maePlayer === 0 ? 1 : Infinity) : maePlayer / maeBaseline;
  const pinballPlayer = pinball(quant, actual);
  const pinballBaseline = pinball(baseQuant, actual);

  let inBand = 0;
  for (let i = 0; i < horizon; i++) if (actual[i]! >= quant[i]!.p10 && actual[i]! <= quant[i]!.p90) inBand++;

  return {
    maePlayer, maeBaseline, skill, beatsBaseline: skill < 1,
    pinball: pinballPlayer, pinballBaseline,
    coverage: horizon > 0 ? inBand / horizon : 0,
    pass: pinballPlayer < pinballBaseline,
  };
}
