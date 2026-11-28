/**
 * The "formulator": build a model from a verbal problem statement.
 *
 * The most common mistake in LP is not in the solution but in the FORMULATION: a forgotten constraint
 * gives a beautiful plan that cannot be carried out, and an extra one cuts off money
 * nobody will notice. The solver executes both mistakes flawlessly.
 *
 * How it is graded. Not by comparing the model text with a reference (the same problem
 * can be written in different ways) and not by closeness of coefficients (a smooth parameter
 * can be gamed by trial and error), but by **cross-substitution of solutions**:
 *
 * - the player's solution is substituted into the REFERENCE model: is it feasible at all?
 * - the reference solution is substituted into the player's model: did the player cut off the optimum?
 *
 * This gives exactly three outcomes, and each one means its own modelling mistake.
 */
import { simplexMax, kktCertificate, type LpResult } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export interface Constraint {
  id: string;
  /** human-readable notation shown to the player */
  label: string;
  /** coefficients of the variables */
  coef: number[];
  rhs: number;
  /** whether this constraint really follows from the statement */
  correct: boolean;
}

export interface ModelScenario {
  context: string;
  products: string[];
  profit: number[];
  /** constraint pool: correct ones mixed with distractors */
  pool: Constraint[];
  /** ids of the constraints that really follow from the statement */
  correctIds: string[];
}

export type ModelKind = 'equivalent' | 'feasible-suboptimal' | 'infeasible';

export interface ModelVerdict {
  kind: ModelKind;
  pass: boolean;
  /** solution of the reference model */
  refZ: number;
  /** solution of the player's model (under its own constraints) */
  playerZ: number;
  /** value of the player's solution computed by the REFERENCE rules */
  playerZunderRef: number;
  /** whether the player's solution is feasible in the reference model */
  playerFeasibleInRef: boolean;
  /** whether the reference solution is feasible in the player's model */
  refFeasibleInPlayer: boolean;
  missing: string[];
  extra: string[];
  hint: string;
}

function feasible(coefs: readonly Constraint[], x: readonly number[], tol = 1e-6): boolean {
  return coefs.every((c) => c.coef.reduce((acc, a, j) => acc + a * x[j]!, 0) <= c.rhs + tol);
}

function solveWith(sc: ModelScenario, chosen: readonly Constraint[]): LpResult {
  if (chosen.length === 0) {
    // without constraints the problem is unbounded — a separate, honest outcome
    return { status: 'unbounded', x: [], z: Number.POSITIVE_INFINITY, dual: [], reducedCosts: [], iterations: 0 };
  }
  return simplexMax(sc.profit, chosen.map((c) => c.coef), chosen.map((c) => c.rhs));
}

/**
 * A verdict on the BEHAVIOUR of the model.
 *
 * Note what is absent here: a comparison of the list of chosen constraints with the reference list.
 * An extra constraint that does not bind does not change behaviour — and the model
 * stays correct although the notation differs. Conversely, a "correct" set with
 * a typo in a coefficient behaves differently and is rejected. We judge what
 * the model DOES, not how it looks.
 */
