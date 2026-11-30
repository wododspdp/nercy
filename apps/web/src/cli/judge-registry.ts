/**
 * Judgment registry: forecasts made by a person or an agent ("the share of operations through the bot by 11.12 is
 * below 80 %, p = 0.85"), as opposed to the MODEL forecasts of `ops forecast record` (forecast-registry.ts).
 *
 * File format (shared with the method's Python registry scripts, so either side can verify the other's file):
 * JSONL, append-only. Every record carries `seq` (1, 2, …), `kind`, `registered_at` (the real clock at write time,
 * local ISO with offset), `prev_hash` (64 zeros for the first record) and `hash` =
 * sha256(Python `json.dumps(record without hash, ensure_ascii=False, sort_keys=True)`): separators `", "` and `": "`,
 * keys sorted by code point, non-ASCII as is, floats in Python `repr` form (`1e-05`, `1.0`, `1e+16`). The chain checks
 * any record kind (forecast, binary_event, opponent_taskmap, author_decisions, control_key, …); this module writes two:
 *
 *  - `judgment` — a binary event with a deadline, the author's probability, the judge (≠ author), the minimum number of
 *    observations, and optional opponents (task map / premortem / owner) with their own probability for the SAME event.
 *    No dead zone: the failure condition is the negation of the event (`failure: "negation"`).
 *  - `resolution` — the outcome yes / no / undecidable ("cannot say") with its basis, by a judge who is not the author.
 *    A new record; the judgment itself never changes.
 *
 * The JSON field names are part of the format and do not depend on the language; human text goes through `tr`.
 */
import { createHash } from 'node:crypto';
import { tr } from '@ops/core';

export const GENESIS_HASH = '0'.repeat(64);
export const JUDGMENT_KIND = 'judgment';
export const RESOLUTION_KIND = 'resolution';
/** fewer decided events than this per author / per opponent — the score is shown with a small-sample warning */
export const JUDGE_MIN_SCORED = 10;
export const OPPONENT_KINDS = ['taskmap', 'premortem', 'owner'] as const;
export type OpponentKind = typeof OPPONENT_KINDS[number];
export const OUTCOMES = ['yes', 'no', 'undecidable'] as const;
export type Outcome = typeof OUTCOMES[number];

export const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/* ── Python-compatible JSON ──────────────────────────────────────────────────────── */

/** a number as written in the file: Python re-serialises an int literal as int and anything with `.`/`e` as float */
export class PyNum { constructor(readonly raw: string, readonly isFloat: boolean) {} }
export type PyVal = null | boolean | string | PyNum | PyVal[] | Map<string, PyVal>;

/** Python `repr(float)`: shortest round-trip digits; fixed notation for 1e-4 ≤ |x| < 1e16, otherwise `d.ddde±XX` */
export function pyFloatRepr(x: number): string {
  if (Number.isNaN(x)) return 'NaN';
  if (!Number.isFinite(x)) return x > 0 ? 'Infinity' : '-Infinity';
  if (x === 0) return Object.is(x, -0) ? '-0.0' : '0.0';
  const sign = x < 0 ? '-' : '';
  const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(Math.abs(x).toExponential());
  if (m === null) throw new Error(`toExponential: ${x}`);
  const digits = m[1]! + (m[2] ?? '');
  const exp = Number(m[3]);
  if (exp >= -4 && exp < 16) {
    if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`;
    const intPart = digits.length > exp + 1 ? digits.slice(0, exp + 1) : digits + '0'.repeat(exp + 1 - digits.length);
    const frac = digits.length > exp + 1 ? digits.slice(exp + 1) : '0';
    return `${sign}${intPart}.${frac}`;
  }
  const mant = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
  return `${sign}${mant}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
}

/** Python `json.dumps(…, ensure_ascii=False)` string: escapes only `"`, `\` and control characters below U+0020 */
function pyStr(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c === 0x0a) out += '\\n';
    else if (c === 0x0d) out += '\\r';
    else if (c === 0x09) out += '\\t';
    else if (c === 0x08) out += '\\b';
    else if (c === 0x0c) out += '\\f';
    else if (c < 0x20) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += s[i];
  }
  return out + '"';
}

