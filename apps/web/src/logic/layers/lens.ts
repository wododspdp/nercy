/**
 * NODE LENSES — each lens shows the properties of an element that matter to that lens.
 *
 * Before: every tab drew ONE and the same Builder card and changed only the colour of
 * the ring border; in "Summary" the dashed rings of all layers lay on top of each other.
 * Now: every lens has ITS OWN node content — lines "what matters to this layer about this
 * node"; "Summary" is a compact node.
 *
 * This file only selects and formats ready-made layer numbers (flow/finance/people):
 * the numbers themselves are computed by the layer functions, the LLM computes nothing.
 */
import { layerKey, type LayerId, type LayerInput, type LayerValues, type Zone } from './types.js';
import { LAYERS, layerById } from './registry.js';
import { flowStation } from './flow.js';
import { nodeDelayCost, nodeFailureCost, financeFieldsFor, fmtMoney } from './finance.js';
import { peopleView, pct } from './people.js';
import { perUnit } from '../plain-words.js';

/** Lens = a tab of the Designer. Non-layer tabs show the node as "Summary". */
export type Lens = 'summary' | 'rules' | 'fact' | LayerId;

export interface LensLine {
  label: string;
  value: string;
  /** zone of the line — the colour of the dot next to it; absent — the line is neutral */
  zone?: Zone;
  /** the reference-book card that explains the line (the value links to it) */
  ref?: string;
  /** full text of the value — a tooltip (the value may be clipped on the card) */
  title?: string;
}

export interface LensDot {
  layer: LayerId;
  name: string;
  zone: Zone;
}

/** A node in a lens: accent (the zone of the active layer), lines and — in "Summary" — layer dots. */
export interface LensView {
  /** zone of the active layer at the node; in "Summary" — the worst among layers with data */
  accent: Zone;
  lines: LensLine[];
  /** "Summary" only: one dot per active layer */
  dots: LensDot[];
  /**
   * Several lenses at once (the node's information grows with the enabled lenses and
   * shrinks when they are disabled): one block per lens the node belongs to.
   * Field absent — a single lens (`lines`).
   */
  sections?: Array<{ layer: LayerId; name: string; zone: Zone; lines: LensLine[] }>;
}

/** 3 significant digits, large numbers in full (like `short` of the Builder node) */
const num = (x: number): string => {
  if (!Number.isFinite(x)) return '—';
  return Math.abs(x) >= 1000 ? String(Math.round(x)) : String(Number(x.toPrecision(3)));
};

const ZONE_RANK: Record<Zone, number> = { none: 0, ok: 1, warn: 2, red: 3 };
export function worstZone(zs: readonly Zone[]): Zone {
  return zs.reduce<Zone>((a, z) => (ZONE_RANK[z] > ZONE_RANK[a] ? z : a), 'none');
}

const NO_RUN: LensLine = { label: 'прогон', value: 'нет — нажми ▶' };

/** Labels of waiting causes. */
export const WAIT_CAUSE_LABEL = { offShift: 'нет в смене', busy: 'все заняты', blocked: 'заблокировано', other: 'прочее', asset: 'ждут место/прибор' } as const;

/**
 * The main waiting cause of a node — if there is any waiting at all. "Off shift" is coloured
 * (it is not "too few people" but "the wrong hours" — the main managerial conclusion), the others are neutral.
 */
export function mainWaitCause(m: { wq: number; waitCause?: { offShift: number; busy: number; blocked: number; other: number; asset?: number } }): LensLine | null {
  const c = m.waitCause;
  if (c === undefined || !(m.wq > 0)) return null;
  const [k, v] = (Object.entries(c) as Array<[keyof typeof WAIT_CAUSE_LABEL, number]>).reduce((a, x) => (x[1] > a[1] ? x : a));
  if (!(v > 0)) return null;
  return { label: 'ждут, потому что', value: `${WAIT_CAUSE_LABEL[k]} ${pct(v)}`, ref: 't-wait-cause', ...(k === 'offShift' && v >= 0.3 ? { zone: 'warn' as Zone } : {}) };
}

