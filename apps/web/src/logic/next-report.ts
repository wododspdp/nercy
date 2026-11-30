/**
 * "Where are we" report of the founder's-agent loop (`ops next`, docs/agent/INTERFACE.md, docs/agent/next.md).
 *
 * A PURE function over outputs that already exist: lint (`ops validate`), readiness (and `readiness --voi` when it
 * was computed), `ops agent-fit`, `ops explain` (without the tornado) and `ops backtest` (when a journal is given).
 * Nothing here runs the engine and nothing invents a number: every number in `sticksOut[].numbers` is copied from one
 * of those outputs together with its interval and a source path; the completeness score is a documented,
 * deterministic formula over counts and marks of the model (docs/agent/next.md).
 *
 * The UI ("picture" mode) and the MCP server reuse `buildNextReport` and its types.
 */
import type { SandboxNet } from './sandbox.js';
import { SANDBOX_SINK } from './sandbox.js';
import type { AgentFitReport, Band, Delta, ProcessGain, StepFit } from './agent-fit.js';
import { reaches } from './agent-fit.js';
import type { VoiReport } from './voi.js';
import type { BacktestReport } from './backtest.js';
import type { ReadinessResult, ExplainResult, LintIssue } from '../cli/ops-more.js';
import type { ParamTag } from './param-marks.js';
import { getLang, numLocale, tr } from '@ops/core';

/* ── types (shared with the UI and MCP) ────────────────────────────────── */

export type NextPartId = 'boundaries' | 'flow' | 'numbers' | 'exceptions' | 'validation';

/** one check inside a part: score 0..1 and why, in words */
export interface NextCheck { id: string; label: string; score: number; why: string }

export interface NextPart {
  id: NextPartId;
  label: string;
  /** 0..100, rounded: 100 × mean of the checks */
  score: number;
  /** weight of the part in the total (the weights sum to 100) */
  weight: number;
  why: string;
  checks: NextCheck[];
}

export interface NextCompleteness { score: number; parts: NextPart[]; formula: string }

/**
 * A number of a finding: the canonical `provNum` form (contract/output.schema.json `$defs/provNum`) plus a unit.
 * `ci` — the interval of the output it was copied from; `point` — a legitimate point (an input share, a count).
 */
export interface NextNumber {
  value: number;
  ci?: { lo: number; hi: number };
  point?: 'input' | 'count';
  unit: string;
  source: { kind: 'computed' | 'input'; from: string };
}

export type StickOutKind = 'bottleneck' | 'queue-moves' | 'exception-cost' | 'overproduction' | 'formalize-first' | 'other';

export interface StickOut {
  kind: StickOutKind;
  step?: string;
  text: string;
  numbers: NextNumber[];
  /** the step's key numbers are not measured — the finding is a hypothesis (agent-fit `hypothesis`) */
  hypothesis: boolean;
}

export type HowToGet = 'ask' | 'export' | 'measure' | 'observe';

export interface MissingItem {
  /** stable key: a model number path (`source.lambda`, `CUT.serviceMean`) or a structural key (`inputKind:CUT`, `log`, `money`, `exceptions`) */
  key: string;
  what: string;
  why: string;
  /** from `ops readiness --voi` (EVPPI — expected loss of deciding without the measurement); absent — VOI was not computed */
  valueOfInformation?: { evppi: number; evppiRel: number | null; switchShare: number; unit: string; source: string };
  howToGet: HowToGet;
  askFounder?: string;
  unlocks: string[];
}

export interface LockedClaim { claimId: string; claim: string; needs: string[] }

export interface Quest { title: string; steps: string[]; command?: string }

/** passthrough of the package's parameter marks (contract/package.schema.json `parameterMark.status`) */
export interface GapStatus { path: string; status: string; source: string; confidence: string; question?: string; askWhom?: string }

/** what each input was: `ok`, `not-run` (not requested / no journal) or a refusal in words */
export interface NextInputs { validate: string; readiness: string; agentFit: string; explain: string; voi: string; backtest: string }

export interface NextReport {
  file: string;
  completeness: NextCompleteness;
  sticksOut: StickOut[];
  missing: MissingItem[];
  locked: LockedClaim[];
  quests: Quest[];
  gaps: GapStatus[];
  inputs: NextInputs;
  /** only with --log: the backtest rows as `ops backtest` gives them (what matched and what did not), or the refusal */
  backtest?: NextBacktest;
  text: string[];
}

/** the check against the past inside `ops next --log`: the same rows and notes as `ops backtest` */
export type NextBacktest =
  | { log: string; verdict: BacktestReport['verdict']; matched: number; total: number; tolPct: number; rows: BacktestReport['rows']; notes: string[] }
  | { log: string; refused: string };

/** the package view the report needs (null for a 0.x designer file) */
export interface NextPackageView {
  timeUnit: string | null;
  parameters: Record<string, { status?: string; source?: string; confidence?: string; question?: string; askWhom?: string; statements?: PackageStatement[]; note?: string }>;
  informalPaths: number;
  /** the informal paths themselves (absent in older callers — then only the count is known) */
  informal?: Array<{ id: string; description: string; decision: string }>;
  /** `assumptions[]`: which paths each one documents (class arrival profiles are documented here, contract/recipes.md) */
  assumptions?: Array<{ id: string; paths: string[]; origin?: string }>;
}

/** one version of a number in a `conflict` mark (contract/package.schema.json `statements`) */
export interface PackageStatement { value?: { kind?: string; value?: number; min?: number; likely?: number; max?: number }; claimType?: string; who?: string }

type Refused = { refused: string };
export interface NextInput {
  /** model file name as given (basename) */
  file: string;
  /** how the agent re-runs the report (workspace dir or model file) — goes into quest commands */
  target: string;
  net: SandboxNet;
  pkg: NextPackageView | null;
  lint: { errors: readonly LintIssue[]; warnings: readonly LintIssue[] };
  readiness: ReadinessResult;
  agentFit: AgentFitReport | Refused;
  explain: ExplainResult | Refused | null;
  /** null — `--voi` was not requested */
  voi: VoiReport | Refused | null;
  /** null — no journal was given */
  backtest: { report: BacktestReport; log: string } | (Refused & { log: string }) | null;
}

/* ── the formula (docs/agent/next.md) ──────────────────────────────────── */

/** weights of the parts (sum 100) — a choice of the method, printed in the output */
export const NEXT_WEIGHTS: Readonly<Record<NextPartId, number>> = { boundaries: 15, flow: 20, numbers: 35, exceptions: 10, validation: 20 };

/** credit of a number by its mark: measured (incl. journal) 1, interview 0.5, assumed 0.2, gap / no mark 0 */
export const NUMBER_CREDIT: Readonly<Record<ParamTag | 'none', number>> = { measured: 1, interview: 0.5, assumed: 0.2, gap: 0, none: 0 };
/** a core number (step time, entry flow, presence — readiness `core`) weighs this many times more */
export const CORE_WEIGHT = 2;

export const NEXT_FORMULA = 'score = Σ weight·part / 100; part = 100 × mean(checks); weights: boundaries 15, flow 20, numbers 35, exceptions 10, validation 20; '
  + 'numbers = Σ w·credit / Σ w over readiness params (credit: measured 1, interview 0.5, assumed 0.2, gap/none 0; w = 2 for core numbers, 1 otherwise) — docs/agent/next.md';

const PART_LABEL: Record<NextPartId, string> = {
  boundaries: 'границы шагов', flow: 'поток', numbers: 'числа', exceptions: 'исключения', validation: 'проверка',
};
const PART_LABEL_EN: Record<NextPartId, string> = {
  boundaries: 'step boundaries', flow: 'flow', numbers: 'numbers', exceptions: 'exceptions', validation: 'validation',
};
const partLabel = (id: NextPartId): string => (getLang() === 'en' ? PART_LABEL_EN : PART_LABEL)[id];

/** the backtest verdict is a stable value of the output ('похоже' / 'частично' / …); only its word in the text is translated */
const verdictWord = (v: string): string => tr(v, v === 'похоже' ? 'matches' : v === 'частично' ? 'partly matches' : v === 'не похоже' ? 'does not match' : v === 'нечего сверять' ? 'nothing to compare' : v);

/* ── helpers ───────────────────────────────────────────────────────────── */

const fmt = (x: number): string => {
  const a = Math.abs(x);
  const d = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  return Number(x.toFixed(d)).toLocaleString(numLocale(), { maximumFractionDigits: d });
};
const pct = (x: number): string => `${fmt(x * 100)} %`;
const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const isRefused = (x: unknown): x is Refused => typeof x === 'object' && x !== null && 'refused' in x;

