/**
 * Live twin. The journal comes from the REAL producer: an engine run (visitLogRep) of this same model with its own
 * seed → events → `eventsCsv` (the generic journal format, as in ops import) → the twin reads it with the same
 * `readEventsCsv`. A drift is two runs spliced: the first days — the model as is, then — the changed one.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';
import { twinApply, parseTwinArgs } from './ops-twin.js';
import { exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { visitLogRep } from '../logic/org-view.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { journalWindows, midPit, lag1Rho, detectDrift, pitZ, RHO_MAX, TWIN_MIN_N as TWIN_MIN_N_T, type StepWindows } from '../logic/twin.js';

const EPOCH = Date.UTC(2026, 11, 7) / 1000; // Mon 2026-12-07 00:00 UTC
const WARM = 200;

const baseNet = (o: { lambda?: number; a?: number; b?: number } = {}): SandboxNet => ({
  source: { lambda: o.lambda ?? 1.2, cv: 1 },
  stations: [
    { id: 'A', label: 'Приёмка', serviceMean: o.a ?? 0.5, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', label: 'Выдача', serviceMean: o.b ?? 0.4, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  costs: { unitsPerWeek: 168 },
} as SandboxNet);

/**
 * Journal segments: a model and a number of days; `perHour` — model units per hour. The journal end is CUT, as in a
 * real export: whatever was taken/finished after the last moment has no stamp.
 */
function journal(segs: ReadonlyArray<{ net: SandboxNet; days: number }>, seed: number, perHour = 1): string {
  const evs: JEvent[] = [];
  let off = 0;
  const warm = WARM * perHour;
  segs.forEach((sg, i) => {
    const len = sg.days * 24 * perHour;
    const rep = visitLogRep(sg.net, { seed: seed + i, warmup: warm, horizon: warm + len + 48 * perHour }, 0);
    const sec = (t: number) => EPOCH + (off + t - warm) * 3600 / perHour;
    for (const v of rep.eventLog ?? []) if (v.arrival >= warm && v.arrival < warm + len) evs.push({ case: `s${i}-${v.id}`, step: v.node, arrival: sec(v.arrival), start: sec(v.start), end: sec(v.end) });
    for (const v of rep.eventLogOpen ?? []) if (v.arrival >= warm && v.arrival < warm + len) evs.push({ case: `s${i}-${v.id}`, step: v.node, arrival: sec(v.arrival), ...(v.start !== undefined ? { start: sec(v.start) } : {}) });
    off += len;
  });
  const end = EPOCH + off * 3600 / perHour;
  const cut = evs.map((e): JEvent => (e.start !== undefined && e.start > end ? { case: e.case, step: e.step, arrival: e.arrival } : e.end !== undefined && e.end > end ? { case: e.case, step: e.step, arrival: e.arrival, start: e.start! } : e));
  cut.sort((x, y) => x.arrival - y.arrival);
  return eventsCsv(cut);
}

const A = { windowDays: 1, alpha: 0.05, tz: 0, R: 20, seed: 42, wpr: 12, warmup: WARM } as const;
const netText = (n: SandboxNet) => exportSandbox(n);

