/**
 * `ops calibrate-journal <journal.jsonl> --model <net.json>` — step times from the shift-bot journal (private reference case).
 *
 * The journal is written by a private shift bot (not in this repository) (`journal()` → `_journal()`): JSONL where every
 * record has `n` (number from 1), `ts` (server time, s), `ev`, `prev` (fingerprint of the previous record, 64 zeros
 * for the first) and `hash` = sha256 of `json.dumps(record without hash, ensure_ascii=False, sort_keys=True)`.
 * A task is an `ev: "task"` record with task/kind/plate/state/who/approval… fields on every state change (`hist()`).
 *
 * The chain is verified BEFORE any numbers: a broken one is refused with the line number (like the bot's
 * `journal_verify`). The fingerprint is computed over the RAW numbers of the line (Python writes 5.0, JSON.parse
 * returns 5 — rebuilding from values would give a different hash).
 *
 * The model itself is not changed: without `--write` there is only a proposal (diff in the envelope, `--net-out` —
 * the proposed network).
 */
import { tr } from '@ops/core';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { importSandbox, exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { setMark } from '../logic/param-marks.js';
import { eventsCsv, readEventsCsv, stepObservations, type JEvent, type StepObs, type TimeField } from '../logic/event-journal.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, packageAsSandboxText, writeAtomic } from './ops-run.js';

/* ── parsing a line with raw numbers and the Python canonical form for the fingerprint ─── */

type Raw = { v: unknown; py: string; parts?: Array<[string, string]> };

/** Python `json.dumps(str, ensure_ascii=False)`: only `"`, `\`, \n \r \t \b \f and other chars < 0x20 are escaped */
function pyStr(s: string): string {
  let o = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') o += '\\"';
    else if (ch === '\\') o += '\\\\';
    else if (ch === '\n') o += '\\n';
    else if (ch === '\r') o += '\\r';
    else if (ch === '\t') o += '\\t';
    else if (ch === '\b') o += '\\b';
    else if (ch === '\f') o += '\\f';
    else if (c < 0x20) o += '\\u' + c.toString(16).padStart(4, '0');
    else o += ch;
  }
  return o + '"';
}

/** `sort_keys=True` key order — by code points (not UTF-16) */
function cpCompare(a: string, b: string): number {
  const x = Array.from(a, (c) => c.codePointAt(0)!);
  const y = Array.from(b, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

/** Parses a JSON string: the value + its Python canonical form (`sort_keys`, separators ", " and ": ", numbers as in the line). */
export function parseRaw(text: string): Raw {
  let i = 0;
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i]!)) i++; };
  const bad = (what: string): never => { throw new Error(`${what} в позиции ${i}`); };
  const str = (): string => {
    if (text[i] !== '"') bad('ожидалась строка');
    i++;
    let s = '';
    for (;;) {
      if (i >= text.length) bad('строка не закрыта');
      const ch = text[i]!;
      if (ch === '"') { i++; return s; }
      if (ch === '\\') {
        const e = text[i + 1];
        const map: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (e === 'u') { s += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16)); i += 6; continue; }
        if (e === undefined || map[e] === undefined) bad('неизвестное экранирование');
        s += map[e!]; i += 2; continue;
      }
      s += ch; i++;
    }
  };
  const val = (): Raw => {
    ws();
    const ch = text[i];
    if (ch === '{') {
      i++; ws();
      const obj: Record<string, unknown> = {};
      const py: Array<[string, string]> = [];
      if (text[i] === '}') { i++; return { v: obj, py: '{}', parts: [] }; }
      for (;;) {
        ws(); const k = str(); ws();
        if (text[i] !== ':') bad('ожидалось «:»');
        i++;
        const r = val();
        obj[k] = r.v; py.push([k, r.py]);
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; break; }
        bad('ожидалось «,» или «}»');
      }
      py.sort((a, b) => cpCompare(a[0], b[0]));
      return { v: obj, py: '{' + py.map(([k, p]) => `${pyStr(k)}: ${p}`).join(', ') + '}', parts: py };
    }
    if (ch === '[') {
      i++; ws();
      const arr: unknown[] = []; const py: string[] = [];
      if (text[i] === ']') { i++; return { v: arr, py: '[]' }; }
      for (;;) {
        const r = val(); arr.push(r.v); py.push(r.py); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; break; }
        bad('ожидалось «,» или «]»');
      }
      return { v: arr, py: '[' + py.join(', ') + ']' };
    }
    if (ch === '"') { const s = str(); return { v: s, py: pyStr(s) }; }
    for (const [lit, v] of [['true', true], ['false', false], ['null', null], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity]] as const) {
      if (text.startsWith(lit, i)) { i += lit.length; return { v, py: lit }; }
    }
    const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (m === null) bad('непонятное значение');
    i += m![0].length;
    return { v: Number(m![0]), py: m![0] };
  };
  const r = val(); ws();
  if (i !== text.length) bad('лишнее после значения');
  return r;
}

export interface BotRec { n: number; ts: number; ev: string; task?: string; kind?: string; state?: string; who?: string | null; approval?: string | null; [k: string]: unknown }
export type ChainResult = { ok: true; records: BotRec[]; torn: number } | { ok: false; line: number; why: string };

const ZERO = '0'.repeat(64);

/**
 * Chain check — same logic as the bot's `journal_verify`: n consecutive from 1, `prev` = `hash` of the previous record,
 * `hash` = sha256 of the canonical form without `hash`. A truncated line is allowed only if the next one is `journal_tail_repaired`.
 */
export function verifyBotJournal(text: string): ChainResult {
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  let prev = ZERO; let n = 0; let bad: number | null = null; let torn = 0;
  const records: BotRec[] = [];
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k]!.replace(/\r$/, '');
    const no = k + 1;
    let r: Raw;
    try { r = parseRaw(line); } catch {
      if (line.trim() !== '' && bad === null) { bad = no; torn++; continue; }
      if (line.trim() === '') continue;
      return { ok: false, line: no, why: tr('строка не разбирается (вторая подряд оборванная)', 'the line does not parse (a second torn line in a row)') };
    }
    const rec = r.v as Record<string, unknown>;
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, line: no, why: tr('строка — не объект', 'the line is not an object') };
    if (bad !== null && rec['ev'] !== 'journal_tail_repaired') return { ok: false, line: bad, why: tr('оборванная строка без записи journal_tail_repaired за ней', 'a torn line without a journal_tail_repaired record after it') };
    bad = null;
    const h = rec['hash'];
    const { hash: _h, ...rest } = rec;
    const body = canonWithout(r, 'hash');
    const got = createHash('sha256').update(body, 'utf8').digest('hex');
    if (rest['prev'] !== prev) return { ok: false, line: no, why: tr(`prev не равен отпечатку предыдущей записи (запись n=${String(rest['n'])})`, `prev does not equal the hash of the previous record (record n=${String(rest['n'])})`) };
    if (rest['n'] !== n + 1) return { ok: false, line: no, why: tr(`номер записи ${String(rest['n'])}, ожидался ${n + 1} (удалена или вставлена запись)`, `record number ${String(rest['n'])}, expected ${n + 1} (a record was removed or inserted)`) };
    if (got !== h) return { ok: false, line: no, why: tr(`отпечаток не сходится (запись n=${n + 1} изменена)`, `the hash does not match (record n=${n + 1} was changed)`) };
    prev = h as string; n++;
    records.push(rest as unknown as BotRec);
  }
  if (bad !== null) return { ok: false, line: bad, why: tr('последняя строка оборвана', 'the last line is torn') };
  return { ok: true, records, torn };
}

