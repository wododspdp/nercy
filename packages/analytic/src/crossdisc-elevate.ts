/**
 * Ф44, стык 2: «расширять или арендовать». ToC × двойственность ЛП × NPV/EAC.
 *
 * Горлышко уже найдено. Вопрос, на котором ломаются все три дисциплины поодиночке:
 * **закрывать нехватку мощности капитально (купить прибор) или операционно
 * (аренда, аутсорс, оплата за транзакцию)?**
 *
 * Три оптики на один вопрос:
 *
 *  • **ToC** — «расширяй ограничение». Дисциплина безошибочно указывает КУДА
 *    вкладывать и молчит о двух вещах: сколько именно и на чьи деньги. В
 *    вычислимом виде этот совет звучит «покупай мощность в горлышко, пока
 *    теневая цена положительна» — и в таком виде он неверен (см. ниже).
 *
 *  • **ЛП / двойственность** — теневая цена ресурса есть выгода от единицы
 *    дополнительной мощности, но ТОЛЬКО внутри допустимого диапазона правой
 *    части. Это доказано замером в `toc.ts` (`rhsRange`), и здесь оно
 *    переиспользуется, а не переписывается: за границей диапазона цена падает
 *    (обычно до нуля), и наивный совет «пока цена > 0» покупает мощность,
 *    которая не приносит ни копейки прохода.
 *
 *  • **ФИНАНСЫ** — прирост прохода это ещё не прибыль. Купленный прибор живёт
 *    L периодов и стоит денег в t=0; аренда не стоит ничего в t=0 и стоит
 *    каждый период. Сравнивать такие варианты по приведённой стоимости затрат
 *    (голый NPV/PV) — ошибка: короткоживущий вариант просто платит меньше
 *    периодов и потому всегда «дешевле». Корректный инструмент — **EAC**
 *    (`finance.assetEac`).
 *
 * **Четвёртый эффект, который обычно забывают, и ради которого стык вообще
 * интересен.** Расширение горлышка сокращает время в системе W, а значит по
 * закону Литтла сокращает L = λ·W и высвобождает замороженный капитал v·L
 * (`finance.frozenCapital` / `capitalRelease`). Этот денежный поток живёт вне
 * прохода: он не виден ни ToC, ни ЛП-двойственности, потому что ЛП-модель микса
 * не знает о времени. Замер ниже показывает, что он не косметический — он
 * способен перевернуть выбор, и главное, он продолжает расти ЗА границей
 * диапазона теневой цены, где маржинальный проход уже равен нулю.
 *
 * Мост «мощность → время» здесь намеренно самый простой из возможных: горлышко
 * как M/M/1, темп обслуживания пропорционален купленной мощности,
 * `μ = μ_base · (b + Δ)/b`. Это упрощение названо вслух, а не спрятано: оно
 * завышает эффект против M/M/c и не годится для сетей. Его роль — сделать
 * эффект ВЫЧИСЛИМЫМ и знакоопределённым, а не точным до процента.
 *
 * Инвариант проекта: числа считает analytic. Ни одна функция здесь не заводит
 * своей арифметики там, где она уже есть в `toc.ts`, `finance.ts`, `queues.ts`.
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

/* ────────────────────────── вход ────────────────────────── */

export type PlanKind = 'capex' | 'opex' | 'none';

/**
 * Способ добавить мощность в горлышко.
 *
 * Один и тот же прирост мощности можно купить (`capex`: цена в t=0, срок службы,
 * остаточная стоимость) или арендовать (`opex`: ноль в t=0, плата за период,
 * срок = длина контракта). Разные `life` — ровно тот случай, где голый PV врёт.
 */
