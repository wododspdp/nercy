/**
 * Ф44, стык 2 — замер. Всё, что здесь проверяется, было СНАЧАЛА измерено и
 * только потом записано в ожидания: числа в `toBeCloseTo` взяты из прогона, а
 * не из плана. План по ходу пришлось поправить один раз (см. «вырожденная
 * вершина» ниже) — постановка утверждала, что наивный совет теряет часть
 * обещанного, а замер нашёл конфигурацию, где он теряет ВСЁ обещанное при
 * формально положительной теневой цене.
 *
 * Анти-циркулярность соблюдается явно: теневая цена сверяется не с собой, а с
 * прямым перерешиванием ЛП; EAC — обратным дисконтированием; аннуитизация
 * высвобожденного капитала — через `annuityFactor`, а не повторением формулы;
 * граница по цене аренды ищется бисекцией по кассе и сверяется с независимо
 * посчитанным `assetEac`.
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
// Якорь: продуктовый микс P&Q с ОДНИМ ресурсом-горлышком
//
//   P: T=45, 15 мин ограничения, спрос 100  →  T/CU = 3
//   Q: T=60, 30 мин ограничения, спрос  50  →  T/CU = 2
//   Ресурс B: 2400 мин/период.
//
// Оптимум: P=100 (1500 мин), остаток 900 мин → Q=30. Проход 6300.
// Теневая цена B = 2 (маржинальный продукт — Q). Диапазон действия: +600 мин,
// после чего Q упирается в спрос 50 и цена падает до нуля.
// ─────────────────────────────────────────────────────────────────────────────

const PRODUCTS: MixProduct[] = [
  { id: 'P', throughputPerUnit: 45, usage: [15], demand: 100 },
  { id: 'Q', throughputPerUnit: 60, usage: [30], demand: 50 },
];

/** Купить прибор: 300 мин/период за 2000 в t=0, 50/период обслуживание, 10 периодов. */
const BUY_FINE: CapacityOption = {
  name: 'купить прибор',
  kind: 'capex',
  capacityPerLot: 300,
  capexPerLot: 2000,
  opexPerLotPerPeriod: 50,
  life: 10,
  maxLots: 4,
};

/** Купить линию: крупный неделимый лот 900 мин/период за 3000, 10 периодов. */
const BUY_CHUNK: CapacityOption = {
  name: 'купить линию',
  kind: 'capex',
  capacityPerLot: 900,
  capexPerLot: 3000,
  opexPerLotPerPeriod: 60,
  life: 10,
  maxLots: 2,
};

/** Аренда/аутсорс: 300 мин/период, ноль в t=0, контракт на 1 период. */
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
 * Пара «ровно один лот у каждого» для изоляции конъюнктов переворота.
 *
 * Мутационный прогон вскрыл ложно-зелёный тест: первая версия проверки
 * «переворот сменил ВАРИАНТ» шла на входе, где одновременно менялось и число
 * лотов (аренда 2 → покупка 1), поэтому мутация «ловить переворот только по
 * числу лотов» ВЫЖИВАЛА. Здесь у обоих вариантов maxLots = 1, значит
 * `lots` совпадает всегда и сработать может ровно один конъюнкт.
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

/** EAC владения одним прибором, посчитанный НЕЗАВИСИМО — эталон для сверок. */
const OWN_EAC_PER_LOT = assetEac(
  { name: 'x', capex: 2000, opexPerPeriod: 50, life: 10 },
  RATE,
).eac; // = 375.4908

