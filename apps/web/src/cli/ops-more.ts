/**
 * Agent commands on top of existing logic:
 *
 *   ops explain   <net>            — bottleneck, wait causes as shares, strongest lever (numbers of the summary and tornado)
 *   ops compare   <base> <variant>… — variant comparison (`compare-auto`, like the comparison tab)
 *   ops diff      <a> <b>          — what changed between models (`versions.semanticDiff`) and which nodes are affected
 *   ops report    <net>            — one-page report (`onepager`) — Markdown inside JSON
 *   ops readiness <net>            — readiness of numbers and the "minimum for a confident answer" rule
 *
 * All five share one envelope: `{status, code, meta, errors[], warnings[], result?}`; `status` is
 * ok / invalid (input rejected: shape, linter) / refused (input valid but cannot compute) / error (arguments, writing).
 * Exit code = `code`: 0 ok, 1 invalid|refused, 2 arguments, 3 result not written.
 * Logic is not duplicated: every command calls the same functions as the UI.
 */
import { basename } from 'node:path';
import { useSandboxStore, SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { cliRepExecutor } from '../logic/replicate-hook.js'; // same as a sync executor when there is no pool
import { canonicalJson, hashNetwork } from '@ops/core';
import { importSandbox, exportSandbox, sourceRoute, toNetworkCfg, estimateEventCount, SANDBOX_EXPORT_KIND, type SandboxNet } from '../logic/sandbox.js';
import { runHeadline } from '../logic/run-headline.js';
import { waitSums, timeShares, type HeadlineLine, type TimeShare } from '../logic/system-headline.js';
import { tornadoTop, tornadoRowText, type TornadoEntry } from '../logic/sensitivity.js';
import { compareRobustness, numWord, robustnessLines, verdictFlips, verdictWord, type Robustness } from '../logic/robustness.js';
import { autoCompare } from '../logic/compare-auto.js';
import { compareCost, compareCostLine } from '../logic/compare-cost.js';
import { directionVariants, directionVerdict, DIRECTION_LABEL, type DirectionId } from '../logic/directions.js';
import { SCENARIO_METRICS, metricInCurrency, scenarioMetric, type CompareMetricId, type ScenarioSpec } from '../logic/scenarios.js';
import { takeSnapshot, semanticDiff, diffSummary, type SemanticDiff } from '../logic/versions.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { anonymizer, netAnonymizer, onePagerMarkdown, onePagerSections, type OnePagerSection } from '../logic/onepager.js';
import { assumptionsOf, markablePaths, unreadNumber, unreadPaths, type Assumption } from '../logic/assumptions.js';
import { originOf } from '../logic/origin.js';
import { COMPARE_MIN_EFFECT_PCT, materialVerdict } from '../logic/materiality.js';
import type { MaterialVerdict } from '../logic/scenarios.js';
import { tagLabel, type ParamTag } from '../logic/param-marks.js';
import { tr } from '@ops/core';
import { paramValue } from '../logic/param-marks.js';
import { tagOf } from '../logic/origin.js';
import { unmigrate, PACKAGE_KIND, type ModelPackage } from '../contract/migrate.js';
import { lintPackage, lintHint, type LintIssue } from '../contract/lint.js';
import { opsRunScene, opsOptimizeRun, type OpsRunArgs } from './ops-run.js';
import type { LeverCard } from '../logic/lever-card.js';
import { reportLeversSection } from '../logic/report-levers.js';
import { LOSS_MATERIAL_PP, isSurvivorMetric, lossWarning, verdictWithLosses, type LossDelta, type VerdictWithLosses } from '../logic/compare-losses.js';
import { scenarioReport, parseTagMetric, netTags } from '../logic/scenarios.js'; // + exit tag
import { visitLogCsvAll } from '../logic/org-view.js';
import { departmentSections, departmentsAndMotivation, labelsSection, modelRobustnessOf, presenceGapRun, presenceGapSection, reportLabels, reportLabelsFor, reportWho, sectionMarkdown, type ReportLabel } from '../logic/report-sections.js';
/** marks, robustness, departments and incentives live in logic/report-sections.ts (shared with the report panel); re-exported for existing imports */
export { reportLabels, labelsSection, type ReportLabel };
// money with an interval and a source, "rests on a single assumption"
import { singleOfCompare, type SingleAssumption } from '../logic/single-assumption.js';
import { moneyTrust, moneyTrustLines, type MoneyTrust } from '../logic/money-trust.js';
import { valueOfInformation, type VoiReport } from '../logic/voi.js';
import { economicsOf } from '../logic/economics.js';
import { hasDepartments, departmentsRun, type DepartmentsResult } from '../logic/departments.js';
import { motivationFromDepartments, motivationWarnings, type MotivationResult, type PresenceGapResult } from '../logic/motivation.js';

/* ── envelope (lives in envelope.ts, shared with the older commands) ── */

import { envelope, opsMeta, issue, warnIssue, fromRunRefusal, type OpsIssue, type OpsDoc } from './envelope.js';
export { envelope, opsMeta, issue, fromRunRefusal, type OpsStatus, type OpsIssue, type OpsDoc } from './envelope.js';

/** Network from a file: a 1.0 package — via `unmigrate`, a 0.x designer file — as is. Error — L000 / E_MODEL. */
export function loadNet(text: string): { net: SandboxNet; positions: Record<string, { x: number; y: number }>; input: 'package' | 'sandbox-net-0.x' } | OpsIssue[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return [issue('L000_SHAPE', 'это не JSON (синтаксическая ошибка разбора)')]; }
  const kind = raw !== null && typeof raw === 'object' ? (raw as { kind?: unknown }).kind : undefined;
  if (kind === PACKAGE_KIND) {
    const shape = lintPackage(raw).issues.filter((i) => i.code === 'L000_SHAPE' || i.code === 'L018_BLOCK_UNKNOWN' || i.code === 'L019_BLOCK_BROKEN' || i.code === 'L020_BLOCK_ID_CLASH');
    if (shape.length > 0) return shape as OpsIssue[];
    const back = unmigrate(raw as ModelPackage);
    return { net: back.net, positions: back.positions as Record<string, { x: number; y: number }>, input: 'package' };
  }
  if (kind !== SANDBOX_EXPORT_KIND) return [issue('L000_SHAPE', `неизвестный вид файла «${String(kind)}»`, '/kind', 'нужен пакет модели (contract/package.schema.json) или файл конструктора 0.x')];
  try {
    const imp = importSandbox(text);
    return { net: imp.net, positions: imp.positions as Record<string, { x: number; y: number }>, input: 'sandbox-net-0.x' };
  } catch (e) { return [issue('E_MODEL', `файл конструктора не загружен: ${e instanceof Error ? e.message : String(e)}`)]; }
}

const runWant = (a: OpsRunArgs) => ({
  seed: a.seed ?? SANDBOX_DEFAULTS.seed, warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon,
});

/* ── explain ──────────────────────────────────────────────────────────── */

export interface ExplainLever {
  paramId: string;
  label: string;
  /** dimensionless elasticity (Δoutcome/outcome per Δparameter/parameter) and its SE from paired differences */
  elasticity: number;
  elasticitySe: number;
  /** outcome swing between the arms (metric units) */
  swing: number;
  significant: boolean;
  /** arms follow the mark's range (not ±10%) */
  byRange: boolean;
  /** tornado row — the same text as in the sensitivity tab */
  text: string;
}

export interface ExplainResult {
  /** bottleneck — the same as in the summary (`agreement.bySeries`) */
  bottleneck: { id: string; label: string | null; rho: number | null; sharedPool: boolean } | null;
  /** shares of causes in the total wait (weight — step Lq), sum = 1; null — causes were not measured */
  waitCauses: { offShift: number; busy: number; blocked: number; other: number; asset?: number } | null;
  /** summary rows — verbatim */
  headline: HeadlineLine[];
  unitKnown: boolean;
  /** strongest lever: the first SIGNIFICANT one in the tornado (`tornadoTop`); null — none significant or no tornado */
  lever: ExplainLever | null;
  /** all tornado levers by rank (at most 16) */
  levers: ExplainLever[];
  tornado: { metric: string; shift: number; seed: number; R: number; runs: number; refusal?: string } | null;
  /**
   * "The conclusion holds if …; measure first: …" — tornado by ranges + input spread (nested Monte Carlo);
   * `measureFirst` — number paths as in the package's `parameters[]`. null — the tornado was not computed.
   */
  robustness: Robustness | null;
  /** departments and hand-offs between them — present only for a model with `departments` (otherwise the output is bit-for-bit unchanged) */
  departments?: DepartmentsResult;
  /** role incentives — only for a model with departments when there is something to say (income set or role symptoms) */
  motivation?: MotivationResult;
  /** present only in `--anonymize` mode — people ids and labels across the envelope are replaced by "Employee N" (in Russian) */
  anonymized?: true;
  /**
   * Where waiting and travel time goes — step queues by cause, waiting for a trip, roads and external participants on
   * one scale (mean number of jobs; per job — by Little's law). Present only for a network with roads.
   */
  timeShares?: { total: number; parts: TimeShare[] };
  /**
   * The strongest tornado lever is not at the bottleneck step. The bottleneck is found by queues, while lead time is
   * moved most by a number of another STEP (e.g. a supplier modelled as a step; the tornado does not see roads — the
   * "main" line by time names them). Present only in that case.
   */
  mainFactor?: { paramId: string; label: string; elasticity: number; elasticitySe: number; bottleneck: string; bottleneckElasticity: number | null; text: string };
}

