/**
 * THE DECISION OF THE "apply warm-up" BUTTON — as a pure function.
 *
 * Why it is moved out of the component. Four mutations were applied directly to
 * the panel markup — "the button does not preserve the observation window" (i.e. the cost
 * label becomes a lie), "the button is active when the warm-up is already set", "the button
 * is drawn for a NaN recommendation", "the label names a different window" — and ALL FOUR
 * survived the full suite of 3218 tests: `RunLengthPanel.tsx` was not executed
 * by any lock. A decision living in JSX cannot be checked.
 *
 * Only the arithmetic and the offering rules are here; drawing stays in the panel.
 */
import type { WarmupDiagnosis } from './run-length.js';

export interface WarmupApplyPlan {
  /** whether to offer applying at all */
  offered: boolean;
  /** why we do not offer (empty when we do) */
  refusal?: string;
  /** the recommendation is already set in the run */
  already: boolean;
  /** what to apply */
  warmup: number;
  horizon: number;
  /** the observation window that must survive */
  observedWindow: number;
}

/**
 * @param diag diagnostics result (null — it was not run)
 * @param current the window currently set in the run
 */
export function planWarmupApply(
  diag: WarmupDiagnosis | null,
  current: { warmup: number; horizon: number },
): WarmupApplyPlan {
  const observedWindow = Math.max(1, current.horizon - current.warmup);
  const none = (refusal?: string): WarmupApplyPlan => ({
    offered: false,
    ...(refusal !== undefined ? { refusal } : {}),
    already: false,
    warmup: current.warmup,
    horizon: current.horizon,
    observedWindow,
  });

  if (diag === null) return none();

  /**
   * Do not offer a PLACEHOLDER. With the "did not reach steady state" verdict
   * `recommendedWarmup` is the PILOT HORIZON (`run-length.ts`: a signal value meaning
   * "the ramp-up is longer than anything I saw"), not a measurement. A guard that only
   * checks `Number.isFinite` lets it through: a measurement at λ=1.02 gave
   * a recommendation of 24 000 — a warm-up ×24 the default and a run four times longer on the
   * advice of a diagnostic that had just said it had no answer.
   */
  if (diag.verdict === 'not-reached') {
    return none('диагностика не нашла выхода на режим — применять нечего:'
      + ' показанное число это длина пилота, а не измеренный разгон.'
      + ' Удлини пилот или снизь загрузку.');
  }
  if (diag.verdict === 'too-short') {
    return none('данных не хватило даже на диагноз — сначала удлини пилот.');
  }
  if (diag.refusal !== undefined) return none(diag.refusal);
  if (!Number.isFinite(diag.recommendedWarmup)) {
    return none('рекомендация не посчиталась — применять нечего.');
  }

  const warmup = Math.max(0, Math.round(diag.recommendedWarmup));
  return {
    offered: true,
    already: warmup === current.warmup,
    warmup,
    // the observation window is preserved: the warm-up must not silently eat precision
    horizon: warmup + observedWindow,
    observedWindow,
  };
}

/** Cost label — exactly what will happen on click. */
export function warmupApplyLabel(plan: WarmupApplyPlan, current: { horizon: number }): string {
  if (!plan.offered) return plan.refusal ?? '';
  if (plan.already) return 'уже стоит в прогоне';
  return `окно наблюдения ${plan.observedWindow} сохранится: `
    + `горизонт ${current.horizon} → ${plan.horizon}`;
}
