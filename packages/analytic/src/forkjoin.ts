/**
 * Fork/join and the synchronization barrier: what can be computed in CLOSED form.
 *
 * MAIN LIMITATION: there is NO closed-form solution for a fork-join queueing network
 * at k > 2. Therefore this module is NOT a reference for the barrier. It provides:
 *   1) **bounds that need no reference** — `max_i W_i ≤ W_join ≤ Σ_i W_i` (always true,
 *      for any non-negative branch times);
 *   2) **exact results for degenerate regimes** — an idle system (no queues):
 *      `E[max]` is computed exactly, by a closed form or by the integral of the survival function;
 *   3) **one published exact solution** — k=2 homogeneous M/M/1 (Flatto–Hahn,
 *      written out in Nelson–Tantawi 1988);
 *   4) **the harmonic approximation** `H_N/μ` — with a MEASURED range of applicability.
 *
 * No function from here may be used in a test as the "truth" for the DES — on the
 * contrary, the tests measure the ERROR of the approximation against the engine.
 *
 * Three independent routes to the same number (anti-circularity):
 *   `expectedMaxExponential(n, τ)` = `τ·H_n`  ↔  `expectedMaxNumeric` via the survival
 *   function  ↔  the limit `ρ→0` of the Nelson–Tantawi formula for k=2.
 */

/**
 * Harmonic number `H_n = Σ_{k=1..n} 1/k` — by direct summation.
 *
 * The asymptotic `ln n + γ` is NOT used as the value: at small n (and real-life barriers
 * have n = 2…5) it is off — at n=2 it gives 1.4726 versus the exact 1.5, i.e. −1.8%.
 * It exists separately (`harmonicAsymptotic`) and serves as a second verification route at large n.
 */
export function harmonicNumber(n: number): number {
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`harmonicNumber: требуется целое n ≥ 1, получено ${n}`);
  }
  let s = 0;
  // forward order from 1/1 to 1/n: the same in which H_n is defined
  for (let k = 1; k <= n; k++) s += 1 / k;
  return s;
}

/** Euler–Mascheroni constant (OEIS A001620), 16 significant digits. */
export const EULER_MASCHERONI = 0.5772156649015329;

/**
 * Asymptotic `H_n ≈ ln n + γ + 1/(2n) − 1/(12n²)`.
 * NOT the value, but an independent verification route for `harmonicNumber` at large n.
 */
export function harmonicAsymptotic(n: number): number {
  if (!(n > 0)) throw new Error(`harmonicAsymptotic: требуется n > 0, получено ${n}`);
  return Math.log(n) + EULER_MASCHERONI + 1 / (2 * n) - 1 / (12 * n * n);
}

/**
 * `E[max]` for n INDEPENDENT exponential branches with the same mean `mean`,
 * WITHOUT queues (idle system): exactly `mean · H_n`.
 *
 * Derivation: the max of independent Exp is a sum of n independent Exp with rates
 * `nμ, (n−1)μ, …, μ` (order-statistics property of the exponential), hence
 * `E = (1/μ)(1/n + 1/(n−1) + … + 1) = H_n/μ`.
 *
 * Warning: this is NOT the response time of a fork-join network under load: waiting
 * in the branch queues is added there, and there is no closed form. Here ρ → 0.
 */
export function expectedMaxExponential(n: number, mean: number): number {
  if (!(mean > 0)) throw new Error(`expectedMaxExponential: требуется mean > 0, получено ${mean}`);
  return mean * harmonicNumber(n);
}

/**
 * Universal bounds on the assembly time. Valid FOR ANY non-negative branch times,
 * with no assumptions about distributions or independence:
 *   · from below `max_i E[W_i]` — because `max_i W_i ≥ W_j` for every j, hence also on average;
 *   · from above `Σ_i E[W_i]` — because `max ≤ Σ` for non-negative terms.
 *
 * This is what makes the bounds a test WITHOUT a reference: violating them is an engine
 * defect, not an approximation mismatch.
 *
 * Warning: the lower bound applies to the FULL barrier (`require` = k). A partial barrier
 * ("m of k") collects the m-th order statistic and must violate it — a sign that the
 * check is not degenerate.
 */
export function forkJoinBounds(branchMeans: readonly number[]): { lower: number; upper: number } {
  if (branchMeans.length === 0) throw new Error('forkJoinBounds: нужен хотя бы один средний по ветви');
  let lower = -Infinity;
  let upper = 0;
  for (const w of branchMeans) {
    if (!(w >= 0)) throw new Error(`forkJoinBounds: время ветви должно быть ≥ 0, получено ${w}`);
    if (w > lower) lower = w;
    upper += w;
  }
  return { lower, upper };
}

