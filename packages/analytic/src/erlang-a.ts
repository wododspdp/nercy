/**
 * Erlang A (M/M/c+M): a queue that customers ABANDON before being served.
 *
 * Why a separate model. The rest of the analytics assumes a queue where a
 * customer waits indefinitely (Erlang C, M/M/c, Kingman). In a real job flow
 * that is wrong exactly where it matters most: under overload a person does
 * not stand in the queue forever — they leave. A model without patience gives
 * Wq → ∞ and "the system is unstable" in this regime, although the live system
 * works and pays for overload not with waiting but with LOST jobs. These are
 * different diagnoses and different decisions: in the second case "add a
 * buffer" is pointless.
 *
 * Model: Poisson arrivals λ, exponential service μ, c servers, each customer's
 * patience ~ Exp(θ) (mean patience 1/θ). A customer who has entered service no
 * longer abandons.
 *
 * Birth-death process over the number of jobs in the system n:
 *   birth:  λ              (for any n)
 *   death:  n·μ            for n ≤ c  (service)
 *           c·μ + (n−c)·θ  for n > c  (service + abandonment from the queue)
 *
 * Hence p_n as a product of ratios — an exact solution, not an approximation.
 *
 * KEY PROPERTY, the reason the model is needed: the chain is ERGODIC AT ANY
 * load, including ρ ≥ 1. The death rate grows without bound in n (each extra
 * job in the queue adds θ), so the series always converges. "The queue goes
 * to infinity" is a property of the model WITHOUT patience, not of reality.
 *
 * ANTI-CIRCULARITY (project rule): this file implements the recurrent route
 * (product of ratios). It is checked by a DIFFERENT route — a direct solution
 * of the balance equations of the truncated chain via `solveLinear` (Gauss
 * with pivoting) in the tests, plus the limit θ→0 to the independently
 * implemented Erlang C.
 */

/**
 * Limit on the number of states. The tail p_n decays faster than geometrically
 * (the denominator grows linearly in n), so cutting off here is not an
 * approximation but a guard against an infinite loop on degenerate input.
 */
export const ERLANG_A_MAX_STATES = 100_000;

/** Relative tail contribution below which the summation stops. */
const TAIL_EPS = 1e-14;

export interface ErlangAResult {
  /** share of customers who left WITHOUT being served */
  pAbandon: number;
  /** share of customers who had to wait (no server was free on arrival) */
  pWait: number;
  /** mean number waiting in the queue */
  Lq: number;
  /** mean time in the queue over ALL arrivals (including those who abandoned): Lq/λ */
  Wq: number;
  /**
   * UPPER BOUND on the mean wait of those who were served: Lq/throughput.
   * This is NOT the exact E[Wq | served]: Lq also includes the time spent in the
   * queue by those who abandoned, while it is divided only by those served. The
   * exact formula needs the virtual waiting-time distribution and is not derived
   * here — hence the value is named a bound, not a "waiting time". Presenting it
   * as exact would be passing off one quantity as another.
   */
  WqServedUpper: number;
  /** actual served flow: λ·(1−pAbandon) */
  throughput: number;
  /** server utilization by jobs ACTUALLY served: λ(1−pAbandon)/(cμ) */
  rhoEffective: number;
  /** mean number of jobs in the system (queue + in service) */
  L: number;
  /** how many states were actually summed — so that the cut-off is visible, not implied */
  states: number;
}

/**
 * Erlang A: M/M/c+M with exponential patience.
 *
 * @param lambda arrival rate (>0)
 * @param mu     service rate of ONE server (>0)
 * @param c      number of servers (integer ≥1)
 * @param theta  abandonment rate from the queue (>0); mean patience = 1/theta
 */