function flowLines(input: LayerInput, id: string): LensLine[] {
  const m = flowStation(input, id);
  if (m === null) return [NO_RUN];
  const zone = layerById('flow')!.zone(input, id);
  const lines: LensLine[] = [
    // shared pool: the station's ρ is undefined (people share stations) — people's load is shown in the "People" lens
    { label: 'загрузка ρ', value: Number.isFinite(m.rho) ? pct(m.rho) : 'общий пул → Люди', zone },
    { label: 'ожидание Wq', value: num(m.wq) },
    { label: 'очередь Lq', value: num(m.lq) },
  ];
  if (id === input.bottleneckId) lines.push({ label: 'узкое место', value: 'да', zone: 'red' });
  const why = mainWaitCause(m);
  if (why !== null) lines.push(why);
  return lines;
}

function financeLines(input: LayerInput, id: string): LensLine[] {
  // without prices set — show "not set", not the teaching amounts
  if (input.noPrices === true) return [{ label: 'цены', value: 'не заданы' }];
  const f = financeFieldsFor(input, id);
  const zone = layerById('finance')!.zone(input, id);
  const delay = nodeDelayCost(input, id);
  const fail = nodeFailureCost(input, id);
  // "/unit" read as "per piece" — it is per unit of time
  const per = perUnit(input.net.costs?.unitsPerWeek);
  return [
    { label: 'цена задержки', value: delay === null ? 'нет прогона' : `${fmtMoney(delay)}${per}`, zone },
    { label: 'ставка задержки', value: `${fmtMoney(f.delayCostRate)}${per}${f.inherited.delayCostRate ? ' (общая)' : ''}` },
    { label: 'цена визита', value: `${fmtMoney(f.unitCost)}${f.inherited.unitCost ? ' (общая)' : ''}` },
    ...(fail !== null && fail > 0 ? [{ label: 'потери от сбоев', value: `${fmtMoney(fail)}${per}` }] : []),
  ];
}

const ISSUE_MAX = 60;
/** Clips by characters (not by UTF-16 halves) and appends "…". */
function clip(s: string, max: number): string {
  const cs = [...s];
  return cs.length <= max ? s : `${cs.slice(0, max).join('').trimEnd()}…`;
}

function peopleLines(input: LayerInput, id: string): LensLine[] {
  const st = input.net.stations.find((s) => s.id === id);
  if (st === undefined) return [];
  const v = peopleView(input);
  /*
   * With broken layer data (family is not text, a flag is not yes/no, a penalty is not within 0..1) the zone is
   * neutral and the layer summary shows the data error; the lens does the same, without numbers based on a corrupted penalty.
   */
  // the reason on the card is clipped to ISSUE_MAX characters (a penalty table can run to hundreds) with "(+N)"
  // when there are several; all reasons in full go to the tooltip
  if (v.issues.length > 0) {
    return [{ label: '⛔ данные слоя', value: `${clip(v.issues[0]!, ISSUE_MAX)}${v.issues.length > 1 ? ` (+${v.issues.length - 1})` : ''}`, title: v.issues.join('; ') }];
  }
  const zone = layerById('people')!.zone(input, id);
  if (st.staffedBy !== 'pool') {
    // "servers" is queueing-theory language; on the canvas these are the people of the step
    return [{ label: 'исполнители', value: `свои: ${st.servers}`, zone }];
  }
  const who = v.people.filter((p) => p.stations.includes(id));
  if (who.length === 0) return [{ label: 'исполнители', value: 'никто не умеет', zone: 'red' }];
  const lines: LensLine[] = who.slice(0, 4).map((p) => ({
    label: p.id,
    // "load" above 100% next to a far lower load in the run was confusing — the switching penalty is labelled "с переключениями" (with switching)
    value: p.loadAfter === null ? `${p.processes} проц.` : p.penalty > 0 ? `с переключениями ${pct(p.loadAfter)}` : `загрузка ${pct(p.loadAfter)}`,
    zone: p.loadAfter === null ? 'none' : p.loadAfter >= input.config.people.loadRed ? 'red' : 'ok',
  }));
  if (who.length > 4) lines.push({ label: 'ещё', value: `${who.length - 4} чел.` });
  if (who.length === 1) lines.push({ label: 'замена', value: 'нет (автобус = 1)', zone: 'warn' });
  return lines;
}

