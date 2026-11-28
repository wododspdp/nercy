/**
 * The mechanic "The price of a single lens".
 *
 * The four interdisciplinary cores are computable, but a person does not get to work through them.
 * This mechanic makes the junction of disciplines the subject of a decision rather than an illustration.
 *
 * ── Why the question is posed this way ────────────────────────────────────
 *
 * The obvious formulation "give the optimal answer" DOES NOT WORK: the optimum always comes from
 * the money lens, so the strategy "always compute money" would be right in
 * 100% of cases and the mechanic would not tell understanding from rote learning.
 *
 * So something else is asked: **which SIMPLEST discipline is
 * enough here.** The engineering rule "keep losses below a threshold" is not a superstition — it
 * is optimal at a certain price ratio (measured: a 0.06% loss at a slot price
 * of ≈0.02) and catastrophic at another (154% with expensive slots, 275% with
 * expensive waiting — two independent channels). Telling these cases apart is
 * the subject.
 *
 * Hence both dumb strategies break by construction:
 *  • "always money" — the number is right, but the lens is not the minimal one where
 *    a simple rule was enough: computing the economics when an engineering threshold suffices
 *    is also a mistake, just an expensive one in time rather than in money;
 *  • "always the simple rule" — the number is wrong where the rule is not enough.
 * A set with a GUARANTEED composition (at least one situation of each kind) makes
 * the failure of both strategies inevitable rather than probable: a single instance hides
 * luck — in an earlier mechanic the strategy "always name only CSL" scored 71% and fell to 0%
 * only on a set.
 */