export interface CapacityOption {
  readonly name: string;
  readonly kind: 'capex' | 'opex';
  /** мощность ресурса-ограничения, которую даёт ОДИН лот за период */
  readonly capacityPerLot: number;
  /** единовременная цена лота в t=0 (для аренды обычно 0) */
  readonly capexPerLot?: number;
  /** расход за период на лот: обслуживание своего либо арендная плата */
  readonly opexPerLotPerPeriod: number;
  /** срок службы актива либо длина контракта, целых периодов > 0 */
  readonly life: number;
  /** остаточная стоимость лота в конце срока (поступление) */
  readonly salvagePerLot?: number;
  /** сколько лотов вообще доступно */
  readonly maxLots: number;
}

/**
 * Поток через горлышко — мост к замороженному капиталу.
 *
 * Без него оптика финансов видит только проход и затраты и системно
 * недооценивает крупную покупку.
 */
export interface FlowContext {
  /** темп прихода работы на горлышко, ед./период */
  readonly lambda: number;
  /** темп обслуживания горлышка ДО расширения, ед./период; требуется μ > λ */
  readonly muBase: number;
  /** стоимость одной заявки в системе (сколько денег заморожено в единице НЗП) */
  readonly valuePerUnit: number;
  /**
   * Ставка держания СВЕРХ стоимости капитала за период: хранение, страховка,
   * риск устаревания. По умолчанию 0.
   *
   * Разделение важно: стоимость самого капитала уже входит в выгоду через
   * ставку дисконтирования `rate` (см. `capitalBenefitPerPeriod`), и если
   * подать сюда полные «20% годовых», деньги будут посчитаны дважды.
   */
  readonly holdingRate?: number;
}