/**
 * `E[max]` for arbitrary independent branches — numerically, via the survival function:
 * `E[max] = ∫₀^∞ (1 − Π_i F_i(t)) dt`.
 *
 * A second, fully independent route to `expectedMaxExponential` (there — order
 * statistics and the harmonic number; here — the integral of the product of CDFs).
 *
 * `upper` is the upper integration limit; the tail beyond it is ignored, so the value
 * is always slightly UNDERESTIMATED. Rule: take `upper` around 40 means — for the
 * exponential the remainder is `e^{-40} ≈ 4·10⁻¹⁸`, below the machine precision of the sum.
 */
export function expectedMaxNumeric(
  cdfs: ReadonlyArray<(t: number) => number>,
  upper: number,
  panels = 20_000,
): number {
  if (cdfs.length === 0) throw new Error('expectedMaxNumeric: нужен хотя бы один CDF ветви');
  if (!(upper > 0)) throw new Error(`expectedMaxNumeric: требуется upper > 0, получено ${upper}`);
  const n = panels % 2 === 0 ? panels : panels + 1; // Simpson's rule needs an even number of panels
  const h = upper / n;
  const surv = (t: number): number => {
    let p = 1;
    for (const F of cdfs) p *= F(t);
    return 1 - p;
  };
  let s = surv(0) + surv(upper);
  for (let i = 1; i < n; i++) s += (i % 2 === 1 ? 4 : 2) * surv(i * h);
  return (s * h) / 3;
}

/** CDF of the exponential with mean `mean` — for `expectedMaxNumeric`. */
export function expCdf(mean: number): (t: number) => number {
  if (!(mean > 0)) throw new Error(`expCdf: требуется mean > 0, получено ${mean}`);
  return (t: number) => (t <= 0 ? 0 : 1 - Math.exp(-t / mean));
}

/** CDF of a deterministic value `value` (a step) — the extreme case of "zero spread". */
export function detCdf(value: number): (t: number) => number {
  return (t: number) => (t >= value ? 1 : 0);
}

/**
 * CDF of the lognormal distribution parameterized by mean and cv — as in
 * `@ops/core/dist`. Needed for the lesson "equal means, different spread".
 */
export function lognormalCdf(mean: number, cv: number): (t: number) => number {
  if (!(mean > 0)) throw new Error(`lognormalCdf: требуется mean > 0, получено ${mean}`);
  if (!(cv > 0)) throw new Error(`lognormalCdf: требуется cv > 0, получено ${cv}`);
  const s2 = Math.log(1 + cv * cv);
  const mu = Math.log(mean) - s2 / 2;
  const sigma = Math.sqrt(s2);
  return (t: number) => {
    if (t <= 0) return 0;
    return 0.5 * (1 + erf((Math.log(t) - mu) / (sigma * Math.SQRT2)));
  };
}

/**
 * Error function — Abramowitz & Stegun 7.1.26 (|ε| ≤ 1.5·10⁻⁷).
 * Local rather than from `spc.ts`: `normCdf` there follows Hart, and keeping a separate
 * implementation here gives one more independent route to normal tails.
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1
    - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592)
    * t * Math.exp(-z * z);
  return sign * y;
}

/**
 * EXACT mean response time of a fork-join system with **k = 2** homogeneous M/M/1 branches:
 * `T₂ = ((12 − ρ)/8) · 1/(μ − λ)`, ρ = λ/μ.
 *
 * Source: Nelson R., Tantawi A., "Approximate Analysis of Fork/Join Synchronization
 * in Parallel Queues", IEEE Trans. Computers 37(6):739–743, 1988 (the exact solution for
 * k=2 is due to Flatto L., Hahn S., SIAM J. Appl. Math. 44(5):1041–1053, 1984).
 *
 * Setting: Poisson flow λ, a job splits into 2 tasks, each goes to its own M/M/1 queue
 * with service rate μ, the job is complete when BOTH tasks are complete.
 *
 * Two internal verification routes built into the formula itself:
 *   · ρ → 0 gives `1.5/μ` = `H₂/μ` — agrees with `expectedMaxExponential(2, 1/μ)`,
 *     derived in a completely different way (order statistics);
 *   · the multiplier `(12 − ρ)/8` ∈ [1.375, 1.5] — i.e. a 2-branch barrier costs a 37.5 %
 *     to 50 % surcharge over a single queue, and the surcharge FALLS as the load grows
 *     (with long queues the branches are nearly synchronous anyway).
 *
 * Warning: the same paper's approximation for k > 2 is NOT included: it was only
 * available from secondary sources and not checked against the original. Pinning an
 * unverified number would create a reference that cannot be trusted.
 */
