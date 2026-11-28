/**
 * THE COMMON EVENT LOG — one calibration input for any business.
 *
 * A row = a request's visit to a step, with the columns (Russian names, as in the file): `заявка, класс, этап,
 * исполнитель, поступление, взято в работу, завершено, длительность, исход, восстановлено` — request, class, stage,
 * performer, arrived, taken, finished, duration, outcome, restored. The log parser reads the same columns
 * (`parseLog`: ops log / discover / backtest) — there is one log. Sources (a shift bot, a clinic's MIS, a
 * restaurant's POS, a warehouse WMS, a CRM) are ADAPTERS "own format → these rows"; there is one calibrator and it
 * knows nothing about the source.
 *
 *  - `длительность` (duration, s) — work without pauses, if the source knows the pauses; empty — work = finished − taken;
 *  - `исход` (outcome) — empty / «выполнено» / done: the work was done; anything else (refused, not done, handed
 *    over) — the visit ended without work: the wait counts, the work does not;
 *  - `восстановлено` (restored) — which times are NOT a measurement (entered after the fact, a manual mark, a start
 *    before the log began): «поступление», «взято», «завершено» comma-separated, «да» — all of them. A restored
 *    time does not go into the measurement; an explicitly allowed one (`withRestored`) does, but the number gets
 *    the mark "assumed · restored", not "measured".
 */
import { parseLog, type LogRecord } from './import-log.js';

export type TimeField = 'arrival' | 'start' | 'end';

export interface JEvent {
  case: string;
  cls?: string;
  step: string;
  by?: string;
  /** s: ISO log — from the epoch; numeric log — from the file's zero */
  arrival: number;
  start?: number;
  end?: number;
  /** work without pauses, s (if the source knows them); absent — finished − taken */
  workSec?: number;
  /** outcome; absent — the work was done */
  outcome?: string;
  /** which times are restored rather than measured */
  restored?: TimeField[];
}

export const EVENT_COLUMNS = ['заявка', 'класс', 'этап', 'исполнитель', 'поступление', 'взято в работу', 'завершено', 'длительность', 'исход', 'восстановлено'] as const;
const WORD: Record<TimeField, string> = { arrival: 'поступление', start: 'взято', end: 'завершено' };
const DONE_WORDS = new Set(['', 'done', 'выполнено', 'выполнена', 'завершено', 'ok']);

/** is the outcome "work done"? */
export const isDone = (e: Pick<JEvent, 'outcome'>): boolean => e.outcome === undefined || DONE_WORDS.has(e.outcome.trim().toLowerCase());

/**
 * A visit from a milestone journal (`ops import --spans`): its "taken" time is restored and equals the arrival, so
 * end − start is the time between two marks, waiting included — not service time.
 */
export function isSpanRecord(r: Pick<LogRecord, 'arrival' | 'start' | 'restored'>): boolean {
  return r.start !== undefined && r.start === r.arrival && r.restored !== undefined && parseRestored(r.restored).fields.includes('start');
}

/** "restored" from the file → fields; an unknown word — the whole row (honestly: we do not know which part is not a measurement) */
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

/** Events → CSV of the common log (time in ISO, duration in seconds). */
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

/** Parsed log rows → events (time is absolute if the log is in ISO). */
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

/** CSV of the common log → events. A parse error is returned as a string. */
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

/* ── observations per step ───────────────────────────────────────────────────────────── */

export interface StepObs {
  step: string;
  visits: number;
  /** wait, h: ts — arrival */
  waits: Array<{ ts: number; h: number; restored: boolean }>;
  /** work, h: ts — taking */
  works: Array<{ ts: number; h: number; restored: boolean }>;
  /** the arrival is restored — the wait is not in the measurement */
  arrivalRestored: number;
  /** the taking is restored (or unknown) */
  startRestored: number;
  /** taken (the taking is measured), not finished */
  openAtEnd: number;
  /** ended without work (outcome ≠ done) */
  notDone: number;
  /** jobs with pauses subtracted (duration < finished − taken) */
  pausesSubtracted: number;
}

/**
 * Wait and work per step. Restored times are flagged (`restored`) — what to do with them is the consumer's call:
 * they do not go into the measurement. The step order is the order of first appearance.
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
