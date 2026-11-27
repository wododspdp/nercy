/**
 * П1 шаг 1.5 — команды агента поверх готовой логики (план docs/plans/01-contract.md):
 *
 *   ops explain   <net>            — затор, причины ожидания долями, сильнейший рычаг (числа «Сводки» и торнадо)
 *   ops compare   <база> <вариант>… — сравнение вариантов (`compare-auto`, как вкладка «Сравнение»)
 *   ops diff      <a> <b>          — что изменилось между моделями (`versions.semanticDiff`) и какие узлы задеты
 *   ops report    <net>            — отчёт на страницу (`onepager`) — Markdown внутри JSON
 *   ops readiness <net>            — готовность чисел и правило «минимум для уверенного ответа»
 *
 * Конверт у всех пяти один (Б-12): `{status, code, meta, errors[], warnings[], result?}`; `status` —
 * ok / invalid (вход отклонён: форма, линтер) / refused (вход годен, но посчитать нельзя) / error (аргументы, запись).
 * Код выхода = `code`: 0 ok, 1 invalid|refused, 2 аргументы, 3 не записан результат.
 * Логика не копируется: каждая команда зовёт те же функции, что экран.
 */
import { basename } from 'node:path';
import { useSandboxStore, SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { cliRepExecutor } from '../logic/replicate-hook.js'; // U3-П12 (Б-845): было syncExecutor — тот же без пула
import { canonicalJson, hashNetwork } from '@ops/core';
import { importSandbox, exportSandbox, sourceRoute, toNetworkCfg, estimateEventCount, SANDBOX_EXPORT_KIND, type SandboxNet } from '../logic/sandbox.js';
import { runHeadline } from '../logic/run-headline.js';
import { waitSums, timeShares, type HeadlineLine, type TimeShare } from '../logic/system-headline.js';
import { tornadoTop, tornadoRowText, type TornadoEntry } from '../logic/sensitivity.js';
import { compareRobustness, numWord, robustnessLines, verdictFlips, verdictWord, type Robustness } from '../logic/robustness.js';
import { autoCompare } from '../logic/compare-auto.js';
import { compareCost, compareCostLine } from '../logic/compare-cost.js'; // U2-П8 (Б-840)
import { directionVariants, directionVerdict, DIRECTION_LABEL, type DirectionId } from '../logic/directions.js';
import { SCENARIO_METRICS, metricInCurrency, scenarioMetric, type CompareMetricId, type ScenarioSpec } from '../logic/scenarios.js';
import { takeSnapshot, semanticDiff, diffSummary, type SemanticDiff } from '../logic/versions.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { anonymizer, netAnonymizer, onePagerMarkdown, onePagerSections, type OnePagerSection } from '../logic/onepager.js';
import { assumptionsOf, markablePaths, unreadNumber, unreadPaths, type Assumption } from '../logic/assumptions.js';
import { originOf } from '../logic/origin.js';
import { COMPARE_MIN_EFFECT_PCT, materialVerdict } from '../logic/materiality.js';
import type { MaterialVerdict } from '../logic/scenarios.js';
import { TAG_LABEL, type ParamTag } from '../logic/param-marks.js';
import { paramValue } from '../logic/param-marks.js'; // U3-П2
import { tagOf } from '../logic/origin.js'; // U3-П2
import { unmigrate, PACKAGE_KIND, type ModelPackage } from '../contract/migrate.js';
import { lintPackage, lintHint, type LintIssue } from '../contract/lint.js';
import { opsRunScene, opsOptimizeRun, type OpsRunArgs } from './ops-run.js';
import type { LeverCard } from '../logic/lever-card.js';
import { reportLeversSection } from '../logic/report-levers.js';
// U2-П7 (Б-823)
import { LOSS_MATERIAL_PP, isSurvivorMetric, lossWarning, verdictWithLosses, type LossDelta, type VerdictWithLosses } from '../logic/compare-losses.js';
import { scenarioReport, parseTagMetric, netTags } from '../logic/scenarios.js'; // U3-П7 (Б-824): + метка выхода
import { visitLogCsvAll } from '../logic/org-view.js';
import { departmentSections, departmentsAndMotivation, labelsSection, modelRobustnessOf, presenceGapRun, presenceGapSection, reportLabels, reportLabelsFor, reportWho, sectionMarkdown, type ReportLabel } from '../logic/report-sections.js';
/** Б-20/Б-44/Б-205: метки, устойчивость, отделы и мотивация — в logic/report-sections.ts (общие с панелью «Отчёт»); прежний импорт отсюда работает */
export { reportLabels, labelsSection, type ReportLabel };
// U3-П1 (этап 7): деньги с интервалом и источником, «держится на одном допущении»
import { singleOfCompare, type SingleAssumption } from '../logic/single-assumption.js';
import { moneyTrust, moneyTrustLines, type MoneyTrust } from '../logic/money-trust.js';
import { valueOfInformation, type VoiReport } from '../logic/voi.js';
import { economicsOf } from '../logic/economics.js'; // U3-П1
import { hasDepartments, departmentsRun, type DepartmentsResult } from '../logic/departments.js';
import { motivationFromDepartments, motivationWarnings, type MotivationResult, type PresenceGapResult } from '../logic/motivation.js';

/* ── конверт (Б-12: вынесен в envelope.ts — общий со старыми командами) ── */

import { envelope, opsMeta, issue, warnIssue, fromRunRefusal, type OpsIssue, type OpsDoc } from './envelope.js';
export { envelope, opsMeta, issue, fromRunRefusal, type OpsStatus, type OpsIssue, type OpsDoc } from './envelope.js';

/** Сеть из файла: пакет 1.0 — через `unmigrate`, файл конструктора 0.x — как есть. Ошибка — L000 / E_MODEL. */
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
  /** безразмерная эластичность (Δитог/итог на Δпараметр/параметр) и её SE по парным разностям */
  elasticity: number;
  elasticitySe: number;
  /** размах итога между плечами (единицы метрики) */
  swing: number;
  significant: boolean;
  /** плечи — по вилке метки (а не ±10%) */
  byRange: boolean;
  /** строка торнадо — тот же текст, что во вкладке «Чувствительность» */
  text: string;
}

