/**
 * RentProg adapter (a rental management system) → the common event journal.
 *
 * The format follows the client of the public RentProg API (OpenAPI
 * v1.4.0): `GET all_bookings` (and active_/unactive_/archived_bookings) returns an ARRAY of Booking objects:
 *   id (integer), state (a Russian string: "Подтверждена", "Активная", "Отъездила", "Отмена", "Отказ клиента", …),
 *   active / in_rent / ride (booleans: request → confirmed → handed over → completed),
 *   start_date / end_date ("DD-MM-YYYY H:mm", no zone: "the offset is aligned to the server zone"),
 *   car {id, number, code}, car_name, car_code, location_start/end, responsible_id, start_worker_id, end_worker_id, …
 *   and the client's personal data (first_name, last_name, client{…}) — these do NOT go to the journal: only the
 *   mapping fields are taken.
 * Export pages may be concatenated into one array (or an array of pages); a booking repeated at a page boundary is a full duplicate.
 *
 * Default process: job = booking, a single step "аренда" (rental) — the car is busy from handover (start_date) to
 * return (end_date). A cancellation is an exclusion (not a visit); not handed over (in_rent and ride are false) is a
 * plan, not a visit; handed over and not returned is an unfinished visit. ⚠ NOT VERIFIED on a live export (no sample
 * available): the zone of the dates, whether they are plan or fact, whether a creation time exists — these go to the
 * report as questions; a custom mapping is passed with `--map`.
 */
import { tr } from '@ops/core';
import { ImportRefusal, type ImportMapping, type SourceTable } from './import-adapters.js';
import { MAX_INPUT_BYTES } from './import-log.js';

export const RENTPROG_CANCELLED = ['Отмена', 'Отказ клиента'] as const;

export const RENTPROG_MAPPING: ImportMapping = {
  case: 'id',
  steps: [{ name: 'аренда', arrival: 'start_date', start: 'start_date', end: 'end_date' }],
  time: { format: ['DD-MM-YYYY H:mm', 'iso'] },
  domain: { in_rent: ['true', 'false'], ride: ['true', 'false'] },
  exclude: [
    { all: [{ field: 'state', in: [...RENTPROG_CANCELLED] }], reason: 'отменена (state «Отмена» / «Отказ клиента»)' },
    { all: [{ field: 'in_rent', in: ['false'] }, { field: 'ride', in: ['false'] }], reason: 'не выдана (in_rent и ride ложны): аренды ещё не было — план, а не визит' },
  ],
  when: { end: [{ field: 'ride', in: ['true'] }] },
  planned: ['arrival', 'start', 'end'],
  notes: {
    assumptions: [
      'RentProg: заявка = бронь, шаг один — «аренда»: машина занята с start_date до end_date; поступление = начало аренды (очереди за машиной в выгрузке не видно — ожидание 0)',
      'RentProg: «завершено» — только у принятых (ride = true); выданные и не принятые — не закончены к выгрузке',
      'RentProg: исполнитель не взят — у «аренды» работает машина, а не человек; кто выдал и принял (start_worker_id / end_worker_id) в публичной схеме Booking не подтверждён',
    ],
    questions: [
      'RentProg: в каком поясе start_date / end_date? Документация: «офсет приводится к зоне сервера» — пояс задаётся явно (--tz), не угадывается',
      'RentProg: start_date / end_date — плановые даты брони или фактические выдача и приёмка? Пока помечены «восстановлено» (в замер калибровки не идут); если факт — свой маппинг без «planned»',
      'RentProg: время создания брони (поступление заявки) в публичной схеме не названо — если в выгрузке есть created_at, поставьте его в arrival своим маппингом: тогда видно, за сколько бронируют',
    ],
  },
};

/** Export JSON → rows: an array of bookings, an array of page arrays, or {data: […]} / {bookings: […]}. */
export function rentprogTable(text: string): SourceTable {
  if (text.length > MAX_INPUT_BYTES) throw new ImportRefusal([tr(`файл больше ${MAX_INPUT_BYTES / 1024 / 1024} МБ — возьмите выгрузку за представительный период`, `file larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB: take an export for a representative period`)]);
  let doc: unknown;
  try { doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) {
    throw new ImportRefusal([tr(`выгрузка RentProg — не JSON: ${e instanceof Error ? e.message : String(e)}`, `the RentProg export is not JSON: ${e instanceof Error ? e.message : String(e)}`)]);
  }
  let list: unknown;
  if (Array.isArray(doc)) list = doc.length > 0 && doc.every(Array.isArray) ? doc.flat() : doc;
  else if (typeof doc === 'object' && doc !== null) {
    const o = doc as Record<string, unknown>;
    list = Array.isArray(o.data) ? o.data : Array.isArray(o.bookings) ? o.bookings : undefined;
  }
  if (!Array.isArray(list)) throw new ImportRefusal([tr('выгрузка RentProg: ожидался массив броней (ответ all_bookings), массив страниц или {data: […]}', 'RentProg export: an array of bookings (the all_bookings answer), an array of pages or {data: […]} was expected')]);
  const rows: SourceTable['rows'] = [];
  const broken: SourceTable['broken'] = [];
  list.forEach((b, i) => {
    if (typeof b === 'object' && b !== null && !Array.isArray(b)) rows.push({ line: i + 1, data: b as Record<string, unknown> });
    else broken.push({ line: i + 1, reason: tr(`запись — не объект брони (${b === null ? 'null' : Array.isArray(b) ? 'список' : typeof b})`, `the record is not a booking object (${b === null ? 'null' : Array.isArray(b) ? 'a list' : typeof b})`) });
  });
  return { rows, broken, unit: 'запись' };
}
