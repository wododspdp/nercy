/**
 * Ф36 — «куда утекают деньги»: TDABC-раскладка и примирение двух учётных школ.
 *
 * ═══ Идея, ради которой это существует ═══
 *
 * Классический ABC спрашивает людей «какой процент времени вы тратите на X»,
 * и люди отвечают процентами, которые в сумме дают 100. Никто не отвечает
 * «30% времени я простаиваю». Поэтому ставка драйвера считается так, будто
 * ресурс загружен полностью, и **стоимость простоя размазывается по
 * обслуженным заявкам** — они платят за чужое безделье, и это не видно нигде.
 *
 * Time-Driven ABC считает ставку от ПРАКТИЧЕСКОЙ мощности, а не от фактического
 * потребления, и разница выходит **отдельной строкой «неиспользованная
 * мощность»**. Тождество, которое это доказывает и которое здесь проверяется
 * тестом: `Σ(традиционная ставка × объём) − Σ(TDABC-ставка × объём) = стоимость
 * простоя`. То есть размазанное и выделенное — буквально одни и те же деньги.
 *
 * ═══ Якорь (первоисточник прочитан дословно) ═══
 *
 * Kaplan R. S., Anderson S. R., «Time-Driven Activity-Based Costing»,
 * HBS Working Paper 04-045, pp. 6–9:
 * $560,000/квартал ÷ 700,000 мин практической мощности = **$0.80/мин**;
 * unit times **40 / 220 / 250** мин → ставки **$32 / $176 / $200**;
 * объёмы **9,800 / 280 / 500** → 578,600 мин = $462,880 (**83%** мощности);
 * неиспользованная мощность **121,400 мин = $97,120**.
 * Практическая мощность: 28 сотрудников × 31,680 мин/квартал, «practical
 * capacity at about 80% of theoretical» → ≈25,000 мин на человека → 700,000.
 *
 * ⚠ В §4.7 аддендума стояли 8/44/50 мин при объёмах 49,000/1,400/2,500 —
 * это **опровергнуто** сверкой с первоисточником (см. `docs/plans/phase36-38-finance.md`).
 * Произведения совпадают до минуты, поэтому «реконструкция сошлась» — и именно
 * поэтому сошедшаяся реконструкция ничего не подтверждает.
 *
 * Чистые функции, без React и побочных эффектов.
 */

/* ─────────────────────── мощность и её ставка ─────────────────────── */

/**
 * Практическая мощность как доля теоретической.
 *
 * Kaplan & Anderson (WP 04-045, p. 6): «Often practical capacity is estimated
 * as a percentage, say 80% or 85%, of theoretical capacity» — перерывы, приход
 * и уход, чтение по работе; для машин — обслуживание и ремонт.
 * Дефолт 0.8 взят из их же численного примера (28 × 31,680 → ≈700,000).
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
 * Ставка мощности: `стоимость поставленной мощности ÷ практическая мощность`.
 *
 * Знаменатель — практическая мощность, а НЕ фактически потреблённое время.
 * Подстановка фактического потребления — ровно та ошибка, из-за которой
 * простой исчезает из отчёта: ставка растёт ровно настолько, чтобы «съесть»
 * неиспользованное, и итог всегда сходится к 100%.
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

/* ─────────────────────────── TDABC-отчёт ─────────────────────────── */

export interface TdabcActivity {
  readonly name: string;
  /** Время на одно выполнение (мин). */
  readonly unitTime: number;
  /** Сколько раз выполнено за период. */
  readonly quantity: number;
}

export interface TdabcLine {
  readonly name: string;
  readonly unitTime: number;
  readonly quantity: number;
  /** Ставка драйвера = unitTime × ставка мощности. */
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
  /** Отдельная строка — весь смысл метода. Может быть отрицательной: см. ниже. */
  readonly unusedMinutes: number;
  readonly unusedCost: number;
  readonly utilization: number;
}