export interface ExplainResult {
  /** узкое место — то же, что «Затор» в «Сводке» (`agreement.bySeries`) */
  bottleneck: { id: string; label: string | null; rho: number | null; sharedPool: boolean } | null;
  /** доли причин во всём ожидании (вес — Lq шага), сумма = 1; null — причины не замерялись */
  waitCauses: { offShift: number; busy: number; blocked: number; other: number; asset?: number } | null;
  /** строки «Сводки» — дословно */
  headline: HeadlineLine[];
  unitKnown: boolean;
  /** сильнейший рычаг: первый ЗНАЧИМЫЙ в торнадо (`tornadoTop`); null — значимых нет или торнадо не считали */
  lever: ExplainLever | null;
  /** все рычаги торнадо по рангу (не больше 16) */
  levers: ExplainLever[];
  tornado: { metric: string; shift: number; seed: number; R: number; runs: number; refusal?: string } | null;
  /**
   * П3: «вывод держится, если …; измерить первым: …» — торнадо по вилкам + разброс входа (вложенный Монте-Карло);
   * `measureFirst` — пути чисел как в `parameters[]` пакета (экспорт для Сборщика). null — торнадо не считали.
   */
  robustness: Robustness | null;
  /** П10: отделы и передачи между ними — поле есть только у модели с `departments` (без них выход бит-в-бит прежний) */
  departments?: DepartmentsResult;
  /** Б-175: мотивация ролей — только у модели с отделами, когда есть что сказать (доход задан или симптомы роли) */
  motivation?: MotivationResult;
  /** Б-206: поле есть только в режиме `--anonymize` — id и подписи людей во всём конверте заменены на «Сотрудник N» */
  anonymized?: true;
  /**
   * U2-П7 (Б-820): куда уходит время ожидания и пути — очереди шагов по причинам, ожидание рейса, дороги и внешние
   * участники в одной шкале (среднее число заявок; на заявку — по закону Литтла). Поле есть только у сети с дорогами.
   */
  timeShares?: { total: number; parts: TimeShare[] };
  /**
   * U2-П7 (Б-820, GAPS производства № 1): сильнейший рычаг торнадо — не на шаге-заторе. Затор ищется по очередям, а
   * время прохода сильнее всего двигает число другого ШАГА (в кейсе — поставщик, заведённый шагом; дорог торнадо не
   * видит — их называет строка «Главное» по времени). Поле есть только тогда.
   */
  mainFactor?: { paramId: string; label: string; elasticity: number; elasticitySe: number; bottleneck: string; bottleneckElasticity: number | null; text: string };
}

/** U2-П7 (Б-820): шаг или дорога, к которой относится число торнадо (`CUT.serviceMean` → `CUT`); не узел — null. */
function nodeOfParam(net: SandboxNet, paramId: string): string | null {
  const ids = new Set([...net.stations.map((x) => x.id), ...(net.transits ?? []).map((x) => x.id)]);
  const head = paramId.split('.')[0] ?? '';
  return ids.has(head) ? head : null;
}

/** U2-П7 (Б-820): рычаг торнадо «главнее» затора, если его эластичность по модулю не меньше этой кратности (допущение). */
export const MAIN_FACTOR_RATIO = 2;

/**
 * U2-П7 (Б-820): «главное по чувствительности» — первый значимый рычаг торнадо (`tornadoTop`), если он на другом узле,
 * чем затор, и сильнее любого числа затора минимум в MAIN_FACTOR_RATIO раз (у затора чисел в торнадо нет — тоже).
 * Строка «Главное» по времени (рейс / дорога) уже есть — null: торнадо дорог не видит, и два «главных» спорили бы.
 */
export function mainFactorOf(net: SandboxNet, bottleneckId: string | null, lever: ExplainLever | null, levers: readonly ExplainLever[], headline: readonly HeadlineLine[] = []): NonNullable<ExplainResult['mainFactor']> | null {
  if (lever === null || bottleneckId === null || headline.some((l) => l.key === 'main')) return null;
  const node = nodeOfParam(net, lever.paramId);
  if (node === null || node === bottleneckId) return null;
  // ревью: мера — та же, по которой торнадо выбрал первого (`tornadoTop`): при вилках — размах итога, иначе |E|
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

/** U2-П7 (Б-820): строка «Главное» из торнадо — в `explain.headline` и в отчёте (там, где торнадо посчитан). */
export function mainFactorLine(mf: NonNullable<ExplainResult['mainFactor']>): HeadlineLine {
  return { key: 'main', label: 'Главное', value: mf.text, note: 'по чувствительности (торнадо): «Затор» и «Почему ждут» — про очереди шагов, а это число двигает время прохода сильнее', zone: 'red' };
}

/**
 * Б-206: обезличивание конверта команды с прогоном — общий путь `ops report` (по умолчанию) и `ops explain --anonymize`.
 * Каждая строка конверта (`anonymizeDeep`): подписи и id людей пула → «Сотрудник N» по порядку в пуле; id, совпавшие с
 * шагом, отделом, правилом или узлом (fork/join/дорога), не трогаются. Ключи объектов — забота вызывающего.
 */
export function anonymizeRunDoc<T>(net: SandboxNet, doc: T): T {
  return netAnonymizer(net)(doc);
}

/** Б-175: предупреждения мотивации — в конверт, с подсказкой линтера */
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
    // те же настройки, что вкладка «Чувствительность» по умолчанию: метрика — среднее время прохода, ±10 %,
    // вилки меток — плечи до краёв, R = max(2, поле R), сид и окно — прогона; П3 — слабые метки первыми под лимит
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
    // Б-680: `asset` (ждут место/прибор) — только у сетей с `needs`; без неё Σ долей ≠ 1
    waitCauses: sums === null ? null : { offShift: sums.offShift / sums.total, busy: sums.busy / sums.total, blocked: sums.blocked / sums.total, other: sums.other / sums.total, ...(sums.asset !== undefined ? { asset: sums.asset / sums.total } : {}) },
    headline: h.lines,
    unitKnown: h.unitKnown,
    lever,
    levers,
    tornado,
    robustness,
  };
  // U2-П7 (Б-820): поля — только у сети с дорогами / когда рычаг торнадо не на заторе (иначе выход прежний)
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
  // Б-206: тот же путь, что у обезличенного `ops report`; без флага — выход бит-в-бит прежний
  return anonymizeRunDoc(net, envelope('ok', meta, [], warnings, { ...res, anonymized: true as const }));
}

