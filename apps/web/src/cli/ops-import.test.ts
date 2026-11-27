/**
 * `ops import` — raw export → generic event journal → ops discover yields a model.
 * Judges: synthetic exports of the same form as real systems (`__fixtures__/import/gen-import-synth.py`: RentProg —
 * the all_bookings form of the RentProg API client (private reference case); a clinic system with "row = visit"; a car
 * service with "row = work order"), the REAL writer of the model journal (the simulator's `modelLogCsv`) and the real
 * CSV parser (`parseCsvReport` via csvTable).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain } from './ops-run.js';
import { discoverTz, importApply, parseImportArgs } from './ops-import.js';
import { csvTable, importEvents, ImportRefusal, localToUtc, readTimeAs, validateMapping, type ImportMapping, type ImportReport } from '../logic/import-adapters.js';
import { rentprogTable, RENTPROG_MAPPING } from '../logic/import-rentprog.js';
import { parseLog } from '../logic/import-log.js';
import { discoverNet } from '../logic/discover.js';
import { readEventsCsv } from '../logic/event-journal.js';
import { modelLogCsv } from '../logic/backtest.js';
import { visitLogRep } from '../logic/org-view.js';
import { RENTAL_LIKE } from '../logic/motivation-rental.fixture.js';

const FX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'import');
const rd = (f: string): string => readFileSync(join(FX, f), 'utf-8');
const RP = rd('rentprog-bookings.synth.json');
const CLINIC = rd('clinic-visits.synth.csv');
const CLINIC_MAP = JSON.parse(rd('clinic-visits.map.json')) as ImportMapping;
const AUTO = rd('autoservice-orders.synth.csv');
const AUTO_MAP = JSON.parse(rd('autoservice-orders.map.json')) as ImportMapping;
const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url)), 'utf8')) as object;
const check = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true }).compile(schema);

/** discover draft from a journal (as ops discover: hours, ISO) */
const discover = (csv: string) => {
  const p = parseLog(csv);
  expect(p.unrecognized).toEqual([]);
  return discoverNet(p.records, { unitSec: 3600, iso: p.timeMode === 'iso', originSec: p.originSec, tzOffsetH: 0 });
};
const sumOk = (r: ImportReport): void => { expect(r.rows.used + r.rows.rejected + r.rows.excluded).toBe(r.rows.total); };
const codes = (r: ImportReport): Record<string, number> => Object.fromEntries(r.rejected.map((x) => [x.code, x.n]));
const refusal = (f: () => unknown): string[] => { try { f(); } catch (e) { if (e instanceof ImportRefusal) return e.reasons; throw e; } throw new Error('ожидался отказ'); };
/** a small table through the real CSV parser */
const tbl = (lines: string[]) => csvTable(lines.join('\n') + '\n');
const LONG: ImportMapping = { case: 'id', step: 'step', arrival: 'a', start: 's', end: 'e', time: { format: 'iso', tz: 'UTC' } };

