/**
 * Forecast scoring (forecast mode). Pure functions. The reference is the ACTUAL
 * series (engine), not an LLM. Metrics:
 *  - MAE — mean absolute error of the point forecast;
 *  - seasonal naive BASELINE — repeats the last season (period);
 *  - skill = MAE(player)/MAE(baseline); < 1 ⇔ the forecast BEATS the naive one (pass condition);
 *  - pinball loss — quantile error (p10/p50/p90); lower = better calibrated.
 */

export function mae(forecast: readonly number[], actual: readonly number[]): number {
  const n = Math.min(forecast.length, actual.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) s += Math.abs(forecast[i]! - actual[i]!);
  return s / n;
}

/**
 * Seasonal naive forecast: repeats the last full season (period) for horizon steps.
 * forecast[i] = history[len − period + (i mod period)].
 */
export function seasonalNaive(history: readonly number[], period: number, horizon: number): number[] {
  const len = history.length;
  if (len < period) throw new Error('seasonalNaive: история короче периода');
  const out: number[] = [];
  for (let i = 0; i < horizon; i++) out.push(history[len - period + (i % period)]!);
  return out;
}

/** Pinball (quantile) loss for one observation and quantile q∈(0,1). */
export function pinballLoss(y: number, yHat: number, q: number): number {
  return y >= yHat ? q * (y - yHat) : (1 - q) * (yHat - y);
}

export interface QuantileForecast { p10: number; p50: number; p90: number; }

/** Mean pinball over horizon × quantiles {0.1,0.5,0.9}. */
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
  /** skill = MAE(player)/MAE(baseline); < 1 ⇔ beats the naive one ON THE POINT (for display) */
  skill: number;
  beatsBaseline: boolean;
  pinball: number;
  /** pinball of the seasonal naive baseline with an interval of ±1.28·σ_history */
  pinballBaseline: number;
  /** coverage of the actuals by p10..p90 (nominal 0.8) */
  coverage: number;
  /**
   * MAIN pass verdict: player's pinball < pinball of the naive baseline. One metric
   * catches BOTH the point (p50) AND the interval (p10/p90). It removes trivial wins
   * (a blunt bias does not beat the naive forecast on a spike; a junk or overly wide
   * interval gives a high pinball).
   */
  pass: boolean;
}

/** σ of the history increments (for the naive interval): a robust volatility measure. */
function historyVolatility(history: readonly number[]): number {
  if (history.length < 2) return 1;
  const diffs: number[] = [];
  for (let i = 1; i < history.length; i++) diffs.push(history[i]! - history[i - 1]!);
  const m = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const v = diffs.reduce((a, b) => a + (b - m) * (b - m), 0) / Math.max(1, diffs.length - 1);
  return Math.sqrt(v);
}

/**
 * Scores the player's forecast against the ACTUALS. The main verdict is the player's
 * pinball versus the pinball of a NAIVE PROBABILISTIC baseline (seasonal naive
 * p50 ± 1.28·σ). Point and interval in one metric: to "beat" it one needs real skill
 * (accounting for the spike, a calibrated width), not a blunt bias shift.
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
  const z = 1.2816; // p10/p90 under the normal approximation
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
