/**
 * LOOPS AS MAP OBJECTS (loops are handled by simulation).
 *
 *  • causal link d → k: the formula of k reads d (`deps`) or the flow of stock k reads d (`flowDeps`);
 *  • a loop is an elementary cycle of causal links; its id is the participants in traversal order from
 *    the smallest key (stable under model reordering); a loop has participants, links, map nodes
 *    (instance targets) and a "through a stock" flag;
 *  • the SIGN of a link comes from probing: shift input d by +h with the other inputs of k fixed (a partial
 *    derivative). It is stored TOGETHER with the measurement condition: the values of all direct inputs
 *    of k at the time of measurement. Outside that regime the sign may flip (Brooks's law: people → output
 *    is "+" with 3 performers and "−" with 30), so a sign never exists without its condition;
 *  • the loop TYPE is the product of the signs: "+" reinforcing, "−" balancing; a link with sign 0
 *    (flat at the measurement point) makes the type "undetermined", and the link is named.
 * The shift is computed without rounding to precision (a cent grid would swallow a small shift).
 */
import type { InputRecord, VarError } from './types.js';
import { parseInstKey, isVarError, type Val } from './graph.js';
import { computeAll, evalFlow, evalFormulaRaw, type VarModel } from './engine.js';
import { layerKey, type LayerValues } from '../layers/types.js';

export interface CausalEdge {
  from: string;
  to: string;
  /** through the formula of k or through the flow of stock k */
  via: 'formula' | 'flow';
}

export interface LoopObj {
  id: string;
  /** participants along the causal direction: nodes[i] → nodes[i+1] → … → nodes[0] */
  nodes: string[];
  edges: CausalEdge[];
  viaStock: boolean;
  /** map nodes (instance targets, without "@system"), for highlighting the loop on the canvas */
  targets: string[];
}

export function causalEdges(model: VarModel): CausalEdge[] {
  const out: CausalEdge[] = [];
  for (const [k, ds] of model.deps) for (const d of ds) out.push({ from: d, to: k, via: 'formula' });
  for (const [k, ds] of model.flowDeps) for (const d of ds) out.push({ from: d, to: k, via: 'flow' });
  return out;
}

/**
 * Elementary cycles (Johnson, simplified: start from every node, only through nodes "not smaller
 * than the start"). More than `max` → LOUD truncation (`truncated`), not a silent one.
 */
export function findLoops(model: VarModel, max = 500): { loops: LoopObj[]; truncated: boolean } {
  const edges = causalEdges(model);
  const adj = new Map<string, CausalEdge[]>();
  for (const e of edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e]);
  const nodes = [...new Set(edges.flatMap((e) => [e.from, e.to]))].sort();
  const loops: LoopObj[] = [];
  let truncated = false;
  for (const start of nodes) {
    const path: CausalEdge[] = [];
    const onPath = new Set<string>([start]);
    const dfs = (v: string): void => {
      if (truncated) return;
      for (const e of adj.get(v) ?? []) {
        if (e.to < start) continue;
        if (e.to === start) {
          const cyc = [...path, e];
          if (loops.length >= max) { truncated = true; return; }
          const ns = cyc.map((x) => x.from);
          loops.push({
            id: `петля:${ns.join('→')}`,
            nodes: ns,
            edges: cyc,
            viaStock: cyc.some((x) => x.via === 'flow') || ns.some((n) => model.stocks.has(n)),
            targets: [...new Set(ns.map((n) => parseInstKey(n).target).filter((t) => t !== '@system'))].sort(),
          });
          continue;
        }
        if (onPath.has(e.to)) continue;
        onPath.add(e.to);
        path.push(e);
        dfs(e.to);
        path.pop();
        onPath.delete(e.to);
      }
    };
    dfs(start);
    if (truncated) break;
  }
  return { loops, truncated };
}

export interface LinkSign {
  edge: CausalEdge;
  sign: 1 | -1 | 0;
  /** MEASUREMENT CONDITION: values of the direct inputs of "to" (and of "from" itself), canonical units */
  at: Record<string, number>;
  /** the input shift and the response, for a human to check */
  h: number;
  response: number;
  /**
   * different signs on the right and on the left: a kink (min/max), a discontinuity (floor, a step) or
   * an extremum (x² at 0): the sign is 0, but this is not "flat". Resolution limit: with a constant part
   * ≳ 1e14·|x| the response drowns in the rounding of y, giving sign 0 without a flag.
   */
  kink?: true;
  /** the model cannot be evaluated on one side of the shift (domain edge: sqrt, ln, division); the sign comes from the other side */
  domainEdge?: true;
}

const verr = (code: VarError['code'], message: string): VarError => ({ code, message });

