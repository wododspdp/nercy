/**
 * Cross-discipline case: "a forecast error becomes a queue".
 * Forecast × inventory × queues × money — the longest cause-and-effect bridge
 * in the product.
 *
 * The chain that the END-TO-END function `bridgeState` computes:
 *
 *   forecast error (σ_e, bias b)
 *     → planning horizon = the ACTUAL lead time
 *     → lead time = base + queueing wait at the replenishment station (Kingman)
 *     → σ_DDLT (spread of demand during lead time) — and the σ of the LEAD TIME also grows with the queue
 *     → safety stock and reorder point
 *     → achieved service (CSL / fill rate) and shortage
 *     → money: holding + shortage + capacity + the price of the forecasting programme itself
 *
 * Four things that break when viewed through a single discipline:
 *
 * 1. **Safety stock is sized from the spread of the FORECAST ERROR, not from
 *    the spread of demand.** These are different quantities: a good forecast
 *    reduces the stock needed without changing demand at all.
 *    `sigmaDDLTFromDemandSpread` is kept in the result on purpose — so the gap
 *    shows as a number instead of being implied.
 *
 * 2. **Bias and noise are cured by DIFFERENT means.** Noise is cured by stock:
 *    `z·σ_e·√L`. Bias is not cured by stock in the sense that calibration
 *    cures it: compensation costs `L·|b|` and grows LINEARLY in lead time,
 *    whereas compensation for noise grows as `√L`. The ratio of cure costs is
 *    `√L / z` and grows without bound. And when planning "to the forecast"
 *    without feedback from actuals, a fixed stock is simply EATEN UP in
 *    `SS/|b|` periods, after which shortage accumulates linearly — see
 *    `periodsUntilBiasExhaustsBuffer`.
 *
 * 3. **Stock versus capacity.** The same uncertainty can be absorbed by stock
 *    or by capacity, and they are not equivalent: capacity acts on lead time,
 *    and lead time enters the stock twice — through its mean (linearly,
 *    together with bias) and through the spread of the wait (`σ_L` is
 *    multiplied by MEAN demand, see the `sigmaDDLT` docstring). Which is
 *    cheaper is decided by prices, not by physics.
 *
 * 4. **Forecast horizon = lead time.** A forecast over a "convenient" period
 *    gives a systematically wrong reorder point: the horizon miss enters it as
 *    the term `(H−L)·D̄`, i.e. multiplied by the whole demand, not by its
 *    spread. This is the most expensive of the four errors and almost always
 *    the least visible.
 *
 * Everything stated here in words is confirmed by runs in the tests; any
 * discrepancy is resolved in favour of the run.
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

/* ─────────────────────────────── input ─────────────────────────────── */

export interface ForecastBridgeSystem {
  /** mean demand per period */
  demandMean: number;
  /**
   * Standard deviation of demand ITSELF per period. NOT used for the stock —
   * kept so that the cost of substituting "demand spread" for "forecast-error
   * spread" can be measured.
   */
  sigmaDemand: number;
  /** standard deviation of the forecast ERROR for one period — this is what sets the safety stock */
  sigmaForecastError: number;
  /**
   * forecast bias per period, in demand units:
   * `b > 0` — the forecast OVERSTATES demand (overstock), `b < 0` — UNDERSTATES it (shortage).
   */
  forecastBias: number;
  /** lead time WITHOUT the supplier queue: transport, receiving, processing */
  baseLeadTime: number;
  /** intrinsic standard deviation of the lead time (without the queue's contribution) */
  sigmaLead: number;
  /** replenishment batch size */
  orderQty: number;
  /** target cycle service level (share of cycles without a shortage) */
  targetCsl: number;
  /** replenishment station: throughput of one server in orders per period */
  supplierMu: number;
  /**
   * STATUS QUO capacity of the replenishment station. Needed so that the "stock
   * lens" and the "forecaster lens" move THEIR OWN lever and not capacity as
   * well: otherwise their overpayment mixes two different decisions and the
   * number stops meaning anything.
   * `undefined` — the minimum capacity at which the station is stationary at all.
   */
  baselineServers?: number;
  /** SCV of order arrivals at the replenishment station */
  supplierCa2: number;
  /** SCV of service at the replenishment station */
  supplierCs2: number;
  /**
   * the horizon the forecast is ACTUALLY built for. `undefined` — the planner hit
   * the horizon exactly (H = actual lead time including the queue).
   */
  forecastHorizon?: number;
  /** whether the policy knows about the bias and subtracts it from the forecast */
  compensateBias?: boolean;
  /**
   * CV of the waiting time at the supplier: a queue not only lengthens the lead
   * time but also makes it unstable. For an M/M/c-like station the CV of the
   * wait is of order one, hence the default of 1. The value is approximate and
   * is exposed as a parameter DELIBERATELY — presenting it as exact would be
   * dishonest.
   */
  waitCv?: number;
}