export interface ElevateContext {
  readonly products: readonly MixProduct[];
  readonly resources: readonly MixResource[];
  /** индекс ресурса-ограничения, которое расширяем */
  readonly resourceIndex: number;
  /** ставка дисконтирования за период */
  readonly rate: number;
  readonly options: readonly CapacityOption[];
  /** без него выгода от высвобожденного капитала считается нулевой */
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

/* ────────────── оптика 1+2: сколько мощности вообще имеет смысл ────────────── */

/** Проход (Σ T·x) при мощности горлышка `b + Δ`. ЛП-истина, не экстраполяция. */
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

/** Прирост прохода за период от Δ мощности — истина, с которой сверяется теневая цена. */
export function marginalGain(ctx: ElevateContext, delta: number): number {
  return throughputAtDelta(ctx, delta) - throughputAtDelta(ctx, 0);
}

/**
 * Теневая цена ресурса-ограничения и диапазон её действия — из `toc.ts`.
 *
 * Отдельная обёртка нужна затем, что вызов дорогой (бисекция по симплексу), и
 * все функции ниже принимают уже посчитанный диапазон, а не считают его заново.
 */
export function elevateRange(ctx: ElevateContext): ElevationPrice {
  checkElevateContext(ctx);
  return elevationPrice(ctx.products, ctx.resources, ctx.resourceIndex);
}

/* ────────────── мост: мощность → время → замороженный капитал ────────────── */

export interface CapitalBenefit {
  /** среднее время в системе до расширения */
  readonly wBefore: number;
  /** и после */
  readonly wAfter: number;
  /** единовременно высвобожденный оборотный капитал, v·λ·(W_до − W_после) */
  readonly oneTime: number;
  /** часть выгоды за период, приходящаяся на стоимость капитала: oneTime·rate */
  readonly costOfCapitalPart: number;
  /** часть, приходящаяся на издержки держания: oneTime·holdingRate */
  readonly holdingPart: number;
  /** итого выгода за период = oneTime·(rate + holdingRate) */
  readonly perPeriod: number;
}

/**
 * Сколько денег за период приносит ускорение оборота при покупке Δ мощности.
 *
 * Разовое высвобождение `oneTime` переводится в поток корректно, а не «на глаз».
 * Капитал высвобождается в t=0 и замораживается обратно, когда мощность уходит,
 * в t=L. Приведённая стоимость этого = `oneTime·(1 − (1+r)^−L)`, а эквивалент за
 * период = делённое на аннуитетный фактор `AF(r,L) = (1 − (1+r)^−L)/r`, что даёт
 * ровно `oneTime·r` — независимо от L. Тест проверяет это ВТОРЫМ маршрутом
 * (через `annuityFactor`), а не повторением этой же формулы.
 *
 * Сверху добавляется `oneTime·holdingRate` — экономия на хранении/страховке,
 * которую стоимость капитала не покрывает.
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

/* ────────────────────────── план покупки ────────────────────────── */

export interface PurchasePlan {
  readonly optionName: string;
  /** −1 для плана «ничего не делать» */
  readonly optionIndex: number;
  readonly kind: PlanKind;
  readonly lots: number;
  readonly deltaCapacity: number;
  /** прирост прохода за период — ЛП-истина */
  readonly throughputGain: number;
  /** что обещала линейная экстраполяция теневой цены: y·Δ */
  readonly linearExpectation: number;
  /** мощность, купленная ЗА границей диапазона теневой цены */
  readonly wastedCapacity: number;
  /** приведённая стоимость затрат за срок службы — НЕ сравнима между разными life */
  readonly pvCost: number;
  /** эквивалентные затраты за период — вот это сравнимо */
  readonly eacCost: number;
  /** выгода за период от высвобожденного оборотного капитала */
  readonly capitalBenefit: number;
  /** чистая выгода за период = проход + капитал − EAC */
  readonly netPerPeriod: number;
}

/** План «ничего не менять» — законный ответ, который обязан участвовать в сравнении. */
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
 * Полная оценка одного плана: сколько лотов какого варианта.
 *
 * Все три числа считаются РАЗНЫМИ маршрутами: проход — симплексом, затраты —
 * `finance.assetEac`, капитал — через `queues.mm1` + `finance.capitalRelease`.
 * Ни одно не выводится из другого, поэтому их сумма не самосогласована по
 * построению и её можно проверять.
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

/* ────────────────────────── три оптики ────────────────────────── */

/**
 * ОПТИКА ToC: «расширяй ограничение» — купить мощность в горлышко, и покупать,
 * пока теневая цена положительна, то есть весь доступный объём капитального
 * варианта.
 *
 * Это не соломенное чучело, а буквальный перевод пяти фокусирующих шагов в
 * действие: шаг 4 (elevate) говорит «купи мощность туда, где рвётся цепь», и
 * не содержит ни критерия остановки, ни выбора между покупкой и арендой.
 * Если капитального варианта в наборе нет, оптика берёт первый доступный.
 */
export function tocLens(ctx: ElevateContext, range?: ElevationPrice): PurchasePlan {
  checkElevateContext(ctx);
  const r = range ?? elevateRange(ctx);
  if (!(r.shadowPrice > 0)) return doNothingPlan(); // цена нулевая — даже ToC не советует расширять
  let idx = ctx.options.findIndex((o) => o.kind === 'capex' && o.maxLots > 0);
  if (idx === -1) idx = ctx.options.findIndex((o) => o.maxLots > 0);
  if (idx === -1) return doNothingPlan();
  return planFor(ctx, idx, ctx.options[idx]!.maxLots, r);
}

/**
 * ОПТИКА ДВОЙСТВЕННОСТИ: тот же капитальный вариант, но остановиться на границе
 * допустимого диапазона правой части — дальше теневая цена не действует.
 *
 * Ровно та поправка, которую `toc.rhsRange` доказал замером. Она снимает
 * переплату за пустую мощность, но по-прежнему ничего не знает ни о сроке
 * службы, ни о цене денег: диапазон — это про физику ЛП, а не про кассу.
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
 * ОПТИКА ФИНАНСОВ: перебрать все варианты и все объёмы, оценить каждый по
 * чистой выгоде за период (проход + высвобожденный капитал − EAC) и выбрать
 * максимум, включая «ничего не менять».
 *
 * Перебор, а не формула: функция цели не вогнута — проход кусочно-линеен и
 * упирается в границу диапазона, а капитальная выгода вогнута по Δ. Любой
 * «маржинальный» критерий здесь имеет право остановиться на локальном изломе.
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
  /** сколько за период теряет тот, кто решал только оптикой ToC */
  readonly costOfTocLens: number;
  readonly costOfShadowPriceLens: number;
  /** то же в % от оптимума; Infinity, если оптимум = 0 (сравнивать не с чем) */
  readonly costOfTocLensPct: number;
  readonly costOfShadowPriceLensPct: number;
  /** какая однодисциплинарная оптика ближе к оптимуму */
  readonly closest: 'toc' | 'shadowPrice';
  /** совпал ли ответ ToC с оптимумом — «где ToC прав» в виде булева поля */
  readonly tocOptimal: boolean;
  readonly range: ElevationPrice;
}

