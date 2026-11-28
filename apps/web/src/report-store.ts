/**
 * What the report panel computes on a button ("what the conclusion rests on / what to measure next", departments, motivation)
 * survives a reload — the same key as the departments tab (`logic/calc-persist.ts`), plus the replications field:
 * the tornado and the input spread run on it (like `ops report`), departments — on the run's actual replications.
 */
import type { SandboxNet } from './logic/sandbox.js';
import type { Robustness } from './logic/robustness.js';
import { calcModelHash, calcRunKey, type CalcCur, type CalcKey } from './logic/calc-persist.js';
import { createCalcStore, ensureSaved, resolveCalc, type CalcStoreState, type CalcViewState } from './calc-store.js';
import { isOrgDm, type OrgDm } from './org-store.js';

export interface ReportExtras {
  /** the full robustness conclusion (the sensitivity tab shows the same one on the same input) */
  robust: Robustness | null;
  robustness: { holds: string[]; measure: string[] } | null;
  /** the tornado refused — why (like `E_LEVERS` in the CLI) */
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
