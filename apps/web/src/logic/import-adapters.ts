/**
 * IMPORT OF A CLIENT'S RAW DATA → THE COMMON EVENT JOURNAL (`event-journal.ts`: the same columns are read by ops log /
 * discover / backtest / calibrate-journal).
 *
 * Adapter layer: "export of system X" → source rows (`SourceTable`) → a DECLARATIVE mapping (`ImportMapping`: which
 * field is the job, the step, arrival / start / end, performer, class, outcome) → `JEvent` events + a QUALITY REPORT.
 * An adapter only knows how to read a format (CSV, RentProg JSON); the rejection rules are common and live here.
 *
 * Rules (no silent guessing):
 *  - ambiguity of the whole import (a mapping field not found, a time without a zone and no zone given, an unknown
 *    mapping key, an outcome without a dictionary) — the whole import is REFUSED with a reason, no journal is written;
 *  - ambiguity within a row (a time parsed differently by two formats, a time inside a DST change, a value outside
 *    the declared ones) — the row is DROPPED with a reason and its number, nothing is guessed;
 *  - source rows add up: `rows.total = rows.used + rows.rejected` (the rejected — by reason, with row numbers);
 *  - a job with a step dropped because of a data error is dropped ENTIRELY (otherwise the missing step produces a
 *    false transition in the discover draft); a row deliberately excluded by an `exclude` rule (cancellation) is not
 *    an error and does not affect the job;
 *  - duplicates: a fully identical event is kept once (counted in the report); the same (job, step, arrival) with
 *    different content is a contradiction, all such rows are dropped;
 *  - time going backwards (start before arrival, end before start) is dropped;
 *  - planned times (`planned`) are written with the "restored" flag: they do not enter calibration measurements.
 */
import { tr } from '@ops/core';
import { parseCsvReport, parseLog, MAX_INPUT_BYTES } from './import-log.js';
import { eventsCsv, type JEvent, type TimeField } from './event-journal.js';

/* ── mapping ───────────────────────────────────────────────────────────────────── */

export interface Cond { field: string; in: string[] }
export interface StepSpec { name: string; arrival: string; start?: string; end?: string; by?: string }
export interface TimeSpec {
  /** 'iso' · 'number' (numbers in `unit` since the epoch) · a pattern of YYYY MM DD HH H mm ss (anything else is literal); a list means any of them */
  format: string | string[];
  /** zone for times without one: 'UTC' · '+04:00' · '-3' · an IANA name ('Europe/Moscow'); absent — such times are refused */
  tz?: string;
  unit?: 'sec' | 'min' | 'hour' | 'ms';
}
export interface ImportMapping {
  /** job id field */
  case: string;
  /** job class field */
  cls?: string;
  /** long layout (row = event): the step name field and the time / performer fields */
  step?: string;
  arrival?: string;
  start?: string;
  end?: string;
  by?: string;
  /** wide layout (row = whole job): every step has its own fields */
  steps?: StepSpec[];
  /** outcome field — only with the `outcomeMap` dictionary (source value → done | not-done) */
  outcome?: string;
  outcomeMap?: Record<string, 'done' | 'not-done'>;
  time: TimeSpec;
  /** allowed field values; anything else drops the row (an unknown status is not guessed) */
  domain?: Record<string, string[]>;
  /** deliberate exclusion of rows (cancellation etc.): all conditions of a rule hold → the row is not an event, the reason goes to the report */
  exclude?: Array<{ all: Cond[]; reason: string }>;
  /** "end" is a fact only under these conditions (all must hold); otherwise the visit is unfinished (right-censored) */
  when?: { end?: Cond[] };
  /** which times are a plan rather than a measurement (→ "restored" in the journal) */
  planned?: TimeField[];
  /** drop the whole job if one of its steps is dropped because of a data error (default: yes) */
  dropPartialCases?: boolean;
  /** the adapter's assumptions and questions — copied to the report as is */
  notes?: { assumptions?: string[]; questions?: string[] };
  /**
   * MILESTONE MODE (wide layout only). An export that holds only milestone timestamps (received, replied, approved,
   * assembled, delivered) has no "taken into work" time, so work and waiting cannot be separated. With `spans: true`
   * every step WITHOUT its own `start` gets start := its `arrival` (the previous milestone of the same job; the
   * mapping should point each step's `arrival` at the previous step's `end`), and the start is written as
   * restored ("взято" in the «восстановлено» column): the step time is the TIME BETWEEN MARKS, waiting included —
   * an upper bound on work, never pure service time. Calibration does not take it; discover labels it as such.
   * Zero-length rule: a step whose mark equals the previous mark (end = arrival) is NOT VISITED (stage skipped, e.g.
   * a standard order that needs no approval) and writes no event — except the job's first recorded step, which is
   * kept as a visit shorter than the marks' resolution (dropping it would invent a second entry). Same as `--spans`.
   */
  spans?: boolean;
}

export class ImportRefusal extends Error {
  constructor(readonly reasons: string[]) { super(reasons.join('; ')); }
}

const TOP_KEYS = new Set(['case', 'cls', 'step', 'arrival', 'start', 'end', 'by', 'steps', 'outcome', 'outcomeMap', 'time', 'domain', 'exclude', 'when', 'planned', 'dropPartialCases', 'notes', 'spans', '$comment']);
const STEP_KEYS = new Set(['name', 'arrival', 'start', 'end', 'by']);
const TIME_KEYS = new Set(['format', 'tz', 'unit']);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function checkConds(v: unknown, where: string, bad: string[]): void {
  if (!Array.isArray(v) || v.length === 0) { bad.push(tr(`${where}: нужен непустой список условий {field, in}`, `${where}: a non-empty list of conditions {field, in} is needed`)); return; }
  v.forEach((c, i) => {
    if (!isObj(c) || !isStr(c.field) || !Array.isArray(c.in) || c.in.length === 0 || !c.in.every((x) => typeof x === 'string')) bad.push(tr(`${where}[${i}]: условие — {field: "поле", in: ["значение", …]}`, `${where}[${i}]: a condition is {field: "field", in: ["value", …]}`));
    else for (const k of Object.keys(c)) if (k !== 'field' && k !== 'in') bad.push(tr(`${where}[${i}]: неизвестный ключ «${k}»`, `${where}[${i}]: unknown key "${k}"`));
  });
}

