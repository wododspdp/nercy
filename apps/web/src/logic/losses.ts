/**
 * ONE LOSS FIGURE. The only place where "how many jobs were lost" is computed from a run.
 *
 * Before: the economics (`economics.ts`) took `dropped + dlqCount`, while the money of findings
 * (`findings-money.ts`) took `dropped + dlqCount + abandoned`. On a network with patience two views of one model
 * showed TWO different loss figures.
 *
 * Now both take it from here, and the basis is an EXPLICIT parameter, not a silent difference between formulas:
 *  - `'all'` — dropped at the input + died in the DLQ + abandoned without being served (the full loss of demand);
 *  - `'dropped+dlq'` — the previous economics formula, without abandoned jobs.
 * The default for the money screen is `ECONOMICS_LOSS_BASIS` below; switching it changes the numbers of
 * existing models with patience.
 */
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';

export type LossBasis = 'dropped+dlq' | 'all';

/**
 * The default basis of the economics. ⚠ Do not change it silently: on models with `patienceMean` (net-front/net-live/
 * net-branches, the template with patience) a change of basis changes the profit and the "N jobs lost" line on the screen.
 */
// the money screen counts the full loss of demand — including jobs that abandoned without being served
export const ECONOMICS_LOSS_BASIS: LossBasis = 'all';

export interface LossParts {
  /** the "no room" rejection at the input */
  dropped: number;
  /** died in the dead-letter queue */
  dlq: number;
  /** left the queue without being served (the field exists only with patience) */
  abandoned: number;
}

export function lossParts(r: Pick<RunResult, 'dropped' | 'dlqCount' | 'abandoned'>): LossParts {
  return { dropped: r.dropped, dlq: r.dlqCount, abandoned: r.abandoned ?? 0 };
}

/** Lost jobs of a run by basis. The order of addition is unchanged (dropped + dlq + abandoned) — bit for bit. */
export function lostCount(r: Pick<RunResult, 'dropped' | 'dlqCount' | 'abandoned'>, basis: LossBasis): number {
  return basis === 'all' ? r.dropped + r.dlqCount + (r.abandoned ?? 0) : r.dropped + r.dlqCount;
}

/* ───────────── LOSS MONEY — one definition for all views ─────────────
 *
 * As in real life: losses = (1) THE COST OF WAITING — job-hours in step queues × the price of an hour of waiting
 * + (2) REVENUE FORGONE ON LOST JOBS — (not accepted at the input + died in the DLQ + abandoned) × the price of one
 * lost job (the missed revenue/margin and whatever comes on top of it).
 *
 * No double counting:
 *  - waiting is the QUEUE (∫Lq dt), not time in the system: service is work, not a loss;
 *  - an abandoned job is priced ONCE as a lost job; the minutes it stood in the queue before leaving
 *    stay in waiting, because that queue time did happen (the engine does not separate the waiting of abandoned
 *    jobs); the price of an hour of waiting is the price of TIME, the price of a loss is the price of a sale
 *    that DID NOT HAPPEN — these are different things (the Erlang-A model: c_w·∫Lq + c_a·abandoned);
 *  - losses are a DIAGNOSTIC of "what they are made of", not one more cost line: the economics profit does not
 *    subtract them a second time (the missed revenue is already absent from profit — revenue comes from jobs that got through).
 *
 * Prices — ONE list per model (`lossPricesOf`): the network's own prices (`net.costs`: `waitPerHour`, `perLost`)
 * take precedence; without them — the prices of the money screen (the waiting price; revenue per job + the loss price).
 */
export interface LossPrices {
  /** price of a UNIT of model time of one job waiting in a queue: by class or the common `*` */
  waitPerHour: Readonly<Record<string, number>>;
  /** price of one lost job; absent — lost jobs are not converted to money (only counted) */
  perLost?: number;
  /** currency label */
  currency: string;
  /** where the prices come from: the network's own prices or the prices of the money screen */
  source: 'costs' | 'economics';
}