/* ── compare ──────────────────────────────────────────────────────────── */

export interface CompareResult {
  metric: CompareMetricId;
  baseline: string;
  /**
   * `verdict` — с учётом порога существенности: различимо, но сдвиг меньше порога → `immaterial`; `statVerdict` —
   * статистический вердикт движка (по ДИ), `relDiff` — сдвиг в долях среднего базы (null — среднее базы 0).
   */
  rows: Array<{
    id: string; file: string; mean: number; diff: number; ciLo: number; ciHi: number; verdict: string; statVerdict: string; relDiff: number | null; lossShare: number;
    /** U2-П7 (Б-823): только у метрик «по дождавшимся» — потери к базе (парные разности, ДИ) и вердикт с учётом ушедших */
    loss?: LossDelta; verdictWithLosses?: VerdictWithLosses;
  }>;
  /** п.9 сквозной 24.11: порог существенности — % от среднего базы; словами для вывода */
  materiality: { minEffectPct: number; text: string };
  precision: { reps: number; met: boolean; note: string; display: { R: number; value: Record<string, number> } };
  warnings: string[];
  /**
   * Б-413: единица `mean` / `diff` / ДИ строк; у прибыли — в валюте модели базы (`costs.currency`, напр. «₾ за окно»;
   * нет валюты — «$ за окно», как было). Числа те же.
   */
  unit: string;
  /**
   * П3: переворот вердикта по вилкам меток базы — каждое допущение на краю своей вилки (в базе и вариантах), те же
   * R и сид, что у итога сравнения; «вывод держится, если …; измерить первым: …».
   */
  robustness: Robustness;
  /** U3-П1 (этап 7): «вывод держится на одном допущении» — по переворотам `robustness.flips` (по одному), без нового счёта */
  single: SingleAssumption;
}

/** Б-30: + `appointment` — ожидание к записи (только у моделей с приходом по записи) */
export const COMPARE_METRICS: readonly CompareMetricId[] = [...SCENARIO_METRICS.map((m) => m.id), 'profit', 'appointment'];

// ревью слияния W4: порог и materialVerdict — общие (logic/materiality.ts → logic/scenarios.ts)
export { COMPARE_MIN_EFFECT_PCT, materialVerdict };

const hasAppointment = (n: SandboxNet): boolean => n.source.appointment !== undefined || (n.source.classes ?? []).some((c) => c.appointment !== undefined);

/**
 * U2-П8 (Б-840): время фаз последнего `opsCompare`, мс — для замера (`scripts/bench-compare.ts`); в вывод не идёт.
 */
export const lastCompareTimings: { baseRun?: number; compare?: number; flips?: number } = {};

/**
 * Как вкладка «Сравнение»: окно и сид — «Сводки»; без --R база сперва прогоняется, как кнопка ▶ (добор точности),
 * и сравнение стартует с её числа повторов и добирает; с --R — ровно R повторов на вариант.
 */
