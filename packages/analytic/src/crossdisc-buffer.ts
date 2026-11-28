/**
 * Cross-discipline case 1: "a buffer is inventory". Queues × inventory × money.
 *
 * One question — how many places to keep in front of a station — has THREE
 * different answers depending on which discipline solves it, and those answers
 * differ not by percent but by multiples. That is the point of
 * cross-discipline work: not a sum of blocks, but a problem where the answer
 * from a single lens is measurably worse.
 *
 * Three lenses:
 *  • QUEUEING — "size the buffer so that loss stays under a threshold". The
 *    classic engineering requirement, silent about the cost of waiting.
 *  • INVENTORY — "a buffer is safety stock: cover demand fluctuations over the
 *    service time at a given service level". Carries warehouse logic over to a
 *    queue and ignores that a job in a buffer waits while a part on a shelf
 *    does not.
 *  • MONEY — maximum profit: a slot costs per unit time, a rejection costs a
 *    penalty, and waiting is paid by ALL jobs, not only the rejected ones.
 *
 * **The main lesson measured here:** a buffer does not save you from overload;
 * it turns loss into waiting. Whether that pays off is decided by prices, not
 * by physics (the same conclusion as for the ranking of interventions).
 *
 * The measurement this module is built on: with expensive waiting the
 * "queueing" lens loses from 38% to 1225% of profit and at ρ=0.9, c=1 drives
 * the system into a loss; with cheap waiting the same lens loses 1.3–3.7%, and
 * the optimum shifts UP. The gap is set by prices — if it held at any prices,
 * it would be a trap, not a lesson.
 */
import { mmck } from './queues.js';
import { sigmaDDLT, safetyStock, zForCycleServiceLevel } from './inventory.js';

export interface BufferPrices {
  /** revenue per served job */
  revenuePerUnit: number;
  /** price of one buffer slot per unit time */
  costPerBufferSlot: number;
  /** penalty per rejected job */
  lostPenalty: number;
  /** price of waiting: paid by EVERY job in the system per unit time */
  costOfDelayPerUnitTime: number;
  /** price of a server per unit time */
  costPerServer: number;
}

export interface BufferSystem {
  lambda: number;
  mu: number;
  /** number of servers */
  c: number;
  /** loss threshold for the engineering lens (a share, e.g. 0.01) */
  lossTarget: number;
  /** target service level for the inventory lens (a share, e.g. 0.95) */
  serviceTarget: number;
  /** upper bound of the search over K; beyond it the answer counts as unreachable */
  maxK?: number;
}

export interface LensAnswer {
  /** system capacity K (servers + waiting places) */
  K: number;
  /** profit per unit time at this K */
  profit: number;
  /** loss share at this K */
  loss: number;
  /** mean number of jobs in the system */
  L: number;
}

export interface BufferVerdict {
  byQueueing: LensAnswer | null;
  byInventory: LensAnswer;
  byMoney: LensAnswer;
  /** what the single-discipline lens cost, % of the optimum */
  costOfQueueingLens: number | null;
  costOfInventoryLens: number;
  /** the lens whose answer is closest to the optimum */
  closest: 'queueing' | 'inventory';
}

const DEFAULT_MAX_K = 400;

/** Profit per unit time at capacity K. */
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
 * QUEUEING lens: the minimum capacity at which loss does not exceed the
 * threshold. `null` if the threshold is unreachable within `maxK` — more
 * honest than returning the search bound and passing it off as the answer.
 */
export function capacityByQueueing(sys: BufferSystem): number | null {
  const maxK = sys.maxK ?? DEFAULT_MAX_K;
  for (let K = sys.c; K <= maxK; K++) {
    if (mmck(sys.lambda, sys.mu, sys.c, K).pBlock <= sys.lossTarget) return K;
  }
  return null;
}

/**
 * INVENTORY lens: capacity as "mean demand over the service time plus safety
 * stock for the target service level".
 *
 * The transfer error is reproduced here on purpose: the warehouse formula does
 * not know that a job in the buffer WAITS and pays for waiting, whereas a part
 * in stock just sits there. The error is not in the arithmetic — the quantity
 * being optimized is a different one.
 */
export function capacityByInventory(sys: BufferSystem): number {
  const leadMean = 1 / sys.mu;
  const demandMean = sys.lambda;
  const sigmaDemand = Math.sqrt(sys.lambda); // Poisson arrivals: σ² = λ
  const sd = sigmaDDLT(leadMean, sigmaDemand, demandMean, 0);
  const ss = safetyStock(zForCycleServiceLevel(sys.serviceTarget), sd);
  return sys.c + Math.max(0, Math.ceil(demandMean * leadMean + ss));
}

/** MONEY lens: the capacity that maximizes profit. */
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

/** All three answers at once and the cost of each single-discipline lens. */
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

/** The price along which the applicability boundary of the engineering lens is searched. */
export type PriceKnob = 'costOfDelayPerUnitTime' | 'costPerBufferSlot' | 'lostPenalty';

/**
 * The price value at which the engineering lens stops being right.
 *
 * This is the "justification of the discipline": the rule "add buffer while
 * loss is above the threshold" is not meaningless — it **implicitly assumes a
 * certain price ratio**, and is optimal exactly at it. The function bisects
 * for the boundary along one price with the others fixed: below it the loss is
 * within tolerance, above it is not.
 *
 * Returns `null` if the lens stays on one side of the tolerance over the whole
 * range: silently returning the edge of the search would pass off a search
 * bound as an applicability boundary.
 *
 * ⚠ Measurement caught an attribution error in the first version of this
 * module: the boundary was searched only along the waiting price, and the
 * effect was attributed to it alone. In fact a buffer pays through TWO
 * independent channels — for slots (constantly, regardless of occupancy) and
 * for waiting (by every job). With a zero waiting price and expensive slots
 * the engineering lens loses 154%; with free slots and expensive waiting —
 * 275%. Hence the channel is selected by the `knob` parameter.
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
  // a boundary exists only if the ends of the range lie on DIFFERENT sides of the tolerance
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
 * The price ratio at which the engineering rule coincides with the optimum.
 *
 * Here the discipline justifies itself completely: the rule "loss ≤ threshold"
 * is not a superstition but a **hidden statement about prices**. The function
 * scans the slot price at a given waiting price and returns the one at which
 * the engineering lens's answer matches the money answer exactly (or comes
 * closest to it).
 *
 * Measured: at `costOfDelayPerUnitTime = 0` and a slot price around 0.02 the
 * loss drops to 0.06%, i.e. the rule hits the optimum almost exactly.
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
