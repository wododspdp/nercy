import { describe, it, expect } from 'vitest';
import {
  generateInventory, inventoryTruth, gradeInventory, generateTwoNumbers, gradeTwoNumbers,
  OVERSHOOT_TOLERANCE, TWO_NUMBERS_TOLERANCE, TWO_NUMBERS_MIN_GAP, type InventoryScenario,
} from './inventory-task.js';
import {
  safetyStock, safetyStockForFillRate, zForCycleServiceLevel, serviceLevels,
  cycleServiceLevel, fillRate, stdNormalLoss,
} from '@ops/analytic';

const SEEDS = Array.from({ length: 200 }, (_, i) => 9000 + i * 17);

/** Share of seeds on which the policy passes. */
function passRate(policy: (sc: InventoryScenario) => number): number {
  let pass = 0;
  for (const seed of SEEDS) {
    const sc = generateInventory(seed);
    if (gradeInventory(sc, policy(sc)).pass) pass++;
  }
  return pass / SEEDS.length;
}

describe('Ф31 · механика: генератор действительно меняет связывающее требование', () => {
  it('биндинг варьируется — иначе задача решается одной формулой', () => {
    const kinds = SEEDS.map((s) => inventoryTruth(generateInventory(s)).binding);
    const fill = kinds.filter((k) => k === 'fill').length;
    const csl = kinds.filter((k) => k === 'csl').length;
    // neither requirement dominates: the player must compute BOTH
    expect(fill).toBeGreaterThan(SEEDS.length * 0.25);
    expect(csl).toBeGreaterThan(SEEDS.length * 0.25);
  });

  it('на заметной доле инстансов требования расходятся СИЛЬНО', () => {
    // if they almost coincided, "computed one of them" would work by chance
    const wide = SEEDS.filter((s) => inventoryTruth(generateInventory(s)).bindingMargin > 0.2);
    expect(wide.length).toBeGreaterThan(SEEDS.length * 0.2);
  });

  it('истина воспроизводится независимым маршрутом: оба требования выполнены РОВНО в минимуме', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const sc = generateInventory(seed);
      const t = inventoryTruth(sc);
      const at = serviceLevels({ ...sc, safetyStock: t.ssMin });
      // at the minimum both requirements are satisfied...
      expect(at.cycleServiceLevel).toBeGreaterThanOrEqual(sc.targetCsl - 1e-9);
      expect(at.fillRate).toBeGreaterThanOrEqual(sc.targetFillRate - 1e-9);
      // ...and at least one is tight (otherwise the minimum is not minimal)
      const tight =
        Math.abs(at.cycleServiceLevel - sc.targetCsl) < 1e-6 || Math.abs(at.fillRate - sc.targetFillRate) < 1e-6;
      expect(tight).toBe(true);
    }
  });
});

describe('Ф31 · АНТИ-ГЕЙМИНГ: политики-читеры замерены, а не объявлены', () => {
  /**
   * An exploit audit rejected the first version of the mechanic. Every strategy that broke it
   * is written here as CODE and run on 200 seeds — "we thought of that"
   * does not count without a number.
   */
  it('честный игрок (считает ОБА требования) проходит всегда', () => {
    const honest = (sc: InventoryScenario): number => inventoryTruth(sc).ssMin;
    expect(passRate(honest)).toBe(1);
  });

  it('«считаю только CSL» — проваливается там, где связывает объём', () => {
    const rate = passRate((sc) => {
      const sigma = inventoryTruth(sc).sigmaDDLT;
      return safetyStock(zForCycleServiceLevel(sc.targetCsl), sigma);
    });
    expect(rate).toBeLessThan(0.7);
    expect(rate).toBeGreaterThan(0.2); // and not zero: sometimes CSL really is the binding one
  });

  it('«считаю только fill rate» — проваливается там, где связывают циклы', () => {
    const rate = passRate((sc) => {
      const sigma = inventoryTruth(sc).sigmaDDLT;
      return safetyStockForFillRate(sc.targetFillRate, sigma, sc.orderQty);
    });
    expect(rate).toBeLessThan(0.7);
  });

  it('🔴 «возьми побольше» — стратегия, которую аудит пробил в первой редакции', () => {
    // ×3 of what is needed: all requirements are met, but this is overspending
    expect(passRate((sc) => inventoryTruth(sc).ssMin * 3)).toBe(0);
    // even ×1.5 does not pass — the corridor is two-sided
    expect(passRate((sc) => inventoryTruth(sc).ssMin * 1.5)).toBe(0);
  });

  it('«максимум из двух, но с запасом на глазок» — проходит только внутри допуска', () => {
    const justInside = passRate((sc) => inventoryTruth(sc).ssMin * (1 + OVERSHOOT_TOLERANCE * 0.9));
    const justOutside = passRate((sc) => inventoryTruth(sc).ssMin * (1 + OVERSHOOT_TOLERANCE * 1.5));
    expect(justInside).toBe(1);
    expect(justOutside).toBe(0);
  });

  it('«скупой» тоже не проходит: чуть меньше минимума — сервис не выполнен', () => {
    expect(passRate((sc) => inventoryTruth(sc).ssMin * 0.9)).toBeLessThan(0.05);
  });

  it('вердикт НАЗЫВАЕТ, какое требование связывающее — иначе игрок не научится', () => {
    const sc = generateInventory(9017);
    const t = inventoryTruth(sc);
    const onlyCsl = gradeInventory(sc, safetyStock(zForCycleServiceLevel(sc.targetCsl), t.sigmaDDLT));
    if (t.binding === 'fill') {
      expect(onlyCsl.pass).toBe(false);
      expect(onlyCsl.hint).toMatch(/объ[её]му/);
    }
    const good = gradeInventory(sc, t.ssMin);
    expect(good.pass).toBe(true);
    expect(good.hint).toMatch(/связывающим/);
  });
});

