/**
 * Cross-discipline case 2: "expand or rent". ToC × LP duality × NPV/EAC.
 *
 * The bottleneck is already found. The question on which each of the three
 * disciplines fails alone: **should the capacity shortfall be closed with
 * capital (buy a machine) or operationally (rent, outsource, pay per
 * transaction)?**
 *
 * Three lenses on one question:
 *
 *  • **ToC** — "elevate the constraint". The discipline points unerringly at
 *    WHERE to invest and is silent on two things: how much, and with whose
 *    money. In computable form the advice reads "buy capacity for the
 *    bottleneck while the shadow price is positive" — and in that form it is
 *    wrong (see below).
 *
 *  • **LP / duality** — the shadow price of a resource is the gain from one
 *    unit of extra capacity, but ONLY inside the allowable range of the
 *    right-hand side. This is shown by measurement in `toc.ts` (`rhsRange`)
 *    and is reused here, not rewritten: beyond the range the price drops
 *    (usually to zero), and the naive advice "while the price is > 0" buys
 *    capacity that adds not a cent of throughput.
 *
 *  • **FINANCE** — a throughput gain is not yet profit. A purchased machine
 *    lives L periods and costs money at t=0; rent costs nothing at t=0 and
 *    costs every period. Comparing such options by the present value of costs
 *    (bare NPV/PV) is a mistake: the short-lived option simply pays for fewer
 *    periods and is therefore always "cheaper". The correct tool is **EAC**
 *    (`finance.assetEac`).
 *
 * **A fourth effect that is usually forgotten, and the reason this case is
 * interesting at all.** Elevating the bottleneck shortens time in system W,
 * and so by Little's law shortens L = λ·W and releases the frozen capital v·L
 * (`finance.frozenCapital` / `capitalRelease`). This cash flow lives outside
 * throughput: neither ToC nor LP duality sees it, because the LP mix model
 * knows nothing about time. The measurement below shows it is not cosmetic —
 * it can flip the choice, and above all it keeps growing BEYOND the
 * shadow-price range, where marginal throughput is already zero.
 *
 * The "capacity → time" bridge here is deliberately the simplest possible: the
 * bottleneck as M/M/1, with the service rate proportional to the purchased
 * capacity, `μ = μ_base · (b + Δ)/b`. This simplification is stated openly: it
 * overstates the effect compared to M/M/c and does not suit networks. Its role
 * is to make the effect COMPUTABLE and sign-definite, not accurate to a
 * percent.
 *
 * Project invariant: numbers are computed by analytic. No function here
 * introduces its own arithmetic where it already exists in `toc.ts`,
 * `finance.ts`, `queues.ts`.
 */

import {
  lpMix,
  elevationPrice,
  type MixProduct,
  type MixResource,
  type ElevationPrice,
} from './toc.js';
import { assetEac, capitalRelease } from './finance.js';
import { mm1 } from './queues.js';

/* ────────────────────────── input ────────────────────────── */

export type PlanKind = 'capex' | 'opex' | 'none';

/**
 * A way to add capacity to the bottleneck.
 *
 * The same capacity increase can be bought (`capex`: price at t=0, service
 * life, salvage value) or rented (`opex`: nothing at t=0, a fee per period,
 * life = contract length). Different `life` values are exactly the case where
 * bare PV misleads.
 */
export interface CapacityOption {
  readonly name: string;
  readonly kind: 'capex' | 'opex';
  /** capacity of the constraint resource that ONE lot provides per period */
  readonly capacityPerLot: number;
  /** one-off price of a lot at t=0 (usually 0 for rent) */
  readonly capexPerLot?: number;
  /** cost per period per lot: maintenance of an owned asset, or the rental fee */
  readonly opexPerLotPerPeriod: number;
  /** service life of the asset or contract length, whole periods > 0 */
  readonly life: number;
  /** salvage value of a lot at the end of its life (an inflow) */
  readonly salvagePerLot?: number;
  /** how many lots are available at all */
  readonly maxLots: number;
}

