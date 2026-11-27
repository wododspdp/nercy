/**
 * Forecast metrics — the generic template `<wait|response>><threshold><m|h|d>@<steps>` for any business; "senior" is a
 * preset. Judges: M/M/1 analytics (P(Wq > t) = ρ·e^{−μ(1−ρ)t}, P(W > t) = e^{−μ(1−ρ)t}); the check journal is ENGINE
 * visits (the real producer) converted to the generic event journal (eventsCsv), plus arithmetic on given visits.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from './ops-run.js';
import { checkForecastEvents, eventsShare, parseForecastArgs, parseForecastMetric, type ForecastRec } from './ops-forecast.js';
import { botEvents, lifecycles, verifyBotJournal } from './ops-calibrate-journal.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { visitLogRep } from '../logic/org-view.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

/** clinic in minutes: M/M/1, λ = 1/20, μ = 1/15, ρ = 0.75 */
const clinic = (): SandboxNet => ({
  source: { lambda: 0.05, cv: 1, shape: 'gamma' },
  stations: [{ id: 'priem', label: 'Приём', serviceMean: 15, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  costs: { unitsPerWeek: 10080 },
});
const MM1 = { wait: 0.75 * Math.exp(-0.25), resp: Math.exp(-0.25) }; // t = 15 min: μ(1−ρ)t = (1/15)(0.25)(15) = 0.25

describe('У-1: разбор метрики', () => {
  it('пресеты — тот же шаблон с шагами согласования; шаблон — порог в m/h/d и шаги', () => {
    expect(parseForecastMetric('senior-response-30m')).toMatchObject({ measure: 'response', thresholdH: 0.5, steps: 'approval' });
    expect(parseForecastMetric('wait>15m@priem')).toMatchObject({ measure: 'wait', thresholdH: 0.25, steps: ['priem'] });
    expect(parseForecastMetric('response>2h@заказ,сборка')).toMatchObject({ measure: 'response', thresholdH: 2, steps: ['заказ', 'сборка'] });
    expect(parseForecastMetric('wait>1d@approval')).toMatchObject({ thresholdH: 24, steps: 'approval' });
    expect(parseForecastMetric('wait>15m@priem')).toMatchObject({ label: 'доля визитов шагов priem с ожиданием > 15 мин' });
    for (const bad of ['wait>0m@a', 'wait>15@a', 'idle>15m@a', 'wait>15m@', 'wait>15m@a,,b', 'wait>15m@a,a']) expect(typeof parseForecastMetric(bad)).toBe('string');
  });
  it('аргументы: шаги в метрике и --step — одно из двух; неизвестная форма — ошибка с образцом', () => {
    const base = ['forecast', 'record', 'n.json', '--horizon-days', '1', '--forecasts', 'f.jsonl'];
    expect(parseForecastArgs([...base, '--metric', 'wait>15m@priem', '--step', 'priem'])).toMatchObject({ ok: false, error: expect.stringMatching(/одно из двух/) });
    expect(parseForecastArgs([...base, '--metric', 'wait>15m@approval', '--step', 'priem']).ok).toBe(true);
    expect(parseForecastArgs([...base, '--metric', 'senior-anything'])).toMatchObject({ ok: false, error: expect.stringMatching(/wait>15m@priem/) });
  });
});

describe('У-1: прогноз по модели — клиника, не прокат', () => {
  it('M/M/1 в минутах: wait>15m@priem ≈ ρe^{−0,25} = 58,4 %, response>15m@priem ≈ e^{−0,25} = 77,9 %', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfm-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'fc.jsonl');
    const base = ['forecast', 'record', join(dir, 'net.json'), '--horizon-days', '7', '--forecasts', fcf, '--at', '2026-11-02T08:00:00Z', '--R', '4', '--warmup', '2000', '--horizon', '200000'];
    const out: string[] = [];
    expect(await opsMain([...base, '--metric', 'wait>15m@priem'], () => {}, (s) => out.push(s))).toBe(0);
    const w = (JSON.parse(out.pop()!) as { result: ForecastRec; warnings: unknown[] });
    expect(Math.abs(w.result.value - MM1.wait)).toBeLessThan(0.04);
    expect(w.result).toMatchObject({ metric: 'wait>15m@priem', thresholdH: 0.25, thresholdModel: 15, measure: 'wait', steps: ['priem'], journalSteps: ['priem', 'Приём'] });
    expect(w.warnings).toEqual([]); // E_MEASURE applies only to approvals (the bot journal measures request → decision)
    expect(await opsMain([...base, '--metric', 'response>15m@priem'], () => {}, (s) => out.push(s))).toBe(0);
    const r = (JSON.parse(out.pop()!) as { result: ForecastRec }).result;
    expect(Math.abs(r.value - MM1.resp)).toBeLessThan(0.04);
    expect(readFileSync(fcf, 'utf-8').trim().split('\n')).toHaveLength(2);
  }, 120_000);
});