// U2-P6: `onReport` — сырьё сравнения (значения метрики по повторам) для страницы собственника; выход compare не меняется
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
  // U3-П7 (Б-824): метка выхода — на рёбрах каждой модели; иначе поток 0 / время NaN выглядели бы числом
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
  // база — тем же путём, что ops run (линтер, хранилище, добор): её R — старт сравнения, как в UI
  const tBase = Date.now();
  const base = await opsRunScene(exportSandbox(specs[0]!.net), inputs[0]!.file, { ...a, full: false }, { lintGate: true });
  lastCompareTimings.baseRun = Date.now() - tBase;
  if (base.code !== 0) return fromRunRefusal('compare', base) as OpsDoc<CompareResult>;
  const st = useSandboxStore.getState();
  const explicit = a.replications !== undefined;
  // U2-П8 (Б-840): оценка остального по скорости ЭТОЙ модели на прогоне базы — в лог, до долгой части; в вывод не идёт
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
    }, cliRepExecutor()); // U3-П12
  } catch (e) {
    return envelope('refused', meta, [issue('E_COMPARE', e instanceof Error ? e.message : String(e))]);
  }
  lastCompareTimings.compare = Date.now() - tCmp;
  const r = out.report;
  onReport?.(r); // U2-P6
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
  // U2-П7 (Б-823): метрика «по дождавшимся» — рядом потери к базе на ТЕХ ЖЕ повторах (без нового прогона) и вердикт
  // с учётом ушедших; расходится с вердиктом метрики — предупреждение. Поле `verdict` прежнее
  if (isSurvivorMetric(metric)) { // U3-П7 (Б-824): + время по метке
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
  // Б1 (сквозная 24.11): пересчёт краёв — с тем же бюджетом событий, что основное сравнение (`autoCompare` бюджет
  // главного потока не применяет); было — бюджет по умолчанию, и на большой модели после добора все сценарии
  // отбраковывались → «нет ни одного пригодного сценария», команда падала стеком
  const tFlips = Date.now();
  const flips = verdictFlips(specs, { ...runWant(a), R: out.precision.reps, metric, economics: st.economics, eventBudget: Infinity, minEffectPct, main: r, ...(a.jointBudget !== undefined ? { jointEventBudget: a.jointBudget } : {}), ...(a.variantRanges === true ? { variantNumbers: true } : {}) }); // U3-П13 (Б-741)
  lastCompareTimings.flips = Date.now() - tFlips;
  const robustness = compareRobustness(specs[0]!.net, flips);
  // ревью П1.5 (LOW): предупреждения линтера по базе — как у explain/report
  const unit = metricInCurrency(scenarioMetric(metric), specs[0]!.net.costs?.currency).unit;
  return envelope('ok', meta, [], (base.doc.warnings ?? []) as OpsIssue[], { metric, baseline: 'v0', rows, materiality, precision: out.precision, warnings, unit, robustness, single: singleOfCompare(robustness) /* U3-П1 */ });
}

/* ── directions (П3б.3) ───────────────────────────────────────────────── */

export interface DirectionsResult {
  metric: CompareMetricId;
  /** база — «только люди»; строки в порядке люди / агенты / смешанно */
  rows: Array<CompareResult['rows'][number] & { direction: DirectionId; label: string }>;
  verdict: string;
  materiality: CompareResult['materiality'];
  precision: CompareResult['precision'];
  warnings: string[];
  /** Б-425: единица `mean` / `diff` / ДИ строк — та же, что у `ops compare` (у прибыли — валюта модели). Числа те же */
  unit: string;
}

/**
 * «Только люди / только агенты / смешанно» из одной модели со смешанным пулом (`directions.ts`) — тем же сравнением,
 * что `ops compare` (база — «только люди»), вывод в общем конверте. Нет агента пула — отказ словами.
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
  /** узлы, которых коснулась правка: добавлены, убраны, изменены, их выходы или люди на них */
  affectedNodes: string[];
  /**
   * Б-16: метрики `ops compare`, которые правка МОЖЕТ сдвинуть, — без прогона, по входу движка: `netHash` (тот же, что
   * `meta.netHash` у run) у версий разный — время, поток, потери и прибыль (+ `appointment` у модели с записью); тот же,
   * но изменились ставки или затраты — только прибыль; иначе (подписи, отделы, метки, рычаги) — ни одной. Величину
   * сдвига даёт только прогон (`ops compare`).
   */
  affectedMetrics: CompareMetricId[];
  /** Б-16: почему эти метрики — словами, с хэшами входа движка */
  metricsWhy: string;
  netHash: [string, string];
  diff: SemanticDiff;
}

/** Б-16: деньги, не физика — вне входа движка, но в прибыли (ФОТ по ставкам, затраты) */
const MONEY_FIELDS: ReadonlySet<string> = new Set(['rate', 'costs']);
/** Б-284: доход ролей и людей (раздел «Мотивация ролей») — только заданный, по id; порядок ключей не важен */
const incomeKey = (n: SandboxNet): string => canonicalJson({
  d: (n.departments ?? []).filter((x) => x.income !== undefined).map((x) => [x.id, x.income]),
  r: (n.resources ?? []).filter((x) => x.income !== undefined).map((x) => [x.id, x.income]),
});
/** Б-284: цена часа ожидания — деньги ожидания в разделах «Отделы» и «Мотивация ролей» */
const waitPriceKey = (n: SandboxNet): string => canonicalJson(n.costs?.waitPerHour ?? null);
/**
 * Б-293: единица времени (`costs.unitsPerWeek`) — «в неделю» / «в месяц» разделов «Отделы» и «Мотивация ролей»
 * (передачи, деньги ожидания, сдельная часть); прибыль за окно от неё не зависит (`evaluateRunEconomics` её не читает)
 */
