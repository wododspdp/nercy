/**
 * ОЦЕНКА ПОТЕРЬ. Чистые функции, никакого React и никакого хранилища.
 *
 * Главное свойство: строка результата несёт СОМНОЖИТЕЛИ, а не только итог.
 * Экран показывает «40/мес × 12–22% × 20–35% × $1 200 → $1,1–2,2k/мес», и это
 * пересчитывается в голове. Число, которое нельзя проверить, на встрече не
 * работает — его просто не признают своим.
 *
 * Дедупликация (решение владельца): на один узел в сумму идёт ОДИН симптом —
 * самый дорогой по верхней границе. Остальные остаются в разбивке помеченными,
 * чтобы человек видел: его ответ учтён, но деньги не посчитаны дважды.
 */
import {
  CAPACITY,
  CONVERSION,
  hourlyCostIn,
  LEAK_SHARE,
  MANUAL_HOURS_PER_WEEK,
  OVERLAP,
  PAYROLL_COVERAGE,
  RECOVERY,
  REFINED_TOLERANCE,
  RISK_EVENT_SHARE,
  RISK_PROBABILITY,
  STAFF_BASELINE,
  STAFF_SCALING,
  VOLUME_BASELINE_LEADS,
  VOLUME_SCALING,
  WEEKS_PER_MONTH,
  type Currency,
  type LossChannel,
  type Range,
} from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { mappingFor } from '../config/symptom-to-node.js';
import { symptomById } from '../config/symptoms.js';
import { MAX_STEPS, stepForZone, type FirstStep } from '../config/steps.js';
import { nodeById, type ZoneId } from '../config/template-tree.js';
import { addRange, formatMoney, formatPercentRange, isBelowStep, mulRange, roundRange, scaleRange } from './format.js';

export interface ScaleAnswers {
  /** человек в компании */
  employees: number;
  /** заявок в месяц */
  leads: number;
  /** средний чек — уже В ВАЛЮТЕ ПОКАЗА */
  check: number;
  /**
   * Валовая маржа долей единицы: сколько остаётся с заказа после прямых затрат.
   *
   * 🔴 БЕЗ НЕЁ МОДЕЛЬ СЧИТАЛА ВЫРУЧКУ И НАЗЫВАЛА ЕЁ ПОТЕРЯМИ. Сорванная сделка
   * на $1 200 — это не $1 200 из кассы, а недополученная прибыль с неё.
   */
  margin: number;
  currency: Currency;
}

/**
 * УТОЧНЕНИЕ ОТ ЧЕЛОВЕКА. Подставляется вместо типового коэффициента канала.
 *
 * Смысл не в точности как таковой, а в принадлежности числа: пока в формуле
 * стоит «13–20% теряется по типовым данным», это наша оценка его бизнеса. Как
 * только он сказал «у нас теряется примерно 7%», число становится его, и
 * спорить с ним он будет уже не с нами, а с собственной памятью.
 */
export interface Refinement {
  /** доля потока, теряемая на участке (канал leak) */
  share?: number;
  /** часов в неделю на ручную работу (канал time) */
  hoursPerWeek?: number;
  /** сколько раз в ГОД случается событие (канал risk) */
  timesPerYear?: number;
}

export type Refinements = Readonly<Record<string, Refinement>>;

/** Вилка вокруг уточнённого значения: человек помнит, а не выгружает. */
function around(value: number): Range {
  return { low: value * (1 - REFINED_TOLERANCE), high: value * (1 + REFINED_TOLERANCE) };
}

/** Обрезка вилки в границы — вероятность не бывает больше единицы. */
function clampRange(r: Range, min: number, max: number): Range {
  return { low: Math.min(Math.max(r.low, min), max), high: Math.min(Math.max(r.high, min), max) };
}