describe('U2-П5: RentProg (форма all_bookings) → журнал → discover', () => {
  it('без пояса — отказ целиком: даты RentProg без пояса, сдвиг не угадывается', () => {
    const rs = refusal(() => importEvents(rentprogTable(RP), RENTPROG_MAPPING, { adapter: 'rentprog' }));
    expect(rs[0]).toMatch(/без часового пояса.*--tz/);
  });

  it('с --tz: строки сходятся, отмены и невыданные исключены, ошибки данных отброшены с причиной, дубль страницы убран', () => {
    const r = importEvents(rentprogTable(RP), RENTPROG_MAPPING, { adapter: 'rentprog', tz: '+04:00' });
    const rep = r.report;
    sumOk(rep);
    // 48 bookings + a repeat at a page boundary
    expect(rep.rows).toEqual({ total: 49, used: 33, rejected: 3, excluded: 13 });
    expect(codes(rep)).toEqual({ 'bad-time': 1, 'end-before-start': 1, 'out-of-domain': 1 });
    expect(rep.rejected.find((x) => x.code === 'bad-time')!.examples[0]!.text).toMatch(/31-02-2026 10:00/);
    expect(Object.fromEntries(rep.excluded.map((x) => [x.reason.slice(0, 9), x.n]))).toEqual({ 'отменена ': 6, 'не выдана': 6, 'полный ду': 1 });
    expect(rep.events).toEqual({ built: 34, duplicates: 1, written: 33 });
    expect(rep.cases).toBe(33);
    // handed out and not yet returned — no "finished" (ride does not make it a fact)
    expect(rep.missing.end).toBe(6);
    expect(rep.missing.endNotFact).toBe(6);
    expect(rep.tz.applied).toBe('+04:00');
    expect(rep.tz.ownOffset).toBe(3); // a booking with ISO dates: arrival, taken, finished
    expect(rep.questions.length).toBe(3);
    // zone applied: 21-10-2026 15:00 (+04) → 11:00Z; all times are planned → "restored"
    const e1 = r.events.find((e) => e.case === '7001')!;
    expect(new Date(e1.arrival * 1000).toISOString()).toBe('2026-10-21T11:00:00.000Z');
    expect(e1.restored).toEqual(['arrival', 'start', 'end']);
    const iso = r.events.find((e) => e.case === '7012')!;
    expect(new Date(iso.start! * 1000).toISOString()).toBe('2026-10-03T08:00:00.000Z');
  });

  it('персональные данные клиента в журнал не попадают (берутся только поля маппинга)', () => {
    const { csv } = importEvents(rentprogTable(RP), RENTPROG_MAPPING, { adapter: 'rentprog', tz: '+04:00' });
    for (const pii of ['Тест', '+000000000', 'XX-0', '5000', 'Офис', 'Аэропорт']) expect(csv).not.toContain(pii);
  });

  it('журнал → discover: шаг «аренда», одновременно занятых машин — из журнала', () => {
    const { csv } = importEvents(rentprogTable(RP), RENTPROG_MAPPING, { adapter: 'rentprog', tz: '+04:00' });
    const d = discover(csv);
    expect(d.report.steps.map((s) => [s.id, s.visits])).toEqual([['аренда', 33]]);
    expect(d.report.cases).toBe(33);
    expect(d.report.steps[0]!.servers).toBeGreaterThanOrEqual(2);
    expect(d.report.errors).toEqual([]);
    // calibration does not take planned times: everything in the visits is "restored"
    const ev = readEventsCsv(csv);
    if ('error' in ev) throw new Error(ev.error);
    expect(ev.events.every((e) => (e.restored ?? []).join() === (e.end !== undefined ? 'arrival,start,end' : 'arrival,start'))).toBe(true);
  });

  it('форма входа: массив, массив страниц, {data}; иное — отказ', () => {
    const one = JSON.stringify((JSON.parse(RP) as unknown[][]).flat());
    expect(rentprogTable(one).rows.length).toBe(49);
    expect(rentprogTable(JSON.stringify({ data: JSON.parse(one) })).rows.length).toBe(49);
    expect(refusal(() => rentprogTable('{"ok":true}'))[0]).toMatch(/ожидался массив/);
    expect(refusal(() => rentprogTable('не json'))[0]).toMatch(/не JSON/);
    const t = rentprogTable('[{"id":1}, 5, null]');
    expect(t.broken.map((b) => b.line)).toEqual([2, 3]);
  });
});

