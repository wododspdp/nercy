import { acrossReps, type RunResult } from '@ops/core';
import { configCost, passRateWithLoss } from '@ops/solver';
import { p95Estimate } from './p95-interval.js';
import type { Task, Config } from '@ops/tasks';
import { lostCount, type LossBasis } from './losses.js';

/**
 * Б-376: что сводка задачи тренажёра считает потерей — мёртвая очередь + отказ на входе, БЕЗ ушедших не дождавшись.
 * Это определение `lossShare` из `@ops/solver` (pass-rate.ts), которым судит вердикт (`passRateWithLoss`) — строка
 * «потеряно» обязана совпадать с тем, за что не сдано. Это НЕ базис экономики (`ECONOMICS_LOSS_BASIS` = 'all', с
 * ушедшими, Б-60): у задач тренажёра терпения нет (`TaskDSL` его не знает), поэтому числа сейчас не расходятся,
 * но определения разные — и появись терпение в задачах, менять надо оба места (вердикт солвера и эту сводку) вместе.
 */
export const TASK_LOSS_BASIS: LossBasis = 'dropped+dlq';

export interface StationView {
  id: string;
  rho: number;
  Lq: number;
  WqP95: number;
  blockedShare: number;
  delayContribution: number;
  servers: number;
  buffer?: number;
}

export interface RunSummary {
  kind: 'visible' | 'hidden';
  pass: boolean;
  passRate: number;
  p95: number;
  /** SD p95 между репликациями — для sim-допуска (predict-режим, Прил.E) */
  p95Sd: number;
  /**
   * ДОВЕРИТЕЛЬНЫЙ ИНТЕРВАЛ на p95 (t-интервал по репликациям, 95 %).
   *
   * Аудит 15.09: главное число продукта отдавалось голым средним. Замер на
   * тридцати репликациях (ρ=0.85, cv=1.5): среднее 34.92 при min 30.53 и
   * max 47.20 — разброс почти в полтора раза. Человек видел одно число и не имел
   * способа узнать, что при следующем прогоне оно уедет; решение «уложились в
   * SLO или нет» принималось по точке, лежащей внутри собственного шума.
   *
   * Интервал считает `@ops/analytic` (t по n−1 степеням свободы): ядро остаётся
   * без статистики — инвариант проекта, ядро чистое.
   *
   * 🔴 ЧТО ЭТОТ ИНТЕРВАЛ НЕ ДЕЛАЕТ (независимое ревью 15.09). Его мишень —
   * среднее p95 репликации ТАКОЙ ЖЕ длины, а не стационарный p95 системы.
   * Замер покрытия истины по 200 наборов на сцену, в окне продукта (warmup 1 000,
   * horizon 8 000): экспоненциальная ρ=0.6 → 91.5/96.0/95.5 % при R=5/20/100;
   * ρ=0.85 cv=1.5 → 91.0/91.5/94.0 %; тяжёлый хвост cv=4 ρ=0.8 → 79.0/76.0/70.5 %.
   * На тяжёлом хвосте покрытие ПАДАЕТ с ростом R: короткое окно даёт смещённую
   * вниз оценку (−6.5 %), а интервал вокруг неё сжимается. Репликации давят шум,
   * смещение давит длина окна. Поэтому ярлык «95 %» на экране назван НОМИНАЛЬНЫМ
   * и стоит РЯДОМ с оговоркой, что это разброс МЕЖДУ репликациями
   * (см. `p95-interval.ts` и `P95Line`), а не гарантия по истине.
   */
  p95Ci: { lo: number; hi: number };
  /** сколько репликаций стоит за интервалом — без этого ширина ни о чём не говорит */
  replications: number;
  /**
   * Уровень доверия интервала. Поле НЕОБЯЗАТЕЛЬНОЕ только ради рукописных
   * сводок в тестах соседних модулей; `summarize` заполняет его всегда
   * (замок — `p95-interval.test.ts`).
   */
  p95CiLevel?: number;
  /**
   * ПРИЗНАК «МАЛО ДАННЫХ». Присутствует ТОЛЬКО когда с интервалом что-то не так:
   * годных репликаций меньше запрошенных, их меньше двух, или нижняя граница
   * упёрлась в ноль. Само наличие поля и есть предупреждение — экран обязан его
   * показать (аудит 15.09: R=1 давал `[NaN; NaN]`, R=3 — отрицательную границу,
   * реплика без выходов — `p95 NaN`, и ни один из трёх случаев не был назван).
   */
  p95Weak?: { usable: number; clampedAtZero: boolean };
  slo: number;
  cost: number;
  budget: number;
  withinBudget: boolean;
  stations: StationView[];
  /** узел с макс. вкладом в задержку — истина движка для диагноза */
  bottleneck: string | null;
  /**
   * 🔴 Ф54 (найдено независимым ревью): ДОРОГИ И ПОТЕРЬ НА ЭКРАНЕ НЕ БЫЛО.
   *
   * Замер ревьюера на задаче с плечом: человеку показывали два зелёных узла
   * (ρ=0.40) и p95=12.8, тогда как 69 % времени цикла давала дорога, которой в
   * таблице не существовало. Назвать её узким местом было нельзя в принципе:
   * `bottleneck` выбирался только среди станций.
   *
   * Поля УСЛОВНЫЕ: у задачи без дороги/потерь их нет, и панели остаются теми же.
   */
  transits?: Array<{ id: string; meanTime: number; inTransitMean: number; share: number }>;
  /** сколько заявок потеряно (мёртвая очередь + отказ на входе) и какая это доля прошедших */
  loss?: { count: number; share: number; maxAllowed: number };
}