const stationLabel = (net: SandboxNet, id: string): string => {
  if (id === SANDBOX_SINK) return tr('выход', 'exit');
  const s = net.stations.find((x) => x.id === id);
  return s?.label?.trim() || (net.transits ?? []).find((t) => t.id === id)?.label?.trim() || id;
};
const named = (net: SandboxNet, id: string): string => q(stationLabel(net, id));
/** a quoted name: «…» in Russian, "…" in English */
const q = (s: string): string => tr(`«${s}»`, `"${s}"`);

const bandNum = (b: Band, unit: string, from: string): NextNumber => ({ value: b.value, ci: { lo: b.lo, hi: b.hi }, unit, source: { kind: 'computed', from } });
const deltaNum = (d: Delta, unit: string, from: string): NextNumber => bandNum(d, unit, from);
const bandText = (b: Band, unit = ''): string => `${fmt(b.value)} [${fmt(b.lo)}; ${fmt(b.hi)}]${unit !== '' ? ` ${unit}` : ''}`;
const signed = (b: Band, unit = ''): string => `${b.value > 0 ? '+' : ''}${bandText(b, unit)}`;

/* ── package facts the outputs do not carry: conflicts, documented profiles, exceptions by class ─────── */

/** a `conflict` mark with its statements, in words ("основатель говорит 1 ч; данные (…) показывают 0,85 ч"); null — no conflict */
export function conflictOf(pkg: NextPackageView | null, path: string, unit: string): { text: string; ask: string } | null {
  const m = pkg?.parameters[path];
  if (m?.status !== 'conflict' || (m.statements ?? []).length === 0) return null;
  const u = /\.(serviceMean|meanTime)$/.test(path) ? ` ${unit}` : '';
  const val = (v: PackageStatement['value']): string => v === undefined ? '?'
    : v.kind === 'point' && v.value !== undefined ? `${fmt(v.value)}${u}`
      : v.likely !== undefined ? `${v.min !== undefined ? `${fmt(v.min)}…` : ''}${fmt(v.likely)}${v.max !== undefined ? `…${fmt(v.max)}` : ''}${u}` : tr('распределение', 'a distribution');
  const one = (s: PackageStatement): string => {
    const who = s.who !== undefined && s.who.trim() !== '' ? s.who.trim() : null;
    const by = who !== null ? ` (${who})` : '';
    if (s.claimType === 'seen_in_data') return tr(`данные${by} показывают ${val(s.value)}`, `the data${by} show ${val(s.value)}`);
    if (s.claimType === 'measured') return tr(`замер${by}: ${val(s.value)}`, `a measurement${by}: ${val(s.value)}`);
    if (s.claimType === 'document') return tr(`документ${by}: ${val(s.value)}`, `a document${by}: ${val(s.value)}`);
    return tr(`${who ?? 'со слов'} говорит ${val(s.value)}`, `${who ?? 'someone'} says ${val(s.value)}`);
  };
  const text = m.statements!.map(one).join('; ');
  return { text, ask: `${text.charAt(0).toUpperCase()}${text.slice(1)}${tr(' — что верно?', ': which is right?')}${typeof m.note === 'string' && m.note.trim() !== '' ? ` (${m.note.trim()})` : ''}` };
}

/**
 * A class arrival flow by its own profile (`class.<id>.lambda`) without a mark, documented in `assumptions[]` as the
 * recipes say: an assumption whose `paths` name the class flow (`class.<id>.lambda` / `class.<id>.profile`) or the entry
 * flow as a whole (`source.lambda` / `source.profile` — the class flows are its parts). Returns that assumption.
 */
export function documentedProfile(pkg: NextPackageView | null, path: string): { id: string; origin?: string } | null {
  const m = /^class\.(.+)\.lambda$/.exec(path);
  if (m === null || pkg === null) return null;
  const covers = new Set([path, `class.${m[1]!}.profile`, 'source.lambda', 'source.profile']);
  const a = (pkg.assumptions ?? []).find((x) => x.paths.some((p) => covers.has(p)));
  return a === undefined ? null : { id: a.id, ...(a.origin !== undefined ? { origin: a.origin } : {}) };
}

/** exceptions the model already makes visible by data: class-specific routes, preemption, a more important class */
export function classExceptions(net: SandboxNet): { routes: number; preemption: number; priority: number } {
  const routes = net.stations.reduce((a, s) => a + s.out.filter((e) => e.probByClass !== undefined || e.classes !== undefined).length, 0);
  const preemption = net.stations.filter((s) => s.preemption !== undefined).length;
  const pr = (net.source.classes ?? []).map((c) => c.priority).filter((p): p is number => typeof p === 'number');
  const least = pr.length > 0 ? Math.max(...pr) : 0;
  const priority = new Set(pr).size >= 2 ? pr.filter((p) => p < least).length : 0;
  return { routes, preemption, priority };
}

/** the step's main delta for the report: the one the gain was judged by (`via`), lead time by default */
function mainDelta(g: ProcessGain): { d: Delta; what: string; unitKind: 'time' | 'flow' | 'share' } {
  if (g.via === 'throughput') return { d: g.throughput, what: tr('поток на выходе', 'output flow'), unitKind: 'flow' };
  if (g.via === 'loss') return { d: g.loss, what: tr('доля потерь', 'loss share'), unitKind: 'share' };
  return { d: g.lead, what: tr('время прохода', 'lead time'), unitKind: 'time' };
}

/* ── completeness ──────────────────────────────────────────────────────── */

function check(id: string, label: string, score: number, why: string): NextCheck {
  return { id, label, score: Math.max(0, Math.min(1, score)), why };
}

function part(id: NextPartId, checks: NextCheck[]): NextPart {
  const s = mean(checks.map((c) => c.score));
  const weak = checks.filter((c) => c.score < 1);
  return {
    id, label: partLabel(id), score: Math.round(100 * s), weight: NEXT_WEIGHTS[id], checks,
    why: weak.length === 0 ? tr('всё на месте', 'all in place') : weak.map((c) => c.why).join('; '),
  };
}

function boundariesPart(net: SandboxNet, af: AgentFitReport | Refused): NextPart {
  const st = net.stations;
  const labelled = st.filter((s) => (s.label?.trim() ?? '') !== '' && s.label!.trim() !== s.id);
  const inputKind = st.filter((s) => s.agentFit?.inputKind !== undefined);
  const unl = st.length - labelled.length;
  const unlIds = st.filter((s) => !labelled.includes(s)).map((s) => s.id).join(', ');
  const noKind = st.length - inputKind.length;
  const checks = [
    check('labels', tr('у шагов названия словами основателя', "steps are named in the founder's words"), st.length === 0 ? 0 : labelled.length / st.length,
      labelled.length === st.length ? tr('все шаги названы', 'all steps are named') : tr(`без названия ${unl} из ${st.length} шагов (${unlIds})`, `${unl} of ${st.length} steps have no name (${unlIds})`)),
    check('input-kind', tr('названо, в каком виде приходит вход шага', "the form of each step's input is named"), st.length === 0 ? 0 : inputKind.length / st.length,
      inputKind.length === st.length ? tr('вид входа назван у всех шагов', 'the input form is named for all steps')
        : tr(`вид входа (agentFit.inputKind: digital/paper/voice/mixed) не назван у ${noKind} из ${st.length} шагов`, `the input form (agentFit.inputKind: digital/paper/voice/mixed) is not named for ${noKind} of ${st.length} steps`)),
  ];
  const exitsLabel = tr('выходы шага объяснены правилом', "a step's exits are explained by a rule");
  if (isRefused(af)) checks.push(check('exits', exitsLabel, 0, tr(`ops agent-fit не посчитан (${af.refused}) — объяснённость выходов не проверена`, `ops agent-fit was not computed (${af.refused}); exits not checked`)));
  else {
    const ok = af.steps.filter((s) => s.signals.routeByData);
    const bad = af.steps.length - ok.length;
    const badNames = af.steps.filter((s) => !s.signals.routeByData).map((s) => named(net, s.id)).join(', ');
    checks.push(check('exits', exitsLabel, af.steps.length === 0 ? 0 : ok.length / af.steps.length,
      ok.length === af.steps.length ? tr('куда уходит заявка — один выход или правило на ребре (класс/условие/окно)', 'where an item goes is one exit or a rule on the edge (class / condition / window)')
        : tr(`ветвление без правила (кто решает, куда пойдёт заявка?) у ${bad} из ${af.steps.length} шагов: ${badNames}`, `branching without a rule (who decides where the item goes?) at ${bad} of ${af.steps.length} steps: ${badNames}`)));
  }
  return part('boundaries', checks);
}