/**
 * Flow through the bottleneck — the bridge to frozen capital.
 *
 * Without it the finance lens sees only throughput and costs and
 * systematically undervalues a large purchase.
 */
export interface FlowContext {
  /** arrival rate of work at the bottleneck, units/period */
  readonly lambda: number;
  /** service rate of the bottleneck BEFORE expansion, units/period; requires μ > λ */
  readonly muBase: number;
  /** value of one job in the system (how much money is frozen in a unit of WIP) */
  readonly valuePerUnit: number;
  /**
   * Holding rate ON TOP of the cost of capital per period: storage, insurance,
   * obsolescence risk. Defaults to 0.
   *
   * The split matters: the cost of capital itself already enters the benefit
   * through the discount rate `rate` (see `capitalBenefitPerPeriod`), and
   * passing the full "20% a year" here would count the money twice.
   */
  readonly holdingRate?: number;
}

export interface ElevateContext {
  readonly products: readonly MixProduct[];
  readonly resources: readonly MixResource[];
  /** index of the constraint resource being expanded */
  readonly resourceIndex: number;
  /** discount rate per period */
  readonly rate: number;
  readonly options: readonly CapacityOption[];
  /** without it the benefit from released capital counts as zero */
  readonly flow?: FlowContext;
}

function checkOption(o: CapacityOption, i: number): void {
  const where = `crossdisc-elevate: вариант ${i} (${o.name})`;
  if (!(o.capacityPerLot > 0) || !Number.isFinite(o.capacityPerLot)) {
    throw new Error(`${where}: capacityPerLot должен быть конечным > 0`);
  }
  const capex = o.capexPerLot ?? 0;
  if (!(capex >= 0) || !Number.isFinite(capex)) throw new Error(`${where}: capexPerLot должен быть конечным ≥ 0`);
  if (!(o.opexPerLotPerPeriod >= 0) || !Number.isFinite(o.opexPerLotPerPeriod)) {
    throw new Error(`${where}: opexPerLotPerPeriod должен быть конечным ≥ 0`);
  }
  if (!Number.isInteger(o.life) || o.life <= 0) throw new Error(`${where}: life должен быть целым > 0`);
  if (!Number.isInteger(o.maxLots) || o.maxLots < 0) throw new Error(`${where}: maxLots должен быть целым ≥ 0`);
  const salvage = o.salvagePerLot ?? 0;
  if (!Number.isFinite(salvage) || salvage < 0) throw new Error(`${where}: salvagePerLot должен быть конечным ≥ 0`);
}

export function checkElevateContext(ctx: ElevateContext): void {
  if (ctx.resourceIndex < 0 || ctx.resourceIndex >= ctx.resources.length) {
    throw new Error(`crossdisc-elevate: нет ресурса с индексом ${ctx.resourceIndex}`);
  }
  if (!Number.isFinite(ctx.rate) || ctx.rate <= -1) throw new Error('crossdisc-elevate: rate должен быть конечным > −1');
  if (ctx.options.length === 0) throw new Error('crossdisc-elevate: нужен хотя бы один вариант мощности');
  ctx.options.forEach(checkOption);
  const base = ctx.resources[ctx.resourceIndex]!.capacity;
  if (!(base > 0)) throw new Error('crossdisc-elevate: мощность расширяемого ресурса должна быть > 0');
  if (ctx.flow) {
    const f = ctx.flow;
    if (!(f.lambda > 0) || !Number.isFinite(f.lambda)) throw new Error('crossdisc-elevate: flow.lambda должен быть конечным > 0');
    if (!(f.muBase > f.lambda)) throw new Error('crossdisc-elevate: flow.muBase должен быть строго больше λ (иначе W не определено)');
    if (!(f.valuePerUnit >= 0) || !Number.isFinite(f.valuePerUnit)) {
      throw new Error('crossdisc-elevate: flow.valuePerUnit должен быть конечным ≥ 0');
    }
    const h = f.holdingRate ?? 0;
    if (!(h >= 0) || !Number.isFinite(h)) throw new Error('crossdisc-elevate: flow.holdingRate должен быть конечным ≥ 0');
  }
}

