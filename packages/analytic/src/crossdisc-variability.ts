/**
 * Ф44, стык 2: «вариабельность». SPC × Кингман × деньги.
 *
 * Контрольная карта дала сигнал: разброс процесса вырос (cv обслуживания
 * поднялся, скажем, с 1.0 до 1.5). Один вопрос — **останавливать процесс и
 * искать причину или терпеть** — имеет три разных ответа, и расходятся они не
 * стилистически, а в деньгах.
 *
 * Три оптики:
 *  • SPC — «есть сигнал → вмешаться». Правила Western Electric честно ловят
 *    изменение, но дисциплина НИЧЕГО не говорит о цене остановки и о том, что
 *    на стабильном процессе сигнал приходит впустую раз в ARL₀ наблюдений.
 *  • ОЧЕРЕДИ — Кингман: множитель вариабельности (ca²+cs²)/2 входит в Wq
 *    линейно, поэтому cv 1.0→1.5 (SCV 1→2.25) поднимает ожидание ровно в
 *    (1+2.25)/2 = **1.625 раза**. Дисциплина точно считает, НАСКОЛЬКО стало
 *    хуже, и не говорит, что с этим делать; типовое инженерное правило («рост
 *    больше чем в полтора раза — вмешиваемся») цен не видит.
 *  • ДЕНЬГИ — сравнить стоимость остановки с накопленной за время до следующей
 *    проверки стоимостью выросшего ожидания, которое оплачивают ВСЕ заявки, и
 *    с ценой ложной остановки. Ответ появляется только здесь.
 *
 * **Главный урок, который здесь измеряется:** ратио ожидания от загрузки не
 * зависит (1.625× и на ρ=0.5, и на ρ=0.95), а ДЕНЬГИ зависят — тот же сигнал
 * стоит копейки на ненагруженном участке и разорителен на загруженном. И
 * второе: «вмешиваться на каждый сигнал» проигрывает не потому, что остановка
 * дорога, а потому, что сигнал часто ложный (ARL₀) — а вмешательство в
 * стабильный процесс само добавляет разброс (воронка Деминга, правило 2).
 *
 * Замер, на котором построена фаза (`docs/plans/phase44-variability.md`):
 * при производной цене ложной остановки (удвоение дисперсии) граница ложится
 * не на цену остановки, а на ЧАСТОТУ настоящих особых причин — оптика «сигнал
 * → стоп» права ровно тогда, когда настоящие причины приходят не реже ложных
 * тревог карты. При явно заданной (маленькой) цене ложной остановки решает уже
 * цена остановки, и граница считается в деньгах.
 */
import { kingmanWq, kingmanWqMultiServer } from './queues.js';
import { funnelVariance } from './spc.js';

/* ───────────────────────────── процесс и его ожидание ───────────────────────── */

export interface VariabilityProcess {
  /** интенсивность прихода λ */
  lambda: number;
  /** среднее время обслуживания на ОДНОМ приборе, τ */
  meanServiceTime: number;
  /** число приборов c */
  servers: number;
  /** cv межприходных интервалов ДО сигнала */
  cvArrivalBase: number;
  /** cv времени обслуживания ДО сигнала */
  cvServiceBase: number;
  /**
   * cv межприходных интервалов ПОСЛЕ сигнала — то, что показала карта.
   * Это ОЦЕНКА: если сигнал ложный, истинное cv не менялось, и терпеть ничего
   * не стоит. Ровно поэтому ниже всё умножается на P(причина реальна | сигнал).
   */
  cvArrivalNow: number;
  /** cv времени обслуживания ПОСЛЕ сигнала */
  cvServiceNow: number;
}

export interface WaitingImpact {
  rho: number;
  /** множитель вариабельности (ca²+cs²)/2 до сигнала */
  vBase: number;
  /** он же после сигнала */
  vNow: number;
  wqBase: number;
  wqNow: number;
  /** во сколько раз выросло ожидание; при wqBase=0 → Infinity (или 1, если рост нулевой) */
  wqRatio: number;
  /** прирост ожидания на ОДНУ заявку */
  deltaWq: number;
}

