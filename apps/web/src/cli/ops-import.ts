/**
 * U2-П5: `ops import` — сырая выгрузка клиента → общий журнал событий (CSV, его читают ops discover / log / backtest /
 * calibrate-journal) + отчёт о качестве конвертом.
 *
 *   ops import <выгрузка> --adapter rentprog|csv [--map <маппинг.json>] [--tz пояс] --out <журнал.csv> [--report <отчёт.json>|-]
 *
 * csv — общий CSV с маппингом из конфига (клиника, автосервис, склад…; `--map` обязателен); rentprog — JSON ответа
 * all_bookings, маппинг по умолчанию `RENTPROG_MAPPING` (`--map` заменяет его целиком). Отказ (неоднозначность целиком,
 * ни одного события) — журнал НЕ пишется, конверт `refused`.
 */
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { csvTable, importEvents, ImportRefusal, validateMapping, type ImportMapping, type ImportReport, type SourceTable } from '../logic/import-adapters.js';
import { rentprogTable, RENTPROG_MAPPING } from '../logic/import-rentprog.js';
import { MAX_INPUT_BYTES } from '../logic/import-log.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc } from './envelope.js';
import { outPathError, writeAtomic } from './ops-run.js';
import { emitDoc, samePath, verifyBotJournal, lifecycles, botEvents } from './ops-calibrate-journal.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js'; // U3-П5 (Б-783)

export const IMPORT_USAGE = 'usage: ops import <выгрузка> --adapter rentprog|csv|bot [--map <маппинг.json>] [--tz UTC|+04:00|Europe/Moscow] --out <журнал.csv> [--report <отчёт.json>|-]';
export const ADAPTERS = ['rentprog', 'csv', 'bot'] as const; // U3-П5 (Б-783): bot — журнал бота «Смена» (JSONL)
export type AdapterId = typeof ADAPTERS[number];

interface ImportArgs { source: string; adapter: AdapterId; map?: string; tz?: string; out: string; report: string }

export function parseImportArgs(argv: readonly string[]): { ok: true; a: ImportArgs } | { ok: false; error: string } {
  const pos: string[] = [];
  const seen = new Set<string>();
  const v: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    if (!['--adapter', '--map', '--tz', '--out', '--report'].includes(a)) return { ok: false, error: `неизвестный флаг ${a}` };
    if (seen.has(a)) return { ok: false, error: `флаг ${a} повторён` };
    seen.add(a);
    const x = argv[i + 1];
    if (x === undefined || (x.startsWith('--') && x !== '-')) return { ok: false, error: `${a}: нужно значение` };
    v[a] = x; i++;
  }
  if (pos.length !== 1) return { ok: false, error: `нужна ровно одна выгрузка, получено ${pos.length}` };
  const adapter = v['--adapter'];
  if (adapter === undefined) return { ok: false, error: `нужен --adapter (${ADAPTERS.join(' | ')}): формат выгрузки не угадывается` };
  if (!(ADAPTERS as readonly string[]).includes(adapter)) return { ok: false, error: `--adapter: ${ADAPTERS.join(' | ')}, получено «${adapter}»` };
  if (adapter === 'bot' && v['--map'] !== undefined) return { ok: false, error: '--adapter bot: --map не нужен — вид задачи бота и есть этап журнала' }; // U3-П5
  if (adapter === 'bot' && v['--tz'] !== undefined) return { ok: false, error: '--adapter bot: --tz не нужен — метки бота уже абсолютные (секунды эпохи)' }; // U3-П5
  if (adapter === 'csv' && v['--map'] === undefined) return { ok: false, error: '--adapter csv: нужен --map <маппинг.json> — какое поле что значит, не угадывается' };
  const out = v['--out'];
  if (out === undefined || out === '-') return { ok: false, error: 'нужен --out <журнал.csv> (файл; отчёт — конвертом в stdout или --report)' };
  const src = pos[0]!;
  for (const [name, p] of [['--out', out], ['--report', v['--report']]] as const) {
    if (p === undefined || p === '-') continue;
    if (samePath(p, src)) return { ok: false, error: `${name} совпадает с выгрузкой — исходные данные не перезаписываются` };
    if (v['--map'] !== undefined && samePath(p, v['--map'])) return { ok: false, error: `${name} совпадает с маппингом` };
  }
  if (v['--report'] !== undefined && v['--report'] !== '-' && samePath(v['--report'], out)) return { ok: false, error: '--report совпадает с --out' };
  return { ok: true, a: { source: src, adapter: adapter as AdapterId, ...(v['--map'] !== undefined ? { map: v['--map'] } : {}), ...(v['--tz'] !== undefined ? { tz: v['--tz'] } : {}), out, report: v['--report'] ?? '-' } };
}

export interface ImportResultDoc { report: ImportReport; journal: string; next: string }

