/**
 * Ф40 — разбор ЧУЖОГО лога: CSV пользователя → записи о заявках.
 *
 * Чистые функции, без DOM (симметрично `export-run.ts`, который CSV пишет).
 *
 * Главное правило модуля куплено чужой кровью (реестр правил, a cash-reconciliation case):
 * НЕРАСПОЗНАННОЕ НЕ ОТБРАСЫВАЕТСЯ МОЛЧА. Там `continue` на строке без поля тихо
 * стирал ₾27 бухгалтера, а зелёный тест «мусор и шапки не считаются» документировал
 * эту потерю как правильное поведение. Здесь всё, что не разобралось, возвращается
 * вторым списком с номером строки и причиной, и сумма обязана сходиться:
 *   `records.length + unrecognized.length === всего строк данных`.
 *
 * Второе правило оттуда же: НЕ ОБНУЛЯТЬ при неудачном парсе. `Number('27 ₾')` → NaN,
 * а NaN, приведённый к нулю, — хуже удаления: строка на месте, значение врёт, и
 * заметить это нельзя.
 */

/**
 * Больше — почти наверняка не лог обработки заявок, а что-то не то.
 *
 * ⚠ Имя говорит «байты», а `parseLog` меряет ДЛИНУ СТРОКИ (единицы UTF-16).
 * Для кириллицы это одно и то же число, для эмодзи — вдвое больше байт.
 * Точность здесь не нужна: это предохранитель от «уронил не тот файл», а не
 * учёт квоты. Важнее, что размер ФАЙЛА проверяется ДО чтения — см.
 * `checkFileSize`: лимит внутри `parseLog` срабатывает уже после того, как
 * файл целиком лежит в памяти, то есть после того, чего он должен не допустить.
 */
export const MAX_INPUT_BYTES = 20 * 1024 * 1024;

/**
 * Предварительная проверка ПЕРЕД чтением файла. Возвращает текст ошибки или null.
 * Вызывать до FileReader: иначе гигабайтный файл сначала окажется в памяти
 * вкладки и только потом будет отвергнут.
 */
export function checkFileSize(sizeBytes: number): string | null {
  if (sizeBytes <= MAX_INPUT_BYTES) return null;
  const mb = (sizeBytes / 1024 / 1024).toFixed(1);
  return (
    `Файл ${mb} МБ — больше предела ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} МБ. ` +
    `Для оценки параметров столько не нужно: возьмите выборку за представительный период.`
  );
}

/** Единица времени в числовых метках: как их читать. */
export type TimeUnit = 'sec' | 'min' | 'hour' | 'ms';

const UNIT_TO_SEC: Record<TimeUnit, number> = { ms: 0.001, sec: 1, min: 60, hour: 3600 };

/* ────────────────────────── CSV ────────────────────────── */

/**
 * Разбор CSV с кавычками по RFC 4180: `""` внутри кавычек — экранированная кавычка,
 * перевод строки внутри кавычек не разрывает запись.
 *
 * Разделитель определяется по первой строке. Русский Excel сохраняет с `;` и
 * десятичной ЗАПЯТОЙ — самый частый способ получить «файл не читается».
 */