function flowPart(net: SandboxNet, rd: ReadinessResult): NextPart {
  const n = net.stations.length;
  const lam = rd.params.find((p) => p.path === 'source.lambda');
  const lamOk = lam !== undefined && lam.tag !== 'gap' && lam.value !== undefined && lam.value > 0;
  const reach = net.stations.filter((s) => reaches(net, s.id, SANDBOX_SINK));
  const size = n >= 3 ? 1 : n === 2 ? 0.5 : 0;
  const dead = net.stations.filter((s) => !reach.includes(s)).map((s) => s.id).join(', ');
  return part('flow', [
    check('arrivals', tr('описан приход заявок', 'arrivals are described'), lamOk ? 1 : 0,
      lamOk ? tr('поток на входе задан', 'the entry flow is set') : tr('поток на входе не задан (метка «не задано»)', 'the entry flow is not set (mark "not set")')),
    check('routing', tr('с каждого шага есть путь к выходу', 'every step has a path to the exit'), n === 0 ? 0 : reach.length / n,
      reach.length === n ? tr('маршрут замкнут', 'the route is closed') : tr(`шаги без пути к выходу: ${dead}`, `steps without a path to the exit: ${dead}`)),
    check('steps', tr('процесс разбит на шаги (≥ 3)', 'the process is split into steps (≥ 3)'), size,
      n >= 3 ? tr(`шагов ${n}`, `${n} steps`) : tr(`шагов ${n} — это заготовка, а не процесс: нужны хотя бы вход, работа и передача результата`, `${n} step(s): a placeholder, not a process; it needs at least an intake, the work and the hand-over of the result`)),
  ]);
}

function numbersPart(rd: ReadinessResult, pkg: NextPackageView | null): NextPart {
  let w = 0; let c = 0; let wc = 0; let cc = 0;
  // an unmarked class flow documented in assumptions[] (the recipes' way for a profile) counts as an assumption, not "no mark"
  const documented = rd.params.filter((p) => p.tag === null && documentedProfile(pkg, p.path) !== null).length;
  for (const p of rd.params) {
    const k = p.core ? CORE_WEIGHT : 1;
    const cr = NUMBER_CREDIT[p.tag ?? (documentedProfile(pkg, p.path) !== null ? 'assumed' : 'none')];
    w += k; c += k * cr;
    if (p.core) { wc += 1; cc += cr; }
  }
  const s = w === 0 ? 0 : c / w;
  const counts = rd.counts;
  const core = wc === 0 ? tr('нет', 'none') : pct(cc / wc);
  return part('numbers', [
    check('sourced', tr('у чисел есть источник, замер весит больше допущения', 'numbers have a source; a measurement weighs more than an assumption'), s,
      tr(`чисел ${rd.params.length}: замер ${counts.measured}, интервью ${counts.interview}, условно ${counts.assumed}, не задано ${counts.gap}, ${documented > 0 ? `описано в assumptions[] ${documented}, ` : ''}без метки ${counts.none - documented}; ядро (времена шагов и поток) — ${core} от полного`,
        `${rd.params.length} numbers: measured ${counts.measured}, interview ${counts.interview}, assumed ${counts.assumed}, not set ${counts.gap}, ${documented > 0 ? `described in assumptions[] ${documented}, ` : ''}no mark ${counts.none - documented}; core (step times and flow): ${core} of full`)),
  ]);
}

function exceptionsPart(net: SandboxNet, af: AgentFitReport | Refused, pkg: NextPackageView | null): NextPart {
  if (isRefused(af)) return part('exceptions', [check('described', tr('исключения описаны', 'exceptions are described'), 0, tr(`ops agent-fit не посчитан (${af.refused})`, `ops agent-fit was not computed (${af.refused})`))]);
  const ex = af.exceptions;
  const informal = pkg?.informalPaths ?? 0;
  const undecided = (pkg?.informal ?? []).filter((p) => p.decision === 'undecided').length;
  // AGENTS.md «Exceptions»: classes with their own routes, preemption and priority are exceptions made visible by data
  const byClass = classExceptions(net);
  const visible = byClass.routes + byClass.preemption + byClass.priority;
  const described = ex.routes.length > 0 || informal > 0 || visible > 0;
  // a reason is named: an informal path has its description, a class rule is the class itself; only routes can lack one
  const total = ex.routes.length + informal + visible;
  const parts = [
    ex.routes.length > 0 ? tr(`маршрутов-исключений ${ex.routes.length}`, `exception routes ${ex.routes.length}`) : '',
    informal > 0 ? tr(`неформальных путей ${informal}${undecided > 0 ? ` (без решения ${undecided})` : ''}`, `informal paths ${informal}${undecided > 0 ? ` (undecided ${undecided})` : ''}`) : '',
    byClass.routes > 0 ? tr(`маршрутов по типу заявок ${byClass.routes}`, `routes by item type ${byClass.routes}`) : '',
    byClass.priority > 0 ? tr(`типов с приоритетом ${byClass.priority}`, `types with priority ${byClass.priority}`) : '',
    byClass.preemption > 0 ? tr(`шагов с прерыванием ${byClass.preemption}`, `steps with preemption ${byClass.preemption}`) : '',
  ].filter((s) => s !== '');
  const priced = af.exceptionPrice !== null ? 1
    : ex.routes.length === 0 ? 0
    : ex.routes.filter((r) => r.kind === 'bypass' && r.tag !== null && (net.costs?.bypass?.[r.tag]?.risks ?? []).length > 0).length / ex.routes.length;
  return part('exceptions', [
    check('described', tr('исключения и обходы описаны маршрутами', 'exceptions and workarounds are described as routes'), described ? 1 : 0,
      described ? parts.join(', ') : tr('в модели нет ни одного исключения или обхода — в жизни они почти всегда есть: спросить', 'the model has no exception or workaround at all; in real life there almost always are some: ask')),
    check('reasons', tr('у исключений названа причина', 'exceptions have a named reason'), total === 0 ? 0 : 1 - ex.noReason / total,
      total === 0 ? tr('нечего проверять — исключений нет в модели', 'nothing to check: no exceptions in the model')
        : ex.noReason === 0 ? tr(`причины названы (${parts.join(', ')})`, `reasons are named (${parts.join(', ')})`)
          : tr(`без названной причины ${ex.noReason} из ${total} (маршрутов-исключений ${ex.routes.length})`, `${ex.noReason} of ${total} without a named reason (exception routes ${ex.routes.length})`)),
    check('priced', tr('исключения оценены (цена или прогон «с классом и без»)', 'exceptions are priced (a price, or a run "with and without the class")'), priced,
      af.exceptionPrice !== null ? tr(`цена класса «${af.exceptionPrice.classId}» посчитана`, `the price of class "${af.exceptionPrice.classId}" is computed`)
        : tr('цена исключений не посчитана: риски обхода в costs.bypass или ops next --exception <класс>', 'the price of exceptions is not computed: workaround risks in costs.bypass, or ops next --exception <class>')),
  ]);
}

function validationPart(lint: NextInput['lint'], bt: NextInput['backtest']): NextPart {
  const e = lint.errors.length; const w = lint.warnings.length;
  const v1 = e > 0 ? 0 : w > 0 ? 0.5 : 1;
  const btScore = bt === null || isRefused(bt) ? 0 : bt.report.verdict === 'похоже' ? 1 : bt.report.verdict === 'частично' ? 0.5 : 0;
  return part('validation', [
    check('lint', tr('модель проходит ops validate без ошибок и предупреждений', 'the model passes ops validate without errors or warnings'), v1,
      e > 0 ? tr(`ошибок ${e}: `, `${e} errors: `) + lint.errors.slice(0, 2).map((x) => x.text).join('; ')
        : w > 0 ? tr(`ошибок нет, предупреждений ${w}`, `no errors, ${w} warnings`) : tr('чисто', 'clean')),
    check('backtest', tr('модель сверена с прошлым (ops backtest по журналу)', 'the model is checked against the past (ops backtest on a journal)'), btScore,
      bt === null ? tr('журнала нет — сверки с прошлым нет (--log <журнал>)', 'no journal, so no check against the past (--log <journal>)')
        : isRefused(bt) ? tr('сверка не выполнена: ', 'the check did not run: ') + bt.refused
          : tr(`сверка: ${bt.report.verdict}, совпало ${bt.report.matched} из ${bt.report.total}`, `check: ${verdictWord(bt.report.verdict)}, ${bt.report.matched} of ${bt.report.total} matched`)),
  ]);
}