import {
  bufferThreeWays, bufferProfit, capacityByQueueing, capacityByMoney,
  variabilityThreeWays,
  type BufferPrices, type BufferSystem,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

/** The discipline by which the player declares the decision. */
export type Optic = 'queueing' | 'inventory' | 'spc' | 'money';

/** Tolerance within which the simple lens counts as ENOUGH, % of the optimum. */
export const ENOUGH_TOLERANCE_PCT = 5;

/** Tolerance on the player's numeric answer (analytic ±10%). */
export const ANSWER_TOLERANCE = 0.1;

export interface BufferSituation {
  kind: 'buffer';
  sys: BufferSystem;
  prices: BufferPrices;
  /** the question to the player: how many capacity places to keep */
  question: string;
  /** answer of the simple (engineering) lens */
  simpleAnswer: number;
  /** answer of the money lens — the optimum */
  optimum: number;
  /** what the simple lens would have cost, % of the optimum */
  costOfSimplePct: number;
  /** whether the simple lens is enough */
  simpleIsEnough: boolean;
  /** the minimal sufficient discipline */
  minimalOptic: Optic;
}

export interface VariabilitySituation {
  kind: 'variability';
  process: Parameters<typeof variabilityThreeWays>[0];
  prices: Parameters<typeof variabilityThreeWays>[1];
  question: string;
  /** answer of the SPC lens: 1 = intervene, 0 = tolerate */
  simpleAnswer: number;
  optimum: number;
  costOfSimplePct: number;
  simpleIsEnough: boolean;
  minimalOptic: Optic;
}

export type OpticsSituation = BufferSituation | VariabilitySituation;

export interface OpticsAnswer {
  /** by which discipline the player declared the decision */
  optic: Optic;
  /** the player's number */
  value: number;
}

export interface SituationVerdict {
  situation: OpticsSituation;
  answer: OpticsAnswer;
  /** whether the MINIMAL sufficient discipline was declared */
  opticCorrect: boolean;
  /** whether the number is within tolerance of the optimum */
  valueCorrect: boolean;
  /** both halves at once */
  correct: boolean;
  /** what the player's answer would have cost, % of the optimum */
  costPaidPct: number;
  /** explanation — what exactly the player missed */
  reason: string;
}

export interface OpticsSetVerdict {
  perSituation: SituationVerdict[];
  /** share of situations where BOTH halves are right */
  score: number;
  /** share where the discipline is right */
  opticScore: number;
  /** share where the number is right */
  valueScore: number;
  /** total overpayment over the set, % */
  totalCostPct: number;
  passed: boolean;
}

/**
 * Pass threshold of a set. At 0.8 and a set of 6 a regexp strategy passed
 * every fifth set. With 8 situations and 0.85, 7 of 8 are needed — the residual
 * correlation of price with kind (it is PHYSICAL: an expensive slot really does more often
 * require economics) no longer yields a passing score.
 */
export const PASS_THRESHOLD = 0.85;

/* ───────────────── situation generation ───────────────── */

function bufferSituation(rng: () => number, wantSimpleEnough: boolean): BufferSituation {
  // utilization and servers always vary — otherwise the set is recognized by its numbers
  const c = 1 + Math.floor(rng() * 3);
  const rho = 0.7 + rng() * 0.22;
  const mu = 1;
  const lambda = Number((rho * c * mu).toFixed(3));

  /*
   * The first version took prices from NON-OVERLAPPING
   * ranges for "the simple one is enough" and "it is not" (slot 0.004…0.016 versus
   * 0.25…0.55, penalty 30…50 versus 4…8). Any of the three markers could be read from the task
   * text by a regular expression, and the strategy "a threshold on the slot price + the right
   * number" passed 100% of sets without computing anything.
   *
   * Now prices come from ONE overlapping pool, and the kind of a situation
   * is determined by the COMBINATION (slot × waiting × penalty × utilization), which cannot be
   * recovered from a single number. The needed kind is obtained by selection — but the selection goes
   * by measurement, and the marginal price distributions of both kinds overlap.
   * This is checked by an overlap test, not promised.
   */
  const logUniform = (lo: number, hi: number): number =>
    Math.exp(Math.log(lo) + rng() * (Math.log(hi) - Math.log(lo)));

  const prices: BufferPrices = {
    revenuePerUnit: 6 + rng() * 10,
    costPerBufferSlot: logUniform(0.004, 0.55),
    lostPenalty: 3 + rng() * 47,
    costOfDelayPerUnitTime: logUniform(0.004, 2),
    costPerServer: 1 + rng() * 3,
  };
  void wantSimpleEnough; // the kind is set by selection in generateOpticsSet, not by prices

  const sys: BufferSystem = { lambda, mu, c, lossTarget: 0.01, serviceTarget: 0.95, maxK: 90 };
  const v = bufferThreeWays(sys, prices);
  const simple = capacityByQueueing(sys);
  const optimum = capacityByMoney(sys, prices);
  const costPct = v.costOfQueueingLens ?? Infinity;
  const enough = costPct <= ENOUGH_TOLERANCE_PCT;

  return {
    kind: 'buffer',
    sys,
    prices,
    /*
     * The statement used to lack revenuePerUnit, costPerServer and the
     * thresholds, and without them the money optimum cannot be computed — the task was unsolvable from
     * what was shown, and the "proof of solvability" relied on reading the answer from the model.
     * Now the text holds ALL parameters that any of the three answers depends on.
     */
    question:
      `Узел: ${c} прибор(ов), λ=${lambda}, μ=${mu} (время обслуживания 1/μ). `
      + `Цены за такт: место в буфере ${prices.costPerBufferSlot.toFixed(3)}, `
      + `ожидание ${prices.costOfDelayPerUnitTime.toFixed(3)} с КАЖДОЙ заявки в системе, `
      + `прибор ${prices.costPerServer.toFixed(2)}. За обслуженную заявку выручка `
      + `${prices.revenuePerUnit.toFixed(2)}, за отказ штраф ${prices.lostPenalty.toFixed(1)}. `
      + `Инженерное требование: потери ≤ ${(sys.lossTarget * 100).toFixed(0)}%. `
      + `Складское требование: уровень сервиса ${(sys.serviceTarget * 100).toFixed(0)}%. `
      + 'Сколько мест ёмкости K (приборы + очередь) держать?',
    simpleAnswer: simple ?? Infinity,
    optimum,
    costOfSimplePct: costPct,
    simpleIsEnough: enough,
    minimalOptic: enough ? 'queueing' : 'money',
  };
}

function variabilitySituation(rng: () => number, wantSimpleEnough: boolean): VariabilitySituation {
  // utilization is set FIRST and λ is derived from it: the reverse order gave
  // ρ ≥ 1, and the core honestly refused to compute a non-stationary system
  const servers = 1 + Math.floor(rng() * 2);
  const meanServiceTime = 0.06 + rng() * 0.04;
  const rho = 0.6 + rng() * 0.3;
  const lambda = (rho * servers) / meanServiceTime;

  /*
   * The SPC lens ("signal → intervene") is right where special causes are frequent and
   * a stop is cheap, and wrong where signals are almost always false. The boundary
   * is set by the frequency of causes against the chart's ARL, not by the size of the shift.
   */
  const process = {
    lambda,
    meanServiceTime,
    servers,
    cvArrivalBase: 1,
    cvArrivalNow: 1,
    cvServiceBase: 1,
    cvServiceNow: 1.2 + rng() * 0.8,
  };
  // the same principle as for the buffer: one overlapping pool, the kind comes from the combination
  const logU = (lo: number, hi: number): number =>
    Math.exp(Math.log(lo) + rng() * (Math.log(hi) - Math.log(lo)));
  const prices = {
    costOfDelayPerUnitTime: 40 + rng() * 200,
    stopCost: logU(150, 5000),
    horizon: 20 + rng() * 80,
    fixProbability: 0.75 + rng() * 0.24,
    specialCauseRate: logU(0.0003, 0.05),
    arl0: 91.5,
  };
  void wantSimpleEnough;

  const v = variabilityThreeWays(process, prices);
  const spcSaysStop = v.bySpc.action === 'stop';
  const moneySaysStop = v.byMoney.action === 'stop';
  const costPct = Number.isFinite(v.regretSpcPct) ? v.regretSpcPct : Infinity;
  const enough = costPct <= ENOUGH_TOLERANCE_PCT;

  return {
    kind: 'variability',
    process,
    prices,
    // without λ, the number of servers, the frequency of special causes and the ARL the decision
    // cannot be computed — the text must contain them
    question:
      `Поток λ=${lambda.toFixed(2)}, ${servers} прибор(ов), время обслуживания `
      + `${meanServiceTime.toFixed(3)} (загрузка ${(lambda * meanServiceTime / servers).toFixed(2)}). `
      + `Карта дала сигнал: разброс обслуживания вырос с ${process.cvServiceBase.toFixed(2)} `
      + `до ${process.cvServiceNow.toFixed(2)}. Остановка стоит ${prices.stopCost.toFixed(0)} `
      + `и чинит причину с вероятностью ${(prices.fixProbability * 100).toFixed(0)}%; `
      + `ожидание ${prices.costOfDelayPerUnitTime.toFixed(0)} за единицу времени с каждой заявки; `
      + `горизонт до следующей проверки ${prices.horizon.toFixed(0)}. `
      + `Особые причины случаются в ${(prices.specialCauseRate * 100).toFixed(2)}% наблюдений, `
      + `ARL карты на стабильном процессе ${prices.arl0}. `
      + 'Останавливать процесс (1) или терпеть (0)?',
    simpleAnswer: spcSaysStop ? 1 : 0,
    optimum: moneySaysStop ? 1 : 0,
    costOfSimplePct: costPct,
    simpleIsEnough: enough,
    minimalOptic: enough ? 'spc' : 'money',
  };
}

/**
 * A set with a GUARANTEED composition: it certainly contains both situations where the simple
 * lens is enough and situations where it is ruinous. Without this guarantee a set
 * would sometimes be homogeneous, and a single-discipline strategy would pass
 * it entirely — exactly the luck a single instance hides.
 *
 * The composition is checked, not assumed: if a generated situation did not
 * fall into the needed kind (prices are an input, sufficiency is the RESULT of a measurement),
 * the attempt is repeated with another RNG draw.
 */
export function generateOpticsSet(seed: number, n = 8): OpticsSituation[] {
  const rng = mulberry32(seed);
  const out: OpticsSituation[] = [];

  /*
   * The composition plan is SHUFFLED, and the share of "the simple one is enough" floats.
   *
   * A measurement caught a cheat here in the first version: with a rigid plan
   * (`i % 2`, `i % 4 < 2`) the sequence of correct disciplines was always the
   * same — queueing, spc, money, money, queueing, spc. It could be memorized and
   * a set passed without computing anything: the strategy "the number is right, the discipline follows
   * the cycle" passed 50% of sets with a mean score of 41.7%. The order and the proportion
   * must depend on the seed, otherwise the anti-cheat relies on the player's ignorance.
   */
  const enoughCount = 2 + Math.floor(rng() * (n - 3)); // from 2 to n−2 inclusive
  const plan: Array<{ kind: 'buffer' | 'variability'; enough: boolean }> = [];
  for (let i = 0; i < n; i++) {
    plan.push({ kind: i % 2 === 0 ? 'buffer' : 'variability', enough: i < enoughCount });
  }
  // Fisher–Yates on the same RNG: the composition is preserved, the order is unpredictable
  for (let i = plan.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = plan[i]!;
    plan[i] = plan[j]!;
    plan[j] = t;
  }

  for (const p of plan) {
    let made: OpticsSituation | null = null;
    for (let attempt = 0; attempt < 60 && made === null; attempt++) {
      const s = p.kind === 'buffer'
        ? bufferSituation(rng, p.enough)
        : variabilitySituation(rng, p.enough);
      // the kind of sufficiency is the result of a MEASUREMENT, not of our intentions
      if (s.simpleIsEnough === p.enough) made = s;
    }
    // if the kind was not obtained in 60 attempts — take what came out, but then the composition
    // is not guaranteed, and the caller sees this through `describeSetComposition`
    if (made === null) {
      made = p.kind === 'buffer' ? bufferSituation(rng, p.enough) : variabilitySituation(rng, p.enough);
    }
    out.push(made);
  }
  return out;
}

/** Composition of a set: how many situations of each kind actually came out. */
export function describeSetComposition(set: OpticsSituation[]): {
  simpleEnough: number;
  needsMoney: number;
  kinds: Record<string, number>;
  guaranteed: boolean;
} {
  let simpleEnough = 0;
  const kinds: Record<string, number> = {};
  for (const s of set) {
    if (s.simpleIsEnough) simpleEnough++;
    kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
  }
  return {
    simpleEnough,
    needsMoney: set.length - simpleEnough,
    kinds,
    guaranteed: simpleEnough > 0 && simpleEnough < set.length,
  };
}

/* ───────────────── grading ───────────────── */

function valueWithinTolerance(given: number, truth: number): boolean {
  if (!Number.isFinite(given) || !Number.isFinite(truth)) return false;
  // discrete answers (stop/tolerate) are compared exactly: "0.5" is not an answer
  if (truth === 0 || truth === 1) return given === truth;
  return Math.abs(given - truth) <= ANSWER_TOLERANCE * Math.abs(truth);
}

/** What the player's answer would have cost — in percent of the optimum. */
export function costOfAnswerPct(s: OpticsSituation, value: number): number {
  if (s.kind === 'buffer') {
    if (!Number.isFinite(value)) return Infinity;
    const K = Math.max(s.sys.c, Math.round(value));
    // profit at THE PLAYER'S capacity — by a direct call of the core. The first version took it
    // from `bufferThreeWays` with a truncated range, which is the MAXIMUM profit at
    // capacity ≤ K, not the profit AT K: the answer "put 90 places" would get
    // the score of the optimal answer.
    const best = bufferThreeWays(s.sys, s.prices).byMoney.profit;
    const profitAtK = bufferProfit(s.sys, K, s.prices);
    return Math.abs(best) > 0 ? ((best - profitAtK) / Math.abs(best)) * 100 : Infinity;
  }
  // variability: the answer is discrete, the price of a mistake = the regret of the wrong action
  const v = variabilityThreeWays(s.process, s.prices);
  const chose = value === 1 ? 'stop' : 'tolerate';
  if (chose === v.byMoney.action) return 0;
  return Number.isFinite(v.regretSpcPct) ? Math.abs(v.regretSpcPct) : Infinity;
}

/**
 * The answer a SPECIFIC discipline gives. An earlier version had
 * inverted incentives: the interface asked "give the answer of the simple discipline", while the grader
 * always compared with the money optimum — an honest player who named the right
 * discipline and gave ITS answer got 67% and failed, while a player who
 * read the price threshold from the text and answered with the optimum got 100%.
 *
 * Now the number is compared with the answer of the DECLARED discipline: whoever says "queueing
 * calculation" must give its number, whoever says "economic calculation" — its number.
 * The instruction and the check agree.
 */
export function answerOfOptic(s: OpticsSituation, optic: Optic): number | null {
  if (s.kind === 'buffer') {
    if (optic === 'queueing') return s.simpleAnswer;
    if (optic === 'money') return s.optimum;
    return null; // inventory and the control chart do not apply to this situation
  }
  if (optic === 'spc') return s.simpleAnswer;
  if (optic === 'money') return s.optimum;
  return null;
}

export function gradeOpticsSet(set: OpticsSituation[], answers: OpticsAnswer[]): OpticsSetVerdict {
  const per: SituationVerdict[] = set.map((s, i) => {
    const a = answers[i] ?? { optic: 'money' as Optic, value: NaN };
    const opticCorrect = a.optic === s.minimalOptic;
    // the number is compared with the answer of the DECLARED discipline, not always with the optimum
    const expected = answerOfOptic(s, a.optic);
    const valueCorrect = expected !== null && valueWithinTolerance(a.value, expected);
    const costPaidPct = costOfAnswerPct(s, a.value);

    let reason: string;
    if (opticCorrect && valueCorrect) {
      reason = s.simpleIsEnough
        ? `Верно: здесь простого правила достаточно (переплата ${s.costOfSimplePct.toFixed(1)}%).`
        : `Верно: простое правило разорило бы на ${s.costOfSimplePct.toFixed(0)}%.`;
    } else if (!valueCorrect && !opticCorrect) {
      reason = `Не та дисциплина и не то число: нужен ${labelOf(s.minimalOptic)}, ответ ${fmt(s.optimum)}.`;
    } else if (!valueCorrect) {
      reason = `Дисциплина названа верно, но число не то: ${fmt(s.optimum)}.`;
    } else {
      reason = s.simpleIsEnough
        ? `Число верное, но дисциплина избыточна: здесь хватало простого правила `
          + `(его переплата ${s.costOfSimplePct.toFixed(1)}%).`
        : `Число верное, но простое правило здесь НЕ работает: оно теряет `
          + `${s.costOfSimplePct.toFixed(0)}%.`;
    }

    return { situation: s, answer: a, opticCorrect, valueCorrect, correct: opticCorrect && valueCorrect, costPaidPct, reason };
  });

  const n = per.length || 1;
  const score = per.filter((p) => p.correct).length / n;
  const finiteCosts = per.map((p) => p.costPaidPct).filter((c) => Number.isFinite(c));
  return {
    perSituation: per,
    score,
    opticScore: per.filter((p) => p.opticCorrect).length / n,
    valueScore: per.filter((p) => p.valueCorrect).length / n,
    totalCostPct: finiteCosts.reduce((a, b) => a + b, 0),
    passed: score >= PASS_THRESHOLD,
  };
}

function labelOf(o: Optic): string {
  return o === 'queueing' ? 'расчёт очередей'
    : o === 'inventory' ? 'расчёт запасов'
      : o === 'spc' ? 'правило контрольной карты'
        : 'экономический расчёт';
}

function fmt(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}
