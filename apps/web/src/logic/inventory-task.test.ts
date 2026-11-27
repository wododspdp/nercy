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

/** Доля сидов, на которых политика проходит зачёт. */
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
    // ни одно требование не доминирует: игрок обязан считать ОБА
    expect(fill).toBeGreaterThan(SEEDS.length * 0.25);
    expect(csl).toBeGreaterThan(SEEDS.length * 0.25);
  });

  it('на заметной доле инстансов требования расходятся СИЛЬНО', () => {
    // если бы они почти совпадали, «посчитал одно» работало бы по случайности
    const wide = SEEDS.filter((s) => inventoryTruth(generateInventory(s)).bindingMargin > 0.2);
    expect(wide.length).toBeGreaterThan(SEEDS.length * 0.2);
  });

  it('истина воспроизводится независимым маршрутом: оба требования выполнены РОВНО в минимуме', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const sc = generateInventory(seed);
      const t = inventoryTruth(sc);
      const at = serviceLevels({ ...sc, safetyStock: t.ssMin });
      // в минимуме оба требования удовлетворены...
      expect(at.cycleServiceLevel).toBeGreaterThanOrEqual(sc.targetCsl - 1e-9);
      expect(at.fillRate).toBeGreaterThanOrEqual(sc.targetFillRate - 1e-9);
      // ...и хотя бы одно — впритык (иначе минимум не минимален)
      const tight =
        Math.abs(at.cycleServiceLevel - sc.targetCsl) < 1e-6 || Math.abs(at.fillRate - sc.targetFillRate) < 1e-6;
      expect(tight).toBe(true);
    }
  });
});

describe('Ф31 · АНТИ-ГЕЙМИНГ: политики-читеры замерены, а не объявлены', () => {
  /**
   * Взлом-аудит забраковал первую редакцию механики. Здесь каждая пробитая им
   * стратегия написана КОДОМ и прогнана на 200 сидах — «мы это предусмотрели»
   * без числа не считается.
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
    expect(rate).toBeGreaterThan(0.2); // и не ноль: иногда CSL и правда связывающее
  });

  it('«считаю только fill rate» — проваливается там, где связывают циклы', () => {
    const rate = passRate((sc) => {
      const sigma = inventoryTruth(sc).sigmaDDLT;
      return safetyStockForFillRate(sc.targetFillRate, sigma, sc.orderQty);
    });
    expect(rate).toBeLessThan(0.7);
  });

  it('🔴 «возьми побольше» — стратегия, которую аудит пробил в первой редакции', () => {
    // ×3 от необходимого: все требования выполнены, но это перерасход
    expect(passRate((sc) => inventoryTruth(sc).ssMin * 3)).toBe(0);
    // даже ×1.5 не проходит — коридор двусторонний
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
    // порог ПО ЗАМЕРУ: 54 инстанса из 200 (27%). Требование аудита «в пуле обязательны
    // инстансы с расхождением ≥5 п.п.» выполнено с запасом; круглое «30%» было моей
    // догадкой, и замер её поправил
    expect(gaps.filter((g) => g >= 0.05).length).toBeGreaterThan(SEEDS.length * 0.2);
  });

  it('🔴 «fill rate всегда выше CSL» — НЕ закон, а следствие крупной партии', () => {
    /**
     * Я едва не запинил это как свойство — замер опроверг. Из
     * `fill = 1 − σ·L(z)/Q` видно условие: fill ≥ CSL ⟺ `Q ≥ σ·L(z)/(1−Φ(z))`.
     * При маленькой партии дефицит размазывать не по чему, и «доля отгруженного
     * объёма» проваливается НИЖЕ «доли беспроблемных циклов».
     */
    const sigma = 700;
    const z = 1.0;
    const ss = z * sigma;
    const csl = cycleServiceLevel(z);
    const qBoundary = (sigma * stdNormalLoss(z)) / (1 - csl);
    // крупная партия: привычный случай учебника — fill выше
    expect(fillRate(ss, sigma, qBoundary * 3)).toBeGreaterThan(csl);
    // мелкая партия: тот же запас, тот же CSL — а fill rate НИЖЕ
    expect(fillRate(ss, sigma, qBoundary * 0.5)).toBeLessThan(csl);
    // ровно на границе они совпадают
    expect(fillRate(ss, sigma, qBoundary)).toBeCloseTo(csl, 9);
  });

  it('зачёт только за ОБА числа сразу', () => {
    const sc = generateTwoNumbers(9101);
    expect(gradeTwoNumbers(sc, sc.truthCsl, sc.truthFill).pass).toBe(true);
    // одно верное, второе нет → провал
    expect(gradeTwoNumbers(sc, sc.truthCsl, sc.truthFill - 0.05).pass).toBe(false);
    expect(gradeTwoNumbers(sc, sc.truthCsl - 0.05, sc.truthFill).pass).toBe(false);
  });

  it('подсказка называет ИМЕННО ту ошибку, которую сделал игрок', () => {
    const sc = generateTwoNumbers(9101);
    // назвал fill rate вместо CSL — классическая подмена понятий
    const swapped = gradeTwoNumbers(sc, sc.truthFill, sc.truthFill);
    if (sc.truthFill - sc.truthCsl > 0.02) {
      expect(swapped.pass).toBe(false);
      expect(swapped.hint).toMatch(/CSL/);
    }
  });

  it('🔴 «назови одно число дважды» не проходит НИ НА ОДНОМ инстансе', () => {
    /**
     * Прежний тест фильтровал инстансы по разрыву >2 п.п. — то есть проверял не
     * то, что выдаёт генератор. Пруф в живом браузере нашёл инстанс с разрывом
     * 1.3 п.п., где ответ «99 и 99» прошёл: оба числа попали в допуск ±1 п.п.
     * Теперь генератор гарантирует разрыв, и фильтровать нечего.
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
      // и разрыв заведомо больше, чем «оба ответа в допуске от одного числа»
      expect(sc.truthFill - sc.truthCsl).toBeGreaterThan(2 * TWO_NUMBERS_TOLERANCE);
    }
  });
});