function checkProcess(p: VariabilityProcess): void {
  if (!(p.lambda > 0)) throw new Error('variability: λ > 0');
  if (!(p.meanServiceTime > 0)) throw new Error('variability: τ > 0');
  if (!Number.isInteger(p.servers) || p.servers < 1) throw new Error('variability: c — целое ≥ 1');
  for (const [name, v] of [
    ['cvArrivalBase', p.cvArrivalBase], ['cvServiceBase', p.cvServiceBase],
    ['cvArrivalNow', p.cvArrivalNow], ['cvServiceNow', p.cvServiceNow],
  ] as const) {
    if (!(v >= 0) || !Number.isFinite(v)) throw new Error(`variability: ${name} должен быть ≥ 0 и конечным`);
  }
}

/** Загрузка ρ = λ·τ/c. Бросает, если система нестационарна. */
export function processUtilization(p: VariabilityProcess): number {
  checkProcess(p);
  const rho = (p.lambda * p.meanServiceTime) / p.servers;
  if (rho >= 1) throw new Error(`variability: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  return rho;
}

/**
 * Ожидание при заданной паре SCV — Кингман (c=1) / Sakasegawa (c>1).
 * При c=1 многосерверная форма алгебраически совпадает с односерверной
 * (показатель √(2·2)−1 = 1), и это запинено тестом: маршрут выбран явно, чтобы
 * не делать вид, будто это две независимые проверки.
 */
function wqAt(p: VariabilityProcess, rho: number, ca2: number, cs2: number): number {
  return p.servers === 1
    ? kingmanWq(rho, ca2, cs2, p.meanServiceTime)
    : kingmanWqMultiServer(rho, ca2, cs2, p.meanServiceTime, p.servers);
}

/**
 * Насколько выросло ожидание из-за роста вариабельности.
 *
 * Ключевое наблюдение, которое здесь становится числом: `wqRatio` равен
 * отношению множителей вариабельности и НЕ зависит ни от ρ, ни от τ, ни от c —
 * а `deltaWq` (то, за что платят) зависит от них всех.
 */
export function waitingImpact(p: VariabilityProcess): WaitingImpact {
  const rho = processUtilization(p);
  const vBase = (p.cvArrivalBase ** 2 + p.cvServiceBase ** 2) / 2;
  const vNow = (p.cvArrivalNow ** 2 + p.cvServiceNow ** 2) / 2;
  const wqBase = wqAt(p, rho, p.cvArrivalBase ** 2, p.cvServiceBase ** 2);
  const wqNow = wqAt(p, rho, p.cvArrivalNow ** 2, p.cvServiceNow ** 2);
  const deltaWq = wqNow - wqBase;
  let wqRatio: number;
  if (wqBase > 0) wqRatio = wqNow / wqBase;
  else wqRatio = wqNow > 0 ? Number.POSITIVE_INFINITY : 1;
  return { rho, vBase, vNow, wqBase, wqNow, wqRatio, deltaWq };
}

/* ─────────────────────────────────── деньги ─────────────────────────────────── */

export interface VariabilityPrices {
  /** цена единицы времени ожидания для ОДНОЙ заявки */
  costOfDelayPerUnitTime: number;
  /** всё-в-одном стоимость остановки и расследования (простой + люди) */
  stopCost: number;
  /** время до следующей плановой проверки: столько живём с выросшим разбросом, если терпим */
  horizon: number;
  /** вероятность, что расследование действительно найдёт и устранит особую причину */
  fixProbability: number;
  /** доля наблюдений карты, на которых реально возникает особая причина */
  specialCauseRate: number;
  /** ARL₀ применяемого набора правил (см. `IN_CONTROL_ARL` в spc.ts) */
  arl0: number;
  /**
   * Цена ложной остановки, если её задают явно. Если не задана — считается из
   * воронки Деминга (см. `falseStopCost`), и тогда она РАСТЁТ вместе с ценой
   * ожидания, что качественно меняет вид границы.
   */
  falseStopCostOverride?: number;
}

function checkPrices(pr: VariabilityPrices): void {
  if (!(pr.costOfDelayPerUnitTime >= 0)) throw new Error('variability: цена ожидания ≥ 0');
  if (!(pr.stopCost >= 0)) throw new Error('variability: цена остановки ≥ 0');
  if (!(pr.horizon > 0)) throw new Error('variability: горизонт > 0');
  if (!(pr.fixProbability >= 0 && pr.fixProbability <= 1)) throw new Error('variability: p(починили) ∈ [0,1]');
  if (!(pr.specialCauseRate >= 0 && pr.specialCauseRate <= 1)) throw new Error('variability: частота особых причин ∈ [0,1]');
  if (!(pr.arl0 > 0)) throw new Error('variability: ARL₀ > 0');
  if (pr.falseStopCostOverride !== undefined && !(pr.falseStopCostOverride >= 0)) {
    throw new Error('variability: цена ложной остановки ≥ 0');
  }
}

/**
 * Стоимость жизни с выросшим разбросом до следующей проверки.
 * Платят ВСЕ заявки за горизонт (λ·H штук), а не только «плохие»:
 *   `costOfDelay · λ · H · ΔWq`.
 * Может быть отрицательной, если разброс УПАЛ — тогда терпеть выгодно буквально.
 */
export function excessWaitingCost(p: VariabilityProcess, pr: VariabilityPrices): number {
  checkPrices(pr);
  return pr.costOfDelayPerUnitTime * p.lambda * pr.horizon * waitingImpact(p).deltaWq;
}

/**
 * P(особая причина реальна | карта дала сигнал) — здесь и входит ARL.
 *
 * На стабильном процессе набор правил кричит в среднем раз в ARL₀ наблюдений
 * впустую, настоящие причины приходят с частотой `specialCauseRate`. Отношение
 * потоков и даёт апостериорную вероятность:
 *   `P = s / (s + 1/ARL₀)`.
 * Для четырёх правил Western Electric ARL₀ = 91.5 (замер, см. `IN_CONTROL_ARL`),
 * то есть ложная тревога приходит раз в 91.5 наблюдения — и если настоящие
 * причины реже этого, то БОЛЬШИНСТВО сигналов ложные, каким бы дорогим ни было
 * ожидание.
 */
export function posteriorRealCause(pr: VariabilityPrices): number {
  checkPrices(pr);
  const falseRate = 1 / pr.arl0;
  const denom = pr.specialCauseRate + falseRate;
  return denom > 0 ? pr.specialCauseRate / denom : 0;
}

/**
 * Цена ЛОЖНОЙ остановки. Это не только зря потраченная смена: вмешательство в
 * стабильный процесс само добавляет разброс — воронка Деминга, правило 2,
 * `funnelVariance(2, σ²) = 2σ²`. Удвоенная дисперсия обслуживания удваивает cs²,
 * поднимает множитель Кингмана и оплачивается всеми заявками до следующей
 * проверки.
 *
 * Возвращает стоимость остановки ПЛЮС наведённое ожидание. Если задан
 * `falseStopCostOverride` — берётся он (случай «остановка только смотрит и
 * ничего не крутит», tampering отсутствует).
 */
export function falseStopCost(p: VariabilityProcess, pr: VariabilityPrices): number {
  checkPrices(pr);
  if (pr.falseStopCostOverride !== undefined) return pr.falseStopCostOverride;
  const rho = processUtilization(p);
  const cs2Tampered = funnelVariance(2, p.cvServiceBase ** 2); // = 2·cs²
  const wqBase = wqAt(p, rho, p.cvArrivalBase ** 2, p.cvServiceBase ** 2);
  const wqTampered = wqAt(p, rho, p.cvArrivalBase ** 2, cs2Tampered);
  return pr.costOfDelayPerUnitTime * p.lambda * pr.horizon * (wqTampered - wqBase);
}

export type VariabilityAction = 'stop' | 'tolerate';

/**
 * Ожидаемая стоимость действия за горизонт (меньше — лучше).
 *
 *  терпеть: `P·excess`                       — если сигнал ложный, терпеть бесплатно;
 *  стоп:    `stopCost + P·(1−p_fix)·excess + (1−P)·falseStop`
 *           — платим всегда, лечим с вероятностью p_fix, а на ложной тревоге
 *             ещё и портим стабильный процесс.
 */
export function expectedCostOfAction(
  p: VariabilityProcess,
  pr: VariabilityPrices,
  action: VariabilityAction,
): number {
  const pReal = posteriorRealCause(pr);
  const excess = excessWaitingCost(p, pr);
  if (action === 'tolerate') return pReal * excess;
  return pr.stopCost + pReal * (1 - pr.fixProbability) * excess + (1 - pReal) * falseStopCost(p, pr);
}

/**
 * ПОРОГ по стоимости остановки: останавливаться выгодно, пока
 * `stopCost < P·p_fix·excess − (1−P)·falseStop`.
 *
 * От самого `pr.stopCost` величина не зависит — это граница ДЛЯ него. Порог
 * может оказаться отрицательным: тогда останавливаться невыгодно даже бесплатно,
 * потому что ожидаемый вред от вмешательства в (скорее всего) стабильный процесс
 * перевешивает ожидаемую пользу от починки.
 */
export function stopCostThreshold(p: VariabilityProcess, pr: VariabilityPrices): number {
  const pReal = posteriorRealCause(pr);
  return pReal * pr.fixProbability * excessWaitingCost(p, pr) - (1 - pReal) * falseStopCost(p, pr);
}

/* ─────────────────────────────────── оптики ─────────────────────────────────── */

export interface LensVerdict {
  action: VariabilityAction;
  /** ожидаемая стоимость этого решения за горизонт */
  expectedCost: number;
  /** число, на которое смотрела дисциплина, принимая решение */
  basis: number;
  reason: string;
}

/**
 * Оптика SPC: «сигнал на карте → вмешаться». Цен не видит вовсе, поэтому
 * `basis` здесь двоичный. Это не карикатура: правила Western Electric так и
 * формулируются — «out of control → find the assignable cause».
 */
export function lensSpc(
  p: VariabilityProcess,
  pr: VariabilityPrices,
  signalPresent = true,
): LensVerdict {
  const action: VariabilityAction = signalPresent ? 'stop' : 'tolerate';
  return {
    action,
    expectedCost: expectedCostOfAction(p, pr, action),
    basis: signalPresent ? 1 : 0,
    reason: signalPresent
      ? 'карта дала сигнал — особая причина, процесс останавливают и ищут'
      : 'сигнала нет — процесс управляем, не трогать',
  };
}

/**
 * Оптика ОЧЕРЕДЕЙ: считает, во сколько раз выросло ожидание, и вмешивается,
 * если рост превысил инженерный допуск. Точна в диагнозе и слепа к деньгам:
 * рост в 1.16 раза на дорогом участке может стоить дороже, чем рост в 3 раза
 * на дешёвом.
 */
export function lensQueueing(
  p: VariabilityProcess,
  pr: VariabilityPrices,
  maxWqGrowth = 1.5,
): LensVerdict {
  if (!(maxWqGrowth > 0)) throw new Error('variability: допуск роста ожидания > 0');
  const ratio = waitingImpact(p).wqRatio;
  const action: VariabilityAction = ratio > maxWqGrowth ? 'stop' : 'tolerate';
  return {
    action,
    expectedCost: expectedCostOfAction(p, pr, action),
    basis: ratio,
    reason: `ожидание выросло в ${ratio.toFixed(3)}× при допуске ${maxWqGrowth}×`,
  };
}

/** Оптика ДЕНЕГ: действие с меньшей ожидаемой стоимостью. */
export function lensMoney(p: VariabilityProcess, pr: VariabilityPrices): LensVerdict {
  const cStop = expectedCostOfAction(p, pr, 'stop');
  const cTol = expectedCostOfAction(p, pr, 'tolerate');
  const action: VariabilityAction = cStop < cTol ? 'stop' : 'tolerate';
  return {
    action,
    expectedCost: Math.min(cStop, cTol),
    basis: cTol - cStop,
    reason: `остановка ${cStop.toFixed(2)} против терпения ${cTol.toFixed(2)} за горизонт`,
  };
}

export interface VariabilityVerdict {
  impact: WaitingImpact;
  /** P(особая причина реальна | сигнал) */
  pRealCause: number;
  /** стоимость выросшего ожидания за горизонт, если причина реальна */
  excessCost: number;
  /** цена ложной остановки (включая наведённый разброс) */
  falseStopCost: number;
  /** граница по стоимости остановки: ниже — вмешиваться, выше — терпеть */
  stopCostThreshold: number;
  bySpc: LensVerdict;
  byQueueing: LensVerdict;
  byMoney: LensVerdict;
  /** переплата однодисциплинарной оптики в деньгах */
  regretSpc: number;
  regretQueueing: number;
  /** она же в % от стоимости оптимального решения; Infinity, если оптимум ≈ 0 */
  regretSpcPct: number;
  regretQueueingPct: number;
}

/** Все три ответа сразу и цена каждой однодисциплинарной оптики. */
export function variabilityThreeWays(
  p: VariabilityProcess,
  pr: VariabilityPrices,
  opts: { signalPresent?: boolean; maxWqGrowth?: number } = {},
): VariabilityVerdict {
  const bySpc = lensSpc(p, pr, opts.signalPresent ?? true);
  const byQueueing = lensQueueing(p, pr, opts.maxWqGrowth ?? 1.5);
  const byMoney = lensMoney(p, pr);
  const rel = (c: number): number => {
    const denom = Math.abs(byMoney.expectedCost);
    if (!(denom > 0)) return c - byMoney.expectedCost > 0 ? Number.POSITIVE_INFINITY : 0;
    return ((c - byMoney.expectedCost) / denom) * 100;
  };
  return {
    impact: waitingImpact(p),
    pRealCause: posteriorRealCause(pr),
    excessCost: excessWaitingCost(p, pr),
    falseStopCost: falseStopCost(p, pr),
    stopCostThreshold: stopCostThreshold(p, pr),
    bySpc,
    byQueueing,
    byMoney,
    regretSpc: bySpc.expectedCost - byMoney.expectedCost,
    regretQueueing: byQueueing.expectedCost - byMoney.expectedCost,
    regretSpcPct: rel(bySpc.expectedCost),
    regretQueueingPct: rel(byQueueing.expectedCost),
  };
}

/* ───────────────────── где оптика SPC перестаёт быть неправой ───────────────── */

/** Совпало ли решение оптики SPC («стоп») с денежным при данных ценах. */
function spcIsRight(p: VariabilityProcess, pr: VariabilityPrices): boolean {
  return lensMoney(p, pr).action === 'stop';
}

/**
 * При какой частоте настоящих особых причин правило «сигнал → стоп» становится
 * правым. Бисекция по `specialCauseRate`: чем чаще настоящие причины, тем выше
 * P(причина|сигнал) и тем меньше доля ложных остановок.
 *
 * `null`, если на всём диапазоне оптика по одну сторону — молчаливо вернуть
 * границу перебора значило бы выдать край за ответ.
 */
export function specialCauseRateWhereSpcLensBecomesRight(
  p: VariabilityProcess,
  pr: VariabilityPrices,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 1 },
): number | null {
  const at = (s: number): boolean => spcIsRight(p, { ...pr, specialCauseRate: s });
  if (at(bounds.lo) || !at(bounds.hi)) return null;
  let lo = bounds.lo;
  let hi = bounds.hi;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid)) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

/**
 * При какой цене ожидания правило «сигнал → стоп» становится правым.
 *
 * ⚠ Работает НЕ всегда, и это содержательный результат, а не дефект: если цена
 * ложной остановки производная (воронка Деминга), рост цены ожидания дорожает
 * ОБЕ стороны сравнения, и знак решения задаётся частотой причин, а не деньгами.
 * Тогда функция вернёт `null` — честнее, чем выдать край диапазона.
 */
export function delayPriceWhereSpcLensBecomesRight(
  p: VariabilityProcess,
  pr: VariabilityPrices,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 1e6 },
): number | null {
  const at = (d: number): boolean => spcIsRight(p, { ...pr, costOfDelayPerUnitTime: d });
  if (at(bounds.lo) || !at(bounds.hi)) return null;
  let lo = bounds.lo;
  let hi = bounds.hi;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid)) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}
