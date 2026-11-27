/**
 * Ф32 — ЛП-ядро: симплекс, двойственность, теневые цены.
 *
 * Четвёртый предмет инструмента (после очередей, SPC и запасов) и единственная
 * тема v5, требующая нового вычислительного ядра.
 *
 * Зачем свой решатель, а не библиотека: механики фазы построены на ДВОЙСТВЕННЫХ
 * переменных — теневых ценах и reduced costs, — а готовые решатели их либо не
 * отдают наружу вовсе, либо прячут за WASM-чёрным ящиком. Из симплекс-таблицы
 * они достаются бесплатно, и вместе с ними достаётся KKT-сертификат: каждое
 * решение проверяется условиями оптимальности, а не сравнением с самим собой.
 *
 * ⚠ Оценка трудоёмкости в плане v5 была занижена примерно в 25 раз («≈400 строк —
 * порядок Гаусса в markov.ts», где Гаусс занимает 20 строк). Поэтому здесь
 * СОЗНАТЕЛЬНО реализован только канонический класс `max cx, Ax ≤ b, x ≥ 0, b ≥ 0`:
 * в нём начальный базис из слабых переменных допустим сразу, и фаза I не нужна.
 * Равенства, ≥-ограничения и целочисленность — отдельный срез.
 */

export type LpStatus = 'optimal' | 'unbounded' | 'cycled';

export interface LpResult {
  status: LpStatus;
  /** значения переменных решения; при неоптимальном статусе — пусто */
  x: number[];
  /** значение целевой функции */
  z: number;
  /**
   * Двойственные переменные (теневые цены) по одному на ограничение.
   * Смысл: на сколько вырастет `z`, если правую часть ограничения увеличить на 1
   * (пока базис не сменился). Это ПРОИЗВОДНАЯ, и тест обязан проверять её именно так.
   */
  dual: number[];
  /**
   * Reduced cost переменной: на сколько изменится `z` при принудительном вводе
   * единицы этой переменной. У переменных в базисе равен 0; у невошедших
   * (для максимизации) ≤ 0 — это и есть объяснение, почему продукт не в плане.
   */
  reducedCosts: number[];
  iterations: number;
}

const EPS = 1e-9;

/**
 * Симплекс для канонической формы: `max cᵀx` при `Ax ≤ b`, `x ≥ 0`, `b ≥ 0`.
 *
 * Правило выбора — **Бланда** (наименьший индекс среди подходящих). Оно медленнее
 * правила Данцига, но ГАРАНТИРУЕТ завершение при вырожденности, а на задачах в
 * 2–20 переменных разница в скорости неизмерима. Зацикливание здесь стоило бы
 * дороже любых итераций: молчаливо зависший решатель хуже медленного.
 */
export function simplexMax(c: readonly number[], A: readonly (readonly number[])[], b: readonly number[]): LpResult {
  const m = A.length;
  const n = c.length;
  if (m === 0) throw new Error('simplexMax: нужно хотя бы одно ограничение');
  if (b.length !== m) throw new Error(`simplexMax: b имеет длину ${b.length}, а ограничений ${m}`);
  for (const row of A) {
    if (row.length !== n) throw new Error('simplexMax: строка A не совпадает по длине с c');
  }
  for (const v of b) {
    if (!(v >= 0)) throw new Error('simplexMax: канонический класс требует b ≥ 0 (иначе нужна фаза I)');
  }
  if ([...c, ...b, ...A.flat()].some((v) => !Number.isFinite(v))) {
    throw new Error('simplexMax: коэффициенты должны быть конечными');
  }

  const total = n + m; // переменные решения + слабые
  /**
   * Таблица: m строк ограничений + строка цели. Столбцы — все переменные плюс RHS.
   * Строка цели хранится как `-c` (приведённые стоимости), поэтому оптимум
   * достигнут, когда в ней не осталось отрицательных элементов.
   */
  const T: number[][] = A.map((row, i) => {
    const slack = new Array<number>(m).fill(0);
    slack[i] = 1;
    return [...row, ...slack, b[i]!];
  });
  T.push([...c.map((v) => -v), ...new Array<number>(m).fill(0), 0]);

  const basis = Array.from({ length: m }, (_, i) => n + i); // базис из слабых
  const objRow = m;
  // потолок итераций — страховка от зацикливания, которого правило Бланда не допускает;
  // если он всё же сработал, это ошибка реализации, а не свойство задачи
  const maxIter = 50 * (n + m) * (n + m);
  let iterations = 0;

  for (; iterations < maxIter; iterations++) {
    // ВХОДЯЩАЯ: наименьший индекс с отрицательной приведённой стоимостью (Бланд)
    let enter = -1;
    for (let j = 0; j < total; j++) {
      if (T[objRow]![j]! < -EPS) {
        enter = j;
        break;
      }
    }
    if (enter === -1) break; // оптимум

    // ВЫХОДЯЩАЯ: минимальное отношение; при ничьей — наименьший индекс базисной (Бланд)
    let leave = -1;
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < m; i++) {
      const a = T[i]![enter]!;
      if (a <= EPS) continue;
      const ratio = T[i]![total]! / a;
      if (ratio < best - EPS || (Math.abs(ratio - best) <= EPS && (leave === -1 || basis[i]! < basis[leave]!))) {
        best = ratio;
        leave = i;
      }
    }
    if (leave === -1) {
      // ни одно ограничение не мешает росту переменной — целевая не ограничена
      return { status: 'unbounded', x: [], z: Number.POSITIVE_INFINITY, dual: [], reducedCosts: [], iterations };
    }

    // ПОВОРОТ
    const piv = T[leave]![enter]!;
    for (let j = 0; j <= total; j++) T[leave]![j]! /= piv;
    for (let i = 0; i <= m; i++) {
      if (i === leave) continue;
      const factor = T[i]![enter]!;
      if (Math.abs(factor) < EPS) continue;
      for (let j = 0; j <= total; j++) T[i]![j]! -= factor * T[leave]![j]!;
    }
    basis[leave] = enter;
  }

  if (iterations >= maxIter) {
    return { status: 'cycled', x: [], z: NaN, dual: [], reducedCosts: [], iterations };
  }

  const x = new Array<number>(n).fill(0);
  for (let i = 0; i < m; i++) {
    if (basis[i]! < n) x[basis[i]!] = T[i]![total]!;
  }
  const z = T[objRow]![total]!;
  /**
   * Теневые цены лежат в строке цели под СЛАБЫМИ переменными — это `c_B B⁻¹`.
   * Знак: строка цели хранится как −c, после приведения там стоит +y.
   */
  const dual = Array.from({ length: m }, (_, i) => T[objRow]![n + i]!);
  /**
   * Reduced cost для максимизации: `c_j − z_j`. В таблице лежит `z_j − c_j`,
   * поэтому берём с минусом — у небазисных получится ≤ 0.
   */
  const reducedCosts = Array.from({ length: n }, (_, j) => -T[objRow]![j]!);
  return { status: 'optimal', x, z, dual, reducedCosts, iterations };
}