export function detectDelimiter(firstLine: string): string {
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = -1;
  for (const d of candidates) {
    // считаем только вне кавычек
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
 * Разбор CSV + номера строк, не разобранных из-за незакрытой кавычки («всё или ничего» → локально, 01.10): раньше
 * незакрытая кавычка склеивала ВЕСЬ остаток файла в одну ячейку — строки пропадали молча. Теперь строка, в которой
 * кавычка не закрылась до конца файла, остаётся одной ячейкой с её текстом и помечается, разбор идёт со следующей.
 * Закрытые многострочные поля в кавычках — как прежде.
 */
/** Предел многострочного поля (ревью 01.10, 4-й раунд): больше — незакрытая кавычка, откат сразу (разбор линейный). */
export const CSV_FIELD_MAX_LINES = 200;
export const CSV_FIELD_MAX_CHARS = 64 * 1024;

/**
 * Владелец 01.10 (docs/plans/rationale-owner-answers-1001.md): `lines[k]` — номер строки ФАЙЛА (1-based), где
 * начинается запись k (после многострочного поля номер записи и строки расходятся); `multiline` — индексы записей с
 * многострочным полем (аналитик смотрит их глазами: незакрытая кавычка, закрывшаяся у разделителя, неотличима от них).
 */
export function parseCsvReport(text: string, delimiter?: string): { rows: string[][]; broken: number[]; delimiter: string; lines: number[]; multiline: number[] } {
  // BOM: наш собственный экспорт его ставит, чужие выгрузки — тоже
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstBreak = src.search(/\r?\n/);
  const delim = delimiter ?? detectDelimiter(firstBreak === -1 ? src : src.slice(0, firstBreak));

  const rows: string[][] = [];
  const broken: number[] = [];
  const lines: number[] = [];
  const multiline: number[] = [];
  /** текущая строка файла и строка, где началась запись */
  let curLine = 1;
  let rowStartLine = 1;
  /** в записи было закрытое многострочное поле */
  let rowMultiline = false;
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  /** поле уже началось (не-пробел или закрытая кавычка) — новая кавычка в нём не открывает кавычки */
  let fieldStarted = false;
  let i = 0;
  let rowStart = 0;
  /** поле в кавычках захватило перевод строки (законно — многострочное поле; иначе — незакрытая кавычка) */
  let quotedNewline = false;
  let quotedLines = 0;
  /** строка, где началась запись, — одна «битая» ячейка с её текстом; разбор — со следующей физической строки */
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
          // ревью 01.10 (3-й раунд): кавычка прошла через перевод строки и закрылась НЕ у разделителя/конца строки —
          // это незакрытая кавычка, «съевшая» строки: откат к началу записи
          const next = src[i + 1];
          if (quotedNewline && next !== undefined && next !== delim && next !== '\r' && next !== '\n') { rollback(); continue; }
          if (quotedNewline) rowMultiline = true;
          inQuotes = false; quotedNewline = false; quotedLines = 0; i++; continue;
        }
        if (ch === '\n') {
          quotedNewline = true;
          if (++quotedLines > CSV_FIELD_MAX_LINES) { rollback(); continue; }
        }
        // предел длины — только для поля, прошедшего через перевод строки (длинное однострочное поле — как прежде)
        if (quotedNewline && field.length > CSV_FIELD_MAX_CHARS) { rollback(); continue; }
        if (ch === '\n') curLine++;
        field += ch; i++; continue;
      }
      // RFC 4180 (ревью 01.10): кавычка открывает поле ТОЛЬКО в его начале; посреди поля («Труба 5" сталь») — символ
      // ревью 01.10 (2-й раунд): пробелы ДО кавычки не делают её «серединой поля» (`1, 10, "Иванов, Петров"`)
      if (ch === '"' && !fieldStarted) { inQuotes = true; fieldStarted = true; field = ''; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; fieldStarted = false; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); pushRow(); row = []; field = ''; fieldStarted = false; i++; rowStart = i; curLine++; rowStartLine = curLine; continue; }
      field += ch; if (ch !== ' ' && ch !== '\t') fieldStarted = true; i++;
    }
    if (!inQuotes) break;
    // кавычка не закрылась до конца файла: строка, где началась запись, — одна ячейка с её текстом; дальше — заново
    rollback();
  }
  // хвост без завершающего перевода строки
  if (field.length > 0 || row.length > 0) { row.push(field); pushRow(); }
  return { rows, broken, delimiter: delim, lines, multiline };
}

/* ────────────────────── сопоставление колонок ────────────────────── */

export type FieldName = 'id' | 'arrival' | 'start' | 'end' | 'node' | 'duration' | 'resource' | 'cls' | 'restored' | 'outcome';

