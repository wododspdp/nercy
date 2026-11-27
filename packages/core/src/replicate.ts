import { simulate, type NetworkCfg, type RunResult, type AppointmentMetrics } from './sim.js';
import type { DistributionCfg } from './distribution.js';

export interface ReplicateCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  /** предохранитель против бесконечных rework-петель: максимум визитов на сущность */
  maxVisits?: number;
  /** узел DLQ для сущностей, срезанных предохранителем `maxVisits` (Ф29) */
  dlqOnMaxVisits?: string;
  /**
   * Ф51-Б1: распределение времени прохода и выборка ожиданий (см. `RunCfg`).
   * Прокидывается КАЖДОЙ репликации: сравнивать формы можно только когда у всех
   * реплик одни границы SLO и одно число корзин.
   */
  distribution?: DistributionCfg;
}

/** R независимых репликаций (репликация r → свой субсид). */
export function replicate(net: NetworkCfg, cfg: ReplicateCfg): RunResult[] {
  const out: RunResult[] = [];
  for (let r = 0; r < cfg.R; r++) {
    out.push(
      simulate(net, {
        seed: cfg.seed,
        replication: r,
        warmup: cfg.warmup,
        horizon: cfg.horizon,
        maxVisits: cfg.maxVisits,
        dlqOnMaxVisits: cfg.dlqOnMaxVisits,
        // ключ добавляется ТОЛЬКО когда фича запрошена: `distribution: undefined`
        // в объекте RunCfg безвреден для движка, но с ним легко потерять
        // условность на уровне вызывающего
        ...(cfg.distribution !== undefined ? { distribution: cfg.distribution } : {}),
      }),
    );
  }
  return out;
}

/** p95 lead time каждой репликации. */
export function p95PerReplication(results: RunResult[]): number[] {
  return results.map((r) => r.leadP95);
}

/**
 * Критерий PASS (design), стоимостную часть добавляет вызывающий:
 * pass_rate = доля репликаций с p95 ≤ SLO.
 */
export function passRate(results: RunResult[], sloP95: number): number {
  if (results.length === 0) return 0;
  let ok = 0;
  for (const r of results) if (r.leadP95 <= sloP95) ok++;
  return ok / results.length;
}

/** Среднее и SD величины между репликациями (для допуска SIM, Прил. E). */
export function acrossReps(results: RunResult[], pick: (r: RunResult) => number): { mean: number; sd: number } {
  const xs = results.map(pick);
  const n = xs.length;
  if (n === 0) return { mean: NaN, sd: NaN };
  const m = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean: m, sd: 0 };
  const v = xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1);
  return { mean: m, sd: Math.sqrt(v) };
}

/**
 * Приход по записи: «опоздание к плану» по репликациям — так же, как время прохода по классам
 * (`leadByClass` в хранилище песочницы): p50/p95/среднее/доли — СРЕДНЕЕ по репликациям, где
 * величина определена (n > 0); n и arrived — среднее на репликацию; min/max — крайние по всем.
 * Группы сопоставляются по id (порядок у всех реплик один — его задаёт конфиг).
 * `undefined` — в прогоне нет заявок по записи.
 */
export function latenessAcrossReps(results: RunResult[]): AppointmentMetrics[] | undefined {
  const first = results[0]?.appointment;
  if (first === undefined) return undefined;
  const R = results.length;
  const avg = (xs: number[]): number => {
    const ok = xs.filter((x) => Number.isFinite(x));
    return ok.length > 0 ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
  };
  return first.map((g0) => {
    const gs = results.map((r) => r.appointment?.find((g) => g.id === g0.id));
    const pick = (f: (g: AppointmentMetrics) => number): number[] => gs.map((g) => (g !== undefined && g.n > 0 ? f(g) : NaN));
    const mins = pick((g) => g.min).filter((x) => Number.isFinite(x));
    const maxs = pick((g) => g.max).filter((x) => Number.isFinite(x));
    return {
      id: g0.id,
      station: g0.station,
      at: g0.at,
      arrived: gs.reduce((a, g) => a + (g?.arrived ?? 0), 0) / R,
      n: gs.reduce((a, g) => a + (g?.n ?? 0), 0) / R,
      mean: avg(pick((g) => g.mean)),
      p50: avg(pick((g) => g.p50)),
      p95: avg(pick((g) => g.p95)),
      min: mins.length > 0 ? Math.min(...mins) : NaN,
      max: maxs.length > 0 ? Math.max(...maxs) : NaN,
      shares: g0.shares.map((s0, i) => ({ threshold: s0.threshold, share: avg(pick((g) => g.shares[i]?.share ?? NaN)) })),
    };
  });
}
