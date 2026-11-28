/**
 * The "two service levels" mechanic: CSL and fill rate.
 *
 * The first version was rejected by an exploit audit: "two targets at once" create NO
 * tension, because both grow monotonically in safety stock — `SS =
 * max(SS_CSL, SS_FR)` satisfies both, and "take more" solves the task without
 * telling the concepts apart.
 *
 * Capping the budget from above is not enough either: if the budget is set slightly above
 * the minimally sufficient cost, the policy "take the maximum that fits the
 * budget" WILL PASS — all requirements are monotone and the budget holds by construction.
 *
 * So the goal here is the **minimum** stock that satisfies BOTH requirements.
 * Then the corridor is two-sided: too little — service is not met, too much — overspend. And
 * to prevent computing only one requirement, the generator makes either CSL or
 * fill rate binding — which one is not known in advance.
 */
import {
  sigmaDDLT, safetyStock, safetyStockForFillRate, stdNormalLoss,
  zForCycleServiceLevel, serviceLevels,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export interface InventoryScenario {
  /** mean demand per period */
  demandMean: number;
  sigmaDemand: number;
  leadMean: number;
  sigmaLead: number;
  /** lot size */
  orderQty: number;
  /** holding price of a unit per period */
  holdingCost: number;
  /** required share of cycles without a stockout */
  targetCsl: number;
  /** required share of demand shipped at once */
  targetFillRate: number;
}

export interface InventoryTruth {
  sigmaDDLT: number;
  /** minimum SS for the cycle requirement */
  ssForCsl: number;
  /** minimum SS for the volume requirement */
  ssForFill: number;
  /** the answer: the maximum of the two (both requirements must hold) */
  ssMin: number;
  /** which requirement turned out to be binding */
  binding: 'csl' | 'fill';
  /** how much stricter the binding requirement is than the other one */
  bindingMargin: number;
  cost: number;
}

/**
 * The truth is computed by TWO separate routes and the maximum is taken.
 * That maximum is exactly what the player must reproduce — which requires computing both.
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
    // how much stricter the binding requirement is: 0 — they coincide, 1 — the other one requires no stock at all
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
  /** overspend relative to the minimally sufficient stock */
  overshoot: number;
  overshootOk: boolean;
  truth: InventoryTruth;
  hint: string;
}

/**
 * Overspend tolerance. Not zero: hitting the minimum to the last unit is impossible and
 * unnecessary. But not "anything goes" either — otherwise the task is solved by answering "more".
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
  // rounding tolerance: the requirements are checked with a tiny downward slack,
  // otherwise an answer differing in the fifteenth digit would count as a failure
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
 * Instance generator.
 *
 * Key property: the binding requirement CHANGES with the seed. It is controlled by the
 * lot size — fill rate depends on Q (the shortage is spread over the volume), while CSL
 * does not depend on it at all. A small lot makes volume binding, a large one — cycles.
 * A player computing only one requirement must fail on roughly
 * half of the instances.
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
   * Q is chosen so that the binding requirement is sometimes one, sometimes the other — and
   * this is VERIFIED by computation, not eyeballed. The volume requirement weakens as Q grows,
   * so a small lot → fill is binding, a large lot → csl is binding.
   */
  const wantFillBinding = rng() < 0.5;
  // the Q at which the requirements are equal: from fillRate = 1 − σ·L(z)/Q with z from the CSL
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

/* ─────────────────── second task type: name BOTH numbers ─────────────────── */

export interface TwoNumbersScenario {
  policy: InventoryScenario & { safetyStock: number };
  /** true values (hidden) */
  truthCsl: number;
  truthFill: number;
}

/** Answer tolerance: ±1 percentage point. */
export const TWO_NUMBERS_TOLERANCE = 0.01;

/**
 * Minimum gap between CSL and fill rate in the task — THREE times the tolerance.
 *
 * Found in a live browser, not by tests: on an instance with a gap of
 * 1.3 p.p. the answer "99 and 99" passed — both numbers fell within the ±1 p.p. tolerance.
 * A task where one number passes for both does not check EXACTLY what it was
 * written for. The tests missed it because they filtered instances by a
 * gap >2 p.p. — i.e. they checked something other than what the generator produces.
 */
export const TWO_NUMBERS_MIN_GAP = 3 * TWO_NUMBERS_TOLERANCE;

/**
 * The "name both numbers" task — a direct check that the player tells the concepts apart.
 * One number can be guessed; two DIVERGING ones at the same time cannot.
 */
export function generateTwoNumbers(seed: number): TwoNumbersScenario {
  for (let k = 0; k < 500; k++) {
    const base = generateInventory(seed * 7919 + 13 + k * 104729);
    const truth = inventoryTruth(base);
    const ss = truth.ssMin * (0.8 + mulberry32(seed + k)() * 0.5);
    const levels = serviceLevels({ ...base, safetyStock: ss });
    // the numbers must DIVERGE: otherwise "name one twice" passes honestly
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


/* ─────────────── graded on a SET: one instance is not enough ─────────────── */

/**
 * How many instances are in the submission set and how many of them must be volume-bound.
 *
 * Why one instance is not enough: on ~60% of seeds CSL is binding, and the policy
 * "I compute only CSL" passes them HONESTLY — not as a cheat, but because that is
 * the right answer there. Telling "computed both" from "computed one and got lucky"
 * on a single instance is impossible in principle.
 *
 * So the set has a fixed composition: as long as it is guaranteed to contain instances
 * where VOLUME is binding, a one-sided policy must fail. The requirement is on the
 * SUBMISSION SET, not on the pool.
 */
export const SET_SIZE = 5;
export const SET_MIN_FILL_BINDING = 2;

/** A set of guaranteed composition: iterate over seeds until the required balance is collected. */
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
    // fill the missing types while there is room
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
 * A pass requires ALL instances of the set. A "4 out of 5" threshold would be a hole
 * exactly the size of the share of instances where a one-sided policy guesses right.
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