/**
 * Синонимы заголовков. Список нарочно ЩЕДРЫЙ, но результат сопоставления
 * показывается пользователю на подтверждение — угадали мы или нет, решает он.
 * Молча применённое угадывание — это тот же белый список, только хуже: ошибка
 * не видна вообще.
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
   * ⚠ Ф50-Б0: слово `resource` УБРАНО отсюда и отдано исполнителю. В event-log
   * (XES) `org:resource` — это КТО сделал, а не ГДЕ сделано; пока синоним стоял
   * у узла, колонка «resource» из выгрузки CRM превращала имена менеджеров в
   * названия этапов, и вся сеть собиралась по людям вместо стадий процесса.
   */
  node: ['node', 'station', 'stage', 'step', 'queue', 'operation', 'узел', 'станция', 'этап', 'операция', 'участок'],
  duration: [
    'duration', 'service_time', 'handling_time', 'elapsed', 'processing_time', 'time_spent',
    'длительность', 'время обработки', 'время обслуживания', 'затрачено',
  ],
  /**
   * У10: тип заявки (класс). Без «type»: это слово слишком часто значит другое (тип события,
   * тип поля), и колонка молча превратила бы журнал в разрез по чужому признаку.
   */
  // ревью У10: без «категория» — частое имя чужого признака, молча ставший бы классом
  cls: ['class', 'case type', 'case_type', 'request type', 'класс', 'тип заявки', 'вид заявки'],
  resource: [
    'resource', 'org:resource', 'assignee', 'owner', 'agent', 'operator', 'performer', 'user',
    'responsible', 'manager', 'employee', 'staff', 'worker',
    'исполнитель', 'ответственный', 'менеджер', 'сотрудник', 'оператор', 'кто', 'автор',
  ],
  /**
   * Б-54: какие времена строки ВОССТАНОВЛЕНЫ (вписаны задним числом, ручная отметка, неизвестное начало), а не замерены:
   * «поступление», «взято», «завершено» через запятую или «да» — вся строка. Такие времена в замер не идут.
   */
  restored: ['restored', 'reconstructed', 'восстановлено'],
  /**
   * У-2: исход визита — пусто / «выполнено» / done — работа сделана; иное (отказ, не выполнено, отмена) — визит
   * закончился без работы: ожидание в счёт, работа нет. Без «status»/«статус» — частое имя чужого признака.
   */
  outcome: ['outcome', 'исход'],
};

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[_\s-]+/g, ' ');
}

export interface ColumnMapping {
  /** поле → индекс колонки */
  fields: Partial<Record<FieldName, number>>;
  /** колонки, которые ни к чему не привязались: показываются, а не выбрасываются */
  unmapped: Array<{ index: number; title: string }>;
}

/**
 * Короткие синонимы («in», «out», «id») участвуют ТОЛЬКО в точном проходе.
 * Иначе `'finish time'.includes('in')` привяжет колонку завершения к полю
 * поступления — и весь импорт молча перевернётся с ног на голову.
 */
const MIN_PARTIAL_LEN = 4;