/** Is the node in the layer? No record or no field — it is in the layer (the default behaviour); `false` — not in the layer. */
export function inLayer(values: LayerValues, systemId: string, nodeId: string, layer: LayerId): boolean {
  // "Flow" is the master layer of the physics: it contains all physical steps, always
  if (layer === 'flow') return true;
  return values[layerKey(systemId, 'lenses', nodeId)]?.[layer] !== false;
}

/** Layers of a node (active ones, in registry order). */
export function nodeLayers(values: LayerValues, systemId: string, nodeId: string): LayerId[] {
  return LAYERS.filter((l) => l.status === 'active' && inLayer(values, systemId, nodeId, l.id)).map((l) => l.id);
}

/**
 * The "People" card is coloured red by the estimate WITH SWITCHING (`loadAfter ≥ loadRed`), while its label shows
 * the load from the run. If it was that estimate that produced red while the run is below the threshold, the card
 * names the reason.
 */
function switchLine(input: LayerInput, id: string, busiest: { id: string; load: number } | null): LensLine[] {
  if (busiest === null || busiest.load >= input.config.people.loadRed) return [];
  const v = peopleView(input);
  if (v.issues.length > 0) return [];
  const worst = v.people
    .filter((p) => p.stations.includes(id) && p.loadAfter !== null && p.loadAfter >= input.config.people.loadRed)
    .reduce<{ id: string; after: number } | null>((a, p) => (a === null || p.loadAfter! > a.after ? { id: p.id, after: p.loadAfter! } : a), null);
  return worst === null ? [] : [{ label: `с переключениями ${worst.id}`, value: pct(worst.after), zone: 'red' }];
}

/** Content of a node in a lens. Money uses the same format as the "Money" layer summary. */
export function lensView(input: LayerInput, id: string, lens: Lens): LensView {
  const active = LAYERS.filter((l) => l.status === 'active');
  if (lens === 'summary' || lens === 'rules' || lens === 'fact') {
    /*
     * "Summary" is the view without lenses: the node shows only the most important parameters — a quick look at the
     * process. Two lines (waiting, utilization) and "bottleneck"; the colour is the worst zone among the layers the
     * node belongs to. There are no layer dots.
     */
    const zones = active.filter((l) => inLayer(input.values, input.systemId, id, l.id)).map((l) => l.zone(input, id));
    const m = flowStation(input, id);
    /*
     * shared pool: the step's utilization is undefined — show the most loaded person at it. This is the load FROM THE
     * RUN; the estimate with the switching penalty ("with switching") is in the "People" lens (the card used to show
     * "load line1" above 100% next to a far lower load in the run).
     */
    // with broken "People" layer data no person is named — "load: shared pool", as in the lens
    const pv = peopleView(input);
    const busiest = Number.isFinite(m?.rho ?? NaN) || pv.issues.length > 0 ? null : pv.people
      .filter((p) => p.stations.includes(id) && p.load !== null)
      .reduce<{ id: string; load: number } | null>((a, p) => (a === null || p.load! > a.load ? { id: p.id, load: p.load! } : a), null);
    const lines: LensLine[] = m === null ? [] : [
      { label: 'ожидание', value: num(m.wq) },
      Number.isFinite(m.rho) ? { label: 'загрузка', value: pct(m.rho) }
        : busiest !== null ? { label: `загрузка ${busiest.id}`, value: pct(busiest.load) } : { label: 'загрузка', value: 'общий пул' },
      ...(id === input.bottleneckId ? [{ label: 'узкое место', value: 'да', zone: 'red' as Zone }] : []),
      ...switchLine(input, id, busiest),
    ];
    return { accent: worstZone(zones), lines, dots: [] };
  }
  const def = layerById(lens);
  const zone = def !== undefined && def.status === 'active' ? def.zone(input, id) : 'none';
  const lines = lens === 'flow' ? flowLines(input, id)
    : lens === 'finance' ? financeLines(input, id)
      : lens === 'people' ? peopleLines(input, id)
        : [{ label: def?.name ?? lens, value: ZONE_TEXT[zone], zone }];
  return { accent: zone, lines, dots: [] };
}

const ZONE_TEXT: Record<Zone, string> = { none: 'нет данных', ok: 'в норме', warn: 'внимание', red: 'красная зона' };

/* ── visibility in a lens ───────────────────────────────────────────────── */