/* ────────────── lenses 1+2: how much capacity makes sense at all ────────────── */

/** Throughput (Σ T·x) at bottleneck capacity `b + Δ`. LP truth, not an extrapolation. */
export function throughputAtDelta(ctx: ElevateContext, delta: number): number {
  checkElevateContext(ctx);
  if (!Number.isFinite(delta)) throw new Error('crossdisc-elevate: Δ должна быть конечной');
  const base = ctx.resources[ctx.resourceIndex]!.capacity;
  if (base + delta < 0) throw new Error('crossdisc-elevate: мощность после изменения не может быть отрицательной');
  const resources = ctx.resources.map((r, i) => (i === ctx.resourceIndex ? { ...r, capacity: r.capacity + delta } : r));
  const plan = lpMix(ctx.products, resources);
  if (!Number.isFinite(plan.throughput)) throw new Error('crossdisc-elevate: ЛП не дал оптимума при Δ=' + delta);
  return plan.throughput;
}

/** Throughput gain per period from Δ of capacity — the truth the shadow price is checked against. */
export function marginalGain(ctx: ElevateContext, delta: number): number {
  return throughputAtDelta(ctx, delta) - throughputAtDelta(ctx, 0);
}

/**
 * Shadow price of the constraint resource and its validity range — from `toc.ts`.
 *
 * A separate wrapper exists because the call is expensive (bisection over
 * simplex), and all functions below accept an already computed range instead
 * of recomputing it.
 */
export function elevateRange(ctx: ElevateContext): ElevationPrice {
  checkElevateContext(ctx);
  return elevationPrice(ctx.products, ctx.resources, ctx.resourceIndex);
}

/* ────────────── bridge: capacity → time → frozen capital ────────────── */

export interface CapitalBenefit {
  /** mean time in system before expansion */
  readonly wBefore: number;
  /** and after */
  readonly wAfter: number;
  /** working capital released once, v·λ·(W_before − W_after) */
  readonly oneTime: number;
  /** part of the per-period benefit due to the cost of capital: oneTime·rate */
  readonly costOfCapitalPart: number;
  /** part due to holding costs: oneTime·holdingRate */
  readonly holdingPart: number;
  /** total benefit per period = oneTime·(rate + holdingRate) */
  readonly perPeriod: number;
}

/**
 * How much money per period faster turnover brings when Δ of capacity is bought.
 *
 * The one-off release `oneTime` is converted into a flow rigorously, not by
 * eye. Capital is released at t=0 and tied up again when the capacity goes
 * away, at t=L. Its present value is `oneTime·(1 − (1+r)^−L)`, and the
 * per-period equivalent is that divided by the annuity factor
 * `AF(r,L) = (1 − (1+r)^−L)/r`, which gives exactly `oneTime·r` — independent
 * of L. The test checks this by a SECOND route (via `annuityFactor`), not by
 * repeating this same formula.
 *
 * On top comes `oneTime·holdingRate` — the saving on storage/insurance that
 * the cost of capital does not cover.
 */
export function capitalBenefitPerPeriod(ctx: ElevateContext, delta: number): CapitalBenefit {
  checkElevateContext(ctx);
  const f = ctx.flow;
  if (!f || delta === 0) {
    return { wBefore: 0, wAfter: 0, oneTime: 0, costOfCapitalPart: 0, holdingPart: 0, perPeriod: 0 };
  }
  const base = ctx.resources[ctx.resourceIndex]!.capacity;
  const muAfter = (f.muBase * (base + delta)) / base;
  if (!(muAfter > f.lambda)) {
    throw new Error('crossdisc-elevate: после изменения мощности μ ≤ λ — время в системе не определено');
  }
  const wBefore = mm1(f.lambda, f.muBase).W;
  const wAfter = mm1(f.lambda, muAfter).W;
  const holding = f.holdingRate ?? 0;
  const rel = capitalRelease(f.valuePerUnit, f.lambda, wBefore, wAfter, holding);
  const costOfCapitalPart = rel.oneTime * ctx.rate;
  const holdingPart = rel.perPeriod; // = oneTime·holdingRate
  return {
    wBefore,
    wAfter,
    oneTime: rel.oneTime,
    costOfCapitalPart,
    holdingPart,
    perPeriod: costOfCapitalPart + holdingPart,
  };
}

