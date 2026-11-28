/**
 * "Where the money leaks": TDABC breakdown and the reconciliation of two
 * accounting schools.
 *
 * ═══ The idea this exists for ═══
 *
 * Classic ABC asks people "what percentage of your time do you spend on X",
 * and people answer with percentages that add up to 100. Nobody answers
 * "30% of the time I am idle". So the driver rate is computed as if the
 * resource were fully loaded, and **the cost of idle time is smeared over the
 * served requests** — they pay for someone else's idleness, and it shows nowhere.
 *
 * Time-Driven ABC computes the rate from PRACTICAL capacity, not from actual
 * consumption, and the difference comes out as **a separate "unused capacity"
 * line**. The identity that proves it, checked here by a test:
 * `Σ(traditional rate × volume) − Σ(TDABC rate × volume) = cost of idle time`.
 * The smeared and the separated amounts are literally the same money.
 *
 * ═══ Anchor (primary source read verbatim) ═══
 *
 * Kaplan R. S., Anderson S. R., "Time-Driven Activity-Based Costing",
 * HBS Working Paper 04-045, pp. 6–9:
 * $560,000/quarter ÷ 700,000 min of practical capacity = **$0.80/min**;
 * unit times **40 / 220 / 250** min → rates **$32 / $176 / $200**;
 * volumes **9,800 / 280 / 500** → 578,600 min = $462,880 (**83%** of capacity);
 * unused capacity **121,400 min = $97,120**.
 * Practical capacity: 28 employees × 31,680 min/quarter, "practical
 * capacity at about 80% of theoretical" → ≈25,000 min per person → 700,000.
 *
 * An earlier draft used 8/44/50 min at volumes 49,000/1,400/2,500 — that was
 * **disproved** against the primary source. The products match to the minute,
 * so "the reconstruction added up" — which is exactly why a reconstruction
 * that adds up confirms nothing.
 *
 * Pure functions, no React and no side effects.
 */

/* ─────────────────────── capacity and its rate ─────────────────────── */

/**
 * Practical capacity as a share of theoretical capacity.
 *
 * Kaplan & Anderson (WP 04-045, p. 6): "Often practical capacity is estimated
 * as a percentage, say 80% or 85%, of theoretical capacity" — breaks, arrival
 * and departure, work-related reading; for machines — maintenance and repair.
 * The default 0.8 comes from their own numeric example (28 × 31,680 → ≈700,000).
 */
export function practicalCapacity(theoreticalUnits: number, fraction = 0.8): number {
  if (!(theoreticalUnits > 0) || !Number.isFinite(theoreticalUnits)) {
    throw new Error(`practicalCapacity: теоретическая мощность должна быть конечной > 0, получено ${theoreticalUnits}`);
  }
  if (!(fraction > 0) || fraction > 1) {
    throw new Error(`practicalCapacity: доля должна быть в (0,1], получено ${fraction}`);
  }
  return theoreticalUnits * fraction;
}

/**
 * Capacity cost rate: `cost of capacity supplied ÷ practical capacity`.
 *
 * The denominator is practical capacity, NOT the time actually consumed.
 * Plugging in actual consumption is exactly the mistake that makes idle time
 * vanish from the report: the rate rises just enough to "eat" the unused part,
 * and the total always adds up to 100%.
 */
export function capacityCostRate(costSupplied: number, practicalCapacityUnits: number): number {
  if (!(costSupplied >= 0) || !Number.isFinite(costSupplied)) {
    throw new Error(`capacityCostRate: стоимость мощности должна быть конечной ≥ 0, получено ${costSupplied}`);
  }
  if (!(practicalCapacityUnits > 0) || !Number.isFinite(practicalCapacityUnits)) {
    throw new Error(`capacityCostRate: практическая мощность должна быть конечной > 0, получено ${practicalCapacityUnits}`);
  }
  return costSupplied / practicalCapacityUnits;
}

/* ─────────────────────────── TDABC report ─────────────────────────── */

export interface TdabcActivity {
  readonly name: string;
  /** Time per single execution (min). */
  readonly unitTime: number;
  /** How many times it was executed in the period. */
  readonly quantity: number;
}

export interface TdabcLine {
  readonly name: string;
  readonly unitTime: number;
  readonly quantity: number;
  /** Driver rate = unitTime × capacity cost rate. */
  readonly driverRate: number;
  readonly totalMinutes: number;
  readonly totalCost: number;
}

