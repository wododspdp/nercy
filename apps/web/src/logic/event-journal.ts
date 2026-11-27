/**
 * У-2: ОБЩИЙ ЖУРНАЛ СОБЫТИЙ — один вход калибровки для любого бизнеса.
 *
 * Строка = визит заявки на шаг: `заявка, класс, этап, исполнитель, поступление, взято в работу, завершено, длительность,
 * исход, восстановлено`. Те же колонки читает разбор журнала (`parseLog`: ops log / discover / backtest) — журнал один.
 * Источники (бот «Смена», МИС клиники, POS ресторана, WMS склада, CRM) — АДАПТЕРЫ «свой формат → эти строки»; калибратор
 * один и про источник не знает.
 *
 *  - `длительность` (с) — работа без пауз, если источник паузы знает (Б-513); пусто — работа = завершено − взято;
 *  - `исход` — пусто / «выполнено» / done: работа сделана; иное (отказ, не выполнено, передано) — визит кончился без
 *    работы: ожидание в счёт, работа нет;
 *  - `восстановлено` (Б-54) — какие времена НЕ замер (вписаны задним числом, ручная отметка, начало до журнала):
 *    «поступление», «взято», «завершено» через запятую, «да» — все. Восстановленное время в замер не идёт; явно
 *    разрешённое (`withRestored`) — идёт, но число получает метку «условно · восстановлено», а не «замер».
 */
import { parseLog, type LogRecord } from './import-log.js';

export type TimeField = 'arrival' | 'start' | 'end';

export interface JEvent {
  case: string;
  cls?: string;
  step: string;
  by?: string;
  /** с: ISO-журнал — от эпохи; числовой — от нуля файла */
  arrival: number;
  start?: number;
  end?: number;
  /** работа без пауз, с (если источник их знает); нет — завершено − взято */
  workSec?: number;
  /** исход; нет — работа сделана */
  outcome?: string;
  /** какие времена восстановлены, а не замерены */
  restored?: TimeField[];
}

export const EVENT_COLUMNS = ['заявка', 'класс', 'этап', 'исполнитель', 'поступление', 'взято в работу', 'завершено', 'длительность', 'исход', 'восстановлено'] as const;
const WORD: Record<TimeField, string> = { arrival: 'поступление', start: 'взято', end: 'завершено' };
const DONE_WORDS = new Set(['', 'done', 'выполнено', 'выполнена', 'завершено', 'ok']);

/** исход «работа сделана»? */
export const isDone = (e: Pick<JEvent, 'outcome'>): boolean => e.outcome === undefined || DONE_WORDS.has(e.outcome.trim().toLowerCase());

/** «восстановлено» из файла → поля; неизвестное слово — вся строка (честно: не знаем, что именно не замер) */
export function parseRestored(cell: string): { fields: TimeField[]; unknown?: string } {
  const out = new Set<TimeField>();
  let unknown: string | undefined;
  for (const raw of cell.split(/[,;]/)) {
    const w = raw.trim().toLowerCase().replace(/ё/g, 'е');
    if (w === '') continue;
    if (w === 'поступление' || w === 'arrival') out.add('arrival');
    else if (w === 'взято' || w === 'взято в работу' || w === 'start') out.add('start');
    else if (w === 'завершено' || w === 'end') out.add('end');
    else if (w === 'да' || w === 'все' || w === 'yes' || w === 'all' || w === 'true') { out.add('arrival'); out.add('start'); out.add('end'); }
    else { unknown = raw.trim(); out.add('arrival'); out.add('start'); out.add('end'); }
  }
  return { fields: (['arrival', 'start', 'end'] as const).filter((f) => out.has(f)), ...(unknown !== undefined ? { unknown } : {}) };
}

const q = (s: string): string => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const iso = (sec: number | undefined): string => (sec === undefined ? '' : new Date(Math.round(sec * 1000)).toISOString());

/** События → CSV общего журнала (время ISO, длительность — секунды). */
export function eventsCsv(evs: readonly JEvent[]): string {
  const rows = [EVENT_COLUMNS.join(',')];
  for (const e of evs) {
    rows.push([
      q(e.case), q(e.cls ?? ''), q(e.step), q(e.by ?? ''), iso(e.arrival), iso(e.start), iso(e.end),
      e.workSec === undefined ? '' : String(+e.workSec.toFixed(3)), q(e.outcome ?? ''), q((e.restored ?? []).map((f) => WORD[f]).join(',')),
    ].join(','));
  }
  return rows.join('\n') + '\n';
}

export interface EventsRead { events: JEvent[]; iso: boolean; rejected: number; warnings: string[] }

