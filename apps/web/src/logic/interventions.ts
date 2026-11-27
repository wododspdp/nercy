/**
 * The vocabulary of interventions: what a system can be fixed with at all.
 *
 * What gets ranked are CONCRETE interventions with magnitudes ("+1 server at INTAKE",
 * "τ −20%"), not abstract parameters. For a smooth queueing model the rank of
 * parameters by influence is almost fixed structurally (the discrete step c=+1
 * dominates almost always), so "rank the parameters" can be gamed with one
 * hard-coded answer. The rank of interventions depends on their scales —
 * it has to be computed, not remembered.
 *
 * The module is PURE and has no functions inside data: an intervention is a record,
 * applying it is a separate function. A closure dragging the network along would
 * sooner or later be applied to a stale copy.
 */
import { MAX_SERVERS, SANDBOX_DLQ, type SandboxNet, type SandboxStation } from './sandbox.js';
import { bottleneckTrace, type HeatFrame } from './heatmap.js';

export type LeverKind =
  | 'add-server'
  | 'remove-server'
  | 'buffer'
  | 'faster'
  | 'less-variable'
  | 'shed-demand'
  | 'retry-backoff';

export interface Intervention {
  /** unique id: lever + node */
  id: string;
  kind: LeverKind;
  /** the node it applies to (`shed-demand` has none) */
  stationId?: string;
  /** lever magnitude: +1 server, +5 slots, 0.2 = "by 20%" */
  amount: number;
  label: string;
  /**
   * One-off implementation price. `undefined` is NOT zero but "not set": the payback
   * period is then not computed at all. Zero would mean "pays back immediately",
   * i.e. it would pass ignorance off as good news.
   */
  capex?: number;
}

/** Cap on the number of servers — the same as for the economics U-curve, so that answers are comparable. */
export { MAX_SERVERS };

/**
 * Whether the model carries the OPERATING price of the lever.
 *
 * An asymmetry revealed by measurement (30 random networks): the economics pays for
 * servers and buffer on every step (`serverCost`, `bufferCost`), but pays NOTHING for
 * "τ −20%" and "cv −0.3". In a comparison by Δprofit the free lever won in 70% of
 * cases simply because it was free.
 *
 * These levers must not be mixed into one ranking: for the "paid" ones Δprofit is the
 * full answer, for the "unpaid" ones it is only an UPPER BOUND of the gain, from which
 * the price of achieving it still has to be subtracted. The artifact must show them
 * separately and ask for the price instead of presenting "speed up by 20%" as a finding.
 */
export const LEVER_PAYS_IN_MODEL: Record<LeverKind, boolean> = {
  'add-server': true,
  'remove-server': true,
  buffer: true,
  'shed-demand': true,
  faster: false,
  'less-variable': false,
  'retry-backoff': false,
};

export function paysInModel(iv: Intervention): boolean {
  return LEVER_PAYS_IN_MODEL[iv.kind];
}

export interface LeverScales {
  /** how much faster the processing gets, a fraction (0.2 = 20% faster) */
  fasterPct: number;
  /** absolute reduction of the service cv */
  cvDrop: number;
  /** how much demand is shed, a fraction */
  shedPct: number;
  /** how many slots are added to the buffer */
  bufferAdd: number;
}

export const DEFAULT_SCALES: LeverScales = {
  fasterPct: 0.2,
  cvDrop: 0.3,
  shedPct: 0.2,
  bufferAdd: 5,
};

function mapStation(net: SandboxNet, id: string, f: (s: SandboxStation) => SandboxStation): SandboxNet {
  return { ...net, stations: net.stations.map((s) => (s.id === id ? f({ ...s, out: s.out.map((e) => ({ ...e })) }) : s)) };
}

export class InterventionError extends Error {}

/**
 * Applies an intervention to a network. A pure function: returns a NEW network.
 *
 * Provenance is carried along with the network — and that is NOT a contradiction: the
 * reconciliation "number in the network ↔ measured number" (`uncertainty.ts`) is done on
 * the BASE network, while intervention variants only go to the engine.
 */