export function forkJoinK2MM1(lambda: number, mu: number): number {
  if (!(mu > 0)) throw new Error(`forkJoinK2MM1: требуется mu > 0, получено ${mu}`);
  if (!(lambda >= 0)) throw new Error(`forkJoinK2MM1: требуется lambda ≥ 0, получено ${lambda}`);
  const rho = lambda / mu;
  if (rho >= 1) return Infinity; // saturation: the branch queue is not stationary
  return ((12 - rho) / 8) / (mu - lambda);
}

/** How many times a 2-branch barrier is costlier than a single queue at the given ρ (from 1.5 down to 1.375). */
export function forkJoinK2Penalty(rho: number): number {
  if (!(rho >= 0 && rho < 1)) throw new Error(`forkJoinK2Penalty: требуется 0 ≤ rho < 1, получено ${rho}`);
  return (12 - rho) / 8;
}

/**
 * Speedup from parallelization at CONSTANT total work: one job of mean duration `τ`
 * is split into n exponential branches of `τ/n` each.
 *
 * `speedup(n) = τ / (τ·H_n/n) = n/H_n`. This is the practical counter-intuitive number:
 * 8 branches give a speedup of **2.94×, not 8×**, and the whole loss comes from the
 * spread, because one has to wait for the slowest branch. With DETERMINISTIC branches
 * the speedup would be exactly n.
 */
export function parallelSpeedup(n: number): number {
  return n / harmonicNumber(n);
}

/** Parallelization efficiency `1/H_n`: the share of capacity left after the barrier takes its cut. */
export function parallelEfficiency(n: number): number {
  return 1 / harmonicNumber(n);
}

/**
 * Measured range of applicability of the harmonic approximation `W_join ≈ τ·H_k` as an
 * estimate of the response time of a fork-join NETWORK (i.e. with queues) — by ρ.
 *
 * The numbers come from DES runs against the exact k=2 formula and against the DES
 * itself for k>2 (`packages/core/src/forkjoin.test.ts`). The approximation ignores
 * waiting in queues, so it underestimates more the higher the load. The values are the
 * RELATIVE error `(H_k·τ − T)/T`, exact for k=2.
 *
 * Read as: the harmonic approximation is usable only at ρ ≲ 0.1 (error ≈ 10 %).
 * At ρ = 0.5 it underestimates the assembly time by a factor of TWO, at ρ = 0.8 — by five.
 */
export const HARMONIC_APPROX_ERROR_K2: ReadonlyArray<{ rho: number; relError: number }> = [
  { rho: 0.0, relError: 0.0 },
  { rho: 0.05, relError: -0.046025 },
  { rho: 0.1, relError: -0.092437 },
  { rho: 0.2, relError: -0.186441 },
  { rho: 0.3, relError: -0.282051 },
  { rho: 0.5, relError: -0.478261 },
  { rho: 0.8, relError: -0.785714 },
  { rho: 0.9, relError: -0.891892 },
];

/**
 * The applicability boundary as a NUMBER: the highest utilization at which the error of
 * the harmonic approximation does not exceed 10 %.
 *
 * Obtained by solving `H₂·τ / T₂(ρ) = 0.90` with the exact k=2 formula, analytically:
 * `12(1−ρ)/(12−ρ) = 0.9` ⇒ `1.2 = 11.1·ρ` ⇒ **ρ = 1.2/11.1 = 0.108108…**
 * Substituting back into `forkJoinK2MM1` gives exactly −10.000000 % (test in
 * `forkjoin.test.ts`) — an independent check, not a restatement of the derivation.
 *
 * So the harmonic approximation has practically NO range of applicability in real
 * operation: nobody builds a system with ρ ≈ 0.11. At ρ = 0.5 the approximation
 * underestimates the assembly time by 48 %, at ρ = 0.8 — by 79 %.
 */
export const HARMONIC_APPROX_RHO_10PCT = 1.2 / 11.1;

/**
 * Exact error of the harmonic approximation at k=2 and the given ρ — from the published
 * formula, without the DES. Negative = the approximation UNDERESTIMATES.
 */
export function harmonicApproxRelErrorK2(rho: number): number {
  if (!(rho >= 0 && rho < 1)) {
    throw new Error(`harmonicApproxRelErrorK2: требуется 0 ≤ rho < 1, получено ${rho}`);
  }
  const mu = 1;
  const exact = forkJoinK2MM1(rho * mu, mu);
  const approx = harmonicNumber(2) / mu;
  return (approx - exact) / exact;
}