/** Step or road a tornado number belongs to (`CUT.serviceMean` → `CUT`); not a node — null. */
function nodeOfParam(net: SandboxNet, paramId: string): string | null {
  const ids = new Set([...net.stations.map((x) => x.id), ...(net.transits ?? []).map((x) => x.id)]);
  const head = paramId.split('.')[0] ?? '';
  return ids.has(head) ? head : null;
}

/** A tornado lever is "more important" than the bottleneck if its |elasticity| is at least this many times larger (an assumption). */
export const MAIN_FACTOR_RATIO = 2;

/**
 * "Main by sensitivity" — the first significant tornado lever (`tornadoTop`) if it sits on a different node than the
 * bottleneck and is at least MAIN_FACTOR_RATIO times stronger than any bottleneck number (also when the bottleneck
 * has no numbers in the tornado). If a "main" line by time (trip / road) already exists — null: the tornado does not
 * see roads, and two "main" lines would argue.
 */
export function mainFactorOf(net: SandboxNet, bottleneckId: string | null, lever: ExplainLever | null, levers: readonly ExplainLever[], headline: readonly HeadlineLine[] = []): NonNullable<ExplainResult['mainFactor']> | null {
  if (lever === null || bottleneckId === null || headline.some((l) => l.key === 'main')) return null;
  const node = nodeOfParam(net, lever.paramId);
  if (node === null || node === bottleneckId) return null;
  // the measure is the one the tornado used to pick the first (`tornadoTop`): outcome swing with ranges, otherwise |E|
  const bySwing = levers.some((x) => x.byRange);
  const power = (x: ExplainLever): number => (bySwing ? Math.abs(x.swing) : Math.abs(x.elasticity));
  const bl = levers.filter((x) => nodeOfParam(net, x.paramId) === bottleneckId).sort((a, b) => power(b) - power(a))[0];
  if (bl !== undefined && !(power(lever) >= MAIN_FACTOR_RATIO * power(bl))) return null;
  const nm = (id: string): string => {
    const l = [...net.stations, ...(net.transits ?? [])].find((x) => x.id === id)?.label?.trim();
    return l !== undefined && l !== '' ? `«${l}»` : id;
  };
  const e = (x: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  const text = `сильнее всего время прохода двигает «${lever.label}» (${nm(node)}, E = ${e(lever.elasticity)} ± ${e(lever.elasticitySe)}), а не затор ${nm(bottleneckId)}`
    + (bl !== undefined ? ` (его сильнейшее число «${bl.label}»: E = ${e(bl.elasticity)} ± ${e(bl.elasticitySe)})` : ' (его числа в торнадо не вошли)')
    + ` — затор ищется по очередям шагов, а это число меняет время прохода сильнее (сравнение по ${bySwing ? 'размаху итога в вилках' : 'эластичности'}, порог ×${MAIN_FACTOR_RATIO} — допущение); E — эластичность торнадо (±10 % или вилка метки), ± — её SE по парным разностям`;
  return {
    paramId: lever.paramId, label: lever.label, elasticity: lever.elasticity, elasticitySe: lever.elasticitySe,
    bottleneck: bottleneckId, bottleneckElasticity: bl !== undefined ? bl.elasticity : null, text,
  };
}

/** The "main" line from the tornado — for `explain.headline` and the report (where the tornado is computed). */
export function mainFactorLine(mf: NonNullable<ExplainResult['mainFactor']>): HeadlineLine {
  return { key: 'main', label: 'Главное', value: mf.text, note: 'по чувствительности (торнадо): «Затор» и «Почему ждут» — про очереди шагов, а это число двигает время прохода сильнее', zone: 'red' };
}

/**
 * Anonymisation of the envelope of a command with a run — the shared path of `ops report` (default) and
 * `ops explain --anonymize`. Every string of the envelope (`anonymizeDeep`): labels and ids of pool people →
 * "Employee N" (in Russian) by pool order; ids that coincide with a step, department, rule or node (fork/join/road)
 * are left alone. Object keys are the caller's concern.
 */
export function anonymizeRunDoc<T>(net: SandboxNet, doc: T): T {
  return netAnonymizer(net)(doc);
}

/** incentive warnings — into the envelope, with the linter hint */
const motivationIssues = (m: MotivationResult | null): OpsIssue[] =>
  m === null ? [] : motivationWarnings(m).map((w) => ({ code: w.code, level: 'warn' as const, path: w.path, text: w.text, hint: lintHint(w.code) }));

const leverOf = (e: TornadoEntry): ExplainLever => ({
  paramId: e.param.id, label: e.param.label, elasticity: e.elasticity, elasticitySe: e.elasticitySe,
  swing: e.swing, significant: e.significant, byRange: e.range !== undefined, text: tornadoRowText(e),
});

export async function opsExplain(text: string, file: string, a: OpsRunArgs, opts: { levers?: boolean; anonymize?: boolean } = {}): Promise<OpsDoc<ExplainResult>> {
  const run = await opsRunScene(text, file, { ...a, full: false }, { lintGate: true, departmentsLog: true });
  if (run.code !== 0) return fromRunRefusal('explain', run) as OpsDoc<ExplainResult>;
  const st = useSandboxStore.getState();
  const result = st.result!;
  const net = st.net;
  const bnId = result.agreement.bySeries ?? null;
  const h = runHeadline(result, net, bnId);
  const bst = bnId === null ? undefined : result.perStation.find((s) => s.id === bnId);
  const shared = bst !== undefined && (bst.rhoUndefined !== undefined || !Number.isFinite(bst.rho));
  const sums = waitSums(result.perStation);
  const meta = opsMeta('explain', { ...run.doc.meta, tool: 'ops explain' });
  let tornado: ExplainResult['tornado'] = null;
  let levers: ExplainLever[] = [];
  let lever: ExplainLever | null = null;
  let robustness: Robustness | null = null;
  if (opts.levers !== false) {
    // the same settings as the sensitivity tab by default: metric — mean lead time, ±10 %, mark ranges — arms to the
    // edges, R = max(2, field R), seed and window of the run; weak marks go first under the limit
    const m = modelRobustnessOf(net, runWant(a), st.replications);
    const rep = m.rep;
    robustness = m.robustness;
    tornado = { metric: rep.metricLabel, shift: rep.shift, seed: rep.seed, R: rep.R, runs: rep.runs, ...(rep.refusal !== undefined ? { refusal: rep.refusal } : {}) };
    levers = rep.entries.map(leverOf);
    const top = tornadoTop(rep);
    lever = top === null ? null : leverOf(top);
  }
  const res: ExplainResult = {
    bottleneck: bst === undefined ? null : {
      id: bst.id, label: net.stations.find((s) => s.id === bst.id)?.label ?? null, rho: shared ? null : bst.rho, sharedPool: shared,
    },
    // `asset` (waiting for a place/device) exists only for networks with `needs`; without it Σ shares ≠ 1
    waitCauses: sums === null ? null : { offShift: sums.offShift / sums.total, busy: sums.busy / sums.total, blocked: sums.blocked / sums.total, other: sums.other / sums.total, ...(sums.asset !== undefined ? { asset: sums.asset / sums.total } : {}) },
    headline: h.lines,
    unitKnown: h.unitKnown,
    lever,
    levers,
    tornado,
    robustness,
  };
  // fields only for a network with roads / when the tornado lever is not at the bottleneck (otherwise the output is unchanged)
  const ts = timeShares(result, net);
  if (ts !== null) res.timeShares = ts;
  const mf = mainFactorOf(net, bnId, lever, levers, h.lines);
  if (mf !== null) {
    res.mainFactor = mf;
    res.headline = [...(h.lines[0]?.key === 'scarce' ? [h.lines[0]] : []), mainFactorLine(mf), ...h.lines.filter((l, i) => !(i === 0 && l.key === 'scarce'))];
  }
  const dep = hasDepartments(net) ? departmentsRun(net, { ...runWant(a), replications: result.replications }) : null;
  const mot = dep === null ? null : motivationFromDepartments(net, dep);
  if (dep !== null) res.departments = dep;
  if (mot !== null) res.motivation = mot;
  const warnings = [...(run.doc.warnings ?? []) as OpsIssue[], ...motivationIssues(mot)];
  if (tornado?.refusal !== undefined) warnings.push({ code: 'E_LEVERS', level: 'warn', path: '/', text: `рычаги не посчитаны: ${tornado.refusal}` });
  if (opts.anonymize !== true) return envelope('ok', meta, [], warnings, res);
  // the same path as the anonymised `ops report`; without the flag the output is bit-for-bit unchanged
  return anonymizeRunDoc(net, envelope('ok', meta, [], warnings, { ...res, anonymized: true as const }));
}

/* ── compare ──────────────────────────────────────────────────────────── */

export interface CompareResult {
  metric: CompareMetricId;
  baseline: string;
  /**
   * `verdict` — with the materiality threshold: distinguishable but the shift is below the threshold → `immaterial`;
   * `statVerdict` — the engine's statistical verdict (by CI); `relDiff` — shift as a fraction of the base mean (null — base mean is 0).
   */
  rows: Array<{
    id: string; file: string; mean: number; diff: number; ciLo: number; ciHi: number; verdict: string; statVerdict: string; relDiff: number | null; lossShare: number;
    /** only for "survivor" metrics — losses versus base (paired differences, CI) and the verdict that accounts for those who left */
    loss?: LossDelta; verdictWithLosses?: VerdictWithLosses;
  }>;
  /** materiality threshold — % of the base mean; in words for the output */
  materiality: { minEffectPct: number; text: string };
  precision: { reps: number; met: boolean; note: string; display: { R: number; value: Record<string, number> } };
  warnings: string[];
  /**
   * Unit of `mean` / `diff` / CI of the rows; for profit — in the base model currency (`costs.currency`, e.g. "₾ per
   * window"; no currency — "$ per window"). The numbers are the same.
   */
  unit: string;
  /**
   * Verdict flip over the ranges of base marks — every assumption at the edge of its range (in base and variants), the
   * same R and seed as the comparison result; "the conclusion holds if …; measure first: …".
   */
  robustness: Robustness;
  /** "the conclusion rests on a single assumption" — from the `robustness.flips` (one at a time), without new computation */
  single: SingleAssumption;
}

/** + `appointment` — wait for an appointment (only for models with arrivals by appointment) */
export const COMPARE_METRICS: readonly CompareMetricId[] = [...SCENARIO_METRICS.map((m) => m.id), 'profit', 'appointment'];

// the threshold and materialVerdict are shared (logic/materiality.ts → logic/scenarios.ts)
export { COMPARE_MIN_EFFECT_PCT, materialVerdict };

const hasAppointment = (n: SandboxNet): boolean => n.source.appointment !== undefined || (n.source.classes ?? []).some((c) => c.appointment !== undefined);

/**
 * Phase timings of the last `opsCompare`, ms — for benchmarking (`scripts/bench-compare.ts`); not part of the output.
 */
export const lastCompareTimings: { baseRun?: number; compare?: number; flips?: number } = {};

/**
 * Like the comparison tab: window and seed of the summary; without --R the base is first run like the ▶ button
 * (precision top-up) and the comparison starts from its replication count and tops up; with --R — exactly R per variant.
 */
// `onReport` — raw comparison data (metric values per replication) for the owner page; compare output does not change
export async function opsCompare(inputs: ReadonlyArray<{ text: string; file: string }>, a: Omit<OpsRunArgs, 'metric'> & { metric?: CompareMetricId }, log?: (s: string) => void, onReport?: (r: { run: { scenarios: ReadonlyArray<{ id: string; perRep: readonly number[] }> } }) => void): Promise<OpsDoc<CompareResult>> {
  const metric = a.metric ?? 'leadP95';
  const meta = opsMeta('compare', { files: inputs.map((x) => basename(x.file)), metric, ...runWant(a) });
  const specs: ScenarioSpec[] = [];
  const errors: OpsIssue[] = [];
  inputs.forEach((x, i) => {
    const l = loadNet(x.text);
    if (Array.isArray(l)) { errors.push(...l.map((e) => ({ ...e, path: `/${i}${e.path === '/' ? '' : e.path}`, text: `${basename(x.file)}: ${e.text}` }))); return; }
    specs.push({ id: `v${i}`, label: basename(x.file), net: l.net, ...(i === 0 ? { baseline: true } : {}) });
  });
  if (errors.length > 0) return envelope('invalid', meta, errors);
  // exit tag — must be on the edges of every model; otherwise flow 0 / time NaN would look like a number
  const tm = parseTagMetric(metric);
  if (tm !== null) {
    const without = specs.filter((x) => !netTags(x.net).has(tm.tag)).map((x) => x.label);
    if (without.length > 0) {
      const known = [...netTags(specs[0]!.net)];
      return envelope('refused', meta, [issue('E_COMPARE', `--metric ${metric}: метки выхода «${tm.tag}» нет на рёбрах: ${without.join(', ')}`, '/', known.length > 0 ? `метки модели: ${known.join(', ')}` : 'в модели нет меток пути (Edge.tag)')]);
    }
  }
  if (metric === 'appointment') {
    const without = specs.filter((x) => !hasAppointment(x.net)).map((x) => x.label);
    if (without.length > 0) {
      return envelope('refused', meta, [issue('E_COMPARE', `--metric appointment: в модели нет прихода по записи (source.appointment / classes[].appointment): ${without.join(', ')}`, '/', 'опишите запись и опоздания (contract/recipes.md «Опоздания») или сравните по leadP95')]);
    }
  }
  // base — along the same path as ops run (linter, store, top-up): its R is the comparison start, as in the UI
  const tBase = Date.now();
  const base = await opsRunScene(exportSandbox(specs[0]!.net), inputs[0]!.file, { ...a, full: false }, { lintGate: true });
  lastCompareTimings.baseRun = Date.now() - tBase;
  if (base.code !== 0) return fromRunRefusal('compare', base) as OpsDoc<CompareResult>;
  const st = useSandboxStore.getState();
  const explicit = a.replications !== undefined;
  // estimate of the rest from the speed of THIS model on the base run — to the log, before the long part; not in the output
  if (log !== undefined && st.result !== null && st.result !== undefined) {
    const w = runWant(a);
    const rate = estimateEventCount(specs[0]!.net, w.horizon, st.result.replications) / Math.max(1e-3, lastCompareTimings.baseRun / 1000);
    log(compareCostLine(compareCost(specs.map((x) => x.net), { horizon: w.horizon, R: explicit ? a.replications! : st.result.replications, ...(a.jointBudget !== undefined ? { jointBudget: a.jointBudget } : {}) }), rate));
  }
  let out: Awaited<ReturnType<typeof autoCompare>>;
  const tCmp = Date.now();
  try {
    out = await autoCompare(specs, {
      ...runWant(a), metric, economics: st.economics,
      startR: explicit ? a.replications! : st.result!.replications, auto: !explicit,
    }, cliRepExecutor());
  } catch (e) {
    return envelope('refused', meta, [issue('E_COMPARE', e instanceof Error ? e.message : String(e))]);
  }
  lastCompareTimings.compare = Date.now() - tCmp;
  const r = out.report;
  onReport?.(r);
  const minEffectPct = a.minEffect ?? COMPARE_MIN_EFFECT_PCT;
  const baseMean = r.rows[0]!.mean;
  const rows: CompareResult['rows'] = r.rows.map((x) => {
    const m = materialVerdict(x.verdict, x.diff, baseMean, minEffectPct);
    return { id: x.id, file: x.label, mean: x.mean, diff: x.diff, ciLo: x.ciLo, ciHi: x.ciHi, verdict: m.verdict, statVerdict: x.verdict, relDiff: m.relDiff, lossShare: x.lossShare };
  });
  const minor = rows.filter((x) => x.verdict === 'immaterial').map((x) => `${x.file} (${(x.relDiff! * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).replace('-', '−')} %)`);
  const materiality = {
    minEffectPct,
    text: `порог существенности ${minEffectPct.toLocaleString('ru-RU')} % от базы (--min-effect)${minor.length > 0 ? `; различимо, но меньше порога — не существенно: ${minor.join(', ')}` : ''}`,
  };
  const label = new Map(specs.map((x) => [x.id, x.label]));
  const warnings = r.warnings.map((w) => `${label.get(w.scenarioId) ?? w.scenarioId}: ${w.text}`);
  // a "survivor" metric gets losses versus base on THE SAME replications (no new run) and a verdict that accounts for
  // those who left; if it disagrees with the metric verdict — a warning. The `verdict` field is unchanged
  if (isSurvivorMetric(metric)) { // includes time by tag
    const lr = scenarioReport(specs, { ...runWant(a), R: out.precision.reps, metric: 'lossShare', economics: st.economics }, out.reps);
    const metricLabel = scenarioMetric(metric).label;
    for (const row of rows) {
      const l = lr.rows.find((x) => x.id === row.id);
      if (l === undefined) continue;
      const base = row.id === 'v0';
      const lv = (base ? 'indistinguishable' : l.verdict) as LossDelta['verdict'];
      const loss: LossDelta = {
        share: l.mean, diff: base ? 0 : l.diff, ciLo: base ? 0 : l.ciLo, ciHi: base ? 0 : l.ciHi, verdict: lv,
        material: !base && (lv === 'better' || lv === 'worse') && Math.abs(l.diff) >= LOSS_MATERIAL_PP,
      };
      row.loss = loss;
      row.verdictWithLosses = base ? (row.verdict as VerdictWithLosses) : verdictWithLosses(metric, row.verdict, loss);
      const w = base ? null : lossWarning(row.file, metricLabel, row.verdict, row.verdictWithLosses, loss);
      if (w !== null) warnings.push(w);
    }
  }
  meta['replications'] = out.precision.reps;
  // edge recount uses the same event budget as the main comparison (`autoCompare` does not apply the main-thread
  // budget); with the default budget a large model after top-up had all scenarios rejected → "no usable scenario"
  // and the command crashed with a stack trace
  const tFlips = Date.now();
  const flips = verdictFlips(specs, { ...runWant(a), R: out.precision.reps, metric, economics: st.economics, eventBudget: Infinity, minEffectPct, main: r, ...(a.jointBudget !== undefined ? { jointEventBudget: a.jointBudget } : {}), ...(a.variantRanges === true ? { variantNumbers: true } : {}) });
  lastCompareTimings.flips = Date.now() - tFlips;
  const robustness = compareRobustness(specs[0]!.net, flips);
  // linter warnings for the base — as in explain/report
  const unit = metricInCurrency(scenarioMetric(metric), specs[0]!.net.costs?.currency).unit;
  return envelope('ok', meta, [], (base.doc.warnings ?? []) as OpsIssue[], { metric, baseline: 'v0', rows, materiality, precision: out.precision, warnings, unit, robustness, single: singleOfCompare(robustness) /* single */ });
}

/* ── directions ───────────────────────────────────────────────────────── */

export interface DirectionsResult {
  metric: CompareMetricId;
  /** base — "people only"; rows in the order people / agents / mixed */
  rows: Array<CompareResult['rows'][number] & { direction: DirectionId; label: string }>;
  verdict: string;
  materiality: CompareResult['materiality'];
  precision: CompareResult['precision'];
  warnings: string[];
  /** unit of `mean` / `diff` / CI of the rows — same as `ops compare` (for profit — the model currency). The numbers are the same */
  unit: string;
}

/**
 * "People only / agents only / mixed" from one model with a mixed pool (`directions.ts`) — with the same comparison
 * as `ops compare` (base — "people only"), output in the shared envelope. No pool agent — a refusal in words.
 */
export async function opsDirections(text: string, file: string, a: Omit<OpsRunArgs, 'metric'> & { metric?: CompareMetricId }): Promise<OpsDoc<DirectionsResult>> {
  const metric = a.metric ?? 'leadP95';
  const meta = opsMeta('directions', { file: basename(file), metric, ...runWant(a) });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  const v = directionVariants(l.net);
  if (typeof v === 'string') return envelope('refused', meta, [issue('E_DIRECTIONS', v, '/model/resources', 'contract/recipes.md «Агент в пуле рядом с людьми»')]);
  const order: DirectionId[] = ['people', 'agents', 'mixed'];
  const doc = await opsCompare(order.map((d) => ({ file: DIRECTION_LABEL[d], text: exportSandbox(v[d]) })), { ...a, metric });
  if (doc.status !== 'ok') return { ...doc, meta: { ...doc.meta, ...meta, tool: 'ops directions' } } as OpsDoc<DirectionsResult>;
  const r = doc.result!;
  const rows = r.rows.map((x, i) => ({ ...x, direction: order[i]!, label: DIRECTION_LABEL[order[i]!] }));
  const def = [...SCENARIO_METRICS, { id: 'profit', lowerIsBetter: false }, { id: 'appointment', lowerIsBetter: true }].find((m) => m.id === metric)!;
  const verdict = directionVerdict(rows, metric, def.lowerIsBetter);
  return envelope('ok', { ...meta, replications: doc.meta['replications'] }, [], doc.warnings, { metric, rows, verdict, materiality: r.materiality, precision: r.precision, warnings: r.warnings, unit: r.unit });
}

/* ── diff ─────────────────────────────────────────────────────────────── */

export interface DiffResult {
  summary: string;
  empty: boolean;
  /** nodes touched by the edit: added, removed, changed, their outputs or the people on them */
  affectedNodes: string[];
  /**
   * `ops compare` metrics that the edit CAN move — without a run, from the engine input: if `netHash` (same as
   * `meta.netHash` of run) differs between versions — time, flow, losses and profit (+ `appointment` for a model with
   * appointments); if it is the same but rates or costs changed — profit only; otherwise (labels, departments, marks,
   * levers) — none. Only a run (`ops compare`) gives the size of the shift.
   */
  affectedMetrics: CompareMetricId[];
  /** why these metrics — in words, with the engine input hashes */
  metricsWhy: string;
  netHash: [string, string];
  diff: SemanticDiff;
}

/** money, not physics — outside the engine input but part of profit (payroll by rates, costs) */
const MONEY_FIELDS: ReadonlySet<string> = new Set(['rate', 'costs']);
/** income of roles and people (the role incentives section) — only when set, by id; key order does not matter */
const incomeKey = (n: SandboxNet): string => canonicalJson({
  d: (n.departments ?? []).filter((x) => x.income !== undefined).map((x) => [x.id, x.income]),
  r: (n.resources ?? []).filter((x) => x.income !== undefined).map((x) => [x.id, x.income]),
});
/** hourly wait price — wait money in the departments and role incentives sections */
const waitPriceKey = (n: SandboxNet): string => canonicalJson(n.costs?.waitPerHour ?? null);
/**
 * Time unit (`costs.unitsPerWeek`) — "per week" / "per month" in the departments and role incentives sections
 * (hand-offs, wait money, piece-rate part); profit per window does not depend on it (`evaluateRunEconomics` does not read it)
 */
const unitsKey = (n: SandboxNet): string => canonicalJson(n.costs?.unitsPerWeek ?? null);
/** costs without the time unit — editing them moves profit. Also without the currency — it is only a label */
const costsNoUnitsKey = (n: SandboxNet): string => {
  const { unitsPerWeek: _u, currency: _c, ...rest } = n.costs ?? {};
  return canonicalJson(rest);
};
/** currency of the price table (`costs.currency`) — a money label; run numbers and profit do not depend on it */
const currencyOf = (n: SandboxNet): string | null => n.costs?.currency ?? null;

export function opsDiff(a: { text: string; file: string }, b: { text: string; file: string }): OpsDoc<DiffResult> {
  const meta = opsMeta('diff', { files: [basename(a.file), basename(b.file)] });
  const la = loadNet(a.text);
  const lb = loadNet(b.text);
  const errors = [
    ...(Array.isArray(la) ? la.map((e) => ({ ...e, path: `/0${e.path === '/' ? '' : e.path}` })) : []),
    ...(Array.isArray(lb) ? lb.map((e) => ({ ...e, path: `/1${e.path === '/' ? '' : e.path}` })) : []),
  ];
  if (Array.isArray(la) || Array.isArray(lb)) return envelope('invalid', meta, errors);
  const snap = (net: SandboxNet) => takeSnapshot({ net, variables: [], layerValues: {}, systemId: 'cli' });
  const d = semanticDiff(snap(la.net), snap(lb.net));
  // edge key — the same as in `semanticDiff` (edge `key` or "from→to#n"): the edge owner is the affected node
  const owner = new Map<string, string>();
  for (const n of [la.net, lb.net]) {
    for (const h of [...n.stations, ...(n.transits ?? []), ...(n.joins ?? [])]) {
      const seen = new Map<string, number>();
      for (const e of h.out) {
        const k = seen.get(e.to) ?? 0;
        seen.set(e.to, k + 1);
        owner.set(e.key ?? `${h.id}→${e.to}#${k}`, h.id);
      }
    }
  }
  // people → steps of their skills (in both versions), source → entry step, number mark → owner of the path
  const skillsOf = (n: SandboxNet, id: string): string[] => Object.keys(n.resources?.find((r) => r.id === id)?.skills ?? {});
  const people = [...d.people.added, ...d.people.removed, ...d.people.changed.map((c) => c.id)]
    .flatMap((id) => [...skillsOf(la.net, id), ...skillsOf(lb.net, id)]);
  const source = d.source.length > 0 ? [sourceRoute(la.net), sourceRoute(lb.net)].filter((x): x is string => typeof x === 'string') : [];
  const marks = d.other.filter((c) => c.field === 'params').flatMap((c) => {
    const keys = new Set([...Object.keys((c.from ?? {}) as object), ...Object.keys((c.to ?? {}) as object)]);
    return [...keys].filter((k) => JSON.stringify((c.from as Record<string, unknown> | undefined)?.[k]) !== JSON.stringify((c.to as Record<string, unknown> | undefined)?.[k]))
      .map((k) => (k.startsWith('source.') ? '' : k.slice(0, k.indexOf('.'))));
  });
  const touched = new Set<string>([
    ...d.nodes.added, ...d.nodes.removed, ...d.nodes.changed.map((c) => c.id),
    ...[...d.edges.added, ...d.edges.removed, ...d.edges.changed.map((c) => c.id)].map((k) => owner.get(k) ?? k),
    ...people, ...source, ...marks,
  ]);
  const nodeIds = (n: SandboxNet): string[] => [...n.stations, ...(n.transits ?? []), ...(n.joins ?? []), ...(n.forks ?? [])].map((x) => x.id);
  const ids = new Set([...nodeIds(la.net), ...nodeIds(lb.net)]);
  const affectedNodes = [...touched].filter((x) => ids.has(x)).sort();
  // same engine input — run numbers (time, flow, losses) are bit-for-bit the same with the same seed, R and window
  const netHash: [string, string] = [hashNetwork(toNetworkCfg(la.net)), hashNetwork(toNetworkCfg(lb.net))];
  // editing only the time unit (costs.unitsPerWeek) is not profit money
  const money = [...d.nodes.changed, ...d.people.changed, ...d.other].some((c) => MONEY_FIELDS.has(c.field)
    && !(c.field === 'costs' && costsNoUnitsKey(la.net) === costsNoUnitsKey(lb.net)));
  // money of report sections that are not compare metrics: role income, hourly wait price
  const income = incomeKey(la.net) !== incomeKey(lb.net);
  const waitPrice = waitPriceKey(la.net) !== waitPriceKey(lb.net);
  const units = unitsKey(la.net) !== unitsKey(lb.net);
  const currency = currencyOf(la.net) !== currencyOf(lb.net);
  const curName = (n: SandboxNet): string => `«${currencyOf(n) ?? 'нет'}»`;
  const currencyWords = (only: boolean): string => `меняется ${only ? 'только ' : ''}подпись валюты (costs.currency ${curName(la.net)} → ${curName(lb.net)})${only ? ', числа те же' : ''}`;
  const incomeWords = 'правка дохода сдвигает деньги раздела «Мотивация ролей» (доход людей и ролей, «беднее»)';
  const unitsWords = '«в неделю» и «в месяц» разделов «Отделы» и «Мотивация ролей» (единица времени costs.unitsPerWeek)';
  const moneyExtra = [...(waitPrice ? ['деньги ожидания разделов «Отделы» и «Мотивация ролей» (цена часа ожидания costs.waitPerHour)'] : []), ...(units ? [unitsWords] : [])];
  let affectedMetrics: CompareMetricId[] = [];
  let metricsWhy: string;
  if (netHash[0] !== netHash[1]) {
    affectedMetrics = [...SCENARIO_METRICS.map((m) => m.id), 'profit', ...(hasAppointment(la.net) || hasAppointment(lb.net) ? ['appointment' as const] : [])];
    metricsWhy = `изменился вход движка (netHash ${netHash[0]} → ${netHash[1]}): время, поток, потери и прибыль могут сдвинуться — насколько, покажет только прогон (ops compare)`;
  } else if (money) {
    affectedMetrics = ['profit'];
    metricsWhy = `вход движка тот же (netHash ${netHash[0]}): время, поток и потери — те же; изменились ставки или затраты — сдвигается ${moneyExtra.length > 0 ? `прибыль и ${moneyExtra.join('; ')}` : 'только прибыль'}${income ? `; ${incomeWords}` : ''}${currency ? `; ${currencyWords(false)}` : ''}`;
  } else if (income || units || currency) {
    const only = currency && !income && !units;
    metricsWhy = `вход движка тот же (netHash ${netHash[0]}): числа прогона и прибыль те же; ${[...(units ? [`правка единицы времени сдвигает ${unitsWords}`] : []), ...(income ? [incomeWords] : []), ...(currency ? [currencyWords(only)] : [])].join('; ')}`;
  } else {
    metricsWhy = d.empty ? 'без изменений модели' : `вход движка тот же (netHash ${netHash[0]}) и денег правка не касается (подписи, отделы, метки, рычаги): числа прогона те же`;
  }
  return envelope('ok', meta, [], [], { summary: diffSummary(d), empty: d.empty, affectedNodes, affectedMetrics, metricsWhy, netHash, diff: d });
}

/* ── report ───────────────────────────────────────────────────────────── */

export interface ReportResult {
  markdown: string; sections: OnePagerSection[]; anonymized: boolean; labels: Record<string, ReportLabel>;
  /** same as `ops explain` `robustness` (sections on what the conclusion rests on and what to measure next); null — the tornado was refused */
  robustness: Robustness | null;
  /** departments and hand-offs between them (their report section) — only for a model with `departments` */
  departments?: DepartmentsResult;
  /** same as in explain (role incentives section); in an anonymised report people ids and labels are "Employee N" (in Russian) */
  motivation?: MotivationResult;
  /** only with `--levers` — the "what to change" card from the model levers (the same as `ops optimize` with the same flags) */
  leverCard?: LeverCard;
  /** only with `--presence-gap` — cost of the role presence shortfall (a second run per role; a NEW number, old ones do not change) */
  presenceGap?: PresenceGapResult;
  /**
   * Only with `--vs variant.json` — the "variant versus base" decision by the same comparison as `ops compare` (same R,
   * seed, window, `--metric`, `--min-effect`) and what it rests on (verdict flip over the ranges of base marks). In the
   * report the decision, "what it rests on" and "what to measure next" sections are about the decision; the model
   * summary is a line in the same place.
   */
  decision?: ReportDecision;
  /** run money — interval over replications and over price ranges, source of every price; only when amounts are printed */
  money?: MoneyTrust;
  /**
   * Only with --vs — value of information for the decision (base versus variant), the "what to measure next" section;
   * kept outside `decision` so that `decision` stays bit-for-bit the same as in `ops compare`
   */
  decisionVoi?: VoiReport;
  /** why value of information for the decision was not computed — then "what to measure" goes by swing, with a note */
  decisionVoiFallback?: string;
}

/** report decision — variant versus base (`ops report --vs`) */
export interface ReportDecision {
  /** files (names) of the base and the variant — labels of the comparison rows */
  baseline: string;
  variant: string;
  metric: CompareMetricId;
  unit: string;
  /** variant row — the same as `ops compare` `rows[1]` (verdict with the materiality threshold) */
  row: CompareResult['rows'][number];
  baseMean: number;
  /** conclusion in words — the line of the decision section */
  text: string;
  /** "better" — the variant; "worse" — the base; otherwise (indistinguishable, immaterial, not computed) — no recommendation */
  recommended: string | null;
  materiality: CompareResult['materiality'];
  precision: CompareResult['precision'];
  /** verdict flip (kind `compare`) — the same as `ops compare` `robustness` */
  robustness: Robustness;
  /** whether the decision rests on a single assumption — the same as `ops compare` `single` */
  single: SingleAssumption;
}

/**
 * Value of information for the `--vs` report decision — `valueOfInformation` over [base, variant] with the same seed,
 * R, window, metric and threshold as the comparison; the variant's lever price enters a profit decision. If the upper
 * bound of the workload (`voiCost`) exceeds the owner-page ceiling, it is not computed (reason in words).
 */
async function reportVoiOf(net: SandboxNet, base: { text: string; file: string }, vs: { text: string; file: string }, d: ReportDecision, w: { seed: number; warmup: number; horizon: number }, R: number, minEffect: number | undefined): Promise<{ voi: VoiReport } | { fallback: string }> {
  const { voiCost, ONEPAGER_VOI_BUDGET } = await import('./ops-onepager.js');
  const l = loadNet(vs.text);
  if (Array.isArray(l)) return { fallback: 'вариант не прочитан' };
  const est = voiCost(net, d.metric, 1, R, w.horizon);
  if (est > ONEPAGER_VOI_BUDGET) return { fallback: `объём расчёта ≈ ${Math.round(est)} приходов больше потолка ${ONEPAGER_VOI_BUDGET}` };
  const specs = [{ id: 'v0', label: basename(base.file), net, baseline: true }, { id: 'v1', label: basename(vs.file), net: l.net }];
  const v = valueOfInformation(specs, {
    seed: w.seed, R, warmup: w.warmup, horizon: w.horizon, metric: d.metric, economics: economicsOf(net), minEffectPct: d.materiality.minEffectPct, eventBudget: Infinity,
    // without the lever price — the report's decision section (ops compare) does not subtract it, otherwise two
    // decisions side by side would disagree; a decision with the lever price is ops readiness --voi / the owner page
    minEffectFrom: minEffect !== undefined ? 'flag' : 'config',
  });
  return 'refused' in v ? { fallback: `отказ расчёта: ${v.refused}` } : { voi: v };
}

/** "variant versus base" in words — numbers from `ops compare`, no new computation */
export function reportDecisionOf(c: CompareResult): ReportDecision {
  const b = c.rows[0]!;
  const v = c.rows[1]!;
  const label = scenarioMetric(c.metric).label;
  const ci = Number.isFinite(v.ciLo) && Number.isFinite(v.ciHi) ? ` (интервал разности ${numWord(v.ciLo)}…${numWord(v.ciHi)})` : '';
  const recommended = v.verdict === 'better' ? `«${v.file}» (вариант)` : v.verdict === 'worse' ? `оставить «${b.file}» (вариант хуже)` : null;
  const text = `«${v.file}» против «${b.file}» по метрике «${label}» (${c.unit}): ${verdictWord(v.verdict as MaterialVerdict)} — база ${numWord(b.mean)}, вариант ${numWord(v.mean)}, разность ${numWord(v.diff)}${ci}; ${c.materiality.text}; повторов ${c.precision.reps}${c.precision.met ? '' : ` — ${c.precision.note}`}.`;
  return { baseline: b.file, variant: v.file, metric: c.metric, unit: c.unit, row: v, baseMean: b.mean, text, recommended, materiality: c.materiality, precision: c.precision, robustness: c.robustness, single: c.single };
}

/** One-page report — the same input as the report panel (`onePagerFromRun`); the date is only explicit (bit-for-bit output). */
export async function opsReport(text: string, file: string, a: OpsRunArgs & { date?: string; names?: boolean }, vs?: { text: string; file: string }): Promise<OpsDoc<ReportResult>> {
  // --metric — only with --vs (the comparison metric); checked before the run
  if (vs !== undefined && a.metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(a.metric)) {
    return envelope('error', opsMeta('report', { file: basename(file) }), [issue('E_ARGS', `--metric: ${COMPARE_METRICS.join(' | ')}, получено «${a.metric}»`)]) as OpsDoc<ReportResult>;
  }
  const run = await opsRunScene(text, file, { ...a, full: false }, { lintGate: true, departmentsLog: true });
  if (run.code !== 0) return fromRunRefusal('report', run) as OpsDoc<ReportResult>;
  // state of the base run — a snapshot: the comparison below runs the base through the store once more
  const st = useSandboxStore.getState();
  const w = runWant(a);
  // the "variant versus base" decision — with the same `opsCompare` as `ops compare <base> <variant>`; a comparison
  // refusal is a report refusal (with the same findings: variant unreadable, fails the linter, metric does not fit the model)
  let decision: ReportDecision | null = null;
  if (vs !== undefined) {
    const { metric, ...rest } = a;
    const cmp = await opsCompare([{ text, file }, vs], { ...rest, ...(metric !== undefined ? { metric: metric as CompareMetricId } : {}) });
    if (cmp.status !== 'ok') return { ...cmp, meta: { ...cmp.meta, tool: 'ops report' } } as unknown as OpsDoc<ReportResult>;
    decision = reportDecisionOf(cmp.result!);
  }
  const input0 = onePagerFromRun({
    net: st.net, result: st.result, economics: st.economics, decision: null,
    run: { seed: w.seed, replications: st.result!.replications, warmup: w.warmup, horizon: w.horizon },
    title: 'Отчёт по процессу', date: a.date ?? 'дата не указана', anonymize: a.names !== true,
  });
  // money — with an interval (replications, price ranges) and the source of every price; on the same replications
  const mt = input0.money !== null && st.result !== null ? moneyTrust(st.net, st.result.ctx.reps, w.warmup) : null;
  const meta = opsMeta('report', { ...run.doc.meta, tool: 'ops report', ...(decision !== null ? { vs: decision.variant, metric: decision.metric } : {}) });
  // what the conclusion rests on and what to measure (tornado by ranges + input spread), and reproducibility in the footer
  const { robustness: rob0, rep: rep0 } = modelRobustnessOf(st.net, w, st.replications);
  // "main" by sensitivity — the same rule as in explain (a tornado lever stronger than the bottleneck)
  const top0 = tornadoTop(rep0);
  const mf0 = mainFactorOf(st.net, st.result!.agreement.bySeries ?? null, top0 === null ? null : leverOf(top0), rep0.entries.map(leverOf), input0.headline);
  if (mf0 !== null) {
    const hl = input0.headline;
    input0.headline = [...(hl[0]?.key === 'scarce' ? [hl[0]] : []), mainFactorLine(mf0), ...hl.filter((l, i) => !(i === 0 && l.key === 'scarce'))];
  }
  // with --vs the decision section is the comparison verdict, "what it rests on" / "what to measure next" are about the
  // decision (verdict flip over ranges); the model summary is the last "holds" line. Without --vs — the report is unchanged
  const decLines0 = decision === null ? null : robustnessLines(decision.robustness);
  // "what to measure next" about the decision — by value of information (same calculation as ops readiness --voi), under
  // the same workload ceiling as the owner page; too expensive or refused — the old order by swing, with a note
  const voiR = decision === null || vs === undefined ? null : await reportVoiOf(st.net, { text, file }, vs, decision, w, st.result!.replications, a.minEffect);
  const decLines = decLines0 === null || voiR === null ? decLines0 : {
    holds: decLines0.holds,
    // the VOI "rests on a single assumption" line (default ±25 % ranges) is not here: for the decision it is already said
    // in "what it rests on" using mark ranges (two different lines side by side would contradict each other)
    measure: 'voi' in voiR ? ['По решению (ценность информации, как ops readiness --voi):', ...voiR.voi.text.slice(1).filter((x) => x !== voiR.voi.single?.text)]
      : [`По размаху (эвристика): ценность информации по решению не считалась — ${voiR.fallback}.`, ...decLines0.measure],
  };
  const input = {
    ...input0,
    ...(decision !== null ? { decision: { recommended: decision.recommended, verdict: decision.text, payback: null } } : {}),
    ...(decLines !== null
      ? { robustness: { holds: [...decLines.holds, ...(rob0 !== null ? [`Итог модели (база без варианта): ${rob0.headline}.`] : [])], measure: decLines.measure } }
      : rob0 !== null ? { robustness: robustnessLines(rob0) } : {}),
    provenance: { engine: String(meta.engine), contract: String(meta.contract), modelHash: String(meta['netHash'] ?? '—') },
    ...(mt !== null ? { moneyTrust: moneyTrustLines(mt) } : {}),
    ...(decision !== null ? { singleAssumption: `${decision.single.text}.` } : {}),
  };
  // marks come from the network the run read (the same as in the report); the section is at the end, Markdown uses the same text;
  // anonymised report: the same name substitutions as in other sections (source notes may contain people names)
  const A = input.anonymize ? anonymizer(input.people, input.steps) : (t: string): string => t;
  const labels = reportLabelsFor(st.net, input);
  const sec = labelsSection(labels);
  // departments — the section before "where the numbers come from"; people under the same pseudonyms as in the rest of
  // the report. Role incentives — the section after departments (only when there is something to say); shared with the report panel
  const who = reportWho(st.net, input);
  const dm = departmentsAndMotivation(st.net, { ...w, replications: st.result!.replications });
  const dep0 = dm?.dep ?? null;
  const mot0 = dm?.mot ?? null;
  const ds = dm === null ? null : departmentSections(st.net, dm.dep, dm.mot, who, A);
  const depSec: OnePagerSection | null = ds?.dep ?? null;
  const motSec: OnePagerSection | null = ds?.mot ?? null;
  const depMd = depSec === null ? [] : sectionMarkdown(depSec, false);
  const motMd = motSec === null ? [] : sectionMarkdown(motSec, true);
  // cost of the role presence shortfall — only with --presence-gap (a second run per role with a shortfall, same seed,
  // replications, window); the section follows incentives. Without the flag the report is unchanged; without departments the section says so
  const pg0: PresenceGapResult | null = a.presenceGap !== true ? null : dm === null ? null : presenceGapRun(st.net, dm.dep, { ...w, replications: st.result!.replications });
  const pgSec: OnePagerSection | null = a.presenceGap !== true ? null : pg0 === null
    ? { title: 'Цена недобора присутствия ролей (второй прогон)', lines: ['Нет данных: отделов (ролей) в модели нет — net.departments; требования присутствия задаются в departments[].requires.presence'] }
    : presenceGapSection(pg0, who, A);
  const pgMd = pgSec === null ? [] : sectionMarkdown(pgSec, true);
  // "what to change" from the model levers — only with --levers: the same search and the same card as `ops optimize`
  // with the same flags (seed, R, window); the section precedes "where the numbers come from". Without the flag the report is unchanged
  const lv = a.reportLevers === true ? await reportLeversOf(text, file, a, st.net) : null;
  // anonymisation (lever labels with names) — through the shared `anonymizeRunDoc` over the whole envelope, below
  const levSec: OnePagerSection | null = lv === null ? null : { title: lv.title, lines: lv.lines };
  const levMd = levSec === null ? [] : sectionMarkdown(levSec, false);
  const markdown = [onePagerMarkdown(input).replace(/\n+$/, ''), '', ...depMd, ...motMd, ...pgMd, ...levMd, ...sectionMarkdown(sec, true)].join('\n');
  // anonymised report: the same name substitutions in the robustness JSON (paths and texts)
  // (a walk, not a JSON round trip: a "no data" NaN must reach the envelope rather than become null)
  const mapStr = (x: unknown): unknown => (typeof x === 'string' ? A(x) : Array.isArray(x) ? x.map(mapStr)
    : x !== null && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, mapStr(v)])) : x);
  const robustness = rob0 === null ? null : mapStr(rob0) as Robustness;
  const departments = dep0 === null ? null : mapStr({
    ...dep0,
    people: dep0.people.map((p) => ({ ...p, label: who(p.id), ...(input.anonymize ? { id: who(p.id) } : {}) })),
    departments: dep0.departments.map((d) => ({ ...d, people: d.people.map((id) => (input.anonymize ? who(id) : id)) })),
  }) as DepartmentsResult;
  const motivation = mot0 === null ? null : mapStr({
    ...mot0,
    people: mot0.people.map((p) => ({ ...p, label: who(p.id), ...(input.anonymize ? { id: who(p.id) } : {}) })),
  }) as MotivationResult;
  const doc = envelope('ok', meta, [], [...(run.doc.warnings ?? []) as OpsIssue[], ...motivationIssues(mot0), ...(lv?.warning !== undefined ? [lv.warning] : [])], {
    markdown, sections: [...onePagerSections(input), ...(depSec !== null ? [depSec] : []), ...(motSec !== null ? [motSec] : []), ...(pgSec !== null ? [pgSec] : []), ...(levSec !== null ? [levSec] : []), sec], anonymized: input.anonymize, labels, robustness,
    ...(departments !== null ? { departments } : {}),
    ...(motivation !== null ? { motivation } : {}),
    ...(lv?.card !== undefined ? { leverCard: lv.card } : {}),
    ...(pg0 !== null ? { presenceGap: mapStr(pg0) as PresenceGapResult } : {}),
    ...(decision !== null ? { decision: mapStr(decision) as ReportDecision } : {}),
    ...(mt !== null ? { money: mapStr(mt) as MoneyTrust } : {}),
    ...(voiR !== null ? ('voi' in voiR ? { decisionVoi: mapStr(voiR.voi) as VoiReport } : { decisionVoiFallback: voiR.fallback }) : {}),
  });
  // anonymised report — every string of the envelope (linter and run texts in warnings[] carry people labels),
  // through the shared path rather than per section
  if (!input.anonymize) return doc;
  return anonymizeRunDoc(st.net, doc);
}

