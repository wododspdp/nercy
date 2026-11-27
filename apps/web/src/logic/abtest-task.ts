/**
 * "Reading an A/B test" mechanic.
 *
 * ── Why the question is asked this way ────────────────────────────────────
 *
 * The obvious framing, "significant or not", DOES NOT WORK: it reduces to
 * comparing a p-value with 0.05, which is a calculator operation and exactly the
 * habit that makes people misread A/B tests. So the player is shown a REPORT on
 * a finished test and asked for TWO things:
 *
 *   1. which decision follows from this data;
 *   2. the number that justifies that decision.
 *
 * The five kinds of decision match the five places where people go wrong:
 *
 *  • `need-more-data` — "not significant" at 11% power. The effect was not seen
 *    because the design could not see it, not because it is absent. The number
 *    is the required sample size per arm.
 *  • `false-alarm` — significance is there, but it is an artefact of the
 *    PROCEDURE: the test was checked daily and stopped at the first "hit" (30
 *    looks give 28.1% false positives instead of 5%), or there were twenty
 *    metrics and one fired by chance (probability 64.2%). The number is the
 *    actual false-positive rate.
 *  • `tail-not-mean` — mean time did not change, while p95 grew 1.5×. A t-test
 *    on means honestly says "no effect", and that is the wrong answer to the
 *    user's question. The number is the factor by which p95 changed.
 *  • `ship` / `not-worth-it` — the effect is real and economics decides: NPV is
 *    checked at the BOUNDS of the effect interval, not at the point estimate.
 *
 * ── Why a set rather than a single task ───────────────────────────────────
 *
 * A single instance hides luck: in an earlier mechanic the "always answer CSL"
 * strategy scored 71% and fell to 0% only on a set with a GUARANTEED
 * composition. Same here: every set is guaranteed to contain one situation of
 * each kind, so any one-move strategy ("always ship", "always too little data",
 * "20 metrics means false alarm") fails by construction, not by luck.
 * The measurement over 200 seeds is in `abtest-task.test.ts`.
 *
 * Numeric truths come ONLY from `@ops/analytic` — the mechanic computes nothing
 * itself; it asks and compares.
 */