describe('U2-П5: общий CSV с маппингом — клиника (строка = визит на шаг)', () => {
  const r = importEvents(csvTable(CLINIC), CLINIC_MAP, { adapter: 'csv' });
  it('отчёт качества: каждая отброшенная строка — с причиной и номером; заявка с битым шагом — целиком', () => {
    const rep = r.report;
    sumOk(rep);
    expect(rep.rows).toEqual({ total: 182, used: 176, rejected: 5, excluded: 1 });
    expect(codes(rep)).toEqual({ 'start-before-arrival': 1, 'partial-case': 1, 'no-case': 1, 'out-of-domain': 1, 'bad-time': 1 });
    expect(rep.rejected.find((x) => x.code === 'partial-case')!.examples[0]!.text).toMatch(/V2001/);
    expect(rep.rejected.find((x) => x.code === 'out-of-domain')!.examples[0]!.text).toMatch(/Перенесён.*outcomeMap/);
    expect(rep.excluded).toEqual([{ reason: 'визит отменён', n: 1 }]);
    expect(rep.unusedColumns).toEqual(['Комментарий']);
    expect(rep.tz).toEqual({ applied: 'Europe/Moscow', ownOffset: 0, converted: 176 * 3 });
    // file line number: the header is 1
    const lines = CLINIC.trimEnd().split('\n');
    const ex = rep.rejected.find((x) => x.code === 'no-case')!.examples[0]!;
    expect(lines[ex.line - 1]!.startsWith(';первичный;Приём')).toBe(true);
  });
  it('исход по словарю: «Ушёл без приёма» → не выполнено; Москва UTC+3', () => {
    expect(r.events.filter((e) => e.outcome !== 'выполнено').map((e) => e.outcome)).toEqual(Array(4).fill('не выполнено (Ушёл без приёма)'));
    const v = r.events.find((e) => e.case === 'V1000' && e.step === 'Регистратура')!;
    expect(new Date(v.arrival * 1000).toISOString()).toBe('2026-11-02T06:29:00.000Z') // 02.11.2026 09:29 Moscow time (UTC+3);
    expect(v.by).toBe('Администратор');
    expect(v.cls).toBe('повторный');
  });
  it('журнал → discover: шаги, переходы, доли', () => {
    const d = discover(r.csv);
    expect(Object.fromEntries(d.report.steps.map((s) => [s.id, s.visits]))).toEqual({ 'Регистратура': 60, 'Приём': 60, 'Касса': 56 });
    expect(d.report.entries).toEqual([{ node: 'Регистратура', n: 60, share: 1 }]);
    const edge = (f: string, t: string) => d.report.edges.find((e) => e.from === f && e.to === t)?.n;
    expect(edge('Регистратура', 'Приём')).toBe(60);
    expect(edge('Приём', 'Касса')).toBe(56);
    expect(d.report.edges.filter((e) => e.from === 'Приём').reduce((a, e) => a + e.n, 0)).toBe(60);
    expect(d.report.errors).toEqual([]);
  });
});

describe('U2-П5: общий CSV — автосервис (строка = заказ-наряд, шаги в колонках)', () => {
  it('пустой шаг — заявка его не проходила; переходы мимо ремонта видны в черновике', () => {
    const r = importEvents(csvTable(AUTO), AUTO_MAP, { adapter: 'csv' });
    sumOk(r.report);
    expect(r.report.rows).toEqual({ total: 40, used: 40, rejected: 0, excluded: 0 });
    expect(r.report.events.written).toBe(36 * 3 + 4 * 2);
    expect(r.report.missing.start).toBe(40); // the hand-out stage has no "taken" time
    const d = discover(r.csv);
    const edge = (f: string, t: string) => d.report.edges.find((e) => e.from === f && e.to === t)?.n;
    expect([edge('Приёмка', 'Ремонт'), edge('Приёмка', 'Выдача'), edge('Ремонт', 'Выдача')]).toEqual([36, 4, 36]);
    expect(d.report.warnings.some((w) => /«Выдача»: в журнале нет начала и конца работы/.test(w))).toBe(true);
  });
});

describe('U2-П5: настоящий писатель — журнал модели (modelLogCsv) через общий CSV-адаптер даёт тот же черновик', () => {
  it('шаги, визиты, переходы, работа и одновременность — как у discover по исходному журналу', () => {
    const csv = modelLogCsv(visitLogRep(RENTAL_LIKE, { seed: 5, warmup: 100, horizon: 1500 }, 0));
    const map: ImportMapping = { case: 'заявка', cls: 'класс', step: 'этап', arrival: 'поступление', start: 'взято в работу', end: 'завершено', time: { format: 'number', unit: 'hour' } };
    const imp = importEvents(csvTable(csv), map, { adapter: 'csv' });
    expect(imp.report.rows.rejected).toBe(0);
    const direct = parseLog(csv, { timeUnit: 'hour' });
    const a = discoverNet(direct.records, { unitSec: 3600, iso: false, originSec: direct.originSec, tzOffsetH: 0 }).report;
    const b = discover(imp.csv).report;
    expect(imp.report.events.written).toBe(direct.records.length);
    expect(b.cases).toBe(a.cases);
    expect(b.edges.map((e) => [e.from, e.to, e.n])).toEqual(a.edges.map((e) => [e.from, e.to, e.n]));
    for (const s of a.steps) {
      const t = b.steps.find((x) => x.id === s.id)!;
      expect([t.visits, t.servers]).toEqual([s.visits, s.servers]);
      expect(t.serviceMean).toBeCloseTo(s.serviceMean, 4);
      expect(t.serviceCv).toBeCloseTo(s.serviceCv, 3);
    }
  });
});

