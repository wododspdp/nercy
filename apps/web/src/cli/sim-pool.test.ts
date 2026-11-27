/**
 * CLI replication thread pool — numbers BIT-FOR-BIT as sequential. Lock: identical `ops compare` JSON with 1 and N
 * threads (base, top-up, verdict flip with combinations), pool `replicate` = engine `replicate`, a crashed thread —
 * its job is finished in the main thread with the same numbers, an engine error — the same as sequential.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { replicate } from '@ops/core';
import { SimPool, useSimPool, resolveWorkers, MAX_AUTO_WORKERS, FREE_RESERVE_MB, WORKER_RSS_MB } from './sim-pool.js';
import { runReplications } from '../logic/rep-pool.js';
import { takeWorkers } from './ops-workers.js';
import { opsCompare } from './ops-more.js';
import type { OpsRunArgs } from './ops-run.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { replicateReps, cliRepExecutor } from '../logic/replicate-hook.js';
import { syncExecutor } from '../logic/rep-pool.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';

/** two stages with branching and ranges (shaped like client models: steps, probabilities, pool, assumption ranges) */
const two = (servers: number): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'A' },
  stations: [
    { id: 'A', serviceMean: 1.2, serviceCv: 0.8, servers: 1, out: [{ to: 'B', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.4 }] },
    { id: 'B', serviceMean: 2.5, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  params: {
    'source.lambda': { tag: 'assumed', lo: 0.45, hi: 0.55 },
    'A.serviceMean': { tag: 'assumed', lo: 1, hi: 1.5 },
    'B.serviceMean': { tag: 'assumed', lo: 2, hi: 3 },
  },
});
const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'a.json', out: '-', full: false, seed: 11, replications: 9, warmup: 200, horizon: 3000 };

afterEach(async () => { await useSimPool(1); });

describe('🔴 Б-845: пул повторов — числа как подряд', () => {
  it.each(['bundle', 'tsx'] as const)('replicate пула (%s) = replicate движка главного потока (JSON бит-в-бит), порядок по номеру повтора', (engine) => {
    const t = BUSINESS_TEMPLATES.find((x) => x.id === 'biz-workshop')!;
    const pool = new SimPool(3, { engine });
    // guard: the bundled engine is really bundled (otherwise "bundle" would silently test tsx)
    expect(pool.engine).toBe(engine);
    try {
      for (const net of [toNetworkCfg(two(2)), toNetworkCfg(t.make())]) {
        const cfg = { seed: 7, R: 7, warmup: 100, horizon: 2500 };
        const seq = replicate(net, cfg);
        const par = pool.replicate(net, cfg);
        expect(par.length).toBe(7);
        expect(JSON.stringify(par)).toBe(JSON.stringify(seq));
      }
      expect(pool.fallbacks).toBe(0);
    } finally { void pool.close(); }
  });

  it('ops compare: JSON при 1 и 3 потоках одинаковый (база, добор, переворот, сочетания)', async () => {
    const files = [{ text: exportSandbox(two(1)), file: 'a.json' }, { text: exportSandbox(two(2)), file: 'b.json' }];
    await useSimPool(1);
    expect(cliRepExecutor()).toBe(syncExecutor);
    const one = await opsCompare(files, { ...RUN, metric: 'leadMean' });
    expect(one.status, JSON.stringify(one.errors)).toBe('ok');
    const pool = await useSimPool(3);
    expect(pool!.size).toBe(3);
    expect(cliRepExecutor().parallel).toBe(3);
    const three = await opsCompare(files, { ...RUN, metric: 'leadMean' });
    // lock guard: the comparison computed something (the flip checked numbers), otherwise the equality is vacuous
    expect(three.result!.robustness.checked.length).toBeGreaterThan(0);
    expect(JSON.stringify(three)).toBe(JSON.stringify(one));
    expect(pool!.fallbacks).toBe(0);
    // the pool really computed (otherwise JSON equality is vacuous: everything sequential in the main thread)
    expect(pool!.dispatched).toBeGreaterThan(10);
  });

  it('без флага пула нет: синхронный вход — replicate движка, исполнитель — syncExecutor', async () => {
    await useSimPool(1);
    const net = toNetworkCfg(two(1));
    const cfg = { seed: 3, R: 3, warmup: 0, horizon: 500 };
    expect(JSON.stringify(replicateReps(net, cfg))).toBe(JSON.stringify(replicate(net, cfg)));
    expect(cliRepExecutor()).toBe(syncExecutor);
  });

  it('поток умер — задания досчитаны в главном потоке, числа те же; живой поток работает дальше', async () => {
    const net = toNetworkCfg(two(2));
    const cfg = { seed: 5, R: 4, warmup: 0, horizon: 1500 };
    const pool = new SimPool(2);
    // thread death from outside (like a thread running out of memory: ERR_WORKER_OUT_OF_MEMORY) — a 1 MB heap limit
    // would crash the whole process while the thread is still loading ("GC during deserialization"), hence terminate
    expect(pool.engine).toBe('bundle'); // threads start lazily — start them
    await (pool as unknown as { slots: Array<{ w: { terminate(): Promise<number> } }> }).slots[0]!.w.terminate();
    try {
      expect(JSON.stringify(pool.replicate(net, cfg))).toBe(JSON.stringify(replicate(net, cfg)));
      expect(pool.fallbacks).toBeGreaterThan(0);
    } finally { void pool.close(); }
  });

  it('🔴 ревью u3p12 (HIGH-1): поток умер ВО ВРЕМЯ синхронного ожидания — не виснет, задания досчитаны, числа те же', () => {
    const net = toNetworkCfg(two(2));
    const cfg = { seed: 4, R: 6, warmup: 0, horizon: 1500 };
    // each thread dies on its second job: the death arrives while the main thread sleeps in Atomics.wait
    const pool = new SimPool(2, { testExitOnJob: 2, stallMs: 300 });
    try {
      expect(JSON.stringify(pool.replicate(net, cfg))).toBe(JSON.stringify(replicate(net, cfg)));
      expect(pool.fallbacks).toBeGreaterThanOrEqual(2);
      // both threads are dropped — the next call runs sequentially here, without waiting
      expect(JSON.stringify(pool.replicate(net, cfg))).toBe(JSON.stringify(replicate(net, cfg)));
    } finally { void pool.close(); }
  }, 30_000);

  it('🔴 ревью u3p12 (HIGH-2): асинхронный вход — все потоки умерли, ждущие задания не висят, числа те же', async () => {
    const net = toNetworkCfg(two(2));
    const runs = [0, 1, 2, 3, 4, 5, 6].map((r) => ({ seed: 8, replication: r, warmup: 0, horizon: 1200 }));
    const pool = new SimPool(2, { testExitOnJob: 1, stallMs: 300 });
    try {
      // more lanes than live threads (like runReplications with parallel = size after deaths)
      const par = await runReplications(net, runs, { parallel: 5, run: (c, r) => pool.runOne(c, r) });
      const seq = await runReplications(net, runs, syncExecutor);
      expect(JSON.stringify(par)).toBe(JSON.stringify(seq));
      expect(pool.fallbacks).toBeGreaterThanOrEqual(2);
    } finally { void pool.close(); }
  }, 30_000);

  it('асинхронный вход (добор, база): параллельно, результаты по номеру — как syncExecutor', async () => {
    const pool = new SimPool(2);
    try {
      const net = toNetworkCfg(two(2));
      const runs = [0, 1, 2, 3, 4].map((r) => ({ seed: 9, replication: r, warmup: 0, horizon: 1200 }));
      const par = await Promise.all(runs.map((r) => pool.runOne(net, r)));
      const seq = await Promise.all(runs.map((r) => syncExecutor.run(net, r)));
      expect(JSON.stringify(par)).toBe(JSON.stringify(seq));
    } finally { void pool.close(); }
  });

  it('ошибка движка в потоке — та же, что подряд (первая по номеру повтора)', () => {
    const bad = { ...toNetworkCfg(two(1)) } as Record<string, unknown>;
    bad['nodes'] = 'сломано';
    let seqErr = '';
    try { replicate(bad as never, { seed: 1, R: 3, warmup: 0, horizon: 100 }); } catch (e) { seqErr = (e as Error).message; }
    expect(seqErr).not.toBe('');
    const pool = new SimPool(2);
    try {
      expect(() => pool.replicate(bad as never, { seed: 1, R: 3, warmup: 0, horizon: 100 })).toThrow(seqErr);
    } finally { void pool.close(); }
  });
});