export function applyIntervention(net: SandboxNet, iv: Intervention): SandboxNet {
  const need = (): string => {
    if (iv.stationId === undefined) throw new InterventionError(`${iv.kind}: интервенция требует узла`);
    if (!net.stations.some((s) => s.id === iv.stationId)) {
      throw new InterventionError(`${iv.kind}: узла «${iv.stationId}» нет в сети`);
    }
    return iv.stationId;
  };
  switch (iv.kind) {
    case 'add-server':
      return mapStation(net, need(), (s) => ({ ...s, servers: Math.min(MAX_SERVERS, s.servers + iv.amount) }));
    case 'remove-server': {
      const id = need();
      const st = net.stations.find((s) => s.id === id)!;
      if (st.servers - iv.amount < 1) throw new InterventionError(`${id}: нельзя убрать прибор — останется меньше одного`);
      return mapStation(net, id, (s) => ({ ...s, servers: s.servers - iv.amount }));
    }
    case 'buffer': {
      const id = need();
      const st = net.stations.find((s) => s.id === id)!;
      if (st.inputCap === undefined) throw new InterventionError(`${id}: буфер не ограничен — расширять нечего`);
      return mapStation(net, id, (s) => ({ ...s, inputCap: Math.max(1, (s.inputCap ?? 0) + iv.amount) }));
    }
    case 'faster':
      return mapStation(net, need(), (s) => ({ ...s, serviceMean: s.serviceMean * (1 - iv.amount) }));
    case 'less-variable':
      return mapStation(net, need(), (s) => ({ ...s, serviceCv: Math.max(0, s.serviceCv - iv.amount) }));
    case 'shed-demand':
      return { ...net, source: { ...net.source, lambda: net.source.lambda * (1 - iv.amount) } };
    case 'retry-backoff': {
      const id = need();
      const st = net.stations.find((s) => s.id === id)!;
      /**
       * A pause before a retry with full jitter (Brooker/AWS):
       * without a pause a retry after a "busy" refusal is useless, and a retry storm sinks
       * the system harder than the original failure. The base is taken from the node's
       * service time: waiting noticeably less than the processing takes is pointless.
       */
      return mapStation(net, id, (s) => ({
        ...s,
        out: s.out.map((e) =>
          e.retry && !e.retry.backoff
            ? { ...e, retry: { ...e.retry, backoff: { kind: 'expo' as const, base: st.serviceMean, factor: 2, jitter: 'full' as const } } }
            : e,
        ),
      }));
    }
    default: {
      const never: never = iv.kind;
      throw new InterventionError(`неизвестный рычаг: ${String(never)}`);
    }
  }
}

/**
 * Nodes worth fixing — taken from the bottleneck TRACE, not from mean utilization.
 * In a stochastic system the bottleneck migrates (Roser et al.), and a node that
 * led a third of the time is as much a candidate as the "main" one: mean utilization
 * does not show this, the recording does.
 *
 * `minShare` — the share of leading time below which a node is not considered.
 */
export function focusFromTimeline(timeline: HeatFrame[], minShare = 0.15): string[] {
  const spans = bottleneckTrace(timeline);
  if (spans.length === 0) return [];
  const held = new Map<string, number>();
  let total = 0;
  for (const s of spans) {
    const d = s.to - s.from;
    held.set(s.node, (held.get(s.node) ?? 0) + d);
    total += d;
  }
  if (total <= 0) return [];
  return [...held.entries()]
    .filter(([, d]) => d / total >= minShare)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
}

export interface CandidateOptions {
  /** candidate nodes; empty — all stations of the network are taken */
  focus?: string[];
  scales?: Partial<LeverScales>;
  capex?: Partial<Record<LeverKind, number>>;
  /** cap on the number of interventions (protection against an explosion of runs) */
  max?: number;
}

