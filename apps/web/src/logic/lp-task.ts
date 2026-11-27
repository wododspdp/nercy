/**
 * Ф32, М32.2 — «теневой детектив»: предсказать структуру решения ДО решателя.
 *
 * Смысл механики. Симплекс выдаёт числа; понимание проверяется тем, может ли
 * человек назвать СТРУКТУРУ ответа заранее: какие ресурсы упрутся, какой из них
 * дороже всего расширять и какой продукт не войдёт в план. Это ровно те три
 * вопроса, ради которых двойственность и существует, — и ни на один из них
 * нельзя ответить, посчитав целевую функцию.
 *
 * Почему вопрос про теневую цену задан как «у какого ресурса она максимальна», а
 * не «чему она равна»: число с гладким допуском игрируемо подбором, а выбор из
 * ресурсов — нет. Тот же приём, что в Ф15 (ранжировать интервенции, а не
 * параметры).
 */
import { simplexMax, kktCertificate, activeConstraints, type LpResult } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export interface LpScenario {
  /** названия продуктов */
  products: string[];
  /** прибыль с единицы каждого продукта */
  profit: number[];
  /** названия ресурсов */
  resources: string[];
  /** расход ресурса i на единицу продукта j */
  usage: number[][];
  /** запас ресурса */
  capacity: number[];
  context: string;
}

export interface LpTruth {
  solution: LpResult;
  /** индексы ресурсов, которые упираются */
  bottlenecks: number[];
  /** ресурс с максимальной теневой ценой */
  dearestResource: number;
  /** индекс продукта, не вошедшего в план; null — вошли все */
  excludedProduct: number | null;
}

/** Истина берётся из решателя, но КАЖДОЕ решение проходит KKT-сертификат. */
export function lpTruth(sc: LpScenario): LpTruth {
  const solution = simplexMax(sc.profit, sc.usage, sc.capacity);
  if (solution.status !== 'optimal') {
    throw new Error(`lpTruth: задача не решена (${solution.status})`);
  }
  const cert = kktCertificate(sc.profit, sc.usage, sc.capacity, solution);
  if (!cert.ok) {
    // сертификат — не украшение: если он не сошёлся, числа нельзя показывать игроку
    throw new Error(`lpTruth: KKT не сошёлся — ${cert.violations.join('; ')}`);
  }
  const bottlenecks = activeConstraints(sc.usage, sc.capacity, solution.x);
  let dearestResource = 0;
  for (let i = 1; i < solution.dual.length; i++) {
    if (solution.dual[i]! > solution.dual[dearestResource]!) dearestResource = i;
  }
  const excluded = solution.x.findIndex((v) => v < 1e-7);
  return {
    solution,
    bottlenecks,
    dearestResource,
    excludedProduct: excluded === -1 ? null : excluded,
  };
}

export interface LpPrediction {
  /** какие ресурсы упрутся (множество, порядок неважен) */
  bottlenecks: number[];
  /** у какого ресурса теневая цена максимальна */
  dearest: number;
  /** какой продукт не войдёт; null — «войдут все» */
  excluded: number | null;
}

export interface LpVerdict {
  pass: boolean;
  bottlenecksOk: boolean;
  dearestOk: boolean;
  excludedOk: boolean;
  truth: LpTruth;
  hint: string;
}

/**
 * Вердикт по ТОЧНОМУ совпадению множества узких мест.
 *
 * Никакого частичного зачёта: «отметил все ресурсы» — это не «почти угадал», это
 * отсутствие ответа. Частичный скор здесь сделал бы стратегию «отметить всё»
 * выигрышной, а она не требует ни грамма понимания.
 */