export function gradeModel(sc: ModelScenario, chosenIds: readonly string[]): ModelVerdict {
  const correct = sc.pool.filter((c) => sc.correctIds.includes(c.id));
  const chosen = sc.pool.filter((c) => chosenIds.includes(c.id));

  const ref = solveWith(sc, correct);
  if (ref.status !== 'optimal') throw new Error('gradeModel: эталонная модель не решается');
  const cert = kktCertificate(sc.profit, correct.map((c) => c.coef), correct.map((c) => c.rhs), ref);
  if (!cert.ok) throw new Error(`gradeModel: KKT эталона не сошёлся — ${cert.violations.join('; ')}`);

  const missing = correct.filter((c) => !chosenIds.includes(c.id)).map((c) => c.label);
  const extra = chosen.filter((c) => !sc.correctIds.includes(c.id)).map((c) => c.label);

  const player = solveWith(sc, chosen);
  const TOL = 1e-6;

  // the player's model does not bound the problem at all — the plan is infinite, so something was forgotten
  if (player.status !== 'optimal') {
    return {
      kind: 'infeasible', pass: false, refZ: ref.z, playerZ: Number.POSITIVE_INFINITY,
      playerZunderRef: Number.POSITIVE_INFINITY, playerFeasibleInRef: false, refFeasibleInPlayer: true,
      missing, extra,
      hint: 'Модель не ограничивает выпуск: с таким набором прибыль формально бесконечна. Забыто ограничение, которое реально связывает.',
    };
  }

  const playerFeasibleInRef = feasible(correct, player.x);
  const refFeasibleInPlayer = feasible(chosen, ref.x);
  const playerZunderRef = sc.profit.reduce((acc, p, j) => acc + p * player.x[j]!, 0);

  let kind: ModelKind;
  let hint: string;
  if (!playerFeasibleInRef) {
    kind = 'infeasible';
    hint =
      `План, который даёт ваша модель, НЕВЫПОЛНИМ по условию задачи: ` +
      `${missing.length > 0 ? `не учтено «${missing[0]}»` : 'какое-то ограничение ослаблено'}. ` +
      'Это худший род ошибки моделирования: решение выглядит выгодным и не может быть исполнено.';
  } else if (playerZunderRef < ref.z - TOL) {
    kind = 'feasible-suboptimal';
    hint =
      `План выполним, но беднее возможного: ${playerZunderRef.toFixed(1)} против ${ref.z.toFixed(1)}. ` +
      `${extra.length > 0 ? `Лишнее ограничение «${extra[0]}» отрезало часть допустимой области.` : 'Модель строже, чем требует условие.'} ` +
      'Такая ошибка не заметна изнутри — план ведь исполняется.';
  } else {
    kind = 'equivalent';
    hint = refFeasibleInPlayer
      ? 'Модель эквивалентна эталонной по поведению: даёт тот же оптимум и не разрешает лишнего.'
      : 'Оптимум совпал, но эталонное решение в вашей модели недопустимо — совпадение случайно.';
  }

  const pass = kind === 'equivalent' && refFeasibleInPlayer;
  return {
    kind, pass, refZ: ref.z, playerZ: player.z, playerZunderRef,
    playerFeasibleInRef, refFeasibleInPlayer, missing, extra, hint,
  };
}

/**
 * Three products, not two — and this is not cosmetic.
 *
 * With two variables and three constraints one of them is almost always redundant
 * (the optimum lies at a vertex where exactly two intersect), so omitting it
 * is NOT punished in any way: the model behaves the same. The task "collect all the needed
 * constraints" is then indistinguishable from "collect any two" — which is what broke the first
 * version of the generator: it could not find a single honest instance in 500 attempts.
 * In three dimensions all three constraints can bind at once while staying
 * non-degenerate.
 */
const SCENES = [
  {
    context: 'Мастерская делает три вида мебели. Столярный участок работает {A} часов в неделю, покраска — {B} часов, склад вмещает {C} условных мест.',
    products: ['Стол', 'Шкаф', 'Полка'],
    resNames: ['столярка', 'покраска', 'склад'],
  },
  {
    context: 'Пекарня печёт три вида хлеба. Печь доступна {A} часов, тестомес — {B} часов, мука ограничена {C} мешками.',
    products: ['Батон', 'Каравай', 'Багет'],
    resNames: ['печь', 'тестомес', 'мука'],
  },
];

/**
 * A generator that constructs the problem FROM THE SOLUTION.
 *
 * Sampling random coefficients does not work — a measurement showed this clearly: omitting
 * any constraint gave an equivalent model in 40 cases out of 40, because
 * with random data one of the three constraints always turns out inactive, and
 * its absence changes nothing. The task "collect all the needed constraints" then
 * makes no sense.
 *
 * So we build it the other way round. Choose the desired point `x* > 0` and a matrix `A > 0`,
 * set `b = A·x*` — now ALL constraints are active at this point. Choose
 * `y > 0` and set `c = Aᵀy` — then `x*` is optimal by construction (the KKT conditions
 * hold: primal feasibility with equality, dual feasibility exactly, complementary slackness
 * trivially), and `y` are the shadow prices.
 *
 * Distractors are built from `x*` in the same way: a constraint of the form `x_j ≤ x*_j − 1`
 * is guaranteed to cut off the optimum, that is, it certainly matters.
 */
