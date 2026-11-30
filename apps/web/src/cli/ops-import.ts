/**
 * `ops import` — raw client export → generic event journal (CSV, read by ops discover / log / backtest /
 * calibrate-journal) + a quality report as an envelope.
 *
 *   ops import <export> --adapter rentprog|csv [--map <mapping.json>] [--tz zone] [--spans] --out <journal.csv> [--report <report.json>|-]
 *
 * csv — generic CSV with a mapping from a config (clinic, car service, warehouse…; `--map` is required); rentprog —
 * JSON of an all_bookings response, default mapping `RENTPROG_MAPPING` (`--map` replaces it entirely). On refusal
 * (complete ambiguity, not a single event) the journal is NOT written and the envelope is `refused`.
 *
 * `--spans` (= `"spans": true` in the mapping) — milestone mode for exports with only stage timestamps: the step time
 * is the time between marks, waiting included (see `ImportMapping.spans`). The report also carries jobs per day and
 * per weekday (`report.daily`), counted from the data.
 */
import { tr } from '@ops/core';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { csvTable, dailyCounts, importEvents, ImportRefusal, validateMapping, type DailyCounts, type ImportMapping, type ImportReport, type SourceTable } from '../logic/import-adapters.js';
import { rentprogTable, RENTPROG_MAPPING } from '../logic/import-rentprog.js';
import { MAX_INPUT_BYTES } from '../logic/import-log.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc } from './envelope.js';
import { outPathError, writeAtomic } from './ops-run.js';
import { emitDoc, samePath, verifyBotJournal, lifecycles, botEvents } from './ops-calibrate-journal.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';

export const importUsage = (): string => tr('usage: ops import <выгрузка> --adapter rentprog|csv|bot [--map <маппинг.json>] [--tz UTC|+04:00|Europe/Moscow] [--spans] --out <журнал.csv> [--report <отчёт.json>|-]',
  'usage: ops import <export> --adapter rentprog|csv|bot [--map <mapping.json>] [--tz UTC|+04:00|Europe/Moscow] [--spans] --out <journal.csv> [--report <report.json>|-]');
export const ADAPTERS = ['rentprog', 'csv', 'bot'] as const; // bot — the shift-bot journal (JSONL)
export type AdapterId = typeof ADAPTERS[number];

interface ImportArgs { source: string; adapter: AdapterId; map?: string; tz?: string; spans?: boolean; out: string; report: string }

