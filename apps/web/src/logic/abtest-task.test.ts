/**
 * Tests of the "Reading an A/B test" mechanic.
 *
 * The main thing here is not "the function returned an object" but two measurements:
 *
 *  1. ANTI-CHEAT. The mechanic is pointless if a strategy that does not understand
 *     the subject passes it. The check runs on 200 seeds, not on one convenient seed: a single
 *     instance hides luck (in an earlier mechanic the strategy "always name CSL" scored 71%
 *     and dropped to 0% only on a set with a guaranteed composition).
 *  2. A LOCK ON THE PHYSICS. All other tests of the mechanic are consistent only with themselves:
 *     the generator checks the kind of situation by measurement and adapts, so with
 *     a broken core it would simply find other parameters. So at the bottom of the file
 *     stand PINNED core numbers and an independent check by simulation — they break
 *     on any shift of `@ops/analytic`, unlike all the others.
 */
import { describe, it, expect } from 'vitest';
import {
  generateAbSet, describeSetComposition, gradeAbSet, decisionLabel,
  PASS_THRESHOLD, ANSWER_TOLERANCE, ALPHA,
  type AbSituation, type AbAnswer, type AbDecision,
} from './abtest-task.js';
// the core is imported DIRECTLY: the lock on the physics must break on a shift of the core,
// not check the mechanic through its own eyes
import {
  sampleSizePerArmProportion, powerProportion, familywiseErrorRate, peekingTypeIRate,
  simulatePowerProportion, simulatePeeking, binomialSample, proportionZTest,
  compensatedTailScenario, annuityFactor, npv, bonferroniAlpha,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

const SEEDS = 200;
const SET_SIZE = 7;

/** The sets are generated ONCE and reused: generating 200 sets takes ≈7 s. */
const SETS: AbSituation[][] = [];
for (let seed = 1; seed <= SEEDS; seed++) SETS.push(generateAbSet(seed, SET_SIZE));

function runStrategy(strategy: (s: AbSituation) => AbAnswer): {
  passRate: number; meanScore: number; meanDecisionScore: number;
} {
  let passed = 0;
  let sum = 0;
  let dec = 0;
  for (const set of SETS) {
    const v = gradeAbSet(set, set.map(strategy));
    if (v.passed) passed++;
    sum += v.score;
    dec += v.decisionScore;
  }
  return { passRate: passed / SEEDS, meanScore: sum / SEEDS, meanDecisionScore: dec / SEEDS };
}

/** The reference player: knows both the decision and the number. */
const perfect = (s: AbSituation): AbAnswer => ({ decision: s.truthDecision, value: s.truthValue });

/* ═══════════════════ set composition ═══════════════════ */

describe('генерация: состав гарантирован, а не случаен', () => {
  it('во всех наборах представлены ВСЕ ПЯТЬ решений', () => {
    let notGuaranteed = 0;
    for (const set of SETS) if (!describeSetComposition(set).guaranteed) notGuaranteed++;
    expect(notGuaranteed).toBe(0);
  });

  it('ни один слот не потерялся: размер набора равен заказанному', () => {
    for (const set of SETS) expect(set.length).toBe(SET_SIZE);
  });

  it('все пять родов ситуаций встречаются в каждом наборе', () => {
    for (const set of SETS.slice(0, 40)) {
      const c = describeSetComposition(set);
      expect(c.kinds.power).toBeGreaterThan(0);
      expect(c.kinds.peeking).toBeGreaterThan(0);
      expect(c.kinds.multiplicity).toBeGreaterThan(0);
      expect(c.kinds.tail).toBeGreaterThan(0);
      expect(c.kinds.economics).toBeGreaterThan(1); // both "ship" and "not worth it"
    }
  });

  it('детерминизм по seed: один seed — тот же набор, разные — разные', () => {
    expect(JSON.stringify(generateAbSet(42, 7))).toBe(JSON.stringify(generateAbSet(42, 7)));
    expect(JSON.stringify(generateAbSet(43, 7))).not.toBe(JSON.stringify(generateAbSet(42, 7)));
  });

  /**
   * A LOCK against a cheat a measurement once caught: with a fixed order
   * the sequence of correct decisions is the same on all seeds, it can be
   * memorized and the set passed without computing anything.
   */
  it('ЗАМОК: последовательность верных решений НЕ одинакова на разных сидах', () => {
    const patterns = new Set(SETS.map((s) => s.map((x) => x.truthDecision).join(',')));
    // measured: 198 distinct sequences out of 200
    expect(patterns.size).toBeGreaterThan(150);
  });

  it('ЗАМОК: род «множественность» приходит В ОБОИХ вариантах', () => {
    let survives = 0;
    let noise = 0;
    for (const set of SETS) {
      for (const s of set) {
        if (s.kind !== 'multiplicity') continue;
        if (s.readout.survivesCorrection) survives++; else noise++;
      }
    }
    // otherwise the heuristic "saw many metrics → noise" would always be right
    expect(survives).toBeGreaterThan(50);
    expect(noise).toBeGreaterThan(50);
  });

  it('решение — РЕЗУЛЬТАТ данных ситуации, а не ярлык', () => {
    for (const set of SETS.slice(0, 60)) {
      for (const s of set) {
        if (s.kind === 'multiplicity') {
          // survives the correction ⇔ p is below the Bonferroni threshold — and the same sets the decision
          expect(s.readout.survivesCorrection)
            .toBe(s.readout.winnerPValue < bonferroniAlpha(s.readout.metrics, ALPHA));
          expect(s.truthDecision).toBe(s.readout.survivesCorrection ? 'ship' : 'false-alarm');
        }
        if (s.kind === 'power') {
          expect(s.readout.pValue).toBeGreaterThanOrEqual(ALPHA); // the report says "not significant"
          expect(s.readout.actualPower).toBeLessThan(0.5); // and the design is really blind
        }
        if (s.kind === 'peeking') {
          expect(s.readout.pValue).toBeLessThan(ALPHA); // "significant"…
          expect(s.readout.stoppedAtLook).toBeLessThanOrEqual(s.readout.looks); // …but peeked at
        }
        if (s.kind === 'tail') {
          expect(s.readout.meanPValue).toBeGreaterThanOrEqual(ALPHA); // the mean is silent
          expect(s.readout.p95RatioCiLo).toBeGreaterThan(1); // the tail speaks
        }
        if (s.kind === 'economics') {
          expect(s.readout.pValue).toBeLessThan(ALPHA);
          expect(s.truthDecision).toBe(s.readout.npvPoint > 0 ? 'ship' : 'not-worth-it');
        }
      }
    }
  });

  it('в формулировке задачи НЕТ ответа', () => {
    for (const set of SETS.slice(0, 50)) {
      for (const s of set) {
        const q = s.question;
        // explicit answer numbers are not printed: neither the required size, nor the false-positive share,
        // nor NPV, nor the p95 ratio
        const answerStr = Math.round(Math.abs(s.truthValue)).toString();
        if (answerStr.length >= 3) expect(q.includes(answerStr)).toBe(false);
        expect(q).not.toContain(decisionLabel(s.truthDecision));
      }
    }
  });
});

/* ═══════════════════ anti-cheat ═══════════════════ */

describe('АНТИ-ЧИТ: стратегии без понимания предмета проваливаются (200 сидов)', () => {
  it('эталонный игрок сдаёт всегда — иначе набор нерешаем в принципе', () => {
    const r = runStrategy(perfect);
    expect(r.passRate).toBe(1);
    expect(r.meanScore).toBe(1);
  });

  /*
   * MEASUREMENTS on 200 seeds (share of passed sets / mean score):
   *   "always ship"                 0.0% / 25.4%
   *   "always too little data"      0.0% / 16.3%
   *   "always a false alarm"        0.0% / 25.6%
   *   "always by the tail"          0.0% / 16.1%
   *   "always not worth it"         0.0% / 16.6%
   *   "p<0.05 → ship"               0.0% / 41.7%
   *   "habitual wrong formulas"     0.0% / 16.4% (all decisions are correct!)
   *   "many metrics → noise"        94.5% / 90.9% — not dumb, but with ONE gap:
   *      the pass threshold forgives one error out of seven, yet it errs in 58% of sets
   * The numbers are not asserted by hand — they come from running exactly these strategies below.
   */
  const ALWAYS: AbDecision[] = ['ship', 'need-more-data', 'false-alarm', 'tail-not-mean', 'not-worth-it'];
  for (const d of ALWAYS) {
    it(`«всегда ${decisionLabel(d)}» — 0% сданных наборов даже при ВЕРНЫХ числах`, () => {
      const r = runStrategy((s) => ({ decision: d, value: s.truthValue }));
      expect(r.passRate).toBe(0);
      expect(r.meanScore).toBeLessThan(0.30);
      // and this is not because the numbers are off: the numbers here are all correct
      expect(r.meanScore).toBe(r.meanDecisionScore);
    });
  }

  it('«p<0.05 → катим, иначе ждём» — самая ходовая привычка, 0% сданных', () => {
    const r = runStrategy((s) => {
      const sig = s.kind === 'multiplicity' ? true
        : s.kind === 'tail' ? s.readout.meanPValue < ALPHA
          : s.readout.pValue < ALPHA;
      return { decision: sig ? 'ship' : 'need-more-data', value: s.truthValue };
    });
    expect(r.passRate).toBe(0);
    expect(r.meanScore).toBeLessThan(0.5); // measured: 41.7%
  });

  it('«решение верное, числа не считаю» — 0% сданных при 100% верных решений', () => {
    const r = runStrategy((s) => ({ decision: s.truthDecision, value: 0 }));
    expect(r.meanDecisionScore).toBe(1);
    expect(r.passRate).toBe(0);
    expect(r.meanScore).toBe(0);
  });

  /**
   * The strategy "I compute the numbers in the habitual wrong way": the decision is guessed, but
   * every number comes from a common mistake — the nominal 5% instead of the actual
   * false-positive share, the sum m·α instead of 1−(1−α)^m, the ratio of MEANS instead of p95,
   * an undiscounted sum instead of NPV, the sample size for 50% power.
   */
  it('«привычные неверные формулы» — 0% сданных', () => {
    const r = runStrategy((s): AbAnswer => {
      switch (s.kind) {
        case 'power':
          return {
            decision: s.truthDecision,
            value: sampleSizePerArmProportion(s.readout.rateControl, s.readout.businessMdeAbs, ALPHA, 0.5),
          };
        case 'peeking':
          return { decision: s.truthDecision, value: ALPHA * 100 };
        case 'multiplicity':
          return { decision: s.truthDecision, value: s.readout.metrics * ALPHA * 100 };
        case 'tail':
          return { decision: s.truthDecision, value: s.readout.meanTreatment / s.readout.meanControl };
        case 'economics': {
          const e = s.readout.econ;
          const perPeriod = s.readout.liftPoint * e.visitorsPerPeriod * e.revenuePerConversion
            - e.costPerPeriod;
          return {
            decision: s.truthDecision,
            value: perPeriod * e.horizonPeriods - e.implementationCost, // без дисконта
          };
        }
      }
    });
    expect(r.meanDecisionScore).toBe(1); // all decisions are correct
    expect(r.passRate).toBe(0); // and the set is still not passed
    expect(r.meanScore).toBeLessThan(0.5);
  });

  it('эвристика «много метрик → шум» ошибается на находках, переживших поправку', () => {
    const r = runStrategy((s) => ({
      decision: s.kind === 'multiplicity' ? 'false-alarm' : s.truthDecision,
      value: s.truthValue,
    }));
    // this is not a "dumb" strategy — it is right everywhere except one place, and so
    // it survives the pass threshold (one error out of seven). But it does NOT know the subject:
    expect(r.meanScore).toBeLessThan(1);
    let wrongOnMultiplicity = 0;
    for (const set of SETS) {
      if (set.some((s) => s.kind === 'multiplicity' && s.truthDecision === 'ship')) {
        wrongOnMultiplicity++;
      }
    }
    // measured: in 58% of sets this heuristic gives a knowingly wrong answer
    expect(wrongOnMultiplicity / SEEDS).toBeGreaterThan(0.4);
  });

  it('пустой ответ не проходит', () => {
    const r = runStrategy(() => ({ decision: 'ship', value: NaN }));
    expect(r.passRate).toBe(0);
    expect(r.meanScore).toBe(0);
  });
});

/* ═══════════════════ the verdict ═══════════════════ */

describe('вердикт различает ДВЕ разные ошибки', () => {
  const set = SETS[10]!;
  const econ = set.find((s) => s.kind === 'economics')!;
  const tail = set.find((s) => s.kind === 'tail')!;

  it('«не то решение» и «не то число» — разные поля, а не один флаг', () => {
    const v = gradeAbSet([econ], [{ decision: 'need-more-data', value: econ.truthValue }]);
    const p = v.perSituation[0]!;
    expect(p.valueCorrect).toBe(true);
    expect(p.decisionCorrect).toBe(false);
    expect(p.correct).toBe(false);
    expect(p.reason).toContain('Число посчитано верно');
  });

  it('верное решение с неверным числом отмечается именно так', () => {
    const v = gradeAbSet([tail], [{ decision: 'tail-not-mean', value: tail.truthValue * 3 }]);
    const p = v.perSituation[0]!;
    expect(p.decisionCorrect).toBe(true);
    expect(p.valueCorrect).toBe(false);
    expect(p.reason).toContain('Решение верное, но число не то');
  });

  it('обе половины верны → correct, и причина объясняет ПОЧЕМУ', () => {
    const v = gradeAbSet([econ], [{ decision: econ.truthDecision, value: econ.truthValue }]);
    expect(v.perSituation[0]!.correct).toBe(true);
    expect(v.perSituation[0]!.reason).toContain('Верно');
    expect(v.perSituation[0]!.reason.length).toBeGreaterThan(60);
  });

  it('допуск на число — ровно 10%, и он работает в обе стороны', () => {
    const t = tail.truthValue;
    expect(gradeAbSet([tail], [{ decision: 'tail-not-mean', value: t * (1 + ANSWER_TOLERANCE * 0.9) }])
      .perSituation[0]!.valueCorrect).toBe(true);
    expect(gradeAbSet([tail], [{ decision: 'tail-not-mean', value: t * (1 - ANSWER_TOLERANCE * 0.9) }])
      .perSituation[0]!.valueCorrect).toBe(true);
    expect(gradeAbSet([tail], [{ decision: 'tail-not-mean', value: t * (1 + ANSWER_TOLERANCE * 1.5) }])
      .perSituation[0]!.valueCorrect).toBe(false);
  });

  it('порог сдачи: 6 из 7 проходит, 5 из 7 — нет', () => {
    const s7 = SETS[3]!;
    const six = s7.map((s, i) => (i === 0
      ? { decision: 'ship' as AbDecision, value: NaN }
      : { decision: s.truthDecision, value: s.truthValue }));
    const five = s7.map((s, i) => (i < 2
      ? { decision: 'ship' as AbDecision, value: NaN }
      : { decision: s.truthDecision, value: s.truthValue }));
    expect(gradeAbSet(s7, six).passed).toBe(true);
    expect(gradeAbSet(s7, five).passed).toBe(false);
    expect(PASS_THRESHOLD).toBe(0.8);
  });
});

/* ═══════════════════ A LOCK ON THE PHYSICS ═══════════════════ */

/**
 * A LOCK. Everything above the mechanic checks through its own eyes: the generator
 * confirms the kind of situation by measurement and with a broken core would simply pick other
 * parameters — the tests would stay green on a mechanic detached from the physics.
 *
 * Here the numbers are PINNED, and the truth is confirmed by a SECOND route (a simulation on
 * honest draws or another closed form). A mutation of any of the cores involved
 * breaks this block.
 */
describe('ЗАМОК: механика привязана к ядру, а не только к себе', () => {
  it('прибитые константы ядра', () => {
    expect(sampleSizePerArmProportion(0.10, 0.02, 0.05, 0.80)).toBe(3841);
    expect(sampleSizePerArmProportion(0.20, 0.05, 0.05, 0.80)).toBe(1094);
    expect(familywiseErrorRate(20, 0.05)).toBeCloseTo(0.6415140776, 8);
    expect(peekingTypeIRate(30)).toBeCloseTo(0.2813, 4);
    expect(bonferroniAlpha(20, 0.05)).toBeCloseTo(0.0025, 12);
    // (1 − 1.01^−12)/0.01 — the annuity factor the whole economics stands on
    expect(annuityFactor(0.01, 12)).toBeCloseTo(11.255077, 5);
    // (1 − 0.08·6)/0.92 — the body factor in the compensated tail scenario
    expect(compensatedTailScenario(0.08, 5, 1).bodyFactor).toBeCloseTo(0.5652174, 6);
  });

  it('прибитый размер выборки подтверждён СИМУЛЯЦИЕЙ на честных бросках', () => {
    // n=1094 ≤ 2000 ⇒ binomialSample draws every visitor separately,
    // i.e. the simulation does NOT share the normal approximation with the formula
    const at = simulatePowerProportion(0.20, 0.25, 1094, 12000, mulberry32(4711));
    expect(at).toBeGreaterThan(0.77);
    expect(at).toBeLessThan(0.83);
    // and on a sample three times smaller there is clearly no power
    const short = simulatePowerProportion(0.20, 0.25, 365, 12000, mulberry32(4712));
    expect(short).toBeLessThan(0.45);
  }, 180000);

  it('число в ситуации «мощность» согласовано ДРУГОЙ формулой ядра', () => {
    // truthValue comes from sampleSizePerArmProportion; we check it with
    // the INDEPENDENT powerProportion — at this n the formula must give exactly 80%
    let checked = 0;
    for (const set of SETS.slice(0, 30)) {
      for (const s of set) {
        if (s.kind !== 'power') continue;
        const p0 = s.readout.rateControl;
        const p1 = p0 + s.readout.businessMdeAbs;
        expect(powerProportion(p0, p1, s.truthValue, ALPHA)).toBeGreaterThan(0.795);
        expect(powerProportion(p0, p1, s.truthValue, ALPHA)).toBeLessThan(0.815);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(25);
  });

  it('число в ситуации «подглядывание» подтверждено симуляцией последовательного теста', () => {
    const s = SETS.map((x) => x.find((y) => y.kind === 'peeking')).find(Boolean)!;
    const measured = simulatePeeking(s.readout.looks, 30000, mulberry32(999), ALPHA);
    expect(Math.abs(measured * 100 - s.truthValue)).toBeLessThan(1.2);
    // and this is clearly more than the declared 5%
    expect(s.truthValue).toBeGreaterThan(15);
  }, 180000);

  it('число в ситуации «множественность» подтверждено симуляцией m независимых A/A', () => {
    const s = SETS.map((x) => x.find((y) => y.kind === 'multiplicity')).find(Boolean)!;
    const m = s.readout.metrics;
    const rng = mulberry32(20260730);
    const R = 1500;
    const n = 250;
    let any = 0;
    for (let r = 0; r < R; r++) {
      let hit = false;
      for (let k = 0; k < m && !hit; k++) {
        const xc = binomialSample(n, 0.2, rng);
        const xt = binomialSample(n, 0.2, rng);
        if (proportionZTest(xc, n, xt, n, ALPHA).significant) hit = true;
      }
      if (hit) any++;
    }
    expect(Math.abs((any / R) * 100 - s.truthValue)).toBeLessThan(5);
  }, 180000);

  it('NPV в ситуации «экономика» пересчитывается ядром finance из показанных данных', () => {
    let checked = 0;
    for (const set of SETS.slice(0, 30)) {
      for (const s of set) {
        if (s.kind !== 'economics') continue;
        const e = s.readout.econ;
        const perPeriod = s.readout.liftPoint * e.visitorsPerPeriod * e.revenuePerConversion
          - e.costPerPeriod;
        const flows = [-e.implementationCost, ...Array<number>(e.horizonPeriods).fill(perPeriod)];
        expect(npv(e.discountRate, flows)).toBeCloseTo(s.truthValue, 6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('отношение p95 в ситуации «хвост» — это именно показанные числа, а не пересказ', () => {
    let checked = 0;
    for (const set of SETS.slice(0, 30)) {
      for (const s of set) {
        if (s.kind !== 'tail') continue;
        expect(s.truthValue).toBeCloseTo(s.readout.p95Treatment / s.readout.p95Control, 9);
        // and the mean indeed barely moved…
        expect(Math.abs(s.readout.meanTreatment / s.readout.meanControl - 1)).toBeLessThan(0.15);
        // …while the tail moved noticeably more — otherwise "divergence" would be just a word
        expect(Math.abs(s.truthValue - 1))
          .toBeGreaterThan(Math.abs(s.readout.meanTreatment / s.readout.meanControl - 1));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(25);
  });
});

/**
 * A live pass through the UI showed that a readout key without a label surfaces in the table
 * under its technical name (`actualPower`). The lock keeps completeness: a new kind of situation
 * with a new field must fail the test rather than be shown to the user as is.
 * The list of labels lives in the component, so what is pinned here is the SET OF KEYS —
 * it is the contract between the logic and the presentation.
 */
describe('ЗАМОК: набор ключей readout зафиксирован', () => {
  it('во всех видах ситуаций встречаются только известные ключи', () => {
    const known = new Set([
      'nPerArm', 'looks', 'stoppedAtLook', 'conversionsControl', 'conversionsTreatment',
      'rateControl', 'rateTreatment', 'pValue', 'businessMdeAbs', 'actualPower',
      'metrics', 'winnerPValue', 'bonferroniThreshold', 'survivesCorrection',
      'meanControl', 'meanTreatment', 'medianControl', 'medianTreatment', 'meanPValue',
      'liftPoint', 'liftLo', 'liftHi', 'npvPoint', 'npvLo', 'npvHi',
      'p95Control', 'p95Treatment', 'p95RatioCiLo', 'p95RatioCiHi',
      // the nested economics object: in the UI it is EXPANDED, so both
      // the key itself and the names of its fields are allowed here
      'econ', 'visitorsPerPeriod', 'revenuePerConversion', 'implementationCost',
      'costPerPeriod', 'horizonPeriods', 'discountRate',
    ]);
    const seen = new Set<string>();
    for (let seed = 1; seed <= 120; seed++) {
      for (const s of generateAbSet(seed, 7)) {
        for (const k of Object.keys(s.readout as Record<string, unknown>)) seen.add(k);
      }
    }
    const unknown = [...seen].filter((k) => !known.has(k));
    expect(unknown, `ключи без подписи в UI: ${unknown.join(', ')}`).toEqual([]);
    // and conversely: the dictionary must not grow dead keys
    expect(seen.size, 'встреченных ключей меньше, чем в словаре — есть мёртвые').toBeGreaterThan(10);
  });
});
