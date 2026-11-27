/**
 * Б-303: посчитанное по кнопке в панели «Отчёт» («На чём держится вывод / Что измерить дальше», отделы, мотивация)
 * переживает перезагрузку — тот же ключ, что у вкладки «Отделы» (`logic/calc-persist.ts`), плюс поле повторов:
 * торнадо и разброс входа идут на нём (как `ops report`), отделы — на фактических повторах прогона.
 */
import type { SandboxNet } from './logic/sandbox.js';
import type { Robustness } from './logic/robustness.js';
import { calcModelHash, calcRunKey, type CalcCur, type CalcKey } from './logic/calc-persist.js';
import { createCalcStore, ensureSaved, resolveCalc, type CalcStoreState, type CalcViewState } from './calc-store.js';
import { isOrgDm, type OrgDm } from './org-store.js';

export interface ReportExtras {
  /** полный вывод устойчивости (его же показывает вкладка «Чувствительность» на том же входе — Б-301) */
  robust: Robustness | null;
  robustness: { holds: string[]; measure: string[] } | null;
  /** торнадо отказано — почему (как `E_LEVERS` у CLI) */
  robustnessRefusal: string | null;
  dm: OrgDm;
}

export const REPORT_SLOT = 'calc.report.v1';

const strs = (x: unknown): boolean => Array.isArray(x) && x.every((v) => typeof v === 'string');
export function isReportExtras(d: unknown): d is ReportExtras {
  const o = d as Partial<ReportExtras> | null;
  if (o === null || typeof o !== 'object') return false;
  const r = o.robustness;
  return (r === null || (typeof r === 'object' && strs(r.holds) && strs(r.measure)))
    && (o.robust === null || (typeof o.robust === 'object' && typeof o.robust.headline === 'string' && Array.isArray(o.robust.measureFirst)))
    && (o.robustnessRefusal === null || typeof o.robustnessRefusal === 'string')
    && isOrgDm(o.dm);
}

export const useReportStore = createCalcStore<ReportExtras>(REPORT_SLOT, isReportExtras);
export const ensureReportSaved = (): void => ensureSaved(useReportStore, REPORT_SLOT, isReportExtras);

export interface ReportRun { seed: number; warmup: number; horizon: number; replications: number }

export function reportCur(net: SandboxNet, run: ReportRun, result: { replications: number } | null): CalcCur {
  return { model: calcModelHash(net), run: calcRunKey(run), reps: result?.replications ?? null };
}
export function reportKey(net: SandboxNet, run: ReportRun, reps: number): CalcKey {
  return { model: calcModelHash(net), run: calcRunKey(run), reps };
}

export function reportCalcFor(s: Pick<CalcStoreState<ReportExtras>, 'live' | 'saved'>, net: SandboxNet, run: ReportRun, result: { replications: number } | null): { state: CalcViewState; data: ReportExtras | null } {
  const r = resolveCalc(s, net, reportCur(net, run, result));
  return { state: r.state, data: r.data };
}
