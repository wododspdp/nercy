/**
 * Ф50-Б2 — поточечно-стационарное приближение (PSA) для расписания смен.
 *
 * Проблема. Все закрытые формы проекта (M/M/c, Кингман, Erlang C) описывают
 * СТАЦИОНАРНУЮ систему: мощность постоянна, и очередь успела прийти в равновесие.
 * Расписание смен ломает ровно это предположение. Точного решения для M/M/c(t)
 * в общем случае нет, поэтому здесь — приближение, и его цена ЗАМЕРЕНА, а не
 * объявлена (правило Ф6: аппроксимации пинить числом).
 *
 * Идея PSA: на каждой ступени расписания считаем стационарные метрики так, будто
 * эта мощность держится вечно, и усредняем по длительности ступеней.
 *
 * ⚠ КОГДА PSA ВРЁТ, И СИЛЬНО: приближение не знает про ПЕРЕНОС очереди между
 * ступенями. Если ночью c = 0, стационарная модель говорит «ρ = ∞, очередь
 * бесконечна» — а в жизни ночная очередь конечна, потому что ночь конечна, и
 * утром её разбирают. Поэтому PSA годится, когда:
 *   (1) каждая ступень длиннее нескольких средних времён обслуживания
 *       (система успевает прийти в равновесие внутри смены), И
 *   (2) ни на одной ступени нет перегрузки (ρ_i < 1).
 * Оба условия проверяются и выдаются вызывающему — молча приближать нельзя.
 */
import { mmc } from './queues.js';

/**
 * Форма расписания объявлена ЗДЕСЬ, а не импортирована из `@ops/core`: core
 * зависит от analytic, и обратный импорт замкнул бы цикл (то же решение, что в
 * `inference.ts`). Тип структурный — расписание движка подходит как есть.
 */
export interface ScheduleShape {
  steps: Array<{ until: number; servers: number }>;
  period?: number;
}

export interface PsaStep {
  /** длительность ступени */
  duration: number;
  servers: number;
  /** загрузка НА ЭТОЙ ступени; Infinity при c = 0 */
  rho: number;
  /** среднее в очереди по M/M/c для этой ступени; NaN если ступень перегружена */
  Lq: number;
}

/**
 * ⚠ Имя НЕ `PsaResult`: так уже называется результат PSA для нестационарного
 * СПРОСА (`nonstationary.ts`, Ф25). Два разных типа под одним именем — это не
 * «похоже», а коллизия реэкспорта: `index.ts` роняет tsc, и имя выпадает из
 * публичного API. Ровно «одинаково названные сущности маскируют друг друга».
 */
export interface SchedulePsaResult {
  steps: PsaStep[];
  /** средняя мощность за период: ∫c dt / период */
  meanServers: number;
  /**
   * Средняя длина очереди по PSA — взвешенная по ВРЕМЕНИ, а не по ступеням:
   * короткая ночная ступень не должна весить столько же, сколько рабочий день.
   * NaN, если хоть одна ступень перегружена (см. `overloadedSteps`).
   */
  Lq: number;
  /** ступени, где ρ ≥ 1 — на них стационарной формулы не существует */
  overloadedSteps: number[];
  /**
   * Применимо ли приближение вообще. `false` — число не показывать: врать будет
   * не «на проценты», а качественно (см. шапку модуля).
   */
  applicable: boolean;
  /** почему неприменимо — текстом, чтобы не гадать по флагу */
  reason?: string;
}

/**
 * Сколько средних обслуживаний укладывается в ступень. Меньше этого — система
 * не успевает прийти в равновесие внутри смены, и «стационарная» метрика ступени
 * не имеет смысла. Порог осознанно консервативен: он ЗАПРЕЩАЕТ показывать число,
 * а не подкручивает его.
 */
export const PSA_MIN_STEP_SERVICES = 10;