/** Python sorts str keys by code point (JS `<` compares UTF-16 units: differs for characters above U+FFFF) */
function cmpCodePoints(a: string, b: string): number {
  const A = Array.from(a); const B = Array.from(b);
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = A[i]!.codePointAt(0)! - B[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return A.length - B.length;
}

/**
 * Python `json.dumps(v, ensure_ascii=False, sort_keys=True)`. Accepts parsed values (`PyNum`, `Map`) and plain JS:
 * an integral JS number is written as int, any other as Python float `repr`; `undefined` fields are skipped.
 */
export function pyDumps(v: unknown): string {
  if (v === null) return 'null';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'string') return pyStr(v);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v).toString() : pyFloatRepr(v);
  if (v instanceof PyNum) {
    if (!v.isFloat) return BigInt(v.raw).toString();
    return pyFloatRepr(v.raw === 'NaN' ? NaN : v.raw === 'Infinity' ? Infinity : v.raw === '-Infinity' ? -Infinity : Number(v.raw));
  }
  if (Array.isArray(v)) return '[' + v.map(pyDumps).join(', ') + ']';
  const entries: Array<[string, unknown]> = v instanceof Map ? [...(v as Map<string, unknown>).entries()] : Object.entries(v as Record<string, unknown>);
  const kept = entries.filter(([, x]) => x !== undefined).sort(([a], [b]) => cmpCodePoints(a, b));
  return '{' + kept.map(([k, x]) => `${pyStr(k)}: ${pyDumps(x)}`).join(', ') + '}';
}

/** JSON parser that keeps int/float literals apart (as Python `json.loads` does); throws on malformed text */
export function pyParse(text: string): PyVal {
  let i = 0;
  const fail = (what: string): never => { throw new Error(`${what} @${i}`); };
  const ws = (): void => { while (i < text.length && ' \t\n\r'.includes(text[i]!)) i++; };
  const value = (): PyVal => {
    ws();
    const c = text[i];
    if (c === '{') {
      i++; const m = new Map<string, PyVal>(); ws();
      if (text[i] === '}') { i++; return m; }
      for (;;) {
        ws(); if (text[i] !== '"') fail('key');
        const k = str(); ws(); if (text[i] !== ':') fail(':'); i++;
        m.set(k, value()); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return m; }
        fail('object');
      }
    }
    if (c === '[') {
      i++; const a: PyVal[] = []; ws();
      if (text[i] === ']') { i++; return a; }
      for (;;) {
        a.push(value()); ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return a; }
        fail('array');
      }
    }
    if (c === '"') return str();
    for (const [lit, v] of [['null', null], ['true', true], ['false', false], ['NaN', new PyNum('NaN', true)], ['Infinity', new PyNum('Infinity', true)], ['-Infinity', new PyNum('-Infinity', true)]] as const) {
      if (text.startsWith(lit, i)) { i += lit.length; return v; }
    }
    const n = /^-?(?:0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
    if (n === null) return fail('value');
    i += n[0].length;
    return new PyNum(n[0], n[1] !== undefined || n[2] !== undefined);
  };
  const str = (): string => {
    i++; let out = '';
    for (;;) {
      if (i >= text.length) fail('string end');
      const c = text[i]!;
      if (c === '"') { i++; return out; }
      if (c.charCodeAt(0) < 0x20) fail('control character in string');
      if (c !== '\\') { out += c; i++; continue; }
      const e = text[i + 1];
      const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
      if (e !== undefined && simple[e] !== undefined) { out += simple[e]; i += 2; continue; }
      if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) { out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16)); i += 6; continue; }
      fail('escape');
    }
  };
  const v = value(); ws();
  if (i !== text.length) fail('trailing text');
  return v;
}

/** parsed value → plain JS (numbers as JS numbers; for reading fields, not for hashing) */
export function pyToJs(v: PyVal): unknown {
  if (v instanceof PyNum) return Number(v.raw);
  if (Array.isArray(v)) return v.map(pyToJs);
  if (v instanceof Map) return Object.fromEntries([...v.entries()].map(([k, x]) => [k, pyToJs(x)]));
  return v;
}

