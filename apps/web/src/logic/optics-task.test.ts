/**
 * Tests of the "Price of a single lens" mechanic.
 *
 * The point here is not "the function returned an object" but measuring the anti-cheat: the mechanic
 * is meaningless if a strategy that does not understand the subject passes it. The check
 * runs on HUNDREDS of seeds, not on one convenient seed: a single instance hides
 * luck (a "name only CSL" strategy once scored 71% and dropped to 0%
 * only on a set with a guaranteed composition).
 */
import { describe, it, expect } from 'vitest';
import {
  generateOpticsSet, gradeOpticsSet, describeSetComposition, costOfAnswerPct,
  ENOUGH_TOLERANCE_PCT, PASS_THRESHOLD, answerOfOptic,
  type OpticsAnswer, type OpticsSituation, type Optic,
} from './optics-task.js';
// the core is imported DIRECTLY: a lock on the physics must break when the core shifts,
// not check the mechanic through its own eyes
import { bufferThreeWays, capacityByQueueing, capacityByMoney, variabilityThreeWays } from '@ops/analytic';

const SEEDS = 200;

/** Running a strategy over many sets: the share passed and the mean score. */
function runStrategy(
  strategy: (s: OpticsSituation) => OpticsAnswer,
  seeds = SEEDS,
): { passRate: number; meanScore: number } {
  let passed = 0;
  let sum = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const set = generateOpticsSet(seed, 8);
    const v = gradeOpticsSet(set, set.map(strategy));
    if (v.passed) passed++;
    sum += v.score;
  }
  return { passRate: passed / seeds, meanScore: sum / seeds };
}

/**
 * The reference player: names the minimally sufficient discipline and gives ITS answer.
 * This is not the same as "give the optimum": if a
 * simple rule is enough, the reference answer is the simple rule's number.
 */
const perfect = (s: OpticsSituation): OpticsAnswer =>
  ({ optic: s.minimalOptic, value: answerOfOptic(s, s.minimalOptic) ?? NaN });

describe('генерация: состав набора гарантирован, а не случаен', () => {
  it('в наборе есть и «хватает простого», и «простое разоряет» — на всех сидах', () => {
    let notGuaranteed = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const c = describeSetComposition(generateOpticsSet(seed, 8));
      if (!c.guaranteed) notGuaranteed++;
    }
    // rare degenerate sets are allowed, but they must be rare indeed,
    // otherwise the composition guarantee is a fiction
    expect(notGuaranteed / SEEDS).toBeLessThan(0.05);
  });

  it('оба рода ситуаций присутствуют', () => {
    const c = describeSetComposition(generateOpticsSet(7, 8));
    expect(c.kinds.buffer).toBeGreaterThan(0);
    expect(c.kinds.variability).toBeGreaterThan(0);
  });

  it('детерминизм по seed: один seed — тот же набор', () => {
    const a = generateOpticsSet(42, 8);
    const b = generateOpticsSet(42, 8);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const c = generateOpticsSet(43, 8);
    expect(JSON.stringify(c)).not.toBe(JSON.stringify(a));
  });

  /**
   * A LOCK against a cheat caught by measurement: with a rigid composition plan
   * the sequence of correct disciplines was the same on all seeds
   * (queueing, spc, money, money, queueing, spc); it could be memorized and the set
   * passed without computing anything. The strategy "the number is right, the discipline by cycle"
   * passed 50% of the sets then.
   */
  it('ЗАМОК: последовательность верных дисциплин НЕ одинакова на разных сидах', () => {
    const patterns = new Set<string>();
    for (let seed = 1; seed <= 60; seed++) {
      patterns.add(generateOpticsSet(seed, 8).map((s) => s.minimalOptic).join(','));
    }
    // if the order were fixed, there would be exactly one row here
    expect(patterns.size).toBeGreaterThan(10);
  });

  it('ЗАМОК: доля «хватает простого» тоже плавает, а не постоянна', () => {
    const counts = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) {
      counts.add(describeSetComposition(generateOpticsSet(seed, 8)).simpleEnough);
    }
    expect(counts.size).toBeGreaterThan(1);
  });

  it('достаточность простой оптики — РЕЗУЛЬТАТ замера, а не ярлык', () => {
    for (let seed = 1; seed <= 40; seed++) {
      for (const s of generateOpticsSet(seed, 8)) {
        expect(s.simpleIsEnough).toBe(s.costOfSimplePct <= ENOUGH_TOLERANCE_PCT);
        expect(s.minimalOptic).toBe(s.simpleIsEnough
          ? (s.kind === 'buffer' ? 'queueing' : 'spc')
          : 'money');
      }
    }
  });
});

