/**
 * Forecast registry (track record). Judges: arithmetic on given shares (quantiles, Wilson, final criterion); chain —
 * an edit/insertion/reordering of a registry line is caught; re-registration — refusal, file byte-for-byte; the check
 * journal is ENGINE visits (the real producer, `modelLogCsv`), model time (min) converted to ISO from the window date.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsForecastMain, parseForecastMetric, checkForecast, checkForecastEvents, type ForecastRec } from './ops-forecast.js';
import { APPROVAL_POP, NAIVE_MIN_HIST, intervalScore, naiveBase, isApprovalMetric, journalPopulation, DEFAULT_METRIC, FINAL_MIN_HIT, FINAL_MIN_N, MIN_WINDOW_VISITS, PRED_MAX_WIDTH, PRED_MIN_WINDOWS, inPred, informative, volumeMismatch, predInterval, recordHash, reregistration, trackRecord, verifyChain, wilsonCi, type TrackRow } from './forecast-registry.js';
import { modelLogCsv } from '../logic/backtest.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

/** clinic in minutes: M/M/1, λ = 1/20, μ = 1/15 (≈ 72 patients a day) */
const clinic = (): SandboxNet => ({
  source: { lambda: 0.05, cv: 1, shape: 'gamma' },
  stations: [{ id: 'priem', label: 'Приём', serviceMean: 15, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  costs: { unitsPerWeek: 10080 },
});
/** rental with senior approval (in hours) — for the default metric "response later than 30 min" */
const rental = (): SandboxNet => ({
  source: { lambda: 0.6, cv: 1 },
  stations: [
    { id: 'P', label: 'Приемка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }], approval: { share: 0.3, by: 'senior', mean: 0.2 } },
  ],
  resources: [{ id: 'm1', label: 'Линия', skills: { P: 1 } }, { id: 'm2', label: 'Линия 2', skills: { P: 1 } }, { id: 'senior', label: 'Старший', skills: {} }],
  costs: { unitsPerWeek: 168 },
});

type Doc = { status: string; result: Record<string, unknown>; errors: Array<{ code: string; text: string }>; warnings: Array<{ code: string; text: string }> };
const run = async (argv: string[], nowIso: string): Promise<{ code: number; doc: Doc; log: string[] }> => {
  const out: string[] = []; const log: string[] = [];
  const code = await opsForecastMain(argv, (s) => log.push(s), (s) => out.push(s), () => Date.parse(nowIso));
  return { code, doc: JSON.parse(out.join('')) as Doc, log };
};
const T0 = '2027-03-01T08:00:00.000Z';
const day = (k: number): string => new Date(Date.parse(T0) + k * 86400_000).toISOString();

describe('U2-П4: предсказательный интервал и track record — арифметика', () => {
  it('квантили 10 % / 90 % по долям окон (R-7); окон < 10 — отказ с причиной', () => {
    const s = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    expect(predInterval(s, s.map(() => 50), 0.8, 1440)).toMatchObject({ level: 0.8, lo: 0.1, hi: 0.9, windows: 11, medianN: 50 });
    expect(predInterval(s.slice(0, PRED_MIN_WINDOWS), s.map(() => 1), 0.8, 1)).toMatchObject({ windows: 10 });
    expect(typeof predInterval(s.slice(0, PRED_MIN_WINDOWS - 1), [], 0.8, 1)).toBe('string');
    expect([inPred(0.1, { lo: 0.1, hi: 0.2 }), inPred(0.2, { lo: 0.1, hi: 0.2 }), inPred(0.21, { lo: 0.1, hi: 0.2 }), inPred(0.09, { lo: 0.1, hi: 0.2 })]).toEqual([true, true, false, false]);
  });
  const row = (i: number, share: number, o: Partial<TrackRow> = {}): TrackRow => ({ id: `r${i}`, verdict: 'match', forecast: 0.5, share, pred: { level: 0.8, lo: 0.4, hi: 0.6 }, registered: true, retro: false, is: { model: 0.2, naive: 0.3 }, ...o });
  const rows = (hits: number, n: number, missShare = 0.7) => Array.from({ length: n }, (_v, i) => row(i, i < hits ? 0.5 : missShare));
  it('критерий финала: ровно 10 прогнозов и ровно 70 % — выполнен; 9 — нет; 10 и 60 % — нет', () => {
    expect([FINAL_MIN_N, FINAL_MIN_HIT]).toEqual([10, 0.7]);
    const ok = trackRecord(rows(7, 10), null);
    expect([ok.n, ok.hits, ok.hitRate, ok.final.passed]).toEqual([10, 7, 0.7, true]);
    expect(ok.final.text).toMatch(/ВЫПОЛНЕН — 10 прогнозов, попало 7 \(70 %/);
    const few = trackRecord(rows(9, 9), null);
    expect([few.final.passed, few.calibration.verdict]).toEqual([false, 'too-few']);
    expect(few.final.text).toMatch(/НЕ выполнен — в счёте 9 прогнозов из нужных 10/);
    const low = trackRecord(rows(6, 10), null);
    expect(low.final.passed).toBe(false);
    expect(low.final.text).toMatch(/попало 6 из 10 \(60 % < 70 %\)/);
  });
  it('в счёт — только зарегистрированные, не задним числом, с закрытым окном, данными и интервалом', () => {
    const t = trackRecord([
      ...rows(10, 10),
      row(20, 0.5, { registered: false }), row(21, 0.5, { retro: true }), row(22, 0.5, { verdict: 'early' }),
      row(23, 0.5, { verdict: 'no-data' }), row(24, 0.5, { verdict: 'incomparable' }), { ...row(25, 0.5), pred: undefined },
    ], { seq: 16, hash: 'a'.repeat(64) });
    expect([t.total, t.n, t.hits]).toEqual([16, 10, 10]);
    expect(t.excluded).toEqual({ unregistered: 1, retro: 1, early: 1, noData: 1, incomparable: 1, noPred: 1, uninformative: 0, lowVolume: 0 });
    expect(t.head).toEqual({ seq: 16, hash: 'a'.repeat(64) });
  });
  it('повторное ревью u2p4 (B1): финал требует «точнее наивного» — нет базы у ≥ 10 окон → не проверено; хуже базы → не выполнен', () => {
    const base = rows(8, 10);
    expect(trackRecord(base, null)).toMatchObject({ final: { passed: true }, skill: { verdict: 'better', n: 10, model: 0.2, naive: 0.3 } });
    const none = trackRecord(base.map((r) => ({ ...r, is: undefined })), null);
    expect([none.final.passed, none.skill.verdict]).toEqual([false, 'not-checked']);
    expect(none.final.text).toMatch(/НЕ выполнен .*НЕ проверена: наивная база .* есть у 0 окон/);
    const nine = trackRecord(base.map((r, i) => (i === 0 ? { ...r, is: undefined } : r)), null);
    expect(nine.skill).toMatchObject({ verdict: 'not-checked', n: 9 });
    const worse = trackRecord(base.map((r) => ({ ...r, is: { model: 0.3, naive: 0.2 } })), null);
    expect([worse.final.passed, worse.skill.verdict]).toEqual([false, 'worse']);
    expect(worse.final.text).toMatch(/НЕ точнее наивного/);
    const tie = trackRecord(base.map((r) => ({ ...r, is: { model: 0.25, naive: 0.25 } })), null);
    expect(tie.skill.verdict).toBe('worse'); // a tie is not "better"
  });
  it('interval score и наивная база: арифметика', () => {
    expect(intervalScore(0.4, 0.6, 0.5, 0.8)).toBeCloseTo(0.2, 12);
    expect(intervalScore(0.4, 0.6, 0.3, 0.8)).toBeCloseTo(0.2 + 10 * 0.1, 12); // 2/α = 10
    expect(intervalScore(0.4, 0.6, 0.7, 0.8)).toBeCloseTo(0.2 + 10 * 0.1, 12);
    // history 2 days, 200 visits, share 0.5 → window 1 day: n = 100, 80 % Wilson ≈ 0.5 ± 0.064
    const b = naiveBase(0.5, 200, 2 * 86400, 86400, 0.8) as { n: number; lo: number; hi: number };
    expect(b.n).toBe(100); expect(b.lo).toBeCloseTo(0.4363, 3); expect(b.hi).toBeCloseTo(0.5637, 3);
    expect(typeof naiveBase(0.5, 200, 0.5 * 86400, 86400, 0.8)).toBe('string');  // history shorter than the window
    expect(typeof naiveBase(0.5, NAIVE_MIN_HIST - 1, 2 * 86400, 86400, 0.8)).toBe('string');
    expect(typeof naiveBase(0.5, NAIVE_MIN_HIST, 2 * 86400, 86400, 0.8)).toBe('object');
    expect(typeof naiveBase(null, 500, 2 * 86400, 86400, 0.8)).toBe('string');
  });
  it('калибровка: 80 % интервалы ловят 16 из 20 — согласуется; 10 из 20 — узкие, факт выше → модель занижает; 20 из 20 — широкие', () => {
    expect(trackRecord(rows(16, 20), null).calibration).toMatchObject({ verdict: 'consistent', nominal: 0.8, coverage: 0.8, above: 4, below: 0 });
    const narrow = trackRecord(rows(10, 20), null).calibration;
    expect([narrow.verdict, narrow.above]).toEqual(['narrow', 10]);
    expect(narrow.text).toMatch(/модель занижает/);
    expect(trackRecord(rows(10, 20, 0.3), null).calibration.text).toMatch(/модель завышает/);
    expect(trackRecord(rows(20, 20), null).calibration.verdict).toBe('wide');
  });
  it('смещение: факт − прогноз; систематически выше — «занижает», в обе стороны — не видно', () => {
    const up = trackRecord(Array.from({ length: 10 }, (_v, i) => row(i, 0.55 + 0.001 * i)), null).bias;
    expect(up.mean).toBeCloseTo(0.0545, 4);
    expect(up.text).toMatch(/ЗАНИЖАЕТ/);
    const both = trackRecord(Array.from({ length: 10 }, (_v, i) => row(i, i % 2 === 0 ? 0.45 : 0.55)), null).bias;
    expect(both.mean).toBeCloseTo(0, 10);
    expect(both.mae).toBeCloseTo(0.05, 10);
    expect(both.text).toMatch(/не видно/);
    expect(trackRecord(Array.from({ length: 10 }, (_v, i) => row(i, 0.45 - 0.001 * i)), null).bias.text).toMatch(/ЗАВЫШАЕТ/);
  });
  it('ревью u2p4 (блок 1): повтор — окна перекрываются и шаги пересекаются, любая метрика; встык, чужие шаги, задним числом, без хэша — нет', () => {
    const H = 'f'.repeat(64);
    const r = (metric: string, at: string, days: number, steps = ['a'], o: { retro?: boolean; hash?: string } = { hash: H }) => ({ id: `${metric}@${at}#${steps.join(',')}`, metric, recordedAt: at, horizonDays: days, steps, ...o });
    const ex = [r('response>30m@a', day(0), 1)];
    expect(reregistration(ex, r('response>30m@a', day(0.5), 1))?.id).toBe(`response>30m@a@${day(0)}#a`);
    expect(reregistration(ex, r('response>30m@a', day(-0.5), 1))).not.toBeNull();
    expect(reregistration(ex, r('response>30m@a', day(1), 1))).toBeNull();   // adjacent
    expect(reregistration(ex, r('response>30m@a', day(-1), 1))).toBeNull();  // adjacent on the left
    // threshold synonyms, a neighbouring threshold, another measure — the same visits: a repeat
    for (const m of ['response>0.5h@a', 'response>30мин@a', 'response>30.0m@a', 'response>45m@a', 'wait>30m@a']) expect(reregistration(ex, r(m, day(0), 1))).not.toBeNull();
    // step sets: a / a,b / b,a intersect; b does not; case and "yo"/"e" are not distinguished
    expect(reregistration(ex, r('response>30m@a,b', day(0), 1, ['b', 'a']))).not.toBeNull();
    expect(reregistration([r('x', day(0), 1, ['Приём'])], r('y', day(0), 1, ['приём']))).not.toBeNull();
    expect(reregistration(ex, r('response>30m@b', day(0), 1, ['b']))).toBeNull();
    // back-dated — neither blocks nor is blocked; an old unhashed one does not block
    expect(reregistration([r('m', day(0), 1, ['a'], { retro: true, hash: H })], r('m', day(0), 1))).toBeNull();
    expect(reregistration(ex, r('m', day(0), 1, ['a'], { retro: true }))).toBeNull();
    expect(reregistration([r('m', day(0), 1, ['a'], {})], r('m', day(0), 1))).toBeNull();
  });
  const rowI = (o: Partial<TrackRow>): TrackRow => ({ id: 'x', verdict: 'match', forecast: 0.5, share: 0.5, pred: { level: 0.8, lo: 0.4, hi: 0.6 }, registered: true, retro: false, counted: 50, medianN: 50, is: { model: 0.2, naive: 0.3 }, ...o });
  it('ревью u2p4 (блок 2): [0;0], [1;1] и ширина ≥ 0,5 — не в счёт; < 5 визитов — не в счёт; объём ×2 и > 3√n — промах', () => {
    expect([informative({ lo: 0, hi: 0 }), informative({ lo: 1, hi: 1 }), informative({ lo: 0, hi: 1 }), informative({ lo: 0.2, hi: 0.7 }), informative({ lo: 0.2, hi: 0.69 }), informative({ lo: 0.3, hi: 0.3 }), informative({ lo: 0, hi: 0.05 })])
      .toEqual([false, false, false, false, true, true, true]);
    expect(PRED_MAX_WIDTH).toBe(0.5); expect(MIN_WINDOW_VISITS).toBe(5);
    const t = trackRecord([rowI({ pred: { level: 0.8, lo: 0, hi: 0 }, share: 0 }), rowI({ pred: { level: 0.8, lo: 0, hi: 1 } }), rowI({ counted: 4 }), rowI({ counted: 5 })], null);
    expect([t.n, t.excluded.uninformative, t.excluded.lowVolume]).toEqual([1, 2, 1]);
    // volume: median 72 — 30 visits (< 36 and further than 3·√72 ≈ 25) is incomparable; 40 is not; median 4 — 1 visit (< 2 but |1−4| ≤ 6) is not
    expect([volumeMismatch(30, 72), volumeMismatch(40, 72), volumeMismatch(150, 72), volumeMismatch(1, 4), volumeMismatch(5, 0)]).toEqual([true, false, true, false, false]);
    const v = trackRecord([rowI({ counted: 30, medianN: 72 }), rowI({ counted: 72, medianN: 72 })], null);
    expect([v.n, v.hits, v.volumeMismatch]).toEqual([2, 1, 1]); // the fact is inside the interval but the volume is wrong — a miss
  });
  it('ревью u2p4 (блок 2): «широкие» интервалы блокируют ВЫПОЛНЕН даже при 100 % попаданий', () => {
    const t = trackRecord(Array.from({ length: 30 }, (_v, i) => rowI({ id: `w${i}` })), null);
    expect([t.hits, t.calibration.verdict, t.final.passed]).toEqual([30, 'wide', false]);
    expect(t.final.text).toMatch(/НЕ выполнен .*ШИРОКИЕ/);
});
});

describe('U2-П4: реестр — запись до факта, цепочка, задним числом', () => {
  it('без --at окно с момента записи; хэш и звено; перерегистрация — отказ, файл байт-в-байт; другое окно — пишется', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'forecasts.jsonl');
    const args = (extra: string[] = []) => ['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--R', '3', '--warmup', '1000', '--horizon', '20000', ...extra];
    const a = await run(args(), day(0));
    expect(a.code).toBe(0);
    const r1 = a.doc.result as unknown as ForecastRec;
    expect(r1).toMatchObject({ recordedAt: day(0), registeredAt: day(0), retro: false, seq: 1, prev: null });
    expect(r1.hash).toBe(recordHash(r1 as unknown as Record<string, unknown>));
    expect(r1.pred).toMatchObject({ level: 0.8, windowLen: 1440 });
    expect(r1.pred!.windows).toBe(3 * Math.floor(19000 / 1440));
    expect(r1.pred!.lo).toBeLessThanOrEqual(r1.value); expect(r1.pred!.hi).toBeGreaterThanOrEqual(r1.value);
    const before = readFileSync(fcf, 'utf-8');
    // 6 h later — "fixing" the forecast for the same window: refused
    const b = await run(args(), day(0.25));
    expect([b.code, b.doc.status, b.doc.errors[0]!.code]).toEqual([1, 'refused', 'E_REREGISTER']);
    expect(readFileSync(fcf, 'utf-8')).toBe(before);
    // a threshold synonym and another measure on the same visits are refused too
    for (const m of ['response>0.25h@priem', 'response>15мин@priem', 'response>15.0m@priem', 'wait>15m@priem', 'response>20m@priem']) {
      const x = await run(['forecast', 'record', join(dir, 'net.json'), '--metric', m, '--horizon-days', '1', '--forecasts', fcf, '--R', '3', '--warmup', '1000', '--horizon', '20000'], day(0.25));
      expect([m, x.doc.errors[0]?.code]).toEqual([m, 'E_REREGISTER']);
    }
    expect(readFileSync(fcf, 'utf-8')).toBe(before);
    // the next window is written; its link = hash of the first record
    const c = await run(args(), day(1));
    expect(c.code).toBe(0);
    expect(c.doc.result).toMatchObject({ seq: 2, prev: r1.hash, retro: false });
    // a back-dated record on an occupied window is written (backtest) but does not block an honest forecast later
    expect((await run(args(['--at', day(1.5)]), day(3))).doc.result).toMatchObject({ retro: true, seq: 3 });
    expect((await run(args(['--at', day(3.5)]), day(3))).doc.result).toMatchObject({ retro: false, seq: 4 });
  }, 120_000);

  it('задним числом (--at в прошлом) — пишется, но retro и не в track record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    const r = await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--at', day(0), '--R', '2', '--warmup', '1000', '--horizon', '20000'], day(3));
    expect(r.code).toBe(0);
    expect(r.doc.result).toMatchObject({ retro: true, registeredAt: day(3), recordedAt: day(0) });
    expect(r.log.join('\n')).toMatch(/задним числом/);
    // clock allowance: a window 30 s earlier than the record is not back-dated
    const g = await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--at', day(5), '--R', '2', '--warmup', '1000', '--horizon', '20000'], new Date(Date.parse(day(5)) + 30_000).toISOString());
    expect(g.doc.result).toMatchObject({ retro: false });
    const j: JEvent[] = Array.from({ length: 40 }, (_v, i) => { const a0 = Date.parse(day(0)) / 1000 + i * 1800; return { case: `c${i}`, step: 'priem', arrival: a0, start: a0 + 60, end: a0 + 600 }; });
    writeFileSync(join(dir, 'ev.csv'), eventsCsv([...j, { case: 'z', step: 'priem', arrival: Date.parse(day(7)) / 1000, start: Date.parse(day(7)) / 1000 + 60, end: Date.parse(day(7)) / 1000 + 120 }]));
    const chk = await run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(8));
    const tr = chk.doc.result.trackRecord as { n: number; excluded: { retro: number; noData: number } };
    expect([tr.n, tr.excluded.retro, tr.excluded.noData]).toEqual([0, 1, 1]);
  }, 120_000);

  it('правка, удаление и перестановка строки реестра — check и record отказывают с местом', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    const args = ['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--R', '2', '--warmup', '1000', '--horizon', '20000'];
    for (const k of [0, 1, 2]) expect((await run(args, day(k))).code).toBe(0);
    writeFileSync(join(dir, 'ev.csv'), eventsCsv([{ case: 'a', step: 'priem', arrival: Date.parse(day(0)) / 1000, start: Date.parse(day(0)) / 1000 + 60, end: Date.parse(day(4)) / 1000 }]));
    const good = readFileSync(fcf, 'utf-8');
    const lines = good.trim().split('\n');
    const recs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(verifyChain(lines, recs)).toMatchObject({ ok: true, head: { seq: 3 } });
    const tamper = (ls: string[]) => { writeFileSync(fcf, ls.join('\n') + '\n'); return run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(9)); };
    // the fact arrived — tweak the forecast: different value, old hash
    const edited = [...lines]; edited[1] = JSON.stringify({ ...recs[1], value: 0.123 });
    const e = await tamper(edited);
    expect([e.code, e.doc.errors[0]!.code]).toEqual([1, 'E_FORECASTS']);
    expect(e.doc.errors[0]!.text).toMatch(/запись 2: .*правлена/);
    // rewrite the hash too — the link of the next record breaks
    const rehashed: Record<string, unknown> = { ...recs[1], value: 0.123 }; rehashed.hash = recordHash(rehashed);
    const e2 = await tamper([lines[0]!, JSON.stringify(rehashed), lines[2]!]);
    expect(e2.doc.errors[0]!.text).toMatch(/запись 3: .*звено/);
    // remove a miss from the middle
    expect((await tamper([lines[0]!, lines[2]!])).doc.errors[0]!.text).toMatch(/запись 2: .*звено/);
    // reorder
    expect((await tamper([lines[1]!, lines[0]!, lines[2]!])).doc.errors[0]!.code).toBe('E_FORECASTS');
    // the last record with a foreign number (hash recomputed, link intact) — caught by the number
    const renum: Record<string, unknown> = { ...recs[2], seq: 7 }; renum.hash = recordHash(renum);
    expect((await tamper([lines[0]!, lines[1]!, JSON.stringify(renum)])).doc.errors[0]!.text).toMatch(/запись 3: .*номер в реестре 7/);
    // a broken registry is not appended to
    writeFileSync(fcf, edited.join('\n') + '\n');
    const rec = await run(args, day(5));
    expect([rec.code, rec.doc.errors[0]!.code]).toEqual([1, 'E_FORECASTS']);
    expect(readFileSync(fcf, 'utf-8')).toBe(edited.join('\n') + '\n');
    // intact — it is checked
    writeFileSync(fcf, good);
    expect((await run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(9))).code).toBe(0);
  }, 120_000);

  it('старая запись без хэша (до реестра) — сверяется, но в track record «без регистрации»; первая новая — звено = sha256 её строки', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    const first = await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--R', '2', '--warmup', '1000', '--horizon', '20000'], day(0));
    const old = { ...(first.doc.result as Record<string, unknown>) };
    for (const k of ['registeredAt', 'retro', 'seq', 'prev', 'hash']) delete old[k];
    const oldLine = JSON.stringify(old);
    writeFileSync(fcf, oldLine + '\n');
    const b = await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--R', '2', '--warmup', '1000', '--horizon', '20000'], day(1));
    expect(b.doc.result).toMatchObject({ seq: 2, prev: createHash('sha256').update(oldLine, 'utf8').digest('hex') });
    const t0 = Date.parse(day(0)) / 1000;
    writeFileSync(join(dir, 'ev.csv'), eventsCsv(Array.from({ length: 60 }, (_v, i): JEvent => ({ case: `c${i}`, step: 'priem', arrival: t0 + i * 3600, start: t0 + i * 3600 + 60, end: t0 + i * 3600 + 120 }))));
    const c = (await run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(3))).doc.result as { checks: Array<{ registered: boolean }>; trackRecord: { n: number; excluded: { unregistered: number } } };
    expect(c.checks.map((x) => x.registered)).toEqual([false, true]);
    expect([c.trackRecord.n, c.trackRecord.excluded.unregistered]).toEqual([1, 1]);
  }, 120_000);

  it('метрика промаха: без --metric и пустой реестр — дефолт «ответ позже 30 мин» + предупреждение; дальше — метрика реестра', async () => {
    expect(DEFAULT_METRIC).toBe('response>30m@approval');
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(rental()));
    const fcf = join(dir, 'f.jsonl');
    const base = ['forecast', 'record', join(dir, 'net.json'), '--horizon-days', '0.5', '--forecasts', fcf, '--R', '2', '--warmup', '10', '--horizon', '200'];
    const a = await run(base, day(0));
    expect(a.code).toBe(0);
    expect(a.doc.result).toMatchObject({ metric: DEFAULT_METRIC, measure: 'response', thresholdH: 0.5, thresholdModel: 0.5 });
    expect(a.doc.warnings.map((w) => w.code)).toContain('E_DEFAULT_METRIC');
    // the business chose its own metric — the next record without --metric takes it from the registry, without a warning
    expect((await run([...base, '--metric', 'response>1h@approval'], day(1))).code).toBe(0);
    const c = await run(base, day(2));
    expect(c.doc.result).toMatchObject({ metric: 'response>1h@approval', thresholdH: 1 });
    expect(c.doc.warnings.map((w) => w.code)).not.toContain('E_DEFAULT_METRIC');
    expect(c.log.join('\n')).toMatch(/метрика — из реестра/);
  }, 120_000);
});

