/**
 * Unit economics: closed forms.
 *
 * While the SLO was a hard pass/fail gate, the winning strategy was degenerate:
 * "take the minimum number of servers that still passes". A real choice appears
 * when waiting COSTS money: then the cost has a minimum, not just a boundary.
 *
 * REFERENCE for the DES (project invariant: numbers come from here and from the
 * engine, never from an LLM).
 */
import { mmc } from './queues.js';

/**
 * Waiting multiplier `ρ/(1−ρ)` — the reason "load it to the limit" is ruinous.
 * At ρ=0.5 it equals 1, at ρ=0.95 — 19: the delay component grows 19 times,
 * not 1.9 times as linear intuition suggests.
 */
export function waitingMultiplier(rho: number): number {
  if (!(rho >= 0)) throw new Error(`waitingMultiplier: ρ должна быть ≥0, получено ${rho}`);
  if (rho >= 1) return Number.POSITIVE_INFINITY;
  return rho / (1 - rho);
}

/**
 * Unit cost of one job as a function of utilization (M/M/1 approximation):
 * `C(ρ) = k/(ρ·μ) + h·ρ/(μ·(1−ρ))`
 * — first term: capacity spread over jobs (falls as ρ grows),
 * — second term: cost of waiting (a hyperbola).
 * `k` — cost of a unit of capacity per unit time, `h` — cost of a job's waiting.
 */
export function unitCostAtUtilization(rho: number, mu: number, k: number, h: number): number {
  if (!(mu > 0)) throw new Error('unitCostAtUtilization: требуется mu>0');
  if (!(rho > 0)) throw new Error('unitCostAtUtilization: требуется rho>0');
  if (rho >= 1) return Number.POSITIVE_INFINITY;
  return k / (rho * mu) + (h * rho) / (mu * (1 - rho));
}

/**
 * Optimal utilization from PRICES, not from habit: `(1−ρ*)/ρ* = √(h/k)`,
 * hence `ρ* = 1/(1 + √(h/k))`. The costlier the waiting, the lower the optimal utilization.
 *
 * Note: an earlier write-up of this formula had a spurious `μ`; μ cancels out —
 * the optimum depends ONLY on the price ratio.
 */
export function optimalUtilization(h: number, k: number): number {
  if (!(k > 0)) throw new Error('optimalUtilization: требуется k>0');
  if (!(h >= 0)) throw new Error('optimalUtilization: требуется h≥0');
  return 1 / (1 + Math.sqrt(h / k));
}

/**
 * Square-root staffing: `c* ≈ R + β·√R`, where `R = λ/μ` is the offered load
 * (Halfin & Whitt, 1981). The margin grows as the SQUARE ROOT of the load — the
 * mathematical form of the pooling benefit: twice the flow does not need twice the margin.
 */
export function squareRootStaffing(R: number, beta: number): number {
  if (!(R > 0)) throw new Error('squareRootStaffing: требуется R>0');
  return R + beta * Math.sqrt(R);
}

/* ─────────────────── payback of a one-off investment ─────────────────── */

export type PaybackKind = 'immediate' | 'periods' | 'uncertain' | 'never';

export interface PaybackResult {
  kind: PaybackKind;
  /**
   * Payback period in model time units. `Infinity` — never pays back.
   * Computed from the POINT gain, so it must not be shown without `range`:
   * that would be a point estimate presented as a fact.
   */
  periods: number;
  /**
   * Period at the gain bounds. `lo` corresponds to the LARGER gain (pays back
   * sooner), `hi` — to the smaller one. If the gain is non-positive at the lower
   * bound, `hi = Infinity`: in that outcome the investment is never returned.
   */
  range?: { lo: number; hi: number };
}

/**
 * Simple payback: `one-off cost ÷ gain per unit time`.
 *
 * DELIBERATELY without discounting — NPV/EAC live in finance.ts. This is
 * exactly what it says and is named accordingly.
 *
 * Three edge cases, each of which a naive implementation gets wrong:
 * 1. Gain ≤ 0 → the period is neither "negative" nor "infinite by formula" but
 *    a separate state `never`: division would give −5, which would read as
 *    "paid back five periods ago".
 * 2. Zero cost → `immediate`, not a division by zero (Infinity).
 * 3. Gain interval covering zero → `uncertain`: the point is still computed,
 *    but the upper bound of the period is infinity, and the output must show
 *    that rather than average it away.
 */
