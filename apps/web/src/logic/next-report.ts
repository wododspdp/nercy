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

/* ── helpers ───────────────────────────────────────────────────────────── */

const fmt = (x: number): string => {
  const a = Math.abs(x);
  const d = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  return Number(x.toFixed(d)).toLocaleString('ru-RU', { maximumFractionDigits: d });
};
const pct = (x: number): string => `${fmt(x * 100)} %`;
const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const isRefused = (x: unknown): x is Refused => typeof x === 'object' && x !== null && 'refused' in x;

const stationLabel = (net: SandboxNet, id: string): string => {
  if (id === SANDBOX_SINK) return 'выход';
  const s = net.stations.find((x) => x.id === id);
  return s?.label?.trim() || (net.transits ?? []).find((t) => t.id === id)?.label?.trim() || id;
};
const named = (net: SandboxNet, id: string): string => `«${stationLabel(net, id)}»`;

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
      : v.likely !== undefined ? `${v.min !== undefined ? `${fmt(v.min)}…` : ''}${fmt(v.likely)}${v.max !== undefined ? `…${fmt(v.max)}` : ''}${u}` : 'распределение';
  const one = (s: PackageStatement): string => {
    const who = s.who !== undefined && s.who.trim() !== '' ? s.who.trim() : null;
    if (s.claimType === 'seen_in_data') return `данные${who !== null ? ` (${who})` : ''} показывают ${val(s.value)}`;
    if (s.claimType === 'measured') return `замер${who !== null ? ` (${who})` : ''}: ${val(s.value)}`;
    if (s.claimType === 'document') return `документ${who !== null ? ` (${who})` : ''}: ${val(s.value)}`;
    return `${who ?? 'со слов'} говорит ${val(s.value)}`;
  };
  const text = m.statements!.map(one).join('; ');
  return { text, ask: `${text.charAt(0).toUpperCase()}${text.slice(1)} — что верно?${typeof m.note === 'string' && m.note.trim() !== '' ? ` (${m.note.trim()})` : ''}` };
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
  if (g.via === 'throughput') return { d: g.throughput, what: 'поток на выходе', unitKind: 'flow' };
  if (g.via === 'loss') return { d: g.loss, what: 'доля потерь', unitKind: 'share' };
  return { d: g.lead, what: 'время прохода', unitKind: 'time' };
}

/* ── completeness ──────────────────────────────────────────────────────── */

function check(id: string, label: string, score: number, why: string): NextCheck {
  return { id, label, score: Math.max(0, Math.min(1, score)), why };
}

function part(id: NextPartId, checks: NextCheck[]): NextPart {
  const s = mean(checks.map((c) => c.score));
  const weak = checks.filter((c) => c.score < 1);
  return {
    id, label: PART_LABEL[id], score: Math.round(100 * s), weight: NEXT_WEIGHTS[id], checks,
    why: weak.length === 0 ? 'всё на месте' : weak.map((c) => c.why).join('; '),
  };
}

function boundariesPart(net: SandboxNet, af: AgentFitReport | Refused): NextPart {
  const st = net.stations;
  const labelled = st.filter((s) => (s.label?.trim() ?? '') !== '' && s.label!.trim() !== s.id);
  const inputKind = st.filter((s) => s.agentFit?.inputKind !== undefined);
  const checks = [
    check('labels', 'у шагов названия словами основателя', st.length === 0 ? 0 : labelled.length / st.length,
      labelled.length === st.length ? 'все шаги названы' : `без названия ${st.length - labelled.length} из ${st.length} шагов (${st.filter((s) => !labelled.includes(s)).map((s) => s.id).join(', ')})`),
    check('input-kind', 'названо, в каком виде приходит вход шага', st.length === 0 ? 0 : inputKind.length / st.length,
      inputKind.length === st.length ? 'вид входа назван у всех шагов' : `вид входа (agentFit.inputKind: digital/paper/voice/mixed) не назван у ${st.length - inputKind.length} из ${st.length} шагов`),
  ];
  if (isRefused(af)) checks.push(check('exits', 'выходы шага объяснены правилом', 0, `ops agent-fit не посчитан (${af.refused}) — объяснённость выходов не проверена`));
  else {
    const ok = af.steps.filter((s) => s.signals.routeByData);
    checks.push(check('exits', 'выходы шага объяснены правилом', af.steps.length === 0 ? 0 : ok.length / af.steps.length,
      ok.length === af.steps.length ? 'куда уходит заявка — один выход или правило на ребре (класс/условие/окно)' : `ветвление без правила (кто решает, куда пойдёт заявка?) у ${af.steps.length - ok.length} из ${af.steps.length} шагов: ${af.steps.filter((s) => !s.signals.routeByData).map((s) => named(net, s.id)).join(', ')}`));
  }
  return part('boundaries', checks);
}

