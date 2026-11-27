/**
 * П5.4 — `ops discover --fit-out / --plot`: форма времени работы по шагам (кандидаты, AIC, KS, хвост) и график
 * «журнал против подобранного». Схема (черновик) от флагов не меняется; с --holdout подбор — по обучающей части.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsDiscoverApply, opsMain, parseOpsArgs } from './ops-run.js';
import { modelLogCsv } from '../logic/backtest.js';
import { parseLog } from '../logic/import-log.js';
import { splitLogByTime } from '../logic/holdout.js';
import { serviceSamples } from '../logic/step-fits.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const net: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    // A — гамма с cv 1 = экспонента (без shape движок берёт логнормаль)
    { id: 'A', serviceMean: 0.5, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: 'B', prob: 1 }] },
    // B — логнормаль с большим разбросом: тяжёлый хвост
    { id: 'B', serviceMean: 1.2, serviceCv: 2, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const CSV = modelLogCsv(simulate(toNetworkCfg(net), { seed: 21, warmup: 0, horizon: 6000, telemetry: { bucket: 100, eventLog: true } }));
const A = { net: 'l.csv', out: '-', full: false, unit: 'hour' } as const;

describe('П5.4: ops discover --fit-out / --plot', () => {
  it('разбор: только у discover; пути не пустые и не поверх журнала/черновика/друг друга', () => {
    const p = (argv: string[]) => { const r = parseOpsArgs(argv); return r.ok ? r.args : `ERR ${r.error}`; };
    expect(p(['discover', 'l.csv', '--out', 'd.json', '--fit-out', 'f.json', '--plot=f.svg'])).toMatchObject({ fitOut: 'f.json', plot: 'f.svg' });
    expect(p(['log', 'l.csv', '--template', 't.json', '--out', 'o.json', '--fit-out', 'f.json'])).toMatch(/ERR --fit-out — только для ops discover/);
    expect(p(['backtest', 'n.json', '--log', 'l.csv', '--out', 'o.json', '--plot', 'p.svg'])).toMatch(/ERR --plot — только для ops discover/);
    expect(p(['discover', 'l.csv', '--out', 'd.json', '--fit-out'])).toMatch(/ERR у флага --fit-out нет значения/);
    expect(p(['discover', 'l.csv', '--out', 'd.json', '--plot='])).toMatch(/ERR у флага --plot пустой путь/);
    expect(p(['discover', 'l.csv', '--out', 'd.json', '--fit-out', 'l.csv'])).toMatch(/ERR --fit-out совпадает/);
    expect(p(['discover', 'l.csv', '--out', 'd.json', '--plot', 'd.json'])).toMatch(/ERR --plot совпадает/);
    expect(p(['discover', 'l.csv', '--out', 'd.json', '--fit-out', 'x.json', '--plot', 'x.json'])).toMatch(/ERR --plot совпадает/);
    const plain = parseOpsArgs(['discover', 'l.csv', '--out', 'd.json']);
    expect(plain.ok && !('fitOut' in plain.args) && !('plot' in plain.args)).toBe(true);
  });

  it('формы по шагам: A — экспонента-класс (как у экспоненты), B — тяжёлый хвост; черновик тот же, что без флагов', () => {
    const r = opsDiscoverApply(CSV, { ...A, fitOut: 'f.json' });
    const plain = opsDiscoverApply(CSV, A);
    expect(r.netText).toBe(plain.netText);
    expect(plain.fits).toBeUndefined();
    const steps = r.fits!.doc.steps;
    expect(steps.map((s) => s.step)).toEqual(['A', 'B']);
    const a = steps.find((s) => s.step === 'A')!;
    expect(['exponential', 'gamma', 'weibull']).toContain(a.best!.kind);
    expect(a.best!.cv).toBeGreaterThan(0.9);
    expect(a.best!.cv).toBeLessThan(1.1);
    expect(a.tail!.verdict).toBe('как у экспоненты');
    const b = steps.find((s) => s.step === 'B')!;
    expect(b.best!.kind).toBe('lognormal');
    expect(b.tail!.verdict).toBe('тяжёлый');
    expect(Math.abs(b.best!.mean / 1.2 - 1)).toBeLessThan(0.08);
    expect(b.qq!.map((q) => q.p)).toEqual([0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99]);
    expect(r.report.some((l) => /^форма работы «B» \(n=\d+\): логнормаль \(mu=.*хвост тяжёлый; другие: /.test(l))).toBe(true);
    expect(r.fits!.doc.meta).toMatchObject({ part: 'весь журнал', unit: 'ч' });
    expect('holdout' in r.fits!.doc.meta).toBe(false);
  });

  it('с --holdout подбор — по обучающей части (n шага = число записей до среза)', () => {
    const r = opsDiscoverApply(CSV, { ...A, holdout: 0.25, plot: 'p.svg' });
    const sp = splitLogByTime(parseLog(CSV, { timeUnit: 'hour' }).records, 0.25);
    const want = serviceSamples(sp.train, 3600);
    expect(r.fits!.doc.steps.map((s) => s.n)).toEqual([want.get('A')!.length, want.get('B')!.length]);
    expect(r.fits!.doc.meta).toMatchObject({ part: 'обучающая часть журнала (последние 25% отложены)', holdout: 0.25 });
  });

  it('мало наблюдений на шаге — «не подобрана» с причиной, остальные шаги считаются', () => {
    const lines = ['заявка,этап,поступление,взято в работу,завершено'];
    for (let i = 0; i < 40; i++) lines.push(`${i},X,${i * 3},${i * 3 + 0.1},${i * 3 + 0.5 + (i % 7) * 0.1}`);
    for (let i = 0; i < 5; i++) lines.push(`${i},Y,${i * 3 + 1},${i * 3 + 1},${i * 3 + 1.2}`);
    const r = opsDiscoverApply(lines.join('\n') + '\n', { ...A, fitOut: 'f.json' });
    const y = r.fits!.doc.steps.find((s) => s.step === 'Y')!;
    expect(y.refused).toMatch(/5 наблюдений — нужно ≥ 20/);
    expect(r.report).toContain('форма работы «Y»: не подобрана — подбор формы: 5 наблюдений — нужно ≥ 20');
    expect(r.fits!.doc.steps.find((s) => s.step === 'X')!.best).toBeDefined();
  });

  it('файлы: JSON и SVG на диске; SVG — свой корень, панели по шагам, без невидимых символов', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsfit-'));
    writeFileSync(join(dir, 'l.csv'), CSV);
    const log: string[] = [];
    const code = await opsMain(['discover', join(dir, 'l.csv'), '--out', join(dir, 'd.json'), '--unit', 'hour', '--fit-out', join(dir, 'f.json'), '--plot', join(dir, 'f.svg')], (s) => log.push(s));
    expect(code).toBe(0);
    // Б-330: в конверте (единственный вид, Б-263) подбор формы тоже пишется — раньше только с --legacy
    expect(JSON.parse(readFileSync(join(dir, 'd.json'), 'utf-8')).net.stations).toHaveLength(2);
    const doc = JSON.parse(readFileSync(join(dir, 'f.json'), 'utf-8'));
    expect(doc.meta.tool).toBe('ops discover --fit-out');
    expect(doc.steps).toHaveLength(2);
    const svg = readFileSync(join(dir, 'f.svg'), 'utf-8');
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect((svg.match(/<polyline /g) ?? []).length).toBe(4);
    expect(svg).toContain('B: логнормаль');
    expect(/[\u2028\u2029\u200B\uFEFF\u00A0\u202F]/.test(svg)).toBe(false);
    expect(log.some((l) => l.startsWith('ops: подбор формы → '))).toBe(true);
    expect(log.some((l) => l.startsWith('ops: график «журнал против формы» → '))).toBe(true);
  });

  it('SVG экранирует имя шага', () => {
    const lines = ['заявка,этап,поступление,взято в работу,завершено'];
    for (let i = 0; i < 30; i++) lines.push(`${i},<a&b>,${i * 3},${i * 3 + 0.1},${i * 3 + 0.3 + (i % 5) * 0.1}`);
    const r = opsDiscoverApply(lines.join('\n') + '\n', { ...A, plot: 'p.svg' });
    expect(r.fits!.svg).toContain('&lt;a&amp;b&gt;');
    expect(r.fits!.svg).not.toContain('<a&b>');
  });
});