/**
 * СОМНОЖИТЕЛЬ СТРОКИ — ОДНОВРЕМЕННО ПОДПИСЬ И ЧИСЛО.
 *
 * 🔴 ПЕРЕПИСАНО ПОСЛЕ ДВУХ НЕЗАВИСИМЫХ РЕВЬЮ. Раньше `factors` были ТЕКСТОМ
 * рядом с суммой, а сумма жила отдельной переменной и потом ещё трижды
 * масштабировалась — перекрытием, потолком выручки, общим потолком. Подписи при
 * этом не менялись никогда. Замеры на боевом коде:
 *   • «35 заявок × 13–20% × 22–30% × $1,2k» → перемножается в $1 201–2 520,
 *     а справа стояло «$858–1,8k»;
 *   • «3–5 ч/нед × 4,33 × $10–$15» → $130–325, справа «$4–10». Расхождение 34×;
 *   • две строки с ПОБУКВЕННО одинаковыми множителями показывали $286–714 и
 *     $157–393 — разницу давал невидимый коэффициент перекрытия 0,55.
 *
 * Страница обещает «каждая строка раскладывается на множители — можно
 * пересчитать самому». Пока хоть один множитель невидим, это обещание — ровно
 * та подтасовка, которую скептик и ищет: он проверит первую строку за двадцать
 * секунд и дальше читать не станет.
 *
 * Теперь `mul` — число, а `amount` строки ВЫВОДИТСЯ произведением. Ни одно
 * масштабирование не может пройти мимо экрана: чтобы изменить сумму, надо
 * добавить видимый множитель. Замок — `factors.test.ts`, прогон по всей сетке
 * пресетов × всем симптомам: `|Π(mul) − amount| / amount < 1e-9`.
 */
export interface Factor {
  label: string;
  value: string;
  /** числовой множитель: произведение ВСЕХ множителей строки = `amount` */
  mul: Range;
  /**
   * Участвует ли множитель в подсчёте ЧАСОВ (канал `time`).
   * Часы — произведение только `hourly`-множителей: ставка часа и доля
   * реализуемости переводят часы в деньги, но количества работы не меняют.
   */
  hourly?: boolean;
}

const scalar = (v: number): Range => ({ low: v, high: v });

/** Произведение множителей. `only` отбирает подмножество (часы). */
function productOf(factors: readonly Factor[], only?: (f: Factor) => boolean): Range {
  let acc: Range = { low: 1, high: 1 };
  for (const f of factors) if (!only || only(f)) acc = mulRange(acc, f.mul);
  return acc;
}

const isHourly = (f: Factor): boolean => f.hourly === true;

/**
 * ЕДИНСТВЕННЫЙ СПОСОБ ИЗМЕНИТЬ СУММУ СТРОКИ — добавить ВИДИМЫЙ множитель.
 *
 * Перекрытие и потолки проходят только через эту функцию, поэтому невидимого
 * масштабирования в модели больше нет конструктивно, а не по договорённости.
 * `hourly` решает, меняет ли множитель ещё и количество часов: перекрытие и
 * предел рабочего времени — да (это те же часы), пределы по прибыли — нет
 * (выручка не влияет на то, сколько человек работает руками).
 */
function applyFactor(line: LossLine, label: string, k: number, hourly: boolean): void {
  if (k >= 1) return;
  line.factors.push({ label, value: fmtMul(k), mul: scalar(k), hourly });
  line.amount = productOf(line.factors);
  if (line.channel === 'time') line.hours = productOf(line.factors, isHourly);
}

export interface LossLine {
  symptomId: string;
  nodeId: string;
  zone: ZoneId;
  channel: LossChannel;
  /** название симптома — заголовок строки */
  title: string;
  /** «откуда это число» одним предложением */
  evidence: string;
  /** сомножители по порядку: их произведение и даёт `amount` */
  factors: Factor[];
  /** деньги в месяц, в валюте показа, БЕЗ округления. ВЫВОДИТСЯ из `factors` */
  amount: Range;
  /** часы в месяц — только для канала `time`. ВЫВОДИТСЯ из `hourly`-множителей */
  hours: Range | null;
  /**
   * Верхняя граница доли потока — для каскада перекрытия.
   *
   * 🔴 Раньше доля восстанавливалась обратной арифметикой из суммы
   * (`amount.high / выручка`) и держалась на том, что в строке ровно четыре
   * известных множителя. Появление маржи в формуле сломало бы её МОЛЧА: каскад
   * стал бы считать долей потока величину, уменьшенную на маржу. Храним исходную.
   *
   * Берётся ВЕРХНЯЯ граница, а не середина: каскад по верхней даёт более
   * сильную скидку на двойной счёт, то есть модель ошибается в сторону
   * недооценки. Это осознанный выбор — он же записан в шапке `estimates.ts`.
   */
  shareHigh: number;
  /** true — тот же узел уже посчитан более дорогой строкой */
  absorbed: boolean;
  /** true — коэффициент подставил сам человек, а не типовой справочник */
  refined: boolean;
  /**
   * Сумма по ТИПОВЫМ коэффициентам, без уточнений. Нужна только для порядка
   * строк: сортировка по текущей сумме заставляла строку прыгать из-под пальца
   * сразу после уточнения — человек нажал «3%», и строка ускакала вниз списка.
   */
  baseHigh: number;
}

