/**
 * Time value of money: NPV / IRR / payback / EAC + working capital (CCC) and
 * the bridge "CCC ↔ Little's law".
 *
 * Why this is separate from `economics.ts`. That file is unit economics UNDER
 * LOAD: the U-curve, ρ* = 1/(1+√(h/k)), square-root staffing, simple payback
 * without discounting. This file is the COMPANY's money: the same operation
 * costs differently depending on when it is paid for. `economics.paybackPeriod`
 * is deliberately left alone: it is about "cost ÷ gain per period", while
 * `cashFlowPayback` is about a stream of payments — different questions with
 * different traps.
 *
 * The main point of the module: three of the four "investment rules" taught by
 * default BREAK on reproducible numbers, and here they break computably:
 *   1. "IRR > hurdle ⇒ accept" — a flow may have TWO IRRs (see `irr`);
 *   2. "take the project with the higher IRR" — for mutually exclusive projects NPV is right;
 *   3. "shorter payback ⇒ better" — payback is blind to everything after the period;
 *   4. comparing assets with different service lives by NPV is an error; EAC is needed.
 *
 * ANTI-CIRCULARITY (a commitment to the tests): no function here is the "only
 * route" to its number. NPV is checked by direct summation, IRR — algebraically
 * (quadratic equation) and by a grid scan, EAC — by two routes (annuity factor
 * and reverse discounting).
 *
 * Pure functions. No React, no side effects, no system time.
 */

/* ────────────────────────── cash flow ────────────────────────── */

/**
 * Cash flow by period. `flows[0]` belongs to t=0 and is NOT discounted — this
 * is a convention, not a detail: a one-period shift changes NPV more than any
 * tweak of the rate.
 */
export type CashFlows = readonly number[];

function assertFlows(flows: CashFlows, who: string): void {
  if (!Array.isArray(flows) || flows.length === 0) {
    throw new Error(`${who}: денежный поток должен быть непустым массивом`);
  }
  for (let t = 0; t < flows.length; t++) {
    if (!Number.isFinite(flows[t]!)) {
      throw new Error(`${who}: поток[${t}] должен быть конечным числом, получено ${flows[t]}`);
    }
  }
}

function assertRate(rate: number, who: string): void {
  if (!Number.isFinite(rate)) throw new Error(`${who}: ставка должна быть конечной, получено ${rate}`);
  if (rate <= -1) throw new Error(`${who}: ставка должна быть > −1 (иначе 1+r ≤ 0), получено ${rate}`);
}

/**
 * Net present value: `NPV(r) = Σ_t CF_t / (1+r)^t`, t from 0.
 *
 * Powers are computed by cumulative multiplication, not `Math.pow`: on long
 * horizons the difference is in the last bits, but the discount-factor
 * monotonicity test does not tolerate jumps.
 */
export function npv(rate: number, flows: CashFlows): number {
  assertRate(rate, 'npv');
  assertFlows(flows, 'npv');
  let df = 1;
  let acc = 0;
  for (let t = 0; t < flows.length; t++) {
    acc += flows[t]! * df;
    df /= 1 + rate;
  }
  return acc;
}

/**
 * Number of sign changes in the flow — an upper bound on the number of
 * positive roots (Descartes' rule of signs applied to the polynomial in
 * x = 1/(1+r)).
 *
 * Used as a DIAGNOSTIC and as a cross-check in tests, but NOT as part of the
 * root-finding algorithm: the rule gives an upper bound, not the answer.
 * Exactly one sign change ⇒ the IRR is unique, and this is the only case where
 * the "IRR rule" is legitimate at all.
 */
export function signChanges(flows: CashFlows): number {
  assertFlows(flows, 'signChanges');
  let changes = 0;
  let prev = 0;
  for (const cf of flows) {
    if (cf === 0) continue;
    const s = Math.sign(cf);
    if (prev !== 0 && s !== prev) changes++;
    prev = s;
  }
  return changes;
}

/* ────────────────────────────── IRR ────────────────────────────── */

