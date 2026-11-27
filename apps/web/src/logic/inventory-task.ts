/**
 * Ф31 — механика «два уровня сервиса»: CSL и fill rate.
 *
 * Взлом-аудит v5 забраковал первую редакцию: «две цели сразу» напряжения НЕ
 * создают, потому что обе монотонно растут по страховому запасу — `SS =
 * max(SS_CSL, SS_FR)` удовлетворяет обе, и «возьми побольше» решает задачу без
 * различения понятий.
 *
 * Зажать бюджет сверху тоже недостаточно: если бюджет поставить чуть выше
 * минимально достаточной стоимости, политика «бери максимум, влезающий в
 * бюджет» ПРОЙДЁТ — все требования монотонны, а бюджет соблюдён по построению.
 *
 * Поэтому цель здесь — **минимальный** запас, удовлетворяющий ОБОИМ требованиям.
 * Тогда коридор двусторонний: мало — сервис не выполнен, много — перерасход. А
 * чтобы нельзя было считать только одно требование, генератор делает биндингом
 * то CSL, то fill rate — какое именно, заранее неизвестно.
 */
import {
  sigmaDDLT, safetyStock, safetyStockForFillRate, stdNormalLoss,
  zForCycleServiceLevel, serviceLevels,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export interface InventoryScenario {
  /** средний спрос за период */
  demandMean: number;
  sigmaDemand: number;
  leadMean: number;
  sigmaLead: number;
  /** размер партии */
  orderQty: number;
  /** цена хранения единицы за период */
  holdingCost: number;
  /** требуемая доля циклов без дефицита */
  targetCsl: number;
  /** требуемая доля спроса, отгруженная сразу */
  targetFillRate: number;
}

export interface InventoryTruth {
  sigmaDDLT: number;
  /** минимальный SS под требование по циклам */
  ssForCsl: number;
  /** минимальный SS под требование по объёму */
  ssForFill: number;
  /** ответ: максимум из двух (оба требования обязаны выполняться) */
  ssMin: number;
  /** какое из требований оказалось связывающим */
  binding: 'csl' | 'fill';
  /** во сколько раз связывающее требование строже второго */
  bindingMargin: number;
  cost: number;
}

/**
 * Истина считается ДВУМЯ раздельными маршрутами и берётся максимум.
 * Именно этот максимум игрок и обязан воспроизвести — а для этого посчитать оба.
 */
export function inventoryTruth(sc: InventoryScenario): InventoryTruth {
  const sigma = sigmaDDLT(sc.leadMean, sc.sigmaDemand, sc.demandMean, sc.sigmaLead);
  const ssForCsl = safetyStock(zForCycleServiceLevel(sc.targetCsl), sigma);
  const ssForFill = safetyStockForFillRate(sc.targetFillRate, sigma, sc.orderQty);
  const ssMin = Math.max(ssForCsl, ssForFill);
  const binding = ssForCsl >= ssForFill ? 'csl' : 'fill';
  const other = binding === 'csl' ? ssForFill : ssForCsl;
  return {
    sigmaDDLT: sigma,
    ssForCsl,
    ssForFill,
    ssMin,
    binding,
    // насколько связывающее требование строже: 0 — совпали, 1 — второе не требует запаса вовсе
    bindingMargin: ssMin > 0 ? (ssMin - other) / ssMin : 0,
    cost: sc.holdingCost * ssMin,
  };
}

export interface InventoryVerdict {
  pass: boolean;
  csl: number;
  fill: number;
  cslOk: boolean;
  fillOk: boolean;
  /** перерасход относительно минимально достаточного запаса */
  overshoot: number;
  overshootOk: boolean;
  truth: InventoryTruth;
  hint: string;
}

/**
 * Допуск перерасхода. Не ноль: попасть в минимум до последней единицы нельзя, да
 * и не нужно. Но и не «сколько угодно» — иначе задача решается ответом «побольше».
 */
export const OVERSHOOT_TOLERANCE = 0.05;

export function gradeInventory(sc: InventoryScenario, ss: number): InventoryVerdict {
  const truth = inventoryTruth(sc);
  const levels = serviceLevels({
    demandMean: sc.demandMean,
    sigmaDemand: sc.sigmaDemand,
    leadMean: sc.leadMean,
    sigmaLead: sc.sigmaLead,
    orderQty: sc.orderQty,
    safetyStock: ss,
  });
  // допуск на округление: требования проверяются с крошечным запасом вниз,
  // иначе ответ, отличающийся в пятнадцатом знаке, считался бы провалом
  const EPS = 1e-9;
  const cslOk = levels.cycleServiceLevel >= sc.targetCsl - EPS;
  const fillOk = levels.fillRate >= sc.targetFillRate - EPS;
  const overshoot = truth.ssMin > 0 ? (ss - truth.ssMin) / truth.ssMin : 0;
  const overshootOk = overshoot <= OVERSHOOT_TOLERANCE + EPS;
  const pass = cslOk && fillOk && overshootOk;

  let hint: string;
  if (!cslOk && !fillOk) {
    hint = 'Запаса не хватает ни по циклам, ни по объёму — оба требования нарушены.';
  } else if (!cslOk) {
    hint =
      'Доля спроса отгружена, а доля ЦИКЛОВ без дефицита — нет. Это разные вещи: ' +
      'fill rate измеряет объём, CSL — события. Связывающим здесь оказалось требование по циклам.';
  } else if (!fillOk) {
    hint =
      'Циклы без дефицита набраны, а доля отгруженного спроса — нет. ' +
      'Связывающим здесь оказалось требование по объёму: смотреть надо было на ожидаемую нехватку, а не только на Φ(z).';
  } else if (!overshootOk) {
    hint =
      `Оба требования выполнены, но запас на ${(overshoot * 100).toFixed(0)}% больше необходимого. ` +
      'Задача — минимальный достаточный запас: «взять побольше» стоит денег каждый день.';
  } else {
    hint = `Верно: связывающим было требование по ${truth.binding === 'csl' ? 'циклам (CSL)' : 'объёму (fill rate)'}.`;
  }
  return {
    pass,
    csl: levels.cycleServiceLevel,
    fill: levels.fillRate,
    cslOk,
    fillOk,
    overshoot,
    overshootOk,
    truth,
    hint,
  };
}

/**
 * Генератор инстансов.
 *
 * Ключевое свойство: связывающее требование МЕНЯЕТСЯ от сида. Управляет этим
 * размер партии — fill rate зависит от Q (дефицит размазывается по объёму), а CSL
 * не зависит вовсе. Маленькая партия делает биндингом объём, большая — циклы.
 * Игрок, считающий только одно требование, обязан проваливаться примерно на
 * половине инстансов.
 */
export function generateInventory(seed: number): InventoryScenario {
  const rng = mulberry32(seed);
  const demandMean = 60 + Math.floor(rng() * 200);
  const sigmaDemand = demandMean * (0.15 + rng() * 0.25);
  const leadMean = 2 + Math.floor(rng() * 8);
  const sigmaLead = rng() < 0.5 ? 0 : leadMean * (0.1 + rng() * 0.3);
  const sigma = sigmaDDLT(leadMean, sigmaDemand, demandMean, sigmaLead);

  const targetCsl = [0.9, 0.95, 0.975][Math.floor(rng() * 3)]!;
  const targetFillRate = [0.97, 0.98, 0.99, 0.995][Math.floor(rng() * 4)]!;

  /**
   * Q выбирается так, чтобы биндинг был то одним, то другим — и это ПРОВЕРЯЕТСЯ
   * расчётом, а не подбирается на глаз. Требование по объёму слабеет с ростом Q,
   * поэтому маленькая партия → биндинг fill, большая → биндинг csl.
   */
  const wantFillBinding = rng() < 0.5;
  // Q, при котором требования сравниваются: из fillRate = 1 − σ·L(z)/Q при z от CSL
  const zCsl = zForCycleServiceLevel(targetCsl);
  const qEqual = (sigma * stdNormalLoss(zCsl)) / Math.max(1e-9, 1 - targetFillRate);
  const orderQty = Math.max(
    Math.ceil(demandMean * 0.5),
    Math.round(wantFillBinding ? qEqual * (0.35 + rng() * 0.4) : qEqual * (1.6 + rng() * 1.5)),
  );

  return {
    demandMean,
    sigmaDemand,
    leadMean,
    sigmaLead,
    orderQty,
    holdingCost: 0.5 + rng() * 4,
    targetCsl,
    targetFillRate,
  };
}

/* ─────────────────── второй тип задачи: назвать ОБА числа ─────────────────── */

export interface TwoNumbersScenario {
  policy: InventoryScenario & { safetyStock: number };
  /** истинные значения (скрыты) */
  truthCsl: number;
  truthFill: number;
}

/** Допуск на ответ: ±1 процентный пункт. */
export const TWO_NUMBERS_TOLERANCE = 0.01;

/**
 * Минимальный разрыв между CSL и fill rate в задаче — ВТРОЕ больше допуска.
 *
 * 🔴 Найдено пруфом в живом браузере, а не тестами: на инстансе с разрывом
 * 1.3 п.п. ответ «99 и 99» прошёл — оба числа попали в допуск ±1 п.п.
 * Задача, где одно число сходит за оба, не проверяет РОВНО то, ради чего
 * написана. Мои тесты этого не ловили, потому что фильтровали инстансы по
 * разрыву >2 п.п. — то есть проверяли не то, что выдаёт генератор.
 */
export const TWO_NUMBERS_MIN_GAP = 3 * TWO_NUMBERS_TOLERANCE;

/**
 * Задача «назови оба числа» — прямая проверка того, что игрок различает понятия.
 * Одно число можно угадать; два РАСХОДЯЩИХСЯ одновременно — нет.
 */
export function generateTwoNumbers(seed: number): TwoNumbersScenario {
  for (let k = 0; k < 500; k++) {
    const base = generateInventory(seed * 7919 + 13 + k * 104729);
    const truth = inventoryTruth(base);
    const ss = truth.ssMin * (0.8 + mulberry32(seed + k)() * 0.5);
    const levels = serviceLevels({ ...base, safetyStock: ss });
    // числа обязаны РАСХОДИТЬСЯ: иначе «назови одно дважды» проходит честно
    if (levels.fillRate - levels.cycleServiceLevel >= TWO_NUMBERS_MIN_GAP) {
      return {
        policy: { ...base, safetyStock: ss },
        truthCsl: levels.cycleServiceLevel,
        truthFill: levels.fillRate,
      };
    }
  }
  throw new Error('generateTwoNumbers: не удалось подобрать инстанс с расходящимися уровнями сервиса');
}

export interface TwoNumbersVerdict {
  pass: boolean;
  cslOk: boolean;
  fillOk: boolean;
  truthCsl: number;
  truthFill: number;
  gap: number;
  hint: string;
}

export function gradeTwoNumbers(sc: TwoNumbersScenario, answerCsl: number, answerFill: number): TwoNumbersVerdict {
  const cslOk = Math.abs(answerCsl - sc.truthCsl) <= TWO_NUMBERS_TOLERANCE;
  const fillOk = Math.abs(answerFill - sc.truthFill) <= TWO_NUMBERS_TOLERANCE;
  const gap = sc.truthFill - sc.truthCsl;
  return {
    pass: cslOk && fillOk,
    cslOk,
    fillOk,
    truthCsl: sc.truthCsl,
    truthFill: sc.truthFill,
    gap,
    hint: cslOk && fillOk
      ? `Верно. Разрыв между уровнями сервиса здесь ${(gap * 100).toFixed(1)} п.п. — одна политика, два ответа.`
      : !cslOk && !fillOk
        ? 'Мимо оба. CSL = Φ(z) — доля ЦИКЛОВ; fill rate = 1 − σ·L(z)/Q — доля ОБЪЁМА.'
        : cslOk
          ? 'CSL верен, fill rate — нет. Он зависит ещё и от размера партии: чем крупнее Q, тем выше fill rate при том же запасе.'
          : 'Fill rate верен, CSL — нет. CSL от размера партии не зависит вообще: он про долю циклов.',
  };
}


/* ─────────────── зачёт по НАБОРУ: одного инстанса недостаточно ─────────────── */

/**
 * Сколько инстансов в наборе сдачи и сколько из них обязаны связываться объёмом.
 *
 * 🔴 Ревью показало, почему одного инстанса мало: на ~60% сидов связывающим
 * оказывается CSL, и политика «считаю только CSL» проходит их ЧЕСТНО — не как
 * чит, а потому что там это и есть верный ответ. Отличить «посчитал оба» от
 * «посчитал одно и повезло» на одном инстансе невозможно в принципе.
 *
 * Поэтому набор фиксированного состава: пока в нём гарантированно есть инстансы,
 * где связывает ОБЪЁМ, односторонняя политика обязана провалиться. Это тот же
 * приём, которым взлом-аудит чинил М33.3 («≥2 мульти-ограниченных В НАБОРЕ
 * СДАЧИ, а не в пуле»).
 */
export const SET_SIZE = 5;
export const SET_MIN_FILL_BINDING = 2;

/** Набор гарантированного состава: перебираем сиды, пока не наберём нужный баланс. */
export function generateInventorySet(seed: number, size = SET_SIZE): InventoryScenario[] {
  const out: InventoryScenario[] = [];
  let fillCount = 0;
  let cslCount = 0;
  const needFill = Math.min(SET_MIN_FILL_BINDING, size);
  const needCsl = Math.min(SET_MIN_FILL_BINDING, size - needFill);
  for (let k = 0; out.length < size && k < 5000; k++) {
    const sc = generateInventory(seed * 131 + k * 7919 + 3);
    const binding = inventoryTruth(sc).binding;
    const slotsLeft = size - out.length;
    // добираем недостающие типы, пока хватает мест
    if (binding === 'fill') {
      if (fillCount >= needFill && slotsLeft <= Math.max(0, needCsl - cslCount)) continue;
      fillCount++;
    } else {
      if (cslCount >= needCsl && slotsLeft <= Math.max(0, needFill - fillCount)) continue;
      cslCount++;
    }
    out.push(sc);
  }
  return out;
}

export interface SetVerdict {
  pass: boolean;
  perInstance: InventoryVerdict[];
  solved: number;
  total: number;
  hint: string;
}

/**
 * Зачёт — только за ВСЕ инстансы набора. Порог «4 из 5» здесь был бы дырой ровно
 * в размер доли инстансов, где односторонняя политика угадывает.
 */
export function gradeInventorySet(set: readonly InventoryScenario[], answers: readonly number[]): SetVerdict {
  const perInstance = set.map((sc, i) => gradeInventory(sc, answers[i] ?? 0));
  const solved = perInstance.filter((v) => v.pass).length;
  const pass = solved === set.length;
  const missedFill = perInstance.filter((v, i) => !v.pass && inventoryTruth(set[i]!).binding === 'fill').length;
  return {
    pass,
    perInstance,
    solved,
    total: set.length,
    hint: pass
      ? 'Набор сдан целиком: связывающее требование менялось от задачи к задаче, и вы считали оба.'
      : missedFill > 0
        ? `Провалено ${set.length - solved} из ${set.length}, и ${missedFill} из них — там, где связывал ОБЪЁМ (fill rate). ` +
          'Это подпись политики «считаю только CSL»: на задачах, где связывают циклы, она даёт верный ответ случайно.'
        : `Провалено ${set.length - solved} из ${set.length}. Зачёт — только за весь набор целиком.`,
  };
}