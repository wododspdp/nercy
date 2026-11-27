/**
 * DESIGNER LAYERS — the contract.
 *
 * System = the `SandboxNet` graph + layers + the risk registry. A layer characteristic
 * is stored NEXT TO the graph, under the key "system + layer + node/edge id", not
 * inside the node: the DES engine and its tests know nothing about layers.
 *
 * Layer logic is pure functions without the DOM or the store: they are tested without a browser,
 * and the UI (rings, cards, inspector sections) only reads their answers.
 */
import type { SandboxNet } from '../sandbox.js';
import type { EconomicsSpec } from '../economics.js';

/** includes "systems" (system passports, data-flow interfaces) */
export type LayerId = 'flow' | 'finance' | 'opsec' | 'monitoring' | 'cyber' | 'legal' | 'systems' | 'people';

/**
 * Value namespace next to the graph: a layer OR `vars` — variable inputs
 * (logic/vars). One storage and one life cycle (save/open, undo, draft,
 * cutting off targets that are gone) for layers and variables — no second copy.
 */
/** `registry` — the registry of findings (not a layer, just like vars) */
/** `loops` — measurements of loop signs (the sign together with the measurement condition) */
/**
 * `lenses` — which layers a node belongs to (one node may have its own set of layers).
 * A node record `{ layer: false }` means the node is NOT in the layer; no record/field — it is
 * in the layer (the original behaviour: all nodes in all layers).
 */
export type ValueNs = LayerId | 'vars' | 'registry' | 'loops' | 'lenses';
/** Id of a side node (`side:<n>`, namespace `lenses`). Kept here, in a leaf without imports: system.ts cannot import the layer registry (a cycle). */
export const SIDE_PREFIX = 'side:';
export const isSideId = (id: string): boolean => id.startsWith(SIDE_PREFIX);
export const VALUE_NAMESPACES: readonly ValueNs[] = ['flow', 'finance', 'opsec', 'monitoring', 'cyber', 'legal', 'systems', 'people', 'vars', 'registry', 'loops', 'lenses'];

/** What a layer characteristic is attached to. */
export type TargetKind = 'node' | 'edge';

/**
 * State of a layer at a node. Layers are NOT reduced to one number (different units),
 * so this scale is the only thing they share.
 * `none` — no data (no run, not filled in): this is not "green".
 */
export type Zone = 'none' | 'ok' | 'warn' | 'red';

/** Values of one layer at one node/edge. Every layer has its own field schema. */
export type LayerFields = Record<string, number | string | boolean | null>;

/**
 * Layer storage: key `layerKey(systemId, layerId, targetId)` → fields.
 * A flat map, not a nested one: Dexie stores it 1:1 (PK = key).
 */
export type LayerValues = Record<string, LayerFields>;

/**
 * Every part is encoded (`encodeURIComponent`): `|` inside a system name or
 * a node id becomes `%7C`, and the key is parsed unambiguously. Without encoding,
 * system `a` read the keys of system `a|flow|x` as its own.
 */
export function layerKey(systemId: string, layer: ValueNs, targetId: string): string {
  return `${encodeURIComponent(systemId)}|${layer}|${encodeURIComponent(targetId)}`;
}

/** Station metrics from the run — exactly what layers need (no dependency on the store). */
export interface StationMetrics {
  id: string;
  /** waiting causes (shares of the queue area) and the share of arrivals outside the shift — from the run */
  waitCause?: { offShift: number; busy: number; blocked: number; other: number; asset?: number };
  arrivedOffShift?: number;
  rho: number;
  lq: number;
  wq: number;
  served: number;
  abandoned?: number;
}

/** Everything a layer sees. Assembled from sandbox-store by one selector. */
export interface LayerInput {
  systemId: string;
  net: SandboxNet;
  /** null — there is no run: zones that depend on the run must return `none` */
  stations: StationMetrics[] | null;
  /** the "People" layer: load of every pool person from the run; no run — null/undefined */
  resources?: Array<{ id: string; utilization: number }> | null;
  /** the bottleneck by aggregates (`result.agreement.byAggregate`) */
  bottleneckId: string | null;
  /** length of the run's observation window (to convert to "per unit of time") */
  window: number | null;
  economics: EconomicsSpec;
  values: LayerValues;
  config: LayersConfig;
  /** layer fields taken from variables (node → fields) and binding errors — shown loudly in the summary */
  bound?: { finance: Record<string, Partial<Record<'unitCost' | 'delayCostRate' | 'failureCost', number>>>; errors: string[] };
  /**
   * Prices are not set — nodes have none of their own and the economics is the default teaching one. Set by the
   * Designer (`pricesSet`); "Money" then says "prices not set" instead of teaching amounts. Field absent — the previous behaviour.
   */
  noPrices?: boolean;
}

/** A figure for the layer card. `value` is already formatted — layers have different units. */
export interface LayerFigure {
  label: string;
  value: string;
}

/**
 * Thresholds live IN THE CONFIG, not in function code. The red zone is decided by the layer function,
 * but the numbers it cuts by come from the config.
 */
export interface LayersConfig {
  /** "All layers" mode: how many layers in the red zone make a node key */
  keyNodeMinRed: number;
  flow: { rhoRed: number; rhoWarn: number };
  finance: { topShare: number };
  /**
   * The "People" layer: `switchPenalty[k-1]` — the share of time lost with k distinct processes
   * (Weinberg's table); `loadRed` — the threshold of load after the penalty; `maxProcesses` — above it the zone is "warn".
   */
  people: { switchPenalty: number[]; loadRed: number; maxProcesses: number };
  /**
   * Time unit of the MODEL (DES time is dimensionless) — used to
   * convert "money/h" variables into the delay price "per model time unit".
   */
  modelTimeUnit?: string;
}

/** Description of a layer in the registry (the logic part; the UI part is in components/designer). */
export interface LayerDef {
  id: LayerId;
  name: string;
  /** colour of the layer's card and mark (a CSS value) */
  color: string;
  /** stages of the learning path (1..13) */
  stages: number[];
  /** `soon` — the slot exists but is disabled and labelled "coming soon" */
  status: 'active' | 'soon';
  /** what the layer attaches characteristics to */
  targets: TargetKind[];
  /** 2–3 key figures for the card */
  summary: (input: LayerInput) => LayerFigure[];
  /** state of the layer at a node */
  zone: (input: LayerInput, targetId: string) => Zone;
  /**
   * Whether the layer has data in this model. false — the layer is neutral: zone `none` (grey),
   * and it does not count towards the threshold/choice of key nodes. Field absent — there is data.
   */
  hasData?: (input: LayerInput) => boolean;
}