describe('U2-П4: track record на журнале симулятора (modelLogCsv)', () => {
  /** engine journal (seed 777), model time in minutes → ISO: minute W0 = T0 */
  const W0 = 3000;
  const journalCsv = (days: number, seed: number): string => {
    const csv = modelLogCsv(simulate(toNetworkCfg(clinic()), { seed, warmup: 0, horizon: W0 + days * 1440, telemetry: { bucket: 1440, eventLog: true } }));
    const [head, ...rows] = csv.trim().split('\n');
    const iso = (x: string) => new Date(Date.parse(T0) + (Number(x) - W0) * 60_000).toISOString();
    return [head!, ...rows.map((l) => { const c = l.split(','); return [c[0], c[1], c[2], iso(c[3]!), iso(c[4]!), iso(c[5]!)].join(','); })].join('\n') + '\n';
  };
  it('40 суточных прогнозов, записанных до окна: попадание в 80 % интервал, калибровка, критерий финала; модель, которая врёт, — нет', async () => {
    const N = 40;
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'forecasts.jsonl');
    const rec = (net: string, f: string, k: number) => run(['forecast', 'record', join(dir, net), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', f, '--R', '4', '--warmup', '2000', '--horizon', '40000'], day(k));
    for (let k = 0; k < N; k++) expect((await rec('net.json', fcf, k)).code).toBe(0);
    type Res = { checks: Array<{ inPred: boolean; error: number; forecast: number; pred: { lo: number; hi: number }; measured: { share: number; counted: number } }>; trackRecord: ReturnType<typeof trackRecord> };
    const check = async (f: string, seed: number) => { writeFileSync(join(dir, 'j.csv'), journalCsv(N + 1, seed)); return run(['forecast', 'check', f, join(dir, 'j.csv')], day(N + 1)); };
    const chk = await check(fcf, 2);
    expect(chk.code).toBe(0);
    const res = chk.doc.result as Res;
    expect(res.checks).toHaveLength(N);
    for (const c of res.checks) {
      expect(c.measured.counted).toBeGreaterThan(40); // ≈ 72 patients a day
      expect(c.error).toBeCloseTo(c.measured.share - c.forecast, 3);
    }
    const t = res.trackRecord;
    expect([t.total, t.n]).toEqual([N, N]);
    expect(t.hits).toBe(res.checks.filter((c) => c.inPred).length);
    // model = journal (same clinic, another seed): 80 % intervals catch ≈ 80 %, the final criterion is met;
    // a property, not a number: hit rate ≥ 70 %, and the 95 % Wilson interval covers the declared 80 %
    expect(t.hitRate!).toBeGreaterThanOrEqual(0.7);
    expect(t.hitCi!.lo).toBeLessThan(0.8); expect(t.hitCi!.hi).toBeGreaterThan(0.8);
    expect(t.final.passed).toBe(true);
    expect(t.calibration.verdict).toBe('consistent');
    expect(t.bias.ci!.lo).toBeLessThan(0); expect(t.bias.ci!.hi).toBeGreaterThan(0);
    expect(t.head).toMatchObject({ seq: N });
    // an honest model sees the queue autocorrelation; the naive "same as before" (history share + sampling noise) does not
    expect(t.skill.verdict).toBe('better');
    expect(t.skill.n).toBe(N);
    expect(t.skill.diffCi!.hi).toBeLessThan(0);
    expect(chk.log.join('\n')).toMatch(/track record: критерий финала .*ВЫПОЛНЕН — 40 прогнозов/);
    expect(chk.log.join('\n')).toMatch(/допущения сверки: объём окна и наивная база — без дня недели/);
    // calibration over four journals (160 windows): hit rate ≈ 80 % — the 95 % Wilson interval covers the level
    let hits = 0;
    for (const seed of [777, 1, 2, 3]) hits += ((await check(fcf, seed)).doc.result as Res).trackRecord.hits;
    const w = wilsonCi(hits, 4 * N);
    expect(w.lo).toBeLessThan(0.8); expect(w.hi).toBeGreaterThan(0.8);
    // a lying model (service twice as fast) on the same journal: intervals are narrow, the model underestimates, the criterion is not met
    const fast = clinic(); fast.stations[0]!.serviceMean = 7.5;
    writeFileSync(join(dir, 'fast.json'), exportSandbox(fast));
    const fcf2 = join(dir, 'fast.jsonl');
    for (let k = 0; k < N; k++) expect((await rec('fast.json', fcf2, k)).code).toBe(0);
    const bad = ((await check(fcf2, 2)).doc.result as Res).trackRecord;
    expect(bad.final.passed).toBe(false);
    expect(bad.calibration.verdict).toBe('narrow');
    expect(bad.calibration.above).toBeGreaterThan(bad.calibration.below);
    expect(bad.bias.text).toMatch(/ЗАНИЖАЕТ/);
    expect(bad.skill.verdict).toBe('worse');
  }, 300_000);

  it('ушедшие до порога — по правилу withdrawnEarly, не опоздание; ушедшие позже порога — промах', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    expect((await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--R', '2', '--warmup', '1000', '--horizon', '20000'], day(0))).code).toBe(0);
    const t0 = Date.parse(day(0)) / 1000;
    const evs: JEvent[] = [
      ...Array.from({ length: 10 }, (_v, i): JEvent => ({ case: `d${i}`, step: 'priem', arrival: t0 + i * 3600, start: t0 + i * 3600 + 60, end: t0 + i * 3600 + 300 })), // response in 5 min
      { case: 'w1', step: 'priem', arrival: t0 + 11 * 3600, end: t0 + 11 * 3600 + 5 * 60, outcome: 'ушёл' },   // left after 5 min — not late
      { case: 'w2', step: 'priem', arrival: t0 + 12 * 3600, end: t0 + 12 * 3600 + 40 * 60, outcome: 'ушёл' },  // left after 40 min — "later than the threshold"
      { case: 'z', step: 'priem', arrival: t0 + 2 * 86400, start: t0 + 2 * 86400, end: t0 + 2 * 86400 + 60 },
    ];
    writeFileSync(join(dir, 'ev.csv'), eventsCsv(evs));
    const c = (await run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(3))).doc.result as { checks: Array<{ measured: { over: number; counted: number; withdrawnEarly: number } }> };
    expect(c.checks[0]!.measured).toMatchObject({ over: 1, counted: 11, withdrawnEarly: 1 });
  }, 120_000);
});

describe('ревью u2p4: вырожденные интервалы, объём, окно + порог, шаги из реестра, ушедшие в модели', () => {
  const rec = (dir: string, fcf: string, metric: string, days: string, k: number, extra: string[] = []) =>
    run(['forecast', 'record', join(dir, 'net.json'), '--metric', metric, '--horizon-days', days, '--forecasts', fcf, '--R', '3', '--warmup', '1000', '--horizon', '40000', ...extra], day(k));
  /** clinic engine journal (seed), minute W0 = T0; thin — every thin-th visit (the journal "loses" flow) */
  const journal = (dir: string, days: number, seed: number, thin = 1): string => {
    const W0 = 3000;
    const csv = modelLogCsv(simulate(toNetworkCfg(clinic()), { seed, warmup: 0, horizon: W0 + days * 1440, telemetry: { bucket: 1440, eventLog: true } }));
    const [head, ...rows] = csv.trim().split('\n');
    const iso = (x: string) => new Date(Date.parse(T0) + (Number(x) - W0) * 60_000).toISOString();
    const f = join(dir, `j${seed}-${thin}.csv`);
    writeFileSync(f, [head!, ...rows.filter((_l, i) => i % thin === 0).map((l) => { const c = l.split(','); return [c[0], c[1], c[2], iso(c[3]!), iso(c[4]!), iso(c[5]!)].join(','); })].join('\n') + '\n');
    return f;
  };
  it('response>100d → [0;0] и окно 0,01 сут → [0;1]: попадание тавтологично — 12 таких прогнозов финал не дают', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const f1 = join(dir, 'a.jsonl'); const f2 = join(dir, 'b.jsonl');
    for (let k = 0; k < 12; k++) {
      expect((await rec(dir, f1, 'response>100d@priem', '1', k)).doc.result).toMatchObject({ pred: { lo: 0, hi: 0 } });
      expect((await rec(dir, f2, 'response>15m@priem', '0.01', k)).doc.result).toMatchObject({ pred: { lo: 0, hi: 1 } });
    }
    const j = journal(dir, 13 + 100, 5);
    for (const f of [f1, f2]) {
      const t = (await run(['forecast', 'check', f, j], day(113))).doc.result.trackRecord as ReturnType<typeof trackRecord>;
      expect([t.n, t.excluded.uninformative + t.excluded.lowVolume + t.excluded.noData, t.final.passed]).toEqual([0, 12, false]);
    }
  }, 300_000);
  it('объём журнала втрое меньше модели (каждый третий визит) — промах «несопоставимо», даже если доля попала', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    for (let k = 0; k < 10; k++) expect((await rec(dir, fcf, 'response>15m@priem', '1', k)).code).toBe(0);
    const full = (await run(['forecast', 'check', fcf, journal(dir, 11, 2)], day(11))).doc.result as { trackRecord: ReturnType<typeof trackRecord> };
    expect(full.trackRecord.volumeMismatch).toBe(0);
    const thin = (await run(['forecast', 'check', fcf, journal(dir, 11, 2, 3)], day(11))).doc.result as { checks: Array<{ volume?: string; inPred?: boolean; text: string }>; trackRecord: ReturnType<typeof trackRecord> };
    expect(thin.checks.every((c) => c.volume === 'mismatch')).toBe(true);
    expect(thin.checks.some((c) => c.inPred === true)).toBe(true); // the share hit — the volume is still wrong
    expect(thin.checks[0]!.text).toMatch(/объём окна несопоставим.*БЕЗ дня недели/);
    expect([thin.trackRecord.volumeMismatch, thin.trackRecord.hits, thin.trackRecord.final.passed]).toEqual([10, 0, false]);
  }, 300_000);
  it('п.7: окно закрыто, но журнал кончился раньше «конец окна + порог» — рано', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    expect((await rec(dir, fcf, 'response>2h@priem', '1', 0)).code).toBe(0);
    const t0 = Date.parse(day(0)) / 1000;
    const ev = (lastSec: number): string => {
      const f = join(dir, `e${lastSec}.csv`);
      writeFileSync(f, eventsCsv([...Array.from({ length: 30 }, (_v, i): JEvent => ({ case: `c${i}`, step: 'priem', arrival: t0 + i * 2700, start: t0 + i * 2700 + 60, end: t0 + i * 2700 + 600 })), { case: 'z', step: 'x', arrival: t0 + lastSec, start: t0 + lastSec, end: t0 + lastSec }]));
      return f;
    };
    const v = async (lastSec: number) => ((await run(['forecast', 'check', fcf, ev(lastSec)], day(2))).doc.result as { checks: Array<{ verdict: string }> }).checks[0]!.verdict;
    expect(await v(86400 + 3600)).toBe('early');       // window + 1 h < window + 2 h
    expect(await v(86400 + 7200)).not.toBe('early');   // exactly window + threshold — it is checked
  }, 120_000);
  it('п.8: метрика реестра — вместе с шагами (пресет с --step повторяется на тех же шагах)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    const two = clinic();
    two.stations[0]!.out = [{ to: 'kassa', prob: 1 }];
    two.stations.push({ id: 'kassa', label: 'Касса', serviceMean: 5, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    writeFileSync(join(dir, 'net.json'), exportSandbox(two));
    const fcf = join(dir, 'f.jsonl');
    const a = await rec(dir, fcf, 'senior-response-30m', '1', 0, ['--step', 'kassa']);
    expect(a.doc.result).toMatchObject({ steps: ['kassa'] });
    const b = await run(['forecast', 'record', join(dir, 'net.json'), '--horizon-days', '1', '--forecasts', fcf, '--R', '3', '--warmup', '1000', '--horizon', '40000'], day(1));
    expect([b.code, (b.doc.result as { steps: string[] }).steps, (b.doc.result as { metric: string }).metric]).toEqual([0, ['kassa'], 'senior-response-30m']);
  }, 120_000);
  it('п.6: ушедшие по нетерпению — в модели по правилу журнала (дольше порога — «позже», раньше — не в счёт): прогноз = журнал движка', async () => {
    const imp = clinic(); imp.source.patienceMean = 20; // patience ~ 20 min: people leave both before and after the 15 min threshold
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(imp));
    const fcf = join(dir, 'f.jsonl');
    const r = await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'wait>15m@priem', '--horizon-days', '30', '--forecasts', fcf, '--R', '4', '--warmup', '2000', '--horizon', '400000'], day(0));
    expect(r.code).toBe(0);
    // journal — engine visits of the same network (another seed): served + left (outcome "left", the leaving moment is "finished")
    const sim = simulate(toNetworkCfg(imp), { seed: 31, warmup: 0, horizon: 2000 + 31 * 1440, telemetry: { bucket: 1440, eventLog: true } });
    expect((sim.eventLogLeft ?? []).length).toBeGreaterThan(100);
    const at = (x: number) => Date.parse(day(0)) / 1000 + (x - 2000) * 60;
    const evs: JEvent[] = [
      ...(sim.eventLog ?? []).map((e, i): JEvent => ({ case: `d${i}`, step: 'priem', arrival: at(e.arrival), start: at(e.start), end: at(e.end) })),
      ...(sim.eventLogLeft ?? []).map((e, i): JEvent => ({ case: `l${i}`, step: 'priem', arrival: at(e.arrival), end: at(e.left), outcome: 'ушёл' })),
    ];
    writeFileSync(join(dir, 'ev.csv'), eventsCsv(evs));
    const c = ((await run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(32))).doc.result as { checks: Array<{ verdict: string; forecast: number; measured: { share: number; withdrawnEarly: number } }> }).checks[0]!;
    expect(c.measured.withdrawnEarly).toBeGreaterThan(50);
    expect(c.verdict).toBe('match');
    expect(Math.abs(c.measured.share - c.forecast)).toBeLessThan(0.03);
  }, 300_000);
});

