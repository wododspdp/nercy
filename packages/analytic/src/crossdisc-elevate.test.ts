/**
 * Cross-discipline case 2 — measurement. Everything checked here was measured
 * FIRST and only then written into expectations: the numbers in `toBeCloseTo`
 * come from a run, not from a plan. The original setup had to be corrected
 * once (see "degenerate vertex" below): it claimed that the naive advice loses
 * part of what it promises, and the measurement found a configuration where it
 * loses ALL of it while the shadow price is formally positive.
 *
 * Anti-circularity is kept explicitly: the shadow price is checked not against
 * itself but against a direct re-solve of the LP; EAC — by reverse
 * discounting; annuitization of the released capital — via `annuityFactor`
 * rather than by repeating the formula; the rent-price boundary is found by
 * bisection on cash and checked against an independently computed `assetEac`.
 */
import { describe, it, expect } from 'vitest';
import {
  type ElevateContext,
  type CapacityOption,
  elevateRange,
  throughputAtDelta,
  marginalGain,
  planFor,
  doNothingPlan,
  tocLens,
  shadowPriceLens,
  financeLens,
  elevateThreeWays,
  naiveElevationCost,
  capexVsOpexByEac,
  capitalBenefitPerPeriod,
  capitalFlip,
  valueWhereCapitalFlips,
  rentPriceWhereBuyingWins,
  checkElevateContext,
} from './crossdisc-elevate.js';
import type { MixProduct, MixResource } from './toc.js';
import { annuityFactor, assetEac } from './finance.js';

// ─────────────────────────────────────────────────────────────────────────────
// Anchor: the P&Q product mix with ONE bottleneck resource
//
//   P: T=45, 15 min of the constraint, demand 100  →  T/CU = 3
//   Q: T=60, 30 min of the constraint, demand  50  →  T/CU = 2
//   Resource B: 2400 min/period.
//
// Optimum: P=100 (1500 min), remaining 900 min → Q=30. Throughput 6300.
// Shadow price of B = 2 (the marginal product is Q). Validity range: +600 min,
// after which Q hits its demand of 50 and the price drops to zero.
// ─────────────────────────────────────────────────────────────────────────────

const PRODUCTS: MixProduct[] = [
  { id: 'P', throughputPerUnit: 45, usage: [15], demand: 100 },
  { id: 'Q', throughputPerUnit: 60, usage: [30], demand: 50 },
];

/** Buy a machine: 300 min/period for 2000 at t=0, 50/period maintenance, 10 periods. */
const BUY_FINE: CapacityOption = {
  name: 'купить прибор',
  kind: 'capex',
  capacityPerLot: 300,
  capexPerLot: 2000,
  opexPerLotPerPeriod: 50,
  life: 10,
  maxLots: 4,
};

/** Buy a line: a large indivisible lot of 900 min/period for 3000, 10 periods. */
const BUY_CHUNK: CapacityOption = {
  name: 'купить линию',
  kind: 'capex',
  capacityPerLot: 900,
  capexPerLot: 3000,
  opexPerLotPerPeriod: 60,
  life: 10,
  maxLots: 2,
};

/** Rent/outsource: 300 min/period, nothing at t=0, a 1-period contract. */
const RENT = (price: number, maxLots = 4): CapacityOption => ({
  name: 'аренда',
  kind: 'opex',
  capacityPerLot: 300,
  capexPerLot: 0,
  opexPerLotPerPeriod: price,
  life: 1,
  maxLots,
});

/**
 * A pair with "exactly one lot each" to isolate the conjuncts of the flip.
 *
 * A mutation run exposed a false-green test: the first version of the check
 * "the flip changed the OPTION" ran on an input where the number of lots
 * changed at the same time (rent 2 → buy 1), so the mutation "detect a flip
 * only by the number of lots" SURVIVED. Here both options have maxLots = 1, so
 * `lots` always matches and exactly one conjunct can fire.
 */