export interface IrrOptions {
  /** Lower bound of the rate search. Default −0.99 (NPV diverges as r→−1). */
  readonly lo?: number;
  /** Upper bound. Default 10 (=1000% per year). */
  readonly hi?: number;
  /** Grid scan step for finding brackets. Default 1e-3. */
  readonly step?: number;
  /** Bisection tolerance on the rate. Default 1e-12. */
  readonly tol?: number;
}

/**
 * ALL rates in the range at which NPV = 0.
 *
 * Route: grid scan → bracket by sign change → bisection inside each bracket.
 * ALL of them, not "the first": returning the first root is exactly the bug
 * that makes the "IRR > hurdle" rule look valid on the flow (−100, +230, −132),
 * which has two roots.
 *
 * Known limitation: a root of even multiplicity (the curve touches zero
 * without crossing it) is NOT caught by a sign-change scan. Grid nodes that
 * hit zero exactly are checked separately; everything else is outside the
 * method.
 */
export function irrAll(flows: CashFlows, opts: IrrOptions = {}): number[] {
  assertFlows(flows, 'irrAll');
  const lo = opts.lo ?? -0.99;
  const hi = opts.hi ?? 10;
  const step = opts.step ?? 1e-3;
  const tol = opts.tol ?? 1e-12;
  if (!(lo > -1)) throw new Error(`irrAll: нижняя граница должна быть > −1, получено ${lo}`);
  if (!(hi > lo)) throw new Error(`irrAll: hi (${hi}) должно быть больше lo (${lo})`);
  if (!(step > 0)) throw new Error(`irrAll: шаг должен быть > 0, получено ${step}`);

  const roots: number[] = [];
  const push = (r: number): void => {
    // the grid may yield the same root from both sides — do not duplicate
    if (roots.some((x) => Math.abs(x - r) <= Math.max(1e-9, tol * 10))) return;
    roots.push(r);
  };

  let a = lo;
  let fa = npv(a, flows);
  if (fa === 0) push(a);
  const n = Math.ceil((hi - lo) / step);
  for (let i = 1; i <= n; i++) {
    const b = Math.min(lo + i * step, hi);
    const fb = npv(b, flows);
    if (fb === 0) {
      push(b);
    } else if (fa !== 0 && Math.sign(fa) !== Math.sign(fb)) {
      push(bisect(flows, a, b, fa, tol));
    }
    a = b;
    fa = fb;
  }
  roots.sort((x, y) => x - y);
  return roots;
}

function bisect(flows: CashFlows, lo: number, hi: number, fLo: number, tol: number): number {
  let a = lo;
  let b = hi;
  let fa = fLo;
  for (let i = 0; i < 200 && b - a > tol; i++) {
    const m = (a + b) / 2;
    const fm = npv(m, flows);
    if (fm === 0) return m;
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else {
      b = m;
    }
  }
  return (a + b) / 2;
}

/**
 * The IRR result is deliberately a TAGGED union, not a number.
 *
 * A function returning `number` has to lie in two cases out of three: with no
 * root it has nothing to return, with two roots it picks one and does not say
 * so. A type that cannot be accidentally read as a number is the protection
 * against the "IRR > hurdle" rule.
 */
export type IrrResult =
  | { readonly kind: 'unique'; readonly rate: number }
  | { readonly kind: 'multiple'; readonly rates: readonly number[] }
  | { readonly kind: 'none' };

/** IRR with an honest answer about the number of roots. */
export function irr(flows: CashFlows, opts: IrrOptions = {}): IrrResult {
  const roots = irrAll(flows, opts);
  if (roots.length === 0) return { kind: 'none' };
  if (roots.length === 1) return { kind: 'unique', rate: roots[0]! };
  return { kind: 'multiple', rates: roots };
}

/**
 * Whether the "IRR > hurdle" rule may be applied at all.
 *
 * It may not exactly when the root is not unique. A separate function exists
 * so that the condition is checked EXPLICITLY rather than assumed by the caller.
 */
export function irrRuleApplicable(flows: CashFlows, opts: IrrOptions = {}): boolean {
  return irr(flows, opts).kind === 'unique';
}

