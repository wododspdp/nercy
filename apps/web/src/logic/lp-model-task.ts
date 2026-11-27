/**
 * Ф32, М32.1 — «формулировщик»: собрать модель из словесной постановки.
 *
 * Самая частая ошибка в ЛП — не в решении, а в ПОСТАНОВКЕ: забытое ограничение
 * даёт красивый план, который невозможно выполнить, а лишнее — отрезает деньги,
 * которых никто не заметит. Решатель обе ошибки исполнит безупречно.
 *
 * Как судим. Не сравнением текста модели с эталоном (одна и та же задача
 * записывается по-разному) и не близостью коэффициентов (гладкий параметр
 * игрируем подбором), а **кросс-подстановкой решений**:
 *
 * - решение игрока подставляем в ЭТАЛОННУЮ модель: допустимо ли оно вообще?
 * - решение эталона подставляем в модель игрока: не отрезал ли он оптимум?
 *
 * Отсюда ровно три исхода, и каждый означает свою ошибку моделирования.
 */
import { simplexMax, kktCertificate, type LpResult } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export interface Constraint {
  id: string;
  /** человекочитаемая запись, которую видит игрок */
  label: string;
  /** коэффициенты при переменных */
  coef: number[];
  rhs: number;
  /** правда ли это ограничение следует из постановки */
  correct: boolean;
}

export interface ModelScenario {
  context: string;
  products: string[];
  profit: number[];
  /** пул ограничений: правильные вперемешку с дистракторами */
  pool: Constraint[];
  /** id ограничений, которые реально следуют из постановки */
  correctIds: string[];
}

export type ModelKind = 'equivalent' | 'feasible-suboptimal' | 'infeasible';

export interface ModelVerdict {
  kind: ModelKind;
  pass: boolean;
  /** решение эталонной модели */
  refZ: number;
  /** решение модели игрока (в её собственных ограничениях) */
  playerZ: number;
  /** ценность решения игрока, посчитанная по ЭТАЛОННЫМ правилам */
  playerZunderRef: number;
  /** допустимо ли решение игрока в эталоне */
  playerFeasibleInRef: boolean;
  /** допустимо ли эталонное решение в модели игрока */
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
    // без ограничений задача не ограничена — это отдельный, честный исход
    return { status: 'unbounded', x: [], z: Number.POSITIVE_INFINITY, dual: [], reducedCosts: [], iterations: 0 };
  }
  return simplexMax(sc.profit, chosen.map((c) => c.coef), chosen.map((c) => c.rhs));
}

/**
 * Вердикт по ПОВЕДЕНИЮ модели.
 *
 * Заметьте, чего здесь нет: сравнения списка выбранных ограничений с эталонным.
 * Лишнее ограничение, которое не связывает, поведение не меняет — и модель
 * остаётся верной, хотя запись отличается. Наоборот, «правильный» набор с
 * опечаткой в коэффициенте даст другое поведение и будет отвергнут. Судим то,
 * что модель ДЕЛАЕТ, а не то, как она выглядит.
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

  // модель игрока не ограничивает вовсе — план бесконечен, значит что-то забыто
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
 * Три продукта, а не два — и это не косметика.
 *
 * При двух переменных и трёх ограничениях одно из них почти всегда избыточно
 * (оптимум лежит в вершине, где пересекаются ровно два), поэтому его пропуск
 * НИЧЕМ не наказывается: модель ведёт себя так же. Задача «собери все нужные
 * ограничения» тогда неотличима от «собери любые два» — что и уронило первую
 * версию генератора, не сумевшую найти ни одного честного инстанса за 500 попыток.
 * В трёх измерениях все три ограничения могут связывать одновременно, оставаясь
 * невырожденными.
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
 * Генератор, конструирующий задачу ОТ РЕШЕНИЯ.
 *
 * Перебор случайных коэффициентов не работает — замер показал это ясно: пропуск
 * любого ограничения давал эквивалентную модель в 40 случаях из 40, потому что
 * при случайных данных одно из трёх ограничений всегда оказывается неактивным, и
 * его отсутствие ничего не меняет. Задача «собери все нужные ограничения» тогда
 * не имеет смысла.
 *
 * Поэтому строим наоборот. Выбираем желаемую точку `x* > 0` и матрицу `A > 0`,
 * кладём `b = A·x*` — теперь ВСЕ ограничения активны в этой точке. Выбираем
 * `y > 0` и кладём `c = Aᵀy` — тогда `x*` оптимален по построению (условия KKT
 * выполнены: прямая допустимость равенством, двойственная точно, комплементарность
 * тривиально), а `y` и есть теневые цены.
 *
 * Дистракторы строятся так же от `x*`: ограничение вида `x_j ≤ x*_j − 1`
 * гарантированно отрезает оптимум, то есть заведомо значимо.
 */
export function generateModelTask(seed: number): ModelScenario {
  const rng = mulberry32(seed * 7717 + 23);
  for (let attempt = 0; attempt < 200; attempt++) {
    const scene = SCENES[Math.floor(rng() * SCENES.length)]!;
    const n = 3;
    // желаемое решение: положительное и «некруглое», чтобы не угадывалось
    const xStar = [2 + Math.floor(rng() * 5), 2 + Math.floor(rng() * 5), 1 + Math.floor(rng() * 4)];
    const A = [0, 1, 2].map(() => [1 + Math.floor(rng() * 3), 1 + Math.floor(rng() * 3), 1 + Math.floor(rng() * 3)]);
    const y = [0, 1, 2].map(() => 1 + Math.floor(rng() * 3)); // теневые цены > 0
    // c = Aᵀy делает x* оптимальным по построению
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

    // дистракторы отрезают оптимум по построению: лимит НИЖЕ, чем нужно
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

/** Проверка обоих инвариантов — тем же кодом, что судит игрока. */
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

  // каждое правильное — необходимо: без него модель разрешает недопустимое
  for (const id of all) {
    const without = all.filter((x) => x !== id);
    const v = gradeModel(sc, without);
    if (v.kind !== 'infeasible') return false;
  }
  // каждый дистрактор — значим: с ним оптимум падает
  for (const d of sc.pool.filter((c) => !c.correct)) {
    const v = gradeModel(sc, [...all, d.id]);
    if (v.kind !== 'feasible-suboptimal') return false;
  }
  return true;
}
