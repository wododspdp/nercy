/**
 * `ops draft` — one command from a raw client file to a model draft.
 *
 *   ops draft <export> --adapter rentprog|csv|bot|events [--map <mapping.json>] [--tz zone] [--spans] --dir <directory>
 *             [--holdout share] [--R n] [--seed n] [--no-voi]
 *
 * The steps are EXISTING commands called through the same `opsMain` entry (nothing is reimplemented):
 *   import (adapters; `events` — the input is already an event journal) → discover --holdout --fit-out → apply-fit →
 *   validate → backtest (the split comes from the network: checked on the hold-out part only) → readiness --voi.
 * The directory gets the files of every step (journal, draft, shapes, model, envelopes), `draft-report.json` (what
 * came from data / what is an assumption / what was checked and how it matched / stage timings) and `gaps.json` —
 * gaps per node in machine-readable form (format `DRAFT_GAPS_KIND`, read by the field-questions command). The report
 * envelope goes to stdout.
 *
 * Time is machine time of each stage (performance.now) and of the whole path; human time (exporting the file, writing
 * the mapping) is not measured — the report says so. If a step fails, later steps with nothing to read are skipped
 * with a reason; the path neither repairs nor substitutes numbers.
 *
 * `--dir` is created when missing. `--spans` passes milestone mode to the import (see `ops import --spans`).
 * Backtest stage: when the checked (hold-out) part is shorter than the engine's minimum observed window
 * (`E_BACKTEST_WINDOW`), the stage is SKIPPED with that reason and a hold-out hint — the draft is still `ok`, and the
 * report says there was no check; the warm-up is not shortened (it is the model's own settling time, not log time).
 * Workspace model: after the stages the draft model is converted by `ops migrate --time-unit hour` (discover works
 * in hours) into `model-package.json` — a 1.0 package that `ops validate`, `ops next` and `ops backtest` read; copy
 * it to the workspace `model.json` (or merge it into an existing one) — see `result.package`.
 */
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { opsMain, writeAtomic, toJson, restoredCount, DISCOVER_LINE, isDiscoverDataLine, type RestoredCount } from './ops-run.js';
import { startsWithPair, stripPair, tr } from '@ops/core';
import { ADAPTERS as IMPORT_ADAPTERS, discoverTz } from './ops-import.js';
import { parseLog } from '../logic/import-log.js';
import { importSandbox, type SandboxNet } from '../logic/sandbox.js';
import { HOLDOUT_DEFAULT, holdoutProblem, splitLogByTime } from '../logic/holdout.js';

export const DRAFT_USAGE = 'usage: ops draft <выгрузка> --adapter rentprog|csv|bot|events [--map <маппинг.json>] [--tz пояс] [--spans] --dir <каталог> [--holdout доля] [--R n] [--seed n] [--no-voi]';
export const DRAFT_USAGE_EN = 'usage: ops draft <export> --adapter rentprog|csv|bot|events [--map <mapping.json>] [--tz zone] [--spans] --dir <folder> [--holdout share] [--R n] [--seed n] [--no-voi]';
export const DRAFT_ADAPTERS = [...IMPORT_ADAPTERS, 'events'] as const;
export type DraftAdapter = typeof DRAFT_ADAPTERS[number];
/** kind of the gaps file: read by the field-questions flow */
export const DRAFT_GAPS_KIND = 'ops-architect/draft-gaps';
export const DRAFT_GAPS_VERSION = 1;
/** acceptance threshold: a draft takes no longer than a day */
export const DRAFT_DAY_MS = 24 * 3600 * 1000;

export interface DraftArgs { source: string; adapter: DraftAdapter; map?: string; tz?: string; spans?: boolean; dir: string; holdout: number; R?: number; seed?: number; voi: boolean }

