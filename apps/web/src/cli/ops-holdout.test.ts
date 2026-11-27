/**
 * П5.2 — отложенная выборка в пути CSV: `ops log / discover --holdout` берут числа с ранней части журнала,
 * `ops backtest --holdout` сверяет только с поздней. Эталоны: `docs/cases/synthetic-log` (известные параметры)
 * и журнал самой модели. Без флага — выход бит-в-бит как до П5 (sha сняты с fc7e24a).
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsBacktestRun, opsDiscoverApply, opsLogApply, opsMain, parseOpsArgs } from './ops-run.js';
import { modelLogCsv } from '../logic/backtest.js';
import { parseLog } from '../logic/import-log.js';
import { splitLogByTime } from '../logic/holdout.js';
import { exportSandbox, importSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const SYN_CSV = readFileSync('docs/cases/synthetic-log/events.csv', 'utf-8');
const SYN_TPL = readFileSync('docs/cases/synthetic-log/net.json', 'utf-8');
/** U3-П5 (Б-50): сеть без записанного среза — тем же exportSandbox (порядок полей прежний) */
const noSplit = (t: string): string => { const x = JSON.parse(t) as { net: Record<string, unknown> }; delete x.net['logSplit']; return JSON.stringify(x, null, 2); };
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** CSV из подмножества строк того же файла (шапка + строки заявок из набора) */
function csvOfCases(csv: string, keep: (id: string) => boolean): string {
  const lines = csv.trimEnd().split('\n');
  return [lines[0]!, ...lines.slice(1).filter((l) => keep(l.split(',')[0]!))].join('\n') + '\n';
}

/** темп прихода в час недели h по ступеням профиля (piecewise, until — конец ступени) */
function rateAt(profile: { kind: string; steps: Array<{ until: number; rate: number }> }, h: number): number {
  return profile.steps.find((s) => s.until > h)!.rate;
}
const busy = (h: number) => { const d = Math.floor(h / 24); const hh = h % 24; return d < 5 && hh >= 9 && hh < 18; };

describe('П5.2: --holdout в разборе аргументов', () => {
  it('без числа — 0.25; с числом и через «=»; вне 0.05…0.5 и не число — отказ; у других команд — отказ; без флага поля нет', () => {
    const h = (argv: string[]) => { const p = parseOpsArgs(argv); return p.ok ? p.args.holdout : `ERR ${p.error}`; };
    expect(h(['discover', 'l.csv', '--out', 'o.json', '--holdout'])).toBe(0.25);
    expect(h(['discover', 'l.csv', '--holdout', '--out', 'o.json'])).toBe(0.25);
    expect(h(['log', 'l.csv', '--template', 't.json', '--out', 'o.json', '--holdout', '0.3'])).toBe(0.3);
    expect(h(['backtest', 'n.json', '--log', 'l.csv', '--out', 'o.json', '--holdout=0.2'])).toBe(0.2);
    expect(h(['backtest', 'n.json', '--log', 'l.csv', '--out', 'o.json', '--holdout', '0.6'])).toMatch(/ERR --holdout: .*вне 0.05…0.5/);
    expect(h(['backtest', 'n.json', '--log', 'l.csv', '--out', 'o.json', '--holdout=abc'])).toMatch(/ERR --holdout: «abc» — не доля/);
    expect(h(['run', 'n.json', '--out', 'o.json', '--holdout'])).toMatch(/ERR --holdout — только для ops log, discover, backtest и calibrate --log/);
    const p = parseOpsArgs(['discover', 'l.csv', '--out', 'o.json']);
    expect(p.ok && !('holdout' in p.args)).toBe(true);
  });
});