/** canonical form of an object without one key (`hash`): value pairs use their own canonical form from parsing */
function canonWithout(r: Raw, key: string): string {
  return '{' + r.parts!.filter(([k]) => k !== key).map(([k, p]) => `${pyStr(k)}: ${p}`).join(', ') + '}';
}

/* ── tasks: lifecycles ─────────────────────────────────────────────────────────────── */

/**
 * End of a cycle. `transferred` counts too: the bot sets it on the original when a task is handed over (trok) and
 * never touches it again — the copy "id→" continues the work (the bot treats a transferred task as
 * closed, rollover does not carry it over). Otherwise the original would hang as "taken, not closed" (a false
 * E_OPEN_AT_END). Only `done` contributes to work time (serviceMean).
 */
export const CLOSED_STATES: ReadonlySet<string> = new Set(['done', 'notdone', 'skipped', 'declined', 'transferred']);
/** "taken" = at the car: the bot sets `started_at` on traveling / started */
export const TAKEN_STATES: ReadonlySet<string> = new Set(['traveling', 'started']);
/** queue: from these states a task waits for a performer — wait is counted from the first such record */
export const BIRTH_STATES: ReadonlySet<string> = new Set(['pool', 'new', 'accepted', 'unclaimed']);
/**
 * Carry-over to a new day (day rollover): id "base↻day" is a copy of yesterday's task. The ↻ must be in the LAST
 * id segment: copies of a carried-over task — returned to the pool "X↻2*" (decline_to_pool) and handed over "Y↻2→"
 * (trok) — are born today, in the queue; they are not carry-overs.
 */
export const isCarried = (task: string): boolean => /↻\d+$/.test(task);

/**
 * What the journal shows of a cycle.
 *
 * `seenFromBirth` — birth is visible: wait is counted from it. The bot creates tasks both in the queue (pool, or
 * accepted right away for a booking) and directly in progress — an "own task without a booking" (`self_start`: a
 * `self_start` record, then task started), a trip/service (`start_trip`: started right away). After the first daily
 * anchor (`anchor`, written by rollover) everything that survived into the new day got an id with "↻" — so a task
 * without a carry-over was born in the journal. BEFORE the anchor only `pool` (creation) and `self_start` count as
 * birth: a first record accepted/started before the anchor may belong to a task that lived before the journal began
 * (taking from the pool — first record "accepted") — its start is unknown. A carried-over task started yesterday.
 *
 * `takeSeen` — the moment of taking is visible: work is counted from it. Either birth is visible, or the first record
 * is in the queue (the take happened within the journal): a task carried over in the queue, or a pre-anchor task
 * whose first record is accepted — work counts, wait does not (what is measurable is not thrown away).
 */
export interface Lifecycle {
  task: string; kind: string; created: number; firstState: string; seenFromBirth: boolean; takeSeen: boolean; taken?: number; closed?: number; closeState?: string;
  /** who took it (`who` of the take record) */
  by?: string;
  /** sum of pauses (`paused` → next record of the task) after the take, s; a pause still open at closing lasts until closing */
  pauseSec?: number;
  /** start of the current pause (internal, until it ends) */
  pausedAt?: number;
}

/** Task cycles from the journal. The bot reuses task numbers: an open state after closing is a new cycle. */
export function lifecycles(recs: readonly BotRec[]): { cycles: Lifecycle[]; reused: number; anchorSeen: boolean } {
  const cur = new Map<string, Lifecycle>();
  const cycles: Lifecycle[] = [];
  const selfStarted = new Set<string>();
  let anchorSeen = false;
  let reused = 0;
  for (const r of recs) {
    if (r.ev === 'anchor') { anchorSeen = true; continue; }
    if (r.ev === 'self_start' && typeof r.task === 'string') { selfStarted.add(r.task); continue; }
    if (r.ev !== 'task' || typeof r.task !== 'string' || typeof r.state !== 'string') continue;
    let c = cur.get(r.task);
    let reopened = false;
    if (c !== undefined && c.closed !== undefined) {
      if (CLOSED_STATES.has(r.state)) continue; // repeated closing record
      reused++; c = undefined; reopened = true;
    }
    if (c === undefined) {
      // a reopening after closing is visible in the journal; otherwise see Lifecycle
      const born = reopened || (!isCarried(r.task) && (anchorSeen || r.state === 'pool' || selfStarted.has(r.task)));
      c = { task: r.task, kind: typeof r.kind === 'string' ? r.kind : '—', created: r.ts, firstState: r.state, seenFromBirth: born, takeSeen: born || BIRTH_STATES.has(r.state) };
      cur.set(r.task, c); cycles.push(c);
    }
    // a pause lasts from the paused record to the next record of the task (resume or closing)
    if (c.pausedAt !== undefined && r.state !== 'paused') { c.pauseSec = (c.pauseSec ?? 0) + (r.ts - c.pausedAt); delete c.pausedAt; }
    if (c.taken !== undefined && r.state === 'paused' && c.pausedAt === undefined) c.pausedAt = r.ts;
    if (c.taken === undefined && TAKEN_STATES.has(r.state)) { c.taken = r.ts; if (typeof r.who === 'string' && r.who !== '') c.by = r.who; }
    if (CLOSED_STATES.has(r.state)) { c.closed = r.ts; c.closeState = r.state; }
  }
  return { cycles, reused, anchorSeen };
}

/* ── statistics ────────────────────────────────────────────────────────────────────── */

export interface Stat { n: number; median: number | null; p90: number | null; mean: number | null; cv: number | null }
/** quantile by linear interpolation (type 7, the numpy default) */
export function quantile(sorted: readonly number[], p: number): number {
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  return sorted[lo]! + (h - lo) * ((sorted[Math.min(lo + 1, sorted.length - 1)]!) - sorted[lo]!);
}
export function stat(xs: readonly number[]): Stat {
  if (xs.length === 0) return { n: 0, median: null, p90: null, mean: null, cv: null };
  const s = [...xs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const sd = s.length > 1 ? Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / (s.length - 1)) : null;
  return { n: s.length, median: quantile(s, 0.5), p90: quantile(s, 0.9), mean, cv: sd !== null && mean > 0 ? sd / mean : null };
}
const r4 = (x: number | null): number | null => (x === null ? null : +x.toPrecision(4));
/** min/max in a loop: `Math.min(...ts)` throws RangeError on large journals */
export function minMax(xs: readonly number[]): { min: number; max: number } {
  let min = Infinity; let max = -Infinity;
  for (const x of xs) { if (x < min) min = x; if (x > max) max = x; }
  return { min, max };
}