describe('U2-П5: правила отбраковки (по одному)', () => {
  it('время назад: взято раньше поступления; завершено раньше взятия; завершено раньше поступления без взятия', () => {
    const r = importEvents(tbl(['id,step,a,s,e',
      '1,A,2026-01-01T10:00,2026-01-01T09:59,2026-01-01T10:30',
      '2,A,2026-01-01T10:00,2026-01-01T10:05,2026-01-01T10:04',
      '3,A,2026-01-01T10:00,,2026-01-01T09:00',
      '4,A,2026-01-01T10:00,2026-01-01T10:00,2026-01-01T10:00']), LONG, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'start-before-arrival': 1, 'end-before-start': 1, 'end-before-arrival': 1 });
    expect(r.events.map((e) => e.case)).toEqual(['4']);
  });

  it('заявка с отброшенным шагом — целиком; исключённый правилом шаг заявку не трогает; dropPartialCases:false — оставляет', () => {
    const lines = ['id,step,a,s,e,st',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:02,ok',
      '1,B,2026-01-01T10:02,2026-01-01T10:01,2026-01-01T10:09,ok',
      '2,A,2026-01-01T11:00,2026-01-01T11:01,2026-01-01T11:02,ok',
      '2,B,2026-01-01T11:02,2026-01-01T11:03,2026-01-01T11:09,отмена'];
    const m: ImportMapping = { ...LONG, domain: { st: ['ok', 'отмена'] }, exclude: [{ all: [{ field: 'st', in: ['отмена'] }], reason: 'отмена' }] };
    const r = importEvents(tbl(lines), m, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'start-before-arrival': 1, 'partial-case': 1 });
    expect(r.events.map((e) => `${e.case}${e.step}`)).toEqual(['2A']);
    const keep = importEvents(tbl(lines), { ...m, dropPartialCases: false }, { adapter: 'csv' });
    expect(keep.events.map((e) => `${e.case}${e.step}`)).toEqual(['1A', '2A']);
  });

  it('дубли: одинаковая строка — одна (счёт); тот же шаг и поступление с разным содержимым — все строки отброшены', () => {
    const r = importEvents(tbl(['id,step,a,s,e',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:02',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:02',
      '2,A,2026-01-01T11:00,2026-01-01T11:01,2026-01-01T11:02',
      '2,A,2026-01-01T11:00,2026-01-01T11:01,2026-01-01T11:05']), LONG, { adapter: 'csv' });
    expect(r.report.events.duplicates).toBe(1);
    expect(codes(r.report)).toEqual({ 'conflict-duplicate': 2 });
    expect(r.events.map((e) => e.case)).toEqual(['1']);
    sumOk(r.report);
  });

  it('значение вне domain и исход вне outcomeMap — строка отброшена; исход без словаря — отказ маппинга', () => {
    const t = tbl(['id,step,a,o', '1,A,2026-01-01T10:00,готово', '2,A,2026-01-01T10:00,может быть', '3,A,2026-01-01T10:00,']);
    const r = importEvents(t, { case: 'id', step: 'step', arrival: 'a', outcome: 'o', outcomeMap: { 'готово': 'done' }, time: { format: 'iso', tz: 'UTC' } }, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'out-of-domain': 2 });
    expect(refusal(() => validateMapping({ case: 'id', step: 'step', arrival: 'a', outcome: 'o', time: { format: 'iso' } }))[0]).toMatch(/outcomeMap/);
    const d = importEvents(tbl(['id,step,a,f', '1,A,2026-01-01T10:00,да', '2,A,2026-01-01T10:00,нет', '3,A,2026-01-01T10:00,может']), { ...LONG, start: undefined, end: undefined, domain: { f: ['да', 'нет'] } } as ImportMapping, { adapter: 'csv' });
    expect(codes(d.report)).toEqual({ 'out-of-domain': 1 });
  });

  it('when.end: «завершено» — факт только при условии; иначе визит не закончен', () => {
    const r = importEvents(tbl(['id,step,a,s,e,done', '1,A,2026-01-01T10:00,2026-01-01T10:00,2026-01-01T12:00,true', '2,A,2026-01-01T10:00,2026-01-01T10:00,2026-01-01T12:00,false']),
      { ...LONG, when: { end: [{ field: 'done', in: ['true'] }] } }, { adapter: 'csv' });
    expect(r.events.map((e) => e.end !== undefined)).toEqual([true, false]);
    expect(r.report.missing.endNotFact).toBe(1);
  });

  it('пустой результат — отказ, не пустой журнал', () => {
    const rs = refusal(() => importEvents(tbl(['id,step,a', ',A,2026-01-01T10:00']), { case: 'id', step: 'step', arrival: 'a', time: { format: 'iso', tz: 'UTC' } }, { adapter: 'csv' }));
    expect(rs[0]).toMatch(/ни одного события/);
  });
});