export interface TdabcReport {
  readonly capacityCostRate: number;
  readonly lines: readonly TdabcLine[];
  readonly usedMinutes: number;
  readonly usedCost: number;
  readonly suppliedMinutes: number;
  readonly suppliedCost: number;
  /** The separate line — the whole point of the method. May be negative: see below. */
  readonly unusedMinutes: number;
  readonly unusedCost: number;
  readonly utilization: number;
}

/**
 * Breakdown of a period: how much capacity was absorbed by work and how much
 * was burned by idle time.
 *
 * A negative "unused capacity" is a legitimate result, not an error: it means
 * actual consumption exceeded practical capacity, i.e. overtime / overload.
 * It must not be clamped to zero — the overload would become invisible exactly
 * like idle time in classic ABC.
 */
export function tdabcReport(
  costSupplied: number,
  practicalCapacityMinutes: number,
  activities: readonly TdabcActivity[],
): TdabcReport {
  const rate = capacityCostRate(costSupplied, practicalCapacityMinutes);
  if (activities.length === 0) throw new Error('tdabcReport: нужна хотя бы одна операция');
  const lines: TdabcLine[] = activities.map((a) => {
    if (!(a.unitTime >= 0) || !Number.isFinite(a.unitTime)) {
      throw new Error(`tdabcReport: unitTime «${a.name}» должно быть конечным ≥ 0, получено ${a.unitTime}`);
    }
    if (!(a.quantity >= 0) || !Number.isFinite(a.quantity)) {
      throw new Error(`tdabcReport: quantity «${a.name}» должно быть конечным ≥ 0, получено ${a.quantity}`);
    }
    const totalMinutes = a.unitTime * a.quantity;
    return {
      name: a.name,
      unitTime: a.unitTime,
      quantity: a.quantity,
      driverRate: a.unitTime * rate,
      totalMinutes,
      totalCost: totalMinutes * rate,
    };
  });
  const usedMinutes = lines.reduce((s, l) => s + l.totalMinutes, 0);
  const usedCost = lines.reduce((s, l) => s + l.totalCost, 0);
  return {
    capacityCostRate: rate,
    lines,
    usedMinutes,
    usedCost,
    suppliedMinutes: practicalCapacityMinutes,
    suppliedCost: costSupplied,
    unusedMinutes: practicalCapacityMinutes - usedMinutes,
    unusedCost: (practicalCapacityMinutes - usedMinutes) * rate,
    utilization: usedMinutes / practicalCapacityMinutes,
  };
}

export interface AbcSurveyActivity {
  readonly name: string;
  /** Share of time from the employee survey (0..1). The shares sum to 1 by construction of the method. */
  readonly timeShare: number;
  readonly quantity: number;
}

export interface AbcLine {
  readonly name: string;
  readonly assignedCost: number;
  readonly quantity: number;
  readonly driverRate: number;
}

/**
 * Classic survey-based ABC: the whole cost is allocated by time shares.
 *
 * The sum of assigned costs ALWAYS equals the cost supplied — because the
 * shares sum to 1. That is where the smearing comes from: idle time physically
 * does not exist in this model, there is no line for it.
 *
 * Anchor from the same primary source (WP 04-045, p. 4): shares 70% / 10% / 20%
 * of $560,000 at volumes 9,800 / 280 / 500 → **$40 / $200 / $224** per
 * operation — versus the TDABC rates $32 / $176 / $200.
 */
export function traditionalAbc(costSupplied: number, activities: readonly AbcSurveyActivity[]): AbcLine[] {
  if (!(costSupplied >= 0) || !Number.isFinite(costSupplied)) {
    throw new Error(`traditionalAbc: стоимость должна быть конечной ≥ 0, получено ${costSupplied}`);
  }
  if (activities.length === 0) throw new Error('traditionalAbc: нужна хотя бы одна операция');
  const shareSum = activities.reduce((s, a) => s + a.timeShare, 0);
  if (Math.abs(shareSum - 1) > 1e-9) {
    throw new Error(`traditionalAbc: доли времени должны давать 1, получено ${shareSum}`);
  }
  return activities.map((a) => {
    if (!(a.quantity > 0) || !Number.isFinite(a.quantity)) {
      throw new Error(`traditionalAbc: quantity «${a.name}» должно быть конечным > 0, получено ${a.quantity}`);
    }
    const assignedCost = costSupplied * a.timeShare;
    return { name: a.name, assignedCost, quantity: a.quantity, driverRate: assignedCost / a.quantity };
  });
}

/**
 * How much idle cost classic ABC smears over each operation.
 *
 * `Σ smeared = cost of unused capacity` is an identity, not an approximation
 * (both sums are computed from the same `costSupplied`).
 * This is the machine-checkable statement of "ABC hides idle time".
 */
