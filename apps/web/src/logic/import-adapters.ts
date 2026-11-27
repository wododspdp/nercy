/**
 * U2-П5: ИМПОРТ СЫРЫХ ДАННЫХ КЛИЕНТА → ОБЩИЙ ЖУРНАЛ СОБЫТИЙ (`event-journal.ts`: те же колонки читают ops log / discover /
 * backtest / calibrate-journal).
 *
 * Слой адаптеров: «выгрузка системы X» → строки источника (`SourceTable`) → ДЕКЛАРАТИВНЫЙ маппинг (`ImportMapping`: какое
 * поле = заявка, шаг, поступление / взято / завершено, исполнитель, тип, исход) → события `JEvent` + ОТЧЁТ О КАЧЕСТВЕ.
 * Адаптер знает только, как прочитать формат (CSV, JSON RentProg); правила отбраковки — общие, здесь.
 *
 * Правила (без молчаливых догадок):
 *  - неоднозначность целиком (поле маппинга не найдено, время без пояса и пояс не задан, неизвестный ключ маппинга,
 *    исход без словаря) — ОТКАЗ всего импорта с причиной, журнал не пишется;
 *  - неоднозначность в строке (время читается двумя форматами по-разному, время в переводе часов, значение вне
 *    описанных) — строка ОТБРАСЫВАЕТСЯ с причиной и номером, ничего не угадывается;
 *  - строки источника сходятся: `rows.total = rows.used + rows.rejected` (отброшенное — по причинам, с номерами строк);
 *  - у заявки отброшен шаг по ошибке данных → отбрасывается ВСЯ заявка (иначе пропавший шаг даёт ложный переход
 *    в черновике discover); намеренно исключённое правилом `exclude` (отмена) — не ошибка, заявку не трогает;
 *  - дубли: полностью одинаковое событие — оставлено одно (счёт в отчёте); тот же (заявка, шаг, поступление) с разным
 *    содержимым — противоречие, все такие строки отброшены;
 *  - время назад (взято раньше поступления, завершено раньше взятия) — отброшено;
 *  - плановые времена (`planned`) пишутся с пометкой «восстановлено»: в замер калибровки не идут.
 */
import { parseCsvReport, parseLog, MAX_INPUT_BYTES } from './import-log.js';
import { eventsCsv, type JEvent, type TimeField } from './event-journal.js';

/* ── маппинг ───────────────────────────────────────────────────────────────────── */

export interface Cond { field: string; in: string[] }
export interface StepSpec { name: string; arrival: string; start?: string; end?: string; by?: string }
export interface TimeSpec {
  /** 'iso' · 'number' (числа в `unit` от эпохи) · шаблон из YYYY MM DD HH H mm ss (прочее — буквально); список — любой из них */
  format: string | string[];
  /** пояс для времён без пояса: 'UTC' · '+04:00' · '-3' · имя IANA ('Europe/Moscow'); нет — такие времена = отказ */
  tz?: string;
  unit?: 'sec' | 'min' | 'hour' | 'ms';
}
export interface ImportMapping {
  /** поле номера заявки */
  case: string;
  /** поле типа заявки (класс) */
  cls?: string;
  /** длинный вид (строка = событие): поле имени шага и поля времён / исполнителя */
  step?: string;
  arrival?: string;
  start?: string;
  end?: string;
  by?: string;
  /** широкий вид (строка = вся заявка): у каждого шага свои поля */
  steps?: StepSpec[];
  /** поле исхода — только со словарём `outcomeMap` (значение источника → done | not-done) */
  outcome?: string;
  outcomeMap?: Record<string, 'done' | 'not-done'>;
  time: TimeSpec;
  /** допустимые значения полей; иное — строка отброшена (неизвестный статус не угадывается) */
  domain?: Record<string, string[]>;
  /** намеренное исключение строк (отмена и т.п.): все условия правила верны → строка не событие, причина в отчёте */
  exclude?: Array<{ all: Cond[]; reason: string }>;
  /** «завершено» — факт только при условиях (все верны); иначе визит не закончен (цензурирован справа) */
  when?: { end?: Cond[] };
  /** какие времена — план, а не замер (→ «восстановлено» в журнале) */
  planned?: TimeField[];
  /** отбрасывать всю заявку, если её шаг отброшен по ошибке данных (по умолчанию да) */
  dropPartialCases?: boolean;
  /** допущения и вопросы адаптера — в отчёт как есть */
  notes?: { assumptions?: string[]; questions?: string[] };
}

