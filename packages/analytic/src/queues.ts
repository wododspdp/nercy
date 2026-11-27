/**
 * Closed forms of queueing theory. Pure functions, no side effects.
 * Sources: Hopp & Spearman, Factory Physics, ch. 7–9.
 */

export interface MM1Result {
  rho: number;
  /** mean number in system */
  L: number;
  /** mean number in queue (excluding those in service) */
  Lq: number;
  /** mean time in system */
  W: number;
  /** mean waiting time in queue */
  Wq: number;
}

/**
 * M/M/1: Poisson arrivals (rate λ), exponential service (rate μ).
 * Requires ρ = λ/μ < 1 (stationarity).
 */
export function mm1(lambda: number, mu: number): MM1Result {
  if (lambda <= 0 || mu <= 0) throw new Error('mm1: lambda и mu должны быть > 0');
  const rho = lambda / mu;
  if (rho >= 1) throw new Error(`mm1: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  const L = rho / (1 - rho);
  const Lq = (rho * rho) / (1 - rho);
  const W = 1 / (mu - lambda);
  const Wq = rho / (mu - lambda);
  return { rho, L, Lq, W, Wq };
}

/** Little's law: L = λ·W. Returns L. */
export function little(lambda: number, W: number): number {
  return lambda * W;
}

/**
 * Erlang C: probability of waiting P(Wq>0) for M/M/c.
 * a = λ/μ (offered load, erlangs), c servers, ρ = a/c < 1.
 */
export function erlangC(a: number, c: number): number {
  if (c <= 0 || a <= 0) throw new Error('erlangC: a и c должны быть > 0');
  // Erlang C is defined for an integer number of servers; on a fractional c the
  // result is garbage, and this function is the REFERENCE of the task grader —
  // so integrality is checked, as in erlangB/mmck/mm1k
  if (!Number.isInteger(c)) throw new Error(`erlangC: c — целое число серверов, получено ${c}`);
  const rho = a / c;
  if (rho >= 1) throw new Error(`erlangC: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  /**
   * The series is normalised by its last term: `r_n = (a^n/n!) / (a^c/c!)`, computed
   * downwards from `r_c = 1` via `r_{n-1} = r_n · n/a`. A direct `a^n/n!` at a≈1000
   * overflows to Infinity and the result silently became NaN (at λ=1000
   * `mmc(...).Lq` returned NaN instead of a number). Here all terms are bounded.
   *
   * `C = 1 / (1 + (1−ρ)·Σ_{n<c} r_n)` — the same identity, different arithmetic.
   * The route still does NOT use erlangB: the cross-check is preserved.
   */
  let r = 1; // r_c
  let sum = 0; // Σ_{n=0}^{c-1} r_n
  for (let n = c; n >= 1; n--) {
    r = (r * n) / a; // r_{n-1}
    sum += r;
  }
  return 1 / (1 + (1 - rho) * sum);
}

/**
 * Erlang B (M/M/c/c, a loss system without a queue): blocking probability.
 * Erlang recursion (numerically stable, no factorials):
 *   B(0,a)=1;  B(n,a) = a·B(n−1,a) / (n + a·B(n−1,a)).
 * a = λ/μ (offered load, erlangs), c — number of servers. INDEPENDENT of the
 * series sum in erlangC() → serves as a cross-check.
 */
export function erlangB(a: number, c: number): number {
  if (a <= 0) throw new Error('erlangB: a > 0');
  if (c < 1 || !Number.isInteger(c)) throw new Error('erlangB: c — целое ≥ 1');
  let b = 1;
  for (let n = 1; n <= c; n++) b = (a * b) / (n + a * b);
  return b;
}

export interface MMcResult {
  rho: number;
  pWait: number;
  Lq: number;
  Wq: number;
  W: number;
  L: number;
}

/** M/M/c: c parallel servers, rate μ each. */
export function mmc(lambda: number, mu: number, c: number): MMcResult {
  if (lambda <= 0 || mu <= 0 || c <= 0) throw new Error('mmc: параметры должны быть > 0');
  if (!Number.isInteger(c)) throw new Error(`mmc: c — целое число серверов, получено ${c}`);
  const a = lambda / mu;
  const rho = a / c;
  if (rho >= 1) throw new Error(`mmc: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  const pWait = erlangC(a, c);
  const Wq = pWait / (c * mu - lambda);
  const W = Wq + 1 / mu;
  const Lq = lambda * Wq;
  const L = lambda * W;
  return { rho, pWait, Lq, Wq, W, L };
}

export interface MM1KResult {
  rho: number;
  /** probability of an empty system */
  p0: number;
  /** probability of a full system (a job is lost) */
  pK: number;
  /** effective throughput = μ·(1−p0) = λ·(1−pK) */
  throughput: number;
  /** share of lost jobs */
  lossFraction: number;
}

/**
 * M/M/1/K with losses: Poisson arrivals λ, exponential service μ,
 * K = system capacity (in queue + in service). Full system → the job is lost.
 * Allows ρ ≥ 1 (a finite system is always stationary).
 */
export function mm1k(lambda: number, mu: number, K: number): MM1KResult {
  if (lambda <= 0 || mu <= 0) throw new Error('mm1k: λ, μ > 0');
  if (K < 1 || !Number.isInteger(K)) throw new Error('mm1k: K — целое ≥ 1');
  const rho = lambda / mu;
  let p0: number;
  let pK: number;
  if (Math.abs(rho - 1) < 1e-12) {
    p0 = 1 / (K + 1);
    pK = 1 / (K + 1);
  } else if (rho > 1) {
    /**
     * `Math.pow(rho, K+1)` at ρ=2, K=1200 gives Infinity, and `pK` became NaN.
     * For ρ>1 we divide numerator and denominator by ρ^(K+1):
     * `p0 = (ρ−1)/(ρ^(K+1) − 1)` is computed via ρ^(-(K+1)), and `pK = p0·ρ^K`
     * is rewritten as `(ρ−1)/(ρ − ρ^(-K))` — all powers are negative, so there is
     * no overflow.
     */
    const invPow = Math.pow(rho, -(K + 1)); // → 0 for large K, not Infinity
    p0 = ((rho - 1) * invPow) / (1 - invPow);
    pK = (rho - 1) / (rho - Math.pow(rho, -K));
  } else {
    p0 = (1 - rho) / (1 - Math.pow(rho, K + 1));
    pK = p0 * Math.pow(rho, K);
  }
  const throughput = mu * (1 - p0);
  return { rho, p0, pK, throughput, lossFraction: pK };
}

export interface MMcKResult {
  /**
   * OFFERED load a/c = λ/(c·μ). In a loss system it may be ≥ 1 and is NOT equal
   * to the share of time the servers are busy.
   *
   * Note (cross-validation with SimPy): this field is easy to confuse with `rho`
   * from the simulator's `StationMetrics`, which is the CARRIED utilisation. In
   * one comparison scenario they were 1.2 vs 0.883 — a factor of 1.36, and a
   * direct comparison would look like "a 36% engine error" although both values
   * are correct and simply different. Use `rhoActual` to compare with the simulator.
   */
  rho: number;
  /**
   * CARRIED utilisation: the share of server-time spent in service,
   * `λ·(1−pBlock)/(c·μ)`. This is what the simulator computes, and it never
   * exceeds 1.
   */
  rhoActual: number;
  p0: number;
  /** probability of a full system (blocking/loss) = p_K */
  pBlock: number;
  /** share of lost jobs = pBlock */
  lossFraction: number;
  /** effective throughput = λ·(1−pBlock) */
  throughput: number;
  /** mean number in queue (excluding those in service) */
  Lq: number;
  /** mean number in system */
  L: number;
  /** mean wait in queue (over accepted jobs): Wq = Lq / λ_eff */
  Wq: number;
}

/**
 * M/M/c/K with losses: c servers (rate μ each), system capacity K (in queue
 * + in service), K ≥ c. Full system → the job is lost. Allows ρ ≥ 1
 * (a finite system is always stationary).
 *   p_n = a^n/n!·p0            for 0 ≤ n ≤ c
 *   p_n = a^n/(c!·c^{n−c})·p0  for c < n ≤ K
 * Special cases (cross-checks): c=1 → M/M/1/K; K=c → Erlang B (M/M/c/c).
 */
export function mmck(lambda: number, mu: number, c: number, K: number): MMcKResult {
  if (lambda <= 0 || mu <= 0) throw new Error('mmck: λ, μ > 0');
  if (c < 1 || !Number.isInteger(c)) throw new Error('mmck: c — целое ≥ 1');
  if (K < c || !Number.isInteger(K)) throw new Error('mmck: K — целое ≥ c');
  const a = lambda / mu;
  const rho = a / c;
  // unnormalised weights t_n
  const t: number[] = new Array(K + 1).fill(0);
  t[0] = 1;
  for (let n = 1; n <= K; n++) {
    // t_n = t_{n-1} · a / min(n, c)
    t[n] = (t[n - 1]! * a) / Math.min(n, c);
  }
  /**
   * At a ≳ 709 the weights overflow to Infinity and ALL metrics became NaN
   * (`mmck(1000, 1, 1050, 1100)` → NaN). The weights are unnormalised, so they can
   * be divided by the maximum — the probabilities do not change and the overflow goes away.
   */
  let maxT = 0;
  for (let n = 0; n <= K; n++) if (t[n]! > maxT) maxT = t[n]!;
  if (!Number.isFinite(maxT) || maxT === 0) {
    // the largest weight has already overflowed — recompute on a log scale
    const logT: number[] = new Array(K + 1).fill(0);
    for (let n = 1; n <= K; n++) logT[n] = logT[n - 1]! + Math.log(a) - Math.log(Math.min(n, c));
    // `Math.max(...logT)` spreads the array into arguments and throws a RangeError
    // at K ≳ 125 000 — compute the maximum in a loop
    let maxLog = -Infinity;
    for (let n = 0; n <= K; n++) if (logT[n]! > maxLog) maxLog = logT[n]!;
    for (let n = 0; n <= K; n++) t[n] = Math.exp(logT[n]! - maxLog);
  } else {
    for (let n = 0; n <= K; n++) t[n] = t[n]! / maxT;
  }
  let sum = 0;
  for (let n = 0; n <= K; n++) sum += t[n]!;
  /**
   * `p0 = t[0]/sum`, NOT `1/sum`: after normalisation `t[0]` is no longer one.
   * With `1/sum` the function returned the true p0 multiplied by maxT — at a=8,
   * c=4, K=30 the error was a factor of 1.15e10, and the distribution
   * reconstructed from the docstring gave Σp_n = 2.88 instead of 1. The other
   * metrics were right: the factor cancelled in the product `t[n]·p0`.
   *
   * The anchor in textbook-tables checked `mmck(0.5, 1, 1, 3)`, where a<1 →
   * maxT = t[0] = 1, i.e. it was blind to scale by construction.
   */
  // normalisation is kept separate from p0: `p_n = t[n]·norm`. Using p0 itself as
  // the norm (1/sum) works only as long as t[0] is one
  const norm = 1 / sum;
  const p0 = t[0]! * norm;
  const pBlock = t[K]! * norm;
  const throughput = lambda * (1 - pBlock);
  let L = 0;
  let Lq = 0;
  for (let n = 0; n <= K; n++) {
    const pn = t[n]! * norm;
    L += n * pn;
    Lq += Math.max(n - c, 0) * pn;
  }
  const Wq = Lq / throughput; // λ_eff = throughput = λ(1−pBlock)
  // carried utilisation: computed from the ACCEPTED flow, so it is always ≤ 1,
  // unlike the offered load `rho` (see the MMcKResult docstring)
  const rhoActual = throughput / (c * mu);
  return { rho, rhoActual, p0, pBlock, lossFraction: pBlock, throughput, Lq, L, Wq };
}

/**
 * Kingman's approximation (VUT) for G/G/1:
 *   Wq ≈ ((Ca² + Cs²) / 2) · (ρ / (1 − ρ)) · τ
 * where τ = mean service time, Ca²/Cs² — squared CVs of arrivals/service.
 * At Ca²=Cs²=1 (M/M/1) it gives the EXACT Wq.
 */
export function kingmanWq(
  rho: number,
  ca2: number,
  cs2: number,
  meanServiceTime: number,
): number {
  if (rho >= 1) throw new Error(`kingman: ρ=${rho.toFixed(3)} ≥ 1`);
  return ((ca2 + cs2) / 2) * (rho / (1 - rho)) * meanServiceTime;
}

/**
 * Multi-server Kingman approximation (Sakasegawa) for G/G/c:
 *   Wq ≈ ((Ca²+Cs²)/2) · (ρ^(√(2(c+1))−1) / (c·(1−ρ))) · τ
 * τ = mean service time per server. At c=1 it reduces to kingmanWq.
 */
export function kingmanWqMultiServer(
  rho: number,
  ca2: number,
  cs2: number,
  meanServiceTime: number,
  c: number,
): number {
  if (rho >= 1) throw new Error(`kingman(c): ρ=${rho.toFixed(3)} ≥ 1`);
  const expo = Math.sqrt(2 * (c + 1)) - 1;
  return ((ca2 + cs2) / 2) * (Math.pow(rho, expo) / (c * (1 - rho))) * meanServiceTime;
}

export interface PoolingResult {
  /** Wq in ONE of m separate M/M/1 queues (λ on its own server μ). */
  wqSeparate: number;
  /** Wq in the pooled M/M/m (total flow m·λ on m servers μ). */
  wqPooled: number;
  /** wqPooled / wqSeparate < 1 — the gain from pooling (reduced waiting). */
  ratio: number;
}

/**
 * "Separate vs pool" comparison: m independent flows λ, each on its own
 * server μ (m M/M/1 queues) VERSUS one shared queue m·λ on m servers μ (M/M/m).
 * Same total utilisation ρ=λ/μ, but the pool cuts the wait.
 */
export function poolingComparison(lambda: number, mu: number, m: number): PoolingResult {
  if (m < 2 || !Number.isInteger(m)) throw new Error('pooling: m — целое ≥ 2');
  const wqSeparate = mm1(lambda, mu).Wq;
  const wqPooled = mmc(m * lambda, mu, m).Wq;
  return { wqSeparate, wqPooled, ratio: wqPooled / wqSeparate };
}

/**
 * Pollaczek–Khinchine (M/G/1), reference corpus §2.6:
 *   Wq = (ρ/(1−ρ)) · ((1 + Cs²)/2) · E[S],  ρ = λ·E[S].
 * The wait depends on the VARIANCE of service, not only on its mean.
 * Special cases (cross-checks): Cs²=1 → M/M/1 (Wq = ρ/(μ−λ));
 * Cs²=0 → M/D/1 (Wq = ρ/(2(1−ρ))·E[S] — half of M/M/1).
 */
export function pollaczekKhinchineWq(lambda: number, meanService: number, cs2: number): number {
  if (lambda <= 0 || meanService <= 0) throw new Error('pollaczekKhinchine: λ и E[S] должны быть > 0');
  if (cs2 < 0) throw new Error('pollaczekKhinchine: Cs² ≥ 0');
  const rho = lambda * meanService;
  if (rho >= 1) throw new Error(`pollaczekKhinchine: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  return (rho / (1 - rho)) * ((1 + cs2) / 2) * meanService;
}

/**
 * Approximation of the SCV of the DEPARTURE process (Whitt linking equation) for G/G/c:
 *   cd² ≈ 1 + (1−ρ²)(ca²−1) + (ρ²/√c)(cs²−1)
 * At c=1 it is algebraically ≡ the reference-corpus §2.7 form: cd² = (1−ρ²)·ca² + ρ²·cs².
 * Links arrival/service variability to the variability of a node's output —
 * the basis of network decomposition (one node's output = the next one's input).
 * EXACT for M/M/1 (Burke's theorem: cd²=1, departures are Poisson).
 * Defined on the CLOSED [0,1]: ρ=0 → cd²=ca² (the node is transparent),
 * ρ=1 (saturation) → cd² = 1 + (cs²−1)/√c; at c=1 → cs² (departures are set by service).
 */
export function departureScv(rho: number, ca2: number, cs2: number, c = 1): number {
  if (rho < 0 || rho > 1) throw new Error(`departureScv: ρ=${rho} вне [0,1]`);
  if (c < 1 || !Number.isInteger(c)) throw new Error('departureScv: c — целое ≥ 1');
  return 1 + (1 - rho * rho) * (ca2 - 1) + ((rho * rho) / Math.sqrt(c)) * (cs2 - 1);
}

/**
 * Saturated 2-machine line, exponential service μ each, buffer 0,
 * blocking-after-service, the first machine never starves. A 3-state CTMC
 * (W1W2, B1W2, W1I2), π=(1/3,1/3,1/3) → throughput = μ·P(M2 working) = (2/3)·μ.
 */
export function saturatedTwoMachineNoBuffer(mu: number): number {
  return (2 / 3) * mu;
}

/* ───────────────────────── Delay node ───────────────────────── */

export interface MGInfinityResult {
  /** mean number "in transit" = λ·E[S] (Little's law with infinite servers) */
  L: number;
  /**
   * Variance of the number in transit. With Poisson arrivals the number in an
   * M/G/∞ system is POISSON distributed, so the variance EQUALS the mean — an
   * external theorem (Takács), not our fit, and therefore usable as a SECOND
   * independent route for checking the engine.
   */
  variance: number;
  /** time in system = the transit time itself: there is nothing to wait for */
  W: number;
  /** wait in queue — IDENTICALLY zero, there is no queue */
  Wq: 0;
}

/**
 * M/G/∞ — a node without a queue: as many servers as needed.
 *
 * THE KEY PROPERTY THAT MAKES THIS A SEPARATE MODEL: the result does NOT DEPEND
 * on the shape of the time distribution — only on its mean. A road where half
 * the cars take one hour and half take three, and a road where all take exactly
 * two, give THE SAME mean number in transit. Variability creates no queue here
 * because there is no queue at all; the exact opposite of a station, where cv²
 * enters Wq as the first factor (Kingman).
 *
 * It also follows that "utilisation" is undefined for such a node: occupancy
 * cannot be divided by the number of servers, there are infinitely many.
 * Printing ρ = 0 or ρ = 1 there is equally wrong — the quantity does not exist.
 */
export function mgInfinity(lambda: number, meanTime: number): MGInfinityResult {
  if (!(lambda > 0)) throw new Error(`mgInfinity: λ=${lambda} должна быть > 0`);
  if (!(meanTime >= 0)) throw new Error(`mgInfinity: E[S]=${meanTime} должно быть ≥ 0`);
  const L = lambda * meanTime;
  return { L, variance: L, W: meanTime, Wq: 0 };
}
