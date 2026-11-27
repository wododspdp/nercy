/**
 * Cross-discipline case: forecast × inventory × queues × money.
 *
 * All numbers in the expectations come from a RUN, not from a plan. Where an
 * independent analytic route exists (√L/z, p* from the optimality condition,
 * break-even from the definition of the price), it is checked SEPARATELY from
 * the route the code uses — checking a formula with the same formula is
 * pointless.
 */
import { describe, it, expect } from 'vitest';
import {
  bridgeState, bridgeTotalCost, supplierLoad, bridgeThreeWays, biasVsNoise,
  biasThatEatsSafetyStock, periodsUntilBiasExhaustsBuffer, forecastVsStock,
  forecastPriceWhereStockBeatsForecast, holdingPriceWhereStockLensBecomesWrong,
  leadTimeWhereForecastBeatsStock, leadTimeWhereBiasCostsMoreThanNoise,
  shortagePriceMakingTargetCslOptimal, horizonMismatchCost, minFeasibleServers,
  baselineServersOf, leversByCapacityLens, leversByStockLens, leversByForecastLens,
  leversByMoney, forecastProgramCost,
  type ForecastBridgeSystem, type BridgePrices,
} from './crossdisc-forecast.js';
import { zForCycleServiceLevel, sigmaDDLT } from './inventory.js';

/** Baseline rig: demand 100/day, batch 500, replenishment station at ρ=0.5 with one server. */
const SYS: ForecastBridgeSystem = {
  demandMean: 100, sigmaDemand: 30, sigmaForecastError: 12, forecastBias: 0,
  baseLeadTime: 5, sigmaLead: 0.5, orderQty: 500, targetCsl: 0.95,
  supplierMu: 0.4, supplierCa2: 1, supplierCs2: 1, baselineServers: 1,
};
/**
 * The shortage price is NOT arbitrary: 50 is exactly the penalty at which the
 * target CSL of 95% is the money optimum (see
 * `shortagePriceMakingTargetCslOptimal`). While it was 20, the measurement
 * showed that an UNDER-forecast saves money — true for those prices and
 * misleading about the point.
 */
const PRICES: BridgePrices = {
  holdingPerUnitPerPeriod: 0.5, shortagePerUnit: 50,
  capacityPerServerPerPeriod: 150, forecastProgramPerPeriod: 40,
};
/** The same rig with a long base lead time. */
const SLOW: ForecastBridgeSystem = { ...SYS, baseLeadTime: 30, sigmaLead: 0.2 };
/** A rig with no lead-time spread at all: pure analytic identities hold here. */
const PURE: ForecastBridgeSystem = { ...SYS, sigmaLead: 0, waitCv: 0, baselineServers: 2 };
const L2 = { servers: 2, sigmaFactor: 1 };