/** The money-screen prices that losses need (structurally a part of `EconomicsSpec`, without a circular import). */
export interface EconomicsLossPriceSpec {
  costOfDelayPerUnitTime: number;
  revenuePerUnit: number;
  lostPenalty: number;
}

/** One list of loss prices for a model: the network's own (`net.costs`) if at least one loss price is set, otherwise the money screen's. */
export function lossPricesOf(net: Pick<SandboxNet, 'costs'>, spec: EconomicsLossPriceSpec): LossPrices {
  const c = net.costs;
  if (c !== undefined && (Object.keys(c.waitPerHour ?? {}).length > 0 || c.perLost !== undefined)) {
    return { waitPerHour: c.waitPerHour ?? {}, ...(c.perLost !== undefined ? { perLost: c.perLost } : {}), currency: c.currency ?? '', source: 'costs' };
  }
  // the currency comes from the network's price table (one for all labels); not set — "$"
  const cur = c?.currency !== undefined && c.currency.trim() !== '' ? c.currency : '$';
  return { waitPerHour: { '*': spec.costOfDelayPerUnitTime }, perLost: spec.revenuePerUnit + spec.lostPenalty, currency: cur, source: 'economics' };
}

export interface LossMoneyRun {
  /** cost of waiting per UNIT of model time: Σ over steps */
  wait: number;
  /** the same amount by step (in the run's step order) */
  byStation: Array<{ id: string; wait: number }>;
  /** revenue forgone on lost jobs per unit of time; null — there is no loss price */
  lost: number | null;
  /** lost jobs over the window (by basis) */
  lostCount: number;
  /** wait + lost (lost null → waiting only) */
  total: number;
  /** classes without a price of an hour of waiting (and without the common `*`) — their waiting is not priced */
  missingClasses: string[];
  /** some jobs abandoned while classes are in use: their waiting is split between classes by the waiting shares of served jobs */
  abandonSplit: boolean;
}

/**
 * Loss money of ONE replication — the only formula (the money screen, the report, the money of findings, the CLI).
 * Waiting at a step: the base is the station's Lq (the queue integral: everyone waits, including jobs stuck at the horizon
 * and those that abandoned later); with classes Lq is split by the shares λ_k·Wq_k and each share is priced at its class's price.
 */
export function lossMoneyOfRun(
  r: Pick<RunResult, 'stations' | 'dropped' | 'dlqCount' | 'abandoned'>,
  windowLen: number,
  prices: Pick<LossPrices, 'waitPerHour' | 'perLost'>,
  basis: LossBasis = 'all',
): LossMoneyRun {
  const wait = prices.waitPerHour;
  const priceOf = (cls: string | undefined): number | undefined => (cls !== undefined && wait[cls] !== undefined ? wait[cls] : wait['*']);
  const missing = new Set<string>();
  let abandonSplit = false;
  const byStation: LossMoneyRun['byStation'] = [];
  if (Object.keys(wait).length > 0) {
    for (const m of r.stations) {
      let money = 0;
      const lq = Number.isFinite(m.Lq) ? m.Lq : 0;
      if (m.byClass !== undefined && m.byClass.length > 0) {
        const w = m.byClass.map((k) => (k.served / windowLen) * (Number.isFinite(k.Wq) ? k.Wq : 0));
        const tot = w.reduce((a, b) => a + b, 0);
        m.byClass.forEach((k, i) => {
          const p = priceOf(k.id);
          if (p === undefined) { missing.add(k.id); return; }
          money += p * (tot > 0 ? lq * (w[i]! / tot) : 0);
        });
        if ((m.abandoned ?? 0) > 0) abandonSplit = true;
      } else {
        const p = priceOf(undefined);
        if (p !== undefined) money += p * lq;
      }
      byStation.push({ id: m.id, wait: money });
    }
  }
  const waitSum = byStation.reduce((a, s) => a + s.wait, 0);
  const n = lostCount(r, basis);
  const lost = prices.perLost !== undefined ? prices.perLost * (n / windowLen) : null;
  return { wait: waitSum, byStation, lost, lostCount: n, total: waitSum + (lost ?? 0), missingClasses: [...missing], abandonSplit };
}