export function gradeLp(sc: LpScenario, pred: LpPrediction): LpVerdict {
  const truth = lpTruth(sc);
  const same = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && [...a].sort((x, y) => x - y).every((v, i) => v === [...b].sort((x, y) => x - y)[i]);

  const bottlenecksOk = same(pred.bottlenecks, truth.bottlenecks);
  const dearestOk = pred.dearest === truth.dearestResource;
  const excludedOk = pred.excluded === truth.excludedProduct;
  const pass = bottlenecksOk && dearestOk && excludedOk;

  const dual = truth.solution.dual;
  let hint: string;
  if (pass) {
    hint =
      `Верно. Узкие: ${truth.bottlenecks.map((i) => sc.resources[i]).join(', ')}; ` +
      `дороже всего расширять «${sc.resources[truth.dearestResource]}» (теневая цена ${dual[truth.dearestResource]!.toFixed(2)} на единицу).`;
  } else if (!bottlenecksOk && pred.bottlenecks.length === sc.resources.length) {
    hint =
      'Отмечены ВСЕ ресурсы. Упираются не все: у неактивного ограничения остаётся запас, ' +
      'и его теневая цена равна нулю — расширять его бессмысленно. Это и есть комплементарная нежёсткость.';
  } else if (!bottlenecksOk) {
    hint =
      `Узкие места: ${truth.bottlenecks.map((i) => sc.resources[i]).join(', ')}. ` +
      'Ресурс узкий не тогда, когда его мало, а тогда, когда он израсходован ПОЛНОСТЬЮ в оптимальном плане.';
  } else if (!dearestOk) {
    hint =
      `Узкие места названы верно, но дороже всего «${sc.resources[truth.dearestResource]}» ` +
      `(${dual[truth.dearestResource]!.toFixed(2)} против ${dual[pred.dearest]!.toFixed(2)}). ` +
      'Теневая цена — не про дефицитность ресурса, а про прирост прибыли от его дополнительной единицы.';
  } else {
    hint = truth.excludedProduct === null
      ? 'В оптимальный план вошли ВСЕ продукты — ни у одного reduced cost не отрицателен.'
      : `Не вошёл «${sc.products[truth.excludedProduct]}»: его reduced cost ` +
        `${truth.solution.reducedCosts[truth.excludedProduct]!.toFixed(2)} — прибыль не покрывает стоимость ресурсов в теневых ценах.`;
  }
  return { pass, bottlenecksOk, dearestOk, excludedOk, truth, hint };
}

const CONTEXTS = [
  'Цех делает два изделия; общие станки и материал ограничены.',
  'Пекарня печёт две линейки; ограничены печь, тесто и упаковка.',
  'Мастерская собирает наборы; ограничены сборка, покраска и комплектующие.',
  'Студия берёт два типа заказов; ограничены дизайнеры, разработка и тестирование.',
];
const PRODUCT_NAMES = [['Стандарт', 'Премиум'], ['Базовый', 'Расширенный'], ['Малый', 'Большой']];
const RESOURCE_NAMES = ['станки', 'материал', 'сборка', 'контроль', 'упаковка'];

/**
 * Инстанс с ПРОВЕРЕННОЙ невырожденностью.
 *
 * Вырожденность (когда в вершине пересекается больше ограничений, чем есть
 * переменных) делает двойственные переменные НЕЕДИНСТВЕННЫМИ — и тогда вопрос
 * «у какого ресурса теневая цена выше» не имеет однозначного ответа. Такие
 * инстансы отбраковываются проверкой: возмущаем каждое активное ограничение и
 * требуем, чтобы оптимум вырос ровно на теневую цену. Это тот же критерий, что
 * стоит в DoD фазы, — если он не выполняется, задача нечестная.
 */
export function generateLp(seed: number): LpScenario {
  const rng = mulberry32(seed * 5381 + 17);
  for (let attempt = 0; attempt < 400; attempt++) {
    const names = PRODUCT_NAMES[Math.floor(rng() * PRODUCT_NAMES.length)]!;
    const nRes = 3;
    const profit = [3 + Math.floor(rng() * 8), 3 + Math.floor(rng() * 8)];
    const usage = Array.from({ length: nRes }, () => [
      1 + Math.floor(rng() * 4),
      1 + Math.floor(rng() * 4),
    ]);
    const capacity = Array.from({ length: nRes }, () => 10 + Math.floor(rng() * 40));
    const sc: LpScenario = {
      products: [...names],
      profit,
      resources: RESOURCE_NAMES.slice(0, nRes),
      usage,
      capacity,
      context: CONTEXTS[Math.floor(rng() * CONTEXTS.length)]!,
    };
    if (isWellPosed(sc)) return sc;
  }
  throw new Error('generateLp: не удалось подобрать невырожденный инстанс');
}

