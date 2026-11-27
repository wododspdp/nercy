/**
 * U3-П12 (Б-845, Б-840): пул потоков Node для повторов прогона — ускорение `ops compare` без смены чисел.
 *
 * Профиль U2-П8 (private reference case): 97 % времени compare — `simulate`, повторы независимы (повтор r — свой поток ГСЧ по
 * номеру). Пул раскладывает повторы по потокам `worker_threads` и собирает ответы ПО НОМЕРУ: результат тот же, что у
 * `replicate` подряд, бит-в-бит (замок — `sim-pool.test.ts`: одинаковый JSON сравнения при 1 и N потоках).
 *
 * Переворот вердикта / разброс входа зовут движок СИНХРОННО (бисекция порога — шаг за шагом), поэтому у пула есть
 * синхронный вход: главный поток раздаёт задания и спит в `Atomics.wait`, ответы забирает `receiveMessageOnPort`
 * (обработчики событий ему не нужны). Асинхронный вход (`RepExecutor`) — для прогона базы и добора сравнения.
 *
 * Память (бюджет U2-П8, 16 ГБ на машину и соседи): у каждого потока потолок кучи (`resourceLimits`), число потоков
 * по умолчанию — от СВОБОДНОЙ памяти (`resolveWorkers`). Поток упал (нехватка памяти, ошибка загрузки) — его задание
 * досчитывается в главном потоке тем же `simulate` (числа те же), поток в пул не возвращается.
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

/** Потолок кучи V8 одного потока, МБ (замер private reference case — в отчёте U3-П12; поток с нехваткой падает сам, не процесс). */
export const WORKER_HEAP_MB = 384;
/** Оценка пика RSS одного потока для выбора их числа, МБ (куча + код + буферы). */
export const WORKER_RSS_MB = 450;
/** Сколько памяти оставить машине и соседям при автовыборе, МБ. */
export const FREE_RESERVE_MB = 2048;
/** Больше потоков не берём и автоматически (16 ГБ на машину, соседние процессы). */
export const MAX_AUTO_WORKERS = 4;
/** `Atomics.waitAsync` (Node ≥ 16; в lib es2022 типа нет). */
const waitAsync = (Atomics as unknown as {
  waitAsync(a: Int32Array, i: number, v: number, t: number): { async: false; value: string } | { async: true; value: Promise<string> };
}).waitAsync;
/** Сколько ждать ответа до проверки, жив ли поток, мс. */
const LIVENESS_MS = 1000;

/**
 * Число потоков: явное (`--workers n`, `OPS_WORKERS`) — как есть (≥ 1); `auto` — min(ядер − 1, `MAX_AUTO_WORKERS`,
 * ⌊(свободно − запас) / `WORKER_RSS_MB`⌋), не меньше 1. 1 = без пула (подряд в главном потоке, как было).
 */
export function resolveWorkers(spec: number | 'auto', env: { cpus: number; freeMb: number } = { cpus: cpus().length, freeMb: freemem() / 2 ** 20 }): number {
  if (spec !== 'auto') return Math.max(1, Math.trunc(spec));
  const byMem = Math.floor((env.freeMb - FREE_RESERVE_MB) / WORKER_RSS_MB);
  return Math.max(1, Math.min(env.cpus - 1, MAX_AUTO_WORKERS, byMem));
}

interface Slot {
  w: Worker;
  port: MessagePort;
  /** ключ сети, которая уже лежит в потоке */
  key: number;
  busy: { id: number; i: number; net: NetworkCfg; run: RunCfg; at: number } | null;
  dead: boolean;
}

type Reply = { id: number; ok: true; result: RunResult } | { id: number; ok: false; error: string };

function tsxExecArgv(): string[] {
  // под tsx поток наследует загрузчик сам; под vitest / голым node — подключаем загрузчик tsx явно
  // ревью u3p12 (LOW): только флаги загрузчика tsx — прочие флаги процесса (`--max-old-space-size`) поток не принимает
  const own: string[] = [];
  const ea = process.execArgv;
  for (let i = 0; i < ea.length; i++) if ((ea[i] === '--require' || ea[i] === '--import') && (ea[i + 1] ?? '').includes('tsx')) own.push(ea[i]!, ea[++i]!);
  if (own.length > 0) return own;
  const req = createRequire(import.meta.url);
  const loader = join(dirname(req.resolve('tsx/package.json')), 'dist', 'loader.mjs');
  return ['--import', pathToFileURL(loader).href];
}

/**
 * U3-П12 (замер private reference case, профиль): под tsx движок в ~1,4 раза медленнее, чем тот же код без обёрток tsx
 * (`keepNames`: каждое создание вложенной функции в горячем коде — вызов `__name`; 20 повторов 2,56 с против 1,84 с).
 * Поэтому поток пула грузит ТОТ ЖЕ исходник (`sim-pool.worker.ts` + `@ops/core`), собранный esbuild без этих
 * обёрток, — семантика JS та же, числа те же (замок — `sim-pool.test.ts`: пул против движка главного потока).
 * Сборка — один раз на процесс, файл во временной папке по хэшу содержимого. esbuild нет / сборка упала — поток
 * грузит исходник через загрузчик tsx (медленнее, числа те же).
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
    // ревью u3p12 (LOW): готовый файл берётся, только если он ровно наш текст (имя предсказуемо — подложенный не исполняем)
    const ours = (): boolean => { try { return readFileSync(file, 'utf-8') === text; } catch { return false; } };
    if (!ours()) {
      // атомарно: временный файл (создаётся заново, `wx`) → переименование; соседний процесс мог собрать тот же файл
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
   * Сколько ждать ответа на задание, мс, прежде чем считать поток мёртвым (не меньше 10× самого долгого из
   * посчитанных заданий). Ревью u3p12 (HIGH-1): в синхронном ожидании цикл событий стоит, и смерть потока
   * (нехватка памяти) по `threadId` не видна — без этого порога ожидание было бы вечным. Задание «мёртвого» потока
   * досчитывается здесь же (числа те же), поток снимается.
   */
  stallMs?: number;
  /** когда потоки реально запущены (первое задание) — для лога CLI */
  onStart?: (size: number, engine: 'bundle' | 'tsx') => void;
  /** ТОЛЬКО тесты: поток завершается сам, получив k-е задание (смерть во время ожидания) */
  testExitOnJob?: number;
}

