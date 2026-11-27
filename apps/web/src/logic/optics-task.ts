/**
 * Ф45 — механика «Цена одной оптики».
 *
 * Четыре междисциплинарных ядра (Ф44) вычислимы, но человек их не проходит.
 * Эта механика делает стык предметом решения, а не иллюстрацией.
 *
 * ── Почему вопрос поставлен именно так ────────────────────────────────────
 *
 * Очевидная постановка «дай оптимальный ответ» НЕ РАБОТАЕТ: оптимум всегда даёт
 * денежная оптика, поэтому стратегия «всегда считай деньги» была бы верна в
 * 100% случаев и механика не различала бы понимание и зубрёжку.
 *
 * Поэтому спрашивается другое: **какой САМОЙ ПРОСТОЙ дисциплины здесь
 * достаточно.** Инженерное правило «держи потери ниже порога» не суеверие — оно
 * оптимально при определённом соотношении цен (замер Ф44: потеря 0.06% при цене
 * слота ≈0.02) и катастрофично при другом (154% при дорогих слотах, 275% при
 * дорогом ожидании — два независимых канала). Уметь отличать эти случаи и есть
 * предмет.
 *
 * Отсюда обе тупые стратегии ломаются по построению:
 *  • «всегда деньги» — число верное, но оптика не минимальная там, где хватало
 *    простого правила: считать экономику, когда достаточно инженерного порога, —
 *    это тоже ошибка, просто дорогая по времени, а не по деньгам;
 *  • «всегда простое правило» — число неверное там, где его не хватает.
 * Набор с ГАРАНТИРОВАННЫМ составом (минимум одна ситуация каждого рода) делает
 * провал обеих стратегий неизбежным, а не вероятным: одиночный инстанс скрывает
 * везение — в Ф31 стратегия «называть только CSL» давала 71% и упала до 0%
 * только на наборе.
 */
import {
  bufferThreeWays, bufferProfit, capacityByQueueing, capacityByMoney,
  variabilityThreeWays,
  type BufferPrices, type BufferSystem,
} from '@ops/analytic';
import { mulberry32 } from '@ops/core';

/** Дисциплина, которой игрок объявляет решение. */
export type Optic = 'queueing' | 'inventory' | 'spc' | 'money';

/** Допуск, внутри которого простая оптика считается ДОСТАТОЧНОЙ, % от оптимума. */
export const ENOUGH_TOLERANCE_PCT = 5;

/** Допуск на числовой ответ игрока (Приложение E: analytic ±10%). */
export const ANSWER_TOLERANCE = 0.1;

export interface BufferSituation {
  kind: 'buffer';
  sys: BufferSystem;
  prices: BufferPrices;
  /** вопрос игроку: сколько мест ёмкости держать */
  question: string;
  /** ответ простой (инженерной) оптики */
  simpleAnswer: number;
  /** ответ денежной оптики — оптимум */
  optimum: number;
  /** во сколько обошлась бы простая оптика, % от оптимума */
  costOfSimplePct: number;
  /** достаточно ли простой оптики */
  simpleIsEnough: boolean;
  /** минимально достаточная дисциплина */
  minimalOptic: Optic;
}

export interface VariabilitySituation {
  kind: 'variability';
  process: Parameters<typeof variabilityThreeWays>[0];
  prices: Parameters<typeof variabilityThreeWays>[1];
  question: string;
  /** ответ SPC-оптики: 1 = вмешаться, 0 = терпеть */
  simpleAnswer: number;
  optimum: number;
  costOfSimplePct: number;
  simpleIsEnough: boolean;
  minimalOptic: Optic;
}

export type OpticsSituation = BufferSituation | VariabilitySituation;

export interface OpticsAnswer {
  /** какой дисциплиной игрок объявил решение */
  optic: Optic;
  /** его число */
  value: number;
}

export interface SituationVerdict {
  situation: OpticsSituation;
  answer: OpticsAnswer;
  /** объявлена ли МИНИМАЛЬНО достаточная дисциплина */
  opticCorrect: boolean;
  /** попало ли число в допуск от оптимума */
  valueCorrect: boolean;
  /** обе половины сразу */
  correct: boolean;
  /** во что обошёлся бы его ответ, % от оптимума */
  costPaidPct: number;
  /** объяснение — что именно он упустил */
  reason: string;
}

export interface OpticsSetVerdict {
  perSituation: SituationVerdict[];
  /** доля ситуаций, где верны ОБЕ половины */
  score: number;
  /** доля, где верна дисциплина */
  opticScore: number;
  /** доля, где верно число */
  valueScore: number;
  /** суммарная переплата по набору, % */
  totalCostPct: number;
  passed: boolean;
}