export class ImportRefusal extends Error {
  constructor(readonly reasons: string[]) { super(reasons.join('; ')); }
}

const TOP_KEYS = new Set(['case', 'cls', 'step', 'arrival', 'start', 'end', 'by', 'steps', 'outcome', 'outcomeMap', 'time', 'domain', 'exclude', 'when', 'planned', 'dropPartialCases', 'notes', '$comment']);
const STEP_KEYS = new Set(['name', 'arrival', 'start', 'end', 'by']);
const TIME_KEYS = new Set(['format', 'tz', 'unit']);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function checkConds(v: unknown, where: string, bad: string[]): void {
  if (!Array.isArray(v) || v.length === 0) { bad.push(`${where}: нужен непустой список условий {field, in}`); return; }
  v.forEach((c, i) => {
    if (!isObj(c) || !isStr(c.field) || !Array.isArray(c.in) || c.in.length === 0 || !c.in.every((x) => typeof x === 'string')) bad.push(`${where}[${i}]: условие — {field: "поле", in: ["значение", …]}`);
    else for (const k of Object.keys(c)) if (k !== 'field' && k !== 'in') bad.push(`${where}[${i}]: неизвестный ключ «${k}»`);
  });
}

/** Маппинг из JSON: всё непонятное — отказ со списком (опечатка в ключе не должна молча выключить правило). */
export function validateMapping(raw: unknown): ImportMapping {
  const bad: string[] = [];
  if (!isObj(raw)) throw new ImportRefusal(['маппинг — объект JSON']);
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) bad.push(`неизвестный ключ маппинга «${k}» (есть: ${[...TOP_KEYS].filter((x) => x !== '$comment').join(', ')})`);
  if (!isStr(raw.case)) bad.push('нет поля номера заявки «case»');
  for (const k of ['cls', 'step', 'arrival', 'start', 'end', 'by', 'outcome'] as const) if (raw[k] !== undefined && !isStr(raw[k])) bad.push(`«${k}» — имя поля (строка)`);
  const long = raw.step !== undefined || raw.arrival !== undefined;
  if (long && raw.steps !== undefined) bad.push('и «step/arrival» (строка = событие), и «steps» (строка = заявка) — выберите один вид');
  if (!long && raw.steps === undefined) bad.push('нет шагов: «step» + «arrival» (строка = событие) или «steps» (строка = заявка)');
  if (long && (!isStr(raw.step) || !isStr(raw.arrival))) bad.push('строка = событие: нужны оба поля «step» и «arrival»');
  if (!long && (raw.start !== undefined || raw.end !== undefined || raw.by !== undefined)) bad.push('«start/end/by» верхнего уровня — только вместе с «step» (строка = событие); у «steps» — внутри шага');
  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) bad.push('«steps» — непустой список шагов');
    else {
      const names = new Set<string>();
      raw.steps.forEach((s, i) => {
        if (!isObj(s)) { bad.push(`steps[${i}] — объект`); return; }
        for (const k of Object.keys(s)) if (!STEP_KEYS.has(k)) bad.push(`steps[${i}]: неизвестный ключ «${k}»`);
        if (!isStr(s.name)) bad.push(`steps[${i}]: нет имени шага «name»`);
        else if (names.has(s.name)) bad.push(`steps[${i}]: шаг «${s.name}» повторён`); else names.add(s.name);
        if (!isStr(s.arrival)) bad.push(`steps[${i}]: нет поля поступления «arrival»`);
        for (const k of ['start', 'end', 'by'] as const) if (s[k] !== undefined && !isStr(s[k])) bad.push(`steps[${i}].${k} — имя поля`);
      });
    }
  }
  if (raw.outcome !== undefined && !isObj(raw.outcomeMap)) bad.push('«outcome» без словаря «outcomeMap» (значение → "done" | "not-done"): слова исхода источника не угадываются');
  if (raw.outcomeMap !== undefined) {
    if (raw.outcome === undefined) bad.push('«outcomeMap» без поля «outcome»');
    if (!isObj(raw.outcomeMap) || Object.keys(raw.outcomeMap).length === 0) bad.push('«outcomeMap» — непустой объект');
    else for (const [k, v] of Object.entries(raw.outcomeMap)) if (v !== 'done' && v !== 'not-done') bad.push(`outcomeMap «${k}»: "done" или "not-done", получено ${JSON.stringify(v)}`);
  }
  if (!isObj(raw.time)) bad.push('нет «time» {format, tz?, unit?}');
  else {
    for (const k of Object.keys(raw.time)) if (!TIME_KEYS.has(k)) bad.push(`time: неизвестный ключ «${k}»`);
    const f = raw.time.format;
    const fs = Array.isArray(f) ? f : [f];
    if (fs.length === 0 || !fs.every(isStr)) bad.push('time.format — строка или список строк');
    else for (const x of fs as string[]) { const e = formatError(x); if (e !== null) bad.push(`time.format «${x}»: ${e}`); }
    if (raw.time.tz !== undefined && (!isStr(raw.time.tz) || tzError(raw.time.tz) !== null)) bad.push(`time.tz: ${isStr(raw.time.tz) ? tzError(raw.time.tz) : 'строка'}`);
    if (raw.time.unit !== undefined && !['sec', 'min', 'hour', 'ms'].includes(raw.time.unit as string)) bad.push('time.unit: sec | min | hour | ms');
    if (fs.includes('number') && raw.time.unit === undefined) bad.push('time.format "number" без time.unit (sec | min | hour | ms): единица чисел не угадывается');
  }
  if (raw.domain !== undefined) {
    if (!isObj(raw.domain)) bad.push('«domain» — объект {поле: [значения]}');
    else for (const [k, v] of Object.entries(raw.domain)) if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string')) bad.push(`domain «${k}»: непустой список строк`);
  }
  if (raw.exclude !== undefined) {
    if (!Array.isArray(raw.exclude)) bad.push('«exclude» — список правил {all, reason}');
    else raw.exclude.forEach((r, i) => {
      if (!isObj(r)) { bad.push(`exclude[${i}] — объект`); return; }
      for (const k of Object.keys(r)) if (k !== 'all' && k !== 'reason') bad.push(`exclude[${i}]: неизвестный ключ «${k}»`);
      if (!isStr(r.reason)) bad.push(`exclude[${i}]: нужна причина «reason» — она пойдёт в отчёт`);
      checkConds(r.all, `exclude[${i}].all`, bad);
    });
  }
  if (raw.when !== undefined) {
    if (!isObj(raw.when)) bad.push('«when» — объект {end: [условия]}');
    else {
      for (const k of Object.keys(raw.when)) if (k !== 'end') bad.push(`when: неизвестный ключ «${k}» (есть: end)`);
      if (raw.when.end !== undefined) checkConds(raw.when.end, 'when.end', bad);
    }
  }
  if (raw.planned !== undefined && (!Array.isArray(raw.planned) || !raw.planned.every((x) => x === 'arrival' || x === 'start' || x === 'end'))) bad.push('«planned» — список из arrival / start / end');
  if (raw.dropPartialCases !== undefined && typeof raw.dropPartialCases !== 'boolean') bad.push('«dropPartialCases» — true | false');
  if (raw.notes !== undefined && !isObj(raw.notes)) bad.push('«notes» — объект {assumptions?, questions?}');
  if (bad.length > 0) throw new ImportRefusal(bad);
  return raw as unknown as ImportMapping;
}

