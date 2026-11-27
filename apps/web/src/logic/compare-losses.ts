/**
 * A variant comparison must not "reward" customers leaving.
 *
 * Lead time is computed over those who WAITED IT OUT, and those who left also reduce the number in the system: a
 * variant where more people leave looks faster (restaurant: patience 20 min — p95 is "better" by 20 % while 29 %
 * leave); a variant where a lead does not leave looks "worse" (B2B: +52.7 h, because those who used to leave now
 * wait). As in real life: a customer who left is a loss, not "fast service".
 *
 * What is done: next to the metric — the difference in loss share against the base (the same paired difference
 * over replications and the same engine verdict as `--metric lossShare`, on THE SAME replications — no new run)
 * and a verdict "accounting for those who left":
 *  - losses are distinguishably and materially (≥ LOSS_MATERIAL_PP) higher while time is "better" → `trade-off`
 *    (the improvement was bought with departures);
 *  - losses are distinguishably and materially lower while time is "worse" → `trade-off` (longer, because they waited);
 *  - losses are worse / better while time shows no difference (or an immaterial one) → the verdict follows the
 *    losses: `worse` / `better`;
 *  - otherwise — the metric's verdict as is.
 * The `verdict` field (single metric) does NOT change — existing outputs stay the same; `verdictWithLosses` and
 * `loss` are additions. The rule applies only to "survivor" metrics (time, number in system, wait to
 * appointment); throughput, losses and profit already account for those who left.
 */

/** Assumption: a material difference in loss share is 1 p.p. of arrivals (less is business noise, not a decision). */
export const LOSS_MATERIAL_PP = 0.01;

/** metrics that customers leaving makes "better" (time — over those who waited; number in system — fewer people wait) */
export const SURVIVOR_METRICS: ReadonlySet<string> = new Set(['leadMean', 'leadP95', 'wip', 'appointment']);
/** + time by exit tag (`tag:<tag>:time`) — also a survivor metric */
export const isSurvivorMetric = (m: string): boolean => SURVIVOR_METRICS.has(m) || (m.startsWith('tag:') && m.endsWith(':time'));

export type LossVerdict = 'better' | 'worse' | 'indistinguishable' | 'not-run';

export interface LossDelta {
  /** the variant's loss share (mean over replications: rejected + DLQ + abandoned, of arrivals) */
  share: number;
  /** difference from the base (variant − base) and its 95 % CI — paired differences over replications (the same as `--metric lossShare`) */
  diff: number;
  ciLo: number;
  ciHi: number;
  /** the engine's verdict on losses (better = loses less) */
  verdict: LossVerdict;
  /** |diff| ≥ LOSS_MATERIAL_PP and the verdict is distinguishable */
  material: boolean;
}

export type VerdictWithLosses = 'better' | 'worse' | 'indistinguishable' | 'immaterial' | 'not-run' | 'trade-off';

/** Comparison verdict accounting for those who left (the rule is in the file header). */
export function verdictWithLosses(metric: string, verdict: string, loss: LossDelta | null): VerdictWithLosses {
  const v = verdict as VerdictWithLosses;
  if (!isSurvivorMetric(metric) || loss === null || !loss.material) return v;
  if (verdict === 'not-run') return v;
  if (loss.verdict === 'worse') return verdict === 'better' ? 'trade-off' : 'worse';
  if (loss.verdict === 'better') return verdict === 'worse' ? 'trade-off' : 'better';
  return v;
}

const WORD: Record<string, string> = {
  better: 'лучше', worse: 'хуже', indistinguishable: 'различить нельзя', immaterial: 'разница несущественна', 'not-run': 'не посчитано', 'trade-off': 'размен',
};
const word = (v: string): string => WORD[v] ?? v;
const pp = (x: number): string => `${(x * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).replace('-', '−')} п.п.`;

/** Comparison warning when the metric verdict and the loss-aware verdict disagree; null — they agree. */
export function lossWarning(file: string, metricLabel: string, verdict: string, withLosses: VerdictWithLosses, loss: LossDelta | null): string | null {
  if (loss === null || withLosses === verdict) return null;
  const ci = `доля потерь ${pp(loss.diff)} к базе, 95 % ДИ ${pp(loss.ciLo)}…${pp(loss.ciHi)}`;
  if (withLosses === 'trade-off' && loss.verdict === 'worse') {
    return `${file}: «${metricLabel}» лучше, но уходит больше (${ci}) — улучшение куплено уходом клиентов: время считается по дождавшимся; с учётом ушедших — размен (trade-off), сравните по прибыли (--metric profit) или потерям (--metric lossShare)`;
  }
  if (withLosses === 'trade-off') {
    return `${file}: «${metricLabel}» хуже, но теряем меньше (${ci}) — дольше, потому что дожидаются те, кто раньше уходил: с учётом ушедших — размен (trade-off), а не «хуже»; сравните по прибыли (--metric profit) или потерям (--metric lossShare)`;
  }
  return `${file}: по «${metricLabel}» — ${word(verdict)}, но ${loss.verdict === 'worse' ? 'уходит больше' : 'теряем меньше'} (${ci}) — с учётом ушедших: ${word(withLosses)} (${withLosses})`;
}