/* ────────────────────────── purchase plan ────────────────────────── */

export interface PurchasePlan {
  readonly optionName: string;
  /** −1 for the "do nothing" plan */
  readonly optionIndex: number;
  readonly kind: PlanKind;
  readonly lots: number;
  readonly deltaCapacity: number;
  /** throughput gain per period — LP truth */
  readonly throughputGain: number;
  /** what the linear extrapolation of the shadow price promised: y·Δ */
  readonly linearExpectation: number;
  /** capacity bought BEYOND the shadow-price range */
  readonly wastedCapacity: number;
  /** present value of costs over the service life — NOT comparable across different life values */
  readonly pvCost: number;
  /** equivalent cost per period — this one is comparable */
  readonly eacCost: number;
  /** benefit per period from released working capital */
  readonly capitalBenefit: number;
  /** net benefit per period = throughput + capital − EAC */
  readonly netPerPeriod: number;
}

/** The "change nothing" plan — a legitimate answer that must take part in the comparison. */
export function doNothingPlan(): PurchasePlan {
  return {
    optionName: 'ничего не менять',
    optionIndex: -1,
    kind: 'none',
    lots: 0,
    deltaCapacity: 0,
    throughputGain: 0,
    linearExpectation: 0,
    wastedCapacity: 0,
    pvCost: 0,
    eacCost: 0,
    capitalBenefit: 0,
    netPerPeriod: 0,
  };
}

/**
 * Full evaluation of one plan: how many lots of which option.
 *
 * The three numbers are computed by DIFFERENT routes: throughput by simplex,
 * costs by `finance.assetEac`, capital via `queues.mm1` +
 * `finance.capitalRelease`. None is derived from another, so their sum is not
 * self-consistent by construction and can be checked.
 */
export function planFor(ctx: ElevateContext, optionIndex: number, lots: number, range?: ElevationPrice): PurchasePlan {
  checkElevateContext(ctx);
  if (optionIndex < 0 || optionIndex >= ctx.options.length) {
    throw new Error(`crossdisc-elevate: нет варианта с индексом ${optionIndex}`);
  }
  if (!Number.isInteger(lots) || lots < 0) throw new Error('crossdisc-elevate: число лотов должно быть целым ≥ 0');
  const o = ctx.options[optionIndex]!;
  if (lots > o.maxLots) throw new Error(`crossdisc-elevate: у варианта ${o.name} доступно только ${o.maxLots} лотов`);
  if (lots === 0) return doNothingPlan();

  const delta = o.capacityPerLot * lots;
  const r = range ?? elevateRange(ctx);
  const allowable = r.allowableIncrease;
  const wasted = Number.isFinite(allowable) ? Math.max(0, delta - allowable) : 0;

  const eac = assetEac(
    {
      name: o.name,
      capex: (o.capexPerLot ?? 0) * lots,
      opexPerPeriod: o.opexPerLotPerPeriod * lots,
      life: o.life,
      salvage: (o.salvagePerLot ?? 0) * lots,
    },
    ctx.rate,
  );

  const gain = marginalGain(ctx, delta);
  const capital = capitalBenefitPerPeriod(ctx, delta);

  return {
    optionName: o.name,
    optionIndex,
    kind: o.kind,
    lots,
    deltaCapacity: delta,
    throughputGain: gain,
    linearExpectation: r.shadowPrice * delta,
    wastedCapacity: wasted,
    pvCost: eac.pvCost,
    eacCost: eac.eac,
    capitalBenefit: capital.perPeriod,
    netPerPeriod: gain + capital.perPeriod - eac.eac,
  };
}

/* ────────────────────────── three lenses ────────────────────────── */

