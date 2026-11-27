/**
 * The "shadow detective": predict the structure of the solution BEFORE the solver.
 *
 * The point of the mechanic. Simplex produces numbers; understanding is tested by whether
 * a person can name the STRUCTURE of the answer in advance: which resources will bind, which of them
 * is the most valuable to expand and which product will not enter the plan. These are exactly the three
 * questions duality exists for — and none of them
 * can be answered by computing the objective function.
 *
 * Why the shadow-price question is asked as "which resource has the largest one" and
 * not "what does it equal": a number with a smooth tolerance can be gamed by trial and error, while a choice among
 * resources cannot. The same technique is used elsewhere: rank interventions, not
 * parameters.
 */
import { simplexMax, kktCertificate, activeConstraints, type LpResult } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export interface LpScenario {
  /** product names */
  products: string[];
  /** profit per unit of each product */
  profit: number[];
  /** resource names */
  resources: string[];
  /** consumption of resource i per unit of product j */
  usage: number[][];
  /** resource stock */
  capacity: number[];
  context: string;
}

export interface LpTruth {
  solution: LpResult;
  /** indices of the resources that bind */
  bottlenecks: number[];
  /** the resource with the largest shadow price */
  dearestResource: number;
  /** index of the product that did not enter the plan; null — all entered */
  excludedProduct: number | null;
}

/** The truth comes from the solver, but EVERY solution passes a KKT certificate. */
export function lpTruth(sc: LpScenario): LpTruth {
  const solution = simplexMax(sc.profit, sc.usage, sc.capacity);
  if (solution.status !== 'optimal') {
    throw new Error(`lpTruth: задача не решена (${solution.status})`);
  }
  const cert = kktCertificate(sc.profit, sc.usage, sc.capacity, solution);
  if (!cert.ok) {
    // the certificate is not decoration: if it does not hold, the numbers must not be shown to the player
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
  /** which resources will bind (a set, order does not matter) */
  bottlenecks: number[];
  /** which resource has the largest shadow price */
  dearest: number;
  /** which product will not enter; null — "all will enter" */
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
 * A verdict by EXACT match of the bottleneck set.
 *
 * No partial credit: "marked all resources" is not "almost guessed", it is
 * no answer. A partial score would make the "mark everything" strategy
 * a winning one, and it requires no understanding at all.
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
 * An instance with VERIFIED non-degeneracy.
 *
 * Degeneracy (more constraints intersecting at a vertex than there are
 * variables) makes the dual variables NON-UNIQUE — and then the question
 * "which resource has the higher shadow price" has no unambiguous answer. Such
 * instances are rejected by a check: perturb every active constraint and
 * require the optimum to grow by exactly the shadow price.
 * If that does not hold, the task is unfair.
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
 * A task is well posed if the solution is optimal, KKT holds, there is at least one
 * bottleneck and the shadow prices are STABLE (that is, they really are
 * a derivative, not one of many feasible sets).
 */
export function isWellPosed(sc: LpScenario): boolean {
  const r = simplexMax(sc.profit, sc.usage, sc.capacity);
  if (r.status !== 'optimal') return false;
  if (!kktCertificate(sc.profit, sc.usage, sc.capacity, r).ok) return false;
  const active = activeConstraints(sc.usage, sc.capacity, r.x);
  if (active.length === 0) return false;

  // shadow prices must be DISTINGUISHABLE: otherwise "which is higher" is a question without an answer
  const sorted = [...r.dual].sort((a, b) => b - a);
  if (sorted.length > 1 && Math.abs(sorted[0]! - sorted[1]!) < 0.05) return false;

  // and they must be a derivative: perturbing b raises Z by exactly y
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

/** Composition of the set: both tasks with one bottleneck and tasks with several. */
export const LP_SET_SIZE = 4;
export const LP_MIN_SINGLE_BOTTLENECK = 1;
export const LP_MIN_MULTI_BOTTLENECK = 1;

/**
 * A set with a guaranteed composition: if exactly one constraint
 * were binding in every task, the "mark one" strategy
 * would pass without any understanding. And vice versa.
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
