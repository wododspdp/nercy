/**
 * П2 — `ops discover`: журнал (CSV) → черновик схемы на диске + отчёт с доказательствами.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '@ops/core';
import { opsDiscoverApply, opsMain } from './ops-run.js';
import { modelLogCsv } from '../logic/backtest.js';
import { importSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const TRUTH: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.7 }, { to: 'C', prob: 0.3 }] },
    { id: 'B', serviceMean: 0.9, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'C', serviceMean: 1.5, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const CSV = modelLogCsv(simulate(toNetworkCfg(TRUTH), { seed: 8, warmup: 0, horizon: 4 * 168, telemetry: { bucket: 100, eventLog: true } }));

describe('П2: ops discover', () => {
  it('черновик: шаги, связи с числом переходов, вход; файл на диске проходит импорт', async () => {
    const r = opsDiscoverApply(CSV, { net: 'l.csv', out: '-', full: false, unit: 'hour' });
    expect(r.code).toBe(0);
    // заложено 70%; выборка ~700 заявок → разброс ±3–4 п.п.
    expect(r.report.join('\n')).toMatch(/связь A → B: (6[5-9]|7[0-5])% \(\d+ переходов\)/);
    const dir = mkdtempSync(join(tmpdir(), 'opsdisc-'));
    writeFileSync(join(dir, 'l.csv'), CSV);
    expect(await opsMain(['discover', join(dir, 'l.csv'), '--out', join(dir, 'd.json'), '--unit', 'hour'], () => {})).toBe(0);
    const net = importSandbox(readFileSync(join(dir, 'd.json'), 'utf-8')).net;
    expect(net.stations.map((s) => s.id).sort()).toEqual(['A', 'B', 'C']);
  });

  it('журнал без этапа — отказ с причиной, черновик не пишется', () => {
    const r = opsDiscoverApply('заявка,поступление,взято в работу,завершено\n1,0,0,1\n2,1,1,2\n', { net: 'l.csv', out: '-', full: false, unit: 'hour' });
    expect(r.code).toBe(1);
    expect(r.netText).toBeUndefined();
    expect(r.report.join(' ')).toMatch(/нет колонки этапа/);
  });
});