/**
 * ToC LENS: "elevate the constraint" — buy capacity for the bottleneck, and
 * keep buying while the shadow price is positive, i.e. the whole available
 * volume of the capital option.
 *
 * This is not a straw man but a literal translation of the five focusing steps
 * into action: step 4 (elevate) says "buy capacity where the chain breaks" and
 * contains neither a stopping criterion nor a choice between buying and
 * renting. If the option set has no capital option, the lens takes the first
 * available one.
 */
export function tocLens(ctx: ElevateContext, range?: ElevationPrice): PurchasePlan {
  checkElevateContext(ctx);
  const r = range ?? elevateRange(ctx);
  if (!(r.shadowPrice > 0)) return doNothingPlan(); // the price is zero — even ToC does not advise expanding
  let idx = ctx.options.findIndex((o) => o.kind === 'capex' && o.maxLots > 0);
  if (idx === -1) idx = ctx.options.findIndex((o) => o.maxLots > 0);
  if (idx === -1) return doNothingPlan();
  return planFor(ctx, idx, ctx.options[idx]!.maxLots, r);
}

/**
 * DUALITY LENS: the same capital option, but stop at the boundary of the
 * allowable right-hand-side range — beyond it the shadow price does not hold.
 *
 * Exactly the correction that `toc.rhsRange` established by measurement. It
 * removes the overpayment for idle capacity but still knows nothing about
 * service life or the price of money: the range is about LP physics, not cash.
 */
export function shadowPriceLens(ctx: ElevateContext, range?: ElevationPrice): PurchasePlan {
  checkElevateContext(ctx);
  const r = range ?? elevateRange(ctx);
  if (!(r.shadowPrice > 0)) return doNothingPlan();
  let idx = ctx.options.findIndex((o) => o.kind === 'capex' && o.maxLots > 0);
  if (idx === -1) idx = ctx.options.findIndex((o) => o.maxLots > 0);
  if (idx === -1) return doNothingPlan();
  const o = ctx.options[idx]!;
  const byRange = Number.isFinite(r.allowableIncrease)
    ? Math.floor(r.allowableIncrease / o.capacityPerLot + 1e-9)
    : o.maxLots;
  return planFor(ctx, idx, Math.max(0, Math.min(o.maxLots, byRange)), r);
}

/**
 * FINANCE LENS: enumerate all options and all volumes, score each by net
 * benefit per period (throughput + released capital − EAC) and pick the
 * maximum, including "change nothing".
 *
 * Enumeration rather than a formula: the objective is not concave — throughput
 * is piecewise linear and stops at the range boundary, while the capital
 * benefit is concave in Δ. Any "marginal" criterion may stop at a local kink
 * here.
 */
export function financeLens(ctx: ElevateContext, range?: ElevationPrice): PurchasePlan {
  checkElevateContext(ctx);
  const r = range ?? elevateRange(ctx);
  let best = doNothingPlan();
  ctx.options.forEach((o, i) => {
    for (let lots = 1; lots <= o.maxLots; lots++) {
      const p = planFor(ctx, i, lots, r);
      if (p.netPerPeriod > best.netPerPeriod) best = p;
    }
  });
  return best;
}

export interface ElevateVerdict {
  readonly byToc: PurchasePlan;
  readonly byShadowPrice: PurchasePlan;
  readonly byFinance: PurchasePlan;
  /** how much per period is lost by deciding with the ToC lens alone */
  readonly costOfTocLens: number;
  readonly costOfShadowPriceLens: number;
  /** the same in % of the optimum; Infinity if the optimum = 0 (nothing to compare with) */
  readonly costOfTocLensPct: number;
  readonly costOfShadowPriceLensPct: number;
  /** which single-discipline lens is closer to the optimum */
  readonly closest: 'toc' | 'shadowPrice';
  /** whether the ToC answer matched the optimum — "where ToC is right" as a boolean */
  readonly tocOptimal: boolean;
  readonly range: ElevationPrice;
}

