import { describe, it, expect } from 'vitest';
import {
  normPdf, stdNormalLoss, sigmaDDLT, safetyStock, zForCycleServiceLevel,
  expectedShortagePerCycle, fillRate, safetyStockForFillRate, eoqCostRatio, serviceLevels,
} from './inventory.js';
import { normCdf } from './spc.js';
import { eoq } from './newsvendor.js';

describe('Ф31: функция потерь L(z) — ТРИ независимых маршрута', () => {
  /**
   * Strict anti-circularity: none of the three routes repeats the
   * implementation. A test checking L(z) against L(z) only proves that the
   * function agrees with itself.
   */
  it('маршрут 1: закрытая форма L(0) = 1/√(2π)', () => {
    expect(stdNormalLoss(0)).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 12);
    expect(stdNormalLoss(0)).toBeCloseTo(0.3989422804, 9);
  });

  it('маршрут 2: тождество L(−z) = L(z) + z', () => {
    for (const z of [0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4]) {
      expect(stdNormalLoss(-z)).toBeCloseTo(stdNormalLoss(z) + z, 9);
    }
  });

  it('маршрут 3: производная dL/dz = −(1−Φ(z)) — численно', () => {
    const h = 1e-5;
    for (const z of [-1, 0, 0.5, 1, 2, 3]) {
      const numeric = (stdNormalLoss(z + h) - stdNormalLoss(z - h)) / (2 * h);
      expect(numeric).toBeCloseTo(-(1 - normCdf(z)), 6);
    }
  });

  it('опубликованная таблица пинится ЧИСЛАМИ, а не «примерно»', () => {
    const table: Array<[number, number]> = [
      [0, 0.398942], [0.5, 0.197797], [1, 0.083315],
      [1.5, 0.029307], [2, 0.008491], [2.5, 0.002004], [3, 0.000382],
    ];
    for (const [z, expected] of table) {
      expect(stdNormalLoss(z)).toBeCloseTo(expected, 5);
    }
  });

  it('L(z) монотонно убывает и положительна — иначе бисекция по fill rate не имеет смысла', () => {
    let prev = Infinity;
    for (let z = -3; z <= 5; z += 0.1) {
      const v = stdNormalLoss(z);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(prev);
      prev = v;
    }
  });

  it('φ(z) — плотность, а не что-то похожее', () => {
    expect(normPdf(0)).toBeCloseTo(0.3989422804, 10);
    expect(normPdf(1)).toBeCloseTo(0.2419707245, 10);
    expect(normPdf(-1)).toBeCloseTo(normPdf(1), 15); // symmetry
  });

  it('мусор на входе отбивается', () => {
    expect(() => stdNormalLoss(NaN)).toThrow();
    expect(() => stdNormalLoss(Infinity)).toThrow();
  });
});

