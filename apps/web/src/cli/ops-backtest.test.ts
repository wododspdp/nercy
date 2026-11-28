/**
 * `ops backtest`: a journal of the past (CSV) against the same model run along the same path as `ops run`.
 * The journal comes from the model itself (known truth); times are numbers in hours (`--unit hour`).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsBacktestRun, opsMain, parseOpsArgs } from './ops-run.js';
import { modelLogCsv } from '../logic/backtest.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const net = (bMean = 1.2): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.7, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: bMean, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
const CSV = modelLogCsv(simulate(toNetworkCfg(net()), { seed: 55, warmup: 0, horizon: 8000, telemetry: { bucket: 100, eventLog: true } }));
const A = { net: 'n.json', out: '-', full: false, replications: 4, seed: 3, warmup: 100, unit: 'hour' as const };

describe('П1: ops backtest', () => {
  it('верная схема — «похоже»; искажённая (шаг B 1.8 вместо 1.2) — нет, расхождение на B', async () => {
    const ok = await opsBacktestRun(exportSandbox(net()), CSV, A);
    expect(ok.code).toBe(0);
    expect(ok.report!.verdict).toBe('похоже');
    const bad = await opsBacktestRun(exportSandbox(net(1.8)), CSV, A);
    expect(bad.report!.rows.find((r) => r.metric === 'B.service')!.match).toBe(false);
    expect(bad.report!.verdict).not.toBe('похоже');
  });

  it('файлы: отчёт на диске и строки «✓/✗»; без --log — отказ разбора; журнал в секундах вместо часов — отказ с подсказкой', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsbt-'));
    writeFileSync(join(dir, 'n.json'), exportSandbox(net()));
    writeFileSync(join(dir, 'log.csv'), CSV);
    const lines: string[] = [];
    expect(await opsMain(['backtest', join(dir, 'n.json'), '--log', join(dir, 'log.csv'), '--out', join(dir, 'r.json'), '--unit', 'hour', '--R', '3'], (s) => lines.push(s))).toBe(0);
    const env = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8'));
    expect(env.result.verdict).toBe('похоже');
    expect(lines.join('\n')).toMatch(/ПОХОЖЕ: совпало \d+ из \d+/);
    // the check summary is the FIRST log line, the generic "— ok" line follows; the same text is in result.summary (first field)
    expect(lines[0]).toMatch(/^ops: модель против прошлого — ПОХОЖЕ: совпало \d+ из \d+ \(допуск/);
    expect(lines[1]).toBe('ops: ops backtest — ok');
    expect(lines.filter((l) => l.includes('модель против прошлого'))).toHaveLength(1);
    expect(`ops: ${env.result.summary}`).toBe(lines[0]);
    expect(Object.keys(env.result)[0]).toBe('summary');
    // refusal — no summary: the log has no check line, the envelope has no result
    const badLines: string[] = [];
    writeFileSync(join(dir, 'empty.csv'), CSV.split('\n')[0] + '\n');
    expect(await opsMain(['backtest', join(dir, 'n.json'), '--log', join(dir, 'empty.csv'), '--out', join(dir, 'r2.json'), '--unit', 'hour', '--R', '3'], (s) => badLines.push(s))).not.toBe(0);
    expect(badLines.join('\n')).not.toMatch(/модель против прошлого/);
    expect(badLines[0]).toMatch(/^ops: ops backtest — invalid/);
    expect(JSON.parse(readFileSync(join(dir, 'r2.json'), 'utf-8')).result).toBeUndefined();
    const p = parseOpsArgs(['backtest', 'n.json', '--out', 'o.json']);
    expect(p.ok ? '' : p.error).toMatch(/нужен журнал прошлого периода --log/);
    const sec = await opsBacktestRun(exportSandbox(net()), CSV, { ...A, unit: undefined } as never);
    expect(sec.code).toBe(1);
    expect(sec.error).toMatch(/проверьте --unit/);
  });
});