/* ── model time unit ───────────────────────────────────────────────────────────────── */

/** model units per hour by `costs.unitsPerWeek` (168 — hours, 10080 — minutes, 7 — days, 1 — weeks) */
const PER_HOUR: ReadonlyMap<number, { perHour: number; short: string }> = new Map([
  [168, { perHour: 1, short: 'ч' }], [10080, { perHour: 60, short: 'мин' }], [7, { perHour: 1 / 24, short: 'дн' }], [1, { perHour: 1 / 168, short: 'нед' }],
]);
export interface ModelUnit { unitsPerWeek: number | null; short: string; perHour: number; assumed: boolean }
/**
 * The journal measures hours, the model uses its own unit. Without `costs.unitsPerWeek` an hour is assumed (as in
 * migrate), but loudly and without `--write`; a number that is not a known unit is refused (no silent conversion).
 */
export function modelUnit(unitsPerWeek: number | undefined): ModelUnit | string {
  if (unitsPerWeek === undefined) return { unitsPerWeek: null, short: 'ч', perHour: 1, assumed: true };
  const u = PER_HOUR.get(unitsPerWeek);
  if (u === undefined) return `единица времени модели неизвестна: costs.unitsPerWeek = ${String(unitsPerWeek)} (известны 168 — часы, 10080 — минуты, 7 — дни, 1 — недели) — перевести часы журнала не во что`;
  return { unitsPerWeek, short: u.short, perHour: u.perHour, assumed: false };
}
/** what to do when the unit is not recorded — in the refusal text, not just "not set" */
export const UNIT_HOW = 'задайте единицу: в конструкторе «Цены находок» → «единица времени» или в файле net.costs.unitsPerWeek (168 — часы, 10080 — минуты, 7 — дни, 1 — недели), затем повторите --write';
const statH = (xs: readonly number[]): Stat => { const s = stat(xs); return { n: s.n, median: r4(s.median), p90: r4(s.p90), mean: r4(s.mean), cv: r4(s.cv) }; };

const hourOf = (ts: number, tz: number): number => ((Math.floor((ts / 3600) + tz) % 24) + 24) % 24;

function byHour(pairs: ReadonlyArray<{ ts: number; h: number }>, tz: number): Array<{ hour: number; n: number; median: number }> {
  const m = new Map<number, number[]>();
  for (const p of pairs) { const k = hourOf(p.ts, tz); (m.get(k) ?? m.set(k, []).get(k)!).push(p.h); }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([hour, xs]) => ({ hour, n: xs.length, median: r4(stat(xs).median)! }));
}

/* ── senior approvals ──────────────────────────────────────────────────────────────── */

export interface ApprovalReq { task: string; at: number; end?: number; how: 'approved' | 'rejected' | 'withdrawn' | 'open' }

/**
 * Approval requests from the journal. A request is a task record where `approval` became `pending` (was not pending).
 * The answer is `approval_decided` (newer bot versions write it) or the next task record with approved/rejected; a
 * task record without approval after pending means the request was WITHDRAWN (`apprcancel`), not decided.
 */
export function approvalRequests(recs: readonly BotRec[]): ApprovalReq[] {
  const last = new Map<string, string | null>();
  const open = new Map<string, ApprovalReq>();
  const out: ApprovalReq[] = [];
  for (const r of recs) {
    if (typeof r.task !== 'string') continue;
    const o = open.get(r.task);
    if (r.ev === 'approval_decided') {
      if (o !== undefined) { o.end = r.ts; o.how = r['state'] === 'rejected' ? 'rejected' : 'approved'; open.delete(r.task); }
      continue;
    }
    if (r.ev !== 'task') continue;
    const a = typeof r.approval === 'string' ? r.approval : null;
    if (a === 'pending' && last.get(r.task) !== 'pending' && o === undefined) {
      const q: ApprovalReq = { task: r.task, at: r.ts, how: 'open' };
      open.set(r.task, q); out.push(q);
    } else if (a !== 'pending' && o !== undefined) {
      o.end = r.ts; o.how = a === 'approved' || a === 'rejected' ? a : 'withdrawn'; open.delete(r.task);
    }
    last.set(r.task, a);
  }
  return out;
}

export interface SeniorShare { share: number | null; over: number; counted: number; requests: number; withdrawnEarly: number; openEarly: number; delays: Stat }

/**
 * Share of senior decisions left unanswered longer than the threshold. Requests with `at` in [from, to). Denominator:
 * decided ones; withdrawn and still open ones only if they already waited longer than the threshold (otherwise the
 * outcome is unknown). `cutoff` — up to which moment the journal saw the world (last record).
 */
export function seniorUnanswered(reqs: readonly ApprovalReq[], thrSec: number, cutoff: number, from = -Infinity, to = Infinity): SeniorShare {
  let over = 0; let counted = 0; let withdrawnEarly = 0; let openEarly = 0; let requests = 0;
  const delays: number[] = [];
  for (const q of reqs) {
    if (!(q.at >= from && q.at < to)) continue;
    requests++;
    if (q.how === 'approved' || q.how === 'rejected') {
      const d = q.end! - q.at; delays.push(d / 3600); counted++; if (d > thrSec) over++;
    } else if (q.how === 'withdrawn') {
      if (q.end! - q.at > thrSec) { counted++; over++; } else withdrawnEarly++;
    } else if (cutoff - q.at > thrSec) { counted++; over++; } else openEarly++;
  }
  return { share: counted > 0 ? over / counted : null, over, counted, requests, withdrawnEarly, openEarly, delays: statH(delays) };
}

/* ── matching task kinds to model steps ───────────────────────────────────────────── */

const norm = (s: string): string => s.trim().toLowerCase().replace(/ё/g, 'е');

export function parseMap(s: string): Map<string, string> | string {
  const m = new Map<string, string>();
  for (const part of s.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0 || eq === part.length - 1) return `--map: ожидалось «вид=шаг[,вид=шаг…]», получено «${part}»`;
    m.set(norm(part.slice(0, eq)), part.slice(eq + 1).trim());
  }
  return m;
}