/** Порог сдачи набора. */
/**
 * Порог сдачи. Ревью Ф45: при 0.8 и наборе из 6 регэксп-стратегия сдавала
 * каждый пятый набор. При 8 ситуациях и 0.85 нужно 7 из 8 — остаточная
 * корреляция цены с родом (она ФИЗИЧЕСКАЯ: дорогой слот действительно чаще
 * требует экономики) перестаёт давать проходной балл.
 */
export const PASS_THRESHOLD = 0.85;

/* ───────────────── генерация ситуаций ───────────────── */

function bufferSituation(rng: () => number, wantSimpleEnough: boolean): BufferSituation {
  // загрузка и приборы варьируются всегда — иначе набор узнаётся по числам
  const c = 1 + Math.floor(rng() * 3);
  const rho = 0.7 + rng() * 0.22;
  const mu = 1;
  const lambda = Number((rho * c * mu).toFixed(3));

  /*
   * Ревью Ф45 (BLOCKER-1): первая редакция брала цены из НЕПЕРЕСЕКАЮЩИХСЯ
   * диапазонов для «хватает простого» и «не хватает» (слот 0.004…0.016 против
   * 0.25…0.55, штраф 30…50 против 4…8). Любой из трёх маркеров читался из текста
   * задачи регулярным выражением, и стратегия «порог по цене слота + верное
   * число» сдавала 100% наборов, не считая ничего.
   *
   * Теперь цены берутся из ОДНОГО пересекающегося пула, а род ситуации
   * определяется КОМБИНАЦИЕЙ (слот × ожидание × штраф × загрузка), которую по
   * одному числу не восстановить. Нужный род добирается отбором — но отбор идёт
   * по замеру, а маргинальные распределения цен у обоих родов перекрываются.
   * Проверяется тестом на перекрытие, а не обещанием.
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
  void wantSimpleEnough; // род задаётся отбором в generateOpticsSet, не ценами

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
     * Ревью Ф45 (BLOCKER-3): в условии не было revenuePerUnit, costPerServer и
     * порогов, а без них денежный оптимум невычислим — задача была нерешаема по
     * показанному, и «пруф решаемости» держался на чтении ответа из модели.
     * Теперь в тексте ВСЕ параметры, от которых зависит любой из трёх ответов.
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
  // загрузка задаётся ПЕРВОЙ, λ выводится из неё: обратный порядок давал
  // ρ ≥ 1, и ядро честно отказывалось считать нестационарную систему
  const servers = 1 + Math.floor(rng() * 2);
  const meanServiceTime = 0.06 + rng() * 0.04;
  const rho = 0.6 + rng() * 0.3;
  const lambda = (rho * servers) / meanServiceTime;

  /*
   * SPC-оптика («сигнал → вмешаться») права там, где особые причины часты, а
   * остановка дёшева, и неправа там, где сигналы почти всегда ложные. Границу
   * задаёт частота причин против ARL карты, а не сила сдвига.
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
  // тот же принцип, что в буфере: один пересекающийся пул, род — от комбинации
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
    // BLOCKER-3: без λ, числа приборов, частоты особых причин и ARL решение
    // невычислимо — раньше их не было в тексте ни разу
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
 * Набор с ГАРАНТИРОВАННЫМ составом: в нём заведомо есть и ситуации, где простой
 * оптики достаточно, и ситуации, где она разоряет. Без этой гарантии набор
 * иногда оказывался бы однородным, и однодисциплинарная стратегия проходила бы
 * его целиком — ровно то везение, которое скрывает одиночный инстанс.
 *
 * Состав проверяется, а не предполагается: если сгенерированная ситуация не
 * попала в нужный род (цены — вход, а достаточность — РЕЗУЛЬТАТ замера),
 * попытка повторяется с другим бросков ГСЧ.
 */
export function generateOpticsSet(seed: number, n = 8): OpticsSituation[] {
  const rng = mulberry32(seed);
  const out: OpticsSituation[] = [];

  /*
   * План состава ПЕРЕМЕШИВАЕТСЯ, и доля «хватает простого» плавает.
   *
   * Замер поймал здесь чит в первой редакции: при жёстком плане
   * (`i % 2`, `i % 4 < 2`) последовательность верных дисциплин всегда была одна
   * и та же — queueing, spc, money, money, queueing, spc. Её можно выучить и
   * сдавать набор, не считая ничего: стратегия «число верно, дисциплина по
   * циклу» сдавала 50% наборов при среднем балле 41.7%. Порядок и пропорция
   * обязаны зависеть от seed, иначе анти-чит держится на незнании игрока.
   */
  const enoughCount = 2 + Math.floor(rng() * (n - 3)); // от 2 до n−2 включительно
  const plan: Array<{ kind: 'buffer' | 'variability'; enough: boolean }> = [];
  for (let i = 0; i < n; i++) {
    plan.push({ kind: i % 2 === 0 ? 'buffer' : 'variability', enough: i < enoughCount });
  }
  // Фишер–Йетс на том же ГСЧ: состав сохраняется, порядок непредсказуем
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
      // род достаточности — результат ЗАМЕРА, а не наших намерений
      if (s.simpleIsEnough === p.enough) made = s;
    }
    // если род не удался за 60 попыток — берём что вышло, но состав тогда
    // не гарантирован, и это видно вызывающему через `describeSetComposition`
    if (made === null) {
      made = p.kind === 'buffer' ? bufferSituation(rng, p.enough) : variabilitySituation(rng, p.enough);
    }
    out.push(made);
  }
  return out;
}

