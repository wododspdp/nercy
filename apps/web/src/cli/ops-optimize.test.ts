/**
 * `ops optimize` — every candidate goes through the same run as `ops run` and the ▶ button (store, seed).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain, opsOptimizeRun, parseOpsArgs } from './ops-run.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const net: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers: [
    { id: 'второй', cost: 100, ops: [{ set: 'S.servers', value: 2 }] },
    { id: 'быстрее', cost: 30, ops: [{ scale: 'S.serviceMean', by: 0.8 }] },
  ],
  optimize: { objective: 'S.wq', budget: 50 },
};
const A = { net: 'n.json', out: '-', full: false, replications: 4, seed: 9, warmup: 200, horizon: 10200 } as const;

describe('ops optimize', () => {
  it('через прогон хранилища: 4 варианта, лучший в бюджете — «быстрее», граница Парето отмечена', async () => {
    const r = await opsOptimizeRun(exportSandbox(net), 'n.json', A);
    expect(r.code).toBe(0);
    expect(r.report!.rows).toHaveLength(4);
    expect(r.report!.best!.levers).toEqual(['быстрее']);
    expect(r.report!.rows.some((x) => x.pareto)).toBe(true);
  });

  it('файлы: таблица на диске; без рычагов — отказ с причиной и кодом 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsopt-'));
    writeFileSync(join(dir, 'n.json'), exportSandbox(net));
    const lines: string[] = [];
    expect(await opsMain(['optimize', join(dir, 'n.json'), '--out', join(dir, 't.json'), '--R', '3', '--horizon', '5200', '--warmup', '200'], (s) => lines.push(s))).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 't.json'), 'utf-8')).status).toBe('ok');
    expect(JSON.parse(readFileSync(join(dir, 't.json'), 'utf-8')).result.best.levers).toEqual(['быстрее']);
    expect(lines.join('\n')).toMatch(/★ быстрее — цена 30/);
    writeFileSync(join(dir, 'n2.json'), exportSandbox({ ...net, levers: undefined } as SandboxNet));
    expect(await opsMain(['optimize', join(dir, 'n2.json'), '--out', join(dir, 't2.json')], () => {})).toBe(1);
    expect(JSON.parse(readFileSync(join(dir, 't2.json'), 'utf-8')).errors[0].text).toMatch(/рычагов нет/);
    const p = parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--sweep']);
    expect(p.ok).toBe(false);
  });
});
