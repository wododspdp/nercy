/**
 * Б-282: посчитанное «Отделы и мотивация» — общее для вкладки «Отделы», панели «Отчёт» и бейджей L041/L042 на холсте.
 * Расчёт — по кнопке (прогон с журналом визитов — секунды на DESK_LIKE); результат привязан к модели и прогону, для
 * которых посчитан: правка модели (в том числе отделов и дохода) или другой прогон — «устарело», бейджи гаснут.
 * Б-303: переживает перезагрузку — localStorage с ключом «хэш модели + сид · прогрев · окно + повторы»
 * (`logic/calc-persist.ts`); после перезагрузки, до прогона, — «сохранено».
 * Б-378: хэш модели «Отделов» — без цен, которых расчёт не читает (правка цены на экране денег не сбрасывает
 * посчитанное); цены часа ожидания, валюта и единиц в неделе — входят (`ORG_COST_KEYS`).
 */
import type { SandboxNet } from './logic/sandbox.js';
import type { DepartmentsResult } from './logic/departments.js';
import type { MotivationResult } from './logic/motivation.js';
import { calcModelHash, calcRunKey, type CalcCur, type CalcKey } from './logic/calc-persist.js';
import { createCalcStore, ensureSaved, resolveCalc, type CalcViewState } from './calc-store.js';

/** null — в модели нет отделов (считать нечего) */
export type OrgDm = { dep: DepartmentsResult; mot: MotivationResult | null } | null;

export const ORG_SLOT = 'calc.org.v1';

/** Проверка восстановленного: форма результата (битое / чужое — отброшено). */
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

/** Ключ прогона «Отделов» — только сид/прогрев/окно. Лишнее поле (replications из конфига «Отчёта»)
 *  не должно попасть в ключ, иначе посчитанное в «Отчёте» никогда не совпадёт с «Отделами» (ревью W3). */
function orgRunKey(run: OrgRun): string {
  return calcRunKey({ seed: run.seed, warmup: run.warmup, horizon: run.horizon });
}

/** Ключ текущих модели и прогона: повторы — фактические прогона (null — прогона нет). */
export function orgCur(net: SandboxNet, run: OrgRun, result: { replications: number } | null): CalcCur {
  return { model: calcModelHash(net, 'org'), run: orgRunKey(run), reps: result?.replications ?? null };
}
export function orgKey(net: SandboxNet, run: OrgRun, reps: number): CalcKey {
  return { model: calcModelHash(net, 'org'), run: orgRunKey(run), reps };
}

/** Состояние посчитанного для текущих модели и прогона. */
export type OrgCalcState = CalcViewState;

/** Что показать: состояние, сеть рендера и результат (null — нечего). */
export function orgCalcFor(s: Parameters<typeof resolveCalc<OrgDm>>[0], net: SandboxNet, run: OrgRun, result: { replications: number } | null): { state: OrgCalcState; net: SandboxNet | null; dm: OrgDm } {
  const r = resolveCalc(s, net, orgCur(net, run, result));
  return { state: r.state, net: r.net, dm: r.data };
}