export interface BridgePrices {
  /** holding price per unit per period */
  holdingPerUnitPerPeriod: number;
  /** penalty per unit of unmet demand */
  shortagePerUnit: number;
  /** price of one server of the replenishment station per period */
  capacityPerServerPerPeriod: number;
  /**
   * price of the forecasting programme per period. The actual price of cutting
   * the error σ by a factor `f` is `P·(1/f − 1)`: diminishing returns — a
   * forecast twice as good costs `P`, four times as good costs `3P`. A linear
   * price would make the choice degenerately binary and hide the boundary itself.
   */
  forecastProgramPerPeriod: number;
}

export interface BridgeLevers {
  /** number of servers at the replenishment station */
  servers: number;
  /** factor applied to the forecast-error σ: 1 — as is, 0.5 — twice as good */
  sigmaFactor: number;
}

export interface BridgeOptions {
  /** available degrees of forecast improvement */
  sigmaGrid?: readonly number[];
  maxServers?: number;
  /** share of the base lead time below which the wait counts as "negligible" */
  negligibleWaitFraction?: number;
}

const DEFAULT_SIGMA_GRID: readonly number[] = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
const DEFAULT_MAX_SERVERS = 12;
const DEFAULT_NEGLIGIBLE_WAIT = 0.05;

/* ─────────────────────────── the "queue" link ─────────────────────────── */

export interface SupplierLoad {
  /** orders per period at the replenishment station */
  orderRate: number;
  rho: number;
  /** mean wait of an order in the supplier queue */
  wait: number;
}

/**
 * Load of the replenishment station. At ρ ≥ 1 the wait is infinite —
 * `Infinity` is returned rather than thrown: overload is a legitimate point of
 * the search, at which the cost is honestly infinite.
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

/* ───────────────────────── end-to-end bridge function ───────────────────────── */

export interface BridgeState {
  servers: number;
  sigmaFactor: number;
  rho: number;
  /** wait of an order in the supplier queue */
  supplierWait: number;
  /** actual lead time = base + wait */
  leadTime: number;
  /** the horizon the forecast is built for */
  horizon: number;
  /** standard deviation of the lead time including queue instability */
  sigmaLeadTotal: number;
  /** forecast-error σ per period after the lever is applied */
  sigmaErrorUsed: number;
  /** σ of demand during lead time — from the FORECAST ERROR (correct) */
  sigmaDDLT: number;
  /** the same from the spread of DEMAND — a common substitution, kept for contrast */
  sigmaDDLTFromDemandSpread: number;
  /** the σ the planner used (over ITS OWN horizon H) */
  sigmaDDLTPlanned: number;
  /** safety stock set by the policy */
  plannedSafetyStock: number;
  /** how much stock the forecast bias eats (or adds): H·b */
  biasDrift: number;
  /** how much stock the horizon miss adds/eats: (H−L)·D̄ */
  horizonGap: number;
  /** the ACTUAL buffer above mean demand during lead time */
  effectiveSafetyStock: number;
  effectiveZ: number;
  cycleServiceLevel: number;
  fillRate: number;
  /** shortage per cycle, units */
  shortagePerCycle: number;
  /** shortage per period, units */
  shortagePerPeriod: number;
  holdingCost: number;
  shortageCost: number;
  capacityCost: number;
  forecastCost: number;
  totalCost: number;
}

