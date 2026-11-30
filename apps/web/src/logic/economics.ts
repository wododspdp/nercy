/**
 * Unit economics of a run: SLO as money, not as a pass/fail gate.
 *
 * While the SLO was a hard threshold, the optimal strategy was degenerate:
 * "the minimum of servers that still passes". Once waiting has a price, the
 * cost gets an INTERIOR minimum — and the decision becomes a real one.
 *
 * Three rules learned the hard way:
 * 1. Waiting is computed from the INTEGRAL of the number of requests in the system
 *    (`Lsystem·window`), not from completed waits: otherwise requests stuck in the
 *    queue at the horizon are free.
 * 2. Only requests that GOT THROUGH bring revenue. Otherwise "serve nobody —
 *    nobody waits" becomes the cheapest strategy (anti-gaming).
 * 3. Lost requests (dropped + DLQ + abandoned) are forgone revenue; LOSSES (waiting in the queue +
 *    lost × price) are shown separately, from `losses.ts`.
 */
import { payroll } from './payroll.js';
import { lostCount, lossMoneyOfRun, lossPricesOf, ECONOMICS_LOSS_BASIS, type LossBasis, type LossPrices } from './losses.js';
import { tr, trp, type RunResult, type TextPair } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { poolAgentCost } from './agent.js';
import { ECONOMICS_COST_KEYS, economicsCostOk, parallelWaitNote } from './findings-money.js';

export interface EconomicsSpec {
  /** price of a server per unit of time */
  costPerServer: number;
  /** price of a buffer slot per unit of time */
  costPerBufferSlot: number;
  /**
   * price of ONE request being in the system per unit of time.
   * It covers all time inside (waiting + service), not waiting alone: this is
   * fairer to stuck requests, and it is what the engine measures.
   */
  costOfDelayPerUnitTime: number;
  /** revenue from a request that reached the exit */
  revenuePerUnit: number;
  /** penalty for a request that broke the time promise (0 — off) */
  slaBreachPenalty: number;
  /** the lead-time promise; requests that take longer count as breaches */
  sloLeadTime: number;
  /** transaction price of one station visit — with rework a defect is paid for twice */
  costPerVisit: number;
  /**
   * penalty for a LOST request (dropped by a buffer or sent to the DLQ), on top
   * of the forgone revenue. Without it two cheats work: with expensive waiting
   * and with a penalty above revenue, throttling the entry pays better than
   * serving (measured: +112 thousand profit for a network losing 2 899 requests).
   */
  lostPenalty: number;
}

/**
 * The default is chosen so that the economic answer DIFFERS from "the minimum
 * under the SLO" by a margin exceeding the spread across seeds. With the earlier
 * prices the gap was 0.4% while the spread of the same quantity over 12 seeds
 * was −0.10% to +0.56%: the verdict "the answers differ" flipped with the seed.
 */
export const DEFAULT_ECONOMICS: EconomicsSpec = {
  costPerServer: 1,
  costPerBufferSlot: 0.1,
  costOfDelayPerUnitTime: 3,
  revenuePerUnit: 10,
  slaBreachPenalty: 5,
  sloLeadTime: 10,
  costPerVisit: 0.2,
  /**
   * The loss price is MEASURED, not chosen: at 10 and 20, entry-throttling
   * configurations won on profit (17 of them were found), at 30 — two of three,
   * at 40 — none. The economic meaning: ALL requests pay for time in the system,
   * so cutting off part of the flow relieves the rest, and "dropping" must cost
   * more than the relief it brings.
   *
   * Measurement (λ=3.5, c=4, cap=3): at 10 the cheat gave $70 993 against $36 498
   * for the honest one; at 40 — $2 521 against $36 498.
   *
   * A lost request no longer pays the broken-promise penalty (5). To keep the full price of a loss at tutorial
   * prices unchanged (revenue 10 + 40 + 5 = 55) and the "throttling does not win" test holding, the loss price
   * went 40 → 45: the tutorial model's costs are the same to the cent, the amount only moved from "SLA
   * penalties" to "loss penalty". At 40 without the penalty the test failed (λ=3.5, c=4, cap=3: the throttling
   * configuration beat the honest one).
   */
  lostPenalty: 45,
};