/** record hash as the Python scripts compute it: sha256 of `json.dumps(record without "hash", …, sort_keys=True)` */
export function pyRecordHash(rec: Map<string, PyVal> | Record<string, unknown>): string {
  if (rec instanceof Map) { const m = new Map(rec); m.delete('hash'); return sha256(pyDumps(m)); }
  const { hash: _h, ...body } = rec;
  return sha256(pyDumps(body));
}

/* ── chain ───────────────────────────────────────────────────────────────────────── */

export interface JudgeHead { seq: number; hash: string }
export type ChainResult =
  | { ok: true; count: number; head: JudgeHead | null; kinds: Record<string, number>; records: Array<Record<string, unknown>>; eol: '\n' | '\r\n' }
  | { ok: false; line: number; seq: number | null; why: string };

const BOM = 0xfeff;

/**
 * Recompute the chain over non-empty lines: each line is a JSON object with `seq` = its number (from 1), `prev_hash` =
 * the previous record's `hash` (64 zeros for the first), and `hash` = the Python canonical hash of the record. The
 * first broken record is reported. Never writes.
 */
export function verifyJudgeChain(text: string): ChainResult {
  const lines = (text.charCodeAt(0) === BOM ? text.slice(1) : text).split('\n');
  const records: Array<Record<string, unknown>> = [];
  const kinds: Record<string, number> = {};
  let prev = GENESIS_HASH;
  let head: JudgeHead | null = null;
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!.replace(/\r$/, '');
    if (line.trim() === '') continue;
    const n = records.length + 1;
    let tree: PyVal;
    try { tree = pyParse(line); } catch { return { ok: false, line: li + 1, seq: null, why: tr('не JSON', 'not JSON') }; }
    if (!(tree instanceof Map)) return { ok: false, line: li + 1, seq: null, why: tr('не объект JSON', 'not a JSON object') };
    const rec = pyToJs(tree) as Record<string, unknown>;
    const seq = typeof rec['seq'] === 'number' ? rec['seq'] : null;
    const bad = (why: string): ChainResult => ({ ok: false, line: li + 1, seq, why });
    if (typeof rec['hash'] !== 'string') return bad(tr('нет поля hash', 'no hash field'));
    const seqNum = tree.get('seq');
    if (!(seqNum instanceof PyNum) || seqNum.isFloat || seq !== n) return bad(tr(`номер seq ${String(rec['seq'])} ≠ ${n} — запись вставлена, удалена или переставлена`, `seq ${String(rec['seq'])} ≠ ${n}: a record was inserted, removed or reordered`));
    if (rec['prev_hash'] !== prev) return bad(tr('prev_hash не равен hash предыдущей записи — цепочка разорвана', 'prev_hash differs from the previous record hash: the chain is broken'));
    if (pyRecordHash(tree) !== rec['hash']) return bad(tr('hash не сходится с содержимым — запись правлена после регистрации', 'hash does not match the content: the record was edited after registration'));
    prev = rec['hash'];
    head = { seq: n, hash: prev };
    const k = typeof rec['kind'] === 'string' ? rec['kind'] : '?';
    kinds[k] = (kinds[k] ?? 0) + 1;
    records.push(rec);
  }
  return { ok: true, count: records.length, head, kinds, records, eol: text.includes('\r\n') ? '\r\n' : '\n' };
}

/** local ISO time with offset, seconds precision (`2026-11-30T20:18:38+04:00`), like the Python scripts */
export function localIso(ms: number): string {
  const d = new Date(ms);
  const p2 = (x: number): string => String(x).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const a = Math.abs(off);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}${off >= 0 ? '+' : '-'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}

/**
 * New file text: the old text unchanged, then the new records chained after `head` (the old file must already be
 * verified). Line ending follows the file (CRLF if it has one). Returns the text and the records as written.
 */