const unitsKey = (n: SandboxNet): string => canonicalJson(n.costs?.unitsPerWeek ?? null);
/** Б-293: затраты без единицы времени — их правка сдвигает прибыль. Б-426: и без валюты — она только подпись */
const costsNoUnitsKey = (n: SandboxNet): string => {
  const { unitsPerWeek: _u, currency: _c, ...rest } = n.costs ?? {};
  return canonicalJson(rest);
};
/** Б-426: валюта таблицы цен (`costs.currency`) — подпись денег; числа прогона и прибыли от неё не зависят */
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
  // ключ ребра — тот же, что у `semanticDiff` (`key` ребра или «откуда→куда#n»): хозяин ребра — задетый узел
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
  // ревью П1.5 (MED): люди → шаги их навыков (в обеих версиях), источник → входной шаг, метка числа → хозяин пути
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
  // Б-16: вход движка тот же — числа прогона (время, поток, потери) те же бит-в-бит при тех же сиде, R и окне
  const netHash: [string, string] = [hashNetwork(toNetworkCfg(la.net)), hashNetwork(toNetworkCfg(lb.net))];
  // Б-293: правка одной единицы времени (costs.unitsPerWeek) — не деньги прибыли
  const money = [...d.nodes.changed, ...d.people.changed, ...d.other].some((c) => MONEY_FIELDS.has(c.field)
    && !(c.field === 'costs' && costsNoUnitsKey(la.net) === costsNoUnitsKey(lb.net)));
  // Б-284: деньги разделов отчёта, которые не метрики compare: доход ролей, цена часа ожидания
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
  /** П3/П9: то же, что `ops explain` `robustness` (разделы «На чём держится вывод», «Что измерить дальше»); null — торнадо отказано */
  robustness: Robustness | null;
  /** П10: отделы и передачи между ними (раздел «Отделы и передачи между ними») — только у модели с `departments` */
  departments?: DepartmentsResult;
  /** Б-175: то же, что у explain (раздел «Мотивация ролей»); в обезличенном отчёте id и подписи людей — «Сотрудник N» */
  motivation?: MotivationResult;
  /** Б-395: только с `--levers` — карточка «что изменить» из рычагов модели (та же, что у `ops optimize` с теми же флагами) */
  leverCard?: LeverCard;
  /** Б-394: только с `--presence-gap` — цена недобора присутствия ролей (второй прогон на роль; НОВОЕ число, прежние не меняются) */
  presenceGap?: PresenceGapResult;
  /**
   * Б-40: только с `--vs вариант.json` — решение «вариант против базы» тем же сравнением, что `ops compare` (те же R,
   * сид, окно, `--metric`, `--min-effect`), и на чём оно держится (переворот вердикта по вилкам меток базы). В отчёте —
   * разделы «Решение» и «На чём держится вывод» / «Что измерить дальше» — о решении; итог модели — строкой там же.
   */
  decision?: ReportDecision;
  /** U3-П1 (этап 7): деньги прогона — интервал по повторам и по вилкам цен, источник каждой цены; только когда суммы печатаются */
  money?: MoneyTrust;
  /**
   * U3-П1 (Б-700): только с --vs — ценность информации по решению (база против варианта), раздел «Что измерить
   * дальше»; вне `decision`, чтобы `decision` оставался бит-в-бит тем же, что у `ops compare`
   */
  decisionVoi?: VoiReport;
  /** U3-П1 (Б-700): почему ценность информации по решению не посчитана — тогда «что измерить» по размаху с пометкой */
  decisionVoiFallback?: string;
}

/** Б-40: решение отчёта — вариант против базы (`ops report --vs`) */
export interface ReportDecision {
  /** файлы (имена) базы и варианта — подписи строк сравнения */
  baseline: string;
  variant: string;
  metric: CompareMetricId;
  unit: string;
  /** строка варианта — та же, что `ops compare` `rows[1]` (вердикт с порогом существенности) */
  row: CompareResult['rows'][number];
  baseMean: number;
  /** вывод словами — строка раздела «Решение» */
  text: string;
  /** «лучше» — вариант; «хуже» — база; иначе (неразличимо, не существенно, не посчитано) — рекомендации нет */
  recommended: string | null;
  materiality: CompareResult['materiality'];
  precision: CompareResult['precision'];
  /** переворот вердикта (kind `compare`) — то же, что `ops compare` `robustness` */
  robustness: Robustness;
  /** U3-П1: держится ли решение на одном допущении — то же, что `ops compare` `single` */
  single: SingleAssumption;
}

/**
 * U3-П1 (Б-700): ценность информации для решения отчёта `--vs` — `valueOfInformation` по [база, вариант] с теми же
 * сидом, R, окном, метрикой и порогом, что у сравнения; цена рычага варианта — в решении по прибыли (Б-702). Объём
 * сверху (`voiCost`) больше потолка страницы собственника — не считается (причина словами).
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
    // ревью U3-П1 (M4): без цены рычага — раздел «Решение» отчёта (ops compare) её не вычитает, иначе два решения рядом
    // расходятся; решение с ценой рычага — ops readiness --voi / страница собственника
    minEffectFrom: minEffect !== undefined ? 'flag' : 'config',
  });
  return 'refused' in v ? { fallback: `отказ расчёта: ${v.refused}` } : { voi: v };
}

/** Б-40: «вариант против базы» словами — числа из `ops compare`, без нового счёта */
export function reportDecisionOf(c: CompareResult): ReportDecision {
  const b = c.rows[0]!;
  const v = c.rows[1]!;
  const label = scenarioMetric(c.metric).label;
  const ci = Number.isFinite(v.ciLo) && Number.isFinite(v.ciHi) ? ` (интервал разности ${numWord(v.ciLo)}…${numWord(v.ciHi)})` : '';
  const recommended = v.verdict === 'better' ? `«${v.file}» (вариант)` : v.verdict === 'worse' ? `оставить «${b.file}» (вариант хуже)` : null;
  const text = `«${v.file}» против «${b.file}» по метрике «${label}» (${c.unit}): ${verdictWord(v.verdict as MaterialVerdict)} — база ${numWord(b.mean)}, вариант ${numWord(v.mean)}, разность ${numWord(v.diff)}${ci}; ${c.materiality.text}; повторов ${c.precision.reps}${c.precision.met ? '' : ` — ${c.precision.note}`}.`;
  return { baseline: b.file, variant: v.file, metric: c.metric, unit: c.unit, row: v, baseMean: b.mean, text, recommended, materiality: c.materiality, precision: c.precision, robustness: c.robustness, single: c.single };
}