/**
 * Money-screen prices come from ONE price table in the network file (`net.costs`, keys `ECONOMICS_COST_KEYS`).
 * What is not set gets the tutorial price (`DEFAULT_ECONOMICS`): an old file without these keys yields exactly
 * the old spec (locked by `prices-b375.test.ts`).
 */
export function economicsOf(net: Pick<SandboxNet, 'costs'>): EconomicsSpec {
  const out: EconomicsSpec = { ...DEFAULT_ECONOMICS };
  const c = net.costs;
  if (c === undefined) return out;
  for (const k of ECONOMICS_COST_KEYS) {
    const v = c[k];
    // broken (assembled by code bypassing the parser) — the tutorial price, as when parsing a file
    if (economicsCostOk(k, v)) out[k] = v;
  }
  return out;
}

export interface EconomicsResult {
  /** Σ servers × price × window */
  serverCost: number;
  /** Σ buffer slots × price × window */
  bufferCost: number;
  /** price of waiting: costOfDelay × ∫L dt (including stuck requests) */
  delayCost: number;
  /** transaction costs of visits (rework pays twice) */
  visitCost: number;
  /** penalties for broken promises — only for late requests (a lost one pays the loss, not the penalty) */
  penaltyCost: number;
  /** penalty for lost requests on top of the forgone revenue */
  lossCost: number;
  /**
   * AI agent calls — Σ call price × step passes (including rework). The key exists only for a network with a call
   * price (`station.agent.costPerCall`): for older models the economics object is the same. Already inside `totalCost`.
   */
  agentCost?: number;
  /** total costs */
  totalCost: number;
  /** revenue from requests that got through */
  revenue: number;
  /** forgone revenue from lost requests (dropped + DLQ + abandoned) */
  lostRevenue: number;
  /** profit = revenue − costs */
  profit: number;
  /** share of requests that broke the promise (among those that got through) */
  breachShare: number;
  /** how many requests got through / were lost in the window (mean over replications) */
  served: number;
  lost: number;
  /**
   * LOSSES over the window — one formula for the money screen, the report and the money of findings (`losses.ts`):
   * waiting in step queues × price per hour of waiting + lost × loss price. The prices are the network's own
   * (`net.costs`) if set, otherwise the money-screen prices (waiting price; revenue + loss price).
   * A DIAGNOSTIC of "what the losses consist of": it is not added to `totalCost`/`profit` a second time.
   */
  losses: EconomicsLosses;
}

export interface EconomicsLosses {
  /** cost of waiting in queues over the window */
  wait: number;
  /** forgone amount from lost requests over the window; null — no loss price (the network's own prices without `perLost`) */
  lost: number | null;
  /** wait + lost */
  total: number;
  /**
   * the same losses per WEEK — as in the money of findings and `ops run` (a week = `net.costs.unitsPerWeek`; with
   * own prices and no unit — 168, as in findings); null — the model's unit is unknown
   */
  perWeek: number | null;
  /** the price of one lost request used in the computation */
  perLost: number | null;
  currency: string;
  source: LossPrices['source'];
  /**
   * The "waiting is overstated" note — only for a network with parallel branches (branch queues add up, while the
   * customer waits once). The numbers are the same; field absent — no branches (bit-for-bit the old output).
   */
  parallelNote?: string;
}

/**
 * Money is shown as money: "41 041" reads as a counter, "$41 041" as an
 * amount. All prices in the spec are also dollars (per unit of time or per item).
 */
export function money(x: number, currency?: string): string {
  if (!Number.isFinite(x)) return '—';
  const sign = x < 0 ? '−' : '';
  // the model's currency label (`costs.currency`, e.g. ₾) — a label only, the number is the same; without it — "$"
  if (currency !== undefined && currency !== '' && currency !== '$') return `${sign}${Math.round(Math.abs(x)).toLocaleString('ru-RU')} ${currency}`;
  return `${sign}$${Math.round(Math.abs(x)).toLocaleString('ru-RU')}`;
}

