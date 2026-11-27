import type { Task } from '@ops/tasks';

/**
 * Уравнения потоков: λ_i для каждой станции.
 * λ_i = ext_i + Σ_j λ_j · p(j→i). Решается фикс-точкой (держит петли Router,
 * если суммарная вероятность возврата < 1).
 */
/**
 * Ф54-rt — 🔴 ЭФФЕКТИВНАЯ доля возврата на ребре с политикой повторов.
 *
 * Найдено независимым ревью (BLOCKER). Само-петля повторов — НЕ бесконечный
 * цикл: `maxAttempts` его обрывает и уводит поток в мёртвую очередь. Считая по
 * голому `prob`, уравнения дают λ/(1−p) и завышают нагрузку тем сильнее, чем
 * выше доля неудач.
 *
 * Замер ревьюера (p=0.9, maxAttempts=1): λ узла по уравнениям 8.0 против
 * фактических 1.52 — завышение в 5.25 раза. Следствие не «неточность»: солвер
 * резал ВСЕ конфигурации по ρ≥1 и объявлял задачу нерешаемой, хотя стартовая
 * конфигурация укладывалась в SLO с запасом (p95 = 6.45 при SLO = 30).
 *
 * Формула — сумма геометрической прогрессии, обрезанной на m+1 проходах;
 * та же, что в конструкторе (`effectiveRetryProb`).
 */
function probOf(e: { to: string; prob: number; retry?: { maxAttempts: number } }, from: string): number {
  if (e.retry === undefined || e.to !== from) return e.prob;
  const p = e.prob;
  if (!(p > 0) || p >= 1) return p;
  const series = (1 - Math.pow(p, e.retry.maxAttempts + 1)) / (1 - p);
  return 1 - 1 / series;
}

export function solveTraffic(task: Task): Record<string, number> {
  /**
   * Ф54-tr: узлы-задержки участвуют в уравнениях НАРАВНЕ со станциями. Дорога
   * не создаёт и не теряет поток — она его переносит, — но без неё в системе
   * уравнений станция ЗА дорогой получала бы λ = 0, а это не «нет данных», а
   * прямое утверждение «сюда ничего не приходит»: ρ = 0, узкое место названо
   * неверно, и отбор конфигураций пошёл бы по неверной оценке.
   *
   * λ самой дороги — тоже осмысленное число: это интенсивность въезда, из неё
   * по закону Литтла получается среднее число единиц В ПУТИ (λ·meanTime).
   */
  const ids = [...task.stations.map((s) => s.id), ...(task.transits ?? []).map((t) => t.id)];
  const lambda: Record<string, number> = {};
  for (const id of ids) lambda[id] = 0;

  const ext: Record<string, number> = {};
  for (const id of ids) ext[id] = 0;
  ext[task.source.route] = (ext[task.source.route] ?? 0) + task.demand.lambda;

  for (let iter = 0; iter < 500; iter++) {
    const next: Record<string, number> = {};
    for (const id of ids) next[id] = ext[id]!;
    for (const st of task.stations) {
      const lj = lambda[st.id]!;
      for (const e of st.out) {
        if (next[e.to] !== undefined) next[e.to] += lj * probOf(e, st.id);
      }
    }
    for (const tr of task.transits ?? []) {
      const lj = lambda[tr.id]!;
      for (const e of tr.out) {
        if (next[e.to] !== undefined) next[e.to] += lj * e.prob;
      }
    }
    let maxDiff = 0;
    for (const id of ids) {
      maxDiff = Math.max(maxDiff, Math.abs(next[id]! - lambda[id]!));
      lambda[id] = next[id]!;
    }
    if (maxDiff < 1e-12) break;
  }
  return lambda;
}