export function smearedIdleCost(
  traditional: readonly AbcLine[],
  tdabc: TdabcReport,
): { readonly perActivity: readonly { readonly name: string; readonly smeared: number }[]; readonly total: number } {
  const byName = new Map(tdabc.lines.map((l) => [l.name, l]));
  const perActivity = traditional.map((t) => {
    const line = byName.get(t.name);
    if (!line) throw new Error(`smearedIdleCost: операции «${t.name}» нет в TDABC-отчёте`);
    if (line.quantity !== t.quantity) {
      throw new Error(`smearedIdleCost: объёмы «${t.name}» расходятся (${t.quantity} vs ${line.quantity})`);
    }
    return { name: t.name, smeared: (t.driverRate - line.driverRate) * t.quantity };
  });
  return { perActivity, total: perActivity.reduce((s, x) => s + x.smeared, 0) };
}

/* ───────────────────── cost of the rework loop ───────────────────── */

export interface ReworkCost {
  /** Cost of ONE pass through the node. */
  readonly perVisit: number;
  /** Expected number of passes per request = 1/(1−p) (visit ratio). */
  readonly expectedVisits: number;
  /** Expected total cost of the node per request. */
  readonly expectedTotal: number;
  /** Overpayment relative to an ideal world without rework = perVisit·p/(1−p). */
  readonly reworkPremium: number;
}

/**
 * What a rework loop costs at a single node.
 *
 * `p` is the probability that a request returns here after processing. The
 * expected number of passes is the geometric series `Σ p^k = 1/(1−p)`; an
 * independent verification route (a partial sum of the series) lives in the test.
 *
 * What the number teaches: at p=0.2 rework adds 25% to the node cost, at
 * p=0.5 — 100%, at p=0.9 — 900%. The growth is NOT linear, and "let's improve
 * input quality a little" is worth more the closer p is to one.
 */
export function reworkLoopCost(unitTime: number, rate: number, reworkProbability: number): ReworkCost {
  if (!(unitTime >= 0) || !Number.isFinite(unitTime)) {
    throw new Error(`reworkLoopCost: время должно быть конечным ≥ 0, получено ${unitTime}`);
  }
  if (!(rate >= 0) || !Number.isFinite(rate)) {
    throw new Error(`reworkLoopCost: ставка должна быть конечной ≥ 0, получено ${rate}`);
  }
  if (!(reworkProbability >= 0) || reworkProbability >= 1) {
    throw new Error(
      `reworkLoopCost: вероятность переделки должна быть в [0,1), получено ${reworkProbability}` +
        ' (при p=1 заявка не покидает узел никогда, и стоимость бесконечна — это не число, а диагноз)',
    );
  }
  const perVisit = unitTime * rate;
  const expectedVisits = 1 / (1 - reworkProbability);
  return {
    perVisit,
    expectedVisits,
    expectedTotal: perVisit * expectedVisits,
    reworkPremium: (perVisit * reworkProbability) / (1 - reworkProbability),
  };
}

/* ─────────────────── breakdown per engine station ─────────────────── */

export interface StationCostBreakdown {
  /** Capacity cost rate of the station per unit of working time of one server. */
  readonly rate: number;
  readonly practicalMinutes: number;
  readonly busyMinutes: number;
  readonly absorbedCost: number;
  /** Money burned by this station's idle time. */
  readonly idleCost: number;
  readonly totalCost: number;
  readonly utilization: number;
}

/**
 * How much money a specific station burns in a period.
 *
 * Anti-gaming: "take the maximum number of servers, ρ drops, waiting vanishes"
 * is a strategy the trainer must penalize. Here it is penalized arithmetically:
 * `idleCost` grows linearly in the number of servers, because practical
 * capacity grows while `busyMinutes` does not.
 */
export function stationCostBreakdown(
  servers: number,
  costPerServer: number,
  periodMinutes: number,
  busyMinutes: number,
  practicalFraction = 0.85,
): StationCostBreakdown {
  if (!Number.isInteger(servers) || servers <= 0) {
    throw new Error(`stationCostBreakdown: число серверов должно быть целым > 0, получено ${servers}`);
  }
  if (!(busyMinutes >= 0) || !Number.isFinite(busyMinutes)) {
    throw new Error(`stationCostBreakdown: занятое время должно быть конечным ≥ 0, получено ${busyMinutes}`);
  }
  const practicalMinutes = practicalCapacity(servers * periodMinutes, practicalFraction);
  const totalCost = servers * costPerServer;
  const rate = capacityCostRate(totalCost, practicalMinutes);
  return {
    rate,
    practicalMinutes,
    busyMinutes,
    absorbedCost: busyMinutes * rate,
    idleCost: (practicalMinutes - busyMinutes) * rate,
    totalCost,
    utilization: busyMinutes / practicalMinutes,
  };
}