export function completenessOf(x: Pick<NextInput, 'net' | 'readiness' | 'agentFit' | 'pkg' | 'lint' | 'backtest'>): NextCompleteness {
  const parts = [boundariesPart(x.net, x.agentFit), flowPart(x.net, x.readiness), numbersPart(x.readiness, x.pkg), exceptionsPart(x.net, x.agentFit, x.pkg), validationPart(x.lint, x.backtest)];
  // the total from the UNROUNDED part means, so rounding a part does not move the total
  const raw = parts.reduce((a, p) => a + p.weight * mean(p.checks.map((c) => c.score)), 0) / parts.reduce((a, p) => a + p.weight, 0);
  return { score: Math.round(100 * raw), parts, formula: NEXT_FORMULA };
}

/* ── sticks out ────────────────────────────────────────────────────────── */

interface Ranked extends StickOut { order: number }

/**
 * A run-based finding is shown only if the numbers it rests on are at least SET: a "not set" (gap) number is an engine
 * placeholder, not even an assumption — a finding from it would be invented. The entry flow not set → no findings at
 * all; a step whose time is not set → no findings about that step.
 */
function gapPaths(rd: ReadinessResult): Set<string> {
  return new Set(rd.params.filter((p) => p.tag === 'gap').map((p) => p.path));
}

function sticksOutOf(x: NextInput, unit: string): StickOut[] {
  const gaps = gapPaths(x.readiness);
  if (gaps.has('source.lambda')) return [];
  return sticksOutRaw(x, unit).filter((s) => s.step === undefined || !gaps.has(`${s.step}.serviceMean`));
}

function sticksOutRaw(x: NextInput, unit: string): StickOut[] {
  const net = x.net;
  const af = x.agentFit;
  const out: Ranked[] = [];
  const hyp = (s: StepFit | undefined): boolean => s?.hypothesis ?? true;
  const hypNote = (h: boolean): string => (h ? tr(' (гипотеза: ключевые числа шага не измерены)', " (hypothesis: the step's key numbers are not measured)") : '');
  const unitOf = (k: 'time' | 'flow' | 'share'): string => (k === 'time' ? unit : k === 'flow' ? tr(`заявок/${unit}`, `items/${unit}`) : tr('доля', 'share'));
  const inQueue = tr('заявок в очереди', 'items in queue');
  if (!isRefused(af)) {
    const R = tr(`R=${af.R}, сид ${af.seed}, окно ${af.warmup}…${af.horizon}`, `R=${af.R}, seed ${af.seed}, window ${af.warmup}…${af.horizon}`);
    // the main constraint: the probe "speed the step up k times" changes the process outcome materially
    if (af.topConstraint !== null) {
      const s = af.steps.find((y) => y.id === af.topConstraint);
      if (s !== undefined) {
        const nums: NextNumber[] = [bandNum(s.load, tr('доля загрузки', 'load share'), `ops agent-fit: steps[${s.id}].load (${R})`)];
        let probe = '';
        if (s.constraint.probe !== null) {
          const m = mainDelta(s.constraint.probe);
          const k = af.thresholds.constraint.probeSpeed;
          nums.push(deltaNum(m.d, unitOf(m.unitKind), `ops agent-fit: steps[${s.id}].constraint.probe.${m.d === s.constraint.probe.lead ? 'lead' : m.d === s.constraint.probe.throughput ? 'throughput' : 'loss'} (${tr(`ускорение шага ×${k}`, `step sped up ×${k}`)}, ${R})`));
          probe = tr(`; ускорение шага в ${k} раза меняет ${m.what} на ${signed(m.d, unitOf(m.unitKind))}`, `; speeding the step up ${k} times changes ${m.what} by ${signed(m.d, unitOf(m.unitKind))}`);
        }
        out.push({ kind: 'bottleneck', step: s.id, order: -1, hypothesis: hyp(s), numbers: nums,
          text: tr(`Затор процесса — ${named(net, s.id)}: загрузка ${bandText(s.load)}`, `Process bottleneck: ${named(net, s.id)}, load ${bandText(s.load)}`) + probe + hypNote(hyp(s)) });
      }
    }
    const seen = new Set<string>();
    for (const s of af.steps) {
      for (const op of s.agent?.overproduction ?? []) {
        if (op.status !== 'active') continue;
        seen.add(`${s.id}>${op.step}`);
        out.push({ kind: 'overproduction', step: s.id, order: 1 + op.growth.value, hypothesis: true,
          numbers: [bandNum(op.growth, inQueue, `ops agent-fit: steps[${s.id}].agent.overproduction[${op.step}].growth (${R})`)],
          text: tr(`Перепроизводство: агент на ${named(net, s.id)} выпускает быстрее, чем ${named(net, op.step)} успевает принять — очередь там растёт на ${signed(op.growth)} заявок (числа агента — допущения до пилота)`,
            `Overproduction: an agent at ${named(net, s.id)} turns out work faster than ${named(net, op.step)} can take it; the queue there grows by ${signed(op.growth)} items (the agent's numbers are assumptions until a pilot)`) });
      }
    }
    for (const s of af.steps) {
      for (const v of s.agent?.variants ?? []) {
        const q = v.queueMoved;
        if (q === null || seen.has(`${s.id}>${q.step}`)) continue;
        seen.add(`${s.id}>${q.step}`);
        out.push({ kind: 'queue-moves', step: s.id, order: 1 + q.growth.value, hypothesis: true,
          numbers: [bandNum(q.growth, inQueue, `ops agent-fit: steps[${s.id}].agent.variants[${v.mode}].queueMoved.growth (${R})`)],
          text: tr(`Агент на ${named(net, s.id)} (${v.label}): очередь переезжает на ${named(net, q.step)} — рост ${signed(q.growth)} заявок`,
            `An agent at ${named(net, s.id)} (${v.label}): the queue moves to ${named(net, q.step)}, growing by ${signed(q.growth)} items`) });
      }
    }
    for (const b of af.boundaries) {
      if (!b.flagged || b.gain === null || b.gain.verdict !== 'better') continue;
      const m = mainDelta(b.gain);
      const s = af.steps.find((y) => y.id === b.id);
      out.push({ kind: 'formalize-first', step: b.id, order: b.gain.score, hypothesis: hyp(s),
        numbers: [
          { value: b.returnShare, point: 'input', unit: tr('доля', 'share'), source: { kind: 'input', from: tr(`модель: доли рёбер назад от ${b.id}`, `model: shares of the edges back from ${b.id}`) + ` (ops agent-fit: boundaries[${b.id}].returnShare)` } },
          deltaNum(m.d, unitOf(m.unitKind), `ops agent-fit: boundaries[${b.id}].gain (${R})`),
        ],
        text: tr(`Вход ${named(net, b.id)} нестандартен: возвраты назад ${pct(b.returnShare)}; стандарт входа меняет ${m.what} на ${signed(m.d, unitOf(m.unitKind))}`,
          `The input of ${named(net, b.id)} is not standard: returns back ${pct(b.returnShare)}; an input standard changes ${m.what} by ${signed(m.d, unitOf(m.unitKind))}`) + hypNote(hyp(s)) });
    }
    for (const s of af.steps) {
      if (s.class !== 'formalize-first' || s.action.gain === null || s.action.gain.verdict !== 'better' || out.some((o) => o.kind === 'formalize-first' && o.step === s.id)) continue;
      const m = mainDelta(s.action.gain);
      out.push({ kind: 'formalize-first', step: s.id, order: s.action.gain.score, hypothesis: hyp(s),
        numbers: [deltaNum(m.d, unitOf(m.unitKind), `ops agent-fit: steps[${s.id}].action.gain (${R})`)],
        text: tr(`${named(net, s.id)}: сначала оформить процесс (${s.reasons[0] ?? s.classLabel}); регламент меняет ${m.what} на ${signed(m.d, unitOf(m.unitKind))}`,
          `${named(net, s.id)}: formalize the process first (${s.reasons[0] ?? s.classLabel}); a written procedure changes ${m.what} by ${signed(m.d, unitOf(m.unitKind))}`) + hypNote(hyp(s)) });
    }
    const xp = af.exceptionPrice;
    if (xp !== null) {
      out.push({ kind: 'exception-cost', order: Math.abs(xp.leadOthers.rel ?? 0), hypothesis: true,
        numbers: [
          { value: xp.share, point: 'input', unit: tr('доля потока', 'flow share'), source: { kind: 'input', from: tr(`модель: доля класса «${xp.classId}»`, `model: share of class "${xp.classId}"`) + ' (ops agent-fit: exceptionPrice.share)' } },
          deltaNum(xp.leadOthers, unit, `ops agent-fit: exceptionPrice.leadOthers (${R})`),
        ],
        text: tr(`Исключение «${xp.classId}» (${pct(xp.share)} потока): остальным время прохода ${signed(xp.leadOthers, unit)}`,
          `Exception "${xp.classId}" (${pct(xp.share)} of the flow): lead time for the others ${signed(xp.leadOthers, unit)}`) });
    }
    if (af.exceptions.scattered) {
      const routesU = tr('маршрутов', 'routes');
      out.push({ kind: 'other', order: 0, hypothesis: false,
        numbers: [
          { value: af.exceptions.routes.length, point: 'count', unit: routesU, source: { kind: 'input', from: tr('модель: маршруты-исключения', 'model: exception routes') + ' (ops agent-fit: exceptions.routes)' } },
          { value: af.exceptions.noReason, point: 'count', unit: routesU, source: { kind: 'input', from: tr('модель: без названной причины', 'model: without a named reason') + ' (ops agent-fit: exceptions.noReason)' } },
        ],
        text: tr(`Исключения разрозненны: ${af.exceptions.routes.length} маршрутов из ${af.exceptions.fromSteps} шагов, без названной причины — ${af.exceptions.noReason}; рекомендация методики — единый поток исключений`,
          `Exceptions are scattered: ${af.exceptions.routes.length} routes from ${af.exceptions.fromSteps} steps, ${af.exceptions.noReason} without a named reason; the method recommends a single exception flow`) });
    }
  } else if (x.explain !== null && !isRefused(x.explain) && x.explain.bottleneck !== null) {
    // agent-fit refused: the queue bottleneck from explain, without numbers (its ρ is a mean without an interval)
    const b = x.explain.bottleneck;
    out.push({ kind: 'bottleneck', step: b.id, order: -1, hypothesis: true, numbers: [], text: tr(`Затор по очередям — ${named(net, b.id)} (ops explain; интервала у загрузки нет — числа не приводим)`,
      `Queue bottleneck: ${named(net, b.id)} (ops explain; the load has no interval, so no numbers are given)`) });
  }
  return out.sort((a, b) => (a.order === -1 ? -1 : b.order === -1 ? 1 : b.order - a.order)).slice(0, 5).map(({ order: _o, ...r }) => r);
}