/**
 * The "what to change — model levers" report section — the `leverCard` from the `opsOptimizeRun` search (same as
 * `ops optimize`). No levers or a refused search — the section says so in words, plus a warning in the envelope.
 */
async function reportLeversOf(text: string, file: string, a: OpsRunArgs, net: SandboxNet): Promise<{ title: string; lines: string[]; card?: LeverCard; warning?: OpsIssue }> {
  // the section is built in one place shared with the report panel — `logic/report-levers.ts`; here only the search and the warning
  const got = (net.levers ?? []).length === 0 ? null : await opsOptimizeRun(text, file, a);
  const r = reportLeversSection(net, got);
  return {
    title: r.title, lines: r.lines, ...(r.card !== undefined ? { card: r.card } : {}),
    ...(r.refusal !== undefined ? { warning: warnIssue('E_LEVERS', `--levers: ${r.refusal.text}`, r.refusal.path) } : {}),
  };
}

/* ── visits ───────────────────────────────────────────────────────────── */

export interface VisitsResult {
  /** journal CSV — only with `--out -` (otherwise it is in the `out` file) */
  csv?: string;
  out?: string;
  /** run replications (actually computed: top-up, as in `ops run` / the departments tab) */
  replications: number;
  /** one replication (from 1) — `--rep`; null — all replications, the replication column comes first */
  rep: number | null;
  columns: string[];
  /** visits: finished within the window and not finished by its end (over all exported replications) */
  visits: number;
  openAtEnd: number;
  anonymized: boolean;
}

