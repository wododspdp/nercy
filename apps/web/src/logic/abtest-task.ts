/**
 * Ф47 — механика «Читаем A/B-тест».
 *
 * ── Почему вопрос поставлен именно так ────────────────────────────────────
 *
 * Очевидная постановка «значимо или нет» НЕ РАБОТАЕТ: она сводится к сравнению
 * p-value с 0.05, то есть к операции, которую делает калькулятор, и ровно к той
 * привычке, из-за которой в A/B ошибаются. Поэтому игроку показывают ОТЧЁТ о
 * законченном тесте и спрашивают ДВЕ вещи:
 *
 *   1. какое решение следует из этих данных;
 *   2. число, которым это решение обосновано.
 *
 * Пять родов решений соответствуют пяти местам, где ошибаются:
 *
 *  • `need-more-data` — «не значимо» при мощности 11%. Эффекта не увидели не
 *    потому, что его нет, а потому, что дизайн его увидеть не мог. Число —
 *    сколько наблюдений нужно на группу.
 *  • `false-alarm` — значимость есть, но она артефакт ПРОЦЕДУРЫ: тест смотрели
 *    каждый день и остановили на первом «звоночке» (при 30 проверках это даёт
 *    28.1% ложных вместо 5%), либо метрик было двадцать и одна «выстрелила» сама
 *    (вероятность 64.2%). Число — фактическая доля ложных срабатываний.
 *  • `tail-not-mean` — среднее время не изменилось, а p95 вырос в полтора раза.
 *    t-критерий по средним честно говорит «нет эффекта», и это неверный ответ на
 *    вопрос пользователя. Число — во сколько раз изменился p95.
 *  • `ship` / `not-worth-it` — эффект настоящий, и дальше решает экономика:
 *    NPV проверяется на ГРАНИЦАХ интервала эффекта, а не по точечной оценке.
 *
 * ── Почему набор, а не одна задача ────────────────────────────────────────
 *
 * Одиночный инстанс скрывает везение: в Ф31 стратегия «называть только CSL»
 * давала 71% и упала до 0% только на наборе с ГАРАНТИРОВАННЫМ составом. Здесь
 * то же: каждый набор заведомо содержит по одной ситуации каждого рода, поэтому
 * любая одноходовая стратегия («всегда катим», «всегда мало данных», «увидел 20
 * метрик — значит ложная тревога») ломается по построению, а не по удаче.
 * Замер на 200 сидах приведён в `abtest-task.test.ts`.
 *
 * Числовые истины берутся ТОЛЬКО из `@ops/analytic` — механика ничего не считает
 * сама, она спрашивает и сравнивает.
 */
