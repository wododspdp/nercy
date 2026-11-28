/**
 * `ops calibrate`: the same run as `ops run` and the ▶ button, at every search step.
 * The judge: the search converges to the τ that yields the measurement (here ≈1.07: the source is lognormal, G/G/1,
 * hence not the M/M/1 formula), plus strict flag parsing.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsCalibrateRun, opsMain, parseOpsArgs, type OpsRunArgs } from './ops-run.js';
import { exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const net = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [{ id: 'S', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params: { 'S.serviceMean': { tag: 'assumed', lo: 0.5, hi: 1.5 } },
  calibration: [{ metric: 'S.wq', target: 1.0, tol: 0.05 }],
});
const ARGS: OpsRunArgs = { net: 'n.json', out: '-', full: false, replications: 6, seed: 7, warmup: 500, horizon: 20500, budget: 30 };

describe('У11: ops calibrate', () => {
  it('через прогон хранилища: τ подогнан так, что замер совпал (в ДИ), сеть с подогнанным числом, метка — допущение с источником', async () => {
    const r = await opsCalibrateRun(exportSandbox(net()), 'n.json', ARGS);
    expect(r.code).toBe(0);
    expect(r.report.status).toBe('matched');
    expect(r.report.targets[0]!.matched).toBe(true);
    expect(r.report.params[0]!.fitted).toBeGreaterThan(0.9);
    const out = importSandbox(r.netText!).net;
    expect(out.stations[0]!.serviceMean).toBe(r.report.params[0]!.fitted);
    expect(out.params!['S.serviceMean']!.source).toMatch(/подогнано калибровкой/);
  });

  it('файлы: отчёт и подогнанная сеть на диске; без целей — отказ, код 1, сеть не пишется', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opscal-'));
    writeFileSync(join(dir, 'n.json'), exportSandbox(net()));
    const lines: string[] = [];
    const code = await opsMain(['calibrate', join(dir, 'n.json'), '--out', join(dir, 'rep.json'), '--net-out', join(dir, 'fit.json'), '--R', '4', '--budget', '12', '--warmup', '500', '--horizon', '10500'], (s) => lines.push(s));
    expect(code).toBe(0);
    // always an envelope — the calibration report is in result
    const rep = JSON.parse(readFileSync(join(dir, 'rep.json'), 'utf-8')) as { status: string; code: number; result: { targets: unknown[] }; meta: { tool: string } };
    expect([rep.status, rep.code, rep.meta.tool]).toEqual(['ok', 0, 'ops calibrate']);
    expect(rep.result.targets).toHaveLength(1);
    expect(existsSync(join(dir, 'fit.json'))).toBe(true);
    expect(lines.join('\n')).toMatch(/S\.serviceMean: 0\.6 → /);

    const none = net(); delete none.calibration;
    writeFileSync(join(dir, 'n2.json'), exportSandbox(none));
    const code2 = await opsMain(['calibrate', join(dir, 'n2.json'), '--out', join(dir, 'rep2.json'), '--net-out', join(dir, 'fit2.json')], (s) => lines.push(s));
    expect(code2).toBe(1);
    expect(existsSync(join(dir, 'fit2.json'))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'rep2.json'), 'utf-8')).status).toBe('refused');
  });

  it('ревью LOW: битый файл сети — отказ с отчётом и кодом 1, а не исключение', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opscal-'));
    writeFileSync(join(dir, 'bad.json'), '{ это не json');
    const code = await opsMain(['calibrate', join(dir, 'bad.json'), '--out', join(dir, 'rep.json')], () => {});
    expect(code).toBe(1);
    // envelope — broken input is invalid / E_MODEL, the reason is in the finding text
    const rep = JSON.parse(readFileSync(join(dir, 'rep.json'), 'utf-8')) as { status: string; code: number; errors: Array<{ code: string; text: string }> };
    expect([rep.status, rep.code, rep.errors[0]!.code]).toEqual(['invalid', 1, 'E_MODEL']);
    expect(rep.errors[0]!.text).toMatch(/сеть не загружена/);
  });

  it('разбор флагов: --budget и --net-out только у calibrate, бюджет ≥ 2, --net-out не поверх входа', () => {
    const bad = (argv: string[]) => { const p = parseOpsArgs(argv); return p.ok ? '' : p.error; };
    expect(bad(['run', 'n.json', '--out', 'o.json', '--budget', '5'])).toMatch(/--budget — только для ops calibrate/);
    expect(bad(['run', 'n.json', '--out', 'o.json', '--net-out', 'f.json'])).toMatch(/неизвестный флаг --net-out/);
    expect(bad(['calibrate', 'n.json', '--out', 'o.json', '--budget', '1'])).toMatch(/нужно ≥ 2/);
    expect(bad(['calibrate', 'n.json', '--out', 'o.json', '--net-out', 'n.json'])).toMatch(/стёр бы/);
    const ok = parseOpsArgs(['calibrate', 'n.json', '--out', 'o.json', '--net-out', 'f.json', '--budget', '20']);
    expect(ok.ok && ok.args.cmd).toBe('calibrate');
    expect(ok.ok && ok.args.budget).toBe(20);
    expect(ok.ok && ok.args.netOut).toBe('f.json');
  });
});
