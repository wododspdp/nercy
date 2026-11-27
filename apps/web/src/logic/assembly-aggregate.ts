/**
 * Ф27 — агрегат метрик сборки по репликациям (React-free).
 *
 * Живёт отдельным модулем по двум причинам. Первая — правило проекта: логика в
 * `logic/*`, без React. Вторая важнее: пока эта арифметика жила внутри стора,
 * тест мог проверять только СВОЮ копию формулы, а значит согласился бы с любой
 * ошибкой в продукте. Ревью поймало ровно такую ошибку живым замером.
 *
 * Что было неверно. Репликация, не собравшая в окне ни одной заявки, отдаёт
 * `assemblyMean = 0` и попадала в среднее наравне с остальными, тогда как времена
 * ветвей усреднялись только по дошедшим. На экране: сборка 2542 против
 * медленнейшей ветви 2689 — число ВНЕ рамки `max ≤ сборка ≤ Σ`, которую панель
 * сама же рисует, и подпись «в 0.97× дольше», то есть сборка выглядела БЫСТРЕЕ
 * ветви — обратное уроку фазы. Занижение доходило до −80% (5528 → 1106).
 *
 * Принципы агрегата:
 *  • время сборки взвешивается по числу СОБРАННЫХ родителей: репликации без
 *    сборок нечего сказать о времени сборки, и голоса у неё нет;
 *  • время ветви усредняется по её СВОИМ наблюдениям (`branchSojournCount`);
 *  • число ветвей — максимум по репликациям, а не из нулевой (иначе «0 ветви»);
 *  • нет данных → `NaN`, а не 0. Ноль означал бы «сборка мгновенная» — самое
 *    опасное из возможных врак, потому что выглядит как хороший результат.
 */
import type { RunResult, JoinMetrics } from '@ops/core';

export interface AggregatedJoin {
  id: string;
  /** собранных родителей суммарно по репликациям; 0 → времена = NaN */
  assembled: number;
  assemblyMean: number;
  assemblyP95: number;
  /** по индексу ветви; NaN — ветвь в окне не наблюдалась */
  branchSojournMean: number[];
  branchWaitMean: number;
  lateBranches: number;
  orphanBranches: number;
}

/** id барьеров, встреченные ХОТЯ БЫ в одной репликации (не только в нулевой). */
export function joinIdsOf(reps: readonly RunResult[]): string[] {
  const seen: string[] = [];
  for (const r of reps) {
    for (const j of r.joins ?? []) if (!seen.includes(j.id)) seen.push(j.id);
  }
  return seen;
}

function plainMean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

export function aggregateJoins(reps: readonly RunResult[]): AggregatedJoin[] {
  return joinIdsOf(reps).map((id) => {
    const mine = reps.flatMap((r) => (r.joins ?? []).filter((j) => j.id === id));
    const withAssembly = mine.filter((j) => j.assembled > 0 && Number.isFinite(j.assemblyMean));
    const k = mine.reduce((m, j) => Math.max(m, j.branchSojournMean.length), 0);
    const total = withAssembly.reduce((a, j) => a + j.assembled, 0);

    const weighted = (pick: (j: JoinMetrics) => number): number => {
      if (total === 0) return NaN;
      return withAssembly.reduce((a, j) => a + pick(j) * j.assembled, 0) / total;
    };

    return {
      id,
      assembled: total,
      assemblyMean: weighted((j) => j.assemblyMean),
      assemblyP95: weighted((j) => j.assemblyP95),
      branchSojournMean: Array.from({ length: k }, (_, i) => {
        let num = 0;
        let den = 0;
        for (const j of mine) {
          const c = j.branchSojournCount[i] ?? 0;
          const v = j.branchSojournMean[i];
          if (c > 0 && v !== undefined && Number.isFinite(v)) { num += v * c; den += c; }
        }
        return den > 0 ? num / den : NaN;
      }),
      branchWaitMean: weighted((j) => j.branchWaitMean),
      // счётчики — именно среднее ПО РЕПЛИКАЦИЯМ: «сколько такого бывает за прогон»
      lateBranches: plainMean(mine.map((j) => j.lateBranches)),
      orphanBranches: plainMean(mine.map((j) => j.orphanBranches)),
    };
  });
}