describe('повторное ревью u2p4: повтор — по популяции журнала, которую сверяет check', () => {
  it('Б1: пресет без --step («P: согласование») и с --step P на одно окно — одна популяция (все запросы старшего) → отказ', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(rental()));
    const fcf = join(dir, 'f.jsonl');
    const base = ['forecast', 'record', join(dir, 'net.json'), '--horizon-days', '0.5', '--forecasts', fcf, '--R', '2', '--warmup', '10', '--horizon', '200'];
    const a = await run([...base, '--metric', 'senior-response-30m'], day(0));
    expect(a.doc.result).toMatchObject({ steps: ['P: согласование'] });
    const before = readFileSync(fcf, 'utf-8');
    for (const extra of [['--metric', 'senior-response-30m', '--step', 'P'], ['--metric', 'senior-unanswered-30m', '--step', 'P'], ['--metric', 'response>30m@approval'], ['--metric', 'wait>1h@approval', '--step', 'P']]) {
      const b = await run([...base, ...extra], day(0.1));
      expect([extra.join(' '), b.doc.errors[0]?.code]).toEqual([extra.join(' '), 'E_REREGISTER']);
    }
    expect(readFileSync(fcf, 'utf-8')).toBe(before);
  }, 120_000);
  it('Б2: копия модели с переименованным id и той же подписью шага — та же популяция журнала (по подписи) → отказ', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const copy = clinic(); copy.stations[0]!.id = 'priem2';
    writeFileSync(join(dir, 'copy.json'), exportSandbox(copy));
    const fcf = join(dir, 'f.jsonl');
    const rec = (net: string, metric: string, k: number) => run(['forecast', 'record', join(dir, net), '--metric', metric, '--horizon-days', '1', '--forecasts', fcf, '--R', '2', '--warmup', '1000', '--horizon', '20000'], day(k));
    expect((await rec('net.json', 'response>15m@priem', 0)).code).toBe(0);
    const b = await rec('copy.json', 'response>15m@priem2', 0.2);
    expect([b.code, b.doc.errors[0]?.code]).toEqual([1, 'E_REREGISTER']);
  }, 120_000);
  it('ключ популяции: пресет/@approval без journalSteps — «все согласования», пересекается с любым шагом согласования; шаблон — id ∪ подписи', () => {
    const H = 'f'.repeat(64);
    const r = (metric: string, steps: string[], journalSteps?: string[]) => ({ id: metric, metric, recordedAt: day(0), horizonDays: 1, steps, hash: H, ...(journalSteps ? { journalSteps } : {}) });
    expect([...journalPopulation(r('senior-response-30m', ['P'])!)]).toEqual([APPROVAL_POP]);
    expect([...journalPopulation(r('wait>1h@approval', ['X: согласование'])!)]).toEqual([APPROVAL_POP]);
    expect([...journalPopulation(r('response>15m@priem', ['priem'], ['priem', 'Приём'])!)].sort()).toEqual(['priem', 'прием']);
    // a preset versus a template that names the approval step by the journal stage name — they intersect
    expect(reregistration([r('senior-response-30m', ['P'])], r('response>30m@P: согласование', ['P: согласование'], ['P: согласование']))).not.toBeNull();
    expect(reregistration([r('senior-response-30m', ['P'])], r('response>15m@priem', ['priem'], ['priem', 'Приём']))).toBeNull();
    // the "approval metric" detector agrees with the metric parser
    for (const m of ['senior-response-30m', 'senior-unanswered-30m', 'response>30m@approval', 'wait>2h@approval', 'response>30m@priem', 'wait>1m@a,approval2']) {
      const spec = parseForecastMetric(m);
      expect([m, isApprovalMetric(m)]).toEqual([m, typeof spec !== 'string' && spec.steps === 'approval']);
    }
  });
});