describe('мост: ошибка прогноза → очередь → запас → деньги', () => {
  it('очередь у поставщика управляет страховым запасом: ρ 0.5→0.25 срезает запас в 4.2 раза', () => {
    const a = bridgeState(SYS, PRICES, { servers: 1, sigmaFactor: 1 });
    const b = bridgeState(SYS, PRICES, L2);
    expect(a.rho).toBeCloseTo(0.5, 12);
    expect(b.rho).toBeCloseTo(0.25, 12);
    expect(a.supplierWait).toBeCloseTo(2.5, 9);
    expect(b.supplierWait).toBeCloseTo(0.2234441390832976, 9);
    expect(a.leadTime).toBeCloseTo(7.5, 9);
    expect(b.leadTime).toBeCloseTo(5.2234441390833, 9);
    // the forecast did NOT change; only the capacity of the replenishment station did
    expect(a.sigmaErrorUsed).toBe(b.sigmaErrorUsed);
    expect(a.plannedSafetyStock).toBeCloseTo(422.827, 3);
    expect(b.plannedSafetyStock).toBeCloseTo(100.746, 3);
    expect(a.plannedSafetyStock / b.plannedSafetyStock).toBeCloseTo(4.197, 3);
  });

  it('нестабильность срока от очереди входит в σ_DDLT умноженной на СРЕДНИЙ спрос', () => {
    const st = bridgeState(SYS, PRICES, { servers: 1, sigmaFactor: 1 });
    expect(st.sigmaLeadTotal).toBeCloseTo(Math.sqrt(0.5 ** 2 + 2.5 ** 2), 9);
    // the lead-time term (100²·6.5=65 000) is an order of magnitude larger than the forecast-error term (7.5·12²=1080)
    const fromError = st.leadTime * st.sigmaErrorUsed ** 2;
    const fromLead = SYS.demandMean ** 2 * st.sigmaLeadTotal ** 2;
    expect(fromError).toBeCloseTo(1080, 6);
    expect(fromLead).toBeCloseTo(65000, 6);
    expect(fromLead / fromError).toBeGreaterThan(60);
    // waitCv=0 zeroes exactly the queue term; the intrinsic σ_L stays
    const noWait = bridgeState({ ...SYS, waitCv: 0 }, PRICES, { servers: 1, sigmaFactor: 1 });
    expect(noWait.sigmaLeadTotal).toBeCloseTo(0.5, 12);
    expect(noWait.sigmaLeadTotal).toBeLessThan(st.sigmaLeadTotal);
  });

  it('запас считается от ошибки ПРОГНОЗА: подмена разбросом спроса завышает σ_DDLT на 43%', () => {
    const st = bridgeState(SYS, PRICES, L2);
    expect(st.sigmaDDLT).toBeCloseTo(61.249, 3);
    expect(st.sigmaDDLTFromDemandSpread).toBeCloseTo(87.7518, 4);
    expect(st.sigmaDDLTFromDemandSpread / st.sigmaDDLT).toBeCloseTo(1.433, 3);
    // independent route: the same quantity straight from inventory.ts
    expect(st.sigmaDDLT).toBeCloseTo(
      sigmaDDLT(st.leadTime, SYS.sigmaForecastError, SYS.demandMean, st.sigmaLeadTotal), 9,
    );
  });

  it('сквозная стоимость складывается ровно из четырёх звеньев', () => {
    const st = bridgeState(SYS, PRICES, L2);
    expect(st.totalCost).toBeCloseTo(st.holdingCost + st.shortageCost + st.capacityCost + st.forecastCost, 9);
    expect(st.capacityCost).toBe(300);
    expect(st.forecastCost).toBe(0);
    expect(st.totalCost).toBeCloseTo(488.17, 2);
    expect(bridgeTotalCost(SYS, PRICES, L2)).toBe(st.totalCost);
  });

  it('перегруженный узел пополнения не даёт конечной стоимости', () => {
    const dead: ForecastBridgeSystem = { ...SYS, supplierMu: 0.05 };
    const l = supplierLoad(dead, 1);
    expect(l.rho).toBeCloseTo(4, 9);
    expect(l.wait).toBe(Infinity);
    const st = bridgeState(dead, PRICES, { servers: 1, sigmaFactor: 1 });
    expect(st.totalCost).toBe(Infinity);
    expect(st.leadTime).toBe(Infinity);
  });
});

