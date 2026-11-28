/**
 * Parsing of a FOREIGN log: the user's CSV → job records.
 *
 * Pure functions, no DOM (symmetric to `export-run.ts`, which writes CSV).
 *
 * The main rule of this module was learned the hard way (a cash-reconciliation case):
 * WHAT IS NOT RECOGNIZED IS NEVER DROPPED SILENTLY. There a `continue` on a row without a
 * field quietly erased ₾27 of an accountant's money, and a green test "junk and headers are
 * not counted" documented that loss as correct behaviour. Here everything that failed to
 * parse is returned as a second list with the row number and the reason, and the sum must add up:
 *   `records.length + unrecognized.length === total data rows`.
 *
 * The second rule from the same case: DO NOT ZERO OUT on a failed parse. `Number('27 ₾')` → NaN,
 * and a NaN coerced to zero is worse than a deletion: the row is in place, the value lies, and
 * nobody can notice.
 */

/**
 * Anything larger is almost certainly not a job-processing log but something else.
 *
 * ⚠ The name says "bytes", but `parseLog` measures STRING LENGTH (UTF-16 units).
 * For Cyrillic that is the same number, for emoji it is twice as many bytes.
 * Precision is not needed here: this is a fuse against "dropped the wrong file", not
 * quota accounting. What matters more is that the FILE size is checked BEFORE reading — see
 * `checkFileSize`: the limit inside `parseLog` fires only after the whole file is in
 * memory, i.e. after the very thing it is supposed to prevent.
 */
export const MAX_INPUT_BYTES = 20 * 1024 * 1024;

/**
 * Preliminary check BEFORE reading the file. Returns an error text or null.
 * Call it before FileReader: otherwise a gigabyte file first lands in the tab's
 * memory and only then gets rejected.
 */
export function checkFileSize(sizeBytes: number): string | null {
  if (sizeBytes <= MAX_INPUT_BYTES) return null;
  const mb = (sizeBytes / 1024 / 1024).toFixed(1);
  return (
    `Файл ${mb} МБ — больше предела ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} МБ. ` +
    `Для оценки параметров столько не нужно: возьмите выборку за представительный период.`
  );
}

/** Time unit of numeric timestamps: how to read them. */
export type TimeUnit = 'sec' | 'min' | 'hour' | 'ms';

const UNIT_TO_SEC: Record<TimeUnit, number> = { ms: 0.001, sec: 1, min: 60, hour: 3600 };

/* ────────────────────────── CSV ────────────────────────── */

/**
 * CSV parsing with quotes per RFC 4180: `""` inside quotes is an escaped quote,
 * a line break inside quotes does not split the record.
 *
 * The delimiter is detected from the first line. Russian Excel saves with `;` and a
 * decimal COMMA — the most common way to get "the file cannot be read".
 */
export function detectDelimiter(firstLine: string): string {
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = -1;
  for (const d of candidates) {
    // count only outside quotes
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i]!;
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count++;
    }
    if (count > bestCount) { bestCount = count; best = d; }
  }
  return best;
}

export function parseCsv(text: string, delimiter?: string): string[][] {
  return parseCsvReport(text, delimiter).rows;
}

/**
 * `parseCsvReport` (below) parses CSV and reports the rows it could not parse because of an unclosed quote. An
 * unclosed quote used to glue the WHOLE rest of the file into one cell — rows vanished silently. Now the line where
 * a quote did not close before the end of the file stays a single cell with its text and is flagged, and parsing
 * resumes from the next line. Properly closed multi-line quoted fields work as before.
 */
/** Limit of a multi-line field: beyond it the quote is treated as unclosed and rolled back at once (parsing stays linear). */
export const CSV_FIELD_MAX_LINES = 200;
export const CSV_FIELD_MAX_CHARS = 64 * 1024;

/**
 * `lines[k]` is the FILE line number (1-based) where record k starts (after a multi-line field the record number and
 * the line number diverge); `multiline` holds the indices of records with a multi-line field (the analyst inspects
 * them by eye: an unclosed quote that happened to close at a delimiter is indistinguishable from them).
 */