/** All three answers at once and the cost of each single-discipline lens, in money per period. */
export function elevateThreeWays(ctx: ElevateContext, tol = 1e-9): ElevateVerdict {
  const range = elevateRange(ctx);
  const byToc = tocLens(ctx, range);
  const byShadowPrice = shadowPriceLens(ctx, range);
  const byFinance = financeLens(ctx, range);
  const denom = Math.abs(byFinance.netPerPeriod);
  const pct = (loss: number): number => (denom > tol ? (loss / denom) * 100 : Number.POSITIVE_INFINITY);
  const costToc = byFinance.netPerPeriod - byToc.netPerPeriod;
  const costShadow = byFinance.netPerPeriod - byShadowPrice.netPerPeriod;
  return {
    byToc,
    byShadowPrice,
    byFinance,
    costOfTocLens: costToc,
    costOfShadowPriceLens: costShadow,
    costOfTocLensPct: pct(costToc),
    costOfShadowPriceLensPct: pct(costShadow),
    closest: costToc < costShadow ? 'toc' : 'shadowPrice',
    tocOptimal: costToc <= tol,
    range,
  };
}

/* ─────────── the cost of the naive advice "while the shadow price is > 0" ─────────── */

export interface NaiveElevationCost {
  readonly shadowPrice: number;
  readonly allowableIncrease: number;
  /** how much capacity the naive advice buys */
  readonly deltaBought: number;
  /** the throughput gain it promises: y·Δ */
  readonly expectedGain: number;
  /** the actual gain by LP */
  readonly actualGain: number;
  /** promised minus received, money per period */
  readonly shortfall: number;
  /** the share of the promise that does not exist, % */
  readonly shortfallPct: number;
  /** capacity bought beyond the range */
  readonly wastedCapacity: number;
  readonly naiveNet: number;
  readonly boundedNet: number;
  /** how much per period is lost by following the naive advice instead of "up to the boundary" */
  readonly lossPerPeriod: number;
}

/**
 * The cost of the advice "expand while the shadow price is > 0", as a number.
 *
 * Two different numbers that must not be confused:
 *  · `shortfall` — throughput that the linear extrapolation promised and that
 *    never appeared (a pure model error);
 *  · `lossPerPeriod` — cash lost compared to stopping at the range boundary
 *    (the model error, paid for with the EAC of the extra capacity).
 *
 * The second is never smaller than the first by accident: the extra capacity
 * not only adds no throughput but also costs money every period.
 */
export function naiveElevationCost(ctx: ElevateContext): NaiveElevationCost {
  const range = elevateRange(ctx);
  const naive = tocLens(ctx, range);
  const bounded = shadowPriceLens(ctx, range);
  const expected = range.shadowPrice * naive.deltaCapacity;
  const actual = naive.throughputGain;
  const shortfall = expected - actual;
  return {
    shadowPrice: range.shadowPrice,
    allowableIncrease: range.allowableIncrease,
    deltaBought: naive.deltaCapacity,
    expectedGain: expected,
    actualGain: actual,
    shortfall,
    shortfallPct: expected > 0 ? (shortfall / expected) * 100 : 0,
    wastedCapacity: naive.wastedCapacity,
    naiveNet: naive.netPerPeriod,
    boundedNet: bounded.netPerPeriod,
    lossPerPeriod: bounded.netPerPeriod - naive.netPerPeriod,
  };
}

/* ─────────── CapEx versus OpEx — EAC versus bare NPV ─────────── */

export interface EacRow {
  readonly name: string;
  readonly kind: 'capex' | 'opex';
  readonly lots: number;
  readonly deltaCapacity: number;
  readonly life: number;
  /** present value of costs over ITS OWN service life */
  readonly pvCost: number;
  /** equivalent cost per period */
  readonly eac: number;
}

export interface EacComparison {
  /** required capacity, resource units per period */
  readonly target: number;
  readonly rows: readonly EacRow[];
  /** cheapest by EAC — the right answer */
  readonly byEac: string;
  /** cheapest by bare PV of costs — what "I'll compare NPV" would pick */
  readonly byRawPv: string;
  /** true if bare PV points to a DIFFERENT option than EAC */
  readonly pvMisleads: boolean;
  /** overpayment per period for the option picked by bare PV */
  readonly pvMistakeCostPerPeriod: number;
  /** ratio of the service lives of the compared options */
  readonly lifeRatio: number;
}

