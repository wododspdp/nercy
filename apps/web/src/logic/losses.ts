/**
 * П6 шаг 6.1 — ОДНА ЦИФРА ПОТЕРЬ. Единственное место, где из прогона считается «сколько заявок потеряно».
 *
 * Было (аудит 16.11, находка №2): экономика (`economics.ts`) брала `dropped + dlqCount`, деньги находок
 * (`findings-money.ts`) — `dropped + dlqCount + abandoned`. На сети с терпением две витрины одной модели
 * показывали ДВЕ разные цифры потерь.
 *
 * Теперь обе берут отсюда, а базис — ЯВНЫЙ параметр, а не молчаливая разница формул:
 *  - `'all'` — отброшены на входе + погибли в DLQ + ушли, не дождавшись (полная потеря спроса);
 *  - `'dropped+dlq'` — прежняя формула экономики, без ушедших. Оставлена ПО УМОЛЧАНИЮ для экрана денег,
 *    потому что переход на `'all'` меняет числа существующих моделей с терпением — это решение владельца.
 */
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';

export type LossBasis = 'dropped+dlq' | 'all';

/**
 * Базис экономики по умолчанию. ⚠ Не менять молча: на моделях с `patienceMean` (net-front/net-live/
 * net-branches, заготовка с терпением) смена базиса меняет прибыль и строку «потеряно N заявок» на экране.
 */
// Б-60 (решение владельца 22.11.2026): экран денег считает полную потерю спроса — с ушедшими не дождавшись
export const ECONOMICS_LOSS_BASIS: LossBasis = 'all';

export interface LossParts {
  /** отказ «мест нет» на входе */
  dropped: number;
  /** погибли в мёртвой очереди */
  dlq: number;
  /** ушли из очереди, не дождавшись (поле есть только при терпении) */
  abandoned: number;
}

export function lossParts(r: Pick<RunResult, 'dropped' | 'dlqCount' | 'abandoned'>): LossParts {
  return { dropped: r.dropped, dlq: r.dlqCount, abandoned: r.abandoned ?? 0 };
}

/** Потерянные заявки прогона по базису. Порядок сложения прежний (dropped + dlq + abandoned) — бит-в-бит. */
export function lostCount(r: Pick<RunResult, 'dropped' | 'dlqCount' | 'abandoned'>, basis: LossBasis): number {
  return basis === 'all' ? r.dropped + r.dlqCount + (r.abandoned ?? 0) : r.dropped + r.dlqCount;
}

/* ───────────── Б-2: ДЕНЬГИ ПОТЕРЬ — одно определение для всех витрин ─────────────
 *
 * Как в жизни: потери = (1) СТОИМОСТЬ ОЖИДАНИЯ — заявко-часы в очередях шагов × цена часа ожидания
 * + (2) УПУЩЕННОЕ С ПОТЕРЯННЫХ — (не приняты на входе + погибли в DLQ + ушли, не дождавшись) × цена одной
 * потерянной заявки (недополученная выручка/маржа и то, что сверх неё).
 *
 * Без двойного счёта:
 *  - ожидание — это ОЧЕРЕДЬ (∫Lq dt), а не время в системе: обслуживание — работа, а не потеря;
 *  - ушедший оценивается ОДИН раз как потерянная заявка; минуты, которые он простоял в очереди до ухода,
 *    остаются в ожидании, потому что это время очереди уже было (движок не выделяет ожидание ушедших
 *    отдельно — см. бэклог Б-370); цена часа ожидания — цена ВРЕМЕНИ, цена потери — цена НЕСОСТОЯВШЕЙСЯ
 *    продажи, это разные вещи (модель Эрланг-А: c_w·∫Lq + c_a·ушедшие);
 *  - потери — ДИАГНОСТИКА «из чего сложились», а не ещё одна строка затрат: прибыль экономики их не
 *    вычитает второй раз (недополученная выручка в прибыли уже отсутствует — выручку приносят доехавшие).
 *
 * Цены — ОДИН список на модель (`lossPricesOf`): свои цены сети (`net.costs`: `waitPerHour`, `perLost`)
 * главнее; нет своих — цены экрана денег (цена ожидания; выручка с заявки + цена потери).
 */
export interface LossPrices {
  /** цена ЕДИНИЦЫ модельного времени ожидания одной заявки в очереди: по классу или общая `*` */
  waitPerHour: Readonly<Record<string, number>>;
  /** цена одной потерянной заявки; нет — потерянные в деньги не переведены (только счёт) */
  perLost?: number;
  /** подпись валюты */
  currency: string;
  /** откуда цены: свои цены сети или цены экрана денег */
  source: 'costs' | 'economics';
}

