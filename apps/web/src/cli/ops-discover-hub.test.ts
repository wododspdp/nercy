/**
 * `ops apply-fit` in the `ops` hub; `ops discover --fit-out` — the "by hour of day" split with journal hours, work
 * heterogeneity warnings as separate lines (envelope warnings), arrival evenness in the report and in the fit file,
 * the hint "to transfer the shape use ops apply-fit". Journals come from the real producer (run → `modelLogCsv`).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsDiscoverApply, opsMain, OPS_USAGE } from './ops-run.js';
import { modelLogCsv } from '../logic/backtest.js';
import { importSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const A = { net: 'l.csv', out: '-', full: false, unit: 'hour' } as const;
const csvOf = (net: SandboxNet, horizon: number, seed = 5) => modelLogCsv(simulate(toNetworkCfg(net), { seed, warmup: 0, horizon, telemetry: { bucket: 100, eventLog: true } }));
const day = (rates: Array<[number, number]>) => ({ kind: 'piecewise' as const, steps: rates.map(([until, rate]) => ({ until, rate })), after: 'repeat' as const });

/** arrivals with a daytime peak (λ 4 against 0.5), even work */
const peak: SandboxNet = { source: { lambda: 2, cv: 1, profile: day([[8, 0.5], [18, 4], [24, 0.5]]) }, stations: [{ id: 'S', serviceMean: 0.1, serviceCv: 1, servers: 5, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
/** two job types: b takes twice as long at the step — work heterogeneity by type */
const twoTypes: SandboxNet = {
  source: { lambda: 0.8, cv: 1, classes: [{ id: 'a', share: 0.5, priority: 1, serviceMean: 0.5 }, { id: 'b', share: 0.5, priority: 1, serviceMean: 1 }] },
  stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 0.6, shape: 'gamma', servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

describe('Б-623: ops discover --fit-out после слияния u1p2', () => {
  const P = opsDiscoverApply(csvOf(peak, 24 * 21), { ...A, fitOut: 'f.json' });

  it('приход неоднороден по часам — ⚠ в отчёте (черновик несёт профиль) и проверки прихода в файле подбора', () => {
    expect(P.code).toBe(0);
    const line = P.report.find((l) => l.startsWith('⚠ приход неоднороден по часам суток'));
    expect(line, P.report.join('\n')).toMatch(/в черновике это несёт профиль по часам недели/);
    const h = P.fits!.doc.arrival.find((t) => t.by === 'часы суток')!;
    expect(h.heterogeneous).toBe(true);
    expect(P.fits!.doc.arrival.map((t) => t.by)).toEqual(['часы суток', 'дни недели', 'типы по часам']);
    // the draft really has an arrival profile — the "carries a profile" label does not lie
    expect(importSandbox(P.netText!).net.source.profile).toBeDefined();
  });

  it('разбиение работы «по часам суток» — с часами журнала (не пропуск «часы не известны»)', () => {
    const sp = P.fits!.doc.steps[0]!.splits!.find((s) => s.by === 'часы суток')!;
    expect(sp.skipped ?? '').not.toMatch(/часы суток не известны/);
  });

  it('вместо «форма — только отчёт» — подсказка ops apply-fit', () => {
    expect(P.report.some((l) => /только отчёт/.test(l))).toBe(false);
    expect(P.report.some((l) => /^допущение: .*ops apply-fit <черновик\.json> --fits <формы\.json>/.test(l))).toBe(true);
  });

  it('⚠ неоднородности работы — отдельной строкой → предупреждение конверта ops discover', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'disc-hub-'));
    writeFileSync(join(dir, 'l.csv'), csvOf(twoTypes, 2000));
    const out: string[] = [];
    const code = await opsMain(['discover', join(dir, 'l.csv'), '--out', join(dir, 'd.json'), '--unit', 'hour', '--fit-out', join(dir, 'f.json')], () => {}, (s) => out.push(s));
    expect(code).toBe(0);
    const env = JSON.parse(out.join('')) as { status: string; warnings: Array<{ text: string }> };
    expect(env.status).toBe('ok');
    expect(env.warnings.some((w) => /^шаг «S»: время работы различается по типам заявок/.test(w.text)), JSON.stringify(env.warnings)).toBe(true);
    const doc = JSON.parse(readFileSync(join(dir, 'f.json'), 'utf-8')) as { arrival: unknown[] };
    expect(Array.isArray(doc.arrival)).toBe(true);
  });
});

describe('Б-623: ops apply-fit в хабе', () => {
  it('opsMain([apply-fit …]) — та же команда, что opsApplyFitMain; справка называет её', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'applyfit-hub-'));
    writeFileSync(join(dir, 'l.csv'), csvOf(twoTypes, 2000));
    expect(await opsMain(['discover', join(dir, 'l.csv'), '--out', join(dir, 'd.json'), '--unit', 'hour', '--fit-out', join(dir, 'f.json')], () => {}, () => {})).toBe(0);
    const out: string[] = [];
    const code = await opsMain(['apply-fit', join(dir, 'd.json'), '--fits', join(dir, 'f.json'), '--out', join(dir, 'o.json')], () => {}, (s) => out.push(s));
    expect(code).toBe(0);
    const env = JSON.parse(out.join('')) as { status: string; meta: { tool: string } };
    expect(env.status).toBe('ok');
    expect(env.meta.tool).toMatch(/apply-fit/);
    expect(importSandbox(readFileSync(join(dir, 'o.json'), 'utf-8')).net.stations.find((s) => s.id === 'S')!.shape).toBeDefined();
    expect(OPS_USAGE).toMatch(/ops apply-fit <модель\.json> --fits <формы\.json> --out/);
    const help: string[] = [];
    await opsMain(['--help'], () => {}, (s) => help.push(s));
    expect(help.join('')).toMatch(/ops apply-fit/);
  });
});