/**
 * Compares ways to close a capacity shortfall of `target` — via EAC and, for
 * contrast, via the bare PV of costs.
 *
 * The trap is reproduced fairly: each option is taken in the minimum number of
 * lots that covers `target` and reduced to "what it costs per period". Bare PV
 * systematically favours the option with the SHORT life — it simply pays for
 * fewer periods, not less money. `lifeRatio` shows how much reason there is to
 * distrust PV: with equal lives PV and EAC always rank identically.
 */
export function capexVsOpexByEac(ctx: ElevateContext, target: number): EacComparison {
  checkElevateContext(ctx);
  if (!(target > 0) || !Number.isFinite(target)) throw new Error('crossdisc-elevate: target должен быть конечным > 0');
  const rows: EacRow[] = [];
  ctx.options.forEach((o) => {
    const lots = Math.ceil(target / o.capacityPerLot - 1e-9);
    if (lots <= 0 || lots > o.maxLots) return; // the option cannot cover the need
    const e = assetEac(
      {
        name: o.name,
        capex: (o.capexPerLot ?? 0) * lots,
        opexPerPeriod: o.opexPerLotPerPeriod * lots,
        life: o.life,
        salvage: (o.salvagePerLot ?? 0) * lots,
      },
      ctx.rate,
    );
    rows.push({
      name: o.name,
      kind: o.kind,
      lots,
      deltaCapacity: o.capacityPerLot * lots,
      life: o.life,
      pvCost: e.pvCost,
      eac: e.eac,
    });
  });
  if (rows.length === 0) throw new Error('crossdisc-elevate: ни один вариант не закрывает требуемую мощность');

  const cheapest = <K extends 'eac' | 'pvCost'>(key: K): EacRow => rows.reduce((a, b) => (b[key] < a[key] ? b : a));
  const byEacRow = cheapest('eac');
  const byPvRow = cheapest('pvCost');
  const lives = rows.map((r) => r.life);
  return {
    target,
    rows,
    byEac: byEacRow.name,
    byRawPv: byPvRow.name,
    pvMisleads: byPvRow.name !== byEacRow.name,
    pvMistakeCostPerPeriod: byPvRow.eac - byEacRow.eac,
    lifeRatio: Math.max(...lives) / Math.min(...lives),
  };
}

/* ────── does accounting for released capital flip the decision ────── */

export interface CapitalFlip {
  /** what the finance lens would pick WITHOUT counting released capital */
  readonly withoutCapital: PurchasePlan;
  /** and what it picks when counting it */
  readonly withCapital: PurchasePlan;
  /** the decision changed (the option OR the volume) */
  readonly flipped: boolean;
  /** the option itself changed (buy↔rent) */
  readonly changedOption: boolean;
  /** the volume changed, with the same option */
  readonly changedLots: boolean;
  /** full (capital included) net benefit of the plan picked without counting capital */
  readonly netOfIgnoringCapital: number;
  /** the cost of not counting capital, money per period; always ≥ 0 */
  readonly costOfIgnoring: number;
}

/**
 * Whether accounting for released capital flips the "expand or rent" decision
 * — and what ignoring it costs.
 *
 * The mechanism that makes a flip possible at all: the capital benefit keeps
 * growing with Δ AFTER marginal throughput has hit the boundary of the
 * shadow-price range. So there is a region where the LP lens says "more
 * capacity is useless" while the cash says "no, it still pays off — through
 * faster turnover". Neither ToC nor duality sees this: the mix model knows
 * nothing about time.
 */
export function capitalFlip(ctx: ElevateContext): CapitalFlip {
  checkElevateContext(ctx);
  const range = elevateRange(ctx);
  const withCapital = financeLens(ctx, range);
  const { flow: _drop, ...rest } = ctx;
  const blind: ElevateContext = rest;
  const withoutCapital = financeLens(blind, range);
  const full =
    withoutCapital.optionIndex === -1
      ? doNothingPlan()
      : planFor(ctx, withoutCapital.optionIndex, withoutCapital.lots, range);
  return {
    withoutCapital,
    withCapital,
    flipped: withoutCapital.optionIndex !== withCapital.optionIndex || withoutCapital.lots !== withCapital.lots,
    changedOption: withoutCapital.optionIndex !== withCapital.optionIndex,
    changedLots: withoutCapital.optionIndex === withCapital.optionIndex && withoutCapital.lots !== withCapital.lots,
    netOfIgnoringCapital: full.netPerPeriod,
    costOfIgnoring: withCapital.netPerPeriod - full.netPerPeriod,
  };
}