export interface Estimate {
  /** все строки: и посчитанные, и поглощённые дедупликацией */
  lines: LossLine[];
  /** сумма денег в месяц, неокруглённая */
  money: Range;
  /** сумма денег, округлённая шагом валюты — то, что видит человек */
  moneyRounded: Range;
  /** сумма часов ручного труда в месяц */
  hours: Range;
  currency: Currency;
  /** сколько ответов легло в основу (симптомы + вопросы масштаба) */
  answersUsed: number;
  /**
   * Сколько ОТМЕЧЕННЫХ ПУНКТОВ реально посчитано. Ревью поймало на живом экране:
   * человек отметил семь галочек и прочитал «Оценка по 10 вашим ответам» — семь
   * плюс три вопроса масштаба. Арифметика верная, но читается как накрутка,
   * потому что нигде не объяснена. Теперь на экране называются оба числа.
   */
  symptomsUsed: number;
  /**
   * Сработал ли потолок здравого смысла и по чему именно. Не молчим: срезанная
   * оценка и оценка «как посчиталось» — разные утверждения, и человек вправе
   * знать, что верхняя граница упёрлась в размер его же компании.
   */
  capped: { time: boolean; money: boolean };
  /**
   * Оценка мельче одного шага валюты. Показывать её числом нельзя: округление
   * превратило бы $2,59 в «$100–200». Экран в этом случае говорит «меньше
   * <шаг>», а не выдумывает сумму.
   */
  belowStep: boolean;
  /**
   * Точность оценки: сколько строк посчитано по СВОИМ числам человека.
   * Это и есть смысл повторного прохода — вилка сужается по мере уточнения,
   * и результат перестаёт быть нашей типовой прикидкой.
   */
  precision: {
    refined: number;
    total: number;
    /** во сколько раз верх отличается от низа: 2,4 — типовая, 1,4 — уточнённая */
    spread: number;
  };
}

/**
 * Множитель ручного труда от штата. Ограничен `cap`: линейный рост на большом
 * штате выдаёт числа, в которые владелец не поверит, — а неверие стоит дороже
 * недооценки.
 */
/** Сколько вопросов о масштабе задаётся — входит в «оценка по N ответам». */
export const SCALE_QUESTION_COUNT = SCALE_QUESTIONS.length;

export function staffFactor(employees: number): number {
  const above = Math.max(0, employees - STAFF_BASELINE);
  return Math.min(STAFF_SCALING.cap, 1 + above * STAFF_SCALING.perPersonAboveBaseline);
}

/** Месячная выручка по ответам масштаба. */
export function monthlyRevenue(scale: ScaleAnswers): Range {
  return mulRange({ low: scale.leads, high: scale.leads }, mulRange(CONVERSION, { low: scale.check, high: scale.check }));
}

/**
 * Месячная ВАЛОВАЯ ПРИБЫЛЬ — то, чем меряются и потери, и потолки.
 *
 * Именно она, а не выручка: потерянная сделка забирает из компании прибыль с
 * неё, а не всю сумму счёта — товар по несостоявшемуся заказу не куплен, работа
 * не сделана.
 */
export function monthlyProfit(scale: ScaleAnswers): Range {
  return scaleRange(monthlyRevenue(scale), scale.margin);
}

/**
 * Множитель ручного труда от ОБЪЁМА заказов — для работ «на каждый заказ».
 * Ограничен с обеих сторон: линейная экстраполяция на краях шкалы выдаёт числа,
 * которым не поверят.
 */