/** Строки разбора журнала → события (время — абсолютное, если журнал в ISO). */
export function eventsFromRecords(records: readonly LogRecord[], originSec: number): { events: JEvent[]; warnings: string[] } {
  const warnings: string[] = [];
  const unknown = new Set<string>();
  const events = records.map((r, i): JEvent => {
    const rest = r.restored !== undefined ? parseRestored(r.restored) : undefined;
    if (rest?.unknown !== undefined) unknown.add(rest.unknown);
    const workSec = r.service !== undefined && r.start !== undefined && r.end !== undefined && r.service !== r.end - r.start ? r.service : undefined;
    return {
      case: r.id ?? `#${i + 1}`, ...(r.cls !== undefined ? { cls: r.cls } : {}), step: r.node, ...(r.resource !== undefined ? { by: r.resource } : {}),
      arrival: r.arrival + originSec, ...(r.start !== undefined ? { start: r.start + originSec } : {}), ...(r.end !== undefined ? { end: r.end + originSec } : {}),
      ...(workSec !== undefined ? { workSec } : {}), ...(r.outcome !== undefined ? { outcome: r.outcome } : {}),
      ...(rest !== undefined && rest.fields.length > 0 ? { restored: rest.fields } : {}),
    };
  });
  for (const u of unknown) warnings.push(`«восстановлено»: слово «${u}» не известно (поступление, взято, завершено, да) — у таких строк все времена считаются восстановленными`);
  return { events, warnings };
}

/** CSV общего журнала → события. Ошибка разбора — строкой. */
export function readEventsCsv(text: string): EventsRead | { error: string } {
  let p: ReturnType<typeof parseLog>;
  try { p = parseLog(text); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  if (p.mapping.fields.node === undefined) return { error: 'в журнале нет колонки этапа (этап / step) — шагам модели сопоставлять нечего' };
  if (p.mapping.fields.start === undefined) return { error: 'в журнале нет колонки «взято в работу» — ни ожидания, ни работы не посчитать' };
  const { events, warnings } = eventsFromRecords(p.records, p.originSec);
  const w = [...p.warnings, ...warnings];
  if (p.unrecognized.length > 0) w.push(`строк не разобрано: ${p.unrecognized.length} из ${p.totalRows} (первая — строка ${p.unrecognized[0]!.line}: ${p.unrecognized[0]!.reason})`);
  return { events, iso: p.timeMode === 'iso', rejected: p.unrecognized.length, warnings: w };
}

/* ── наблюдения по шагу ───────────────────────────────────────────────────────────── */

export interface StepObs {
  step: string;
  visits: number;
  /** ожидание, ч: ts — поступление */
  waits: Array<{ ts: number; h: number; restored: boolean }>;
  /** работа, ч: ts — взятие */
  works: Array<{ ts: number; h: number; restored: boolean }>;
  /** поступление восстановлено — ожидание не в замере */
  arrivalRestored: number;
  /** взятие восстановлено (или неизвестно) */
  startRestored: number;
  /** взяты (взятие замерено), не завершены */
  openAtEnd: number;
  /** закончились без работы (исход ≠ выполнено) */
  notDone: number;
  /** работ с вычтенными паузами (длительность < завершено − взято) */
  pausesSubtracted: number;
}

/**
 * Ожидание и работа по шагам. Восстановленные времена помечены (`restored`) — что с ними делать, решает потребитель:
 * в замер они не идут. Порядок шагов — порядок первого появления.
 */
export function stepObservations(evs: readonly JEvent[]): StepObs[] {
  const by = new Map<string, StepObs>();
  for (const e of evs) {
    let o = by.get(e.step);
    if (o === undefined) { o = { step: e.step, visits: 0, waits: [], works: [], arrivalRestored: 0, startRestored: 0, openAtEnd: 0, notDone: 0, pausesSubtracted: 0 }; by.set(e.step, o); }
    o.visits++;
    const r = new Set(e.restored ?? []);
    if (r.has('arrival')) o.arrivalRestored++;
    if (r.has('start')) o.startRestored++;
    if (e.start !== undefined) o.waits.push({ ts: e.arrival, h: (e.start - e.arrival) / 3600, restored: r.has('arrival') || r.has('start') });
    if (e.start !== undefined && e.end === undefined && !r.has('start')) o.openAtEnd++;
    if (e.end !== undefined && !isDone(e)) o.notDone++;
    if (e.start !== undefined && e.end !== undefined && isDone(e)) {
      const h = (e.workSec ?? e.end - e.start) / 3600;
      if (e.workSec !== undefined && e.workSec < e.end - e.start) o.pausesSubtracted++;
      o.works.push({ ts: e.start, h, restored: r.has('start') || r.has('end') });
    }
  }
  return [...by.values()];
}