/* ──────── boundaries: at which parameters the "wrong" lens becomes right ──────── */

function bisectBoundary(pred: (x: number) => boolean, lo: number, hi: number, iters = 60): number | null {
  // a boundary exists only if the ends lie on DIFFERENT sides of the predicate
  if (pred(lo) || !pred(hi)) return null;
  let a = lo;
  let b = hi;
  for (let i = 0; i < iters; i++) {
    const m = (a + b) / 2;
    if (pred(m)) b = m;
    else a = m;
  }
  return (a + b) / 2;
}

/**
 * The job value `v` at which accounting for released capital starts to change
 * the decision.
 *
 * Below the boundary the capital exists but is too small to outweigh the EAC
 * difference — and then "forgot about working capital" costs nothing. Above
 * it, the decision flips. `null` if there is no flip anywhere on [lo, hi] (or
 * it is already present at the left end): silently returning the edge would
 * pass off a search bound as the answer. That `null` is the honest answer
 * "does not flip".
 *
 * Requires `ctx.flow`: without a flow there is no capital at all and the
 * question is meaningless.
 */
export function valueWhereCapitalFlips(
  ctx: ElevateContext,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 1e6 },
): number | null {
  checkElevateContext(ctx);
  if (!ctx.flow) throw new Error('crossdisc-elevate: valueWhereCapitalFlips требует flow');
  if (!(bounds.hi > bounds.lo)) throw new Error('crossdisc-elevate: bounds.hi должен быть больше bounds.lo');
  const flow = ctx.flow;
  const range = elevateRange(ctx);
  const flipsAt = (v: number): boolean => {
    const probe: ElevateContext = { ...ctx, flow: { ...flow, valuePerUnit: v } };
    const withCap = financeLens(probe, range);
    const blind = financeLens({ ...ctx, flow: { ...flow, valuePerUnit: 0 } }, range);
    return withCap.optionIndex !== blind.optionIndex || withCap.lots !== blind.lots;
  };
  return bisectBoundary(flipsAt, bounds.lo, bounds.hi);
}

/**
 * The rental rate at which the ToC advice "expand with capital" becomes RIGHT.
 *
 * This is a mandatory sanity check of the case. If "buy" lost at any rental
 * price, the problem would be a trap, not a lesson: the ranking is set by
 * PRICES, not by physics (the same conclusion as for free levers). The
 * function bisects for the boundary along `opexPerLotPerPeriod` of the rental
 * option.
 *
 * `null` if renting wins (or loses) over the whole range — then the
 * configuration is unsuitable as a teaching case, and that must be known, not
 * hidden.
 */
export function rentPriceWhereBuyingWins(
  ctx: ElevateContext,
  opexOptionIndex: number,
  bounds: { lo: number; hi: number } = { lo: 0, hi: 1e6 },
): number | null {
  checkElevateContext(ctx);
  if (opexOptionIndex < 0 || opexOptionIndex >= ctx.options.length) {
    throw new Error(`crossdisc-elevate: нет варианта с индексом ${opexOptionIndex}`);
  }
  if (!(bounds.hi > bounds.lo)) throw new Error('crossdisc-elevate: bounds.hi должен быть больше bounds.lo');
  const range = elevateRange(ctx);
  const buyWinsAt = (rent: number): boolean => {
    const options = ctx.options.map((o, i) => (i === opexOptionIndex ? { ...o, opexPerLotPerPeriod: rent } : o));
    const best = financeLens({ ...ctx, options }, range);
    return best.kind === 'capex';
  };
  return bisectBoundary(buyWinsAt, bounds.lo, bounds.hi);
}
