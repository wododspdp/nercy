/**
 * Ф24 — юнит-экономика прогона: SLO как деньги, а не как гейт pass/fail.
 *
 * Пока SLO был жёстким порогом, оптимальная стратегия была вырожденной:
 * «минимум серверов, лишь бы прошло». Как только ожидание стоит, у стоимости
 * появляется ВНУТРЕННИЙ минимум — и решение становится настоящим.
 *
 * Три правила, выстраданные предыдущими фазами:
 * 1. Ожидание считается по ИНТЕГРАЛУ числа заявок в системе (`Lsystem·окно`), а не
 *    по завершённым ожиданиям: иначе застрявшие в очереди на горизонте бесплатны
 *    (тот же дефект, что вскрыло ревью Ф23).
 * 2. Выручку приносят только ДОЕХАВШИЕ. Иначе «никого не обслуживаем — никто не
 *    ждёт» становится самой дешёвой стратегией (анти-гейминг Ф20/Ф29).
 * 3. Потерянные заявки (отброшены + DLQ + ушли не дождавшись) — это недополученная выручка; ПОТЕРИ
 *    (ожидание в очереди + потерянные × цена) показываются отдельно, из `losses.ts` (Б-2).
 */
import { payroll } from './payroll.js';
import { lostCount, lossMoneyOfRun, lossPricesOf, ECONOMICS_LOSS_BASIS, type LossBasis, type LossPrices } from './losses.js';
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { poolAgentCost } from './agent.js';
import { ECONOMICS_COST_KEYS, economicsCostOk, parallelWaitNote } from './findings-money.js';

export interface EconomicsSpec {
  /** цена сервера за единицу времени */
  costPerServer: number;
  /** цена слота буфера за единицу времени */
  costPerBufferSlot: number;
  /**
   * цена нахождения ОДНОЙ заявки в системе за единицу времени.
   * Считается по всему времени внутри (ожидание + обслуживание), а не по одному
   * ожиданию: так честнее относительно застрявших, и так это и меряется движком.
   */
  costOfDelayPerUnitTime: number;
  /** выручка с заявки, доехавшей до выхода */
  revenuePerUnit: number;
  /** штраф за заявку, нарушившую обещание по времени (0 — выключено) */
  slaBreachPenalty: number;
  /** обещание по времени прохода; заявки дольше него считаются нарушением */
  sloLeadTime: number;
  /** транзакционная цена одного визита на станцию — с rework брак стоит дважды */
  costPerVisit: number;
  /**
   * штраф за ПОТЕРЯННУЮ заявку (отброшена буфером или ушла в DLQ), сверх
   * недополученной выручки. Ревью Ф24 показало два рабочих чита без него:
   * при дорогом ожидании и при штрафе выше выручки душить вход выгоднее, чем
   * обслуживать (замер: +112 тыс. прибыли у сети, теряющей 2 899 заявок).
   */
  lostPenalty: number;
}

/**
 * Дефолт подобран так, чтобы экономический ответ ОТЛИЧАЛСЯ от «минимума под SLO»
 * с запасом, превышающим разброс по сидам. С прежними ценами зазор был 0.4%, а
 * разброс той же величины по 12 сидам — от −0.10% до +0.56%: вердикт «ответы
 * разные» переворачивался от смены сида (BLOCKER ревью Ф24).
 */
export const DEFAULT_ECONOMICS: EconomicsSpec = {
  costPerServer: 1,
  costPerBufferSlot: 0.1,
  costOfDelayPerUnitTime: 3,
  revenuePerUnit: 10,
  slaBreachPenalty: 5,
  sloLeadTime: 10,
  costPerVisit: 0.2,
  /**
   * Цена потери ЗАМЕРЕНА, а не выбрана: при 10 и 20 душащие вход конфигурации
   * выигрывали по прибыли (ревью нашло 17 таких), при 30 — две из трёх, при 40 —
   * ни одной. Экономический смысл: время в системе оплачивают ВСЕ заявки, поэтому
   * отсечение части потока разгружает остальных, и «уронить» обязано стоить дороже,
   * чем разгрузка, которую это приносит.
   *
   * Замер (λ=3.5, c=4, cap=3): при 10 чит давал $70 993 против $36 498 у честной;
   * при 40 — $2 521 против $36 498.
   *
   * Б-372 (24.11.2026): потерянная больше не платит штраф за срыв обещания (5). Чтобы полная цена потери на
   * учебных ценах осталась прежней (выручка 10 + 40 + 5 = 55) и замок «душение не выигрывает» держался, цена
   * потери 40 → 45: затраты учебной модели те же до копейки, сумма лишь переехала из «штрафы SLA» в «штраф
   * за потерю». При 40 без штрафа замок падал (λ=3.5, c=4, cap=3: душащая обходила честную).
   */
  lostPenalty: 45,
};

