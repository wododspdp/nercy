/**
 * The "Finance" layer: what a node costs in money.
 *
 * Built ON TOP of `economics.ts`: the network already has a global `EconomicsSpec`,
 * and the layer only lets prices be overridden on a specific node. A field not set on
 * the node is inherited from the spec:
 *   delayCostRate ← costOfDelayPerUnitTime
 *   failureCost   ← the price of one lost job from `losses.ts`: the network's own price `net.costs.perLost`,
 *                   otherwise revenue + loss penalty (one definition shared with the money screen and the report)
 *   unitCost      ← costPerVisit
 * approvalLimit and sod have no global counterpart → null when not set.
 *
 * The fields are stored in `input.values[layerKey(systemId, 'finance', stationId)]`.
 */
import { layerKey, type LayerDef, type LayerFigure, type LayerInput, type Zone } from './types.js';
import { flowStation } from './flow.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { lossPricesOf } from '../losses.js';
import { perUnit } from '../plain-words.js';

export interface FinanceFields {
  /** price of a unit (a visit) */
  unitCost: number;
  /** delay price: per 1 job in the queue per unit of time */
  delayCostRate: number;
  /** failure price: per 1 lost job */
  failureCost: number;
  /** approval limit (money); null — not set */
  approvalLimit: number | null;
  /** segregation of duties; null — not set */
  sod: boolean | null;
  /** which of the inheritable fields come from EconomicsSpec rather than from the node */
  inherited: { unitCost: boolean; delayCostRate: boolean; failureCost: boolean };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function financeFieldsFor(input: LayerInput, id: string): FinanceFields {
  const f = input.values[layerKey(input.systemId, 'finance', id)] ?? {};
  const e = input.economics;
  // a variable bound to a field takes precedence over the layer field (a layer is "a view on top of variables")
  const b = input.bound?.finance[id] ?? {};
  const unit = b.unitCost ?? num(f.unitCost);
  const delay = b.delayCostRate ?? num(f.delayCostRate);
  const fail = b.failureCost ?? num(f.failureCost);
  return {
    unitCost: unit ?? e.costPerVisit,
    delayCostRate: delay ?? e.costOfDelayPerUnitTime,
    // the price of a lost job is the same as in the losses of the money screen (losses.ts); own prices without a loss price → 0 (not priced)
    failureCost: fail ?? lossPricesOf(input.net, e).perLost ?? 0,
    approvalLimit: num(f.approvalLimit),
    sod: typeof f.sod === 'boolean' ? f.sod : null,
    inherited: { unitCost: unit === null, delayCostRate: delay === null, failureCost: fail === null },
  };
}

/**
 * Delay price of a node per unit of time: delayCostRate × Lq (by Little's law Lq is the
 * mean number of jobs in the queue, hence money "per unit of time").
 * null — there is no run or the node is not a station of the run.
 */
export function nodeDelayCost(input: LayerInput, id: string): number | null {
  const m = flowStation(input, id);
  if (m === null) return null;
  return financeFieldsFor(input, id).delayCostRate * m.lq;
}

/**
 * Failure price of a node: failureCost × abandoned / window — per unit of time.
 * If `window` is null or ≤ 0 (the window length is unknown) there is nothing to divide by:
 * the FULL loss price over the run is returned (failureCost × abandoned) — the unit
 * is then "per run", not "per unit of time". For ranking within one
 * run this is equivalent (all stations share the window).
 * null — there is no run or the node is not a station of the run.
 */
export function nodeFailureCost(input: LayerInput, id: string): number | null {
  const m = flowStation(input, id);
  if (m === null) return null;
  const total = financeFieldsFor(input, id).failureCost * (m.abandoned ?? 0);
  const w = input.window;
  return w !== null && w > 0 ? total / w : total;
}

/** Stations of the network present in the run (in network order). */
function runStationIds(input: LayerInput): string[] {
  return input.net.stations.map((s) => s.id).filter((id) => flowStation(input, id) !== null);
}

/** A non-number (NaN, ±∞ from a broken run) is not "the most expensive" but "no data" = 0. */
const finite = (x: number | null): number => (x !== null && Number.isFinite(x) ? x : 0);

/**
 * Rank of a node by a metric (0 — the most expensive) = how many nodes are STRICTLY more expensive.
 * Ties share a rank: identical nodes get the same zone (with ordinal tie-breaking
 * three identical stations were coloured red/warn/ok).
 *
 * Performance (the "Money" lens on 300 nodes took 354 ms): prices and their descending
 * lists are computed ONCE per layer input (like `peopleView`), and the rank is a binary
 * search in the descending list: the number of elements strictly greater than v. Previously
 * every node recomputed the prices of all nodes and scanned them.
 */
interface FinStats { ids: string[]; delay: Map<string, number>; fail: Map<string, number>; delayDesc: number[]; failDesc: number[]; refs: unknown[] }
const finCache = new WeakMap<LayerInput, FinStats>();
/**
 * The layer input is immutable in the app (buildLayerInput creates a new object on
 * every change), but a test or code could replace an input field in place. The cache compares the
 * references of the fields it computes from; an edit INSIDE the same objects violates the input contract.
 */
const finRefs = (i: LayerInput): unknown[] => [i.net, i.stations, i.values, i.economics, i.config, i.bound, i.window];
function finStats(input: LayerInput): FinStats {
  const hit = finCache.get(input);
  const refs = finRefs(input);
  if (hit !== undefined && hit.refs.every((r, k) => r === refs[k])) return hit;
  const ids = runStationIds(input);
  const delay = new Map(ids.map((x) => [x, finite(nodeDelayCost(input, x))]));
  const fail = new Map(ids.map((x) => [x, finite(nodeFailureCost(input, x))]));
  const desc = (m: Map<string, number>): number[] => [...m.values()].sort((p, q) => q - p);
  const st = { ids, delay, fail, delayDesc: desc(delay), failDesc: desc(fail), refs };
  finCache.set(input, st);
  return st;
}
/** How many elements of a descending list are STRICTLY greater than v. */
function countGreater(desc: readonly number[], v: number): number {
  let lo = 0, hi = desc.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (desc[mid]! > v) lo = mid + 1; else hi = mid; }
  return lo;
}