/** Sign of a link by a probing shift with the other inputs fixed (a partial derivative). */
export function probeSign(model: VarModel, vals: Map<string, Val>, edge: CausalEdge): LinkSign | VarError {
  const x = vals.get(edge.from);
  if (x === undefined || isVarError(x)) return verr('missing-input', `знак ${edge.from} → ${edge.to}: нет значения входа`);
  const base = (k: string): Val => vals.get(k) ?? verr('missing-input', `нет значения для ${k}`);
  const ev = edge.via === 'flow' ? evalFlow : evalFormulaRaw;
  const at_ = (dx: number): number | VarError | undefined => ev(model, edge.to, (k) => (k === edge.from ? x + dx : base(k)));
  const y0 = at_(0);
  if (y0 === undefined) return verr('domain', `знак ${edge.from} → ${edge.to}: у «${edge.to}» нет ${edge.via === 'flow' ? 'потока' : 'формулы'}`);
  if (isVarError(y0)) return y0;
  // the shift GROWS until the response rises above the rounding noise of y (64 ulp): "constant part +
  // small variable" (1000 + x) gave a false 0 at a shift of 1e-6. The shift goes both ways: different
  // signs on the right and on the left mean a kink (min/max/if), sign 0 with a flag
  const noise = 64 * Number.EPSILON * Math.max(Math.abs(y0), 1e-300);
  let h = 0; let d = 0; let dm = 0;
  for (const rel of [1e-6, 1e-4, 1e-2, 1e-1]) {
    h = Math.max(Math.abs(x), 1e-6) * rel;
    const yp = at_(h); const ym = at_(-h);
    if (yp === undefined || ym === undefined) break;
    // domain edge (sqrt(x) at x = 0): one side is an error; the sign comes from the other side
    const okP = !isVarError(yp) && Number.isFinite(yp);
    const okM = !isVarError(ym) && Number.isFinite(ym);
    if (!okP && !okM) return isVarError(yp) ? yp : verr('domain', `знак ${edge.from} → ${edge.to}: отклик не число`);
    d = okP ? (yp as number) - y0 : NaN;
    dm = okM ? y0 - (ym as number) : NaN;
    if (Math.abs(okP ? d : dm) > noise || (okP && okM && Math.abs(dm) > noise)) break;
  }
  const sgn = (v: number): -1 | 0 | 1 => (Math.abs(v) <= noise ? 0 : v > 0 ? 1 : -1);
  const both = Number.isFinite(d) && Number.isFinite(dm);
  const kink = both && sgn(d) !== sgn(dm);
  const sign: 1 | -1 | 0 = kink ? 0 : sgn(Number.isFinite(d) ? d : dm);
  const inputs = edge.via === 'flow' ? model.flowDeps.get(edge.to) ?? [] : model.deps.get(edge.to) ?? [];
  const at: Record<string, number> = {};
  for (const k of [...new Set([edge.from, ...inputs])].sort()) {
    const v = vals.get(k);
    if (v !== undefined && !isVarError(v)) at[k] = v;
  }
  // the response is taken from the side that evaluated; a domain edge (one side is an error) is flagged
  return { edge, sign, at, h, response: Number.isFinite(d) ? d : dm, ...(kink ? { kink: true } : {}), ...(!both ? { domainEdge: true } : {}) };
}

export type LoopType = 'reinforcing' | 'balancing' | 'undetermined';

export interface LoopReport {
  loop: LoopObj;
  signs: LinkSign[];
  type: LoopType;
  /** when "undetermined": which links are flat at the measurement point */
  flat: string[];
}

/** Loop type as the product of its link signs, in the state `inputs` (each link carries its condition). */
export function classifyLoop(model: VarModel, inputs: Map<string, InputRecord>, loop: LoopObj, vals?: Map<string, Val>): LoopReport | VarError {
  const v = vals ?? computeAll(model, inputs);
  const signs: LinkSign[] = [];
  for (const e of loop.edges) {
    const s = probeSign(model, v, e);
    if (isVarError(s)) return s;
    signs.push(s);
  }
  const flat = signs.filter((s) => s.sign === 0).map((s) => `${s.edge.from} → ${s.edge.to}`);
  const prod = signs.reduce((p, s) => p * s.sign, 1);
  return { loop, signs, type: flat.length > 0 ? 'undetermined' : prod > 0 ? 'reinforcing' : 'balancing', flat };
}

/* ───────────── storing measurements (a sign only together with its condition) ───────────── */

export interface LoopRecord {
  id: string;
  type: LoopType;
  signs: Array<{ from: string; to: string; via: 'formula' | 'flow'; sign: 1 | -1 | 0; at: Record<string, number> }>;
  /** when it was measured (ISO); who and at which snapshot is answered by the version history */
  measuredAt: string;
}

export function loopRecord(r: LoopReport, measuredAt: string): LoopRecord {
  return {
    id: r.loop.id,
    type: r.type,
    signs: r.signs.map((s) => ({ from: s.edge.from, to: s.edge.to, via: s.edge.via, sign: s.sign, at: { ...s.at } })),
    measuredAt,
  };
}

export function putLoopRecord(values: LayerValues, systemId: string, rec: LoopRecord): LayerValues {
  if (rec.signs.some((s) => Object.keys(s.at).length === 0)) throw new Error(`петля «${rec.id}»: знак без условия замера не хранится`);
  const k = layerKey(systemId, 'loops', '@system');
  return { ...values, [k]: { ...(values[k] ?? {}), [`loop:${rec.id}`]: JSON.stringify(rec) } };
}

/** Strict read (compatibility): the first rejected record fails loudly. Product code uses `loopRecordsFromValuesReport`. */
export function loopRecordsFromValues(values: LayerValues, systemId: string): LoopRecord[] {
  const r = loopRecordsFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.items;
}

/** Local failure instead of all-or-nothing: a defective loop record goes to `rejected` (key and reason); the rest are read. */
export function loopRecordsFromValuesReport(values: LayerValues, systemId: string): { items: LoopRecord[]; rejected: Array<{ key: string; reason: string }> } {
  const f = values[layerKey(systemId, 'loops', '@system')] ?? {};
  const rejected: Array<{ key: string; reason: string }> = [];
  const out: LoopRecord[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('loop:')) continue;
    try {
      if (typeof v !== 'string') throw new Error(`${k}: ожидался JSON-текст`);
      let r: LoopRecord;
      try { r = JSON.parse(v) as LoopRecord; } catch { throw new Error(`${k}: битый JSON`); }
      if (!Array.isArray(r.signs) || r.signs.some((s) => typeof s.at !== 'object' || s.at === null || Object.keys(s.at).length === 0)) {
        throw new Error(`${k}: знак без условия замера`);
      }
      out.push(r);
    } catch (e) {
      rejected.push({ key: k, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { rejected, items: out.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}
