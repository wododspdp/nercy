/**
 * Cross-discipline case 1 — tests. What is checked is NOT "the function
 * returned an object" but the claim the module exists for: the answer from a
 * single discipline is measurably worse, and the size of the loss is set by
 * PRICES, not by physics.
 */
import { describe, it, expect } from 'vitest';
import {
  bufferThreeWays, bufferProfit, capacityByQueueing, capacityByInventory, capacityByMoney,
  priceWhereQueueingLensBecomesWrong, slotPriceMatchingQueueingLens,
  type BufferPrices, type BufferSystem,
} from './crossdisc-buffer.js';
import { mmck } from './queues.js';

/** Waiting is expensive: a typical service operation where people wait. */
const EXPENSIVE_WAIT: BufferPrices = {
  revenuePerUnit: 10,
  costPerBufferSlot: 0.4,
  lostPenalty: 6,
  costOfDelayPerUnitTime: 1.5,
  costPerServer: 2,
};

/** Waiting is cheap: batch processing, where a job can sit for a while. */
const CHEAP_WAIT: BufferPrices = {
  revenuePerUnit: 10,
  costPerBufferSlot: 0.02,
  lostPenalty: 40,
  costOfDelayPerUnitTime: 0.02,
  costPerServer: 2,
};

const SYS: BufferSystem = { lambda: 0.9, mu: 1, c: 1, lossTarget: 0.01, serviceTarget: 0.95, maxK: 80 };

describe('Ф44 стык «буфер — это запас»: три оптики расходятся ЧИСЛОМ', () => {
  it('при дорогом ожидании инженерная оптика уводит систему в УБЫТОК', () => {
    const v = bufferThreeWays(SYS, EXPENSIVE_WAIT);
    expect(v.byQueueing).not.toBeNull();
    // "loss ≤1%" demands a huge capacity, and all of it pays for waiting
    expect(v.byQueueing!.K).toBeGreaterThan(4 * v.byMoney.K);
    expect(v.byQueueing!.profit).toBeLessThan(0);
    expect(v.byMoney.profit).toBeGreaterThan(0);
    // the loss is not "a few percent" but a multiple
    expect(v.costOfQueueingLens!).toBeGreaterThan(100);
  });

  it('складская оптика ближе инженерной, но систематически ЗАВЫШАЕТ ёмкость', () => {
    const v = bufferThreeWays(SYS, EXPENSIVE_WAIT);
    expect(v.byInventory.K).toBeGreaterThan(v.byMoney.K);
    expect(v.byInventory.K).toBeLessThan(v.byQueueing!.K);
    expect(v.closest).toBe('inventory');
  });

  /**
   * The key test of this module. If the engineering lens lost at ANY prices, it
   * would be a trap, not a lesson: the rule "add buffer while jobs are being
   * lost" is not meaningless — it is right where holding a buffer is cheap.
   */
  it('при дешёвом содержании буфера та же оптика становится ПРАКТИЧЕСКИ ВЕРНОЙ', () => {
    const v = bufferThreeWays(SYS, CHEAP_WAIT);
    expect(v.costOfQueueingLens!).toBeLessThan(5);
    // and the optimum shifts UP: tolerating a queue is cheaper than losing jobs
    expect(v.byMoney.K).toBeGreaterThan(bufferThreeWays(SYS, EXPENSIVE_WAIT).byMoney.K);
  });

  /**
   * ⚠ Measurement caught an attribution error in the first version: the effect
   * was attributed to the price of WAITING, while the "cheap" price set changed
   * TWO prices at once. The channels are tested separately — otherwise the
   * lesson would teach the wrong cause.
   */
  it('канал 1: дорогие СЛОТЫ рушат оптику даже при БЕСПЛАТНОМ ожидании', () => {
    const noWait = { ...EXPENSIVE_WAIT, costOfDelayPerUnitTime: 0 };
    const dear = bufferThreeWays(SYS, { ...noWait, costPerBufferSlot: 0.4 });
    const cheap = bufferThreeWays(SYS, { ...noWait, costPerBufferSlot: 0.02 });
    expect(dear.costOfQueueingLens!).toBeGreaterThan(100);
    expect(cheap.costOfQueueingLens!).toBeLessThan(1);
  });

  it('канал 2: дорогое ОЖИДАНИЕ рушит оптику даже при БЕСПЛАТНЫХ слотах', () => {
    const freeSlots = { ...EXPENSIVE_WAIT, costPerBufferSlot: 0 };
    const dear = bufferThreeWays(SYS, { ...freeSlots, costOfDelayPerUnitTime: 1.5 });
    const cheap = bufferThreeWays(SYS, { ...freeSlots, costOfDelayPerUnitTime: 0.1 });
    expect(dear.costOfQueueingLens!).toBeGreaterThan(100);
    expect(cheap.costOfQueueingLens!).toBeLessThan(1);
  });

  /**
   * The discipline justifies itself: the engineering rule is not a superstition
   * but a hidden statement about prices. There is a price ratio at which it hits
   * the optimum.
   */
  it('существует цена слота, при которой инженерное правило ТОЧНО оптимально', () => {
    const m = slotPriceMatchingQueueingLens(
      SYS, { ...EXPENSIVE_WAIT, costOfDelayPerUnitTime: 0 }, { lo: 0, hi: 0.2 },
    );
    expect(m).not.toBeNull();
    expect(m!.lossPct).toBeLessThan(1);
    expect(m!.slotPrice).toBeGreaterThan(0);
  });

  it('ранг оптик переворачивается ценами, а не физикой: система одна и та же', () => {
    const hot = bufferThreeWays(SYS, EXPENSIVE_WAIT);
    const cold = bufferThreeWays(SYS, CHEAP_WAIT);
    expect(hot.byQueueing!.K).toBe(cold.byQueueing!.K); // the physics did not change
    expect(hot.byInventory.K).toBe(cold.byInventory.K);
    expect(hot.byMoney.K).not.toBe(cold.byMoney.K);     // the decision did
  });

  it('расхождение держится на разном числе приборов, а не на одном удачном случае', () => {
    for (const [lambda, c] of [[2.7, 3], [4.5, 5], [1.6, 2]] as const) {
      const v = bufferThreeWays({ ...SYS, lambda, c }, EXPENSIVE_WAIT);
      expect(v.byQueueing!.K, `c=${c}`).toBeGreaterThan(v.byMoney.K);
      expect(v.costOfQueueingLens!, `c=${c}`).toBeGreaterThan(20);
    }
  });
});