describe('Ф31 · «назови ОБА числа» — прямая проверка различения понятий', () => {
  it('в пуле есть инстансы, где числа расходятся ≥5 п.п.', () => {
    const gaps = SEEDS.map((s) => {
      const t = generateTwoNumbers(s);
      return t.truthFill - t.truthCsl;
    });
    // threshold BY MEASUREMENT: 54 instances out of 200 (27%). The requirement "the pool must contain
    // instances with a gap ≥5 pp" is met with margin; a round "30%" was a
    // guess, and the measurement corrected it
    expect(gaps.filter((g) => g >= 0.05).length).toBeGreaterThan(SEEDS.length * 0.2);
  });

  it('🔴 «fill rate всегда выше CSL» — НЕ закон, а следствие крупной партии', () => {
    /**
     * This is NOT a general property — a measurement refuted it. From
     * `fill = 1 − σ·L(z)/Q` the condition follows: fill ≥ CSL ⟺ `Q ≥ σ·L(z)/(1−Φ(z))`.
     * With a small batch there is nothing to spread the shortage over, and "share of volume
     * shipped" drops BELOW "share of trouble-free cycles".
     */
    const sigma = 700;
    const z = 1.0;
    const ss = z * sigma;
    const csl = cycleServiceLevel(z);
    const qBoundary = (sigma * stdNormalLoss(z)) / (1 - csl);
    // large batch: the usual textbook case — fill is higher
    expect(fillRate(ss, sigma, qBoundary * 3)).toBeGreaterThan(csl);
    // small batch: same stock, same CSL — yet the fill rate is LOWER
    expect(fillRate(ss, sigma, qBoundary * 0.5)).toBeLessThan(csl);
    // exactly at the boundary they coincide
    expect(fillRate(ss, sigma, qBoundary)).toBeCloseTo(csl, 9);
  });

  it('зачёт только за ОБА числа сразу', () => {
    const sc = generateTwoNumbers(9101);
    expect(gradeTwoNumbers(sc, sc.truthCsl, sc.truthFill).pass).toBe(true);
    // one correct, the other not → fail
    expect(gradeTwoNumbers(sc, sc.truthCsl, sc.truthFill - 0.05).pass).toBe(false);
    expect(gradeTwoNumbers(sc, sc.truthCsl - 0.05, sc.truthFill).pass).toBe(false);
  });

  it('подсказка называет ИМЕННО ту ошибку, которую сделал игрок', () => {
    const sc = generateTwoNumbers(9101);
    // gave the fill rate instead of CSL — the classic mix-up of concepts
    const swapped = gradeTwoNumbers(sc, sc.truthFill, sc.truthFill);
    if (sc.truthFill - sc.truthCsl > 0.02) {
      expect(swapped.pass).toBe(false);
      expect(swapped.hint).toMatch(/CSL/);
    }
  });

  it('🔴 «назови одно число дважды» не проходит НИ НА ОДНОМ инстансе', () => {
    /**
     * An earlier test filtered instances by a gap >2 pp — i.e. it did not check
     * what the generator actually produces. A live-browser check found an instance with a
     * 1.3 pp gap where the answer "99 and 99" passed: both numbers fell within the ±1 pp tolerance.
     * Now the generator guarantees the gap, and there is nothing to filter.
     */
    let passed = 0;
    for (const seed of SEEDS) {
      const sc = generateTwoNumbers(seed);
      if (gradeTwoNumbers(sc, sc.truthFill, sc.truthFill).pass) passed++;
      if (gradeTwoNumbers(sc, sc.truthCsl, sc.truthCsl).pass) passed++;
    }
    expect(passed).toBe(0);
  });

  it('генератор ГАРАНТИРУЕТ расхождение больше суммарного допуска', () => {
    for (const seed of SEEDS) {
      const sc = generateTwoNumbers(seed);
      expect(sc.truthFill - sc.truthCsl).toBeGreaterThanOrEqual(TWO_NUMBERS_MIN_GAP);
      // and the gap is certainly larger than "both answers within tolerance of one number"
      expect(sc.truthFill - sc.truthCsl).toBeGreaterThan(2 * TWO_NUMBERS_TOLERANCE);
    }
  });
});