/**
 * The currency of the network's PRICE TABLE (`net.costs.currency`) — one for all money labels where the prices
 * come from that table (money screen, report, losses). Not set — "$".
 */
export function currencyOf(net: Pick<SandboxNet, 'costs'>): string {
  const c = net.costs?.currency;
  return c !== undefined && c.trim() !== '' ? c : '$';
}

/** An amount in the currency of loss prices: "$" — like `money`, otherwise "1 234 ₾". */
export function moneyIn(x: number, currency: string): string {
  if (currency === '$' || currency === '') return currency === '$' ? money(x) : (Number.isFinite(x) ? Math.round(x).toLocaleString('ru-RU') : '—');
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? '−' : ''}${Math.round(Math.abs(x)).toLocaleString('ru-RU')} ${currency}`;
}

/**
 * The losses line — ONE for the money screen and the report (locked by `losses-b2.test.ts`). `lost` — the mean
 * number of lost requests over the window (the same as `EconomicsResult.lost`).
 */
export function lossesText(l: EconomicsLosses, lost: number): string {
  const m = (x: number): string => moneyIn(x, l.currency);
  const n = Math.round(lost).toLocaleString('ru-RU');
  const src = l.source === 'costs' ? ' (по своим ценам сети)' : '';
  const lostPart = l.lost !== null && l.perLost !== null
    ? `потеряно ${n} заявок × ${m(l.perLost)} = ${m(l.lost)}`
    : `потеряно ${n} заявок — цены потери нет, в деньги не переведены`;
  const week = l.perWeek !== null ? ` В неделю ≈ ${m(l.perWeek)}.` : '';
  const par = l.parallelNote !== undefined ? ` ⚠ ${l.parallelNote[0]!.toUpperCase()}${l.parallelNote.slice(1)}.` : '';
  return `Потери за окно ≈ ${m(l.total)}${src} = ожидание в очередях ${m(l.wait)} + ${lostPart}.${week}${par}`;
}

/**
 * The note field — only for a network with parallel branches, and only when waiting in money is > 0 (with no
 * waiting price there is nothing to be "overstated"; the same guard as in findings-money.ts)
 */
const parNote = (net: SandboxNet, waitMoney: number): { parallelNote?: string } => {
  if (!(waitMoney > 0)) return {};
  const t = parallelWaitNote(net);
  return t === null ? {} : { parallelNote: t };
};

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const sd = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

/**
 * People added by the "+people on a step" loop get paid too — the added person-time (from the engine) × the step
 * rate (without a rate — the server price, as in payroll). Without this the loop would look like free reinforcement.
 */
export function boostCost(net: SandboxNet, r: RunResult, fallbackRate: number): number {
  let acc = 0;
  for (const rule of net.rules ?? []) {
    if (rule.react === undefined) continue;
    const added = r.rules?.find((x) => x.id === rule.id)?.addedTime ?? 0;
    const st = net.stations.find((x) => x.id === rule.react!.station);
    acc += added * (st?.rate ?? fallbackRate);
  }
  return acc;
}

/**
 * Price of agent calls over the window — Σ over steps with `agent.costPerCall`: price × step passes (the engine's
 * `served`, including rework — each rework is a new call). No price at all — undefined (no key in the economics).
 */
export function agentCallCost(net: SandboxNet, r: RunResult): number | undefined {
  let acc: number | undefined;
  for (const st of net.stations) {
    const price = st.agent?.costPerCall;
    if (price === undefined) continue;
    acc = (acc ?? 0) + price * (r.stations.find((s) => s.id === st.id)?.served ?? 0);
  }
  // pool agents — price × the passes they took
  const pool = poolAgentCost(net, r.resources);
  return pool === undefined ? acc : (acc ?? 0) + pool;
}

/**
 * Economics of one replication. All quantities are over the observation window.
 * The numbers come ONLY from the engine (a project invariant).
 */
export function evaluateRunEconomics(net: SandboxNet, r: RunResult, spec: EconomicsSpec, warmup = 0, lossBasis: LossBasis = ECONOMICS_LOSS_BASIS): EconomicsResult {
  const window = r.windowLen;
  const bufferSlots = net.stations.reduce((a, s) => a + (s.inputCap ?? 0), 0);

  // payroll — rate × paid time (shifts, pool people); without a rate — the tutorial server price.
  // The run window is [warmup, warmup + windowLen] (shifts are computed over it, not by an average share)
  const serverCost = payroll(net, window, spec.costPerServer, warmup).total + boostCost(net, r, spec.costPerServer);
  const bufferCost = bufferSlots * spec.costPerBufferSlot * window;
  // ∫L dt over the whole system: Lsystem is the time average of the number of requests in the system,
  // so Lsystem·window is the total time requests spent inside
  const delayCost = spec.costOfDelayPerUnitTime * r.Lsystem * window;
  const visits = r.stations.reduce((a, s) => a + s.served, 0);
  const visitCost = spec.costPerVisit * visits;

  // breaches are ALWAYS counted (even with a zero penalty): breachShare is a separate
  // diagnostic quantity, and a silent zero in it would mislead
  const lateArrivals = r.leadTimes.filter((lt) => lt > spec.sloLeadTime).length;
  // losses — from the single source; the basis is explicit (dropped+DLQ by default, see losses.ts)
  const lost = lostCount(r, lossBasis);
  /**
   * The broken-promise penalty is paid ONLY BY LATE requests. A lost request already bears the loss (forgone
   * revenue + loss price) — in real life nobody pays a forfeit to someone who left, and a second penalty for the
   * same event was double counting. Protection against "dropping pays better than being late" (e.g. penalty 30
   * at revenue 10) is now provided by the loss price (45 by default) and the `specWarnings` warning.
   * `breachShare` still counts lost requests as promise breakers — that is a diagnostic, not money.
   */
  const breaches = lateArrivals + lost;
  const penaltyCost = spec.slaBreachPenalty * lateArrivals;
  const lossCost = spec.lostPenalty * lost;

  const revenue = spec.revenuePerUnit * r.departures;
  const lostRevenue = spec.revenuePerUnit * lost;
  const agentCost = agentCallCost(net, r);
  // losses — from the single source (waiting in the queue + lost × price), over the window
  const prices = lossPricesOf(net, spec);
  const lm = lossMoneyOfRun(r, window, prices, lossBasis);
  const upw = net.costs?.unitsPerWeek ?? (prices.source === 'costs' ? 168 : undefined);
  const losses: EconomicsLosses = {
    wait: lm.wait * window, lost: lm.lost === null ? null : lm.lost * window, total: lm.total * window,
    perWeek: upw === undefined ? null : lm.total * upw,
    perLost: prices.perLost ?? null, currency: prices.currency, source: prices.source,
    ...parNote(net, lm.wait),
  };
  const totalCost = serverCost + bufferCost + delayCost + visitCost + penaltyCost + lossCost + (agentCost ?? 0);

  return {
    serverCost,
    bufferCost,
    delayCost,
    visitCost,
    penaltyCost,
    lossCost,
    ...(agentCost !== undefined ? { agentCost } : {}),
    totalCost,
    revenue,
    lostRevenue,
    profit: revenue - totalCost,
    // share of ALL requests whose fate is known (got through + lost), not of those that got through alone
    breachShare: r.leadTimes.length + lost > 0 ? breaches / (r.leadTimes.length + lost) : 0,
    served: r.departures,
    lost,
    losses,
  };
}

/** Economics of a run: the mean over replications (like the other Builder metrics). */
export function evaluateEconomics(net: SandboxNet, reps: RunResult[], spec: EconomicsSpec, warmup = 0, lossBasis: LossBasis = ECONOMICS_LOSS_BASIS): EconomicsResult {
  const each = reps.map((r) => evaluateRunEconomics(net, r, spec, warmup, lossBasis));
  const avg = (pick: (e: EconomicsResult) => number): number => mean(each.map(pick));
  return {
    serverCost: avg((e) => e.serverCost),
    bufferCost: avg((e) => e.bufferCost),
    delayCost: avg((e) => e.delayCost),
    visitCost: avg((e) => e.visitCost),
    penaltyCost: avg((e) => e.penaltyCost),
    lossCost: avg((e) => e.lossCost),
    ...(each.some((e) => e.agentCost !== undefined) ? { agentCost: avg((e) => e.agentCost ?? 0) } : {}),
    totalCost: avg((e) => e.totalCost),
    revenue: avg((e) => e.revenue),
    lostRevenue: avg((e) => e.lostRevenue),
    profit: avg((e) => e.profit),
    breachShare: avg((e) => e.breachShare),
    served: avg((e) => e.served),
    lost: avg((e) => e.lost),
    losses: {
      wait: avg((e) => e.losses.wait),
      lost: each.length > 0 && each[0]!.losses.lost !== null ? avg((e) => e.losses.lost ?? 0) : null,
      total: avg((e) => e.losses.total),
      perWeek: each.length > 0 && each[0]!.losses.perWeek !== null ? avg((e) => e.losses.perWeek ?? 0) : null,
      perLost: each[0]?.losses.perLost ?? lossPricesOf(net, spec).perLost ?? null,
      currency: each[0]?.losses.currency ?? lossPricesOf(net, spec).currency,
      source: each[0]?.losses.source ?? lossPricesOf(net, spec).source,
      ...parNote(net, avg((e) => e.losses.wait)),
    },
  };
}

/* ───────────────────── U-curve: sweep over configurations ───────────────────── */

export interface CostCurvePoint {
  /** number of servers at the station under study */
  servers: number;
  economics: EconomicsResult;
  /** SD of profit between replications — without it the significance of a difference cannot be judged */
  profitSd: number;
  /** profit for EACH replication: needed for the paired difference (CRN) */
  profitPerRep: number[];
  /** station utilisation in this configuration */
  rho: number;
  leadP95: number;
  /** share of lost requests */
  lossShare: number;
  /**
   * Whether the promise is met. Besides p95 it is required that the flow is NOT
   * cut: `leadP95` is computed over requests that got through, so one server
   * with a tiny buffer "keeps the promise" while dropping two thirds of the
   * requests. It is the same cheat that the challenges guard against with the
   * `dropped = 0` condition.
   */
  meetsSlo: boolean;
}

/** Loss threshold above which "promise met" is not accepted. */
export const MAX_LOSS_SHARE = 0.01;

export interface CostCurve {
  stationId: string;
  points: CostCurvePoint[];
  /** the configuration with minimal COSTS */
  cheapest: CostCurvePoint | null;
  /** the configuration with maximal PROFIT */
  mostProfitable: CostCurvePoint | null;
  /** the minimum of servers at which the promise is met — the old strategy */
  minServersMeetingSlo: CostCurvePoint | null;
  /**
   * Whether money changes the answer — with SIGNIFICANCE, not "yes/no".
   *
   * The earlier boolean verdict was a seed artifact: at default prices the profit
   * gap was 0.4% while the spread of the same quantity over 12 seeds was −0.10%
   * to +0.56%, and the verdict flipped. Now the difference is compared with the
   * noise: if it is within ±2 SE, the answer is "the difference is not significant".
   */
  verdict: {
    kind: 'money-wins' | 'same-answer' | 'not-significant';
    /** profit of the optimum minus profit of "the minimum under the SLO" */
    profitGap: number;
    /** SE of the difference over replications */
    profitGapSe: number;
    text: string;
  };
  /** kept for compatibility: true only when the difference is SIGNIFICANT */
  moneyChangesAnswer: boolean;
}

/**
 * Runs the network with different numbers of servers at one station and counts
 * the money. This is the "find the balance by eye" view: on the left it is
 * expensive because of waiting, on the right because of idle capacity, the
 * minimum is inside.
 *
 * `runOne` is passed from outside (the store runs through its own chunked run)
 * so that the module stays pure and testable without workers.
 */
export function buildCostCurve(
  net: SandboxNet,
  stationId: string,
  serversRange: number[],
  spec: EconomicsSpec,
  runOne: (variant: SandboxNet) => RunResult[],
  warmup = 0,
): CostCurve {
  if (serversRange.length === 0) throw new Error('buildCostCurve: пустой диапазон серверов');
  if (!net.stations.some((s) => s.id === stationId)) {
    throw new Error(`buildCostCurve: станции «${stationId}» нет в сети`);
  }
  const points: CostCurvePoint[] = [];
  for (const c of serversRange) {
    if (!(Number.isInteger(c) && c >= 1)) throw new Error(`buildCostCurve: число серверов ${c} — не целое ≥1`);
    const variant: SandboxNet = {
      ...net,
      stations: net.stations.map((s) => (s.id === stationId ? { ...s, servers: c } : s)),
    };
    const reps = runOne(variant);
    const economics = evaluateEconomics(variant, reps, spec, warmup);
    const perRepProfit = reps.map((r) => evaluateRunEconomics(variant, r, spec, warmup).profit);
    const rho = mean(reps.map((r) => r.stations.find((s) => s.id === stationId)?.rho ?? 0));
    const leadP95 = mean(reps.map((r) => r.leadP95));
    const arrivals = reps.reduce((a, r) => a + r.arrivals, 0);
    const lostTotal = reps.reduce((a, r) => a + lostCount(r, ECONOMICS_LOSS_BASIS), 0);
    const lossShare = arrivals > 0 ? lostTotal / arrivals : 0;
    points.push({
      servers: c,
      economics,
      profitSd: sd(perRepProfit),
      profitPerRep: perRepProfit,
      rho,
      leadP95,
      lossShare,
      meetsSlo: leadP95 <= spec.sloLeadTime && lossShare <= MAX_LOSS_SHARE,
    });
  }
  const pick = (better: (a: CostCurvePoint, b: CostCurvePoint) => boolean): CostCurvePoint | null =>
    points.reduce<CostCurvePoint | null>((best, p) => (best === null || better(p, best) ? p : best), null);

  const cheapest = pick((a, b) => a.economics.totalCost < b.economics.totalCost);
  const mostProfitable = pick((a, b) => a.economics.profit > b.economics.profit);
  const meeting = points.filter((p) => p.meetsSlo);
  const minServersMeetingSlo = meeting.length > 0 ? meeting.reduce((a, b) => (a.servers <= b.servers ? a : b)) : null;

  const verdict = buildVerdict(mostProfitable, minServersMeetingSlo);
  return {
    stationId,
    points,
    cheapest,
    mostProfitable,
    minServersMeetingSlo,
    verdict,
    moneyChangesAnswer: verdict.kind === 'money-wins',
  };
}

function buildVerdict(best: CostCurvePoint | null, minSlo: CostCurvePoint | null): CostCurve['verdict'] {
  if (best === null || minSlo === null) {
    return { kind: 'not-significant', profitGap: 0, profitGapSe: 0, text: 'Не с чем сравнивать: ни одна конфигурация не выполняет обещание без потерь.' };
  }
  const gap = best.economics.profit - minSlo.economics.profit;
  /**
   * SE is computed from PAIRED differences (CRN): the curve points run on the
   * same seeds, so differences per replication must be compared, not two
   * independent means.
   *
   * Two defects lived here at once. First, the divisor was the number of CURVE
   * POINTS instead of the number of replications: adding configurations that
   * carry no information about this pair "proved" significance — on the same
   * data the verdict flipped from "not significant" (2 points) to "money won"
   * (10 points). Second, as R grows the correct SE must fall (÷√R), while that
   * SE GREW — and the advice "add replications" provably did not work.
   */
  const pairs = Math.min(best.profitPerRep.length, minSlo.profitPerRep.length);
  const diffs = Array.from({ length: pairs }, (_, i) => best.profitPerRep[i]! - minSlo.profitPerRep[i]!);
  const se = pairs > 1 ? sd(diffs) / Math.sqrt(pairs) : 0;
  if (best.servers === minSlo.servers) {
    return {
      kind: 'same-answer',
      profitGap: 0,
      profitGapSe: se,
      text: 'Деньги и гейт указывают на одну конфигурацию — на этих ценах экономика ничего не меняет.',
    };
  }
  if (gap <= 2 * se) {
    return {
      kind: 'not-significant',
      profitGap: gap,
      profitGapSe: se,
      text: `Разница в прибыли (${Math.round(gap)}) НЕ значима на этих репликациях: она в пределах шума (2·SE = ${Math.round(2 * se)}). Вывод «деньги меняют ответ» пока не доказан — добавь репликаций или разведи цены.`,
    };
  }
  return {
    kind: 'money-wins',
    profitGap: gap,
    profitGapSe: se,
    text: `Деньги меняют ответ: c=${best.servers} прибыльнее «минимума под обещание» c=${minSlo.servers} на ${Math.round(gap)} (2·SE = ${Math.round(2 * se)}). «Минимум, лишь бы прошло» дешевле по железу, но дороже по деньгам — ожидание платит каждая заявка, а не только нарушители.`,
  };
}

/**
 * Warnings about the PRICES themselves, not about the configuration.
 *
 * There is a regime where dropping requests is rational: the promise is
 * unreachable (slo=2 with an actual time in system ≈5) and a loss is cheap.
 * This is not a model defect — it happens in real life (overbooking). The
 * defect would be SILENCE: the trainer would teach throttling the entry
 * without saying that it is a consequence of absurd prices.
 *
 * The measurement the threshold is built on: at slo=2 and lostPenalty=10 the
 * throttling configuration gave −49 105 against −65 994 for the honest one; at
 * lostPenalty ≥ 30 or with a reachable promise (slo ≥ 5) the honest one always wins.
 */
export function specWarnings(
  spec: EconomicsSpec,
  observed: { meanLeadTime: number; anyMeetsSlo: boolean; tailLeadTime?: number },
): string[] {
  const out: string[] = [];
  /**
   * The threshold uses the TAIL (p95), not the median. There were 17 configurations
   * at default prices where throttling the entry paid better while the warning
   * stayed silent: the guard compared the loss price with `costOfDelay · p50 ≈ 4.7`,
   * whereas the requests that make the cheat win sit in the tail. The system
   * pays with the tail — so the tail is what must be measured.
   */
  const serveTime = observed.tailLeadTime ?? observed.meanLeadTime;
  if (!observed.anyMeetsSlo) {
    out.push(
      /**
       * We judge by the TAIL (p95) — so the tail is what we show. While the text
       * used the median, the warning contradicted itself: "the promise ≤10 is
       * unreachable, actual time ≈3.9", and the reader concluded the model was broken.
       */
      `Обещание ≤${spec.sloLeadTime} недостижимо ни одной конфигурацией: время в системе у ХВОСТА (p95) ≈${serveTime.toFixed(1)}` +
        (observed.tailLeadTime !== undefined ? ` при медиане ≈${observed.meanLeadTime.toFixed(1)}` : '') + '. ' +
        'Пока обещание невыполнимо, штраф платят все, и экономика начинает советовать отказывать клиентам.',
    );
  }
  // a lost request does not pay the broken-promise penalty; one served in the tail pays it if the tail is longer than the promise
  const costOfLosing = spec.lostPenalty + spec.revenuePerUnit;
  const costOfServing = spec.costOfDelayPerUnitTime * serveTime + spec.costPerVisit + (serveTime > spec.sloLeadTime ? spec.slaBreachPenalty : 0);
  if (costOfLosing < costOfServing) {
    out.push(
      `При этих ценах ронять заявку ($${costOfLosing.toFixed(1)}) дешевле, чем обслуживать её в хвосте ` +
        `($${costOfServing.toFixed(1)} при времени в системе ${serveTime.toFixed(1)}): модель будет поощрять отказы. ` +
        'Так бывает и в жизни (овербукинг), но если это не задумано — поднимай цену потери.',
    );
  }
  return out;
}

/**
 * Checks the curve for "profitable degradation": is there a configuration that
 * earns more while LOSING a noticeable share of the flow.
 *
 * There were 17 of them at default prices — all silently recommended, because
 * the loss guard stood only on `meetsSlo`, while `mostProfitable` was chosen
 * over all points. The root is economic: ALL requests pay for time in the
 * system, so cutting off part of the flow removes the queue for the rest (a
 * classic externality) — the model is entitled to compute it this way, but
 * must say so out loud.
 */
export function degradationWarning(curve: CostCurve): string | null {
  const best = curve.mostProfitable;
  if (!best || best.lossShare <= MAX_LOSS_SHARE) return null;
  const clean = curve.points.filter((p) => p.lossShare <= MAX_LOSS_SHARE);
  const bestClean = clean.length > 0 ? clean.reduce((a, b) => (a.economics.profit >= b.economics.profit ? a : b)) : null;
  const gap = bestClean ? best.economics.profit - bestClean.economics.profit : 0;
  return (
    `⚠ Самая прибыльная конфигурация (c=${best.servers}) ТЕРЯЕТ ${(best.lossShare * 100).toFixed(1)}% потока` +
    (bestClean ? ` и обходит лучшую честную (c=${bestClean.servers}) на ${money(gap)}` : '') +
    '. Это не ошибка расчёта: время в системе оплачивают все заявки, поэтому отсечение части потока ' +
    'разгружает остальных. Если терять клиентов нельзя — поднимай цену потери, иначе экономика будет советовать именно это.'
  );
}

/** Cost breakdown "where the money went" — for the caption under the curve. */
export function costBreakdown(e: EconomicsResult): Array<{ label: string; value: number; share: number }> {
  const parts = [
    { label: 'ФОТ (люди по сменам)', value: e.serverCost },
    { label: 'буферы', value: e.bufferCost },
    // "time in system", not "waiting": it is computed from Lsystem, which includes
    // service too — the caption must match what is computed
    { label: 'время в системе', value: e.delayCost },
    { label: 'визиты', value: e.visitCost },
    { label: 'штрафы SLA', value: e.penaltyCost },
    // "losses" is one number (waiting + lost, `e.losses`); here — only the penalty on top of revenue
    { label: 'штраф за потерю (сверх выручки)', value: e.lossCost },
  ];
  const total = e.totalCost > 0 ? e.totalCost : 1;
  return parts.map((p) => ({ ...p, share: p.value / total }));
}

/** Economics prices in words (the time promise is not a price and is not in the list). */
export const PRICE_LABEL: Readonly<Record<Exclude<keyof EconomicsSpec, 'sloLeadTime'>, string>> = {
  costPerServer: 'цена прибора',
  costPerBufferSlot: 'цена места в очереди',
  costOfDelayPerUnitTime: 'цена ожидания',
  revenuePerUnit: 'выручка с заявки',
  slaBreachPenalty: 'штраф за срыв обещания',
  costPerVisit: 'цена визита',
  lostPenalty: 'цена потери',
};
const PRICE_LABEL_EN: typeof PRICE_LABEL = {
  costPerServer: 'server price', costPerBufferSlot: 'queue place price', costOfDelayPerUnitTime: 'waiting price',
  revenuePerUnit: 'revenue per item', slaBreachPenalty: 'broken promise penalty', costPerVisit: 'visit price', lostPenalty: 'loss price',
};

/**
 * The decision card used to count money at the trainer's tutorial prices silently. Which prices are still tutorial
 * (equal to DEFAULT_ECONOMICS) — a warning in words; all prices the user's own — null.
 */
/** the note «no prices set at all»: onepager recognises it in both languages */
export const NO_PRICES_NOTE: TextPair = ['Цены не заданы: все суммы посчитаны по учебным ценам тренажёра — это не деньги этого бизнеса. Задай свои цены («💰 Цены сети»).', 'Prices are not set: all sums use the trainer tutorial prices, this is not the money of this business. Set your own prices ("💰 Network prices").'];
export function trainingPricesNote(spec: EconomicsSpec): string | null {
  const keys = (Object.keys(PRICE_LABEL) as (keyof typeof PRICE_LABEL)[]).filter((k) => spec[k] === DEFAULT_ECONOMICS[k]);
  if (keys.length === 0) return null;
  if (keys.length === Object.keys(PRICE_LABEL).length) {
    return trp(NO_PRICES_NOTE);
  }
  return tr(`Учебными (не заданными) остались: ${keys.map((k) => PRICE_LABEL[k]).join(', ')} — суммы с ними условны.`, `Still tutorial (not set): ${keys.map((k) => PRICE_LABEL_EN[k]).join(', ')}; sums with them are conditional.`);
}