describe('смещение против шума — разные болезни', () => {
  it('политика ВИДИТ шум и не видит смещения: CSL 0.95 → 0.791 при том же «уровне сервиса на бумаге»', () => {
    const v = biasVsNoise(SLOW, PRICES, L2, 2);
    // noise enters σ, the policy recomputes the stock and holds the target EXACTLY
    expect(v.cslNoiseOnly).toBeCloseTo(0.95, 9);
    // bias does not enter σ at all — service sags while the planner believes it holds 95%
    expect(v.cslBiasOnly).toBeCloseTo(0.7912, 4);
    expect(v.cslBiasOnly).toBeLessThan(v.cslNoiseOnly - 0.15);
  });

  it('в деньгах при длинном сроке смещение дороже шума в 3.8 раза, при коротком — ДЕШЕВЛЕ', () => {
    const slow = biasVsNoise(SLOW, PRICES, L2, 2);
    expect(slow.biasPremium).toBeCloseTo(40.11, 2);
    expect(slow.noisePremium).toBeCloseTo(10.45, 2);
    expect(slow.premiumRatio).toBeCloseTo(3.837, 3);

    const fast = biasVsNoise(SYS, PRICES, L2, 2);
    expect(fast.biasPremium).toBeCloseTo(1.009, 3);
    expect(fast.noisePremium).toBeCloseTo(2.247, 3);
    expect(fast.premiumRatio).toBeCloseTo(0.4489, 4);
    // the ranking is set by the LEAD-TIME LENGTH, not by which defect is "scarier" in itself
    expect(fast.premiumRatio).toBeLessThan(1);
    expect(slow.premiumRatio).toBeGreaterThan(1);
  });

  it('граница «смещение дороже шума» существует и лежит на базовом сроке ≈10.4', () => {
    const b = leadTimeWhereBiasCostsMoreThanNoise(SYS, PRICES, L2, 2);
    expect(b).not.toBeNull();
    expect(b!).toBeCloseTo(10.413, 2);
    // the ranking DIFFERS on the two sides of the boundary — otherwise it would not be a boundary
    expect(biasVsNoise({ ...SYS, baseLeadTime: b! - 1 }, PRICES, L2, 2).premiumRatio).toBeLessThan(1);
    expect(biasVsNoise({ ...SYS, baseLeadTime: b! + 1 }, PRICES, L2, 2).premiumRatio).toBeGreaterThan(1);
  });

  it('лечение запасом: смещение стоит L·δ, шум — z·σ_e·√L; отношение = √L/z (независимый маршрут)', () => {
    const v = biasVsNoise(PURE, PRICES, L2, 2);
    const L = bridgeState(PURE, PRICES, L2).leadTime;
    const z = zForCycleServiceLevel(PURE.targetCsl);
    // on the rig without lead-time spread the formula is closed-form — and it is NOT the one the code uses
    expect(v.stockToCureBias).toBeCloseTo(L * 2, 6);
    expect(v.stockToCureNoise).toBeCloseTo(z * 2 * Math.sqrt(L), 6);
    expect(v.cureRatio).toBeCloseTo(Math.sqrt(L) / z, 6);
    expect(v.cureRatio).toBeCloseTo(1.3895, 4);
    // grows as √L: a 4× longer lead time makes bias twice as costly relative to noise
    const long = biasVsNoise({ ...PURE, baseLeadTime: PURE.baseLeadTime * 4 }, PRICES, L2, 2);
    expect(long.cureRatio / v.cureRatio).toBeCloseTo(2, 1);
  });

  it('смещение 19.29/период съедает страховой запас целиком: CSL падает ровно до 50%', () => {
    const b = biasThatEatsSafetyStock(SYS, PRICES, L2);
    expect(b).toBeCloseTo(19.287, 3);
    const st = bridgeState({ ...SYS, forecastBias: -b }, PRICES, L2);
    expect(st.effectiveSafetyStock).toBeCloseTo(0, 6);
    expect(st.cycleServiceLevel).toBeCloseTo(0.5, 9);
  });

  it('без обратной связи от факта буфер ПРОЕДАЕТСЯ за конечное число периодов, а шумом — нет', () => {
    const ss = bridgeState(SYS, PRICES, L2).plannedSafetyStock;
    expect(periodsUntilBiasExhaustsBuffer(ss, -2)).toBeCloseTo(50.37, 2);
    // zero bias does not accumulate — this is not "a very long time", it is a different mechanism
    expect(periodsUntilBiasExhaustsBuffer(ss, 0)).toBe(Infinity);
    expect(periodsUntilBiasExhaustsBuffer(ss, +2)).toBe(Infinity);
  });

  it('компенсация смещения возвращает целевой сервис, а игнорирование — нет', () => {
    const biased = { ...SLOW, forecastBias: -2 };
    expect(bridgeState(biased, PRICES, L2).cycleServiceLevel).toBeCloseTo(0.7912, 4);
    expect(bridgeState({ ...biased, compensateBias: true }, PRICES, L2).cycleServiceLevel)
      .toBeCloseTo(0.95, 9);
  });
});