export function appendRecords(oldText: string, head: JudgeHead | null, eol: '\n' | '\r\n', recs: ReadonlyArray<Record<string, unknown>>, registeredAt: string): { text: string; written: Array<Record<string, unknown>>; head: JudgeHead } {
  let prev = head?.hash ?? GENESIS_HASH;
  let seq = head?.seq ?? 0;
  const base = oldText === '' || oldText.endsWith('\n') ? oldText : oldText + eol;
  const written: Array<Record<string, unknown>> = [];
  let add = '';
  for (const r of recs) {
    seq++;
    const body: Record<string, unknown> = { ...r, seq, registered_at: registeredAt, prev_hash: prev };
    const rec = { ...body, hash: sha256(pyDumps(body)) };
    prev = rec.hash;
    add += pyDumps(rec) + eol;
    written.push(rec);
  }
  return { text: base + add, written, head: { seq, hash: prev } };
}

/* ── judgments and resolutions ───────────────────────────────────────────────────── */

export const OPPONENT_FORECAST_KIND = 'opponent_forecast';
export const JUDGE_ACCESS = ['yes', 'no', 'unknown'] as const;
export type JudgeAccess = typeof JUDGE_ACCESS[number];

export interface Opponent { source: OpponentKind; name?: string; p: number }
/**
 * Optional keys (written only when given, so a record without them keeps the old shape): `window_start` — the first day
 * of the observation window (≤ deadline); `measure` — how and from which source the event is measured; `undecided_rule`
 * — what happens with too few observations; `case` — the business / case label, so that two businesses are not scored
 * together; `judge_access` — whether the judge has access to the source (yes / no / unknown).
 */
export interface Judgment {
  kind: typeof JUDGMENT_KIND; id: string; text: string; event: string; failure: 'negation';
  deadline: string; p: number; author: string; judge: string; min_n: number; opponents?: Opponent[];
  window_start?: string; measure?: string; undecided_rule?: string; case?: string; judge_access?: JudgeAccess;
}
export interface Resolution { kind: typeof RESOLUTION_KIND; ref: string; outcome: Outcome; basis: string; judge: string; n?: number }
/** an opponent's probability for an already registered judgment, written later as its own record (`ops judge oppose`) */
export interface OpponentForecast { kind: typeof OPPONENT_FORECAST_KIND; ref: string; opponent: string; p: number; note?: string }

/** a person's name as compared: invisible format characters (zero-width space / joiner, BOM) dropped, case, ё/е and spaces folded */
export const personKey = (x: string): string => x.replace(/\p{Cf}/gu, '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');
/** the same person: case, surrounding spaces, ё/е and invisible characters do not make a different judge */
export const samePerson = (a: string, b: string): boolean => personKey(a) === personKey(b);
export const opponentKey = (o: Pick<Opponent, 'source' | 'name'>): string => (o.name !== undefined ? `${o.source}:${o.name}` : o.source);

export const judgmentsOf = (recs: ReadonlyArray<Record<string, unknown>>): Array<Judgment & { seq: number }> =>
  recs.filter((r) => r['kind'] === JUDGMENT_KIND) as unknown as Array<Judgment & { seq: number }>;
export const resolutionsOf = (recs: ReadonlyArray<Record<string, unknown>>): Array<Resolution & { seq: number; registered_at: string }> =>
  recs.filter((r) => r['kind'] === RESOLUTION_KIND) as unknown as Array<Resolution & { seq: number; registered_at: string }>;

/** a refusal: code + human text (+ hint) */
export interface Refusal { code: string; text: string; hint?: string }

/** checks of a new judgment against the registry; null — it may be written */
export function judgmentRefusal(j: Judgment, recs: ReadonlyArray<Record<string, unknown>>): Refusal | null {
  if (samePerson(j.author, j.judge)) {
    return { code: 'E_JUDGE_IS_AUTHOR', text: tr(`судья «${j.judge}» совпадает с автором — исход ставит тот, кто прогноз не писал`, `the judge "${j.judge}" is the author; the outcome is set by someone who did not write the forecast`) };
  }
  for (const o of j.opponents ?? []) {
    if (o.name !== undefined && samePerson(o.name, j.author)) return { code: 'E_JUDGE_OPPONENT_IS_AUTHOR', text: tr(`оппонент ${opponentKey(o)} — сам автор; оппонент — независимая оценка того же события`, `opponent ${opponentKey(o)} is the author; an opponent is an independent estimate of the same event`) };
  }
  if (judgmentsOf(recs).some((x) => x.id === j.id)) {
    return { code: 'E_JUDGE_DUPLICATE', text: tr(`суждение «${j.id}» уже в реестре — уточнение только новой записью с другим id`, `judgment "${j.id}" is already registered; a refinement is a new record with another id`) };
  }
  return null;
}