/** kind → step: the flag first, otherwise a step with the same id or label (case-insensitive, "yo" folded to "e"). None — an honest null. */
export function matchKind(kind: string, net: SandboxNet, map: Map<string, string> | undefined): { step: string | null; by: 'флаг' | 'имя шага' | null; error?: string } {
  const k = norm(kind);
  if (map?.has(k)) {
    const id = map.get(k)!;
    return net.stations.some((s) => s.id === id) ? { step: id, by: 'флаг' } : { step: null, by: null, error: `--map: шага «${id}» нет в модели` };
  }
  const st = net.stations.find((s) => norm(s.id) === k || (s.label !== undefined && norm(s.label) === k));
  return st !== undefined ? { step: st.id, by: 'имя шага' } : { step: null, by: null };
}

/* ── command ──────────────────────────────────────────────────────────────────────── */

/** minimum number of observations to edit serviceMean/cv */
export const MIN_N = 20;

export interface KindRow {
  kind: string; step: string | null; matchedBy: 'флаг' | 'имя шага' | null;
  cycles: number; wait: Stat; work: Stat;
  /** cycle start unknown (carry-over "↻"; before the first anchor the first record is neither pool nor self_start): not in wait */
  bornBefore: number;
  /** of those, the take is not visible either (first record already "in progress"): neither in wait nor in work */
  takeUnknown: number;
  /** take visible, taken but not closed by the journal end: not included in work — work time may be understated */
  openAtEnd: number;
  waitByHour: Array<{ hour: number; n: number; median: number }>; workByHour: Array<{ hour: number; n: number; median: number }>;
}
export interface Change { step: string; field: 'serviceMean' | 'serviceCv'; from: number; to: number; n: number; /** of n — with restored time (--with-restored) */ restored?: number }
export interface CalJournalResult {
  chain: { ok: true; records: number; tornRepaired: number };
  period: { from: string; to: string; days: number };
  tz: number; unit: 'ч';
  /** model unit: `changes[].from/to` of serviceMean are in it (report times are in hours, `unit`) */
  modelUnit: ModelUnit;
  people: number; tasks: number; reusedIds: number;
  kinds: KindRow[];
  unmatched: string[];
  changes: Change[];
  lowData: Array<{ step: string; n: number }>;
  senior: SeniorShare & { thresholdH: number };
  written: boolean;
  definitions: string[];
}

export const DEFINITIONS = [
  'ожидание = от рождения задачи в очереди (первая запись pool/new/accepted/unclaimed, рождение видно) до первой записи traveling/started',
  'работа = от первой traveling/started до закрытия «done» за вычетом пауз (paused → следующая запись задачи; Б-513), если момент взятия виден; notdone/skipped/declined/transferred в работу не входят',
  'созданные ботом сразу в работе (своя задача self_start, поездка/обслуживание) — в работу входят, в ожидание нет (не ждали в очереди)',
  'рождение видно: после первого суточного якоря (anchor) — у любой задачи, кроме перенесённой (id оканчивается на «↻N»; копии «↻N*» и «↻N→» — сегодняшние); до якоря — только у первой записи pool и у self_start',
  'начало неизвестно (bornBefore) — в ожидание не входит; работа входит, если первая запись в очереди (взятие видно: перенесённая в очереди, accepted до якоря); первая запись уже в работе (takeUnknown) — ни ожидания, ни работы',
  'взятые, но не закрытые к концу журнала (openAtEnd), в работу не входят; передача (transferred) закрывает цикл исходника — работу продолжает копия «→»',
  'serviceMean пишется в единице модели (costs.unitsPerWeek: 168 — ч, 10080 — мин, 7 — дн, 1 — нед); времена отчёта — в часах',
  'номер задачи бот переиспользует: открытое состояние после закрытия — новый цикл',
  `правка шага — при ≥ ${MIN_N} закрытых работах: serviceMean = среднее, serviceCv = s/среднее; меньше — «мало данных», число не трогается`,
  'часы суток — по --tz (часы от UTC), по умолчанию 0 = UTC; например, +04:00 — --tz 4',
];

/**
 * Layer values (registry, systems, `layers.people`) are written by the designer as the `layers` field (sandbox-store
 * `exportJson`); `importSandbox` does not read it and `exportSandbox` does not write it. Calibration changes only
 * serviceMean/serviceCv of steps and their marks (step ids stay), so layers are carried over as is — in the designer's
 * form: the last field after the scene.
 */
export function withLayers(sceneText: string, fileText: string): string {
  let raw: unknown;
  try { raw = JSON.parse(fileText); } catch { return sceneText; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !('layers' in raw)) return sceneText;
  return JSON.stringify({ ...(JSON.parse(sceneText) as object), layers: (raw as { layers: unknown }).layers }, null, 2);
}

/* ── adapter: bot journal → generic event journal ────────────────────────────────────── */

/**
 * Task cycle → visit of the generic journal: stage — task kind, arrival — cycle birth, taken — first
 * traveling/started, finished — closing; outcome — closing state (not done — no work). Restored (not measured):
 * arrival — if birth in the queue is not visible (carry-over "↻", before the anchor, own task without a booking that
 * never queued); taken — if the take is not visible. Duration is work minus pauses (`paused` → resume). A task number
 * reused by the bot becomes "number#k" for the k-th cycle.
 */
export function botEvents(cycles: readonly Lifecycle[]): JEvent[] {
  const seen = new Map<string, number>();
  return cycles.map((c) => {
    const k = (seen.get(c.task) ?? 0) + 1; seen.set(c.task, k);
    const restored: TimeField[] = [];
    if (!(c.seenFromBirth && BIRTH_STATES.has(c.firstState))) restored.push('arrival');
    if (!c.takeSeen) restored.push('start');
    const workSec = c.taken !== undefined && c.closed !== undefined && (c.pauseSec ?? 0) > 0 ? (c.closed - c.taken) - c.pauseSec! : undefined;
    return {
      case: k > 1 ? `${c.task}#${k}` : c.task, step: c.kind, ...(c.by !== undefined ? { by: c.by } : {}), arrival: c.created,
      ...(c.taken !== undefined ? { start: c.taken } : {}), ...(c.closed !== undefined ? { end: c.closed } : {}), ...(workSec !== undefined ? { workSec } : {}),
      ...(c.closeState !== undefined && c.closeState !== 'done' ? { outcome: c.closeState } : {}), ...(restored.length > 0 ? { restored } : {}),
    };
  });
}

/* ── generic calibrator: journal step observations → model serviceMean/serviceCv ───────── */

export interface ObsRow { name: string; step: string | null; matchedBy: 'флаг' | 'имя шага' | null; obs: StepObs }

/**
 * Journal stage → model step (--map flag, otherwise id/label); step work samples (≥ MIN_N) → serviceMean (in the
 * model unit) and serviceCv with the mark "measured · journal". Restored samples do not go into a measurement; with
 * `withRestored` they do, but the number gets the mark "conditional" with the source "journal, k of them restored" —
 * restored data is never passed off as measured.
 */