/**
 * Раскладка периода: сколько мощности поглощено работой и сколько сожжено
 * простоем.
 *
 * Отрицательная «неиспользованная мощность» — законный результат, а не ошибка:
 * он означает, что фактическое потребление превысило практическую мощность,
 * то есть работали сверхурочно / с перегрузом. Обнулять её нельзя — тогда
 * перегруз станет невидимым ровно так же, как простой в классическом ABC.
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
  /** Доля времени по опросу сотрудников (0..1). Сумма долей = 1 по построению метода. */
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
 * Классический ABC «по опросу»: весь расход распределяется по долям времени.
 *
 * Сумма назначенных затрат ВСЕГДА равна поставленной стоимости — потому что
 * доли в сумме дают 1. Отсюда и берётся размазывание: простоя в этой модели
 * не существует физически, для него нет строки.
 *
 * Якорь того же первоисточника (WP 04-045, p. 4): доли 70% / 10% / 20% от
 * $560,000 при объёмах 9,800 / 280 / 500 → **$40 / $200 / $224** за операцию —
 * против TDABC-ставок $32 / $176 / $200.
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
 * Сколько стоимости простоя размазано классическим ABC по каждой операции.
 *
 * `Σ размазанного = стоимость неиспользованной мощности` — тождество, а не
 * приближение (обе суммы считаются от одного и того же `costSupplied`).
 * Это и есть машинно проверяемая формулировка «ABC скрывает простой».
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

/* ───────────────────── стоимость rework-петли ───────────────────── */

export interface ReworkCost {
  /** Стоимость ОДНОГО прохода через узел. */
  readonly perVisit: number;
  /** Ожидаемое число проходов на одну заявку = 1/(1−p) (визит-коэффициент). */
  readonly expectedVisits: number;
  /** Ожидаемая полная стоимость узла на заявку. */
  readonly expectedTotal: number;
  /** Переплата относительно идеального мира без переделок = perVisit·p/(1−p). */
  readonly reworkPremium: number;
}

/**
 * Во сколько обходится петля переделки на одном узле.
 *
 * `p` — вероятность, что после обработки заявка вернётся сюда же. Ожидаемое
 * число проходов — сумма геометрического ряда `Σ p^k = 1/(1−p)`; независимый
 * маршрут проверки (частичная сумма ряда) живёт в тесте.
 *
 * Педагогический смысл числа: при p=0.2 переделка добавляет 25% к стоимости
 * узла, при p=0.5 — 100%, при p=0.9 — 900%. Рост НЕ линейный, и цена «немного
 * подкрутим качество на входе» тем выше, чем ближе p к единице.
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

/* ─────────────────── раскладка по станции движка ─────────────────── */

export interface StationCostBreakdown {
  /** Ставка мощности станции за единицу времени работы одного сервера. */
  readonly rate: number;
  readonly practicalMinutes: number;
  readonly busyMinutes: number;
  readonly absorbedCost: number;
  /** Деньги, сожжённые простоем этой станции. */
  readonly idleCost: number;
  readonly totalCost: number;
  readonly utilization: number;
}

/**
 * Сколько денег сжигает конкретная станция за период.
 *
 * Анти-гейминг фазы: «возьму максимум серверов, ρ упадёт, ожидание исчезнет» —
 * стратегия, которую тренажёр обязан наказывать. Здесь она наказывается
 * арифметически: `idleCost` растёт линейно по числу серверов, потому что
 * практическая мощность растёт, а `busyMinutes` — нет.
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

/* ══════════ примирение Throughput Accounting и ABC ══════════ */

export interface ConstrainedProduct {
  readonly name: string;
  readonly price: number;
  /** Абсолютно переменные затраты (материалы). В TA — единственные «настоящие» затраты. */
  readonly materialCost: number;
  /** Время ограничения на единицу продукта. */
  readonly constraintTimePerUnit: number;
}