export function parseImportArgs(argv: readonly string[]): { ok: true; a: ImportArgs } | { ok: false; error: string } {
  const pos: string[] = [];
  const seen = new Set<string>();
  const v: Record<string, string> = {};
  let spans = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    if (a === '--spans') { if (spans) return { ok: false, error: tr('флаг --spans повторён', 'flag --spans repeated') }; spans = true; continue; }
    if (!['--adapter', '--map', '--tz', '--out', '--report'].includes(a)) return { ok: false, error: tr(`неизвестный флаг ${a}`, `unknown flag ${a}`) };
    if (seen.has(a)) return { ok: false, error: tr(`флаг ${a} повторён`, `flag ${a} repeated`) };
    seen.add(a);
    const x = argv[i + 1];
    if (x === undefined || (x.startsWith('--') && x !== '-')) return { ok: false, error: tr(`${a}: нужно значение`, `${a}: a value is needed`) };
    v[a] = x; i++;
  }
  if (pos.length !== 1) return { ok: false, error: tr(`нужна ровно одна выгрузка, получено ${pos.length}`, `exactly one export is needed, got ${pos.length}`) };
  const adapter = v['--adapter'];
  if (adapter === undefined) return { ok: false, error: tr(`нужен --adapter (${ADAPTERS.join(' | ')}): формат выгрузки не угадывается`, `--adapter is needed (${ADAPTERS.join(' | ')}): the export format is not guessed`) };
  if (!(ADAPTERS as readonly string[]).includes(adapter)) return { ok: false, error: tr(`--adapter: ${ADAPTERS.join(' | ')}, получено «${adapter}»`, `--adapter: ${ADAPTERS.join(' | ')}, got "${adapter}"`) };
  if (adapter === 'bot' && v['--map'] !== undefined) return { ok: false, error: tr('--adapter bot: --map не нужен — вид задачи бота и есть этап журнала', '--adapter bot: --map is not needed; the bot task kind is the journal stage') };
  if (adapter === 'bot' && v['--tz'] !== undefined) return { ok: false, error: tr('--adapter bot: --tz не нужен — метки бота уже абсолютные (секунды эпохи)', '--adapter bot: --tz is not needed; the bot timestamps are already absolute (epoch seconds)') };
  if (spans && adapter === 'bot') return { ok: false, error: tr('--adapter bot: --spans не нужен — у бота есть время взятия', '--adapter bot: --spans is not needed; the bot has the take time') };
  if (adapter === 'csv' && v['--map'] === undefined) return { ok: false, error: tr('--adapter csv: нужен --map <маппинг.json> — какое поле что значит, не угадывается', '--adapter csv: --map <mapping.json> is needed; which field means what is not guessed') };
  const out = v['--out'];
  if (out === undefined || out === '-') return { ok: false, error: tr('нужен --out <журнал.csv> (файл; отчёт — конвертом в stdout или --report)', '--out <journal.csv> is needed (a file; the report goes as an envelope to stdout or --report)') };
  const src = pos[0]!;
  for (const [name, p] of [['--out', out], ['--report', v['--report']]] as const) {
    if (p === undefined || p === '-') continue;
    if (samePath(p, src)) return { ok: false, error: tr(`${name} совпадает с выгрузкой — исходные данные не перезаписываются`, `${name} is the same as the export; the source data is not overwritten`) };
    if (v['--map'] !== undefined && samePath(p, v['--map'])) return { ok: false, error: tr(`${name} совпадает с маппингом`, `${name} is the same as the mapping`) };
  }
  if (v['--report'] !== undefined && v['--report'] !== '-' && samePath(v['--report'], out)) return { ok: false, error: tr('--report совпадает с --out', '--report is the same as --out') };
  return { ok: true, a: { source: src, adapter: adapter as AdapterId, ...(v['--map'] !== undefined ? { map: v['--map'] } : {}), ...(v['--tz'] !== undefined ? { tz: v['--tz'] } : {}), ...(spans ? { spans } : {}), out, report: v['--report'] ?? '-' } };
}

export interface ImportResultDoc { report: ImportReport; journal: string; next: string }

/** Pure part: texts → envelope and journal (no files). */
export function importApply(sourceText: string, mapText: string | undefined, a: { adapter: AdapterId; tz?: string; spans?: boolean; journalName: string }): { doc: OpsDoc<ImportResultDoc>; csv?: string } {
  const meta = opsMeta('import', { adapter: a.adapter });
  if (a.adapter === 'bot') return botImport(sourceText, a.journalName, meta);
  try {
    let mapping: ImportMapping;
    if (mapText !== undefined) {
      let raw: unknown;
      try { raw = JSON.parse(mapText.charCodeAt(0) === 0xfeff ? mapText.slice(1) : mapText); } catch (e) { throw new ImportRefusal([tr(`маппинг — не JSON: ${e instanceof Error ? e.message : String(e)}`, `the mapping is not JSON: ${e instanceof Error ? e.message : String(e)}`)]); }
      mapping = validateMapping(raw);
    } else mapping = RENTPROG_MAPPING;
    const table: SourceTable = a.adapter === 'rentprog' ? rentprogTable(sourceText) : csvTable(sourceText);
    const r = importEvents(table, mapping, { adapter: a.adapter, ...(a.tz !== undefined ? { tz: a.tz } : {}), ...(a.spans === true ? { spans: true } : {}) });
    const rep = r.report;
    const warns = [
      ...rep.warnings.map((w) => warnIssue('E_IMPORT', w)),
      ...rep.rejected.map((x) => warnIssue('E_IMPORT_REJECT', tr(`отброшено ${x.n} (${x.code}): ${x.examples[0]!.text} — строка ${x.examples[0]!.line}${x.n > 1 ? ' и др.' : ''}`, `rejected ${x.n} (${x.code}): ${x.examples[0]!.text}, row ${x.examples[0]!.line}${x.n > 1 ? ' and others' : ''}`))),
      ...rep.questions.map((q) => warnIssue('E_IMPORT_QUESTION', q)),
    ];
    return {
      doc: envelope('ok', meta, [], warns, { report: rep, journal: a.journalName, next: `ops discover ${a.journalName} --out ${tr('<черновик.json>', '<draft.json>')} --holdout${discoverTz(rep.tz.applied)}` }),
      csv: r.csv,
    };
  } catch (e) {
    if (!(e instanceof ImportRefusal)) throw e;
    return { doc: envelope('refused', meta, e.reasons.map((x) => issue('E_IMPORT', x))) };
  }
}