/** Состав набора: сколько ситуаций каждого рода реально получилось. */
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

/* ───────────────── проверка ───────────────── */

function valueWithinTolerance(given: number, truth: number): boolean {
  if (!Number.isFinite(given) || !Number.isFinite(truth)) return false;
  // дискретные ответы (остановить/терпеть) сравниваются точно: «0.5» не ответ
  if (truth === 0 || truth === 1) return given === truth;
  return Math.abs(given - truth) <= ANSWER_TOLERANCE * Math.abs(truth);
}

/** Во что обошёлся бы ответ игрока — в процентах от оптимума. */
export function costOfAnswerPct(s: OpticsSituation, value: number): number {
  if (s.kind === 'buffer') {
    if (!Number.isFinite(value)) return Infinity;
    const K = Math.max(s.sys.c, Math.round(value));
    // прибыль при ЕГО ёмкости — прямым вызовом ядра. Первая редакция брала её
    // из `bufferThreeWays` с урезанным диапазоном, а это МАКСИМУМ прибыли при
    // ёмкости ≤ K, а не прибыль ПРИ K: ответ «поставь 90 мест» получал бы
    // оценку оптимального ответа.
    const best = bufferThreeWays(s.sys, s.prices).byMoney.profit;
    const profitAtK = bufferProfit(s.sys, K, s.prices);
    return Math.abs(best) > 0 ? ((best - profitAtK) / Math.abs(best)) * 100 : Infinity;
  }
  // вариабельность: ответ дискретный, цена ошибки = сожаление о неверном действии
  const v = variabilityThreeWays(s.process, s.prices);
  const chose = value === 1 ? 'stop' : 'tolerate';
  if (chose === v.byMoney.action) return 0;
  return Number.isFinite(v.regretSpcPct) ? Math.abs(v.regretSpcPct) : Infinity;
}

/**
 * Ответ, который даёт КОНКРЕТНАЯ дисциплина. Ревью Ф45 (BLOCKER-2) вскрыло
 * инверсию стимулов: интерфейс просил «дай ответ простой дисциплины», а грейдер
 * всегда сверял с денежным оптимумом — и честный игрок, назвавший верную
 * дисциплину и давший ЕЁ ответ, получал 67% и не сдавал, тогда как обходчик,
 * читавший порог цены из текста и отвечавший оптимумом, получал 100%.
 *
 * Теперь число сверяется с ответом ОБЪЯВЛЕННОЙ дисциплины: сказал «расчёт
 * очередей» — обязан дать его число, сказал «экономический расчёт» — его.
 * Инструкция и проверка сошлись.
 */
export function answerOfOptic(s: OpticsSituation, optic: Optic): number | null {
  if (s.kind === 'buffer') {
    if (optic === 'queueing') return s.simpleAnswer;
    if (optic === 'money') return s.optimum;
    return null; // запасы и карта к этой ситуации не применимы
  }
  if (optic === 'spc') return s.simpleAnswer;
  if (optic === 'money') return s.optimum;
  return null;
}

export function gradeOpticsSet(set: OpticsSituation[], answers: OpticsAnswer[]): OpticsSetVerdict {
  const per: SituationVerdict[] = set.map((s, i) => {
    const a = answers[i] ?? { optic: 'money' as Optic, value: NaN };
    const opticCorrect = a.optic === s.minimalOptic;
    // число сверяется с ответом ЗАЯВЛЕННОЙ дисциплины, а не всегда с оптимумом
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