/** Throughput на единицу ограничения = (цена − материалы) / время ограничения. */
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
 * Фактическая прибыль за окно при чистом миксе из одного продукта.
 *
 * НЕЗАВИСИМЫЙ судья обеих школ: считается прямо по определению
 * «выручка − материалы − операционные расходы», без единого распределения.
 * Именно эта функция решает, кто прав, — а не та школа, чей ответ красивее.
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
  /** Полная себестоимость единицы = материалы + ставка OE × время. */
  readonly fullCost: number;
  /** Прибыль на единицу продукта — критерий, по которому ABC обычно и ранжируют. */
  readonly marginPerUnit: number;
  /** Та же прибыль, отнесённая к единице ограничения. */
  readonly marginPerConstraintUnit: number;
}

/**
 * Полное поглощение операционных расходов через драйвер «время ограничения».
 *
 * Ставка = OE / мощность ограничения. Это ровно тот расчёт, который в учебниках
 * ABC называют разнесением по драйверу, и он корректен как УЧЁТ. Ломается он
 * на РЕШЕНИИ — когда по `marginPerUnit` начинают ранжировать продукты.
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
  /** Выбор Throughput Accounting: максимум throughput на единицу ограничения. */
  readonly taChoice: string;
  /** Выбор ABC в его ходовой (и ошибочной) форме: максимум прибыли НА ЕДИНИЦУ ПРОДУКТА. */
  readonly abcPerUnitChoice: string;
  /** Выбор ABC, исправленного делением на ограничение. Всегда совпадает с TA — это теорема. */
  readonly abcPerConstraintChoice: string;
  /** true, если TA и ABC-по-единице указывают на разные продукты. */
  readonly disagree: boolean;
  /** Фактическая прибыль за окно для чистого микса по каждому продукту. */
  readonly profits: readonly { readonly name: string; readonly profit: number }[];
  /** Кто прав при ФИКСИРОВАННОЙ мощности — по прямому подсчёту прибыли, а не по школе. */
  readonly correctAtFixedCapacity: string;
  /** Цена ошибки: разница прибыли между верным и ошибочным выбором. */
  readonly costOfWrongChoice: number;
}

/**
 * Считает расхождение двух учётных школ, а не декларирует его.
 *
 * ⚠ Точная формулировка расхождения, которую важно не смазать. Полное
 * поглощение само по себе ранг НЕ портит: `marginPerUnit / время =
 * throughput/время − ставка OE`, а ставка одинакова для всех продуктов, значит
 * деление на ограничение восстанавливает ровно тот же порядок, что у TA
 * (проверяется свойством в тесте, а не на одном примере). Ломает решение
 * ранжирование по прибыли НА ЕДИНИЦУ ПРОДУКТА — то есть игнорирование
 * ограничения, а не сам факт разнесения.
 *
 * Примирение по горизонту: при фиксированной мощности OE не зависит от выбора
 * и потому нерелевантно решению — права TA. Когда мощность становится
 * покупаемой, её цена превращается в избегаемый денежный расход, и появляется
 * решение «делать ли вообще» (см. `acceptWhenCapacityIsBought`).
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
  /** Короткий горизонт: мощность куплена и простаивает — брать всё, что даёт положительный throughput. */
  readonly shortHorizon: 'accept' | 'reject';
  /** Длинный горизонт: мощность придётся купить — брать, только если покрывает её цену. */
  readonly longHorizon: 'accept' | 'reject';
  /** true, если горизонты дают ПРОТИВОПОЛОЖНЫЕ ответы. Здесь и живёт всё примирение школ. */
  readonly diverge: boolean;
}

/**
 * Второе, более честное место расхождения TA и ABC: не ранг, а решение
 * «брать ли заказ».
 *
 * При свободной мощности заказ с throughput $30/час выгоден: OE уже уплачен,
 * любой положительный throughput увеличивает прибыль. Если ту же мощность
 * придётся ПОКУПАТЬ по $40/час, тот же заказ убыточен. Один и тот же вход,
 * противоположные ответы, и разводит их не школа, а горизонт.
 *
 * `spareCapacity` — свободное время ограничения; при нуле короткий горизонт
 * тоже отказывает (брать нечем, придётся вытеснить другую работу).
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