describe('U3-П8: окна и ранги', () => {
  it('связанные окна модели (ρ значим): z журнала сжат на √((1−ρ)/(1+ρ)) — иначе CUSUM копил бы инерцию очереди как дрейф (мутант M06)', () => {
    const w = (xs: number[]): StepWindows => ({ arrivals: xs.map((v) => ({ v, n: 10 })), wait: xs.map(() => ({ v: null, n: 0 })), work: xs.map(() => ({ v: null, n: 0 })) });
    // 5 replications of 12 windows — smooth growth inside a replication: the lag-1 correlation is strong and significant
    const reps = [0, 1, 2, 3, 4].map((r) => w(Array.from({ length: 12 }, (_, i) => i + r * 0.1)));
    const d = detectDrift(new Map([['A', w([9.05, 2.05])]]), new Map([['A', reps]]), 2, 0.05);
    const s = d.series.find((x) => x.metric === 'arrivals')!;
    expect(s.rho).toBeGreaterThan(0.5); expect(s.rho).toBeLessThanOrEqual(RHO_MAX);
    const sorted = reps.flatMap((r) => r.arrivals.map((x) => x.v!)).sort((x, y) => x - y);
    expect(s.windows[0]!.z!).toBeCloseTo(pitZ(sorted, 9.05) * Math.sqrt((1 - s.rho) / (1 + s.rho)), 12);
  });
  it('средний ранг — без 0 и 1, ничьи пополам', () => {
    expect(midPit([1, 2, 3], 2)).toBeCloseTo((1 + 0.5 + 0.5) / 4, 12);
    expect(midPit([1, 2, 3], -5)).toBeCloseTo(0.5 / 4, 12);
    expect(midPit([1, 2, 3], 99)).toBeCloseTo(3.5 / 4, 12);
  });
  it('лаг-1 автокорреляция по повторам, обрезка [0; 0,8]', () => {
    expect(lag1Rho([[1, -1, 1, -1], [1, -1, 1, -1]]).rho).toBe(0);
    const slow = Array.from({ length: 40 }, (_x, t) => (Math.floor(t / 10) % 2 === 0 ? 1 : -1));
    expect(lag1Rho([slow, slow]).rho).toBeCloseTo(0.8, 12); // raw ≈ 0.8 → clipped
    expect(lag1Rho([[1, 1, 1, -1, -1, -1], [1, 1, 1, -1, -1, -1]])).toMatchObject({ rho: 0, raw: 0.6 }); // 0.6 < 2/√10 — not significant
  });
  it('окна журнала: поток по поступлению, работа по взятию, восстановленное — не в ожидании/работе', () => {
    const e = (arr: number, st: number, en: number, restored?: JEvent['restored']): JEvent => ({ case: 'c', step: 'A', arrival: arr, start: st, end: en, ...(restored ? { restored } : {}) });
    const evs = [e(10, 20, 30), e(10, 20, 30), e(10, 20, 30), e(10, 20, 30), e(10, 20, 30), e(90, 120, 130, ['start']), e(150, 160, 170, ['arrival'])];
    const w = journalWindows(evs, (n) => (n === 'A' ? 'A' : null), 0, 100, 2).get('A')!;
    expect(w.arrivals.map((x) => x.v)).toEqual([6, 0]); // arrival 150 is restored (carried over) — not an arrival
    expect(w.wait[0]).toEqual({ v: 10 / 3600, n: 5 }); // the sixth — with a restored "taken" stamp — does not count
    expect(w.work[1]!.n).toBe(1); // the carried-over one has measured take and end — its work counts
    expect(w.wait[1]!.n).toBe(0); // wait from a restored arrival — none
  });
});