/* ══════════ reconciling Throughput Accounting and ABC ══════════ */

export interface ConstrainedProduct {
  readonly name: string;
  readonly price: number;
  /** Totally variable costs (materials). In TA these are the only "real" costs. */
  readonly materialCost: number;
  /** Constraint time per unit of product. */
  readonly constraintTimePerUnit: number;
}

/** Throughput per constraint unit = (price − materials) / constraint time. */
export function throughputPerConstraintUnit(p: ConstrainedProduct): number {
  if (!(p.constraintTimePerUnit > 0) || !Number.isFinite(p.constraintTimePerUnit)) {
    throw new Error(`throughputPerConstraintUnit: время «${p.name}» должно быть конечным > 0, получено ${p.constraintTimePerUnit}`);
  }
  if (!Number.isFinite(p.price) || !Number.isFinite(p.materialCost)) {
    throw new Error(`throughputPerConstraintUnit: цена и материалы «${p.name}» должны быть конечными`);
  }
  return (p.price - p.materialCost) / p.constraintTimePerUnit;
}

/**
 * Actual profit over the window for a pure mix of a single product.
 *
 * The INDEPENDENT judge of both schools: computed straight from the definition
 * "revenue − materials − operating expense", with no allocation at all.
 * This function decides who is right — not the school with the prettier answer.
 */
export function pureMixProfit(p: ConstrainedProduct, constraintCapacity: number, operatingExpense: number): number {
  if (!(constraintCapacity > 0) || !Number.isFinite(constraintCapacity)) {
    throw new Error(`pureMixProfit: мощность ограничения должна быть конечной > 0, получено ${constraintCapacity}`);
  }
  if (!Number.isFinite(operatingExpense)) throw new Error('pureMixProfit: OE должно быть конечным');
  const units = constraintCapacity / p.constraintTimePerUnit;
  return units * (p.price - p.materialCost) - operatingExpense;
}

export interface AbsorptionLine {
  readonly name: string;
  /** Full unit cost = materials + OE rate × time. */
  readonly fullCost: number;
  /** Profit per unit of product — the criterion ABC is usually ranked by. */
  readonly marginPerUnit: number;
  /** The same profit per constraint unit. */
  readonly marginPerConstraintUnit: number;
}

/**
 * Full absorption of operating expense through the "constraint time" driver.
 *
 * Rate = OE / constraint capacity. This is exactly what ABC textbooks call
 * allocation by driver, and it is correct as ACCOUNTING. It breaks on the
 * DECISION — when products get ranked by `marginPerUnit`.
 */
export function absorptionCosting(
  products: readonly ConstrainedProduct[],
  constraintCapacity: number,
  operatingExpense: number,
): AbsorptionLine[] {
  if (!(constraintCapacity > 0) || !Number.isFinite(constraintCapacity)) {
    throw new Error(`absorptionCosting: мощность ограничения должна быть конечной > 0, получено ${constraintCapacity}`);
  }
  const oeRate = operatingExpense / constraintCapacity;
  return products.map((p) => {
    const fullCost = p.materialCost + oeRate * p.constraintTimePerUnit;
    const marginPerUnit = p.price - fullCost;
    return {
      name: p.name,
      fullCost,
      marginPerUnit,
      marginPerConstraintUnit: marginPerUnit / p.constraintTimePerUnit,
    };
  });
}

export interface TaVsAbcReconciliation {
  /** Throughput Accounting choice: maximum throughput per constraint unit. */
  readonly taChoice: string;
  /** ABC choice in its common (and wrong) form: maximum profit PER UNIT OF PRODUCT. */
  readonly abcPerUnitChoice: string;
  /** Choice of ABC corrected by dividing by the constraint. Always equals TA — that is a theorem. */
  readonly abcPerConstraintChoice: string;
  /** true if TA and per-unit ABC point at different products. */
  readonly disagree: boolean;
  /** Actual profit over the window for a pure mix of each product. */
  readonly profits: readonly { readonly name: string; readonly profit: number }[];
  /** Who is right at FIXED capacity — by direct profit calculation, not by school. */
  readonly correctAtFixedCapacity: string;
  /** Cost of the mistake: the profit difference between the right and the wrong choice. */
  readonly costOfWrongChoice: number;
}