export function volumeFactor(leads: number): number {
  const raw = leads / VOLUME_BASELINE_LEADS;
  return Math.min(VOLUME_SCALING.max, Math.max(VOLUME_SCALING.min, raw));
}

/**
 * Минимальный фонд оплаты труда по ответам: штат × часы в месяце × НИЖНЯЯ
 * ставка часа. Нижняя намеренно: гард ловит явное противоречие, а не спорит.
 */
export function minimumPayroll(scale: ScaleAnswers): number {
  return scale.employees * CAPACITY.hoursPerEmployeeMonth * hourlyCostIn(scale.employees, scale.currency).low;
}

export interface Consistency {
  ok: boolean;
  /** верхняя граница месячной валовой прибыли по ответам */
  profitHigh: number;
  /** минимальный фонд оплаты труда по ответам */
  payroll: number;
}

/**
 * Сходятся ли ответы между собой. См. `PAYROLL_COVERAGE`: если валовая прибыль
 * не покрывает даже половины минимального фонда оплаты труда, дальше считать
 * нечего — любая оценка потерь получится больше самой компании.
 */
export function consistencyOf(scale: ScaleAnswers): Consistency {
  const profitHigh = monthlyProfit(scale).high;
  const payroll = minimumPayroll(scale);
  return { ok: profitHigh >= PAYROLL_COVERAGE * payroll, profitHigh, payroll };
}

/**
 * СКОЛЬКО ДЕНЕГ У КОМПАНИИ В МЕСЯЦ ПО ОТВЕТАМ — основа общего среза в
 * `estimate()` и инварианта «итог не больше разумной доли денег компании»
 * (замок в estimate.test.ts).
 *
 * Обычно это валовая прибыль по заявкам. Но когда ответы расходятся (фонд
 * оплаты больше прибыли), команда оплачивается деньгами, которых по заявкам не
 * видно, — и срез по одной прибыли давал множитель до 0,006: «267 часов стоят
 * меньше $100» (аудит 24.09). Тогда основа — минимальный фонд оплаты: он по
 * ответам существует, и часы оплачиваются из него.
 */
export function moneyBase(scale: ScaleAnswers): number {
  const c = consistencyOf(scale);
  return c.ok ? c.profitHigh : Math.max(c.profitHigh, c.payroll);
}

function leakFactors(scale: ScaleAnswers, severity: 1 | 2 | 3, refined?: Refinement): Factor[] {
  // уточнённая доля вытесняет типовую: число становится числом человека
  const share = refined?.share !== undefined ? around(refined.share) : LEAK_SHARE[severity];
  const profitPerDeal = scale.check * scale.margin;
  return [
    { label: 'заявок в месяц', value: String(scale.leads), mul: scalar(scale.leads) },
    { label: 'теряется', value: formatPercentRange(share), mul: share },
    { label: 'доходит до сделки', value: formatPercentRange(CONVERSION), mul: CONVERSION },
    /**
     * 🔴 НЕ «средний чек», А ПРИБЫЛЬ С ЗАКАЗА. Разница видна на экране числом:
     * при чеке $1 200 и марже 40% здесь стоит $480. Это снимает главное
     * возражение опытного владельца — «вы считаете мне оборот и называете его
     * потерями» — до того, как он успеет его произнести.
     */
    {
      label: 'прибыль с заказа',
      value: formatMoney(profitPerDeal, scale.currency),
      mul: scalar(profitPerDeal),
    },
  ];
}