describe('Ф31: CSL ≠ fill rate — центральный урок фазы', () => {
  /**
   * Anchor example: D̄=2500/week, σ_D=500, L=2, Q=10000, SS=1000.
   * One policy — two "service levels" that differ by 7.6 pp.
   */
  const policy = {
    demandMean: 2500, sigmaDemand: 500, leadMean: 2, sigmaLead: 0,
    orderQty: 10_000, safetyStock: 1000,
  };

  it('σ_DDLT = 707.107 при детерминированном сроке', () => {
    expect(sigmaDDLT(2, 500, 2500, 0)).toBeCloseTo(707.10678, 4);
    // direct check against the definition: √(L·σ_D²) at σ_L=0
    expect(sigmaDDLT(2, 500, 2500, 0)).toBeCloseTo(Math.sqrt(2 * 500 * 500), 9);
  });

  it('ОДНА политика → CSL 92.1% и fill rate 99.75%', () => {
    const s = serviceLevels(policy);
    expect(s.sigmaDDLT).toBeCloseTo(707.10678, 4);
    expect(s.z).toBeCloseTo(1.4142136, 6);
    expect(s.cycleServiceLevel).toBeCloseTo(0.9213504, 5); // 92.1%
    expect(s.expectedShortage).toBeCloseTo(25.128, 2);     // 25.13 units
    expect(s.fillRate).toBeCloseTo(0.9974872, 6);          // 99.75%
    // and here is the point of the lesson: the DIFFERENCE, not two similar numbers
    expect(s.fillRate - s.cycleServiceLevel).toBeGreaterThan(0.07);
  });

  it('точка перезаказа = спрос за срок + страховой запас', () => {
    expect(serviceLevels(policy).reorderPoint).toBe(6000);
  });

  it('МУТАЦИОННЫЙ страж: если fill rate начнут считать как CSL — тест обязан упасть', () => {
    const s = serviceLevels(policy);
    // substituting "fillRate = Φ(z)" is exactly the error this module exists to expose
    expect(s.fillRate).not.toBeCloseTo(s.cycleServiceLevel, 2);
    expect(s.fillRate).not.toBeCloseTo(normCdf(s.z), 2);
  });

  it('разрыв растёт с размером партии — редкий дефицит на длинном цикле', () => {
    const small = serviceLevels({ ...policy, orderQty: 2_000 });
    const large = serviceLevels({ ...policy, orderQty: 50_000 });
    // CSL does not depend on Q at all: it is about cycles, not volume
    expect(small.cycleServiceLevel).toBeCloseTo(large.cycleServiceLevel, 12);
    // while the fill rate does, and strongly
    expect(large.fillRate).toBeGreaterThan(small.fillRate);
    expect(small.fillRate).toBeCloseTo(0.987436, 5);
    expect(large.fillRate).toBeCloseTo(0.9994974, 6);
  });

  it('«сервис 95%» — неопределённая постановка: два ответа на один вопрос', () => {
    const sigma = sigmaDDLT(2, 500, 2500, 0);
    const ssForCsl = safetyStock(zForCycleServiceLevel(0.95), sigma);
    const ssForFill = safetyStockForFillRate(0.95, sigma, 10_000);
    // for CSL 95% the stock needed is ABOVE 1163; for fill rate 95% it is actually negative
    expect(ssForCsl).toBeCloseTo(1163.09, 1);
    expect(ssForFill).toBeLessThan(0);
    expect(ssForCsl - ssForFill).toBeGreaterThan(1000);
  });
});

describe('Ф31: случайный лид-тайм — слагаемое, которое забывают', () => {
  /** Anchor example: D̄=100/day, σ_D=20, L̄=9, σ_L=3 → SS understated 5.1 times. */
  const D = 100, sD = 20, L = 9, sL = 3;

  it('игнорирование σ_L занижает страховой запас в 5.1 раза', () => {
    const withLead = sigmaDDLT(L, sD, D, sL);
    const ignoring = sigmaDDLT(L, sD, D, 0);
    expect(ignoring).toBeCloseTo(60, 9);           // √(9·400)
    expect(withLead).toBeCloseTo(305.941, 3);      // √(3600 + 90000)
    expect(withLead / ignoring).toBeCloseTo(5.099, 3);

    const z95 = zForCycleServiceLevel(0.95);
    expect(safetyStock(z95, withLead)).toBeCloseTo(503.2, 1);
    expect(safetyStock(z95, ignoring)).toBeCloseTo(98.7, 1);
  });

  it('почему так: σ_L входит УМНОЖЕННОЙ на средний спрос', () => {
    // the lead-time contribution (D̄²σ_L² = 90 000) is 25 times the demand contribution (L̄σ_D² = 3 600)
    expect((D * D * sL * sL) / (L * sD * sD)).toBeCloseTo(25, 9);
  });

  it('при σ_L=0 формула вырождается в классическую √L·σ_D', () => {
    expect(sigmaDDLT(4, 10, 999, 0)).toBeCloseTo(Math.sqrt(4) * 10, 12);
  });

  it('мусор на входе отбивается', () => {
    expect(() => sigmaDDLT(-1, 10, 100, 1)).toThrow();
    expect(() => sigmaDDLT(1, -10, 100, 1)).toThrow();
    expect(() => sigmaDDLT(1, 10, 100, -1)).toThrow();
  });
});

