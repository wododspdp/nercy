/**
 * LP core: simplex, duality, shadow prices.
 *
 * Why a hand-written solver rather than a library: the features built on top of
 * it rely on DUAL variables — shadow prices and reduced costs — and off-the-shelf
 * solvers either do not expose them or hide them behind a WASM black box. The
 * simplex tableau yields them for free, together with a KKT certificate: every
 * solution is checked against the optimality conditions, not against itself.
 *
 * Only the canonical class `max cx, Ax ≤ b, x ≥ 0, b ≥ 0` is implemented, on
 * purpose: there the initial basis of slack variables is feasible right away, so
 * phase I is not needed. Equalities, ≥-constraints and integrality are out of scope.
 */

export type LpStatus = 'optimal' | 'unbounded' | 'cycled';

export interface LpResult {
  status: LpStatus;
  /** values of the decision variables; empty when the status is not optimal */
  x: number[];
  /** objective value */
  z: number;
  /**
   * Dual variables (shadow prices), one per constraint.
   * Meaning: how much `z` grows if the constraint's right-hand side is increased
   * by 1 (as long as the basis does not change). It is a DERIVATIVE, and tests
   * must check it as one.
   */
  dual: number[];
  /**
   * Reduced cost of a variable: how much `z` changes if one unit of that variable
   * is forced into the solution. Zero for basic variables; ≤ 0 for non-basic ones
   * (maximisation) — which is exactly why a product is not in the plan.
   */
  reducedCosts: number[];
  iterations: number;
}

const EPS = 1e-9;

/**
 * Simplex for the canonical form: `max cᵀx` subject to `Ax ≤ b`, `x ≥ 0`, `b ≥ 0`.
 *
 * Pivot rule — **Bland's** (smallest index among the candidates). It is slower
 * than Dantzig's rule but GUARANTEES termination under degeneracy, and for
 * problems with 2–20 variables the speed difference is not measurable. Cycling
 * would cost more than any number of iterations: a silently hung solver is worse
 * than a slow one.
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

  const total = n + m; // decision variables + slacks
  /**
   * Tableau: m constraint rows + the objective row. Columns — all variables plus RHS.
   * The objective row is stored as `-c` (reduced costs), so the optimum is reached
   * when it has no negative entries left.
   */
  const T: number[][] = A.map((row, i) => {
    const slack = new Array<number>(m).fill(0);
    slack[i] = 1;
    return [...row, ...slack, b[i]!];
  });
  T.push([...c.map((v) => -v), ...new Array<number>(m).fill(0), 0]);

  const basis = Array.from({ length: m }, (_, i) => n + i); // slack basis
  const objRow = m;
  // iteration cap — a safeguard against cycling, which Bland's rule rules out;
  // if it ever fires, that is an implementation bug, not a property of the problem
  const maxIter = 50 * (n + m) * (n + m);
  let iterations = 0;

  for (; iterations < maxIter; iterations++) {
    // ENTERING: smallest index with a negative reduced cost (Bland)
    let enter = -1;
    for (let j = 0; j < total; j++) {
      if (T[objRow]![j]! < -EPS) {
        enter = j;
        break;
      }
    }
    if (enter === -1) break; // optimum

    // LEAVING: minimum ratio; on a tie — smallest basic-variable index (Bland)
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
      // no constraint limits the growth of the variable — the objective is unbounded
      return { status: 'unbounded', x: [], z: Number.POSITIVE_INFINITY, dual: [], reducedCosts: [], iterations };
    }

    // PIVOT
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
   * Shadow prices sit in the objective row under the SLACK variables — this is `c_B B⁻¹`.
   * Sign: the objective row is stored as −c, so after reduction it holds +y.
   */
  const dual = Array.from({ length: m }, (_, i) => T[objRow]![n + i]!);
  /**
   * Reduced cost for maximisation: `c_j − z_j`. The tableau holds `z_j − c_j`,
   * so we negate it — non-basic variables get ≤ 0.
   */
  const reducedCosts = Array.from({ length: n }, (_, j) => -T[objRow]![j]!);
  return { status: 'optimal', x, z, dual, reducedCosts, iterations };
}

export interface KktReport {
  ok: boolean;
  /** Ax ≤ b and x ≥ 0 */
  primalFeasible: boolean;
  /** y ≥ 0 and Aᵀy ≥ c */
  dualFeasible: boolean;
  /** a non-binding constraint ⇒ zero shadow price, and vice versa */
  complementarySlackness: boolean;
  /** cᵀx == bᵀy */
  strongDuality: boolean;
  primalObj: number;
  dualObj: number;
  violations: string[];
}

/**
 * KKT certificate: a machine check that the solution really is optimal.
 *
 * This is not "one more test" but a replacement for trusting our own code.
 * Simplex may return a plausible number; the optimality conditions are checked
 * INDEPENDENTLY of how it was obtained — straight from the problem definition.
 * If the certificate does not hold, the solution is wrong, however good it looks.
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
 * Which constraints are active (binding) at the solution — what the player
 * predicts in the "shadow detective" mechanic before running the solver.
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