describe('АНТИ-ЧИТ: стратегии без понимания предмета проваливаются', () => {
  it('эталонный игрок сдаёт всегда — иначе набор нерешаем в принципе', () => {
    const r = runStrategy(perfect);
    expect(r.passRate).toBe(1);
    expect(r.meanScore).toBe(1);
  });

  it('«всегда считай деньги»: число верное, но набор НЕ сдан', () => {
    const r = runStrategy((s) => ({ optic: 'money', value: s.optimum }));
    // all numbers are right — and still a fail: an excessive discipline is an error too
    expect(r.passRate).toBeLessThan(0.5);
    expect(r.meanScore).toBeLessThan(PASS_THRESHOLD);
  });

  it('«всегда простое правило»: разоряется там, где его не хватает', () => {
    const r = runStrategy((s) => ({
      optic: s.kind === 'buffer' ? 'queueing' : 'spc',
      value: s.simpleAnswer,
    }));
    expect(r.passRate).toBeLessThan(0.5);
    expect(r.meanScore).toBeLessThan(PASS_THRESHOLD);
  });

  it('«знаю оптику, но не считаю»: объявляет верно, число берёт от простой оптики', () => {
    const r = runStrategy((s) => ({ optic: s.minimalOptic, value: s.simpleAnswer }));
    // on "the simple one is enough" this coincides with the optimum, on the rest it does not
    expect(r.passRate).toBeLessThan(1);
    expect(r.meanScore).toBeLessThan(1);
  });

  it('«считаю, но не понимаю какой дисциплиной»: число верное, оптика наугад', () => {
    let seedCounter = 0;
    const optics: Optic[] = ['queueing', 'spc', 'money', 'inventory'];
    const r = runStrategy((s) => ({ optic: optics[(seedCounter++) % optics.length]!, value: s.optimum }));
    expect(r.meanScore).toBeLessThan(PASS_THRESHOLD);
  });

  it('пустой ответ не проходит', () => {
    const r = runStrategy(() => ({ optic: 'money', value: NaN }));
    expect(r.passRate).toBe(0);
  });
});

describe('вердикт различает ДВЕ разные ошибки', () => {
  const set = generateOpticsSet(11, 8);
  // specifically the BUFFER kind: "queueing calculation" does not apply to variability at all,
  // and the test would check inapplicability rather than the halves diverging
  const needMoney = set.find((s) => !s.simpleIsEnough && s.kind === 'buffer')!;
  const simpleOk = set.find((s) => s.simpleIsEnough)!;

  it('«не та дисциплина» и «не то число» — разные поля, а не один флаг', () => {
    // declared the simple rule and gave ITS answer: the number is right for this discipline,
    // but the discipline is insufficient here — the halves diverge
    const v = gradeOpticsSet([needMoney], [{ optic: 'queueing', value: needMoney.simpleAnswer }]);
    const p = v.perSituation[0]!;
    expect(p.valueCorrect).toBe(true);
    expect(p.opticCorrect).toBe(false);
    expect(p.correct).toBe(false);
    expect(p.reason).toContain('НЕ работает');
  });

  /**
   * The number used to be ALWAYS compared with the money optimum,
   * so an honest player who named a sufficient simple discipline and gave ITS
   * number got "wrong number" and failed, while a bypasser with the optimum passed.
   * A complete inversion of incentives — this test guards against it.
   */
  it('ЗАМОК: ответ ПРОСТОЙ дисциплины засчитывается там, где её достаточно', () => {
    const v = gradeOpticsSet([simpleOk], [{ optic: simpleOk.minimalOptic, value: simpleOk.simpleAnswer }]);
    expect(v.perSituation[0]!.valueCorrect).toBe(true);
    expect(v.perSituation[0]!.correct).toBe(true);
  });

  it('избыточная дисциплина названа именно избыточной, а не «неверной»', () => {
    const v = gradeOpticsSet([simpleOk], [{ optic: 'money', value: simpleOk.optimum }]);
    expect(v.perSituation[0]!.reason).toContain('избыточна');
  });

  it('обе половины верны → correct, и причина объясняет ПОЧЕМУ', () => {
    const v = gradeOpticsSet([needMoney], [{ optic: 'money', value: needMoney.optimum }]);
    expect(v.perSituation[0]!.correct).toBe(true);
    expect(v.perSituation[0]!.reason).toContain('разорило');
  });
});

/**
 * A LOCK ON THE PHYSICS. Mutation testing revealed that all other tests in this file
 * do NOT catch a broken core: the generator checks the kind of situation by measurement and adjusts
 * the prices, so with a broken core it simply finds other ones — the mechanic stays
 * self-consistent while detached from the physics.
 *
 * So here the situation is HARD-CODED and the numbers are pinned from an earlier
 * measurement. Any shift of the core
 * breaks this test — unlike all the others.
 */