describe('Ф31: EOQ плоский — точность расчёта партии почти не важна', () => {
  it('промах ВДВОЕ в любую сторону стоит ровно 25%', () => {
    expect(eoqCostRatio(2, 1)).toBeCloseTo(1.25, 12);
    expect(eoqCostRatio(0.5, 1)).toBeCloseTo(1.25, 12);
    // symmetry in the logarithm: Q and Q*²/Q cost the same
    expect(eoqCostRatio(3, 1)).toBeCloseTo(eoqCostRatio(1 / 3, 1), 12);
  });

  it('промах ±20% стоит 1.7–2.5% — числа пинятся точно', () => {
    expect(eoqCostRatio(1.2, 1)).toBeCloseTo(1.0166667, 6);
    expect(eoqCostRatio(0.8, 1)).toBeCloseTo(1.025, 6);
  });

  it('минимум — ровно в Q* и он равен 1', () => {
    expect(eoqCostRatio(1, 1)).toBe(1);
    for (const q of [0.7, 0.9, 1.1, 1.4]) expect(eoqCostRatio(q, 1)).toBeGreaterThan(1);
  });

  it('сверка с настоящим EOQ: формула отношения согласуется с прямым расчётом затрат', () => {
    // independent route: compute TC(Q) = D·K/Q + h·Q/2 directly
    const D = 12_000, K = 250, h = 3;
    const qStar = eoq(D, K, h);
    const tc = (q: number): number => (D * K) / q + (h * q) / 2;
    for (const factor of [0.5, 0.8, 1.2, 2, 3]) {
      const q = qStar * factor;
      expect(tc(q) / tc(qStar)).toBeCloseTo(eoqCostRatio(q, qStar), 9);
    }
  });

  it('контраст с сервисом: последние девятки почти удваивают запас', () => {
    const z95 = zForCycleServiceLevel(0.95);
    const z999 = zForCycleServiceLevel(0.999);
    expect(z95).toBeCloseTo(1.6449, 3);
    expect(z999).toBeCloseTo(3.0902, 3);
    expect(z999 / z95).toBeCloseTo(1.8786, 3);
    // i.e. the lot size can be off by a factor of two at a cost of 25%, while raising service
    // from 95 to 99.9 costs +88% of safety stock
    expect(z999 / z95).toBeGreaterThan(eoqCostRatio(2, 1));
  });
});

describe('Ф31: обратная к fill rate', () => {
  const sigma = 707.10678;

  it('бисекция проверяется НЕЗАВИСИМОЙ формулой, а не той же fillRate', () => {
    /**
     * An earlier test checked `fillRate(safetyStockForFillRate(t))` against `t` — but
     * the bisection inside optimizes THE SAME `fillRate`, so the identity holds for
     * any implementation of it. The mutation `1 − 2·ESC/Q` left the whole block
     * green although the answers moved by hundreds of units (target=0.99: 499
     * versus 767).
     *
     * Here the expected shortage is computed by definition — the numeric integral
     * `∫(x−ss)·φ(x)dx` over the tail — and the fill rate is assembled by hand.
     */
    const escNumeric = (ss: number, sd: number): number => {
      const lo = ss;
      const hi = ss + 12 * sd;
      const n = 200_000;
      const h = (hi - lo) / n;
      let sum = 0;
      for (let i = 0; i <= n; i++) {
        const x = lo + i * h;
        const w = i === 0 || i === n ? 0.5 : 1;
        sum += w * (x - ss) * Math.exp(-(x * x) / (2 * sd * sd)) / (sd * Math.sqrt(2 * Math.PI));
      }
      return sum * h;
    };
    for (const target of [0.9, 0.95, 0.99]) {
      const q = 10_000;
      const ss = safetyStockForFillRate(target, sigma, q);
      const independent = 1 - escNumeric(ss, sigma) / q;
      expect(independent).toBeCloseTo(target, 4);
    }
  });

  it('чем крупнее партия, тем МЕНЬШЕ запас нужен под тот же fill rate', () => {
    const small = safetyStockForFillRate(0.99, sigma, 2_000);
    const large = safetyStockForFillRate(0.99, sigma, 50_000);
    expect(large).toBeLessThan(small);
  });

  it('отрицательный ответ не обрезается нулём — иначе минимальный запас будет завышен', () => {
    // with a huge lot the shortage is spread thin, and the target is reachable with no stock at all
    expect(safetyStockForFillRate(0.95, sigma, 100_000)).toBeLessThan(0);
  });

  it('🔴 бисекция не упирается в границу поиска и не выдаёт её за ответ', () => {
    /**
     * The bounds used to be a hard ±10σ, and with a large lot the function silently
     * returned −7071 (exactly −10σ) where the real answer is ≈ −10000.
     * Check that the answer actually reaches the target rather than sitting on the bound.
     */
    for (const [target, q] of [[0.95, 200_000], [0.97, 300_000], [0.99, 1_000_000]] as const) {
      const ss = safetyStockForFillRate(target, sigma, q);
      expect(ss).toBeLessThan(-10 * sigma * 0.999); // went BEYOND the former bound
      expect(fillRate(ss, sigma, q)).toBeCloseTo(target, 6);
    }
  });

  it('вырожденные входы', () => {
    expect(safetyStockForFillRate(0.95, 0, 100)).toBe(0);
    expect(() => safetyStockForFillRate(1, sigma, 100)).toThrow();
    expect(() => safetyStockForFillRate(0.95, sigma, 0)).toThrow();
    expect(() => fillRate(0, sigma, 0)).toThrow();
  });

  it('ESC при нулевом σ — это просто нехватка, а не NaN', () => {
    expect(expectedShortagePerCycle(-50, 0)).toBe(50);
    expect(expectedShortagePerCycle(50, 0)).toBe(0);
  });
});