export function parseDraftArgs(argv: readonly string[]): { ok: true; a: DraftArgs } | { ok: false; error: string } {
  const pos: string[] = []; const seen = new Set<string>(); const v: Record<string, string> = {};
  let voi = true; let spans = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    if (seen.has(a)) return { ok: false, error: tr(`флаг ${a} повторён`, `flag ${a} repeated`) };
    seen.add(a);
    if (a === '--no-voi') { voi = false; continue; }
    if (a === '--spans') { spans = true; continue; }
    if (!['--adapter', '--map', '--tz', '--dir', '--holdout', '--R', '--seed'].includes(a)) return { ok: false, error: tr(`неизвестный флаг ${a}`, `unknown flag ${a}`) };
    const x = argv[i + 1];
    if (x === undefined || x.startsWith('--')) return { ok: false, error: tr(`${a}: нужно значение`, `${a}: a value is needed`) };
    v[a] = x; i++;
  }
  if (pos.length !== 1) return { ok: false, error: tr(`нужен ровно один файл клиента, получено ${pos.length}`, `exactly one client file is needed, got ${pos.length}`) };
  const ad = v['--adapter'];
  if (ad === undefined) return { ok: false, error: tr(`нужен --adapter (${DRAFT_ADAPTERS.join(' | ')}): формат выгрузки не угадывается`, `--adapter is needed (${DRAFT_ADAPTERS.join(' | ')}): the export format is not guessed`) };
  if (!(DRAFT_ADAPTERS as readonly string[]).includes(ad)) return { ok: false, error: tr(`--adapter: ${DRAFT_ADAPTERS.join(' | ')}, получено «${ad}»`, `--adapter: ${DRAFT_ADAPTERS.join(' | ')}, got "${ad}"`) };
  if (ad === 'bot' && (v['--map'] !== undefined || v['--tz'] !== undefined)) return { ok: false, error: tr('--adapter bot: --map и --tz не нужны — вид задачи бота и есть этап, метки бота абсолютные', '--adapter bot: --map and --tz are not needed; the bot task kind is the step, the bot timestamps are absolute') };
  if (ad === 'events' && (v['--map'] !== undefined || v['--tz'] !== undefined)) return { ok: false, error: tr('--adapter events: вход уже журнал событий — --map и --tz не нужны (у журнала ISO в UTC)', '--adapter events: the input is already an event journal; --map and --tz are not needed (the journal has ISO in UTC)') };
  if (spans && ad !== 'csv' && ad !== 'rentprog') return { ok: false, error: tr(`--spans — режим отметок импорта, только для --adapter csv | rentprog (получено «${ad}»)`, `--spans is an import timestamp mode, only for --adapter csv | rentprog (got "${ad}")`) };
  if (v['--dir'] === undefined) return { ok: false, error: tr('нужен --dir <каталог> — туда пишутся журнал, черновик, модель, отчёт и пробелы', '--dir <folder> is needed: the journal, draft, model, report and gaps are written there') };
  let holdout = HOLDOUT_DEFAULT;
  if (v['--holdout'] !== undefined) {
    if (!/^\d+(\.\d+)?$/.test(v['--holdout'])) return { ok: false, error: tr(`--holdout: «${v['--holdout']}» — не доля`, `--holdout: "${v['--holdout']}" is not a share`) };
    holdout = Number(v['--holdout']);
    const bad = holdoutProblem(holdout);
    if (bad !== null) return { ok: false, error: `--holdout: ${bad}` };
  }
  const int = (f: string): number | undefined | string => {
    const s = v[f]; if (s === undefined) return undefined;
    return /^\d+$/.test(s) && Number(s) >= 1 ? Number(s) : tr(`${f}: «${s}» — нужно целое ≥ 1`, `${f}: "${s}", an integer ≥ 1 is needed`);
  };
  const R = int('--R'); const seed = int('--seed');
  if (typeof R === 'string') return { ok: false, error: R };
  if (typeof seed === 'string') return { ok: false, error: seed };
  return { ok: true, a: { source: pos[0]!, adapter: ad as DraftAdapter, ...(v['--map'] !== undefined ? { map: v['--map'] } : {}), ...(v['--tz'] !== undefined ? { tz: v['--tz'] } : {}), ...(spans ? { spans } : {}), dir: v['--dir'], holdout, ...(R !== undefined ? { R } : {}), ...(seed !== undefined ? { seed } : {}), voi } };
}

/* ── journal time zone → hours from UTC for the discover weekly rhythm ───── */

/**
 * Zone offset in hours at the moment `atIso`. A number (+03:00, -5) is taken as is; IANA (Europe/Moscow) is resolved
 * via Intl at the journal start (DST inside the journal is ignored — an assumption, reported). null — no zone or not recognised.
 */
export function tzHours(tz: string | null, atIso: string | undefined): { h: number; how: string } | null {
  if (tz === null) return null;
  const num = discoverTz(tz);
  const m = / --tz (-?\d+(\.\d+)?)$/.exec(num);
  if (m !== null) return { h: Number(m[1]), how: tr(`пояс ${tz}`, `zone ${tz}`) };
  if (num === '') return { h: 0, how: tr(`пояс ${tz}`, `zone ${tz}`) };
  try {
    const at = new Date(atIso ?? Date.now());
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
    const g = (t: string): number => Number(parts.find((p) => p.type === t)!.value);
    const local = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
    const h = Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60000) / 60;
    return { h, how: tr(`пояс ${tz} на начало журнала = UTC${h >= 0 ? '+' : ''}${h} (переход на летнее время внутри журнала не учтён — допущение)`, `zone ${tz} at the journal start = UTC${h >= 0 ? '+' : ''}${h} (a daylight saving change inside the journal is not counted, an assumption)`) };
  } catch { return null; }
}

/* ── gaps per node ────────────────────────────────────────────────────── */

export type GapKind = 'gap' | 'assumed' | 'interview' | 'unmarked' | 'missing' | 'mismatch' | 'restored' | 'question';
export interface GapItem {
  /** path of a model number ("Reception.serviceCv", "source.lambda") or a check metric ("Reception.wq") */
  path: string;
  /** what is unknown — in words, without formulas or methodology numbers */
  what: string;
  /** why it is unknown: mark, readiness rule, mismatch in the check, restored times */
  why: string;
  kind: GapKind;
  /** where the gap comes from: which step of the path saw it */
  source: 'readiness' | 'backtest' | 'discover' | 'import';
  /** current model number (what the draft holds) — for checking the answer, not for the question */
  value?: number;
  /** part of the minimum needed for a confident answer (flow, step time, presence) */
  core?: boolean;
  /** value of a measurement (readiness --voi): rank, "measure first", metric spread between the range edges */
  voi?: { rank: number; measureFirst: boolean; evppi: number; spread: number };
}
export interface GapNode { node: string; label?: string; kind: 'step' | 'source' | 'class' | 'person' | 'model'; unknowns: GapItem[] }
export interface DraftGaps { kind: typeof DRAFT_GAPS_KIND; version: number; model: string; journal: string; nodes: GapNode[]; counts: Record<GapKind, number> }