/** Отчёт на страницу — тот же вход, что панель «Отчёт» (`onePagerFromRun`); дата — только явная (выход бит-в-бит). */
export async function opsReport(text: string, file: string, a: OpsRunArgs & { date?: string; names?: boolean }, vs?: { text: string; file: string }): Promise<OpsDoc<ReportResult>> {
  // Б-40: --metric — только с --vs (метрика сравнения); проверка до прогона
  if (vs !== undefined && a.metric !== undefined && !(COMPARE_METRICS as readonly string[]).includes(a.metric)) {
    return envelope('error', opsMeta('report', { file: basename(file) }), [issue('E_ARGS', `--metric: ${COMPARE_METRICS.join(' | ')}, получено «${a.metric}»`)]) as OpsDoc<ReportResult>;
  }
  const run = await opsRunScene(text, file, { ...a, full: false }, { lintGate: true, departmentsLog: true });
  if (run.code !== 0) return fromRunRefusal('report', run) as OpsDoc<ReportResult>;
  // состояние прогона базы — снимок: сравнение ниже (Б-40) прогоняет базу ещё раз через хранилище
  const st = useSandboxStore.getState();
  const w = runWant(a);
  // Б-40: решение «вариант против базы» — тем же `opsCompare`, что `ops compare <база> <вариант>`; отказ сравнения —
  // отказ отчёта (с теми же находками: вариант не читается, не проходит линтер, метрика не к модели)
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
  // U3-П1 (этап 7, критерий 3): деньги — с интервалом (повторы, вилки цен) и источником каждой цены; тем же повторам
  const mt = input0.money !== null && st.result !== null ? moneyTrust(st.net, st.result.ctx.reps, w.warmup) : null;
  const meta = opsMeta('report', { ...run.doc.meta, tool: 'ops report', ...(decision !== null ? { vs: decision.variant, metric: decision.metric } : {}) });
  // П3/П9: на чём держится вывод и что измерить (торнадо по вилкам + разброс входа) и воспроизводимость в подвале
  const { robustness: rob0, rep: rep0 } = modelRobustnessOf(st.net, w, st.replications);
  // U2-П7 (Б-820): «Главное» по чувствительности — то же правило, что у explain (рычаг торнадо сильнее затора)
  const top0 = tornadoTop(rep0);
  const mf0 = mainFactorOf(st.net, st.result!.agreement.bySeries ?? null, top0 === null ? null : leverOf(top0), rep0.entries.map(leverOf), input0.headline);
  if (mf0 !== null) {
    const hl = input0.headline;
    input0.headline = [...(hl[0]?.key === 'scarce' ? [hl[0]] : []), mainFactorLine(mf0), ...hl.filter((l, i) => !(i === 0 && l.key === 'scarce'))];
  }
  // Б-40: с --vs раздел «Решение» — вердикт сравнения, «На чём держится вывод» / «Что измерить дальше» — о решении
  // (переворот вердикта по вилкам); итог модели — последней строкой «держится». Без --vs — бит-в-бит прежний отчёт
  const decLines0 = decision === null ? null : robustnessLines(decision.robustness);
  // U3-П1 (Б-700): «что измерить дальше» о решении — по ценности информации (тот же расчёт, что ops readiness --voi),
  // под тем же потолком объёма, что у страницы собственника; дорого или отказ — прежний порядок по размаху с пометкой
  const voiR = decision === null || vs === undefined ? null : await reportVoiOf(st.net, { text, file }, vs, decision, w, st.result!.replications, a.minEffect);
  const decLines = decLines0 === null || voiR === null ? decLines0 : {
    holds: decLines0.holds,
    // строка «держится на одном допущении» VOI (вилки ±25 % по умолчанию) — не здесь: о решении она уже сказана в «На чём
    // держится вывод» по вилкам меток (ревью M4: две разные строки рядом противоречили бы)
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
    ...(mt !== null ? { moneyTrust: moneyTrustLines(mt) } : {}), // U3-П1
    ...(decision !== null ? { singleAssumption: `${decision.single.text}.` } : {}), // U3-П1
  };
  // П1.6: метки — с сети, которую прочитал прогон (та же, что в отчёте); раздел — в конце, Markdown — тем же текстом
  // обезличенный отчёт: те же замены имён, что в остальных разделах (в заметках источников бывают имена людей)
  const A = input.anonymize ? anonymizer(input.people, input.steps) : (t: string): string => t;
  const labels = reportLabelsFor(st.net, input);
  const sec = labelsSection(labels);
  // П10: отделы — раздел перед «Откуда числа»; люди — под теми же псевдонимами, что в остальном отчёте
  // Б-175: мотивация ролей — раздел после «Отделов» (только когда есть что сказать). Б-205: общий модуль с панелью
  const who = reportWho(st.net, input);
  const dm = departmentsAndMotivation(st.net, { ...w, replications: st.result!.replications });
  const dep0 = dm?.dep ?? null;
  const mot0 = dm?.mot ?? null;
  const ds = dm === null ? null : departmentSections(st.net, dm.dep, dm.mot, who, A);
  const depSec: OnePagerSection | null = ds?.dep ?? null;
  const motSec: OnePagerSection | null = ds?.mot ?? null;
  const depMd = depSec === null ? [] : sectionMarkdown(depSec, false);
  const motMd = motSec === null ? [] : sectionMarkdown(motSec, true);
  // Б-394: цена недобора присутствия ролей — только с --presence-gap (второй прогон на роль с недобором, те же сид,
  // повторы, окно); раздел — после «Мотивации». Без флага отчёт бит-в-бит прежний; без отделов — раздел говорит это
  const pg0: PresenceGapResult | null = a.presenceGap !== true ? null : dm === null ? null : presenceGapRun(st.net, dm.dep, { ...w, replications: st.result!.replications });
  const pgSec: OnePagerSection | null = a.presenceGap !== true ? null : pg0 === null
    ? { title: 'Цена недобора присутствия ролей (второй прогон)', lines: ['Нет данных: отделов (ролей) в модели нет — net.departments; требования присутствия задаются в departments[].requires.presence'] }
    : presenceGapSection(pg0, who, A);
  const pgMd = pgSec === null ? [] : sectionMarkdown(pgSec, true);
  // Б-395: «что изменить» из рычагов модели — только с --levers: тот же перебор и та же карточка, что `ops optimize`
  // с теми же флагами (сид, R, окно); раздел — перед «Откуда числа». Без флага отчёт бит-в-бит прежний
  const lv = a.reportLevers === true ? await reportLeversOf(text, file, a, st.net) : null;
  // обезличивание (подписи рычагов с именами) — общим путём `anonymizeRunDoc` по всему конверту, ниже
  const levSec: OnePagerSection | null = lv === null ? null : { title: lv.title, lines: lv.lines };
  const levMd = levSec === null ? [] : sectionMarkdown(levSec, false);
  const markdown = [onePagerMarkdown(input).replace(/\n+$/, ''), '', ...depMd, ...motMd, ...pgMd, ...levMd, ...sectionMarkdown(sec, true)].join('\n');
  // обезличенный отчёт: те же замены имён и в JSON устойчивости (пути и тексты)
  // (обход, а не JSON-круг: NaN «нет данных» должен дойти до конверта, а не стать null)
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
    ...(mt !== null ? { money: mapStr(mt) as MoneyTrust } : {}), // U3-П1
    ...(voiR !== null ? ('voi' in voiR ? { decisionVoi: mapStr(voiR.voi) as VoiReport } : { decisionVoiFallback: voiR.fallback }) : {}), // U3-П1 (Б-700)
  });
  // ревью П10/Б-175 (MEDIUM): обезличенный отчёт — каждая строка конверта (тексты линтера и прогона в warnings[]
  // несли подпись человека), общим путём, а не по разделам
  if (!input.anonymize) return doc;
  return anonymizeRunDoc(st.net, doc);
}

