/**
 * Cross-discipline junction "variability": SPC × Kingman × money.
 *
 * A control chart signalled: the process spread has grown (service cv went,
 * say, from 1.0 to 1.5). One question — **stop the process and look for the
 * cause, or tolerate it** — has three different answers, and they differ not
 * in style but in money.
 *
 * Three lenses:
 *  • SPC — "there is a signal → intervene". The Western Electric rules do
 *    detect the change, but the discipline says NOTHING about the cost of a
 *    stop, nor that on a stable process a signal fires in vain once every
 *    ARL₀ observations.
 *  • QUEUEING — Kingman: the variability multiplier (ca²+cs²)/2 enters Wq
 *    linearly, so cv 1.0→1.5 (SCV 1→2.25) raises the wait by exactly
 *    (1+2.25)/2 = **1.625 times**. The discipline computes precisely HOW MUCH
 *    worse things got and does not say what to do about it; the typical
 *    engineering rule ("growth above 1.5× — intervene") does not see prices.
 *  • MONEY — compare the cost of a stop with the cost of the increased wait
 *    accumulated until the next inspection, which ALL jobs pay, and with the
 *    cost of a false stop. The answer appears only here.
 *
 * **The main lesson measured here:** the wait ratio does not depend on the
 * utilization (1.625× both at ρ=0.5 and at ρ=0.95), but the MONEY does — the
 * same signal costs pennies on an idle section and is ruinous on a loaded one.
 * Second: "intervene on every signal" loses not because a stop is expensive
 * but because the signal is often false (ARL₀) — and intervening in a stable
 * process itself adds spread (Deming's funnel, rule 2).
 *
 * Measured result behind this module: with a derived false-stop cost (variance
 * doubling) the boundary lies not on the stop cost but on the FREQUENCY of
 * real special causes — the "signal → stop" lens is right exactly when real
 * causes arrive at least as often as the chart's false alarms. With an
 * explicitly given (small) false-stop cost the stop cost decides, and the
 * boundary is computed in money.
 */
import { kingmanWq, kingmanWqMultiServer } from './queues.js';
import { funnelVariance } from './spc.js';

/* ───────────────────────────── process and its wait ─────────────────────────── */

export interface VariabilityProcess {
  /** arrival rate λ */
  lambda: number;
  /** mean service time on ONE server, τ */
  meanServiceTime: number;
  /** number of servers c */
  servers: number;
  /** cv of inter-arrival times BEFORE the signal */
  cvArrivalBase: number;
  /** cv of service time BEFORE the signal */
  cvServiceBase: number;
  /**
   * cv of inter-arrival times AFTER the signal — what the chart showed.
   * This is an ESTIMATE: if the signal is false, the true cv did not change and
   * tolerating costs nothing. That is exactly why everything below is multiplied
   * by P(cause is real | signal).
   */
  cvArrivalNow: number;
  /** cv of service time AFTER the signal */
  cvServiceNow: number;
}