export function financeZone(input: LayerInput, id: string): Zone {
  if (flowStation(input, id) === null) return 'none';
  if (input.noPrices === true) return 'none';
  const fs = finStats(input);
  const n = fs.ids.length;
  const share = input.config.finance.topShare;
  const topRed = Math.max(1, Math.ceil(share * n));
  const topWarn = Math.max(1, Math.ceil(2 * share * n));
  const d = fs.delay.get(id) ?? 0;
  const f = fs.fail.get(id) ?? 0;
  const inTop = (k: number): boolean =>
    (d > 0 && countGreater(fs.delayDesc, d) < k) || (f > 0 && countGreater(fs.failDesc, f) < k);
  if (inTop(topRed)) return 'red';
  if (inTop(topWarn)) return 'warn';
  return 'ok';
}

export const fmtMoney = (x: number): string => {
  const sign = x < 0 ? '−' : '';
  return `${sign}$${Math.abs(x).toLocaleString('ru-RU', { maximumFractionDigits: 2 })}`;
};

export function financeSummary(input: LayerInput): LayerFigure[] {
  if (input.stations === null) return [{ label: 'Финансы', value: 'нет прогона' }];
  // the simulator's teaching prices were shown to a founder as their own money ("$26.54" without a single price set)
  const bindErr = input.bound?.errors ?? [];
  // a variable binding error is not hidden behind "not set" (bindings never fail silently)
  const bindLine = bindErr.length > 0 ? [{ label: '⚠ Привязка переменных', value: bindErr.join('; ') }] : [];
  if (input.noPrices === true) return [{ label: 'Цены', value: 'не заданы' }, ...bindLine];
  const ids = runStationIds(input);
  let total = 0;
  let top: { id: string; v: number } | null = null;
  for (const id of ids) {
    const v = (nodeDelayCost(input, id) ?? 0) + (nodeFailureCost(input, id) ?? 0);
    total += nodeDelayCost(input, id) ?? 0;
    if (top === null || v > top.v) top = { id, v };
  }
  const red = ids.filter((id) => financeZone(input, id) === 'red').length;
  return [
    // the same unit as in the node lens ("/h" or "per time unit")
    { label: `Цена задержки${perUnit(input.net.costs?.unitsPerWeek)}`, value: fmtMoney(total) },
    { label: 'Самый дорогой узел', value: top === null || top.v <= 0 ? '—' : `${top.id} (${fmtMoney(top.v)})` },
    { label: 'В красной зоне', value: String(red) },
    // a variable binding was not applied — show why (no silent fallback to the layer field)
    ...bindLine,
  ];
}

export const financeLayer: LayerDef = {
  id: 'finance',
  name: 'Финансы',
  color: 'var(--layer-finance, #1f9d55)',
  stages: [2],
  status: 'active',
  targets: ['node'],
  summary: financeSummary,
  zone: financeZone,
};

/**
 * Whether any prices are set at all. Without own prices on nodes and with the untouched teaching economics
 * (DEFAULT_ECONOMICS — prices tuned for the simulator's tasks) the amounts in "Money" are not this business's money:
 * we show "prices not set".
 */
// the price of a lost job = revenue + loss penalty → revenue is a layer price too
export const FINANCE_ECONOMICS_KEYS = ['costPerVisit', 'costOfDelayPerUnitTime', 'lostPenalty', 'revenuePerUnit'] as const;

export function pricesSet(input: LayerInput): boolean {
  const own = input.net.stations.some((s) => {
    const f = input.values[layerKey(input.systemId, 'finance', s.id)] ?? {};
    const b = input.bound?.finance[s.id] ?? {};
    return num(f.unitCost) !== null || num(f.delayCostRate) !== null || num(f.failureCost) !== null
      || b.unitCost !== undefined || b.delayCostRate !== undefined || b.failureCost !== undefined;
  });
  if (own) return true;
  // only the prices the layer reads (financeFieldsFor); the lead-time promise and the server price are not among them
  const e = input.economics;
  // the network's own price of a lost job in its price table is a layer price too
  return input.net.costs?.perLost !== undefined || FINANCE_ECONOMICS_KEYS.some((k) => e[k] !== DEFAULT_ECONOMICS[k]);
}