describe('U2-П5: время — без догадок', () => {
  it('шаблон: несуществующая дата — не время; без часов — шаблон не годен', () => {
    expect(readTimeAs('31-02-2026 10:00', 'DD-MM-YYYY H:mm', undefined)).toBeNull();
    expect(readTimeAs('28-02-2026 9:05', 'DD-MM-YYYY H:mm', undefined)).toEqual({ naive: Date.UTC(2026, 1, 28, 9, 5) });
    expect(readTimeAs('2026-02-28 9:05', 'DD-MM-YYYY H:mm', undefined)).toBeNull();
    expect(refusal(() => validateMapping({ ...LONG, time: { format: 'DD.MM.YYYY' } }))[0]).toMatch(/нужны год, месяц, день, час и минута/);
    expect(refusal(() => validateMapping({ ...LONG, time: { format: 'number' } }))[0]).toMatch(/единица/);
  });
  it('два формата, читающие значение по-разному, — строка отброшена; читаемое одним — принято', () => {
    const m: ImportMapping = { case: 'id', step: 'step', arrival: 'a', time: { format: ['DD.MM.YYYY HH:mm', 'MM.DD.YYYY HH:mm'], tz: 'UTC' } };
    const r = importEvents(tbl(['id,step,a', '1,A,03.04.2026 10:00', '2,A,13.04.2026 10:00', '3,A,04.04.2026 10:00']), m, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'ambiguous-time': 1 });
    expect(r.events.map((e) => e.case).sort()).toEqual(['2', '3']);
  });
  it('перевод часов (IANA): несуществующее и двойное местное время — строка отброшена', () => {
    expect(localToUtc(Date.UTC(2026, 2, 29, 2, 30), 'Europe/Berlin')).toEqual({ gap: true });
    expect('overlap' in localToUtc(Date.UTC(2026, 9, 25, 2, 30), 'Europe/Berlin')).toBe(true);
    expect(localToUtc(Date.UTC(2026, 6, 1, 12, 0), 'Europe/Berlin')).toEqual({ ms: Date.UTC(2026, 6, 1, 10, 0) });
    expect(localToUtc(Date.UTC(2026, 0, 1, 12, 0), '+04:00')).toEqual({ ms: Date.UTC(2026, 0, 1, 8, 0) });
    const r = importEvents(tbl(['id,step,a', '1,A,2026-03-29T02:30', '2,A,2026-10-25T02:30', '3,A,2026-10-25T04:30']), { case: 'id', step: 'step', arrival: 'a', time: { format: 'iso', tz: 'Europe/Berlin' } }, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'dst-gap': 1, 'dst-overlap': 1 });
  });
  it('время со своим поясом пояс маппинга не трогает', () => {
    const r = importEvents(tbl(['id,step,a', '1,A,2026-01-01T10:00+02:00', '2,A,2026-01-01T10:00']), { case: 'id', step: 'step', arrival: 'a', time: { format: 'iso', tz: '+05:00' } }, { adapter: 'csv' });
    expect(r.events.map((e) => new Date(e.arrival * 1000).toISOString())).toEqual(['2026-01-01T05:00:00.000Z', '2026-01-01T08:00:00.000Z']);
    expect(r.report.tz).toEqual({ applied: '+05:00', ownOffset: 1, converted: 1 });
  });
});