// ─────────────────────────────────────────────────────────────────────────────
// DoD-1. Три оптики реализованы и дают РАЗНЫЕ ответы
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · три оптики на один вопрос', () => {
  it('теневая цена и диапазон берутся из toc.ts, а не переписываются', () => {
    const r = elevateRange(cfg([BUY_FINE]));
    expect(r.shadowPrice).toBeCloseTo(2, 9);
    expect(r.allowableIncrease).toBeCloseTo(600, 4);
    expect(r.rateAbove).toBeCloseTo(0, 9); // за границей — ровно ноль
    expect(r.z).toBeCloseTo(6300, 9);
  });

  it('АНТИ-ЦИРКУЛЯРНОСТЬ: теневая цена подтверждена ПЕРЕРЕШИВАНИЕМ ЛП, не собой', () => {
    const c = cfg([BUY_FINE]);
    expect(throughputAtDelta(c, 0)).toBeCloseTo(6300, 9);
    // внутри диапазона прирост ровно линеен с наклоном y = 2
    expect(marginalGain(c, 300)).toBeCloseTo(600, 9);
    expect(marginalGain(c, 600)).toBeCloseTo(1200, 9);
    // за границей — ни копейки больше, сколько ни покупай
    expect(marginalGain(c, 900)).toBeCloseTo(1200, 9);
    expect(marginalGain(c, 1200)).toBeCloseTo(1200, 9);
  });

  it('три оптики дают три РАЗНЫХ плана на одной конфигурации', () => {
    const c = cfg([BUY_FINE, RENT(350)]);
    const v = elevateThreeWays(c);
    expect(v.byToc.lots).toBe(4); // «расширяй, пока цена > 0»
    expect(v.byShadowPrice.lots).toBe(2); // «до границы диапазона»
    expect(v.byFinance.optionName).toBe('аренда'); // «а на чьи деньги?»
    expect(v.byFinance.lots).toBe(2);
    expect(new Set([v.byToc.lots, v.byShadowPrice.lots]).size).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DoD-2. Цена наивного совета «расширяй, пока теневая цена > 0»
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
    // потеря на кассе — это ровно EAC двух лишних лотов, и это не совпадение
    expect(n.lossPerPeriod).toBeCloseTo(2 * OWN_EAC_PER_LOT, 6);
  });

  it('🔴 ВЫРОЖДЕННАЯ ВЕРШИНА: цена > 0, диапазон = 0, обещание не сбывается ЦЕЛИКОМ', () => {
    // b = 3000 — ЛП сидит ровно в вершине, где Q упирается в спрос. Симплекс
    // отдаёт ЛЕВУЮ производную (y = 2), правая уже нулевая. Совет «цена > 0 ⇒
    // расширяй» здесь покупает 1200 минут с НУЛЕВОЙ отдачей.
    const c = cfg([BUY_FINE, RENT(800)], undefined, 3000);
    const r = elevateRange(c);
    expect(r.shadowPrice).toBeCloseTo(2, 9); // цена формально положительна
    expect(r.allowableIncrease).toBeLessThan(1e-3); // а диапазон — пустой
    const n = naiveElevationCost(c);
    expect(n.expectedGain).toBeCloseTo(2400, 9);
    expect(n.actualGain).toBeCloseTo(0, 9);
    expect(n.shortfallPct).toBeCloseTo(100, 6);
    expect(n.naiveNet).toBeCloseTo(-1501.963, 3);
    // ЛП-поправка «до границы» здесь спасает полностью: покупать нечего
    expect(shadowPriceLens(c, r).lots).toBe(0);
    expect(financeLens(c, r).optionIndex).toBe(-1);
    expect(n.lossPerPeriod).toBeCloseTo(1501.963, 3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DoD-3. CapEx против OpEx решается через EAC; голый PV выбирает ХУДШЕЕ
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

    expect(cmp.byRawPv).toBe('аренда'); // «сравню NPV» → в 3.2 раза «дешевле»
    expect(cmp.byEac).toBe('купить прибор'); // а на самом деле вдвое дороже за период
    expect(cmp.pvMisleads).toBe(true);
    expect(cmp.pvMistakeCostPerPeriod).toBeCloseTo(849.018, 3);
    expect(cmp.lifeRatio).toBeCloseTo(10, 9);
  });

  it('ловушка именно в РАЗНЫХ сроках: при равных сроках PV и EAC ранжируют одинаково', () => {
    // тот же арендный вариант, но контракт на те же 10 периодов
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
// DoD-4. Высвобожденный капитал: переворачивает ли решение
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · ускорение оборота как источник денег', () => {
  it('АНТИ-ЦИРКУЛЯРНОСТЬ: аннуитизация разового высвобождения — вторым маршрутом', () => {
    const c = cfg([BUY_CHUNK], 1000);
    const b = capitalBenefitPerPeriod(c, 900);
    expect(b.wBefore).toBeCloseTo(0.5, 12);
    expect(b.wAfter).toBeCloseTo(1 / 5.75, 12);
    expect(b.oneTime).toBeCloseTo(2608.696, 3);

    // маршрут 2: капитал высвобождается в t=0 и замораживается обратно в t=L;
    // PV этого = oneTime·(1 − (1+r)^−L), эквивалент за период = ÷ AF(r,L)
    for (const life of [1, 3, 10, 25]) {
      const pv = b.oneTime * (1 - Math.pow(1 + RATE, -life));
      expect(pv / annuityFactor(RATE, life)).toBeCloseTo(b.costOfCapitalPart, 9);
    }
    expect(b.holdingPart).toBeCloseTo(b.oneTime * 0.15, 9);
    expect(b.perPeriod).toBeCloseTo(b.costOfCapitalPart + b.holdingPart, 12);
  });

  it('🔴 ПЕРЕВОРАЧИВАЕТ, меняя ВАРИАНТ: аренда → покупка линии при v ≥ 499.2', () => {
    // у обоих вариантов ровно по одному лоту → число лотов совпадает всегда,
    // и «переворот» может сработать ТОЛЬКО через смену варианта
    const c = cfg([BUY_ONE, RENT_ONE], 1000);
    const f = capitalFlip(c);
    expect(f.withoutCapital.optionName).toBe('аренда');
    expect(f.withoutCapital.netPerPeriod).toBeCloseTo(700, 6);
    expect(f.withCapital.optionName).toBe('купить линию');
    expect(f.withCapital.netPerPeriod).toBeCloseTo(1303.938, 3);
    expect(f.withoutCapital.lots).toBe(f.withCapital.lots); // конъюнкт «лоты» ЛОЖЕН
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
    expect(f.changedOption).toBe(false); // конъюнкты разведены: сработал ровно второй
    expect(f.costOfIgnoring).toBeCloseTo(107.601, 3);

    // вот главное: третий лот куплен ЗА границей диапазона теневой цены —
    // прохода он не приносит ни копейки, и окупается ТОЛЬКО ускорением оборота.
    // Сравниваются два ПОЛНЫХ плана (у `withoutCapital` капитал ноль по
    // построению — он посчитан в слепом контексте, и вычитать его нельзя).
    const two = planFor(c, 0, 2);
    const three = planFor(c, 0, 3);
    expect(three.throughputGain).toBeCloseTo(two.throughputGain, 9);
    expect(three.wastedCapacity).toBeCloseTo(300, 4);
    expect(three.capitalBenefit - two.capitalBenefit).toBeCloseTo(483.092, 3);
    expect(three.eacCost - two.eacCost).toBeCloseTo(OWN_EAC_PER_LOT, 6);
    // третий лот выгоден: прирост капитала (483.09) перевешивает EAC (375.49)
    expect(three.netPerPeriod - two.netPerPeriod).toBeCloseTo(107.601, 3);

    const boundary = valueWhereCapitalFlips(c, { lo: 0, hi: 1e5 });
    expect(boundary!).toBeCloseTo(3886.33, 1);
  });

  it('НЕ переворачивает при дешёвом НЗП — и это сказано числом, а не молчанием', () => {
    for (const v of [0, 1000, 3000]) {
      expect(capitalFlip(cfg([BUY_FINE, RENT(800)], v)).flipped).toBe(false);
    }
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 4000)).flipped).toBe(true);
    // на диапазоне до 100 переворота нет вовсе → честный null, а не край перебора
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
// DoD-5. Обе стороны границы запинены: где ToC прав, где проигрывает аренде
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
    // ЛП-поправка снимает почти всю потерю, но не всю: она не знает про кассу
    expect(v.costOfShadowPriceLens).toBeCloseTo(50.982, 3);
    expect(v.closest).toBe('shadowPrice');
  });

  it('🔴 а на крупном лоте ЛП-поправка ХУЖЕ ToC: «до границы» вырождается в «не покупать»', () => {
    // лот 900 > диапазона 600, floor(600/900) = 0 → правило «до границы» велит
    // не покупать вовсе и теряет ВЕСЬ выигрыш. ToC при этом лишь переплачивает.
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
    // обе стороны запинены прогоном, а не рассуждением
    expect(financeLens(cfg([BUY_FINE, RENT(370)])).kind).toBe('opex');
    expect(financeLens(cfg([BUY_FINE, RENT(380)])).kind).toBe('capex');
  });

  it('границы нет — возвращается null, а не край перебора (оба конъюнкта раздельно)', () => {
    const c = cfg([BUY_FINE, RENT(350)]);
    // причина A: покупка выигрывает уже на левом конце
    expect(rentPriceWhereBuyingWins(c, 1, { lo: 400, hi: 5000 })).toBeNull();
    // причина B: аренда выигрывает и на правом конце
    expect(rentPriceWhereBuyingWins(c, 1, { lo: 0, hi: 300 })).toBeNull();

    const f = cfg([BUY_FINE, RENT(800)], 5000);
    // причина A для капитала: переворот уже при v = lo (и при hi тоже — значит
    // сработал ИМЕННО первый конъюнкт, а не оба сразу)
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 5000)).flipped).toBe(true);
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 1e5)).flipped).toBe(true);
    expect(valueWhereCapitalFlips(f, { lo: 5000, hi: 1e5 })).toBeNull();
    // причина B: переворота нет ни при lo, ни при hi
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 0)).flipped).toBe(false);
    expect(capitalFlip(cfg([BUY_FINE, RENT(800)], 100)).flipped).toBe(false);
    expect(valueWhereCapitalFlips(f, { lo: 0, hi: 100 })).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Контроль честности механики
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф44/2 · контроль честности', () => {
  it('«ничего не менять» — законный ответ и участвует в сравнении', () => {
    const pricey = cfg([{ ...BUY_FINE, capexPerLot: 100000 }, RENT(5000)]);
    expect(financeLens(pricey)).toEqual(doNothingPlan());
    const v = elevateThreeWays(pricey);
    expect(v.byFinance.netPerPeriod).toBe(0);
    expect(v.costOfTocLens).toBeCloseTo(64098.158, 3);
    // оптимум нулевой — процент от него не определён, и это говорится, а не 0
    expect(v.costOfTocLensPct).toBe(Number.POSITIVE_INFINITY);
  });

  it('нулевая теневая цена: даже ToC не советует расширять', () => {
    // спрос удовлетворён полностью и мощность в избытке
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
    // μ ≤ λ: время в системе не определено, и это ошибка входа, а не NaN
    expect(() => checkElevateContext({ ...c, flow: { ...FLOW_BASE, muBase: 8 } })).toThrow(/muBase/);
    expect(() => planFor(c, 0, 5)).toThrow(/доступно только 4/);
    expect(() => planFor(c, 0, 1.5)).toThrow(/целым/);
    expect(() => planFor(c, 9, 1)).toThrow(/нет варианта/);
    expect(() => capexVsOpexByEac(c, -1)).toThrow(/target/);
    // ни один вариант не закрывает потребность — молча вернуть «лучший» нельзя
    expect(() => capexVsOpexByEac(c, 99999)).toThrow(/не закрывает/);
  });
});
