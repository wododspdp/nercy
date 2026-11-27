/**
 * Процентные метрики точности прогноза (корпус 2.11): MAPE и sMAPE.
 * Дополняют forecast.ts (mae/mase-семейство там НЕ дублируется).
 * Порядок аргументов: (actual, forecast) — как в формулах корпуса (y, ŷ).
 */

/**
 * MAPE = (100/n)·Σ|y−ŷ|/|y|. Проценты. НЕ симметрична к перестановке y↔ŷ.
 * Не определена при y=0 → NaN (документированное поведение, не throw:
 * стиль mae() в forecast.ts — NaN на вырожденном входе).
 */
export function mape(actual: readonly number[], forecast: readonly number[]): number {
  const n = Math.min(actual.length, forecast.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const y = actual[i]!;
    if (y === 0) return NaN;
    s += Math.abs(y - forecast[i]!) / Math.abs(y);
  }
  return (100 / n) * s;
}

/**
 * sMAPE = (100/n)·Σ 2|y−ŷ|/(|y|+|ŷ|). Проценты, диапазон [0, 200].
 * Симметрична к перестановке y↔ŷ. Член с y=ŷ=0 считается 0 (конвенция).
 */
export function smape(actual: readonly number[], forecast: readonly number[]): number {
  const n = Math.min(actual.length, forecast.length);
  if (n === 0) return NaN;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const y = actual[i]!;
    const f = forecast[i]!;
    const denom = Math.abs(y) + Math.abs(f);
    if (denom > 0) s += (2 * Math.abs(y - f)) / denom;
  }
  return (100 / n) * s;
}