describe('У-1: проверка по общему журналу событий', () => {
  const at = '2026-11-02T08:00:00.000Z';
  const t0 = Date.parse(at) / 1000;
  const fc = (metric: string, value: number, journalSteps?: string[]): ForecastRec => ({
    kind: 'ops-forecast', v: 1, id: `${metric}#${value}`, metric, label: '', thresholdH: (parseForecastMetric(metric) as { thresholdH: number }).thresholdH,
    measure: metric.startsWith('wait') ? 'wait' : 'response', value, lo: value, hi: value, perRep: [value], recordedAt: at, horizonDays: 1, checkAfter: '',
    model: { file: 'n.json', sha256: '' }, steps: ['priem'], run: { replications: 1, seed: 1, warmup: 0, horizon: 1 }, ...(journalSteps ? { journalSteps } : {}),
  });
  // 10 reception visits: wait 5…50 min (20, 25, …: 7 of 10 are > 15 min); plus one open at the end and one who left unserved
  const v = (i: number, waitMin: number | undefined, extra: Partial<JEvent> = {}): JEvent => {
    const a = t0 + i * 3600;
    return { case: `c${i}`, step: 'Приём', arrival: a, ...(waitMin !== undefined ? { start: a + waitMin * 60, end: a + waitMin * 60 + 600 } : {}), ...extra };
  };
  const evs: JEvent[] = [
    ...[5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((w, i) => v(i, w)),
    v(10, undefined, { end: t0 + 10 * 3600 + 5 * 60, outcome: 'ушёл' }),  // left after 5 min unserved — outcome unknown
    v(11, undefined, { end: t0 + 11 * 3600 + 40 * 60, outcome: 'ушёл' }), // left after 40 min — counts as "> 15 min"
    v(12, 20, { restored: ['start'] }),                                    // the take is restored — not in the check
    v(-2, 50),                                                             // arrived BEFORE the forecast window — not in the check
    { case: 'x', step: 'Касса', arrival: t0 + 23 * 3600, start: t0 + 24.5 * 3600, end: t0 + 25 * 3600 }, // another step; the journal runs to +25 h
  ];
  it('доля: 15 мин ровно — не больше; ушедший позже порога — «>», раньше — не в счёт; восстановленный — не в сверке', () => {
    const m = eventsShare(evs, (s) => s === 'Приём', 'wait', 900, t0 + 25 * 3600, t0, t0 + 86400);
    expect([m.over, m.counted, m.withdrawnEarly, m.openEarly, m.requests, m.restoredSkipped]).toEqual([8, 11, 1, 0, 12, 1]);
  });
  it('ревью U1P1: сделан без видимого взятия — ожидание ≤ «завершено − поступило»: в пороге — «≤», дольше — не в сверке', () => {
    const done = (i: number, endMin: number): JEvent => ({ case: `d${i}`, step: 'Приём', arrival: t0 + i * 3600, end: t0 + i * 3600 + endMin * 60 });
    const m = eventsShare([done(0, 10), done(1, 40)], (s) => s === 'Приём', 'wait', 900, t0 + 25 * 3600, t0, t0 + 86400);
    expect([m.over, m.counted, m.noStart]).toEqual([0, 1, 1]);
    // response measures completion — it is visible, the visit counts as usual
    const r = eventsShare([done(0, 10), done(1, 40)], (s) => s === 'Приём', 'response', 900, t0 + 25 * 3600, t0, t0 + 86400);
    expect([r.over, r.counted, r.noStart]).toEqual([1, 2, 0]);
  });
  it('ревью слияния U1 (M2): response — не сделанный визит (отозван, отказ после взятия, ушёл) не ответ: по правилу ушедших', () => {
    const at = (i: number): number => t0 + i * 3600;
    const evs2: JEvent[] = [
      { case: 'a', step: 'Приём', arrival: at(0), end: at(0) + 600, outcome: 'отозван' },                     // left after 10 min — withdrawnEarly
      { case: 'b', step: 'Приём', arrival: at(1), start: at(1) + 100, end: at(1) + 900, outcome: 'отказ' },   // taken, not done within 15 min — withdrawnEarly
      { case: 'c', step: 'Приём', arrival: at(2), start: at(2) + 100, end: at(2) + 3000, outcome: 'отказ' },  // refused after 50 min — there never was a response: "> threshold"
      { case: 'd', step: 'Приём', arrival: at(3), start: at(3) + 100, end: at(3) + 3000 },                    // done in 50 min — "> threshold"
      { case: 'e', step: 'Приём', arrival: at(4), start: at(4) + 100, end: at(4) + 600, outcome: 'выполнено' }, // done in 10 min — "≤"
    ];
    const r = eventsShare(evs2, (s) => s === 'Приём', 'response', 1800, at(25), t0, t0 + 86400);
    expect([r.over, r.counted, r.withdrawnEarly, r.delays.n]).toEqual([2, 3, 2, 2]);
    // wait measures the take: a refusal after the take was taken, so it counts by the take (the wait rule is unchanged)
    const w = eventsShare(evs2, (s) => s === 'Приём', 'wait', 1800, at(25), t0, t0 + 86400);
    expect([w.over, w.counted, w.withdrawnEarly]).toEqual([0, 4, 1]);
  });
  it('вердикт: прогноз 70 % — совпало (8/11 = 72,7 %), 50 % — промах; шаг ищется по подписи; рано — до конца окна', () => {
    expect(checkForecastEvents(fc('wait>15m@priem', 0.7, ['priem', 'Приём']), evs)).toMatchObject({ verdict: 'match', measured: { over: 8, counted: 11 } });
    expect(checkForecastEvents(fc('wait>15m@priem', 0.5, ['priem', 'Приём']), evs).verdict).toBe('miss');
    expect(checkForecastEvents(fc('wait>15m@priem', 0.7), evs).verdict).toBe('no-data'); // without a label the Cyrillic step name ≠ "priem"
    expect(checkForecastEvents({ ...fc('wait>15m@priem', 0.7, ['Приём']), horizonDays: 2 }, evs).verdict).toBe('early');
    expect(checkForecastEvents(fc('wait>15m@priem', 0.7, ['Приём']), evs).text).toMatch(/восстановленных визитов не в сверке: 1/);
  });
  it('журнал = визиты движка той же модели (другой сид) → прогноз совпадает; CLI читает CSV', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfm-'));
    writeFileSync(join(dir, 'net.json'), exportSandbox(clinic()));
    const fcf = join(dir, 'fc.jsonl');
    const out: string[] = [];
    expect(await opsMain(['forecast', 'record', join(dir, 'net.json'), '--metric', 'response>15m@priem', '--horizon-days', '60', '--forecasts', fcf, '--at', at, '--R', '4', '--warmup', '2000', '--horizon', '200000'], () => {}, (s) => out.push(s))).toBe(0);
    // journal: 90 days of engine visits (seed 99), model minutes → seconds from the forecast date
    const rep = visitLogRep(clinic(), { seed: 99, warmup: 0, horizon: 90 * 1440 }, 0);
    const j: JEvent[] = (rep.eventLog ?? []).map((e) => ({ case: String(e.id), step: 'Приём', arrival: t0 + e.arrival * 60, start: t0 + e.start * 60, end: t0 + e.end * 60 }));
    writeFileSync(join(dir, 'ev.csv'), eventsCsv(j));
    expect(await opsMain(['forecast', 'check', fcf, join(dir, 'ev.csv')], () => {}, (s) => out.push(s))).toBe(0);
    const chk = JSON.parse(out.pop()!) as { result: { checks: Array<{ verdict: string; measured: { counted: number } }> } };
    expect(chk.result.checks[0]!.verdict).toBe('match');
    expect(chk.result.checks[0]!.measured.counted).toBeGreaterThan(2000);
  }, 120_000);
  it('журнал бота + метрика-шаблон: через адаптер (этап = вид задачи), пресеты — по запросам согласования, как было', () => {
    const J = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'bot-journal-synth.jsonl'), 'utf-8');
    const c = verifyBotJournal(J); if (!c.ok) throw new Error(c.why);
    const ev = botEvents(lifecycles(c.records).cycles);
    const f = { ...fc('wait>20m@P', 0.5, ['P', 'Приемка']), recordedAt: '2026-11-24T08:00:00.000Z', horizonDays: 0.4 };
    const row = checkForecastEvents(f, ev);
    const direct = eventsShare(ev, (s) => s === 'приёмка', 'wait', 1200, Math.max(...ev.flatMap((e) => [e.arrival, e.start ?? 0, e.end ?? 0])), Date.parse(f.recordedAt) / 1000, Date.parse(f.recordedAt) / 1000 + 0.4 * 86400);
    expect(row.measured).toMatchObject({ over: direct.over, counted: direct.counted });
    expect(direct.counted).toBeGreaterThan(10);
  });
  it('ops forecast check с журналом бота: шаблон — через адаптер, пресет — по запросам (4 из 9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfm-'));
    const J = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'bot-journal-synth.jsonl'), 'utf-8');
    writeFileSync(join(dir, 'j.jsonl'), J);
    const tpl = { ...fc('wait>20m@P', 0.5, ['P', 'Приемка']), recordedAt: '2026-11-24T08:00:00.000Z', horizonDays: 0.4 };
    const pre = { ...fc('senior-response-30m', 0.4), recordedAt: '2026-11-24T08:00:00.000Z', horizonDays: 0.4, steps: ['P: согласование'] };
    writeFileSync(join(dir, 'fc.jsonl'), [tpl, pre].map((x) => JSON.stringify(x)).join('\n') + '\n');
    const out: string[] = [];
    expect(await opsMain(['forecast', 'check', join(dir, 'fc.jsonl'), join(dir, 'j.jsonl')], () => {}, (s) => out.push(s))).toBe(0);
    const checks = (JSON.parse(out.pop()!) as { result: { checks: Array<{ measured: { over: number; counted: number; requests: number } }> } }).result.checks;
    const c = verifyBotJournal(J); if (!c.ok) throw new Error(c.why);
    const ev = botEvents(lifecycles(c.records).cycles);
    const from = Date.parse(tpl.recordedAt) / 1000;
    const direct = eventsShare(ev, (s) => s === 'приёмка', 'wait', 1200, Math.max(...c.records.map((r) => r.ts)), from, from + 0.4 * 86400);
    expect(checks[0]!.measured).toMatchObject({ over: direct.over, counted: direct.counted });
    expect(checks[1]!.measured).toMatchObject({ over: 4, counted: 9 });
  });
});