/**
 * Б-395: раздел «Что изменить — рычаги модели» отчёта — карточка `leverCard` по перебору `opsOptimizeRun` (тот же, что
 * `ops optimize`). Рычагов нет или перебор отказан — раздел говорит это словами, плюс предупреждение в конверте.
 */
async function reportLeversOf(text: string, file: string, a: OpsRunArgs, net: SandboxNet): Promise<{ title: string; lines: string[]; card?: LeverCard; warning?: OpsIssue }> {
  // Б-450: одна сборка раздела с панелью «Отчёт» — `logic/report-levers.ts`; здесь только перебор и предупреждение
  const got = (net.levers ?? []).length === 0 ? null : await opsOptimizeRun(text, file, a);
  const r = reportLeversSection(net, got);
  return {
    title: r.title, lines: r.lines, ...(r.card !== undefined ? { card: r.card } : {}),
    ...(r.refusal !== undefined ? { warning: warnIssue('E_LEVERS', `--levers: ${r.refusal.text}`, r.refusal.path) } : {}),
  };
}

/* ── visits (Б-304) ───────────────────────────────────────────────────── */

export interface VisitsResult {
  /** CSV журнала — только при `--out -` (иначе он в файле `out`) */
  csv?: string;
  out?: string;
  /** повторов прогона (фактически посчитанных: добор, как у `ops run` / вкладки «Отделы») */
  replications: number;
  /** один повтор (с 1) — `--rep`; null — все повторы, колонка «повтор» первой */
  rep: number | null;
  columns: string[];
  /** визитов: законченных в окне и не законченных к концу окна (по всем выгруженным повторам) */
  visits: number;
  openAtEnd: number;
  anonymized: boolean;
}

/**
 * Б-304: журнал визитов МОДЕЛИ в CSV — то, что кнопка «⤓ Журнал визитов CSV» вкладки «Отделы», но из командной строки
 * и по ВСЕМ повторам прогона (`modelLogCsv { full }` каждого повтора, колонка «повтор» первой); `--rep k` — один повтор
 * в формате, который читают `ops log` / `ops backtest`. Повторы — те же, что у прогона схемы (тот же путь, что
 * `ops report`: линтер, добор точности; `--R` — ровно R). По умолчанию без имён (как отчёт), `--names` — с именами.
 * Метаданные (сид, окно, повторы, хэш модели) — в конверте; CSV — в файл `--out` (при `--out -` — в `result.csv`).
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
  /** число из журнала (оценка журнала относится к этому числу) */
  fromLog: boolean;
  /** число входит в «минимум для уверенного ответа» (время шага или поток) */
  core: boolean;
  /** core-число по замеру или журналу */
  ok: boolean;
  note?: string;
}

export interface ReadinessResult {
  /** правило «минимум для уверенного ответа»: время каждого шага и поток — по замеру или журналу */
  confident: boolean;
  missing: Array<{ path: string; why: string }>;
  /** что влияет на ответ, но правилом не проверяется (дороги, профиль класса) — «уверенно» к этому не относится */
  unchecked: Array<{ path: string; why: string }>;
  /** доля чисел модели с меткой «замер» (в т. ч. из журнала), 0…1; по всем числам, которые модель читает */
  index: number;
  coreIndex: number;
  counts: Record<'measured' | 'interview' | 'assumed' | 'gap' | 'none', number>;
  params: ReadinessParam[];
  assumptions: Assumption[];
  /**
   * U3-П2 (Б-701): числа модели, которые движок НЕ читает (cv входа при профиле, люди шага пула/смен, доля типа со своим
   * профилем), — с причиной и значением. Есть только когда такие числа есть (иначе вывод прежний до бита).
   */
  unread?: Array<{ path: string; value: number | undefined; why: string; tag: ParamTag | null }>;
}