describe('повторное ревью u2p4: замки выживших мутантов (популяция, наивная база без заглядывания в окно)', () => {
  const H = 'f'.repeat(64);
  const r = (metric: string, steps: string[], journalSteps?: string[]) => ({ id: metric, metric, recordedAt: day(0), horizonDays: 1, steps, hash: H, ...(journalSteps ? { journalSteps } : {}) });
  it('согласования С journalSteps (как в check) — популяция по ним; шаблон с этапом согласования против пресета — в обе стороны', () => {
    expect([...journalPopulation(r('senior-response-30m', ['P'], ['Касса']))].sort()).toEqual(['p', 'касса']);
    const tpl = r('response>30m@P: согласование', ['P: согласование'], ['P: согласование']);
    expect(reregistration([tpl], r('senior-response-30m', ['P']))).not.toBeNull();
    expect(reregistration([r('senior-response-30m', ['P'])], tpl)).not.toBeNull();
  });
  const t0 = Date.parse(day(0)) / 1000;
  const fc = (o: Partial<ForecastRec> = {}): ForecastRec => ({
    kind: 'ops-forecast', v: 1, id: 'n', metric: 'response>15m@priem', label: '', thresholdH: 0.25, measure: 'response', value: 0.5, lo: 0.5, hi: 0.5, perRep: [0.5],
    recordedAt: day(0), horizonDays: 1, checkAfter: '', model: { file: 'n', sha256: '' }, steps: ['priem'], journalSteps: ['priem'], run: { replications: 1, seed: 1, warmup: 0, horizon: 1 },
    pred: { level: 0.8, lo: 0.3, hi: 0.7, windows: 20, windowLen: 1440, medianN: 24 }, ...o,
  });
  it('наивная база — только история ДО окна: до окна все быстрые (0 %), в окне все поздние (100 %) → база 0 %', () => {
    const v = (i: number, base: number, late: boolean): JEvent => { const a = base + i * 3600; return { case: `c${base}-${i}`, step: 'priem', arrival: a, start: a + 60, end: a + (late ? 3600 : 120) }; };
    const evs = [...Array.from({ length: 48 }, (_x, i) => v(i, t0 - 2 * 86400, false)), ...Array.from({ length: 24 }, (_x, i) => v(i, t0, true)), v(0, t0 + 2 * 86400, false)];
    const row = checkForecastEvents(fc(), evs);
    expect(row.measured.share).toBe(1);
    expect(row.naive).toMatchObject({ share: 0, n: 24 });
  });
  it('то же для журнала бота (запросы старшего): база — запросы до окна', () => {
    const q = (i: number, base: number, late: boolean) => ({ task: `t${base}-${i}`, at: base + i * 3600, end: base + i * 3600 + (late ? 3600 : 120), how: 'approved' as const });
    const reqs = [...Array.from({ length: 48 }, (_x, i) => q(i, t0 - 2 * 86400, false)), ...Array.from({ length: 24 }, (_x, i) => q(i, t0, true))];
    const row = checkForecast(fc({ metric: 'senior-response-30m', thresholdH: 0.5, journalSteps: undefined, steps: ['P: согласование'] }), [{ ts: t0 + 3 * 86400 }], reqs);
    expect(row.measured.share).toBe(1);
    expect(row.naive).toMatchObject({ share: 0, n: 24 });
  });
});

