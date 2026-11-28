/**
 * Exact references for the inventory simulator (`apps/web/src/logic/inventory-sim.ts`).
 *
 * Period convention (shared with the simulator; all formulas depend on it):
 *   receipt → expiry write-off → demand (FIFO) → position review and order;
 *   an order placed at the end of period t with lead time L arrives at the start of t+1+L.
 *   "mid-period" = (on hand at the start after receipt + on hand at the end) / 2.
 *
 * Only closed forms and the exact Markov chain solution live here — no randomness.
 */

/** Poisson probability mass function p(k) for k = 0…kMax (recurrent, no factorials). */
export function poissonPmfs(mean: number, kMax: number): number[] {
  if (!(mean >= 0) || !Number.isFinite(mean)) throw new Error(`poissonPmfs: среднее должно быть ≥0, получено ${mean}`);
  if (!Number.isInteger(kMax) || kMax < 0) throw new Error('poissonPmfs: kMax — целое ≥0');
  const out: number[] = [Math.exp(-mean)];
  for (let k = 1; k <= kMax; k++) out.push(out[k - 1]! * mean / k);
  return out;
}

export interface DeterministicRQ {
  /** order cycle length, periods */
  cycle: number;
  ordersPerPeriod: number;
  avgOnHandEnd: number;
  avgOnHandMid: number;
  /** mean backlog at period end (backorder only) */
  avgBacklog: number;
  /** share of demand shipped from the shelf immediately */
  fillRate: number;
  /** lost per cycle (lost only) */
  lostPerCycle: number;
  /** safety stock ss = R − d·L (may be < 0) */
  safety: number;
}

/**
 * (R,Q) with constant demand d and constant lead time L — the exact periodic regime.
 * Requires: Q and R multiples of d, Q ≥ d, R ≥ 0; for lost sales with a shortage — also R < Q (one order in transit).
 *
 * backorder: net stock at period end runs through ss + Q − d·k, k = 1…Q/d (for any number of orders in transit);
 *   no shortage (ss ≥ 0): end = ss + (Q−d)/2, mid = ss + Q/2 (the EOQ sawtooth), fill = 1;
 *   with shortage: unfilled per cycle = −ss = d·L − R, fill = 1 − (d·L − R)/Q.
 * lost (ss < 0): cycle C = (Q + d·L − R)/d, lost per cycle d·L − R, fill = Q/(Q + d·L − R),
 *   end = Q(Q−d)/(2dC), mid = Q²/(2dC).
 */
export function deterministicRQ(d: number, L: number, R: number, Q: number, mode: 'backorder' | 'lost'): DeterministicRQ {
  if (!(d > 0) || !Number.isInteger(d)) throw new Error('deterministicRQ: d — целое > 0');
  if (!Number.isInteger(L) || L < 0) throw new Error('deterministicRQ: L — целое ≥ 0');
  if (!Number.isInteger(R) || R < 0 || R % d !== 0) throw new Error('deterministicRQ: R — целое ≥ 0, кратное d');
  if (!Number.isInteger(Q) || Q < d || Q % d !== 0) throw new Error('deterministicRQ: Q — целое ≥ d, кратное d');
  const ss = R - d * L;
  const n = Q / d;
  if (mode === 'lost' && ss < 0) {
    // at R ≥ Q the position "on hand + Q" drops to R before the receipt — more than one order is in transit,
    // and the cycle formula (Q + d·L − R)/d is wrong (counterexample d=10, L=5, R=30, Q=10). No closed form exists here.
    if (R >= Q) throw new Error('deterministicRQ: при потере продаж и дефиците (R < d·L) нужна R < Q — иначе в пути несколько заказов');
    const lost = -ss;
    const C = (Q + lost) / d;
    return {
      cycle: C, ordersPerPeriod: 1 / C, avgOnHandEnd: (Q * (Q - d)) / (2 * d * C), avgOnHandMid: (Q * Q) / (2 * d * C),
      avgBacklog: 0, fillRate: Q / (Q + lost), lostPerCycle: lost, safety: ss,
    };
  }
  let end = 0; let mid = 0; let back = 0; let short = 0;
  for (let k = 1; k <= n; k++) {
    const net = ss + Q - d * k;
    end += Math.max(net, 0);
    back += Math.max(-net, 0);
    mid += (Math.max(net + d, 0) + Math.max(net, 0)) / 2;
    short += Math.min(d, Math.max(-net, 0));
  }
  return {
    cycle: n, ordersPerPeriod: d / Q, avgOnHandEnd: end / n, avgOnHandMid: mid / n, avgBacklog: back / n,
    fillRate: 1 - short / Q, lostPerCycle: 0, safety: ss,
  };
}

export interface SsPoissonL0 {
  /** stationary distribution of the level at period start y = s+1…S */
  levels: number[];
  probs: number[];
  /** share of periods without a shortage: Σπ(y)·P(D ≤ y) */
  readyRate: number;
  /** share of demand served from the shelf: Σπ(y)·E[min(D,y)] / λ */
  fillRate: number;
  ordersPerPeriod: number;
  avgOnHandEnd: number;
  avgOnHandMid: number;
  /** E[(D−y)+]: lost per period (lost) = backlogged at period end (backorder) */
  shortPerPeriod: number;
}

/**
 * (s,S), review every period, demand Poisson(λ), lead time 0 (the order arrives by the next period).
 * The level at period start y ∈ {s+1…S} is a Markov chain: y → y−k if y−k > s, otherwise → S.
 * With lead time 0 backorder and lost sales give the same chain (the backlog is cleared by the receipt before the next demand).
 * The stationary distribution is the exact solution of a linear system (Gauss with pivoting).
 */
