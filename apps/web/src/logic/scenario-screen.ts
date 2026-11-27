/**
  * DECISIONS OF THE "Scenario comparison" SCREEN, moved out of JSX.
 *
  * The measurement that started this: `throw new Error(...)` was inserted into
  * the bodies of six panels and the whole suite was run — exactly one failed. `ScenarioCompare`
  * SURVIVED the mutant: the component was not executed by any test, so everything
  * decided inside its markup was checked by nothing.
 *
  * So the decisions live here, not in the component:
 *
  * 1. **The panel's own window is stated with the numbers of BOTH windows.** The panel computes on ITS OWN window
  *    (wider than the default: distinguishing two scenarios is harder than measuring one).
  *    The Builder window used to be a constant, so match/mismatch was a
  *    meaningless question. Now the window is changed by a setter, and "Own window: 2000 /
  *    22000" alone does not tell a person WHAT it differs from.
  * 2. **The report label comes from the REPORT, not from the live store.** The panel kept
  *    the report in local state but printed the live seed (from the store).
  *    `setSeed` does not touch the panel's local state — so after a seed change
  *    the live label sat above numbers computed on another seed, with nothing to tell
  *    them apart.
  * 3. **The report belongs to a SET of snapshots.** The "clear" button removed the snapshots and
  *    the single-metric report but left the "ALL metrics" report on screen —
  *    the table compared scenarios that were no longer on screen.
 */
import { isStaleWindow, staleWindowNote, type RunWindow } from './window-freshness.js';
import type {
  MetricPairVerdict, MultiMetricReport, ScenarioReport, ScenarioRunCfg, CompareMetricId,
} from './scenarios.js';
import type { EconomicsSpec } from './economics.js';
import type { SandboxNet } from './sandbox.js';
import { DEFAULT_ECONOMICS, trainingPricesNote } from './economics.js';
import { payroll } from './payroll.js';

/**
  * OWN COMPARISON WINDOW — wider than the Builder's default window.
 *
  * Having its own window is deliberate: on a short window the difference of two scenarios drowns in run
  * noise and the panel honestly answers "cannot distinguish". But since it is its own, it
  * must be WRITTEN on screen, not live in the source.
 */
export const SCENARIO_RUN: RunWindow = { warmup: 2_000, horizon: 22_000 };

/**
  * The own-window line: the numbers of the OWN window and of the Builder window side by side.
 *
  * `isStaleWindow` is the same function neighbouring panels compare windows with:
  * a second "are the windows equal" predicate next to the first would diverge from it one day.
 */
export function ownWindowLine(own: RunWindow, current: RunWindow): string {
  const head = `Окно этой панели СВОЁ: прогрев ${own.warmup}, горизонт ${own.horizon}.`;
  if (!isStaleWindow(own, current)) {
      // the comparison computes in the run window — "OWN" with matching windows would be misleading
    return `Окно — как у прогона схемы: прогрев ${current.warmup}, горизонт ${current.horizon}; «как есть» здесь — то же число, что в «Сводке».`;
  }
  return `${head} В Конструкторе сейчас прогрев ${current.warmup}, горизонт ${current.horizon} —`
    + ' окна РАЗНЫЕ, и числа этой панели с числами остальных панелей несравнимы.';
}

/**
  * The window the report was ACTUALLY computed on versus the panel's window.
 *
  * The text comes from `staleWindowNote` — the same one used by the sensitivity and
  * experiment panels: the same mismatch must read the same way.
 */
export function reportWindowNote(reportWindow: RunWindow | null, own: RunWindow): string | null {
  return staleWindowNote(reportWindow, own);
}

/** The seed the report was computed on versus the live run seed. */
export function seedDriftNote(reportSeed: number | null, currentSeed: number): string | null {
  if (reportSeed === null || reportSeed === currentSeed) return null;
  return `Отчёт посчитан на сиде ${reportSeed}, а в прогоне сейчас сид ${currentSeed}. `
    + 'Сравнение опирается на общие случайные числа — на другом сиде это другие числа, пересчитай.';
}

/** The snapshot set the report was computed on versus the set on screen. */
export function setDriftNote(reportIds: readonly string[], slotIds: readonly string[]): string | null {
  const onScreen = new Set(slotIds);
  const inReport = new Set(reportIds);
  const gone = reportIds.filter((id) => !onScreen.has(id));
  const fresh = slotIds.filter((id) => !inReport.has(id));
  if (gone.length === 0 && fresh.length === 0) return null;
  return `Отчёт посчитан по ДРУГОМУ набору снимков: сравнивалось ${reportIds.length}, на экране ${slotIds.length}`
    + (gone.length > 0 ? `, ${gone.length} из сравнённых удалено` : '')
    + (fresh.length > 0 ? `, ${fresh.length} снято после счёта` : '')
    + '. Пересчитай.';
}

/**
  * The report is ORPHANED: it was computed on snapshots that are no longer on screen.
 *
  * A warning is not enough here: the numbers belong to scenarios the person has already
  * deleted, and there is nothing to read them against. So the table is not drawn at all — only
  * the reason in words remains.
 */
export function reportIsOrphan(reportIds: readonly string[], slotIds: readonly string[]): boolean {
  return setDriftNote(reportIds, slotIds) !== null;
}

/** Ids of the scenarios that actually entered the single-metric report. */
export function reportScenarioIds(report: ScenarioReport): string[] {
  return report.run.scenarios.map((s) => s.id);
}