const fmtPct = (x: number): string => `${Math.round(x * 100)}%`;

/**
 * Candidate generation. A lever is offered only where it is PHYSICALLY applicable:
 * a server can be removed only when c≥2, the buffer widened only when it is finite,
 * the spread reduced only when there is something to reduce. Otherwise half of the
 * "recommendations" would be variants equivalent to doing nothing, and the ranking
 * would look more substantial than it is.
 */
export function candidateInterventions(net: SandboxNet, opts: CandidateOptions = {}): Intervention[] {
  const sc: LeverScales = { ...DEFAULT_SCALES, ...opts.scales };
  const capex = opts.capex ?? {};
  const focus = opts.focus && opts.focus.length > 0 ? opts.focus : net.stations.map((s) => s.id);
  const targets = net.stations.filter((s) => focus.includes(s.id));
  const out: Intervention[] = [];
  const push = (iv: Omit<Intervention, 'capex'>): void => {
    const c = capex[iv.kind];
    out.push({ ...iv, ...(c !== undefined ? { capex: c } : {}) });
  };

  for (const st of targets) {
    const name = st.label ?? st.id;
    /**
     * A pool-staffed station has NO servers of its own — its capacity is people with a
     * skill, and the engine overwrites `servers`. The "+1/−1 server" levers are physically
     * inapplicable there: a measurement showed identical physics at a growing price, so
     * "−1 server" would look like free savings.
     */
    const pooled = st.staffedBy === 'pool';
    if (!pooled && st.servers < MAX_SERVERS) {
      push({ id: `add-server:${st.id}`, kind: 'add-server', stationId: st.id, amount: 1, label: `+1 прибор на «${name}» (${st.servers}→${st.servers + 1})` });
    }
    if (!pooled && st.servers >= 2) {
      push({ id: `remove-server:${st.id}`, kind: 'remove-server', stationId: st.id, amount: 1, label: `−1 прибор на «${name}» (${st.servers}→${st.servers - 1})` });
    }
    if (st.inputCap !== undefined) {
      push({ id: `buffer:${st.id}`, kind: 'buffer', stationId: st.id, amount: sc.bufferAdd, label: `буфер «${name}» +${sc.bufferAdd} слотов (${st.inputCap}→${st.inputCap + sc.bufferAdd})` });
    }
    if (sc.fasterPct > 0) {
      push({ id: `faster:${st.id}`, kind: 'faster', stationId: st.id, amount: sc.fasterPct, label: `обработка на «${name}» быстрее на ${fmtPct(sc.fasterPct)} (τ ${st.serviceMean.toFixed(2)}→${(st.serviceMean * (1 - sc.fasterPct)).toFixed(2)})` });
    }
    if (st.serviceCv > 0.05 && sc.cvDrop > 0) {
      const to = Math.max(0, st.serviceCv - sc.cvDrop);
      push({ id: `less-variable:${st.id}`, kind: 'less-variable', stationId: st.id, amount: sc.cvDrop, label: `меньше разброса на «${name}» (cv ${st.serviceCv.toFixed(2)}→${to.toFixed(2)})` });
    }
    // a pause is added only where retries already exist and they have NO pause
    if (st.out.some((e) => e.retry && !e.retry.backoff && e.to !== SANDBOX_DLQ)) {
      push({ id: `retry-backoff:${st.id}`, kind: 'retry-backoff', stationId: st.id, amount: 0, label: `пауза с джиттером перед повтором на «${name}»` });
    }
  }
  if (sc.shedPct > 0) {
    push({ id: 'shed-demand', kind: 'shed-demand', amount: sc.shedPct, label: `срезать спрос на ${fmtPct(sc.shedPct)} (λ ${net.source.lambda.toFixed(2)}→${(net.source.lambda * (1 - sc.shedPct)).toFixed(2)})` });
  }
  return opts.max !== undefined ? out.slice(0, opts.max) : out;
}
