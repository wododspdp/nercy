/**
 * Inventory — a separate deterministic discrete-time simulator (period = day/week).
 *
 * The DES core is untouched: the module takes only the RNG (`mulberry32`, `hashSeed`) from `@ops/core` — no existing
 * model calls it, so their results cannot shift. References — `@ops/analytic` (`deterministicRQ`,
 * `exactSsPoissonL0`, `exactBaseStockPoisson`); the reconciliation is in `inventory-sim.test.ts`.
 *
 * Order of events in period t:
 *   1) arrival of lots due at t (with backordering they first clear the backlog);
 *   2) write-off of lots aged ≥ shelfLife (age counts from arrival);
 *   3) demand served from the shelf FIFO; a shortage waits (`backorder`) or is lost (`lost`);
 *   4) review (t is a multiple of reviewEvery): IP = on hand + in transit − backordered; the order is placed and
 *      arrives at the start of t+1+L;
 *   5) accounting: holding is charged at mid-period (the mean of start-after-arrival and end).
 *
 * Demand and lead time use DIFFERENT RNG streams of one replication: two policies on the same seed see the same
 * demand path (common random numbers), and a lead time with zero spread does not shift the demand.
 */
import { mulberry32, hashSeed, type Rng } from '@ops/core';

export type IntDist =
  | { kind: 'const'; value: number }
  | { kind: 'poisson'; mean: number }
  | { kind: 'discrete'; values: number[]; probs: number[] }
  | { kind: 'uniform'; min: number; max: number };

export type InventoryPolicy =
  | { kind: 'sS'; s: number; S: number }
  | { kind: 'RQ'; reorderPoint: number; orderQty: number };

export interface InventoryMoney {
  /** unit purchase price — capital tied up in stock and the purchase cost */
  unitCost: number;
  /** holding of a unit per period */
  holdingPerUnitPeriod: number;
  /** fixed part of an order (delivery, paperwork) */
  orderFixed: number;
  /** penalty per unit of lost sales */
  lostPenalty: number;
  /** penalty per backordered unit per period of waiting */
  backorderPenaltyPerUnitPeriod: number;
  /** write-off of a unit past its shelf life; defaults to unitCost */
  writeOffCost: number;
}

export interface InventoryInput {
  periods: number;
  warmup: number;
  replications: number;
  seed: number;
  demand: IntDist;
  leadTime: IntDist;
  policy: InventoryPolicy;
  reviewEvery: number;
  shortage: 'backorder' | 'lost';
  initialStock: number;
  /** shelf life in periods (a lot is good in periods 0…shelfLife−1 from arrival); null — does not perish */
  shelfLife: number | null;
  money: InventoryMoney;
  /** provenance marks of the numbers — passed to the result unchanged (the "a mark is never lost" principle) */
  marks?: Record<string, unknown>;
}

export const INVENTORY_KIND = 'ops-architect/inventory';

export interface InvIssue { code: string; level: 'error' | 'warn'; path: string; text: string }

const err = (path: string, text: string): InvIssue => ({ code: 'E_INPUT', level: 'error', path, text });

/* ── samplers: one uniform per value (inversion of the distribution function) ── */

export function sampleInt(d: IntDist, rng: Rng): number {
  switch (d.kind) {
    case 'const': return d.value;
    case 'uniform': return d.min + Math.floor(rng() * (d.max - d.min + 1));
    case 'discrete': {
      const u = rng();
      let acc = 0;
      for (let i = 0; i < d.values.length; i++) { acc += d.probs[i]!; if (u < acc) return d.values[i]!; }
      return d.values[d.values.length - 1]!;
    }
    case 'poisson': {
      const u = rng();
      let k = 0; let p = Math.exp(-d.mean); let F = p;
      while (u >= F) {
        k++; p *= d.mean / k; F += p;
        if (p === 0 && k > d.mean) break; // the tail is exhausted in floating point
      }
      return k;
    }
  }
}

export function distMean(d: IntDist): number {
  switch (d.kind) {
    case 'const': return d.value;
    case 'uniform': return (d.min + d.max) / 2;
    case 'poisson': return d.mean;
    case 'discrete': return d.values.reduce((a, v, i) => a + v * d.probs[i]!, 0);
  }
}

