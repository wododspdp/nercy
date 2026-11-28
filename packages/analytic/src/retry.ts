/**
 * Retries and the dead-letter queue: closed forms.
 *
 * Model: a processing attempt fails with probability p independently of the
 * previous ones; at most m attempts; once exhausted, the entity goes to the DLQ.
 * Number of attempts N = min(G, m), where G is geometric (attempts until the first success).
 *
 * This is the REFERENCE for DES: the simulation reaches the same numbers by a
 * different route (an event-driven run), so a discrepancy is a bug, not a
 * matter of "tuning the tolerance".
 */

function checkP(p: number): void {
  if (!(p >= 0 && p < 1)) throw new Error(`retry: вероятность отказа p должна быть в [0,1), получено ${p}`);
}

function checkM(m: number): void {
  if (!Number.isInteger(m) || m < 1) throw new Error(`retry: maxAttempts должен быть целым ≥1, получено ${m}`);
}

/**
 * Mean number of attempts per entity: `E[N] = Σ_{k=1..m} p^(k-1) = (1−p^m)/(1−p)`.
 * Derived via `E[N] = Σ_k P(N ≥ k)`, where `P(N ≥ k) = p^(k-1)`.
 */
export function expectedAttempts(pFail: number, maxAttempts: number): number {
  checkP(pFail);
  checkM(maxAttempts);
  if (pFail === 0) return 1;
  return (1 - Math.pow(pFail, maxAttempts)) / (1 - pFail);
}

/**
 * Extra load from retries: `λ_effective / λ_nominal`.
 * This is the number that explains why a system "falls over out of nowhere":
 * a naive calculation from the nominal λ does not contain it at all.
 */
export function retryLoadFactor(pFail: number, maxAttempts: number): number {
  return expectedAttempts(pFail, maxAttempts);
}

/** Share of entities that exhausted their attempts and went to the DLQ: `p^m`. */
export function dlqShare(pFail: number, maxAttempts: number): number {
  checkP(pFail);
  checkM(maxAttempts);
  return Math.pow(pFail, maxAttempts);
}

/** Share of successes on the k-th attempt, k = 1..m: `p^(k-1)·(1−p)`. Sums to 1 − p^m. */
export function successShareByAttempt(pFail: number, maxAttempts: number): number[] {
  checkP(pFail);
  checkM(maxAttempts);
  const out: number[] = [];
  for (let k = 1; k <= maxAttempts; k++) out.push(Math.pow(pFail, k - 1) * (1 - pFail));
  return out;
}

/**
 * Actual utilisation including retries versus the naive one.
 * `ρ_eff = λ·E[N]/(c·μ)`; the naive calculation gives `λ/(c·μ)` and systematically underestimates.
 */
export function effectiveRho(
  lambda: number,
  mu: number,
  servers: number,
  pFail: number,
  maxAttempts: number,
): { naive: number; effective: number; ratio: number } {
  if (!(mu > 0) || !(servers > 0)) throw new Error('retry: требуются mu>0 и servers>0');
  const naive = lambda / (servers * mu);
  const factor = retryLoadFactor(pFail, maxAttempts);
  return { naive, effective: naive * factor, ratio: factor };
}

export type BackoffSpec =
  | { kind: 'const'; delay: number }
  | { kind: 'expo'; base: number; factor?: number; cap?: number; jitter?: 'none' | 'full' };

/** Pause before attempt number `attempt` (1-based), averaged over jitter. */
export function meanBackoffOfAttempt(spec: BackoffSpec, attempt: number): number {
  if (spec.kind === 'const') return Math.max(0, spec.delay);
  const factor = spec.factor ?? 2;
  const raw = spec.base * Math.pow(factor, Math.max(0, attempt - 1));
  const capped = spec.cap === undefined ? raw : Math.min(spec.cap, raw);
  // full jitter — uniform on [0, capped]: the mean is half the peak
  return spec.jitter === 'full' ? capped / 2 : capped;
}

/**
 * Expected total backoff time per entity:
 * `Σ_{k=1..m} P(N ≥ k)·E[delay_k] = Σ_{k=1..m} p^(k-1)·E[delay_k]`.
 *
 * `chargeFirstAttempt` (default true) — whether the very first attempt pays a pause.
 * This is how a failure LOOP behaves: traversing the edge there is already a retry.
 * For direct delivery (`A → B`) the first send is not a retry and pays no
 * pause — then `false`, otherwise all traffic is charged for nothing.
 */
export function expectedBackoffTime(
  spec: BackoffSpec,
  pFail: number,
  maxAttempts: number,
  chargeFirstAttempt = true,
): number {
  checkP(pFail);
  checkM(maxAttempts);
  let sum = 0;
  for (let k = chargeFirstAttempt ? 1 : 2; k <= maxAttempts; k++) {
    sum += Math.pow(pFail, k - 1) * meanBackoffOfAttempt(spec, k);
  }
  return sum;
}