import {
  proportionZTest, sampleSizePerArmProportion, powerProportion,
  peekingTypeIRate, runSequentialTest, familywiseErrorRate, bonferroniAlpha,
  binomialSample, sampleLognormal, compensatedTailScenario, applyTailScenario,
  compareTailAndMean, abBusinessCase, annuityFactor,
  type AbEconomics,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

/** The decision the player declares from the test report. */
export type AbDecision =
  /** ship: the effect is real and pays off even at the pessimistic bound */
  | 'ship'
  /** not enough data: "not significant" ≠ "no effect" */
  | 'need-more-data'
  /** the "significance" is an artefact of the procedure (peeking or multiplicity) */
  | 'false-alarm'
  /** the mean is blind: the tail must drive the decision */
  | 'tail-not-mean'
  /** the effect is real, but the rollout does not pay off */
  | 'not-worth-it';

/** Situation kind — which trap the report contains. */
export type AbKind = 'power' | 'peeking' | 'multiplicity' | 'tail' | 'economics';

/** Tolerance on the player's numeric answer — relative (analytic ±10%). */
export const ANSWER_TOLERANCE = 0.1;

/** Pass threshold for the set. */
export const PASS_THRESHOLD = 0.8;

/** Significance level declared in every report of the set. */
export const ALPHA = 0.05;

export interface AbSituationBase {
  kind: AbKind;
  /** task statement (without the answer inside) */
  question: string;
  /** what exactly must be given as a number — the input field label */
  valueLabel: string;
  /** unit of the number */
  valueUnit: 'наблюдений на группу' | '%' | 'раз' | '₽';
  /** correct decision */
  truthDecision: AbDecision;
  /** correct number */
  truthValue: number;
  /** why — shown AFTER the answer */
  explanation: string;
}

export interface PowerSituation extends AbSituationBase {
  kind: 'power';
  readout: {
    nPerArm: number;
    conversionsControl: number;
    conversionsTreatment: number;
    rateControl: number;
    rateTreatment: number;
    pValue: number;
    /** the uplift the business considers worth it (absolute) */
    businessMdeAbs: number;
    /** power of this design at this effect — hidden truth, used in the explanation */
    actualPower: number;
  };
}

export interface PeekingSituation extends AbSituationBase {
  kind: 'peeking';
  readout: {
    looks: number;
    stoppedAtLook: number;
    nPerArm: number;
    conversionsControl: number;
    conversionsTreatment: number;
    rateControl: number;
    rateTreatment: number;
    pValue: number;
  };
}

export interface MultiplicitySituation extends AbSituationBase {
  kind: 'multiplicity';
  readout: {
    metrics: number;
    /** p-value of the metric that "fired" */
    winnerPValue: number;
    /** Bonferroni threshold α/m */
    bonferroniThreshold: number;
    survivesCorrection: boolean;
  };
}

export interface TailSituation extends AbSituationBase {
  kind: 'tail';
  readout: {
    nPerArm: number;
    meanControl: number;
    meanTreatment: number;
    medianControl: number;
    medianTreatment: number;
    p95Control: number;
    p95Treatment: number;
    meanPValue: number;
    p95RatioCiLo: number;
    p95RatioCiHi: number;
  };
}

export interface EconomicsSituation extends AbSituationBase {
  kind: 'economics';
  readout: {
    nPerArm: number;
    rateControl: number;
    rateTreatment: number;
    pValue: number;
    liftPoint: number;
    liftLo: number;
    liftHi: number;
    econ: AbEconomics;
    npvPoint: number;
    npvLo: number;
    npvHi: number;
  };
}

export type AbSituation =
  | PowerSituation | PeekingSituation | MultiplicitySituation
  | TailSituation | EconomicsSituation;

export interface AbAnswer {
  decision: AbDecision;
  value: number;
}

export interface AbSituationVerdict {
  situation: AbSituation;
  answer: AbAnswer;
  decisionCorrect: boolean;
  valueCorrect: boolean;
  /** both halves at once */
  correct: boolean;
  reason: string;
}

export interface AbSetVerdict {
  perSituation: AbSituationVerdict[];
  /** share of situations where BOTH halves are correct */
  score: number;
  decisionScore: number;
  valueScore: number;
  passed: boolean;
}

/* ═════════════════════════ situation generation ═════════════════════════ */

function round(x: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}

/**
 * INSUFFICIENT POWER. The effect IS in the data (the truth is known), but the
 * design could not see it: power is well below 50%. The right answer is not
 * "no effect" but "this many observations are needed".
 *
 * The situation is accepted ONLY if the measurement confirmed both conditions
 * separately: the test is not significant AND power really is low. They must
 * not be checked together: if both were violated, the second check would never
 * run.
 */
function powerSituation(rng: () => number): PowerSituation | null {
  const p0 = round(0.03 + rng() * 0.09, 4);
  const businessRel = 0.08 + rng() * 0.10; // the business wants to detect a +8..18% relative uplift
  // MDE is rounded to the precision it is SHOWN with in the statement: otherwise
  // a player computing from the visible numbers misses the answer through no
  // fault of their own
  const mdeAbs = round(p0 * businessRel, 4);
  const trueRel = businessRel * (0.8 + rng() * 0.5);
  const p1 = p0 * (1 + trueRel);
  const nPerArm = 600 + Math.floor(rng() * 1400);

  const actualPower = powerProportion(p0, p1, nPerArm, ALPHA);
  if (!(actualPower < 0.5)) return null; // conjunct 1: the design really is blind

  const xc = binomialSample(nPerArm, p0, rng);
  const xt = binomialSample(nPerArm, p1, rng);
  const t = proportionZTest(xc, nPerArm, xt, nPerArm, ALPHA);
  if (t.significant) return null; // conjunct 2: the report really is "not significant"

  // The baseline is the OBSERVED one, not the "true" one: the player sees the
  // report, not nature, and must be able to answer from what is shown. Otherwise
  // the reference answer would be unreachable.
  const need = sampleSizePerArmProportion(t.pControl, mdeAbs, ALPHA, 0.8);
  if (!Number.isFinite(need)) return null;

  return {
    kind: 'power',
    question:
      `Тест закончен: по ${nPerArm} посетителей в группе, конверсия контроля `
      + `${(t.pControl * 100).toFixed(2)}% (${xc}), варианта ${(t.pTreatment * 100).toFixed(2)}% (${xt}), `
      + `p-value ${t.pValue.toFixed(3)} при α=0.05. Продуктовая команда считает окупающимся `
      + `прирост от ${(mdeAbs * 100).toFixed(2)} п.п. Какое решение и какой размер выборки `
      + 'на группу нужен, чтобы такой прирост ловился с мощностью 80%?',
    valueLabel: 'Нужный размер выборки на группу',
    valueUnit: 'наблюдений на группу',
    truthDecision: 'need-more-data',
    truthValue: need,
    explanation:
      `Мощность этого дизайна на интересующем эффекте — ${(actualPower * 100).toFixed(0)}%. `
      + `То есть даже будь эффект ровно таким, какой нужен бизнесу, тест объявил бы его `
      + `отсутствующим в ${((1 - actualPower) * 100).toFixed(0)}% случаев. «Не значимо» здесь `
      + `означает «не смотрели», а не «нет эффекта». Нужно ${need} на группу.`,
    readout: {
      nPerArm,
      conversionsControl: xc,
      conversionsTreatment: xt,
      rateControl: t.pControl,
      rateTreatment: t.pTreatment,
      pValue: t.pValue,
      businessMdeAbs: mdeAbs,
      actualPower,
    },
  };
}

/**
 * PEEKING. Truth: there is NO effect at all (A/A). The test was checked every
 * day and stopped on the first day it became significant. The significance is
 * real in form and empty in substance.
 *
 * The path is built by an honest sequential simulation: if the threshold was
 * never crossed over all looks, there is no situation and we try again. The
 * p-value is never doctored.
 */
function peekingSituation(rng: () => number): PeekingSituation | null {
  const looks = [14, 21, 30, 45, 60][Math.floor(rng() * 5)]!;
  const run = runSequentialTest(looks, 0, rng, ALPHA);
  if (run.stoppedAt === null) return null;

  const dailyPerArm = 200 + Math.floor(rng() * 500);
  const nPerArm = dailyPerArm * run.stoppedAt;
  const p0 = round(0.04 + rng() * 0.08, 4);
  // the counts are reconstructed from the stopping statistic, and the p-value is
  // then RECOMPUTED by the core from those counts — the number shown is
  // consistent with the data shown, not assigned
  const se = Math.sqrt((2 * p0 * (1 - p0)) / nPerArm);
  const xc = Math.round(p0 * nPerArm);
  const xt = Math.round((p0 + run.zAtStop * se) * nPerArm);
  if (xt < 0 || xt > nPerArm) return null;
  const t = proportionZTest(xc, nPerArm, xt, nPerArm, ALPHA);
  if (!t.significant) return null;

  const rate = peekingTypeIRate(looks);
  return {
    kind: 'peeking',
    question:
      `Тест запустили на ${looks} дней и смотрели дашборд КАЖДЫЙ день. На ${run.stoppedAt}-й день `
      + `p-value впервые опустилось ниже 0.05 (${t.pValue.toFixed(3)}): конверсия контроля `
      + `${(t.pControl * 100).toFixed(2)}%, варианта ${(t.pTreatment * 100).toFixed(2)}% `
      + `при ${nPerArm} наблюдениях в группе. Тест остановили и объявили победу. `
      + `Какое решение, и какова фактическая доля ложных срабатываний у процедуры `
      + `«проверяю ${looks} раз, останавливаюсь на первом значимом»?`,
    valueLabel: 'Фактическая доля ложных срабатываний',
    valueUnit: '%',
    truthDecision: 'false-alarm',
    truthValue: rate * 100,
    explanation:
      `Порог 0.05 обещает 5% ложных тревог при ОДНОЙ проверке. При ${looks} проверках с `
      + `остановкой на первой удаче замер даёт ${(rate * 100).toFixed(1)}% — в `
      + `${(rate / ALPHA).toFixed(1)} раза больше. Наблюдённая «победа» здесь — самый вероятный `
      + 'исход при полном отсутствии эффекта.',
    readout: {
      looks,
      stoppedAtLook: run.stoppedAt,
      nPerArm,
      conversionsControl: xc,
      conversionsTreatment: xt,
      rateControl: t.pControl,
      rateTreatment: t.pTreatment,
      pValue: t.pValue,
    },
  };
}

/**
 * MULTIPLICITY. m metrics were examined and one "fired".
 *
 * Two outcomes, and both must occur, otherwise the heuristic "many metrics →
 * false alarm" would pass the mechanic without understanding it:
 *  • p fell between α/m and α → the finding does not survive the correction →
 *    `false-alarm`;
 *  • p is below α/m → it survives even Bonferroni → the finding is real, `ship`.
 * The number asked for is the same in both — the probability of at least one
 * false positive among m.
 */
function multiplicitySituation(rng: () => number, wantSurvives: boolean): MultiplicitySituation {
  const m = 8 + Math.floor(rng() * 23); // 8..30 metrics
  const thr = bonferroniAlpha(m, ALPHA);
  const p = wantSurvives
    ? round(thr * (0.05 + rng() * 0.7), 5)
    : round(thr + rng() * (ALPHA - thr), 4);
  const fwer = familywiseErrorRate(m, ALPHA);
  const survives = p < thr;

  return {
    kind: 'multiplicity',
    question:
      `На дашборде теста ${m} метрик. Все, кроме одной, изменились незначимо; у одной `
      + `p-value = ${p < 0.001 ? p.toExponential(1) : p.toFixed(4)} при α=0.05. Раскатка этой `
      + 'правки ничего не стоит — вопрос только в том, находка это или шум. '
      + `Какое решение, и какова вероятность, что среди ${m} метрик хотя бы одна окажется `
      + '«значимой» при полном отсутствии эффектов?',
    valueLabel: 'Вероятность хотя бы одной ложной среди метрик',
    valueUnit: '%',
    truthDecision: survives ? 'ship' : 'false-alarm',
    truthValue: fwer * 100,
    explanation: survives
      ? `p=${p.toExponential(1)} ниже порога Бонферрони α/m = ${thr.toFixed(5)}, то есть находка `
        + `переживает поправку на ${m} сравнений. Но знать цену вопроса всё равно надо: без `
        + `поправки вероятность поймать пустышку среди ${m} метрик — ${(fwer * 100).toFixed(1)}%.`
      : `p=${p.toFixed(4)} меньше 0.05, но БОЛЬШЕ порога Бонферрони α/m = ${thr.toFixed(5)}. `
        + `Среди ${m} метрик хотя бы одна «значима» просто так с вероятностью `
        + `${(fwer * 100).toFixed(1)}% — то есть чаще, чем не бывает.`,
    readout: { metrics: m, winnerPValue: p, bonferroniThreshold: thr, survivesCorrection: survives },
  };
}

/**
 * TAIL VERSUS MEAN. The change is not proportional: the body of the
 * distribution got faster, while the share of "misses" got a fixed add-on. The
 * mean does not move AT ALL (by construction of the scenario), the median
 * improves, p95 grows.
 *
 * The situation is accepted only if the MEASUREMENT confirmed BOTH conditions
 * SEPARATELY: the test on means is silent AND the p95 ratio interval does not
 * cover one.
 */
function tailSituation(rng: () => number): TailSituation | null {
  const nPerArm = 250 + Math.floor(rng() * 250);
  const baseMean = round(0.4 + rng() * 1.2, 3);
  const cv = 1.8 + rng() * 0.5;
  const missShare = 0.06 + rng() * 0.04;
  const penalty = 4 + rng() * 2;
  const sc = compensatedTailScenario(missShare, penalty, baseMean);
  if (!(sc.bodyFactor > 0)) return null;

  const control = sampleLognormal(baseMean, cv, nPerArm, rng);
  const treatment = applyTailScenario(sampleLognormal(baseMean, cv, nPerArm, rng), sc, rng);
  const r = compareTailAndMean(control, treatment, rng, { alpha: ALPHA, resamples: 150 });

  if (r.meanSaysChange) return null; // conjunct 1: the mean really is silent
  if (!r.tailSaysChange) return null; // conjunct 2: the tail really does speak
  if (!(r.p95RatioCi.lo > 1)) return null; // and it speaks of a DEGRADATION
  if (!(r.p95Ratio > 1.15)) return null; // and it is not a "statistically detectable 2%"
  // the mean must be visibly STILL, not merely "not significant": at cv≈2 the
  // sample mean jumps by tens of percent, and a report where it moved by 30%
  // would read as "everything got worse", which is a different lesson
  if (!(Math.abs(r.meanTreatment / r.meanControl - 1) < 0.15)) return null;

  const medA = [...control].sort((a, b) => a - b)[Math.floor(nPerArm / 2)]!;
  const medB = [...treatment].sort((a, b) => a - b)[Math.floor(nPerArm / 2)]!;

  return {
    kind: 'tail',
    question:
      `Тест правки в обработчике запросов, ${nPerArm} замеров времени отклика в группе. `
      + `Среднее: ${r.meanControl.toFixed(3)} → ${r.meanTreatment.toFixed(3)} с, `
      + `p-value критерия Уэлча ${r.meanPValue.toFixed(3)} — «изменений нет». `
      + `Медиана: ${medA.toFixed(3)} → ${medB.toFixed(3)} с. `
      + `p95: ${r.p95Control.toFixed(3)} → ${r.p95Treatment.toFixed(3)} с. `
      + 'Какое решение, и во сколько раз изменился p95?',
    valueLabel: 'Изменение p95 (отношение вариант/контроль)',
    valueUnit: 'раз',
    truthDecision: 'tail-not-mean',
    truthValue: r.p95Ratio,
    explanation:
      `Среднее не сдвинулось — и не должно было: правка ускорила тело распределения ровно `
      + `настолько, насколько замедлила «промахи». Но пользователь живёт не в среднем: p95 вырос `
      + `в ${r.p95Ratio.toFixed(2)} раза (интервал ${r.p95RatioCi.lo.toFixed(2)}–`
      + `${r.p95RatioCi.hi.toFixed(2)}, единицу не накрывает). При cv≈${cv.toFixed(1)} критерий `
      + 'по средним на такие изменения слеп по построению — он усредняет ровно то, что разошлось.',
    readout: {
      nPerArm,
      meanControl: r.meanControl,
      meanTreatment: r.meanTreatment,
      medianControl: medA,
      medianTreatment: medB,
      p95Control: r.p95Control,
      p95Treatment: r.p95Treatment,
      meanPValue: r.meanPValue,
      p95RatioCiLo: r.p95RatioCi.lo,
      p95RatioCiHi: r.p95RatioCi.hi,
    },
  };
}

/**
 * SIGNIFICANT ≠ PROFITABLE. The effect is real and the test is well designed;
 * economics decides, and it does so at the BOUNDS of the effect interval, not
 * at the point estimate.
 *
 * The rollout cost is derived FROM break-even so that the situation kind is
 * guaranteed by the prices rather than by fitting the answer; the verdict
 * itself is then taken from the core `abBusinessCase`, not assigned. If the
 * core disagrees with the intent (`inconclusive`), the situation is discarded.
 */
function economicsSituation(rng: () => number, wantShip: boolean): EconomicsSituation | null {
  const p0 = round(0.04 + rng() * 0.10, 4);
  const trueRel = 0.10 + rng() * 0.20;
  const p1 = p0 * (1 + trueRel);
  const nPerArm = 4000 + Math.floor(rng() * 8000);

  const xc = binomialSample(nPerArm, p0, rng);
  const xt = binomialSample(nPerArm, p1, rng);
  const t = proportionZTest(xc, nPerArm, xt, nPerArm, ALPHA);
  if (!t.significant) return null;
  if (!(t.diffCi.lo > 0)) return null; // the effect interval is entirely positive

  const visitorsPerPeriod = 20000 + Math.floor(rng() * 60000);
  const revenuePerConversion = round(30 + rng() * 400, 2);
  const costPerPeriod = Math.round(1000 + rng() * 9000);
  const horizonPeriods = 12 + Math.floor(rng() * 24);
  const discountRate = round(0.005 + rng() * 0.015, 4);
  const af = annuityFactor(discountRate, horizonPeriods);

  const perPeriod = (lift: number) => lift * visitorsPerPeriod * revenuePerConversion - costPerPeriod;
  // break-even rollout cost at the relevant bound of the interval
  const breakEven = perPeriod(wantShip ? t.diffCi.lo : t.diffCi.hi) * af;
  if (wantShip && !(breakEven > 0)) return null;
  const implementationCost = wantShip
    ? Math.round(breakEven * (0.35 + rng() * 0.3))
    : Math.round(Math.max(breakEven, 0) + perPeriod(t.diffCi.hi) * af * 0.8
      + Math.abs(perPeriod(t.diffCi.hi) * af) * 0.6 + 50000);

  const econ: AbEconomics = {
    visitorsPerPeriod,
    revenuePerConversion,
    implementationCost,
    costPerPeriod,
    horizonPeriods,
    discountRate,
  };
  const bc = abBusinessCase({ point: t.diff, lo: t.diffCi.lo, hi: t.diffCi.hi }, econ);
  // the kind is the RESULT of the core's calculation, not our intent
  if (wantShip && bc.verdict !== 'ship') return null;
  if (!wantShip && bc.verdict !== 'no-ship') return null;
  // and the number must not sit a hair away from zero — otherwise the 10% tolerance is meaningless
  if (!(Math.abs(bc.npvPoint) > 0.05 * Math.abs(implementationCost) + 1000)) return null;

  return {
    kind: 'economics',
    question:
      `Тест завершён по плану: по ${nPerArm} посетителей в группе, конверсия `
      + `${(t.pControl * 100).toFixed(2)}% → ${(t.pTreatment * 100).toFixed(2)}%, `
      + `p-value ${t.pValue < 0.001 ? '<0.001' : t.pValue.toFixed(4)}, интервал прироста `
      + `${(t.diffCi.lo * 100).toFixed(3)}…${(t.diffCi.hi * 100).toFixed(3)} п.п. `
      + `Трафик ${visitorsPerPeriod} в период, ${revenuePerConversion.toFixed(0)} ₽ с конверсии, `
      + `внедрение ${implementationCost} ₽ разово и ${costPerPeriod} ₽ за период, `
      + `горизонт ${horizonPeriods} периодов, ставка ${(discountRate * 100).toFixed(2)}% за период. `
      + 'Какое решение, и чему равен NPV внедрения по точечной оценке эффекта?',
    valueLabel: 'NPV внедрения по точечной оценке',
    valueUnit: '₽',
    truthDecision: wantShip ? 'ship' : 'not-worth-it',
    truthValue: bc.npvPoint,
    explanation: wantShip
      ? `NPV по точечной оценке ${Math.round(bc.npvPoint)} ₽, и даже на ПЕССИМИСТИЧНОЙ границе `
        + `интервала он положителен (${Math.round(bc.npvLo)} ₽). Решение выдерживает края замера — `
        + 'значит, оно опирается на данные, а не на удачную точку.'
      : `Эффект достоверен — и это ничего не решает: NPV по точечной оценке `
        + `${Math.round(bc.npvPoint)} ₽, а на ОПТИМИСТИЧНОЙ границе интервала он всё ещё `
        + `отрицателен (${Math.round(bc.npvHi)} ₽). Значимость измеряет уверенность в эффекте, `
        + 'а не его величину относительно цены внедрения.',
    readout: {
      nPerArm,
      rateControl: t.pControl,
      rateTreatment: t.pTreatment,
      pValue: t.pValue,
      liftPoint: t.diff,
      liftLo: t.diffCi.lo,
      liftHi: t.diffCi.hi,
      econ,
      npvPoint: bc.npvPoint,
      npvLo: bc.npvLo,
      npvHi: bc.npvHi,
    },
  };
}

/* ═════════════════════════ set ═════════════════════════ */

type SlotPlan =
  | { kind: 'power' }
  | { kind: 'peeking' }
  | { kind: 'multiplicity'; survives: boolean }
  | { kind: 'tail' }
  | { kind: 'economics'; ship: boolean };

function makeSlot(plan: SlotPlan, rng: () => number): AbSituation | null {
  switch (plan.kind) {
    case 'power': return powerSituation(rng);
    case 'peeking': return peekingSituation(rng);
    case 'multiplicity': return multiplicitySituation(rng, plan.survives);
    case 'tail': return tailSituation(rng);
    case 'economics': return economicsSituation(rng, plan.ship);
  }
}

/**
 * A set with a GUARANTEED composition.
 *
 * The six mandatory slots cover all five decisions: insufficient power,
 * peeking, multiplicity, tail, "ship" and "not worth it". Random slots are
 * added on top of the six, so that multiplicities are not known in advance and
 * the set cannot be passed by "one of each kind" arithmetic.
 *
 * The order is shuffled with the same RNG: with a fixed order the sequence of
 * correct decisions would be identical for every seed, so it could be memorised
 * and the set passed without computing anything (measurements caught exactly
 * this cheat in an earlier mechanic).
 */
export function generateAbSet(seed: number, n = 7): AbSituation[] {
  const rng = mulberry32(seed);
  const mandatory: SlotPlan[] = [
    { kind: 'power' },
    { kind: 'peeking' },
    { kind: 'multiplicity', survives: rng() < 0.5 },
    { kind: 'tail' },
    { kind: 'economics', ship: true },
    { kind: 'economics', ship: false },
  ];
  const pool: SlotPlan[] = [
    { kind: 'power' },
    { kind: 'peeking' },
    { kind: 'multiplicity', survives: true },
    { kind: 'multiplicity', survives: false },
    { kind: 'tail' },
    { kind: 'economics', ship: true },
    { kind: 'economics', ship: false },
  ];
  const plan: SlotPlan[] = [...mandatory];
  while (plan.length < n) plan.push(pool[Math.floor(rng() * pool.length)]!);

  // Fisher–Yates: the composition is preserved, the order is unpredictable
  for (let i = plan.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = plan[i]!;
    plan[i] = plan[j]!;
    plan[j] = t;
  }

  const out: AbSituation[] = [];
  for (const p of plan) {
    let made: AbSituation | null = null;
    for (let attempt = 0; attempt < 80 && made === null; attempt++) made = makeSlot(p, rng);
    // if a kind could not be generated, the slot is skipped, and this is VISIBLE
    // through `describeSetComposition().guaranteed` rather than swept under the rug
    if (made !== null) out.push(made);
  }
  return out;
}

export interface AbSetComposition {
  kinds: Record<AbKind, number>;
  decisions: Record<AbDecision, number>;
  /** all five decisions are present — the set cannot be passed with a single strategy */
  guaranteed: boolean;
  size: number;
}

export function describeSetComposition(set: readonly AbSituation[]): AbSetComposition {
  const kinds = { power: 0, peeking: 0, multiplicity: 0, tail: 0, economics: 0 } as Record<AbKind, number>;
  const decisions = {
    ship: 0, 'need-more-data': 0, 'false-alarm': 0, 'tail-not-mean': 0, 'not-worth-it': 0,
  } as Record<AbDecision, number>;
  for (const s of set) {
    kinds[s.kind]++;
    decisions[s.truthDecision]++;
  }
  return {
    kinds,
    decisions,
    guaranteed: (Object.values(decisions) as number[]).every((v) => v > 0),
    size: set.length,
  };
}

/* ═════════════════════════ checking ═════════════════════════ */

function valueWithinTolerance(given: number, truth: number): boolean {
  if (!Number.isFinite(given) || !Number.isFinite(truth)) return false;
  if (truth === 0) return given === 0;
  return Math.abs(given - truth) <= ANSWER_TOLERANCE * Math.abs(truth);
}

const DECISION_LABEL: Record<AbDecision, string> = {
  ship: 'катить',
  'need-more-data': 'данных не хватает',
  'false-alarm': 'ложная тревога',
  'tail-not-mean': 'решать по хвосту, не по среднему',
  'not-worth-it': 'значимо, но не окупается',
};

export function decisionLabel(d: AbDecision): string {
  return DECISION_LABEL[d];
}

export function gradeAbSet(
  set: readonly AbSituation[], answers: readonly AbAnswer[],
): AbSetVerdict {
  const per: AbSituationVerdict[] = set.map((s, i) => {
    const a = answers[i] ?? { decision: 'ship' as AbDecision, value: NaN };
    const decisionCorrect = a.decision === s.truthDecision;
    const valueCorrect = valueWithinTolerance(a.value, s.truthValue);

    let reason: string;
    if (decisionCorrect && valueCorrect) {
      reason = `Верно. ${s.explanation}`;
    } else if (!decisionCorrect && !valueCorrect) {
      reason = `И решение, и число мимо: нужно «${DECISION_LABEL[s.truthDecision]}», `
        + `${s.valueLabel.toLowerCase()} = ${fmt(s.truthValue)}. ${s.explanation}`;
    } else if (!decisionCorrect) {
      reason = `Число посчитано верно, но решение другое: «${DECISION_LABEL[s.truthDecision]}». `
        + s.explanation;
    } else {
      reason = `Решение верное, но число не то: ${s.valueLabel.toLowerCase()} = `
        + `${fmt(s.truthValue)}. ${s.explanation}`;
    }

    return {
      situation: s,
      answer: a,
      decisionCorrect,
      valueCorrect,
      correct: decisionCorrect && valueCorrect,
      reason,
    };
  });

  const n = per.length || 1;
  const score = per.filter((p) => p.correct).length / n;
  return {
    perSituation: per,
    score,
    decisionScore: per.filter((p) => p.decisionCorrect).length / n,
    valueScore: per.filter((p) => p.valueCorrect).length / n,
    passed: score >= PASS_THRESHOLD,
  };
}

function fmt(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (Number.isInteger(v)) return String(v);
  return Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2);
}