/** Все три ответа сразу и цена каждой однодисциплинарной оптики, в деньгах за период. */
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

/* ─────────── DoD-2: цена наивного совета «пока теневая цена > 0» ─────────── */

export interface NaiveElevationCost {
  readonly shadowPrice: number;
  readonly allowableIncrease: number;
  /** сколько мощности покупает наивный совет */
  readonly deltaBought: number;
  /** обещанный им прирост прохода: y·Δ */
  readonly expectedGain: number;
  /** фактический прирост по ЛП */
  readonly actualGain: number;
  /** обещано минус получено, деньги за период */
  readonly shortfall: number;
  /** доля обещанного, которой не существует, % */
  readonly shortfallPct: number;
  /** мощность, купленная за границей диапазона */
  readonly wastedCapacity: number;
  readonly naiveNet: number;
  readonly boundedNet: number;
  /** сколько за период теряет тот, кто послушал наивный совет вместо «до границы» */
  readonly lossPerPeriod: number;
}

/**
 * Цена совета «расширяй, пока теневая цена > 0», выраженная числом.
 *
 * Два разных числа, и путать их нельзя:
 *  · `shortfall` — прохода, который был обещан линейной экстраполяцией и не
 *    появился (чистая ошибка модели);
 *  · `lossPerPeriod` — денег, потерянных на кассе против остановки на границе
 *    диапазона (ошибка модели, оплаченная EAC лишней мощности).
 *
 * Второе меньше первого никогда не бывает случайно: лишняя мощность не только
 * не приносит прохода, но и стоит за период.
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

/* ─────────── DoD-3: CapEx против OpEx — EAC против голого NPV ─────────── */

export interface EacRow {
  readonly name: string;
  readonly kind: 'capex' | 'opex';
  readonly lots: number;
  readonly deltaCapacity: number;
  readonly life: number;
  /** приведённая стоимость затрат за СВОЙ срок службы */
  readonly pvCost: number;
  /** эквивалентные затраты за период */
  readonly eac: number;
}

export interface EacComparison {
  /** требуемая мощность, ед. ресурса за период */
  readonly target: number;
  readonly rows: readonly EacRow[];
  /** дешевле всех по EAC — верный ответ */
  readonly byEac: string;
  /** дешевле всех по голому PV затрат — то, что выбрал бы «сравню NPV» */
  readonly byRawPv: string;
  /** true, если голый PV указывает НЕ на тот вариант, что EAC */
  readonly pvMisleads: boolean;
  /** переплата за период у варианта, выбранного голым PV */
  readonly pvMistakeCostPerPeriod: number;
  /** во сколько раз отличаются сроки службы сравниваемых вариантов */
  readonly lifeRatio: number;
}