/** Все поля источника, на которые ссылается маппинг (для проверки «поле есть»). */
export function mappingFields(m: ImportMapping): string[] {
  const out = new Set<string>([m.case]);
  for (const f of [m.cls, m.step, m.arrival, m.start, m.end, m.by, m.outcome]) if (f !== undefined) out.add(f);
  for (const s of m.steps ?? []) for (const f of [s.arrival, s.start, s.end, s.by]) if (f !== undefined) out.add(f);
  for (const k of Object.keys(m.domain ?? {})) out.add(k);
  for (const r of m.exclude ?? []) for (const c of r.all) out.add(c.field);
  for (const c of m.when?.end ?? []) out.add(c.field);
  return [...out];
}

/* ── время ─────────────────────────────────────────────────────────────────────── */

const TOKENS: Array<[string, string]> = [['YYYY', '(\\d{4})'], ['MM', '(\\d{1,2})'], ['DD', '(\\d{1,2})'], ['HH', '(\\d{1,2})'], ['H', '(\\d{1,2})'], ['mm', '(\\d{2})'], ['ss', '(\\d{2})']];
interface Compiled { rx: RegExp; order: string[]; glued: boolean }
const compiledCache = new Map<string, Compiled>();

function compile(pattern: string): Compiled {
  const hit = compiledCache.get(pattern);
  if (hit !== undefined) return hit;
  let rx = '^';
  const order: string[] = [];
  // ревью U2-П5 (5): части даты вплотную («YYYYMMDDHHmm») — ширина фиксирована (две цифры), иначе одна строка
  // разбивается по-разному и разбор молча берёт первое; «H» (1–2 цифры) вплотную к другой части — шаблон не годен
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

/** Шаблон времени годен? (нужны год, месяц, день, час, минута — дата без часов не угадывается в полночь) */
export function formatError(f: string): string | null {
  if (f === 'iso' || f === 'number') return null;
  const { order, glued } = compile(f);
  if (glued) return '«H» (час из 1–2 цифр) вплотную к другой части даты — разбиение неоднозначно; возьмите «HH» или разделитель';
  for (const need of ['YYYY', 'MM', 'DD', 'H', 'mm']) if (!order.includes(need)) return `нет «${need === 'H' ? 'H/HH' : need}» — нужны год, месяц, день, час и минута`;
  if (new Set(order).size !== order.length) return 'часть даты повторена';
  return null;
}

const FIXED_TZ = /^(?:UTC|Z|GMT)$|^([+-])(\d{1,2})(?::?(\d{2}))?$/i;

export function tzError(tz: string): string | null {
  const m = FIXED_TZ.exec(tz.trim());
  if (m !== null) return m[2] !== undefined && (Number(m[2]) > 14 || Number(m[3] ?? 0) >= 60) ? `сдвиг «${tz}» вне −14…+14 ч` : null;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return null; } catch { return `пояс «${tz}» не известен (UTC, +04:00 или имя IANA вроде Europe/Moscow)`; }
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
/** сдвиг пояса IANA в момент utcMs, минуты */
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

/** Местное время (как UTC-поля) в поясе → момент. Перевод часов: несуществующее время — gap, двойное — overlap. */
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

/** Разбор по одному формату: момент (ms), местное время без пояса (naive) или «не тот формат». */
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
    // ревью U2-П5: вне диапазона дат (микросекунды как секунды) — не время, а не падение на toISOString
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

/* ── источник ──────────────────────────────────────────────────────────────────── */

export interface SourceRow { line: number; data: Record<string, unknown> }
export interface SourceTable {
  rows: SourceRow[];
  /** заголовок CSV (у JSON нет) — поля маппинга сверяются с ним */
  columns?: string[];
  /** строки, которые формат не дал прочитать (незакрытая кавычка, сдвиг колонок, не объект) */
  broken: Array<{ line: number; reason: string }>;
  /** «строка» (CSV) или «запись» (JSON) — для текста отчёта */
  unit: string;
  /** имена колонок, встреченные в заголовке больше одного раза */
  dupeColumns?: string[];
}

/** CSV → строки по заголовку. Битые (кавычка, сдвиг колонок) — в broken с номером строки файла. */
export function csvTable(text: string, delimiter?: string): SourceTable {
  if (text.length > MAX_INPUT_BYTES) throw new ImportRefusal([`файл больше ${MAX_INPUT_BYTES / 1024 / 1024} МБ — возьмите выгрузку за представительный период`]);
  const { rows, broken, lines } = parseCsvReport(text, delimiter);
  if (rows.length < 2) throw new ImportRefusal(['в файле нет строк данных — только заголовок или пусто']);
  if (broken.includes(0)) throw new ImportRefusal(['заголовок не разобрался: незакрытая кавычка']);
  const header = rows[0]!.map((h) => h.trim());
  const dupe = header.filter((h, i) => h !== '' && header.indexOf(h) !== i);
  const bad = new Set(broken);
  const out: SourceRow[] = [];
  const br: SourceTable['broken'] = [];
  for (let k = 1; k < rows.length; k++) {
    const r = rows[k]!;
    const line = lines[k] ?? k + 1;
    if (r.every((c) => c.trim() === '')) continue;
    if (bad.has(k)) { br.push({ line, reason: 'незакрытая кавычка — строка не разобрана' }); continue; }
    let w = r.length; while (w > 0 && r[w - 1]!.trim() === '') w--;
    if (w > header.length) { br.push({ line, reason: `${w} ячеек при ${header.length} колонках — колонки сдвинулись (разделитель внутри поля?)` }); continue; }
    const data: Record<string, unknown> = {};
    header.forEach((h, i) => { if (h !== '' && !(h in data)) data[h] = r[i] ?? ''; });
    out.push({ line, data });
  }
  return { rows: out, columns: header, broken: br, unit: 'строка', ...(dupe.length > 0 ? { dupeColumns: [...new Set(dupe)] } : {}) };
}

/* ── импорт ────────────────────────────────────────────────────────────────────── */

export type RejectCode =
  | 'format' | 'no-case' | 'no-step' | 'no-arrival' | 'bad-time' | 'ambiguous-time' | 'dst-gap' | 'dst-overlap'
  | 'start-before-arrival' | 'end-before-start' | 'end-before-arrival' | 'out-of-domain' | 'not-scalar' | 'no-steps'
  | 'conflict-duplicate' | 'partial-case';

/** Ошибки данных (не намеренные исключения): из-за них заявка отбрасывается целиком. */
const LOSS: ReadonlySet<RejectCode> = new Set<RejectCode>(['bad-time', 'ambiguous-time', 'dst-gap', 'dst-overlap', 'start-before-arrival', 'end-before-start', 'end-before-arrival', 'out-of-domain', 'not-scalar', 'no-step', 'no-arrival', 'conflict-duplicate']);

export interface ImportReport {
  adapter: string;
  rows: { total: number; used: number; rejected: number; excluded: number };
  events: { built: number; duplicates: number; written: number };
  cases: number;
  /** отброшено по причинам: код, сколько, примеры (номер строки и текст) */
  rejected: Array<{ code: RejectCode; n: number; examples: Array<{ line: number; text: string }> }>;
  /** намеренно исключено правилами exclude: причина маппинга и сколько */
  excluded: Array<{ reason: string; n: number }>;
  /** пропуски значений у записанных событий (не ошибка): поле → сколько пусто */
  missing: { start: number; end: number; by: number; cls: number; endNotFact: number };
  /** часовой пояс: какой применён к временам без пояса, сколько времён несли свой пояс, сколько переведено */
  tz: { applied: string | null; ownOffset: number; converted: number };
  period?: { from: string; to: string };
  /** поля источника, не использованные маппингом (CSV) */
  unusedColumns: string[];
  assumptions: string[];
  questions: string[];
  warnings: string[];
}

export interface ImportOk { events: JEvent[]; csv: string; report: ImportReport }

/** доля отброшенного, после которой — громкое предупреждение */
export const REJECT_WARN_SHARE = 0.2;

function scalar(v: unknown): string | null {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

/** значение поля: сначала ключ целиком (в CSV в имени колонки бывает точка), затем путь через точку */
function getField(data: Record<string, unknown>, path: string): unknown {
  if (path in data) return data[path];
  let cur: unknown = data;
  for (const p of path.split('.')) { if (!isObj(cur)) return undefined; cur = cur[p]; }
  return cur;
}
const has = (data: Record<string, unknown>, path: string): boolean => getField(data, path) !== undefined;

class RowReject { constructor(readonly code: RejectCode, readonly text: string) {} }

/**
 * Источник + маппинг → события общего журнала и отчёт о качестве. Отказ целиком — `ImportRefusal`.
 * `o.tz` (флаг командной строки) перекрывает `time.tz` маппинга.
 */
export function importEvents(src: SourceTable, mapping: ImportMapping, o: { adapter: string; tz?: string }): ImportOk {
  const m = validateMapping(mapping);
  const tz = o.tz ?? m.time.tz;
  if (o.tz !== undefined && tzError(o.tz) !== null) throw new ImportRefusal([`--tz: ${tzError(o.tz)}`]);
  const fatal: string[] = [];
  const need = mappingFields(m);
  const dupeColumns = src.dupeColumns ?? [];
  if (src.columns !== undefined) {
    const missing = need.filter((f) => !src.columns!.includes(f));
    if (missing.length > 0) fatal.push(`в заголовке нет полей маппинга: ${missing.map((f) => `«${f}»`).join(', ')}; есть: ${src.columns.filter((c) => c !== '').join(', ')}`);
    const amb = need.filter((f) => dupeColumns.includes(f));
    if (amb.length > 0) fatal.push(`колонка ${amb.map((f) => `«${f}»`).join(', ')} в заголовке не одна — какая из них нужная, не угадывается`);
  } else if (src.rows.length > 0) {
    const missing = need.filter((f) => !src.rows.some((r) => has(r.data, f)));
    if (missing.length > 0) fatal.push(`поля маппинга нет ни в одной ${src.unit === 'запись' ? 'записи' : 'строке'}: ${missing.map((f) => `«${f}»`).join(', ')} — опечатка в маппинге или другой формат выгрузки`);
  }
  if (src.rows.length === 0 && src.broken.length === 0) fatal.push('в источнике нет ни одной строки данных');
  if (fatal.length > 0) throw new ImportRefusal(fatal);

  const formats = Array.isArray(m.time.format) ? m.time.format : [m.time.format];
  const planned = new Set(m.planned ?? []);
  /** счётчики строки (в отчёт идут только у взятых строк) */
  let rowStat = { own: 0, conv: 0, notFact: 0 };
  let naiveNoTz = 0;
  let naiveExample = '';
  const missing = { start: 0, end: 0, by: 0, cls: 0, endNotFact: 0 };

  const val = (data: Record<string, unknown>, f: string): string => {
    const s = scalar(getField(data, f));
    if (s === null) throw new RowReject('not-scalar', `поле «${f}» — не значение (объект или список)`);
    return s;
  };
  const condOk = (data: Record<string, unknown>, c: Cond): boolean => c.in.includes(val(data, c.field));

  /** время поля → секунды эпохи; пусто → undefined; ошибка → RowReject */
  const time = (raw: string, what: string): number | undefined => {
    if (raw === '') return undefined;
    const reads = formats.map((f) => ({ f, r: readTimeAs(raw, f, m.time.unit) })).filter((x) => x.r !== null);
    if (reads.length === 0) throw new RowReject('bad-time', `${what} «${raw}» не читается форматом ${formats.map((f) => `«${f}»`).join(' / ')}`);
    const resolved = reads.map(({ f, r }) => {
      if ('abs' in r!) return { f, ms: r.abs, own: f === 'iso' };
      if (tz === undefined) return { f, ms: NaN, naive: true as const };
      const z = localToUtc(r!.naive, tz);
      if ('gap' in z) throw new RowReject('dst-gap', `${what} «${raw}»: такого местного времени нет в поясе ${tz} (перевод часов вперёд)`);
      if ('overlap' in z) throw new RowReject('dst-overlap', `${what} «${raw}»: в поясе ${tz} это время было дважды (перевод часов назад) — какое из двух, не угадывается`);
      return { f, ms: z.ms, own: false };
    });
    const distinct = new Set(resolved.map((x) => (Number.isNaN(x.ms) ? 'naive' : x.ms)));
    if (distinct.size > 1) throw new RowReject('ambiguous-time', `${what} «${raw}» читается форматами ${resolved.map((x) => `«${x.f}»`).join(' и ')} по-разному — не угадывается`);
    const x = resolved[0]!;
    if ('naive' in x) { naiveNoTz++; if (naiveExample === '') naiveExample = raw; return 0; }
    if (x.own) rowStat.own++; else if (x.f !== 'number') rowStat.conv++;
    return x.ms / 1000;
  };

  interface Built { line: number; caseId: string | null; events: JEvent[]; reject?: { code: RejectCode; text: string }; excluded?: string; stat?: { own: number; conv: number; notFact: number } }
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
      if (caseId === '') { caseId = null; throw new RowReject('no-case', `нет номера заявки (поле «${m.case}»)`); }
      // ревью U2-П5 (3): сначала намеренное исключение (отмена с неописанным флагом — исключена, а не ошибка)
      const ex = (m.exclude ?? []).find((r) => r.all.every((c) => condOk(d, c)));
      if (ex !== undefined) { built.push({ line: row.line, caseId, events: [], excluded: ex.reason }); continue; }
      for (const [f, allowed] of Object.entries(m.domain ?? {})) {
        const v = val(d, f);
        if (!allowed.includes(v)) throw new RowReject('out-of-domain', `поле «${f}» = «${v}» — не из описанных значений (${allowed.join(', ')}); неизвестное значение не угадывается`);
      }
      let outcome: string | undefined;
      if (m.outcome !== undefined) {
        const v = val(d, m.outcome);
        const w = m.outcomeMap![v];
        if (w === undefined) throw new RowReject('out-of-domain', `исход «${v}» (поле «${m.outcome}») не описан в outcomeMap — сделано или нет, не угадывается`);
        outcome = w === 'done' ? 'выполнено' : `не выполнено${v === '' ? '' : ` (${v})`}`;
      }
      const cls = m.cls !== undefined ? val(d, m.cls) : '';
      const endFact = (m.when?.end ?? []).every((c) => condOk(d, c));
      const evs: JEvent[] = [];
      for (const s of specs) {
        const step = s.name ?? val(d, m.step!);
        if (step === '') throw new RowReject('no-step', `нет имени шага (поле «${m.step}»)`);
        const rawA = val(d, s.arrival);
        const rawS = s.start !== undefined ? val(d, s.start) : '';
        const rawE = s.end !== undefined ? val(d, s.end) : '';
        if (rawA === '') {
          // строка = заявка: шаг без единого времени — заявка его не проходила (не ошибка)
          if (m.steps !== undefined && rawS === '' && rawE === '') continue;
          throw new RowReject('no-arrival', `шаг «${step}»: нет времени поступления (поле «${s.arrival}»)`);
        }
        const arrival = time(rawA, `«${step}»: поступление`)!;
        const start = time(rawS, `«${step}»: взято`);
        let end = time(rawE, `«${step}»: завершено`);
        if (end !== undefined && !endFact) { end = undefined; rowStat.notFact++; }
        if (naiveNoTz === 0) {
          if (start !== undefined && start < arrival) throw new RowReject('start-before-arrival', `шаг «${step}»: взято (${rawS}) раньше поступления (${rawA}) — время назад`);
          if (start !== undefined && end !== undefined && end < start) throw new RowReject('end-before-start', `шаг «${step}»: завершено (${rawE}) раньше взятия (${rawS}) — время назад`);
          if (start === undefined && end !== undefined && end < arrival) throw new RowReject('end-before-arrival', `шаг «${step}»: завершено (${rawE}) раньше поступления (${rawA}) — время назад`);
        }
        const by = s.by !== undefined ? val(d, s.by) : '';
        const restored = (['arrival', 'start', 'end'] as const).filter((f) => planned.has(f) && (f === 'arrival' || (f === 'start' ? start : end) !== undefined));
        evs.push({
          case: caseId, ...(cls !== '' ? { cls } : {}), step, ...(by !== '' ? { by } : {}), arrival,
          ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}),
          ...(outcome !== undefined ? { outcome } : {}), ...(restored.length > 0 ? { restored } : {}),
        });
      }
      if (evs.length === 0) throw new RowReject('no-steps', 'у заявки ни один шаг не заполнен — нечего записать');
      built.push({ line: row.line, caseId, events: evs, stat: rowStat });
    } catch (e) {
      if (!(e instanceof RowReject)) throw e;
      built.push({ line: row.line, caseId, events: [], reject: { code: e.code, text: e.text } });
    }
  }
  if (naiveNoTz > 0) {
    throw new ImportRefusal([`${naiveNoTz} времён без часового пояса (например «${naiveExample}»), а пояс не задан — укажите time.tz в маппинге или --tz (UTC, +04:00, Europe/Moscow): сдвиг на часы испортил бы ритм по часам суток`]);
  }

  // дубли — построчно. Ключ: строка = событие — (заявка, шаг, поступление): повторный визит на шаг законен;
  // строка = заявка — (заявка, шаг): шаг у заявки один, другое поступление того же шага — противоречие (ревью U2-П5, 1).
  // Строка, все события которой уже есть с тем же содержимым, — полный дубль (одна остаётся); иначе любое совпадение
  // ключа — противоречие: отброшены обе строки и полные дубли той, с которой противоречие (ревью U2-П5, 4).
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
  for (const b of conflict) b.reject = { code: 'conflict-duplicate', text: `заявка «${b.caseId}»: ${wide ? 'тот же шаг' : 'тот же шаг с тем же поступлением'} в нескольких строках с разным содержимым — какая верная, не угадывается` };
  let duplicates = 0;
  for (const b of built) if (b.excluded === 'полный дубль другой строки') duplicates += b.events.length;

  // заявка с отброшенным по ошибке шагом — целиком (иначе ложный переход в черновике)
  if (m.dropPartialCases !== false) {
    const broken = new Set(built.filter((b) => b.reject !== undefined && LOSS.has(b.reject.code) && b.caseId !== null).map((b) => b.caseId!));
    for (const b of built) {
      if (b.reject !== undefined || b.excluded !== undefined || b.caseId === null || !broken.has(b.caseId)) continue;
      b.reject = { code: 'partial-case', text: `заявка «${b.caseId}»: другой её шаг отброшен — без него переходы заявки врут, отброшена целиком` };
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
  for (const b of built) {
    if (b.reject !== undefined || b.excluded !== undefined || b.stat === undefined) continue;
    tzStat.ownOffset += b.stat.own; tzStat.converted += b.stat.conv; missing.endNotFact += b.stat.notFact;
  }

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
  if (planned.size > 0) assumptions.push(`времена ${[...planned].map((f) => ({ arrival: '«поступление»', start: '«взято»', end: '«завершено»' })[f]).join(', ')} — плановые, не замер: в журнале помечены «восстановлено» (калибровка их не берёт; черновик discover строится по ним как есть)`);
  if (missing.endNotFact > 0) assumptions.push(`«завершено» у ${missing.endNotFact} визитов не факт по условию маппинга (when.end) — визит не закончен к выгрузке (цензурирован справа)`);
  if (specs.every((s) => s.start === undefined)) warnings.push('в маппинге нет «взято»: время работы и ожидания по журналу не измерить — discover поставит заглушку');
  if (total > 0 && nRej / total > REJECT_WARN_SHARE) warnings.push(`отброшено ${nRej} из ${total} ${src.unit === 'запись' ? 'записей' : 'строк'} (${Math.round(nRej / total * 100)} %) — больше ${REJECT_WARN_SHARE * 100} %: проверьте маппинг и формат времени, прежде чем верить модели`);
  if (duplicates > 0) warnings.push(`полных дублей событий: ${duplicates} — оставлено по одному (повтор страниц выгрузки?)`);
  // ревью U2-П5 (2): строку, не прочитанную форматом, к заявке не привязать — правило «заявка целиком» её не видит
  const unread = built.filter((b) => b.reject?.code === 'format').map((b) => b.line).sort((x, y) => x - y);
  if (unread.length > 0 && m.dropPartialCases !== false) warnings.push(`${unread.length} ${src.unit === 'запись' ? 'записей' : 'строк'} не прочитаны форматом (${unread.slice(0, 5).join(', ')}${unread.length > 5 ? '…' : ''}) — чьи это заявки, не определить: если это шаги заявок, переходы этих заявок в журнале могут быть ложными; поправьте строки в выгрузке и повторите`);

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
    assumptions, questions, warnings,
  };
  if (events.length > 0) {
    let lo = Infinity; let hi = -Infinity;
    for (const e of events) { lo = Math.min(lo, e.arrival); hi = Math.max(hi, e.end ?? e.start ?? e.arrival); }
    report.period = { from: new Date(lo * 1000).toISOString(), to: new Date(hi * 1000).toISOString() };
  }
  if (events.length === 0) throw new ImportRefusal([`ни одного события: из ${total} ${src.unit === 'запись' ? 'записей' : 'строк'} отброшено ${nRej}, исключено ${nExc} — журнал не записан (пустой журнал не смеет заменить данные)`, ...[...rejected.values()].map((r) => `${r.code} ×${r.n}: ${r.examples[0]!.text}`)]);

  const csv = eventsCsv(events);
  // самопроверка: журнал читается тем же разбором, что у discover/log, без потерь
  const back = parseLog(csv);
  if (back.records.length !== events.length || back.unrecognized.length > 0) {
    throw new Error(`внутренняя ошибка: журнал не читается обратно (${back.records.length} из ${events.length}, не разобрано ${back.unrecognized.length})`);
  }
  return { events, csv, report };
}