export function calibrateObs(obs: readonly StepObs[], net: SandboxNet, unit: ModelUnit, o: { map?: Map<string, string>; withRestored: boolean; sourceNote: string }): {
  rows: ObsRow[]; errors: OpsIssue[]; changes: Change[]; lowData: Array<{ step: string; n: number }>; warns: OpsIssue[]; next: SandboxNet;
} {
  const errors: OpsIssue[] = [];
  const rows: ObsRow[] = [];
  const workByStep = new Map<string, { clean: number[]; restored: number[] }>();
  for (const ob of [...obs].sort((x, y) => cpCompare(x.step, y.step))) {
    const m = matchKind(ob.step, net, o.map);
    if (m.error !== undefined) errors.push(issue('E_MAP', m.error));
    rows.push({ name: ob.step, step: m.step, matchedBy: m.by, obs: ob });
    if (m.step === null) continue;
    const w = workByStep.get(m.step) ?? workByStep.set(m.step, { clean: [], restored: [] }).get(m.step)!;
    for (const x of ob.works) (x.restored ? w.restored : w.clean).push(x.h);
  }
  const changes: Change[] = []; const lowData: Array<{ step: string; n: number }> = [];
  let next: SandboxNet = structuredClone(net);
  const warns: OpsIssue[] = [];
  if (errors.length > 0) return { rows, errors, changes, lowData, warns, next };
  for (const [step, w] of [...workByStep.entries()].sort((a, b) => cpCompare(a[0], b[0]))) {
    const k = o.withRestored ? w.restored.length : 0;
    const xs = o.withRestored ? [...w.clean, ...w.restored] : w.clean;
    if (!o.withRestored && w.restored.length > 0) warns.push(warnIssue('E_RESTORED', `шаг «${step}»: ${w.restored.length} работ с восстановленным временем (не замер) — в число не идут; взять их — --with-restored (число станет «условно»)`));
    if (xs.length < MIN_N) { lowData.push({ step, n: xs.length }); continue; }
    const s = stat(xs);
    // all durations are 0 ("taken" and "closed" stamps coincide) — a recording artefact, not a step time; 0 is not written
    if (!(s.mean! > 0)) { warns.push(warnIssue('E_ZERO_DATA', `шаг «${step}»: мало данных — у всех ${xs.length} закрытых работ длительность 0 (отметки «взята» и «закрыта» совпадают), число не правлю`)); continue; }
    const st = next.stations.find((x) => x.id === step)!;
    const mean = r4(s.mean! * unit.perHour)!; const cv = r4(s.cv ?? 0)!;
    if (st.serviceMean !== mean) changes.push({ step, field: 'serviceMean', from: st.serviceMean, to: mean, n: xs.length, ...(k > 0 ? { restored: k } : {}) });
    if (st.serviceCv !== cv) changes.push({ step, field: 'serviceCv', from: st.serviceCv, to: cv, n: xs.length, ...(k > 0 ? { restored: k } : {}) });
    st.serviceMean = mean; st.serviceCv = cv;
    if (k > 0) warns.push(warnIssue('E_RESTORED', `шаг «${step}»: в числе ${k} из ${xs.length} работ с восстановленным временем — метка «условно», не «замер»`));
    for (const f of ['serviceMean', 'serviceCv'] as const) {
      const note = `${o.sourceNote}: ${xs.length} закрытых работ${k > 0 ? `, из них ${k} восстановлено (не замер)` : ''}${f === 'serviceMean' ? `, ${unit.short}` : ''}`;
      try { next = setMark(next, `${step}.${f}`, k > 0 ? { tag: 'assumed', sources: [{ kind: 'log', note }] } : { tag: 'measured', sources: [{ kind: 'log', note }] }); } catch (e) {
        warns.push(warnIssue('E_MARK', `${step}.${f}: число из журнала, но метку не поставить — ${e instanceof Error ? e.message : String(e)}`));
      }
    }
  }
  return { rows, errors, changes, lowData, warns, next };
}