describe('U2-П4: схема конверта', () => {
  it('record (с pred и хэшем) и check (с trackRecord) проходят contract/output.schema.json', async () => {
    const Ajv2020 = (await import('ajv/dist/2020.js')).default;
    const ROOT = new URL('../../../../contract/', import.meta.url);
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    const check = ajv.compile(JSON.parse(readFileSync(new URL('output.schema.json', ROOT), 'utf8')) as object);
    const dir = mkdtempSync(join(tmpdir(), 'opsreg-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'f.jsonl');
    const docs: Doc[] = [];
    for (const k of [0, 1]) docs.push((await run(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '1', '--forecasts', fcf, '--R', '2', '--warmup', '1000', '--horizon', '20000'], day(k))).doc);
    const t0 = Date.parse(day(0)) / 1000;
    writeFileSync(join(dir, 'ev.csv'), eventsCsv(Array.from({ length: 60 }, (_v, i): JEvent => ({ case: `c${i}`, step: 'priem', arrival: t0 + i * 3600, start: t0 + i * 3600 + 60, end: t0 + i * 3600 + 60 + (i % 3) * 600 }))));
    docs.push((await run(['forecast', 'check', fcf, join(dir, 'ev.csv')], day(3))).doc);
    for (const d of docs) expect(check(d) ? true : ajv.errorsText(check.errors)).toBe(true);
    expect((docs[2]!.result.trackRecord as { n: number }).n).toBe(2);
    // schema mutation: trackRecord without final does not pass
    const broken = structuredClone(docs[2]!) as Doc; delete (broken.result.trackRecord as Record<string, unknown>).final;
    expect(check(broken)).toBe(false);
  }, 120_000);
});