/** Mapping from JSON: anything not understood is refused with a list (a typo in a key must not silently disable a rule). */
export function validateMapping(raw: unknown): ImportMapping {
  const bad: string[] = [];
  if (!isObj(raw)) throw new ImportRefusal([tr('маппинг — объект JSON', 'the mapping is a JSON object')]);
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) bad.push(tr(`неизвестный ключ маппинга «${k}» (есть: ${[...TOP_KEYS].filter((x) => x !== '$comment').join(', ')})`, `unknown mapping key "${k}" (known: ${[...TOP_KEYS].filter((x) => x !== '$comment').join(', ')})`));
  if (!isStr(raw.case)) bad.push(tr('нет поля номера заявки «case»', 'no item number field "case"'));
  for (const k of ['cls', 'step', 'arrival', 'start', 'end', 'by', 'outcome'] as const) if (raw[k] !== undefined && !isStr(raw[k])) bad.push(tr(`«${k}» — имя поля (строка)`, `"${k}" is a field name (a string)`));
  const long = raw.step !== undefined || raw.arrival !== undefined;
  if (long && raw.steps !== undefined) bad.push(tr('и «step/arrival» (строка = событие), и «steps» (строка = заявка) — выберите один вид', 'both "step/arrival" (row = event) and "steps" (row = item): choose one form'));
  if (!long && raw.steps === undefined) bad.push(tr('нет шагов: «step» + «arrival» (строка = событие) или «steps» (строка = заявка)', 'no steps: "step" + "arrival" (row = event) or "steps" (row = item)'));
  if (long && (!isStr(raw.step) || !isStr(raw.arrival))) bad.push(tr('строка = событие: нужны оба поля «step» и «arrival»', 'row = event: both fields "step" and "arrival" are needed'));
  if (!long && (raw.start !== undefined || raw.end !== undefined || raw.by !== undefined)) bad.push(tr('«start/end/by» верхнего уровня — только вместе с «step» (строка = событие); у «steps» — внутри шага', 'top-level "start/end/by" only go with "step" (row = event); with "steps" they are inside a step'));
  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) bad.push(tr('«steps» — непустой список шагов', '"steps" is a non-empty list of steps'));
    else {
      const names = new Set<string>();
      raw.steps.forEach((s, i) => {
        if (!isObj(s)) { bad.push(tr(`steps[${i}] — объект`, `steps[${i}] is an object`)); return; }
        for (const k of Object.keys(s)) if (!STEP_KEYS.has(k)) bad.push(tr(`steps[${i}]: неизвестный ключ «${k}»`, `steps[${i}]: unknown key "${k}"`));
        if (!isStr(s.name)) bad.push(tr(`steps[${i}]: нет имени шага «name»`, `steps[${i}]: no step name "name"`));
        else if (names.has(s.name)) bad.push(tr(`steps[${i}]: шаг «${s.name}» повторён`, `steps[${i}]: step "${s.name}" repeated`)); else names.add(s.name);
        if (!isStr(s.arrival)) bad.push(tr(`steps[${i}]: нет поля поступления «arrival»`, `steps[${i}]: no arrival field "arrival"`));
        for (const k of ['start', 'end', 'by'] as const) if (s[k] !== undefined && !isStr(s[k])) bad.push(tr(`steps[${i}].${k} — имя поля`, `steps[${i}].${k} is a field name`));
      });
    }
  }
  if (raw.outcome !== undefined && !isObj(raw.outcomeMap)) bad.push(tr('«outcome» без словаря «outcomeMap» (значение → "done" | "not-done"): слова исхода источника не угадываются', '"outcome" without an "outcomeMap" dictionary (value → "done" | "not-done"): the source\'s outcome words are not guessed'));
  if (raw.outcomeMap !== undefined) {
    if (raw.outcome === undefined) bad.push(tr('«outcomeMap» без поля «outcome»', '"outcomeMap" without an "outcome" field'));
    if (!isObj(raw.outcomeMap) || Object.keys(raw.outcomeMap).length === 0) bad.push(tr('«outcomeMap» — непустой объект', '"outcomeMap" is a non-empty object'));
    else for (const [k, v] of Object.entries(raw.outcomeMap)) if (v !== 'done' && v !== 'not-done') bad.push(tr(`outcomeMap «${k}»: "done" или "not-done", получено ${JSON.stringify(v)}`, `outcomeMap "${k}": "done" or "not-done", got ${JSON.stringify(v)}`));
  }
  if (!isObj(raw.time)) bad.push(tr('нет «time» {format, tz?, unit?}', 'no "time" {format, tz?, unit?}'));
  else {
    for (const k of Object.keys(raw.time)) if (!TIME_KEYS.has(k)) bad.push(tr(`time: неизвестный ключ «${k}»`, `time: unknown key "${k}"`));
    const f = raw.time.format;
    const fs = Array.isArray(f) ? f : [f];
    if (fs.length === 0 || !fs.every(isStr)) bad.push(tr('time.format — строка или список строк', 'time.format is a string or a list of strings'));
    else for (const x of fs as string[]) { const e = formatError(x); if (e !== null) bad.push(`time.format «${x}»: ${e}`); }
    if (raw.time.tz !== undefined && (!isStr(raw.time.tz) || tzError(raw.time.tz) !== null)) bad.push(`time.tz: ${isStr(raw.time.tz) ? tzError(raw.time.tz) : tr('строка', 'a string')}`);
    if (raw.time.unit !== undefined && !['sec', 'min', 'hour', 'ms'].includes(raw.time.unit as string)) bad.push('time.unit: sec | min | hour | ms');
    if (fs.includes('number') && raw.time.unit === undefined) bad.push(tr('time.format "number" без time.unit (sec | min | hour | ms): единица чисел не угадывается', 'time.format "number" without time.unit (sec | min | hour | ms): the unit of the numbers is not guessed'));
  }
  if (raw.domain !== undefined) {
    if (!isObj(raw.domain)) bad.push(tr('«domain» — объект {поле: [значения]}', '"domain" is an object {field: [values]}'));
    else for (const [k, v] of Object.entries(raw.domain)) if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string')) bad.push(tr(`domain «${k}»: непустой список строк`, `domain "${k}": a non-empty list of strings`));
  }
  if (raw.exclude !== undefined) {
    if (!Array.isArray(raw.exclude)) bad.push(tr('«exclude» — список правил {all, reason}', '"exclude" is a list of rules {all, reason}'));
    else raw.exclude.forEach((r, i) => {
      if (!isObj(r)) { bad.push(tr(`exclude[${i}] — объект`, `exclude[${i}] is an object`)); return; }
      for (const k of Object.keys(r)) if (k !== 'all' && k !== 'reason') bad.push(tr(`exclude[${i}]: неизвестный ключ «${k}»`, `exclude[${i}]: unknown key "${k}"`));
      if (!isStr(r.reason)) bad.push(tr(`exclude[${i}]: нужна причина «reason» — она пойдёт в отчёт`, `exclude[${i}]: a "reason" is needed; it goes into the report`));
      checkConds(r.all, `exclude[${i}].all`, bad);
    });
  }
  if (raw.when !== undefined) {
    if (!isObj(raw.when)) bad.push(tr('«when» — объект {end: [условия]}', '"when" is an object {end: [conditions]}'));
    else {
      for (const k of Object.keys(raw.when)) if (k !== 'end') bad.push(tr(`when: неизвестный ключ «${k}» (есть: end)`, `when: unknown key "${k}" (known: end)`));
      if (raw.when.end !== undefined) checkConds(raw.when.end, 'when.end', bad);
    }
  }
  if (raw.planned !== undefined && (!Array.isArray(raw.planned) || !raw.planned.every((x) => x === 'arrival' || x === 'start' || x === 'end'))) bad.push(tr('«planned» — список из arrival / start / end', '"planned" is a list of arrival / start / end'));
  if (raw.dropPartialCases !== undefined && typeof raw.dropPartialCases !== 'boolean') bad.push('«dropPartialCases» — true | false');
  if (raw.notes !== undefined && !isObj(raw.notes)) bad.push(tr('«notes» — объект {assumptions?, questions?}', '"notes" is an object {assumptions?, questions?}'));
  if (raw.spans !== undefined && typeof raw.spans !== 'boolean') bad.push('«spans» — true | false');
  if (raw.spans === true && raw.steps === undefined) bad.push(tr('«spans» (режим отметок) — только со «steps» (строка = заявка): начало шага берётся из отметки предыдущего шага той же заявки', '"spans" (milestone mode) only with "steps" (row = item): a step starts at the mark of the previous step of the same item'));
  if (bad.length > 0) throw new ImportRefusal(bad);
  return raw as unknown as ImportMapping;
}

