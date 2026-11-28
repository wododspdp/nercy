/**
 * A run deadlock is visible in the CLI. The core's `deadlock` flag lives only in RunResult: without surfacing it,
 * `ops run` on "two own stations without a buffer and with a return loop" would print throughput 0 and p50 = NaN
 * without the word "deadlock". So run / explain / report add an `E_DEADLOCK` warning to `warnings` (additive: the
 * envelope shape is unchanged) next to linter finding L030 with a lever. No deadlock — no warning.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { opsExplain, opsReport } from './ops-more.js';
import { opsRunScene, runEnvelope, deadlockIssue, opsScenesRun, scenesEnvelope, type OpsRunArgs } from './ops-run.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'pair.json', out: '-', full: false, seed: 1, replications: 2, warmup: 0, horizon: 2000 };
const pair = (cap: number | undefined): SandboxNet => ({
  source: { lambda: 1, cv: 1, route: 'A' },
  stations: ['A', 'B'].map((id, i) => ({
    id, serviceMean: 0.5, serviceCv: 1, servers: 1, ...(cap !== undefined ? { inputCap: cap } : {}),
    out: [{ to: i === 0 ? 'B' : 'A', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.4 }],
  })),
});
const codes = (w: Array<{ code: string }> | undefined) => (w ?? []).map((x) => x.code);

describe('E_DEADLOCK: тупик прогона в конверте', () => {
  it('ядро на этой модели встаёт в каждом повторе (основание замка)', () => {
    for (let r = 0; r < 2; r++) expect(simulate(toNetworkCfg(pair(0)), { seed: 1, replication: r, warmup: 0, horizon: 2000 }).deadlock).toBeDefined();
  });
  it('ops run: предупреждение E_DEADLOCK (сколько повторов, шаги, момент) и L030 рядом; статус ok', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(pair(0)), 'pair.json', RUN, { lintGate: true });
    expect(code).toBe(0);
    const w = (doc.warnings ?? []).find((x) => x.code === 'E_DEADLOCK')!;
    expect(w.level).toBe('warn');
    expect(w.path).toBe('/');
    expect(w.text).toMatch(/^тупик: поток встал навсегда в 2 из 2 повторов — шаги «A», «B», в первом с момента \d+\.\d\d/);
    expect(w.hint).toMatch(/L030/);
    expect(codes(doc.warnings)).toContain('L030_ZERO_BUFFER_CYCLE');
    const env = runEnvelope(code as 0, doc);
    expect(env.status).toBe('ok');
    expect(codes(env.warnings)).toContain('E_DEADLOCK');
  });
  it('explain и report: то же предупреждение', async () => {
    const ex = await opsExplain(exportSandbox(pair(0)), 'pair.json', RUN, { levers: false });
    expect(codes(ex.warnings)).toContain('E_DEADLOCK');
    const rep = await opsReport(exportSandbox(pair(0)), 'pair.json', RUN);
    expect(codes(rep.warnings)).toContain('E_DEADLOCK');
  });
  it('без предела буфера — ни тупика, ни предупреждения', async () => {
    const { doc } = await opsRunScene(exportSandbox(pair(undefined)), 'pair.json', RUN, { lintGate: true });
    expect(codes(doc.warnings)).not.toContain('E_DEADLOCK');
    expect(codes(doc.warnings)).not.toContain('L030_ZERO_BUFFER_CYCLE');
  });
  it('deadlockIssue: нет повторов / нет тупика — undefined; считает только вставшие', () => {
    expect(deadlockIssue(undefined)).toBeUndefined();
    expect(deadlockIssue([])).toBeUndefined();
    const ok = simulate(toNetworkCfg(pair(undefined)), { seed: 1, warmup: 0, horizon: 500 });
    const dead = simulate(toNetworkCfg(pair(0)), { seed: 1, warmup: 0, horizon: 2000 });
    expect(deadlockIssue([ok])).toBeUndefined();
    expect(deadlockIssue([ok, dead])!.text).toMatch(/в 1 из 2 повторов/);
  });
});

/**
 * `ops scenes` must not lose a deadlock: a scene row (SceneRow) carries only p50/p95/bottleneck. A row whose run
 * stalled gets `warnings` with the same `E_DEADLOCK` as `ops run`, and the envelope `warnings` repeat it with the
 * scene path. Without a deadlock rows and envelope are unchanged (the row has no `warnings` key).
 */
describe('E_DEADLOCK: тупик сцены в ops scenes', () => {
  const SET = JSON.stringify({ kind: 'ops-scenes', axes: [{ name: 'вариант', values: { 'как есть': [], 'медленнее': [{ scale: 'A.serviceMean', by: 1.5 }] } }] });
  it('сцены на модели с тупиком: у каждой строки E_DEADLOCK, в конверте — по сцене с путём', async () => {
    const { code, rows } = await opsScenesRun(SET, exportSandbox(pair(0)), RUN);
    expect(code).toBe(0);
    expect(rows.map((r) => codes(r.warnings))).toEqual([['E_DEADLOCK'], ['E_DEADLOCK']]);
    const single = await opsRunScene(exportSandbox(pair(0)), 'pair.json', RUN);
    expect(rows[0]!.warnings![0]).toEqual((single.doc.warnings ?? []).find((w) => w.code === 'E_DEADLOCK'));
    const env = scenesEnvelope({}, rows);
    expect(env.status).toBe('ok');
    expect(env.warnings.map((w) => [w.code, w.path])).toEqual([['E_DEADLOCK', '/scenes/0'], ['E_DEADLOCK', '/scenes/1']]);
    expect(env.warnings[1]!.text).toMatch(/^сцена «медленнее»: тупик: поток встал навсегда/);
  }, 60_000);
  it('без тупика — у строк нет ключа warnings, в конверте предупреждений нет', async () => {
    const { rows } = await opsScenesRun(SET, exportSandbox(pair(undefined)), RUN);
    for (const r of rows) expect('warnings' in r).toBe(false);
    expect(scenesEnvelope({}, rows).warnings).toEqual([]);
  }, 60_000);
  it('сцена с отказом — тупик соседней сцены не теряется и в конверте invalid', () => {
    const w = { code: 'E_DEADLOCK', level: 'warn' as const, path: '/', text: 'тупик: x' };
    const env = scenesEnvelope({}, [
      { name: 'a', coords: {}, status: 'ok', leadP50: 1, leadP95: 2, throughput: 0, bottleneck: null, bottleneckWait: null, warnings: [w] },
      { name: 'b', coords: {}, status: 'rejected', errors: ['нет'] },
    ]);
    expect(env.status).toBe('invalid');
    expect(env.warnings).toEqual([{ ...w, path: '/scenes/0', text: 'сцена «a»: тупик: x' }]);
  });
});