const WHAT: Array<[RegExp, string, string]> = [
  [/\.serviceMean$/, 'сколько длится работа на шаге (в среднем)', 'how long the work at the step takes (on average)'],
  [/\.serviceCv$/, 'насколько разное время работы от раза к разу', 'how much the work time differs from time to time'],
  [/\.servers$/, 'сколько человек или мест работают на шаге одновременно', 'how many people or places work at the step at once'],
  [/\.lambda$/, 'сколько заявок приходит', 'how many items arrive'],
  [/^source\.cv$/, 'насколько неровно приходят заявки', 'how unevenly items arrive'],
  [/\.presence$/, 'выходит ли человек в свою смену', 'whether the person comes to their shift'],
  [/\.to\.SINK$/, 'какая доля заявок заканчивается на шаге', 'what share of items ends at the step'],
  [/\.to\./, 'какая доля заявок идёт с шага дальше по этой связи', 'what share of items goes on from the step by this link'],
  [/\.wq$/, 'сколько заявки ждут шага', 'how long items wait for the step'],
  [/\.service$/, 'сколько длится работа на шаге', 'how long the work at the step takes'],
  [/\.span$/, 'сколько заявка проводит на шаге между отметками (ожидание + работа)', 'how long an item spends at the step between timestamps (wait + work)'],
  [/^leadP\d+$|\.leadP\d+$/, 'сколько заявка идёт от входа до конца', 'how long an item takes from entry to the end'],
  [/^throughput$/, 'сколько заявок завершается за неделю', 'how many items are finished per week'],
];
const whatOf = (path: string): string => { const w = WHAT.find(([re]) => re.test(path)); return w !== undefined ? tr(w[1], w[2]) : tr(`число «${path}»`, `the number "${path}"`); };

/** Node of a path: a step, the entry, a job class, a person or the model as a whole. */
export function nodeOf(path: string, net: Pick<SandboxNet, 'stations'> & { source?: Pick<SandboxNet['source'], 'classes'> } | undefined): { node: string; kind: GapNode['kind'] } {
  if (path === 'source' || path.startsWith('source.')) return { node: 'source', kind: 'source' };
  let m = /^class\.([^.]+)\./.exec(path);
  if (m !== null) return { node: `class:${m[1]}`, kind: 'class' };
  m = /^person\.([^.]+)\./.exec(path);
  if (m !== null) return { node: `person:${m[1]}`, kind: 'person' };
  // a per-class check metric — "<class>.leadP95"
  m = /^(.+)\.leadP\d+$/.exec(path);
  if (m !== null && (net?.source?.classes ?? []).some((c) => c.id === m![1])) return { node: `class:${m[1]}`, kind: 'class' };
  const st = (net?.stations ?? []).filter((s) => path === s.id || path.startsWith(`${s.id}.`)).sort((a, b) => b.id.length - a.id.length)[0];
  if (st !== undefined) return { node: st.id, kind: 'step' };
  return { node: '*', kind: 'model' };
}

interface ReadinessLike {
  missing?: Array<{ path: string; why: string }>;
  params?: Array<{ path: string; value?: number; tag: string | null; tagLabel: string; core: boolean; ok: boolean; fromLog?: boolean; note?: string }>;
  voi?: { items?: Array<{ path: string; evppi: number; spread: number }>; measureFirst?: string | null };
}
interface BacktestLike { rows?: Array<{ metric: string; label: string; log: number; model: number; lo: number; hi: number; diffPct: number; match: boolean; lowN?: boolean }> }

/**
 * Draft gaps per node: numbers not measured (readiness mark), what is missing for a confident answer, what did not
 * match in the check, which steps rest on restored times, import questions. Node order follows the model.
 */