export function calibrateJournalApply(journalText: string, netText: string, o: { map?: Map<string, string>; tz: number; withRestored?: boolean }): { doc: OpsDoc<CalJournalResult>; netOut?: string; format?: 'package' | 'sandbox'; writeBlock?: string[] } {
  const meta = opsMeta('calibrate-journal');
  const chain = verifyBotJournal(journalText);
  if (!chain.ok) return { doc: envelope('refused', meta, [issue('E_CHAIN', `цепочка журнала битая: строка ${chain.line} — ${chain.why}; считать не по чему (журнал изменён, обрезан или склеен)`, `/line/${chain.line}`)]) as OpsDoc<CalJournalResult> };
  const recs = chain.records;
  if (recs.length === 0) return { doc: envelope('refused', meta, [issue('E_EMPTY', 'журнал пуст — модель не трогаю (пустая выгрузка не затирает числа)')]) as OpsDoc<CalJournalResult> };
  const t = packageAsSandboxText(netText);
  if ('error' in t) return { doc: envelope('invalid', meta, [issue('E_MODEL', t.error)]) as OpsDoc<CalJournalResult> };
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return { doc: envelope('invalid', meta, [issue('E_MODEL', `модель не загружена: ${e instanceof Error ? e.message : String(e)}`)]) as OpsDoc<CalJournalResult> }; }
  const net = imp.net;
  const unit = modelUnit(net.costs?.unitsPerWeek);
  if (typeof unit === 'string') return { doc: envelope('refused', meta, [issue('E_TIME_UNIT', unit, '/net/costs/unitsPerWeek')]) as OpsDoc<CalJournalResult> };
  const { cycles, reused, anchorSeen } = lifecycles(recs);
  // bot journal → generic event journal (adapter) → generic calibrator; bot-specific facts (start before the journal) go alongside
  const events = botEvents(cycles);
  const cal = calibrateObs(stepObservations(events), net, unit, { ...(o.map !== undefined ? { map: o.map } : {}), withRestored: o.withRestored === true, sourceNote: 'журнал бота «Смена»' });
  if (cal.errors.length > 0) return { doc: envelope('error', meta, cal.errors) as OpsDoc<CalJournalResult> };
  const rows: KindRow[] = [...cal.rows].sort((x, y) => cpCompare(x.name, y.name)).map((r) => {
    const cs = cycles.filter((c) => c.kind === r.name);
    const waits = r.obs.waits.filter((w) => !w.restored); const works = r.obs.works.filter((w) => !w.restored);
    return {
      kind: r.name, step: r.step, matchedBy: r.matchedBy, cycles: r.obs.visits, wait: statH(waits.map((w) => w.h)), work: statH(works.map((w) => w.h)),
      bornBefore: cs.filter((c) => !c.seenFromBirth).length, takeUnknown: r.obs.startRestored, openAtEnd: r.obs.openAtEnd,
      waitByHour: byHour(waits, o.tz), workByHour: byHour(works, o.tz),
    };
  });
  const { changes, lowData, warns } = cal;
  const next = cal.next;
  const unmatched = rows.filter((r) => r.step === null).map((r) => r.kind);
  for (const k of unmatched) warns.push(warnIssue('E_UNMATCHED', `вид задачи «${k}» не сопоставлен шагу модели — его времена посчитаны, но в модель не идут (--map «${k}=шаг»)`));
  for (const l of lowData) warns.push(warnIssue('E_LOW_DATA', `шаг «${l.step}»: мало данных — ${l.n} закрытых работ < ${MIN_N}, число не правлю`));
  for (const r of rows) if (r.openAtEnd > 0) warns.push(warnIssue('E_OPEN_AT_END', `вид «${r.kind}»: не закрыто к концу журнала — ${r.openAtEnd}; в работу не вошли, время работы может быть занижено`));
  const unknownStart = rows.reduce((a, r) => a + r.bornBefore, 0);
  // without an anchor the whole journal is "before the anchor"; say why tasks ended up as "start unknown"
  if (!anchorSeen && unknownStart > 0) warns.push(warnIssue('E_NO_ANCHOR', `в журнале нет суточного якоря (anchor — пишет смена дня бота): задачу, чья первая запись не pool и не self_start, не отличить от жившей до журнала — начало неизвестно у ${unknownStart}; ожидание у них не считается, работа — если взятие видно. Журнал через смену дня посчитает точнее`));
  if (unit.assumed) warns.push(warnIssue('E_TIME_UNIT', `единица времени модели не записана (costs.unitsPerWeek) — принят час; --write не применяется — ${UNIT_HOW}`, '/net/costs/unitsPerWeek'));
  const notes = imp.warnings.filter(isImportNote);
  const lost = [...imp.warnings.filter((w) => !isImportNote(w)), ...imp.peopleWarnings];
  for (const w of lost) warns.push(warnIssue('E_IMPORT', `модель загружена не целиком: ${w}`));
  for (const w of notes) warns.push(warnIssue('E_IMPORT', `при загрузке модели: ${w}`));
  const { min: from, max: to } = minMax(recs.map((r) => r.ts));
  const senior = { ...seniorUnanswered(approvalRequests(recs), 1800, to), thresholdH: 0.5 };
  const result: CalJournalResult = {
    chain: { ok: true, records: recs.length, tornRepaired: chain.torn },
    period: { from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString(), days: r4((to - from) / 86400)! },
    tz: o.tz, unit: 'ч', modelUnit: unit,
    people: new Set(recs.map((r) => r.who).filter((w): w is string => typeof w === 'string' && w !== '')).size,
    tasks: new Set(cycles.map((c) => c.task)).size, reusedIds: reused,
    kinds: rows, unmatched, changes, lowData, senior, written: false, definitions: DEFINITIONS,
  };
  const doc = envelope('ok', meta, [], warns, result);
  if (changes.length === 0) return { doc };
  // "People" (family/critical/service) reach the output along the same path as package → network (packageAsSandboxText);
  // if import dropped something or the unit was guessed, `--write` does not persist such a model (writeBlock)
  const writeBlock = [...lost.map((w) => `импорт отбросил часть модели — ${w}`), ...(unit.assumed ? [`единица времени модели не записана (costs.unitsPerWeek) — serviceMean посчитан в часах наугад; ${UNIT_HOW}`] : [])];
  if (next.logSplit !== undefined) { delete next.logSplit; doc.warnings.push(warnIssue('E_SPLIT', 'срез журнала (net.logSplit) снят: числа перекалиброваны по журналу целиком — прежнее «построено по ранней части» больше не верно, сверка на этом журнале ничего не докажет')); }
  return { doc, netOut: withLayers(exportSandbox(next, imp.positions, imp.people), t.text), format:t.text !== netText ? 'package' : 'sandbox', ...(writeBlock.length > 0 ? { writeBlock } : {}) };
}

export const EVENTS_DEFINITIONS = [
  'общий журнал событий (У-2): строка — визит заявки на этап; колонки заявка, класс, этап, исполнитель, поступление, взято в работу, завершено, длительность, исход, восстановлено',
  'ожидание = взято в работу − поступление; работа = длительность (без пауз), а нет её — завершено − взято; в работу — только исход «выполнено» (пусто / done)',
  'восстановленные времена (колонка «восстановлено»: поступление / взято / завершено / да) в замер не идут; --with-restored — идут, но число получает метку «условно» (Б-54)',
  'взятые, но не завершённые к концу журнала (openAtEnd) в работу не входят',
  `правка шага — при ≥ ${MIN_N} работах: serviceMean = среднее (в единице модели), serviceCv = s/среднее; меньше — «мало данных», число не трогается`,
  'часы суток — по --tz (часы от UTC), если время в журнале ISO',
];

/** generic journal CSV: a report of the same form as for the bot journal, without the chain and the senior (only the bot knows them) */
export interface CalEventsResult extends Omit<CalJournalResult, 'chain' | 'senior' | 'tasks' | 'reusedIds'> {
  source: 'events'; cases: number; rejectedRows: number;
}

