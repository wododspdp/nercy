/**
 * Ф23 §7e — показать дисперсию.
 *
 * Ползунок `cv` источника есть с Ф18, но игрок его не видит в деле и путает три
 * разные вещи: «пуассоновский поток с высокой дисперсией» (противоречие — у Пуассона
 * cv ровно 1), пачки и всплеск λ(t). Здесь — самый дешёвый способ снять половину
 * непонимания: ТА ЖЕ λ, разный cv, и разница в очереди видна числом.
 */
import { replicate, type RunResult } from '@ops/core';
import { toNetworkCfg, validateSandbox, effectiveLambda, hasClassRoutes, estimateEventCount, SANDBOX_EVENT_BUDGET, type SandboxNet } from './sandbox.js';

export interface CvComparisonRow {
  cv: number;
  leadP95: number;
  leadP50: number;
  throughput: number;
  /** средняя длина очереди на самом загруженном узле */
  maxLq: number;
}

export interface CvComparison {
  rows: CvComparisonRow[];
  /** во сколько раз p95 у последнего cv больше, чем у первого */
  p95Ratio: number;
  lambda: number;
  /**
   * true — хотя бы один узел имеет ρ ≥ 1. Тогда сравнение бессмысленно:
   * p95 меряет не ожидание, а размер накопившегося backlog'а, и знак эффекта
   * может выйти любым (замер ревью: при ρ=1.2 получилось «в 0.9× хуже»).
   */
  unstable: boolean;
  /** максимальная аналитическая ρ по узлам — чтобы было видно, насколько всё плохо */
  maxRho: number;
}

/**
 * Ф52 п.2: ЧИСЛА И ОКНО, НА КОТОРОМ ОНИ ПОСЧИТАНЫ, — ОДИН ОБЪЕКТ.
 *
 * Панель держала отчёт в локальном состоянии, а окно читала из стора живьём:
 * после смены окна таблица оставалась от старого прогона и молчала об этом.
 * Соседние панели лечили это снимком окна, но снимок там — отдельная ячейка
 * состояния рядом с числами, и рассинхрон остаётся возможным по забывчивости.
 *
 * Здесь снимок берётся ИЗ ТЕХ ЖЕ параметров, которыми считали, и возвращается
 * вместе с числами. Разъехаться им негде: нет второго места, где окно можно
 * проставить.
 */
export interface CvReport {
  cmp: CvComparison;
  /** окно, на котором посчитаны ОБА прогона серии */
  window: { warmup: number; horizon: number };
}

export function buildCvReport(
  net: SandboxNet,
  cvs: number[],
  run: { seed: number; replications: number; warmup: number; horizon: number },
): CvReport {
  return {
    cmp: compareSourceCv(net, cvs, run),
    window: { warmup: run.warmup, horizon: run.horizon },
  };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Прогоняет одну и ту же сеть с разными `cv` источника.
 * λ не трогается — иначе сравнение не про дисперсию, а про нагрузку.
 */
export function compareSourceCv(
  net: SandboxNet,
  cvs: number[],
  run: { seed: number; replications: number; warmup: number; horizon: number },
): CvComparison {
  if (cvs.length < 2) throw new Error('compareSourceCv: нужно минимум два значения cv для сравнения');
  const errors = validateSandbox(net).filter((i) => i.severity === 'error');
  if (errors.length > 0) throw new Error(`сеть невалидна: ${errors[0]!.text}`);
  // ревью-7: кнопка обходила бюджет событий и морозила вкладку на 8 с там, где
  // обычный прогон отказывался стартовать. Сравнение гоняет ВДВОЕ больше прогонов,
  // поэтому и бюджет считаем на всю серию
  const events = estimateEventCount(net, run.horizon, run.replications * cvs.length);
  if (events > SANDBOX_EVENT_BUDGET) {
    throw new Error(
      `сравнение слишком тяжёлое: ~${Math.round(events)} событий (бюджет ${SANDBOX_EVENT_BUDGET}); снизь λ/horizon/репликации`,
    );
  }

  const rows = cvs.map((cv) => {
    const variant: SandboxNet = { ...net, source: { ...net.source, cv } };
    const reps: RunResult[] = replicate(toNetworkCfg(variant), {
      seed: run.seed, R: run.replications, warmup: run.warmup, horizon: run.horizon,
    });
    // максимум по узлам берётся ВНУТРИ репликации, между репликациями — среднее:
    // иначе одна выбросная реплика определяла бы всю колонку (ревью-7/L7)
    const maxLq = mean(reps.map((r) => Math.max(...r.stations.map((s) => s.Lq))));
    return {
      cv,
      leadP95: mean(reps.map((r) => r.leadP95)),
      leadP50: mean(reps.map((r) => r.leadP50)),
      throughput: mean(reps.map((r) => r.throughput)),
      maxLq,
    };
  });
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  /**
   * 🔴 Ф54-cls (найдено независимым ревью): `maxRho` считается из λ уравнений
   * потока, а они не знают про рёбра, закрытые по классу. Замеренные p95 в
   * `rows` при этом честные — они из прогона. Поэтому здесь не отказ целиком, а
   * ПРОЧЕРК у аналитической части: «перегружен ли узел» на такой сети мы не
   * знаем, и утверждать это числом нельзя.
   */
  const lam = effectiveLambda(net);
  const routed = hasClassRoutes(net);
  let maxRho = 0;
  for (const st of net.stations) {
    const rho = ((lam[st.id] ?? 0) * st.serviceMean) / st.servers;
    if (rho > maxRho) maxRho = rho;
  }
  return {
    rows,
    p95Ratio: first.leadP95 > 0 ? last.leadP95 / first.leadP95 : NaN,
    lambda: net.source.lambda,
    unstable: routed ? false : maxRho >= 1,
    maxRho: routed ? NaN : maxRho,
  };
}

/** Вывод словами — ровно то, что игрок должен унести. */
export function cvVerdict(cmp: CvComparison): string {
  const first = cmp.rows[0]!;
  const last = cmp.rows[cmp.rows.length - 1]!;
  if (!Number.isFinite(cmp.p95Ratio)) return 'Недостаточно данных для сравнения.';
  const head =
    `При ОДНОЙ И ТОЙ ЖЕ λ=${cmp.lambda}: cv=${first.cv} → p95=${first.leadP95.toFixed(1)}, ` +
    `cv=${last.cv} → p95=${last.leadP95.toFixed(1)}. `;
  if (cmp.unstable) {
    // ревью-8: при ρ≥1 вердикт уверенно говорил «в 0.9× хуже», то есть врал знаком
    return (
      head +
      `⚠ Сравнивать нечего: узел с ρ=${cmp.maxRho.toFixed(2)} ≥ 1 не имеет стационарного режима — ` +
      'p95 здесь меряет размер накопившегося завала, а не ожидание, и зависит от длины окна, ' +
      'а не от дисперсии. Сначала добавь мощность, потом сравнивай cv.'
    );
  }
  const worse = cmp.p95Ratio >= 1;
  const tail = worse
    ? `Разброс прихода стоит ×${cmp.p95Ratio.toFixed(1)} к p95 при неизменной мощности. `
    : `Разницы в ожидаемую сторону не видно (×${cmp.p95Ratio.toFixed(2)}): на этой сети запас мощности гасит разброс — ` +
      'эффект дисперсии тем сильнее, чем ближе ρ к 1. ';
  return (
    head +
    tail +
    'Это и есть «дробовик»: длинные затишья и плотные пачки. Пачка сущностей разом (батч) ' +
    'и всплеск λ во времени — другие механики, их тут нет.'
  );
}