/** All source fields the mapping refers to (for the "field exists" check). */
export function mappingFields(m: ImportMapping): string[] {
  const out = new Set<string>([m.case]);
  for (const f of [m.cls, m.step, m.arrival, m.start, m.end, m.by, m.outcome]) if (f !== undefined) out.add(f);
  for (const s of m.steps ?? []) for (const f of [s.arrival, s.start, s.end, s.by]) if (f !== undefined) out.add(f);
  for (const k of Object.keys(m.domain ?? {})) out.add(k);
  for (const r of m.exclude ?? []) for (const c of r.all) out.add(c.field);
  for (const c of m.when?.end ?? []) out.add(c.field);
  return [...out];
}

/* ── time ──────────────────────────────────────────────────────────────────────── */

const TOKENS: Array<[string, string]> = [['YYYY', '(\\d{4})'], ['MM', '(\\d{1,2})'], ['DD', '(\\d{1,2})'], ['HH', '(\\d{1,2})'], ['H', '(\\d{1,2})'], ['mm', '(\\d{2})'], ['ss', '(\\d{2})']];
interface Compiled { rx: RegExp; order: string[]; glued: boolean }
const compiledCache = new Map<string, Compiled>();

function compile(pattern: string): Compiled {
  const hit = compiledCache.get(pattern);
  if (hit !== undefined) return hit;
  let rx = '^';
  const order: string[] = [];
  // date parts written back to back ("YYYYMMDDHHmm") have a fixed width (two digits), otherwise one string can be
  // split in several ways and parsing silently takes the first; "H" (1–2 digits) adjacent to another part makes the pattern invalid
  const parts: Array<{ tok?: string; lit?: string }> = [];
  for (let i = 0; i < pattern.length;) {
    const t = TOKENS.find(([k]) => pattern.startsWith(k, i));
    if (t !== undefined) { parts.push({ tok: t[0] }); i += t[0].length; continue; }
    parts.push({ lit: pattern[i]! });
    i++;
  }
  let glued = false;
  parts.forEach((x, k) => {
    if (x.lit !== undefined) { rx += x.lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return; }
    const adj = parts[k - 1]?.tok !== undefined || parts[k + 1]?.tok !== undefined;
    if (adj && x.tok === 'H') glued = true;
    rx += adj && (x.tok === 'MM' || x.tok === 'DD' || x.tok === 'HH') ? '(\\d{2})' : TOKENS.find(([k2]) => k2 === x.tok)![1];
    order.push(x.tok === 'HH' ? 'H' : x.tok!);
  });
  const c = { rx: new RegExp(rx + '$'), order, glued };
  compiledCache.set(pattern, c);
  return c;
}

/** Is the time pattern valid? (year, month, day, hour and minute are required — a date without hours is not guessed as midnight) */
export function formatError(f: string): string | null {
  if (f === 'iso' || f === 'number') return null;
  const { order, glued } = compile(f);
  if (glued) return tr('«H» (час из 1–2 цифр) вплотную к другой части даты — разбиение неоднозначно; возьмите «HH» или разделитель', '"H" (a 1–2 digit hour) right next to another part of the date: the split is ambiguous; use "HH" or a separator');
  for (const need of ['YYYY', 'MM', 'DD', 'H', 'mm']) if (!order.includes(need)) return tr(`нет «${need === 'H' ? 'H/HH' : need}» — нужны год, месяц, день, час и минута`, `no "${need === 'H' ? 'H/HH' : need}": year, month, day, hour and minute are needed`);
  if (new Set(order).size !== order.length) return tr('часть даты повторена', 'a part of the date is repeated');
  return null;
}

const FIXED_TZ = /^(?:UTC|Z|GMT)$|^([+-])(\d{1,2})(?::?(\d{2}))?$/i;

export function tzError(tz: string): string | null {
  const m = FIXED_TZ.exec(tz.trim());
  if (m !== null) return m[2] !== undefined && (Number(m[2]) > 14 || Number(m[3] ?? 0) >= 60) ? tr(`сдвиг «${tz}» вне −14…+14 ч`, `offset "${tz}" outside −14…+14 h`) : null;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return null; } catch { return tr(`пояс «${tz}» не известен (UTC, +04:00 или имя IANA вроде Europe/Moscow)`, `time zone "${tz}" is unknown (UTC, +04:00 or an IANA name like Europe/Moscow)`); }
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
/** offset of an IANA zone at the moment utcMs, in minutes */
function ianaOffsetMin(tz: string, utcMs: number): number {
  let f = dtfCache.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    dtfCache.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(utcMs))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  const local = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return Math.round((local - Math.floor(utcMs / 1000) * 1000) / 60000);
}

export type LocalToUtc = { ms: number } | { gap: true } | { overlap: [number, number] };

/** Local time (as UTC fields) in a zone → an instant. DST change: a non-existent time is a gap, a repeated one is an overlap. */
export function localToUtc(localMs: number, tz: string): LocalToUtc {
  const m = FIXED_TZ.exec(tz.trim());
  if (m !== null) {
    const off = m[1] === undefined ? 0 : (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
    return { ms: localMs - off * 60000 };
  }
  const cands = new Set<number>();
  for (const probe of [localMs - 86400000, localMs, localMs + 86400000]) {
    const off = ianaOffsetMin(tz, probe);
    const u = localMs - off * 60000;
    if (ianaOffsetMin(tz, u) === off) cands.add(u);
  }
  const v = [...cands].sort((a, b) => a - b);
  if (v.length === 0) return { gap: true };
  if (v.length > 1) return { overlap: [v[0]!, v[v.length - 1]!] };
  return { ms: v[0]! };
}

const ISO_RX = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
const UNIT_MS = { ms: 1, sec: 1000, min: 60000, hour: 3600000 } as const;

/** Parsing by one format: an instant (ms), a local time without a zone (naive), or "not this format". */
export type TimeRead = { abs: number } | { naive: number } | null;

const daysIn = (y: number, mo: number): number => new Date(Date.UTC(y, mo, 0)).getUTCDate();
function fields(y: number, mo: number, d: number, h: number, mi: number, s: number, frac: number): number | null {
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || h > 23 || mi > 59 || s > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s) + frac;
}

