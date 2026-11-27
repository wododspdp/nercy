/**
 * П6 шаг 6.2 — ВЕРОЯТНОСТЬ ОКУПИТЬСЯ за горизонт N. Было: окупаемость вилкой ±2·SE (`decision.ts`) — «≈12 ед.,
 * диапазон 8…40» без ответа на вопрос фаундера «какой шанс, что за полгода вернём деньги».
 *
 * Считается по РЕПЛИКАЦИЯМ (CRN): Δ_i — парная разность прибыли варианта и базы в репликации i за окно наблюдения.
 * Репликация «окупилась», если Δ_i > 0 и Δ_i / окно · горизонт ≥ разовой цене. P = k / n — доля таких репликаций
 * (детерминирована: те же сиды → те же Δ → то же k). Рядом — 95% интервал Уилсона на эту долю: при n = 5
 * «5 из 5» — это не «100%», а «не меньше ~57%».
 *
 * Чего здесь НЕТ (названо в отчёте): неопределённость параметров (сценарии) и дисконтирование — P говорит о шуме
 * прогона при заданных числах модели, а не о том, верны ли сами числа.
 */

export interface PaybackProbability {
  /** горизонт в единицах модельного времени */
  horizon: number;
  /** окупившихся репликаций */
  k: number;
  /** всего репликаций */
  n: number;
  /** k / n */
  p: number;
  /** 95% интервал Уилсона на долю */
  lo: number;
  hi: number;
}

const Z = 1.959963984540054;

/** 95% интервал Уилсона для доли k/n (n ≥ 1). */
export function wilson(k: number, n: number): { lo: number; hi: number } {
  const p = k / n;
  const z2 = Z * Z;
  const den = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / den;
  const half = (Z / den) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

export function paybackProbability(capex: number, gainsPerWindow: readonly number[], windowLen: number, horizon: number): PaybackProbability {
  if (!Number.isFinite(capex) || capex < 0) throw new Error(`paybackProbability: разовая цена должна быть конечной и ≥0, получено ${capex}`);
  if (!(windowLen > 0) || !Number.isFinite(windowLen)) throw new Error(`paybackProbability: окно должно быть > 0, получено ${windowLen}`);
  if (!(horizon > 0) || !Number.isFinite(horizon)) throw new Error(`paybackProbability: горизонт должен быть > 0, получено ${horizon}`);
  const n = gainsPerWindow.length;
  if (n === 0) throw new Error('paybackProbability: нет репликаций');
  let k = 0;
  for (const g of gainsPerWindow) {
    if (!Number.isFinite(g)) throw new Error(`paybackProbability: выгода репликации не число (${g})`);
    if (g > 0 && (g / windowLen) * horizon >= capex) k++;
  }
  return { horizon, k, n, p: k / n, ...wilson(k, n) };
}

/** Строка для отчёта: «вероятность окупиться за 720 ед.: 80% (8 из 10 повторов; 95% ДИ 49…94%)». */
export function paybackProbabilityText(x: PaybackProbability): string {
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  return `вероятность окупиться за ${x.horizon} ед. времени: ${pct(x.p)} (${x.k} из ${x.n} повторов; 95% ДИ ${pct(x.lo)}…${pct(x.hi)}) — по шуму прогона, без неопределённости параметров`;
}
