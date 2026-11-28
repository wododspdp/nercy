/**
 * Inventory: safety stock, two service levels, random lead time.
 *
 * The third subject of the tool (after queues and SPC), with physics of its
 * own. In a queue a buffer is a PLACE where jobs wait; here stock is a THING
 * that costs money every day and runs out at the worst moment.
 *
 * The main conceptual gap: **CSL ≠ fill rate.** One and the same policy gives
 * a "service level of 92.1%" and a "service level of 99.75%" — depending on
 * what is called service. The first is the share of cycles without a
 * stockout, the second is the share of demand shipped from the shelf. "95%
 * service" without qualification is an ill-defined statement, and real
 * contracts break on it, not just textbook problems.
 *
 * REFERENCE: everything here is closed-form, the DES is not involved. So the
 * risk of a mismatch with the engine is zero by construction.
 */
import { normCdf } from './spc.js';
import { normInv } from './newsvendor.js';

/** Density of the standard normal φ(z). */
export function normPdf(z: number): number {
  return Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI);
}

/**
 * Standard normal loss function: `L(z) = φ(z) − z·(1−Φ(z))`.
 *
 * Meaning: the expected shortage (in units of σ) at a stock level z sigmas
 * above the mean. It is the bridge between "how often we run short" and "by
 * how much" — i.e. between CSL and fill rate.
 *
 * Three independent verification routes (anti-circularity):
 * the identity `L(−z) = L(z) + z` · the derivative `dL/dz = −(1−Φ(z))` ·
 * the closed form `L(0) = 1/√(2π) = 0.398942`.
 */
export function stdNormalLoss(z: number): number {
  if (!Number.isFinite(z)) throw new Error(`stdNormalLoss: z должно быть конечным, получено ${z}`);
  /**
   * In the far tail `φ(z)` and `z·(1−Φ(z))` are almost equal, and the direct
   * difference loses all significant digits: `L(8)` came out as −2.77e−16 — a
   * negative "expected shortage" that pushed the fill rate above one. So for
   * z ≥ 6 an asymptotic is used, with no subtraction of close quantities.
   *
   * Pitfall: the series `φ(z)·(1/z − 1/z³ + 3/z⁵)` is the expansion of the TAIL
   * `1−Φ(z)` (Mills ratio), not of the loss function. Using it here overstates
   * L by ≈z times (6.3× at z=6, 12.2× at z=12) and makes it JUMP UP at the
   * junction: L(5.99)=1.57e−10 → L(6)=9.87e−10, although L must decrease — the
   * bisection in `safetyStockForFillRate` relies on its monotonicity.
   *
   * The correct series comes from substituting the same Mills expansion into
   * L = φ − z·Q:
   * `L(z) ≈ φ(z)·(1/z² − 3/z⁴ + 15/z⁶ − 105/z⁸ + 945/z¹⁰)`.
   * Accuracy, computed by two independent routes (an erfc reference and the
   * quadrature ∫₀^∞ u·e^(−zu−u²/2) du, agreeing to 8 digits):
   *   z=6:  series 1.5637852e−10 versus exact 1.5635698e−10 → +0.0138 %
   *   z=7:  series 1.7603806e−13 versus exact 1.7603260e−13 → +0.0031 %
   *   z=8:  series 7.5503262e−17 versus exact 7.5502624e−17 → +0.0008 %
   * So the series OVERESTIMATES, and the accuracy improves with z.
   *
   * Tests must cover this branch explicitly: checks that stop at z=5
   * (monotonicity) or z=3 (value table) never reach it.
   */
  if (z >= 6) {
    const iz2 = 1 / (z * z);
    return normPdf(z) * (iz2 - 3 * iz2 ** 2 + 15 * iz2 ** 3 - 105 * iz2 ** 4 + 945 * iz2 ** 5);
  }
  return normPdf(z) - z * (1 - normCdf(z));
}

/**
 * Standard deviation of demand during lead time with a RANDOM lead time:
 * `σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²)`.
 *
 * The second term is the one people forget. At D̄=100/day, σ_D=20, L̄=9, σ_L=3
 * it gives 90 000 versus 3 600 for the first: ignoring the spread of the LEAD
 * TIME understates the safety stock 5.1 times. The reason is visible in the
 * formula — σ_L is multiplied by the mean demand, which is usually much larger
 * than its own spread.
 */
export function sigmaDDLT(leadMean: number, sigmaDemand: number, demandMean: number, sigmaLead = 0): number {
  if (!(leadMean >= 0) || !(sigmaDemand >= 0) || !(sigmaLead >= 0)) {
    throw new Error('sigmaDDLT: L̄, σ_D и σ_L должны быть ≥0');
  }
  if (!Number.isFinite(demandMean)) throw new Error('sigmaDDLT: D̄ должно быть конечным');
  return Math.sqrt(leadMean * sigmaDemand * sigmaDemand + demandMean * demandMean * sigmaLead * sigmaLead);
}

/** Safety stock for a given z: `SS = z·σ_DDLT`. */
export function safetyStock(z: number, sigma: number): number {
  if (!(sigma >= 0)) throw new Error('safetyStock: σ_DDLT должно быть ≥0');
  return z * sigma;
}

/**
 * CYCLE service level: the share of replenishment cycles without a stockout.
 * Counts EVENTS ("ran short at least once"), not quantity.
 */
export function cycleServiceLevel(z: number): number {
  return normCdf(z);
}