describe('оптики по отдельности', () => {
  it('инженерная оптика возвращает МИНИМАЛЬНУЮ ёмкость под порог, а не первую попавшуюся', () => {
    const k = capacityByQueueing(SYS)!;
    expect(mmckLoss(SYS, k)).toBeLessThanOrEqual(SYS.lossTarget);
    expect(mmckLoss(SYS, k - 1)).toBeGreaterThan(SYS.lossTarget);
  });

  it('недостижимый порог даёт null, а не край перебора выданный за ответ', () => {
    // a target of 0 is unreachable at finite capacity: loss is always > 0
    expect(capacityByQueueing({ ...SYS, lossTarget: 0, maxK: 30 })).toBeNull();
  });

  it('складская оптика растёт с требуемым уровнем сервиса', () => {
    const low = capacityByInventory({ ...SYS, serviceTarget: 0.80 });
    const high = capacityByInventory({ ...SYS, serviceTarget: 0.99 });
    expect(high).toBeGreaterThan(low);
  });

  it('денежная оптика действительно максимум, а не локальный шаг', () => {
    const k = capacityByMoney(SYS, EXPENSIVE_WAIT);
    const best = bufferProfit(SYS, k, EXPENSIVE_WAIT);
    for (let K = SYS.c; K <= 80; K++) {
      expect(bufferProfit(SYS, K, EXPENSIVE_WAIT)).toBeLessThanOrEqual(best + 1e-12);
    }
  });

  it('прибыль учитывает ожидание ВСЕХ заявок, а не только отвергнутых', () => {
    // at a zero waiting price the optimal capacity is strictly larger
    const withWait = capacityByMoney(SYS, EXPENSIVE_WAIT);
    const noWait = capacityByMoney(SYS, { ...EXPENSIVE_WAIT, costOfDelayPerUnitTime: 0 });
    expect(noWait).toBeGreaterThan(withWait);
  });
});

describe('граница, на которой инженерная оптика перестаёт быть верной', () => {
  it('граница по цене ОЖИДАНИЯ существует и делит диапазон на две части', () => {
    // slots are free — otherwise the slot channel breaks the lens before the
    // waiting price can affect anything, and no boundary in the waiting price exists
    const freeSlots = { ...EXPENSIVE_WAIT, costPerBufferSlot: 0 };
    const edge = priceWhereQueueingLensBecomesWrong(SYS, freeSlots, 'costOfDelayPerUnitTime', 5, { lo: 0, hi: 5 });
    expect(edge).not.toBeNull();
    const below = bufferThreeWays(SYS, { ...freeSlots, costOfDelayPerUnitTime: edge! * 0.5 });
    const above = bufferThreeWays(SYS, { ...freeSlots, costOfDelayPerUnitTime: edge! * 2 });
    expect(below.costOfQueueingLens!).toBeLessThanOrEqual(5);
    expect(above.costOfQueueingLens!).toBeGreaterThan(5);
  });

  it('граница по цене СЛОТА существует независимо от первой', () => {
    const noWait = { ...EXPENSIVE_WAIT, costOfDelayPerUnitTime: 0 };
    const edge = priceWhereQueueingLensBecomesWrong(SYS, noWait, 'costPerBufferSlot', 5, { lo: 0, hi: 1 });
    expect(edge).not.toBeNull();
    expect(bufferThreeWays(SYS, { ...noWait, costPerBufferSlot: edge! * 0.5 }).costOfQueueingLens!)
      .toBeLessThanOrEqual(5);
    expect(bufferThreeWays(SYS, { ...noWait, costPerBufferSlot: edge! * 2 }).costOfQueueingLens!)
      .toBeGreaterThan(5);
  });

  it('если оптика по одну сторону допуска на всём диапазоне — null, а не край', () => {
    const noWait = { ...EXPENSIVE_WAIT, costOfDelayPerUnitTime: 0 };
    const edge = priceWhereQueueingLensBecomesWrong(SYS, noWait, 'costPerBufferSlot', 5, { lo: 0, hi: 1e-9 });
    expect(edge).toBeNull();
  });
});

/** helper: loss share at capacity K — computed directly by the model */
function mmckLoss(sys: BufferSystem, K: number): number {
  return mmck(sys.lambda, sys.mu, sys.c, K).pBlock;
}
