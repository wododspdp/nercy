/**
 * Node thread pool for run replications — speeds up `ops compare` without changing the numbers.
 *
 * Profile (private reference case): 97 % of compare time is `simulate`, replications are independent (replication r has its
 * own RNG stream by number). The pool spreads replications over `worker_threads` and collects answers BY NUMBER: the
 * result equals sequential `replicate` bit for bit (lock — `sim-pool.test.ts`: identical comparison JSON with 1 and N threads).
 *
 * The verdict flip / input spread call the engine SYNCHRONOUSLY (threshold bisection — step by step), so the pool has
 * a synchronous entry: the main thread hands out jobs and sleeps in `Atomics.wait`, answers are taken with
 * `receiveMessageOnPort` (it needs no event handlers). The asynchronous entry (`RepExecutor`) is for the base run and
 * the comparison top-up.
 *
 * Memory (budget: 16 GB for the machine and its neighbours): each thread has a heap limit (`resourceLimits`), the
 * default thread count comes from FREE memory (`resolveWorkers`). A thread crashed (out of memory, load error) — its
 * job is finished in the main thread with the same `simulate` (same numbers), the thread does not return to the pool.
 */
import { Worker, MessageChannel, receiveMessageOnPort, type MessagePort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { cpus, freemem, tmpdir } from 'node:os';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { simulate, type NetworkCfg, type ReplicateCfg, type RunCfg, type RunResult } from '@ops/core';
import type { RepExecutor } from '../logic/rep-pool.js';
import { setParallelReplication } from '../logic/replicate-hook.js';

/** V8 heap limit of one thread, MB (measured on the private reference case; a thread short of memory crashes itself, not the process). */
export const WORKER_HEAP_MB = 384;
/** Estimated peak RSS of one thread for choosing their number, MB (heap + code + buffers). */
export const WORKER_RSS_MB = 450;
/** How much memory to leave to the machine and its neighbours in auto mode, MB. */
export const FREE_RESERVE_MB = 2048;
/** Auto mode never takes more threads than this (16 GB machine, neighbouring processes). */
export const MAX_AUTO_WORKERS = 4;
/** `Atomics.waitAsync` (Node ≥ 16; the es2022 lib has no type for it). */
const waitAsync = (Atomics as unknown as {
  waitAsync(a: Int32Array, i: number, v: number, t: number): { async: false; value: string } | { async: true; value: Promise<string> };
}).waitAsync;
/** How long to wait for an answer before checking whether the thread is alive, ms. */
const LIVENESS_MS = 1000;

/**
 * Thread count: explicit (`--workers n`, `OPS_WORKERS`) — as is (≥ 1); `auto` — min(cores − 1, `MAX_AUTO_WORKERS`,
 * ⌊(free − reserve) / `WORKER_RSS_MB`⌋), at least 1. 1 = no pool (sequential in the main thread).
 */
export function resolveWorkers(spec: number | 'auto', env: { cpus: number; freeMb: number } = { cpus: cpus().length, freeMb: freemem() / 2 ** 20 }): number {
  if (spec !== 'auto') return Math.max(1, Math.trunc(spec));
  const byMem = Math.floor((env.freeMb - FREE_RESERVE_MB) / WORKER_RSS_MB);
  return Math.max(1, Math.min(env.cpus - 1, MAX_AUTO_WORKERS, byMem));
}

interface Slot {
  w: Worker;
  port: MessagePort;
  /** key of the network already loaded in the thread */
  key: number;
  busy: { id: number; i: number; net: NetworkCfg; run: RunCfg; at: number } | null;
  dead: boolean;
}

type Reply = { id: number; ok: true; result: RunResult } | { id: number; ok: false; error: string };

function tsxExecArgv(): string[] {
  // under tsx a thread inherits the loader; under vitest / bare node the tsx loader is attached explicitly.
  // Only tsx loader flags are passed — a thread does not accept other process flags (`--max-old-space-size`)
  const own: string[] = [];
  const ea = process.execArgv;
  for (let i = 0; i < ea.length; i++) if ((ea[i] === '--require' || ea[i] === '--import') && (ea[i + 1] ?? '').includes('tsx')) own.push(ea[i]!, ea[++i]!);
  if (own.length > 0) return own;
  const req = createRequire(import.meta.url);
  const loader = join(dirname(req.resolve('tsx/package.json')), 'dist', 'loader.mjs');
  return ['--import', pathToFileURL(loader).href];
}

/**
 * Measured on the private reference case: under tsx the engine is ~1.4× slower than the same code without tsx wrappers
 * (`keepNames`: every creation of a nested function in hot code is a `__name` call; 20 replications 2.56 s versus 1.84 s).
 * So a pool thread loads THE SAME source (`sim-pool.worker.ts` + `@ops/core`) bundled by esbuild without those
 * wrappers — same JS semantics, same numbers (lock — `sim-pool.test.ts`: pool versus the main-thread engine).
 * Bundling happens once per process, the file goes to a temp directory named by content hash. No esbuild / bundling
 * failed — the thread loads the source through the tsx loader (slower, same numbers).
 */
let bundled: URL | null | undefined;
function bundledWorker(): URL | null {
  if (bundled !== undefined) return bundled;
  try {
    const req = createRequire(createRequire(import.meta.url).resolve('tsx/package.json'));
    const esbuild = req('esbuild') as { buildSync(o: Record<string, unknown>): { outputFiles: Array<{ text: string }> } };
    const entry = fileURLToPath(new URL('./sim-pool.worker.ts', import.meta.url));
    const text = esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' }).outputFiles[0]!.text;
    const file = join(tmpdir(), `ops-sim-pool-${createHash('sha256').update(text).digest('hex').slice(0, 16)}.mjs`);
    // a ready file is used only if it is exactly our text (the name is predictable — a planted file is not executed)
    const ours = (): boolean => { try { return readFileSync(file, 'utf-8') === text; } catch { return false; } };
    if (!ours()) {
      // atomic: temp file (created anew, `wx`) → rename; a neighbouring process may have bundled the same file
      const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, text, { flag: 'wx' });
      try { renameSync(tmp, file); } catch { rmSync(tmp, { force: true }); }
      if (!ours()) throw new Error('пул повторов: собранный движок не записался');
    }
    bundled = pathToFileURL(file);
  } catch {
    bundled = null;
  }
  return bundled;
}

