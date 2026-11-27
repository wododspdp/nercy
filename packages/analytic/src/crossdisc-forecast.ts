/**
 * Ф44, стык 2: «ошибка прогноза становится очередью».
 * Прогноз × запасы × очереди × деньги — самый длинный причинно-следственный мост
 * в продукте.
 *
 * Цепочка, которую здесь можно посчитать СКВОЗНОЙ функцией `bridgeState`:
 *
 *   ошибка прогноза (σ_e, смещение b)
 *     → горизонт планирования = ФАКТИЧЕСКИЙ лид-тайм
 *     → лид-тайм = база + ожидание в очереди у узла пополнения (Kingman)
 *     → σ_DDLT (разброс спроса за срок поставки) — и σ СРОКА тоже растёт от очереди
 *     → страховой запас и точка перезаказа
 *     → достигнутый сервис (CSL / fill rate) и дефицит
 *     → деньги: хранение + дефицит + мощность + цена самой программы прогноза
 *
 * Четыре вещи, которые ломаются, если смотреть одной дисциплиной:
 *
 * 1. **Страховой запас считается от разброса ОШИБКИ ПРОГНОЗА, а не от разброса
 *    спроса.** Это разные величины: хороший прогноз уменьшает нужный запас, вообще
 *    не меняя самого спроса. `sigmaDDLTFromDemandSpread` в результате оставлен
 *    специально — чтобы разрыв был виден числом, а не подразумевался.
 *
 * 2. **Смещение и шум лечатся РАЗНЫМ.** Шум лечится запасом: `z·σ_e·√L`. Смещение
 *    запасом не лечится в том смысле, в каком его лечит калибровка: компенсация
 *    стоит `L·|b|` и растёт ЛИНЕЙНО по лид-тайму, тогда как компенсация шума —
 *    как `√L`. Отношение цен лечения = `√L / z` и растёт без предела. А при
 *    планировании «под прогноз» без обратной связи от факта фиксированный запас
 *    просто ПРОЕДАЕТСЯ за `SS/|b|` периодов и дальше дефицит копится линейно —
 *    см. `periodsUntilBiasExhaustsBuffer`.
 *
 * 3. **Запас против мощности.** Одну неопределённость можно гасить запасом или
 *    мощностью, и они не эквивалентны: мощность бьёт по лид-тайму, а лид-тайм
 *    входит в запас дважды — средним (линейно, вместе со смещением) и разбросом
 *    ожидания (`σ_L` умножается на СРЕДНИЙ спрос, см. докстринг `sigmaDDLT`).
 *    Что дешевле — решают цены, а не физика.
 *
 * 4. **Горизонт прогноза = лид-тайм.** Прогноз на «удобный» период даёт
 *    систематически неверную точку перезаказа: промах горизонта входит в неё
 *    членом `(H−L)·D̄`, то есть умноженным на весь спрос, а не на его разброс.
 *    Это самая дорогая из четырёх ошибок и почти всегда самая незаметная.
 *
 * Замеры, на которых стоит фаза, — в `docs/plans/phase44-forecast.md`. Всё, что
 * здесь написано словами, там подтверждено прогоном; расхождение решается в
 * пользу прогона.
 */
import { kingmanWqMultiServer } from './queues.js';
import {
  sigmaDDLT,
  safetyStock,
  zForCycleServiceLevel,
  cycleServiceLevel,
  expectedShortagePerCycle,
  fillRate,
} from './inventory.js';

/* ─────────────────────────────── вход ─────────────────────────────── */