/**
 * Shift-bot journal → generic event journal along the same path as `calibrate-journal --events-out` (the chain is
 * verified, task cycles → visits, "restored" where birth or take is not visible); the report has the same
 * ImportReport form as for other adapters: one input, one quality report. A broken chain or empty input is refused.
 */
export function botImport(text: string, journalName: string, meta: ReturnType<typeof opsMeta>): { doc: OpsDoc<ImportResultDoc>; csv?: string } {
  const chain = verifyBotJournal(text);
  if (!chain.ok) return { doc: envelope('refused', meta, [issue('E_IMPORT', tr(`цепочка журнала бота битая: строка ${chain.line} — ${chain.why}; журнал изменён, обрезан или склеен`, `the bot journal chain is broken: line ${chain.line}: ${chain.why}; the journal was changed, cut or glued`))]) };
  if (chain.records.length === 0) return { doc: envelope('refused', meta, [issue('E_IMPORT', tr('журнал бота пуст — событий нет (пустая выгрузка не затирает журнал)', 'the bot journal is empty: no events (an empty export does not overwrite the journal)'))]) };
  const { cycles, reused, anchorSeen } = lifecycles(chain.records);
  const events: JEvent[] = botEvents(cycles);
  if (events.length === 0) return { doc: envelope('refused', meta, [issue('E_IMPORT', tr(`в журнале бота ${chain.records.length} записей, но ни одного цикла задачи — событий нет`, `the bot journal has ${chain.records.length} records but no task cycle: no events`))]) };
  const iso = (t: number): string => new Date(Math.round(t * 1000)).toISOString();
  let t0 = Infinity; let t1 = -Infinity; // no spread (RangeError on large journals)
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
    ...((): { daily?: DailyCounts } => { const d = dailyCounts(events, 'UTC'); return d !== undefined ? { daily: d } : {}; })(),
    assumptions: [
      tr('журнал бота: этап — вид задачи, поступление — рождение цикла, взято — первая traveling/started, завершено — закрытие; работа — за вычетом пауз', 'bot journal: stage = task kind, arrival = cycle birth, taken = first traveling/started, finished = closing; work = minus pauses'),
      ...(restored.arrival + restored.start > 0 ? [tr(`восстановлено (не замер): поступление у ${restored.arrival}, взятие у ${restored.start} визитов — рождение или взятие не видно в журнале; помечено в колонке «восстановлено»`, `restored (not measured): arrival for ${restored.arrival}, take for ${restored.start} visits; the birth or take is not visible in the journal; marked in the "восстановлено" (restored) column`)] : []),
    ],
    questions: [],
    warnings: [
      ...(chain.torn > 0 ? [tr(`оборванных строк, починенных ботом (journal_tail_repaired): ${chain.torn}`, `torn lines repaired by the bot (journal_tail_repaired): ${chain.torn}`)] : []),
      ...(reused > 0 ? [tr(`номер задачи переиспользован ботом: ${reused} — циклы помечены «номер#k»`, `task numbers reused by the bot: ${reused}; cycles are marked "number#k"`)] : []),
      ...(!anchorSeen && restored.arrival > 0 ? [tr('в журнале нет суточного якоря (anchor) — задачу, жившую до журнала, не отличить от новой: поступление у них восстановлено, ожидание не замер', 'the journal has no daily anchor: a task that lived before the journal cannot be told from a new one; their arrival is restored, waiting is not measured')] : []),
    ],
  };
  return { doc: envelope('ok', meta, [], report.warnings.map((w) => warnIssue('E_IMPORT', w)), { report, journal: journalName, next: `ops discover ${journalName} --out ${tr('<черновик.json>', '<draft.json>')} --holdout` }), csv: eventsCsv(events) };
}

