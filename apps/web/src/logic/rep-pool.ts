/**
 * Фаза 5а «Масштаб 200+»: реплики прогона песочницы — параллельно в воркерах.
 *
 * Замер 30.09: сеть 202 узла — 6.3 с на реплику, R=5 — 32 с зависшей вкладки
 * (прогон шёл в главном потоке). Реплики независимы (свой поток ГСЧ по номеру
 * реплики) — раскладываются по ядрам без смены чисел: результат реплики r
 * одинаков в воркере и в главном потоке, порядок сохраняется.
 *
 * Исполнитель вводится снаружи: в браузере — пул воркеров, в тестах и без
 * Worker — синхронный `simulate` с макротиком между репликами (как было).
 */
import { simulate, type NetworkCfg, type RunCfg, type RunResult } from '@ops/core';

export interface RepExecutor {
  /** сколько реплик можно считать одновременно */
  readonly parallel: number;
  run(cfg: NetworkCfg, run: RunCfg): Promise<RunResult>;
}

/** Главный поток: по одной, с макротиком (вкладка дышит между репликами). */
export const syncExecutor: RepExecutor = {
  parallel: 1,
  async run(cfg, run) {
    await new Promise((r) => setTimeout(r, 0));
    return simulate(cfg, run);
  },
};

/**
 * Прогнать реплики `runs` не более чем по `exec.parallel` сразу. Результаты — в
 * порядке `runs`. Первая ошибка реплики — ошибка всего прогона (громко), без
 * частичного результата.
 */
export async function runReplications(
  cfg: NetworkCfg,
  runs: readonly RunCfg[],
  exec: RepExecutor,
  onDone?: (done: number, total: number) => void,
): Promise<RunResult[]> {
  const out: RunResult[] = new Array(runs.length);
  let next = 0;
  let done = 0;
  let failed = false;
  const lane = async (): Promise<void> => {
    // ревью 5а (LOW-2): после первой ошибки новые реплики не берутся — воркеры не заняты зря
    while (next < runs.length && !failed) {
      const i = next++;
      try {
        out[i] = await exec.run(cfg, runs[i]!);
      } catch (e) {
        failed = true;
        throw e;
      }
      done++;
      onDone?.(done, runs.length);
    }
  };
  const lanes = Math.max(1, Math.min(exec.parallel, runs.length));
  await Promise.all(Array.from({ length: lanes }, lane));
  return out;
}

/**
 * Пул воркеров «запрос → ответ»: каждый воркер берёт одно задание за раз.
 * Протокол: в воркер `{ id, ...payload }`, обратно `{ id, ok, result | error }`.
 *
 * Ревью 5а (MED-1): упавший воркер (модуль не загрузился, нехватка памяти,
 * ошибка передачи) в пул НЕ возвращается — на его место создаётся новый;
 * иначе следующий вызов висел бы вечно. Задание можно отменить (`signal`) до
 * того, как оно ушло в воркер.
 */
export class WorkerPool {
  readonly size: number;
  private idle: Worker[] = [];
  private waiters: Array<(w: Worker) => void> = [];
  private seq = 0;

  constructor(private readonly make: () => Worker, size: number) {
    this.size = Math.max(1, size);
    for (let i = 0; i < this.size; i++) this.idle.push(make());
  }

  private take(): Promise<Worker> {
    const w = this.idle.pop();
    return w !== undefined ? Promise.resolve(w) : new Promise((r) => this.waiters.push(r));
  }

  private give(w: Worker): void {
    const next = this.waiters.shift();
    if (next !== undefined) next(w);
    else this.idle.push(w);
  }

  async call<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    let w = await this.take();
    if (signal?.aborted === true) {
      this.give(w);
      throw new Error('отменено');
    }
    const id = ++this.seq;
    let dead = false;
    try {
      return await new Promise<T>((resolve, reject) => {
        const off = (): void => {
          w.removeEventListener('message', onMsg);
          w.removeEventListener('error', onErr);
          w.removeEventListener('messageerror', onMsgErr);
        };
        const onMsg = (ev: MessageEvent): void => {
          const d = ev.data as { id: number; ok: boolean; result?: T; error?: string };
          if (d.id !== id) return;
          off();
          if (d.ok) resolve(d.result as T);
          else reject(new Error(d.error ?? 'ошибка в воркере'));
        };
        const onErr = (ev: ErrorEvent): void => {
          off();
          dead = true;
          reject(new Error(`воркер упал: ${ev.message}`));
        };
        const onMsgErr = (): void => {
          off();
          dead = true;
          reject(new Error('воркер: ответ не передаётся (messageerror)'));
        };
        w.addEventListener('message', onMsg);
        w.addEventListener('error', onErr);
        w.addEventListener('messageerror', onMsgErr);
        try {
          w.postMessage({ id, ...payload });
        } catch (e) {
          off();
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    } finally {
      if (dead) {
        w.terminate();
        w = this.make();
      }
      this.give(w);
    }
  }
}

/** Реплики прогона — пулом воркеров `sandbox-rep.worker.ts`. */
export class WorkerPoolExecutor implements RepExecutor {
  readonly parallel: number;
  constructor(private readonly pool: WorkerPool) {
    this.parallel = pool.size;
  }
  run(cfg: NetworkCfg, run: RunCfg): Promise<RunResult> {
    return this.pool.call<RunResult>({ cfg, run });
  }
}