/**
 * MODEL visit journal as CSV — what the visit-journal CSV button of the departments tab gives, but from the command
 * line and over ALL replications of the run (`modelLogCsv { full }` of every replication, replication column first);
 * `--rep k` — one replication in the format read by `ops log` / `ops backtest`. Replications are those of the model
 * run (same path as `ops report`: linter, precision top-up; `--R` — exactly R). No names by default (like the
 * report), `--names` adds them. Metadata (seed, window, replications, model hash) is in the envelope; the CSV goes to
 * the `--out` file (with `--out -` — to `result.csv`).
 */
export async function opsVisits(text: string, file: string, a: OpsRunArgs & { names?: boolean; rep?: number }): Promise<OpsDoc<VisitsResult>> {
  const run = await opsRunScene(text, file, { ...a, full: false }, { lintGate: true });
  if (run.code !== 0) return fromRunRefusal('visits', run) as OpsDoc<VisitsResult>;
  const st = useSandboxStore.getState();
  const w = runWant(a);
  const R = st.result!.replications;
  const meta = opsMeta('visits', { ...run.doc.meta, tool: 'ops visits', replications: R, ...(a.rep !== undefined ? { rep: a.rep } : {}) });
  if (a.rep !== undefined && a.rep > R) {
    return envelope('refused', meta, [issue('E_ARGS', `--rep ${a.rep}: у прогона ${R} повтор(ов) — номер 1…${R}`, '/', 'уберите --rep (все повторы) или задайте --R')]) as OpsDoc<VisitsResult>;
  }
  const anonymize = a.names !== true;
  const csv = visitLogCsvAll(st.net, { ...w, replications: R }, { anonymize, ...(a.rep !== undefined ? { rep: a.rep } : {}) });
  const lines = csv.split('\n').filter((l) => l !== '');
  const columns = lines[0]!.split(',');
  const openAtEnd = lines.slice(1).filter((l) => l.endsWith(',да')).length;
  const doc = envelope('ok', meta, [], (run.doc.warnings ?? []) as OpsIssue[], {
    replications: R, rep: a.rep ?? null, columns, visits: lines.length - 1, openAtEnd, anonymized: anonymize, csv,
  });
  return anonymize ? anonymizeRunDoc(st.net, doc) : doc;
}