describe('U3-П8: дрейф на синтетике движка', () => {
  const base = netText(baseNet());
  // 200 journals (with a cut end) — the lock tells 5 % from 10 %: at p = 0.1 the expectation is 20,
  // P(≤ 16) ≈ 0.2; at p = 0.05 P(> 16) ≈ 0.03
  it('стационарный журнал (200 журналов × 24 окна × 6 рядов, конец обрезан): журналов с ложной тревогой ≤ 16 (α = 5 % → ожидаемо 10)', () => {
    let fa = 0; let rhoWait = 0;
    for (let i = 0; i < 200; i++) {
      const r = twinApply(base, journal([{ net: baseNet(), days: 24 }], 9000 + i * 7), A);
      expect(r.doc.status).toBe('ok');
      const res = r.doc.result!;
      expect(res.drift.M).toBe(6);
      if (i === 0) rhoWait = res.series.find((x) => x.step === 'A' && x.metric === 'wait')!.rho;
      if (res.series.some((s) => s.alarm !== null)) fa++;
    }
    expect(fa).toBeLessThanOrEqual(16);
    expect(rhoWait).toBeGreaterThan(0); // wait is correlated through the queue — the ρ correction is in effect
  });
  // measured (window — a day, ~29 visits per step, 24 windows, 6 series, α = 5 %): +30 % work — caught 9 of 10, delay
  // 5–10 windows (median 7.5); +50 % — 10 of 10 within 4–6 windows; flow +30 % — 10 of 10 within 3–11 windows
  const shifted = (b: SandboxNet, metric: 'work' | 'arrivals', seed0: number) => Array.from({ length: 10 }, (_x, i) => {
    const r = twinApply(base, journal([{ net: baseNet(), days: 12 }, { net: b, days: 12 }], seed0 + i * 11), A);
    return { res: r.doc.result!, s: r.doc.result!.series.find((x) => x.step === 'A' && x.metric === metric)! };
  });
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
  it('время работы «Приёмки» +50 % с 13-го окна: 10 из 10 за ≤ 7 окон, направление вверх, до сдвига тревог нет, «Выдача»/работа молчит', () => {
    const rs = shifted(baseNet({ a: 0.75 }), 'work', 5000);
    for (const { res, s } of rs) {
      expect(s.alarm).not.toBeNull();
      expect(s.alarm!.at).toBeGreaterThanOrEqual(12);
      expect(s.alarm!.at - 12 + 1).toBeLessThanOrEqual(7);
      expect(s.alarm!.dir).toBe('up');
      expect(res.series.find((x) => x.step === 'B' && x.metric === 'work')!.alarm).toBeNull();
    }
    expect(Math.abs(med(rs.map((x) => x.s.alarm!.from)) - 12)).toBeLessThanOrEqual(1);
  });
  it('время работы +30 %: ≥ 9 из 10, медиана задержки ≤ 9 окон, ни одной тревоги до сдвига', () => {
    const rs = shifted(baseNet({ a: 0.65 }), 'work', 5000);
    const hit = rs.filter((x) => x.s.alarm !== null);
    expect(hit.length).toBeGreaterThanOrEqual(9);
    for (const x of hit) expect(x.s.alarm!.at).toBeGreaterThanOrEqual(12);
    expect(med(hit.map((x) => x.s.alarm!.at - 12 + 1))).toBeLessThanOrEqual(9);
  });
  // measured: caught 9 of 10; proposals 0.61…0.76, mean 0.672 — an upward bias of ~+3 % (the alarm fires when fresh
  // windows came out high — the "winner's curse"); the 95 % CI covers 0.65 in 7 of 10
  it('перекалибровка по 10 журналам (+30 % работы): ДИ предложенного serviceMean A накрывает 0,65 в ≥ 7 из 10, среднее предложений — в ±0,04 от 0,65', () => {
    let cover = 0; const got: number[] = [];
    for (const { res } of shifted(baseNet({ a: 0.65 }), 'work', 5000)) {
      const d = res.recal?.diff.find((x) => x.param === 'A.serviceMean');
      if (d === undefined) continue;
      got.push(d.became);
      if (d.interval!.lo <= 0.65 && d.interval!.hi >= 0.65) cover++;
    }
    expect(cover).toBeGreaterThanOrEqual(7);
    expect(got.length).toBeGreaterThanOrEqual(9);
    expect(Math.abs(got.reduce((a, b) => a + b, 0) / got.length - 0.65)).toBeLessThan(0.04);
  });
  it('перекалибровка (журнал с верно оценённым началом): serviceMean A ≈ 0,65 в интервале, остальное не тронуто, вывод «загрузка Приёмки» меняется значимо', () => {
    const r = twinApply(base, journal([{ net: baseNet(), days: 12 }, { net: baseNet({ a: 0.65 }), days: 12 }], 5011), A, { net: 'n.json', journal: 'j.csv' });
    expect(r.doc.result!.recal!.fromWindow).toBe(12);
    const rc = r.doc.result!.recal!;
    const d = rc.diff.find((x) => x.param === 'A.serviceMean')!;
    expect(d.was).toBe(0.5);
    expect(Math.abs(d.became - 0.65)).toBeLessThan(0.06);
    expect(d.interval!.lo).toBeLessThan(0.65); expect(d.interval!.hi).toBeGreaterThan(0.65);
    expect(d.source).toContain('j.csv');
    expect(rc.diff.some((x) => x.param.startsWith('B.') || x.param === 'source.lambda')).toBe(false);
    const c = rc.conclusions.find((x) => x.what === '«Приёмка»: загрузка')!;
    expect(c.changed).toBe(true);
    expect(c.was.v).toBeCloseTo(0.6, 1); expect(c.became.v).toBeGreaterThan(0.7);
    const next = importSandbox(r.netOut!).net;
    expect(next.stations.find((s) => s.id === 'A')!.serviceMean).toBe(d.became);
    expect(next.stations.find((s) => s.id === 'B')!.serviceMean).toBe(0.4);
    expect(next.params?.['A.serviceMean']?.tag).toBe('measured');
  });
  it('поток +30 % с 13-го окна (10 журналов): тревога на входе A/arrivals в ≥ 9 из 10, не раньше сдвига и за ≤ 11 окон; λ — в ±0,15 от 1,56 с интервалом', () => {
    let ok = 0; let bAlarm = 0;
    for (const { res, s } of shifted(baseNet({ lambda: 1.56 }), 'arrivals', 7100)) {
      if (s.alarm === null) continue;
      expect(s.alarm.at).toBeGreaterThanOrEqual(12);
      const d = res.recal!.diff.find((x) => x.param === 'source.lambda')!;
      expect(d.interval!.lo).toBeLessThan(d.became); expect(d.interval!.hi).toBeGreaterThan(d.became);
      if (s.alarm.at - 12 + 1 <= 11 && Math.abs(d.became - 1.56) < 0.15) ok++;
      // the flow at B is not an input: if it alarms, it is not fitted but named (mutant M14: λ would be scaled a second time)
      for (const n of res.recal!.notRecalibrated.filter((x) => x.metric === 'arrivals')) expect(n.step).toBe('B');
      expect(res.recal!.diff.filter((x) => x.param === 'source.lambda')).toHaveLength(1);
      if (res.series.find((x) => x.step === 'B' && x.metric === 'arrivals')!.alarm !== null) bAlarm++;
    }
    expect(ok).toBeGreaterThanOrEqual(9);
    expect(bAlarm).toBeGreaterThan(0); // the M14 lock is not vacuous: the flow at B alarmed too
  });
  it('два сдвига в разное время: у каждого параметра свои свежие окна (поток с 7-го окна вниз, работа с 13-го вверх)', () => {
    const r = twinApply(base, journal([{ net: baseNet(), days: 6 }, { net: baseNet({ lambda: 0.85 }), days: 6 }, { net: baseNet({ lambda: 0.85, a: 0.75 }), days: 12 }], 6100), A);
    const rc = r.doc.result!.recal!;
    const arr = r.doc.result!.series.find((x) => x.step === 'A' && x.metric === 'arrivals')!.alarm!;
    const work = r.doc.result!.series.find((x) => x.step === 'A' && x.metric === 'work')!.alarm!;
    expect(arr.dir).toBe('down'); expect(work.dir).toBe('up');
    expect(arr.from).toBeLessThan(work.from - 3);
    const d = rc.diff.find((x) => x.param === 'A.serviceMean')!;
    expect(d.source).toContain(`окна ${work.from + 1}–`); // not from the earliest start over all series (mutant M16)
    expect(Math.abs(d.became - 0.75)).toBeLessThan(0.08);
    expect(rc.diff.find((x) => x.param === 'source.lambda')!.source).toContain(`окна ${arr.from + 1}–`);
  });
  it('конец журнала: окно, закончившееся меньше чем за p99 ожидания/работы до конца журнала, в ожидание/работу не идёт (мутант M09)', () => {
    const j = journal([{ net: baseNet(), days: 24 }], 9000);
    // windows from 23:00 — the last closed one ends ~1 h before the journal end (p99 of wait and work of the intake step are hours)
    const r = twinApply(base, j, { ...A, since: '2026-12-07T23:00:00Z' });
    const res = r.doc.result!;
    const last = res.drift.T - 1;
    for (const m of ['wait', 'work'] as const) {
      const s = res.series.find((x) => x.step === 'A' && x.metric === m)!;
      expect(s.windows[last]!.v).toBeNull();
      expect(s.windows[last]!.n).toBeGreaterThan(TWIN_MIN_N_T);
      expect(s.windows[last - 2]!.v).not.toBeNull();
    }
    expect(res.series.find((x) => x.step === 'A' && x.metric === 'arrivals')!.windows[last]!.v).not.toBeNull(); // flow — no cut-off
  });
  it('модель в минутах (unitsPerWeek 10080): +50 % работы ловится, serviceMean предложен в минутах ≈ 45', () => {
    const m = (a: number): SandboxNet => ({ ...baseNet(), source: { lambda: 1.2 / 60, cv: 1 }, stations: baseNet().stations.map((st) => ({ ...st, serviceMean: st.id === 'A' ? a : st.serviceMean * 60 })), costs: { unitsPerWeek: 10080 } } as SandboxNet);
    const r = twinApply(netText(m(30)), journal([{ net: m(30), days: 12 }, { net: m(45), days: 12 }], 5011, 60), { ...A, warmup: WARM * 60 });
    expect(r.doc.result!.run.modelUnit.perHour).toBe(60);
    const s = r.doc.result!.series.find((x) => x.step === 'A' && x.metric === 'work')!;
    expect(s.alarm).not.toBeNull();
    expect(s.model!.median).toBeGreaterThan(0.4); expect(s.model!.median).toBeLessThan(0.6); // hours, not minutes
    const d = r.doc.result!.recal!.diff.find((x) => x.param === 'A.serviceMean')!;
    expect(d.was).toBe(30);
    expect(Math.abs(d.became - 45)).toBeLessThan(5);
  });
});