/**
 * The journal is in UTC; discover computes the weekly rhythm with its --tz (hours from UTC). A whole offset is
 * suggested as a number, an IANA zone (DST) in words: one number for the whole journal is an assumption there.
 */
export function discoverTz(tz: string | null): string {
  if (tz === null) return '';
  const m = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(tz.trim());
  if (m === null) return /^(UTC|Z|GMT)$/i.test(tz.trim()) ? '' : tr(` --tz <часы от UTC для ${tz}>`, ` --tz <hours from UTC for ${tz}>`);
  const h = (m[1] === '-' ? -1 : 1) * (Number(m[2]) + Number(m[3] ?? 0) / 60);
  return h === 0 ? '' : ` --tz ${h}`;
}

/** the weekday code of report.daily (data, stays Russian in JSON) → an English word for the text */
const WD_EN: Record<string, string> = { пн: 'Mon', вт: 'Tue', ср: 'Wed', чт: 'Thu', пт: 'Fri', сб: 'Sat', вс: 'Sun' };
const wd = (w: string): string => WD_EN[w] ?? w;

/** jobs per weekday (and per day) for the text output — the numbers are those of `report.daily` */
export function dailyLines(d: DailyCounts): string[] {
  return [
    tr(`заявок по дням недели (${d.tz}; ${d.basis}): ${d.weekdays.map((w) => `${w.weekday} ${w.min === w.max ? w.min : `${w.min}–${w.max}`} (дней ${w.days}, в среднем ${w.mean})`).join('; ')}`,
      `items per weekday (${d.tz}; ${d.basis}): ${d.weekdays.map((w) => `${wd(w.weekday)} ${w.min === w.max ? w.min : `${w.min}–${w.max}`} (${w.days} days, mean ${w.mean})`).join('; ')}`),
    tr(`заявок по дням: ${d.days.map((x) => `${x.date.slice(5)} ${x.weekday} ${x.n}`).join(', ')}`, `items per day: ${d.days.map((x) => `${x.date.slice(5)} ${wd(x.weekday)} ${x.n}`).join(', ')}`),
  ];
}

const say = (r: ImportReport): string[] => {
  const out = [
    tr(`строк источника ${r.rows.total}: взято ${r.rows.used}, отброшено ${r.rows.rejected}, исключено правилами ${r.rows.excluded}`, `source rows ${r.rows.total}: used ${r.rows.used}, rejected ${r.rows.rejected}, excluded by rules ${r.rows.excluded}`),
    tr(`событий записано ${r.events.written} (заявок ${r.cases}${r.events.duplicates > 0 ? `; полных дублей убрано ${r.events.duplicates}` : ''})${r.period !== undefined ? `; ${r.period.from} … ${r.period.to}` : ''}`, `events written ${r.events.written} (items ${r.cases}${r.events.duplicates > 0 ? `; full duplicates removed ${r.events.duplicates}` : ''})${r.period !== undefined ? `; ${r.period.from} … ${r.period.to}` : ''}`),
    tr(`пояс: ${r.tz.applied ?? 'не задан'} — переведено ${r.tz.converted}, со своим поясом ${r.tz.ownOffset}`, `time zone: ${r.tz.applied ?? 'not set'}; converted ${r.tz.converted}, with their own zone ${r.tz.ownOffset}`),
    tr(`пусто у записанных: взято ${r.missing.start}, завершено ${r.missing.end}, исполнитель ${r.missing.by}, тип ${r.missing.cls}`, `empty among written: taken ${r.missing.start}, finished ${r.missing.end}, performer ${r.missing.by}, type ${r.missing.cls}`),
  ];
  for (const x of r.rejected) out.push(tr(`⚠ отброшено ${x.n} — ${x.code}: ${x.examples.map((e) => `стр. ${e.line}: ${e.text}`).join('; ')}`, `⚠ rejected ${x.n}, ${x.code}: ${x.examples.map((e) => `row ${e.line}: ${e.text}`).join('; ')}`));
  for (const x of r.excluded) out.push(tr(`исключено ${x.n}: ${x.reason}`, `excluded ${x.n}: ${x.reason}`));
  if (r.spans !== undefined) {
    const sk = Object.entries(r.spans.skipped);
    out.push(tr(`режим отметок: время шагов ${r.spans.steps.map((x) => `«${x}»`).join(', ')} — между отметками, ожидание включено (не чистая работа); шаг нулевой длины не пройден: ${sk.length > 0 ? sk.map(([k, n]) => `«${k}» ${n}`).join(', ') : 'нет'}; нулевой первый шаг оставлен: ${r.spans.entryZero}`, `milestone mode: the times of steps ${r.spans.steps.map((x) => `"${x}"`).join(', ')} are between marks, waiting included (not pure work); a zero-length step is not passed: ${sk.length > 0 ? sk.map(([k, n]) => `"${k}" ${n}`).join(', ') : 'none'}; zero-length first steps kept: ${r.spans.entryZero}`));
  }
  if (r.daily !== undefined) out.push(...dailyLines(r.daily));
  if (r.unusedColumns.length > 0) out.push(tr(`колонки не использованы: ${r.unusedColumns.map((c) => `«${c}»`).join(', ')}`, `columns not used: ${r.unusedColumns.map((c) => `"${c}"`).join(', ')}`));
  for (const x of r.assumptions) out.push(tr(`допущение: ${x}`, `assumption: ${x}`));
  for (const x of r.warnings) out.push(`⚠ ${x}`);
  for (const x of r.questions) out.push(`? ${x}`);
  return out;
};