function timeFactors(
  scale: ScaleAnswers,
  severity: 1 | 2 | 3,
  volumeSensitive: boolean,
  refined?: Refinement,
): Factor[] {
  const perWeek =
    refined?.hoursPerWeek !== undefined ? around(refined.hoursPerWeek) : MANUAL_HOURS_PER_WEEK[severity];
  const staff = staffFactor(scale.employees);
  const volume = volumeSensitive ? volumeFactor(scale.leads) : 1;
  /* ставка приходит УЖЕ в валюте показа: у рынка с прописанными ставками курс к
     ней не применяется (см. `hourlyCostIn`) */
  const rate = hourlyCostIn(scale.employees, scale.currency);
  return [
    {
      label: 'часов в неделю',
      value: refined?.hoursPerWeek !== undefined ? String(refined.hoursPerWeek) : `${perWeek.low}–${perWeek.high}`,
      mul: perWeek,
      hourly: true,
    },
    { label: 'недель в месяце', value: String(WEEKS_PER_MONTH).replace('.', ','), mul: scalar(WEEKS_PER_MONTH), hourly: true },
    ...(staff > 1
      ? [{ label: 'на весь штат', value: fmtMul(staff), mul: scalar(staff), hourly: true }]
      : []),
    ...(volume !== 1
      ? [{ label: 'на ваш поток заказов', value: fmtMul(volume), mul: scalar(volume), hourly: true }]
      : []),
    {
      label: 'час работы',
      value: `${formatMoney(rate.low, scale.currency)}–${formatMoney(rate.high, scale.currency)}`,
      mul: rate,
    },
    /**
     * 🔴 КОЭФФИЦИЕНТ РЕАЛИЗУЕМОСТИ — ОТВЕТ НА «ЭТО ЖЕ ЗАРПЛАТА, КОТОРУЮ Я И ТАК
     * ПЛАЧУ». Часы показываются полностью, а в деньги переводится только та их
     * часть, которая реально возвращается в компанию. Множитель видимый: он
     * работает как знак добросовестности расчёта, а не как поправка в подвале.
     */
    { label: 'превращается в деньги', value: formatPercentRange(RECOVERY), mul: RECOVERY },
  ];
}

function riskFactors(scale: ScaleAnswers, severity: 1 | 2 | 3, refined?: Refinement): Factor[] {
  /**
   * Человеку проще вспомнить «сколько раз в год», чем назвать вероятность за
   * месяц. Переводим: 12 раз в год = каждый месяц = 1,0; 3 раза = 0,25.
   *
   * 🔴 ОБРЕЗКА ПОСЛЕ РАЗМЫТИЯ, А НЕ ДО. Было `around(Math.min(1, n/12))`: выбор
   * «каждый месяц» давал `around(1)` и на экран выходила «вероятность в месяц
   * 82–118%». Вероятность больше ста процентов убивает доверие мгновеннее
   * любого спорного коэффициента.
   */
  const prob =
    refined?.timesPerYear !== undefined
      ? clampRange(around(refined.timesPerYear / 12), 0, 1)
      : RISK_PROBABILITY[severity];
  const share = RISK_EVENT_SHARE[severity];
  const profit = monthlyProfit(scale);
  return [
    { label: 'вероятность в месяц', value: formatPercentRange(prob), mul: prob },
    {
      label: 'прибыль в месяц',
      value: `${formatMoney(profit.low, scale.currency)}–${formatMoney(profit.high, scale.currency)}`,
      mul: profit,
    },
    { label: 'во что обходится случай', value: formatPercentRange(share), mul: share },
  ];
}

/** «1,25» → «×1,25»; хвостовые нули убираем — они читаются как ложная точность. */
function fmtMul(value: number): string {
  return value.toFixed(2).replace(/0$/, '').replace(/[.,]$/, '').replace('.', ',');
}

/**
 * Считает оценку по выбранным симптомам.
 *
 * Порядок строк — по убыванию верхней границы: экран открывается самым дорогим,
 * а не первым отмеченным.
 */
/**
 * `lookup` — точка подмены для тестов: дедупликацию «два симптома в один узел»
 * иначе нечем проверить, потому что боевой конфиг таких пар не содержит. Замок
 * на правило важнее, чем чистота сигнатуры: правило переживёт конфиг.
 */