function flowPart(net: SandboxNet, rd: ReadinessResult): NextPart {
  const n = net.stations.length;
  const lam = rd.params.find((p) => p.path === 'source.lambda');
  const lamOk = lam !== undefined && lam.tag !== 'gap' && lam.value !== undefined && lam.value > 0;
  const reach = net.stations.filter((s) => reaches(net, s.id, SANDBOX_SINK));
  const size = n >= 3 ? 1 : n === 2 ? 0.5 : 0;
  return part('flow', [
    check('arrivals', 'описан приход заявок', lamOk ? 1 : 0, lamOk ? 'поток на входе задан' : 'поток на входе не задан (метка «не задано»)'),
    check('routing', 'с каждого шага есть путь к выходу', n === 0 ? 0 : reach.length / n,
      reach.length === n ? 'маршрут замкнут' : `шаги без пути к выходу: ${net.stations.filter((s) => !reach.includes(s)).map((s) => s.id).join(', ')}`),
    check('steps', 'процесс разбит на шаги (≥ 3)', size, n >= 3 ? `шагов ${n}` : `шагов ${n} — это заготовка, а не процесс: нужны хотя бы вход, работа и передача результата`),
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
  return part('numbers', [
    check('sourced', 'у чисел есть источник, замер весит больше допущения', s,
      `чисел ${rd.params.length}: замер ${counts.measured}, интервью ${counts.interview}, условно ${counts.assumed}, не задано ${counts.gap}, ${documented > 0 ? `описано в assumptions[] ${documented}, ` : ''}без метки ${counts.none - documented}; ядро (времена шагов и поток) — ${wc === 0 ? 'нет' : pct(cc / wc)} от полного`),
  ]);
}

function exceptionsPart(net: SandboxNet, af: AgentFitReport | Refused, pkg: NextPackageView | null): NextPart {
  if (isRefused(af)) return part('exceptions', [check('described', 'исключения описаны', 0, `ops agent-fit не посчитан (${af.refused})`)]);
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
    ex.routes.length > 0 ? `маршрутов-исключений ${ex.routes.length}` : '',
    informal > 0 ? `неформальных путей ${informal}${undecided > 0 ? ` (без решения ${undecided})` : ''}` : '',
    byClass.routes > 0 ? `маршрутов по типу заявок ${byClass.routes}` : '',
    byClass.priority > 0 ? `типов с приоритетом ${byClass.priority}` : '',
    byClass.preemption > 0 ? `шагов с прерыванием ${byClass.preemption}` : '',
  ].filter((s) => s !== '');
  const priced = af.exceptionPrice !== null ? 1
    : ex.routes.length === 0 ? 0
    : ex.routes.filter((r) => r.kind === 'bypass' && r.tag !== null && (net.costs?.bypass?.[r.tag]?.risks ?? []).length > 0).length / ex.routes.length;
  return part('exceptions', [
    check('described', 'исключения и обходы описаны маршрутами', described ? 1 : 0,
      described ? parts.join(', ') : 'в модели нет ни одного исключения или обхода — в жизни они почти всегда есть: спросить'),
    check('reasons', 'у исключений названа причина', total === 0 ? 0 : 1 - ex.noReason / total,
      total === 0 ? 'нечего проверять — исключений нет в модели' : ex.noReason === 0 ? `причины названы (${parts.join(', ')})` : `без названной причины ${ex.noReason} из ${total} (маршрутов-исключений ${ex.routes.length})`),
    check('priced', 'исключения оценены (цена или прогон «с классом и без»)', priced,
      af.exceptionPrice !== null ? `цена класса «${af.exceptionPrice.classId}» посчитана` : 'цена исключений не посчитана: риски обхода в costs.bypass или ops next --exception <класс>'),
  ]);
}

function validationPart(lint: NextInput['lint'], bt: NextInput['backtest']): NextPart {
  const e = lint.errors.length; const w = lint.warnings.length;
  const v1 = e > 0 ? 0 : w > 0 ? 0.5 : 1;
  const btScore = bt === null || isRefused(bt) ? 0 : bt.report.verdict === 'похоже' ? 1 : bt.report.verdict === 'частично' ? 0.5 : 0;
  return part('validation', [
    check('lint', 'модель проходит ops validate без ошибок и предупреждений', v1,
      e > 0 ? `ошибок ${e}: ${lint.errors.slice(0, 2).map((x) => x.text).join('; ')}` : w > 0 ? `ошибок нет, предупреждений ${w}` : 'чисто'),
    check('backtest', 'модель сверена с прошлым (ops backtest по журналу)', btScore,
      bt === null ? 'журнала нет — сверки с прошлым нет (--log <журнал>)'
        : isRefused(bt) ? `сверка не выполнена: ${bt.refused}`
          : `сверка: ${bt.report.verdict}, совпало ${bt.report.matched} из ${bt.report.total}`),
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
  const hypNote = (h: boolean): string => (h ? ' (гипотеза: ключевые числа шага не измерены)' : '');
  const unitOf = (k: 'time' | 'flow' | 'share'): string => (k === 'time' ? unit : k === 'flow' ? `заявок/${unit}` : 'доля');
  if (!isRefused(af)) {
    const R = `R=${af.R}, сид ${af.seed}, окно ${af.warmup}…${af.horizon}`;
    // the main constraint: the probe "speed the step up k times" changes the process outcome materially
    if (af.topConstraint !== null) {
      const s = af.steps.find((y) => y.id === af.topConstraint);
      if (s !== undefined) {
        const nums: NextNumber[] = [bandNum(s.load, 'доля загрузки', `ops agent-fit: steps[${s.id}].load (${R})`)];
        let probe = '';
        if (s.constraint.probe !== null) {
          const m = mainDelta(s.constraint.probe);
          nums.push(deltaNum(m.d, unitOf(m.unitKind), `ops agent-fit: steps[${s.id}].constraint.probe.${m.d === s.constraint.probe.lead ? 'lead' : m.d === s.constraint.probe.throughput ? 'throughput' : 'loss'} (ускорение шага ×${af.thresholds.constraint.probeSpeed}, ${R})`));
          probe = `; ускорение шага в ${af.thresholds.constraint.probeSpeed} раза меняет ${m.what} на ${signed(m.d, unitOf(m.unitKind))}`;
        }
        out.push({ kind: 'bottleneck', step: s.id, order: -1, hypothesis: hyp(s), numbers: nums,
          text: `Затор процесса — ${named(net, s.id)}: загрузка ${bandText(s.load)}${probe}${hypNote(hyp(s))}` });
      }
    }
    const seen = new Set<string>();
    for (const s of af.steps) {
      for (const op of s.agent?.overproduction ?? []) {
        if (op.status !== 'active') continue;
        seen.add(`${s.id}>${op.step}`);
        out.push({ kind: 'overproduction', step: s.id, order: 1 + op.growth.value, hypothesis: true,
          numbers: [bandNum(op.growth, 'заявок в очереди', `ops agent-fit: steps[${s.id}].agent.overproduction[${op.step}].growth (${R})`)],
          text: `Перепроизводство: агент на ${named(net, s.id)} выпускает быстрее, чем ${named(net, op.step)} успевает принять — очередь там растёт на ${signed(op.growth)} заявок (числа агента — допущения до пилота)` });
      }
    }
    for (const s of af.steps) {
      for (const v of s.agent?.variants ?? []) {
        const q = v.queueMoved;
        if (q === null || seen.has(`${s.id}>${q.step}`)) continue;
        seen.add(`${s.id}>${q.step}`);
        out.push({ kind: 'queue-moves', step: s.id, order: 1 + q.growth.value, hypothesis: true,
          numbers: [bandNum(q.growth, 'заявок в очереди', `ops agent-fit: steps[${s.id}].agent.variants[${v.mode}].queueMoved.growth (${R})`)],
          text: `Агент на ${named(net, s.id)} (${v.label}): очередь переезжает на ${named(net, q.step)} — рост ${signed(q.growth)} заявок` });
      }
    }
    for (const b of af.boundaries) {
      if (!b.flagged || b.gain === null || b.gain.verdict !== 'better') continue;
      const m = mainDelta(b.gain);
      const s = af.steps.find((y) => y.id === b.id);
      out.push({ kind: 'formalize-first', step: b.id, order: b.gain.score, hypothesis: hyp(s),
        numbers: [
          { value: b.returnShare, point: 'input', unit: 'доля', source: { kind: 'input', from: `модель: доли рёбер назад от ${b.id} (ops agent-fit: boundaries[${b.id}].returnShare)` } },
          deltaNum(m.d, unitOf(m.unitKind), `ops agent-fit: boundaries[${b.id}].gain (${R})`),
        ],
        text: `Вход ${named(net, b.id)} нестандартен: возвраты назад ${pct(b.returnShare)}; стандарт входа меняет ${m.what} на ${signed(m.d, unitOf(m.unitKind))}${hypNote(hyp(s))}` });
    }
    for (const s of af.steps) {
      if (s.class !== 'formalize-first' || s.action.gain === null || s.action.gain.verdict !== 'better' || out.some((o) => o.kind === 'formalize-first' && o.step === s.id)) continue;
      const m = mainDelta(s.action.gain);
      out.push({ kind: 'formalize-first', step: s.id, order: s.action.gain.score, hypothesis: hyp(s),
        numbers: [deltaNum(m.d, unitOf(m.unitKind), `ops agent-fit: steps[${s.id}].action.gain (${R})`)],
        text: `${named(net, s.id)}: сначала оформить процесс (${s.reasons[0] ?? s.classLabel}); регламент меняет ${m.what} на ${signed(m.d, unitOf(m.unitKind))}${hypNote(hyp(s))}` });
    }
    const xp = af.exceptionPrice;
    if (xp !== null) {
      out.push({ kind: 'exception-cost', order: Math.abs(xp.leadOthers.rel ?? 0), hypothesis: true,
        numbers: [
          { value: xp.share, point: 'input', unit: 'доля потока', source: { kind: 'input', from: `модель: доля класса «${xp.classId}» (ops agent-fit: exceptionPrice.share)` } },
          deltaNum(xp.leadOthers, unit, `ops agent-fit: exceptionPrice.leadOthers (${R})`),
        ],
        text: `Исключение «${xp.classId}» (${pct(xp.share)} потока): остальным время прохода ${signed(xp.leadOthers, unit)}` });
    }
    if (af.exceptions.scattered) {
      out.push({ kind: 'other', order: 0, hypothesis: false,
        numbers: [
          { value: af.exceptions.routes.length, point: 'count', unit: 'маршрутов', source: { kind: 'input', from: 'модель: маршруты-исключения (ops agent-fit: exceptions.routes)' } },
          { value: af.exceptions.noReason, point: 'count', unit: 'маршрутов', source: { kind: 'input', from: 'модель: без названной причины (ops agent-fit: exceptions.noReason)' } },
        ],
        text: `Исключения разрозненны: ${af.exceptions.routes.length} маршрутов из ${af.exceptions.fromSteps} шагов, без названной причины — ${af.exceptions.noReason}; рекомендация методики — единый поток исключений` });
    }
  } else if (x.explain !== null && !isRefused(x.explain) && x.explain.bottleneck !== null) {
    // agent-fit refused: the queue bottleneck from explain, without numbers (its ρ is a mean without an interval)
    const b = x.explain.bottleneck;
    out.push({ kind: 'bottleneck', step: b.id, order: -1, hypothesis: true, numbers: [], text: `Затор по очередям — ${named(net, b.id)} (ops explain; интервала у загрузки нет — числа не приводим)` });
  }
  return out.sort((a, b) => (a.order === -1 ? -1 : b.order === -1 ? 1 : b.order - a.order)).slice(0, 5).map(({ order: _o, ...r }) => r);
}

/* ── missing, locked, quests ───────────────────────────────────────────── */

interface Need { key: string; text: string }
interface Claim { claimId: string; claim: string; needs: Need[] }

function howFor(net: SandboxNet, path: string): { what: string; how: HowToGet; ask: string } {
  const head = path.split('.')[0] ?? '';
  const st = net.stations.find((s) => s.id === head);
  const nm = st !== undefined ? named(net, st.id) : `«${head}»`;
  if (path === 'source.lambda') return { what: 'поток заявок на входе', how: 'export', ask: 'Сколько заявок (клиентов, обращений) приходит за неделю? Есть ли выгрузка из CRM/учётной системы с датой и временем каждой заявки?' };
  if (path === 'source.cv') return { what: 'неравномерность прихода', how: 'export', ask: 'Заявки идут ровно или волнами (утром/в понедельник больше)? Выгрузка с датой-временем покажет это сама.' };
  if (/\.serviceMean$/.test(path) && st !== undefined) return { what: `время работы на шаге ${nm}`, how: 'measure', ask: `Сколько времени занимает ${nm} на одну заявку — от начала до конца работы? Можно ли выгрузить время начала и конца из системы?` };
  if (/\.serviceCv$/.test(path)) return { what: `разброс времени на шаге ${nm}`, how: 'export', ask: `Бывает ли, что ${nm} занимает в разы дольше обычного? Насколько часто?` };
  if (/\.servers$/.test(path)) return { what: `сколько людей на шаге ${nm}`, how: 'ask', ask: `Сколько человек одновременно делают ${nm}?` };
  if (/^person\.[^.]+\.presence$/.test(path)) return { what: `присутствие сотрудника «${path.slice(7, -9)}» в смене`, how: 'ask', ask: `В какие часы «${path.slice(7, -9)}» реально на месте?` };
  if (/^class\./.test(path)) return { what: `тип заявок «${path.split('.')[1] ?? ''}»: ${path.endsWith('.lambda') ? 'поток' : 'время'}`, how: 'export', ask: `Сколько заявок типа «${path.split('.')[1] ?? ''}» и сколько времени они занимают? Выгрузка с типом заявки ответит.` };
  if (/\.meanTime$/.test(path)) return { what: `время в пути ${nm}`, how: 'measure', ask: `Сколько в среднем занимает дорога/передача ${nm}?` };
  return { what: `число модели «${path}»`, how: 'ask', ask: `Откуда число «${path}» и как его проверить?` };
}

function claimsOf(x: NextInput, unit: string): Claim[] {
  const net = x.net; const rd = x.readiness; const af = x.agentFit;
  const notMeasured = new Set(rd.params.filter((p) => p.tag !== 'measured').map((p) => p.path));
  // a conflict mark is not "from interview": the versions disagree, the founder decides which one is right
  const now = (path: string): string => {
    const c = conflictOf(x.pkg, path, unit);
    return c !== null ? `противоречие: ${c.text}` : rd.params.find((p) => p.path === path)?.tagLabel ?? 'без метки';
  };
  const needNum = (path: string): Need[] => (notMeasured.has(path) || conflictOf(x.pkg, path, unit) !== null ? [{ key: path, text: `${howFor(net, path).what} — ${conflictOf(x.pkg, path, unit) !== null ? 'выяснить, какая версия верна, затем замер или журнал' : 'замер или журнал'} (сейчас: ${now(path)})` }] : []);
  const readinessNeed = (m: { path: string; why: string }): Need => {
    const c = conflictOf(x.pkg, m.path, unit);
    if (c !== null) return { key: m.path, text: `${howFor(net, m.path).what}: противоречие — ${c.text}; выяснить, что верно, затем замер или журнал` };
    const d = rd.params.find((p) => p.path === m.path)?.tag === null ? documentedProfile(x.pkg, m.path) : null;
    if (d !== null) return { key: m.path, text: `${howFor(net, m.path).what}: описан в assumptions[] «${d.id}»${d.origin !== undefined ? ` (${d.origin})` : ''}, метки нет — чтобы правило «уверенно» его засчитало, нужна метка parameters["${m.path}"] (значение — средняя профиля) с источником` };
    return { key: m.path, text: m.why };
  };
  const out: Claim[] = [];
  out.push({ claimId: 'answer-confident', claim: 'Ответ модели — вывод, а не оценка (все времена шагов и поток измерены)', needs: [
    ...rd.missing.map(readinessNeed),
    // a measured number in conflict still blocks a confident answer
    ...Object.keys(x.pkg?.parameters ?? {}).filter((p) => !rd.missing.some((m) => m.path === p) && conflictOf(x.pkg, p, unit) !== null).sort().map((p) => readinessNeed({ path: p, why: '' })),
  ] });
  const bn = !isRefused(af) ? af.topConstraint : x.explain !== null && !isRefused(x.explain) ? x.explain.bottleneck?.id ?? null : null;
  if (bn !== null) out.push({ claimId: `bottleneck:${bn}`, claim: `Затор процесса — ${named(net, bn)}`, needs: [...needNum('source.lambda'), ...needNum(`${bn}.serviceMean`)] });
  if (!isRefused(af)) {
    for (const s of af.steps) {
      // no-gain and physical are not claims to unlock; an undetermined step has no class yet — the claim is the question
      if (s.class === 'no-gain' || s.class === 'physical') continue;
      if (s.class === 'undetermined') {
        out.push({ claimId: `fit:${s.id}`, claim: `Шаг ${named(net, s.id)}: годится ли для ИИ-агента (класс ops agent-fit)`, needs: (s.needs ?? []).map((n) => ({ key: n.key, text: `${n.what} (${n.key})` })) });
        continue;
      }
      const needs: Need[] = s.hypothesis ? s.measure.map((m) => ({ key: m.path, text: `${m.what} (${m.path})` })) : [];
      out.push({ claimId: `fit:${s.id}`, claim: `Шаг ${named(net, s.id)}: «${s.classLabel}»`, needs });
      if (s.class === 'agent-candidate') {
        const b = af.boundaries.find((y) => y.id === s.id);
        const st = net.stations.find((y) => y.id === s.id);
        out.push({ claimId: `agent:${s.id}`, claim: `Рекомендовать ИИ-агента на шаг ${named(net, s.id)}`, needs: [
          ...needNum(`${s.id}.serviceMean`),
          ...(b?.flagged === true ? [{ key: `input-standard:${s.id}`, text: `стандарт входа шага (сейчас возвраты назад ${pct(b.returnShare)})` }] : []),
          ...(st?.agentFit?.inputKind === undefined ? [{ key: `inputKind:${s.id}`, text: 'в каком виде приходит вход шага (цифра / бумага / голос / смешанно)' }] : []),
          { key: `pilot:${s.id}`, text: 'пилот агента: скорость, доля эскалаций и переделки — сейчас допущения contract/agent-fit.json' },
        ] });
      }
    }
  }
  const hasMoney = net.costs?.revenuePerUnit !== undefined || net.costs?.costOfDelayPerUnitTime !== undefined;
  out.push({ claimId: 'money', claim: 'Итог в деньгах (сколько стоит ожидание и потери)', needs: hasMoney ? [] : [{ key: 'money', text: 'выручка с заявки или цена часа ожидания (costs.revenuePerUnit / costs.costOfDelayPerUnitTime)' }] });
  const bt = x.backtest;
  const btOk = bt !== null && !isRefused(bt) && bt.report.verdict === 'похоже';
  out.push({ claimId: 'forecast', claim: 'Прогноз «что будет, если…» опирается на модель, сверенную с прошлым', needs: btOk ? [] : [{ key: 'log', text: bt === null ? 'журнал событий за прошлый период и сверка ops backtest (ops next --log <журнал>)' : `сверка с прошлым пройдена (сейчас: ${isRefused(bt) ? bt.refused : bt.report.verdict})` }] });
  if (!isRefused(af)) {
    const ex = af.exceptions;
    out.push({ claimId: 'exception-cost', claim: 'Во что обходятся исключения', needs: af.exceptionPrice !== null ? [] : [
      ...(ex.routes.length === 0 && (x.pkg?.informalPaths ?? 0) === 0 && ((c) => c.routes + c.preemption + c.priority)(classExceptions(net)) === 0 ? [{ key: 'exceptions', text: 'исключения описаны маршрутами (что делают, когда заявка не по правилам, и как часто)' }] : []),
      ...(ex.classIds.length >= 2 ? [{ key: 'exception-class', text: `прогон «с классом и без» (ops next --exception <класс>; классы: ${ex.classIds.join(', ')})` }] : [{ key: 'exception-class', text: 'исключение выделено типом заявки (source.classes) и посчитано ops next --exception <класс>' }]),
    ] });
  }
  if ((net.levers ?? []).length > 0) {
    out.push({ claimId: 'recommend-variant', claim: 'Рекомендовать рычаг (вариант изменения)', needs: [
      ...rd.missing.map((m) => ({ key: m.path, text: m.why })),
      ...(btOk ? [] : [{ key: 'log', text: 'сверка с прошлым по журналу' }]),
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
    if (c !== null) { items.set(path, { key: path, what: `противоречие: ${h.what}`, why: `метка conflict — ${c.text}`, ...(voi !== undefined ? { valueOfInformation: voi } : {}), howToGet: 'ask', askFounder: c.ask, unlocks: unlocksOf(path) }); return; }
    items.set(path, { key: path, what: h.what, why, ...(voi !== undefined ? { valueOfInformation: voi } : {}), howToGet: h.how, askFounder: askFromPkg(path) ?? h.ask, unlocks: unlocksOf(path) });
  };
  // 1. value of information for the decision (only a number that changes the choice)
  const voi = x.voi;
  if (voi !== null && !isRefused(voi)) {
    for (const it of voi.items) {
      if (!(it.evppi > 0)) continue;
      addNum(it.path, it.why, { evppi: it.evppi, evppiRel: it.evppiRel, switchShare: it.switchShare, unit: voi.unit, source: `ops readiness --voi (${voi.metricLabel}, R=${voi.R}, сид ${voi.seed})` });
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
    items.set('steps', { key: 'steps', what: 'шаги процесса словами основателя', why: st.length < 3 ? `в модели ${st.length} шаг(а) — это заготовка` : `шаги без названия: ${unlabelled.map((s) => s.id).join(', ')}`, howToGet: 'ask',
      askFounder: 'Расскажите, что происходит с заявкой от появления до результата: какие шаги по порядку, кто их делает, что на входе и что на выходе каждого?', unlocks: unlocksOf('steps') });
  }
  const byClass = classExceptions(net);
  if (!isRefused(x.agentFit) && x.agentFit.exceptions.routes.length === 0 && (x.pkg?.informalPaths ?? 0) === 0 && byClass.routes + byClass.preemption + byClass.priority === 0) {
    items.set('exceptions', { key: 'exceptions', what: 'исключения и обходы', why: 'в модели нет ни одного исключения — в жизни они почти всегда есть', howToGet: 'ask',
      askFounder: 'Что делаете, когда заявка не по правилам (срочная, неполная, «особый клиент»)? Как часто это бывает и кто решает?', unlocks: unlocksOf('exceptions') });
  }
  const noKind = st.filter((s) => s.agentFit?.inputKind === undefined);
  if (noKind.length > 0) {
    const keys = noKind.map((s) => `inputKind:${s.id}`);
    items.set('inputKind', { key: 'inputKind', what: 'в каком виде приходит вход шагов', why: `не названо у ${noKind.length} из ${st.length} шагов`, howToGet: 'ask',
      askFounder: `В каком виде к шагам ${noKind.slice(0, 4).map((s) => named(net, s.id)).join(', ')}${noKind.length > 4 ? '…' : ''} приходит работа: в системе, на бумаге, голосом/в мессенджере?`, unlocks: [...new Set(keys.flatMap(unlocksOf))] });
  }
  const nature = !isRefused(x.agentFit) ? x.agentFit.steps.filter((s) => (s.needs ?? []).some((n) => n.key === `nature:${s.id}`)) : [];
  if (nature.length > 0) {
    items.set('nature', { key: 'nature', what: 'какая работа на шагах: с информацией или физическая', why: `без этого ops agent-fit не называет шаг кандидатом: ${nature.map((s) => named(net, s.id)).join(', ')}`, howToGet: 'ask',
      askFounder: `${nature.slice(0, 4).map((s) => named(net, s.id)).join(', ')}${nature.length > 4 ? '…' : ''}: это работа с информацией (переписка, расчёт, документы) или физическая (доставка, сборка руками, перенос)? Записать agentFit.physical: true / false.`,
      unlocks: [...new Set(nature.flatMap((s) => unlocksOf(`nature:${s.id}`)))] });
  }
  const undecided = (x.pkg?.informal ?? []).filter((p) => p.decision === 'undecided');
  if (undecided.length > 0) {
    items.set('informal-decision', { key: 'informal-decision', what: 'решение по неформальным путям', why: `без решения ${undecided.length}: ${undecided.map((p) => p.id).join(', ')}`, howToGet: 'ask',
      askFounder: `Что делаем с обходами ${undecided.slice(0, 3).map((p) => `«${p.id}»`).join(', ')}${undecided.length > 3 ? '…' : ''}: оформить как правило, отрезать или принять риск (и кто за него отвечает)?`, unlocks: [] });
  }
  if (x.backtest === null) {
    items.set('log', { key: 'log', what: 'журнал событий за прошлый период', why: 'без журнала модель не сверить с прошлым, а числа остаются оценками', howToGet: 'export',
      askFounder: 'Можно ли выгрузить из вашей системы (CRM, учёт, таблица) заявки за последние 4–8 недель: номер, этап, время начала и конца?', unlocks: unlocksOf('log') });
  }
  if (net.costs?.revenuePerUnit === undefined && net.costs?.costOfDelayPerUnitTime === undefined) {
    items.set('money', { key: 'money', what: 'деньги: выручка с заявки или цена ожидания', why: 'без них итог только во времени и штуках', howToGet: 'ask',
      askFounder: 'Сколько в среднем приносит одна заявка? Во что обходится час, пока клиент ждёт (скидки, уход к конкуренту)?', unlocks: unlocksOf('money') });
  }
  if (!isRefused(x.agentFit)) {
    for (const s of x.agentFit.steps) if (s.class === 'agent-candidate') {
      const key = `pilot:${s.id}`;
      items.set(key, { key, what: `пилот агента на шаге ${named(net, s.id)}`, why: 'числа агента — допущения методики до пилота', howToGet: 'observe', unlocks: unlocksOf(key) });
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
  if (x.lint.errors.length > 0) q.push({ title: 'Починить модель — без этого остальное не считается', steps: x.lint.errors.slice(0, 3).map((e) => `${e.path}: ${e.text}${e.hint !== '' ? ` → ${e.hint}` : ''}`), command: `ops validate ${t.endsWith('.json') ? t : `${t}/model.json`}` });
  const part = (id: NextPartId): NextPart => c.parts.find((p) => p.id === id)!;
  const structural = missing.filter((m) => m.key === 'steps' || m.key === 'exceptions' || m.key === 'inputKind' || m.key === 'nature' || m.key === 'informal-decision');
  if (structural.length > 0 && (part('flow').score < 100 || part('boundaries').score < 67 || part('exceptions').score === 0 || structural.some((m) => m.key === 'nature' || m.key === 'informal-decision'))) {
    q.push({ title: 'Интервью с основателем: описать процесс', steps: [...structural.map((m) => `Спросить: ${m.askFounder ?? m.what}`), 'Записать ответы в model.json (шаги, маршруты, исключения) и источник каждого числа — в sources.md; затем ops validate и ops next'] });
  }
  const nums = missing.filter((m) => m.key.includes('.') && m.howToGet !== 'observe').slice(0, 3);
  if (nums.length > 0) {
    const anyExport = nums.some((m) => m.howToGet === 'export' || m.howToGet === 'measure');
    q.push({ title: nums[0]!.valueOfInformation !== undefined ? 'Добыть числа, которые меняют решение' : 'Добыть числа, без которых вывод — оценка',
      steps: [...nums.map((m) => `${m.what}: ${m.askFounder ?? ''}`.trim()), 'Каждое число — с меткой источника (замер / журнал / интервью) в model.json и строкой в sources.md'],
      ...(anyExport ? { command: `ops import <выгрузка> --adapter csv --map <маппинг.json> --out ${data}/events.csv  →  ops next ${t} --log ${data}/events.csv` } : {}) });
  }
  const log = missing.find((m) => m.key === 'log');
  if (log !== undefined) q.push({ title: 'Сверить модель с прошлым', steps: [`Спросить: ${log.askFounder ?? log.what}`, `Положить выгрузку в ${data}/ и прогнать сверку`], command: `ops next ${t} --log ${data}/<журнал.csv>` });
  const money = missing.find((m) => m.key === 'money');
  if (money !== undefined) q.push({ title: 'Перевести итог в деньги', steps: [`Спросить: ${money.askFounder ?? money.what}`, 'Записать в model.costs (revenuePerUnit / costOfDelayPerUnitTime) с меткой источника'] });
  return q.slice(0, 3);
}

const TIME_UNIT_WORD: Record<string, string> = { minute: 'мин', hour: 'ч', day: 'дн', week: 'нед' };

/* ── the report ────────────────────────────────────────────────────────── */

export function buildNextReport(x: NextInput): NextReport {
  const unit = TIME_UNIT_WORD[x.pkg?.timeUnit ?? ''] ?? 'ед. времени модели';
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
    validate: x.lint.errors.length > 0 ? `invalid: ошибок ${x.lint.errors.length}` : 'ok',
    readiness: 'ok', agentFit: st(x.agentFit), explain: st(x.explain), voi: st(x.voi), backtest: st(x.backtest),
  };
  const bt = x.backtest;
  const backtest: NextBacktest | undefined = bt === null ? undefined
    : isRefused(bt) ? { log: bt.log, refused: bt.refused }
      : { log: bt.log, verdict: bt.report.verdict, matched: bt.report.matched, total: bt.report.total, tolPct: bt.report.tolPct, rows: bt.report.rows, notes: bt.report.notes };
  const f2 = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '—');
  const btText: string[] = backtest === undefined ? []
    : 'refused' in backtest ? [`Сверка с прошлым («${backtest.log}»): не выполнена — ${backtest.refused}`]
      : [
        `Сверка с прошлым («${backtest.log}»): ${backtest.verdict}, совпало ${backtest.matched} из ${backtest.total} (допуск ${backtest.tolPct}% или ½ ДИ модели):`,
        ...backtest.rows.map((r) => `  ${r.match ? '✓' : '✗'} ${r.label}: журнал ${f2(r.log)} (n=${r.n}), модель ${f2(r.model)} [${f2(r.lo)}; ${f2(r.hi)}] (${r.diffPct >= 0 ? '+' : ''}${Number.isFinite(r.diffPct) ? r.diffPct.toFixed(0) : '—'}%)${r.lowN === true ? ' — мало наблюдений, в счёт не идёт' : ''}`),
        ...backtest.notes.map((n) => `  ⚠ ${n}`),
      ];
  const text: string[] = [
    `Полнота модели «${x.file}»: ${completeness.score}/100 (${completeness.parts.map((p) => `${p.label} ${p.score}`).join(', ')}).`,
    ...(sticksOut.length > 0 ? ['Что торчит:', ...sticksOut.map((s, i) => `  ${i + 1}. ${s.text}`)]
      : [gapPaths(x.readiness).has('source.lambda') ? 'Что торчит: картины пока нет — поток на входе не задан, а выводы из незаданных чисел были бы выдумкой.' : 'Что торчит: ничего существенного по прогонам (или модель не посчитана — см. inputs).']),
    ...(missing.length > 0 ? ['Чего не хватает (по важности):', ...missing.slice(0, 5).map((m, i) => `  ${i + 1}. ${m.what} — ${m.howToGet === 'ask' ? 'спросить' : m.howToGet === 'export' ? 'выгрузить' : m.howToGet === 'measure' ? 'замерить' : 'наблюдать'}${m.valueOfInformation !== undefined ? ` (меняет решение: EVPPI ${fmt(m.valueOfInformation.evppi)} ${m.valueOfInformation.unit})` : ''}`)] : []),
    ...btText,
    ...(locked.length > 0 ? ['Пока нельзя утверждать:', ...locked.slice(0, 5).map((l) => `  — ${l.claim}: нужно ${l.needs.slice(0, 2).join('; ')}${l.needs.length > 2 ? ` (+${l.needs.length - 2})` : ''}`)] : []),
    'Дальше:',
    ...quests.map((q, i) => `  ${i + 1}) ${q.title}: ${q.steps.join(' · ')}${q.command !== undefined ? `  [${q.command}]` : ''}`),
  ];
  return { file: x.file, completeness, sticksOut, missing, locked, quests, gaps, inputs, ...(backtest !== undefined ? { backtest } : {}), text };
}