/** Порог «поток не отвечает» по умолчанию, мс. */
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
  /** самое долгое задание, мс (порог «не отвечает» — от него) */
  private maxJobMs = 0;
  /** сколько заданий досчитано в главном потоке из-за упавших потоков (для лога) */
  fallbacks = 0;
  /** сколько заданий ушло в потоки (сторож тестов: пул действительно считал) */
  dispatched = 0;

  /** Потоки запускаются при первом задании (ревью u3p12, MEDIUM-1: `--help`, `validate` пул не поднимают). */
  constructor(size: number, opts: SimPoolOpts = {}) {
    this.size = Math.max(1, Math.trunc(size));
    this.opts = opts;
  }

  /** чем грузится поток: собранный движок (быстрее) или исходник через tsx; запускает потоки */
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
        // поток не создаётся (флаги, память) — без него; ни одного — всё считается здесь (числа те же)
        ch.port1.close();
        continue;
      }
      w.unref();
      ch.port1.unref();
      // смерть потока ловят `threadId` (когда цикл событий идёт) и порог «не отвечает»; событие — чтобы ошибка не
      // стала необработанной
      w.on('error', () => { /* см. poll() */ });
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

  /** Поток снят: в пул не возвращается, гасится. */
  private drop(s: Slot): void {
    s.dead = true;
    void s.w.terminate().catch(() => undefined);
  }

  /** Ответ потока, если пришёл; поток умер / не отвечает — задание досчитывается здесь же (те же числа). */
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
   * Синхронно: результаты `runs` в их порядке. Ошибка — та, что дал бы подряд идущий прогон (первая по номеру).
   * Занятый асинхронными заданиями пул или пул без живых потоков — подряд в этом потоке.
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
      // все потоки сняты, а задания остались — досчитываем здесь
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
    // ошибка — первая по номеру повтора, и ровно та, что дал бы движок здесь (класс и текст: в собранном движке имена
    // переменных в тексте TypeError другие) — повтор с ошибкой пересчитывается здесь же
    if (errs.size > 0) {
      const i = Math.min(...errs.keys());
      simulate(net, runs[i]!);
      throw new Error(errs.get(i)!);
    }
    return out;
  }

  /** Разбудить всех ждущих свободного потока (все потоки сняты — каждый считает своё здесь). */
  private wakeAll(): void {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w();
  }

  /** Асинхронно: одно задание на свободный поток (как `WorkerPool` браузера). */
  async runOne(net: NetworkCfg, run: RunCfg): Promise<RunResult> {
    this.start();
    let s: Slot | undefined;
    for (;;) {
      // все потоки сняты — считать здесь (ждущих будит `finally` того задания, на котором снят последний поток)
      if (this.live().length === 0) return simulate(net, run);
      s = this.live().find((x) => x.busy === null);
      if (s !== undefined) break;
      await new Promise<void>((r) => this.waiters.push(r));
    }
    this.post(s, 0, net, this.keyOf(net), run);
    // потоки и порты отвязаны от цикла событий (процесс не висит на пуле); `Atomics.waitAsync` цикл не держит —
    // держим таймером, пока ждём ответ
    const keep = setInterval(() => { /* держит цикл событий */ }, 1 << 30);
    try {
      for (;;) {
        const seen = Atomics.load(this.sig, 0);
        const r = this.poll(s);
        if (r !== null) {
          // ошибка — та, что дал бы движок здесь (класс, текст): повтор пересчитывается здесь же
          if (r.error !== undefined) { simulate(net, run); throw new Error(r.error); }
          return r.result!;
        }
        const wa = waitAsync(this.sig, 0, seen, LIVENESS_MS);
        if (wa.async) await wa.value;
      }
    } finally {
      clearInterval(keep);
      // ревью u3p12 (HIGH-2): снят последний поток — разбудить ВСЕХ ждущих (иначе висели бы вечно), каждый считает здесь
      if (this.live().length === 0) this.wakeAll();
      else this.waiters.shift()?.();
    }
  }

  /** `replicate` теми же повторами, что подряд: тот же RunCfg повтора r, что в `@ops/core` replicate. */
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
 * Поставить пул на n потоков для всего процесса (CLI). n ≤ 1 — без пула (как было). Возвращает пул (или null).
 * Повторный вызов закрывает прежний.
 */
export async function useSimPool(n: number, opts: SimPoolOpts = {}): Promise<SimPool | null> {
  if (active !== null) { const old = active; active = null; setParallelReplication(null); await old.close(); }
  if (n <= 1) return null;
  const pool = new SimPool(n, opts);
  active = pool;
  setParallelReplication({ sync: (net, cfg) => pool.replicate(net, cfg), exec: pool.executor() });
  return pool;
}