const BUY_ONE: CapacityOption = { ...BUY_CHUNK, maxLots: 1 };
const RENT_ONE: CapacityOption = {
  name: 'аренда',
  kind: 'opex',
  capacityPerLot: 600,
  capexPerLot: 0,
  opexPerLotPerPeriod: 500,
  life: 1,
  maxLots: 1,
};

const RATE = 0.1;
const FLOW_BASE = { lambda: 8, muBase: 10, valuePerUnit: 0, holdingRate: 0.15 };

const cfg = (options: CapacityOption[], v?: number, capacity = 2400): ElevateContext => ({
  products: PRODUCTS,
  resources: [{ id: 'B', capacity }] as MixResource[],
  resourceIndex: 0,
  rate: RATE,
  options,
  ...(v === undefined ? {} : { flow: { ...FLOW_BASE, valuePerUnit: v } }),
});

/** EAC of owning one machine, computed INDEPENDENTLY — the reference for cross-checks. */
const OWN_EAC_PER_LOT = assetEac(
  { name: 'x', capex: 2000, opexPerPeriod: 50, life: 10 },
  RATE,
).eac; // = 375.4908

// ─────────────────────────────────────────────────────────────────────────────
// 1. Three lenses are implemented and give DIFFERENT answers
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · три оптики на один вопрос', () => {
  it('теневая цена и диапазон берутся из toc.ts, а не переписываются', () => {
    const r = elevateRange(cfg([BUY_FINE]));
    expect(r.shadowPrice).toBeCloseTo(2, 9);
    expect(r.allowableIncrease).toBeCloseTo(600, 4);
    expect(r.rateAbove).toBeCloseTo(0, 9); // beyond the boundary — exactly zero
    expect(r.z).toBeCloseTo(6300, 9);
  });

  it('АНТИ-ЦИРКУЛЯРНОСТЬ: теневая цена подтверждена ПЕРЕРЕШИВАНИЕМ ЛП, не собой', () => {
    const c = cfg([BUY_FINE]);
    expect(throughputAtDelta(c, 0)).toBeCloseTo(6300, 9);
    // inside the range the gain is exactly linear with slope y = 2
    expect(marginalGain(c, 300)).toBeCloseTo(600, 9);
    expect(marginalGain(c, 600)).toBeCloseTo(1200, 9);
    // beyond the boundary — not a cent more, however much is bought
    expect(marginalGain(c, 900)).toBeCloseTo(1200, 9);
    expect(marginalGain(c, 1200)).toBeCloseTo(1200, 9);
  });

  it('три оптики дают три РАЗНЫХ плана на одной конфигурации', () => {
    const c = cfg([BUY_FINE, RENT(350)]);
    const v = elevateThreeWays(c);
    expect(v.byToc.lots).toBe(4); // "expand while the price is > 0"
    expect(v.byShadowPrice.lots).toBe(2); // "up to the range boundary"
    expect(v.byFinance.optionName).toBe('аренда'); // "and with whose money?"
    expect(v.byFinance.lots).toBe(2);
    expect(new Set([v.byToc.lots, v.byShadowPrice.lots]).size).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The cost of the naive advice "expand while the shadow price is > 0"
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · цена совета «расширяй, пока теневая цена > 0»', () => {
  it('обещано 2400, получено 1200: ровно половина обещанного не существует', () => {
    const n = naiveElevationCost(cfg([BUY_FINE, RENT(800)]));
    expect(n.shadowPrice).toBeCloseTo(2, 9);
    expect(n.deltaBought).toBe(1200);
    expect(n.expectedGain).toBeCloseTo(2400, 9);
    expect(n.actualGain).toBeCloseTo(1200, 9);
    expect(n.shortfall).toBeCloseTo(1200, 9);
    expect(n.shortfallPct).toBeCloseTo(50, 6);
    expect(n.wastedCapacity).toBeCloseTo(600, 4);
  });

  it('на кассе это −301.96/период вместо +449.02: наивный совет уводит В УБЫТОК', () => {
    const n = naiveElevationCost(cfg([BUY_FINE, RENT(800)]));
    expect(n.naiveNet).toBeCloseTo(-301.963, 3);
    expect(n.boundedNet).toBeCloseTo(449.018, 3);
    expect(n.lossPerPeriod).toBeCloseTo(750.982, 3);
    // the cash loss is exactly the EAC of the two extra lots, and that is no coincidence
    expect(n.lossPerPeriod).toBeCloseTo(2 * OWN_EAC_PER_LOT, 6);
  });

  it('🔴 ВЫРОЖДЕННАЯ ВЕРШИНА: цена > 0, диапазон = 0, обещание не сбывается ЦЕЛИКОМ', () => {
    // b = 3000 — the LP sits exactly at the vertex where Q hits its demand. Simplex
    // returns the LEFT derivative (y = 2); the right one is already zero. Here the
    // advice "price > 0 ⇒ expand" buys 1200 minutes with ZERO return.
    const c = cfg([BUY_FINE, RENT(800)], undefined, 3000);
    const r = elevateRange(c);
    expect(r.shadowPrice).toBeCloseTo(2, 9); // the price is formally positive
    expect(r.allowableIncrease).toBeLessThan(1e-3); // but the range is empty
    const n = naiveElevationCost(c);
    expect(n.expectedGain).toBeCloseTo(2400, 9);
    expect(n.actualGain).toBeCloseTo(0, 9);
    expect(n.shortfallPct).toBeCloseTo(100, 6);
    expect(n.naiveNet).toBeCloseTo(-1501.963, 3);
    // the LP correction "up to the boundary" saves everything here: there is nothing to buy
    expect(shadowPriceLens(c, r).lots).toBe(0);
    expect(financeLens(c, r).optionIndex).toBe(-1);
    expect(n.lossPerPeriod).toBeCloseTo(1501.963, 3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. CapEx versus OpEx is decided via EAC; bare PV picks the WORSE option
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · CapEx vs OpEx: EAC против голого NPV', () => {
  it('голый PV выбирает аренду (1454 против 4615), EAC — покупку (751 против 1600)', () => {
    const cmp = capexVsOpexByEac(cfg([BUY_FINE, RENT(800)]), 600);
    const buy = cmp.rows.find((r) => r.kind === 'capex')!;
    const rent = cmp.rows.find((r) => r.kind === 'opex')!;

    expect(buy.pvCost).toBeCloseTo(4614.457, 3);
    expect(rent.pvCost).toBeCloseTo(1454.545, 3);
    expect(buy.eac).toBeCloseTo(750.982, 3);
    expect(rent.eac).toBeCloseTo(1600, 9);

    expect(cmp.byRawPv).toBe('аренда'); // "I'll compare NPV" → 3.2 times "cheaper"
    expect(cmp.byEac).toBe('купить прибор'); // but in fact twice as expensive per period
    expect(cmp.pvMisleads).toBe(true);
    expect(cmp.pvMistakeCostPerPeriod).toBeCloseTo(849.018, 3);
    expect(cmp.lifeRatio).toBeCloseTo(10, 9);
  });

  it('ловушка именно в РАЗНЫХ сроках: при равных сроках PV и EAC ранжируют одинаково', () => {
    // the same rental option, but with a contract for the same 10 periods
    const cmp = capexVsOpexByEac(cfg([BUY_FINE, { ...RENT(800), life: 10 }]), 600);
    expect(cmp.lifeRatio).toBeCloseTo(1, 9);
    expect(cmp.byRawPv).toBe(cmp.byEac);
    expect(cmp.pvMisleads).toBe(false);
    expect(cmp.pvMistakeCostPerPeriod).toBeCloseTo(0, 9);
  });

  it('АНТИ-ЦИРКУЛЯРНОСТЬ: EAC восстанавливает PV обратным дисконтированием', () => {
    for (const [opt, lots] of [
      [BUY_FINE, 2],
      [BUY_CHUNK, 1],
      [RENT(800), 3],
    ] as const) {
      const p = planFor(cfg([opt]), 0, lots);
      let back = 0;
      let df = 1 / (1 + RATE);
      for (let t = 1; t <= opt.life; t++) {
        back += p.eacCost * df;
        df /= 1 + RATE;
      }
      expect(back).toBeCloseTo(p.pvCost, 6);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Released capital: does it flip the decision
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · ускорение оборота как источник денег', () => {
  it('АНТИ-ЦИРКУЛЯРНОСТЬ: аннуитизация разового высвобождения — вторым маршрутом', () => {
    const c = cfg([BUY_CHUNK], 1000);
    const b = capitalBenefitPerPeriod(c, 900);
    expect(b.wBefore).toBeCloseTo(0.5, 12);
    expect(b.wAfter).toBeCloseTo(1 / 5.75, 12);
    expect(b.oneTime).toBeCloseTo(2608.696, 3);

    // route 2: capital is released at t=0 and tied up again at t=L;
    // its PV = oneTime·(1 − (1+r)^−L), the per-period equivalent = ÷ AF(r,L)
    for (const life of [1, 3, 10, 25]) {
      const pv = b.oneTime * (1 - Math.pow(1 + RATE, -life));
      expect(pv / annuityFactor(RATE, life)).toBeCloseTo(b.costOfCapitalPart, 9);
    }
    expect(b.holdingPart).toBeCloseTo(b.oneTime * 0.15, 9);
    expect(b.perPeriod).toBeCloseTo(b.costOfCapitalPart + b.holdingPart, 12);
  });

  it('🔴 ПЕРЕВОРАЧИВАЕТ, меняя ВАРИАНТ: аренда → покупка линии при v ≥ 499.2', () => {
    // both options have exactly one lot → the number of lots always matches,
    // and a "flip" can fire ONLY through a change of option
    const c = cfg([BUY_ONE, RENT_ONE], 1000);
    const f = capitalFlip(c);
    expect(f.withoutCapital.optionName).toBe('аренда');
    expect(f.withoutCapital.netPerPeriod).toBeCloseTo(700, 6);
    expect(f.withCapital.optionName).toBe('купить линию');
    expect(f.withCapital.netPerPeriod).toBeCloseTo(1303.938, 3);
    expect(f.withoutCapital.lots).toBe(f.withCapital.lots); // the "lots" conjunct is FALSE
    expect(f.flipped).toBe(true);
    expect(f.changedOption).toBe(true);
    expect(f.changedLots).toBe(false);
    expect(f.costOfIgnoring).toBeCloseTo(48.382, 3);

    const boundary = valueWhereCapitalFlips(c, { lo: 0, hi: 1e5 });
    expect(boundary).not.toBeNull();
    expect(boundary!).toBeCloseTo(499.24, 1);
  });

  it('🔴 ПЕРЕВОРАЧИВАЕТ, меняя ОБЪЁМ: 2 → 3 лота при v ≥ 3886, причём 3-й лот НЕ даёт прохода', () => {
    const c = cfg([BUY_FINE, RENT(800)], 5000);
    const f = capitalFlip(c);
    expect(f.withoutCapital.lots).toBe(2);
    expect(f.withCapital.lots).toBe(3);
    expect(f.flipped).toBe(true);
    expect(f.changedLots).toBe(true);
    expect(f.changedOption).toBe(false); // the conjuncts are separated: exactly the second one fired
    expect(f.costOfIgnoring).toBeCloseTo(107.601, 3);

    // the main point: the third lot is bought BEYOND the shadow-price range — it
    // adds not a cent of throughput and pays off ONLY through faster turnover.
    // Two FULL plans are compared (`withoutCapital` has zero capital by
    // construction — it is computed in a blind context and must not be subtracted).
    const two = planFor(c, 0, 2);
    const three = planFor(c, 0, 3);
    expect(three.throughputGain).toBeCloseTo(two.throughputGain, 9);
    expect(three.wastedCapacity).toBeCloseTo(300, 4);
    expect(three.capitalBenefit - two.capitalBenefit).toBeCloseTo(483.092, 3);
    expect(three.eacCost - two.eacCost).toBeCloseTo(OWN_EAC_PER_LOT, 6);
    // the third lot pays off: the capital gain (483.09) outweighs the EAC (375.49)
    expect(three.netPerPeriod - two.netPerPeriod).toBeCloseTo(107.601, 3);

    const boundary = valueWhereCapitalFlips(c, { lo: 0, hi: 1e5 });
    expect(boundary!).toBeCloseTo(3886.33, 1);
  });

  it('НЕ переворачивает при дешёвом НЗП — и это сказано числом, а не молчанием', () => {
    for (const v of [0, 1000, 3000]) {
      expect(capitalFlip(cfg([BUY_FINE, RENT(800)], v)).flipped).toBe(false);
    }
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 4000)).flipped).toBe(true);
    // on the range up to 100 there is no flip at all → an honest null, not the edge of the search
    expect(valueWhereCapitalFlips(cfg([BUY_FINE, RENT(800)], 100), { lo: 0, hi: 100 })).toBeNull();
  });

  it('без flow капитал равен нулю и решение считается «слепым»', () => {
    const c = cfg([BUY_CHUNK, RENT(260)]);
    expect(capitalBenefitPerPeriod(c, 900).perPeriod).toBe(0);
    expect(financeLens(c).optionName).toBe('аренда');
    expect(() => valueWhereCapitalFlips(c)).toThrow(/требует flow/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Both sides of the boundary are pinned: where ToC is right, where it loses to renting
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · где ToC прав и где проигрывает', () => {
  it('ToC ПРАВ: доступно ровно 2 лота, аренда дорогая — все три оптики совпадают', () => {
    const v = elevateThreeWays(cfg([{ ...BUY_FINE, maxLots: 2 }, RENT(800)]));
    expect(v.tocOptimal).toBe(true);
    expect(v.costOfTocLens).toBeCloseTo(0, 9);
    expect(v.byToc.lots).toBe(2);
    expect(v.byFinance.optionName).toBe('купить прибор');
    expect(v.byFinance.netPerPeriod).toBeCloseTo(449.018, 3);
  });

  it('ToC ПРОИГРЫВАЕТ аренде: −301.96 против +500, это 160.4% оптимума', () => {
    const v = elevateThreeWays(cfg([BUY_FINE, RENT(350)]));
    expect(v.tocOptimal).toBe(false);
    expect(v.byFinance.optionName).toBe('аренда');
    expect(v.byFinance.netPerPeriod).toBeCloseTo(500, 9);
    expect(v.byToc.netPerPeriod).toBeCloseTo(-301.963, 3);
    expect(v.costOfTocLens).toBeCloseTo(801.963, 3);
    expect(v.costOfTocLensPct).toBeCloseTo(160.393, 3);
    // the LP correction removes almost all of the loss, but not all: it knows nothing about cash
    expect(v.costOfShadowPriceLens).toBeCloseTo(50.982, 3);
    expect(v.closest).toBe('shadowPrice');
  });

  it('🔴 а на крупном лоте ЛП-поправка ХУЖЕ ToC: «до границы» вырождается в «не покупать»', () => {
    // lot 900 > range 600, floor(600/900) = 0 → the "up to the boundary" rule says
    // buy nothing and loses the WHOLE gain. ToC merely overpays here.
    const v = elevateThreeWays(cfg([BUY_CHUNK, RENT(260)], 1000));
    expect(v.byShadowPrice.lots).toBe(0);
    expect(v.costOfShadowPriceLens).toBeCloseTo(1303.938, 3);
    expect(v.costOfShadowPriceLensPct).toBeCloseTo(100, 6);
    expect(v.costOfTocLens).toBeCloseTo(410.936, 3);
    expect(v.closest).toBe('toc');
  });

  it('ГРАНИЦА ПО ЦЕНЕ АРЕНДЫ = 375.49 за лот — ровно EAC владения (сверка независима)', () => {
    const c = cfg([BUY_FINE, RENT(350)]);
    const boundary = rentPriceWhereBuyingWins(c, 1, { lo: 0, hi: 5000 });
    expect(boundary).not.toBeNull();
    expect(boundary!).toBeCloseTo(OWN_EAC_PER_LOT, 4);
    expect(boundary!).toBeCloseTo(375.491, 3);
    // both sides are pinned by a run, not by reasoning
    expect(financeLens(cfg([BUY_FINE, RENT(370)])).kind).toBe('opex');
    expect(financeLens(cfg([BUY_FINE, RENT(380)])).kind).toBe('capex');
  });

  it('границы нет — возвращается null, а не край перебора (оба конъюнкта раздельно)', () => {
    const c = cfg([BUY_FINE, RENT(350)]);
    // reason A: buying already wins at the left end
    expect(rentPriceWhereBuyingWins(c, 1, { lo: 400, hi: 5000 })).toBeNull();
    // reason B: renting still wins at the right end
    expect(rentPriceWhereBuyingWins(c, 1, { lo: 0, hi: 300 })).toBeNull();

    const f = cfg([BUY_FINE, RENT(800)], 5000);
    // reason A for capital: the flip already happens at v = lo (and at hi too — so
    // it was the FIRST conjunct that fired, not both at once)
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 5000)).flipped).toBe(true);
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 1e5)).flipped).toBe(true);
    expect(valueWhereCapitalFlips(f, { lo: 5000, hi: 1e5 })).toBeNull();
    // reason B: no flip at either lo or hi
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 0)).flipped).toBe(false);
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 100)).flipped).toBe(false);
    expect(valueWhereCapitalFlips(f, { lo: 0, hi: 100 })).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Sanity checks of the mechanics
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · контроль честности', () => {
  it('«ничего не менять» — законный ответ и участвует в сравнении', () => {
    const pricey = cfg([{ ...BUY_FINE, capexPerLot: 100000 }, RENT(5000)]);
    expect(financeLens(pricey)).toEqual(doNothingPlan());
    const v = elevateThreeWays(pricey);
    expect(v.byFinance.netPerPeriod).toBe(0);
    expect(v.costOfTocLens).toBeCloseTo(64098.158, 3);
    // the optimum is zero — a percentage of it is undefined, and that is reported instead of 0
    expect(v.costOfTocLensPct).toBe(Number.POSITIVE_INFINITY);
  });

  it('нулевая теневая цена: даже ToC не советует расширять', () => {
    // demand is fully met and capacity is in surplus
    const c = cfg([BUY_FINE, RENT(300)], undefined, 4000);
    expect(elevateRange(c).shadowPrice).toBeCloseTo(0, 9);
    expect(tocLens(c).optionIndex).toBe(-1);
    expect(shadowPriceLens(c).optionIndex).toBe(-1);
  });

  it('план с нулём лотов тождественно равен «ничего не менять»', () => {
    expect(planFor(cfg([BUY_FINE]), 0, 0)).toEqual(doNothingPlan());
  });

  it('валидация входа: мусор не проходит молча', () => {
    const c = cfg([BUY_FINE]);
    expect(() => checkElevateContext({ ...c, resourceIndex: 7 })).toThrow(/нет ресурса/);
    expect(() => checkElevateContext({ ...c, options: [] })).toThrow(/хотя бы один вариант/);
    expect(() => checkElevateContext({ ...c, rate: -1 })).toThrow(/rate/);
    expect(() => checkElevateContext({ ...c, options: [{ ...BUY_FINE, life: 2.5 }] })).toThrow(/life/);
    expect(() => checkElevateContext({ ...c, options: [{ ...BUY_FINE, capacityPerLot: 0 }] })).toThrow(/capacityPerLot/);
    // μ ≤ λ: time in system is undefined, and that is an input error, not NaN
    expect(() => checkElevateContext({ ...c, flow: { ...FLOW_BASE, muBase: 8 } })).toThrow(/muBase/);
    expect(() => planFor(c, 0, 5)).toThrow(/доступно только 4/);
    expect(() => planFor(c, 0, 1.5)).toThrow(/целым/);
    expect(() => planFor(c, 9, 1)).toThrow(/нет варианта/);
    expect(() => capexVsOpexByEac(c, -1)).toThrow(/target/);
    // no option covers the need — silently returning the "best" one is not allowed
    expect(() => capexVsOpexByEac(c, 99999)).toThrow(/не закрывает/);
  });
});