/**
 * Ядро правила: поток на входе, время каждого шага и (ревью П1.5, HIGH) своё время класса заявок — движок берёт его
 * на ВСЕХ шагах вместо времени шага (`sandbox.ts` serviceMean класса), иначе «уверенно» при условном времени класса.
 */
// W4b (М4): и присутствие человека в смене, где расписание его задаёт, — на private reference case «никого нет в смене» = 92 % ожидания
const isCore = (net: SandboxNet, p: string): boolean => p === 'source.lambda'
  || net.stations.some((s) => p === `${s.id}.serviceMean`)
  || /^person\.[^.]+\.presence$/.test(p)
  || (net.source.classes ?? []).some((c) => p === `class.${c.id}.serviceMean`)
  // Б-17 (U1 П3): время в пути дороги и поток класса по своему профилю — та же роль, что время шага и поток входа
  || (net.transits ?? []).some((t) => p === `${t.id}.meanTime`)
  || (net.source.classes ?? []).some((c) => c.profile !== undefined && p === `class.${c.id}.lambda`);

/** Без прогона: метки и журнал (`originOf`) — те же, что значки «откуда число» на экране. */
export function opsReadiness(text: string, file: string): OpsDoc<ReadinessResult> {
  const meta = opsMeta('readiness', { file: basename(file) });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  meta['input'] = l.input;
  const net = l.net;
  const paths = markablePaths(net);
  // при профиле прихода λ движок не читает, но метка λ — о масштабе профиля: поток проверяется по ней
  if (net.source.profile !== undefined && !paths.includes('source.lambda')) paths.push('source.lambda');
  const params: ReadinessParam[] = paths.map((p) => {
    const o = originOf(net, p);
    const core = isCore(net, p);
    const measured = o.tag === 'measured';
    return {
      path: p, value: o.value, tag: o.tag ?? null, tagLabel: o.tag === undefined ? 'без метки' : TAG_LABEL[o.tag],
      confidence: o.confidence, fromLog: o.journal !== undefined, core, ok: !core || measured,
      ...(o.staleNote !== undefined ? { note: o.staleNote } : unreadNumber(net, p) ? { note: 'при профиле прихода λ — масштаб профиля' } : {}),
    };
  });
  const personName = (id: string): string => (net.resources ?? []).find((r) => r.id === id)?.label?.trim() || id;
  const why = (x: ReadinessParam): string => {
    const what = x.path === 'source.lambda' ? 'поток на входе'
      : /^class\..+\.lambda$/.test(x.path) ? `поток класса «${x.path.slice('class.'.length, -'.lambda'.length)}» (профиль по часам)`
      : x.path.endsWith('.meanTime') ? `время в пути «${((id) => net.transits?.find((t) => t.id === id)?.label?.trim() || id)(x.path.slice(0, -'.meanTime'.length))}»`
      : x.path.startsWith('class.') ? `своё время класса «${x.path.slice('class.'.length, -'.serviceMean'.length)}»`
        : x.path.startsWith('person.') ? `присутствие в смене «${personName(x.path.slice('person.'.length, -'.presence'.length))}»`
        : `время шага «${x.path.slice(0, -'.serviceMean'.length)}»`;
    return `${what}: ${x.tagLabel}${x.note !== undefined ? ` (${x.note})` : ''} — нужен замер или журнал`;
  };
  const missing = params.filter((x) => !x.ok).map((x) => ({ path: x.path, why: why(x) }));
  const counts = { measured: 0, interview: 0, assumed: 0, gap: 0, none: 0 };
  for (const x of params) counts[x.tag ?? 'none']++;
  const core = params.filter((x) => x.core);
  // ревью П1.5 (MED): что правило не проверяет — сказано, а не умолчано (иначе «уверенно» звучит и про это).
  // Б-17 (U1 П3): время в пути дорог и поток класса по профилю теперь числа меток и входят в ядро правила
  const unchecked = [
    // W4b (М4): часы смен людей пула — метки у расписания нет; «никого нет в смене» прогон называет, а правило — нет
    ...(net.resources ?? []).filter((r) => r.staffing !== undefined).map((r) => ({ path: `/model/resources/${r.id}/staffing`, why: `смены «${personName(r.id)}» (часы по неделе) — метки у расписания нет, правило его не проверяет` })),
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
  // U3-П2 (Б-701): мёртвые числа — сказать, а не молчать; помеченное мёртвое число — ещё и предупреждение (метку ставили
  // в расчёте, что число действует)
  const unread = unreadPaths(net).map((u) => ({ path: u.path, value: paramValue(net, u.path), why: u.why, tag: tagOf(net, u.path) ?? null }));
  if (unread.length > 0) res.unread = unread;
  const warnings: OpsIssue[] = [
    ...missing.map((m): OpsIssue => ({ code: 'R001_NOT_CONFIDENT', level: 'warn', path: `/parameters/${m.path}`, paramId: m.path, text: m.why, hint: 'замерьте или загрузите журнал (ops log); до тех пор ответ — оценка, а не вывод' })),
    ...unchecked.map((u): OpsIssue => ({ code: 'R002_NOT_CHECKED', level: 'warn', path: u.path, text: u.why, hint: 'сверьте это число с замером вручную' })),
    // U3-П2 (Б-701)
    ...unread.filter((u) => u.tag !== null).map((u): OpsIssue => ({ code: 'R003_UNREAD_MARKED', level: 'warn', path: `/parameters/${u.path}`, paramId: u.path, text: `число «${u.path}» помечено, но ${u.why}`, hint: 'метка у мёртвого числа ни на что не влияет — снимите её или поменяйте модель так, чтобы число действовало' })),
  ];
  return envelope('ok', meta, [], warnings, res);
}

export type { LintIssue };