/* ── missing, locked, quests ───────────────────────────────────────────── */

interface Need { key: string; text: string }
interface Claim { claimId: string; claim: string; needs: Need[] }

function howFor(net: SandboxNet, path: string): { what: string; how: HowToGet; ask: string } {
  const head = path.split('.')[0] ?? '';
  const st = net.stations.find((s) => s.id === head);
  const nm = st !== undefined ? named(net, st.id) : q(head);
  if (path === 'source.lambda') return { what: tr('поток заявок на входе', 'the entry flow of items'), how: 'export', ask: tr('Сколько заявок (клиентов, обращений) приходит за неделю? Есть ли выгрузка из CRM/учётной системы с датой и временем каждой заявки?',
    'How many requests (customers, inquiries) come in per week? Is there an export from the CRM or accounting system with the date and time of each one?') };
  if (path === 'source.cv') return { what: tr('неравномерность прихода', 'unevenness of arrivals'), how: 'export', ask: tr('Заявки идут ровно или волнами (утром/в понедельник больше)? Выгрузка с датой-временем покажет это сама.',
    'Do requests come in evenly or in waves (more in the morning / on Mondays)? An export with dates and times will show it.') };
  if (/\.serviceMean$/.test(path) && st !== undefined) return { what: tr(`время работы на шаге ${nm}`, `work time at step ${nm}`), how: 'measure', ask: tr(`Сколько времени занимает ${nm} на одну заявку — от начала до конца работы? Можно ли выгрузить время начала и конца из системы?`,
    `How long does ${nm} take for one item, from the start to the end of the work? Can the start and end times be exported from the system?`) };
  if (/\.serviceCv$/.test(path)) return { what: tr(`разброс времени на шаге ${nm}`, `spread of time at step ${nm}`), how: 'export', ask: tr(`Бывает ли, что ${nm} занимает в разы дольше обычного? Насколько часто?`, `Does ${nm} sometimes take several times longer than usual? How often?`) };
  if (/\.servers$/.test(path)) return { what: tr(`сколько людей на шаге ${nm}`, `how many people work at step ${nm}`), how: 'ask', ask: tr(`Сколько человек одновременно делают ${nm}?`, `How many people do ${nm} at the same time?`) };
  if (/^person\.[^.]+\.presence$/.test(path)) {
    const who = q(path.slice(7, -9));
    return { what: tr(`присутствие сотрудника ${who} в смене`, `presence of ${who} on shift`), how: 'ask', ask: tr(`В какие часы ${who} реально на месте?`, `In which hours is ${who} actually there?`) };
  }
  if (/^class\./.test(path)) {
    const cls = q(path.split('.')[1] ?? '');
    return { what: tr(`тип заявок ${cls}: ${path.endsWith('.lambda') ? 'поток' : 'время'}`, `item type ${cls}: ${path.endsWith('.lambda') ? 'flow' : 'time'}`), how: 'export',
      ask: tr(`Сколько заявок типа ${cls} и сколько времени они занимают? Выгрузка с типом заявки ответит.`, `How many items of type ${cls} are there, and how long do they take? An export with the item type will answer.`) };
  }
  if (/\.meanTime$/.test(path)) return { what: tr(`время в пути ${nm}`, `travel time ${nm}`), how: 'measure', ask: tr(`Сколько в среднем занимает дорога/передача ${nm}?`, `How long does the travel / hand-over ${nm} take on average?`) };
  return { what: tr(`число модели «${path}»`, `model number "${path}"`), how: 'ask', ask: tr(`Откуда число «${path}» и как его проверить?`, `Where does the number "${path}" come from, and how can it be checked?`) };
}