export function generateModelTask(seed: number): ModelScenario {
  const rng = mulberry32(seed * 7717 + 23);
  for (let attempt = 0; attempt < 200; attempt++) {
    const scene = SCENES[Math.floor(rng() * SCENES.length)]!;
    const n = 3;
    // the desired solution: positive and "not round", so that it cannot be guessed
    const xStar = [2 + Math.floor(rng() * 5), 2 + Math.floor(rng() * 5), 1 + Math.floor(rng() * 4)];
    const A = [0, 1, 2].map(() => [1 + Math.floor(rng() * 3), 1 + Math.floor(rng() * 3), 1 + Math.floor(rng() * 3)]);
    const y = [0, 1, 2].map(() => 1 + Math.floor(rng() * 3)); // shadow prices > 0
    // c = Aᵀy makes x* optimal by construction
    const profit = Array.from({ length: n }, (_, j) => A.reduce((acc, row, i) => acc + row[j]! * y[i]!, 0));
    const b = A.map((row) => row.reduce((acc, a, j) => acc + a * xStar[j]!, 0));

    const term = (coef: readonly number[]): string =>
      coef.map((a, j) => `${a}·${scene.products[j]}`).join(' + ');
    const correct: Constraint[] = A.map((coef, i) => ({
      id: `c${i}`,
      label: `${scene.resNames[i]}: ${term(coef)} ≤ ${b[i]}`,
      coef: [...coef],
      rhs: b[i]!,
      correct: true,
    }));

    // distractors cut off the optimum by construction: the limit is LOWER than needed
    const cut0 = Math.max(0, xStar[0]! - 1);
    const cut2 = Math.max(0, xStar[2]! - 1);
    const distractors: Constraint[] = [
      {
        id: 'd0',
        label: `«${scene.products[0]} не больше ${cut0} штук» — в условии этого нет`,
        coef: [1, 0, 0],
        rhs: cut0,
        correct: false,
      },
      {
        id: 'd1',
        label: `«${scene.products[2]} не больше ${cut2} штук» — в условии этого нет`,
        coef: [0, 0, 1],
        rhs: cut2,
        correct: false,
      },
    ];

    const sc: ModelScenario = {
      context: scene.context
        .replace('{A}', String(b[0]))
        .replace('{B}', String(b[1]))
        .replace('{C}', String(b[2])),
      products: [...scene.products],
      profit,
      pool: [...correct, ...distractors].sort(() => (rng() < 0.5 ? 1 : -1)),
      correctIds: correct.map((c) => c.id),
    };
    if (isModelTaskHonest(sc)) return sc;
  }
  throw new Error('generateModelTask: не удалось подобрать честный инстанс');
}

/** Checks both invariants — with the same code that grades the player. */
export function isModelTaskHonest(sc: ModelScenario): boolean {
  const all = sc.correctIds;
  let refZ: number;
  try {
    const v = gradeModel(sc, all);
    if (!v.pass) return false;
    refZ = v.refZ;
  } catch {
    return false;
  }
  if (!(refZ > 0)) return false;

  // every correct constraint is necessary: without it the model allows an infeasible plan
  for (const id of all) {
    const without = all.filter((x) => x !== id);
    const v = gradeModel(sc, without);
    if (v.kind !== 'infeasible') return false;
  }
  // every distractor matters: with it the optimum drops
  for (const d of sc.pool.filter((c) => !c.correct)) {
    const v = gradeModel(sc, [...all, d.id]);
    if (v.kind !== 'feasible-suboptimal') return false;
  }
  return true;
}