/* ── input validation (strict: an unknown field is an error, defaults go to assumptions) ── */

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], path: string, out: InvIssue[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) out.push(err(`${path}/${k}`, `неизвестное поле «${k}»`));
}

function checkDist(x: unknown, path: string, kinds: readonly IntDist['kind'][], out: InvIssue[]): IntDist | null {
  if (!isObj(x)) { out.push(err(path, 'нужен объект распределения {kind, …}')); return null; }
  const kind = x['kind'];
  if (typeof kind !== 'string' || !(kinds as readonly string[]).includes(kind)) { out.push(err(`${path}/kind`, `вид распределения: ${kinds.join(' | ')}`)); return null; }
  const n0 = out.length;
  if (kind === 'const') {
    unknownKeys(x, ['kind', 'value'], path, out);
    if (!isInt(x['value']) || x['value'] < 0) out.push(err(`${path}/value`, 'value — целое ≥ 0'));
  } else if (kind === 'poisson') {
    unknownKeys(x, ['kind', 'mean'], path, out);
    if (!isNum(x['mean']) || !(x['mean'] > 0) || x['mean'] > 500) out.push(err(`${path}/mean`, 'mean — число в (0, 500]'));
  } else if (kind === 'uniform') {
    unknownKeys(x, ['kind', 'min', 'max'], path, out);
    if (!isInt(x['min']) || x['min'] < 0) out.push(err(`${path}/min`, 'min — целое ≥ 0'));
    if (!isInt(x['max']) || !(isInt(x['min']) && x['max'] >= x['min'])) out.push(err(`${path}/max`, 'max — целое ≥ min'));
  } else {
    unknownKeys(x, ['kind', 'values', 'probs'], path, out);
    const v = x['values']; const p = x['probs'];
    if (!Array.isArray(v) || v.length === 0 || !v.every((e) => isInt(e) && e >= 0)) out.push(err(`${path}/values`, 'values — непустой массив целых ≥ 0'));
    else if (!Array.isArray(p) || p.length !== v.length || !p.every((e) => isNum(e) && e >= 0)) out.push(err(`${path}/probs`, 'probs — массив чисел ≥ 0 той же длины, что values'));
    else if (Math.abs((p as number[]).reduce((a, b) => a + b, 0) - 1) > 1e-9) out.push(err(`${path}/probs`, 'сумма probs должна быть 1'));
  }
  return out.length === n0 ? (x as unknown as IntDist) : null;
}

export type InventoryParse = { ok: true; input: InventoryInput; assumptions: string[] } | { ok: false; errors: InvIssue[] };

const TOP_KEYS = ['kind', 'version', 'periods', 'warmup', 'replications', 'seed', 'demand', 'leadTime', 'policy', 'reviewEvery', 'shortage', 'initialStock', 'shelfLife', 'money', 'marks'] as const;
const MONEY_KEYS = ['unitCost', 'holdingPerUnitPeriod', 'orderFixed', 'lostPenalty', 'backorderPenaltyPerUnitPeriod', 'writeOffCost'] as const;

