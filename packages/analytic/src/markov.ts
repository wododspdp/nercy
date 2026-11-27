/**
 * Markov chains. Stationary distribution π: the solution of the linear system
 * πP = π, Σπ = 1. An exact reference (engine), not an LLM. Pure functions.
 */

/** Solves Ax=b by Gaussian elimination with partial pivoting. n×n. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  // augmented matrix (a copy)
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    // partial pivoting
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    if (Math.abs(M[piv]![col]!) < 1e-12) throw new Error('solveLinear: вырожденная матрица');
    [M[col], M[piv]] = [M[piv]!, M[col]!];
    // normalise and eliminate
    const pivVal = M[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r]![col]! / pivVal;
      for (let c = col; c <= n; c++) M[r]![c]! -= factor * M[col]![c]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/**
 * Stationary distribution of a Markov chain given a ROW-stochastic matrix P
 * (P[i][j] = P of transition i→j, Σ_j P[i][j] = 1). Solves n−1 balance equations
 * (column-wise) plus the normalisation Σπ=1.
 */
export function stationaryDistribution(P: number[][]): number[] {
  const n = P.length;
  if (n === 0) return [];
  // DOMAIN GUARD: without it a matrix with P_ij outside [0,1] yields "probabilities"
  // like π=−0.75 — a finite number that passes any isFinite check and becomes the
  // reference answer of a task. The other analytic functions (mm1, mm1k, eoq,
  // simReplications) have the same kind of guard.
  for (let i = 0; i < n; i++) {
    const row = P[i];
    if (!row || row.length !== n) throw new Error('stationaryDistribution: P должна быть квадратной');
    let sum = 0;
    for (const p of row) {
      if (!Number.isFinite(p) || p < 0 || p > 1) {
        throw new Error(`stationaryDistribution: P_ij=${p} вне [0,1] — не вероятность`);
      }
      sum += p;
    }
    if (Math.abs(sum - 1) > 1e-9) {
      throw new Error(`stationaryDistribution: строка ${i} не стохастическая (Σ=${sum}, нужно 1)`);
    }
  }
  // balance equation for column j: Σ_i π_i (P_ij − δ_ij) = 0
  const A: number[][] = [];
  const b: number[] = [];
  for (let j = 0; j < n - 1; j++) {
    const row: number[] = [];
    for (let i = 0; i < n; i++) row.push(P[i]![j]! - (i === j ? 1 : 0));
    A.push(row);
    b.push(0);
  }
  A.push(new Array(n).fill(1)); // Σπ = 1
  b.push(1);
  return solveLinear(A, b);
}

/**
 * Stationary probability of n customers in M/M/1 (derived from birth-death):
 * π_n = ρ^n · (1 − ρ), ρ < 1.
 */
export function birthDeathMM1(rho: number, n: number): number {
  if (rho < 0 || rho >= 1) throw new Error('birthDeathMM1: ρ ∈ [0,1)');
  if (n < 0 || !Number.isInteger(n)) throw new Error('birthDeathMM1: n — целое ≥ 0');
  return Math.pow(rho, n) * (1 - rho);
}

/** Number of independent replications for a CI of half-width E: n = ⌈(z·σ/E)²⌉ (Law & Kelton). */
export function simReplications(z: number, sigma: number, halfWidth: number): number {
  if (halfWidth <= 0) throw new Error('simReplications: halfWidth > 0');
  return Math.ceil(Math.pow((z * sigma) / halfWidth, 2));
}