export function estimate(
  symptomIds: readonly string[],
  scale: ScaleAnswers,
  refinements: Refinements = {},
  lookup: (id: string) => ReturnType<typeof mappingFor> = mappingFor,
): Estimate {
  const raw: LossLine[] = [];

  for (const id of symptomIds) {
    const mapping = lookup(id);
    const symptom = symptomById(id);
    const node = mapping ? nodeById(mapping.nodeId) : undefined;
    // симптом без маппинга или с битым узлом молча не исчезает: он не считается,
    // но и не ломает экран — расхождение видно тестом `estimate.test.ts`
    if (!mapping || !symptom || !node) continue;

    const refined = refinements[id];
    const build = (r?: Refinement): Factor[] =>
      mapping.channel === 'leak' ? leakFactors(scale, mapping.severity, r)
      : mapping.channel === 'time' ? timeFactors(scale, mapping.severity, mapping.volumeSensitive === true, r)
      : riskFactors(scale, mapping.severity, r);

    const factors = build(refined);
    // порядок строк фиксируется типовым расчётом — см. `baseHigh`
    const baseHigh = refined ? productOf(build(undefined)).high : productOf(factors).high;
    const share = refined?.share !== undefined ? around(refined.share) : LEAK_SHARE[mapping.severity];

    raw.push({
      symptomId: id,
      nodeId: mapping.nodeId,
      zone: node.zone,
      channel: mapping.channel,
      title: symptom.title,
      evidence: symptom.evidence,
      factors,
      amount: productOf(factors),
      hours: mapping.channel === 'time' ? productOf(factors, isHourly) : null,
      shareHigh: share.high,
      absorbed: false,
      refined: refined !== undefined,
      baseHigh,
    });
  }

  // сортировка по ТИПОВОЙ величине: порядок не должен меняться от уточнения,
  // иначе строка убегает из-под пальца ровно в момент нажатия
  raw.sort((a, b) => b.baseHigh - a.baseHigh);

  // дедупликация max-per-node: первая строка узла (самая дорогая после сортировки)
  // идёт в сумму, последующие помечаются absorbed
  const seenNodes = new Set<string>();
  for (const line of raw) {
    if (seenNodes.has(line.nodeId)) line.absorbed = true;
    else seenNodes.add(line.nodeId);
  }

  /**
   * ПЕРЕКРЫТИЕ: симптомы одной группы описывают одну потерю разными словами.
   *
   * Для потока (`leak`) доли складываются КАСКАДНО — каждая следующая берётся
   * от остатка: `1 − Π(1 − share)`. Замер до правки: три симптома про входящий
   * поток давали до 52% всех заявок, то есть больше половины потока «не доходит
   * до работы» — при том, что выручка в той же модели считается со всего потока.
   *
   * Для труда (`time`) каскад бессмыслен (часы — не остаток), поэтому второй и
   * последующие симптомы группы входят с понижающим коэффициентом.
   *
   * Коэффициент применяется К СТРОКЕ, а не к итогу: только так разбивка на
   * экране продолжает сходиться с числом в шапке.
   */
  const groups = new Map<string, LossLine[]>();
  for (const line of raw) {
    if (line.absorbed) continue;
    const group = lookup(line.symptomId)?.overlapGroup;
    if (!group) continue;
    groups.set(group, [...(groups.get(group) ?? []), line]);
  }
  for (const lines of groups.values()) {
    if (lines.length < 2) continue;
    // самый дорогой идёт первым и остаётся целым — уменьшаются добавки к нему
    lines.sort((a, b) => b.amount.high - a.amount.high);
    if (lines[0]!.channel === 'leak') {
      /**
       * Каскад: первая строка берёт свою долю от полного потока, вторая — от
       * оставшегося, третья — от остатка после двух. Множитель строки — это
       * произведение «остатков» всех предыдущих.
       *
       * 🔴 ДОЛЯ БЕРЁТСЯ ИЗ СТРОКИ (`shareMid`), А НЕ ВОССТАНАВЛИВАЕТСЯ ИЗ СУММЫ.
       * Прежняя обратная арифметика `amount.high / выручка` держалась на том,
       * что в строке ровно четыре известных множителя, — и молча сломалась бы от
       * появления маржи в формуле.
       */
      let остаток = 1;
      for (const line of lines) {
        applyFactor(line, 'остаток потока после строк выше', остаток, false);
        остаток *= Math.max(0, 1 - Math.min(1, line.shareHigh));
      }
    } else {
      lines.forEach((line, i) => {
        if (i === 0) return;
        applyFactor(line, 'уже частично посчитано выше', OVERLAP.timeOverlapFactor, line.channel === 'time');
      });
    }
  }

  const counted = (): LossLine[] => raw.filter((l) => !l.absorbed);
  const sumHigh = (lines: LossLine[], pick: (l: LossLine) => Range | null): number =>
    lines.reduce((acc, l) => acc + (pick(l)?.high ?? 0), 0);

  /**
   * ПОТОЛОК ЁМКОСТИ — СЖИМАЕТ СТРОКИ, А НЕ ИТОГ.
   *
   * 🔴 ПЕРЕПИСАНО ПОСЛЕ РЕВЬЮ. Прежняя версия зажимала только итоговое число, и
   * это давало три лжи сразу (все замерены на живом коде):
   *  1. столбик в разбивке переставал сходиться с шапкой — расхождение до ×52,
   *     а страница ровно это и обещает: «пересчитайте сами»;
   *  2. при `low > ceiling` низ тоже становился потолком, и вилка схлопывалась
   *     в точку — при том что подпись утверждала «ограничена ВЕРХНЯЯ граница»;
   *  3. часы срезались, а деньги за те же часы — нет: на одном экране два
   *     разных количества работы.
   *
   * Теперь коэффициент сжатия применяется к каждой строке, и инвариант
   * «сумма строк = итог» держится при любом раскладе.
   *
   * Каналы ограничиваются РАЗНЫМ: ручной труд упирается в фонд времени, потери
   * потока и рисковые события — в выручку. Считать затраты на труд долей
   * выручки было ошибкой: одна строка «3–5 ч/нед × $10–15» давала итог НИЖЕ
   * самой себя.
   */
  const timeCeiling = scale.employees * CAPACITY.hoursPerEmployeeMonth * CAPACITY.maxShareOfTime;
  const profitCeiling = monthlyProfit(scale).high * CAPACITY.maxShareOfMargin;

  const hoursHigh = sumHigh(counted(), (l) => l.hours);
  const kTime = hoursHigh > timeCeiling && hoursHigh > 0 ? timeCeiling / hoursHigh : 1;
  if (kTime < 1) {
    // деньги канала `time` — это те же часы по ставке, они сжимаются вместе
    for (const line of raw) if (line.hours) applyFactor(line, 'предел рабочего времени', kTime, true);
  }

  const profitHigh = sumHigh(
    counted().filter((l) => l.channel !== 'time'),
    (l) => l.amount,
  );
  const kMoney = profitHigh > profitCeiling && profitHigh > 0 ? profitCeiling / profitHigh : 1;
  if (kMoney < 1) {
    for (const line of raw) {
      if (line.channel === 'time') continue;
      applyFactor(line, 'предел вашей прибыли', kMoney, false);
    }
  }

  /**
   * ОБЩИЙ СРЕЗ: итог всех каналов, включая труд, не больше
   * `maxTotalShareOfMargin` × `moneyBase`. Заведён против «852% выручки» у
   * микро-компании.
   *
   * 🔴 ВОЗВРАЩЁН 24.09 — УДАЛЕНИЕ «КАК ДЕКОРАТИВНОГО» БЫЛО ОШИБКОЙ. Тогда замер
   * показал, что на пресетах срез не связывает ни разу, и мутация «снять его»
   * пережила набор. Вывод «гард ничего не стережёт» оказался неверным: на
   * пресетах инвариант держался ДИСКРЕТНОСТЬЮ СЕТКИ, а не конструкцией. Аудит:
   * максимум на сетке 0,792 при пороге 0,8; вне сетки (₾, 8 человек, 100
   * заявок, маржа 0,15, чек ₾2 987, все симптомы, максимум уточнений) — 0,8025;
   * правка ставки ₽ до 5 человек 600–900 → 600–1000 давала 2 010 превышений,
   * `PAYROLL_COVERAGE` 0,5 → 0,35 — 36 115, и все тесты были зелёными. Урок:
   * гард, не связывающий на пресетах, ещё не декоративный — проверяй вне сетки и
   * под правкой конфига. Замки: сцена вне сетки, где срез связывает ИМЕННО, и
   * «на пресетах срез не связывает» (аварийный тормоз, а не формула ответа).
   *
   * Основа — `moneyBase`, а не прибыль: на расходящихся ответах срез по одной
   * прибыли давал ×0,006 («267 часов дешевле $100»). Отсюда и две подписи:
   * согласованные — «предел вашей прибыли», расходящиеся — «предел размера
   * компании» (основа там — фонд оплаты, а не прибыль).
   *
   * 🔴 ЧАСЫ НЕ ТРОГАЕМ (`hourly: false`). Прежний общий множитель сжимал и часы:
   * замер ревью — семь симптомов про ручной труд давали «5–9 часов», а те же
   * семь плюс ещё семь про поток и риски — «4–9 часов». Человек отмечал БОЛЬШЕ
   * боли и получал МЕНЬШЕ часов. Часы ограничены только фондом времени.
   */
  const totalHigh = sumHigh(counted(), (l) => l.amount);
  const totalCeiling = moneyBase(scale) * CAPACITY.maxTotalShareOfMargin;
  const kTotal = totalHigh > totalCeiling && totalHigh > 0 ? totalCeiling / totalHigh : 1;
  if (kTotal < 1) {
    const label = consistencyOf(scale).ok ? 'предел вашей прибыли' : 'предел размера компании';
    for (const line of raw) applyFactor(line, label, kTotal, false);
  }

  const capped = { time: kTime < 1, money: kMoney < 1 || kTotal < 1 };

  // итог собирается ПОСЛЕ сжатия — из тех же строк, что видит человек
  let money: Range = { low: 0, high: 0 };
  let hours: Range = { low: 0, high: 0 };
  for (const line of counted()) {
    money = addRange(money, line.amount);
    if (line.hours) hours = addRange(hours, line.hours);
  }

  return {
    lines: raw,
    money,
    /**
     * Ноль остаётся нулём. `roundRange` поднимает низ до шага валюты — это
     * верно для оценки, но при пустом выборе выдало бы «$100–200 в месяц»
     * там, где человек не отметил ни одного симптома.
     */
    moneyRounded: money.high > 0 ? roundRange(money, scale.currency.step) : { low: 0, high: 0 },
    belowStep: money.high > 0 && isBelowStep(money, scale.currency.step),
    hours,
    currency: scale.currency,
    /**
     * Вопросы масштаба + СЧИТАЮЩИЕСЯ симптомы.
     *
     * 🔴 Раньше брались все переданные id, включая неизвестные: набор из двух
     * опечаток и одного настоящего симптома давал «Оценка по 6 вашим ответам»
     * при одной строке в разбивке. Число под приговором обязано совпадать с тем,
     * что человек реально видит.
     */
    answersUsed: new Set(raw.map((l) => l.symptomId)).size + SCALE_QUESTION_COUNT,
    symptomsUsed: new Set(raw.map((l) => l.symptomId)).size,
    capped,
    precision: {
      refined: counted().filter((l) => l.refined).length,
      total: counted().length,
      spread: money.low > 0 ? money.high / money.low : 0,
    },
  };
}