export interface SimPoolOpts {
  heapMb?: number;
  engine?: 'bundle' | 'tsx';
  /**
   * How long to wait for a job answer, ms, before treating the thread as dead (at least 10× the longest job computed so
   * far). In a synchronous wait the event loop is stopped and a thread death (out of memory) is not visible through
   * `threadId` — without this threshold the wait would be endless. The job of a "dead" thread is finished right here
   * (same numbers), the thread is dropped.
   */
  stallMs?: number;
  /** when the threads are actually started (first job) — for the CLI log */
  onStart?: (size: number, engine: 'bundle' | 'tsx') => void;
  /** TESTS ONLY: the thread exits by itself on receiving the k-th job (death during a wait) */
  testExitOnJob?: number;
}

/** Default "thread not responding" threshold, ms. */
export const STALL_MS = 30_000;

export class SimPool {
  readonly size: number;
  private readonly opts: SimPoolOpts;
  private started = false;
  private eng: 'bundle' | 'tsx' = 'tsx';
  private slots: Slot[] = [];
  private sig = new Int32Array(new SharedArrayBuffer(4));
  private seq = 0;
  private keySeq = 0;
  private keys = new WeakMap<NetworkCfg, number>();
  private waiters: Array<() => void> = [];
  /** the longest job, ms (the "not responding" threshold derives from it) */
  private maxJobMs = 0;
  /** how many jobs were finished in the main thread because of crashed threads (for the log) */
  fallbacks = 0;
  /** how many jobs went to threads (test guard: the pool really computed) */
  dispatched = 0;

  /** Threads start on the first job (`--help`, `validate` do not start the pool). */
  constructor(size: number, opts: SimPoolOpts = {}) {
    this.size = Math.max(1, Math.trunc(size));
    this.opts = opts;
  }