function claimsOf(x: NextInput, unit: string): Claim[] {
  const net = x.net; const rd = x.readiness; const af = x.agentFit;
  const notMeasured = new Set(rd.params.filter((p) => p.tag !== 'measured').map((p) => p.path));
  // a conflict mark is not "from interview": the versions disagree, the founder decides which one is right
  const now = (path: string): string => {
    const c = conflictOf(x.pkg, path, unit);
    return c !== null ? tr(`противоречие: ${c.text}`, `conflict: ${c.text}`) : rd.params.find((p) => p.path === path)?.tagLabel ?? tr('без метки', 'no mark');
  };
  const needNum = (path: string): Need[] => (notMeasured.has(path) || conflictOf(x.pkg, path, unit) !== null ? [{ key: path,
    text: `${howFor(net, path).what} — ${conflictOf(x.pkg, path, unit) !== null ? tr('выяснить, какая версия верна, затем замер или журнал', 'find out which version is right, then a measurement or a journal') : tr('замер или журнал', 'a measurement or a journal')} (${tr('сейчас', 'now')}: ${now(path)})` }] : []);
  const readinessNeed = (m: { path: string; why: string }): Need => {
    const c = conflictOf(x.pkg, m.path, unit);
    if (c !== null) return { key: m.path, text: `${howFor(net, m.path).what}: ${tr(`противоречие — ${c.text}; выяснить, что верно, затем замер или журнал`, `conflict: ${c.text}; find out which is right, then a measurement or a journal`)}` };
    const d = rd.params.find((p) => p.path === m.path)?.tag === null ? documentedProfile(x.pkg, m.path) : null;
    if (d !== null) {
      const o = d.origin !== undefined ? ` (${d.origin})` : '';
      return { key: m.path, text: `${howFor(net, m.path).what}: ${tr(`описан в assumptions[] «${d.id}»${o}, метки нет — чтобы правило «уверенно» его засчитало, нужна метка parameters["${m.path}"] (значение — средняя профиля) с источником`,
        `described in assumptions[] "${d.id}"${o}, but has no mark; for the "confident" rule to count it, it needs a mark parameters["${m.path}"] (value: the profile mean) with a source`)}` };
    }
    return { key: m.path, text: m.why };
  };
  const out: Claim[] = [];
  out.push({ claimId: 'answer-confident', claim: tr('Ответ модели — вывод, а не оценка (все времена шагов и поток измерены)', "The model's answer is a conclusion, not an estimate (all step times and the flow are measured)"), needs: [
    ...rd.missing.map(readinessNeed),
    // a measured number in conflict still blocks a confident answer
    ...Object.keys(x.pkg?.parameters ?? {}).filter((p) => !rd.missing.some((m) => m.path === p) && conflictOf(x.pkg, p, unit) !== null).sort().map((p) => readinessNeed({ path: p, why: '' })),
  ] });
  const bn = !isRefused(af) ? af.topConstraint : x.explain !== null && !isRefused(x.explain) ? x.explain.bottleneck?.id ?? null : null;
  if (bn !== null) out.push({ claimId: `bottleneck:${bn}`, claim: tr(`Затор процесса — ${named(net, bn)}`, `Process bottleneck: ${named(net, bn)}`), needs: [...needNum('source.lambda'), ...needNum(`${bn}.serviceMean`)] });
  if (!isRefused(af)) {
    for (const s of af.steps) {
      // no-gain and physical are not claims to unlock; an undetermined step has no class yet — the claim is the question
      if (s.class === 'no-gain' || s.class === 'physical') continue;
      if (s.class === 'undetermined') {
        out.push({ claimId: `fit:${s.id}`, claim: tr(`Шаг ${named(net, s.id)}: годится ли для ИИ-агента (класс ops agent-fit)`, `Step ${named(net, s.id)}: whether it suits an AI agent (ops agent-fit class)`), needs: (s.needs ?? []).map((n) => ({ key: n.key, text: `${n.what} (${n.key})` })) });
        continue;
      }
      const needs: Need[] = s.hypothesis ? s.measure.map((m) => ({ key: m.path, text: `${m.what} (${m.path})` })) : [];
      out.push({ claimId: `fit:${s.id}`, claim: tr(`Шаг ${named(net, s.id)}: «${s.classLabel}»`, `Step ${named(net, s.id)}: "${s.classLabel}"`), needs });
      if (s.class === 'agent-candidate') {
        const b = af.boundaries.find((y) => y.id === s.id);
        const st = net.stations.find((y) => y.id === s.id);
        out.push({ claimId: `agent:${s.id}`, claim: tr(`Рекомендовать ИИ-агента на шаг ${named(net, s.id)}`, `Recommend an AI agent at step ${named(net, s.id)}`), needs: [
          ...needNum(`${s.id}.serviceMean`),
          ...(b?.flagged === true ? [{ key: `input-standard:${s.id}`, text: tr(`стандарт входа шага (сейчас возвраты назад ${pct(b.returnShare)})`, `an input standard for the step (now ${pct(b.returnShare)} go back)`) }] : []),
          ...(st?.agentFit?.inputKind === undefined ? [{ key: `inputKind:${s.id}`, text: tr('в каком виде приходит вход шага (цифра / бумага / голос / смешанно)', "the form of the step's input (digital / paper / voice / mixed)") }] : []),
          { key: `pilot:${s.id}`, text: tr('пилот агента: скорость, доля эскалаций и переделки — сейчас допущения contract/agent-fit.json', 'an agent pilot: speed, escalation and rework shares; now assumptions of contract/agent-fit.json') },
        ] });
      }
    }
  }
  const hasMoney = net.costs?.revenuePerUnit !== undefined || net.costs?.costOfDelayPerUnitTime !== undefined;
  out.push({ claimId: 'money', claim: tr('Итог в деньгах (сколько стоит ожидание и потери)', 'The result in money (what waiting and losses cost)'),
    needs: hasMoney ? [] : [{ key: 'money', text: tr('выручка с заявки или цена часа ожидания', 'revenue per item or the price of an hour of waiting') + ' (costs.revenuePerUnit / costs.costOfDelayPerUnitTime)' }] });
  const bt = x.backtest;
  const btOk = bt !== null && !isRefused(bt) && bt.report.verdict === 'похоже';
  out.push({ claimId: 'forecast', claim: tr('Прогноз «что будет, если…» опирается на модель, сверенную с прошлым', 'A "what if…" forecast rests on a model checked against the past'), needs: btOk ? [] : [{ key: 'log',
    text: bt === null ? tr('журнал событий за прошлый период и сверка ops backtest (ops next --log <журнал>)', 'an event journal for a past period and an ops backtest check (ops next --log <journal>)')
      : tr(`сверка с прошлым пройдена (сейчас: ${isRefused(bt) ? bt.refused : bt.report.verdict})`, `the check against the past passed (now: ${isRefused(bt) ? bt.refused : verdictWord(bt.report.verdict)})`) }] });
  if (!isRefused(af)) {
    const ex = af.exceptions;
    out.push({ claimId: 'exception-cost', claim: tr('Во что обходятся исключения', 'What exceptions cost'), needs: af.exceptionPrice !== null ? [] : [
      ...(ex.routes.length === 0 && (x.pkg?.informalPaths ?? 0) === 0 && ((c) => c.routes + c.preemption + c.priority)(classExceptions(net)) === 0
        ? [{ key: 'exceptions', text: tr('исключения описаны маршрутами (что делают, когда заявка не по правилам, и как часто)', 'exceptions described as routes (what is done when an item breaks the rules, and how often)') }] : []),
      ...(ex.classIds.length >= 2 ? [{ key: 'exception-class', text: tr(`прогон «с классом и без» (ops next --exception <класс>; классы: ${ex.classIds.join(', ')})`, `a run "with and without the class" (ops next --exception <class>; classes: ${ex.classIds.join(', ')})`) }]
        : [{ key: 'exception-class', text: tr('исключение выделено типом заявки (source.classes) и посчитано ops next --exception <класс>', 'the exception is an item type (source.classes) and is priced with ops next --exception <class>') }]),
    ] });
  }
  if ((net.levers ?? []).length > 0) {
    out.push({ claimId: 'recommend-variant', claim: tr('Рекомендовать рычаг (вариант изменения)', 'Recommend a lever (a change option)'), needs: [
      ...rd.missing.map((m) => ({ key: m.path, text: m.why })),
      ...(btOk ? [] : [{ key: 'log', text: tr('сверка с прошлым по журналу', 'a check against the past on a journal') }]),
    ] });
  }
  return out;
}