import {
  proportionZTest, sampleSizePerArmProportion, powerProportion,
  peekingTypeIRate, runSequentialTest, familywiseErrorRate, bonferroniAlpha,
  binomialSample, sampleLognormal, compensatedTailScenario, applyTailScenario,
  compareTailAndMean, abBusinessCase, annuityFactor,
  type AbEconomics,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

/** Решение, которое игрок объявляет по отчёту о тесте. */
export type AbDecision =
  /** катим: эффект настоящий и окупается даже на пессимистичной границе */
  | 'ship'
  /** данных не хватило: «не значимо» ≠ «эффекта нет» */
  | 'need-more-data'
  /** «значимость» — артефакт процедуры (подглядывание или множественность) */
  | 'false-alarm'
  /** среднее слепо: решение должен определять хвост */
  | 'tail-not-mean'
  /** эффект настоящий, но внедрение не окупается */
  | 'not-worth-it';

/** Род ситуации — какая именно ловушка стоит в отчёте. */
export type AbKind = 'power' | 'peeking' | 'multiplicity' | 'tail' | 'economics';

/** Допуск на числовой ответ игрока — относительный (Приложение E: analytic ±10%). */
export const ANSWER_TOLERANCE = 0.1;

/** Порог сдачи набора. */
export const PASS_THRESHOLD = 0.8;

/** Уровень значимости, объявленный во всех отчётах набора. */
export const ALPHA = 0.05;

export interface AbSituationBase {
  kind: AbKind;
  /** формулировка задачи (без ответа внутри) */
  question: string;
  /** что именно требуется назвать числом — подпись поля ввода */
  valueLabel: string;
  /** единица измерения числа */
  valueUnit: 'наблюдений на группу' | '%' | 'раз' | '₽';
  /** правильное решение */
  truthDecision: AbDecision;
  /** правильное число */
  truthValue: number;
  /** почему именно так — показывается ПОСЛЕ ответа */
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
    /** прирост, который бизнес считает окупающимся (абсолютный) */
    businessMdeAbs: number;
    /** мощность этого дизайна на этом эффекте — скрытая истина, для объяснения */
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
    /** p-value «выстрелившей» метрики */
    winnerPValue: number;
    /** порог Бонферрони α/m */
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
  /** обе половины сразу */
  correct: boolean;
  reason: string;
}

export interface AbSetVerdict {
  perSituation: AbSituationVerdict[];
  /** доля ситуаций, где верны ОБЕ половины */
  score: number;
  decisionScore: number;
  valueScore: number;
  passed: boolean;
}

/* ═════════════════════════ генерация ситуаций ═════════════════════════ */

function round(x: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}

/**
 * НЕДОСТАТОЧНАЯ МОЩНОСТЬ. Эффект в данных ЕСТЬ (истина известна), но дизайн его
 * увидеть не мог: мощность заведомо ниже 50%. Правильный ответ — не «эффекта
 * нет», а «нужно столько-то наблюдений».
 *
 * Ситуация принимается ТОЛЬКО если замер подтвердил оба условия порознь:
 * тест не значим И мощность действительно низкая. Проверять их вместе нельзя:
 * при нарушении обоих второе условие не исполнилось бы ни разу.
 */
function powerSituation(rng: () => number): PowerSituation | null {
  const p0 = round(0.03 + rng() * 0.09, 4);
  const businessRel = 0.08 + rng() * 0.10; // бизнес хочет ловить +8..18% относительных
  // MDE округляется до той точности, с какой он ПОКАЗАН в условии: иначе игрок,
  // считающий по видимым числам, промахивается мимо ответа не по своей вине
  const mdeAbs = round(p0 * businessRel, 4);
  const trueRel = businessRel * (0.8 + rng() * 0.5);
  const p1 = p0 * (1 + trueRel);
  const nPerArm = 600 + Math.floor(rng() * 1400);

  const actualPower = powerProportion(p0, p1, nPerArm, ALPHA);
  if (!(actualPower < 0.5)) return null; // конъюнкт 1: дизайн действительно слеп

  const xc = binomialSample(nPerArm, p0, rng);
  const xt = binomialSample(nPerArm, p1, rng);
  const t = proportionZTest(xc, nPerArm, xt, nPerArm, ALPHA);
  if (t.significant) return null; // конъюнкт 2: отчёт действительно «не значим»

  // База берётся НАБЛЮДЁННАЯ, а не «истинная»: игрок видит отчёт, а не природу,
  // и обязан уметь ответить по тому, что показано. Иначе эталон был бы недостижим.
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
 * ПОДГЛЯДЫВАНИЕ. Истина: эффекта НЕТ вовсе (A/A). Тест смотрели каждый день и
 * остановили в тот день, когда впервые стало значимо. Значимость настоящая по
 * форме и пустая по сути.
 *
 * Путь строится честной последовательной симуляцией: если за все проверки порог
 * не перешли — ситуации нет, пробуем снова. Никакой «подрисовки» p-value.
 */
function peekingSituation(rng: () => number): PeekingSituation | null {
  const looks = [14, 21, 30, 45, 60][Math.floor(rng() * 5)]!;
  const run = runSequentialTest(looks, 0, rng, ALPHA);
  if (run.stoppedAt === null) return null;

  const dailyPerArm = 200 + Math.floor(rng() * 500);
  const nPerArm = dailyPerArm * run.stoppedAt;
  const p0 = round(0.04 + rng() * 0.08, 4);
  // счётчики восстанавливаются из статистики остановки, а p-value затем
  // ПЕРЕСЧИТЫВАЕТСЯ ядром по этим счётчикам — показанное число согласовано с
  // показанными данными, а не приписано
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
 * МНОЖЕСТВЕННОСТЬ. Смотрели m метрик, одна «выстрелила».
 *
 * Два исхода, и оба обязаны встречаться, иначе эвристика «много метрик → ложная
 * тревога» проходила бы механику, не понимая её:
 *  • p попало между α/m и α → находка не переживает поправку → `false-alarm`;
 *  • p ниже α/m → переживает даже Бонферрони → находка настоящая, `ship`.
 * Число спрашивается одно и то же — вероятность хотя бы одной ложной среди m.
 */
function multiplicitySituation(rng: () => number, wantSurvives: boolean): MultiplicitySituation {
  const m = 8 + Math.floor(rng() * 23); // 8..30 метрик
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
 * ХВОСТ ПРОТИВ СРЕДНЕГО. Изменение непропорционально: тело распределения стало
 * быстрее, а доля «промахов» получила фиксированную добавку. Среднее при этом
 * не двигается ВООБЩЕ (по построению сценария), медиана улучшается, p95 растёт.
 *
 * Ситуация принимается только если ЗАМЕР подтвердил ОБА условия ПОРОЗНЬ:
 * критерий по средним молчит И интервал отношения p95 не накрывает единицу.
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

  if (r.meanSaysChange) return null; // конъюнкт 1: среднее действительно молчит
  if (!r.tailSaysChange) return null; // конъюнкт 2: хвост действительно говорит
  if (!(r.p95RatioCi.lo > 1)) return null; // и говорит именно про УХУДШЕНИЕ
  if (!(r.p95Ratio > 1.15)) return null; // и это не «статистически заметные 2%»
  // среднее должно быть видимо НЕПОДВИЖНЫМ, а не просто «незначимым»: при cv≈2
  // выборочное среднее скачет на десятки процентов, и отчёт, где оно уехало на
  // 30%, читался бы как «стало хуже вообще всё», а урок в другом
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
 * ЗНАЧИМО ≠ ВЫГОДНО. Эффект настоящий и тест хорошо спроектирован; всё решает
 * экономика, причём на ГРАНИЦАХ интервала эффекта, а не по точечной оценке.
 *
 * Стоимость внедрения подбирается ОТ безубыточности так, чтобы род ситуации был
 * гарантирован ценами, а не подгонкой ответа; сам вердикт затем берётся у ядра
 * `abBusinessCase`, а не приписывается. Если ядро с нашей задумкой не согласилось
 * (вышел `inconclusive`) — ситуация отбрасывается.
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
  if (!(t.diffCi.lo > 0)) return null; // интервал эффекта целиком положителен

  const visitorsPerPeriod = 20000 + Math.floor(rng() * 60000);
  const revenuePerConversion = round(30 + rng() * 400, 2);
  const costPerPeriod = Math.round(1000 + rng() * 9000);
  const horizonPeriods = 12 + Math.floor(rng() * 24);
  const discountRate = round(0.005 + rng() * 0.015, 4);
  const af = annuityFactor(discountRate, horizonPeriods);

  const perPeriod = (lift: number) => lift * visitorsPerPeriod * revenuePerConversion - costPerPeriod;
  // безубыточная стоимость внедрения на нужной границе интервала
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
  // род — РЕЗУЛЬТАТ расчёта ядра, а не наше намерение
  if (wantShip && bc.verdict !== 'ship') return null;
  if (!wantShip && bc.verdict !== 'no-ship') return null;
  // и число не должно лежать на волоске от нуля — иначе допуск 10% бессмыслен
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

/* ═════════════════════════ набор ═════════════════════════ */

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
 * Набор с ГАРАНТИРОВАННЫМ составом.
 *
 * Обязательные шесть слотов покрывают все пять решений: недостаточная мощность,
 * подглядывание, множественность, хвост, «катим» и «не окупается». Сверх шести
 * добавляются случайные слоты — чтобы кратности не были известны заранее и
 * набор нельзя было сдать арифметикой «одного каждого рода».
 *
 * Порядок перемешивается тем же ГСЧ: при жёстком порядке последовательность
 * верных решений была бы одна и та же на всех сидах, её можно было бы выучить
 * и сдавать набор, ничего не считая (ровно этот чит замер поймал в Ф45).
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

  // Фишер–Йетс: состав сохраняется, порядок непредсказуем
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
    // если род не удался — слот пропускается, и это ВИДНО через
    // `describeSetComposition().guaranteed`, а не заметается под ковёр
    if (made !== null) out.push(made);
  }
  return out;
}

export interface AbSetComposition {
  kinds: Record<AbKind, number>;
  decisions: Record<AbDecision, number>;
  /** все пять решений представлены — набор не проходится одной стратегией */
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

/* ═════════════════════════ проверка ═════════════════════════ */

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