export interface ForecastBridgeSystem {
  /** средний спрос за период */
  demandMean: number;
  /**
   * СКО САМОГО спроса за период. В запас НЕ идёт — оставлено, чтобы можно было
   * измерить цену подмены «разброс спроса» ↔ «разброс ошибки прогноза».
   */
  sigmaDemand: number;
  /** СКО ОШИБКИ прогноза на один период — именно она задаёт страховой запас */
  sigmaForecastError: number;
  /**
   * смещение прогноза за период, в единицах спроса:
   * `b > 0` — прогноз ЗАВЫШАЕТ спрос (перезапас), `b < 0` — ЗАНИЖАЕТ (дефицит).
   */
  forecastBias: number;
  /** лид-тайм БЕЗ очереди у поставщика: транспорт, приёмка, обработка */
  baseLeadTime: number;
  /** собственное СКО срока поставки (без вклада очереди) */
  sigmaLead: number;
  /** размер партии пополнения */
  orderQty: number;
  /** целевой уровень сервиса по циклам (доля циклов без дефицита) */
  targetCsl: number;
  /** узел пополнения: производительность одного прибора в заказах за период */
  supplierMu: number;
  /**
   * СТАТУС-КВО мощности узла пополнения. Нужен, чтобы «оптика склада» и «оптика
   * прогнозиста» крутили СВОЙ рычаг, а не заодно ещё и мощность: иначе их
   * переплата смешивает два разных решения и число перестаёт что-либо значить.
   * `undefined` — минимальная мощность, при которой узел вообще стационарен.
   */
  baselineServers?: number;
  /** SCV прихода заказов на узел пополнения */
  supplierCa2: number;
  /** SCV обслуживания на узле пополнения */
  supplierCs2: number;
  /**
   * горизонт, на который РЕАЛЬНО построен прогноз. `undefined` — планировщик
   * попал в горизонт точно (H = фактический лид-тайм с очередью).
   */
  forecastHorizon?: number;
  /** знает ли политика о смещении и вычитает ли его из прогноза */
  compensateBias?: boolean;
  /**
   * CV времени ожидания у поставщика: очередь не только удлиняет срок, но и делает
   * его нестабильным. Для M/M/c-подобного узла CV ожидания порядка единицы, поэтому
   * дефолт 1. Величина приближённая и вынесена в параметр СОЗНАТЕЛЬНО — выдавать
   * её за точную было бы враньём.
   */
  waitCv?: number;
}

export interface BridgePrices {
  /** цена хранения единицы за период */
  holdingPerUnitPerPeriod: number;
  /** штраф за единицу неудовлетворённого спроса */
  shortagePerUnit: number;
  /** цена одного прибора узла пополнения за период */
  capacityPerServerPerPeriod: number;
  /**
   * цена программы прогноза за период. Фактическая цена сокращения σ ошибки в
   * `f` раз считается как `P·(1/f − 1)`: убывающая отдача, вдвое лучший прогноз
   * стоит `P`, вчетверо лучший — `3P`. Линейная цена сделала бы выбор
   * вырожденно-бинарным и спрятала бы саму границу.
   */
  forecastProgramPerPeriod: number;
}

export interface BridgeLevers {
  /** число приборов на узле пополнения */
  servers: number;
  /** во сколько раз снижено σ ошибки прогноза: 1 — как есть, 0.5 — вдвое лучше */
  sigmaFactor: number;
}

export interface BridgeOptions {
  /** доступные степени улучшения прогноза */
  sigmaGrid?: readonly number[];
  maxServers?: number;
  /** доля базового лид-тайма, ниже которой ожидание считается «незаметным» */
  negligibleWaitFraction?: number;
}

const DEFAULT_SIGMA_GRID: readonly number[] = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
const DEFAULT_MAX_SERVERS = 12;
const DEFAULT_NEGLIGIBLE_WAIT = 0.05;

/* ─────────────────────────── звено «очередь» ─────────────────────────── */

export interface SupplierLoad {
  /** заказов в период на узел пополнения */
  orderRate: number;
  rho: number;
  /** среднее ожидание заказа в очереди у поставщика */
  wait: number;
}

/**
 * Загрузка узла пополнения. При ρ ≥ 1 ожидание бесконечно — возвращается
 * `Infinity`, а не выброс: перегруз это допустимая точка перебора, на которой
 * стоимость честно равна бесконечности.
 */
export function supplierLoad(sys: ForecastBridgeSystem, servers: number): SupplierLoad {
  if (!(sys.orderQty > 0)) throw new Error('supplierLoad: размер партии Q должен быть > 0');
  if (!(sys.supplierMu > 0)) throw new Error('supplierLoad: μ поставщика должно быть > 0');
  if (!Number.isInteger(servers) || servers < 1) throw new Error('supplierLoad: число приборов — целое ≥1');
  const orderRate = sys.demandMean / sys.orderQty;
  const rho = orderRate / (servers * sys.supplierMu);
  if (!(rho < 1)) return { orderRate, rho, wait: Number.POSITIVE_INFINITY };
  const wait = kingmanWqMultiServer(rho, sys.supplierCa2, sys.supplierCs2, 1 / sys.supplierMu, servers);
  return { orderRate, rho, wait };
}

/* ───────────────────────── сквозная функция моста ───────────────────────── */