export function parseInventory(raw: unknown): InventoryParse {
  const out: InvIssue[] = [];
  const assumptions: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: [err('/', 'вход — объект JSON')] };
  unknownKeys(raw, TOP_KEYS, '', out);
  if (raw['kind'] !== INVENTORY_KIND) out.push(err('/kind', `kind должен быть «${INVENTORY_KIND}»`));
  if (raw['version'] !== 1) out.push(err('/version', 'version должен быть 1'));
  const periods = raw['periods'];
  if (!isInt(periods) || periods < 1 || periods > 1_000_000) out.push(err('/periods', 'periods — целое 1…1 000 000'));
  const intOr = (key: string, def: number, min: number, max: number, why: string): number => {
    const v = raw[key];
    if (v === undefined) { assumptions.push(`${key} = ${def} (условно: ${why})`); return def; }
    if (!isInt(v) || v < min || v > max) { out.push(err(`/${key}`, `${key} — целое ${min}…${max}`)); return def; }
    return v;
  };
  const warmup = intOr('warmup', 0, 0, 1_000_000, 'разгон не отбрасывается');
  const replications = intOr('replications', 10, 1, 1000, 'по умолчанию');
  const seed = intOr('seed', 1, 0, 0xffffffff, 'по умолчанию');
  const reviewEvery = intOr('reviewEvery', 1, 1, 10_000, 'пересмотр каждый период');
  if (isInt(periods) && warmup >= periods) out.push(err('/warmup', 'warmup должен быть меньше periods'));
  if (isInt(periods) && periods * replications > 20_000_000) out.push(err('/periods', 'periods × replications > 20 000 000 — слишком долгий прогон'));
  const demand = checkDist(raw['demand'], '/demand', ['const', 'poisson', 'discrete'], out);
  const leadTime = checkDist(raw['leadTime'], '/leadTime', ['const', 'discrete', 'uniform'], out);
  const shortage = raw['shortage'];
  if (shortage !== 'backorder' && shortage !== 'lost') out.push(err('/shortage', 'shortage: backorder (заказ ждёт) | lost (продажа потеряна)'));

  let policy: InventoryPolicy | null = null;
  const pol = raw['policy'];
  if (!isObj(pol) || (pol['kind'] !== 'sS' && pol['kind'] !== 'RQ')) out.push(err('/policy', 'policy: {kind:"sS", s, S} | {kind:"RQ", reorderPoint, orderQty}'));
  else if (pol['kind'] === 'sS') {
    unknownKeys(pol, ['kind', 's', 'S'], '/policy', out);
    const s = pol['s']; const S = pol['S'];
    if (!isInt(s)) out.push(err('/policy/s', 's — целое'));
    if (!isInt(S) || S < 0 || !(isInt(s) && S > s)) out.push(err('/policy/S', 'S — целое ≥ 0 и > s'));
    if (isInt(s) && isInt(S) && S > s && S >= 0) policy = { kind: 'sS', s, S };
  } else {
    unknownKeys(pol, ['kind', 'reorderPoint', 'orderQty'], '/policy', out);
    const r = pol['reorderPoint']; const q = pol['orderQty'];
    if (!isInt(r)) out.push(err('/policy/reorderPoint', 'reorderPoint — целое'));
    if (!isInt(q) || q < 1) out.push(err('/policy/orderQty', 'orderQty — целое ≥ 1'));
    if (isInt(r) && isInt(q) && q >= 1) policy = { kind: 'RQ', reorderPoint: r, orderQty: q };
  }
  let initialStock = 0;
  if (raw['initialStock'] === undefined) {
    if (policy !== null) {
      initialStock = policy.kind === 'sS' ? policy.S : Math.max(0, policy.reorderPoint + policy.orderQty);
      assumptions.push(`initialStock = ${initialStock} (условно: ${policy.kind === 'sS' ? 'S' : 'R + Q'})`);
    }
  } else if (!isInt(raw['initialStock']) || raw['initialStock'] < 0) out.push(err('/initialStock', 'initialStock — целое ≥ 0'));
  else initialStock = raw['initialStock'];
  let shelfLife: number | null = null;
  if (raw['shelfLife'] !== undefined) {
    if (!isInt(raw['shelfLife']) || raw['shelfLife'] < 1) out.push(err('/shelfLife', 'shelfLife — целое ≥ 1 (периодов годности)'));
    else shelfLife = raw['shelfLife'];
  }
  const m = raw['money'];
  const money: InventoryMoney = { unitCost: 0, holdingPerUnitPeriod: 0, orderFixed: 0, lostPenalty: 0, backorderPenaltyPerUnitPeriod: 0, writeOffCost: 0 };
  if (m === undefined) assumptions.push('money не задан — деньги запаса не считаются (все статьи 0)');
  else if (!isObj(m)) out.push(err('/money', 'money — объект'));
  else {
    unknownKeys(m, MONEY_KEYS, '/money', out);
    for (const k of MONEY_KEYS) {
      const v = m[k];
      if (v === undefined) {
        if (k === 'writeOffCost') { money.writeOffCost = isNum(m['unitCost']) ? m['unitCost'] : 0; assumptions.push('money.writeOffCost = unitCost (условно)'); }
        else assumptions.push(`money.${k} = 0 (условно: не задано)`);
      } else if (!isNum(v) || v < 0) out.push(err(`/money/${k}`, `${k} — число ≥ 0`));
      else money[k] = v;
    }
  }
  const marks = raw['marks'];
  if (marks !== undefined && !isObj(marks)) out.push(err('/marks', 'marks — объект {путь: метка}'));
  if (out.length > 0 || demand === null || leadTime === null || policy === null || !isInt(periods)) return { ok: false, errors: out };
  return {
    ok: true, assumptions,
    input: {
      periods, warmup, replications, seed, demand, leadTime, policy, reviewEvery, shortage: shortage as 'backorder' | 'lost',
      initialStock, shelfLife, money, ...(isObj(marks) ? { marks } : {}),
    },
  };
}