  /** what the thread loads: the bundled engine (faster) or the source through tsx; starts the threads */
  get engine(): 'bundle' | 'tsx' {
    this.start();
    return this.eng;
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    const bundle = this.opts.engine === 'tsx' ? null : bundledWorker();
    this.eng = bundle !== null ? 'bundle' : 'tsx';
    const execArgv = bundle !== null ? [] : tsxExecArgv();
    const entry = bundle ?? new URL('./sim-pool.worker.ts', import.meta.url);
    for (let k = 0; k < this.size; k++) {
      const ch = new MessageChannel();
      let w: Worker;
      try {
        w = new Worker(entry, {
          workerData: { port: ch.port2, sig: this.sig, ...(this.opts.testExitOnJob !== undefined ? { exitOnJob: this.opts.testExitOnJob } : {}) },
          transferList: [ch.port2],
          execArgv,
          resourceLimits: { maxOldGenerationSizeMb: this.opts.heapMb ?? WORKER_HEAP_MB },
        });
      } catch {
        // a thread cannot be created (flags, memory) — go without it; none at all — everything is computed here (same numbers)
        ch.port1.close();
        continue;
      }
      w.unref();
      ch.port1.unref();
      // thread death is caught by `threadId` (while the event loop runs) and by the "not responding" threshold; the
      // handler exists so that the error does not become unhandled
      w.on('error', () => { /* see poll() */ });
      this.slots.push({ w, port: ch.port1, key: -1, busy: null, dead: false });
    }
    this.opts.onStart?.(this.slots.length, this.eng);
  }

  private keyOf(net: NetworkCfg): number {
    let k = this.keys.get(net);
    if (k === undefined) { k = ++this.keySeq; this.keys.set(net, k); }
    return k;
  }

  private post(s: Slot, i: number, net: NetworkCfg, key: number, run: RunCfg): void {
    const id = ++this.seq;
    s.busy = { id, i, net, run, at: Date.now() };
    const msg: { id: number; key: number; run: RunCfg; net?: NetworkCfg } = { id, key, run };
    if (s.key !== key) { msg.net = net; s.key = key; }
    this.dispatched++;
    try {
      s.port.postMessage(msg);
    } catch {
      s.dead = true;
    }
  }

  private stallMs(): number {
    return Math.max(this.opts.stallMs ?? STALL_MS, 10 * this.maxJobMs);
  }

  /** Thread dropped: it does not return to the pool and is terminated. */
  private drop(s: Slot): void {
    s.dead = true;
    void s.w.terminate().catch(() => undefined);
  }

  /** The thread's answer if it arrived; thread dead / not responding — the job is finished right here (same numbers). */
  private poll(s: Slot): { i: number; result?: RunResult; error?: string } | null {
    const b = s.busy;
    if (b === null) return null;
    const m = s.dead ? undefined : receiveMessageOnPort(s.port);
    if (m !== undefined) {
      const r = m.message as Reply;
      if (r.id !== b.id) return null;
      s.busy = null;
      this.maxJobMs = Math.max(this.maxJobMs, Date.now() - b.at);
      return r.ok ? { i: b.i, result: r.result } : { i: b.i, error: r.error };
    }
    if (!s.dead && s.w.threadId !== -1 && Date.now() - b.at <= this.stallMs()) return null;
    this.drop(s);
    s.busy = null;
    this.fallbacks++;
    try { return { i: b.i, result: simulate(b.net, b.run) }; } catch (e) { return { i: b.i, error: e instanceof Error ? e.message : String(e) }; }
  }

  private live(): Slot[] {
    return this.slots.filter((s) => !s.dead);
  }

  /**
   * Synchronous: results of `runs` in their order. The error is the one a sequential run would give (first by number).
   * A pool busy with asynchronous jobs or a pool without live threads — sequential in this thread.
   */
  runAllSync(net: NetworkCfg, runs: readonly RunCfg[]): RunResult[] {
    if (runs.length > 1) this.start();
    const free = this.live().filter((s) => s.busy === null);
    if (runs.length <= 1 || free.length === 0 || free.length !== this.live().length) return runs.map((r) => simulate(net, r));
    const key = this.keyOf(net);
    const out: RunResult[] = new Array(runs.length);
    const errs = new Map<number, string>();
    let next = 0;
    let done = 0;
    for (const s of free) if (next < runs.length) this.post(s, next, net, key, runs[next++]!);
    while (done < runs.length) {
      const seen = Atomics.load(this.sig, 0);
      let got = false;
      for (const s of this.slots) {
        const r = this.poll(s);
        if (r === null) continue;
        got = true;
        done++;
        if (r.error !== undefined) errs.set(r.i, r.error); else out[r.i] = r.result!;
        if (!s.dead && next < runs.length) this.post(s, next, net, key, runs[next++]!);
      }
      // all threads are dropped but jobs remain — finish them here
      if (this.live().length === 0) {
        while (next < runs.length) {
          const i = next++;
          this.fallbacks++;
          try { out[i] = simulate(net, runs[i]!); } catch (e) { errs.set(i, e instanceof Error ? e.message : String(e)); }
          done++;
        }
      }
      if (!got && done < runs.length) Atomics.wait(this.sig, 0, seen, LIVENESS_MS);
    }
    // the error is the first by replication number and exactly the one the engine would give here (class and text: in
    // the bundled engine variable names in TypeError text differ) — the failed replication is recomputed right here
    if (errs.size > 0) {
      const i = Math.min(...errs.keys());
      simulate(net, runs[i]!);
      throw new Error(errs.get(i)!);
    }
    return out;
  }

