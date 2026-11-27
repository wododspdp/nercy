/**
 * Ф44, стык 1: «буфер — это запас». Очереди × запасы × деньги.
 *
 * Один вопрос — сколько мест держать перед узлом — имеет ТРИ разных ответа в
 * зависимости от того, какой дисциплиной его решать, и эти ответы расходятся
 * не на проценты, а в разы. Это и есть предмет междисциплинарности: не сумма
 * блоков, а задача, где ответ из одной оптики измеримо хуже.
 *
 * Три оптики:
 *  • ОЧЕРЕДИ — «поставь буфер, чтобы потери не превышали порога». Классическое
 *    инженерное требование, которое молчит о цене ожидания.
 *  • ЗАПАСЫ — «буфер есть страховой запас: покрой колебания за время
 *    обслуживания с заданным уровнем сервиса». Переносит логику склада на
 *    очередь и молчит о том, что заявка в буфере ждёт, а деталь на складе — нет.
 *  • ДЕНЬГИ — максимум прибыли: слот стоит за такт, отказ стоит штраф,
 *    ожидание оплачивают ВСЕ заявки, а не только отвергнутые.
 *
 * **Главный урок, который здесь измеряется:** буфер не спасает от перегрузки,
 * он превращает потери в ожидание. Выгодно это или нет — решают цены, а не
 * физика (тот же вывод, что в Ф41 про ранг интервенций).
 *
 * Замер, на котором построена фаза (`docs/plans/phase44-crossdisc.md`):
 * при дорогом ожидании оптика «очереди» теряет от 38% до 1225% прибыли и на
 * ρ=0.9 c=1 уводит систему в убыток; при дешёвом ожидании та же оптика теряет
 * 1.3–3.7%, а оптимум сдвигается ВВЕРХ. Расхождение задаётся ценами — если бы
 * оно держалось при любых ценах, это была бы ловушка, а не урок.
 */
import { mmck } from './queues.js';
import { sigmaDDLT, safetyStock, zForCycleServiceLevel } from './inventory.js';

export interface BufferPrices {
  /** выручка за обслуженную заявку */
  revenuePerUnit: number;
  /** цена одного места буфера за единицу времени */
  costPerBufferSlot: number;
  /** штраф за отвергнутую заявку */
  lostPenalty: number;
  /** цена ожидания: платит КАЖДАЯ заявка в системе за единицу времени */
  costOfDelayPerUnitTime: number;
  /** цена прибора за единицу времени */
  costPerServer: number;
}

export interface BufferSystem {
  lambda: number;
  mu: number;
  /** число приборов */
  c: number;
  /** порог потерь для инженерной оптики (доля, напр. 0.01) */
  lossTarget: number;
  /** целевой уровень сервиса для складской оптики (доля, напр. 0.95) */
  serviceTarget: number;
  /** верхняя граница перебора K; за ней ответ считается недостижимым */
  maxK?: number;
}

export interface LensAnswer {
  /** ёмкость системы K (приборы + места ожидания) */
  K: number;
  /** прибыль за единицу времени при этом K */
  profit: number;
  /** доля потерь при этом K */
  loss: number;
  /** среднее число заявок в системе */
  L: number;
}

export interface BufferVerdict {
  byQueueing: LensAnswer | null;
  byInventory: LensAnswer;
  byMoney: LensAnswer;
  /** во сколько обошлась однодисциплинарная оптика, % от оптимума */
  costOfQueueingLens: number | null;
  costOfInventoryLens: number;
  /** оптика, давшая ответ ближе всех к оптимуму */
  closest: 'queueing' | 'inventory';
}

const DEFAULT_MAX_K = 400;

/** Прибыль за единицу времени при ёмкости K. */
export function bufferProfit(sys: BufferSystem, K: number, p: BufferPrices): number {
  const r = mmck(sys.lambda, sys.mu, sys.c, K);
  const served = sys.lambda * (1 - r.pBlock);
  const lost = sys.lambda * r.pBlock;
  return (
    p.revenuePerUnit * served
    - p.costPerBufferSlot * (K - sys.c)
    - p.lostPenalty * lost
    - p.costOfDelayPerUnitTime * r.L
    - p.costPerServer * sys.c
  );
}

function answerAt(sys: BufferSystem, K: number, p: BufferPrices): LensAnswer {
  const r = mmck(sys.lambda, sys.mu, sys.c, K);
  return { K, profit: bufferProfit(sys, K, p), loss: r.pBlock, L: r.L };
}

/**
 * Оптика ОЧЕРЕДЕЙ: минимальная ёмкость, при которой потери не выше порога.
 * `null`, если порог недостижим в пределах `maxK` — это честнее, чем вернуть
 * верхнюю границу перебора и выдать её за ответ.
 */
export function capacityByQueueing(sys: BufferSystem): number | null {
  const maxK = sys.maxK ?? DEFAULT_MAX_K;
  for (let K = sys.c; K <= maxK; K++) {
    if (mmck(sys.lambda, sys.mu, sys.c, K).pBlock <= sys.lossTarget) return K;
  }
  return null;
}

/**
 * Оптика ЗАПАСОВ: ёмкость как «средний спрос за время обслуживания плюс
 * страховой запас под целевой уровень сервиса».
 *
 * Здесь сознательно воспроизводится ошибка переноса: складская формула не знает,
 * что заявка в буфере ЖДЁТ и платит за ожидание, тогда как деталь на складе
 * просто лежит. Ошибка не в арифметике — она в том, что величина, которую
 * оптимизируют, другая.
 */