describe('Б-845: --workers и автовыбор по памяти', () => {
  it('флаг снимается с argv до разбора; приоритет флаг → OPS_WORKERS → по умолчанию; мусор — отказ', () => {
    const id = (s: number | 'auto'): number => (s === 'auto' ? 99 : s);
    expect(takeWorkers(['compare', 'a', 'b', '--workers', '4'], undefined, 1, id)).toEqual({ argv: ['compare', 'a', 'b'], n: 4, spec: 4 });
    expect(takeWorkers(['compare', '--workers=auto', 'a'], '2', 1, id)).toEqual({ argv: ['compare', 'a'], n: 99, spec: 'auto' });
    expect(takeWorkers(['run', 'a'], '3', 1, id)).toMatchObject({ n: 3 });
    expect(takeWorkers(['run', 'a'], undefined, 1, id)).toMatchObject({ argv: ['run', 'a'], n: 1 });
    expect(takeWorkers(['run', 'a'], undefined, 'auto', id)).toMatchObject({ n: 99 });
    for (const bad of ['0', '-1', '1.5', 'x', '65']) expect(takeWorkers(['run', `--workers=${bad}`], undefined, 1, id), bad).toMatch(/--workers/);
    expect(takeWorkers(['run', '--workers'], undefined, 1, id)).toMatch(/нет значения/);
    expect(takeWorkers(['run'], 'abc', 1, id)).toMatch(/OPS_WORKERS/);
  });

  it('auto: не больше ядер − 1 и MAX_AUTO_WORKERS, по свободной памяти за вычетом запаса; мало памяти — 1 (подряд)', () => {
    expect(resolveWorkers('auto', { cpus: 16, freeMb: 64_000 })).toBe(MAX_AUTO_WORKERS);
    expect(resolveWorkers('auto', { cpus: 3, freeMb: 64_000 })).toBe(2);
    expect(resolveWorkers('auto', { cpus: 16, freeMb: FREE_RESERVE_MB + 2 * WORKER_RSS_MB + 1 })).toBe(2);
    expect(resolveWorkers('auto', { cpus: 16, freeMb: FREE_RESERVE_MB + WORKER_RSS_MB - 1 })).toBe(1);
    expect(resolveWorkers('auto', { cpus: 16, freeMb: 100 })).toBe(1);
    expect(resolveWorkers('auto', { cpus: 1, freeMb: 64_000 })).toBe(1);
    expect(resolveWorkers(6, { cpus: 2, freeMb: 0 })).toBe(6);
  });
});