export interface KktReport {
  ok: boolean;
  /** Ax ≤ b и x ≥ 0 */
  primalFeasible: boolean;
  /** y ≥ 0 и Aᵀy ≥ c */
  dualFeasible: boolean;
  /** неактивное ограничение ⇒ нулевая теневая цена, и наоборот */
  complementarySlackness: boolean;
  /** cᵀx == bᵀy */
  strongDuality: boolean;
  primalObj: number;
  dualObj: number;
  violations: string[];
}

/**
 * KKT-сертификат: машинная проверка того, что решение действительно оптимально.
 *
 * Это не «ещё один тест», а замена доверия к собственному коду. Симплекс может
 * вернуть правдоподобное число; условия оптимальности проверяются НЕЗАВИСИМО от
 * того, как оно получено, — по определению задачи. Если сертификат не сходится,
 * решение неверно, даже если выглядит красиво.
 */
export function kktCertificate(
  c: readonly number[],
  A: readonly (readonly number[])[],
  b: readonly number[],
  res: LpResult,
  tol = 1e-7,
): KktReport {
  const violations: string[] = [];
  const m = A.length;
  const n = c.length;
  if (res.status !== 'optimal') {
    return {
      ok: false, primalFeasible: false, dualFeasible: false, complementarySlackness: false,
      strongDuality: false, primalObj: NaN, dualObj: NaN,
      violations: [`статус ${res.status}: сертификат применим только к оптимальному решению`],
    };
  }

  let primalFeasible = true;
  const slack: number[] = [];
  for (let i = 0; i < m; i++) {
    let lhs = 0;
    for (let j = 0; j < n; j++) lhs += A[i]![j]! * res.x[j]!;
    slack.push(b[i]! - lhs);
    if (lhs > b[i]! + tol) {
      primalFeasible = false;
      violations.push(`ограничение ${i}: ${lhs.toFixed(6)} > ${b[i]}`);
    }
  }
  for (let j = 0; j < n; j++) {
    if (res.x[j]! < -tol) {
      primalFeasible = false;
      violations.push(`x[${j}] = ${res.x[j]} < 0`);
    }
  }

  let dualFeasible = true;
  for (let i = 0; i < m; i++) {
    if (res.dual[i]! < -tol) {
      dualFeasible = false;
      violations.push(`теневая цена y[${i}] = ${res.dual[i]} < 0`);
    }
  }
  for (let j = 0; j < n; j++) {
    let sum = 0;
    for (let i = 0; i < m; i++) sum += A[i]![j]! * res.dual[i]!;
    if (sum < c[j]! - tol) {
      dualFeasible = false;
      violations.push(`двойственное ограничение ${j}: ${sum.toFixed(6)} < ${c[j]}`);
    }
  }

  let complementarySlackness = true;
  for (let i = 0; i < m; i++) {
    if (Math.abs(slack[i]! * res.dual[i]!) > tol) {
      complementarySlackness = false;
      violations.push(
        `комплементарность ${i}: запас ${slack[i]!.toFixed(6)} и цена ${res.dual[i]!.toFixed(6)} оба ненулевые`,
      );
    }
  }

  let primalObj = 0;
  for (let j = 0; j < n; j++) primalObj += c[j]! * res.x[j]!;
  let dualObj = 0;
  for (let i = 0; i < m; i++) dualObj += b[i]! * res.dual[i]!;
  const strongDuality = Math.abs(primalObj - dualObj) <= tol * Math.max(1, Math.abs(primalObj));
  if (!strongDuality) {
    violations.push(`сильная двойственность: ${primalObj.toFixed(6)} != ${dualObj.toFixed(6)}`);
  }

  return {
    ok: primalFeasible && dualFeasible && complementarySlackness && strongDuality,
    primalFeasible,
    dualFeasible,
    complementarySlackness,
    strongDuality,
    primalObj,
    dualObj,
    violations,
  };
}

/**
 * Какие ограничения активны (упираются) в решении — то, что игрок предсказывает
 * в механике «теневой детектив» до запуска решателя.
 */
export function activeConstraints(
  A: readonly (readonly number[])[],
  b: readonly number[],
  x: readonly number[],
  tol = 1e-7,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < A.length; i++) {
    let lhs = 0;
    for (let j = 0; j < x.length; j++) lhs += A[i]![j]! * x[j]!;
    if (Math.abs(lhs - b[i]!) <= tol) out.push(i);
  }
  return out;
}