/** checks of a resolution; null — it may be written */
export function resolutionRefusal(r: Resolution, recs: ReadonlyArray<Record<string, unknown>>): Refusal | null {
  const j = judgmentsOf(recs).find((x) => x.id === r.ref);
  if (j === undefined) return { code: 'E_JUDGE_UNKNOWN', text: tr(`суждения «${r.ref}» нет в реестре`, `judgment "${r.ref}" is not in the registry`) };
  if (samePerson(r.judge, j.author)) {
    return { code: 'E_JUDGE_IS_AUTHOR', text: tr(`исход ставит «${r.judge}» — автор прогноза «${r.ref}»; нужен судья, который прогноз не писал (в записи: «${j.judge}»)`, `the outcome is set by "${r.judge}", the author of "${r.ref}"; a judge who did not write the forecast is needed (registered: "${j.judge}")`) };
  }
  if (resolutionsOf(recs).some((x) => x.ref === r.ref)) {
    return { code: 'E_JUDGE_RESOLVED', text: tr(`у «${r.ref}» исход уже записан — второй исход не пишется`, `"${r.ref}" already has an outcome; a second one is not written`) };
  }
  if (r.outcome !== 'undecidable') {
    if (r.n === undefined) return { code: 'E_JUDGE_N', text: tr(`исход ${r.outcome}: нужно число наблюдений --n (минимум ${j.min_n})`, `outcome ${r.outcome}: the number of observations --n is required (minimum ${j.min_n})`) };
    if (r.n < j.min_n) {
      return { code: 'E_JUDGE_N', text: tr(`наблюдений ${r.n} < минимума ${j.min_n} — исход yes/no не ставится`, `${r.n} observations < the minimum ${j.min_n}; yes/no cannot be set`), hint: tr('при недоборе — --outcome undecidable («нельзя сказать»)', 'with too few observations use --outcome undecidable ("cannot say")') };
    }
  }
  return null;
}

export const opponentForecastsOf = (recs: ReadonlyArray<Record<string, unknown>>): Array<OpponentForecast & { seq: number }> =>
  recs.filter((r) => r['kind'] === OPPONENT_FORECAST_KIND) as unknown as Array<OpponentForecast & { seq: number }>;

/** the last day an opponent may still give its probability: before the window opens, or before the deadline */
export const opposeCutoff = (j: Pick<Judgment, 'deadline' | 'window_start'>): string => j.window_start ?? j.deadline;

/** checks of a later opponent forecast; `today` — YYYY-MM-DD; null — it may be written */
export function opposeRefusal(o: OpponentForecast, recs: ReadonlyArray<Record<string, unknown>>, today: string): Refusal | null {
  const j = judgmentsOf(recs).find((x) => x.id === o.ref);
  if (j === undefined) return { code: 'E_JUDGE_UNKNOWN', text: tr(`суждения «${o.ref}» нет в реестре`, `judgment "${o.ref}" is not in the registry`) };
  if (resolutionsOf(recs).some((x) => x.ref === o.ref)) {
    return { code: 'E_JUDGE_RESOLVED', text: tr(`у «${o.ref}» исход уже записан — прогноз оппонента после исхода не пишется`, `"${o.ref}" already has an outcome; an opponent forecast after the outcome is not written`) };
  }
  const cutoff = opposeCutoff(j);
  if (today >= cutoff) {
    const what = j.window_start !== undefined ? tr(`окно наблюдения открылось ${cutoff}`, `the observation window opened on ${cutoff}`) : tr(`срок ${cutoff}`, `the deadline is ${cutoff}`);
    return { code: 'E_JUDGE_OPPOSE_LATE', text: tr(`${what}, сегодня ${today} — прогноз оппонента принимается только до этого дня`, `${what}, today is ${today}; an opponent forecast is accepted only before that day`) };
  }
  if (samePerson(o.opponent, j.author)) return { code: 'E_JUDGE_OPPONENT_IS_AUTHOR', text: tr(`оппонент «${o.opponent}» — сам автор; оппонент — независимая оценка того же события`, `opponent "${o.opponent}" is the author; an opponent is an independent estimate of the same event`) };
  const taken = [...(j.opponents ?? []).map(opponentKey), ...opponentForecastsOf(recs).filter((x) => x.ref === o.ref).map((x) => x.opponent)];
  if (taken.some((k) => samePerson(k, o.opponent))) {
    return { code: 'E_JUDGE_OPPONENT_DUPLICATE', text: tr(`у «${o.ref}» оппонент «${o.opponent.trim()}» уже есть — второй прогноз того же оппонента не пишется`, `"${o.ref}" already has opponent "${o.opponent.trim()}"; a second forecast by the same opponent is not written`) };
  }
  return null;
}