export function draftGaps(i: { net?: SandboxNet; readiness?: ReadinessLike; backtest?: BacktestLike; restored?: RestoredCount; importQuestions?: string[]; model: string; journal: string; /** the model is a discover draft: class flow and transition shares were computed from the journal even though unmarked */ fromJournal?: boolean }): DraftGaps {
  const nodes = new Map<string, GapNode>();
  const at = (path: string): GapNode => {
    const { node, kind } = nodeOf(path, i.net);
    let n = nodes.get(node);
    if (n === undefined) {
      const label = kind === 'step' ? i.net?.stations.find((s) => s.id === node)?.label : undefined;
      n = { node, ...(label !== undefined ? { label } : {}), kind, unknowns: [] };
      nodes.set(node, n);
    }
    return n;
  };
  const voiItems = i.readiness?.voi?.items ?? [];
  const voiOf = (path: string): GapItem['voi'] | undefined => {
    const k = voiItems.findIndex((x) => x.path === path);
    if (k < 0) return undefined;
    return { rank: k + 1, measureFirst: i.readiness?.voi?.measureFirst === path, evppi: voiItems[k]!.evppi, spread: voiItems[k]!.spread };
  };
  const missing = new Map((i.readiness?.missing ?? []).map((m) => [m.path, m.why]));
  // when every class has a profile the classes set the flow — the draft's source.lambda/cv are unused, not a gap
  const classes = i.net?.source?.classes ?? [];
  const byClasses = classes.length > 0 && classes.every((c) => c.profile !== undefined);
  for (const p of i.readiness?.params ?? []) {
    if (p.tag === 'measured' && (p.ok || !p.core)) continue;
    if (byClasses && (p.path === 'source.lambda' || p.path === 'source.cv')) { missing.delete(p.path); continue; }
    // discover draft: class flow and transition shares from the journal without a "measured" mark: not "needs a measurement" but "no mark"
    const journalNoMark = i.fromJournal === true && p.tag === null && (/^class\.[^.]+\.lambda$/.test(p.path) || /\.to\./.test(p.path));
    const kind: GapKind = journalNoMark ? 'unmarked' : p.tag === 'gap' ? 'gap' : p.tag === 'assumed' ? 'assumed' : p.tag === 'interview' ? 'interview' : p.tag === 'measured' ? 'missing' : 'unmarked';
    const why = journalNoMark ? tr('посчитано по журналу при постройке черновика, но метки «замер» в модели нет (Б-980) — проверить, что журнал полон, а не мерить заново', 'counted from the journal when the draft was built, but the model has no "measured" mark (Б-980); check that the journal is complete, do not measure again')
      : missing.get(p.path) ?? `${p.tagLabel}${p.tag === null ? tr(' — откуда число, в модели не записано', ': where the number comes from is not recorded in the model') : ''}${p.note !== undefined ? `; ${p.note}` : ''}`;
    const v = voiOf(p.path);
    at(p.path).unknowns.push({ path: p.path, what: whatOf(p.path), why, kind: !p.ok && p.core && !journalNoMark ? 'missing' : kind, source: 'readiness', ...(p.value !== undefined ? { value: p.value } : {}), core: p.core, ...(v !== undefined ? { voi: v } : {}) });
    missing.delete(p.path);
  }
  for (const [path, why] of missing) at(path).unknowns.push({ path, what: whatOf(path), why, kind: 'missing', source: 'readiness', core: true });
  for (const r of i.backtest?.rows ?? []) {
    if (r.match || r.lowN === true) continue;
    const path = r.metric;
    const f = (x: number): string => (Number.isFinite(x) ? String(+x.toPrecision(3)) : '—');
    at(path).unknowns.push({ path, what: whatOf(path), why: tr(`не сошлось со сверкой на отложенной части журнала: ${r.label} — журнал ${f(r.log)}, модель ${f(r.model)} [${f(r.lo)}; ${f(r.hi)}]`, `did not match the check on the held-out part of the journal: ${r.label}: journal ${f(r.log)}, model ${f(r.model)} [${f(r.lo)}; ${f(r.hi)}]`), kind: 'mismatch', source: 'backtest' });
  }
  for (const [step, c] of Object.entries(i.restored?.bySteps ?? {})) {
    const path = `${step}.restored`;
    at(i.net?.stations.some((s) => s.id === step) === true ? `${step}.serviceMean` : path).unknowns.push({ path, what: tr('когда на самом деле поступила, взята и закончена работа на шаге', 'when the work at the step really arrived, was taken and was finished'), why: tr(`у ${c.n} из ${c.of} визитов шага времена восстановлены (плановые или вписанные задним числом), черновик построен и по ним`, `${c.n} of ${c.of} step visits have restored times (planned or written in later); the draft is built on them too`), kind: 'restored', source: 'discover' });
  }
  for (const q of i.importQuestions ?? []) at('*').unknowns.push({ path: '*', what: tr('как читать выгрузку', 'how to read the export'), why: q, kind: 'question', source: 'import' });
  const order = (n: GapNode): number => {
    if (n.kind === 'source') return -2;
    if (n.kind === 'class') return -1;
    if (n.kind === 'step') return i.net?.stations.findIndex((s) => s.id === n.node) ?? 0;
    return n.kind === 'person' ? 1e6 : 1e7;
  };
  const list = [...nodes.values()].filter((n) => n.unknowns.length > 0).sort((a, b) => order(a) - order(b));
  const counts = { gap: 0, assumed: 0, interview: 0, unmarked: 0, missing: 0, mismatch: 0, restored: 0, question: 0 } as Record<GapKind, number>;
  for (const n of list) for (const u of n.unknowns) counts[u.kind]++;
  return { kind: DRAFT_GAPS_KIND, version: DRAFT_GAPS_VERSION, model: i.model, journal: i.journal, nodes: list, counts };
}

/* ── path stages ──────────────────────────────────────────────────────── */

export interface DraftStage {
  id: 'import' | 'discover' | 'apply-fit' | 'validate' | 'backtest' | 'readiness';
  /** the command as you would type it by hand (file names without the directory) */
  cmd: string;
  status: 'ok' | 'invalid' | 'refused' | 'error' | 'skipped';
  code: number | null;
  ms: number;
  /** envelope of the step in the directory */
  file?: string;
  why?: string;
}

export interface DraftReport {
  source: string;
  adapter: DraftAdapter;
  stages: DraftStage[];
  timing: { totalMs: number; withinDay: boolean; note: string };
  /** what came from data: draft numbers from the journal */
  fromData: string[];
  /** what is assumed rather than measured */
  assumptions: string[];
  /** what was checked and how it matched */
  verified: { verdict: string | null; summary: string | null; rows: Array<{ label: string; log: number; model: number; lo: number; hi: number; match: boolean }>; notes: string[] };
  gaps: { file: string; nodes: number; counts: Record<GapKind, number> };
  files: Record<string, string>;
  /** the draft model as a 1.0 package (ops migrate --time-unit hour) for the workspace model.json; absent — no model */
  package?: { file: string; status: string; why?: string; next: string };
}

