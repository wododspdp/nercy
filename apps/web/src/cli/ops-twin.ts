/**
 * `ops twin` — live twin: the journal in windows against the model, drift, recalibration with a diff.
 *
 *   ops twin <net.json> <journal.csv|journal.jsonl> [--window-days 7] [--alpha 0.05] [--since ISO] [--map kind=step[,…]] [--tz h]
 *            [--R 20] [--seed n] [--warmup t] [--windows-per-rep 12] [--recal-out <new.json>]
 *            [--forecasts <forecasts.jsonl> [--metric m]] [--state <twin-state.json>] [--out f]
 *
 * The journal formats are the same as for `ops calibrate-journal` and the output of `ops import` (generic event journal
 * with ISO time, or the bot journal with a chain). The math is in logic/twin.ts (windows, band, z, CUSUM); here —
 * reading, the model run, recalibration.
 *
 * The GATE is a live journal AFTER go-live. `--since` is the date of go-live / last calibration: windows before it are
 * skipped (the model may have been fitted on them — checking against them is circular). Without `--since` the twin
 * works but the output is marked as not post-go-live, hence not evidence. The code cannot know whether the journal is
 * live: the owner decides by naming the date.
 *
 * Recalibration is only a proposal: a new model is written ONLY with `--recal-out` into a NEW file (an existing file or
 * the model file itself — refusal) plus a migration record `<new>.migration.json` (was/became/interval/source, hashes
 * of both models and the journal, how the main conclusions changed). The old model is never overwritten.
 *
 * `--forecasts` links to the forecast registry: first `forecast check` of the registry against this journal, then
 * `forecast record` for the next window (length — the twin window). `--state` — a copy of the registry head
 * (seq + hash) from the previous launch: an erased or rewritten registry tail is an error (partial protection: the
 * anchor lives on the same machine).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { confidenceIntervalT } from '@ops/analytic';
import { importSandbox, exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { setMark } from '../logic/param-marks.js';
import { readEventsCsv, stepObservations, type JEvent } from '../logic/event-journal.js';
import { visitLogRep } from '../logic/org-view.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { detectDrift, journalWindows, modelWindows, METRIC_WORD, type ModelVisit, type StepWindows, type TwinDrift, type TwinMetric, type TwinSeries } from '../logic/twin.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, packageAsSandboxText, writeAtomic } from './ops-run.js';
import { botEvents, calibrateObs, emitDoc, isBotJournal, isImportNote, lifecycles, matchKind, modelUnit, parseMap, samePath, verifyBotJournal, withLayers, MIN_N, type Change, type ModelUnit } from './ops-calibrate-journal.js';

export const TWIN_KIND = 'ops-twin-migration';
export const TWIN_USAGE = 'usage: ops twin <net.json> <журнал.csv|journal.jsonl> [--window-days 7] [--alpha 0.05] [--since ISO] [--map вид=шаг[,…]] [--tz ч] [--R n] [--seed n] [--warmup t] [--windows-per-rep n] [--recal-out <новая.json>] [--forecasts <прогнозы.jsonl> [--metric m]] [--state <twin-state.json>] [--out f]';

export const TWIN_DEFINITIONS = [
  'окно — отрезок --window-days суток от полуночи (по --tz) первого события журнала или от --since; незакрытое последнее окно не сверяется',
  'метрики шага: поток — визитов, пришедших в окно; ожидание — среднее «взято − поступление» пришедших в окно; работа — среднее «завершено − взято» (длительность без пауз, если есть) взятых в окно с исходом «выполнено»; восстановленное время — не в ожидании и работе',
  `ожидаемое — распределение той же метрики по окнам той же длины в прогоне модели (R повторов × окна после разогрева): шум выборки окна + разброс повторов; полоса — 2,5–97,5 %`,
  'отклонение окна: z = Φ⁻¹(средний ранг значения журнала среди окон модели) × √((1 − ρ)/(1 + ρ)), ρ — лаг-1 автокорреляция окон модели внутри повтора (0…0,8)',
  'дрейф: двусторонний CUSUM (k = 0,5) по z; порог h — под «хотя бы одна ложная тревога по любому ряду за весь журнал ≤ α» (Шидак по рядам, Монте-Карло на N(0, 1)); α — на ОДИН разбор журнала: при регулярных запусках по растущему журналу общий риск ложной тревоги выше (Б-1046); начало сдвига — окно, после которого сдвиг среднего z максимально значим (ОМП по всему ряду, не позже тревоги)',
  'конец журнала: окно идёт в ожидание/работу, только если от его конца до конца журнала не меньше 99 %-квантиля ожидания/работы шага в модели (иначе не взятые к концу визиты занизили бы среднее); начало окон — 0,5 %-квантиль замеренных поступлений; восстановленные поступления в поток не идут (перенос задачи — не новый приход)',
  'допущения: модель с верными параметрами (их неопределённость в полосу не входит — Б-762); окна после поправки на ρ независимы; окно в целое число недель не зависит от дня недели (иначе — Б-765)',
  `перекалибровка — по окнам с начала сдвига: время работы — калибратор журнала (≥ ${MIN_N} работ, как ops calibrate-journal), поток входа — λ × (среднее журнала / среднее модели) при потоке без профиля; ожидание — следствие, не вход: не подбирается`,
];

interface TArgs {
  net: string; journal: string; windowDays: number; alpha: number; since?: string; map?: string; tz: number;
  R: number; seed: number; warmup?: number; wpr: number; recalOut?: string; forecasts?: string; metric?: string; state?: string; out: string;
}

export function parseTwinArgs(argv: readonly string[]): { ok: true; a: TArgs } | { ok: false; error: string } {
  const pos: string[] = []; const s: Record<string, string> = {};
  const FLAGS = new Set(['--window-days', '--alpha', '--since', '--map', '--tz', '--R', '--seed', '--warmup', '--windows-per-rep', '--recal-out', '--forecasts', '--metric', '--state', '--out']);
  for (let i = argv[0] === 'twin' ? 1 : 0; i < argv.length; i++) {
    const x = argv[i]!;
    if (x.startsWith('--')) {
      if (!FLAGS.has(x)) return { ok: false, error: `неизвестный флаг ${x}` };
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return { ok: false, error: `${x}: нужно значение` };
      if (s[x] !== undefined) return { ok: false, error: `${x} указан дважды` };
      s[x] = v; i++;
    } else pos.push(x);
  }
  if (pos.length !== 2) return { ok: false, error: `нужны два файла — модель и журнал, получено ${pos.length}` };
  const num = (f: string, d: number, ok: (n: number) => boolean, what: string): number | string => {
    if (s[f] === undefined) return d;
    const n = Number(s[f]); return Number.isFinite(n) && ok(n) ? n : `${f}: ${what}, получено «${s[f]}»`;
  };
  const windowDays = num('--window-days', 7, (n) => n > 0 && n <= 366, 'суток в окне — число в (0; 366]');
  const alpha = num('--alpha', 0.05, (n) => n > 0 && n < 0.5, 'доля ложных тревог за журнал — число в (0; 0,5)');
  const tz = num('--tz', 0, (n) => n >= -14 && n <= 14, 'часы от UTC — от −14 до 14');
  const R = num('--R', 20, (n) => Number.isInteger(n) && n >= 2 && n <= 200, 'повторов — целое 2…200');
  const seed = num('--seed', SANDBOX_DEFAULTS.seed, (n) => Number.isInteger(n), 'целое');
  const wpr = num('--windows-per-rep', 12, (n) => Number.isInteger(n) && n >= 2 && n <= 500, 'окон в повторе — целое 2…500');
  const warmup = s['--warmup'] === undefined ? undefined : num('--warmup', 0, (n) => n >= 0, 'разогрев — число ≥ 0');
  for (const v of [windowDays, alpha, tz, R, seed, wpr, warmup]) if (typeof v === 'string') return { ok: false, error: v };
  if (s['--since'] !== undefined && !Number.isFinite(Date.parse(s['--since']))) return { ok: false, error: `--since: дата ISO (2026-12-01 или 2026-12-01T09:00:00Z), получено «${s['--since']}»` };
  if (s['--state'] !== undefined && s['--forecasts'] === undefined) return { ok: false, error: '--state — только вместе с --forecasts (якорь головы реестра)' };
  if (s['--metric'] !== undefined && s['--forecasts'] === undefined) return { ok: false, error: '--metric — только вместе с --forecasts (метрика прогноза реестра)' };
  return {
    ok: true,
    a: {
      net: pos[0]!, journal: pos[1]!, windowDays: windowDays as number, alpha: alpha as number, tz: tz as number, R: R as number, seed: seed as number, wpr: wpr as number,
      ...(warmup !== undefined ? { warmup: warmup as number } : {}), ...(s['--since'] !== undefined ? { since: s['--since'] } : {}), ...(s['--map'] !== undefined ? { map: s['--map'] } : {}),
      ...(s['--recal-out'] !== undefined ? { recalOut: s['--recal-out'] } : {}), ...(s['--forecasts'] !== undefined ? { forecasts: s['--forecasts'] } : {}),
      ...(s['--metric'] !== undefined ? { metric: s['--metric'] } : {}), ...(s['--state'] !== undefined ? { state: s['--state'] } : {}), out: s['--out'] ?? '-',
    },
  };
}

/* ── result ─────────────────────────────────────────────────────────────────────── */