/** Чистая часть: тексты → конверт и журнал (без файлов). */
export function importApply(sourceText: string, mapText: string | undefined, a: { adapter: AdapterId; tz?: string; journalName: string }): { doc: OpsDoc<ImportResultDoc>; csv?: string } {
  const meta = opsMeta('import', { adapter: a.adapter });
  if (a.adapter === 'bot') return botImport(sourceText, a.journalName, meta); // U3-П5 (Б-783)
  try {
    let mapping: ImportMapping;
    if (mapText !== undefined) {
      let raw: unknown;
      try { raw = JSON.parse(mapText.charCodeAt(0) === 0xfeff ? mapText.slice(1) : mapText); } catch (e) { throw new ImportRefusal([`маппинг — не JSON: ${e instanceof Error ? e.message : String(e)}`]); }
      mapping = validateMapping(raw);
    } else mapping = RENTPROG_MAPPING;
    const table: SourceTable = a.adapter === 'rentprog' ? rentprogTable(sourceText) : csvTable(sourceText);
    const r = importEvents(table, mapping, { adapter: a.adapter, ...(a.tz !== undefined ? { tz: a.tz } : {}) });
    const rep = r.report;
    const warns = [
      ...rep.warnings.map((w) => warnIssue('E_IMPORT', w)),
      ...rep.rejected.map((x) => warnIssue('E_IMPORT_REJECT', `отброшено ${x.n} (${x.code}): ${x.examples[0]!.text} — строка ${x.examples[0]!.line}${x.n > 1 ? ' и др.' : ''}`)),
      ...rep.questions.map((q) => warnIssue('E_IMPORT_QUESTION', q)),
    ];
    return {
      doc: envelope('ok', meta, [], warns, { report: rep, journal: a.journalName, next: `ops discover ${a.journalName} --out <черновик.json> --holdout${discoverTz(rep.tz.applied)}` }),
      csv: r.csv,
    };
  } catch (e) {
    if (!(e instanceof ImportRefusal)) throw e;
    return { doc: envelope('refused', meta, e.reasons.map((x) => issue('E_IMPORT', x))) };
  }
}

/**
 * U3-П5 (Б-783): журнал бота «Смена» → общий журнал событий тем же путём, что `calibrate-journal --events-out`
 * (цепочка проверяется, циклы задач → визиты, «восстановлено» — где рождение или взятие не видно), отчёт — та же
 * форма ImportReport, что у других адаптеров: один вход, один отчёт качества. Битая цепочка или пусто — отказ.
 */
export function botImport(text: string, journalName: string, meta: ReturnType<typeof opsMeta>): { doc: OpsDoc<ImportResultDoc>; csv?: string } {
  const chain = verifyBotJournal(text);
  if (!chain.ok) return { doc: envelope('refused', meta, [issue('E_IMPORT', `цепочка журнала бота битая: строка ${chain.line} — ${chain.why}; журнал изменён, обрезан или склеен`)]) };
  if (chain.records.length === 0) return { doc: envelope('refused', meta, [issue('E_IMPORT', 'журнал бота пуст — событий нет (пустая выгрузка не затирает журнал)')]) };
  const { cycles, reused, anchorSeen } = lifecycles(chain.records);
  const events: JEvent[] = botEvents(cycles);
  if (events.length === 0) return { doc: envelope('refused', meta, [issue('E_IMPORT', `в журнале бота ${chain.records.length} записей, но ни одного цикла задачи — событий нет`)]) };
  const iso = (t: number): string => new Date(Math.round(t * 1000)).toISOString();
  let t0 = Infinity; let t1 = -Infinity; // ревью: без spread (RangeError на больших журналах)
  for (const r of chain.records) if (Number.isFinite(r.ts)) { t0 = Math.min(t0, r.ts); t1 = Math.max(t1, r.ts); }
  const restored = { arrival: events.filter((e) => e.restored?.includes('arrival')).length, start: events.filter((e) => e.restored?.includes('start')).length };
  const report: ImportReport = {
    adapter: 'bot',
    rows: { total: chain.records.length, used: chain.records.length, rejected: 0, excluded: 0 },
    events: { built: events.length, duplicates: 0, written: events.length },
    cases: new Set(events.map((e) => e.case)).size,
    rejected: [], excluded: [],
    missing: { start: events.filter((e) => e.start === undefined).length, end: events.filter((e) => e.end === undefined).length, by: events.filter((e) => e.by === undefined).length, cls: events.length, endNotFact: 0 },
    tz: { applied: 'UTC', ownOffset: 0, converted: 0 },
    ...(t0 <= t1 ? { period: { from: iso(t0), to: iso(t1) } } : {}),
    unusedColumns: [],
    assumptions: [
      'журнал бота: этап — вид задачи, поступление — рождение цикла, взято — первая traveling/started, завершено — закрытие; работа — за вычетом пауз',
      ...(restored.arrival + restored.start > 0 ? [`восстановлено (не замер): поступление у ${restored.arrival}, взятие у ${restored.start} визитов — рождение или взятие не видно в журнале; помечено в колонке «восстановлено»`] : []),
    ],
    questions: [],
    warnings: [
      ...(chain.torn > 0 ? [`оборванных строк, починенных ботом (journal_tail_repaired): ${chain.torn}`] : []),
      ...(reused > 0 ? [`номер задачи переиспользован ботом: ${reused} — циклы помечены «номер#k»`] : []),
      ...(!anchorSeen && restored.arrival > 0 ? ['в журнале нет суточного якоря (anchor) — задачу, жившую до журнала, не отличить от новой: поступление у них восстановлено, ожидание не замер'] : []),
    ],
  };
  return { doc: envelope('ok', meta, [], report.warnings.map((w) => warnIssue('E_IMPORT', w)), { report, journal: journalName, next: `ops discover ${journalName} --out <черновик.json> --holdout` }), csv: eventsCsv(events) };
}