/**
 * Б-375 (решение владельца 24.11.2026): цены экрана денег — из ОДНОЙ таблицы цен в файле сети (`net.costs`,
 * ключи `ECONOMICS_COST_KEYS`). Не заданное — учебная цена (`DEFAULT_ECONOMICS`): старый файл без этих ключей
 * даёт ровно прежнюю спеку (замок `prices-b375.test.ts`).
 */
export function economicsOf(net: Pick<SandboxNet, 'costs'>): EconomicsSpec {
  const out: EconomicsSpec = { ...DEFAULT_ECONOMICS };
  const c = net.costs;
  if (c === undefined) return out;
  for (const k of ECONOMICS_COST_KEYS) {
    const v = c[k];
    // битое (собрано кодом в обход разбора) — учебная, как при разборе файла
    if (economicsCostOk(k, v)) out[k] = v;
  }
  return out;
}

export interface EconomicsResult {
  /** Σ серверов × цена × окно */
  serverCost: number;
  /** Σ слотов буфера × цена × окно */
  bufferCost: number;
  /** цена ожидания: costOfDelay × ∫L dt (включая застрявших) */
  delayCost: number;
  /** транзакционные издержки визитов (rework платит дважды) */
  visitCost: number;
  /** штрафы за нарушенные обещания — только опоздавшим (Б-372: потерянная платит потерю, не штраф) */
  penaltyCost: number;
  /** штраф за потерянные заявки сверх недополученной выручки */
  lossCost: number;
  /**
   * П3а: вызовы ИИ-агента — Σ цена вызова × проходов шага (с переделками). Ключ есть только у сети с ценой вызова
   * (`station.agent.costPerCall`): у прежних моделей объект экономики тот же. Уже внутри `totalCost`.
   */
  agentCost?: number;
  /** суммарные затраты */
  totalCost: number;
  /** выручка с доехавших */
  revenue: number;
  /** недополученная выручка с потерянных (отброшены + DLQ + ушли не дождавшись) */
  lostRevenue: number;
  /** прибыль = выручка − затраты */
  profit: number;
  /** доля заявок, нарушивших обещание (по доехавшим) */
  breachShare: number;
  /** сколько заявок доехало / потерялось за окно (среднее по репликациям) */
  served: number;
  lost: number;
  /**
   * Б-2: ПОТЕРИ за окно — одна формула для экрана денег, отчёта и денег находок (`losses.ts`):
   * ожидание в очередях шагов × цена часа ожидания + потерянные × цена потери. Цены — свои цены сети
   * (`net.costs`), если заданы, иначе цены экрана денег (цена ожидания; выручка + цена потери).
   * ДИАГНОСТИКА «из чего сложились потери»: в `totalCost`/`profit` второй раз не входит.
   */
  losses: EconomicsLosses;
}

export interface EconomicsLosses {
  /** стоимость ожидания в очередях за окно */
  wait: number;
  /** упущенное с потерянных за окно; null — цены потери нет (свои цены сети без `perLost`) */
  lost: number | null;
  /** wait + lost */
  total: number;
  /**
   * те же потери в НЕДЕЛЮ — как у денег находок и `ops run` (неделя = `net.costs.unitsPerWeek`; при своих ценах
   * без единицы — 168, как у находок); null — единица модели неизвестна
   */
  perWeek: number | null;
  /** цена одной потерянной заявки, которой посчитано */
  perLost: number | null;
  currency: string;
  source: LossPrices['source'];
  /**
   * Б-371: пометка «ожидание завышено» — только у сети с параллельными ветками (очереди веток складываются, клиент
   * ждёт один раз). Числа те же; поля нет — веток нет (бит-в-бит прежний выход).
   */
  parallelNote?: string;
}

/**
 * Деньги показываются деньгами: «41 041» читается как счётчик, «$41 041» —
 * как сумма. Все цены в спеке — тоже доллары (за единицу времени или за штуку).
 */