/** Price of improving the forecast by a factor `f`: `P·(1/f − 1)`, diminishing returns. */
export function forecastProgramCost(pricePerPeriod: number, sigmaFactor: number): number {
  if (!(sigmaFactor > 0 && sigmaFactor <= 1)) {
    throw new Error(`forecastProgramCost: коэффициент σ должен быть в (0,1], получено ${sigmaFactor}`);
  }
  return pricePerPeriod * (1 / sigmaFactor - 1);
}

/**
 * END-TO-END bridge: from forecast error to money, through the queue and the stock.
 *
 * A break in the chain (ρ ≥ 1) is not masked: a state with infinite cost is
 * returned, with NaN where a quantity is undefined. Substituting a plausible
 * number there would yield a finite optimum on an overloaded system.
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
  // the queue both lengthens the lead time AND destabilizes it: both terms enter σ_DDLT
  const sigmaLeadTotal = Math.sqrt(sys.sigmaLead ** 2 + (waitCv * load.wait) ** 2);
  const horizon = sys.forecastHorizon ?? leadTime;

  const sigmaReal = sigmaDDLT(leadTime, sigmaErrorUsed, sys.demandMean, sigmaLeadTotal);
  const sigmaFromDemand = sigmaDDLT(leadTime, sys.sigmaDemand, sys.demandMean, sigmaLeadTotal);
  const sigmaPlanned = sigmaDDLT(horizon, sigmaErrorUsed, sys.demandMean, sigmaLeadTotal);

  const z = zForCycleServiceLevel(sys.targetCsl);
  const biasDrift = horizon * sys.forecastBias;
  // a policy that knows about the bias subtracts it from the forecast — i.e. adds −H·b to the stock
  const plannedSafetyStock = safetyStock(z, sigmaPlanned) + (sys.compensateBias ? -biasDrift : 0);

  // reorder point R = H·(D̄ + b) + SS; actual mean demand during lead time = L·D̄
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

/** Total cost per period — a short wrapper for searches and bisections. */
export function bridgeTotalCost(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  levers: BridgeLevers,
): number {
  return bridgeState(sys, prices, levers).totalCost;
}

/* ──────────────────── bias versus noise: different defects ──────────────────── */

export interface BiasNoiseVerdict {
  /** size of the forecast "damage", demand units per period */
  delta: number;
  costClean: number;
  /** the forecast is damaged ONLY by bias (understates demand by delta) */
  costBiasOnly: number;
  /** the forecast is damaged ONLY by noise (error σ larger by delta) */
  costNoiseOnly: number;
  biasPremium: number;
  noisePremium: number;
  /** how many times bias costs more than noise at the same delta */
  premiumRatio: number;
  cslBiasOnly: number;
  cslNoiseOnly: number;
  /** how much stock must be ADDED to restore the target service: L·delta */
  stockToCureBias: number;
  /** the same for noise: z·(σ_DDLT(σ+delta) − σ_DDLT(σ)) */
  stockToCureNoise: number;
  /** ratio of the stock "cures"; grows as √L/z */
  cureRatio: number;
}

/**
 * The same forecast "damage" of `delta` units per period — in two forms.
 *
 * The comparison is fair by construction: exactly one property is damaged at a
 * time, the other is held at the clean level. If both were damaged at once,
 * the difference between the defects would vanish from the measurement — the
 * very case where an input violates several conditions at once and the
 * "proof" turns false-green.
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
 * The bias that EATS the safety stock entirely: `|b| = z·σ_planned / H`.
 * At that bias the achieved CSL drops to exactly 50% — whatever target
 * service was declared.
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
 * How many periods the buffer survives when planning "to the forecast" WITHOUT
 * feedback from actuals (MRP/push): the bias is not damped, shortage
 * accumulates at `|b|` per period, and the buffer runs out in `SS/|b|`.
 *
 * For noise the answer differs in kind: noise has zero mean, it does not
 * accumulate, and a policy with feedback brings the stock level back to normal
 * every cycle. `Infinity` at `b = 0` means not "a very long time" but "this
 * mechanism does not operate".
 */