export function capacityByInventory(sys: BufferSystem): number {
  const leadMean = 1 / sys.mu;
  const demandMean = sys.lambda;
  const sigmaDemand = Math.sqrt(sys.lambda); // пуассоновский поток: σ² = λ
  const sd = sigmaDDLT(leadMean, sigmaDemand, demandMean, 0);
  const ss = safetyStock(zForCycleServiceLevel(sys.serviceTarget), sd);
  return sys.c + Math.max(0, Math.ceil(demandMean * leadMean + ss));
}

/** Оптика ДЕНЕГ: ёмкость, максимизирующая прибыль. */
export function capacityByMoney(sys: BufferSystem, p: BufferPrices): number {
  const maxK = sys.maxK ?? DEFAULT_MAX_K;
  let bestK = sys.c;
  let best = -Infinity;
  for (let K = sys.c; K <= maxK; K++) {
    const pr = bufferProfit(sys, K, p);
    if (pr > best) { best = pr; bestK = K; }
  }
  return bestK;
}

/** Все три ответа сразу и цена каждой однодисциплинарной оптики. */
export function bufferThreeWays(sys: BufferSystem, p: BufferPrices): BufferVerdict {
  const kQ = capacityByQueueing(sys);
  const kI = capacityByInventory(sys);
  const kM = capacityByMoney(sys, p);

  const byMoney = answerAt(sys, kM, p);
  const byInventory = answerAt(sys, kI, p);
  const byQueueing = kQ === null ? null : answerAt(sys, kQ, p);

  const rel = (a: LensAnswer): number => {
    const denom = Math.abs(byMoney.profit);
    if (!(denom > 0)) return Infinity;
    return ((byMoney.profit - a.profit) / denom) * 100;
  };
  const costI = rel(byInventory);
  const costQ = byQueueing === null ? null : rel(byQueueing);

  return {
    byQueueing,
    byInventory,
    byMoney,
    costOfQueueingLens: costQ,
    costOfInventoryLens: costI,
    closest: costQ !== null && costQ < costI ? 'queueing' : 'inventory',
  };
}

/** Цена, по которой ищется граница применимости инженерной оптики. */
export type PriceKnob = 'costOfDelayPerUnitTime' | 'costPerBufferSlot' | 'lostPenalty';

/**
 * При каком значении цены инженерная оптика перестаёт быть верной.
 *
 * Это и есть «оправдание дисциплины»: правило «ставь буфер, пока потери выше
 * порога» не бессмысленно — оно **неявно предполагает определённое соотношение
 * цен**, и ровно при нём оптимально. Функция ищет бисекцией границу по одной
 * цене при фиксированных остальных: ниже неё потеря укладывается в допуск,
 * выше — нет.
 *
 * Возвращает `null`, если на всём диапазоне оптика остаётся по одну сторону
 * допуска: молчаливо вернуть край перебора значило бы выдать границу поиска за
 * границу применимости.
 *
 * ⚠ Замер (Ф44) поймал ошибку атрибуции в первой редакции этого модуля: там
 * граница искалась только по цене ожидания, и эффект приписывался ей одной. На
 * деле буфер платит по ДВУМ независимым каналам — за слоты (постоянно, вне
 * зависимости от занятости) и за ожидание (каждой заявкой). При нулевой цене
 * ожидания и дорогих слотах инженерная оптика теряет 154%; при бесплатных
 * слотах и дорогом ожидании — 275%. Поэтому канал задаётся параметром `knob`.
 */
export function priceWhereQueueingLensBecomesWrong(
  sys: BufferSystem,
  p: BufferPrices,
  knob: PriceKnob,
  tolerancePct = 5,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 100 },
): number | null {
  const lossAt = (value: number): number | null =>
    bufferThreeWays(sys, { ...p, [knob]: value }).costOfQueueingLens;

  const atLo = lossAt(bounds.lo);
  const atHi = lossAt(bounds.hi);
  if (atLo === null || atHi === null) return null;
  // граница существует, только если концы диапазона лежат по РАЗНЫЕ стороны допуска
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
 * Соотношение цен, при котором инженерное правило совпадает с оптимумом.
 *
 * Здесь дисциплина оправдывает себя окончательно: правило «потери ≤ порога» —
 * не суеверие, а **скрытое утверждение о ценах**. Функция перебирает цену слота
 * при заданной цене ожидания и возвращает ту, при которой ответ инженерной
 * оптики точно совпадает с денежным (или ближе всего к нему).
 *
 * Замер: при `costOfDelayPerUnitTime = 0` и цене слота около 0.02 потеря падает
 * до 0.06%, то есть правило попадает в оптимум практически точно.
 */
export function slotPriceMatchingQueueingLens(
  sys: BufferSystem,
  p: BufferPrices,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 1 },
  steps = 400,
): { slotPrice: number; lossPct: number } | null {
  const kQ = capacityByQueueing(sys);
  if (kQ === null) return null;
  let bestPrice = bounds.lo;
  let bestLoss = Infinity;
  for (let i = 0; i <= steps; i++) {
    const price = bounds.lo + ((bounds.hi - bounds.lo) * i) / steps;
    const v = bufferThreeWays(sys, { ...p, costPerBufferSlot: price });
    const loss = v.costOfQueueingLens;
    if (loss !== null && loss < bestLoss) { bestLoss = loss; bestPrice = price; }
  }
  return Number.isFinite(bestLoss) ? { slotPrice: bestPrice, lossPct: bestLoss } : null;
}
