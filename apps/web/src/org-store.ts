/**
 * The computed "departments and motivation" result — shared by the departments tab, the report panel and the L041/L042 badges on the canvas.
 * It is computed on a button (a run with a visit journal — seconds on RENTAL_LIKE); the result is bound to the model and the run it
 * was computed for: an edit of the model (including departments and income) or another run — "stale", the badges go out.
 * It survives a reload — localStorage with the key "model hash + seed · warm-up · window + replications"
 * (`logic/calc-persist.ts`); after a reload, before a run, — "saved".
 * The model hash for departments excludes prices the computation does not read (editing a price on the money screen does not reset
 * the computed result); the waiting-hour prices, the currency and units per week are included (`ORG_COST_KEYS`).
 */
import type { SandboxNet } from './logic/sandbox.js';
import type { DepartmentsResult } from './logic/departments.js';
import type { MotivationResult } from './logic/motivation.js';
import { calcModelHash, calcRunKey, type CalcCur, type CalcKey } from './logic/calc-persist.js';
import { createCalcStore, ensureSaved, resolveCalc, type CalcViewState } from './calc-store.js';

/** null — the model has no departments (nothing to compute) */
export type OrgDm = { dep: DepartmentsResult; mot: MotivationResult | null } | null;

export const ORG_SLOT = 'calc.org.v1';

/** Checks a restored value: the shape of the result (broken / foreign — dropped). */
export function isOrgDm(d: unknown): d is OrgDm {
  if (d === null) return true;
  const o = d as { dep?: { departments?: unknown; handoffs?: unknown; people?: unknown }; mot?: unknown } | undefined;
  return typeof o === 'object' && o !== null && typeof o.dep === 'object' && o.dep !== null
    && Array.isArray(o.dep.departments) && Array.isArray(o.dep.handoffs) && Array.isArray(o.dep.people)
    && (o.mot === null || (typeof o.mot === 'object' && Array.isArray((o.mot as { roles?: unknown }).roles)));
}

export const useOrgStore = createCalcStore<OrgDm>(ORG_SLOT, isOrgDm);
export const ensureOrgSaved = (): void => ensureSaved(useOrgStore, ORG_SLOT, isOrgDm);

export interface OrgRun { seed: number; warmup: number; horizon: number }

/** The run key for departments — only seed/warm-up/window. An extra field (replications from the report config)
 *  must not get into the key, otherwise what the report computed would never match the departments tab. */
function orgRunKey(run: OrgRun): string {
  return calcRunKey({ seed: run.seed, warmup: run.warmup, horizon: run.horizon });
}

/** The key of the current model and run: replications are the run's actual ones (null — no run). */
export function orgCur(net: SandboxNet, run: OrgRun, result: { replications: number } | null): CalcCur {
  return { model: calcModelHash(net, 'org'), run: orgRunKey(run), reps: result?.replications ?? null };
}
export function orgKey(net: SandboxNet, run: OrgRun, reps: number): CalcKey {
  return { model: calcModelHash(net, 'org'), run: orgRunKey(run), reps };
}

/** The state of the computed result for the current model and run. */
export type OrgCalcState = CalcViewState;

/** What to show: the state, the render network and the result (null — nothing). */
export function orgCalcFor(s: Parameters<typeof resolveCalc<OrgDm>>[0], net: SandboxNet, run: OrgRun, result: { replications: number } | null): { state: OrgCalcState; net: SandboxNet | null; dm: OrgDm } {
  const r = resolveCalc(s, net, orgCur(net, run, result));
  return { state: r.state, net: r.net, dm: r.data };
}