export function periodsUntilBiasExhaustsBuffer(ss: number, biasPerPeriod: number): number {
  if (!(ss >= 0)) throw new Error('periodsUntilBiasExhaustsBuffer: запас должен быть ≥0');
  if (biasPerPeriod >= 0) return Number.POSITIVE_INFINITY;
  return ss / -biasPerPeriod;
}

/**
 * The base lead time at which forecast bias becomes MORE EXPENSIVE than noise
 * of the same size.
 *
 * The boundary exists because the premiums grow differently: bias enters the
 * buffer as `H·b` (linear in lead time), noise as `z·σ_e·√H`. On a short lead
 * time bias is cheaper than noise, on a long one more expensive — which is the
 * whole point of asking "what exactly is wrong with the forecast".
 *
 * `null` if the same defect wins over the whole range: a boundary that does
 * not exist must not be invented.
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

/* ─────────────────────── three lenses on one question ─────────────────────── */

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
  /** overpayment of the single-discipline lens, % of the optimum */
  costOfStockLens: number;
  costOfForecastLens: number;
  costOfCapacityLens: number | null;
  closest: BridgeLens;
}

/** Minimum number of servers at which the replenishment station is stationary at all. */
export function minFeasibleServers(sys: ForecastBridgeSystem, maxServers = DEFAULT_MAX_SERVERS): number | null {
  for (let c = 1; c <= maxServers; c++) if (supplierLoad(sys, c).rho < 1) return c;
  return null;
}

/** Capacity "as is": the explicit status quo, or the minimum workable one. */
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
 * STOCK LENS: "capacity is not my subject, I'll buy stock". The forecast as
 * is, capacity at the status quo; the only answer to any uncertainty is
 * safety stock.
 */
export function leversByStockLens(sys: ForecastBridgeSystem, opts: BridgeOptions = {}): BridgeLevers | null {
  const c = baselineServersOf(sys, opts.maxServers ?? DEFAULT_MAX_SERVERS);
  return c === null ? null : { servers: c, sigmaFactor: 1 };
}

/**
 * FORECASTER LENS: "every problem comes from a bad forecast". Takes the best
 * available forecast without looking at its price or touching capacity.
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
 * QUEUEING LENS: "remove the wait". Adds servers until the wait is negligible
 * relative to the base lead time; does not touch the forecast.
 * `null` if the threshold is unreachable within `maxServers` — returning the
 * edge of the search would pass off a bound as the answer.
 */
export function leversByCapacityLens(sys: ForecastBridgeSystem, opts: BridgeOptions = {}): BridgeLevers | null {
  const maxServers = opts.maxServers ?? DEFAULT_MAX_SERVERS;
  const frac = opts.negligibleWaitFraction ?? DEFAULT_NEGLIGIBLE_WAIT;
  const target = frac * sys.baseLeadTime;
  // the threshold check is a SEPARATE condition: attaching it as a conjunct to
  // `wait <= target` would create a check that cannot be violated on its own
  // and thus a mutant that survives any test
  if (!Number.isFinite(target)) throw new Error('leversByCapacityLens: базовый лид-тайм должен быть конечным');
  for (let c = 1; c <= maxServers; c++) {
    // `rho < 1` is NOT needed here: at ρ ≥ 1 the wait is Infinity and fails the threshold
    if (supplierLoad(sys, c).wait <= target) return { servers: c, sigmaFactor: 1 };
  }
  return null;
}

/** MONEY LENS (the reference): full enumeration of both levers. */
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

