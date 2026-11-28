/**
 * Report sections that used to exist only in `ops report` — as a shared module for the CLI and
 * the Report panel (one logic, not a copy): "What the conclusion rests on" / "What to measure next" (tornado over ranges +
 * input spread), "Departments and handoffs between them", "Role motivation", "Where the numbers come from (marks)".
 *
 * Moved from `cli/ops-more.ts` unchanged (`ops report` output is bit-identical; `ops-more` re-exports).
 * The module has no node dependencies — the browser uses it too.
 */
import type { SandboxNet } from './sandbox.js';
import { runTornado, sensMetric, type SensMetricId, type SensRunCfg, type TornadoReport } from './sensitivity.js';
import { tornadoCfg } from './sensitivity-view.js';
import { INPUT_SAMPLES, inputSpread, modelRobustness, type Robustness } from './robustness.js';
import { markablePaths } from './assumptions.js';
import { CONFIDENCE_LABEL } from './param-marks.js';
import { meaningOf } from '../contract/migrate.js';
import { trailLine } from './mark-trail.js';
import { aliasOf, anonymizer, mdEsc, type OnePagerInput, type OnePagerSection } from './onepager.js';
import { hasDepartments, departmentsRun, departmentsLines, type DepartmentsResult } from './departments.js';
import { motivationFromDepartments, motivationLines, presenceGapPlans, presenceGapRow, presenceGapLines, PRESENCE_GAP_METHOD, type MotivationResult, type PresenceGapResult } from './motivation.js';
import { presenceMean, withParam } from './param-marks.js';

/** the mark of every model number — same meaning as in the package (`meaningOf`), with the trail of chain steps */
export type ReportLabel = ReturnType<typeof meaningOf>;

/** All marks of the model — mark paths and all numbers the model reads; alphabetical (bit-identical output). */
export function reportLabels(net: SandboxNet): Record<string, ReportLabel> {
  const paths = [...new Set([...Object.keys(net.params ?? {}), ...markablePaths(net)])].sort();
  return Object.fromEntries(paths.map((p) => [p, meaningOf(net, p)]));
}

const SOURCE_WORD: Record<string, string> = { measurement: 'замер', log: 'журнал', interview: 'интервью', document: 'документ', expert: 'эксперт', assumed: 'условно', unset: 'не задано', vendor_promise: 'обещание вендора', reconstructed: 'восстановлено' };
const STATUS_WORD: Record<string, string> = { confirmed: 'подтверждено', gap: 'пробел', assumed: 'условно', conflict: 'противоречие' };

/** Report section "Where the numbers come from": a line per number + trail lines. */
export function labelsSection(labels: Record<string, ReportLabel>): OnePagerSection {
  const lines: string[] = [];
  for (const [p, l] of Object.entries(labels)) {
    const v = l.value === null ? '—' : l.value.kind === 'point' ? String(l.value.value) : `${l.value.likely} (вилка ${l.value.min ?? '…'}–${l.value.max ?? '…'})`;
    lines.push(`${p} = ${v}: ${SOURCE_WORD[l.source] ?? l.source}, ${STATUS_WORD[l.status] ?? l.status}, ${CONFIDENCE_LABEL[l.confidence]}${l.sources !== undefined ? ` · источники: ${l.sources.map((x) => x.kind + (x.note !== undefined ? ` (${x.note})` : '')).join('; ')}` : ''}`);
    for (const e of l.trail ?? []) lines.push(`  ↳ ${trailLine(e)}`);
  }
  return { title: 'Откуда числа (метки)', lines };
}

/**
 * Marks for the report: in the anonymized one — the same name replacements as in other sections (source notes may contain
 * people's names), and the path of a person's number (`person.<id>.…`, the id is often the name) uses the alias.
 */
export function reportLabelsFor(net: SandboxNet, input: Pick<OnePagerInput, 'anonymize' | 'people' | 'steps'>): Record<string, ReportLabel> {
  const A = input.anonymize ? anonymizer(input.people, input.steps) : (t: string): string => t;
  const labels0 = JSON.parse(JSON.stringify(reportLabels(net), (_k, v: unknown) => (typeof v === 'string' ? A(v) : v))) as Record<string, ReportLabel>;
  const keyOf = (k: string): string => {
    const m = /^person\.(.+)\.(\w+)$/.exec(k);
    const alias = m !== null && input.anonymize ? aliasOf(input.people, m[1]!) : null;
    return alias === null ? k : `person.${alias}.${m![2]}`;
  };
  return Object.fromEntries(Object.entries(labels0).map(([k, v]) => [keyOf(k), v]));
}