export function mapColumns(header: readonly string[]): ColumnMapping {
  const fields: Partial<Record<FieldName, number>> = {};
  const taken = new Set<number>();
  // точное совпадение важнее вхождения: колонка «end» не должна утащить «weekend»
  for (const pass of ['exact', 'partial'] as const) {
    for (const [field, syns] of Object.entries(SYNONYMS) as Array<[FieldName, readonly string[]]>) {
      if (fields[field] !== undefined) continue;
      for (let i = 0; i < header.length; i++) {
        if (taken.has(i)) continue;
        const h = norm(header[i] ?? '');
        // синонимы нормализуем ТЕМ ЖЕ правилом, что и заголовок, иначе
        // 'created_at' в списке никогда не совпадёт с 'created at' из файла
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

/* ────────────────────────── время ────────────────────────── */

export type TimeMode = 'iso' | 'number';

/**
 * Метка времени → секунды. Возвращает `null` при неудаче — НЕ ноль и не NaN,
 * чтобы вызывающий был обязан обработать провал явно, а не унаследовать молча
 * испорченное число.
 *
 * Числовые метки: десятичная запятая допускается (русский Excel), пробелы-разделители
 * разрядов (в том числе неразрывный U+00A0 и узкий U+202F, которые вставляет
 * `toLocaleString`) вычищаются.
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

/** Как читать метки в этом файле — определяем по данным, а не по вере. */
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

/* ────────────────────────── разбор лога ────────────────────────── */

/** Одна разобранная заявка. Времена — в секундах от общей нулевой точки файла. */
export interface LogRecord {
  id?: string;
  node: string;
  arrival: number;
  start?: number;
  end?: number;
  /**
   * Время ОБСЛУЖИВАНИЯ τ: только из (end − start) или из колонки длительности.
   * Из (end − arrival) его вывести НЕЛЬЗЯ — там сидит ещё и ожидание в очереди.
   */
  service?: number;
  /**
   * Время В СИСТЕМЕ W = end − arrival (ожидание + обслуживание). Другая величина,
   * и путать их нельзя: τ идёт в Кингмана, W — в закон Литтла. Файл вида
   * `created_at,closed_at` даёт ТОЛЬКО W, и притвориться, что это τ, значит
   * выкинуть всю очередь и занизить загрузку.
   */
  lead?: number;
  /**
   * Ф50-Б0: КТО обрабатывал. Пусто — значит в логе исполнителя нет; выдумывать
   * «неизвестный сотрудник» нельзя: один безымянный на весь файл выглядел бы как
   * человек с чудовищной многозадачностью и врал бы ровно там, ради чего поле и
   * заводится.
   */
  resource?: string;
  /** У10: тип заявки (класс) — если в журнале есть такая колонка */
  cls?: string;
  /** строка началась, но не завершилась в окне — цензурирование справа */
  censored: boolean;
  /** Б-54: колонка «восстановлено» — какие времена не замер (как в файле) */
  restored?: string;
  /** У-2: колонка «исход» (как в файле) */
  outcome?: string;
}

export interface RejectedRow {
  /** номер строки в файле, 1-based, включая заголовок — чтобы пользователь её нашёл */
  line: number;
  reason: string;
  raw: string;
}

export interface ParseLogResult {
  records: LogRecord[];
  /** всё, что не разобралось: показывается, а не выбрасывается */
  unrecognized: RejectedRow[];
  mapping: ColumnMapping;
  header: string[];
  timeMode: TimeMode;
  /** общее число строк данных (без заголовка); records + unrecognized обязаны дать его */
  totalRows: number;
  /** к какому абсолютному моменту привязан ноль (секунды эпохи, если время было ISO) */
  originSec: number;
  /** владелец 01.10: предупреждения разбора (безымянные колонки) — показываются, вход принят */
  warnings: string[];
  /** владелец 01.10: строки файла, где начинается запись с многострочным полем, — посмотреть глазами */
  multilineLines: number[];
}

/**
 * Форма метки времени (владелец 01.10): цифры → «9», слова из 2+ букв → «a»; дробь секунд и пояс в форму не входят
 * (их наличие в выгрузках «плавает»). Сверка — с формой, преобладающей в колонке этого файла, а не `Date.parse`.
 */
export function timeShape(raw: string): string {
  return raw.trim()
    .replace(/(\d{1,2}:\d{2}:\d{2})[.,]\d+/g, '$1')
    .replace(/(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i, '$1')
    .replace(/\d+/g, '9')
    .replace(/\p{L}{2,}/gu, 'a');
}

/** Преобладающая форма среди значений (при равенстве — встреченная раньше); нет значений — undefined. */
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
  /** ручное переопределение сопоставления колонок (пользователь поправил догадку) */
  fields?: Partial<Record<FieldName, number>>;
  delimiter?: string;
}

export class ImportError extends Error {}

export function parseLog(text: string, opts: ParseLogOptions = {}): ParseLogResult {
  // лимит: иначе вкладка виснет молча, и пользователь думает, что сломался он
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

  // владелец 01.10: колонка справа от заголовка, ЗАПОЛНЕННАЯ в большинстве строк, — безымянная: её ячейки
  // игнорируются, предупреждение. Значение там в отдельных строках — сдвиг: строка в нераспознанные (ревью 01.10, 2-й
  // раунд: считать колонку по одному лишь разделителю — Excel и хвостовые «,» — значило принять сдвинутую строку с
  // чужими id/исполнителем; громкий отказ строки лучше тихой порчи). Колонка-разделитель без значений — подсказка в причине.
  const width = (r: readonly string[]): number => { let w = r.length; while (w > 0 && r[w - 1]!.trim() === '') w--; return w; };
  const live = dataRows.filter((r, idx) => !brokenRows.has(idx + 1) && !r.every((c) => c.trim() === ''));
  let k = 0;
  while (live.filter((r) => width(r) > header.length + k).length * 2 > live.length) k++;
  const allowed = header.length + k;
  if (k > 0) warnings.push(`справа от колонки «${header[header.length - 1] ?? ''}» безымянн${k === 1 ? 'ая колонка' : `ые колонки (${k})`}: значения есть в большинстве строк — проигнорирован${k === 1 ? 'а' : 'ы'} (или разделитель внутри поля в большинстве строк — проверьте)`);
  /** колонка без заголовка физически есть в большинстве строк (Excel, хвостовой разделитель), но заполнена редко */
  const sparseUnnamed = live.filter((r) => r.length > allowed).length * 2 > live.length;
  // ревью 01.10 (3-й раунд): выгрузка, где у большинства строк ячеек физически больше заголовка (Excel пишет
  // разделители всего диапазона), — строка, где ячеек ещё больше, — сдвиг, даже если лишняя ячейка пуста («Приёмка,
  // сверка,»). В файле без такого хвоста пустая лишняя ячейка в отдельной строке — по-прежнему не сдвиг (спорно: прежнее
  // ревью защищало хвостовой разделитель; вопрос владельцу)
  const physBy = new Map<number, number>();
  for (const r of live) physBy.set(r.length, (physBy.get(r.length) ?? 0) + 1);
  // ревью 01.10 (4-й раунд): строгое большинство строк, а не самое частое (ничья — правило не включается)
  let physMode = header.length;
  for (const [n, c] of physBy) if (c * 2 > live.length) physMode = n;

  // владелец 01.10: форма времени — преобладающая в колонке этого файла (не Date.parse); числовой режим — одна форма
  const timeCols = ([['arrival', 'поступления'], ['start', 'начала'], ['end', 'завершения']] as const)
    .flatMap(([f, name]) => (fields[f] === undefined ? [] : [{ col: fields[f]!, name }]));
  const shapes = new Map<number, { shape: string; count: number; total: number }>();
  if (timeMode === 'iso') {
    for (const { col } of timeCols) {
      // ревью 01.10 (2-й раунд): голосуют только ячейки, которые читаются как время — заглушки («NULL», «—») форму не задают
      const d = dominantShape(live.map((r) => r[col] ?? '').filter((c) => c.trim() !== '' && parseTimeValue(c, 'iso') !== null));
      if (d !== undefined) shapes.set(col, d);
    }
  }

  let shapeRejected = 0;

  const readTime = (r: readonly string[], col: number | undefined): number | null | undefined => {
    if (col === undefined) return undefined; // колонки нет вовсе — это не ошибка строки
    const cell = r[col];
    if (cell === undefined || cell.trim() === '') return null; // пусто — отсутствующее значение
    return parseTimeValue(cell, timeMode, unit);
  };

  dataRows.forEach((r, idx) => {
    // строка ФАЙЛА, где начинается запись (владелец 01.10; после многострочного поля номер записи от неё отстаёт)
    const line = lines[idx + 1] ?? idx + 2;
    const raw = r.join(' | ');
    // полностью пустая строка — не данные и не потеря
    if (r.every((c) => c.trim() === '')) return;
    if (brokenRows.has(idx + 1)) {
      unrecognized.push({ line, reason: 'незакрытая кавычка — строка не разобрана (остальные строки целы)', raw });
      return;
    }
    // ревью 01.10 (3-й раунд): ячеек больше, чем колонок заголовка, и лишние не пусты — колонки сдвинулись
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
    // колонка есть, значение непустое, но не разобралось → это ПОТЕРЯ, а не «ну и ладно»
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
      // начата, но не завершена — цензурирование справа (см. checkCensoring)
      censored: typeof start === 'number' && typeof end !== 'number',
      ...(restCell === '' ? {} : { restored: restCell }),
      ...(outCell === '' ? {} : { outcome: outCell }),
    });
  });

  const totalRows = dataRows.filter((r) => !r.every((c) => c.trim() === '')).length;

  // общий ноль: самое раннее поступление. Абсолютные метки эпохи неудобны и
  // теряют точность в float, поэтому сдвигаем — но запоминаем куда.
  // циклом, не через spread: `Math.min(...arr)` разворачивает массив в аргументы
  // и на логе от ~120k строк падает RangeError «Maximum call stack size exceeded».
  // Та же грабля уже ловилась в queues.ts:201 — здесь она опаснее, потому что
  // настоящие выгрузки как раз бывают в сотни тысяч строк.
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

  // ревью 01.10: заметная доля отброшенных по форме — скорее смешанные форматы, чем склейка: громко, общим предупреждением
  if (shapeRejected > 0 && shapeRejected > 0.05 * live.length) {
    warnings.push(`по форме времени отброшено ${shapeRejected} из ${live.length} строк — похоже, в файле смешаны форматы времени (например «T» и пробел); проверьте нераспознанные`);
  }
  const multilineLines = multiline.filter((x) => x > 0).map((x) => lines[x] ?? x + 1);
  return { records, unrecognized, mapping, header, timeMode, totalRows, originSec, warnings, multilineLines };
}