export function money(x: number, currency?: string): string {
  if (!Number.isFinite(x)) return '—';
  const sign = x < 0 ? '−' : '';
  // W4b (М5): подпись валюты модели (`costs.currency`, напр. ₾) — только подпись, число то же; без неё — «$», как было
  if (currency !== undefined && currency !== '' && currency !== '$') return `${sign}${Math.round(Math.abs(x)).toLocaleString('ru-RU')} ${currency}`;
  return `${sign}$${Math.round(Math.abs(x)).toLocaleString('ru-RU')}`;
}

/**
 * Ревью слияния w3-money №4: валюта ТАБЛИЦЫ ЦЕН сети (`net.costs.currency`) — одна на всех подписях денег, где цены
 * из этой таблицы (экран денег, отчёт, потери). Не задана — «$», как раньше.
 */
export function currencyOf(net: Pick<SandboxNet, 'costs'>): string {
  const c = net.costs?.currency;
  return c !== undefined && c.trim() !== '' ? c : '$';
}

/** Сумма в валюте цен потерь: «$» — как `money`, иначе «1 234 ₾». */
export function moneyIn(x: number, currency: string): string {
  if (currency === '$' || currency === '') return currency === '$' ? money(x) : (Number.isFinite(x) ? Math.round(x).toLocaleString('ru-RU') : '—');
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? '−' : ''}${Math.round(Math.abs(x)).toLocaleString('ru-RU')} ${currency}`;
}

/**
 * Б-2: строка потерь — ОДНА для экрана денег и отчёта (замок `losses-b2.test.ts`). `lost` — среднее число
 * потерянных за окно (то же, что `EconomicsResult.lost`).
 */
export function lossesText(l: EconomicsLosses, lost: number): string {
  const m = (x: number): string => moneyIn(x, l.currency);
  const n = Math.round(lost).toLocaleString('ru-RU');
  const src = l.source === 'costs' ? ' (по своим ценам сети)' : '';
  const lostPart = l.lost !== null && l.perLost !== null
    ? `потеряно ${n} заявок × ${m(l.perLost)} = ${m(l.lost)}`
    : `потеряно ${n} заявок — цены потери нет, в деньги не переведены`;
  const week = l.perWeek !== null ? ` В неделю ≈ ${m(l.perWeek)}.` : '';
  const par = l.parallelNote !== undefined ? ` ⚠ ${l.parallelNote[0]!.toUpperCase()}${l.parallelNote.slice(1)}.` : '';
  return `Потери за окно ≈ ${m(l.total)}${src} = ожидание в очередях ${m(l.wait)} + ${lostPart}.${week}${par}`;
}

/**
 * Б-371: поле пометки — только у сети с параллельными ветками. Ревью В3: и только когда ожидание в деньгах > 0 (цены
 * ожидания нет — «завышено» не про что; как защита в findings-money.ts)
 */
const parNote = (net: SandboxNet, waitMoney: number): { parallelNote?: string } => {
  if (!(waitMoney > 0)) return {};
  const t = parallelWaitNote(net);
  return t === null ? {} : { parallelNote: t };
};

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const sd = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

/**
 * В4: люди, которых добавил контур «+люди на шаг», тоже получают деньги — добавленное человеко-время (из движка) ×
 * ставка шага (без ставки — цена прибора, как в ФОТ). Без этого контур выглядел бы бесплатным усилением.
 */
export function boostCost(net: SandboxNet, r: RunResult, fallbackRate: number): number {
  let acc = 0;
  for (const rule of net.rules ?? []) {
    if (rule.react === undefined) continue;
    const added = r.rules?.find((x) => x.id === rule.id)?.addedTime ?? 0;
    const st = net.stations.find((x) => x.id === rule.react!.station);
    acc += added * (st?.rate ?? fallbackRate);
  }
  return acc;
}

/**
 * П3а: цена вызовов агента за окно — Σ по шагам с `agent.costPerCall`: цена × проходов шага (`served` движка, с
 * переделками — каждая переделка — новый вызов). Нет ни одной цены — undefined (ключа в экономике нет).
 */
export function agentCallCost(net: SandboxNet, r: RunResult): number | undefined {
  let acc: number | undefined;
  for (const st of net.stations) {
    const price = st.agent?.costPerCall;
    if (price === undefined) continue;
    acc = (acc ?? 0) + price * (r.stations.find((s) => s.id === st.id)?.served ?? 0);
  }
  // П3б: агенты пула — цена × взятых ими проходов
  const pool = poolAgentCost(net, r.resources);
  return pool === undefined ? acc : (acc ?? 0) + pool;
}

/**
 * Экономика одной репликации. Все величины — за окно наблюдения.
 * Числа берутся ТОЛЬКО из движка (инвариант проекта).
 */
export function evaluateRunEconomics(net: SandboxNet, r: RunResult, spec: EconomicsSpec, warmup = 0, lossBasis: LossBasis = ECONOMICS_LOSS_BASIS): EconomicsResult {
  const window = r.windowLen;
  const bufferSlots = net.stations.reduce((a, s) => a + (s.inputCap ?? 0), 0);

  // Д4: ФОТ — ставка × оплачиваемое время (смены, люди пула); без ставки — учебная цена прибора
  // ревью 340b150: окно прогона — [warmup, warmup + windowLen] (смены считаются по нему, не средней долей)
  const serverCost = payroll(net, window, spec.costPerServer, warmup).total + boostCost(net, r, spec.costPerServer);
  const bufferCost = bufferSlots * spec.costPerBufferSlot * window;
  // ∫L dt по всей системе: Lsystem — time-average числа заявок в системе,
  // поэтому Lsystem·окно и есть суммарное время, проведённое заявками внутри
  const delayCost = spec.costOfDelayPerUnitTime * r.Lsystem * window;
  const visits = r.stations.reduce((a, s) => a + s.served, 0);
  const visitCost = spec.costPerVisit * visits;

  // breaches считаются ВСЕГДА (даже при нулевом штрафе): breachShare — отдельная
  // диагностическая величина, и молчаливый ноль в ней вводил бы в заблуждение
  const lateArrivals = r.leadTimes.filter((lt) => lt > spec.sloLeadTime).length;
  // П6 6.1: потери — из единого источника; базис явный (по умолчанию прежний dropped+DLQ, см. losses.ts)
  const lost = lostCount(r, lossBasis);
  /**
   * Б-372 (решение владельца 24.11.2026): штраф за срыв обещания платят ТОЛЬКО ОПОЗДАВШИЕ. Потерянная заявка
   * уже стоит потерю (недополученная выручка + цена потери) — в жизни ушедшему неустойку не платят, второй
   * штраф за то же событие был двойным счётом. Защиту от «выгоднее уронить, чем опоздать» (ревью Ф24: штраф 30
   * при выручке 10) теперь держит цена потери (по умолчанию 45) и предупреждение `specWarnings`.
   * `breachShare` по-прежнему считает потерянных нарушившими обещание — это диагностика, а не деньги.
   */
  const breaches = lateArrivals + lost;
  const penaltyCost = spec.slaBreachPenalty * lateArrivals;
  const lossCost = spec.lostPenalty * lost;

  const revenue = spec.revenuePerUnit * r.departures;
  const lostRevenue = spec.revenuePerUnit * lost;
  const agentCost = agentCallCost(net, r);
  // Б-2: потери — из единого источника (ожидание в очереди + потерянные × цена), за окно
  const prices = lossPricesOf(net, spec);
  const lm = lossMoneyOfRun(r, window, prices, lossBasis);
  const upw = net.costs?.unitsPerWeek ?? (prices.source === 'costs' ? 168 : undefined);
  const losses: EconomicsLosses = {
    wait: lm.wait * window, lost: lm.lost === null ? null : lm.lost * window, total: lm.total * window,
    perWeek: upw === undefined ? null : lm.total * upw,
    perLost: prices.perLost ?? null, currency: prices.currency, source: prices.source,
    ...parNote(net, lm.wait),
  };
  const totalCost = serverCost + bufferCost + delayCost + visitCost + penaltyCost + lossCost + (agentCost ?? 0);

  return {
    serverCost,
    bufferCost,
    delayCost,
    visitCost,
    penaltyCost,
    lossCost,
    ...(agentCost !== undefined ? { agentCost } : {}),
    totalCost,
    revenue,
    lostRevenue,
    profit: revenue - totalCost,
    // доля от ВСЕХ заявок, чья судьба известна (доехавшие + потерянные), а не от одних доехавших
    breachShare: r.leadTimes.length + lost > 0 ? breaches / (r.leadTimes.length + lost) : 0,
    served: r.departures,
    lost,
    losses,
  };
}

/** Экономика прогона: среднее по репликациям (как остальные метрики конструктора). */
export function evaluateEconomics(net: SandboxNet, reps: RunResult[], spec: EconomicsSpec, warmup = 0, lossBasis: LossBasis = ECONOMICS_LOSS_BASIS): EconomicsResult {
  const each = reps.map((r) => evaluateRunEconomics(net, r, spec, warmup, lossBasis));
  const avg = (pick: (e: EconomicsResult) => number): number => mean(each.map(pick));
  return {
    serverCost: avg((e) => e.serverCost),
    bufferCost: avg((e) => e.bufferCost),
    delayCost: avg((e) => e.delayCost),
    visitCost: avg((e) => e.visitCost),
    penaltyCost: avg((e) => e.penaltyCost),
    lossCost: avg((e) => e.lossCost),
    ...(each.some((e) => e.agentCost !== undefined) ? { agentCost: avg((e) => e.agentCost ?? 0) } : {}),
    totalCost: avg((e) => e.totalCost),
    revenue: avg((e) => e.revenue),
    lostRevenue: avg((e) => e.lostRevenue),
    profit: avg((e) => e.profit),
    breachShare: avg((e) => e.breachShare),
    served: avg((e) => e.served),
    lost: avg((e) => e.lost),
    losses: {
      wait: avg((e) => e.losses.wait),
      lost: each.length > 0 && each[0]!.losses.lost !== null ? avg((e) => e.losses.lost ?? 0) : null,
      total: avg((e) => e.losses.total),
      perWeek: each.length > 0 && each[0]!.losses.perWeek !== null ? avg((e) => e.losses.perWeek ?? 0) : null,
      perLost: each[0]?.losses.perLost ?? lossPricesOf(net, spec).perLost ?? null,
      currency: each[0]?.losses.currency ?? lossPricesOf(net, spec).currency,
      source: each[0]?.losses.source ?? lossPricesOf(net, spec).source,
      ...parNote(net, avg((e) => e.losses.wait)),
    },
  };
}

/* ───────────────────── U-кривая: перебор конфигураций ───────────────────── */

export interface CostCurvePoint {
  /** число серверов на исследуемой станции */
  servers: number;
  economics: EconomicsResult;
  /** SD прибыли между репликациями — без неё нельзя судить о значимости разницы */
  profitSd: number;
  /** прибыль по КАЖДОЙ репликации: нужна для парной разности (CRN) */
  profitPerRep: number[];
  /** загрузка станции в этой конфигурации */
  rho: number;
  leadP95: number;
  /** доля потерянных заявок */
  lossShare: number;
  /**
   * Проходит ли обещание. Кроме p95 требуется, чтобы поток НЕ резали:
   * `leadP95` считается по доехавшим, поэтому один сервер с крошечным буфером
   * «выполняет обещание», роняя две трети заявок (ревью Ф24, H-2). Это тот же
   * чит, против которого в челленджах Ф20 стоит условие `dropped = 0`.
   */
  meetsSlo: boolean;
}

/** Порог потерь, выше которого «обещание выполнено» не засчитывается. */
export const MAX_LOSS_SHARE = 0.01;

export interface CostCurve {
  stationId: string;
  points: CostCurvePoint[];
  /** конфигурация с минимальными ЗАТРАТАМИ */
  cheapest: CostCurvePoint | null;
  /** конфигурация с максимальной ПРИБЫЛЬЮ */
  mostProfitable: CostCurvePoint | null;
  /** минимум серверов, при котором обещание выполняется — старая стратегия */
  minServersMeetingSlo: CostCurvePoint | null;
  /**
   * Меняют ли деньги ответ — со ЗНАЧИМОСТЬЮ, а не «да/нет».
   *
   * Прежний булев вердикт был артефактом сида: на дефолтных ценах зазор прибыли
   * составлял 0.4%, а разброс той же величины по 12 сидам — от −0.10% до +0.56%,
   * и вердикт переворачивался (BLOCKER ревью Ф24). Теперь разница сравнивается
   * с шумом: если она в пределах ±2 SE, честно говорится «различие не значимо».
   */
  verdict: {
    kind: 'money-wins' | 'same-answer' | 'not-significant';
    /** прибыль оптимума минус прибыль «минимума под SLO» */
    profitGap: number;
    /** SE разницы по репликациям */
    profitGapSe: number;
    text: string;
  };
  /** оставлено для совместимости: true только когда различие ЗНАЧИМО */
  moneyChangesAnswer: boolean;
}

/**
 * Гоняет сеть при разном числе серверов на одной станции и считает деньги.
 * Это и есть запрошенный «поиск баланса глазами»: слева дорого от ожидания,
 * справа дорого от простаивающей мощности, минимум — внутри.
 *
 * `runOne` передаётся снаружи (стор гоняет через свой чанкованный прогон),
 * чтобы модуль остался чистым и тестируемым без воркеров.
 */
export function buildCostCurve(
  net: SandboxNet,
  stationId: string,
  serversRange: number[],
  spec: EconomicsSpec,
  runOne: (variant: SandboxNet) => RunResult[],
  warmup = 0,
): CostCurve {
  if (serversRange.length === 0) throw new Error('buildCostCurve: пустой диапазон серверов');
  if (!net.stations.some((s) => s.id === stationId)) {
    throw new Error(`buildCostCurve: станции «${stationId}» нет в сети`);
  }
  const points: CostCurvePoint[] = [];
  for (const c of serversRange) {
    if (!(Number.isInteger(c) && c >= 1)) throw new Error(`buildCostCurve: число серверов ${c} — не целое ≥1`);
    const variant: SandboxNet = {
      ...net,
      stations: net.stations.map((s) => (s.id === stationId ? { ...s, servers: c } : s)),
    };
    const reps = runOne(variant);
    const economics = evaluateEconomics(variant, reps, spec, warmup);
    const perRepProfit = reps.map((r) => evaluateRunEconomics(variant, r, spec, warmup).profit);
    const rho = mean(reps.map((r) => r.stations.find((s) => s.id === stationId)?.rho ?? 0));
    const leadP95 = mean(reps.map((r) => r.leadP95));
    const arrivals = reps.reduce((a, r) => a + r.arrivals, 0);
    const lostTotal = reps.reduce((a, r) => a + lostCount(r, ECONOMICS_LOSS_BASIS), 0);
    const lossShare = arrivals > 0 ? lostTotal / arrivals : 0;
    points.push({
      servers: c,
      economics,
      profitSd: sd(perRepProfit),
      profitPerRep: perRepProfit,
      rho,
      leadP95,
      lossShare,
      meetsSlo: leadP95 <= spec.sloLeadTime && lossShare <= MAX_LOSS_SHARE,
    });
  }
  const pick = (better: (a: CostCurvePoint, b: CostCurvePoint) => boolean): CostCurvePoint | null =>
    points.reduce<CostCurvePoint | null>((best, p) => (best === null || better(p, best) ? p : best), null);

  const cheapest = pick((a, b) => a.economics.totalCost < b.economics.totalCost);
  const mostProfitable = pick((a, b) => a.economics.profit > b.economics.profit);
  const meeting = points.filter((p) => p.meetsSlo);
  const minServersMeetingSlo = meeting.length > 0 ? meeting.reduce((a, b) => (a.servers <= b.servers ? a : b)) : null;

  const verdict = buildVerdict(mostProfitable, minServersMeetingSlo);
  return {
    stationId,
    points,
    cheapest,
    mostProfitable,
    minServersMeetingSlo,
    verdict,
    moneyChangesAnswer: verdict.kind === 'money-wins',
  };
}

function buildVerdict(best: CostCurvePoint | null, minSlo: CostCurvePoint | null): CostCurve['verdict'] {
  if (best === null || minSlo === null) {
    return { kind: 'not-significant', profitGap: 0, profitGapSe: 0, text: 'Не с чем сравнивать: ни одна конфигурация не выполняет обещание без потерь.' };
  }
  const gap = best.economics.profit - minSlo.economics.profit;
  /**
   * SE считается по ПАРНЫМ разностям (CRN): точки кривой прогоняются на одних и
   * тех же сидах, поэтому сравнивать надо разности по репликации, а не два
   * независимых средних.
   *
   * Ревью нашло здесь два дефекта сразу. Во-первых, делителем было число ТОЧЕК
   * КРИВОЙ вместо числа репликаций: добавление конфигураций, не несущих никакой
   * информации об этой паре, «доказывало» значимость — на одних и тех же данных
   * вердикт переворачивался с «не значимо» (2 точки) на «деньги победили»
   * (10 точек). Во-вторых, при росте R правильный SE обязан падать (÷√R),
   * а тот SE РОС — и совет «добавь репликаций» доказуемо не работал.
   */
  const pairs = Math.min(best.profitPerRep.length, minSlo.profitPerRep.length);
  const diffs = Array.from({ length: pairs }, (_, i) => best.profitPerRep[i]! - minSlo.profitPerRep[i]!);
  const se = pairs > 1 ? sd(diffs) / Math.sqrt(pairs) : 0;
  if (best.servers === minSlo.servers) {
    return {
      kind: 'same-answer',
      profitGap: 0,
      profitGapSe: se,
      text: 'Деньги и гейт указывают на одну конфигурацию — на этих ценах экономика ничего не меняет.',
    };
  }
  if (gap <= 2 * se) {
    return {
      kind: 'not-significant',
      profitGap: gap,
      profitGapSe: se,
      text: `Разница в прибыли (${Math.round(gap)}) НЕ значима на этих репликациях: она в пределах шума (2·SE = ${Math.round(2 * se)}). Вывод «деньги меняют ответ» пока не доказан — добавь репликаций или разведи цены.`,
    };
  }
  return {
    kind: 'money-wins',
    profitGap: gap,
    profitGapSe: se,
    text: `Деньги меняют ответ: c=${best.servers} прибыльнее «минимума под обещание» c=${minSlo.servers} на ${Math.round(gap)} (2·SE = ${Math.round(2 * se)}). «Минимум, лишь бы прошло» дешевле по железу, но дороже по деньгам — ожидание платит каждая заявка, а не только нарушители.`,
  };
}

/**
 * Предупреждения о самих ЦЕНАХ, а не о конфигурации.
 *
 * Ревью Ф24 показало режим, где рационально ронять заявки: обещание недостижимо
 * (slo=2 при фактическом времени в системе ≈5) и потеря стоит дёшево. Это не дефект
 * модели — в жизни так бывает (овербукинг). Дефектом было бы МОЛЧАНИЕ: тренажёр
 * учил бы душить вход, не сказав, что это следствие абсурдных цен.
 *
 * Замер, на котором построен порог: при slo=2 и lostPenalty=10 душащая конфигурация
 * давала −49 105 против −65 994 у честной; при lostPenalty ≥ 30 или при выполнимом
 * обещании (slo ≥ 5) честная выигрывает всегда.
 */
export function specWarnings(
  spec: EconomicsSpec,
  observed: { meanLeadTime: number; anyMeetsSlo: boolean; tailLeadTime?: number },
): string[] {
  const out: string[] = [];
  /**
   * Порог считается по ХВОСТУ (p95), а не по медиане. Ревью показало 17 конфигураций
   * на дефолтных ценах, где душить вход выгоднее, и предупреждение молчало: гард
   * сравнивал цену потери с `costOfDelay · p50 ≈ 4.7`, тогда как заявки, из-за
   * которых чит и выигрывает, сидят в хвосте. Платит система хвостом — значит и
   * мерить надо хвостом.
   */
  const serveTime = observed.tailLeadTime ?? observed.meanLeadTime;
  if (!observed.anyMeetsSlo) {
    out.push(
      /**
       * Судим по ХВОСТУ (p95) — значит и показываем хвост. Пока в текст шла медиана,
       * предупреждение противоречило само себе: «обещание ≤10 недостижимо, фактическое
       * время ≈3.9», и читатель делал вывод, что модель сломана (ревью Ф41, M-18).
       */
      `Обещание ≤${spec.sloLeadTime} недостижимо ни одной конфигурацией: время в системе у ХВОСТА (p95) ≈${serveTime.toFixed(1)}` +
        (observed.tailLeadTime !== undefined ? ` при медиане ≈${observed.meanLeadTime.toFixed(1)}` : '') + '. ' +
        'Пока обещание невыполнимо, штраф платят все, и экономика начинает советовать отказывать клиентам.',
    );
  }
  // Б-372: потерянная штраф за срыв не платит; обслуженная в хвосте платит его, если хвост длиннее обещания
  const costOfLosing = spec.lostPenalty + spec.revenuePerUnit;
  const costOfServing = spec.costOfDelayPerUnitTime * serveTime + spec.costPerVisit + (serveTime > spec.sloLeadTime ? spec.slaBreachPenalty : 0);
  if (costOfLosing < costOfServing) {
    out.push(
      `При этих ценах ронять заявку ($${costOfLosing.toFixed(1)}) дешевле, чем обслуживать её в хвосте ` +
        `($${costOfServing.toFixed(1)} при времени в системе ${serveTime.toFixed(1)}): модель будет поощрять отказы. ` +
        'Так бывает и в жизни (овербукинг), но если это не задумано — поднимай цену потери.',
    );
  }
  return out;
}

/**
 * Проверка кривой на «выгодную деградацию»: есть ли конфигурация, которая
 * зарабатывает больше, ТЕРЯЯ заметную долю потока.
 *
 * Ревью нашло 17 таких на дефолтных ценах — и все они молчаливо рекомендовались,
 * потому что гард по потерям стоял только на `meetsSlo`, а `mostProfitable`
 * выбирался по всем точкам подряд. Корень экономический: время в системе платят
 * ВСЕ заявки, поэтому отсечение части потока снимает очередь у остальных
 * (классическая экстерналия) — модель имеет право так считать, но обязана
 * сказать это вслух.
 */
export function degradationWarning(curve: CostCurve): string | null {
  const best = curve.mostProfitable;
  if (!best || best.lossShare <= MAX_LOSS_SHARE) return null;
  const clean = curve.points.filter((p) => p.lossShare <= MAX_LOSS_SHARE);
  const bestClean = clean.length > 0 ? clean.reduce((a, b) => (a.economics.profit >= b.economics.profit ? a : b)) : null;
  const gap = bestClean ? best.economics.profit - bestClean.economics.profit : 0;
  return (
    `⚠ Самая прибыльная конфигурация (c=${best.servers}) ТЕРЯЕТ ${(best.lossShare * 100).toFixed(1)}% потока` +
    (bestClean ? ` и обходит лучшую честную (c=${bestClean.servers}) на ${money(gap)}` : '') +
    '. Это не ошибка расчёта: время в системе оплачивают все заявки, поэтому отсечение части потока ' +
    'разгружает остальных. Если терять клиентов нельзя — поднимай цену потери, иначе экономика будет советовать именно это.'
  );
}

/** Разложение затрат «куда ушли деньги» — для подписи под кривой. */
export function costBreakdown(e: EconomicsResult): Array<{ label: string; value: number; share: number }> {
  const parts = [
    { label: 'ФОТ (люди по сменам)', value: e.serverCost },
    { label: 'буферы', value: e.bufferCost },
    // «время в системе», а не «ожидание»: считается по Lsystem, куда входит и
    // обслуживание (ревью Ф24, M-5) — подпись обязана совпадать с тем, что считается
    { label: 'время в системе', value: e.delayCost },
    { label: 'визиты', value: e.visitCost },
    { label: 'штрафы SLA', value: e.penaltyCost },
    // Б-2: «потери» — одно число (ожидание + потерянные, `e.losses`); здесь — только штраф сверх выручки
    { label: 'штраф за потерю (сверх выручки)', value: e.lossCost },
  ];
  const total = e.totalCost > 0 ? e.totalCost : 1;
  return parts.map((p) => ({ ...p, share: p.value / total }));
}

/** Цены экономики словами (обещание по времени — не цена, в список не входит). */
export const PRICE_LABEL: Readonly<Record<Exclude<keyof EconomicsSpec, 'sloLeadTime'>, string>> = {
  costPerServer: 'цена прибора',
  costPerBufferSlot: 'цена места в очереди',
  costOfDelayPerUnitTime: 'цена ожидания',
  revenuePerUnit: 'выручка с заявки',
  slaBreachPenalty: 'штраф за срыв обещания',
  costPerVisit: 'цена визита',
  lostPenalty: 'цена потери',
};

/**
 * Аудит этапа 0 (07.11): карточка решения считала деньги по учебным ценам тренажёра молча. Какие цены остались
 * учебными (равны DEFAULT_ECONOMICS) — предупреждение словами; все свои — null.
 */
export function trainingPricesNote(spec: EconomicsSpec): string | null {
  const keys = (Object.keys(PRICE_LABEL) as (keyof typeof PRICE_LABEL)[]).filter((k) => spec[k] === DEFAULT_ECONOMICS[k]);
  if (keys.length === 0) return null;
  if (keys.length === Object.keys(PRICE_LABEL).length) {
    return 'Цены не заданы: все суммы посчитаны по учебным ценам тренажёра — это не деньги этого бизнеса. Задай свои цены («💰 Цены сети»).';
  }
  return `Учебными (не заданными) остались: ${keys.map((k) => PRICE_LABEL[k]).join(', ')} — суммы с ними условны.`;
}