describe('U3-П8: ops twin — гейт, запись только в новый файл, реестр прогнозов', () => {
  const dir = mkdtempSync(join(tmpdir(), 'twin-'));
  const model = join(dir, 'net.json'); const jf = join(dir, 'j.csv');
  writeFileSync(model, netText(baseNet()));
  writeFileSync(jf, journal([{ net: baseNet(), days: 12 }, { net: baseNet({ a: 0.65 }), days: 12 }], 5011));
  const run = async (args: string[]) => { const out: string[] = []; const log: string[] = []; const code = await opsMain(['twin', model, jf, '--window-days', '1', '--warmup', String(WARM), ...args], (s) => log.push(s), (s) => out.push(s)); return { code, doc: JSON.parse(out.join('')), log: log.join('\n') }; };
  it('без --since — предупреждение гейта: «не доказательство критерия 4»; с --since — гейт после внедрения', async () => {
    const a = await run([]);
    expect(a.code).toBe(0);
    expect(a.doc.warnings.some((w: { code: string }) => w.code === 'E_GATE')).toBe(true);
    expect(a.doc.result.gate.afterRollout).toBe(false);
    expect(a.log).toContain('дрейф: шаг «Приёмка», время работы');
    const b = await run(['--since', '2026-12-07T00:00:00Z']);
    expect(b.doc.result.gate.afterRollout).toBe(true);
    expect(b.doc.warnings.some((w: { code: string }) => w.code === 'E_GATE')).toBe(false);
    // windows only after go-live: from 19 Dec (day 13) 11 closed windows remain, the period starts at the go-live date
    expect(b.doc.result.period.windows).toBe(23);
    const c = await run(['--since', '2026-12-19T00:00:00Z']);
    expect(c.doc.result.period).toMatchObject({ from: '2026-12-19', windows: 11 });
  });
  it('--recal-out: новая модель + миграция, старая — бит-в-бит; повтор в тот же файл и в файл модели — отказ', async () => {
    const before = readFileSync(model, 'utf-8');
    const nf = join(dir, 'net-v2.json');
    const a = await run(['--recal-out', nf]);
    expect(a.code).toBe(0);
    expect(readFileSync(model, 'utf-8')).toBe(before);
    expect(existsSync(nf)).toBe(true);
    const mig = JSON.parse(readFileSync(`${nf}.migration.json`, 'utf-8'));
    expect(mig).toMatchObject({ kind: 'ops-twin-migration', from: { file: 'net.json' }, to: { file: 'net-v2.json' } });
    expect(mig.diff.some((d: { param: string }) => d.param === 'A.serviceMean')).toBe(true);
    expect(importSandbox(readFileSync(nf, 'utf-8')).net.stations[0]!.serviceMean).not.toBe(0.5);
    expect((await run(['--recal-out', nf])).doc.errors[0].text).toContain('уже есть');
    const nfx = join(dir, 'чужой.json'); writeFileSync(nfx, 'не трогать'); // the file exists, no migration next to it (mutant M12)
    expect((await run(['--recal-out', nfx])).doc.errors[0].text).toContain('уже есть');
    expect(readFileSync(nfx, 'utf-8')).toBe('не трогать');
    expect((await run(['--recal-out', model])).doc.errors[0].text).toContain('не перезаписывается');
    // --out / --state do not overwrite the model or the journal, and the outputs do not coincide with each other
    const nf2 = join(dir, 'net-v3.json');
    expect((await run(['--out', model])).doc.errors[0].text).toContain('не перезаписывается');
    expect((await run(['--out', jf])).doc.errors[0].text).toContain('журнал');
    expect((await run(['--forecasts', join(dir, 'f2.jsonl'), '--state', model])).doc.errors[0].text).toContain('не перезаписывается');
    expect((await run(['--recal-out', nf2, '--out', nf2])).doc.errors[0].text).toContain('один и тот же файл');
    expect(readFileSync(model, 'utf-8')).toBe(before);
    expect(existsSync(nf2)).toBe(false);
  });
  it('--forecasts: двойник пишет прогноз следующего окна и проверяет реестр; --state ловит стёртый хвост (Б-761)', async () => {
    const fc = join(dir, 'fc.jsonl'); const st = join(dir, 'state.json');
    const a = await run(['--forecasts', fc, '--metric', 'response>2h@A', '--state', st]);
    expect(a.code).toBe(0);
    expect(a.doc.result.forecasts.record.status).toBe('ok');
    expect(a.doc.result.forecasts.head.seq).toBe(1);
    expect(JSON.parse(readFileSync(st, 'utf-8')).registry.seq).toBe(1);
    writeFileSync(fc, ''); // the tail (the whole record) is erased
    const b = await run(['--forecasts', fc, '--metric', 'response>2h@A', '--state', st]);
    expect(b.doc.errors.some((e: { code: string }) => e.code === 'E_REGISTRY_TAIL')).toBe(true);
    expect(b.code).not.toBe(0);
    // after the erase the registry is appended anew (again No. 1 but another hash) — the state is not rewritten, so the substitution is still caught later
    expect(JSON.parse(readFileSync(st, 'utf-8')).registry.seq).toBe(1);
    const c = await run(['--forecasts', fc, '--metric', 'response>2h@A', '--state', st]);
    expect(c.doc.errors.some((e: { code: string }) => e.code === 'E_REGISTRY_TAIL')).toBe(true);
  });
  it('разбор аргументов: окно, α, --metric без --forecasts', () => {
    expect(parseTwinArgs(['twin', 'a', 'b']).ok).toBe(true);
    expect(parseTwinArgs(['twin', 'a', 'b', '--alpha', '0.7'])).toMatchObject({ ok: false });
    expect(parseTwinArgs(['twin', 'a', 'b', '--metric', 'x'])).toMatchObject({ ok: false });
    expect(parseTwinArgs(['twin', 'a'])).toMatchObject({ ok: false });
  });
  it('журнал короче двух окон и числовой журнал — отказ с причиной', () => {
    const short = journal([{ net: baseNet(), days: 1 }], 1);
    expect(twinApply(netText(baseNet()), short, A).doc.errors[0]!.code).toBe('E_FEW_WINDOWS');
    expect(twinApply(netText(baseNet()), 'заявка,этап,поступление,взято в работу,завершено\n1,A,1,2,3\n', A).doc.status).toBe('refused');
  });
});