export interface DiffRow { param: string; was: number; became: number; interval: { lo: number; hi: number } | null; source: string; tag: 'measured' }
export interface ConclRow { what: string; was: { v: number; lo: number; hi: number }; became: { v: number; lo: number; hi: number }; changed: boolean }
export interface TwinRecal {
  fromWindow: number; fromDate: string; toDate: string;
  diff: DiffRow[];
  /** drift found but not in a model input: why it was not fitted */
  notRecalibrated: Array<{ step: string; metric: TwinMetric; why: string }>;
  conclusions: ConclRow[]; bottleneck: { was: string; became: string };
  written: string | null; migration: string | null;
}
export interface TwinResult {
  period: { from: string; to: string; windows: number; windowDays: number; openTail: boolean };
  gate: { since: string | null; afterRollout: boolean; text: string };
  run: { replications: number; seed: number; warmup: number; horizon: number; windowsPerRep: number; modelUnit: ModelUnit };
  matched: Array<{ name: string; step: string | null }>;
  drift: Omit<TwinDrift, 'series'>;
  series: Array<TwinSeries & { label: string; windowFrom: string[] }>;
  findings: string[];
  recal: TwinRecal | null;
  forecasts?: { check: unknown; record: unknown; head: { seq: number; hash: string } | null };
  definitions: string[];
}

