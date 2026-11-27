import { describe, it, expect } from 'vitest';
import { simulate, type RunCfg } from '@ops/core';
import { runReplications, syncExecutor, type RepExecutor } from './rep-pool.js';
import { scaleNet } from './scale-net.js';
import { toNetworkCfg, validateSandbox, sandboxTelemetryPlan } from './sandbox.js';

const cfg = toNetworkCfg(scaleNet({ stations: 12, people: 0, lambda: 2 }));
const runs: RunCfg[] = Array.from({ length: 6 }, (_, r) => ({ seed: 7, replication: r, warmup: 20, horizon: 200 }));

/** "Workers" with different delays: replications finish OUT of order. */
function jittered(parallel: number, log: { live: number; max: number }): RepExecutor {
  return {
    parallel,
    async run(c, run) {
      log.live++;
      log.max = Math.max(log.max, log.live);
      await new Promise((r) => setTimeout(r, ((run.replication ?? 0) * 7) % 5));
      log.live--;
      return structuredClone(simulate(c, run)); // as through postMessage
    },
  };
}

describe('Ф5а: пул реплик', () => {
  it('параллельно — те же числа и тот же порядок, что по одной в главном потоке', async () => {
    const seq = await runReplications(cfg, runs, syncExecutor);
    const log = { live: 0, max: 0 };
    const par = await runReplications(cfg, runs, jittered(4, log));
    expect(par.map((r) => r.stations.map((s) => [s.id, s.rho, s.Wq]))).toEqual(seq.map((r) => r.stations.map((s) => [s.id, s.rho, s.Wq])));
    expect(par.map((r) => r.arrivals)).toEqual(seq.map((r) => r.arrivals));
    expect(log.max).toBe(4); // no more "workers" than exist are engaged
  });

  it('прогресс доходит до R/R; ошибка реплики — ошибка прогона', async () => {
    const seen: number[] = [];
    await runReplications(cfg, runs, jittered(3, { live: 0, max: 0 }), (d) => seen.push(d));
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
    const bad: RepExecutor = { parallel: 2, run: async (_c, r) => { if (r.replication === 3) throw new Error('упала'); return simulate(cfg, r); } };
    await expect(runReplications(cfg, runs, bad)).rejects.toThrow('упала');
  });

  it('стенд 200+: реалистичная сеть 202 узла / 100 людей / 3 класса проходит проверку (ряд урезан и назван)', () => {
    const net = scaleNet({ stations: 202, people: 100, lambda: 2 });
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
    const plan = sandboxTelemetryPlan(net);
    expect('error' in plan).toBe(false);
    expect(!('error' in plan) && plan.cut).toEqual(['ряд по людям пула (100 чел.)']);
  });
});

describe('Ф5а: прогон стора — через исполнитель; бюджет событий — на волну параллельных реплик', () => {
  it('▶ идёт через поставленный пул: все R реплик, те же числа; бюджет ×воркеров только при пуле', async () => {
    const { useSandboxStore, setRepExecutorFactory } = await import('../sandbox-store.js');
    const { SANDBOX_EVENT_BUDGET, estimateEventCount } = await import('./sandbox.js');
    const S = useSandboxStore.getState;
    try {
      // a network where R=5 gives between 1× and 4× the budget
      const net = scaleNet({ stations: 60, people: 0, lambda: 2 });
      const horizon = Math.ceil(1.5 * SANDBOX_EVENT_BUDGET / estimateEventCount(net, 1, 5));
      const ev = estimateEventCount(net, horizon, 5);
      expect(ev).toBeGreaterThan(SANDBOX_EVENT_BUDGET);
      expect(ev).toBeLessThan(4 * SANDBOX_EVENT_BUDGET);
      const heavy = (): boolean => S().issues.some((i) => i.severity === 'error' && i.text.includes('слишком тяжёлая'));
      setRepExecutorFactory(null);
      S().reset();
      useSandboxStore.setState({ replications: 5 });
      S().importJson(JSON.stringify({ net, positions: {} }));
      S().setRunWindow(S().warmup, horizon);
      expect(heavy()).toBe(true); // the main thread — the previous budget
      let calls = 0;
      const pool: RepExecutor = { parallel: 4, run: async (c, r) => { calls++; return simulate(c, r); } };
      setRepExecutorFactory(() => pool, 4);
      S().setRunWindow(S().warmup, horizon); // recompute the check
      expect(heavy()).toBe(false);
      S().setRunWindow(50, 400); // the run itself — short
      useSandboxStore.setState({ autoPrecision: false }); // the test is about exactly R replications through the pool (without adding replications for precision)
      await S().run();
      expect(calls).toBe(5);
      expect(S().result).not.toBeNull();
    } finally {
      setRepExecutorFactory(null);
      S().reset();
    }
  }, 120_000);
});

describe('ревью 5а: пул воркеров переживает сбой; отмена и стоп после ошибки', () => {
  /** A fake Worker: echoes back; `crash` — an error event instead of a reply. */
  class FakeWorker extends EventTarget {
    static made = 0;
    terminated = false;
    constructor(private readonly crash: boolean) { super(); FakeWorker.made++; }
    postMessage(m: { id: number; x: number }): void {
      setTimeout(() => {
        if (this.crash) {
          const ev = new Event('error') as Event & { message: string };
          ev.message = 'модуль не загрузился';
          this.dispatchEvent(ev);
        } else {
          const ev = new Event('message') as Event & { data: unknown };
          ev.data = { id: m.id, ok: true, result: m.x * 2 };
          this.dispatchEvent(ev);
        }
      }, 1);
    }
    terminate(): void { this.terminated = true; }
  }

  it('MED-1: упавший воркер заменяется новым — следующий вызов не висит', async () => {
    const { WorkerPool } = await import('./rep-pool.js');
    let first = true;
    const pool = new WorkerPool(() => { const w = new FakeWorker(first); first = false; return w as unknown as Worker; }, 1);
    await expect(pool.call<number>({ x: 1 })).rejects.toThrow('воркер упал');
    const r = await Promise.race([pool.call<number>({ x: 21 }), new Promise((res) => setTimeout(() => res('ВИСИТ'), 500))]);
    expect(r).toBe(42);
  });

  it('отмена до ухода в воркер; после первой ошибки реплики не берутся', async () => {
    const { WorkerPool } = await import('./rep-pool.js');
    const pool = new WorkerPool(() => new FakeWorker(false) as unknown as Worker, 1);
    const ctl = new AbortController();
    const busy = pool.call<number>({ x: 1 });
    const queued = pool.call<number>({ x: 2 }, ctl.signal);
    ctl.abort();
    await expect(busy).resolves.toBe(2);
    await expect(queued).rejects.toThrow('отменено');
    let started = 0;
    // two lanes: replication 1 fails at once, the lane with the slow replication 0 takes no new ones after that
    const exec: RepExecutor = {
      parallel: 2,
      run: async (c, r) => {
        started++;
        if (r.replication === 1) throw new Error('упала');
        await new Promise((res) => setTimeout(res, 30));
        return simulate(c, r);
      },
    };
    await expect(runReplications(cfg, runs, exec)).rejects.toThrow('упала');
    await new Promise((res) => setTimeout(res, 100)); // give the live lane a chance to take the next ones
    expect(started).toBe(2); // 0 and 1; 2..5 never started
  });
});