function missingOf(x: NextInput, claims: Claim[], bn: string | null, unit: string): MissingItem[] {
  const net = x.net; const rd = x.readiness;
  const items = new Map<string, MissingItem>();
  const unlocksOf = (key: string): string[] => claims.filter((c) => c.needs.some((n) => n.key === key)).map((c) => c.claimId);
  const askFromPkg = (path: string): string | undefined => x.pkg?.parameters[path]?.question;
  const addNum = (path: string, why: string, voi?: MissingItem['valueOfInformation']): void => {
    if (items.has(path)) return;
    const h = howFor(net, path);
    const c = conflictOf(x.pkg, path, unit);
    // the founder-vs-data contradiction is the first thing to ask: which version is right
    if (c !== null) { items.set(path, { key: path, what: tr(`противоречие: ${h.what}`, `conflict: ${h.what}`), why: tr(`метка conflict — ${c.text}`, `conflict mark: ${c.text}`), ...(voi !== undefined ? { valueOfInformation: voi } : {}), howToGet: 'ask', askFounder: c.ask, unlocks: unlocksOf(path) }); return; }
    items.set(path, { key: path, what: h.what, why, ...(voi !== undefined ? { valueOfInformation: voi } : {}), howToGet: h.how, askFounder: askFromPkg(path) ?? h.ask, unlocks: unlocksOf(path) });
  };
  // 1. value of information for the decision (only a number that changes the choice)
  const voi = x.voi;
  if (voi !== null && !isRefused(voi)) {
    for (const it of voi.items) {
      if (!(it.evppi > 0)) continue;
      addNum(it.path, it.why, { evppi: it.evppi, evppiRel: it.evppiRel, switchShare: it.switchShare, unit: voi.unit, source: `ops readiness --voi (${voi.metricLabel}, R=${voi.R}, ${tr('сид', 'seed')} ${voi.seed})` });
    }
  }
  // 1b. contradictions between the founder and the data (conflict marks with statements)
  for (const path of Object.keys(x.pkg?.parameters ?? {}).sort()) if (conflictOf(x.pkg, path, unit) !== null) addNum(path, '');
  // 2. the core of the readiness rule: flow first, then the bottleneck step, then steps by agent-fit rank
  // (a class flow documented in assumptions[] is not asked for again: it needs a mark, named in `locked`)
  const rank = new Map<string, number>();
  if (!isRefused(x.agentFit)) for (const s of x.agentFit.steps) rank.set(s.id, s.rank);
  const order = (p: string): number => (p === 'source.lambda' ? -2 : bn !== null && p === `${bn}.serviceMean` ? -1 : rank.get(p.split('.')[0] ?? '') ?? 1e6);
  for (const m of [...rd.missing].sort((a, b) => order(a.path) - order(b.path) || (a.path < b.path ? -1 : 1))) {
    if (rd.params.find((p) => p.path === m.path)?.tag === null && documentedProfile(x.pkg, m.path) !== null) continue;
    addNum(m.path, m.why);
  }
  // 3. structure: what the founder must describe in words
  const st = net.stations;
  const unlabelled = st.filter((s) => (s.label?.trim() ?? '') === '' || s.label!.trim() === s.id);
  if (unlabelled.length > 0 || st.length < 3) {
    const unl = unlabelled.map((s) => s.id).join(', ');
    items.set('steps', { key: 'steps', what: tr('шаги процесса словами основателя', "the process steps in the founder's words"),
      why: st.length < 3 ? tr(`в модели ${st.length} шаг(а) — это заготовка`, `the model has ${st.length} step(s): a placeholder`) : tr(`шаги без названия: ${unl}`, `steps without a name: ${unl}`), howToGet: 'ask',
      askFounder: tr('Расскажите, что происходит с заявкой от появления до результата: какие шаги по порядку, кто их делает, что на входе и что на выходе каждого?',
        'Tell me what happens to a request from the moment it appears to the result: which steps in order, who does them, what goes in and what comes out of each?'), unlocks: unlocksOf('steps') });
  }
  const byClass = classExceptions(net);
  if (!isRefused(x.agentFit) && x.agentFit.exceptions.routes.length === 0 && (x.pkg?.informalPaths ?? 0) === 0 && byClass.routes + byClass.preemption + byClass.priority === 0) {
    items.set('exceptions', { key: 'exceptions', what: tr('исключения и обходы', 'exceptions and workarounds'), why: tr('в модели нет ни одного исключения — в жизни они почти всегда есть', 'the model has no exception at all; in real life there almost always are some'), howToGet: 'ask',
      askFounder: tr('Что делаете, когда заявка не по правилам (срочная, неполная, «особый клиент»)? Как часто это бывает и кто решает?',
        'What do you do when a request breaks the rules (urgent, incomplete, a "special customer")? How often does it happen, and who decides?'), unlocks: unlocksOf('exceptions') });
  }
  const noKind = st.filter((s) => s.agentFit?.inputKind === undefined);
  if (noKind.length > 0) {
    const keys = noKind.map((s) => `inputKind:${s.id}`);
    const names = `${noKind.slice(0, 4).map((s) => named(net, s.id)).join(', ')}${noKind.length > 4 ? '…' : ''}`;
    items.set('inputKind', { key: 'inputKind', what: tr('в каком виде приходит вход шагов', "the form of the steps' input"), why: tr(`не названо у ${noKind.length} из ${st.length} шагов`, `not named for ${noKind.length} of ${st.length} steps`), howToGet: 'ask',
      askFounder: tr(`В каком виде к шагам ${names} приходит работа: в системе, на бумаге, голосом/в мессенджере?`, `In what form does work reach the steps ${names}: in a system, on paper, by voice / in a messenger?`), unlocks: [...new Set(keys.flatMap(unlocksOf))] });
  }
  const nature = !isRefused(x.agentFit) ? x.agentFit.steps.filter((s) => (s.needs ?? []).some((n) => n.key === `nature:${s.id}`)) : [];
  if (nature.length > 0) {
    const all = nature.map((s) => named(net, s.id)).join(', ');
    const few = `${nature.slice(0, 4).map((s) => named(net, s.id)).join(', ')}${nature.length > 4 ? '…' : ''}`;
    items.set('nature', { key: 'nature', what: tr('какая работа на шагах: с информацией или физическая', 'what kind of work the steps are: information or physical'), why: tr(`без этого ops agent-fit не называет шаг кандидатом: ${all}`, `without it ops agent-fit names no step a candidate: ${all}`), howToGet: 'ask',
      askFounder: tr(`${few}: это работа с информацией (переписка, расчёт, документы) или физическая (доставка, сборка руками, перенос)? Записать agentFit.physical: true / false.`,
        `${few}: is this information work (messages, calculations, documents) or physical work (delivery, assembly by hand, carrying)? Record agentFit.physical: true / false.`),
      unlocks: [...new Set(nature.flatMap((s) => unlocksOf(`nature:${s.id}`)))] });
  }
  const undecided = (x.pkg?.informal ?? []).filter((p) => p.decision === 'undecided');
  if (undecided.length > 0) {
    const ids = undecided.map((p) => p.id).join(', ');
    const few = `${undecided.slice(0, 3).map((p) => q(p.id)).join(', ')}${undecided.length > 3 ? '…' : ''}`;
    items.set('informal-decision', { key: 'informal-decision', what: tr('решение по неформальным путям', 'a decision on the informal paths'), why: tr(`без решения ${undecided.length}: ${ids}`, `${undecided.length} undecided: ${ids}`), howToGet: 'ask',
      askFounder: tr(`Что делаем с обходами ${few}: оформить как правило, отрезать или принять риск (и кто за него отвечает)?`, `What do we do with the workarounds ${few}: make them a rule, cut them off, or accept the risk (and who owns it)?`), unlocks: [] });
  }
  if (x.backtest === null) {
    items.set('log', { key: 'log', what: tr('журнал событий за прошлый период', 'an event journal for a past period'), why: tr('без журнала модель не сверить с прошлым, а числа остаются оценками', 'without a journal the model cannot be checked against the past, and the numbers stay estimates'), howToGet: 'export',
      askFounder: tr('Можно ли выгрузить из вашей системы (CRM, учёт, таблица) заявки за последние 4–8 недель: номер, этап, время начала и конца?',
        'Can you export the requests of the last 4–8 weeks from your system (CRM, accounting, a spreadsheet): number, stage, start and end time?'), unlocks: unlocksOf('log') });
  }
  if (net.costs?.revenuePerUnit === undefined && net.costs?.costOfDelayPerUnitTime === undefined) {
    items.set('money', { key: 'money', what: tr('деньги: выручка с заявки или цена ожидания', 'money: revenue per item or the price of waiting'), why: tr('без них итог только во времени и штуках', 'without them the result is only in time and counts'), howToGet: 'ask',
      askFounder: tr('Сколько в среднем приносит одна заявка? Во что обходится час, пока клиент ждёт (скидки, уход к конкуренту)?',
        'How much does one request bring in on average? What does an hour of a customer waiting cost (discounts, going to a competitor)?'), unlocks: unlocksOf('money') });
  }
  if (!isRefused(x.agentFit)) {
    for (const s of x.agentFit.steps) if (s.class === 'agent-candidate') {
      const key = `pilot:${s.id}`;
      items.set(key, { key, what: tr(`пилот агента на шаге ${named(net, s.id)}`, `an agent pilot at step ${named(net, s.id)}`), why: tr('числа агента — допущения методики до пилота', "the agent's numbers are the method's assumptions until a pilot"), howToGet: 'observe', unlocks: unlocksOf(key) });
    }
  }
  return [...items.values()];
}