describe('U2-П5: маппинг — неоднозначность целиком = отказ', () => {
  it('опечатка в ключе, нет поля в заголовке, колонка дважды', () => {
    expect(refusal(() => validateMapping({ ...LONG, exlude: [] }))[0]).toMatch(/неизвестный ключ маппинга «exlude»/);
    expect(refusal(() => importEvents(tbl(['id,step,a', '1,A,2026-01-01T10:00']), LONG, { adapter: 'csv' }))[0]).toMatch(/нет полей маппинга: «s», «e»/);
    expect(refusal(() => importEvents(tbl(['id,step,a,a', '1,A,2026-01-01T10:00,2026-01-01T11:00']), { case: 'id', step: 'step', arrival: 'a', time: { format: 'iso', tz: 'UTC' } }, { adapter: 'csv' }))[0]).toMatch(/«a» в заголовке не одна/);
    expect(refusal(() => validateMapping({ case: 'id', step: 'x', arrival: 'a', steps: [{ name: 'A', arrival: 'a' }], time: { format: 'iso' } })).join(' ')).toMatch(/выберите один вид/);
  });
  it('JSON: поле маппинга, которого нет ни в одной записи, — отказ (опечатка)', () => {
    expect(refusal(() => importEvents(rentprogTable(RP), { ...RENTPROG_MAPPING, case: 'booking_id' }, { adapter: 'rentprog', tz: 'UTC' }))[0]).toMatch(/нет ни в одной записи: «booking_id»/);
  });
});