/**
 * Задача корректна, если решение оптимально, KKT сходится, есть хотя бы одно
 * узкое место и теневые цены УСТОЙЧИВЫ (то есть действительно являются
 * производной, а не одним из многих допустимых наборов).
 */
export function isWellPosed(sc: LpScenario): boolean {
  const r = simplexMax(sc.profit, sc.usage, sc.capacity);
  if (r.status !== 'optimal') return false;
  if (!kktCertificate(sc.profit, sc.usage, sc.capacity, r).ok) return false;
  const active = activeConstraints(sc.usage, sc.capacity, r.x);
  if (active.length === 0) return false;

  // теневые цены обязаны быть РАЗЛИЧИМЫ: иначе «у какого выше» — вопрос без ответа
  const sorted = [...r.dual].sort((a, b) => b - a);
  if (sorted.length > 1 && Math.abs(sorted[0]! - sorted[1]!) < 0.05) return false;

  // и обязаны быть производной: возмущение b поднимает Z ровно на y
  const delta = 0.25;
  for (const i of active) {
    const cap = [...sc.capacity];
    cap[i]! += delta;
    const bumped = simplexMax(sc.profit, sc.usage, cap);
    if (bumped.status !== 'optimal') return false;
    if (Math.abs(bumped.z - r.z - r.dual[i]! * delta) > 1e-6) return false;
  }
  return true;
}

/** Состав набора: и задачи с одним узким местом, и задачи с несколькими. */
export const LP_SET_SIZE = 4;
export const LP_MIN_SINGLE_BOTTLENECK = 1;
export const LP_MIN_MULTI_BOTTLENECK = 1;

/**
 * Набор с гарантированным составом — урок Ф31 применён заранее, а не после
 * ревью: если бы во всех задачах узким было ровно одно ограничение, стратегия
 * «отметить одно» проходила бы, ничего не понимая. И наоборот.
 */
export function generateLpSet(seed: number, size = LP_SET_SIZE): LpScenario[] {
  const out: LpScenario[] = [];
  let single = 0;
  let multi = 0;
  for (let k = 0; out.length < size && k < 2000; k++) {
    const sc = generateLp(seed * 131 + k * 7919 + 5);
    const count = lpTruth(sc).bottlenecks.length;
    const slotsLeft = size - out.length;
    if (count === 1) {
      if (single >= LP_MIN_SINGLE_BOTTLENECK && slotsLeft <= Math.max(0, LP_MIN_MULTI_BOTTLENECK - multi)) continue;
      single++;
    } else {
      if (multi >= LP_MIN_MULTI_BOTTLENECK && slotsLeft <= Math.max(0, LP_MIN_SINGLE_BOTTLENECK - single)) continue;
      multi++;
    }
    out.push(sc);
  }
  return out;
}

export interface LpSetVerdict {
  pass: boolean;
  perTask: LpVerdict[];
  solved: number;
  total: number;
  hint: string;
}

export function gradeLpSet(set: readonly LpScenario[], preds: readonly LpPrediction[]): LpSetVerdict {
  const perTask = set.map((sc, i) =>
    gradeLp(sc, preds[i] ?? { bottlenecks: [], dearest: 0, excluded: null }));
  const solved = perTask.filter((v) => v.pass).length;
  const pass = solved === set.length;
  const allMarked = perTask.filter((v, i) => !v.bottlenecksOk && (preds[i]?.bottlenecks.length ?? 0) === set[i]!.resources.length).length;
  return {
    pass,
    perTask,
    solved,
    total: set.length,
    hint: pass
      ? 'Набор сдан: структура решения предсказана до запуска решателя во всех задачах.'
      : allMarked > 0
        ? `Решено ${solved} из ${set.length}. В ${allMarked} задач(ах) отмечены ВСЕ ресурсы — это отказ от ответа, а не осторожность.`
        : `Решено ${solved} из ${set.length}. Зачёт — только за весь набор: в одной задаче структуру можно угадать.`,
  };
}