/** Inverse of CSL: how many sigmas are needed for the share of stockout-free cycles to be `csl`. */
export function zForCycleServiceLevel(csl: number): number {
  if (!(csl > 0 && csl < 1)) throw new Error(`zForCycleServiceLevel: CSL должен быть в (0,1), получено ${csl}`);
  return normInv(csl);
}

/** Expected shortage per cycle (in units): `ESC = σ_DDLT·L(z)`. */
export function expectedShortagePerCycle(ss: number, sigma: number): number {
  if (!(sigma > 0)) return Math.max(0, -ss);
  return sigma * stdNormalLoss(ss / sigma);
}

/**
 * VOLUME service level: the share of demand shipped immediately.
 * `fill rate = 1 − σ_DDLT·L(z)/Q`.
 *
 * It is almost always HIGHER than CSL, and the gap grows with the lot size Q:
 * a rare stockout at the end of a long cycle spoils the "share of cycles"
 * entirely and the "share of demand" only slightly. That is why the argument
 * "is our service 92 or 99.75" is not about facts but about the definition.
 */
export function fillRate(ss: number, sigma: number, orderQty: number): number {
  if (!(orderQty > 0)) throw new Error('fillRate: размер заказа Q должен быть > 0');
  return 1 - expectedShortagePerCycle(ss, sigma) / orderQty;
}

/**
 * Inverse of the fill rate — by bisection, since there is no closed form: L(z)
 * decreases monotonically, so the root is unique.
 *
 * The search bounds are widened downwards DELIBERATELY: the required fill rate
 * may be reachable with a NEGATIVE safety stock (with a large lot the shortage
 * is spread over a large volume), and clamping at zero would misstate the
 * minimum stock needed.
 */
export function safetyStockForFillRate(target: number, sigma: number, orderQty: number): number {
  if (!(target > 0 && target < 1)) throw new Error(`safetyStockForFillRate: цель должна быть в (0,1), получено ${target}`);
  if (!(orderQty > 0)) throw new Error('safetyStockForFillRate: размер заказа Q должен быть > 0');
  if (!(sigma > 0)) return 0;
  /**
   * The bounds are WIDENED, not fixed: with a large lot the required fill rate
   * is reached at a strongly negative stock, and a hard ±10σ returned the bound
   * itself as the "minimum" (target=0.95, Q=200000 → −7071 was returned while
   * the actual answer is ≈ −10000). Silently returning the search bound is the
   * same as misstating the minimum stock needed.
   */
  let lo = -10 * sigma;
  let hi = 10 * sigma;
  for (let k = 0; k < 60 && fillRate(lo, sigma, orderQty) >= target; k++) lo *= 2;
  for (let k = 0; k < 60 && fillRate(hi, sigma, orderQty) < target; k++) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (fillRate(mid, sigma, orderQty) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Sensitivity of the total EOQ cost to an error in the order size:
 * `TC(Q)/TC(Q*) = ½·(Q/Q* + Q* / Q)`.
 *
 * Note: the space in `Q* / Q` is not cosmetic: without it the sequence closes
 * the block comment in the middle of the formula and the file stops parsing.
 *
 * The lesson of this formula is counter-intuitive: the curve is FLAT. An error
 * of 2× (in either direction!) costs 25% of the cost, an error of 20% — 1.7%.
 * So the precision of the EOQ calculation is almost never the bottleneck,
 * while the precision of the demand and lead-time estimates is (see `sigmaDDLT`).
 */
export function eoqCostRatio(q: number, qStar: number): number {
  if (!(q > 0) || !(qStar > 0)) throw new Error('eoqCostRatio: Q и Q* должны быть > 0');
  return 0.5 * (q / qStar + qStar / q);
}

export interface InventoryPolicy {
  /** mean demand per period */
  demandMean: number;
  sigmaDemand: number;
  leadMean: number;
  sigmaLead: number;
  /** lot size */
  orderQty: number;
  /** safety stock */
  safetyStock: number;
}

export interface ServiceLevels {
  sigmaDDLT: number;
  z: number;
  /** share of cycles without a stockout */
  cycleServiceLevel: number;
  /** expected shortage per cycle, units */
  expectedShortage: number;
  /** share of demand shipped immediately */
  fillRate: number;
  /** reorder point: demand during lead time + safety stock */
  reorderPoint: number;
}

/**
 * Both service levels from ONE policy — the central function of the module.
 *
 * They are returned together on purpose: while they are computed separately
 * the gap between them is invisible, and the gap is the point of the lesson.
 */
export function serviceLevels(p: InventoryPolicy): ServiceLevels {
  const sigma = sigmaDDLT(p.leadMean, p.sigmaDemand, p.demandMean, p.sigmaLead);
  const z = sigma > 0 ? p.safetyStock / sigma : Number.POSITIVE_INFINITY;
  const esc = expectedShortagePerCycle(p.safetyStock, sigma);
  return {
    sigmaDDLT: sigma,
    z,
    cycleServiceLevel: sigma > 0 ? cycleServiceLevel(z) : 1,
    expectedShortage: esc,
    // a CALL, not a copy of the formula: a duplicate bypassed the `Q > 0` check and silently
    // returned −Infinity at Q=0 and a fill rate above one at Q<0
    fillRate: fillRate(p.safetyStock, sigma, p.orderQty),
    reorderPoint: p.demandMean * p.leadMean + p.safetyStock,
  };
}