/** All answers at once and the cost of each single-discipline lens. */
export function bridgeThreeWays(
  sys: ForecastBridgeSystem,
  prices: BridgePrices,
  opts: BridgeOptions = {},
): BridgeVerdict | null {
  const lStock = leversByStockLens(sys, opts);
  const lFore = leversByForecastLens(sys, opts);
  const lCap = leversByCapacityLens(sys, opts);
  const lMoney = leversByMoney(sys, prices, opts);
  // the reference could not be built — nothing to compare with
  if (lMoney === null) return null;
  // type narrowing; cannot fire on its own: both lenses take capacity from
  // `baselineServersOf`, and if there is none, `lMoney` was already null
  if (lStock === null || lFore === null) return null;

  const mk = (lens: BridgeLens, lv: BridgeLevers): LensChoice => ({ lens, levers: lv, state: bridgeState(sys, prices, lv) });
  const byMoney = mk('money', lMoney);
  const byStock = mk('stock', lStock);
  const byForecast = mk('forecast', lFore);
  const byCapacity = lCap === null ? null : mk('capacity', lCap);

  const opt = byMoney.state.totalCost;
  // `opt` is always finite here: `leversByMoney` returns null if no finite
  // cost was found at all. What remains is protection against division by zero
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

/* ────────────────── the boundary "improve the forecast ⟷ hold stock" ────────────────── */

export interface ForecastVsStockVerdict {
  /** cost of "just hold stock" (forecast as is) */
  costHoldStock: number;
  /** cost of "pay for the forecast and hold less" */
  costImproveForecast: number;
  /** benefit of improving the forecast BEFORE subtracting its price */
  grossSaving: number;
  priceOfForecast: number;
  netSaving: number;
  winner: 'forecast' | 'stock';
  /**
   * price of the forecasting programme at which both options are equal. Above it
   * stock is the better choice, below it the forecast. This is the boundary
   * sought, and it is about PRICES.
   */
  breakEvenPrice: number;
}

/**
 * Direct comparison of two levers at fixed capacity: hold stock as is, or pay
 * for the forecast and hold less.
 *
 * `breakEvenPrice` is computed not by bisection but from the definition of the
 * programme price: `grossSaving = P*·(1/f − 1)`. The independent route is the
 * bisection in `forecastPriceWhereStockBeatsForecast`; cross-checking the two
 * routes is the protection against circularity.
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
 * The forecasting-programme price at which "improve the forecast" and "hold
 * stock" break even. An INDEPENDENT route to `breakEvenPrice`: there the
 * answer follows from the definition of the price, here from bisection on the
 * sign of the net benefit. Two routes to one number are the protection against
 * circularity; checking a formula with the same formula is pointless.
 *
 * `null` if the same lever wins over the whole range.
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
 * The holding price from which the "stock lens" stops being right.
 *
 * This is a mandatory sanity check: the rule "absorb any uncertainty with
 * stock" is not meaningless — it is right exactly where holding is cheap.
 * Below the boundary the lens's overpayment stays within `tolerancePct`, above
 * it does not.
 *
 * `null` if the lens stays acceptable (or unacceptable) over the WHOLE range:
 * silently returning the edge of the search would pass off a bound as the
 * answer.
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
 * The base lead time from which improving the forecast pays more than holding
 * stock, all else equal.
 *
 * The meaning of the boundary is cross-disciplinary: the value of a forecast
 * is set not by forecast quality but by the LENGTH of the replenishment lead
 * time, i.e. by the queue. `null` if the same lever wins over the whole range.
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
 * The penalty per unit of shortage at which the declared `targetCsl` IS the
 * money optimum: `p* = h·Q / (D̄·(1−Φ(z)))`.
 *
 * Derived from the condition `d(h·SS + p·(D̄/Q)·σ·L(SS/σ))/dSS = 0` and the
 * identity `dL/dz = −(1−Φ(z))` from `inventory.ts`. It is not here for
 * elegance: while the shortage price is set "by eye", the model may show that
 * an UNDER-forecast saves money — true for the given prices but misleading
 * about the point. A target service level is not free; it is equivalent to a
 * shortage price.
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

/* ─────────────────────── the cost of the wrong horizon ─────────────────────── */

export interface HorizonMismatch {
  horizon: number;
  /** the actual lead time the forecast SHOULD have been built for */
  leadTime: number;
  cycleServiceLevel: number;
  fillRate: number;
  effectiveSafetyStock: number;
  totalCost: number;
  /** overpayment versus a forecast over the right horizon, % */
  excessPct: number;
}

/**
 * The cost of forecasting over the wrong horizon. The reference is the same
 * bridge with `forecastHorizon` equal to the actual lead time; everything else
 * is held fixed so that exactly one effect is measured.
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