type Captured = { code: number; out: string; log: string[]; ms: number };

async function runOps(argv: string[]): Promise<Captured> {
  let out = ''; const log: string[] = [];
  const t0 = performance.now();
  const code = await opsMain(argv, (s) => { log.push(s); }, (s) => { out += s; });
  return { code, out, log, ms: performance.now() - t0 };
}

const parseDoc = (s: string): OpsDoc<Record<string, unknown>> | undefined => {
  try { const d = JSON.parse(s) as OpsDoc<Record<string, unknown>>; return typeof d === 'object' && d !== null && 'status' in d ? d : undefined; } catch { return undefined; }
};
const readDoc = (f: string): OpsDoc<Record<string, unknown>> | undefined => { try { return parseDoc(readFileSync(f, 'utf-8')); } catch { return undefined; } };

/** The whole path. `say` — a progress line (stderr in the CLI). */
export async function draftRun(a: DraftArgs, say: (s: string) => void = () => {}): Promise<{ doc: OpsDoc<DraftReport>; gaps?: DraftGaps }> {
  const dir = a.dir;
  // files of a previous run in the same directory must not pass for fresh ones — removed before the start (own names only)
  const clear = (f: string): void => { try { unlinkSync(f); } catch { /* absent — fine */ } };
  const F = {
    journal: a.adapter === 'events' ? a.source : join(dir, 'journal.csv'),
    import: join(dir, '01-import.json'), discover: join(dir, '02-discover.json'), draft: join(dir, 'draft-net.json'), fits: join(dir, 'fits.json'),
    applyFit: join(dir, '03-apply-fit.json'), model: join(dir, 'model.json'), validate: join(dir, '04-validate.json'),
    backtest: join(dir, '05-backtest.json'), readiness: join(dir, '06-readiness.json'), report: join(dir, 'draft-report.json'), gaps: join(dir, 'gaps.json'),
    pkg: join(dir, 'model-package.json'), migrate: join(dir, '07-package.json'),
  };
  const b = (f: string): string => basename(f);
  for (const [k, f] of Object.entries(F)) if (!(k === 'journal' && a.adapter === 'events') && resolve(f) !== resolve(a.source)) clear(f); // never touch the client's input
  const stages: DraftStage[] = [];
  const warns: OpsIssue[] = [];
  const total0 = performance.now();
  const N = 6;
  const done = (s: DraftStage): void => {
    stages.push(s);
    say(`ops draft: [${stages.length}/${N}] ${s.id} — ${s.status}${s.code !== null ? ` (${tr('код', 'code')} ${s.code})` : ''}, ${(s.ms / 1000).toFixed(1)} ${tr('с', 's')}${s.why !== undefined ? ` — ${s.why}` : ''}`);
  };
  const skip = (id: DraftStage['id'], cmd: string, why: string): void => done({ id, cmd, status: 'skipped', code: null, ms: 0, why });
  const step = async (id: DraftStage['id'], argv: string[], envFile: string, fromStdout: boolean): Promise<OpsDoc<Record<string, unknown>> | undefined> => {
    const r = await runOps(argv);
    if (fromStdout) { try { writeAtomic(envFile, r.out); } catch { /* the envelope was not written — the status below comes from the code */ } }
    const d = fromStdout ? parseDoc(r.out) : readDoc(envFile);
    const err = d?.errors?.[0]?.text;
    // the checked part is shorter than the engine's minimum window: not a failure of the draft — no check, said so
    const short = id === 'backtest' && d?.errors?.[0]?.code === 'E_BACKTEST_WINDOW';
    // code 2/3 — argument error or nothing written: an envelope on disk (if any) is not from this run
    done({ id, cmd: `ops ${argv.map((x) => (x.includes('/') || x.includes('\\') ? b(x) : x)).join(' ')}`, status: short ? 'skipped' : r.code === 2 || r.code === 3 ? 'error' : d?.status ?? 'error', code: r.code, ms: r.ms, file: b(envFile), ...(err !== undefined ? { why: short ? tr(`сверки нет: ${err}`, `no check: ${err}`) : err } : {}) });
    return d;
  };

  // 1. import
  let tzFlag: string[] = [];
  let tzNote: string | undefined;
  let importQuestions: string[] = [];
  let importDoc: OpsDoc<Record<string, unknown>> | undefined;
  if (a.adapter === 'events') skip('import', '—', tr('вход уже журнал событий (--adapter events)', 'the input is already an event journal (--adapter events)'));
  else {
    importDoc = await step('import', ['import', a.source, '--adapter', a.adapter, ...(a.map !== undefined ? ['--map', a.map] : []), ...(a.tz !== undefined ? ['--tz', a.tz] : []), ...(a.spans === true ? ['--spans'] : []), '--out', F.journal, '--report', F.import], F.import, false);
    const rep = (importDoc?.result as { report?: { tz?: { applied: string | null }; period?: { from: string }; questions?: string[] } } | undefined)?.report;
    importQuestions = rep?.questions ?? [];
    const tz = tzHours(rep?.tz?.applied ?? null, rep?.period?.from);
    if (tz !== null && tz.h !== 0) { tzFlag = ['--tz', String(tz.h)]; tzNote = tz.how; }
    else if (tz !== null) tzNote = tz.how;
  }
  const haveJournal = existsSync(F.journal) && (a.adapter === 'events' || stages[0]!.status === 'ok');
  // 2. discover
  let discoverDoc: OpsDoc<Record<string, unknown>> | undefined;
  if (!haveJournal) skip('discover', 'ops discover', tr('журнала событий нет — импорт не прошёл', 'no event journal: the import failed'));
  else discoverDoc = await step('discover', ['discover', F.journal, '--out', F.draft, '--holdout', String(a.holdout), '--fit-out', F.fits, ...tzFlag], F.discover, true);
  const haveDraft = discoverDoc !== undefined && discoverDoc.status !== 'error' && existsSync(F.draft);
  // 3. apply-fit
  let modelFile = F.draft;
  if (!haveDraft || discoverDoc?.status !== 'ok') skip('apply-fit', 'ops apply-fit', discoverDoc === undefined ? tr('черновика нет', 'no draft') : tr(`черновик не прошёл проверку (discover — ${discoverDoc.status})`, `the draft did not pass the check (discover: ${discoverDoc.status})`));
  else if (!existsSync(F.fits)) skip('apply-fit', 'ops apply-fit', tr('файла подбора формы нет', 'no shape fit file'));
  else {
    const d = await step('apply-fit', ['apply-fit', F.draft, '--fits', F.fits, '--out', F.model], F.applyFit, true);
    if (d?.status === 'ok' && existsSync(F.model)) modelFile = F.model;
    else warns.push(warnIssue('E_DRAFT', tr(`форма времени работы не перенесена (apply-fit — ${d?.status ?? 'error'}): дальше — черновик discover без формы`, `the work time shape is not moved (apply-fit: ${d?.status ?? 'error'}); next is the discover draft without a shape`)));
  }
  const haveModel = haveDraft && discoverDoc?.status === 'ok';
  // 4. validate
  if (!haveModel) skip('validate', 'ops validate', tr('модели нет', 'no model'));
  else await step('validate', ['validate', modelFile, '--out', F.validate], F.validate, false);
  // 5. backtest — without --holdout: the split comes from the network, checked on the hold-out part only
  const runFlags = [...(a.R !== undefined ? ['--R', String(a.R)] : []), ...(a.seed !== undefined ? ['--seed', String(a.seed)] : [])];
  let btDoc: OpsDoc<Record<string, unknown>> | undefined;
  if (!haveModel) skip('backtest', 'ops backtest', tr('модели нет', 'no model'));
  else {
    btDoc = await step('backtest', ['backtest', modelFile, '--log', F.journal, '--out', F.backtest, ...runFlags], F.backtest, false);
    if (btDoc?.errors?.[0]?.code === 'E_BACKTEST_WINDOW') warns.push(warnIssue('E_DRAFT_STAGE', tr(`backtest пропущен — ${btDoc.errors[0]!.text}`, `backtest skipped: ${btDoc.errors[0]!.text}`)));
  }
  // 6. readiness --voi (if VOI refuses — readiness without VOI, so that gaps still exist)
  let rdDoc: OpsDoc<Record<string, unknown>> | undefined;
  if (!haveModel) skip('readiness', 'ops readiness --voi', tr('модели нет', 'no model'));
  else {
    rdDoc = await step('readiness', ['readiness', modelFile, ...(a.voi ? ['--voi', ...runFlags] : []), '--out', F.readiness], F.readiness, false);
    if (rdDoc?.result === undefined && a.voi) {
      warns.push(warnIssue('E_DRAFT', tr(`readiness --voi: ${rdDoc?.errors?.[0]?.text ?? 'отказ'} — пробелы взяты из готовности без ценности информации`, `readiness --voi: ${rdDoc?.errors?.[0]?.text ?? 'refused'}; the gaps are taken from readiness without the value of information`)));
      const r = await runOps(['readiness', modelFile, '--out', F.readiness]);
      rdDoc = readDoc(F.readiness);
      const last = stages[stages.length - 1]!;
      last.ms += r.ms;
      // the fallback readiness without VOI passed — the stage is ok, the VOI refusal goes into the reason and a warning
      if (rdDoc?.status === 'ok' && r.code === 0) { last.why = tr(`VOI: ${last.why ?? 'отказ'}; пробелы — по готовности без VOI`, `VOI: ${last.why ?? 'refused'}; the gaps are by readiness without VOI`); last.status = 'ok'; }
    }
  }
  const totalMs = performance.now() - total0;

  // the draft model as a 1.0 package for the workspace (ops next / validate / backtest read it)
  let pkg: DraftReport['package'];
  if (haveModel && existsSync(modelFile)) {
    const r = await runOps(['migrate', modelFile, '--out', F.pkg, '--time-unit', 'hour']);
    try { writeAtomic(F.migrate, r.out); } catch { /* the envelope was not written — the status below comes from the code */ }
    const d = parseDoc(r.out);
    pkg = r.code === 0 && existsSync(F.pkg)
      ? { file: b(F.pkg), status: d?.status ?? 'ok', next: tr(`скопируйте ${b(F.pkg)} в model.json рабочей папки (или перенесите из него шаги и числа в существующую модель), затем ops validate и ops next <папка> --log ${b(F.journal)}`, `copy ${b(F.pkg)} to model.json of the work folder (or move its steps and numbers into an existing model), then ops validate and ops next <folder> --log ${b(F.journal)}`) }
      : { file: b(F.pkg), status: d?.status ?? 'error', why: d?.errors?.[0]?.text ?? tr(`ops migrate — код ${r.code}`, `ops migrate: code ${r.code}`), next: `ops migrate ${b(modelFile)} --out ${b(F.pkg)} --time-unit hour` };
    if (pkg.why !== undefined) warns.push(warnIssue('E_DRAFT', tr(`пакет модели не записан: ${pkg.why}`, `the model package is not written: ${pkg.why}`)));
  }

  // report
  let net: SandboxNet | undefined;
  try { if (haveModel) net = importSandbox(readFileSync(modelFile, 'utf-8')).net; } catch { /* the model is unreadable — gaps without nodes */ }
  let restored: RestoredCount | undefined;
  // the same training part as in discover
  try { if (haveJournal) { const recs = parseLog(readFileSync(F.journal, 'utf-8')).records; restored = restoredCount(splitLogByTime(recs, a.holdout).train); } } catch { /* the journal was not parsed — discover has already said so */ }
  const dLines = ((discoverDoc?.result as { report?: string[] } | undefined)?.report ?? []);
  const imp = (importDoc?.result as { report?: { events?: { written: number }; cases?: number; period?: { from: string; to: string }; assumptions?: string[] } } | undefined)?.report;
  const fitRows = ((readDoc(F.applyFit)?.result as { rows?: Array<{ step: string; status: string; to?: string; why: string }> } | undefined)?.rows ?? []);
  const rd = rdDoc?.result as (ReadinessLike & { assumptions?: Array<{ text: string; kind: string }>; counts?: Record<string, number> }) | undefined;
  const fromData = [
    ...(imp !== undefined ? [tr(`журнал событий из выгрузки: ${imp.events?.written ?? '—'} событий, ${imp.cases ?? '—'} заявок${imp.period !== undefined ? `, ${imp.period.from} … ${imp.period.to}` : ''}`, `event journal from the export: ${imp.events?.written ?? '—'} events, ${imp.cases ?? '—'} items${imp.period !== undefined ? `, ${imp.period.from} … ${imp.period.to}` : ''}`)] : []),
    ...dLines.filter(isDiscoverDataLine).map((l) => stripPair(l, DISCOVER_LINE.change)),
    ...fitRows.filter((r) => r.status === 'applied').map((r) => tr(`форма времени работы «${r.step}» — ${r.to}: ${r.why}`, `work time shape "${r.step}": ${r.to}: ${r.why}`)),
    ...(rd?.params ?? []).filter((p) => p.tag === 'measured').map((p) => tr(`${p.path} = ${p.value ?? '—'} — замер (журнал)`, `${p.path} = ${p.value ?? '—'}: measured (journal)`)),
  ];
  const assumptions = [
    ...(tzNote !== undefined ? [tr(`час недели: ${tzNote}`, `hour of week: ${tzNote}`)] : []),
    ...(imp?.assumptions ?? []),
    ...dLines.filter((l) => startsWithPair(l, DISCOVER_LINE.assumption)).map((l) => stripPair(l, DISCOVER_LINE.assumption)),
    ...(rd?.assumptions ?? []).map((x) => x.text),
  ];
  const bt = btDoc?.result as (BacktestLike & { verdict?: string; summary?: string; notes?: string[] }) | undefined;
  const verified: DraftReport['verified'] = {
    verdict: bt?.verdict ?? null, summary: bt?.summary ?? (btDoc !== undefined ? tr(`сверки нет: ${btDoc.errors?.[0]?.text ?? btDoc.status}`, `no check: ${btDoc.errors?.[0]?.text ?? btDoc.status}`) : null),
    rows: (bt?.rows ?? []).map((r) => ({ label: r.label, log: r.log, model: r.model, lo: r.lo, hi: r.hi, match: r.match })), notes: bt?.notes ?? [],
  };
  const gaps = draftGaps({ ...(net !== undefined ? { net } : {}), ...(rd !== undefined ? { readiness: rd } : {}), ...(bt !== undefined ? { backtest: bt } : {}), ...(restored !== undefined ? { restored } : {}), importQuestions, model: b(modelFile), journal: b(F.journal), fromJournal: true });
  const withinDay = totalMs <= DRAFT_DAY_MS;
  const report: DraftReport = {
    source: b(a.source), adapter: a.adapter, stages,
    timing: { totalMs: Math.round(totalMs), withinDay, note: tr(`машинное время пути ${(totalMs / 1000).toFixed(1)} с${withinDay ? ' — в пределах суток' : ' — ДОЛЬШЕ суток'}; время человека (выгрузить файл, написать маппинг, прочитать отчёт) не мерится`, `machine time of the path ${(totalMs / 1000).toFixed(1)} s${withinDay ? ', within a day' : ', LONGER than a day'}; human time (export the file, write the mapping, read the report) is not measured`) },
    fromData, assumptions, verified,
    gaps: { file: b(F.gaps), nodes: gaps.nodes.length, counts: gaps.counts },
    files: { journal: b(F.journal), draft: b(F.draft), fits: b(F.fits), model: b(modelFile), report: b(F.report), ...(pkg?.why === undefined && pkg !== undefined ? { package: pkg.file } : {}) },
    ...(pkg !== undefined ? { package: pkg } : {}),
  };
  for (const s of stages) if (s.status !== 'ok' && s.status !== 'skipped') warns.push(warnIssue('E_DRAFT_STAGE', `${s.id}: ${s.status}${s.why !== undefined ? ` — ${s.why}` : ''}`));
  // a skipped stage is fine only where skipping is a stated rule: import of a ready journal, backtest on a too-short window
  const skipOk = (s: DraftStage): boolean => s.status === 'skipped' && (s.id === 'import' || (s.id === 'backtest' && haveModel));
  const allOk = stages.every((s) => s.status === 'ok' || skipOk(s));
  const meta = opsMeta('draft', { file: b(a.source), adapter: a.adapter, ...(a.spans === true ? { spans: true } : {}), holdout: a.holdout, ...(a.R !== undefined ? { replications: a.R } : {}), ...(a.seed !== undefined ? { seed: a.seed } : {}), voi: a.voi });
  const doc = allOk ? envelope('ok', meta, [], warns, report)
    : envelope(haveModel ? 'invalid' : 'refused', meta, [issue('E_DRAFT', tr(`путь не прошёл целиком: ${stages.filter((s) => s.status !== 'ok' && !skipOk(s)).map((s) => `${s.id} — ${s.status}${s.why !== undefined ? ` (${s.why})` : ''}`).join('; ')}`, `the path did not pass in full: ${stages.filter((s) => s.status !== 'ok' && !skipOk(s)).map((s) => `${s.id}: ${s.status}${s.why !== undefined ? ` (${s.why})` : ''}`).join('; ')}`))], warns, report);
  return { doc, gaps };
}