/* ── readiness ────────────────────────────────────────────────────────── */

export interface ReadinessParam {
  path: string;
  value: number | undefined;
  tag: ParamTag | null;
  tagLabel: string;
  confidence: string;
  /** number from a journal (the journal's estimate refers to this number) */
  fromLog: boolean;
  /** the number is part of the "minimum for a confident answer" (step time or flow) */
  core: boolean;
  /** a core number backed by a measurement or a journal */
  ok: boolean;
  note?: string;
}

export interface ReadinessResult {
  /** the "minimum for a confident answer" rule: every step time and the flow are measured or come from a journal */
  confident: boolean;
  missing: Array<{ path: string; why: string }>;
  /** what affects the answer but is not checked by the rule (roads, class profile) — "confident" does not cover it */
  unchecked: Array<{ path: string; why: string }>;
  /** share of model numbers with the "measured" mark (including journal), 0…1; over all numbers the model reads */
  index: number;
  coreIndex: number;
  counts: Record<'measured' | 'interview' | 'assumed' | 'gap' | 'none', number>;
  params: ReadinessParam[];
  assumptions: Assumption[];
  /**
   * Model numbers the engine does NOT read (entry cv with a profile, step people of a pool/shift step, share of a type
   * with its own profile) — with a reason and the value. Present only when such numbers exist (otherwise the output is unchanged).
   */
  unread?: Array<{ path: string; value: number | undefined; why: string; tag: ParamTag | null }>;
}