export function readTimeAs(raw: string, format: string, unit: TimeSpec['unit']): TimeRead {
  const s = raw.trim();
  if (format === 'number') {
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null;
    const ms = Number(s) * UNIT_MS[unit ?? 'sec'];
    // outside the Date range (microseconds read as seconds) — not a time, rather than a crash in toISOString
    return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? { abs: ms } : null;
  }
  if (format === 'iso') {
    const m = ISO_RX.exec(s);
    if (m === null) return null;
    const frac = m[7] === undefined ? 0 : Number(`0.${m[7]}`) * 1000;
    const local = fields(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0), frac);
    if (local === null) return null;
    if (m[8] === undefined) return { naive: local };
    const z = localToUtc(local, m[8].toUpperCase() === 'Z' ? 'UTC' : m[8]);
    return 'ms' in z ? { abs: z.ms } : null;
  }
  const c = compile(format);
  const m = c.rx.exec(s);
  if (m === null) return null;
  const v: Record<string, number> = {};
  c.order.forEach((k, i) => { v[k] = Number(m[i + 1]); });
  const local = fields(v.YYYY!, v.MM!, v.DD!, v.H!, v.mm!, v.ss ?? 0, 0);
  return local === null ? null : { naive: local };
}

/* ── source ────────────────────────────────────────────────────────────────────── */

export interface SourceRow { line: number; data: Record<string, unknown> }
export interface SourceTable {
  rows: SourceRow[];
  /** CSV header (JSON has none) — mapping fields are checked against it */
  columns?: string[];
  /** rows the format could not read (unclosed quote, column shift, not an object) */
  broken: Array<{ line: number; reason: string }>;
  /** "строка" (row, CSV) or "запись" (record, JSON) — for the report text */
  unit: string;
  /** column names that occur more than once in the header */
  dupeColumns?: string[];
}

/** CSV → rows keyed by the header. Broken ones (quote, column shift) go to `broken` with the file line number. */
export function csvTable(text: string, delimiter?: string): SourceTable {
  if (text.length > MAX_INPUT_BYTES) throw new ImportRefusal([tr(`файл больше ${MAX_INPUT_BYTES / 1024 / 1024} МБ — возьмите выгрузку за представительный период`, `file larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB: take an export for a representative period`)]);
  const { rows, broken, lines } = parseCsvReport(text, delimiter);
  if (rows.length < 2) throw new ImportRefusal([tr('в файле нет строк данных — только заголовок или пусто', 'the file has no data rows: only a header, or empty')]);
  if (broken.includes(0)) throw new ImportRefusal([tr('заголовок не разобрался: незакрытая кавычка', 'the header could not be parsed: an unclosed quote')]);
  const header = rows[0]!.map((h) => h.trim());
  const dupe = header.filter((h, i) => h !== '' && header.indexOf(h) !== i);
  const bad = new Set(broken);
  const out: SourceRow[] = [];
  const br: SourceTable['broken'] = [];
  for (let k = 1; k < rows.length; k++) {
    const r = rows[k]!;
    const line = lines[k] ?? k + 1;
    if (r.every((c) => c.trim() === '')) continue;
    if (bad.has(k)) { br.push({ line, reason: tr('незакрытая кавычка — строка не разобрана', 'an unclosed quote: the row is not parsed') }); continue; }
    let w = r.length; while (w > 0 && r[w - 1]!.trim() === '') w--;
    if (w > header.length) { br.push({ line, reason: tr(`${w} ячеек при ${header.length} колонках — колонки сдвинулись (разделитель внутри поля?)`, `${w} cells for ${header.length} columns: the columns shifted (a separator inside a field?)`) }); continue; }
    const data: Record<string, unknown> = {};
    header.forEach((h, i) => { if (h !== '' && !(h in data)) data[h] = r[i] ?? ''; });
    out.push({ line, data });
  }
  return { rows: out, columns: header, broken: br, unit: 'строка', ...(dupe.length > 0 ? { dupeColumns: [...new Set(dupe)] } : {}) };
}

/* ── import ────────────────────────────────────────────────────────────────────── */

export type RejectCode =
  | 'format' | 'no-case' | 'no-step' | 'no-arrival' | 'bad-time' | 'ambiguous-time' | 'dst-gap' | 'dst-overlap'
  | 'start-before-arrival' | 'end-before-start' | 'end-before-arrival' | 'out-of-domain' | 'not-scalar' | 'no-steps'
  | 'conflict-duplicate' | 'partial-case';

/** Data errors (not deliberate exclusions): they cause the whole job to be dropped. */
const LOSS: ReadonlySet<RejectCode> = new Set<RejectCode>(['bad-time', 'ambiguous-time', 'dst-gap', 'dst-overlap', 'start-before-arrival', 'end-before-start', 'end-before-arrival', 'out-of-domain', 'not-scalar', 'no-step', 'no-arrival', 'conflict-duplicate']);

export interface ImportReport {
  adapter: string;
  rows: { total: number; used: number; rejected: number; excluded: number };
  events: { built: number; duplicates: number; written: number };
  cases: number;
  /** rejected by reason: code, count, examples (row number and text) */
  rejected: Array<{ code: RejectCode; n: number; examples: Array<{ line: number; text: string }> }>;
  /** deliberately excluded by `exclude` rules: the mapping's reason and the count */
  excluded: Array<{ reason: string; n: number }>;
  /** missing values in the written events (not an error): field → how many are empty */
  missing: { start: number; end: number; by: number; cls: number; endNotFact: number };
  /** time zone: which one was applied to zone-less times, how many times carried their own zone, how many were converted */
  tz: { applied: string | null; ownOffset: number; converted: number };
  period?: { from: string; to: string };
  /** source fields not used by the mapping (CSV) */
  unusedColumns: string[];
  /** milestone mode (`spans`): steps measured between marks, zero-length steps skipped (not visited) per step, zero-length first steps kept */
  spans?: { steps: string[]; skipped: Record<string, number>; entryZero: number };
  /** jobs per local day and per weekday — counted from the data only (see `dailyCounts`) */
  daily?: DailyCounts;
  assumptions: string[];
  questions: string[];
  warnings: string[];
}

/**
 * Jobs per day: a job is counted once, on the local day of its EARLIEST arrival; "local" = the zone applied to the
 * export (`tz.applied`; none — UTC). Every day from the first to the last job day is listed, a day without jobs as 0
 * (a closed day is a fact of the data, not a gap). Per weekday: how many such days, total, min, max, mean per day.
 */
export interface DailyCounts {
  tz: string;
  basis: string;
  days: Array<{ date: string; weekday: string; n: number }>;
  weekdays: Array<{ weekday: string; days: number; total: number; min: number; max: number; mean: number }>;
}

const WEEKDAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'] as const;