export function exactSsPoissonL0(lambda: number, s: number, S: number): SsPoissonL0 {
  if (!(lambda > 0) || !Number.isFinite(lambda)) throw new Error('exactSsPoissonL0: λ > 0');
  if (!Number.isInteger(s) || !Number.isInteger(S) || s < 0 || S <= s) throw new Error('exactSsPoissonL0: целые 0 ≤ s < S');
  const n = S - s;
  const pmf = poissonPmfs(lambda, S);
  const cdf: number[] = [];
  pmf.reduce((acc, p, i) => { cdf[i] = acc + p; return cdf[i]!; }, 0);
  const lv = (i: number): number => s + 1 + i;
  // P[i][j] — transition from level lv(i) to lv(j)
  const P: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    const y = lv(i);
    let stay = 0;
    for (let k = 0; y - k > s; k++) { P[i]![y - k - s - 1]! += pmf[k]!; stay += pmf[k]!; }
    P[i]![n - 1]! += 1 - stay;
  }
  // (Pᵀ − I)π = 0, the last row is replaced by Σπ = 1
  const A: number[][] = Array.from({ length: n }, (_, r) => Array.from({ length: n + 1 }, (_, c) => (c === n ? 0 : P[c]![r]! - (r === c ? 1 : 0))));
  for (let c = 0; c <= n; c++) A[n - 1]![c] = 1;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  const pi = A.map((row, i) => row[n]! / row[i]!);
  let ready = 0; let served = 0; let orders = 0; let end = 0; let mid = 0;
  for (let i = 0; i < n; i++) {
    const y = lv(i);
    ready += pi[i]! * cdf[y]!;
    // E[min(D,y)] = Σ_{k<y} k·p(k) + y·P(D ≥ y);  E[(y−D)+] = y − E[min(D,y)]
    let em = 0;
    for (let k = 0; k < y; k++) em += k * pmf[k]!;
    em += y * (1 - (y > 0 ? cdf[y - 1]! : 0));
    served += pi[i]! * em;
    end += pi[i]! * (y - em);
    mid += pi[i]! * (y + (y - em)) / 2;
    orders += pi[i]! * (1 - (y - s - 1 >= 0 ? cdf[y - s - 1]! : 0));
  }
  return {
    levels: Array.from({ length: n }, (_, i) => lv(i)), probs: pi, readyRate: ready, fillRate: served / lambda,
    ordersPerPeriod: orders, avgOnHandEnd: end, avgOnHandMid: mid, shortPerPeriod: lambda - served,
  };
}

export interface BaseStockPoisson {
  /** E[N] — mean of "period demand + in transit": λ·(E[L] + 1) */
  mean: number;
  /** P(period ends with no backlog) = P(N ≤ S) */
  probNoBacklog: number;
  avgBacklog: number;
  avgOnHandEnd: number;
}

/**
 * Base-stock (order up to S every period, i.e. (s,S) with s = S−1), backorder, demand Poisson(λ), RANDOM iid lead time
 * (order crossover allowed), `leadProbs[l]` = P(L = l), l = 0…Lmax.
 *
 * Net stock at the end of period t = S − N, N = D_t + Σ_{j≥1} D_{t−j}·B_j, B_j ~ Bernoulli(P(L ≥ j)) — the order of
 * period t−j (it equals the demand D_{t−j}) is still in transit. The terms are independent, but an order travels
 * WHOLE: this is NOT unit-wise thinning, and N is not Poisson (a first version of the reference assumed so and
 * diverged from the simulation by 3–7 pp — a test caught it). The distribution of N is an exact convolution: term j
 * is 0 with probability 1 − p_j + p_j·e^{−λ}, and k > 0 with probability p_j·Pois(k).
 * P(N ≤ S) and E[(S−N)+] need probabilities only up to S — the convolution truncated at S is exact for them.
 * The mean E[N] = λ·(E[L]+1) always holds; with constant L the answer coincides with Poisson(λ(L+1)).
 */
export function exactBaseStockPoisson(lambda: number, S: number, leadProbs: readonly number[]): BaseStockPoisson {
  if (!(lambda > 0)) throw new Error('exactBaseStockPoisson: λ > 0');
  if (!Number.isInteger(S) || S < 0) throw new Error('exactBaseStockPoisson: S — целое ≥ 0');
  if (leadProbs.length === 0 || leadProbs.some((p) => !(p >= 0)) || Math.abs(leadProbs.reduce((a, b) => a + b, 0) - 1) > 1e-9) {
    throw new Error('exactBaseStockPoisson: leadProbs — распределение срока (P(L=l) ≥ 0, сумма 1)');
  }
  const pois = poissonPmfs(lambda, S);
  let meanLead = 0;
  leadProbs.forEach((p, l) => { meanLead += p * l; });
  // term j = 0 — the period's own demand
  let acc = pois.slice();
  for (let j = 1; j < leadProbs.length; j++) {
    let pj = 0;
    for (let l = j; l < leadProbs.length; l++) pj += leadProbs[l]!;
    if (pj === 0) continue;
    const f = pois.map((p, k) => (k === 0 ? 1 - pj + pj * p : pj * p));
    const next = new Array<number>(S + 1).fill(0);
    for (let a = 0; a <= S; a++) for (let b = 0; a + b <= S; b++) next[a + b]! += acc[a]! * f[b]!;
    acc = next;
  }
  const mu = lambda * (meanLead + 1);
  let cdf = 0; let onHand = 0;
  for (let k = 0; k <= S; k++) { cdf += acc[k]!; onHand += (S - k) * acc[k]!; }
  return { mean: mu, probNoBacklog: cdf, avgOnHandEnd: onHand, avgBacklog: mu - S + onHand };
}