describe('три оптики на один вопрос', () => {
  it('на быстром стенде: склад переплачивает 10.6%, прогнозист 18.5%, ближе всех очереди', () => {
    const v = bridgeThreeWays(SYS, PRICES)!;
    expect(v.byMoney.levers).toEqual({ servers: 2, sigmaFactor: 1 });
    expect(v.byStock.levers).toEqual({ servers: 1, sigmaFactor: 1 });
    expect(v.byForecast.levers).toEqual({ servers: 1, sigmaFactor: 0.5 });
    expect(v.byCapacity!.levers).toEqual({ servers: 2, sigmaFactor: 1 });
    expect(v.costOfStockLens).toBeCloseTo(10.642, 3);
    expect(v.costOfForecastLens).toBeCloseTo(18.502, 3);
    expect(v.costOfCapacityLens!).toBeCloseTo(0, 9);
    expect(v.closest).toBe('capacity');
  });

  it('на медленном стенде оптимум — КОМБИНАЦИЯ, которой не предлагает ни одна оптика', () => {
    const v = bridgeThreeWays(SLOW, PRICES)!;
    expect(v.byMoney.levers).toEqual({ servers: 2, sigmaFactor: 0.8 });
    expect(v.byStock.levers.sigmaFactor).toBe(1);
    expect(v.byForecast.levers.sigmaFactor).toBe(0.5);
    expect(v.byCapacity!.levers.sigmaFactor).toBe(1);
    expect(v.costOfStockLens).toBeCloseTo(9.145, 3);
    expect(v.costOfForecastLens).toBeCloseTo(15.766, 3);
    expect(v.costOfCapacityLens!).toBeCloseTo(0.429, 3);
    expect(v.byMoney.state.totalCost).toBeCloseTo(497.60, 2);
  });

  it('closest выбирает склад, когда оптика очередей недостижима и прогноз дорог', () => {
    const v = bridgeThreeWays(SYS, { ...PRICES, forecastProgramPerPeriod: 5000 },
      { negligibleWaitFraction: 1e-9 })!;
    expect(v.byCapacity).toBeNull();
    expect(v.costOfCapacityLens).toBeNull();
    expect(v.closest).toBe('stock');
  });

  it('closest выбирает прогноз, когда прогноз бесплатен', () => {
    const v = bridgeThreeWays(SYS, { ...PRICES, forecastProgramPerPeriod: 0 },
      { negligibleWaitFraction: 1e-9 })!;
    expect(v.costOfForecastLens).toBeLessThan(v.costOfStockLens);
    expect(v.closest).toBe('forecast');
  });

  it('нулевой оптимум не превращается в NaN-переплату', () => {
    const free: BridgePrices = {
      holdingPerUnitPerPeriod: 0, shortagePerUnit: 0,
      capacityPerServerPerPeriod: 0, forecastProgramPerPeriod: 0,
    };
    const v = bridgeThreeWays(SYS, free)!;
    expect(v.byMoney.state.totalCost).toBe(0);
    expect(v.costOfStockLens).toBe(Infinity);
    expect(v.costOfForecastLens).toBe(Infinity);
  });

  it('эталон не построился — вердикта нет', () => {
    const dead: ForecastBridgeSystem = { ...SYS, supplierMu: 0.001, baselineServers: 1 };
    expect(leversByStockLens(dead)).not.toBeNull();  // the status quo is given explicitly
    expect(leversByMoney(dead, PRICES)).toBeNull();  // there is no finite cost at any capacity
    expect(bridgeThreeWays(dead, PRICES)).toBeNull();
  });
});