describe('П5.2: синтетический журнал — известные параметры с обучающей части', () => {
  const sp = splitLogByTime(parseLog(SYN_CSV).records, 0.25);
  const trainIds = new Set(sp.train.map((r) => r.id!));

  it('ops log --holdout: приход 6/ч в будни 9–18 и 1/ч иначе, P 60% / R 40%, ACT у P 90% / R 40% — и это ровно числа обучающей части', () => {
    const r = opsLogApply(SYN_CSV, SYN_TPL, 0, undefined, 0.25);
    expect(r.code).toBe(0);
    expect(r.report[0]).toMatch(/^числа — по ОБУЧАЮЩЕЙ части журнала: \d+ заявок, поступивших до 2026-01-26T.*последние 25% окна \(\d+ заявок\) отложены для ops backtest --holdout 0.25$/);
    expect(r.report[1]).toMatch(/^журнал \(обучающая часть\): 2380 записей/);
    const net = importSandbox(r.netText!).net;
    const cls = net.source.classes!;
    const tot = (h: number) => cls.reduce((a, c) => a + rateAt(c.profile as never, h), 0);
    const hours = Array.from({ length: 168 }, (_, h) => h);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(hours.filter(busy).map(tot))).toBeGreaterThan(5.5);
    expect(mean(hours.filter(busy).map(tot))).toBeLessThan(6.5);
    expect(mean(hours.filter((h) => !busy(h)).map(tot))).toBeGreaterThan(0.85);
    expect(mean(hours.filter((h) => !busy(h)).map(tot))).toBeLessThan(1.15);
    expect(cls.find((c) => c.id === 'P')!.share).toBeCloseTo(0.6, 1);
    const gate = net.stations.find((s) => s.id === 'GATE')!;
    const act = gate.out.find((e) => e.to === 'ACT')!;
    expect(Math.abs(act.probByClass!['P']! - 0.9)).toBeLessThan(0.03);
    expect(Math.abs(act.probByClass!['R']! - 0.4)).toBeLessThan(0.05);
    // это числа ОБУЧАЮЩЕЙ части: та же схема, что из журнала, где оставлены только обучающие заявки…
    const onlyTrain = opsLogApply(csvOfCases(SYN_CSV, (id) => trainIds.has(id)), SYN_TPL, 0);
    expect(noSplit(r.netText!)).toBe(onlyTrain.netText); // U3-П5 (Б-50): с --holdout в сети ещё срез — остальное бит-в-бит
    expect(JSON.parse(r.netText!).net.logSplit.holdout).toBe(0.25);
    // …и не та, что из всего журнала
    expect(r.netText).not.toBe(opsLogApply(SYN_CSV, SYN_TPL, 0).netText);
  });

  it('ops discover --holdout: черновик = черновик по одним обучающим заявкам; время работы GATE 0.1 ч, ACT/SKIP 0.25 ч', () => {
    const A = { net: 'l.csv', out: '-', full: false } as const;
    const r = opsDiscoverApply(SYN_CSV, { ...A, holdout: 0.25 });
    expect(r.code).toBe(0);
    expect(r.report.some((l) => l.startsWith('числа — по ОБУЧАЮЩЕЙ части журнала'))).toBe(true);
    expect(r.report.find((l) => l.startsWith('журнал (обучающая часть)'))).toMatch(new RegExp(`${sp.train.length} записей, ${sp.trainCases} заявок`));
    expect(noSplit(r.netText!)).toBe(opsDiscoverApply(csvOfCases(SYN_CSV, (id) => trainIds.has(id)), A).netText); // U3-П5 (Б-50)
    const net = importSandbox(r.netText!).net;
    for (const [id, m] of [['GATE', 0.1], ['ACT', 0.25], ['SKIP', 0.25]] as const) expect(net.stations.find((s) => s.id === id)!.serviceMean).toBeCloseTo(m, 2);
  });

  it('ops backtest --holdout: сверка только по поздним заявкам; время работы шагов и поток — в допуске; meta.split называет часть', async () => {
    const net = opsLogApply(SYN_CSV, SYN_TPL, 0, undefined, 0.25).netText!;
    const dir = mkdtempSync(join(tmpdir(), 'opsho-'));
    writeFileSync(join(dir, 'n.json'), net);
    writeFileSync(join(dir, 'log.csv'), SYN_CSV);
    const lines: string[] = [];
    expect(await opsMain(['backtest', join(dir, 'n.json'), '--log', join(dir, 'log.csv'), '--out', join(dir, 'r.json'), '--R', '5', '--holdout'], (s) => lines.push(s))).toBe(0);
    // Б-263: конверт — отчёт в result, meta.split — в meta конверта
    const env = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8'));
    expect([env.status, env.code]).toEqual(['ok', 0]);
    const doc = { ...env.result, meta: env.meta };
    expect(doc.meta.split).toEqual({ part: 'holdout', holdout: 0.25, cut: expect.stringMatching(/^2026-01-26T/), trainCases: sp.trainCases, testCases: sp.testCases, testRecords: sp.test.length, straddling: sp.straddling });
    expect(doc.notes[0]).toMatch(/^сверка — только по ОТЛОЖЕННОЙ части журнала: \d+ заявок/);
    // строки сверки — по отложенным заявкам: время прохода по их числу, а не по всем
    expect(doc.rows.find((x: { metric: string }) => x.metric === 'leadP50').n).toBe(sp.testCases);
    for (const m of ['GATE.service', 'ACT.service', 'SKIP.service', 'throughput']) expect(doc.rows.find((x: { metric: string }) => x.metric === m).match).toBe(true);
    // Б-335: итог сверки — первой строкой, общая «— ok» — второй
    expect(lines[0]).toMatch(/^ops: модель против прошлого \(отложенная часть журнала\) — /);
    expect(lines[1]).toBe('ops: ops backtest — ok');
    expect(lines.join('\n')).not.toMatch(/сверка на ВСЁМ журнале/);
    // тот же отчёт, что по журналу из одних отложенных заявок (кроме строки «на какой части»)
    const testIds = new Set(sp.test.map((r) => r.id!));
    const alone = await opsBacktestRun(net, csvOfCases(SYN_CSV, (id) => testIds.has(id)), { net: 'n', out: '-', full: false, replications: 5 });
    expect(doc.rows).toEqual(JSON.parse(JSON.stringify(alone.report!.rows)));
  }, 60000);

  it('backtest без --holdout: отчёт как был, в консоли — предупреждение «сверка на ВСЁМ журнале»', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsho-'));
    writeFileSync(join(dir, 'n.json'), SYN_TPL);
    writeFileSync(join(dir, 'log.csv'), SYN_CSV);
    const lines: string[] = [];
    expect(await opsMain(['backtest', join(dir, 'n.json'), '--log', join(dir, 'log.csv'), '--out', join(dir, 'r.json'), '--R', '2'], (s) => lines.push(s))).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8')).meta.split).toBeUndefined();
    expect(lines[2]).toMatch(/^ops: ⚠ сверка на ВСЁМ журнале/);
  }, 60000);
});