export function paybackPeriod(
  capex: number,
  gainPerPeriod: number,
  gainBounds?: { lo: number; hi: number },
): PaybackResult {
  if (!Number.isFinite(capex) || capex < 0) {
    throw new Error(`paybackPeriod: разовая цена должна быть конечной и ≥0, получено ${capex}`);
  }
  if (!Number.isFinite(gainPerPeriod)) {
    throw new Error(`paybackPeriod: выгода за период должна быть конечной, получено ${gainPerPeriod}`);
  }
  if (gainBounds && gainBounds.lo > gainBounds.hi) {
    throw new Error(`paybackPeriod: границы выгоды перепутаны (lo=${gainBounds.lo} > hi=${gainBounds.hi})`);
  }
  // the order of checks matters: "free but loss-making" is NOT "pays back immediately"
  if (gainPerPeriod <= 0) return { kind: 'never', periods: Number.POSITIVE_INFINITY };
  if (capex === 0) {
    /**
     * Nothing to pay back — but "pays back immediately" must not erase the fact
     * that in the unfavourable outcome there may be no gain at all. The bounds are
     * carried along so that the report can show it.
     */
    const uncertain = gainBounds !== undefined && gainBounds.lo <= 0;
    return {
      kind: 'immediate',
      periods: 0,
      ...(uncertain ? { range: { lo: 0, hi: Number.POSITIVE_INFINITY } } : {}),
    };
  }

  const periods = capex / gainPerPeriod;
  if (!gainBounds) return { kind: 'periods', periods };

  const lo = gainBounds.hi > 0 ? capex / gainBounds.hi : Number.POSITIVE_INFINITY;
  const hi = gainBounds.lo > 0 ? capex / gainBounds.lo : Number.POSITIVE_INFINITY;
  return {
    kind: gainBounds.lo > 0 ? 'periods' : 'uncertain',
    periods,
    range: { lo, hi },
  };
}

export interface StaffingEconomics {
  /** money-optimal number of servers */
  servers: number;
  /** cost at the optimum per unit time */
  cost: number;
  /** utilization at the optimum */
  rho: number;
  /** how many β√R the actual margin amounts to (cross-check with Halfin–Whitt) */
  beta: number;
  /** minimum number of servers at which the system is stable at all */
  minStable: number;
}

/**
 * Economic optimum of the number of servers by EXACT enumeration over M/M/c:
 * `cost(c) = c·costPerServer + costOfWaiting·Lq(c)`.
 *
 * Enumeration rather than a formula, DELIBERATELY: `c* ≈ R + β√R` is an
 * asymptotic, and fitting β to a few points has already produced a wrong answer
 * once. Here the reference is exact within M/M/c, and `beta` is returned for a
 * cross-check with the theory.
 */
export function optimalStaffing(
  lambda: number,
  mu: number,
  costPerServer: number,
  costOfWaitingPerUnitTime: number,
  maxServers?: number,
): StaffingEconomics {
  if (!(lambda > 0) || !(mu > 0)) throw new Error('optimalStaffing: требуются lambda>0 и mu>0');
  // prices must be validated: with costPerServer=0 the function used to return the
  // enumeration CEILING (servers=cap), passing off a bound as the optimum
  if (!(costPerServer > 0)) throw new Error('optimalStaffing: costPerServer должен быть > 0 (иначе оптимум — бесконечность серверов)');
  if (!(costOfWaitingPerUnitTime >= 0)) throw new Error('optimalStaffing: цена ожидания должна быть ≥ 0');
  const R = lambda / mu;
  const minStable = Math.floor(R) + 1;
  // the default ceiling is derived from the load: the margin above R grows as √R,
  // so "R + a reasonable margin" always covers the optimum
  const cap = maxServers ?? Math.ceil(R + 10 * Math.sqrt(R) + 20);
  let best: StaffingEconomics | null = null;
  for (let c = minStable; c <= cap; c++) {
    const m = mmc(lambda, mu, c);
    const cost = c * costPerServer + costOfWaitingPerUnitTime * m.Lq;
    if (best === null || cost < best.cost) {
      best = { servers: c, cost, rho: m.rho, beta: (c - R) / Math.sqrt(R), minStable };
    } else if (cost > best.cost) {
      break; // the cost is convex in c: it only gets more expensive from here
    }
  }
  if (best === null) throw new Error('optimalStaffing: не нашлось устойчивой конфигурации в пределах maxServers');
  return best;
}