/** Ids of the scenarios that actually entered the all-metrics report. */
export function multiScenarioIds(multi: MultiMetricReport): string[] {
  return multi.run.byMetric.leadMean.scenarios.map((s) => s.id);
}

/**
  * All "label versus numbers" mismatches in one list — so the screen cannot
  * show one and keep silent about another.
 */
export function driftNotes(
  snapshot: { window: RunWindow; seed: number; ids: readonly string[] },
  live: { own: RunWindow; seed: number; slotIds: readonly string[] },
): string[] {
  return [
    reportWindowNote(snapshot.window, live.own),
    seedDriftNote(snapshot.seed, live.seed),
    setDriftNote(snapshot.ids, live.slotIds),
  ].filter((x): x is string => x !== null);
}

/* ── verdict labels: a word, not just a colour ── */

export const VERDICT_LABEL: Record<string, string> = {
  better: 'лучше базы',
  worse: 'хуже базы',
  indistinguishable: 'различить нельзя',
  baseline: 'база',
};

/** in words; no "7% better" without a scale */
export const METRIC_VERDICT_LABEL: Record<string, string> = {
  better: 'лучше значимо',
  worse: 'хуже значимо',
  indistinguishable: 'различить нельзя',
  'not-run': 'не прогнан',
};

export const verdictClass = (v: string): string =>
  (v === 'better' ? 't-good' : v === 'worse' ? 't-crit' : v === 'indistinguishable' ? 't-warn' : 'muted');

/** "no data" is a label, not zero and not an empty cell */
export const fmt = (x: number, d = 4): string => (Number.isFinite(x) ? x.toFixed(d) : 'не измерено');

/**
  * Tail of the "cannot distinguish" verdict in the single-metric table.
 *
  * `replicationsNeeded` can be `Infinity` (the difference is exactly zero on every
  * replication), and the panel used to print it verbatim: "R≈Infinity needed". It reads as
  * "a lot is needed" although it means the opposite — adding replications
  * is pointless, there is nothing to distinguish.
 */
export function neededLabel(replicationsNeeded: number | null): string {
  if (replicationsNeeded === null) return '';
  if (!Number.isFinite(replicationsNeeded)) return ' · разницы нет: различать нечего ни при каком R';
  return ` · нужно R≈${replicationsNeeded}`;
}

/**
  * Replication budget in words. Three DIFFERENT cases that must not be confused: distinguished
  * (enough), difference exactly zero (no R cures it), spread not measured.
 */
export const fmtBudget = (v: MetricPairVerdict): string => {
  if (v.verdict !== 'indistinguishable') return `хватило ≈${v.replicationsForEffect}`;
  if (v.replicationsForEffect === Infinity) return 'разницы нет';
  if (!Number.isFinite(v.replicationsForEffect)) return 'не измерено';
  return `нужно ≈${v.replicationsForEffect}`;
};

/**
  * Conditions of a comparison run — seed and R from the Builder, own window, PRICES from the Builder. Without prices the money
  * metric would silently use the tutorial ones while the screen below talked about prices that were never there.
 */
export function compareRunCfg(
  live: { seed: number; replications: number; economics: EconomicsSpec },
  metric: CompareMetricId,
): ScenarioRunCfg {
  return { seed: live.seed, R: Math.max(2, live.replications), ...SCENARIO_RUN, metric, economics: live.economics };
}

/**
  * Money in a variant comparison — what is CONDITIONAL about it, before the numbers. Prices come from the report (what it was computed with);
  * rates are per variant: a variant with no rate set pays people the tutorial server price, and the "variant −
  * baseline" money difference is then partly made up. Empty — the money metric is not selected or everything is set.
 */
export function moneyNotes(
  report: ScenarioReport | null,
  nets: ReadonlyArray<{ id: string; label: string; net: SandboxNet }>,
  current?: RunWindow,
): string[] {
  if (report === null || report.run.metric !== 'profit') return [];
  const spec = report.run.economics ?? DEFAULT_ECONOMICS;
  const out: string[] = [];
  const prices = trainingPricesNote(spec);
  if (prices !== null) out.push(prices);
  const window = report.run.horizon - report.run.warmup;
  const ran = new Set(report.run.scenarios.filter((s) => s.issues.length === 0).map((s) => s.id));
  const noRate = nets
    .filter((n) => ran.has(n.id))
    .map((n) => ({ label: n.label, pay: payroll(n.net, window, spec.costPerServer, report.run.warmup) }))
    .filter((x) => x.pay.unknownRates > 0)
    .map((x) => `${x.label} — у ${x.pay.unknownRates} из ${x.pay.lines.length}`);
  if (noRate.length > 0) out.push(`Ставка не задана (ФОТ по цене прибора ${spec.costPerServer}): ${noRate.join('; ')}.`);
    // the comparison has its own window — the "per window" sum is several times larger than the Builder summary on the same network
  if (current !== undefined && (current.warmup !== report.run.warmup || current.horizon !== report.run.horizon)) {
    out.push(`Суммы — за окно сравнения ${window} ед. времени (прогрев ${report.run.warmup}, горизонт ${report.run.horizon}); `
      + `сводка Конструктора считает за ${current.horizon - current.warmup} — с её суммами напрямую не сравнивать.`);
  }
  return out;
}