/**
 * Первые шаги по самым дорогим зонам.
 *
 * 🔴 ВЫНЕСЕНО ИЗ КОМПОНЕНТА. Пока выбор жил внутри `ResultScreen`, его не
 * проверял никто: ревью провело мутации `MAX_STEPS = 0` (блок «С чего начинают»
 * пустеет на живой странице) и `stepForZone → FIRST_STEPS[0]` (все три шага
 * одинаковые) — обе пережили полный набор тестов. Логика экрана обязана жить
 * там, где на неё можно поставить замок.
 */
export function pickSteps(est: Estimate): FirstStep[] {
  const seen = new Set<ZoneId>();
  const steps: FirstStep[] = [];
  for (const { zone } of zoneTotals(est)) {
    // лимит проверяется ДО добавления: иначе `MAX_STEPS = 0` всё равно давал
    // один шаг, и мутация «обнулить лимит» переживала тест
    if (steps.length >= MAX_STEPS) break;
    if (seen.has(zone)) continue;
    seen.add(zone);
    const step = stepForZone(zone);
    if (step) steps.push(step);
  }
  return steps;
}

/** Суммы по зонам — по ним выбираются первые шаги. Только посчитанные строки. */
export function zoneTotals(est: Estimate): Array<{ zone: ZoneId; amount: Range }> {
  const byZone = new Map<ZoneId, Range>();
  for (const line of est.lines) {
    if (line.absorbed) continue;
    const prev = byZone.get(line.zone) ?? { low: 0, high: 0 };
    byZone.set(line.zone, addRange(prev, line.amount));
  }
  return [...byZone.entries()]
    .map(([zone, amount]) => ({ zone, amount }))
    .sort((a, b) => b.amount.high - a.amount.high);
}