export interface LensEdge { id: string; source: string; target: string }
export interface BypassEdge { source: string; target: string; via: number }
/** A return (rework) from a node into itself through hidden ones — on the canvas it is a mark on the node, not an edge. */
export interface LoopMark { node: string; via: number }

/**
 * What is visible in a lens: in a layer lens — only the stations of the layer (non-stations: source, sink,
 * forks, joins, transits — always, they are the skeleton); edges — between visible nodes. A path through
 * hidden stations becomes one bypass edge "via N" (the shortest path), so that the layer's scheme
 * does not fall apart. In "Summary", "Rules" and "Fact" everything is visible.
 */
export function lensVisibility(
  stationIds: readonly string[],
  edges: readonly LensEdge[],
  values: LayerValues,
  systemId: string,
  lens: Lens,
): LensVis {
  const hidden = new Set<string>();
  if (lens !== 'summary' && lens !== 'rules' && lens !== 'fact') {
    for (const id of stationIds) if (!inLayer(values, systemId, id, lens)) hidden.add(id);
  }
  return edgesAround(hidden, edges);
}

/** Core: given the hidden nodes — which edges remain and which "via N" bypass edges are needed. */
export interface LensVis { hidden: Set<string>; keepEdges: Set<string>; bypass: BypassEdge[]; loops: LoopMark[] }

export function edgesAround(hidden: Set<string>, edges: readonly LensEdge[]): LensVis {
  const keepEdges = new Set(edges.filter((e) => !hidden.has(e.source) && !hidden.has(e.target)).map((e) => e.id));
  if (hidden.size === 0) return { hidden, keepEdges, bypass: [], loops: [] };
  const succ = new Map<string, string[]>();
  for (const e of edges) succ.set(e.source, [...(succ.get(e.source) ?? []), e.target]);
  const direct = new Set(edges.filter((e) => keepEdges.has(e.id)).map((e) => `${e.source}→${e.target}`));
  const bypass: BypassEdge[] = [];
  const loops: LoopMark[] = [];
  const sources = [...new Set(edges.map((e) => e.source))].filter((s) => !hidden.has(s));
  for (const s of sources) {
    // BFS only through hidden nodes; the first visible node on the way is the end of the bypass
    const best = new Map<string, number>();
    const seen = new Set<string>([s]);
    let frontier = (succ.get(s) ?? []).filter((t) => hidden.has(t));
    let depth = 1;
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const h of frontier) {
        if (seen.has(h)) continue;
        seen.add(h);
        for (const t of succ.get(h) ?? []) {
          if (hidden.has(t)) next.push(t);
          else if (t !== s && !best.has(t)) best.set(t, depth);
          // a return into the node itself through hidden ones (rework) must not vanish without a trace
          else if (t === s && !loops.some((l) => l.node === s)) loops.push({ node: s, via: depth });
        }
      }
      frontier = next;
      depth++;
    }
    for (const [t, via] of best) if (!direct.has(`${s}→${t}`)) bypass.push({ source: s, target: t, via });
  }
  return { hidden, keepEdges, bypass, loops };
}

/**
 * Several lenses at once: a block for every enabled lens the node belongs to;
 * the accent is the worst zone among these blocks. A single lens is the same as `lensView`.
 */
export function lensStack(input: LayerInput, id: string, lenses: readonly LayerId[]): LensView {
  if (lenses.length === 1) return lensView(input, id, lenses[0]!);
  const sections = lenses.filter((l) => inLayer(input.values, input.systemId, id, l)).map((l) => {
    const v = lensView(input, id, l);
    return { layer: l, name: layerById(l)?.name ?? l, zone: v.accent, lines: v.lines };
  });
  return { accent: worstZone(sections.map((x) => x.zone)), lines: [], dots: [], sections };
}

/** Visibility for a set of lenses: a node is hidden only if it belongs to NONE of them. */
export function lensSetVisibility(
  stationIds: readonly string[], edges: readonly LensEdge[], values: LayerValues, systemId: string, lenses: readonly Lens[],
): LensVis {
  if (lenses.length === 1) return lensVisibility(stationIds, edges, values, systemId, lenses[0]!);
  // union: hidden is only what is hidden in ALL lenses of the set
  const per = lenses.map((l) => lensVisibility(stationIds, [], values, systemId, l).hidden);
  return edgesAround(new Set(stationIds.filter((id) => per.every((h) => h.has(id)))), edges);
}