/* ── run ── */

export interface InventoryRep {
  avgOnHandEnd: number;
  avgOnHandMid: number;
  avgBacklog: number;
  ordersPerPeriod: number;
  unitsOrderedPerPeriod: number;
  demandPerPeriod: number;
  /** share of demand shipped from the shelf at once (null — there was no demand) */
  fillRate: number | null;
  /** share of periods in which all demand was shipped at once */
  readyRate: number;
  /** share of periods that ended without backorders */
  noBacklogShare: number;
  lostPerPeriod: number;
  writeOffPerPeriod: number;
  costHolding: number;
  costOrdering: number;
  costPurchase: number;
  costWriteOff: number;
  costShortage: number;
  costTotal: number;
  /** tied-up capital: unitCost × mean stock (mid-period) */
  capital: number;
}

export const INVENTORY_METRICS: ReadonlyArray<keyof InventoryRep> = [
  'avgOnHandEnd', 'avgOnHandMid', 'avgBacklog', 'ordersPerPeriod', 'unitsOrderedPerPeriod', 'demandPerPeriod', 'fillRate', 'readyRate',
  'noBacklogShare', 'lostPerPeriod', 'writeOffPerPeriod', 'costHolding', 'costOrdering', 'costPurchase', 'costWriteOff', 'costShortage', 'costTotal', 'capital',
];

interface Lot { qty: number; at: number }

export function orderQty(policy: InventoryPolicy, ip: number): number {
  if (policy.kind === 'sS') return ip <= policy.s ? policy.S - ip : 0;
  if (ip > policy.reorderPoint) return 0;
  const k = Math.floor((policy.reorderPoint - ip) / policy.orderQty) + 1;
  return k * policy.orderQty;
}