describe('граница «улучшать прогноз ⟷ держать запас»', () => {
  it('одно и то же улучшение прогноза стоит 4.94/период на быстром стенде и 28.76 на медленном', () => {
    const fast = forecastVsStock(SYS, PRICES, 2, 0.5);
    const slow = forecastVsStock(SLOW, PRICES, 2, 0.5);
    expect(fast.breakEvenPrice).toBeCloseTo(4.943, 3);
    expect(slow.breakEvenPrice).toBeCloseTo(28.762, 3);
    expect(slow.breakEvenPrice / fast.breakEvenPrice).toBeCloseTo(5.82, 2);
    // the value of the forecast is set by the LEAD TIME, i.e. by the queue, not by the forecast itself
    expect(fast.winner).toBe('stock');
    expect(slow.winner).toBe('stock');
    expect(forecastVsStock(SLOW, { ...PRICES, forecastProgramPerPeriod: 20 }, 2, 0.5).winner)
      .toBe('forecast');
    expect(forecastVsStock(SYS, { ...PRICES, forecastProgramPerPeriod: 20 }, 2, 0.5).winner)
      .toBe('stock');
  });

  it('бисекция по цене даёт то же число, что аналитическая формула (два маршрута)', () => {
    for (const s of [SYS, SLOW]) {
      const analytic = forecastVsStock(s, PRICES, 2, 0.5).breakEvenPrice;
      const bisect = forecastPriceWhereStockBeatsForecast(s, PRICES, 2, 0.5);
      expect(bisect).not.toBeNull();
      expect(bisect!).toBeCloseTo(analytic, 6);
    }
  });

  it('граница по лид-тайму: при базовом сроке ≥66.5 улучшение прогноза за 40/период окупается', () => {
    const b = leadTimeWhereForecastBeatsStock(SYS, PRICES, 2, 0.5);
    expect(b).not.toBeNull();
    expect(b!).toBeCloseTo(66.486, 2);
    expect(forecastVsStock({ ...SYS, baseLeadTime: b! - 1 }, PRICES, 2, 0.5).winner).toBe('stock');
    expect(forecastVsStock({ ...SYS, baseLeadTime: b! + 1 }, PRICES, 2, 0.5).winner).toBe('forecast');
  });

  it('оптика склада права при дешёвом хранении: граница h≈0.41', () => {
    const b = holdingPriceWhereStockLensBecomesWrong(SYS, PRICES);
    expect(b).not.toBeNull();
    expect(b!).toBeCloseTo(0.4096, 3);
    expect(bridgeThreeWays(SYS, { ...PRICES, holdingPerUnitPerPeriod: b! - 0.05 })!.costOfStockLens)
      .toBeLessThanOrEqual(5);
    expect(bridgeThreeWays(SYS, { ...PRICES, holdingPerUnitPerPeriod: b! + 0.05 })!.costOfStockLens)
      .toBeGreaterThan(5);
  });

  it('цена дефицита, при которой целевой CSL и есть оптимум: p*=50 — и это подтверждается перебором', () => {
    expect(shortagePriceMakingTargetCslOptimal(SYS, 0.5)).toBeCloseTo(50, 9);
    // INDEPENDENT check: a direct search over the stock level at p=50 gives z ≈ 1.645
    const st = bridgeState(SYS, PRICES, L2);
    const cycles = SYS.demandMean / SYS.orderQty;
    const costAt = (ss: number): number => {
      const zz = ss / st.sigmaDDLT;
      const phi = Math.exp(-(zz * zz) / 2) / Math.sqrt(2 * Math.PI);
      const tail = 0.5 * (1 - erf(zz / Math.SQRT2));
      const esc = st.sigmaDDLT * (phi - zz * tail);
      return 0.5 * ss + 50 * cycles * esc;
    };
    let bestSs = 0; let best = Infinity;
    for (let ss = 0; ss <= 300; ss += 0.01) {
      const c = costAt(ss);
      if (c < best) { best = c; bestSs = ss; }
    }
    expect(bestSs / st.sigmaDDLT).toBeCloseTo(zForCycleServiceLevel(0.95), 2);
  });
});

/** A simple erf for an independent check — deliberately NOT the implementation in spc.ts. */
function erf(x: number): number {
  // Taylor series; converges comfortably for |x| ≤ 3
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  let term = a;
  let sum = a;
  for (let n = 1; n < 200; n++) {
    term *= (-a * a) / n;
    sum += term / (2 * n + 1);
  }
  return s * ((2 / Math.sqrt(Math.PI)) * Math.abs(sum));
}

describe('горизонт прогноза = лид-тайм', () => {
  it('промах горизонта входит в буфер членом (H−L)·D̄ — то есть умноженным на ВЕСЬ спрос', () => {
    const st = bridgeState({ ...SYS, forecastHorizon: 7 }, PRICES, L2);
    expect(st.leadTime).toBeCloseTo(5.2234441390833, 9);
    expect(st.horizonGap).toBeCloseTo((7 - st.leadTime) * 100, 6);
    expect(st.horizonGap).toBeCloseTo(177.66, 2);
    // for comparison: the whole safety stock for 95% is only 100.7
    expect(st.horizonGap).toBeGreaterThan(bridgeState(SYS, PRICES, L2).plannedSafetyStock);
  });

  it('недооценка горизонта в 1.74 раза стоит +246%, переоценка в 1.91 раза — +47%', () => {
    const hm = horizonMismatchCost(SYS, PRICES, L2, [3, 5, 6, 7, 10]);
    expect(hm.correct.horizon).toBeCloseTo(hm.correct.leadTime, 12);
    expect(hm.correct.cycleServiceLevel).toBeCloseTo(0.95, 9);
    expect(hm.correct.excessPct).toBe(0);

    const [h3, h5, h6, h7, h10] = hm.variants as [typeof hm.correct, typeof hm.correct,
      typeof hm.correct, typeof hm.correct, typeof hm.correct];
    expect(h3.cycleServiceLevel).toBeCloseTo(0.0198, 4);
    expect(h3.excessPct).toBeCloseTo(246.07, 2);
    expect(h5.excessPct).toBeCloseTo(1.094, 3);
    expect(h6.excessPct).toBeCloseTo(5.545, 3);
    expect(h7.excessPct).toBeCloseTo(15.921, 3);
    expect(h10.excessPct).toBeCloseTo(47.208, 3);
    // asymmetry: a horizon that is too short is punished an order of magnitude harder than one too long
    expect(h3.excessPct / h10.excessPct).toBeGreaterThan(5);
  });

  it('«прогноз на базовый срок» — самая незаметная ошибка: срок ДЛИННЕЕ базового на величину очереди', () => {
    // the planner forecasts over baseLeadTime=5, unaware of the 0.223 wait
    const naive = bridgeState({ ...SYS, forecastHorizon: SYS.baseLeadTime }, PRICES, L2);
    expect(naive.cycleServiceLevel).toBeCloseTo(0.8985, 4);
    // "95% service" on paper, 89.8% in reality — although the horizon error is only 4.3%
    expect((naive.leadTime - SYS.baseLeadTime) / naive.leadTime).toBeCloseTo(0.0428, 4);
  });

  it('глубоко отрицательный буфер не даёт отрицательного хранения', () => {
    const st = bridgeState({ ...SYS, forecastHorizon: 3 }, PRICES, L2);
    expect(st.effectiveSafetyStock).toBeLessThan(-100);
    expect(st.holdingCost).toBeCloseTo(0.5 * (SYS.orderQty / 2), 12);
  });
});