export interface BridgeState {
  servers: number;
  sigmaFactor: number;
  rho: number;
  /** ожидание заказа в очереди у поставщика */
  supplierWait: number;
  /** фактический лид-тайм = база + ожидание */
  leadTime: number;
  /** горизонт, на который построен прогноз */
  horizon: number;
  /** СКО срока с учётом нестабильности очереди */
  sigmaLeadTotal: number;
  /** σ ошибки прогноза за период после применения рычага */
  sigmaErrorUsed: number;
  /** σ спроса за срок поставки — по ОШИБКЕ ПРОГНОЗА (правильно) */
  sigmaDDLT: number;
  /** то же, но по разбросу СПРОСА — распространённая подмена, оставлена для контраста */
  sigmaDDLTFromDemandSpread: number;
  /** σ, которую использовал планировщик (на СВОЁМ горизонте H) */
  sigmaDDLTPlanned: number;
  /** страховой запас, заложенный политикой */
  plannedSafetyStock: number;
  /** сколько запаса съедает (или добавляет) смещение прогноза: H·b */
  biasDrift: number;
  /** сколько запаса добавляет/съедает промах по горизонту: (H−L)·D̄ */
  horizonGap: number;
  /** ФАКТИЧЕСКИЙ буфер над средним спросом за срок поставки */
  effectiveSafetyStock: number;
  effectiveZ: number;
  cycleServiceLevel: number;
  fillRate: number;
  /** дефицит за цикл, штук */
  shortagePerCycle: number;
  /** дефицит за период, штук */
  shortagePerPeriod: number;
  holdingCost: number;
  shortageCost: number;
  capacityCost: number;
  forecastCost: number;
  totalCost: number;
}

/** Цена улучшения прогноза в `f` раз: `P·(1/f − 1)`, убывающая отдача. */
export function forecastProgramCost(pricePerPeriod: number, sigmaFactor: number): number {
  if (!(sigmaFactor > 0 && sigmaFactor <= 1)) {
    throw new Error(`forecastProgramCost: коэффициент σ должен быть в (0,1], получено ${sigmaFactor}`);
  }
  return pricePerPeriod * (1 / sigmaFactor - 1);
}

/**
 * СКВОЗНОЙ мост: от ошибки прогноза до денег, через очередь и запас.
 *
 * Обрыв цепи (ρ ≥ 1) не маскируется: возвращается состояние с бесконечной
 * стоимостью и NaN там, где величина не определена. Подставить туда правдоподобное
 * число значило бы получить конечный оптимум на перегруженной системе.
 */
export function bridgeState(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
): BridgeState {
  const load = supplierLoad(sys, levers.servers);
  const sigmaErrorUsed = sys.sigmaForecastError * levers.sigmaFactor;
  const fcCost = forecastProgramCost(prices.forecastProgramPerPeriod, levers.sigmaFactor);
  const capCost = prices.capacityPerServerPerPeriod * levers.servers;

  if (!Number.isFinite(load.wait)) {
    return {
      servers: levers.servers, sigmaFactor: levers.sigmaFactor, rho: load.rho,
      supplierWait: Number.POSITIVE_INFINITY, leadTime: Number.POSITIVE_INFINITY,
      horizon: sys.forecastHorizon ?? Number.POSITIVE_INFINITY,
      sigmaLeadTotal: Number.POSITIVE_INFINITY, sigmaErrorUsed,
      sigmaDDLT: Number.POSITIVE_INFINITY, sigmaDDLTFromDemandSpread: Number.POSITIVE_INFINITY,
      sigmaDDLTPlanned: Number.POSITIVE_INFINITY,
      plannedSafetyStock: Number.POSITIVE_INFINITY, biasDrift: NaN, horizonGap: NaN,
      effectiveSafetyStock: NaN, effectiveZ: NaN, cycleServiceLevel: NaN, fillRate: NaN,
      shortagePerCycle: NaN, shortagePerPeriod: NaN,
      holdingCost: Number.POSITIVE_INFINITY, shortageCost: Number.POSITIVE_INFINITY,
      capacityCost: capCost, forecastCost: fcCost, totalCost: Number.POSITIVE_INFINITY,
    };
  }

  const leadTime = sys.baseLeadTime + load.wait;
  const waitCv = sys.waitCv ?? 1;
  // очередь удлиняет срок И расшатывает его: оба вклада входят в σ_DDLT
  const sigmaLeadTotal = Math.sqrt(sys.sigmaLead ** 2 + (waitCv * load.wait) ** 2);
  const horizon = sys.forecastHorizon ?? leadTime;

  const sigmaReal = sigmaDDLT(leadTime, sigmaErrorUsed, sys.demandMean, sigmaLeadTotal);
  const sigmaFromDemand = sigmaDDLT(leadTime, sys.sigmaDemand, sys.demandMean, sigmaLeadTotal);
  const sigmaPlanned = sigmaDDLT(horizon, sigmaErrorUsed, sys.demandMean, sigmaLeadTotal);

  const z = zForCycleServiceLevel(sys.targetCsl);
  const biasDrift = horizon * sys.forecastBias;
  // политика, знающая о смещении, вычитает его из прогноза — то есть добавляет −H·b к запасу
  const plannedSafetyStock = safetyStock(z, sigmaPlanned) + (sys.compensateBias ? -biasDrift : 0);

  // точка перезаказа R = H·(D̄ + b) + SS; фактический средний спрос за срок = L·D̄
  const horizonGap = (horizon - leadTime) * sys.demandMean;
  const effectiveSafetyStock = horizonGap + biasDrift + plannedSafetyStock;

  const effectiveZ = effectiveSafetyStock / sigmaReal;
  const esc = expectedShortagePerCycle(effectiveSafetyStock, sigmaReal);
  const cyclesPerPeriod = sys.demandMean / sys.orderQty;
  const shortagePerPeriod = esc * cyclesPerPeriod;

  const onHand = sys.orderQty / 2 + Math.max(0, effectiveSafetyStock);
  const holdingCost = prices.holdingPerUnitPerPeriod * onHand;
  const shortageCost = prices.shortagePerUnit * shortagePerPeriod;

  return {
    servers: levers.servers,
    sigmaFactor: levers.sigmaFactor,
    rho: load.rho,
    supplierWait: load.wait,
    leadTime,
    horizon,
    sigmaLeadTotal,
    sigmaErrorUsed,
    sigmaDDLT: sigmaReal,
    sigmaDDLTFromDemandSpread: sigmaFromDemand,
    sigmaDDLTPlanned: sigmaPlanned,
    plannedSafetyStock,
    biasDrift,
    horizonGap,
    effectiveSafetyStock,
    effectiveZ,
    cycleServiceLevel: cycleServiceLevel(effectiveZ),
    fillRate: fillRate(effectiveSafetyStock, sigmaReal, sys.orderQty),
    shortagePerCycle: esc,
    shortagePerPeriod,
    holdingCost,
    shortageCost,
    capacityCost: capCost,
    forecastCost: fcCost,
    totalCost: holdingCost + shortageCost + capCost + fcCost,
  };
}