/** offset of a zone (fixed or IANA) at the instant utcMs, minutes; an unknown zone — 0 */
function zoneOffsetMin(tz: string, utcMs: number): number {
  const m = FIXED_TZ.exec(tz.trim());
  if (m !== null) return m[1] === undefined ? 0 : (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
  try { return ianaOffsetMin(tz, utcMs); } catch { return 0; }
}

export function dailyCounts(events: readonly Pick<JEvent, 'case' | 'arrival'>[], tz: string | null): DailyCounts | undefined {
  const first = new Map<string, number>();
  for (const e of events) { const t = first.get(e.case); if (t === undefined || e.arrival < t) first.set(e.case, e.arrival); }
  if (first.size === 0) return undefined;
  const zone = tz ?? 'UTC';
  const DAY = 86400000;
  const per = new Map<number, number>(); // local day number (days since the epoch) -> jobs
  for (const sec of first.values()) {
    const ms = sec * 1000;
    const d = Math.floor((ms + zoneOffsetMin(zone, ms) * 60000) / DAY);
    per.set(d, (per.get(d) ?? 0) + 1);
  }
  let lo = Infinity; let hi = -Infinity;
  for (const d of per.keys()) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
  const days: DailyCounts['days'] = [];
  for (let d = lo; d <= hi; d++) {
    const dt = new Date(d * DAY);
    days.push({ date: dt.toISOString().slice(0, 10), weekday: WEEKDAYS[(dt.getUTCDay() + 6) % 7]!, n: per.get(d) ?? 0 });
  }
  const weekdays: DailyCounts['weekdays'] = [];
  for (const w of WEEKDAYS) {
    const xs = days.filter((x) => x.weekday === w).map((x) => x.n);
    if (xs.length === 0) continue;
    const total = xs.reduce((a, b) => a + b, 0);
    weekdays.push({ weekday: w, days: xs.length, total, min: Math.min(...xs), max: Math.max(...xs), mean: Math.round(total / xs.length * 10) / 10 });
  }
  return { tz: zone, basis: tr('заявка — один раз, в местный день самого раннего поступления; дни без заявок внутри периода — 0', 'each item once, on the local day of its earliest arrival; days without items inside the period are 0'), days, weekdays };
}

export interface ImportOk { events: JEvent[]; csv: string; report: ImportReport }

/** share of rejected rows above which a loud warning is issued */
export const REJECT_WARN_SHARE = 0.2;

function scalar(v: unknown): string | null {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

/** field value: first the key as a whole (a CSV column name may contain a dot), then the dot-separated path */
function getField(data: Record<string, unknown>, path: string): unknown {
  if (path in data) return data[path];
  let cur: unknown = data;
  for (const p of path.split('.')) { if (!isObj(cur)) return undefined; cur = cur[p]; }
  return cur;
}
const has = (data: Record<string, unknown>, path: string): boolean => getField(data, path) !== undefined;

class RowReject { constructor(readonly code: RejectCode, readonly text: string) {} }

/**
 * Source + mapping → events of the common journal and a quality report. A refusal of the whole import is `ImportRefusal`.
 * `o.tz` (the command-line flag) overrides `time.tz` of the mapping.
 */
export function importEvents(src: SourceTable, mapping: ImportMapping, o: { adapter: string; tz?: string; spans?: boolean }): ImportOk {
  const m = validateMapping(o.spans === true ? { ...mapping, spans: true } : mapping);
  const spans = m.spans === true;
  const tz = o.tz ?? m.time.tz;
  if (o.tz !== undefined && tzError(o.tz) !== null) throw new ImportRefusal([`--tz: ${tzError(o.tz)}`]);
  const fatal: string[] = [];
  const need = mappingFields(m);
  const dupeColumns = src.dupeColumns ?? [];
  if (src.columns !== undefined) {
    const missing = need.filter((f) => !src.columns!.includes(f));
    if (missing.length > 0) fatal.push(tr(`в заголовке нет полей маппинга: ${missing.map((f) => `«${f}»`).join(', ')}; есть: ${src.columns.filter((c) => c !== '').join(', ')}`, `the header lacks mapping fields: ${missing.map((f) => `"${f}"`).join(', ')}; present: ${src.columns.filter((c) => c !== '').join(', ')}`));
    const amb = need.filter((f) => dupeColumns.includes(f));
    if (amb.length > 0) fatal.push(tr(`колонка ${amb.map((f) => `«${f}»`).join(', ')} в заголовке не одна — какая из них нужная, не угадывается`, `column ${amb.map((f) => `"${f}"`).join(', ')} appears more than once in the header: which one is meant is not guessed`));
  } else if (src.rows.length > 0) {
    const missing = need.filter((f) => !src.rows.some((r) => has(r.data, f)));
    if (missing.length > 0) fatal.push(tr(`поля маппинга нет ни в одной ${src.unit === 'запись' ? 'записи' : 'строке'}: ${missing.map((f) => `«${f}»`).join(', ')} — опечатка в маппинге или другой формат выгрузки`, `mapping fields found in no ${src.unit === 'запись' ? 'record' : 'row'}: ${missing.map((f) => `"${f}"`).join(', ')}; a typo in the mapping or a different export format`));
  }
  if (src.rows.length === 0 && src.broken.length === 0) fatal.push(tr('в источнике нет ни одной строки данных', 'the source has no data rows'));
  if (fatal.length > 0) throw new ImportRefusal(fatal);

  const formats = Array.isArray(m.time.format) ? m.time.format : [m.time.format];
  const planned = new Set(m.planned ?? []);
  /** per-row counters (they reach the report only for accepted rows) */
  let rowStat = { own: 0, conv: 0, notFact: 0 };
  let naiveNoTz = 0;
  let naiveExample = '';
  const missing = { start: 0, end: 0, by: 0, cls: 0, endNotFact: 0 };

  const val = (data: Record<string, unknown>, f: string): string => {
    const s = scalar(getField(data, f));
    if (s === null) throw new RowReject('not-scalar', tr(`поле «${f}» — не значение (объект или список)`, `field "${f}" is not a value (an object or a list)`));
    return s;
  };
  const condOk = (data: Record<string, unknown>, c: Cond): boolean => c.in.includes(val(data, c.field));

  /** field time → epoch seconds; empty → undefined; error → RowReject */
  const time = (raw: string, what: string): number | undefined => {
    if (raw === '') return undefined;
    const reads = formats.map((f) => ({ f, r: readTimeAs(raw, f, m.time.unit) })).filter((x) => x.r !== null);
    if (reads.length === 0) throw new RowReject('bad-time', tr(`${what} «${raw}» не читается форматом ${formats.map((f) => `«${f}»`).join(' / ')}`, `${what} "${raw}" is not readable with the format ${formats.map((f) => `"${f}"`).join(' / ')}`));
    const resolved = reads.map(({ f, r }) => {
      if ('abs' in r!) return { f, ms: r.abs, own: f === 'iso' };
      if (tz === undefined) return { f, ms: NaN, naive: true as const };
      const z = localToUtc(r!.naive, tz);
      if ('gap' in z) throw new RowReject('dst-gap', tr(`${what} «${raw}»: такого местного времени нет в поясе ${tz} (перевод часов вперёд)`, `${what} "${raw}": no such local time in zone ${tz} (clocks moved forward)`));
      if ('overlap' in z) throw new RowReject('dst-overlap', tr(`${what} «${raw}»: в поясе ${tz} это время было дважды (перевод часов назад) — какое из двух, не угадывается`, `${what} "${raw}": in zone ${tz} this time happened twice (clocks moved back); which one is not guessed`));
      return { f, ms: z.ms, own: false };
    });
    const distinct = new Set(resolved.map((x) => (Number.isNaN(x.ms) ? 'naive' : x.ms)));
    if (distinct.size > 1) throw new RowReject('ambiguous-time', tr(`${what} «${raw}» читается форматами ${resolved.map((x) => `«${x.f}»`).join(' и ')} по-разному — не угадывается`, `${what} "${raw}" reads differently with the formats ${resolved.map((x) => `"${x.f}"`).join(' and ')}: not guessed`));
    const x = resolved[0]!;
    if ('naive' in x) { naiveNoTz++; if (naiveExample === '') naiveExample = raw; return 0; }
    if (x.own) rowStat.own++; else if (x.f !== 'number') rowStat.conv++;
    return x.ms / 1000;
  };

  interface Built { line: number; caseId: string | null; events: JEvent[]; reject?: { code: RejectCode; text: string }; excluded?: string; stat?: { own: number; conv: number; notFact: number }; skipped?: string[]; entryZero?: boolean }
  const built: Built[] = [];
  for (const b of src.broken) built.push({ line: b.line, caseId: null, events: [], reject: { code: 'format', text: b.reason } });

  const specs: Array<{ name?: string } & Omit<StepSpec, 'name'>> = m.steps !== undefined
    ? m.steps
    : [{ arrival: m.arrival!, ...(m.start !== undefined ? { start: m.start } : {}), ...(m.end !== undefined ? { end: m.end } : {}), ...(m.by !== undefined ? { by: m.by } : {}) }];

  for (const row of src.rows) {
    const d = row.data;
    rowStat = { own: 0, conv: 0, notFact: 0 };
    let caseId: string | null = null;
    try {
      caseId = val(d, m.case);
      if (caseId === '') { caseId = null; throw new RowReject('no-case', tr(`нет номера заявки (поле «${m.case}»)`, `no item number (field "${m.case}")`)); }
      // deliberate exclusion comes first (a cancellation with an undeclared flag is excluded, not an error)
      const ex = (m.exclude ?? []).find((r) => r.all.every((c) => condOk(d, c)));
      if (ex !== undefined) { built.push({ line: row.line, caseId, events: [], excluded: ex.reason }); continue; }
      for (const [f, allowed] of Object.entries(m.domain ?? {})) {
        const v = val(d, f);
        if (!allowed.includes(v)) throw new RowReject('out-of-domain', tr(`поле «${f}» = «${v}» — не из описанных значений (${allowed.join(', ')}); неизвестное значение не угадывается`, `field "${f}" = "${v}" is not one of the described values (${allowed.join(', ')}); an unknown value is not guessed`));
      }
      let outcome: string | undefined;
      if (m.outcome !== undefined) {
        const v = val(d, m.outcome);
        const w = m.outcomeMap![v];
        if (w === undefined) throw new RowReject('out-of-domain', tr(`исход «${v}» (поле «${m.outcome}») не описан в outcomeMap — сделано или нет, не угадывается`, `outcome "${v}" (field "${m.outcome}") is not in outcomeMap: done or not is not guessed`));
        outcome = w === 'done' ? 'выполнено' : `не выполнено${v === '' ? '' : ` (${v})`}`;
      }
      const cls = m.cls !== undefined ? val(d, m.cls) : '';
      const endFact = (m.when?.end ?? []).every((c) => condOk(d, c));
      const evs: JEvent[] = [];
      const skipped: string[] = [];
      let entryZero = false;
      for (const s of specs) {
        const step = s.name ?? val(d, m.step!);
        if (step === '') throw new RowReject('no-step', tr(`нет имени шага (поле «${m.step}»)`, `no step name (field "${m.step}")`));
        const rawA = val(d, s.arrival);
        const rawS = s.start !== undefined ? val(d, s.start) : '';
        const rawE = s.end !== undefined ? val(d, s.end) : '';
        if (rawA === '') {
          // row = job: a step without any time means the job did not pass it (not an error)
          if (m.steps !== undefined && rawS === '' && rawE === '') continue;
          throw new RowReject('no-arrival', tr(`шаг «${step}»: нет времени поступления (поле «${s.arrival}»)`, `step "${step}": no arrival time (field "${s.arrival}")`));
        }
        const arrival = time(rawA, tr(`«${step}»: поступление`, `"${step}": arrival`))!;
        let start = time(rawS, tr(`«${step}»: взято`, `"${step}": taken`));
        let end = time(rawE, tr(`«${step}»: завершено`, `"${step}": finished`));
        if (end !== undefined && !endFact) { end = undefined; rowStat.notFact++; }
        if (naiveNoTz === 0) {
          if (start !== undefined && start < arrival) throw new RowReject('start-before-arrival', tr(`шаг «${step}»: взято (${rawS}) раньше поступления (${rawA}) — время назад`, `step "${step}": taken (${rawS}) before arrival (${rawA}): time goes backwards`));
          if (start !== undefined && end !== undefined && end < start) throw new RowReject('end-before-start', tr(`шаг «${step}»: завершено (${rawE}) раньше взятия (${rawS}) — время назад`, `step "${step}": finished (${rawE}) before taken (${rawS}): time goes backwards`));
          if (start === undefined && end !== undefined && end < arrival) throw new RowReject('end-before-arrival', tr(`шаг «${step}»: завершено (${rawE}) раньше поступления (${rawA}) — время назад`, `step "${step}": finished (${rawE}) before arrival (${rawA}): time goes backwards`));
        }
        // milestone mode: the step starts at its arrival (the previous mark); a zero-length step is not visited
        let span = false;
        if (spans && s.start === undefined && end !== undefined && naiveNoTz === 0) {
          if (end === arrival && evs.length > 0) { skipped.push(step); continue; }
          if (end === arrival) entryZero = true;
          start = arrival; span = true;
        }
        const by = s.by !== undefined ? val(d, s.by) : '';
        const restored = (['arrival', 'start', 'end'] as const).filter((f) => (f === 'start' && span) || (planned.has(f) && (f === 'arrival' || (f === 'start' ? start : end) !== undefined)));
        evs.push({
          case: caseId, ...(cls !== '' ? { cls } : {}), step, ...(by !== '' ? { by } : {}), arrival,
          ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}),
          ...(outcome !== undefined ? { outcome } : {}), ...(restored.length > 0 ? { restored } : {}),
        });
      }
      if (evs.length === 0) throw new RowReject('no-steps', tr('у заявки ни один шаг не заполнен — нечего записать', 'the item has no step filled in: nothing to write'));
      built.push({ line: row.line, caseId, events: evs, stat: rowStat, ...(skipped.length > 0 ? { skipped } : {}), ...(entryZero ? { entryZero } : {}) });
    } catch (e) {
      if (!(e instanceof RowReject)) throw e;
      built.push({ line: row.line, caseId, events: [], reject: { code: e.code, text: e.text } });
    }
  }
  if (naiveNoTz > 0) {
    throw new ImportRefusal([tr(`${naiveNoTz} времён без часового пояса (например «${naiveExample}»), а пояс не задан — укажите time.tz в маппинге или --tz (UTC, +04:00, Europe/Moscow): сдвиг на часы испортил бы ритм по часам суток`, `${naiveNoTz} times without a time zone (e.g. "${naiveExample}") and no zone is set: give time.tz in the mapping or --tz (UTC, +04:00, Europe/Moscow); an hours shift would spoil the rhythm by hour of day`)]);
  }

  // duplicates are detected per row. Key: for row = event — (job, step, arrival): a repeated visit to a step is legitimate;
  // for row = job — (job, step): a job has one such step, so another arrival at the same step is a contradiction.
  // A row whose events all already exist with the same content is a full duplicate (one is kept); otherwise any key
  // match is a contradiction: both rows are dropped, together with the full duplicates of the row it contradicts.
  const wide = m.steps !== undefined;
  const key = (e: JEvent): string => (wide ? `${e.case}\u001f${e.step}` : `${e.case}\u001f${e.step}\u001f${e.arrival}`);
  const seen = new Map<string, { sig: string; b: Built }>();
  const dupsOf = new Map<Built, Built[]>();
  const conflict = new Set<Built>();
  for (const b of built) {
    if (b.reject !== undefined || b.excluded !== undefined) continue;
    const hits = b.events.map((e) => ({ e, prev: seen.get(key(e)), sig: JSON.stringify(e) }));
    const matched = hits.filter((h) => h.prev !== undefined);
    if (matched.length === 0) { for (const h of hits) seen.set(key(h.e), { sig: h.sig, b }); continue; }
    const owners = new Set(matched.map((h) => h.prev!.b));
    if (matched.length === hits.length && owners.size === 1 && matched.every((h) => h.prev!.sig === h.sig) && [...owners][0]!.events.length === b.events.length) {
      const o = [...owners][0]!;
      dupsOf.set(o, [...(dupsOf.get(o) ?? []), b]);
      b.excluded = 'полный дубль другой строки';
      continue;
    }
    conflict.add(b);
    for (const o of owners) conflict.add(o);
  }
  for (const b of [...conflict]) for (const d2 of dupsOf.get(b) ?? []) { d2.excluded = undefined; conflict.add(d2); }
  for (const b of conflict) b.reject = { code: 'conflict-duplicate', text: tr(`заявка «${b.caseId}»: ${wide ? 'тот же шаг' : 'тот же шаг с тем же поступлением'} в нескольких строках с разным содержимым — какая верная, не угадывается`, `item "${b.caseId}": ${wide ? 'the same step' : 'the same step with the same arrival'} in several rows with different content; which one is right is not guessed`) };
  let duplicates = 0;
  for (const b of built) if (b.excluded === 'полный дубль другой строки') duplicates += b.events.length;

  // a job with a step dropped because of an error is dropped entirely (otherwise a false transition in the draft)
  if (m.dropPartialCases !== false) {
    const broken = new Set(built.filter((b) => b.reject !== undefined && LOSS.has(b.reject.code) && b.caseId !== null).map((b) => b.caseId!));
    for (const b of built) {
      if (b.reject !== undefined || b.excluded !== undefined || b.caseId === null || !broken.has(b.caseId)) continue;
      b.reject = { code: 'partial-case', text: tr(`заявка «${b.caseId}»: другой её шаг отброшен — без него переходы заявки врут, отброшена целиком`, `item "${b.caseId}": another of its steps was rejected; without it the item's transitions would lie, so it is rejected whole`) };
    }
  }

  const events = built.filter((b) => b.reject === undefined && b.excluded === undefined).flatMap((b) => b.events)
    .sort((a, b) => a.arrival - b.arrival || (a.case < b.case ? -1 : a.case > b.case ? 1 : 0) || (a.step < b.step ? -1 : a.step > b.step ? 1 : 0));
  for (const e of events) {
    if (e.start === undefined) missing.start++;
    if (e.end === undefined) missing.end++;
    if (e.by === undefined) missing.by++;
    if (e.cls === undefined) missing.cls++;
  }
  const tzStat = { ownOffset: 0, converted: 0 };
  const skippedBy: Record<string, number> = {};
  let entryZeroN = 0;
  for (const b of built) {
    if (b.reject !== undefined || b.excluded !== undefined || b.stat === undefined) continue;
    tzStat.ownOffset += b.stat.own; tzStat.converted += b.stat.conv; missing.endNotFact += b.stat.notFact;
    for (const st of b.skipped ?? []) skippedBy[st] = (skippedBy[st] ?? 0) + 1;
    if (b.entryZero === true) entryZeroN++;
  }
  // without a "taken" column: visits whose mark equals the previous one (arrival = end) — a skipped stage or a step
  // shorter than the marks' resolution; counted so the warning can name them
  const zeroMarks = new Map<string, number>();
  if (!spans) for (const e of events) if (e.start === undefined && e.end !== undefined && e.end === e.arrival) zeroMarks.set(e.step, (zeroMarks.get(e.step) ?? 0) + 1);

  const rejected = new Map<RejectCode, ImportReport['rejected'][number]>();
  const excluded = new Map<string, number>();
  for (const b of [...built].sort((x, y) => x.line - y.line)) {
    if (b.reject !== undefined) {
      const r = rejected.get(b.reject.code) ?? { code: b.reject.code, n: 0, examples: [] };
      r.n++;
      if (r.examples.length < 5) r.examples.push({ line: b.line, text: b.reject.text });
      rejected.set(b.reject.code, r);
    } else if (b.excluded !== undefined) excluded.set(b.excluded, (excluded.get(b.excluded) ?? 0) + 1);
  }
  const nRej = built.filter((b) => b.reject !== undefined).length;
  const nExc = built.filter((b) => b.excluded !== undefined).length;
  const total = built.length;

  const assumptions = [...(m.notes?.assumptions ?? [])];
  const questions = [...(m.notes?.questions ?? [])];
  const warnings: string[] = [];
  if (planned.size > 0) assumptions.push(tr(`времена ${[...planned].map((f) => ({ arrival: '«поступление»', start: '«взято»', end: '«завершено»' })[f]).join(', ')} — плановые, не замер: в журнале помечены «восстановлено» (калибровка их не берёт; черновик discover строится по ним как есть)`, `times ${[...planned].map((f) => ({ arrival: '"arrival"', start: '"taken"', end: '"finished"' })[f]).join(', ')} are planned, not measured: marked "восстановлено" (restored) in the journal (calibration does not use them; the discover draft is built from them as they are)`));
  if (missing.endNotFact > 0) assumptions.push(tr(`«завершено» у ${missing.endNotFact} визитов не факт по условию маппинга (when.end) — визит не закончен к выгрузке (цензурирован справа)`, `"finished" of ${missing.endNotFact} visits is not a fact by the mapping condition (when.end): the visit was not over at export time (right-censored)`));
  const spanSteps = spans ? specs.filter((s) => s.start === undefined).map((s) => s.name!) : [];
  if (specs.every((s) => s.start === undefined) && !spans) {
    warnings.push(tr(`в маппинге нет «взято»: время работы и ожидания по журналу не измерить — discover поставит заглушку. Если в выгрузке только отметки этапов (получено, ответили, согласовали…), есть режим отметок: ${m.steps !== undefined ? '"spans": true в маппинге или --spans' : 'маппинг «steps» (строка = заявка) с "spans": true или --spans'} — время шага = от предыдущей отметки до своей (ожидание включено, не чистая работа)`, `the mapping has no "taken": work and waiting time cannot be measured from the journal; discover will put a placeholder. If the export has only stage marks (received, replied, approved…), there is a milestone mode: ${m.steps !== undefined ? '"spans": true in the mapping or --spans' : 'a "steps" mapping (row = item) with "spans": true or --spans'}; a step time is then from the previous mark to its own (waiting included, not pure work)`));
    if (zeroMarks.size > 0) warnings.push(tr(`у визитов отметка шага совпала с предыдущей (поступление = завершено): ${[...zeroMarks].map(([k, n]) => `«${k}» ${n}`).join(', ')} — шаг пропущен или короче точности отметок; в режиме отметок (--spans) такой шаг считается непройденным, кроме первого шага заявки`, `visits where a step mark equals the previous one (arrival = finished): ${[...zeroMarks].map(([k, n]) => `"${k}" ${n}`).join(', ')}; the step was skipped or is shorter than the mark precision; in milestone mode (--spans) such a step counts as not passed, except the first step of an item`));
  }
  if (spans) {
    assumptions.push(tr(`режим отметок (spans): время шагов ${spanSteps.map((x) => `«${x}»`).join(', ')} — время между отметками (от предыдущей отметки до своей), ожидание включено: это верхняя граница работы, не чистое время работы; «взято» не замер — в журнале помечено «восстановлено: взято», калибровка его не берёт`, `milestone mode (spans): the times of steps ${spanSteps.map((x) => `"${x}"`).join(', ')} are times between marks (from the previous mark to its own), waiting included: an upper bound on work, not pure work time; "taken" is not measured, it is marked "восстановлено: взято" (restored: taken) in the journal and calibration does not use it`));
    const sk = Object.entries(skippedBy);
    assumptions.push(tr(`правило нулевой длины: шаг, чья отметка совпала с предыдущей, считается непройденным (событие не пишется)${sk.length > 0 ? ` — ${sk.map(([k, n]) => `«${k}» ${n}`).join(', ')}` : ' — таких нет'}; на первом шаге заявки нулевая длина оставлена визитом короче точности отметок: ${entryZeroN}`, `zero-length rule: a step whose mark equals the previous one counts as not passed (no event is written)${sk.length > 0 ? `: ${sk.map(([k, n]) => `"${k}" ${n}`).join(', ')}` : ': none'}; on the first step of an item a zero length is kept as a visit shorter than the mark precision: ${entryZeroN}`));
    m.steps!.forEach((st, i) => {
      const prev = m.steps![i - 1];
      if (i > 0 && st.start === undefined && prev !== undefined && prev.end !== undefined && st.arrival !== prev.end) warnings.push(tr(`режим отметок: у шага «${st.name}» поступление «${st.arrival}» — не отметка предыдущего шага «${prev.name}» («${prev.end}»); время шага считается от «${st.arrival}»`, `milestone mode: step "${st.name}" has arrival "${st.arrival}", not the mark of the previous step "${prev.name}" ("${prev.end}"); the step time counts from "${st.arrival}"`));
    });
  }
  if (total > 0 && nRej / total > REJECT_WARN_SHARE) warnings.push(tr(`отброшено ${nRej} из ${total} ${src.unit === 'запись' ? 'записей' : 'строк'} (${Math.round(nRej / total * 100)} %) — больше ${REJECT_WARN_SHARE * 100} %: проверьте маппинг и формат времени, прежде чем верить модели`, `rejected ${nRej} of ${total} ${src.unit === 'запись' ? 'records' : 'rows'} (${Math.round(nRej / total * 100)} %), more than ${REJECT_WARN_SHARE * 100} %: check the mapping and the time format before trusting the model`));
  if (duplicates > 0) warnings.push(tr(`полных дублей событий: ${duplicates} — оставлено по одному (повтор страниц выгрузки?)`, `full duplicate events: ${duplicates}; one of each kept (repeated export pages?)`));
  // a row the format could not read cannot be tied to a job — the "whole job" rule does not see it
  const unread = built.filter((b) => b.reject?.code === 'format').map((b) => b.line).sort((x, y) => x - y);
  if (unread.length > 0 && m.dropPartialCases !== false) warnings.push(tr(`${unread.length} ${src.unit === 'запись' ? 'записей' : 'строк'} не прочитаны форматом (${unread.slice(0, 5).join(', ')}${unread.length > 5 ? '…' : ''}) — чьи это заявки, не определить: если это шаги заявок, переходы этих заявок в журнале могут быть ложными; поправьте строки в выгрузке и повторите`, `${unread.length} ${src.unit === 'запись' ? 'records' : 'rows'} not readable by the format (${unread.slice(0, 5).join(', ')}${unread.length > 5 ? '…' : ''}): whose items they are cannot be told; if they are item steps, those items' transitions in the journal may be false; fix the rows in the export and repeat`));

  const report: ImportReport = {
    adapter: o.adapter,
    rows: { total, used: total - nRej - nExc, rejected: nRej, excluded: nExc },
    events: { built: events.length + duplicates, duplicates, written: events.length },
    cases: new Set(events.map((e) => e.case)).size,
    rejected: [...rejected.values()],
    excluded: [...excluded.entries()].map(([reason, n]) => ({ reason, n })),
    missing,
    tz: { applied: tz ?? null, ...tzStat },
    unusedColumns: src.columns === undefined ? [] : src.columns.filter((c) => c !== '' && !need.includes(c)),
    ...(spans ? { spans: { steps: spanSteps, skipped: skippedBy, entryZero: entryZeroN } } : {}),
    assumptions, questions, warnings,
  };
  const daily = dailyCounts(events, tz ?? null);
  if (daily !== undefined) report.daily = daily;
  if (events.length > 0) {
    let lo = Infinity; let hi = -Infinity;
    for (const e of events) { lo = Math.min(lo, e.arrival); hi = Math.max(hi, e.end ?? e.start ?? e.arrival); }
    report.period = { from: new Date(lo * 1000).toISOString(), to: new Date(hi * 1000).toISOString() };
  }
  if (events.length === 0) throw new ImportRefusal([tr(`ни одного события: из ${total} ${src.unit === 'запись' ? 'записей' : 'строк'} отброшено ${nRej}, исключено ${nExc} — журнал не записан (пустой журнал не смеет заменить данные)`, `no events: of ${total} ${src.unit === 'запись' ? 'records' : 'rows'} ${nRej} rejected, ${nExc} excluded; the journal is not written (an empty journal must not replace data)`), ...[...rejected.values()].map((r) => `${r.code} ×${r.n}: ${r.examples[0]!.text}`)]);

  const csv = eventsCsv(events);
  // self-check: the journal is read back by the same parser as discover/log, without losses
  const back = parseLog(csv);
  if (back.records.length !== events.length || back.unrecognized.length > 0) {
    throw new Error(`внутренняя ошибка: журнал не читается обратно (${back.records.length} из ${events.length}, не разобрано ${back.unrecognized.length})`);
  }
  return { events, csv, report };
}