describe('замки на входах (мутация каждого конъюнкта по отдельности)', () => {
  it('supplierLoad: дробное число приборов ≠ ноль приборов', () => {
    expect(() => supplierLoad(SYS, 1.5)).toThrow(/целое/);   // ONLY "integer" is violated
    expect(() => supplierLoad(SYS, 0)).toThrow(/целое/);     // ONLY "≥1" is violated
    expect(() => supplierLoad({ ...SYS, orderQty: 0 }, 1)).toThrow(/партии/);
    expect(() => supplierLoad({ ...SYS, supplierMu: 0 }, 1)).toThrow(/μ/);
  });

  it('forecastProgramCost: отрицательный коэффициент ≠ коэффициент больше единицы', () => {
    expect(() => forecastProgramCost(40, -0.5)).toThrow(/\(0,1\]/); // −0.5 ≤ 1, but not > 0
    expect(() => forecastProgramCost(40, 2)).toThrow(/\(0,1\]/);    // 2 > 0, but not ≤ 1
    expect(forecastProgramCost(40, 1)).toBe(0);
    expect(forecastProgramCost(40, 0.5)).toBe(40);
    expect(forecastProgramCost(40, 0.25)).toBe(120);
  });

  it('baselineServersOf: дробный статус-кво ≠ нулевой статус-кво', () => {
    expect(() => baselineServersOf({ ...SYS, baselineServers: 2.5 })).toThrow(/целое/);
    expect(() => baselineServersOf({ ...SYS, baselineServers: 0 })).toThrow(/целое/);
    expect(baselineServersOf({ ...SYS, baselineServers: undefined })).toBe(1);
    expect(baselineServersOf(SYS)).toBe(1);
  });

  it('periodsUntilBiasExhaustsBuffer: отрицательный запас ≠ неотрицательное смещение', () => {
    expect(() => periodsUntilBiasExhaustsBuffer(-1, -2)).toThrow(/≥0/);
    expect(periodsUntilBiasExhaustsBuffer(0, -2)).toBe(0);
    expect(periodsUntilBiasExhaustsBuffer(10, -2)).toBe(5);
  });

  it('shortagePriceMakingTargetCslOptimal: CSL=1 ≠ нулевой спрос', () => {
    expect(() => shortagePriceMakingTargetCslOptimal({ ...SYS, targetCsl: 1 }, 0.5)).toThrow(/targetCsl/);
    expect(() => shortagePriceMakingTargetCslOptimal({ ...SYS, demandMean: 0 }, 0.5)).toThrow(/спрос/);
  });

  it('biasVsNoise: нулевая порча прогноза — не сравнение', () => {
    expect(() => biasVsNoise(SYS, PRICES, L2, 0)).toThrow(/delta/);
    expect(() => biasVsNoise(SYS, PRICES, L2, -1)).toThrow(/delta/);
  });

  it('leversByCapacityLens: порог достижим / недостижим / бесконечен', () => {
    expect(leversByCapacityLens(SYS)).toEqual({ servers: 2, sigmaFactor: 1 });
    expect(leversByCapacityLens(SYS, { negligibleWaitFraction: 1e-9 })).toBeNull();
    expect(leversByCapacityLens(SYS, { maxServers: 1 })).toBeNull();
    expect(() => leversByCapacityLens({ ...SYS, baseLeadTime: Infinity })).toThrow(/конечным/);
  });

  it('minFeasibleServers: находит минимум, не находит — null', () => {
    expect(minFeasibleServers(SYS)).toBe(1);
    expect(minFeasibleServers({ ...SYS, supplierMu: 0.09 })).toBe(3);
    expect(minFeasibleServers({ ...SYS, supplierMu: 0.001 })).toBeNull();
  });

  it('leversByForecastLens берёт МИНИМУМ сетки, а не первый её элемент', () => {
    expect(leversByForecastLens(SYS, { sigmaGrid: [0.7, 1, 0.6] })).toEqual({ servers: 1, sigmaFactor: 0.6 });
  });

  it('forecastVsStock: без улучшения прогноза границы цены не существует', () => {
    const v = forecastVsStock(SYS, PRICES, 2, 1);
    expect(v.grossSaving).toBe(0);
    expect(v.breakEvenPrice).toBe(Infinity);
  });

  it('бисекции возвращают null, когда нарушен КАЖДЫЙ конъюнкт по отдельности', () => {
    // price: there is a break above (boundary 4.94), but if the hi end has not crossed it — null
    expect(forecastPriceWhereStockBeatsForecast(SYS, PRICES, 2, 0.5, { lo: 0, hi: 1 })).toBeNull();
    // ...and if there is nothing to improve, the benefit is zero at the lo end too — also null
    expect(forecastPriceWhereStockBeatsForecast(SYS, PRICES, 2, 1)).toBeNull();

    // lead time: the forecast is free → it already wins at the lo end
    expect(leadTimeWhereForecastBeatsStock(SYS, { ...PRICES, forecastProgramPerPeriod: 0 }, 2, 0.5)).toBeNull();
    // the forecast is prohibitively expensive → it does not win even at the hi end
    expect(leadTimeWhereForecastBeatsStock(SYS, { ...PRICES, forecastProgramPerPeriod: 1e9 }, 2, 0.5)).toBeNull();

    // bias already costs more than noise at the lo end
    expect(leadTimeWhereBiasCostsMoreThanNoise(SYS, PRICES, L2, 2, { lo: 300, hi: 400 })).toBeNull();
    // ...and conversely, not yet more at the hi end
    expect(leadTimeWhereBiasCostsMoreThanNoise(SYS, PRICES, L2, 2, { lo: 0.1, hi: 1 })).toBeNull();

    // holding: an inflated capacity status quo makes the stock lens bad at BOTH
    // ends — exactly the lo conjunct is violated, the hi conjunct holds (789.4% and 6.2% > 5%)
    const fat = { ...SYS, baselineServers: 12 };
    expect(bridgeThreeWays(fat, { ...PRICES, holdingPerUnitPerPeriod: 0 })!.costOfStockLens)
      .toBeCloseTo(789.44, 1);
    expect(bridgeThreeWays(fat, { ...PRICES, holdingPerUnitPerPeriod: 100 })!.costOfStockLens)
      .toBeCloseTo(6.183, 2);
    expect(holdingPriceWhereStockLensBecomesWrong(fat, PRICES)).toBeNull();

    // ...and conversely: if there is nothing to tune, the stock lens is good at BOTH ends —
    // exactly the hi conjunct is violated (0% and 0% ≤ 5%)
    const nothingToTune = { ...SYS, supplierMu: 50 };
    const noGrid = { sigmaGrid: [1] };
    expect(bridgeThreeWays(nothingToTune, { ...PRICES, holdingPerUnitPerPeriod: 0 }, noGrid)!.costOfStockLens)
      .toBe(0);
    expect(bridgeThreeWays(nothingToTune, { ...PRICES, holdingPerUnitPerPeriod: 100 }, noGrid)!.costOfStockLens)
      .toBe(0);
    expect(holdingPriceWhereStockLensBecomesWrong(
      nothingToTune, PRICES, 5, { lo: 0, hi: 100 }, noGrid,
    )).toBeNull();
  });
});