export function opsImportMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parseImportArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${importUsage()}`); return emitDoc(envelope('error', opsMeta('import'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const a = p.a;
  for (const f of [a.out, a.report]) {
    const err = f === '-' ? null : outPathError(f);
    if (err !== null) return emitDoc(envelope('error', opsMeta('import'), [issue('E_ARGS', err)]), '-', log, stdout);
  }
  const texts: Array<string | undefined> = [];
  for (const f of [a.source, a.map]) {
    if (f === undefined) { texts.push(undefined); continue; }
    try {
      // size is checked BEFORE reading: a gigabyte file must not land in memory first
      if (statSync(f).size > MAX_INPUT_BYTES) return emitDoc(envelope('refused', opsMeta('import', { file: basename(f) }), [issue('E_IMPORT', tr(`файл «${basename(f)}» больше ${MAX_INPUT_BYTES / 1024 / 1024} МБ`, `file "${basename(f)}" larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB`))]), a.report, log, stdout);
      texts.push(readFileSync(f, 'utf-8'));
    } catch (e) {
      const why = (e as { code?: unknown }).code;
      return emitDoc(envelope('error', opsMeta('import', { file: basename(f) }), [issue('E_READ', tr(`файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(f)}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`))]), a.report, log, stdout);
    }
  }
  const r = importApply(texts[0]!, texts[1], { adapter: a.adapter, ...(a.tz !== undefined ? { tz: a.tz } : {}), ...(a.spans === true ? { spans: true } : {}), journalName: basename(a.out) });
  r.doc.meta = { ...r.doc.meta, file: basename(a.source), ...(a.map !== undefined ? { map: basename(a.map) } : {}), ...(a.spans === true ? { spans: true } : {}) };
  if (r.doc.result !== undefined) for (const l of say(r.doc.result.report)) log(`ops: ${l}`);
  if (r.csv !== undefined) {
    try { writeAtomic(a.out, r.csv); } catch (e) { log(tr(`ops: журнал не записан: ${e instanceof Error ? e.message : String(e)}`, `ops: the journal is not written: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
    log(tr(`ops: журнал событий → ${a.out}; дальше: ${r.doc.result!.next}`, `ops: event journal → ${a.out}; next: ${r.doc.result!.next}`));
  } else log(tr('ops: журнал не записан (отказ) — причины в конверте', 'ops: the journal is not written (refused); the reasons are in the envelope'));
  return emitDoc(r.doc, a.report, log, stdout);
}