export function parseCsvReport(text: string, delimiter?: string): { rows: string[][]; broken: number[]; delimiter: string; lines: number[]; multiline: number[] } {
  // BOM: our own export writes it, and so do foreign exports
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstBreak = src.search(/\r?\n/);
  const delim = delimiter ?? detectDelimiter(firstBreak === -1 ? src : src.slice(0, firstBreak));

  const rows: string[][] = [];
  const broken: number[] = [];
  const lines: number[] = [];
  const multiline: number[] = [];
  /** current file line and the line where the record started */
  let curLine = 1;
  let rowStartLine = 1;
  /** the record contained a closed multi-line field */
  let rowMultiline = false;
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  /** the field has already started (a non-space or a closed quote) — a new quote inside it does not open quoting */
  let fieldStarted = false;
  let i = 0;
  let rowStart = 0;
  /** the quoted field swallowed a line break (legitimate for a multi-line field; otherwise an unclosed quote) */
  let quotedNewline = false;
  let quotedLines = 0;
  /** the line where the record started becomes one "broken" cell with its text; parsing resumes from the next physical line */
  const rollback = (): void => {
    const nl = src.indexOf('\n', rowStart);
    const end = nl === -1 ? src.length : nl;
    broken.push(rows.length);
    rows.push([src.slice(rowStart, end).replace(/\r$/, '')]);
    lines.push(rowStartLine);
    row = []; field = ''; inQuotes = false; fieldStarted = false; quotedNewline = false; quotedLines = 0; rowMultiline = false;
    i = nl === -1 ? src.length : nl + 1;
    rowStart = i;
    curLine = rowStartLine + 1;
    rowStartLine = curLine;
  };
  const pushRow = (): void => {
    if (rowMultiline) multiline.push(rows.length);
    rows.push(row);
    lines.push(rowStartLine);
    rowMultiline = false;
  };
  for (;;) {
    while (i < src.length) {
      const ch = src[i]!;
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          // the quote passed through a line break and closed NOT at a delimiter/end of line —
          // it is an unclosed quote that "ate" lines: roll back to the start of the record
          const next = src[i + 1];
          if (quotedNewline && next !== undefined && next !== delim && next !== '\r' && next !== '\n') { rollback(); continue; }
          if (quotedNewline) rowMultiline = true;
          inQuotes = false; quotedNewline = false; quotedLines = 0; i++; continue;
        }
        if (ch === '\n') {
          quotedNewline = true;
          if (++quotedLines > CSV_FIELD_MAX_LINES) { rollback(); continue; }
        }
        // the length limit applies only to a field that passed through a line break (a long single-line field works as before)
        if (quotedNewline && field.length > CSV_FIELD_MAX_CHARS) { rollback(); continue; }
        if (ch === '\n') curLine++;
        field += ch; i++; continue;
      }
      // RFC 4180: a quote opens a field ONLY at its start; in the middle of a field («Труба 5" сталь») it is a plain character.
      // Spaces BEFORE a quote do not make it "the middle of a field" (`1, 10, "Иванов, Петров"`)
      if (ch === '"' && !fieldStarted) { inQuotes = true; fieldStarted = true; field = ''; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; fieldStarted = false; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); pushRow(); row = []; field = ''; fieldStarted = false; i++; rowStart = i; curLine++; rowStartLine = curLine; continue; }
      field += ch; if (ch !== ' ' && ch !== '\t') fieldStarted = true; i++;
    }
    if (!inQuotes) break;
    // the quote did not close before the end of the file: the line where the record started is one cell with its text; restart after it
    rollback();
  }
  // tail without a trailing line break
  if (field.length > 0 || row.length > 0) { row.push(field); pushRow(); }
  return { rows, broken, delimiter: delim, lines, multiline };
}

/* ────────────────────── column matching ────────────────────── */

export type FieldName = 'id' | 'arrival' | 'start' | 'end' | 'node' | 'duration' | 'resource' | 'cls' | 'restored' | 'outcome';

/**
 * Header synonyms. The list is deliberately GENEROUS, but the matching result is
 * shown to the user for confirmation — whether we guessed right is their call.
 * A silently applied guess is the same whitelist, only worse: the error is
 * not visible at all.
 */