/**
 * Сравнение способов закрыть нехватку мощности `target` — через EAC и, для
 * контраста, через голый PV затрат.
 *
 * Ловушка воспроизводится честно: варианты берутся в минимальном числе лотов,
 * закрывающем `target`, и приводятся к «сколько это стоит в период». Голый PV
 * систематически хвалит вариант с КОРОТКИМ сроком — он просто платит меньше
 * периодов, а не меньше денег. `lifeRatio` показывает, насколько велик повод
 * не доверять PV: при равных сроках PV и EAC ранжируют одинаково всегда.
 */
export function capexVsOpexByEac(ctx: ElevateContext, target: number): EacComparison {
  checkElevateContext(ctx);
  if (!(target > 0) || !Number.isFinite(target)) throw new Error('crossdisc-elevate: target должен быть конечным > 0');
  const rows: EacRow[] = [];
  ctx.options.forEach((o) => {
    const lots = Math.ceil(target / o.capacityPerLot - 1e-9);
    if (lots <= 0 || lots > o.maxLots) return; // вариант не способен закрыть потребность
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

/* ────── DoD-4: переворачивает ли решение учёт высвобожденного капитала ────── */

export interface CapitalFlip {
  /** что выбрала бы оптика финансов, НЕ считая высвобожденный капитал */
  readonly withoutCapital: PurchasePlan;
  /** и что она выбирает, считая его */
  readonly withCapital: PurchasePlan;
  /** решение изменилось (вариант ЛИБО объём) */
  readonly flipped: boolean;
  /** изменился именно вариант (купить↔арендовать) */
  readonly changedOption: boolean;
  /** изменился именно объём, при том же варианте */
  readonly changedLots: boolean;
  /** полная (с капиталом) чистая выгода того плана, что выбран без учёта капитала */
  readonly netOfIgnoringCapital: number;
  /** цена того, что капитал не посчитали, деньги за период; ≥ 0 всегда */
  readonly costOfIgnoring: number;
}

/**
 * Переворачивает ли учёт высвобожденного капитала решение «расширять или
 * арендовать» — и сколько стоит его не считать.
 *
 * Механизм, из-за которого переворот вообще возможен: капитальная выгода растёт
 * с Δ и ПОСЛЕ того, как маржинальный проход упёрся в границу диапазона теневой
 * цены. То есть существует область, где ЛП-оптика говорит «дальше мощность
 * бесполезна», а касса говорит «нет, она всё ещё окупается — через ускорение
 * оборота». Ни ToC, ни двойственность этого не видят: модель микса не знает
 * про время.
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

/* ──────── границы: при каких параметрах «неправая» оптика становится правой ──────── */

function bisectBoundary(pred: (x: number) => boolean, lo: number, hi: number, iters = 60): number | null {
  // граница существует, только если концы по РАЗНЫЕ стороны предиката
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
 * При какой стоимости заявки `v` учёт высвобожденного капитала начинает менять
 * решение.
 *
 * Ниже границы капитал есть, но его слишком мало, чтобы перебить разницу в EAC —
 * и тогда «забыли про оборотный капитал» ничего не стоит. Выше — переворачивает.
 * `null`, если на всём диапазоне [lo, hi] переворота нет (или он есть уже на
 * левом конце): молчаливо вернуть край значило бы выдать границу перебора за
 * ответ. Ровно это `null` и есть честный ответ «не переворачивает».
 *
 * Требует `ctx.flow`: без потока капитала нет вовсе, и вопрос не имеет смысла.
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
 * При какой арендной ставке совет ToC «расширяй капитально» становится ПРАВЫМ.
 *
 * Это обязательный контроль честности стыка. Если бы «купить» проигрывало при
 * любой цене аренды, задача была бы ловушкой, а не уроком: ранг задают ЦЕНЫ, а
 * не физика (тот же вывод, что в Ф41 про бесплатные рычаги). Функция ищет
 * границу бисекцией по `opexPerLotPerPeriod` арендного варианта.
 *
 * `null`, если аренда выигрывает (или проигрывает) на всём диапазоне — тогда
 * конфигурация не пригодна как учебная и это надо знать, а не прятать.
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