/** Цены экрана денег, нужные потерям (структурно — часть `EconomicsSpec`, без импорта по кругу). */
export interface EconomicsLossPriceSpec {
  costOfDelayPerUnitTime: number;
  revenuePerUnit: number;
  lostPenalty: number;
}

/** Один список цен потерь модели: свои (`net.costs`) — если задана хоть одна цена потерь, иначе — экрана денег. */
export function lossPricesOf(net: Pick<SandboxNet, 'costs'>, spec: EconomicsLossPriceSpec): LossPrices {
  const c = net.costs;
  if (c !== undefined && (Object.keys(c.waitPerHour ?? {}).length > 0 || c.perLost !== undefined)) {
    return { waitPerHour: c.waitPerHour ?? {}, ...(c.perLost !== undefined ? { perLost: c.perLost } : {}), currency: c.currency ?? '', source: 'costs' };
  }
  // ревью слияния №4: валюта — таблицы цен сети (одна на все подписи), не задана — «$»
  const cur = c?.currency !== undefined && c.currency.trim() !== '' ? c.currency : '$';
  return { waitPerHour: { '*': spec.costOfDelayPerUnitTime }, perLost: spec.revenuePerUnit + spec.lostPenalty, currency: cur, source: 'economics' };
}

export interface LossMoneyRun {
  /** стоимость ожидания в ЕДИНИЦУ модельного времени: Σ по шагам */
  wait: number;
  /** та же сумма по шагам (порядок шагов прогона) */
  byStation: Array<{ id: string; wait: number }>;
  /** упущенное с потерянных в единицу времени; null — цены потери нет */
  lost: number | null;
  /** потерянных заявок за окно (по базису) */
  lostCount: number;
  /** wait + lost (lost null → только ожидание) */
  total: number;
  /** классы без цены часа ожидания (и без общей `*`) — их ожидание не посчитано */
  missingClasses: string[];
  /** часть ушла не дождавшись при классах: их ожидание разделено по классам долей ожидания обслуженных */
  abandonSplit: boolean;
}

/**
 * Деньги потерь ОДНОЙ репликации — единственная формула (экран денег, отчёт, деньги находок, CLI).
 * Ожидание шага: база — Lq станции (интеграл очереди: ждут все, и застрявшие на горизонте, и потом ушедшие);
 * при классах Lq делится долями λ_k·Wq_k и каждая доля — по цене своего класса (ревью У12 HIGH).
 */
export function lossMoneyOfRun(
  r: Pick<RunResult, 'stations' | 'dropped' | 'dlqCount' | 'abandoned'>,
  windowLen: number,
  prices: Pick<LossPrices, 'waitPerHour' | 'perLost'>,
  basis: LossBasis = 'all',
): LossMoneyRun {
  const wait = prices.waitPerHour;
  const priceOf = (cls: string | undefined): number | undefined => (cls !== undefined && wait[cls] !== undefined ? wait[cls] : wait['*']);
  const missing = new Set<string>();
  let abandonSplit = false;
  const byStation: LossMoneyRun['byStation'] = [];
  if (Object.keys(wait).length > 0) {
    for (const m of r.stations) {
      let money = 0;
      const lq = Number.isFinite(m.Lq) ? m.Lq : 0;
      if (m.byClass !== undefined && m.byClass.length > 0) {
        const w = m.byClass.map((k) => (k.served / windowLen) * (Number.isFinite(k.Wq) ? k.Wq : 0));
        const tot = w.reduce((a, b) => a + b, 0);
        m.byClass.forEach((k, i) => {
          const p = priceOf(k.id);
          if (p === undefined) { missing.add(k.id); return; }
          money += p * (tot > 0 ? lq * (w[i]! / tot) : 0);
        });
        if ((m.abandoned ?? 0) > 0) abandonSplit = true;
      } else {
        const p = priceOf(undefined);
        if (p !== undefined) money += p * lq;
      }
      byStation.push({ id: m.id, wait: money });
    }
  }
  const waitSum = byStation.reduce((a, s) => a + s.wait, 0);
  const n = lostCount(r, basis);
  const lost = prices.perLost !== undefined ? prices.perLost * (n / windowLen) : null;
  return { wait: waitSum, byStation, lost, lostCount: n, total: waitSum + (lost ?? 0), missingClasses: [...missing], abandonSplit };
}