const SYNONYMS: Record<FieldName, readonly string[]> = {
  id: ['id', 'ид', 'номер', 'заявка', 'ticket', 'order', 'order_id', 'request_id', 'uid', 'key'],
  arrival: [
    'arrival', 'arrived', 'created', 'created_at', 'createdat', 'time_in', 'in', 'received',
    'поступление', 'поступила', 'создан', 'создана', 'дата создания', 'время поступления', 'приход',
  ],
  start: [
    'start', 'started', 'started_at', 'begin', 'service_start', 'taken', 'assigned',
    'начало', 'начата', 'взято в работу', 'взят в работу', 'старт',
  ],
  end: [
    'end', 'ended', 'finished', 'finished_at', 'completed', 'completed_at', 'closed', 'closed_at',
    'time_out', 'out', 'done', 'finish', 'finish_time',
    'конец', 'завершение', 'завершена', 'завершено', 'закрыта', 'закрыто', 'выполнено', 'финиш',
  ],
  /**
   * ⚠ The word `resource` is deliberately NOT here; it belongs to the performer. In an event log
   * (XES) `org:resource` is WHO did the work, not WHERE it was done; while the synonym sat
   * with the node, a "resource" column of a CRM export turned manager names into
   * stage names, and the whole network was assembled by people instead of process stages.
   */
  node: ['node', 'station', 'stage', 'step', 'queue', 'operation', 'узел', 'станция', 'этап', 'операция', 'участок'],
  duration: [
    'duration', 'service_time', 'handling_time', 'elapsed', 'processing_time', 'time_spent',
    'длительность', 'время обработки', 'время обслуживания', 'затрачено',
  ],
  /**
   * Job class. Without "type": that word too often means something else (event type,
   * field type), and the column would silently turn the log into a split by a foreign attribute.
   * For the same reason there is no «категория» ("category") — a common name of a foreign attribute.
   */
  cls: ['class', 'case type', 'case_type', 'request type', 'класс', 'тип заявки', 'вид заявки'],
  resource: [
    'resource', 'org:resource', 'assignee', 'owner', 'agent', 'operator', 'performer', 'user',
    'responsible', 'manager', 'employee', 'staff', 'worker',
    'исполнитель', 'ответственный', 'менеджер', 'сотрудник', 'оператор', 'кто', 'автор',
  ],
  /**
   * Which times of the row are RESTORED (entered after the fact, a manual mark, an unknown start) rather than measured:
   * «поступление», «взято», «завершено» (arrival, start, end) separated by commas, or «да» (yes) for the whole row.
   * Such times do not enter measurements.
   */
  restored: ['restored', 'reconstructed', 'восстановлено'],
  /**
   * Outcome of the visit — empty / «выполнено» / done means the work was done; anything else (refusal, not done,
   * cancellation) means the visit ended without work: the waiting counts, the work does not. Without "status"/«статус» —
   * a common name of a foreign attribute.
   */
  outcome: ['outcome', 'исход'],
};

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[_\s-]+/g, ' ');
}

export interface ColumnMapping {
  /** field → column index */
  fields: Partial<Record<FieldName, number>>;
  /** columns that matched nothing: shown, not thrown away */
  unmapped: Array<{ index: number; title: string }>;
}

/**
 * Short synonyms ("in", "out", "id") take part ONLY in the exact pass.
 * Otherwise `'finish time'.includes('in')` would bind the end column to the
 * arrival field — and the whole import would silently turn upside down.
 */
const MIN_PARTIAL_LEN = 4;

export function mapColumns(header: readonly string[]): ColumnMapping {
  const fields: Partial<Record<FieldName, number>> = {};
  const taken = new Set<number>();
  // an exact match beats a substring match: the "end" column must not grab "weekend"
  for (const pass of ['exact', 'partial'] as const) {
    for (const [field, syns] of Object.entries(SYNONYMS) as Array<[FieldName, readonly string[]]>) {
      if (fields[field] !== undefined) continue;
      for (let i = 0; i < header.length; i++) {
        if (taken.has(i)) continue;
        const h = norm(header[i] ?? '');
        // synonyms are normalized by THE SAME rule as the header, otherwise
        // 'created_at' in the list would never match 'created at' from the file
        const hit = pass === 'exact'
          ? syns.some((s) => h === norm(s))
          : syns.some((s) => norm(s).length >= MIN_PARTIAL_LEN && h.includes(norm(s)));
        if (hit) { fields[field] = i; taken.add(i); break; }
      }
    }
  }
  const unmapped: Array<{ index: number; title: string }> = [];
  header.forEach((title, index) => {
    if (!taken.has(index)) unmapped.push({ index, title });
  });
  return { fields, unmapped };
}