export function calibrateEventsApply(csvText: string, netText: string, o: { map?: Map<string, string>; tz: number; withRestored?: boolean }): { doc: OpsDoc<CalEventsResult>; netOut?: string; format?: 'package' | 'sandbox'; writeBlock?: string[] } {
  const meta = opsMeta('calibrate-journal', { source: 'events' });
  const ev = readEventsCsv(csvText);
  if ('error' in ev) return { doc: envelope('invalid', meta, [issue('E_EVENTS', `общий журнал событий не разобран: ${ev.error}`)]) as OpsDoc<CalEventsResult> };
  if (ev.events.length === 0) return { doc: envelope('refused', meta, [issue('E_EMPTY', 'журнал пуст — модель не трогаю (пустая выгрузка не затирает числа)')]) as OpsDoc<CalEventsResult> };
  const t = packageAsSandboxText(netText);
  if ('error' in t) return { doc: envelope('invalid', meta, [issue('E_MODEL', t.error)]) as OpsDoc<CalEventsResult> };
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return { doc: envelope('invalid', meta, [issue('E_MODEL', `модель не загружена: ${e instanceof Error ? e.message : String(e)}`)]) as OpsDoc<CalEventsResult> }; }
  const net = imp.net;
  const unit = modelUnit(net.costs?.unitsPerWeek);
  if (typeof unit === 'string') return { doc: envelope('refused', meta, [issue('E_TIME_UNIT', unit, '/net/costs/unitsPerWeek')]) as OpsDoc<CalEventsResult> };
  if (!ev.iso) return { doc: envelope('refused', meta, [issue('E_TIME', 'время в журнале — числа без даты: в каких единицах они, неизвестно — нужен журнал с датой-временем (ISO); числовой журнал читают ops log / backtest с --unit')]) as OpsDoc<CalEventsResult> };
  const cal = calibrateObs(stepObservations(ev.events), net, unit, { ...(o.map !== undefined ? { map: o.map } : {}), withRestored: o.withRestored === true, sourceNote: 'общий журнал событий' });
  if (cal.errors.length > 0) return { doc: envelope('error', meta, cal.errors) as OpsDoc<CalEventsResult> };
  const rows: KindRow[] = cal.rows.map((r) => {
    const waits = r.obs.waits.filter((w) => !w.restored); const works = r.obs.works.filter((w) => !w.restored);
    return {
      kind: r.name, step: r.step, matchedBy: r.matchedBy, cycles: r.obs.visits, wait: statH(waits.map((w) => w.h)), work: statH(works.map((w) => w.h)),
      bornBefore: r.obs.arrivalRestored, takeUnknown: r.obs.startRestored, openAtEnd: r.obs.openAtEnd, waitByHour: byHour(waits, o.tz), workByHour: byHour(works, o.tz),
    };
  });
  const { changes, lowData, warns } = cal;
  for (const w of ev.warnings) warns.push(warnIssue('E_EVENTS', w));
  const unmatched = rows.filter((r) => r.step === null).map((r) => r.kind);
  for (const k of unmatched) warns.push(warnIssue('E_UNMATCHED', `этап «${k}» не сопоставлен шагу модели — его времена посчитаны, но в модель не идут (--map «${k}=шаг»)`));
  for (const l of lowData) warns.push(warnIssue('E_LOW_DATA', `шаг «${l.step}»: мало данных — ${l.n} закрытых работ < ${MIN_N}, число не правлю`));
  for (const r of rows) if (r.openAtEnd > 0) warns.push(warnIssue('E_OPEN_AT_END', `этап «${r.kind}»: не завершено к концу журнала — ${r.openAtEnd}; в работу не вошли, время работы может быть занижено`));
  if (unit.assumed) warns.push(warnIssue('E_TIME_UNIT', `единица времени модели не записана (costs.unitsPerWeek) — принят час; --write не применяется — ${UNIT_HOW}`, '/net/costs/unitsPerWeek'));
  const notes = imp.warnings.filter(isImportNote);
  const lost = [...imp.warnings.filter((w) => !isImportNote(w)), ...imp.peopleWarnings];
  for (const w of lost) warns.push(warnIssue('E_IMPORT', `модель загружена не целиком: ${w}`));
  for (const w of notes) warns.push(warnIssue('E_IMPORT', `при загрузке модели: ${w}`));
  const ts = ev.events.flatMap((e) => [e.arrival, e.start, e.end].filter((x): x is number => x !== undefined));
  const { min: from, max: to } = minMax(ts);
  const result: CalEventsResult = {
    source: 'events',
    period: { from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString(), days: r4((to - from) / 86400)! },
    tz: o.tz, unit: 'ч', modelUnit: unit,
    people: new Set(ev.events.map((e) => e.by).filter((w): w is string => w !== undefined)).size,
    cases: new Set(ev.events.map((e) => e.case)).size, rejectedRows: ev.rejected,
    kinds: rows, unmatched, changes, lowData, written: false, definitions: EVENTS_DEFINITIONS,
  };
  const doc = envelope('ok', meta, [], warns, result);
  if (changes.length === 0) return { doc };
  const writeBlock = [...lost.map((w) => `импорт отбросил часть модели — ${w}`), ...(unit.assumed ? [`единица времени модели не записана (costs.unitsPerWeek) — serviceMean посчитан в часах наугад; ${UNIT_HOW}`] : [])];
  if (cal.next.logSplit !== undefined) { delete cal.next.logSplit; doc.warnings.push(warnIssue('E_SPLIT', 'срез журнала (net.logSplit) снят: числа перекалиброваны по журналу целиком — прежнее «построено по ранней части» больше не верно, сверка на этом журнале ничего не докажет')); }
  return { doc, netOut: withLayers(exportSandbox(cal.next, imp.positions, imp.people), t.text), format: t.text !== netText ? 'package' : 'sandbox', ...(writeBlock.length > 0 ? { writeBlock } : {}) };
}

/** bot journal (JSONL with a chain) or generic event journal (CSV)? By the first significant character: "{" means JSONL. */
export const isBotJournal = (text: string): boolean => text.replace(/^\uFEFF/, '').trimStart().startsWith('{');

/**
 * Import warnings behind which NOTHING is lost — the output model is the same: marks without their own number (bound
 * to the file's numbers, kept), flawed share marks (reported, kept in net.params), a restored id counter. They do not
 * block --write. The list is an allowlist: anything else (dropped, not loaded, and any new warning) is a loss, and
 * --write refuses.
 */
const IMPORT_NOTES: readonly RegExp[] = [/^метки без своего числа \(/, /^метки долей переходов: /, /^net\.(idSeq|edgeSeq|personSeq): .* — восстановлен по наибольшему id в файле: \d+$/];
export const isImportNote = (w: string): boolean => IMPORT_NOTES.some((rx) => rx.test(w));

/* ── arguments and files ─────────────────────────────────────────────────────────── */

export const CALJ_USAGE = 'usage: ops calibrate-journal <journal.jsonl|события.csv> --model <net.json> [--map вид=шаг[,…]] [--tz часы_от_UTC] [--with-restored] [--events-out <события.csv>] [--out <отчёт.json>] [--net-out <net-предложение.json>] [--write]';

interface CalJArgs { journal: string; model: string; map?: Map<string, string>; tz: number; out: string; netOut?: string; write: boolean; withRestored: boolean; eventsOut?: string }

export function parseCalJArgs(argv: readonly string[]): { ok: true; a: CalJArgs } | { ok: false; error: string } {
  const pos: string[] = []; const seen = new Set<string>();
  let model: string | undefined; let map: Map<string, string> | undefined; let tz = 0; let out = '-'; let netOut: string | undefined; let write = false; let withRestored = false; let eventsOut: string | undefined;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    if (seen.has(a)) return { ok: false, error: `флаг ${a} повторён` };
    seen.add(a);
    if (a === '--write') { write = true; continue; }
    if (a === '--with-restored') { withRestored = true; continue; }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, error: `${a}: нужно значение` };
    i++;
    if (a === '--model') model = v;
    else if (a === '--out') out = v;
    else if (a === '--net-out') netOut = v;
    else if (a === '--events-out') eventsOut = v;
    else if (a === '--map') { const m = parseMap(v); if (typeof m === 'string') return { ok: false, error: m }; map = m; }
    else if (a === '--tz') { if (!/^[+-]?\d+(\.\d+)?$/.test(v) || Math.abs(Number(v)) > 14) return { ok: false, error: `--tz: часы от UTC −14…14, получено «${v}»` }; tz = Number(v); }
    else return { ok: false, error: `неизвестный флаг ${a}` };
  }
  if (pos.length !== 1) return { ok: false, error: `нужен ровно один журнал, получено ${pos.length}` };
  if (model === undefined) return { ok: false, error: 'нужна модель --model <net.json>' };
  for (const p of [out, netOut, eventsOut]) if (p !== undefined && p !== '-' && samePath(p, model)) return { ok: false, error: 'файл вывода совпадает с моделью — правка модели только явным --write' };
  for (const p of [out, netOut, eventsOut]) if (p !== undefined && p !== '-' && samePath(p, pos[0]!)) return { ok: false, error: 'файл вывода совпадает с журналом — журнал не перезаписывается' };
  return { ok: true, a: { journal: pos[0]!, model, ...(map !== undefined ? { map } : {}), tz, out, ...(netOut !== undefined ? { netOut } : {}), write, withRestored, ...(eventsOut !== undefined ? { eventsOut } : {}) } };
}

