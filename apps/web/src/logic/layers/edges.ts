/**
 * EDGES — what a connection between nodes shows.
 *
 * An edge carries three things:
 *  - HOW MUCH flows: flow along the edge = output rate of the source node × the edge share
 *    (a station's output is what it served over the observation window; for the source — λ);
 *  - WHERE it hits a wall: the waiting zone of the receiver (the same as in the "Flow" layer);
 *  - WHAT share: a label like "45% · 0.34/h" (without a unit — "per time unit").
 * Thickness is relative to the thickest edge of the network. The numbers come only from the run and
 * the network; this function models nothing.
 */
import type { LayerInput, Zone } from './types.js';
import { flowStation, flowZone } from './flow.js';
import { SANDBOX_SRC, effectiveLambda } from '../sandbox.js';
import { perUnit } from '../plain-words.js';

export interface EdgeIn { id: string; source: string; target: string }

export interface EdgeLook {
  /** share of the edge at its source node (0..1); null — the edge does not start at a station/source (fork, join) */
  share: number | null;
  /** flow along the edge per model time unit; null — there is no run or nothing to compute from */
  rate: number | null;
  /** zone of the receiver (waiting at its input) */
  zone: Zone;
  /** line thickness, px */
  width: number;
  label: string | undefined;
}

export const EDGE_W_MIN = 1.5;
export const EDGE_W_MAX = 7;

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const num = (x: number): string => (Math.abs(x) >= 100 ? String(Math.round(x)) : String(Number(x.toPrecision(2)))).replace('.', ',');

/** Share of the source→target edge at a station (a sum if several edges lead to the same target). */
function shareOf(input: LayerInput, source: string, target: string): number | null {
  if (source === SANDBOX_SRC) return 1;
  const st = input.net.stations.find((s) => s.id === source);
  if (st === undefined) {
    const tr = (input.net.transits ?? []).find((t) => t.id === source);
    if (tr === undefined) return null;
    return tr.out.filter((e) => e.to === target).reduce((a, e) => a + e.prob, 0);
  }
  const p = st.out.filter((e) => e.to === target).reduce((a, e) => a + e.prob, 0);
  return p > 0 ? p : null;
}

/** Node output per time unit: λ for the source, served / window for a station. */
function outRate(input: LayerInput, source: string): number | null {
  if (source === SANDBOX_SRC) return input.stations === null ? null : input.net.source.lambda;
  const m = flowStation(input, source);
  if (m === null || input.window === null || input.window <= 0) return null;
  return m.served / input.window;
}

/**
 * The more flows along an edge, the thicker it is. Before a run every edge used to have the minimum thickness.
 * Now, before a run, thickness follows the scheme: input flow × visits to the step (flow equations,
 * `effectiveLambda`) × the edge share. The label with a number comes only from a run (a scheme estimate is not
 * presented as a measurement).
 */
function schemeRates(input: LayerInput): Record<string, number> | null {
  try { return effectiveLambda(input.net); } catch { return null; }
}

export function edgeLooks(input: LayerInput, edges: readonly EdgeIn[]): Record<string, EdgeLook> {
  const scheme = input.stations === null ? schemeRates(input) : null;
  const raw = edges.map((e) => {
    const share = shareOf(input, e.source, e.target);
    const r = outRate(input, e.source);
    const rate = share === null || r === null ? null : r * share;
    // before a run — the flow by the scheme, used for thickness only
    const est = rate !== null || share === null || scheme === null ? null
      : (e.source === SANDBOX_SRC ? input.net.source.lambda : scheme[e.source] ?? null);
    const weight = rate ?? (est === null ? null : est * share!);
    const isStation = input.net.stations.some((s) => s.id === e.target);
    return { e, share, rate, weight, zone: isStation ? flowZone(input, e.target) : ('none' as Zone) };
  });
  const max = Math.max(0, ...raw.map((x) => x.weight ?? 0));
  const out: Record<string, EdgeLook> = {};
  for (const x of raw) {
    const width = x.weight === null || !Number.isFinite(x.weight) || max <= 0 ? EDGE_W_MIN : EDGE_W_MIN + (EDGE_W_MAX - EDGE_W_MIN) * (x.weight / max);
    const parts: string[] = [];
    if (x.share !== null && x.share < 1) parts.push(pct(x.share));
    if (x.rate !== null) parts.push(`${num(x.rate)}${perUnit(input.net.costs?.unitsPerWeek)}`);
    out[x.e.id] = { share: x.share, rate: x.rate, zone: x.zone, width: Math.round(width * 10) / 10, label: parts.length > 0 ? parts.join(' · ') : undefined };
  }
  return out;
}