export async function opsDraftMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const p = parseDraftArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${tr(DRAFT_USAGE, DRAFT_USAGE_EN)}`); stdout(toJson(envelope('error', opsMeta('draft'), [issue('E_ARGS', p.error)]))); return 2; }
  const a = p.a;
  // a missing directory is created (as ops start does); a file in its place is an error
  let isDir = false;
  try { isDir = statSync(a.dir).isDirectory(); } catch {
    try { mkdirSync(a.dir, { recursive: true }); isDir = true; log(tr(`ops: каталог создан: ${resolve(a.dir)}`, `ops: folder created: ${resolve(a.dir)}`)); } catch (e) {
      const m = tr(`--dir: каталог ${resolve(a.dir)} не создан (${(e as { code?: string }).code ?? 'ошибка'})`, `--dir: folder ${resolve(a.dir)} is not created (${(e as { code?: string }).code ?? 'error'})`); log(`ops: ${m}`); stdout(toJson(envelope('error', opsMeta('draft'), [issue('E_ARGS', m)]))); return 2;
    }
  }
  if (!isDir) { const e = tr(`--dir: ${resolve(a.dir)} — не каталог`, `--dir: ${resolve(a.dir)} is not a folder`); log(`ops: ${e}`); stdout(toJson(envelope('error', opsMeta('draft'), [issue('E_ARGS', e)]))); return 2; }
  if (resolve(a.source).startsWith(resolve(a.dir)) && a.adapter !== 'events' && basename(a.source) === 'journal.csv') {
    const e = tr('выгрузка лежит в --dir под именем journal.csv — путь стёр бы её; положите выгрузку в другое место', 'the export is in --dir under the name journal.csv and the path would erase it; put the export elsewhere'); stdout(toJson(envelope('error', opsMeta('draft'), [issue('E_ARGS', e)]))); return 2;
  }
  const { doc, gaps } = await draftRun(a, log);
  try {
    if (gaps !== undefined) writeAtomic(join(a.dir, 'gaps.json'), toJson(gaps));
    writeAtomic(join(a.dir, 'draft-report.json'), toJson(doc));
  } catch (e) { log(tr(`ops: отчёт не записан: ${e instanceof Error ? e.message : String(e)}`, `ops: the report is not written: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
  const r = doc.result!;
  log(tr(`ops draft: время пути ${(r.timing.totalMs / 1000).toFixed(1)} с — ${r.stages.map((s) => `${s.id} ${(s.ms / 1000).toFixed(1)} с`).join(', ')}`, `ops draft: path time ${(r.timing.totalMs / 1000).toFixed(1)} s: ${r.stages.map((s) => `${s.id} ${(s.ms / 1000).toFixed(1)} s`).join(', ')}`));
  log(tr(`ops draft: из данных ${r.fromData.length} · допущений ${r.assumptions.length} · сверка: ${r.verified.summary ?? '—'}`, `ops draft: from data ${r.fromData.length} · assumptions ${r.assumptions.length} · check: ${r.verified.summary ?? '—'}`));
  log(tr(`ops draft: пробелы — ${r.gaps.nodes} узлов (${Object.entries(r.gaps.counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ')}) → ${join(a.dir, 'gaps.json')}`, `ops draft: gaps in ${r.gaps.nodes} nodes (${Object.entries(r.gaps.counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ')}) → ${join(a.dir, 'gaps.json')}`));
  if (r.package !== undefined) log(tr(`ops draft: пакет модели ${r.package.why === undefined ? `→ ${join(a.dir, r.package.file)}; дальше: ${r.package.next}` : `не записан — ${r.package.why}`}`, `ops draft: model package ${r.package.why === undefined ? `→ ${join(a.dir, r.package.file)}; next: ${r.package.next}` : `not written: ${r.package.why}`}`));
  log(`ops draft: ${doc.status} → ${join(a.dir, 'draft-report.json')}`);
  stdout(toJson(doc));
  return doc.code;
}