export function erlangA(lambda: number, mu: number, c: number, theta: number): ErlangAResult {
  if (!Number.isFinite(lambda) || lambda <= 0) throw new Error('erlangA: λ должно быть положительным');
  if (!Number.isFinite(mu) || mu <= 0) throw new Error('erlangA: μ должно быть положительным');
  if (!Number.isInteger(c) || c < 1) throw new Error('erlangA: c должно быть целым ≥ 1');
  if (!Number.isFinite(theta) || theta <= 0) {
    // θ=0 is a different model (Erlang C), and it is NOT a limiting case as far as
    // the code is concerned: at θ=0 and ρ≥1 the series diverges. Throw instead of a silent NaN.
    throw new Error('erlangA: θ должно быть положительным; терпение ∞ — это Erlang C (erlangC/mmc)');
  }

  /**
   * Unnormalized weights w_n = p_n / p_0, computed recurrently.
   * Normalization comes last — otherwise a^n/n! overflows already at a ≳ 170 (the
   * same pitfall as in erlangC and mmck: Math.pow went to ∞ and produced NaN).
   */
  let w = 1;          // w_0
  let sumAll = 1;     // Σ w_n
  let sumBusy = 0;    // Σ_{n≥c} w_n — all states with no free server
  let sumQueue = 0;   // Σ_{n>c} (n−c)·w_n — queue length
  let sumL = 0;       // Σ n·w_n
  let states = 1;

  /**
   * RESCALING. The weights grow while λ exceeds the current death rate and on
   * large c overflow to Infinity: `erlangA(700,1,720,0.5)` was computed, while
   * `erlangA(720,1,740,0.5)` returned NaN everywhere. A silent NaN in a
   * REFERENCE is worse than a throw: gates downstream rely on it, and a
   * mismatch would look like an engine defect. All accumulators are kept on one
   * scale and divided together when the weight grows too large.
   */
  const RESCALE_AT = 1e250;
  const rescale = (): void => {
    const k = 1e-200;
    w *= k; sumAll *= k; sumBusy *= k; sumQueue *= k; sumL *= k;
  };

  for (let n = 1; n < ERLANG_A_MAX_STATES; n++) {
    const death = n <= c ? n * mu : c * mu + (n - c) * theta;
    w = (w * lambda) / death;
    sumAll += w;
    sumL += n * w;
    if (n >= c) sumBusy += w;
    if (n > c) sumQueue += (n - c) * w;
    states = n + 1;
    if (w > RESCALE_AT) rescale();
    // tail exhausted: both the weight itself and its contribution to the queue are negligible
    if (n > c && w < TAIL_EPS * sumAll && (n - c) * w < TAIL_EPS * Math.max(sumQueue, 1e-300)) break;
  }
  /**
   * Hitting the state ceiling means an UNSUMMED tail, not "it worked".
   * At θ=1e-4 the series did not converge within 100 000 states and all metrics
   * came out as NaN without a word. Now it is a loud failure: a reference that
   * silently returns NaN poisons everything that relies on it.
   */
  if (states >= ERLANG_A_MAX_STATES) {
    throw new Error(
      `erlangA: ряд не сошёлся за ${ERLANG_A_MAX_STATES} состояний (λ=${lambda}, μ=${mu}, c=${c}, θ=${theta}). ` +
      `При очень малом θ очередь почти не рассасывается уходами — это уже режим Erlang C, ` +
      `и приближать его этой формулой нельзя.`,
    );
  }
  if (!Number.isFinite(sumAll) || sumAll <= 0) {
    throw new Error(`erlangA: нормировка не считается (λ=${lambda}, μ=${mu}, c=${c}, θ=${theta})`);
  }

  const p0 = 1 / sumAll;
  const Lq = sumQueue * p0;
  const L = sumL * p0;
  const pWait = sumBusy * p0;

  /**
   * Share of abandoned customers. By flow conservation: abandonment flow = θ·Lq
   * (each waiting customer leaves at rate θ), so its share of the arrival flow is
   * θ·Lq/λ. This is an IDENTITY of the process, not an approximation; the tests
   * check it by a second route — the balance λ = throughput + abandonment on the
   * solution of the truncated chain.
   */
  const pAbandon = (theta * Lq) / lambda;
  const throughput = lambda * (1 - pAbandon);

  /**
   * Wq over ALL arrivals (Little's law for the queue: it also holds those who
   * will abandon). Dividing the same Lq by throughput is a DIFFERENT quantity
   * and it overestimates: see the comment on the `WqServedUpper` field.
   */
  const Wq = Lq / lambda;

  return {
    pAbandon,
    pWait,
    Lq,
    Wq,
    WqServedUpper: throughput > 0 ? Lq / throughput : NaN,
    throughput,
    rhoEffective: throughput / (c * mu),
    L,
    states,
  };
}

/**
 * State weights of the truncated chain (unnormalized, w_0 = 1) — an auxiliary
 * route for the tests: they are used to build balance equations solved by an
 * INDEPENDENT algorithm (Gauss), not by the same product of ratios.
 */
export function erlangAWeights(
  lambda: number, mu: number, c: number, theta: number, nMax: number,
): number[] {
  const w = [1];
  for (let n = 1; n <= nMax; n++) {
    const death = n <= c ? n * mu : c * mu + (n - c) * theta;
    w.push((w[n - 1]! * lambda) / death);
  }
  return w;
}
