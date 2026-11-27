/**
 * `ops forecast record | check`. Judges: model — analytics (a senior with no work of their own, decision is lognormal
 * with mean 0.2 h and cv 1: P(decision > 0.5 h) = 1 − Φ((ln 0.5 − μ)/σ) ≈ 6.5 %; wait at an almost idle senior ≈ 0);
 * journal — the fixture generator scenario (4 of 9 requests unanswered for > 30 min).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from './ops-run.js';
import { waitOverShare, checkForecast, parseForecastArgs, wilson, MATCH_TOL, type ForecastRec } from './ops-forecast.js';
import { approvalRequests, verifyBotJournal } from './ops-calibrate-journal.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'bot-journal-synth.jsonl');
const J = readFileSync(FIX, 'utf-8');

const net = (approval = true): SandboxNet => ({
  source: { lambda: 0.6, cv: 1 },
  stations: [
    { id: 'P', label: 'Приемка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'V', prob: 1 }], ...(approval ? { approval: { share: 0.3, by: 'senior', mean: 0.2 } } : {}) },
    { id: 'V', label: 'Выдача', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'm1', label: 'Линия', skills: { P: 1, V: 1 } }, { id: 'm2', label: 'Линия 2', skills: { P: 1, V: 1 } }, ...(approval ? [{ id: 'senior', label: 'Старший', skills: {} }] : [])],
});

describe('Б-495: доля визитов шага с ожиданием > порога', () => {
  const isS = (n: string) => n === 'S';
  it('закрытые — по start/end; без отметки к концу окна — «> порога» только если уже прождал дольше; чужие шаги — мимо', () => {
    const v = [
      { node: 'S', arrival: 0, start: 0.6, end: 0.7 },  // waited 0.6 — more
      { node: 'S', arrival: 1, start: 1.5, end: 1.5 },  // exactly 0.5 (both wait and response) — NOT more
      { node: 'S', arrival: 2, start: 2.1, end: 2.7 },  // waited 0.1; response after 0.7
      { node: 'S', arrival: 9.0 },                      // open, has waited 1.0 by the end (10) — more
      { node: 'S', arrival: 9.8 },                      // open, has waited 0.2 — unknown
      { node: 'X', arrival: 0, start: 5, end: 6 },
    ];
    expect(waitOverShare(v, isS, 0.5, 10)).toEqual({ over: 2, counted: 4, share: 0.5 });
    expect(waitOverShare(v, isS, 0.5, 10, 'response')).toEqual({ over: 3, counted: 4, share: 0.75 });
    expect(waitOverShare([], isS, 0.5, 10).share).toBeNull();
  });
});

describe('Б-495: forecast check — ±30 % против журнала', () => {
  const r = verifyBotJournal(J); if (!r.ok) throw new Error('цепочка');
  const reqs = approvalRequests(r.records);
  const fc = (value: number, horizonDays = 0.4): ForecastRec => ({
    kind: 'ops-forecast', v: 1, id: `f${value}`, metric: 'senior-response-30m', label: '', thresholdH: 0.5, value, lo: value, hi: value, perRep: [value],
    recordedAt: '2026-11-24T08:00:00.000Z', horizonDays, checkAfter: '', measure: 'response', model: { file: 'n.json', sha256: '' }, steps: [], run: { replications: 1, seed: 1, warmup: 0, horizon: 1 },
  });
  it('журнал 4/9 = 44,4 %: прогноз 40 % — совпало, 34 % — нет (граница ±30 % от прогноза)', () => {
    expect(checkForecast(fc(0.4), r.records, reqs)).toMatchObject({ verdict: 'match', measured: { over: 4, counted: 9 } });
    expect(checkForecast(fc(0.34), r.records, reqs).verdict).toBe('miss');
    expect(checkForecast(fc(0.35), r.records, reqs).verdict).toBe('match'); // 0,35·1,3 = 0,455 ≥ 0,444
    expect(checkForecast(fc(0.6), r.records, reqs).verdict).toBe('match'); // 0,6·0,7 = 0,42 ≤ 0,444
    expect(checkForecast(fc(0.64), r.records, reqs).verdict).toBe('miss');
    expect(MATCH_TOL).toBe(0.3);
  });
  it('окно ещё не закрыто — «рано», а не вердикт; окно мимо запросов — «нет данных»', () => {
    expect(checkForecast(fc(0.4, 7), r.records, reqs).verdict).toBe('early');
    const later = { ...fc(0.4, 0.05), recordedAt: '2026-11-24T08:10:00.000Z' };
    expect(checkForecast(later, r.records, reqs).verdict).toBe('no-data');
  });
});

describe('Б-495: ops forecast record → check (файлы)', () => {
  it('прогноз модели ≈ аналитике; файл дописывается атомарно; check читает тот же файл', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfc-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(net()));
    writeFileSync(join(dir, 'j.jsonl'), J);
    const fcf = join(dir, 'fc.jsonl');
    const base = ['forecast', 'record', join(dir, 'net.json'), '--horizon-days', '0.4', '--forecasts', fcf, '--at', '2026-11-24T08:00:00Z', '--R', '4', '--warmup', '100', '--horizon', '3100'];
    const out: string[] = [];
    expect(await opsMain([...base, '--metric', 'senior-response-30m'], () => {}, (s) => out.push(s))).toBe(0);
    const resp = JSON.parse(out.join('')) as { result: ForecastRec };
    expect(resp.result.value).toBeGreaterThan(0.045);
    expect(resp.result.value).toBeLessThan(0.095);
    expect(resp.result.lo).toBeLessThanOrEqual(resp.result.value);
    expect(resp.result.hi).toBeGreaterThanOrEqual(resp.result.value);
    expect(resp.result.steps).toEqual(['P: согласование']);
    expect(resp.result.model.sha256).toMatch(/^[0-9a-f]{64}$/);
    out.length = 0;
    expect(await opsMain([...base, '--metric', 'senior-unanswered-30m'], () => {}, (s) => out.push(s))).toBe(0);
    const wait = JSON.parse(out.join('')) as { result: ForecastRec };
    expect(wait.result.value).toBeLessThan(0.03); // the senior is almost idle — a wait > 0.5 h is rare
    const recs = readFileSync(fcf, 'utf-8').trim().split('\n').map((l) => JSON.parse(l) as ForecastRec);
    expect(recs.map((x) => x.metric)).toEqual(['senior-response-30m', 'senior-unanswered-30m']);
    out.length = 0;
    expect(await opsMain(['forecast', 'check', fcf, join(dir, 'j.jsonl')], () => {}, (s) => out.push(s))).toBe(0);
    const chk = JSON.parse(out.join('')) as { status: string; result: { checks: Array<{ verdict: string; measured: { over: number; counted: number } }> } };
    // a wait forecast is not checked against the journal (the journal measures request → decision)
    expect(chk.result.checks.map((c) => c.verdict)).toEqual(['miss', 'incomparable']);
    expect(chk.result.checks[0]!.measured).toMatchObject({ over: 4, counted: 9 });
  }, 60_000);

  it('битый файл прогнозов не дописывается; модель без согласования и без --step — отказ; --step чужой — ошибка', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfc-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(net()));
    writeFileSync(join(dir, 'plain.json'), exportSandbox(net(false)));
    const fcf = join(dir, 'fc.jsonl');
    writeFileSync(fcf, '{"kind":"ops-forecast"}\nне json\n');
    const args = (m: string, extra: string[] = []) => ['forecast', 'record', join(dir, m), '--metric', 'senior-unanswered-30m', '--horizon-days', '7', '--forecasts', fcf, '--R', '2', '--warmup', '10', '--horizon', '210', ...extra];
    expect(await opsMain(args('net.json'), () => {}, () => {})).toBe(1);
    expect(readFileSync(fcf, 'utf-8')).toBe('{"kind":"ops-forecast"}\nне json\n');
    writeFileSync(fcf, '');
    const out: string[] = [];
    expect(await opsMain(args('plain.json'), () => {}, (s) => out.push(s))).toBe(1);
    expect(JSON.parse(out.join('')).errors[0].code).toBe('E_NO_STEP');
    out.length = 0;
    expect(await opsMain(args('plain.json', ['--step', 'НЕТ']), () => {}, (s) => out.push(s))).toBe(2);
    expect(JSON.parse(out.join('')).errors[0].code).toBe('E_ARGS');
    out.length = 0;
    expect(await opsMain(args('plain.json', ['--step', 'P']), () => {}, (s) => out.push(s))).toBe(0);
    expect(readFileSync(fcf, 'utf-8').trim().split('\n')).toHaveLength(1);
    expect(existsSync(fcf + '.tmp')).toBe(false);
    // the senior preset with --step is still checked against senior requests — the record has no journal steps
    expect(JSON.parse(readFileSync(fcf, 'utf-8').trim()).journalSteps).toBeUndefined();
  }, 60_000);

  it('аргументы: строгий разбор', () => {
    expect(parseForecastArgs(['forecast'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'record', 'n.json', '--metric', 'x', '--horizon-days', '7', '--forecasts', 'f'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'record', 'n.json', '--metric', 'senior-unanswered-30m', '--forecasts', 'f'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'record', 'n.json', '--metric', 'senior-unanswered-30m', '--horizon-days', '7'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'record', 'n.json', '--metric', 'senior-unanswered-30m', '--horizon-days', '7', '--forecasts', 'f', '--at', 'вчера'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'record', 'n.json', '--metric', 'senior-unanswered-30m', '--horizon-days', '7', '--forecasts', 'f', '--R', '1'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'check', 'f.jsonl'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'check', 'f.jsonl', 'j.jsonl', '--R', '3'])).toMatchObject({ ok: false });
    expect(parseForecastArgs(['forecast', 'record', 'n.json', '--metric', 'senior-unanswered-30m', '--horizon-days', '7', '--forecasts', 'f'])).toMatchObject({ ok: true });
  });
});

describe('Б-495: окно прогноза и схема конверта', () => {
  const r = verifyBotJournal(J); if (!r.ok) throw new Error('цепочка');
  const reqs = approvalRequests(r.records);
  it('запросы ДО даты прогноза в сверку не идут: окно с 13:00 — запросы №4…10 (90, 20, 31, 8, без ответа, отзыв 3, 15 мин)', () => {
    const f = { kind: 'ops-forecast', v: 1, id: 'w', metric: 'senior-response-30m', label: '', thresholdH: 0.5, measure: 'response', value: 0.5, lo: 0.5, hi: 0.5, perRep: [0.5],
      recordedAt: '2026-11-24T13:00:00.000Z', horizonDays: 0.2, checkAfter: '', model: { file: 'n', sha256: '' }, steps: [], run: { replications: 1, seed: 1, warmup: 0, horizon: 1 } } as ForecastRec;
    expect(checkForecast(f, r.records, reqs)).toMatchObject({ verdict: 'match', measured: { requests: 7, over: 3, counted: 6, withdrawnEarly: 1 } });
  });
  it('конверты record и check проходят contract/output.schema.json', async () => {
    const Ajv2020 = (await import('ajv/dist/2020.js')).default;
    const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
    const dir = mkdtempSync(join(tmpdir(), 'opsfc-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(net())); writeFileSync(join(dir, 'j.jsonl'), J);
    const fcf = join(dir, 'fc.jsonl');
    const docs: unknown[] = [];
    const cap = async (argv: string[]) => { const out: string[] = []; await opsMain(argv, () => {}, (s) => out.push(s)); docs.push(JSON.parse(out.join(''))); };
    await cap(['forecast', 'record', join(dir, 'net.json'), '--metric', 'senior-response-30m', '--horizon-days', '0.4', '--forecasts', fcf, '--at', '2026-11-24T08:00:00Z', '--R', '2', '--warmup', '10', '--horizon', '510']);
    await cap(['forecast', 'check', fcf, join(dir, 'j.jsonl')]);
    await cap(['forecast', 'check', fcf]);
    for (const d of docs) expect(check(d) ? true : ajv.errorsText(check.errors)).toBe(true);
    expect((docs as Array<{ status: string }>).map((d) => d.status)).toEqual(['ok', 'ok', 'error']);
  }, 60_000);
});
describe('ревью калибровки п.4: что меряет прогноз и в какой единице', () => {
  const r = verifyBotJournal(J); if (!r.ok) throw new Error('цепочка');
  const reqs = approvalRequests(r.records);
  const rec = (o: Partial<ForecastRec>): ForecastRec => ({
    kind: 'ops-forecast', v: 1, id: 'x', metric: 'senior-response-30m', label: '', thresholdH: 0.5, value: 0.4, lo: 0.4, hi: 0.4, perRep: [0.4],
    recordedAt: '2026-11-24T08:00:00.000Z', horizonDays: 0.4, checkAfter: '', measure: 'response', model: { file: 'n.json', sha256: '' }, steps: [], run: { replications: 1, seed: 1, warmup: 0, horizon: 1 }, ...o,
  });
  it('прогноз wait против журнала «запрос → решение» — incomparable, не match/miss; запись без measure — по метрике', () => {
    expect(checkForecast(rec({ metric: 'senior-unanswered-30m', measure: 'wait' }), r.records, reqs).verdict).toBe('incomparable');
    const noMeasure = (metric: string) => { const f = rec({ metric }) as Partial<ForecastRec>; delete f.measure; return f as ForecastRec; };
    expect(checkForecast(noMeasure('senior-unanswered-30m'), r.records, reqs).verdict).toBe('incomparable');
    expect(checkForecast(noMeasure('senior-response-30m'), r.records, reqs).verdict).toBe('match');
    expect(checkForecast(rec({}), r.records, reqs).verdict).toBe('match');
  });

  const scaled = (k: number, unitsPerWeek?: number): SandboxNet => {
    const n = net();
    n.source.lambda /= k;
    for (const s of n.stations) { s.serviceMean *= k; if (s.approval) s.approval.mean *= k; }
    if (unitsPerWeek !== undefined) n.costs = { unitsPerWeek };
    return n;
  };
  const rec2 = async (n: SandboxNet, k: number, metric = 'senior-response-30m') => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfc-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(n));
    const out: string[] = [];
    const code = await opsMain(['forecast', 'record', join(dir, 'net.json'), '--metric', metric, '--horizon-days', '7', '--forecasts', join(dir, 'fc.jsonl'), '--at', '2026-11-24T08:00:00Z', '--R', '3', '--warmup', String(100 * k), '--horizon', String(1100 * k)], () => {}, (s) => out.push(s));
    return { code, doc: JSON.parse(out.join('')) as { status: string; result: ForecastRec; errors: Array<{ code: string }>; warnings: Array<{ code: string }> } };
  };
  it('модель в минутах — тот же прогноз, что в часах (порог 30 мин, а не 0,5 мин); неизвестная единица — отказ', async () => {
    const h = await rec2(scaled(1, 168), 1);
    const m = await rec2(scaled(60, 10080), 60);
    expect(m.code).toBe(0);
    expect(m.doc.result.thresholdModel).toBe(30);
    expect(m.doc.result.modelUnit).toMatchObject({ short: 'мин', perHour: 60, assumed: false });
    expect(h.doc.result.thresholdModel).toBe(0.5);
    expect(Math.abs(m.doc.result.value - h.doc.result.value)).toBeLessThan(0.01);
    expect(m.doc.result.value).toBeLessThan(0.2); // without converting the threshold (0.5 min) almost every decision would be "later than the threshold"
    const bad = await rec2(scaled(1, 60), 1);
    expect([bad.code, bad.doc.status, bad.doc.errors[0]!.code]).toEqual([1, 'refused', 'E_TIME_UNIT']);
    const none = await rec2(scaled(1), 1, 'senior-unanswered-30m');
    expect(none.doc.warnings.map((w) => w.code).sort()).toEqual(['E_MEASURE', 'E_TIME_UNIT']);
    expect(none.doc.result.modelUnit!.assumed).toBe(true);
  }, 60_000);
});

describe('ревью калибровки п.5, п.6: допуск против шума выборки; журнал любого размера', () => {
  const r = verifyBotJournal(J); if (!r.ok) throw new Error('цепочка');
  const reqs = approvalRequests(r.records);
  const fc = (value: number): ForecastRec => ({
    kind: 'ops-forecast', v: 1, id: `f${value}`, metric: 'senior-response-30m', label: '', thresholdH: 0.5, value, lo: value, hi: value, perRep: [value],
    recordedAt: '2026-11-24T08:00:00.000Z', horizonDays: 0.4, checkAfter: '', measure: 'response', model: { file: 'n.json', sha256: '' }, steps: [], run: { replications: 1, seed: 1, warmup: 0, horizon: 1 },
  });
  it('интервал Уилсона 4 из 9 ≈ [18,9 %; 73,3 %]', () => {
    const w = wilson(4, 9);
    expect(w.lo).toBeCloseTo(0.1888, 3); expect(w.hi).toBeCloseTo(0.7333, 3);
    expect(wilson(0, 30).lo).toBe(0);
  });
  it('журнал 4/9: промах 34 % — в пределах шума (вердикт miss остаётся); промах 6,4 % — вне шума; совпадение — не помечается', () => {
    const a = checkForecast(fc(0.34), r.records, reqs);
    expect([a.verdict, a.noise!.withinNoise]).toEqual(['miss', true]);
    expect(a.text).toMatch(/в пределах шума выборки \(n=9/);
    const b = checkForecast(fc(0.064), r.records, reqs);
    expect([b.verdict, b.noise!.withinNoise]).toEqual(['miss', false]);
    expect(b.text).toMatch(/→ перекалибровка$/);
    const c = checkForecast(fc(0.4), r.records, reqs);
    expect([c.verdict, c.noise!.withinNoise]).toEqual(['match', false]);
  });
  it('журнал 0/30 (все ответы за минуту), прогноз 50 % — допуск выше интервала журнала: промах вне шума', () => {
    const t0 = Date.parse('2026-11-24T08:00:00.000Z') / 1000;
    const syn = Array.from({ length: 30 }, (_v, i) => ({ task: `t${i}`, at: t0 + i * 60, end: t0 + i * 60 + 60, how: 'approved' as const }));
    const x = checkForecast(fc(0.5), [{ ts: t0 + 86400 }], syn);
    expect([x.verdict, x.measured.counted, x.noise!.withinNoise]).toEqual(['miss', 30, false]);
  });
  it('ops forecast check: incomparable → E_MEASURE, промах в шуме → E_NOISE, промах вне шума — без предупреждения', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfc-'));
    const fcf = join(dir, 'fc.jsonl');
    writeFileSync(join(dir, 'j.jsonl'), J);
    writeFileSync(fcf, [fc(0.34), fc(0.064), { ...fc(0.4), id: 'w', metric: 'senior-unanswered-30m', measure: 'wait' }].map((x) => `${JSON.stringify(x)}\n`).join(''));
    const out: string[] = [];
    expect(await opsMain(['forecast', 'check', fcf, join(dir, 'j.jsonl')], () => {}, (s) => out.push(s))).toBe(0);
    const doc = JSON.parse(out.join('')) as { result: { checks: Array<{ verdict: string }> }; warnings: Array<{ code: string; text: string }> };
    expect(doc.result.checks.map((c) => c.verdict)).toEqual(['miss', 'miss', 'incomparable']);
    expect(doc.warnings.map((w) => `${w.code} ${w.text.split(':')[0]}`)).toEqual(['E_NOISE f0.34', 'E_MEASURE w']);
  });
  it('300 тыс. записей журнала — без RangeError (min/max циклом)', () => {
    const t0 = Date.parse('2026-11-24T08:00:00.000Z') / 1000;
    const recs = Array.from({ length: 300_000 }, (_v, i) => ({ ts: t0 + i }));
    expect(checkForecast(fc(0.5), recs, []).verdict).toBe('no-data');
  });
});