/**
 * Журнал — в UTC; ритм недели у discover считается по его --tz (часы от UTC). Целый сдвиг — подсказываем числом,
 * пояс IANA (летнее время) — словами: одно число на весь журнал тут допущение.
 */
export function discoverTz(tz: string | null): string {
  if (tz === null) return '';
  const m = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(tz.trim());
  if (m === null) return /^(UTC|Z|GMT)$/i.test(tz.trim()) ? '' : ` --tz <часы от UTC для ${tz}>`;
  const h = (m[1] === '-' ? -1 : 1) * (Number(m[2]) + Number(m[3] ?? 0) / 60);
  return h === 0 ? '' : ` --tz ${h}`;
}

const say = (r: ImportReport): string[] => {
  const out = [
    `строк источника ${r.rows.total}: взято ${r.rows.used}, отброшено ${r.rows.rejected}, исключено правилами ${r.rows.excluded}`,
    `событий записано ${r.events.written} (заявок ${r.cases}${r.events.duplicates > 0 ? `; полных дублей убрано ${r.events.duplicates}` : ''})${r.period !== undefined ? `; ${r.period.from} … ${r.period.to}` : ''}`,
    `пояс: ${r.tz.applied ?? 'не задан'} — переведено ${r.tz.converted}, со своим поясом ${r.tz.ownOffset}`,
    `пусто у записанных: взято ${r.missing.start}, завершено ${r.missing.end}, исполнитель ${r.missing.by}, тип ${r.missing.cls}`,
  ];
  for (const x of r.rejected) out.push(`⚠ отброшено ${x.n} — ${x.code}: ${x.examples.map((e) => `стр. ${e.line}: ${e.text}`).join('; ')}`);
  for (const x of r.excluded) out.push(`исключено ${x.n}: ${x.reason}`);
  if (r.unusedColumns.length > 0) out.push(`колонки не использованы: ${r.unusedColumns.map((c) => `«${c}»`).join(', ')}`);
  for (const x of r.assumptions) out.push(`допущение: ${x}`);
  for (const x of r.warnings) out.push(`⚠ ${x}`);
  for (const x of r.questions) out.push(`? ${x}`);
  return out;
};

export function opsImportMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parseImportArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${IMPORT_USAGE}`); return emitDoc(envelope('error', opsMeta('import'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const a = p.a;
  for (const f of [a.out, a.report]) {
    const err = f === '-' ? null : outPathError(f);
    if (err !== null) return emitDoc(envelope('error', opsMeta('import'), [issue('E_ARGS', err)]), '-', log, stdout);
  }
  const texts: Array<string | undefined> = [];
  for (const f of [a.source, a.map]) {
    if (f === undefined) { texts.push(undefined); continue; }
    try {
      // размер — ДО чтения: гигабайтный файл не должен сначала лечь в память
      if (statSync(f).size > MAX_INPUT_BYTES) return emitDoc(envelope('refused', opsMeta('import', { file: basename(f) }), [issue('E_IMPORT', `файл «${basename(f)}» больше ${MAX_INPUT_BYTES / 1024 / 1024} МБ`)]), a.report, log, stdout);
      texts.push(readFileSync(f, 'utf-8'));
    } catch (e) {
      const why = (e as { code?: unknown }).code;
      return emitDoc(envelope('error', opsMeta('import', { file: basename(f) }), [issue('E_READ', `файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.report, log, stdout);
    }
  }
  const r = importApply(texts[0]!, texts[1], { adapter: a.adapter, ...(a.tz !== undefined ? { tz: a.tz } : {}), journalName: basename(a.out) });
  r.doc.meta = { ...r.doc.meta, file: basename(a.source), ...(a.map !== undefined ? { map: basename(a.map) } : {}) };
  if (r.doc.result !== undefined) for (const l of say(r.doc.result.report)) log(`ops: ${l}`);
  if (r.csv !== undefined) {
    try { writeAtomic(a.out, r.csv); } catch (e) { log(`ops: журнал не записан: ${e instanceof Error ? e.message : String(e)}`); return 3; }
    log(`ops: журнал событий → ${a.out}; дальше: ${r.doc.result!.next}`);
  } else log('ops: журнал не записан (отказ) — причины в конверте');
  return emitDoc(r.doc, a.report, log, stdout);
}