/** Суммарные затраты за период — короткая обёртка для перебора и бисекций. */
export function bridgeTotalCost(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
): number {
  return bridgeState(sys, prices, levers).totalCost;
}

/* ──────────────────── смещение против шума: разная болезнь ──────────────────── */

export interface BiasNoiseVerdict {
  /** величина «порчи» прогноза, единиц спроса за период */
  delta: number;
  costClean: number;
  /** прогноз испорчен ТОЛЬКО смещением (занижает спрос на delta) */
  costBiasOnly: number;
  /** прогноз испорчен ТОЛЬКО шумом (σ ошибки больше на delta) */
  costNoiseOnly: number;
  biasPremium: number;
  noisePremium: number;
  /** во сколько раз смещение дороже шума при одинаковой delta */
  premiumRatio: number;
  cslBiasOnly: number;
  cslNoiseOnly: number;
  /** сколько запаса нужно ДОБАВИТЬ, чтобы вернуть целевой сервис: L·delta */
  stockToCureBias: number;
  /** то же для шума: z·(σ_DDLT(σ+delta) − σ_DDLT(σ)) */
  stockToCureNoise: number;
  /** отношение «лечений» запасом; растёт как √L/z */
  cureRatio: number;
}

/**
 * Одна и та же «порча» прогноза на `delta` единиц за период — в двух видах.
 *
 * Сравнение честное по построению: испорчено ровно одно свойство за раз, второе
 * держится на чистом уровне. Если портить оба сразу, разница между болезнями
 * исчезнет из измерения — это тот самый случай, когда вход нарушает сразу
 * несколько условий и «пруф» становится ложно-зелёным.
 */
export function biasVsNoise(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
  delta: number,
): BiasNoiseVerdict {
  if (!(delta > 0)) throw new Error('biasVsNoise: delta должна быть > 0');
  const clean: ForecastBridgeSystem = { ...sys, forecastBias: 0 };
  const biased: ForecastBridgeSystem = { ...clean, forecastBias: -delta };
  const noisy: ForecastBridgeSystem = { ...clean, sigmaForecastError: sys.sigmaForecastError + delta };

  const sClean = bridgeState(clean, prices, levers);
  const sBias = bridgeState(biased, prices, levers);
  const sNoise = bridgeState(noisy, prices, levers);

  const z = zForCycleServiceLevel(sys.targetCsl);
  const stockToCureBias = sBias.horizon * delta;
  const stockToCureNoise = z * (sNoise.sigmaDDLTPlanned - sClean.sigmaDDLTPlanned);

  const biasPremium = sBias.totalCost - sClean.totalCost;
  const noisePremium = sNoise.totalCost - sClean.totalCost;

  return {
    delta,
    costClean: sClean.totalCost,
    costBiasOnly: sBias.totalCost,
    costNoiseOnly: sNoise.totalCost,
    biasPremium,
    noisePremium,
    premiumRatio: noisePremium === 0 ? Number.POSITIVE_INFINITY : biasPremium / noisePremium,
    cslBiasOnly: sBias.cycleServiceLevel,
    cslNoiseOnly: sNoise.cycleServiceLevel,
    stockToCureBias,
    stockToCureNoise,
    cureRatio: stockToCureNoise === 0 ? Number.POSITIVE_INFINITY : stockToCureBias / stockToCureNoise,
  };
}

