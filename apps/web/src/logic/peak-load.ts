/**
 * Загрузка НА ПИКЕ профиля λ(t) — то, чего не видно по средней.
 *
 * Зачем отдельный модуль. Панель профиля сначала утверждала одно число («p95
 * различается в 3.7–6.8 раза») как результат для любой сети. Живой замер через
 * CDP дал ×120.5 (15.5 → 1867.7 при неизменной λ̄=0.8), и текст оказался
 * неправдой на экране. Причина не в шуме: дефолтный пик ×2.5 при ρ=0.79 уводит
 * пиковую загрузку на 1.98, то есть НА ПИКЕ МОЩНОСТИ НЕ ХВАТАЕТ. Тогда p95
 * определяется длиной пика (сколько успело накопиться), а не свойствами
 * системы, и это другой диагноз, а не «более сильная» версия того же.
 *
 * Поэтому режим считается, а не декларируется: ρ_peak < 1 → «средняя прячет
 * пик», ρ_peak ≥ 1 → «на пике перегрузка, смотри длительность пика».
 *
 * Линейность маршрутизации: если интенсивность источника умножить на k, поток
 * через каждую станцию тоже умножается на k (visitRatios от λ не зависят).
 * Поэтому пиковую загрузку можно получить масштабированием стационарной, без
 * повторного решения потоковых уравнений.
 */
import type { RateProfile } from '@ops/core';
import { effectiveLambda, hasClassRoutes, type SandboxNet } from './sandbox.js';

export type PeakRegime = 'within' | 'over';

export interface PeakLoad {
  /** средняя интенсивность профиля (та, по которой считается аналитика) */
  mean: number;
  /** максимальная интенсивность профиля */
  peak: number;
  /** peak / mean — во сколько раз пик выше средней */
  ratio: number;
  /** максимальная по станциям загрузка НА ПИКЕ */
  peakRho: number;
  /** станция, которая упирается первой */
  bottleneck: string | null;
  /** та же станция в стационарном режиме — для контраста «средняя спокойна» */
  meanRho: number;
  /**
   * within — пика хватает мощности, эффект в хвосте;
   * over — на пике ρ ≥ 1, очередь на пике не стабилизируется.
   */
  regime: PeakRegime;
  /**
   * Ф54-cls: почему диагноз пика НЕ СЧИТАЕТСЯ. Заполнено — числа выше смысла не
   * имеют и показывать их нельзя.
   */
  unavailable?: string;
}

/** Средняя интенсивность профиля: у ступеней — по площади, у синуса — base. */
export function profileMean(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base;
  let prev = 0;
  let area = 0;
  for (const st of p.steps) {
    area += st.rate * (st.until - prev);
    prev = st.until;
  }
  return prev > 0 ? area / prev : 0;
}

/** Максимальная интенсивность профиля. */
export function profilePeak(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base + Math.abs(p.amp);
  return p.steps.reduce((m, st) => Math.max(m, st.rate), 0);
}

/**
 * Диагноз пика для конкретной сети.
 *
 * Стационарные λ станций берутся при net.source.lambda, затем масштабируются в
 * peak/λ_поля раз. Если поле λ разошлось со средней профиля, масштаб всё равно
 * считается от поля — именно оно кормит аналитический оверлей, и панель отдельно
 * ругается на расхождение.
 */
export function peakLoad(net: SandboxNet, profile: RateProfile): PeakLoad {
  const mean = profileMean(profile);
  const peak = profilePeak(profile);
  const base = net.source.lambda;
  const scale = base > 0 ? peak / base : 0;

  const lam = effectiveLambda(net);
  let peakRho = 0;
  let meanRho = 0;
  let bottleneck: string | null = null;
  for (const st of net.stations) {
    const r = ((lam[st.id] ?? 0) * st.serviceMean) / st.servers;
    if (r * scale > peakRho) {
      peakRho = r * scale;
      meanRho = r;
      bottleneck = st.id;
    }
  }

  return {
    mean,
    peak,
    ratio: mean > 0 ? peak / mean : 0,
    peakRho,
    bottleneck,
    meanRho,
    regime: peakRho >= 1 ? 'over' : 'within',
    /**
     * 🔴 Ф54-cls (HIGH, найдено независимым ревью): панель считает ρ из
     * `effectiveLambda`, а та решает уравнения потока по `prob` и не знает, что
     * ребро закрыто по классу. Замер ревьюера: панель называла узким местом
     * FAST (ρ 0.99, «поднять поток можно до ×1.01»), тогда как замер даёт
     * FAST ρ=0.10, SLOW ρ=0.90 — узкое место ДРУГОЕ, и запас втрое больше.
     *
     * Вердикт с неверным узким местом хуже отсутствия вердикта: человек идёт
     * расшивать не тот узел.
     */
    ...(hasClassRoutes(net)
      ? {
        unavailable:
          'В сети есть рёбра, закрытые по классу заявки: уравнения потока делят поток по `prob` и '
          + 'не знают, что часть заявок этим путём не идёт. Узкое место и запас были бы названы '
          + 'НЕВЕРНО. Судить по замеру DES с профилем и без него.',
      }
      : {}),
  };
}

/**
 * Кратность пика, при которой узкое место выходит на ρ = 1.
 * Это «сколько ещё держим» — число, которое можно предъявить бизнесу.
 */
export function peakHeadroom(net: SandboxNet): number {
  const lam = effectiveLambda(net);
  let worst = 0;
  for (const st of net.stations) {
    worst = Math.max(worst, ((lam[st.id] ?? 0) * st.serviceMean) / st.servers);
  }
  return worst > 0 ? 1 / worst : Infinity;
}