export function psaSchedule(
  s: ScheduleShape,
  lambda: number,
  mu: number,
): SchedulePsaResult {
  const period = s.period ?? (s.steps[s.steps.length - 1]?.until ?? 0);
  const steps: PsaStep[] = [];
  const overloadedSteps: number[] = [];
  let prev = 0;
  let capacity = 0;

  const raw: Array<{ until: number; servers: number }> = [...s.steps];
  // хвост периода без ступеней — это «никого нет», и он обязан участвовать
  if (s.period !== undefined && (s.steps[s.steps.length - 1]?.until ?? 0) < s.period) {
    raw.push({ until: s.period, servers: 0 });
  }

  for (const [i, st] of raw.entries()) {
    const duration = st.until - prev;
    prev = st.until;
    capacity += st.servers * duration;
    const rho = st.servers > 0 ? lambda / (st.servers * mu) : Infinity;
    let Lq = NaN;
    if (rho < 1) {
      Lq = mmc(lambda, mu, st.servers).Lq;
    } else {
      overloadedSteps.push(i);
    }
    steps.push({ duration, servers: st.servers, rho, Lq });
  }

  const meanServers = period > 0 ? capacity / period : 0;

  /**
   * 🔴 Расписание БЕЗ периода в движке означает «после последней ступени приборов
   * нет никогда» (`core/staffing.ts`, `serversAt` возвращает 0). Приближение,
   * которое взяло бы за период последнюю ступень, посчитало бы вечно работающую
   * смену — и объявило бы себя ПРИМЕНИМЫМ там, где очередь растёт без предела.
   * Замер ревью: `{steps:[{until:100,servers:3}]}, λ=2, μ=1` давало
   * `applicable:true, Lq=0.889`, тогда как реальная средняя мощность на
   * горизонте 5000 равна 0.06.
   */
  const noPeriod = s.period === undefined;
  const shortSteps = steps.filter((x) => x.servers > 0 && x.duration * mu < PSA_MIN_STEP_SERVICES);

  let applicable = true;
  let reason: string | undefined;
  if (noPeriod) {
    applicable = false;
    reason =
      'расписание без периода: после последней ступени приборов нет НИКОГДА, значит очередь ' +
      'растёт без предела и стационарной оценки не существует. Задайте период (сутки/неделя) ' +
      'либо верьте замеру DES.';
  } else if (overloadedSteps.length > 0) {
    applicable = false;
    reason =
      `на ${overloadedSteps.length} ступен${overloadedSteps.length === 1 ? 'и' : 'ях'} расписания мощности не хватает ` +
      `(ρ ≥ 1), а стационарной формулы для перегруженной ступени не существует: она даёт бесконечную очередь, ` +
      `хотя в жизни очередь конечна — её разбирают в следующую смену. Верь замеру DES.`;
  } else if (shortSteps.length > 0) {
    applicable = false;
    reason =
      `смены короче ${PSA_MIN_STEP_SERVICES} средних обслуживаний — система не успевает прийти в равновесие ` +
      `внутри смены, и «стационарная» оценка ступени не имеет смысла. Верь замеру DES.`;
  }

  const Lq = applicable
    ? steps.reduce((a, x) => a + x.Lq * x.duration, 0) / (period > 0 ? period : 1)
    : NaN;

  return {
    steps,
    meanServers,
    Lq,
    overloadedSteps,
    applicable,
    ...(reason !== undefined ? { reason } : {}),
  };
}

/**
 * Ловушка, ради которой блок и делается: «средняя мощность» усыпляет.
 *
 * Сравнивает PSA с наивной моделью, где вместо расписания стоит ОДНА станция со
 * средним числом приборов. Возвращает отношение очередей; чем оно больше, тем
 * сильнее усреднение прячет провал. Дробное c для наивной модели округляется
 * ВВЕРХ — то есть наивная модель получает фору, и разрыв не подыгрывает выводу.
 */
export function averagingTrap(
  s: ScheduleShape,
  lambda: number,
  mu: number,
): { psaLq: number; naiveLq: number; naiveServers: number; ratio: number } {
  const psa = psaSchedule(s, lambda, mu);
  const naiveServers = Math.max(1, Math.ceil(psa.meanServers));
  const rhoNaive = lambda / (naiveServers * mu);
  const naiveLq = rhoNaive < 1 ? mmc(lambda, mu, naiveServers).Lq : Infinity;
  return {
    psaLq: psa.Lq,
    naiveLq,
    naiveServers,
    ratio: naiveLq > 0 ? psa.Lq / naiveLq : NaN,
  };
}