/**
 * Смещение, которое СЪЕДАЕТ страховой запас целиком: `|b| = z·σ_план / H`.
 * При нём достигнутый CSL падает ровно до 50% — вне зависимости от того, какой
 * целевой сервис был заявлен.
 */
export function biasThatEatsSafetyStock(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
): number {
  const st = bridgeState({ ...sys, forecastBias: 0, compensateBias: false }, prices, levers);
  if (!Number.isFinite(st.horizon) || st.horizon <= 0) return Number.POSITIVE_INFINITY;
  return (zForCycleServiceLevel(sys.targetCsl) * st.sigmaDDLTPlanned) / st.horizon;
}

/**
 * Сколько периодов проживёт буфер при планировании «под прогноз» БЕЗ обратной
 * связи от факта (MRP/push): смещение не гасится, дефицит копится по `|b|` за
 * период, буфер кончается за `SS/|b|`.
 *
 * Для шума ответ другой по существу: у шума нулевое среднее, он не копится, и
 * политика с обратной связью возвращает уровень запаса к норме каждый цикл.
 * `Infinity` при `b = 0` — не «очень долго», а «этот механизм не работает».
 */
export function periodsUntilBiasExhaustsBuffer(ss: number, biasPerPeriod: number): number {
  if (!(ss >= 0)) throw new Error('periodsUntilBiasExhaustsBuffer: запас должен быть ≥0');
  if (biasPerPeriod >= 0) return Number.POSITIVE_INFINITY;
  return ss / -biasPerPeriod;
}

/**
 * Базовый лид-тайм, на котором смещение прогноза становится ДОРОЖЕ шума той же
 * величины.
 *
 * Граница существует потому, что премии растут по-разному: смещение входит в
 * буфер как `H·b` (линейно по сроку), шум — как `z·σ_e·√H`. На коротком сроке
 * смещение дешевле шума, на длинном — дороже, и в этом весь смысл вопроса
 * «чем именно болен прогноз».
 *
 * `null`, если на всём диапазоне побеждает одна и та же болезнь: выдумывать
 * границу, которой нет, нельзя.
 */
