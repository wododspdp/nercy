/**
 * Ф44, стык 1 — тесты. Проверяется НЕ «функция вернула объект», а утверждение,
 * ради которого фаза существует: ответ из одной дисциплины измеримо хуже, и
 * величина проигрыша задаётся ЦЕНАМИ, а не физикой.
 */
import { describe, it, expect } from 'vitest';
import {
  bufferThreeWays, bufferProfit, capacityByQueueing, capacityByInventory, capacityByMoney,
  priceWhereQueueingLensBecomesWrong, slotPriceMatchingQueueingLens,
  type BufferPrices, type BufferSystem,
} from './crossdisc-buffer.js';
import { mmck } from './queues.js';

/** Ожидание дорогое: типичная сервисная операция, где ждут люди. */
const EXPENSIVE_WAIT: BufferPrices = {
  revenuePerUnit: 10,
  costPerBufferSlot: 0.4,
  lostPenalty: 6,
  costOfDelayPerUnitTime: 1.5,
  costPerServer: 2,
};

/** Ожидание дешёвое: пакетная обработка, где заявка может полежать. */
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
    // «потери ≤1%» требует огромной ёмкости, и вся она платит за ожидание
    expect(v.byQueueing!.K).toBeGreaterThan(4 * v.byMoney.K);
    expect(v.byQueueing!.profit).toBeLessThan(0);
    expect(v.byMoney.profit).toBeGreaterThan(0);
    // проигрыш не «на проценты», а кратный
    expect(v.costOfQueueingLens!).toBeGreaterThan(100);
  });

  it('складская оптика ближе инженерной, но систематически ЗАВЫШАЕТ ёмкость', () => {
    const v = bufferThreeWays(SYS, EXPENSIVE_WAIT);
    expect(v.byInventory.K).toBeGreaterThan(v.byMoney.K);
    expect(v.byInventory.K).toBeLessThan(v.byQueueing!.K);
    expect(v.closest).toBe('inventory');
  });

  /**
   * Ключевой тест фазы. Если бы инженерная оптика проигрывала при ЛЮБЫХ ценах,
   * это была бы ловушка, а не урок: правило «ставь буфер, пока теряешь заявки»
   * не бессмысленно — оно верно там, где держать буфер дёшево.
   */
  it('при дешёвом содержании буфера та же оптика становится ПРАКТИЧЕСКИ ВЕРНОЙ', () => {
    const v = bufferThreeWays(SYS, CHEAP_WAIT);
    expect(v.costOfQueueingLens!).toBeLessThan(5);
    // и оптимум смещается ВВЕРХ: терпеть очередь дешевле, чем терять заявки
    expect(v.byMoney.K).toBeGreaterThan(bufferThreeWays(SYS, EXPENSIVE_WAIT).byMoney.K);
  });

  /**
   * ⚠ Замер поймал ошибку атрибуции в первой редакции фазы: эффект был
   * приписан цене ОЖИДАНИЯ, тогда как «дешёвый» набор менял ДВЕ цены сразу.
   * Каналы проверяются порознь — иначе урок учил бы неверной причине.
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
   * Дисциплина оправдывает себя: инженерное правило — не суеверие, а скрытое
   * утверждение о ценах. Есть соотношение, при котором оно попадает в оптимум.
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
    expect(hot.byQueueing!.K).toBe(cold.byQueueing!.K); // физика не менялась
    expect(hot.byInventory.K).toBe(cold.byInventory.K);
    expect(hot.byMoney.K).not.toBe(cold.byMoney.K);     // решение изменилось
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
    // порог 0 недостижим при конечной ёмкости: потери всегда > 0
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
    // при нулевой цене ожидания оптимальная ёмкость строго больше
    const withWait = capacityByMoney(SYS, EXPENSIVE_WAIT);
    const noWait = capacityByMoney(SYS, { ...EXPENSIVE_WAIT, costOfDelayPerUnitTime: 0 });
    expect(noWait).toBeGreaterThan(withWait);
  });
});

describe('граница, на которой инженерная оптика перестаёт быть верной', () => {
  it('граница по цене ОЖИДАНИЯ существует и делит диапазон на две части', () => {
    // слоты бесплатны — иначе канал слотов ломает оптику ещё до того, как
    // цена ожидания успеет на что-то повлиять, и граница по ожиданию не существует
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

/** вспомогательное: доля потерь при ёмкости K — считается напрямую моделью */
function mmckLoss(sys: BufferSystem, K: number): number {
  return mmck(sys.lambda, sys.mu, sys.c, K).pBlock;
}