describe('U2-П5: ops import — командная строка', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ops-import-'));
  const run = async (args: string[]) => {
    const out: string[] = []; const logs: string[] = [];
    const code = await opsMain(args, (s) => logs.push(s), (s) => out.push(s));
    return { code, doc: out.length > 0 ? JSON.parse(out.join('')) as { status: string; meta: { tool: string }; errors: Array<{ text: string }>; result?: { report: ImportReport; next: string } } : undefined, logs };
  };

  it('rentprog → журнал → ops discover: модель на диске; конверт по схеме', async () => {
    const src = join(dir, 'rp.json'); writeFileSync(src, RP);
    const j = join(dir, 'rp-journal.csv');
    const r = await run(['import', src, '--adapter', 'rentprog', '--tz', '+04:00', '--out', j]);
    expect(r.code).toBe(0);
    expect(check(r.doc)).toBe(true);
    expect(r.doc!.meta.tool).toBe('ops import');
    expect(r.doc!.result!.report.events.written).toBe(33);
    expect(r.doc!.result!.next).toMatch(/^ops discover rp-journal\.csv .* --tz 4$/);
    const draft = join(dir, 'rp-draft.json');
    const d = await run(['discover', j, '--out', draft]);
    expect(d.code).toBe(0);
    expect((JSON.parse(readFileSync(draft, 'utf-8')) as { net: { stations: Array<{ id: string }> } }).net.stations.map((s) => s.id)).toEqual(['аренда']);
  });

  it('csv с маппингом (клиника) → журнал → discover', async () => {
    const src = join(dir, 'clinic.csv'); writeFileSync(src, CLINIC);
    const map = join(dir, 'clinic.map.json'); writeFileSync(map, JSON.stringify(CLINIC_MAP));
    const j = join(dir, 'clinic-journal.csv');
    const r = await run(['import', src, '--adapter', 'csv', '--map', map, '--out', j]);
    expect(r.code).toBe(0);
    expect(check(r.doc)).toBe(true);
    const d = await run(['discover', j, '--out', join(dir, 'clinic-draft.json')]);
    expect(d.code).toBe(0);
  });

  it('отказ: журнал не пишется и старый не затирается; конверт refused по схеме', async () => {
    const src = join(dir, 'rp2.json'); writeFileSync(src, RP);
    const j = join(dir, 'keep.csv'); writeFileSync(j, 'старый журнал\n');
    const r = await run(['import', src, '--adapter', 'rentprog', '--out', j]);
    expect(r.code).toBe(1);
    expect(r.doc!.status).toBe('refused');
    expect(check(r.doc)).toBe(true);
    expect(r.doc!.errors[0]!.text).toMatch(/без часового пояса/);
    expect(readFileSync(j, 'utf-8')).toBe('старый журнал\n');
    expect(existsSync(join(dir, 'never.csv'))).toBe(false);
  });

  it('аргументы: адаптер обязателен, csv без --map, --out совпадает с выгрузкой', () => {
    expect(parseImportArgs(['import', 'x.csv', '--out', 'j.csv'])).toMatchObject({ ok: false, error: expect.stringMatching(/--adapter/) });
    expect(parseImportArgs(['import', 'x.csv', '--adapter', 'csv', '--out', 'j.csv'])).toMatchObject({ ok: false, error: expect.stringMatching(/--map/) });
    expect(parseImportArgs(['import', 'x.csv', '--adapter', 'csv', '--map', 'm.json', '--out', 'x.csv'])).toMatchObject({ ok: false, error: expect.stringMatching(/совпадает с выгрузкой/) });
    expect(parseImportArgs(['import', 'x.json', '--adapter', 'xls', '--out', 'j.csv'])).toMatchObject({ ok: false });
    expect(parseImportArgs(['import', 'x.json', '--adapter', 'rentprog', '--out', 'j.csv', '--tz', '+04:00'])).toMatchObject({ ok: true });
  });

  it('importApply: --tz с неизвестным поясом — отказ', () => {
    const r = importApply(RP, undefined, { adapter: 'rentprog', tz: 'Марс/Олимп', journalName: 'j.csv' });
    expect(r.doc.status).toBe('refused');
    expect(r.csv).toBeUndefined();
  });
});

