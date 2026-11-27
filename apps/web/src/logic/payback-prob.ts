/**
 * PROBABILITY OF PAYING BACK within horizon N. Previously payback was a ±2·SE range (`decision.ts`) — "≈12 units,
 * range 8…40" — with no answer to the founder's question "what is the chance we get the money back in six months".
 *
 * Computed over REPLICATIONS (CRN): Δ_i is the paired profit difference between the variant and the base in replication i over the observation window.
 * A replication "paid back" if Δ_i > 0 and Δ_i / window · horizon ≥ the one-off cost. P = k / n is the share of such replications
 * (deterministic: same seeds → same Δ → same k). Next to it is the 95% Wilson interval for that share: at n = 5
 * "5 of 5" is not "100%" but "at least ~57%".
 *
 * What is NOT here (stated in the report): parameter uncertainty (scenarios) and discounting — P speaks about run
 * noise for the given model numbers, not about whether the numbers themselves are right.
 */

export interface PaybackProbability {
  /** horizon in model time units */
  horizon: number;
  /** replications that paid back */
  k: number;
  /** total replications */
  n: number;
  /** k / n */
  p: number;
  /** 95% Wilson interval for the share */
  lo: number;
  hi: number;
}

const Z = 1.959963984540054;

/** 95% Wilson interval for the share k/n (n ≥ 1). */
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

/** Report line (the UI prints it in Russian): «вероятность окупиться за 720 ед.: 80% (8 из 10 повторов; 95% ДИ 49…94%)». */
export function paybackProbabilityText(x: PaybackProbability): string {
  const pct = (v: number): string => `${Math.round(v * 100)}%`;
  return `вероятность окупиться за ${x.horizon} ед. времени: ${pct(x.p)} (${x.k} из ${x.n} повторов; 95% ДИ ${pct(x.lo)}…${pct(x.hi)}) — по шуму прогона, без неопределённости параметров`;
}