/* ──────────────────────────── payback ──────────────────────────── */

export type CashFlowPaybackKind = 'periods' | 'never';

export interface CashFlowPaybackResult {
  readonly kind: CashFlowPaybackKind;
  /**
   * Period count, fractional (linear interpolation inside the period in which
   * the cumulative flow crosses zero). `Infinity` if it never pays back.
   */
  readonly periods: number;
  /** Cumulative flow by period — so that "why this many" is visible, not guessed. */
  readonly cumulative: readonly number[];
}

/**
 * Payback period of a cash flow. A non-zero `rate` gives the discounted
 * payback (discounted flows are accumulated).
 *
 * The metric is included NOT because it is good but so that its trap is
 * computable: payback ignores everything after the payback moment and thus
 * systematically prefers projects with early small inflows over projects with
 * late large ones.
 */
export function cashFlowPayback(flows: CashFlows, rate = 0): CashFlowPaybackResult {
  assertFlows(flows, 'cashFlowPayback');
  assertRate(rate, 'cashFlowPayback');
  const cumulative: number[] = [];
  let acc = 0;
  let df = 1;
  for (let t = 0; t < flows.length; t++) {
    acc += flows[t]! * df;
    df /= 1 + rate;
    cumulative.push(acc);
  }
  for (let t = 0; t < cumulative.length; t++) {
    if (cumulative[t]! >= 0) {
      if (t === 0) return { kind: 'periods', periods: 0, cumulative };
      const before = cumulative[t - 1]!;
      const gained = cumulative[t]! - before;
      // gained > 0 is guaranteed: the previous value is < 0 and the current one is ≥ 0
      return { kind: 'periods', periods: t - 1 + -before / gained, cumulative };
    }
  }
  return { kind: 'never', periods: Number.POSITIVE_INFINITY, cumulative };
}

/* ─────────────────────── annuity and EAC ─────────────────────── */

/**
 * Annuity factor: `AF(r,n) = (1 − (1+r)^−n)/r`, at r=0 → n.
 *
 * It is the present value of n unit payments at the ends of periods 1..n.
 * The degenerate case r=0 is handled explicitly: the formula gives 0/0.
 */
export function annuityFactor(rate: number, periods: number): number {
  assertRate(rate, 'annuityFactor');
  if (!Number.isInteger(periods) || periods <= 0) {
    throw new Error(`annuityFactor: число периодов должно быть целым > 0, получено ${periods}`);
  }
  if (rate === 0) return periods;
  return (1 - Math.pow(1 + rate, -periods)) / rate;
}

/**
 * Equivalent annual cost from an already computed present value:
 * `EAC = PV / AF(r,n)`.
 *
 * Route 1 of two. The second route (reverse discounting: find the constant
 * payment X whose discounted sum gives the same PV) lives in the test and is
 * implemented there independently — checking EAC with its own formula is
 * pointless.
 */
export function eacFromPv(pv: number, rate: number, periods: number): number {
  if (!Number.isFinite(pv)) throw new Error(`eacFromPv: PV должно быть конечным, получено ${pv}`);
  return pv / annuityFactor(rate, periods);
}

export interface AssetCost {
  readonly name: string;
  /** One-off price at t=0 (a positive number = an expense). */
  readonly capex: number;
  /** Expense per period, the same in periods 1..life. */
  readonly opexPerPeriod: number;
  /** Service life in periods. */
  readonly life: number;
  /** Salvage value at the end of life (an inflow). Default 0. */
  readonly salvage?: number;
}

export interface EacResult {
  readonly name: string;
  /** Present value of all expenses over the service life (positive = more expensive). */
  readonly pvCost: number;
  readonly annuityFactor: number;
  /** Equivalent cost per period. This is what is comparable across different lives. */
  readonly eac: number;
  readonly life: number;
}

/**
 * EAC of an asset — the only correct way to compare assets with DIFFERENT
 * service lives.
 *
 * A direct comparison by PV of costs systematically favours the short-lived
 * asset: it simply pays for fewer periods. EAC divides by the annuity factor
 * and so brings both to "how much it costs per year".
 */