describe('U2-П5: находки ревью (опровергатель)', () => {
  const W: ImportMapping = { case: 'id', steps: [{ name: 'A', arrival: 'a', end: 'e' }, { name: 'B', arrival: 'b' }], time: { format: 'iso', tz: 'UTC' } };
  it('(1) строка = заявка: та же заявка с другим поступлением шага — противоречие, а не второй визит', () => {
    const r = importEvents(tbl(['id,a,e,b', '1,2026-01-01T10:00,2026-01-01T11:00,', '1,2026-01-02T10:00,2026-01-02T11:00,', '2,2026-01-01T10:00,,']), W, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'conflict-duplicate': 2 });
    expect(r.events.map((e) => e.case)).toEqual(['2']);
    // partial match: step A is the same, step B is new — also a contradiction (not "drop A as a duplicate")
    const p = importEvents(tbl(['id,a,e,b', '1,2026-01-01T10:00,2026-01-01T11:00,', '1,2026-01-01T10:00,2026-01-01T11:00,2026-01-01T12:00', '2,2026-01-01T10:00,,']), W, { adapter: 'csv' });
    expect(codes(p.report)).toEqual({ 'conflict-duplicate': 2 });
    sumOk(p.report);
  });
  it('(1) RentProg: бронь на двух страницах с перенесённой датой — обе отброшены', () => {
    const b = (start: string) => ({ id: 7, state: 'Отъездила', in_rent: false, ride: true, start_date: start, end_date: '05-11-2026 10:00' });
    const r = importEvents(rentprogTable(JSON.stringify([b('01-11-2026 10:00'), b('02-11-2026 10:00'), { ...b('01-11-2026 10:00'), id: 8 }])), RENTPROG_MAPPING, { adapter: 'rentprog', tz: 'UTC' });
    expect(codes(r.report)).toEqual({ 'conflict-duplicate': 2 });
    expect(r.events.map((e) => e.case)).toEqual(['8']);
  });
  it('(4) полный дубль строки, с которой противоречие, — тоже отброшен; дублей 0', () => {
    const r = importEvents(tbl(['id,step,a,s,e',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:02',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:02',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:09',
      '2,A,2026-01-01T11:00,2026-01-01T11:01,2026-01-01T11:02']), LONG, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'conflict-duplicate': 3 });
    expect(r.report.events.duplicates).toBe(0);
    expect(r.report.excluded).toEqual([]);
    sumOk(r.report);
  });
  it('(3) исключение раньше domain: отмена с неописанным флагом — исключена, заявку не тянет', () => {
    const m: ImportMapping = { ...LONG, domain: { f: ['да', 'нет'] }, exclude: [{ all: [{ field: 'st', in: ['отмена'] }], reason: 'отмена' }] };
    const r = importEvents(tbl(['id,step,a,s,e,f,st',
      '1,A,2026-01-01T10:00,2026-01-01T10:01,2026-01-01T10:02,да,ok',
      '1,B,2026-01-01T10:02,2026-01-01T10:03,2026-01-01T10:09,,отмена']), m, { adapter: 'csv' });
    expect(r.report.rejected).toEqual([]);
    expect(r.report.excluded).toEqual([{ reason: 'отмена', n: 1 }]);
    expect(r.events.map((e) => `${e.case}${e.step}`)).toEqual(['1A']);
  });
  it('(2) строка, не прочитанная форматом, — громкое предупреждение: её заявку не определить', () => {
    const r = importEvents(tbl(['id,step,a', '1,A,2026-01-01T10:00', '1,B,2026-01-01T10:05,лишнее', '1,C,2026-01-01T10:09']), { case: 'id', step: 'step', arrival: 'a', time: { format: 'iso', tz: 'UTC' } }, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ format: 1 });
    expect(r.report.warnings.some((w) => /не прочитаны форматом \(3\).*переходы этих заявок/.test(w))).toBe(true);
  });
  it('(5) шаблон без разделителей: HH/MM/DD — две цифры; «H» вплотную — шаблон не годен', () => {
    expect(readTimeAs('202611190930', 'YYYYMMDDHHmm', undefined)).toEqual({ naive: Date.UTC(2026, 10, 19, 9, 30) });
    expect(readTimeAs('2026111930', 'YYYYMMDDHHmm', undefined)).toBeNull();
    expect(refusal(() => validateMapping({ ...LONG, time: { format: 'YYYYMMDDHmm' } }))[0]).toMatch(/вплотную/);
    expect(readTimeAs('1-10-2026 8:05', 'DD-MM-YYYY H:mm', undefined)).toEqual({ naive: Date.UTC(2026, 9, 1, 8, 5) });
  });
  it('(6) число вне диапазона дат и год 0026 — не время (строка отброшена, не падение)', () => {
    expect(readTimeAs('1732600000000000', 'number', 'sec')).toBeNull();
    expect(readTimeAs('0026-01-01T10:00', 'iso', undefined)).toBeNull();
    const r = importEvents(tbl(['id,step,a', '1,A,1732600000000000', '2,A,1732600000']), { case: 'id', step: 'step', arrival: 'a', time: { format: 'number', unit: 'sec' } }, { adapter: 'csv' });
    expect(codes(r.report)).toEqual({ 'bad-time': 1 });
  });
  it('подсказка discover: целый сдвиг пояса — --tz числом, IANA — словами, UTC — без флага', () => {
    expect(discoverTz('+04:00')).toBe(' --tz 4');
    expect(discoverTz('-3')).toBe(' --tz -3');
    expect(discoverTz('+05:30')).toBe(' --tz 5.5');
    expect(discoverTz('UTC')).toBe('');
    expect(discoverTz(null)).toBe('');
    expect(discoverTz('Europe/Moscow')).toMatch(/часы от UTC для Europe\/Moscow/);
  });
});