/* ────────────────────────── time ────────────────────────── */

export type TimeMode = 'iso' | 'number';

/**
 * Timestamp → seconds. Returns `null` on failure — NOT zero and not NaN,
 * so that the caller has to handle the failure explicitly instead of silently
 * inheriting a corrupted number.
 *
 * Numeric timestamps: a decimal comma is allowed (Russian Excel); thousands-separator
 * spaces (including the non-breaking U+00A0 and the narrow U+202F inserted by
 * `toLocaleString`) are stripped.
 */
export function parseTimeValue(raw: string, mode: TimeMode, unit: TimeUnit = 'sec'): number | null {
  const s = raw.trim();
  if (s === '') return null;
  if (mode === 'iso') {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms / 1000 : null;
  }
  const cleaned = s.replace(/[\s  ]/g, '').replace(',', '.');
  if (!/^[+-]?\d*\.?\d+([eE][+-]?\d+)?$/.test(cleaned)) return null;
  const v = Number(cleaned);
  if (!Number.isFinite(v)) return null;
  return v * UNIT_TO_SEC[unit];
}

/** How to read timestamps in this file — decided from the data, not on faith. */
export function detectTimeMode(samples: readonly string[]): TimeMode | null {
  let iso = 0;
  let num = 0;
  for (const s of samples) {
    const t = s.trim();
    if (t === '') continue;
    if (parseTimeValue(t, 'number') !== null) num++;
    else if (parseTimeValue(t, 'iso') !== null) iso++;
  }
  if (iso === 0 && num === 0) return null;
  return iso > num ? 'iso' : 'number';
}

/* ────────────────────────── log parsing ────────────────────────── */

/** One parsed job. Times are in seconds from the file's common zero point. */
export interface LogRecord {
  id?: string;
  node: string;
  arrival: number;
  start?: number;
  end?: number;
  /**
   * SERVICE time τ: only from (end − start) or from a duration column.
   * It CANNOT be derived from (end − arrival) — that also contains the queue waiting.
   */
  service?: number;
  /**
   * Time IN SYSTEM W = end − arrival (waiting + service). A different quantity that
   * must not be confused with τ: τ goes into Kingman, W into Little's law. A file like
   * `created_at,closed_at` gives ONLY W, and pretending it is τ means
   * throwing away the whole queue and understating the utilization.
   */
  lead?: number;
  /**
   * WHO processed the job. Empty means the log has no performer; inventing an
   * "unknown employee" is not allowed: one nameless person for the whole file would look
   * like someone with monstrous multitasking and would lie exactly where the field
   * matters.
   */
  resource?: string;
  /** job class — if the log has such a column */
  cls?: string;
  /** the row started but did not finish within the window — right-censoring */
  censored: boolean;
  /** the "restored" column — which times are not measurements (as in the file) */
  restored?: string;
  /** the "outcome" column (as in the file) */
  outcome?: string;
}

export interface RejectedRow {
  /** line number in the file, 1-based, including the header — so that the user can find it */
  line: number;
  reason: string;
  raw: string;
}

export interface ParseLogResult {
  records: LogRecord[];
  /** everything that failed to parse: shown, not thrown away */
  unrecognized: RejectedRow[];
  mapping: ColumnMapping;
  header: string[];
  timeMode: TimeMode;
  /** total number of data rows (without the header); records + unrecognized must add up to it */
  totalRows: number;
  /** the absolute moment the zero is tied to (epoch seconds, if the time was ISO) */
  originSec: number;
  /** parsing warnings (unnamed columns) — shown, the input is still accepted */
  warnings: string[];
  /** file lines where a record with a multi-line field starts — to be inspected by eye */
  multilineLines: number[];
}