function meanBy(rs: RunResult[], stationId: string, pick: (m: RunResult['stations'][number]) => number): number {
  let s = 0;
  let n = 0;
  for (const r of rs) {
    const st = r.stations.find((x) => x.id === stationId);
    if (st) {
      s += pick(st);
      n++;
    }
  }
  return n > 0 ? s / n : 0;
}

/** Агрегирует репликации в сводку для UI и диагноза. */
export function summarize(
  task: Task,
  config: Config,
  results: RunResult[],
  kind: 'visible' | 'hidden',
): RunSummary {
  /*
   * 🔴 Проверка 17.09: вердикт судит ТЕМ ЖЕ критерием, что и солвер. Голый
   * `passRate` смотрел только p95 выживших — задача с потерей 40.8 % спроса
   * получала «СДАНО», а лимит `slo.maxLossRate` не участвовал вовсе.
   */
  const pr = passRateWithLoss(results, task.slo.p95LeadTime, task.slo.maxLossRate);
  /*
   * Точка, интервал и признак «мало данных» приходят ИЗ ОДНОГО места
   * (`p95Estimate`), по одному и тому же набору годных репликаций. Раньше среднее
   * считал `acrossReps`, а интервал — отдельный вызов по сырому массиву: при
   * реплике без выходов они расходились (среднее NaN, интервал NaN) и молчали оба.
   */
  const est = p95Estimate(results.map((r) => r.leadP95));
  const p95 = est.p95;
  const p95Ci = est.ci;
  const p95Weak = est.usable < est.replications || est.usable < 2 || est.clampedAtZero
    ? { usable: est.usable, clampedAtZero: est.clampedAtZero }
    : undefined;
  // среднее время цикла — знаменатель для «какую долю занимает дорога»
  const leadMean = acrossReps(results, (r) => r.leadMean).mean;
  const cost = configCost(task, config);
  const withinBudget = cost <= task.budget;

  const stations: StationView[] = task.stations.map((st) => ({
    id: st.id,
    rho: meanBy(results, st.id, (m) => m.rho),
    Lq: meanBy(results, st.id, (m) => m.Lq),
    WqP95: meanBy(results, st.id, (m) => m.WqP95),
    blockedShare: meanBy(results, st.id, (m) => m.blockedShare),
    delayContribution: meanBy(results, st.id, (m) => m.delayContribution),
    servers: config.servers[st.id] ?? st.servers.min,
    ...(st.buffer ? { buffer: config.buffer[st.id] ?? st.buffer.min } : {}),
  }));

  let bottleneck: string | null = null;
  let maxContribution = -Infinity;
  for (const s of stations) {
    if (s.delayContribution > maxContribution) {
      maxContribution = s.delayContribution;
      bottleneck = s.id;
    }
  }

  /*
   * Вклад дороги во время цикла: доля «сколько из среднего времени прохода
   * заняла именно она». Без этого числа человек видит p95 и не видит причины.
   */
  const transitViews = (task.transits ?? []).map((tr) => {
    const meanTime = meanTransit(results, tr.id, (m) => m.meanTime);
    return {
      id: tr.id,
      meanTime,
      inTransitMean: meanTransit(results, tr.id, (m) => m.inTransitMean),
      share: leadMean > 0 ? meanTime / leadMean : NaN,
    };
  });
  // Б-376: потеря задачи тренажёра — базис `TASK_LOSS_BASIS` (см. его комментарий: тот же, что судит вердикт)
  const lost = results.reduce((a, r) => a + lostCount(r, TASK_LOSS_BASIS), 0) / Math.max(1, results.length);
  const departures = results.reduce((a, r) => a + r.departures, 0) / Math.max(1, results.length);
  const прошли = lost + departures;

  return {
    kind,
    pass: pr >= task.slo.passRate && withinBudget,
    passRate: pr,
    p95,
    p95Sd: est.sd,
    p95Ci,
    replications: est.replications,
    p95CiLevel: est.level,
    ...(p95Weak !== undefined ? { p95Weak } : {}),
    slo: task.slo.p95LeadTime,
    cost,
    budget: task.budget,
    withinBudget,
    stations,
    bottleneck,
    ...(transitViews.length > 0 ? { transits: transitViews } : {}),
    ...(lost > 0
      ? { loss: { count: lost, share: прошли > 0 ? lost / прошли : 0, maxAllowed: task.slo.maxLossRate } }
      : {}),
  };
}

/** Среднее по репликациям для метрики ДОРОГИ (её метрики условные — их может не быть). */
function meanTransit(rs: RunResult[], id: string, pick: (m: NonNullable<RunResult['transits']>[number]) => number): number {
  let s = 0;
  let n = 0;
  for (const r of rs) {
    const tr = r.transits?.find((x) => x.id === id);
    if (tr === undefined) continue;
    s += pick(tr);
    n++;
  }
  return n > 0 ? s / n : NaN;
}