/**
 * Computes the disagreement between the two accounting schools instead of
 * declaring it.
 *
 * The exact statement of the disagreement, which must not be blurred. Full
 * absorption by itself does NOT spoil the ranking: `marginPerUnit / time =
 * throughput/time − OE rate`, and the rate is the same for all products, so
 * dividing by the constraint restores exactly the TA order (checked as a
 * property in the test, not on one example). What breaks the decision is
 * ranking by profit PER UNIT OF PRODUCT — i.e. ignoring the constraint, not
 * the allocation as such.
 *
 * Reconciliation by horizon: at fixed capacity OE does not depend on the choice
 * and is therefore irrelevant to the decision — TA is right. Once capacity can
 * be bought, its price becomes an avoidable cash expense, and the decision
 * "whether to do it at all" appears (see `acceptWhenCapacityIsBought`).
 */
export function reconcileTaVsAbc(
  products: readonly ConstrainedProduct[],
  constraintCapacity: number,
  operatingExpense: number,
): TaVsAbcReconciliation {
  if (products.length < 2) throw new Error('reconcileTaVsAbc: нужно минимум два продукта');
  const best = <T>(xs: readonly T[], score: (x: T) => number): T =>
    xs.reduce((a, b) => (score(b) > score(a) ? b : a));

  const taChoice = best(products, throughputPerConstraintUnit).name;
  const abc = absorptionCosting(products, constraintCapacity, operatingExpense);
  const abcPerUnitChoice = best(abc, (l) => l.marginPerUnit).name;
  const abcPerConstraintChoice = best(abc, (l) => l.marginPerConstraintUnit).name;

  const profits = products.map((p) => ({ name: p.name, profit: pureMixProfit(p, constraintCapacity, operatingExpense) }));
  const correctAtFixedCapacity = best(profits, (x) => x.profit).name;
  const bestProfit = profits.find((x) => x.name === correctAtFixedCapacity)!.profit;
  const abcProfit = profits.find((x) => x.name === abcPerUnitChoice)!.profit;

  return {
    taChoice,
    abcPerUnitChoice,
    abcPerConstraintChoice,
    disagree: taChoice !== abcPerUnitChoice,
    profits,
    correctAtFixedCapacity,
    costOfWrongChoice: bestProfit - abcProfit,
  };
}

export interface HorizonDecision {
  readonly throughputRate: number;
  readonly capacityCostRate: number;
  /** Short horizon: capacity is bought and idle — take anything with positive throughput. */
  readonly shortHorizon: 'accept' | 'reject';
  /** Long horizon: capacity will have to be bought — take only if it covers its price. */
  readonly longHorizon: 'accept' | 'reject';
  /** true if the horizons give OPPOSITE answers. This is where the whole reconciliation lives. */
  readonly diverge: boolean;
}

/**
 * The second, more honest place where TA and ABC diverge: not the ranking but
 * the decision "whether to take the order".
 *
 * With spare capacity an order with throughput of $30/hour is profitable: OE is
 * already paid, any positive throughput increases profit. If the same capacity
 * has to be BOUGHT at $40/hour, the same order loses money. Same input,
 * opposite answers, and what separates them is the horizon, not the school.
 *
 * `spareCapacity` is the free constraint time; at zero the short horizon also
 * rejects (there is nothing to take it with — other work would be displaced).
 */
export function acceptWhenCapacityIsBought(
  product: ConstrainedProduct,
  capacityCostPerUnitTime: number,
  spareCapacity: number,
): HorizonDecision {
  if (!(capacityCostPerUnitTime >= 0) || !Number.isFinite(capacityCostPerUnitTime)) {
    throw new Error(`acceptWhenCapacityIsBought: цена мощности должна быть конечной ≥ 0, получено ${capacityCostPerUnitTime}`);
  }
  if (!(spareCapacity >= 0) || !Number.isFinite(spareCapacity)) {
    throw new Error(`acceptWhenCapacityIsBought: свободная мощность должна быть конечной ≥ 0, получено ${spareCapacity}`);
  }
  const throughputRate = throughputPerConstraintUnit(product);
  const shortHorizon: 'accept' | 'reject' = throughputRate > 0 && spareCapacity > 0 ? 'accept' : 'reject';
  const longHorizon: 'accept' | 'reject' = throughputRate > capacityCostPerUnitTime ? 'accept' : 'reject';
  return {
    throughputRate,
    capacityCostRate: capacityCostPerUnitTime,
    shortHorizon,
    longHorizon,
    diverge: shortHorizon !== longHorizon,
  };
}