/**
 * Core of the rule: entry flow, every step time and the class's own service time — the engine uses it at ALL steps
 * instead of the step time (class serviceMean in `sandbox.ts`), otherwise "confident" would hold with a conditional class time.
 */
// also a person's presence in a shift where the schedule sets it
const isCore = (net: SandboxNet, p: string): boolean => p === 'source.lambda'
  || net.stations.some((s) => p === `${s.id}.serviceMean`)
  || /^person\.[^.]+\.presence$/.test(p)
  || (net.source.classes ?? []).some((c) => p === `class.${c.id}.serviceMean`)
  // road travel time and class flow by its own profile play the same role as step time and entry flow
  || (net.transits ?? []).some((t) => p === `${t.id}.meanTime`)
  || (net.source.classes ?? []).some((c) => c.profile !== undefined && p === `class.${c.id}.lambda`);

/** Without a run: marks and journal (`originOf`) — the same as the "where the number comes from" badges in the UI. */
export function opsReadiness(text: string, file: string): OpsDoc<ReadinessResult> {
  const meta = opsMeta('readiness', { file: basename(file) });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  meta['input'] = l.input;
  const net = l.net;
  const paths = markablePaths(net);
  // with an arrival profile the engine does not read λ, but the λ mark is about the profile scale: the flow is checked by it
  if (net.source.profile !== undefined && !paths.includes('source.lambda')) paths.push('source.lambda');
  const params: ReadinessParam[] = paths.map((p) => {
    const o = originOf(net, p);
    const core = isCore(net, p);
    const measured = o.tag === 'measured';
    return {
      path: p, value: o.value, tag: o.tag ?? null, tagLabel: o.tag === undefined ? tr('без метки', 'no mark') : tagLabel(o.tag),
      confidence: o.confidence, fromLog: o.journal !== undefined, core, ok: !core || measured,
      ...(o.staleNote !== undefined ? { note: o.staleNote } : unreadNumber(net, p) ? { note: tr('при профиле прихода λ — масштаб профиля', 'with an arrival profile λ is the profile scale') } : {}),
    };
  });
  const personName = (id: string): string => (net.resources ?? []).find((r) => r.id === id)?.label?.trim() || id;
  const why = (x: ReadinessParam): string => {
    const q = (s: string): string => tr(`«${s}»`, `"${s}"`);
    const what = x.path === 'source.lambda' ? tr('поток на входе', 'entry flow')
      : /^class\..+\.lambda$/.test(x.path) ? tr(`поток класса ${q(x.path.slice('class.'.length, -'.lambda'.length))} (профиль по часам)`, `flow of class ${q(x.path.slice('class.'.length, -'.lambda'.length))} (hourly profile)`)
      : x.path.endsWith('.meanTime') ? tr('время в пути ', 'travel time ') + q(((id) => net.transits?.find((t) => t.id === id)?.label?.trim() || id)(x.path.slice(0, -'.meanTime'.length)))
      : x.path.startsWith('class.') ? tr('своё время класса ', 'own time of class ') + q(x.path.slice('class.'.length, -'.serviceMean'.length))
        : x.path.startsWith('person.') ? tr('присутствие в смене ', 'presence on shift of ') + q(personName(x.path.slice('person.'.length, -'.presence'.length)))
        : tr('время шага ', 'time of step ') + q(x.path.slice(0, -'.serviceMean'.length));
    return `${what}: ${x.tagLabel}${x.note !== undefined ? ` (${x.note})` : ''}${tr(' — нужен замер или журнал', '; a measurement or a journal is needed')}`;
  };
  const missing = params.filter((x) => !x.ok).map((x) => ({ path: x.path, why: why(x) }));
  const counts = { measured: 0, interview: 0, assumed: 0, gap: 0, none: 0 };
  for (const x of params) counts[x.tag ?? 'none']++;
  const core = params.filter((x) => x.core);
  // what the rule does not check is stated, not passed over (otherwise "confident" would seem to cover it too).
  // Road travel time and class flow by profile are marked numbers and belong to the core of the rule
  const unchecked = [
    // shift hours of pool people — the schedule has no mark; the run names "nobody on shift", the rule does not
    ...(net.resources ?? []).filter((r) => r.staffing !== undefined).map((r) => ({ path: `/model/resources/${r.id}/staffing`, why: tr(`смены «${personName(r.id)}» (часы по неделе) — метки у расписания нет, правило его не проверяет`, `shifts of "${personName(r.id)}" (hours over the week): the schedule has no mark, the rule does not check it`) })),
  ];
  const res: ReadinessResult = {
    confident: missing.length === 0,
    missing,
    unchecked,
    index: params.length === 0 ? 0 : counts.measured / params.length,
    coreIndex: core.length === 0 ? 0 : core.filter((x) => x.ok).length / core.length,
    counts,
    params,
    assumptions: assumptionsOf(net, useSandboxStore.getState().economics),
  };
  // dead numbers are reported, not passed over; a marked dead number also gets a warning (the mark was set on the
  // assumption that the number is in effect)
  const unread = unreadPaths(net).map((u) => ({ path: u.path, value: paramValue(net, u.path), why: u.why, tag: tagOf(net, u.path) ?? null }));
  if (unread.length > 0) res.unread = unread;
  const warnings: OpsIssue[] = [
    ...missing.map((m): OpsIssue => ({ code: 'R001_NOT_CONFIDENT', level: 'warn', path: `/parameters/${m.path}`, paramId: m.path, text: m.why, hint: tr('замерьте или загрузите журнал (ops log); до тех пор ответ — оценка, а не вывод', 'measure it or load a journal (ops log); until then the answer is an estimate, not a conclusion') })),
    ...unchecked.map((u): OpsIssue => ({ code: 'R002_NOT_CHECKED', level: 'warn', path: u.path, text: u.why, hint: tr('сверьте это число с замером вручную', 'check this number against a measurement by hand') })),
    ...unread.filter((u) => u.tag !== null).map((u): OpsIssue => ({ code: 'R003_UNREAD_MARKED', level: 'warn', path: `/parameters/${u.path}`, paramId: u.path, text: tr(`число «${u.path}» помечено, но ${u.why}`, `number "${u.path}" is marked, but ${u.why}`), hint: tr('метка у мёртвого числа ни на что не влияет — снимите её или поменяйте модель так, чтобы число действовало', 'a mark on a dead number affects nothing: remove it, or change the model so the number takes effect') })),
  ];
  return envelope('ok', meta, [], warnings, res);
}

export type { LintIssue };