export function leadTimeWhereBiasCostsMoreThanNoise(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
  delta: number,
  bounds: { lo: number; hi: number } = { lo: 0.1, hi: 400 },
): number | null {
  const gapAt = (lt: number): number => {
    const v = biasVsNoise({ ...sys, baseLeadTime: lt }, prices, levers, delta);
    return v.biasPremium - v.noisePremium;
  };
  const atLo = gapAt(bounds.lo);
  const atHi = gapAt(bounds.hi);
  if (!(atLo <= 0 && atHi > 0)) return null;
  let lo = bounds.lo;
  let hi = bounds.hi;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (gapAt(mid) > 0) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

/* ─────────────────────── три оптики на один вопрос ─────────────────────── */

export type BridgeLens = 'stock' | 'forecast' | 'capacity' | 'money';

export interface LensChoice {
  lens: BridgeLens;
  levers: BridgeLevers;
  state: BridgeState;
}

export interface BridgeVerdict {
  byStock: LensChoice;
  byForecast: LensChoice;
  byCapacity: LensChoice | null;
  byMoney: LensChoice;
  /** переплата однодисциплинарной оптики, % от оптимума */
  costOfStockLens: number;
  costOfForecastLens: number;
  costOfCapacityLens: number | null;
  closest: BridgeLens;
}

/** Минимальное число приборов, при котором узел пополнения вообще стационарен. */
export function minFeasibleServers(sys: ForecastBridgeSystem, maxServers = DEFAULT_MAX_SERVERS): number | null {
  for (let c = 1; c <= maxServers; c++) if (supplierLoad(sys, c).rho < 1) return c;
  return null;
}

/** Мощность «как есть»: явный статус-кво либо минимально работоспособная. */
export function baselineServersOf(sys: ForecastBridgeSystem, maxServers = DEFAULT_MAX_SERVERS): number | null {
  if (sys.baselineServers !== undefined) {
    if (!Number.isInteger(sys.baselineServers) || sys.baselineServers < 1) {
      throw new Error('baselineServersOf: baselineServers — целое ≥1');
    }
    return sys.baselineServers;
  }
  return minFeasibleServers(sys, maxServers);
}

/**
 * ОПТИКА СКЛАДА: «мощность не мой предмет, куплю запас». Прогноз как есть,
 * мощность — статус-кво; единственный ответ на любую неопределённость —
 * страховой запас.
 */
export function leversByStockLens(sys: ForecastBridgeSystem, opts: BridgeOptions = {}): BridgeLevers | null {
  const c = baselineServersOf(sys, opts.maxServers ?? DEFAULT_MAX_SERVERS);
  return c === null ? null : { servers: c, sigmaFactor: 1 };
}

/**
 * ОПТИКА ПРОГНОЗИСТА: «любая проблема — от плохого прогноза». Берёт лучший
 * доступный прогноз, не глядя на его цену и не трогая мощность.
 */
export function leversByForecastLens(sys: ForecastBridgeSystem, opts: BridgeOptions = {}): BridgeLevers | null {
  const c = baselineServersOf(sys, opts.maxServers ?? DEFAULT_MAX_SERVERS);
  if (c === null) return null;
  const grid = opts.sigmaGrid ?? DEFAULT_SIGMA_GRID;
  let best = grid[0]!;
  for (const f of grid) if (f < best) best = f;
  return { servers: c, sigmaFactor: best };
}

/**
 * ОПТИКА ОЧЕРЕДЕЙ: «уберите ожидание». Ставит столько приборов, чтобы ожидание
 * стало пренебрежимым по сравнению с базовым сроком, прогноз не трогает.
 * `null`, если порог недостижим в пределах `maxServers` — вернуть край перебора
 * значило бы выдать границу за ответ.
 */
export function leversByCapacityLens(sys: ForecastBridgeSystem, opts: BridgeOptions = {}): BridgeLevers | null {
  const maxServers = opts.maxServers ?? DEFAULT_MAX_SERVERS;
  const frac = opts.negligibleWaitFraction ?? DEFAULT_NEGLIGIBLE_WAIT;
  const target = frac * sys.baseLeadTime;
  // проверка порога вынесена ОТДЕЛЬНЫМ условием: приписать её конъюнктом к
  // `wait <= target` значило бы завести проверку, которую нельзя нарушить в
  // одиночку, и получить мутанта, переживающего любой тест
  if (!Number.isFinite(target)) throw new Error('leversByCapacityLens: базовый лид-тайм должен быть конечным');
  for (let c = 1; c <= maxServers; c++) {
    // `rho < 1` тут НЕ нужен: при ρ ≥ 1 ожидание равно Infinity и порог не проходит
    if (supplierLoad(sys, c).wait <= target) return { servers: c, sigmaFactor: 1 };
  }
  return null;
}

/** ОПТИКА ДЕНЕГ (эталон): полный перебор обоих рычагов. */
export function leversByMoney(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  opts: BridgeOptions = {},
): BridgeLevers | null {
  const maxServers = opts.maxServers ?? DEFAULT_MAX_SERVERS;
  const grid = opts.sigmaGrid ?? DEFAULT_SIGMA_GRID;
  let best: BridgeLevers | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let c = 1; c <= maxServers; c++) {
    for (const f of grid) {
      const cost = bridgeTotalCost(sys, prices, { servers: c, sigmaFactor: f });
      if (cost < bestCost) { bestCost = cost; best = { servers: c, sigmaFactor: f }; }
    }
  }
  return best;
}

/** Все ответы сразу и цена каждой однодисциплинарной оптики. */
export function bridgeThreeWays(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  opts: BridgeOptions = {},
): BridgeVerdict | null {
  const lStock = leversByStockLens(sys, opts);
  const lFore = leversByForecastLens(sys, opts);
  const lCap = leversByCapacityLens(sys, opts);
  const lMoney = leversByMoney(sys, prices, opts);
  // эталон не построился — сравнивать не с чем
  if (lMoney === null) return null;
  // сужение типа; сработать в одиночку не может: обе оптики берут мощность из
  // `baselineServersOf`, и если её нет, то и `lMoney` уже был null
  if (lStock === null || lFore === null) return null;

  const mk = (lens: BridgeLens, lv: BridgeLevers): LensChoice => ({ lens, levers: lv, state: bridgeState(sys, prices, lv) });
  const byMoney = mk('money', lMoney);
  const byStock = mk('stock', lStock);
  const byForecast = mk('forecast', lFore);
  const byCapacity = lCap === null ? null : mk('capacity', lCap);

  const opt = byMoney.state.totalCost;
  // `opt` здесь всегда конечен: `leversByMoney` возвращает null, если конечной
  // стоимости не нашлось вовсе. Остаётся защита от деления на ноль
  const rel = (c: LensChoice): number => {
    if (!(Math.abs(opt) > 0)) return Number.POSITIVE_INFINITY;
    return ((c.state.totalCost - opt) / Math.abs(opt)) * 100;
  };
  const costS = rel(byStock);
  const costF = rel(byForecast);
  const costC = byCapacity === null ? null : rel(byCapacity);

  let closest: BridgeLens = costS <= costF ? 'stock' : 'forecast';
  let bestVal = Math.min(costS, costF);
  if (costC !== null && costC < bestVal) { closest = 'capacity'; bestVal = costC; }

  return {
    byStock, byForecast, byCapacity, byMoney,
    costOfStockLens: costS, costOfForecastLens: costF, costOfCapacityLens: costC,
    closest,
  };
}