/** same file? via realpath (if the file exists) and case-insensitive on Windows (NET.json and net.json are one file) */
export function samePath(a: string, b: string, platform: string = process.platform): boolean {
  const canon = (p: string): string => {
    let r = resolve(p);
    try { r = realpathSync.native(r); } catch { /* the file does not exist yet — compare the path */ }
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  return canon(a) === canon(b);
}

export function emitDoc(doc: OpsDoc, out: string, log: (s: string) => void, stdout: (s: string) => void): number {
  const json = JSON.stringify(doc, null, 2) + '\n';
  if (out === '-') stdout(json);
  else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

const fmtH = (h: number | null): string => (h === null ? '—' : h < 1 ? `${Math.round(h * 60)} мин` : `${+h.toFixed(2)} ч`);

export function opsCalibrateJournalMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parseCalJArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${CALJ_USAGE}`); return emitDoc(envelope('error', opsMeta('calibrate-journal'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const a = p.a;
  for (const f of [a.out, a.netOut, a.eventsOut]) {
    const err = f === undefined || f === '-' ? null : outPathError(f);
    if (err !== null) return emitDoc(envelope('error', opsMeta('calibrate-journal'), [issue('E_ARGS', err)]), '-', log, stdout);
  }
  const texts: string[] = [];
  for (const f of [a.journal, a.model]) {
    try { texts.push(readFileSync(f, 'utf-8')); } catch (e) {
      const why = (e as { code?: unknown }).code;
      return emitDoc(envelope('error', opsMeta('calibrate-journal', { file: basename(f) }), [issue('E_READ', `файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out, log, stdout);
    }
  }
  const bot = isBotJournal(texts[0]!);
  const opt = { ...(a.map !== undefined ? { map: a.map } : {}), tz: a.tz, withRestored: a.withRestored };
  if (!bot && a.eventsOut !== undefined) return emitDoc(envelope('error', opsMeta('calibrate-journal'), [issue('E_ARGS', '--events-out — выгрузка журнала бота в общий журнал событий; вход уже общий журнал (CSV)')]), a.out, log, stdout);
  const r = bot ? calibrateJournalApply(texts[0]!, texts[1]!, opt) : calibrateEventsApply(texts[0]!, texts[1]!, opt);
  const doc = r.doc as OpsDoc<CalJournalResult & Partial<CalEventsResult>>;
  // adapter output: the bot journal as a generic event journal (read by ops log / backtest / calibrate --log)
  if (bot && a.eventsOut !== undefined && doc.status === 'ok') {
    const chain = verifyBotJournal(texts[0]!);
    if (chain.ok) { try { writeAtomic(a.eventsOut, eventsCsv(botEvents(lifecycles(chain.records).cycles))); } catch (e) { log(`ops: журнал событий не записан: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
  }
  doc.meta = { ...doc.meta, file: basename(a.journal), model: basename(a.model) };
  if (doc.status === 'ok' && r.netOut !== undefined) {
    const block = !a.write ? null
      : r.format === 'package' ? '--write не применён: модель — пакет 1.0, правка на месте поменяла бы его вид; возьмите --net-out (файл конструктора) или правьте пакет по диффу'
        : r.writeBlock !== undefined ? `--write не применён — урезанную модель не закрепляю: ${r.writeBlock.join('; ')}; почините модель или возьмите --net-out и сверьте` : null;
    if (block !== null) doc.warnings.push(warnIssue('E_WRITE', block));
    try {
      if (a.netOut !== undefined && !(a.write && r.format === 'package')) writeAtomic(a.netOut, r.netOut);
      if (a.write && block === null) { writeAtomic(a.model, r.netOut); doc.result!.written = true; }
    } catch (e) { log(`ops: модель не записана: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  }
  if (doc.result !== undefined) {
    const x = doc.result;
    log(x.chain !== undefined ? `ops: журнал: ${x.chain.records} записей, цепочка цела; ${x.period.from.slice(0, 10)} … ${x.period.to.slice(0, 10)}; людей ${x.people}, задач ${x.tasks}`
      : `ops: общий журнал событий: заявок ${x.cases}; ${x.period.from.slice(0, 10)} … ${x.period.to.slice(0, 10)}; людей ${x.people}${(x.rejectedRows ?? 0) > 0 ? `; строк не разобрано ${x.rejectedRows}` : ''}`);
    for (const k of x.kinds) log(`ops: «${k.kind}» → ${k.step ?? 'НЕ СОПОСТАВЛЕНО'}: ожидание n=${k.wait.n} мед ${fmtH(k.wait.median)} p90 ${fmtH(k.wait.p90)}; работа n=${k.work.n} мед ${fmtH(k.work.median)} p90 ${fmtH(k.work.p90)}`);
    for (const k of x.kinds) if (k.bornBefore > 0 || k.openAtEnd > 0) log(`ops: «${k.kind}»: начало неизвестно (перенос «↻» или до якоря) — ${k.bornBefore} (не в ожидании; из них и взятие не видно — ${k.takeUnknown}); не закрыто к концу: ${k.openAtEnd}${k.openAtEnd > 0 ? ' — время работы может быть занижено' : ''}`);
    for (const c of x.changes) log(`ops: ${c.step}.${c.field}: ${c.from} → ${c.to}${c.field === 'serviceMean' ? ` ${x.modelUnit.short}${x.modelUnit.assumed ? ' (единица принята)' : ''}` : ''} (n=${c.n})`);
    for (const l of x.lowData) log(`ops: ${l.step}: мало данных (n=${l.n} < ${MIN_N}) — не правлю`);
    if (x.senior !== undefined) log(`ops: старший: запросов ${x.senior.requests}, без ответа > 30 мин — ${x.senior.share === null ? 'нечего считать' : `${x.senior.over} из ${x.senior.counted} (${Math.round(x.senior.share * 100)} %)`}`);
    log(x.written ? `ops: модель переписана → ${a.model}` : `ops: модель не тронута${x.changes.length > 0 ? ' (правка — --write или --net-out)' : ''}`);
  }
  return emitDoc(doc, a.out, log, stdout);
}