  /** Wake everyone waiting for a free thread (all threads dropped — each computes its own job here). */
  private wakeAll(): void {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w();
  }

  /** Asynchronous: one job on a free thread (like the browser `WorkerPool`). */
  async runOne(net: NetworkCfg, run: RunCfg): Promise<RunResult> {
    this.start();
    let s: Slot | undefined;
    for (;;) {
      // all threads dropped — compute here (waiters are woken by the `finally` of the job on which the last thread was dropped)
      if (this.live().length === 0) return simulate(net, run);
      s = this.live().find((x) => x.busy === null);
      if (s !== undefined) break;
      await new Promise<void>((r) => this.waiters.push(r));
    }
    this.post(s, 0, net, this.keyOf(net), run);
    // threads and ports are detached from the event loop (the process does not hang on the pool); `Atomics.waitAsync`
    // does not keep the loop alive — a timer keeps it while we wait for the answer
    const keep = setInterval(() => { /* keeps the event loop alive */ }, 1 << 30);
    try {
      for (;;) {
        const seen = Atomics.load(this.sig, 0);
        const r = this.poll(s);
        if (r !== null) {
          // the error is the one the engine would give here (class, text): the replication is recomputed right here
          if (r.error !== undefined) { simulate(net, run); throw new Error(r.error); }
          return r.result!;
        }
        const wa = waitAsync(this.sig, 0, seen, LIVENESS_MS);
        if (wa.async) await wa.value;
      }
    } finally {
      clearInterval(keep);
      // the last thread was dropped — wake ALL waiters (otherwise they would hang forever), each computes here
      if (this.live().length === 0) this.wakeAll();
      else this.waiters.shift()?.();
    }
  }

  /** `replicate` with the same replications as sequential: the same RunCfg of replication r as in `@ops/core` replicate. */
  replicate(net: NetworkCfg, cfg: ReplicateCfg): RunResult[] {
    const runs: RunCfg[] = [];
    for (let r = 0; r < cfg.R; r++) {
      runs.push({
        seed: cfg.seed,
        replication: r,
        warmup: cfg.warmup,
        horizon: cfg.horizon,
        maxVisits: cfg.maxVisits,
        dlqOnMaxVisits: cfg.dlqOnMaxVisits,
        ...(cfg.distribution !== undefined ? { distribution: cfg.distribution } : {}),
      });
    }
    return this.runAllSync(net, runs);
  }

  executor(): RepExecutor {
    return { parallel: this.size, run: (cfg, run) => this.runOne(cfg, run) };
  }

  async close(): Promise<void> {
    await Promise.all(this.slots.map((s) => s.w.terminate().catch(() => undefined)));
    this.slots = [];
  }
}

let active: SimPool | null = null;

/**
 * Set a pool of n threads for the whole process (CLI). n ≤ 1 — no pool. Returns the pool (or null).
 * A repeated call closes the previous one.
 */
export async function useSimPool(n: number, opts: SimPoolOpts = {}): Promise<SimPool | null> {
  if (active !== null) { const old = active; active = null; setParallelReplication(null); await old.close(); }
  if (n <= 1) return null;
  const pool = new SimPool(n, opts);
  active = pool;
  setParallelReplication({ sync: (net, cfg) => pool.replicate(net, cfg), exec: pool.executor() });
  return pool;
}