export function assetEac(asset: AssetCost, rate: number): EacResult {
  if (!Number.isFinite(asset.capex)) throw new Error(`assetEac: capex должен быть конечным`);
  if (!Number.isFinite(asset.opexPerPeriod)) throw new Error(`assetEac: opex должен быть конечным`);
  const af = annuityFactor(rate, asset.life);
  const salvage = asset.salvage ?? 0;
  const pvCost = asset.capex + asset.opexPerPeriod * af - salvage * Math.pow(1 + rate, -asset.life);
  return { name: asset.name, pvCost, annuityFactor: af, eac: pvCost / af, life: asset.life };
}

/* ──────────────── comparing mutually exclusive projects ──────────────── */

export interface ProjectFlows {
  readonly name: string;
  readonly flows: CashFlows;
}

export interface RankingComparison {
  readonly byNpv: string;
  /** `null` if at least one project has a non-unique IRR — then the criterion is not applicable. */
  readonly byIrr: string | null;
  readonly byPayback: string;
  /** true if at least two criteria point to DIFFERENT projects. */
  readonly disagree: boolean;
  /** The right choice for mutually exclusive projects is always NPV. Duplicated explicitly so nobody has to "remember". */
  readonly correct: string;
  readonly detail: readonly {
    readonly name: string;
    readonly npv: number;
    readonly irr: IrrResult;
    readonly payback: number;
  }[];
}

/**
 * Compares mutually exclusive projects by three criteria at once.
 *
 * The point of the function is not to "compute three metrics" but to make the
 * DISAGREEMENT between them a value that a test can check and the UI can show
 * to the player. While the disagreement lives only in a textbook it cannot be
 * proven; here it is returned as the `disagree` field.
 */
export function compareMutuallyExclusive(projects: readonly ProjectFlows[], rate: number): RankingComparison {
  if (projects.length < 2) throw new Error('compareMutuallyExclusive: нужно минимум два проекта');
  const detail = projects.map((p) => ({
    name: p.name,
    npv: npv(rate, p.flows),
    irr: irr(p.flows),
    payback: cashFlowPayback(p.flows).periods,
  }));

  const best = <T>(xs: readonly T[], score: (x: T) => number): T =>
    xs.reduce((a, b) => (score(b) > score(a) ? b : a));

  const byNpv = best(detail, (d) => d.npv).name;
  const allUnique = detail.every((d) => d.irr.kind === 'unique');
  const byIrr = allUnique
    ? best(detail, (d) => (d.irr.kind === 'unique' ? d.irr.rate : Number.NEGATIVE_INFINITY)).name
    : null;
  const byPayback = best(detail, (d) => -d.payback).name;

  const picks = [byNpv, byIrr, byPayback].filter((x): x is string => x !== null);
  const disagree = new Set(picks).size > 1;
  return { byNpv, byIrr, byPayback, disagree, correct: byNpv, detail };
}

/* ─────────────── working capital: CCC and the bridge to Little ─────────────── */

export interface CccInput {
  /** Average inventory (in money). */
  readonly inventory: number;
  /** Cost of goods sold for the period. */
  readonly cogs: number;
  /** Average accounts receivable. */
  readonly receivables: number;
  /** Revenue for the period. */
  readonly revenue: number;
  /** Average accounts payable. */
  readonly payables: number;
  /** Days in the period. Default 365. */
  readonly daysInPeriod?: number;
}

export interface CccResult {
  /** Days Inventory Outstanding — days the money sits in inventory. */
  readonly dio: number;
  /** Days Sales Outstanding — days waiting for the customer's payment. */
  readonly dso: number;
  /** Days Payable Outstanding — days of free credit from the supplier. */
  readonly dpo: number;
  /** CCC = DIO + DSO − DPO. A negative CCC means suppliers finance the turnover. */
  readonly ccc: number;
}

