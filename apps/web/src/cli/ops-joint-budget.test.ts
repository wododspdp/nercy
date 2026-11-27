/**
 * U2-П8 (Б-841): `--joint-budget n|all` у `ops compare` и `ops report --vs` — бюджет событий сочетаний допущений
 * (`JOINT_EVENT_BUDGET` по умолчанию). 0 — сочетаний нет, и это «не проверено» в выводе; all — без бюджета.
 */
import { describe, it, expect } from 'vitest';
import { parseOpsArgs } from './ops-run.js';
import { opsCompare } from './ops-more.js';
import type { OpsRunArgs } from './ops-run.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const p = (argv: string[]) => { const r = parseOpsArgs(argv); return r.ok ? r.args : r.error; };
const mm = (servers: number, tau: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params: { 'source.lambda': { tag: 'assumed', lo: 0.28, hi: 0.32 }, 'source.cv': { tag: 'assumed', lo: 0.9, hi: 1.1 } },
});
const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'a.json', out: '-', full: false, seed: 5, replications: 8, warmup: 300, horizon: 4000 };
const files = [{ text: exportSandbox(mm(1, 1)), file: 'a.json' }, { text: exportSandbox(mm(2, 1.7)), file: 'b.json' }];

describe('🔴 Б-841: --joint-budget', () => {
  it('разбор: число событий, all = без бюджета; только compare и report --vs; мусор — отказ', () => {
    expect(p(['compare', 'a.json', 'b.json', '--joint-budget', '5000000'])).toMatchObject({ cmd: 'compare', jointBudget: 5_000_000 });
    expect(p(['compare', 'a.json', 'b.json', '--joint-budget=all'])).toMatchObject({ jointBudget: Infinity });
    expect(p(['report', 'a.json', '--vs', 'b.json', '--joint-budget', '0'])).toMatchObject({ cmd: 'report', vs: 'b.json', jointBudget: 0 });
    expect((p(['compare', 'a.json', 'b.json']) as { jointBudget?: number }).jointBudget).toBeUndefined();
    expect(p(['report', 'a.json', '--joint-budget', '10'])).toMatch(/только вместе с --vs/);
    expect(p(['explain', 'a.json', '--joint-budget', '10'])).toMatch(/только для ops compare и ops report --vs/);
    for (const bad of ['-1', '1.5', 'abc', '']) expect(p(['compare', 'a.json', 'b.json', `--joint-budget=${bad}`]), bad).toMatch(/--joint-budget/);
    expect(p(['compare', 'a.json', 'b.json', '--joint-budget'])).toMatch(/нет значения/);
  });

  it('ops compare --joint-budget 0: сочетаний нет — «не проверено» в выводе; без флага на малой модели — всё посчитано', async () => {
    const def = await opsCompare(files, { ...RUN, metric: 'leadMean' });
    expect(def.status, JSON.stringify(def.errors)).toBe('ok');
    expect(def.result!.robustness.jointBudget).toBeUndefined();
    const all = await opsCompare(files, { ...RUN, metric: 'leadMean', jointBudget: Infinity });
    expect(JSON.stringify(all.result!.robustness)).toBe(JSON.stringify(def.result!.robustness));
    const zero = await opsCompare(files, { ...RUN, metric: 'leadMean', jointBudget: 0 });
    const r = zero.result!.robustness;
    expect(r.jointBudget).toMatchObject({ events: 0, spent: 0, samples: 0, planned: 16 });
    expect(r.text).toContain('не проверено 16 из 16 наборов входа — бюджет событий сочетаний');
    expect(r.jointHolds).toBe(false);
    // по одному — те же проверки
    expect(JSON.stringify(r.flips)).toBe(JSON.stringify(def.result!.robustness.flips));
  }, 180_000);
});
