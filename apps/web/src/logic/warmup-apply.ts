/**
 * Ф51-Б2 (ревью): РЕШЕНИЕ КНОПКИ «применить прогрев» — чистой функцией.
 *
 * 🔴 Зачем вынесено из компонента. Ревьюер прогнал четыре мутации прямо по
 * разметке панели — «кнопка не сохраняет окно наблюдения» (то есть подпись с
 * ценой становится ложью), «кнопка активна, когда прогрев уже стоит», «кнопка
 * рисуется при NaN-рекомендации», «подпись называет чужое окно» — и ВСЕ ЧЕТЫРЕ
 * пережили полный набор из 3218 тестов: `RunLengthPanel.tsx` не исполнялся
 * ни одним замком. Решение, живущее в JSX, проверить нечем.
 *
 * Здесь только арифметика и правила предложения; рисование остаётся в панели.
 */
import type { WarmupDiagnosis } from './run-length.js';

export interface WarmupApplyPlan {
  /** предлагать ли применение вообще */
  offered: boolean;
  /** почему не предлагаем (пусто, когда предлагаем) */
  refusal?: string;
  /** рекомендация уже стоит в прогоне */
  already: boolean;
  /** что применить */
  warmup: number;
  horizon: number;
  /** окно наблюдения, которое обязано уцелеть */
  observedWindow: number;
}

/**
 * @param diag результат диагностики (null — её не запускали)
 * @param current окно, стоящее в прогоне сейчас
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
   * 🔴 РЕВЬЮ: КНОПКА ПРЕДЛАГАЛА ЗАГЛУШКУ. При вердикте «на режим не вышла»
   * `recommendedWarmup` — это ГОРИЗОНТ ПИЛОТА (`run-length.ts`: сигнальное
   * «разгон длиннее всего, что я видел»), а не измерение. Гард смотрел только
   * на `Number.isFinite`, поэтому число проходило: замер на λ=1.02 давал
   * рекомендацию 24 000 — прогрев ×24 к дефолту и прогон вчетверо длиннее по
   * совету диагностики, которая только что сказала, что ответа у неё нет.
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
    // окно наблюдения сохраняется: прогрев не должен молча съедать точность
    horizon: warmup + observedWindow,
    observedWindow,
  };
}

/** Подпись цены — ровно то, что произойдёт по нажатию. */
export function warmupApplyLabel(plan: WarmupApplyPlan, current: { horizon: number }): string {
  if (!plan.offered) return plan.refusal ?? '';
  if (plan.already) return 'уже стоит в прогоне';
  return `окно наблюдения ${plan.observedWindow} сохранится: `
    + `горизонт ${current.horizon} → ${plan.horizon}`;
}
