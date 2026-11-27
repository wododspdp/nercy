/**
 * The newer outputs are described in `contract/output.schema.json` — LIVE command envelopes
 * (the shared event journal in calibrate-journal, restored work items, the forecast metric by template, ops calibrate --log,
 * "waiting for a place/server" in explain, ops apply-fit) pass the schema; broken ones do not (the schema guards something).
 * The input comes from real producers: engine visits → the shared journal (eventsCsv), the bot journal fixture, the autoservice case.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain } from '../cli/ops-run.js';
import { calibrateEventsApply, calibrateJournalApply } from '../cli/ops-calibrate-journal.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { visitLogRep } from '../logic/org-view.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
const ok = (doc: unknown): string | true => (check(doc) ? true : ajv.errorsText(check.errors));
const written = (d: unknown): any => JSON.parse(JSON.stringify(d, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));
const FX = fileURLToPath(new URL('../cli/__fixtures__/', import.meta.url));

/** a clinic in minutes: M/M/1, a 15-minute visit */
const clinic = (mean = 15, assumed = false): SandboxNet => ({
  source: { lambda: 0.05, cv: 1, shape: 'gamma' },
  stations: [{ id: 'priem', label: 'Приём', serviceMean: mean, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  costs: { unitsPerWeek: 10080 },
  ...(assumed ? { params: { 'priem.serviceMean': { tag: 'assumed', lo: 8, hi: 20, source: 'со слов администратора' } } } : {}),
});
const T0 = Date.parse('2026-08-01T00:00:00Z') / 1000;
const journal = (mean: number, seed: number, days: number): JEvent[] => {
  const rep = visitLogRep(clinic(mean), { seed, warmup: 2000, horizon: 2000 + days * 1440 }, 0);
  return (rep.eventLog ?? []).map((e) => ({ case: `s${seed}-${e.id}`, step: 'Приём', by: 'Врач-1', arrival: T0 + (e.arrival - 2000) * 60, start: T0 + (e.start - 2000) * 60, end: T0 + (e.end - 2000) * 60 }));
};
async function cli(argv: string[]): Promise<{ code: number; doc: any }> {
  const out: string[] = [];
  const code = await opsMain(argv, () => {}, (s) => out.push(s));
  return { code, doc: JSON.parse(out.join('')) };
}

describe('Б-600: calibrate-journal — общий журнал событий и восстановленные работы', () => {
  // 20 work items of 30 min + 5 with a restored end (as in ops-journal-events.test)
  const ev = (i: number, workMin: number, restored?: JEvent['restored']): JEvent => {
    const a = Date.parse('2026-11-02T08:00:00Z') / 1000 + i * 3600;
    return { case: `k${i}`, step: 'Приём', by: 'Врач-1', arrival: a, start: a + 600, end: a + 600 + workMin * 60, ...(restored ? { restored } : {}) };
  };
  const evs = [...Array.from({ length: 20 }, (_, i) => ev(i, 30)), ...Array.from({ length: 5 }, (_, i) => ev(20 + i, 120, ['end']))];
  const net = { ...clinic(20), stations: [{ ...clinic(20).stations[0]!, serviceMean: 20 }] };

  it('source: events (+ changes[].restored) проходит схему; цепочка/старший у events и отсутствие cases — отвергаются', () => {
    const doc = written(calibrateEventsApply(eventsCsv(evs), exportSandbox(net), { tz: 0, withRestored: true }).doc);
    expect(doc.status).toBe('ok');
    expect(doc.result.source).toBe('events');
    expect(doc.result.changes[0].restored).toBe(5);
    expect(ok(doc)).toBe(true);
    const bad = (f: (r: any) => void) => { const d = structuredClone(doc); f(d.result); return check(d); };
    expect(bad((r) => { r.chain = { ok: true, records: 1, tornRepaired: 0 }; })).toBe(false);
    expect(bad((r) => { r.senior = {}; })).toBe(false);
    expect(bad((r) => { delete r.cases; })).toBe(false);
    expect(bad((r) => { delete r.rejectedRows; })).toBe(false);
    expect(bad((r) => { r.source = 'bot'; })).toBe(false);
    expect(bad((r) => { r.changes[0].restored = 0; })).toBe(false);
  });

  it('журнал бота — прежний вид (chain/senior/tasks/reusedIds обязательны) проходит; без chain — нет', () => {
    const geo: SandboxNet = {
      source: { lambda: 0.6, cv: 1 },
      stations: [
        { id: 'P', label: 'Приемка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'V', prob: 1 }] },
        { id: 'V', label: 'Выдача', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      resources: [{ id: 'm1', label: 'Линия', skills: { P: 1, V: 1 } }],
      costs: { unitsPerWeek: 168 },
    };
    const doc = written(calibrateJournalApply(readFileSync(join(FX, 'bot-journal-pause.jsonl'), 'utf-8'), exportSandbox(geo), { tz: 0 }).doc);
    expect(doc.status).toBe('ok');
    expect(ok(doc)).toBe(true);
    const d = structuredClone(doc); delete d.result.chain;
    expect(check(d)).toBe(false);
  });
});

describe('Б-600: forecast record — метрика по шаблону и journalSteps', () => {
  it('response>15m@priem проходит схему; метрика вне шаблона — нет', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'u1-schema-fc-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const { code, doc } = await cli(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '7', '--forecasts', join(dir, 'f.jsonl'), '--at', '2026-11-02T08:00:00Z', '--R', '3', '--warmup', '2000', '--horizon', '40000']);
    expect(code).toBe(0);
    expect(doc.result.metric).toBe('response>15m@priem');
    expect(doc.result.journalSteps).toEqual(['priem', 'Приём']);
    expect(ok(doc)).toBe(true);
    for (const m of ['idle>15m@priem', 'wait>15@priem', 'wait>15m@', 'senior-anything']) {
      const d = structuredClone(doc); d.result.metric = m;
      expect(check(d), m).toBe(false);
    }
  }, 120_000);
});

describe('Б-600: ops calibrate --log — result.journal', () => {
  it('отложенная часть: split/unitSec/windows/targets(n)/check(censored)/notes проходят; порча — нет', async () => {
    const d = mkdtempSync(join(tmpdir(), 'u1-schema-cal-'));
    writeFileSync(join(d, 'net.json'), exportSandbox(clinic(10, true)));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(journal(15, 7, 20)));
    const { code, doc } = await cli(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--holdout', '0.25', '--out', '-', '--R', '3', '--warmup', '2000', '--horizon', '40000', '--budget', '6']);
    expect(code).toBe(0);
    const j = doc.result.journal;
    expect(j.split).toBe('holdout');
    expect(j.check.length).toBeGreaterThan(0);
    expect(ok(written(doc))).toBe(true);
    const bad = (f: (j: any) => void) => { const x = written(doc); f(x.result.journal); return check(x); };
    expect(bad((x) => { delete x.check[0].censored; })).toBe(false);
    expect(bad((x) => { x.split = 'random'; })).toBe(false);
    expect(bad((x) => { delete x.targets[0].n; })).toBe(false);
    expect(bad((x) => { x.windows[0].role = 'other'; })).toBe(false);
    expect(bad((x) => { delete x.notes; })).toBe(false);
  }, 300_000);
});

describe('Б-683: explain.waitCauses.asset', () => {
  it('кейс автосервиса: доля «ждут место» в explain проходит схему; доля > 1 — нет', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'u1-schema-ex-'));
    writeFileSync(join(dir, 'm.json'), readFileSync(join(FX, 'cases', 'autoservice.json'), 'utf-8'));
    const { code, doc } = await cli(['explain', join(dir, 'm.json'), '--no-levers', '--R', '3', '--seed', '1', '--warmup', '500', '--horizon', '4000']);
    expect(code).toBe(0);
    expect(doc.result.waitCauses.asset).toBeGreaterThan(0);
    expect(ok(doc)).toBe(true);
    const d = structuredClone(doc); d.result.waitCauses.asset = 2;
    expect(check(d)).toBe(false);
  }, 300_000);
});

describe('Б-623: ops apply-fit — meta.tool в схеме', () => {
  it('конверт apply-fit (через хаб ops) проходит схему', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'u1-schema-af-'));
    writeFileSync(join(dir, 'l.csv'), eventsCsv(journal(15, 3, 10)));
    expect((await cli(['discover', join(dir, 'l.csv'), '--out', join(dir, 'd.json'), '--fit-out', join(dir, 'f.json')])).code).toBe(0);
    const { code, doc } = await cli(['apply-fit', join(dir, 'd.json'), '--fits', join(dir, 'f.json'), '--out', join(dir, 'o.json')]);
    expect(code, JSON.stringify(doc.errors)).toBe(0);
    expect(doc.meta.tool).toBe('ops apply-fit');
    expect(ok(doc)).toBe(true);
  }, 120_000);
});
