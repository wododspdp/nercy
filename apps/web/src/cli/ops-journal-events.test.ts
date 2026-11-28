/**
 * Generic event journal. The bot journal is just one adapter; there is one calibrator.
 * Judges: fixture generator scenarios (committed `__fixtures__/bot-journal-*.jsonl` — written by the bot's own journal writer, outside this repository; --pause: work without
 * pauses is exactly 30 min, pauses 0/10/20 min) and arithmetic on restored rows defined in the test.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from './ops-run.js';
import { botEvents, calibrateEventsApply, calibrateJournalApply, isBotJournal, lifecycles, verifyBotJournal } from './ops-calibrate-journal.js';
import { eventsCsv, parseRestored, readEventsCsv, stepObservations, type JEvent } from '../logic/event-journal.js';
import { exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const FX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__');
const SYNTH = readFileSync(join(FX, 'bot-journal-synth.jsonl'), 'utf-8');
const EDGE = readFileSync(join(FX, 'bot-journal-edge.jsonl'), 'utf-8');
const PAUSE = readFileSync(join(FX, 'bot-journal-pause.jsonl'), 'utf-8');
const BOM = String.fromCharCode(0xfeff);

const geoNet = (): SandboxNet => ({
  source: { lambda: 0.6, cv: 1 },
  stations: [
    { id: 'P', label: 'Приемка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'V', prob: 1 }] },
    { id: 'V', label: 'Выдача', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'm1', label: 'Линия', skills: { P: 1, V: 1 } }],
  costs: { unitsPerWeek: 168 },
});
/** clinic: a reception step in minutes — another business, the same calibrator */
const clinic = (): SandboxNet => ({
  source: { lambda: 3, cv: 1 },
  stations: [{ id: 'priem', label: 'Приём', serviceMean: 20, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  costs: { unitsPerWeek: 10080 },
});
const chain = (t: string) => { const r = verifyBotJournal(t); if (!r.ok) throw new Error(r.why); return r.records; };

describe('Б-513: паузы вычитаются из работы (журнал бота, настоящий писатель)', () => {
  it('20 приёмок: работа без пауз 30 мин (с паузами было бы 40) → serviceMean 0,5 ч; ожидание 5 мин', () => {
    const x = calibrateJournalApply(PAUSE, exportSandbox(geoNet()), { tz: 0 });
    expect(x.doc.status).toBe('ok');
    const p = x.doc.result!.kinds.find((k) => k.kind === 'приёмка')!;
    expect([p.work.n, p.work.mean, p.work.cv, p.wait.n, p.wait.median]).toEqual([20, 0.5, 0, 20, 0.08333]);
    // serviceMean is already 0.5 — only cv is edited (1 → 0): pauses inflated neither the mean nor the spread
    expect(x.doc.result!.changes).toEqual([{ step: 'P', field: 'serviceCv', from: 1, to: 0, n: 20 }]);
  });
  it('адаптер: длительность = закрыто − взято − паузы; без пауз — длительности нет (работа = завершено − взято)', () => {
    const ev = botEvents(lifecycles(chain(PAUSE)).cycles);
    expect(ev.slice(0, 3).map((e) => [e.workSec, e.end! - e.start!])).toEqual([[undefined, 1800], [1800, 2400], [1800, 3000]]);
    expect(stepObservations(ev)[0]!.pausesSubtracted).toBe(13);
  });
});

describe('У-2: журнал бота = адаптер к общему журналу; общий калибратор даёт те же числа', () => {
  for (const [name, text] of [['synth', SYNTH], ['edge', EDGE]] as const) {
    it(`${name}: бот → CSV общего журнала → калибратор: ожидание/работа/правки как у пути бота`, () => {
      const m = exportSandbox(geoNet());
      const bot = calibrateJournalApply(text, m, { tz: 4 }).doc.result!;
      const csv = eventsCsv(botEvents(lifecycles(chain(text)).cycles));
      const evd = calibrateEventsApply(csv, m, { tz: 4 }).doc;
      expect(evd.status).toBe('ok');
      const ev = evd.result!;
      const pick = (k: typeof bot.kinds[number]) => [k.kind, k.step, k.cycles, k.wait, k.work, k.takeUnknown, k.openAtEnd, k.waitByHour, k.workByHour];
      expect(ev.kinds.map(pick)).toEqual(bot.kinds.map(pick));
      expect(ev.changes).toEqual(bot.changes);
      expect(ev.lowData).toEqual(bot.lowData);
      // not the period: the bot computes it over all records (including non-tasks: readings), the event journal — over visits
    });
  }
  it('формат определяется по первому символу: «{» — журнал бота, иначе CSV', () => {
    expect([isBotJournal(SYNTH), isBotJournal(`${BOM}  {"n":1}`), isBotJournal('заявка,этап\n')]).toEqual([true, true, false]);
  });
});

describe('Б-54: восстановленное время не выдаётся за замер', () => {
  const ev = (i: number, workMin: number, restored?: JEvent['restored']): JEvent => {
    const a = Date.parse('2026-11-02T08:00:00Z') / 1000 + i * 3600;
    return { case: `k${i}`, step: 'Приём', by: 'Врач-1', arrival: a, start: a + 600, end: a + 600 + workMin * 60, ...(restored ? { restored } : {}) };
  };
  const evs = [...Array.from({ length: 20 }, (_, i) => ev(i, 30)), ...Array.from({ length: 5 }, (_, i) => ev(20 + i, 120, ['end']))];
  it('без флага: 5 работ с восстановленным концом не в числе — 30 мин, «замер»; предупреждение E_RESTORED', () => {
    const r = calibrateEventsApply(eventsCsv(evs), exportSandbox(clinic()), { tz: 0 });
    expect(r.doc.result!.changes).toEqual([{ step: 'priem', field: 'serviceMean', from: 20, to: 30, n: 20 }, { step: 'priem', field: 'serviceCv', from: 1, to: 0, n: 20 }]);
    expect(r.doc.warnings.map((w) => w.code)).toContain('E_RESTORED');
    const net = importSandbox(r.netOut!).net;
    expect(net.params?.['priem.serviceMean']).toMatchObject({ tag: 'measured', sources: [{ kind: 'log', note: 'общий журнал событий: 20 закрытых работ, мин' }] });
  });
  it('--with-restored: (20·30 + 5·120)/25 = 48 мин, метка «условно» с источником «из них 5 восстановлено»', () => {
    const r = calibrateEventsApply(eventsCsv(evs), exportSandbox(clinic()), { tz: 0, withRestored: true });
    expect(r.doc.result!.changes[0]).toEqual({ step: 'priem', field: 'serviceMean', from: 20, to: 48, n: 25, restored: 5 });
    const net = importSandbox(r.netOut!).net;
    expect(net.params?.['priem.serviceMean']).toMatchObject({ tag: 'assumed', sources: [{ kind: 'log', note: 'общий журнал событий: 25 закрытых работ, из них 5 восстановлено (не замер), мин' }] });
  });
  it('восстановленное поступление — не в ожидании; неизвестное слово — все времена восстановлены, с предупреждением', () => {
    expect(parseRestored('поступление, взято')).toEqual({ fields: ['arrival', 'start'] });
    expect(parseRestored('да')).toEqual({ fields: ['arrival', 'start', 'end'] });
    expect(parseRestored('вручную')).toEqual({ fields: ['arrival', 'start', 'end'], unknown: 'вручную' });
    const csv = eventsCsv([ev(0, 30), ev(1, 30, ['arrival'])]).replace(/,поступление\n$/, ',вручную\n');
    const r = readEventsCsv(csv);
    if ('error' in r) throw new Error(r.error);
    expect(r.events[1]!.restored).toEqual(['arrival', 'start', 'end']);
    expect(r.warnings.join(' ')).toMatch(/«вручную» не известно/);
    const r2 = readEventsCsv(eventsCsv([ev(0, 30), ev(1, 30, ['arrival'])]));
    if ('error' in r2) throw new Error(r2.error);
    const o = stepObservations(r2.events)[0]!;
    expect([o.waits.filter((w) => !w.restored).length, o.works.filter((w) => !w.restored).length, o.arrivalRestored]).toEqual([1, 2, 1]);
  });
  it('исход «отказ» — ожидание в счёт, работа нет', () => {
    const r = readEventsCsv(eventsCsv([{ ...ev(0, 30), outcome: 'отказ' }, ev(1, 30)]));
    if ('error' in r) throw new Error(r.error);
    const o = stepObservations(r.events)[0]!;
    expect([o.waits.length, o.works.length, o.notDone]).toEqual([2, 1, 1]);
  });
  it('числовое время без даты — отказ с причиной (единицы неизвестны)', () => {
    const r = calibrateEventsApply('заявка,этап,поступление,взято в работу,завершено\n1,Приём,0,10,40\n', exportSandbox(clinic()), { tz: 0 });
    expect(r.doc.status).toBe('refused');
    expect(r.doc.errors[0]!.code).toBe('E_TIME');
  });
});

describe('У-2: ops calibrate-journal --events-out → тот же журнал как CSV, его же читает команда', () => {
  it('бот → events.csv → calibrate-journal events.csv: те же правки', async () => {
    const d = mkdtempSync(join(tmpdir(), 'jev-'));
    const jf = join(d, 'j.jsonl'); const mf = join(d, 'm.json'); const ef = join(d, 'ev.csv');
    writeFileSync(jf, SYNTH); writeFileSync(mf, exportSandbox(geoNet()));
    const out: string[] = []; const log: string[] = [];
    expect(await opsMain(['calibrate-journal', jf, '--model', mf, '--events-out', ef], (s) => log.push(s), (s) => out.push(s))).toBe(0);
    const a = JSON.parse(out.pop()!);
    expect(readFileSync(ef, 'utf-8').split('\n')[0]).toBe('заявка,класс,этап,исполнитель,поступление,взято в работу,завершено,длительность,исход,восстановлено');
    expect(await opsMain(['calibrate-journal', ef, '--model', mf], (s) => log.push(s), (s) => out.push(s))).toBe(0);
    const b = JSON.parse(out.pop()!);
    expect(b.meta.source).toBe('events');
    expect(b.result.changes).toEqual(a.result.changes);
    expect(await opsMain(['calibrate-journal', ef, '--model', mf, '--events-out', join(d, 'x.csv')], (s) => log.push(s), (s) => out.push(s))).toBe(2);
    expect(await opsMain(['calibrate-journal', jf, '--model', mf, '--events-out', jf], (s) => log.push(s), (s) => out.push(s))).toBe(2);
  });
});