/**
 * Cash conversion cycle: `CCC = DIO + DSO − DPO`.
 *
 * The denominators DIFFER and this is not a typo: inventory and payables are
 * measured against cost of goods sold (COGS), receivables — against revenue.
 * Computing everything from revenue is the most common mistake, and it
 * understates DIO exactly by the margin.
 *
 * Source of the definition: Richards V. D., Laughlin E. J., "A Cash Conversion
 * Cycle Approach to Liquidity Analysis", Financial Management 9(1):32–38, 1980.
 */
export function cashConversionCycle(input: CccInput): CccResult {
  const days = input.daysInPeriod ?? 365;
  if (!(days > 0)) throw new Error(`cashConversionCycle: дней в периоде должно быть > 0, получено ${days}`);
  if (!(input.cogs > 0)) throw new Error(`cashConversionCycle: COGS должен быть > 0, получено ${input.cogs}`);
  if (!(input.revenue > 0)) throw new Error(`cashConversionCycle: выручка должна быть > 0, получено ${input.revenue}`);
  for (const [k, v] of [
    ['inventory', input.inventory],
    ['receivables', input.receivables],
    ['payables', input.payables],
  ] as const) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`cashConversionCycle: ${k} должно быть конечным ≥ 0, получено ${v}`);
  }
  const dio = (input.inventory / input.cogs) * days;
  const dso = (input.receivables / input.revenue) * days;
  const dpo = (input.payables / input.cogs) * days;
  return { dio, dso, dpo, ccc: dio + dso - dpo };
}

export interface FrozenCapital {
  /** Mean number of jobs in the system, L = λ·W (Little's law). */
  readonly wip: number;
  /** Frozen capital = v·L. A one-off quantity, NOT a flow. */
  readonly frozen: number;
  /** Holding cost flow per unit time = holdingRate·frozen. */
  readonly holdingCostRate: number;
}

/**
 * The "operations ↔ finance" bridge: if each job carries a value v, then
 * `v·L = v·λ·W` is frozen in the system.
 *
 * This is CCC seen through Little's law: CCC is the same W, only for money,
 * and λ is the rate at which money enters the cycle. The practical conclusion:
 * shortening W at constant λ releases `v·λ·ΔW` ONCE plus a savings flow of
 * `holdingRate ×` the released amount.
 *
 * `holdingRate` is given in the same time units as λ and W (e.g. per day if λ
 * is jobs per day). The holding rate of real capital is usually 15–30% per
 * year: interest + storage + obsolescence risk.
 *
 * Caveat the UI must show: v accrues along the process (raw material is
 * cheaper than the finished item), so strictly this is Σ of accumulated value
 * over jobs. A single v per class is an acceptable simplification, but a
 * simplification nonetheless.
 */
export function frozenCapital(valuePerUnit: number, lambda: number, w: number, holdingRate = 0): FrozenCapital {
  if (!Number.isFinite(valuePerUnit) || valuePerUnit < 0) {
    throw new Error(`frozenCapital: стоимость заявки должна быть конечной ≥ 0, получено ${valuePerUnit}`);
  }
  if (!(lambda >= 0) || !Number.isFinite(lambda)) throw new Error(`frozenCapital: λ должно быть конечным ≥ 0, получено ${lambda}`);
  if (!(w >= 0) || !Number.isFinite(w)) throw new Error(`frozenCapital: W должно быть конечным ≥ 0, получено ${w}`);
  if (!(holdingRate >= 0) || !Number.isFinite(holdingRate)) {
    throw new Error(`frozenCapital: ставка держания должна быть конечной ≥ 0, получено ${holdingRate}`);
  }
  const wip = lambda * w;
  const frozen = valuePerUnit * wip;
  return { wip, frozen, holdingCostRate: holdingRate * frozen };
}

export interface CapitalRelease {
  /** Capital released once = v·λ·(W_before − W_after). */
  readonly oneTime: number;
  /** Savings in the holding cost flow per unit time. */
  readonly perPeriod: number;
  /**
   * Capital BURNED by dropped jobs per unit time.
   *
   * Anti-gaming: dropping the queue does not release capital. A job that already
   * has v invested in it and is thrown away takes that money for good. It is
   * reported as a separate line precisely so that "reduced L by dropping" does
   * not read as an improvement.
   */
  readonly burnedByDropped: number;
}