/** Metric and shift of the "holds" tornado for the Report / `ops report` / `ops explain` (the same as the tab default). */
export const ROBUST_METRIC: SensMetricId = 'leadMean';
export const ROBUST_SHIFT_PCT = 10;

/**
 * ONE tornado input for "holds / what to measure" — for the Report and the Sensitivity tab: a tornado over
 * mark ranges with priority for weak marks under the lever limit (`markPriority`). The tab used to go without priority —
 * with more levers than the limit, different numbers got into the tornado and "what to measure" differed between the two places.
 */
export function robustTornadoCfg(run: { seed: number; R: number; warmup: number; horizon: number }, metric: SensMetricId = ROBUST_METRIC, shiftPct = ROBUST_SHIFT_PCT): SensRunCfg {
  return { ...tornadoCfg(run, metric, shiftPct), markPriority: true };
}

/** Tornado over ranges with priority for weak marks + input spread → the model's "holds / measure". */
export function modelRobustnessOf(net: SandboxNet, w: { seed: number; warmup: number; horizon: number }, R: number): { rep: TornadoReport; robustness: Robustness | null } {
  const rep = runTornado(net, robustTornadoCfg({ ...w, R }));
  if (rep.refusal !== undefined) return { rep, robustness: null };
  const inp = inputSpread(net, { ...w, R: rep.R, metric: rep.metric });
  return { rep, robustness: modelRobustness(net, rep, inp.spread, inp.notUsed) };
}

/**
 * "Holds / what to measure" from an ALREADY computed tornado (Sensitivity tab: its own metric and shift) —
 * the same `modelRobustness`, without a second computation: there is no input spread here (all ranges at once, `inputSpread`) — it is in
 * the Report. Tornado refused — null.
 */
export function tornadoRobustness(net: SandboxNet, rep: TornadoReport): Robustness | null {
  return rep.refusal !== undefined ? null : modelRobustness(net, rep, null);
}

/** The "holds" input in words — one formula for the tab and the Report, so that a difference of inputs is visible. */
export function robustBasis(x: { metric: SensMetricId; shiftPct: number; R: number; inputSamples: number | null }): string {
  const t = `торнадо по вилкам меток («${sensMetric(x.metric).label}», без вилки — сдвиг ±${x.shiftPct} %, R=${x.R}, слабые метки первыми)`;
  return x.inputSamples === null
    ? `Вход: ${t}; без разброса «все вилки сразу».`
    : `Вход: ${t} + все вилки сразу (${x.inputSamples} наборов).`;
}

/**
 * What to show in the Sensitivity tab. If the tab input matches the Report input (same model and
 * run, metric, shift, R) and the Report is already computed — its conclusion (the same tornado + input spread): the wording in the two
 * places matches verbatim. Otherwise — its own from the tab's tornado, with the input caption and how it differs from the Report.
 */
export function sensRobustness(
  own: Robustness | null,
  tab: { metric: SensMetricId; shiftPct: number; R: number },
  report: { robust: Robustness | null; R: number } | null,
): { robust: Robustness | null; basis: string; same: boolean } {
  const same = report !== null && report.robust !== null && tab.metric === ROBUST_METRIC && tab.shiftPct === ROBUST_SHIFT_PCT && tab.R === report.R;
  if (same) {
    const r = report.robust!;
    return { robust: r, same: true, basis: `${robustBasis({ ...tab, inputSamples: r.input?.samples ?? null })} Тот же вход, что в «Отчёте», — вывод оттуда дословно.` };
  }
  const reportBasis = robustBasis({ metric: ROBUST_METRIC, shiftPct: ROBUST_SHIFT_PCT, R: report?.R ?? tab.R, inputSamples: INPUT_SAMPLES });
  return {
    robust: own, same: false,
    basis: `${robustBasis({ ...tab, inputSamples: null })} В «Отчёте» — другой: ${reportBasis.replace(/^Вход: /, '')} Формулировки «что измерить» совпадают, когда входы одинаковы (метрика «${sensMetric(ROBUST_METRIC).label}», сдвиг ${ROBUST_SHIFT_PCT} %, R — как поле повторов) и «Отчёт» посчитан.`,
  };
}