export interface WaitingImpact {
  rho: number;
  /** variability multiplier (ca²+cs²)/2 before the signal */
  vBase: number;
  /** the same after the signal */
  vNow: number;
  wqBase: number;
  wqNow: number;
  /** how many times the wait grew; at wqBase=0 → Infinity (or 1 if there is no growth) */
  wqRatio: number;
  /** wait increase per ONE job */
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

/** Utilization ρ = λ·τ/c. Throws if the system is not stationary. */
export function processUtilization(p: VariabilityProcess): number {
  checkProcess(p);
  const rho = (p.lambda * p.meanServiceTime) / p.servers;
  if (rho >= 1) throw new Error(`variability: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  return rho;
}

/**
 * Wait for a given SCV pair — Kingman (c=1) / Sakasegawa (c>1).
 * At c=1 the multi-server form coincides algebraically with the single-server
 * one (exponent √(2·2)−1 = 1), and a test pins this: the route is chosen
 * explicitly so as not to pretend these are two independent checks.
 */
function wqAt(p: VariabilityProcess, rho: number, ca2: number, cs2: number): number {
  return p.servers === 1
    ? kingmanWq(rho, ca2, cs2, p.meanServiceTime)
    : kingmanWqMultiServer(rho, ca2, cs2, p.meanServiceTime, p.servers);
}

/**
 * How much the wait grew because of the variability growth.
 *
 * The key observation that becomes a number here: `wqRatio` equals the ratio
 * of the variability multipliers and does NOT depend on ρ, τ or c — while
 * `deltaWq` (what is actually paid for) depends on all of them.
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

/* ─────────────────────────────────── money ──────────────────────────────────── */

export interface VariabilityPrices {
  /** cost of a unit of waiting time for ONE job */
  costOfDelayPerUnitTime: number;
  /** all-in cost of a stop and investigation (downtime + people) */
  stopCost: number;
  /** time until the next scheduled inspection: how long we live with the increased spread if we tolerate it */
  horizon: number;
  /** probability that the investigation actually finds and removes the special cause */
  fixProbability: number;
  /** share of chart observations at which a special cause really occurs */
  specialCauseRate: number;
  /** ARL₀ of the rule set in use (see `IN_CONTROL_ARL` in spc.ts) */
  arl0: number;
  /**
   * Cost of a false stop, if given explicitly. If not given, it is derived from
   * Deming's funnel (see `falseStopCost`), and then it GROWS together with the
   * cost of waiting, which qualitatively changes the shape of the boundary.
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
 * Cost of living with the increased spread until the next inspection.
 * ALL jobs over the horizon pay (λ·H of them), not only the "bad" ones:
 *   `costOfDelay · λ · H · ΔWq`.
 * Can be negative if the spread DROPPED — then tolerating is literally profitable.
 */
export function excessWaitingCost(p: VariabilityProcess, pr: VariabilityPrices): number {
  checkPrices(pr);
  return pr.costOfDelayPerUnitTime * p.lambda * pr.horizon * waitingImpact(p).deltaWq;
}

/**
 * P(special cause is real | the chart signalled) — this is where ARL enters.
 *
 * On a stable process the rule set fires in vain on average once every ARL₀
 * observations; real causes arrive at rate `specialCauseRate`. The ratio of
 * the two streams gives the posterior probability:
 *   `P = s / (s + 1/ARL₀)`.
 * For the four Western Electric rules ARL₀ = 91.5 (measured, see
 * `IN_CONTROL_ARL`), i.e. a false alarm arrives once per 91.5 observations —
 * and if real causes are rarer than that, MOST signals are false, however
 * expensive the waiting is.
 */
export function posteriorRealCause(pr: VariabilityPrices): number {
  checkPrices(pr);
  const falseRate = 1 / pr.arl0;
  const denom = pr.specialCauseRate + falseRate;
  return denom > 0 ? pr.specialCauseRate / denom : 0;
}

/**
 * Cost of a FALSE stop. It is not only a wasted shift: intervening in a stable
 * process itself adds spread — Deming's funnel, rule 2,
 * `funnelVariance(2, σ²) = 2σ²`. Doubled service variance doubles cs², raises
 * the Kingman multiplier and is paid by all jobs until the next inspection.
 *
 * Returns the stop cost PLUS the induced waiting. If `falseStopCostOverride`
 * is set, it is used instead (the case "the stop only looks and adjusts
 * nothing", no tampering).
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
 * Expected cost of an action over the horizon (lower is better).
 *
 *  tolerate: `P·excess`                      — if the signal is false, tolerating is free;
 *  stop:     `stopCost + P·(1−p_fix)·excess + (1−P)·falseStop`
 *            — we always pay, cure with probability p_fix, and on a false
 *              alarm also damage a stable process.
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
 * THRESHOLD on the stop cost: stopping pays off while
 * `stopCost < P·p_fix·excess − (1−P)·falseStop`.
 *
 * The value does not depend on `pr.stopCost` itself — it is the boundary FOR
 * it. The threshold may be negative: then stopping does not pay off even for
 * free, because the expected harm of intervening in a (most likely) stable
 * process outweighs the expected benefit of the fix.
 */
export function stopCostThreshold(p: VariabilityProcess, pr: VariabilityPrices): number {
  const pReal = posteriorRealCause(pr);
  return pReal * pr.fixProbability * excessWaitingCost(p, pr) - (1 - pReal) * falseStopCost(p, pr);
}

/* ─────────────────────────────────── lenses ─────────────────────────────────── */

export interface LensVerdict {
  action: VariabilityAction;
  /** expected cost of this decision over the horizon */
  expectedCost: number;
  /** the number the discipline looked at when making the decision */
  basis: number;
  reason: string;
}

/**
 * SPC lens: "signal on the chart → intervene". It does not see prices at all,
 * so `basis` is binary here. This is not a caricature: the Western Electric
 * rules are worded exactly so — "out of control → find the assignable cause".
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
 * QUEUEING lens: computes how many times the wait grew and intervenes if the
 * growth exceeds the engineering tolerance. Accurate in diagnosis and blind
 * to money: a 1.16× growth on an expensive section may cost more than a 3×
 * growth on a cheap one.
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

/** MONEY lens: the action with the lower expected cost. */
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
  /** P(special cause is real | signal) */
  pRealCause: number;
  /** cost of the increased wait over the horizon if the cause is real */
  excessCost: number;
  /** cost of a false stop (including the induced spread) */
  falseStopCost: number;
  /** boundary on the stop cost: below — intervene, above — tolerate */
  stopCostThreshold: number;
  bySpc: LensVerdict;
  byQueueing: LensVerdict;
  byMoney: LensVerdict;
  /** overpayment of the single-discipline lens, in money */
  regretSpc: number;
  regretQueueing: number;
  /** the same as % of the optimal decision's cost; Infinity if the optimum ≈ 0 */
  regretSpcPct: number;
  regretQueueingPct: number;
}

/** All three answers at once and the cost of each single-discipline lens. */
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

/* ───────────────────── where the SPC lens stops being wrong ─────────────────── */

/** Whether the SPC lens decision ("stop") matches the money decision at the given prices. */
function spcIsRight(p: VariabilityProcess, pr: VariabilityPrices): boolean {
  return lensMoney(p, pr).action === 'stop';
}

/**
 * At what frequency of real special causes the "signal → stop" rule becomes
 * right. Bisection over `specialCauseRate`: the more frequent real causes are,
 * the higher P(cause|signal) and the smaller the share of false stops.
 *
 * `null` if the lens stays on one side over the whole range — silently
 * returning the search bound would pass off an edge as the answer.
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
 * At what cost of waiting the "signal → stop" rule becomes right.
 *
 * Warning: this does NOT always work, and that is a substantive result, not a
 * defect: if the false-stop cost is derived (Deming's funnel), a higher cost
 * of waiting makes BOTH sides of the comparison more expensive, and the sign
 * of the decision is set by the frequency of causes, not by money. The
 * function then returns `null` — more honest than returning the range edge.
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
