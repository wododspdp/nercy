/**
 * Milestone exports (`ops import --spans`) and per-day counts (`report.daily`).
 * Judge: a synthetic flower-shop CRM export of the real form (`__fixtures__/import/flowers-milestones.synth.csv`, a
 * subset of an end-to-end run): only milestone timestamps (received, first reply, approved, assembled, delivered),
 * no "taken into work" time; a standard order has approved = first reply (approval skipped). Expected numbers are
 * counted from the raw CSV here, independently of the importer.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from './ops-run.js';
import { importApply, parseImportArgs } from './ops-import.js';
import { csvTable, dailyCounts, importEvents, ImportRefusal, validateMapping, type ImportMapping } from '../logic/import-adapters.js';
import { parseLog } from '../logic/import-log.js';
import { discoverNet, ENTRY_ID } from '../logic/discover.js';
import { isSpanRecord } from '../logic/event-journal.js';

const FX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'import');
const CSV = readFileSync(join(FX, 'flowers-milestones.synth.csv'), 'utf-8');
const MAP = JSON.parse(readFileSync(join(FX, 'flowers-milestones.map.json'), 'utf-8')) as ImportMapping;
const RAW = CSV.trim().split('\n').slice(1).map((l) => l.split(','));
// columns: order_id,channel,type,received_at,first_reply_at,approved_at,assembled_at,delivered_at
const ZERO_APPROVE = RAW.filter((r) => r[4] === r[5]).length;
const ZERO_REPLY = RAW.filter((r) => r[3] === r[4]).length;

const imp = (spans: boolean) => importEvents(csvTable(CSV), MAP, { adapter: 'csv', ...(spans ? { spans } : {}) });
const discover = (csv: string) => {
  const p = parseLog(csv);
  expect(p.unrecognized).toEqual([]);
  return discoverNet(p.records, { unitSec: 3600, iso: true, originSec: p.originSec, tzOffsetH: 0 });
};

describe('ops import --spans: milestone export → time between marks, waiting included', () => {
  it('fixture has both zero-length kinds (guards the test itself)', () => {
    expect(ZERO_APPROVE).toBeGreaterThan(5);
    expect(ZERO_REPLY).toBe(2);
  });

  it('start := previous mark, written as restored; zero-length step is not visited, except the first step', () => {
    const r = imp(true);
    const byCase = new Map<string, string[]>();
    for (const e of r.events) (byCase.get(e.case) ?? byCase.set(e.case, []).get(e.case)!).push(e.step);
    for (const row of RAW) {
      const steps = byCase.get(row[0]!)!;
      // approval skipped ⇔ approved = first reply
      expect(steps.includes('approve')).toBe(row[4] !== row[5]);
      // the first step is kept even when its mark equals the arrival
      expect(steps.includes('reply')).toBe(true);
    }
    for (const e of r.events) {
      expect(e.start).toBe(e.arrival);
      expect(e.restored).toEqual(['start']);
    }
    expect(r.report.spans).toEqual({ steps: ['reply', 'approve', 'assemble', 'deliver'], skipped: { approve: ZERO_APPROVE }, entryZero: ZERO_REPLY });
    expect(r.report.events.written).toBe(RAW.length * 4 - ZERO_APPROVE);
    expect(r.report.missing.start).toBe(0);
    expect(r.report.assumptions.join(' ')).toMatch(/время между отметками.*ожидание включено.*не чистое время работы/);
    expect(r.report.warnings.join(' ')).not.toMatch(/нет «взято»/);
    // the journal carries the marker: parseLog → isSpanRecord on every visit
    expect(parseLog(r.csv).records.every(isSpanRecord)).toBe(true);
  });

  it('without --spans: the warning names the option and the zero-length marks', () => {
    const r = imp(false);
    const w = r.report.warnings.join('\n');
    expect(w).toMatch(/нет «взято».*режим отметок.*"spans": true.*--spans/);
    expect(w).toContain(`«approve» ${ZERO_APPROVE}`);
    expect(r.report.spans).toBeUndefined();
    expect(r.events.every((e) => e.start === undefined && e.restored === undefined)).toBe(true);
  });

  it('discover on a spans journal: no fake edges or entry; times labelled "between marks", never "measured"', () => {
    const { net, report } = discover(imp(true).csv);
    const edges = report.edges.map((e) => `${e.from}>${e.to}`).sort();
    expect(edges).toEqual(['approve>assemble', 'assemble>deliver', 'deliver>SINK', 'reply>approve', 'reply>assemble']);
    expect(report.rare).toEqual([]);
    expect(report.entries.map((e) => e.node)).toEqual(['reply']);
    expect(net.stations.some((s) => s.id === ENTRY_ID)).toBe(false);
    for (const s of report.steps) expect(s.between).toBe(true);
    for (const id of ['reply', 'approve', 'assemble', 'deliver']) {
      const m = net.params![`${id}.serviceMean`]!;
      expect(m.tag).toBe('assumed');
      expect(m.source).toMatch(/время между отметками, ожидание включено \(не чистая работа\)/);
    }
    expect(report.warnings.join(' ')).toMatch(/время между отметками.*не чистое время работы/);
  });

  it('discover on the plain milestone journal (no --spans) keeps its old behaviour: no "between" flag', () => {
    const { report } = discover(imp(false).csv);
    for (const s of report.steps) expect(s.between).toBeUndefined();
  });

  it('mapping: spans must be boolean and only with "steps"', () => {
    expect(() => validateMapping({ ...MAP, spans: 'yes' })).toThrow(ImportRefusal);
    expect(() => validateMapping({ case: 'id', step: 's', arrival: 'a', time: { format: 'iso' }, spans: true })).toThrow(/только со «steps»/);
    expect(validateMapping({ ...MAP, spans: true }).spans).toBe(true);
  });
});

describe('ops import: jobs per day and per weekday (report.daily)', () => {
  it('counts equal the raw CSV per received date; a day without jobs inside the period is 0', () => {
    const d = imp(false).report.daily!;
    const raw = new Map<string, number>();
    for (const r of RAW) raw.set(r[3]!.slice(0, 10), (raw.get(r[3]!.slice(0, 10)) ?? 0) + 1);
    for (const x of d.days) expect(x.n).toBe(raw.get(x.date) ?? 0);
    expect(d.days.reduce((a, x) => a + x.n, 0)).toBe(RAW.length);
    expect(d.days[0]!.date).toBe([...raw.keys()].sort()[0]);
    expect(d.days.find((x) => x.date === '2026-11-08')).toEqual({ date: '2026-11-08', weekday: 'вс', n: 0 });
    const fri = d.weekdays.find((w) => w.weekday === 'пт')!;
    const friDays = d.days.filter((x) => x.weekday === 'пт').map((x) => x.n);
    expect(fri).toEqual({ weekday: 'пт', days: friDays.length, total: friDays.reduce((a, b) => a + b, 0), min: Math.min(...friDays), max: Math.max(...friDays), mean: Math.round(friDays.reduce((a, b) => a + b, 0) / friDays.length * 10) / 10 });
    expect(d.tz).toBe('UTC');
  });

  it('the local day follows the applied zone (a job at 23:30 UTC is the next day at +03:00)', () => {
    const t = Date.UTC(2026, 10, 2, 23, 30) / 1000;
    expect(dailyCounts([{ case: 'a', arrival: t }], 'UTC')!.days).toEqual([{ date: '2026-11-02', weekday: 'пн', n: 1 }]);
    expect(dailyCounts([{ case: 'a', arrival: t }], '+03:00')!.days).toEqual([{ date: '2026-11-03', weekday: 'вт', n: 1 }]);
    expect(dailyCounts([{ case: 'a', arrival: t }], 'Europe/Moscow')!.days[0]!.date).toBe('2026-11-03');
    // a job is counted once, on its earliest arrival
    expect(dailyCounts([{ case: 'a', arrival: t }, { case: 'a', arrival: t + 86400 }], 'UTC')!.days).toEqual([{ date: '2026-11-02', weekday: 'пн', n: 1 }]);
  });
});

describe('ops import --spans: command line', () => {
  it('flag parsed; repeated or with bot refused; mapping option is the same as the flag', () => {
    const p = parseImportArgs(['import', 'x.csv', '--adapter', 'csv', '--map', 'm.json', '--spans', '--out', 'j.csv']);
    expect(p.ok && p.a.spans).toBe(true);
    expect(parseImportArgs(['import', 'x.csv', '--adapter', 'csv', '--map', 'm.json', '--spans', '--spans', '--out', 'j.csv']).ok).toBe(false);
    expect(parseImportArgs(['import', 'x.jsonl', '--adapter', 'bot', '--spans', '--out', 'j.csv']).ok).toBe(false);
    const viaFlag = importApply(CSV, JSON.stringify(MAP), { adapter: 'csv', spans: true, journalName: 'j.csv' });
    const viaMap = importApply(CSV, JSON.stringify({ ...MAP, spans: true }), { adapter: 'csv', journalName: 'j.csv' });
    expect(viaFlag.csv).toBe(viaMap.csv);
  });

  it('real run: journal written, text shows between-marks wording and per-weekday counts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-spans-'));
    writeFileSync(join(dir, 'orders.csv'), CSV); writeFileSync(join(dir, 'map.json'), JSON.stringify(MAP));
    const log: string[] = []; let out = '';
    const code = await opsMain(['import', join(dir, 'orders.csv'), '--adapter', 'csv', '--map', join(dir, 'map.json'), '--spans', '--out', join(dir, 'j.csv')], (s) => log.push(s), (s) => { out += s; });
    expect(code).toBe(0);
    const doc = JSON.parse(out) as { result: { report: { spans: unknown; daily: { weekdays: unknown[] } } }; meta: { spans?: boolean } };
    expect(doc.meta.spans).toBe(true);
    expect(doc.result.report.daily.weekdays.length).toBeGreaterThan(0);
    const text = log.join('\n');
    expect(text).toMatch(/режим отметок: время шагов .* между отметками, ожидание включено \(не чистая работа\)/);
    expect(text).toMatch(/заявок по дням недели \(UTC;.*пт /);
    expect(readFileSync(join(dir, 'j.csv'), 'utf-8').split('\n')[1]).toMatch(/,взято$/);
  });
});