/**
 * Shape of a timestamp: digits → "9", words of 2+ letters → "a"; fractional seconds and the zone are not part of
 * the shape (their presence varies within exports). Values are checked against the shape that dominates the column
 * of this file, not against `Date.parse`.
 */
export function timeShape(raw: string): string {
  return raw.trim()
    .replace(/(\d{1,2}:\d{2}:\d{2})[.,]\d+/g, '$1')
    .replace(/(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i, '$1')
    .replace(/\d+/g, '9')
    .replace(/\p{L}{2,}/gu, 'a');
}

/** The dominant shape among the values (on a tie — the one seen first); no values — undefined. */
function dominantShape(cells: readonly string[]): { shape: string; count: number; total: number } | undefined {
  const by = new Map<string, number>();
  for (const c of cells) { const sh = timeShape(c); by.set(sh, (by.get(sh) ?? 0) + 1); }
  let best: string | undefined;
  for (const [sh, n] of by) if (best === undefined || n > by.get(best)!) best = sh;
  return best === undefined ? undefined : { shape: best, count: by.get(best)!, total: cells.length };
}

export interface ParseLogOptions {
  timeUnit?: TimeUnit;
  timeMode?: TimeMode;
  /** manual override of the column matching (the user corrected the guess) */
  fields?: Partial<Record<FieldName, number>>;
  delimiter?: string;
}

export class ImportError extends Error {}

export function parseLog(text: string, opts: ParseLogOptions = {}): ParseLogResult {
  // limit: otherwise the tab hangs silently and the user thinks they broke something
  if (text.length > MAX_INPUT_BYTES) {
    throw new ImportError(
      `Файл больше ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} МБ. ` +
      `Для оценки параметров столько не нужно — хватит выборки за представительный период.`,
    );
  }
  const { rows, broken, lines, multiline } = parseCsvReport(text, opts.delimiter);
  if (rows.length < 2) throw new ImportError('В файле нет строк данных — только заголовок или пусто.');
  if (broken.includes(0)) throw new ImportError('Заголовок не разобрался: в нём незакрытая кавычка.');
  const brokenRows = new Set(broken);

  const header = rows[0]!.map((h) => h.trim());
  const auto = mapColumns(header);
  const fields = { ...auto.fields, ...(opts.fields ?? {}) };
  const mapping: ColumnMapping = { fields, unmapped: auto.unmapped };

  if (fields.arrival === undefined) {
    throw new ImportError(
      `Не нашлась колонка времени поступления. Есть колонки: ${header.join(', ')}. ` +
      `Укажите её вручную — без момента поступления интенсивность потока не считается.`,
    );
  }

  const dataRows = rows.slice(1);
  const arrivalCol = fields.arrival;
  const timeMode = opts.timeMode
    ?? detectTimeMode(dataRows.slice(0, 200).map((r) => r[arrivalCol] ?? ''))
    ?? 'number';
  const unit = opts.timeUnit ?? 'sec';

  const records: LogRecord[] = [];
  const unrecognized: RejectedRow[] = [];
  const warnings: string[] = [];

  // a column to the right of the header that is FILLED in most rows is unnamed: its cells are ignored, with a
  // warning. A value there in isolated rows is a column shift: the row goes to unrecognized (counting a column by
  // the delimiter alone — Excel and trailing "," — would accept a shifted row with someone else's id/performer; a loud
  // row rejection beats silent corruption). A delimiter-only column without values gets a hint in the reason.
  const width = (r: readonly string[]): number => { let w = r.length; while (w > 0 && r[w - 1]!.trim() === '') w--; return w; };
  const live = dataRows.filter((r, idx) => !brokenRows.has(idx + 1) && !r.every((c) => c.trim() === ''));
  let k = 0;
  while (live.filter((r) => width(r) > header.length + k).length * 2 > live.length) k++;
  const allowed = header.length + k;
  if (k > 0) warnings.push(`справа от колонки «${header[header.length - 1] ?? ''}» безымянн${k === 1 ? 'ая колонка' : `ые колонки (${k})`}: значения есть в большинстве строк — проигнорирован${k === 1 ? 'а' : 'ы'} (или разделитель внутри поля в большинстве строк — проверьте)`);
  /** a column without a header physically exists in most rows (Excel, trailing delimiter) but is rarely filled */
  const sparseUnnamed = live.filter((r) => r.length > allowed).length * 2 > live.length;
  // in an export where most rows physically have more cells than the header (Excel writes the delimiters of the
  // whole range), a row with even more cells is a shift, even if the extra cell is empty («Приёмка, сверка,»).
  // In a file without such a tail an empty extra cell in an isolated row is still not a shift (debatable:
  // this protects a trailing delimiter)
  const physBy = new Map<number, number>();
  for (const r of live) physBy.set(r.length, (physBy.get(r.length) ?? 0) + 1);
  // a strict majority of rows, not the most frequent count (on a tie the rule is not applied)
  let physMode = header.length;
  for (const [n, c] of physBy) if (c * 2 > live.length) physMode = n;

  // the time shape is the one dominating the column of this file (not Date.parse); numeric mode has a single shape
  const timeCols = ([['arrival', 'поступления'], ['start', 'начала'], ['end', 'завершения']] as const)
    .flatMap(([f, name]) => (fields[f] === undefined ? [] : [{ col: fields[f]!, name }]));
  const shapes = new Map<number, { shape: string; count: number; total: number }>();
  if (timeMode === 'iso') {
    for (const { col } of timeCols) {
      // only cells that read as a time get a vote — placeholders ("NULL", "—") do not define the shape
      const d = dominantShape(live.map((r) => r[col] ?? '').filter((c) => c.trim() !== '' && parseTimeValue(c, 'iso') !== null));
      if (d !== undefined) shapes.set(col, d);
    }
  }

  let shapeRejected = 0;

  const readTime = (r: readonly string[], col: number | undefined): number | null | undefined => {
    if (col === undefined) return undefined; // the column does not exist at all — not a row error
    const cell = r[col];
    if (cell === undefined || cell.trim() === '') return null; // empty — a missing value
    return parseTimeValue(cell, timeMode, unit);
  };

  dataRows.forEach((r, idx) => {
    // the FILE line where the record starts (after a multi-line field the record number lags behind it)
    const line = lines[idx + 1] ?? idx + 2;
    const raw = r.join(' | ');
    // a completely empty row is neither data nor a loss
    if (r.every((c) => c.trim() === '')) return;
    if (brokenRows.has(idx + 1)) {
      unrecognized.push({ line, reason: 'незакрытая кавычка — строка не разобрана (остальные строки целы)', raw });
      return;
    }
    // more cells than header columns and the extra ones are not empty — the columns have shifted
    if (width(r) > allowed || (physMode > allowed && r.length > physMode)) {
      unrecognized.push({
        line,
        reason: `${r.length} ячеек при ${allowed} колонках — колонки сдвинулись (кавычка или разделитель внутри поля?)`
          + (width(r) <= allowed ? ` (у большинства строк ячеек ${physMode}; лишняя пуста — проверьте строку)` : '')
          + (sparseUnnamed && width(r) > allowed ? '; или это колонка без заголовка, заполненная лишь в части строк — дайте ей заголовок' : ''),
        raw,
      });
      return;
    }
    for (const { col, name } of timeCols) {
      const d = shapes.get(col);
      const cell = (r[col] ?? '').trim();
      if (d === undefined || cell === '' || parseTimeValue(cell, 'iso') === null || timeShape(cell) === d.shape) continue;
      unrecognized.push({ line, reason: `время ${name} «${cell}» не той формы, что у большинства в колонке («${d.shape}», ${d.count} из ${d.total}) — возможна склейка строк кавычкой`, raw });
      shapeRejected++;
      return;
    }

    const arrival = readTime(r, arrivalCol);
    if (arrival === null || arrival === undefined || !Number.isFinite(arrival)) {
      unrecognized.push({ line, reason: `не разобралось время поступления: «${r[arrivalCol] ?? ''}»`, raw });
      return;
    }

    const start = readTime(r, fields.start);
    const end = readTime(r, fields.end);
    // the column exists and the value is non-empty but failed to parse → this is a LOSS, not "never mind"
    if (fields.start !== undefined && start === null && (r[fields.start] ?? '').trim() !== '') {
      unrecognized.push({ line, reason: `не разобралось время начала: «${r[fields.start]}»`, raw });
      return;
    }
    if (fields.end !== undefined && end === null && (r[fields.end] ?? '').trim() !== '') {
      unrecognized.push({ line, reason: `не разобралось время завершения: «${r[fields.end]}»`, raw });
      return;
    }

    let service: number | undefined;
    if (fields.duration !== undefined) {
      const cell = (r[fields.duration] ?? '').trim();
      if (cell !== '') {
        const d = parseTimeValue(cell, 'number', unit);
        if (d === null) {
          unrecognized.push({ line, reason: `не разобралась длительность: «${cell}»`, raw });
          return;
        }
        service = d;
      }
    }
    if (service === undefined && typeof start === 'number' && typeof end === 'number') {
      const d = end - start;
      if (d < 0) {
        unrecognized.push({ line, reason: `завершение раньше начала (${d.toFixed(3)})`, raw });
        return;
      }
      service = d;
    }

    const nodeCell = fields.node !== undefined ? (r[fields.node] ?? '').trim() : '';
    const resCell = fields.resource !== undefined ? (r[fields.resource] ?? '').trim() : '';
    const clsCell = fields.cls !== undefined ? (r[fields.cls] ?? '').trim() : '';
    const restCell = fields.restored !== undefined ? (r[fields.restored] ?? '').trim() : '';
    const outCell = fields.outcome !== undefined ? (r[fields.outcome] ?? '').trim() : '';
    records.push({
      ...(fields.id !== undefined && (r[fields.id] ?? '').trim() !== '' ? { id: r[fields.id]!.trim() } : {}),
      node: nodeCell === '' ? 'ВСЯ СИСТЕМА' : nodeCell,
      ...(resCell === '' ? {} : { resource: resCell }),
      ...(clsCell === '' ? {} : { cls: clsCell }),
      arrival,
      ...(typeof start === 'number' ? { start } : {}),
      ...(typeof end === 'number' ? { end } : {}),
      ...(service !== undefined ? { service } : {}),
      ...(typeof end === 'number' ? { lead: end - arrival } : {}),
      // started but not finished — right-censoring (see checkCensoring)
      censored: typeof start === 'number' && typeof end !== 'number',
      ...(restCell === '' ? {} : { restored: restCell }),
      ...(outCell === '' ? {} : { outcome: outCell }),
    });
  });

  const totalRows = dataRows.filter((r) => !r.every((c) => c.trim() === '')).length;

  // common zero: the earliest arrival. Absolute epoch timestamps are inconvenient and
  // lose precision in floats, so we shift — but remember by how much.
  // A loop, not a spread: `Math.min(...arr)` expands the array into arguments
  // and throws RangeError "Maximum call stack size exceeded" on a log of ~120k rows.
  // The same trap was already hit in queues.ts — here it is more dangerous because
  // real exports do run to hundreds of thousands of rows.
  let originSec = 0;
  if (records.length > 0) {
    originSec = records[0]!.arrival;
    for (const r of records) if (r.arrival < originSec) originSec = r.arrival;
  }
  for (const rec of records) {
    rec.arrival -= originSec;
    if (rec.start !== undefined) rec.start -= originSec;
    if (rec.end !== undefined) rec.end -= originSec;
  }

  // a noticeable share of rows rejected by shape points to mixed formats rather than glued rows: say it loudly, in one general warning
  if (shapeRejected > 0 && shapeRejected > 0.05 * live.length) {
    warnings.push(`по форме времени отброшено ${shapeRejected} из ${live.length} строк — похоже, в файле смешаны форматы времени (например «T» и пробел); проверьте нераспознанные`);
  }
  const multilineLines = multiline.filter((x) => x > 0).map((x) => lines[x] ?? x + 1);
  return { records, unrecognized, mapping, header, timeMode, totalRows, originSec, warnings, multilineLines };
}