/* ── cases ───────────────────────────────────────────────────────────────────────── */

export interface CasePrefix { prefix: string; label: string }

/** `A-=alpha,B-` → [{prefix 'A-', label 'alpha'}, {prefix 'B-', label 'B-'}]; null — malformed */
export function parseCasePrefixes(s: string): CasePrefix[] | null {
  const out: CasePrefix[] = [];
  for (const part of s.split(',')) {
    const t = part.trim();
    if (t === '') return null;
    const eq = t.indexOf('=');
    const prefix = (eq < 0 ? t : t.slice(0, eq)).trim();
    const label = (eq < 0 ? t : t.slice(eq + 1)).trim();
    if (prefix === '' || label === '') return null;
    out.push({ prefix, label });
  }
  return out;
}

/** the case of a judgment: its own `case`; for a record without one, the label of the longest matching id prefix */
export function caseOf(j: Pick<Judgment, 'id' | 'case'>, prefixes: readonly CasePrefix[] = []): string | null {
  if (typeof j.case === 'string' && j.case.trim() !== '') return j.case.trim();
  let best: CasePrefix | null = null;
  for (const p of prefixes) if (j.id.startsWith(p.prefix) && (best === null || p.prefix.length > best.prefix.length)) best = p;
  return best?.label ?? null;
}

/* ── Brier score ─────────────────────────────────────────────────────────────────── */

const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
export const brier = (pairs: ReadonlyArray<{ p: number; o: 0 | 1 }>): number | null =>
  pairs.length === 0 ? null : r6(pairs.reduce((s, x) => s + (x.p - x.o) ** 2, 0) / pairs.length);

export interface JudgeScore {
  judgments: number; decided: number; undecidable: number; unresolved: number; overdue: string[];
  authors: Array<{ author: string; n: number; brier: number | null }>;
  /** each opponent against the author on the SAME decided events; `delta` = opponent − author (negative — the opponent was better) */
  opponents: Array<{ opponent: string; n: number; brier: number | null; authorBrier: number | null; delta: number | null }>;
  minScored: number;
  /**
   * the judge's access to the source, over the judgments in scope: counts per answer (`notRecorded` — a record without
   * `judge_access`), and `atRisk` — the ids still without an outcome whose judge has no access or it is unknown: the
   * likely "cannot say" outcomes
   */
  judgeAccess: { yes: number; no: number; unknown: number; notRecorded: number; atRisk: string[] };
}
export interface CaseScore extends Omit<JudgeScore, 'minScored'> { case: string | null }
/** `case` — set when the score was asked for one case; `byCase` — present when any judgment in the registry has a case */
export interface JudgeScoreResult extends JudgeScore { case?: string; byCase?: CaseScore[] }
export interface JudgeScoreOpts { case?: string; casePrefixes?: readonly CasePrefix[] }

type Pair = { p: number; o: 0 | 1 };