export function runInventoryRep(inp: InventoryInput, rep: number): InventoryRep {
  const rngD = mulberry32(hashSeed(inp.seed, 'inv-demand', rep));
  const rngL = mulberry32(hashSeed(inp.seed, 'inv-lead', rep));
  const lots: Lot[] = inp.initialStock > 0 ? [{ qty: inp.initialStock, at: 0 }] : [];
  const pipe: Lot[] = [];
  let pipeQty = 0;
  let backlog = 0;
  let n = 0; let sEnd = 0; let sMid = 0; let sBack = 0; let orders = 0; let units = 0; let dem = 0; let served = 0;
  let ready = 0; let noBack = 0; let lost = 0; let wo = 0;
  const lead = inp.leadTime;
  for (let t = 0; t < inp.periods; t++) {
    // 1) arrival
    for (let i = 0; i < pipe.length;) {
      const o = pipe[i]!;
      if (o.at !== t) { i++; continue; }
      pipe.splice(i, 1);
      pipeQty -= o.qty;
      let q = o.qty;
      if (backlog > 0) { const use = Math.min(q, backlog); backlog -= use; q -= use; }
      if (q > 0) lots.push({ qty: q, at: t });
    }
    // 2) write-off by shelf life
    let woT = 0;
    if (inp.shelfLife !== null) {
      while (lots.length > 0 && t - lots[0]!.at >= inp.shelfLife) woT += lots.shift()!.qty;
    }
    let start = 0;
    for (const l of lots) start += l.qty;
    // 3) demand
    const d = sampleInt(inp.demand, rngD);
    let need = d;
    while (need > 0 && lots.length > 0) {
      const l = lots[0]!;
      const take = Math.min(need, l.qty);
      l.qty -= take; need -= take;
      if (l.qty === 0) lots.shift();
    }
    const got = d - need;
    if (need > 0) { if (inp.shortage === 'backorder') backlog += need; else if (t >= inp.warmup) lost += need; }
    const end = start - got;
    // 4) review
    let ordT = 0;
    if (t % inp.reviewEvery === 0) {
      const q = orderQty(inp.policy, end + pipeQty - backlog);
      if (q > 0) {
        const L = sampleInt(lead, rngL);
        pipe.push({ qty: q, at: t + 1 + L });
        pipeQty += q;
        ordT = q;
      }
    }
    // 5) accounting
    if (t >= inp.warmup) {
      n++; sEnd += end; sMid += (start + end) / 2; sBack += backlog; dem += d; served += got;
      if (need === 0) ready++;
      if (backlog === 0) noBack++;
      wo += woT;
      if (ordT > 0) { orders++; units += ordT; }
    }
  }
  const m = inp.money;
  const avgMid = sMid / n;
  const costHolding = m.holdingPerUnitPeriod * avgMid;
  const costOrdering = m.orderFixed * orders / n;
  const costPurchase = m.unitCost * units / n;
  const costWriteOff = m.writeOffCost * wo / n;
  const costShortage = m.lostPenalty * lost / n + m.backorderPenaltyPerUnitPeriod * sBack / n;
  return {
    avgOnHandEnd: sEnd / n, avgOnHandMid: avgMid, avgBacklog: sBack / n, ordersPerPeriod: orders / n, unitsOrderedPerPeriod: units / n,
    demandPerPeriod: dem / n, fillRate: dem > 0 ? served / dem : null, readyRate: ready / n, noBacklogShare: noBack / n,
    lostPerPeriod: lost / n, writeOffPerPeriod: wo / n,
    costHolding, costOrdering, costPurchase, costWriteOff, costShortage,
    costTotal: costHolding + costOrdering + costPurchase + costWriteOff + costShortage,
    capital: m.unitCost * avgMid,
  };
}

export interface Est { mean: number | null; se: number | null }

/** mean and SE over replications (SE = s/√R; null when R < 2); null values of a replication are skipped */
export function meanSe(xs: ReadonlyArray<number | null>): Est {
  const v = xs.filter((x): x is number => x !== null);
  if (v.length === 0) return { mean: null, se: null };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  if (v.length < 2) return { mean, se: null };
  const ss = v.reduce((a, b) => a + (b - mean) * (b - mean), 0);
  return { mean, se: Math.sqrt(ss / (v.length - 1) / v.length) };
}

export interface InventoryResult {
  policy: InventoryPolicy;
  shortage: 'backorder' | 'lost';
  periodsCounted: number;
  replications: number;
  seed: number;
  /** mean demand and lead time from the input (not from the run) */
  demandMean: number;
  leadTimeMean: number;
  metrics: Record<keyof InventoryRep, Est>;
  assumptions: string[];
  marks?: Record<string, unknown>;
}

export function simulateInventory(inp: InventoryInput, assumptions: string[] = []): InventoryResult {
  const reps: InventoryRep[] = [];
  for (let r = 0; r < inp.replications; r++) reps.push(runInventoryRep(inp, r));
  const metrics = {} as Record<keyof InventoryRep, Est>;
  for (const k of INVENTORY_METRICS) metrics[k] = meanSe(reps.map((x) => x[k]));
  return {
    policy: inp.policy, shortage: inp.shortage, periodsCounted: inp.periods - inp.warmup, replications: inp.replications, seed: inp.seed,
    demandMean: distMean(inp.demand), leadTimeMean: distMean(inp.leadTime), metrics, assumptions,
    ...(inp.marks !== undefined ? { marks: inp.marks } : {}),
  };
}