/* ────────────────── граница «улучшать прогноз ⟷ держать запас» ────────────────── */

export interface ForecastVsStockVerdict {
  /** затраты при «просто держим запас» (прогноз как есть) */
  costHoldStock: number;
  /** затраты при «платим за прогноз и держим меньше» */
  costImproveForecast: number;
  /** выгода от улучшения прогноза ДО вычета его цены */
  grossSaving: number;
  priceOfForecast: number;
  netSaving: number;
  winner: 'forecast' | 'stock';
  /**
   * цена программы прогноза, при которой оба варианта равны. Выше неё выгоднее
   * запас, ниже — прогноз. Это и есть искомая граница, и она — про ЦЕНЫ.
   */
  breakEvenPrice: number;
}

/**
 * Прямое сравнение двух рычагов при фиксированной мощности: держать запас как
 * есть либо заплатить за прогноз и держать меньше.
 *
 * `breakEvenPrice` считается не бисекцией, а из определения цены программы:
 * `grossSaving = P*·(1/f − 1)`. Независимый маршрут — бисекция в
 * `forecastPriceWhereForecastLensBecomesWrong`; сверка двух маршрутов и есть
 * защита от циркулярности.
 */
export function forecastVsStock(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  servers: number,
  sigmaFactor: number,
): ForecastVsStockVerdict {
  const zero: BridgePrices = { ...prices, forecastProgramPerPeriod: 0 };
  const base = bridgeTotalCost(sys, zero, { servers, sigmaFactor: 1 });
  const improvedGross = bridgeTotalCost(sys, zero, { servers, sigmaFactor });
  const grossSaving = base - improvedGross;
  const priceOfForecast = forecastProgramCost(prices.forecastProgramPerPeriod, sigmaFactor);
  const netSaving = grossSaving - priceOfForecast;
  const mult = 1 / sigmaFactor - 1;
  return {
    costHoldStock: base,
    costImproveForecast: improvedGross + priceOfForecast,
    grossSaving,
    priceOfForecast,
    netSaving,
    winner: netSaving > 0 ? 'forecast' : 'stock',
    breakEvenPrice: mult === 0 ? Number.POSITIVE_INFINITY : grossSaving / mult,
  };
}

/**
 * Цена программы прогноза, на которой «улучшать прогноз» и «держать запас»
 * сравниваются ровно. НЕЗАВИСИМЫЙ маршрут к `breakEvenPrice`: там ответ выводится
 * из определения цены, здесь — бисекцией по знаку чистой выгоды. Два маршрута к
 * одному числу и есть защита от циркулярности; проверять формулу той же формулой
 * бессмысленно.
 *
 * `null`, если на всём диапазоне побеждает один и тот же рычаг.
 */