function scoreOf(js: ReadonlyArray<Judgment & { seq: number }>, res: ReadonlyMap<string, Resolution>, late: ReadonlyMap<string, OpponentForecast[]>, today: string): JudgeScore {
  // grouped by the same key as the "judge ≠ author" check; shown under the first spelling met
  const byAuthor = new Map<string, { author: string; xs: Pair[] }>();
  const byOpp = new Map<string, { opponent: string; opp: Pair[]; auth: Pair[] }>();
  let decided = 0; let undecidable = 0; let unresolved = 0;
  const overdue: string[] = [];
  const access = { yes: 0, no: 0, unknown: 0, notRecorded: 0, atRisk: [] as string[] };
  for (const j of js) {
    const r = res.get(j.id);
    const acc = j.judge_access;
    if (acc === 'yes' || acc === 'no' || acc === 'unknown') access[acc]++; else access.notRecorded++;
    if (r === undefined) {
      unresolved++;
      if (j.deadline < today) overdue.push(j.id);
      if (acc === 'no' || acc === 'unknown') access.atRisk.push(j.id);
      continue;
    }
    if (r.outcome === 'undecidable') { undecidable++; continue; }
    decided++;
    const o: 0 | 1 = r.outcome === 'yes' ? 1 : 0;
    const ak = personKey(j.author);
    const a = byAuthor.get(ak) ?? { author: j.author, xs: [] }; a.xs.push({ p: j.p, o }); byAuthor.set(ak, a);
    // each opponent — the ones given at registration and the ones added later — only on the events it forecast:
    // the author's score next to it is over the same events
    const opps = [...(j.opponents ?? []).map((op) => ({ name: opponentKey(op), p: op.p })), ...(late.get(j.id) ?? []).map((x) => ({ name: x.opponent.trim(), p: x.p }))];
    for (const op of opps) {
      const k = personKey(op.name);
      const b = byOpp.get(k) ?? { opponent: op.name, opp: [], auth: [] };
      b.opp.push({ p: op.p, o }); b.auth.push({ p: j.p, o }); byOpp.set(k, b);
    }
  }
  return {
    judgments: js.length, decided, undecidable, unresolved, overdue,
    authors: [...byAuthor.values()].map(({ author, xs }) => ({ author, n: xs.length, brier: brier(xs) })),
    opponents: [...byOpp.values()].map((b) => {
      const bo = brier(b.opp); const ba = brier(b.auth);
      return { opponent: b.opponent, n: b.opp.length, brier: bo, authorBrier: ba, delta: bo !== null && ba !== null ? r6(bo - ba) : null };
    }),
    minScored: JUDGE_MIN_SCORED,
    judgeAccess: access,
  };
}

/**
 * Brier per author and per opponent on the same events; `today` — YYYY-MM-DD for overdue judgments. `o.case` limits
 * the score to one case (a judgment's own `case`, or for a record without one the label of its id prefix from
 * `o.casePrefixes`); without it, when any judgment has a case, `byCase` gives the same score per case.
 */
export function judgeScore(recs: ReadonlyArray<Record<string, unknown>>, today: string, o: JudgeScoreOpts = {}): JudgeScoreResult {
  const all = judgmentsOf(recs);
  const res = new Map<string, Resolution>();
  for (const r of resolutionsOf(recs)) if (!res.has(r.ref)) res.set(r.ref, r);
  const late = new Map<string, OpponentForecast[]>();
  for (const x of opponentForecastsOf(recs)) late.set(x.ref, [...(late.get(x.ref) ?? []), x]);
  const prefixes = o.casePrefixes ?? [];
  const labelled = all.map((j) => ({ j, c: caseOf(j, prefixes) }));
  if (o.case !== undefined) {
    const c = o.case.trim();
    return { ...scoreOf(labelled.filter((x) => x.c === c).map((x) => x.j), res, late, today), case: c };
  }
  const out: JudgeScoreResult = scoreOf(all, res, late, today);
  if (labelled.some((x) => x.c !== null)) {
    const order: Array<string | null> = [];
    for (const x of labelled) if (!order.includes(x.c)) order.push(x.c);
    out.byCase = order.map((c) => {
      const { minScored: _m, ...s } = scoreOf(labelled.filter((x) => x.c === c).map((x) => x.j), res, late, today);
      return { case: c, ...s };
    });
  }
  return out;
}