describe('ЗАМОК: механика привязана к ядру, а не только к себе', () => {
  const SYS = { lambda: 0.9, mu: 1, c: 1, lossTarget: 0.01, serviceTarget: 0.95, maxK: 80 };
  const EXPENSIVE = {
    revenuePerUnit: 10, costPerBufferSlot: 0.4, lostPenalty: 6,
    costOfDelayPerUnitTime: 1.5, costPerServer: 2,
  };

  it('прибитые ответы трёх оптик на эталонной ситуации', () => {
    expect(capacityByQueueing(SYS)).toBe(23);
    expect(capacityByMoney(SYS, EXPENSIVE)).toBe(3);
    const v = bufferThreeWays(SYS, EXPENSIVE);
    expect(v.byInventory.K).toBe(4);
    expect(v.costOfQueueingLens!).toBeGreaterThan(1000);
    expect(v.byQueueing!.profit).toBeLessThan(0);
  });

  /**
   * The lock used to hold only the buffer. Two mutations in the variability
   * core passed with all tests green — removing the λ factor in the waiting
   * price (breaks "ALL jobs pay") and zeroing the false-stop term
   * (breaks Deming's funnel). Half of the mechanic's physics rested on
   * nothing. The numbers are pinned from an earlier measurement.
   */
  it('прибитые числа ядра ВАРИАБЕЛЬНОСТИ: рост очереди, апостериор, порог', () => {
    const process = {
      lambda: 10, meanServiceTime: 0.08, servers: 1,
      cvArrivalBase: 1, cvArrivalNow: 1, cvServiceBase: 1, cvServiceNow: 1.5,
    };
    const prices = {
      costOfDelayPerUnitTime: 100, stopCost: 500, horizon: 50,
      fixProbability: 0.9, specialCauseRate: 0.02, arl0: 91.5,
    };
    const v = variabilityThreeWays(process, prices);
    // the Kingman factor 1.0 → 1.625 at cv 1.0→1.5 (SCV 1→2.25)
    expect(v.impact.wqRatio).toBeCloseTo(1.625, 3);
    // P(cause|signal) = s/(s + 1/ARL0) = 0.02/(0.02 + 1/91.5)
    expect(v.pRealCause).toBeCloseTo(0.02 / (0.02 + 1 / 91.5), 6);
    /*
     * The price of the increased waiting = price × λ × horizon × Δ Wq: ALL jobs pay.
     * λ CANNOT be isolated by comparing two systems — at fixed utilization
     * the product λ·Wq is constant by Little's law, and the first version of this test
     * expected a ratio of 2 and got 1. So the number is PINNED: 100 × 10 × 50 × 0.2.
     * Removing any factor changes it.
     */
    expect(v.impact.deltaWq).toBeCloseTo(0.2, 9);
    expect(v.excessCost).toBeCloseTo(10_000, 6);
    // the price of a false stop — from Deming's funnel (variance doubling)
    expect(v.falseStopCost).toBeCloseTo(8_000, 6);
    expect(v.stopCostThreshold).toBeCloseTo(2992.932862, 5);
    /*
     * The expected cost of a STOP is pinned separately: a lock on the threshold
     * alone did not catch the mutation "zero the false-stop term in expectedCostOfAction"
     * — the threshold is computed by another function. The number = 500 + 0.6466·0.1·10000
     * + 0.3534·8000.
     */
    expect(v.byMoney.expectedCost).toBeCloseTo(3973.498233, 5);
    expect(v.bySpc.action).toBe('stop');
    // the false stop is part of the decision: without it the threshold would be higher
    expect(v.stopCostThreshold).toBeLessThan(v.pRealCause * prices.fixProbability * v.excessCost);
  });

  it('прибитые каналы: слоты и ожидание рушат инженерную оптику ПОРОЗНЬ', () => {
    const slotsOnly = bufferThreeWays(SYS, { ...EXPENSIVE, costOfDelayPerUnitTime: 0 });
    const waitOnly = bufferThreeWays(SYS, { ...EXPENSIVE, costPerBufferSlot: 0 });
    expect(slotsOnly.costOfQueueingLens!).toBeGreaterThan(100);
    expect(slotsOnly.byMoney.K).toBe(5);
    expect(waitOnly.costOfQueueingLens!).toBeGreaterThan(100);
    expect(waitOnly.byMoney.K).toBe(4);
  });
});

describe('цена ответа считается ядром, а не приписывается', () => {
  it('оптимальный ответ стоит 0, а заведомо плохой — заметно дороже', () => {
    const s = generateOpticsSet(5, 8).find((x) => x.kind === 'buffer' && !x.simpleIsEnough)!;
    expect(costOfAnswerPct(s, s.optimum)).toBeCloseTo(0, 6);
    expect(costOfAnswerPct(s, s.simpleAnswer)).toBeGreaterThan(ENOUGH_TOLERANCE_PCT);
  });

  it('цена ответа растёт по мере удаления от оптимума — монотонно вправо', () => {
    const s = generateOpticsSet(9, 8).find((x) => x.kind === 'buffer' && !x.simpleIsEnough)!;
    const near = costOfAnswerPct(s, s.optimum + 2);
    const far = costOfAnswerPct(s, s.optimum + 20);
    expect(far).toBeGreaterThan(near);
  });

  it('ответ «поставь максимум» НЕ получает оценку оптимального', () => {
    // the first version took profit from a verdict with a truncated range, and that
    // was the maximum at capacity ≤ K, not the profit AT K — the answer "90 seats"
    // would be graded as optimal
    const s = generateOpticsSet(3, 8).find((x) => x.kind === 'buffer' && !x.simpleIsEnough)!;
    expect(costOfAnswerPct(s, 90)).toBeGreaterThan(ENOUGH_TOLERANCE_PCT);
  });
});