/**
 * FAR TAIL OF THE LOSS FUNCTION.
 *
 * The z ≥ 6 branch used to hold the series for the TAIL `1−Φ(z)`, not for the
 * loss function: L(6) returned 9.8686e−10 versus the correct 1.5636e−10 — an
 * overestimate by ≈z times and a jump UP at the junction, although L must
 * decrease. Earlier tests missed it because they stopped right before the
 * branch: monotonicity went up to z=5, the table — up to z=3, the identity —
 * up to z=4.
 *
 * The reference comes from an INDEPENDENT source — `math.erfc` of the standard
 * C library (Python), not from our code or a neighbouring series: otherwise
 * the check would confirm itself.
 */
describe('функция потерь на дальнем хвосте', () => {
  it('значения совпадают с erfc-эталоном (относительная точность 0.1 %)', () => {
    const exact: Array<[number, number]> = [
      [6, 1.563570e-10], [7, 1.760326e-13], [8, 7.550262e-17],
      [10, 7.474560e-25], [12, 1.460520e-34], [15, 2.426025e-52], [20, 1.370012e-90],
    ];
    for (const [z, e] of exact) {
      const v = stdNormalLoss(z);
      expect(Math.abs(v / e - 1), `z=${z}: получено ${v.toExponential(4)}, эталон ${e.toExponential(4)}`).toBeLessThan(1e-3);
    }
  });

  it('🔴 L(z) НЕ равна хвосту 1−Φ(z) — ровно этой подменой и был баг', () => {
    // z ≤ 8: beyond that `1 − normCdf(z)` itself vanishes in double (see the test below)
    for (const z of [6, 7, 8]) {
      const tail = 1 - normCdf(z);
      expect(tail, `хвост при z=${z} ещё представим`).toBeGreaterThan(0);
      // L(z) is about z times smaller than the tail; a match would mean the tail was returned
      expect(stdNormalLoss(z) / tail, `z=${z}`).toBeLessThan(0.5);
    }
  });

  it('почему ветка вообще нужна: `1 − normCdf(z)` обнуляется на хвосте', () => {
    // at z ≳ 8.3 the difference 1 − Φ(z) is not representable in double: Φ(z) rounds to 1.
    // That is where negative L in the direct formula comes from — not from a bad normCdf.
    expect(1 - normCdf(9)).toBe(0);
    expect(normCdf(9)).toBe(1);
    // L itself must still stay positive and meaningful
    expect(stdNormalLoss(9)).toBeGreaterThan(0);
    expect(stdNormalLoss(9)).toBeLessThan(stdNormalLoss(8));
  });

  it('монотонность СКВОЗЬ стык z=6: скачка нет', () => {
    let prev = Infinity;
    for (let z = 4; z <= 14; z += 0.05) {
      const v = stdNormalLoss(z);
      expect(v, `z=${z.toFixed(2)}`).toBeGreaterThan(0);
      expect(v, `z=${z.toFixed(2)} не убывает`).toBeLessThan(prev);
      prev = v;
    }
  });

  it('на самом стыке две ветви сходятся (разрыв < 0.1 %)', () => {
    const left = stdNormalLoss(6 - 1e-9);
    const right = stdNormalLoss(6);
    expect(Math.abs(right / left - 1)).toBeLessThan(1e-3);
  });

  it('fill rate от страхового запаса не разворачивается на хвосте', () => {
    // the bisection in safetyStockForFillRate relies on monotonicity exactly here
    const sigma = 100;
    const q = 1000;
    let prev = -Infinity;
    for (let ss = 300; ss <= 1400; ss += 10) {
      const fr = fillRate(ss, sigma, q);
      expect(fr, `ss=${ss}`).toBeGreaterThanOrEqual(prev);
      prev = fr;
    }
    expect(prev).toBeLessThanOrEqual(1);
  });
});