function questsOf(x: NextInput, c: NextCompleteness, missing: MissingItem[]): Quest[] {
  const q: Quest[] = [];
  const t = x.target;
  // Paths in the printed commands are relative to the directory the agent runs `ops` from, not to the workspace:
  // spell the workspace's data/ folder out (a model file target → its own folder).
  const ws = t.endsWith('.json') ? (/[\\/]/.test(t) ? t.replace(/[\\/][^\\/]*$/, '') : '.') : t.replace(/[\\/]+$/, '');
  const data = ws === '.' ? 'data' : `${ws}/data`;
  if (x.lint.errors.length > 0) q.push({ title: tr('Починить модель — без этого остальное не считается', 'Fix the model: nothing else is computed without it'), steps: x.lint.errors.slice(0, 3).map((e) => `${e.path}: ${e.text}${e.hint !== '' ? ` → ${e.hint}` : ''}`), command: `ops validate ${t.endsWith('.json') ? t : `${t}/model.json`}` });
  const part = (id: NextPartId): NextPart => c.parts.find((p) => p.id === id)!;
  const structural = missing.filter((m) => m.key === 'steps' || m.key === 'exceptions' || m.key === 'inputKind' || m.key === 'nature' || m.key === 'informal-decision');
  const ask = tr('Спросить: ', 'Ask: ');
  if (structural.length > 0 && (part('flow').score < 100 || part('boundaries').score < 67 || part('exceptions').score === 0 || structural.some((m) => m.key === 'nature' || m.key === 'informal-decision'))) {
    q.push({ title: tr('Интервью с основателем: описать процесс', 'Interview the founder: describe the process'), steps: [...structural.map((m) => `${ask}${m.askFounder ?? m.what}`),
      tr('Записать ответы в model.json (шаги, маршруты, исключения) и источник каждого числа — в sources.md; затем ops validate и ops next', 'Write the answers into model.json (steps, routes, exceptions) and the source of each number into sources.md; then ops validate and ops next')] });
  }
  const nums = missing.filter((m) => m.key.includes('.') && m.howToGet !== 'observe').slice(0, 3);
  if (nums.length > 0) {
    const anyExport = nums.some((m) => m.howToGet === 'export' || m.howToGet === 'measure');
    q.push({ title: nums[0]!.valueOfInformation !== undefined ? tr('Добыть числа, которые меняют решение', 'Get the numbers that change the decision') : tr('Добыть числа, без которых вывод — оценка', 'Get the numbers without which the conclusion is an estimate'),
      steps: [...nums.map((m) => `${m.what}: ${m.askFounder ?? ''}`.trim()), tr('Каждое число — с меткой источника (замер / журнал / интервью) в model.json и строкой в sources.md', 'Each number with a source mark (measurement / journal / interview) in model.json and a line in sources.md')],
      ...(anyExport ? { command: tr(`ops import <выгрузка> --adapter csv --map <маппинг.json> --out ${data}/events.csv  →  ops next ${t} --log ${data}/events.csv`, `ops import <export> --adapter csv --map <mapping.json> --out ${data}/events.csv  →  ops next ${t} --log ${data}/events.csv`) } : {}) });
  }
  const log = missing.find((m) => m.key === 'log');
  if (log !== undefined) q.push({ title: tr('Сверить модель с прошлым', 'Check the model against the past'), steps: [`${ask}${log.askFounder ?? log.what}`, tr(`Положить выгрузку в ${data}/ и прогнать сверку`, `Put the export into ${data}/ and run the check`)], command: tr(`ops next ${t} --log ${data}/<журнал.csv>`, `ops next ${t} --log ${data}/<journal.csv>`) });
  const money = missing.find((m) => m.key === 'money');
  if (money !== undefined) q.push({ title: tr('Перевести итог в деньги', 'Turn the result into money'), steps: [`${ask}${money.askFounder ?? money.what}`, tr('Записать в model.costs (revenuePerUnit / costOfDelayPerUnitTime) с меткой источника', 'Write it into model.costs (revenuePerUnit / costOfDelayPerUnitTime) with a source mark')] });
  return q.slice(0, 3);
}

const TIME_UNIT_WORD: Record<string, string> = { minute: 'мин', hour: 'ч', day: 'дн', week: 'нед' };
const TIME_UNIT_WORD_EN: Record<string, string> = { minute: 'min', hour: 'h', day: 'd', week: 'wk' };

/* ── the report ────────────────────────────────────────────────────────── */

export function buildNextReport(x: NextInput): NextReport {
  const unit = (getLang() === 'en' ? TIME_UNIT_WORD_EN : TIME_UNIT_WORD)[x.pkg?.timeUnit ?? ''] ?? tr('ед. времени модели', 'model time units');
  const completeness = completenessOf(x);
  const sticksOut = sticksOutOf(x, unit);
  const claims = claimsOf(x, unit);
  const bn = !isRefused(x.agentFit) ? x.agentFit.topConstraint : null;
  const missing = missingOf(x, claims, bn, unit);
  const locked: LockedClaim[] = claims.filter((c) => c.needs.length > 0).map((c) => ({ claimId: c.claimId, claim: c.claim, needs: c.needs.map((n) => n.text) }));
  const quests = questsOf(x, completeness, missing);
  const gaps: GapStatus[] = Object.entries(x.pkg?.parameters ?? {}).map(([path, m]) => ({
    path, status: m.status ?? 'unknown', source: m.source ?? 'unknown', confidence: m.confidence ?? 'unknown',
    ...(m.question !== undefined ? { question: m.question } : {}), ...(m.askWhom !== undefined ? { askWhom: m.askWhom } : {}),
  })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const st = (v: unknown, none = 'not-run'): string => (v === null ? none : isRefused(v) ? `refused: ${v.refused}` : 'ok');
  const inputs: NextInputs = {
    validate: x.lint.errors.length > 0 ? `invalid: ${tr(`ошибок ${x.lint.errors.length}`, `${x.lint.errors.length} errors`)}` : 'ok',
    readiness: 'ok', agentFit: st(x.agentFit), explain: st(x.explain), voi: st(x.voi), backtest: st(x.backtest),
  };
  const bt = x.backtest;
  const backtest: NextBacktest | undefined = bt === null ? undefined
    : isRefused(bt) ? { log: bt.log, refused: bt.refused }
      : { log: bt.log, verdict: bt.report.verdict, matched: bt.report.matched, total: bt.report.total, tolPct: bt.report.tolPct, rows: bt.report.rows, notes: bt.report.notes };
  const f2 = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const btText: string[] = backtest === undefined ? []
    : 'refused' in backtest ? [tr(`Сверка с прошлым («${backtest.log}»): не выполнена — ${backtest.refused}`, `Check against the past ("${backtest.log}"): did not run: ${backtest.refused}`)]
      : [
        tr(`Сверка с прошлым («${backtest.log}»): ${backtest.verdict}, совпало ${backtest.matched} из ${backtest.total} (допуск ${backtest.tolPct}% или ½ ДИ модели):`,
          `Check against the past ("${backtest.log}"): ${verdictWord(backtest.verdict)}, ${backtest.matched} of ${backtest.total} matched (tolerance ${backtest.tolPct}% or ½ of the model CI):`),
        ...backtest.rows.map((r) => `  ${r.match ? '✓' : '✗'} ${r.label}: ${tr('журнал', 'journal')} ${f2(r.log)} (n=${r.n}), ${tr('модель', 'model')} ${f2(r.model)} [${f2(r.lo)}; ${f2(r.hi)}] (${r.diffPct >= 0 ? '+' : ''}${Number.isFinite(r.diffPct) ? r.diffPct.toFixed(0) : '—'}%)${r.lowN === true ? tr(' — мало наблюдений, в счёт не идёт', ': too few observations, not counted') : ''}`),
        ...backtest.notes.map((n) => `  ⚠ ${n}`),
      ];
  const how = (h: HowToGet): string => (h === 'ask' ? tr('спросить', 'ask') : h === 'export' ? tr('выгрузить', 'export') : h === 'measure' ? tr('замерить', 'measure') : tr('наблюдать', 'observe'));
  const text: string[] = [
    tr(`Полнота модели «${x.file}»: `, `Model completeness "${x.file}": `) + `${completeness.score}/100 (${completeness.parts.map((p) => `${p.label} ${p.score}`).join(', ')}).`,
    ...(sticksOut.length > 0 ? [tr('Что торчит:', 'What sticks out:'), ...sticksOut.map((s, i) => `  ${i + 1}. ${s.text}`)]
      : [gapPaths(x.readiness).has('source.lambda') ? tr('Что торчит: картины пока нет — поток на входе не задан, а выводы из незаданных чисел были бы выдумкой.', 'What sticks out: no picture yet; the entry flow is not set, and conclusions from unset numbers would be invented.')
        : tr('Что торчит: ничего существенного по прогонам (или модель не посчитана — см. inputs).', 'What sticks out: nothing material in the runs (or the model was not computed; see inputs).')]),
    ...(missing.length > 0 ? [tr('Чего не хватает (по важности):', 'What is missing (by importance):'), ...missing.slice(0, 5).map((m, i) => `  ${i + 1}. ${m.what} — ${how(m.howToGet)}${m.valueOfInformation !== undefined ? tr(` (меняет решение: EVPPI ${fmt(m.valueOfInformation.evppi)} ${m.valueOfInformation.unit})`, ` (changes the decision: EVPPI ${fmt(m.valueOfInformation.evppi)} ${m.valueOfInformation.unit})`) : ''}`)] : []),
    ...btText,
    ...(locked.length > 0 ? [tr('Пока нельзя утверждать:', 'Cannot be claimed yet:'), ...locked.slice(0, 5).map((l) => `  — ${l.claim}: ${tr('нужно', 'needs')} ${l.needs.slice(0, 2).join('; ')}${l.needs.length > 2 ? ` (+${l.needs.length - 2})` : ''}`)] : []),
    tr('Дальше:', 'Next:'),
    ...quests.map((q, i) => `  ${i + 1}) ${q.title}: ${q.steps.join(' · ')}${q.command !== undefined ? `  [${q.command}]` : ''}`),
  ];
  return { file: x.file, completeness, sticksOut, missing, locked, quests, gaps, inputs, ...(backtest !== undefined ? { backtest } : {}), text };
}