/** A person's name in the report: anonymized — «Сотрудник N» ("Employee N"), otherwise the label (as in the whole report). */
export function reportWho(net: SandboxNet, input: Pick<OnePagerInput, 'anonymize' | 'people'>): (id: string) => string {
  return (id) => (input.anonymize ? aliasOf(input.people, id) ?? id : (net.resources ?? []).find((r) => r.id === id)?.label ?? id);
}

/** Departments (a run with a visit log — same seed, replications, window) and motivation on top of them; no departments — null. */
export function departmentsAndMotivation(net: SandboxNet, run: { seed: number; replications: number; warmup: number; horizon: number }): { dep: DepartmentsResult; mot: MotivationResult | null } | null {
  if (!hasDepartments(net)) return null;
  const dep = departmentsRun(net, run);
  return { dep, mot: motivationFromDepartments(net, dep) };
}

/** A note on shared-pool people load — the split of jobs between people has not been checked against reality. */
export const POOL_PICK_NOTE = 'Загрузка людей общего пула: распределение заявок между людьми — как в модели (первый свободный); с реальностью не сверено';

/** Sections "Departments and handoffs between them" and "Role motivation" (the latter only when there is something to say). */
export function departmentSections(net: SandboxNet, dep: DepartmentsResult, mot: MotivationResult | null, who: (id: string) => string, A: (t: string) => string = (t) => t): { dep: OnePagerSection; mot: OnePagerSection | null } {
  const lines = departmentsLines(net, dep, who);
  // who in the pool takes a job is a model rule, not a measurement.
  // The note goes before the method line; fewer than two people in the pool — nothing to split, no line
  if (dep.people.length >= 2) lines.splice(lines.length - 1, 0, POOL_PICK_NOTE);
  return {
    dep: { title: 'Отделы и передачи между ними', lines: lines.map(A) },
    mot: mot === null ? null : { title: 'Мотивация ролей', lines: motivationLines(mot, dep, who).map(A) },
  };
}

/** Markdown of a section; `nested` — lines starting with two spaces become nested items. */
export function sectionMarkdown(sec: OnePagerSection, nested: boolean): string[] {
  return [`## ${sec.title}`, '', ...sec.lines.map((l) => (nested && l.startsWith('  ') ? `  - ${mdEsc(l.trim())}` : `- ${mdEsc(l)}`)), ''];
}

/** A motivation line is a hypothesis (no income data, inferred from symptoms), not a computed conclusion. */
export const isHypothesisLine = (l: string): boolean => l.startsWith('ГИПОТЕЗА');

/**
 * The price of a role presence shortfall (`requires.presence` vs actual) — from a second run per role with a shortfall
 * (same seed, replications, window; presence of the role's people raised, `withParam(person.<id>.presence)`). Only with the flag
 * `ops report --presence-gap`: the main run and all earlier numbers are untouched.
 */
export function presenceGapRun(net: SandboxNet, dep: DepartmentsResult, run: { seed: number; replications: number; warmup: number; horizon: number }): PresenceGapResult {
  const scheduledOf = (id: string): number | undefined => presenceMean((net.resources ?? []).find((r) => r.id === id)?.staffing);
  const plans = presenceGapPlans(net, dep, scheduledOf);
  const roles = plans.filter((p) => p.gap).map((p) => {
    if (p.reason !== null) return presenceGapRow(net, dep, p, null);
    // a refused second run for ONE role is a reason on that role, not a failure of the whole report
    let after: DepartmentsResult;
    try {
      after = departmentsRun(p.moves.reduce((n, m) => withParam(n, m.path, m.value), net), run);
    } catch (e) {
      return presenceGapRow(net, dep, { ...p, reason: `второй прогон не удался: ${e instanceof Error ? e.message : String(e)}` }, null);
    }
    return presenceGapRow(net, dep, p, after);
  });
  const noGap = plans.filter((p) => !p.gap).map((p) => ({ role: p.role, title: p.title, presence: p.presence, required: p.required, reason: p.reason }));
  return { roles, noGap, currency: net.costs?.currency ?? null, unitShort: dep.unitShort, method: [...PRESENCE_GAP_METHOD] };
}

/** Section "Price of the role presence shortfall". */
export function presenceGapSection(r: PresenceGapResult, who: (id: string) => string, A: (t: string) => string = (t) => t): OnePagerSection {
  return { title: 'Цена недобора присутствия ролей (второй прогон)', lines: presenceGapLines(r, who).map(A) };
}