const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const pctS = (x: number): string => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(x * 1000) / 10)} %`;
const dayS = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 10);
const sha = (t: string): string => createHash('sha256').update(t).digest('hex');

function readJournal(text: string): { events: JEvent[]; warnings: string[] } | { error: string; status: 'invalid' | 'refused' } {
  if (isBotJournal(text)) {
    const ch = verifyBotJournal(text);
    if (!ch.ok) return { status: 'refused', error: `цепочка журнала битая: строка ${ch.line} — ${ch.why}` };
    return { events: botEvents(lifecycles(ch.records).cycles), warnings: [] };
  }
  const ev = readEventsCsv(text);
  if ('error' in ev) return { status: 'invalid', error: `общий журнал событий не разобран: ${ev.error}` };
  if (!ev.iso) return { status: 'refused', error: 'время в журнале — числа без даты: окна суток не отложить — нужен журнал с датой-временем (ISO), например выход ops import' };
  return { events: ev.events, warnings: ev.warnings };
}

interface RepStats { visits: ModelVisit[]; stations: Array<{ id: string; rho: number; Wq: number }>; leadMean: number; throughput: number }
function runModel(net: SandboxNet, run: { seed: number; warmup: number; horizon: number }, R: number): RepStats[] {
  const out: RepStats[] = [];
  for (let k = 0; k < R; k++) {
    const rep = visitLogRep(net, run, k);
    out.push({
      visits: [...(rep.eventLog ?? []), ...(rep.eventLogOpen ?? []), ...(rep.eventLogLeft ?? [])],
      stations: rep.stations.map((s) => ({ id: s.id, rho: s.rho, Wq: s.Wq })), leadMean: rep.leadMean, throughput: rep.throughput,
    });
  }
  return out;
}

function ciOf(xs: readonly number[]): { v: number; lo: number; hi: number } {
  const v = xs.reduce((a, b) => a + b, 0) / xs.length;
  const c = xs.length >= 2 ? confidenceIntervalT(xs) : { lo: v, hi: v };
  return { v: r4(v), lo: r4(Number.isFinite(c.lo) ? c.lo : v), hi: r4(Number.isFinite(c.hi) ? c.hi : v) };
}

/** main conclusions of the run: utilisation and wait per step, lead time, output per hour — with a 95 % CI over replications */
function conclusionsOf(reps: readonly RepStats[], net: SandboxNet, perHour: number): Map<string, { v: number; lo: number; hi: number }> {
  const m = new Map<string, { v: number; lo: number; hi: number }>();
  for (const st of net.stations) {
    const nm = st.label ?? st.id;
    const rows = reps.map((r) => r.stations.find((s) => s.id === st.id)).filter((x): x is NonNullable<typeof x> => x !== undefined);
    if (rows.length === 0) continue;
    m.set(`«${nm}»: загрузка`, ciOf(rows.map((x) => x.rho)));
    m.set(`«${nm}»: ожидание, ч`, ciOf(rows.map((x) => x.Wq / perHour)));
  }
  m.set('время прохода, ч', ciOf(reps.map((r) => r.leadMean / perHour)));
  m.set('выход, заявок в час', ciOf(reps.map((r) => r.throughput * perHour)));
  return m;
}
const bottleneckOf = (c: Map<string, { v: number }>): string => {
  let best = ''; let v = -1;
  for (const [k, x] of c) if (k.endsWith(': загрузка') && x.v > v) { v = x.v; best = k.replace(/: загрузка$/, ''); }
  return best;
};

/** 99 % quantile of wait and work of a step in the model (h) — the margin from the journal end beyond which a window is not cut */
function censorMargins(reps: readonly RepStats[], steps: ReadonlySet<string>, perHour: number): Map<string, { wait: number; work: number }> {
  const q99 = (xs: number[]): number => { if (xs.length === 0) return 0; xs.sort((x, y) => x - y); return xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.99))]!; };
  const out = new Map<string, { wait: number; work: number }>();
  for (const st of steps) {
    const w: number[] = []; const k: number[] = [];
    for (const r of reps) for (const v of r.visits) if (v.node === st && v.start !== undefined) { w.push((v.start - v.arrival) / perHour); if (v.end !== undefined) k.push((v.end - v.start) / perHour); }
    out.set(st, { wait: q99(w), work: q99(k) });
  }
  return out;
}

export interface TwinApply { doc: OpsDoc<TwinResult>; netOut?: string; migration?: Record<string, unknown> }

/**
 * The whole twin without writing files: windows, drift, recalibration proposal. `recal` — whether to build the
 * proposal (by default — on an alarm).
 */
export function twinApply(netText: string, journalText: string, a: Pick<TArgs, 'windowDays' | 'alpha' | 'since' | 'map' | 'tz' | 'R' | 'seed' | 'warmup' | 'wpr'>, names: { net: string; journal: string } = { net: 'net.json', journal: 'journal' }): TwinApply {
  const meta = opsMeta('twin', { file: names.net, journal: names.journal });
  const fail = (status: 'invalid' | 'refused' | 'error', code: string, text: string, path = '/'): TwinApply => ({ doc: envelope(status, meta, [issue(code, text, path)]) as OpsDoc<TwinResult> });
  const t = packageAsSandboxText(netText);
  if ('error' in t) return fail('invalid', 'E_MODEL', t.error);
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return fail('invalid', 'E_MODEL', `модель не загружена: ${e instanceof Error ? e.message : String(e)}`); }
  const net = imp.net;
  const unit = modelUnit(net.costs?.unitsPerWeek);
  if (typeof unit === 'string') return fail('refused', 'E_TIME_UNIT', unit, '/net/costs/unitsPerWeek');
  const map = a.map !== undefined ? parseMap(a.map) : undefined;
  if (typeof map === 'string') return fail('error', 'E_ARGS', map);
  const j = readJournal(journalText);
  if ('error' in j) return fail(j.status, 'E_JOURNAL', j.error);
  const warns: OpsIssue[] = j.warnings.map((w) => warnIssue('E_EVENTS', w));
  if (unit.assumed) warns.push(warnIssue('E_TIME_UNIT', 'единица времени модели не записана (costs.unitsPerWeek) — принят час; окна модели могут быть не той длины', '/net/costs/unitsPerWeek'));
  for (const w of [...imp.warnings.filter((x) => !isImportNote(x)), ...imp.peopleWarnings]) warns.push(warnIssue('E_IMPORT', `модель загружена не целиком: ${w}`));
  const sinceSec = a.since !== undefined ? Date.parse(a.since) / 1000 : undefined;
  const events = sinceSec !== undefined ? j.events.filter((e) => e.arrival >= sinceSec) : j.events;
  if (events.length === 0) return fail('refused', 'E_EMPTY', sinceSec !== undefined ? `после --since ${a.since} в журнале нет ни одного визита — сверять нечего` : 'журнал пуст — сверять нечего (пустая выгрузка — отказ источника, не «всё в норме»)');
  const ts = events.flatMap((e) => [e.arrival, e.start, e.end].filter((x): x is number => x !== undefined));
  let maxT = -Infinity;
  for (const x of ts) if (x > maxT) maxT = x;
  // the start is not the earliest arrival (one old pending request would give empty first windows and a false
  // "flow dropped") but the 0.5 % quantile of measured (not restored) arrivals
  const arr = events.filter((e) => !(e.restored ?? []).includes('arrival')).map((e) => e.arrival).sort((x, y) => x - y);
  if (arr.length === 0) return fail('refused', 'E_EMPTY', 'в журнале нет ни одного замеренного поступления (все восстановлены) — окна не отложить');
  const minA = arr[Math.floor(arr.length * 0.005)]!;
  const from = sinceSec ?? Math.floor((minA + a.tz * 3600) / 86400) * 86400 - a.tz * 3600;
  const early = sinceSec === undefined ? arr.filter((x) => x < from).length : 0;
  if (early > 0) warns.push(warnIssue('E_EARLY', `${early} самых ранних поступлений (до ${dayS(from)}) — до начала окон: одиночные старые заявки не открывают окно (иначе пустые первые окна дали бы ложное «поток упал»)`));
  const paused = events.filter((e) => e.workSec !== undefined && e.start !== undefined && e.end !== undefined && e.workSec < e.end - e.start).length;
  if (paused > 0) warns.push(warnIssue('E_WORK_PAUSES', `у ${paused} работ журнала паузы вычтены (длительность < завершено − взято), а в модели работа — от взятия до конца, с вытеснением и перерывами смен: если они в модели есть, ряд «время работы» сравнивает разное`));
  const winSec = a.windowDays * 86400;
  const T = Math.floor((maxT - from) / winSec + 1e-9);
  if (T < 2) return fail('refused', 'E_FEW_WINDOWS', `в журнале ${T} закрытых окон по ${a.windowDays} сут (с ${dayS(from)} по ${dayS(maxT)}) — дрейф по одному окну не отличить от шума; нужно ≥ 2 окна`);
  if (a.windowDays % 7 !== 0 && net.source.profile !== undefined) warns.push(warnIssue('E_WINDOW', `окно ${a.windowDays} сут — не целое число недель, а у потока профиль: окна журнала и модели могут попасть на разные дни недели (Б-765) — возьмите --window-days 7 или 14`));

  // journal stages → model steps
  const names2 = [...new Set(events.map((e) => e.step))];
  const matched = names2.map((n) => { const m = matchKind(n, net, map); return { name: n, step: m.step, error: m.error }; });
  const mapErr = matched.find((m) => m.error !== undefined);
  if (mapErr !== undefined) return fail('error', 'E_MAP', mapErr.error!);
  const stepOf = new Map(matched.map((m) => [m.name, m.step]));
  for (const m of matched) if (m.step === null) warns.push(warnIssue('E_UNMATCHED', `этап «${m.name}» не сопоставлен шагу модели — не сверяется (--map «${m.name}=шаг»)`));
  const steps = new Set(matched.map((m) => m.step).filter((x): x is string => x !== null));
  if (steps.size === 0) return fail('refused', 'E_UNMATCHED', 'ни один этап журнала не сопоставлен шагу модели — сверять нечего (--map вид=шаг)');

  // journal and model windows
  const jw = journalWindows(events, (n) => stepOf.get(n) ?? null, from, winSec, T);
  const L = winSec / 3600 * unit.perHour;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = warmup + (a.wpr + 1) * L; // +1 tail window: the last checked model window is not cut by the run end
  const run = { seed: a.seed, warmup, horizon };
  let reps: RepStats[];
  try { reps = runModel(net, run, a.R); } catch (e) { return fail('error', 'E_RUN', `прогон модели упал: ${e instanceof Error ? e.message : String(e)}`); }
  const mw = new Map<string, StepWindows[]>();
  for (const s of steps) mw.set(s, []);
  for (const r of reps) { const w = modelWindows(r.visits, steps, warmup, L, a.wpr, unit.perHour); for (const s of steps) mw.get(s)!.push(w.get(s)!); }
  // the journal end is cut — visits not taken / not finished by its end drop out, and the mean of the last windows is
  // biased low (the long ones drop out). A window counts for wait/work only if the distance from its end to the journal
  // end is at least the 99 % quantile of wait/work of the step in the model; otherwise null (not checked, CUSUM skips it).
  const margin = censorMargins(reps, steps, unit.perHour);
  const cutOf = (step: string, m: 'wait' | 'work'): number => maxT - (margin.get(step)?.[m] ?? 0) * 3600;
  for (const [step, w] of jw) for (const m of ['wait', 'work'] as const) {
    const cut = cutOf(step, m);
    w[m] = w[m].map((x, i) => (from + (i + 1) * winSec <= cut ? x : { v: null, n: x.n }));
  }
  const drift = detectDrift(jw, mw, T, a.alpha);

  const label = (id: string): string => net.stations.find((s) => s.id === id)?.label ?? id;
  const winFrom = (i: number): string => dayS(from + i * winSec);
  const findings: string[] = [];
  const afterRollout = sinceSec !== undefined;
  for (const s of drift.series) {
    if (s.alarm === null) continue;
    const al = s.alarm;
    const ci = al.changeLo !== null && al.changeHi !== null ? ` (95 % ДИ ${pctS(al.changeLo)} … ${pctS(al.changeHi)} по ${al.windowsSince} окнам)` : ` (окон с начала сдвига ${al.windowsSince} — ДИ не построить)`;
    findings.push(`⚠ дрейф: шаг «${label(s.step)}», ${METRIC_WORD[s.metric]} — ${al.dir === 'up' ? 'выше' : 'ниже'} модели на ${pctS(al.change)}${ci}; с окна ${al.from + 1} (с ${winFrom(al.from)}), тревога в окне ${al.at + 1} (${winFrom(al.at)}); `
      + `при неизменном процессе такой разбег хотя бы по одному из ${drift.M} рядов за ${T} окон — p ≈ ${Math.max(0.0001, r4(al.pFamily))}; ложная тревога за этот разбор журнала — не чаще ${drift.alpha}`);
  }
  if (findings.length === 0) findings.push(drift.M > 0 ? `дрейфа нет: ${drift.M} рядов × ${T} окон в пределах модели (ложная тревога за журнал ≤ ${drift.alpha}; сдвиг меньше шума окна так не увидеть)` : 'ни один ряд не сверяется — причины у рядов');
  const out: string[] = [];
  for (const s of drift.series) if (s.status === 'checked') { const o = s.windows.filter((w) => w.out !== null).length; if (o > 0 && s.alarm === null) out.push(`«${label(s.step)}», ${METRIC_WORD[s.metric]}: окон вне полосы ${o} из ${T} — без накопленного сдвига (ожидаемо ~5 % окон)`); }
  findings.push(...out);

  // recalibration over the windows since the drift start
  const alarms = drift.series.filter((s) => s.alarm !== null);
  let recal: TwinRecal | null = null;
  let netOut: string | undefined;
  if (alarms.length > 0) {
    const fromWin = Math.min(...alarms.map((s) => s.alarm!.from));
    const fStart = from + fromWin * winSec; const fEnd = from + T * winSec;
    // each series has its own drift start: a step's fresh windows start from its start, not from the earliest over all series
    const notRecalibrated: TwinRecal['notRecalibrated'] = [];
    const diff: DiffRow[] = [];
    let next: SandboxNet = structuredClone(net);
    const noteOf = (w0: number): string => `двойник: журнал ${names.journal}, окна ${w0 + 1}–${T} (${dayS(from + w0 * winSec)} … ${dayS(fEnd)})`;
    for (const s of alarms.filter((x) => x.metric === 'work')) {
      const w0 = s.alarm!.from; const t0 = from + w0 * winSec;
      const obs = stepObservations(events.filter((e) => e.start !== undefined && e.start >= t0 && e.start < Math.min(fEnd, cutOf(s.step, 'work')) && stepOf.get(e.step) === s.step));
      const cal = calibrateObs(obs, next, unit, { ...(map !== undefined ? { map } : {}), withRestored: false, sourceNote: noteOf(w0) });
      next = cal.next;
      for (const w of cal.warns) warns.push(w);
      for (const l of cal.lowData) notRecalibrated.push({ step: l.step, metric: 'work', why: `с начала сдвига закрытых работ ${l.n} < ${MIN_N} — число не правлю, ждать окон` });
      const xs = obs.flatMap((ob) => ob.works.filter((x) => !x.restored).map((x) => x.h));
      for (const c of cal.changes as Change[]) {
        let interval: DiffRow['interval'] = null;
        if (c.field === 'serviceMean' && xs.length >= 2) { const ci = confidenceIntervalT(xs); interval = { lo: r4(ci.lo * unit.perHour), hi: r4(ci.hi * unit.perHour) }; }
        diff.push({ param: `${c.step}.${c.field}`, was: c.from, became: c.to, interval, source: `${noteOf(w0)}: ${c.n} закрытых работ${c.field === 'serviceMean' ? `, ${unit.short}` : ''}`, tag: 'measured' });
      }
    }
    const entry = net.source.route ?? net.stations[0]?.id;
    for (const s of alarms) {
      if (s.metric === 'wait') { notRecalibrated.push({ step: s.step, metric: 'wait', why: 'ожидание — следствие потока, времени работы и людей, а не вход модели: если поток и работа шага в полосе — причина вне модели (смены, люди, правила, приоритеты) — проверить в поле' }); continue; }
      if (s.metric !== 'arrivals') continue;
      if (s.step !== entry) { notRecalibrated.push({ step: s.step, metric: 'arrivals', why: `поток на шаг не входной (вход — «${entry ? label(entry) : '?'}»): он задаётся долями маршрута — доли двойник не подбирает (ops calibrate / discover по журналу)` }); continue; }
      if (net.source.profile !== undefined) { notRecalibrated.push({ step: s.step, metric: 'arrivals', why: 'у потока профиль по часам — ступени профиля двойник не подбирает (ops discover по свежему журналу)' }); continue; }
      const obsN = s.windows.slice(s.alarm!.from).filter((w) => w.v !== null);
      const N = obsN.reduce((x, w) => x + (w.v ?? 0), 0);
      const mMean = s.model!.mean;
      if (!(mMean > 0) || obsN.length === 0) { notRecalibrated.push({ step: s.step, metric: 'arrivals', why: 'поток модели на входе — 0: масштабировать нечего' }); continue; }
      const k = obsN.length;
      const lam = net.source.lambda;
      const became = r4(lam * (N / k) / mMean);
      const lo = r4(lam * Math.max(0, N - 1.96 * Math.sqrt(N)) / k / mMean); const hi = r4(lam * (N + 1.96 * Math.sqrt(N)) / k / mMean);
      next.source.lambda = became;
      const note = `${noteOf(s.alarm!.from)}: ${N} визитов на вход за ${k} окон против ${r4(mMean)} в окне модели (интервал — пуассоновский)`;
      try { next = setMark(next, 'source.lambda', { tag: 'measured', sources: [{ kind: 'log', note }] }); } catch (e) { warns.push(warnIssue('E_MARK', `source.lambda: метку не поставить — ${e instanceof Error ? e.message : String(e)}`)); }
      diff.push({ param: 'source.lambda', was: lam, became, interval: { lo, hi }, source: note, tag: 'measured' });
    }
    let conclusions: ConclRow[] = []; let bottleneck = { was: '', became: '' };
    if (diff.length > 0) {
      let reps2: RepStats[];
      try { reps2 = runModel(next, run, a.R); } catch (e) { return fail('error', 'E_RUN', `прогон предложенной модели упал: ${e instanceof Error ? e.message : String(e)}`); }
      const c1 = conclusionsOf(reps, net, unit.perHour); const c2 = conclusionsOf(reps2, next, unit.perHour);
      conclusions = [...c1.entries()].filter(([k]) => c2.has(k)).map(([what, was]) => { const became = c2.get(what)!; return { what, was, became, changed: became.lo > was.hi || became.hi < was.lo }; });
      bottleneck = { was: bottleneckOf(c1), became: bottleneckOf(c2) };
      netOut = withLayers(exportSandbox(next, imp.positions, imp.people), t.text);
    }
    recal = { fromWindow: fromWin, fromDate: dayS(fStart), toDate: dayS(fEnd), diff, notRecalibrated, conclusions, bottleneck, written: null, migration: null };
  }

  const gateText = afterRollout
    ? `окна — с ${a.since} (дата внедрения/калибровки названа владельцем): сверка не круговая; критерий 4 считается доказанным только на живом журнале клиента`
    : 'дата внедрения не названа (--since): окна могли попасть на период, по которому модель подбиралась, — тревоги и их отсутствие НЕ доказательство критерия 4 («дрейф виден раньше собственника»)';
  if (!afterRollout) warns.push(warnIssue('E_GATE', gateText));
  const result: TwinResult = {
    period: { from: dayS(from), to: dayS(from + T * winSec), windows: T, windowDays: a.windowDays, openTail: maxT > from + T * winSec },
    gate: { since: a.since ?? null, afterRollout, text: gateText },
    run: { replications: a.R, ...run, windowsPerRep: a.wpr, modelUnit: unit },
    matched: matched.map((m) => ({ name: m.name, step: m.step })),
    drift: { T: drift.T, M: drift.M, alpha: drift.alpha, alpha1: r4(drift.alpha1), h: drift.h === null ? null : r4(drift.h), k: drift.k },
    series: drift.series.map((s) => ({ ...s, label: label(s.step), windowFrom: s.windows.map((w) => winFrom(w.win)) })),
    findings, recal, definitions: TWIN_DEFINITIONS,
  };
  return { doc: envelope('ok', meta, [], warns, result), ...(netOut !== undefined ? { netOut } : {}) };
}

/* ── command ────────────────────────────────────────────────────────────────────── */

interface TwinState { kind: 'ops-twin-state'; v: 1; registry?: { file: string; seq: number; hash: string } }

export async function opsTwinMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void, now: () => number = Date.now): Promise<number> {
  const p = parseTwinArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${TWIN_USAGE}`); return emitDoc(envelope('error', opsMeta('twin'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const a = p.a;
  const err = (code: string, text: string): number => emitDoc(envelope('error', opsMeta('twin'), [issue(code, text)]), '-', log, stdout); // the error goes to stdout: --out may turn out to be someone else's file
  for (const f of [a.out, a.recalOut, a.state]) { if (f === undefined || f === '-') continue; const e = outPathError(f); if (e !== null) return err('E_ARGS', e); }
  // no output may coincide with the model, the journal, the registry or another output
  {
    const ins: Array<[string, string]> = [['модель', a.net], ['журнал', a.journal], ...(a.forecasts !== undefined ? [['--forecasts', a.forecasts] as [string, string]] : [])];
    const outs: Array<[string, string]> = [...(a.out !== '-' ? [['--out', a.out] as [string, string]] : []), ...(a.recalOut !== undefined ? [['--recal-out', a.recalOut], ['миграция --recal-out', `${a.recalOut}.migration.json`]] as Array<[string, string]> : []), ...(a.state !== undefined ? [['--state', a.state] as [string, string]] : [])];
    const same = (x: string, y: string): boolean => samePath(x, y) || resolve(x) === resolve(y);
    for (let i = 0; i < outs.length; i++) {
      for (const [w, f] of ins) if (same(outs[i]![1], f)) return err('E_ARGS', `${outs[i]![0]}: ${w === 'модель' ? 'это файл самой модели — старая модель не перезаписывается' : `тот же файл, что ${w}`}; укажите другой файл`);
      for (let k = i + 1; k < outs.length; k++) if (same(outs[i]![1], outs[k]![1])) return err('E_ARGS', `${outs[i]![0]} и ${outs[k]![0]} — один и тот же файл`);
    }
  }
  if (a.recalOut !== undefined) {
    if (existsSync(a.recalOut)) return err('E_ARGS', `--recal-out: файл ${basename(a.recalOut)} уже есть — перекалибровка пишется только в новый файл`);
  }
  let netText: string; let jText: string;
  try { netText = readFileSync(a.net, 'utf-8'); jText = readFileSync(a.journal, 'utf-8'); } catch (e) { return err('E_READ', `файл не читается: ${e instanceof Error ? e.message : String(e)}`); }
  const r = twinApply(netText, jText, a, { net: basename(a.net), journal: basename(a.journal) });
  const doc = r.doc;
  const res = doc.result;
  if (res !== undefined) {
    for (const f of res.findings) log(`ops: ${f}`);
    if (res.recal !== null) {
      for (const d of res.recal.diff) log(`ops: перекалибровка ${d.param}: было ${d.was} → стало ${d.became}${d.interval ? ` (95 % ДИ ${d.interval.lo}…${d.interval.hi})` : ''} — ${d.source}`);
      for (const n of res.recal.notRecalibrated) log(`ops: не подобрано — «${n.step}», ${METRIC_WORD[n.metric]}: ${n.why}`);
      for (const c of res.recal.conclusions.filter((x) => x.changed)) log(`ops: вывод меняется — ${c.what}: ${c.was.v} [${c.was.lo}…${c.was.hi}] → ${c.became.v} [${c.became.lo}…${c.became.hi}]`);
      if (res.recal.bottleneck.was !== res.recal.bottleneck.became) log(`ops: узкое место меняется: ${res.recal.bottleneck.was} → ${res.recal.bottleneck.became}`);
    }
    log(`ops: гейт этапа 11: ${res.gate.text}`);
  }
  // the recalibration is written only explicitly and only into a new file
  if (res !== undefined && res.recal !== null && a.recalOut !== undefined) {
    if (r.netOut === undefined) doc.warnings.push(warnIssue('E_RECAL', '--recal-out: менять во входе модели нечего (дрейф не во входе или мало данных) — файл не записан'));
    else if (res.run.modelUnit.assumed) doc.warnings.push(warnIssue('E_TIME_UNIT', '--recal-out: единица времени модели не записана — serviceMean посчитан бы в часах наугад; файл не записан'));
    else {
      const migPath = `${a.recalOut}.migration.json`;
      if (existsSync(migPath)) return err('E_ARGS', `запись миграции ${basename(migPath)} уже есть — укажите другой --recal-out`);
      const mig = {
        kind: TWIN_KIND, v: 1, at: new Date(now()).toISOString(),
        from: { file: basename(a.net), sha256: sha(netText) }, to: { file: basename(a.recalOut), sha256: sha(r.netOut) },
        journal: { file: basename(a.journal), sha256: sha(jText), windows: `${res.recal.fromWindow + 1}–${res.period.windows}`, from: res.recal.fromDate, to: res.recal.toDate },
        diff: res.recal.diff, notRecalibrated: res.recal.notRecalibrated, conclusions: res.recal.conclusions, bottleneck: res.recal.bottleneck,
        note: 'старая модель не изменена; новая — отдельным файлом; применить = работать дальше с новым файлом',
      };
      try { writeAtomic(a.recalOut, r.netOut); writeAtomic(migPath, JSON.stringify(mig, null, 2) + '\n'); } catch (e) { return err('E_WRITE', `перекалибровка не записана: ${e instanceof Error ? e.message : String(e)}`); }
      res.recal.written = basename(a.recalOut); res.recal.migration = basename(migPath);
      log(`ops: новая модель → ${a.recalOut}; миграция → ${migPath}; старая ${basename(a.net)} не тронута`);
    }
  }
  // forecast registry: check the old ones, record the next window
  if (res !== undefined && a.forecasts !== undefined) {
    const { opsForecastMain, readRegistry } = await import('./ops-forecast.js');
    const grab = async (args: string[]): Promise<unknown> => { let s = ''; await opsForecastMain(args, log, (x) => { s += x; }, now); try { return JSON.parse(s); } catch { return s; } };
    let state: TwinState | null = null;
    if (a.state !== undefined && existsSync(a.state)) {
      try { state = JSON.parse(readFileSync(a.state, 'utf-8')) as TwinState; } catch { return err('E_STATE', `--state: ${basename(a.state)} — не JSON`); }
    }
    const regText = existsSync(a.forecasts) ? readFileSync(a.forecasts, 'utf-8') : '';
    let tailBroken = false;
    if (state?.registry !== undefined && state.registry.file !== basename(a.forecasts)) doc.warnings.push(warnIssue('E_STATE', `--state: состояние от реестра ${state.registry.file}, а сейчас ${basename(a.forecasts)} — хвост не сверяю`));
    else if (state?.registry !== undefined) {
      const reg = regText === '' ? null : readRegistry(regText);
      const ok = reg !== null && typeof reg !== 'string' && reg.recs.some((x) => x.seq === state!.registry!.seq && x.hash === state!.registry!.hash);
      if (!ok) { tailBroken = true; doc.errors.push(issue('E_REGISTRY_TAIL', `реестр ${basename(a.forecasts)}: записи №${state.registry.seq} (hash ${state.registry.hash.slice(0, 12)}…), которую двойник видел в прошлый раз, нет — хвост реестра стёрт или переписан (Б-761)`)); doc.status = 'error'; doc.code = 3; }
    }
    const check = regText.trim() === '' ? 'реестр пуст — проверять нечего' : await grab(['forecast', 'check', a.forecasts, a.journal]);
    const record = await grab(['forecast', 'record', a.net, '--horizon-days', String(a.windowDays), '--forecasts', a.forecasts, '--R', String(a.R), '--seed', String(a.seed), ...(a.metric !== undefined ? ['--metric', a.metric] : [])]);
    const reg2 = existsSync(a.forecasts) ? readRegistry(readFileSync(a.forecasts, 'utf-8')) : null;
    const head = reg2 !== null && typeof reg2 !== 'string' ? reg2.head : null;
    res.forecasts = { check, record, head };
    // erased tail: the state is not rewritten — otherwise the next launch would notice nothing
    if (a.state !== undefined && head !== null && !tailBroken) {
      try { writeAtomic(a.state, JSON.stringify({ kind: 'ops-twin-state', v: 1, registry: { file: basename(a.forecasts), seq: head.seq, hash: head.hash } } satisfies TwinState, null, 2) + '\n'); } catch (e) { doc.warnings.push(warnIssue('E_STATE', `--state не записан: ${e instanceof Error ? e.message : String(e)}`)); }
    }
  }
  return emitDoc(doc, a.out, log, stdout);
}