/**
 * How much money a shorter time in the system releases — and how much is
 * burned by dropping along the way.
 *
 * `droppedRate` — dropped jobs per unit time (same unit as λ).
 */
export function capitalRelease(
  valuePerUnit: number,
  lambda: number,
  wBefore: number,
  wAfter: number,
  holdingRate = 0,
  droppedRate = 0,
): CapitalRelease {
  const before = frozenCapital(valuePerUnit, lambda, wBefore, holdingRate);
  const after = frozenCapital(valuePerUnit, lambda, wAfter, holdingRate);
  if (!(droppedRate >= 0) || !Number.isFinite(droppedRate)) {
    throw new Error(`capitalRelease: темп отбрасывания должен быть конечным ≥ 0, получено ${droppedRate}`);
  }
  return {
    oneTime: before.frozen - after.frozen,
    perPeriod: before.holdingCostRate - after.holdingCostRate,
    burnedByDropped: valuePerUnit * droppedRate,
  };
}

/**
 * CCC converted to money through the operating rate: `frozen capital = v·λ·CCC`.
 *
 * Exactly the same arithmetic as `frozenCapital`, but with an explicit name —
 * because the finance department calls it "working capital" and the shop floor
 * calls it "WIP", and the fact that it is the same number is the whole point
 * of the bridge.
 *
 * `throughputPerDay` — jobs (orders) per day, `ccc` — in days.
 */
export function workingCapitalFromCcc(valuePerUnit: number, throughputPerDay: number, ccc: number): number {
  if (!Number.isFinite(ccc)) throw new Error(`workingCapitalFromCcc: CCC должен быть конечным, получено ${ccc}`);
  // a negative CCC is legitimate (the supplier finances the turnover) and gives negative,
  // i.e. released, capital — this is not an input error
  return valuePerUnit * throughputPerDay * ccc;
}

/* ───────────── the Berkeley inequality: own hardware vs cloud ───────────── */

export interface OwnVsCloud {
  /** Unit cost of work on own hardware WITH utilization taken into account. */
  readonly effectiveOwnCost: number;
  /** Unit price of work in the cloud. */
  readonly cloudCost: number;
  readonly cheaper: 'own' | 'cloud' | 'tie';
  /** Utilization at which the costs are equal. */
  readonly breakEvenUtilization: number;
}

/**
 * The inequality from "A View of Cloud Computing" (Armbrust et al., CACM
 * 53(4):50–58, 2010; the tech report UCB/EECS-2009-28 was titled "Above the
 * Clouds"): own hardware is cheaper than cloud only if
 * `Cost_own / Utilization < Cost_cloud`.
 *
 * Meaning: an idle server is paid for in full. It is the same ρ-argument as in
 * the U-curve of `economics.ts`, only expressed in money: dividing by
 * utilization is the financial translation of "capacity is bought whole".
 */
export function ownVsCloud(ownCostPerUnit: number, utilization: number, cloudCostPerUnit: number): OwnVsCloud {
  if (!(ownCostPerUnit >= 0) || !Number.isFinite(ownCostPerUnit)) {
    throw new Error(`ownVsCloud: стоимость своего должна быть конечной ≥ 0, получено ${ownCostPerUnit}`);
  }
  if (!(utilization > 0) || utilization > 1) {
    throw new Error(`ownVsCloud: утилизация должна быть в (0,1], получено ${utilization}`);
  }
  if (!(cloudCostPerUnit > 0) || !Number.isFinite(cloudCostPerUnit)) {
    throw new Error(`ownVsCloud: цена облака должна быть конечной > 0, получено ${cloudCostPerUnit}`);
  }
  const effectiveOwnCost = ownCostPerUnit / utilization;
  const cheaper = effectiveOwnCost < cloudCostPerUnit ? 'own' : effectiveOwnCost > cloudCostPerUnit ? 'cloud' : 'tie';
  return {
    effectiveOwnCost,
    cloudCost: cloudCostPerUnit,
    cheaper,
    breakEvenUtilization: ownCostPerUnit / cloudCostPerUnit,
  };
}