export function forecastPriceWhereStockBeatsForecast(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  servers: number,
  sigmaFactor: number,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 100000 },
): number | null {
  const netAt = (price: number): number =>
    forecastVsStock(sys, { ...prices, forecastProgramPerPeriod: price }, servers, sigmaFactor).netSaving;
  const atLo = netAt(bounds.lo);
  const atHi = netAt(bounds.hi);
  if (!(atLo > 0 && atHi <= 0)) return null;
  let lo = bounds.lo;
  let hi = bounds.hi;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (netAt(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Цена хранения, начиная с которой «оптика склада» перестаёт быть правой.
 *
 * Это обязательный контроль честности: правило «любую неопределённость гасим
 * запасом» не бессмысленно — оно верно ровно там, где хранение дёшево. Ниже
 * границы переплата оптики укладывается в `tolerancePct`, выше — нет.
 *
 * `null`, если оптика остаётся приемлемой (или неприемлемой) на ВСЁМ диапазоне:
 * молча вернуть край перебора значило бы выдать границу за ответ.
 */
export function holdingPriceWhereStockLensBecomesWrong(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  tolerancePct = 5,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 100 },
  opts: BridgeOptions = {},
): number | null {
  const lossAt = (h: number): number | null => {
    const v = bridgeThreeWays(sys, { ...prices, holdingPerUnitPerPeriod: h }, opts);
    return v === null ? null : v.costOfStockLens;
  };
  const atLo = lossAt(bounds.lo);
  const atHi = lossAt(bounds.hi);
  if (atLo === null || atHi === null) return null;
  if (!(atLo <= tolerancePct && atHi > tolerancePct)) return null;
  let lo = bounds.lo;
  let hi = bounds.hi;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const v = lossAt(mid);
    if (v === null) return null;
    if (v <= tolerancePct) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Базовый лид-тайм, начиная с которого улучшать прогноз выгоднее, чем держать
 * запас, при прочих равных.
 *
 * Смысл границы — междисциплинарный: ценность прогноза задаётся не качеством
 * прогноза, а ДЛИНОЙ срока пополнения, то есть очередью. `null`, если на всём
 * диапазоне побеждает один и тот же рычаг.
 */
export function leadTimeWhereForecastBeatsStock(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  servers: number,
  sigmaFactor: number,
  bounds: { lo: number; hi: number } = { lo: 0.1, hi: 400 },
): number | null {
  const netAt = (lt: number): number =>
    forecastVsStock({ ...sys, baseLeadTime: lt }, prices, servers, sigmaFactor).netSaving;
  const atLo = netAt(bounds.lo);
  const atHi = netAt(bounds.hi);
  if (!(atLo <= 0 && atHi > 0)) return null;
  let lo = bounds.lo;
  let hi = bounds.hi;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (netAt(mid) > 0) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Штраф за единицу дефицита, при котором заявленный `targetCsl` ЯВЛЯЕТСЯ
 * денежным оптимумом: `p* = h·Q / (D̄·(1−Φ(z)))`.
 *
 * Выводится из условия `d(h·SS + p·(D̄/Q)·σ·L(SS/σ))/dSS = 0` и тождества
 * `dL/dz = −(1−Φ(z))` из `inventory.ts`. Нужна не ради красоты: пока цена
 * дефицита назначена «на глаз», модель может показать, что ЗАНИЖЕННЫЙ прогноз
 * экономит деньги — и это будет правдой про заданные цены, но ложью про смысл.
 * Целевой уровень сервиса не бесплатен, он эквивалентен цене дефицита.
 */
export function shortagePriceMakingTargetCslOptimal(
  sys: ForecastBridgeSystem,
  holdingPerUnitPerPeriod: number,
): number {
  const tail = 1 - sys.targetCsl;
  if (!(tail > 0)) throw new Error('shortagePriceMakingTargetCslOptimal: targetCsl должен быть < 1');
  if (!(sys.demandMean > 0)) throw new Error('shortagePriceMakingTargetCslOptimal: спрос должен быть > 0');
  return (holdingPerUnitPerPeriod * sys.orderQty) / (sys.demandMean * tail);
}

/* ─────────────────────── цена не того горизонта ─────────────────────── */

export interface HorizonMismatch {
  horizon: number;
  /** фактический лид-тайм, на который НАДО было прогнозировать */
  leadTime: number;
  cycleServiceLevel: number;
  fillRate: number;
  effectiveSafetyStock: number;
  totalCost: number;
  /** переплата против прогноза на правильный горизонт, % */
  excessPct: number;
}

/**
 * Цена прогноза не на тот горизонт. Эталон — тот же мост с `forecastHorizon`,
 * равным фактическому лид-тайму; всё остальное держится неизменным, чтобы
 * измерялся ровно один эффект.
 */
export function horizonMismatchCost(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
  horizons: readonly number[],
): { correct: HorizonMismatch; variants: HorizonMismatch[] } {
  const ref = bridgeState({ ...sys, forecastHorizon: undefined }, prices, levers);
  const toRow = (st: BridgeState): HorizonMismatch => ({
    horizon: st.horizon,
    leadTime: st.leadTime,
    cycleServiceLevel: st.cycleServiceLevel,
    fillRate: st.fillRate,
    effectiveSafetyStock: st.effectiveSafetyStock,
    totalCost: st.totalCost,
    excessPct: ((st.totalCost - ref.totalCost) / Math.abs(ref.totalCost)) * 100,
  });
  return {
    correct: toRow(ref),
    variants: horizons.map((h) => toRow(bridgeState({ ...sys, forecastHorizon: h }, prices, levers))),
  };
}