describe('П5.2: журнал модели — построить по ранней, сверить с поздней', () => {
  const net = (bMean: number): SandboxNet => ({
    source: { lambda: 1, cv: 1 },
    stations: [
      { id: 'A', serviceMean: 0.7, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.6 }, { to: 'C', prob: 0.4 }] },
      { id: 'B', serviceMean: bMean, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      { id: 'C', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  });
  const H = { net: 'n', out: '-', full: false, unit: 'hour', replications: 5, seed: 3, warmup: 100 } as const;

  it('стационарный процесс: discover --holdout → backtest --holdout = «похоже»', async () => {
    const csv = modelLogCsv(simulate(toNetworkCfg(net(1.2)), { seed: 55, warmup: 0, horizon: 8000, telemetry: { bucket: 100, eventLog: true } }));
    const d = opsDiscoverApply(csv, { net: 'l.csv', out: '-', full: false, unit: 'hour', holdout: 0.25 });
    const b = await opsBacktestRun(d.netText!, csv, { ...H, holdout: 0.25 });
    expect(b.report!.verdict).toBe('похоже');
  }, 60000);

  it('процесс сменился в поздней четверти (B 1.2 → 1.8 ч): по всему журналу «работа на B» сходится сама с собой, на отложенной — расхождение', async () => {
    const early = simulate(toNetworkCfg(net(1.2)), { seed: 55, warmup: 0, horizon: 6000, telemetry: { bucket: 100, eventLog: true } });
    const late = simulate(toNetworkCfg(net(1.8)), { seed: 56, warmup: 0, horizon: 2000, telemetry: { bucket: 100, eventLog: true } });
    const shift = Math.max(...early.eventLog!.map((e) => e.end)) + 1e-6;
    const off = 1 + Math.max(...early.eventLog!.map((e) => Number(e.id)));
    const body = (lines: string) => lines.trimEnd().split('\n').slice(1);
    const lateCsv = body(modelLogCsv({ ...late, eventLog: late.eventLog!.map((e) => ({ ...e, id: Number(e.id) + off, arrival: e.arrival + shift, start: e.start + shift, end: e.end + shift })) } as never));
    const csv = [...modelLogCsv(early).trimEnd().split('\n'), ...lateCsv].join('\n') + '\n';
    const bService = (b: Awaited<ReturnType<typeof opsBacktestRun>>) => b.report!.rows.find((r) => r.metric === 'B.service')!;
    // старый путь: схема и сверка на одном журнале — совпадение «само с собой»
    const dAll = opsDiscoverApply(csv, { net: 'l.csv', out: '-', full: false, unit: 'hour' });
    expect(bService(await opsBacktestRun(dAll.netText!, csv, H)).match).toBe(true);
    // с отложенной: схема по ранним заявкам (B ≈ 1.2), сверка по поздним (B ≈ 1.8) — расхождение видно
    const d = opsDiscoverApply(csv, { net: 'l.csv', out: '-', full: false, unit: 'hour', holdout: 0.25 });
    const b = await opsBacktestRun(d.netText!, csv, { ...H, holdout: 0.25 });
    expect(bService(b).match).toBe(false);
    expect(bService(b).log).toBeGreaterThan(1.6);
    expect(bService(b).model).toBeLessThan(1.35);
  }, 60000);
});

describe('П5.2: без --holdout — выход log / discover / backtest бит-в-бит как до П5', () => {
  it('sha отчётов и схем совпадают со снятыми на fc7e24a', async () => {
    const l = opsLogApply(SYN_CSV, SYN_TPL, 4);
    const d = opsDiscoverApply(SYN_CSV, { net: 'l.csv', out: '-', full: false });
    const one: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'A', serviceMean: 0.7, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const mcsv = modelLogCsv(simulate(toNetworkCfg(one), { seed: 5, warmup: 0, horizon: 2000, telemetry: { bucket: 100, eventLog: true } }));
    const b = await opsBacktestRun(exportSandbox(one), mcsv, { net: 'n', out: '-', full: false, unit: 'hour', replications: 3, seed: 3, warmup: 50 });
    const b2 = await opsBacktestRun(exportSandbox(JSON.parse(d.netText!).net), SYN_CSV, { net: 'n', out: '-', full: false, replications: 3, seed: 3, warmup: 50 });
    expect([sha(JSON.stringify(l)), sha(JSON.stringify(d)), sha(JSON.stringify(b)), sha(JSON.stringify(b2))])
      .toEqual(['149ae46d6fbd06fd', '146650817e30d491', '2f6e7454ea01585c', '0c59f75cd708a4a6']);
  }, 60000);
});
