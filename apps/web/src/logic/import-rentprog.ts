/**
 * U2-П5: адаптер RentProg (система проката) → общий журнал событий.
 *
 * Формат — по клиенту публичного API RentProg (OpenAPI
 * v1.4.0): `GET all_bookings` (а также active_/unactive_/archived_bookings) отдаёт МАССИВ броней Booking:
 *   id (целое), state (строка: «Подтверждена», «Активная», «Отъездила», «Отмена», «Отказ клиента», …),
 *   active / in_rent / ride (булевы: заявка → подтверждена → выдана → завершена),
 *   start_date / end_date («DD-MM-YYYY H:mm», без пояса: «офсет приводится к зоне сервера»),
 *   car {id, number, code}, car_name, car_code, location_start/end, responsible_id, start_worker_id, end_worker_id, …
 *   и персональные данные клиента (first_name, last_name, client{…}) — в журнал НЕ идут: берутся только поля маппинга.
 * Страницы выгрузки можно склеить в один массив (или массив страниц); повтор брони на стыке страниц — полный дубль.
 *
 * Процесс по умолчанию: заявка = бронь, один шаг «аренда» — машина занята с выдачи (start_date) до приёмки (end_date).
 * Отмена — исключение (не визит); не выдана (in_rent и ride ложны) — план, а не визит; выдана и не принята — визит
 * не закончен. ⚠ НЕ ПРОВЕРЕНО на живой выгрузке (образца нет): пояс дат, план это или факт, есть ли время создания —
 * вопросы в отчёт, своя схема — `--map`.
 */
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

/** JSON выгрузки → строки: массив броней, массив страниц-массивов или {data: […]} / {bookings: […]}. */
export function rentprogTable(text: string): SourceTable {
  if (text.length > MAX_INPUT_BYTES) throw new ImportRefusal([`файл больше ${MAX_INPUT_BYTES / 1024 / 1024} МБ — возьмите выгрузку за представительный период`]);
  let doc: unknown;
  try { doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) {
    throw new ImportRefusal([`выгрузка RentProg — не JSON: ${e instanceof Error ? e.message : String(e)}`]);
  }
  let list: unknown;
  if (Array.isArray(doc)) list = doc.length > 0 && doc.every(Array.isArray) ? doc.flat() : doc;
  else if (typeof doc === 'object' && doc !== null) {
    const o = doc as Record<string, unknown>;
    list = Array.isArray(o.data) ? o.data : Array.isArray(o.bookings) ? o.bookings : undefined;
  }
  if (!Array.isArray(list)) throw new ImportRefusal(['выгрузка RentProg: ожидался массив броней (ответ all_bookings), массив страниц или {data: […]}']);
  const rows: SourceTable['rows'] = [];
  const broken: SourceTable['broken'] = [];
  list.forEach((b, i) => {
    if (typeof b === 'object' && b !== null && !Array.isArray(b)) rows.push({ line: i + 1, data: b as Record<string, unknown> });
    else broken.push({ line: i + 1, reason: `запись — не объект брони (${b === null ? 'null' : Array.isArray(b) ? 'список' : typeof b})` });
  });
  return { rows, broken, unit: 'запись' };
}
