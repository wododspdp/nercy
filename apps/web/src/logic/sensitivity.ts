/**
 * WHERE the uncertainty comes from, not only WHERE the time is spent.
 *
 * ── Three DIFFERENT questions that are easy to merge into one ────────────────
 *
 * `StationMetrics.delayContribution` answers exactly one question: WHERE THE
 * WAITING ACCUMULATES. That is a question about the LEVEL. Neither the second
 * nor the third question follows from it, and substituting one for another is
 * the most expensive mistake when reading the report:
 *
 *  1. WHERE IT IS SLOW → `delayContribution` (sum of waits at the node).
 *  2. WHAT MOVES THE RESULT → tornado: by how many percent the outcome changes
 *     when a parameter is shifted by one percent (`tornado`). That is a question
 *     about the DERIVATIVE, and the maximum of the derivative need not sit where
 *     the maximum of the level does.
 *  3. WHO IS THE SOURCE OF THE SPREAD → decomposition of the outcome variance by
 *     node (`decomposeVariance`). That is a question about the SECOND MOMENT,
 *     and it is a separate one too.
 *
 * The measurement on `DIVERGENT_SCENE` (see `sensitivity.test.ts`) shows all
 * three answers as DIFFERENT nodes of one network — otherwise this module would
 * be pointless.
 *
 * ── Why elasticity is computed by a RUN, not as a derivative ─────────────────
 *
 * These networks have no closed forms (that is the whole point of the project:
 * Kingman is an approximation and only for a single node). So δresult/δparameter
 * is taken the direct way: the network with the shifted parameter is run through
 * the engine.
 *
 * ── CRN is mandatory, otherwise the effect drowns in noise ───────────────────
 *
 * The engine derives sub-seeds as `hashSeed(root, rep, nodeId, stream)`
 * (`sim.ts`). So with the SAME root seed and the SAME replication indices the
 * shifted network gets THE SAME random streams as the base: the difference
 * "shift up minus shift down" is computed PER REPLICATION and only then
 * averaged — the same technique as in `scenarios.ts` (paired differences on
 * common seeds).
 *
 * ⚠ How well CRN works is MEASURED, NOT GUESSED. The tempting argument is "for
 * servers and buffer the order in which streams are consumed drifts, so the gain
 * is smaller than for τ/cv/λ". That was CHECKED and REFUTED: the lever with the
 * best CRN gain in the network turned out to be the buffer (×63.5), and the
 * worst were two τ/cv levers (×1.8). So the gain is now MEASURED on every lever
 * (`TornadoEntry.crnGain`, estimated without a single extra run — see
 * `crnGainOf`), and the speculative strong/weak label was removed. Details and
 * the measurement table are above `listSensitivityParams`.
 *
 * ── Comparability of parameters with DIFFERENT UNITS ─────────────────────────
 *
 * λ is measured in 1/time, τ in time, cv is dimensionless, servers are a count.
 * Their shifts cannot be added up. Comparability is achieved in TWO steps:
 *
 *  (a) EVERY parameter is moved by THE SAME RELATIVE amount (`shift`, default
 *      ±10 %), not by "plus one unit";
 *  (b) the response is normalised by the base value of the metric, and the
 *      report shows the DIMENSIONLESS elasticity E = (Δy/ȳ) / (Δθ/θ) — "by how
 *      many percent the outcome changes if the parameter changes by a percent".
 *
 * ⚠ Integer parameters (servers, buffer) are rounded, so the actual shift is
 * NOT equal to the nominal one: 1 server cannot be shifted by 10 %. Therefore
 * the division uses the ACTUAL shift (`relUp`/`relDown`), and the rounding
 * itself is flagged with `rounded` — the rank of such a parameter was obtained
 * on a different arm, and that must not be passed over in silence.
 *
 * ⚠ And still: THE RANK IS DETERMINED BY THE SHIFT SIZE. At ±1 % and ±30 % the
 * order may differ (the networks are non-linear, especially near ρ→1). The
 * `shift` value is printed in the report and in the UI caption — a ranking
 * without it is meaningless.
 */
import { type RunResult } from '@ops/core';
import { replicateReps } from './replicate-hook.js'; // CLI replication pool; the numbers are unchanged
import { tCritical95 } from '@ops/analytic';
import { QUANTILES_CV_DEAD, TAG_LABEL, deadCvProblem, edgePath, edgePathOf, extraParamOf, lateParamOf, paramValue, presenceMean, rangeProblem, shareLeverProblem, withParam, type ParamMark } from './param-marks.js';
import { originOf, tagOf } from './origin.js';
import {
  toNetworkCfg, validateSandbox, estimateEventCount,
  SANDBOX_SRC, SANDBOX_SINK,
  type SandboxNet, type SandboxStation,
} from './sandbox.js';

/* ═══════════════════════ 0. metrics ═══════════════════════ */

export type SensMetricId = 'leadMean' | 'leadP95' | 'throughput' | 'Lsystem';

export interface SensMetricDef {
  id: SensMetricId;
  label: string;
  /** "lower is better": only needed for the wording of the verdict */
  lowerIsBetter: boolean;
  pick: (r: RunResult) => number;
}

export const SENS_METRICS: readonly SensMetricDef[] = [
  { id: 'leadMean', label: 'среднее время в системе', lowerIsBetter: true, pick: (r) => r.leadMean },
  { id: 'leadP95', label: 'p95 времени в системе', lowerIsBetter: true, pick: (r) => r.leadP95 },
  { id: 'throughput', label: 'пропускная способность', lowerIsBetter: false, pick: (r) => r.throughput },
  { id: 'Lsystem', label: 'среднее число в системе', lowerIsBetter: true, pick: (r) => r.Lsystem },
];

export function sensMetric(id: SensMetricId): SensMetricDef {
  const m = SENS_METRICS.find((x) => x.id === id);
  if (!m) throw new Error(`sensMetric: неизвестная метрика «${id}»`);
  return m;
}

/* ═══════════════════════ 1. network parameters ═══════════════════════ */

/** `presence` — presence of a pool person in the shift (`person.<id>.presence`; the lever id equals the mark path). */
export type SensParamKind = 'lambda' | 'sourceCv' | 'tau' | 'cv' | 'servers' | 'buffer' | 'route' | 'presence';

/**
 * One "lever" of the network. Blocked levers ARE included in the list (with a
 * reason): an empty slot in the tornado reads as "this parameter does not
 * matter", while in fact it may simply be non-shiftable — a different answer.
 */
export interface SensParam {
  /** stable key: `SRC.lambda`, `S1.tau`, `S1>S2.route` */
  id: string;
  label: string;
  kind: SensParamKind;
  /** owning node (for comparison with `delayContribution`) */
  nodeId: string;
  value: number;
  /** non-empty string = must not be moved, and this is why */
  blocked?: string;
  /**
   * A share of 0 with a range: a relative shift from zero is undefined, yet the sweep does cover it;
   * the "by ranges" tornado moves it ABSOLUTELY to the edge of the range (`withParam`): there is a swing but no elasticity.
   */
  absolute?: true;
}

/** Integer levers: they cannot be shifted by an arbitrary percentage. */
const INT_KINDS: ReadonlySet<SensParamKind> = new Set<SensParamKind>(['servers', 'buffer']);

export function isIntegerParam(kind: SensParamKind): boolean {
  return INT_KINDS.has(kind);
}

/**
 * ⚠ THERE USED TO BE A FUNCTION `crnStrengthOf(kind)` HERE THAT SPLIT LEVERS
 * INTO strong/weak BY KIND. It was REMOVED because a MEASUREMENT refuted it.
 *
 * The reasoning was: τ and cv change the service length, but there is still one
 * draw per job, so the numbering does not get out of step ("strong"); servers,
 * buffer and shares change WHO gets served and WHEN ("weak"). It sounds
 * convincing — and does not match reality.
 *
 * MEASUREMENT (gain = SE of the elasticity on independent seeds / SE on common
 * seeds; scene SRC→A(buffer 20)→{B 0.6, C 0.4}→SINK, R=10, seed=42, 11 movable
 * levers):
 *
 *   "weak"   A.buffer      ×63.5   ← the BEST lever of the network was labelled "weak CRN"
 *   "strong" B.cv          ×46.4
 *   "strong" B.tau         ×33.8
 *   "strong" A.cv          ×20.8
 *   "strong" SRC.cv        ×17.3
 *   "strong" A.tau         ×7.4
 *   "strong" SRC.lambda    ×2.6
 *   "weak"   A>B.route     ×2.0
 *   "weak"   A>C.route     ×1.9
 *   "strong" C.tau         ×1.8
 *   "strong" C.cv          ×1.8   ← the WORST lever of the network was labelled "strong CRN"
 *
 * Mean gain of the "weak" ones is 22.5 versus 16.5 for the "strong" ones: the
 * label is not merely useless, it points THE WRONG WAY. Same on
 * `divergentScene`: "weak" FRAGILE.servers ×2.1 is indistinguishable from
 * "strong" FRAGILE.tau ×1.8, and "weak" FRAGILE>SINK.route gives ×0.66 — there
 * CRN is ACTUALLY WORSE than independent seeds, and the old "weak" label did
 * not tell "weak" from "harmful".
 *
 * The original regression test measured ONE lever (FRAGILE.tau, ×2.65) and
 * generalised it to a taxonomy of six kinds — proof by a single example.
 *
 * The replacement is `TornadoEntry.crnGain`: the MEASURED gain, see
 * `pairedElasticity`. A lying label is worse than a missing one, and a measured
 * one is better than both.
 */

const stationLabel = (st: SandboxStation): string => (st.label ? `${st.id} «${st.label}»` : st.id);

/**
 * "The share of this edge affects nothing."
 *
 * This happens when the node is tagged by class and EVERY class has exactly one
 * available exit: the engine then does not draw the edge at all (`pickEdge`
 * returns the only available one without touching the RNG), and shifting `prob`
 * yields a bit-for-bit identical run.
 */
function classRouteDead(net: SandboxNet, st: SandboxStation): boolean {
  if (!st.out.some((e) => e.classes !== undefined)) return false;
  const classes = net.source.classes ?? [];
  if (classes.length === 0) return false;
  // the lever is genuine if at least one class really chooses between two available edges
  return !classes.some(
    (c) => st.out.filter((e) => (e.classes === undefined || e.classes.includes(c.id)) && e.prob > 0).length >= 2,
  );
}

/**
 * All levers of the network — both movable and blocked.
 * The order is stable: the source, then stations in network order.
 */
export function listSensitivityParams(net: SandboxNet): SensParam[] {
  const out: SensParam[] = [];
  const src = net.source;
  const profiled = src.profile !== undefined;

  out.push({
    id: `${SANDBOX_SRC}.lambda`,
    label: 'λ источника',
    kind: 'lambda',
    nodeId: SANDBOX_SRC,
    value: src.lambda,
    ...(profiled
      ? { blocked: 'λ задана профилем λ(t): среднее — только ориентир, сдвигать его нечестно' }
      : src.lambda > 0 ? {} : { blocked: 'λ = 0: относительный сдвиг от нуля не определён' }),
  });
  out.push({
    id: `${SANDBOX_SRC}.cv`,
    label: 'cv источника',
    kind: 'sourceCv',
    nodeId: SANDBOX_SRC,
    value: src.cv,
    ...(profiled
      ? { blocked: 'при профиле λ(t) cv источника не действует (NSPP задаёт разброс сам)' }
      : src.cv > 0 ? {} : { blocked: 'cv = 0: относительный сдвиг от нуля не определён (поток детерминирован)' }),
  });

  for (const st of net.stations) {
    out.push({
      id: `${st.id}.tau`,
      label: `τ ${stationLabel(st)}`,
      kind: 'tau',
      nodeId: st.id,
      value: st.serviceMean,
      ...(st.serviceMean > 0 ? {} : { blocked: 'τ = 0: относительный сдвиг от нуля не определён' }),
    });
    out.push({
      id: `${st.id}.cv`,
      label: `cv ${stationLabel(st)}`,
      kind: 'cv',
      nodeId: st.id,
      value: st.serviceCv,
      // with a quantile-defined shape cv is dead — a shift would give a "zero effect", not knowledge
      ...(st.shape === 'quantiles'
        ? { blocked: QUANTILES_CV_DEAD }
        : st.serviceCv > 0
          ? {}
          : { blocked: 'cv = 0: относительный сдвиг от нуля не определён (обслуживание детерминировано)' }),
    });
    out.push({
      id: `${st.id}.servers`,
      label: `приборы ${stationLabel(st)}`,
      kind: 'servers',
      nodeId: st.id,
      value: st.servers,
      ...(st.staffedBy === 'pool'
        ? { blocked: 'станция берёт людей из пула: собственных приборов у неё нет' }
        : st.staffing !== undefined
          ? { blocked: 'у станции расписание смен: число приборов задаётся ступенями, а не полем' }
          : {}),
    });
    out.push({
      id: `${st.id}.buffer`,
      label: `буфер ${stationLabel(st)}`,
      kind: 'buffer',
      nodeId: st.id,
      value: st.inputCap ?? Number.POSITIVE_INFINITY,
      ...(st.inputCap === undefined
        ? { blocked: 'буфер ∞: относительный сдвиг бесконечности не определён (задай ёмкость)' }
        : {}),
    });
    if (st.out.length >= 2) {
      // two edges to the same target used to produce TWO levers with one id (and a shifted Σ = 1.4) — one lever per target
      const seen = new Set<string>();
      for (const e of st.out) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        const rest = st.out.reduce((a, x) => a + (x.to === e.to ? 0 : x.prob), 0);
        /*
         * Shares by job type / path tags / time windows: the exit is not drawn by `prob`, so a shift
         * gave elasticity 0 and "uncertainty 0". Same text as the sweep's refusal (`shareLeverProblem`).
         */
        const lever = shareLeverProblem(net, edgePath(st.id, e.to));
        out.push({
          id: `${st.id}>${e.to}.route`,
          label: `доля ${st.id}→${e.to}`,
          kind: 'route',
          nodeId: st.id,
          value: e.prob,
          /*
           * 🔴 The share lever used to be offered on class-restricted edges too.
           * Measurement: shifting the share of the edge into FAST from 0.5 to 0.7
           * gave a BIT-FOR-BIT identical result (TH 1.2003, p95 3.7397), because
           * every class has exactly one available edge and no draw happens at
           * all. The tornado spent R·2 runs on a dud and ranked it next to real
           * levers.
           *
           * What is blocked is not "has classes" but precisely the case "every
           * type has a single exit here": as long as at least one class chooses
           * between two available edges, the share works and the lever is genuine.
           */
          ...(lever !== null ? { blocked: lever } : e.prob > 0 && rest > 0
            ? (classRouteDead(net, st)
              ? { blocked: 'ребро закрыто по классу заявки, и каждому типу здесь доступен ровно один выход: доля не разыгрывается вовсе' }
              : {})
            : { blocked: 'долю нельзя двигать: она нулевая или все остальные рёбра нулевые (нечего перераспределять)' }),
        });
      }
    }
  }
  /*
   * Presence of pool people: it can account for most of the waiting ("nobody is on
   * shift"), yet the tornado had no levers for it, so "what to measure" and "does it hold" could not see it.
   * A lever exists only for people whose schedule defines a probability of being "on site" (otherwise there
   * is no number). The shift is applied to the mean over shift hours (the shape is preserved).
   */
  for (const r of net.resources ?? []) {
    const p = presenceMean(r.staffing);
    if (p === undefined) continue;
    out.push({ id: `person.${r.id}.presence`, label: `присутствие ${r.label?.trim() ? `${r.id} «${r.label.trim()}»` : r.id}`, kind: 'presence', nodeId: r.id, value: p });
  }
  return out;
}

/* ═══════════════════════ 2. parameter shift ═══════════════════════ */

export type ShiftResult =
  | { ok: true; net: SandboxNet; actualRel: number; rounded: boolean }
  | { ok: false; reason: string };

/**
 * An arm counts only if the ACTUAL shift reached at least half of the requested
 * one. Otherwise a silent substitution happens: a share of 0.995 with a +10 %
 * request hits one and shifts by +0.5 %, while the central difference divides by
 * almost the full span — and the "two-sided" arm in fact measures only the lower
 * one. Better to declare the arm failed and compute a one-sided estimate.
 */
export const MIN_ARM_FRACTION = 0.5;

const cloneStations = (net: SandboxNet): SandboxStation[] => net.stations.map((s) => ({ ...s, out: s.out.map((e) => ({ ...e })) }));

/**
 * Shift of ONE parameter by the relative amount `rel` (0.1 = +10 %).
 * Returns the ACTUAL relative shift: for integer levers it differs from the
 * requested one, and the elasticity must be divided by the actual one.
 */
export function shiftParam(net: SandboxNet, paramId: string, rel: number): ShiftResult {
  if (!Number.isFinite(rel) || rel === 0) return { ok: false, reason: `сдвиг ${rel} не имеет смысла` };
  const param = listSensitivityParams(net).find((p) => p.id === paramId);
  if (!param) return { ok: false, reason: `параметр «${paramId}» в этой сети не найден` };
  if (param.blocked !== undefined) return { ok: false, reason: param.blocked };

  /** integer shift: rounding + a guarantee of a REAL move by at least 1 */
  const intTarget = (value: number, min: number): number | null => {
    let next = Math.round(value * (1 + rel));
    if (next === value) next = value + (rel > 0 ? 1 : -1);
    if (next < min) return null;
    return next;
  };

  switch (param.kind) {
    case 'lambda': {
      const v = net.source.lambda * (1 + rel);
      return { ok: true, net: { ...net, source: { ...net.source, lambda: v } }, actualRel: rel, rounded: false };
    }
    case 'sourceCv': {
      const v = net.source.cv * (1 + rel);
      return { ok: true, net: { ...net, source: { ...net.source, cv: v } }, actualRel: rel, rounded: false };
    }
    case 'tau':
    case 'cv': {
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === param.nodeId);
      if (!st) return { ok: false, reason: `станция «${param.nodeId}» исчезла` };
      if (param.kind === 'tau') st.serviceMean = st.serviceMean * (1 + rel);
      else st.serviceCv = st.serviceCv * (1 + rel);
      return { ok: true, net: { ...net, stations }, actualRel: rel, rounded: false };
    }
    case 'servers': {
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === param.nodeId);
      if (!st) return { ok: false, reason: `станция «${param.nodeId}» исчезла` };
      const next = intTarget(st.servers, 1);
      if (next === null) return { ok: false, reason: 'прибор уже один: вниз двигать некуда (нулевой мощности не бывает)' };
      const actual = (next - st.servers) / st.servers;
      st.servers = next;
      return { ok: true, net: { ...net, stations }, actualRel: actual, rounded: Math.abs(actual - rel) > 1e-9 };
    }
    case 'buffer': {
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === param.nodeId);
      if (!st || st.inputCap === undefined) return { ok: false, reason: `у станции «${param.nodeId}» нет конечного буфера` };
      const next = intTarget(st.inputCap, 1);
      if (next === null) return { ok: false, reason: 'буфер уже 1: вниз двигать некуда' };
      const actual = (next - st.inputCap) / st.inputCap;
      st.inputCap = next;
      return { ok: true, net: { ...net, stations }, actualRel: actual, rounded: Math.abs(actual - rel) > 1e-9 };
    }
    case 'route': {
      const [from, to] = param.id.replace(/\.route$/, '').split('>');
      const stations = cloneStations(net);
      const st = stations.find((s) => s.id === from);
      if (!st) return { ok: false, reason: `станция «${from ?? '?'}» исчезла` };
      const edge = st.out.find((e) => e.to === to);
      if (!edge) return { ok: false, reason: `ребро ${from}→${to} исчезло` };
      const total = st.out.reduce((a, e) => a + e.prob, 0);
      const restOld = total - edge.prob;
      if (!(restOld > 0)) return { ok: false, reason: 'остальные рёбра нулевые: перераспределять нечего' };
      /*
       * A share lives in a simplex: raising one edge forces the others down,
       * otherwise the sum stops being 1 and the network validator rejects the
       * shift. The other edges are shrunk PROPORTIONALLY — the only way not to
       * introduce a side effect (otherwise part of the response would come from
       * the arbitrary choice of which edge to move along).
       */
      const rawNew = edge.prob * (1 + rel);
      const capped = Math.min(Math.max(rawNew, 1e-6), total - 1e-6);
      const scale = (total - capped) / restOld;
      for (const e of st.out) e.prob = e.to === to ? capped : e.prob * scale;
      const actual = (capped - param.value) / param.value;
      return { ok: true, net: { ...net, stations }, actualRel: actual, rounded: Math.abs(actual - rel) > 1e-9 };
    }
    case 'presence': {
      // a probability cannot exceed 1: the up arm hits "always on site" — the actual shift is reported (MIN_ARM_FRACTION)
      const target = Math.min(1, param.value * (1 + rel));
      if (!(target > 0)) return { ok: false, reason: 'присутствие 0 — человека нет вовсе (вероятность «на месте» нужна > 0)' };
      if (target === param.value) return { ok: false, reason: 'присутствие уже 1 (всегда на месте): вверх двигать некуда' };
      return { ok: true, net: withParam(net, param.id, target), actualRel: (target - param.value) / param.value, rounded: false };
    }
    default:
      return { ok: false, reason: `вид параметра «${String(param.kind)}» не поддержан` };
  }
}

/* ═══════════════════════ 3. run budget ═══════════════════════ */

/**
 * A tornado is MANY runs: the base set + two arms for EVERY parameter.
 * Cost in simulations: R·(2·P+1). A network of 4 stations has 22 levers, and at
 * R=10 that is 450 runs — the tab freezes unless a gate is in place.
 *
 * The gate is on EVENTS, not on the number of runs: a run of a short network and
 * a run of a network with recurrent loops differ by orders of magnitude. We use
 * the same estimate as `validateSandbox` (`estimateEventCount`) and require the
 * WHOLE tornado to fit into the budget.
 *
 * The number 20M = 10 × `SANDBOX_EVENT_BUDGET` (2M per run set). The MEASUREMENT
 * it is based on (see the budget test in `sensitivity.test.ts`): the engine
 * does ≈0.9–1.4M events per second on the development machine, so 20M ≈ 15–22 s
 * of continuous computation. That is the upper bound of what a person is willing
 * to wait without deciding the tab has hung.
 */
export const TORNADO_EVENT_BUDGET = 20_000_000;

/**
 * The second gate is on the NUMBER OF LEVERS. The event budget does not protect
 * against a network of 40 stations with a tiny λ: few events but 1600 runs, and
 * the overhead will eat the tab. 16 levers = 4–5 stations; a longer tornado is
 * unreadable for a human anyway (classic charts are cut at 10–15 bars).
 */
export const TORNADO_MAX_PARAMS = 16;

/** Default relative shift. ±10 % is a compromise, stated as a number. */
export const TORNADO_DEFAULT_SHIFT = 0.10;

export interface SensRunCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: SensMetricId;
  /** relative shift of each parameter, default `TORNADO_DEFAULT_SHIFT` */
  shift?: number;
  maxVisits?: number;
  /** limit on the number of levers; default `TORNADO_MAX_PARAMS` */
  maxParams?: number;
  /**
   * For a parameter whose mark carries a range ("measured / assumed / interview", min–max) the arms are exactly
   * that range rather than ±shift; the rank is by the swing of the outcome within the ranges ("what moves the
   * outcome most given what we know about it"). Without ranges — the plain ±shift behaviour.
   */
  useRanges?: boolean;
  /**
   * Under the lever limit, numbers with a weak mark ("assumed", "expert estimate", "not set") go first: they
   * are the ones to measure first. The key applies WITHIN each queue group (range around the number / at the
   * edge / no range); the order of groups and of ties is unchanged. Without the flag the order is the default
   * one (results of existing models do not change).
   */
  markPriority?: boolean;
}

/** Range of a tornado parameter taken from the network mark (`net.params`). */
export interface ParamRange { lo: number; hi: number; tag: ParamMark['tag'] }

/** Path of the network number behind a tornado lever; null — the lever is not a number with provenance (buffer). */
export function originPathOf(p: SensParam): string | null {
  switch (p.kind) {
    case 'lambda': return 'source.lambda';
    case 'sourceCv': return 'source.cv';
    case 'tau': return `${p.nodeId}.serviceMean`;
    case 'cv': return `${p.nodeId}.serviceCv`;
    case 'servers': return `${p.nodeId}.servers`;
    // transition share `S1>S2.route` ↔ mark `S1.to.S2`
    case 'route': {
      const to = p.id.slice(p.nodeId.length + 1, -'.route'.length);
      return edgePath(p.nodeId, to);
    }
    case 'presence': return `person.${p.nodeId}.presence`;
    default: return null;
  }
}

/** Tag of the lever's number — from the shared "where the number comes from" (the mark, or the log without one). */
function markTagOf(net: SandboxNet, p: SensParam): ParamMark['tag'] | undefined {
  const path = originPathOf(p);
  return path === null ? undefined : originOf(net, path).tag;
}

/**
 * The lever's number has a weak mark: "assumed" (`assumed`), "not set" (`gap`), or a source of kind "expert
 * estimate" (kind `analytics` in the passport — `expert` in the contract), or the number has no mark at all.
 * A lever without a mark path (buffer) is not weak: the mark says nothing about it.
 */
export function isWeakMark(net: SandboxNet, p: SensParam): boolean {
  const path = originPathOf(p);
  if (path === null) return false;
  const o = originOf(net, path);
  // no mark is the same as "assumed" (that is how the contract reads it: `meaningOf` → source `assumed`)
  return o.tag === undefined || o.tag === 'assumed' || o.tag === 'gap' || o.sources.some((s) => s.kind === 'analytics');
}

/** Mark path → tornado lever id (they name the same numbers differently). */
export function markPathToParamId(path: string): string | null {
  // the range of a transition share goes into the arms of the share lever (shift — `shiftParam`, other exits shrink proportionally)
  const e = edgePathOf(path);
  if (e !== null) return `${e.from}>${e.to}.route`;
  // presence of a person: the lever id equals the mark path
  if (/^person\.[^.]+\.presence$/.test(path)) return path;
  const m =/^(.+)\.(lambda|cv|serviceMean|serviceCv|servers)$/.exec(path);
  if (m === null) return null;
  const [, owner, field] = m;
  if (owner === 'source') return field === 'lambda' ? `${SANDBOX_SRC}.lambda` : field === 'cv' ? `${SANDBOX_SRC}.cv` : null;
  if (field === 'serviceMean') return `${owner}.tau`;
  if (field === 'serviceCv') return `${owner}.cv`;
  if (field === 'servers') return `${owner}.servers`;
  return null;
}

/** Ranges of network marks keyed by tornado lever id; marks without min and max are not included. */
export function paramRanges(net: SandboxNet): Map<string, ParamRange> {
  const out = new Map<string, ParamRange>();
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (mark.lo === undefined || mark.hi === undefined) continue;
    // a range the sweep does not take (cv with a profile, an ambiguous / non-shiftable share) is not applied by
    // the tornado either — it is reported in `unusedRanges`
    if (rangeProblem(net, path, mark) !== null) continue;
    const id = markPathToParamId(path);
    // the tag goes through `tagOf` (a corrected "measured" shows in the tornado as "assumed", not "(measured)")
    // (for a number with a mark tagOf is never undefined — there is no fallback branch)
    if (id !== null) out.set(id, { lo: mark.lo, hi: mark.hi, tag: tagOf(net, path)! });
  }
  return out;
}

/**
 * A mark range the tornado did not apply to any lever. It used to vanish silently (no lever — the step's only
 * exit; the lever is blocked; a share of 0) — and the "uncertainty" read as complete.
 * `acts` — the number affects the outcome (an unaccounted range makes the uncertainty sum "at least"); false —
 * it does not, or moving it is not legitimate (cv with a profile, people from the pool): those are named but do
 * not turn the total into a lower bound.
 */
export interface UnusedRange { path: string; paramId: string | null; why: string; acts: boolean }

/** A share of 0 with a usable range: the "by ranges" tornado moves it absolutely (`SensParam.absolute`). */
function absoluteEligible(p: SensParam, ranged: ReadonlyMap<string, ParamRange>): boolean {
  const r = ranged.get(p.id);
  return p.kind === 'route' && p.blocked !== undefined && p.value === 0 && r !== undefined && Math.max(r.lo, r.hi) > 0;
}

/**
 * Mark ranges that did not make it into the tornado. `useRanges` — the "by ranges" tornado (only it moves a
 * share of 0 absolutely). A point range (min = max) says nothing about the spread and is not reported (as in
 * `rangeOf`).
 */
export function unusedRanges(net: SandboxNet, useRanges: boolean): UnusedRange[] {
  const out: UnusedRange[] = [];
  const levers = listSensitivityParams(net);
  const ranged = paramRanges(net);
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (mark.lo === undefined || mark.hi === undefined || mark.lo === mark.hi) continue;
    const id = markPathToParamId(path);
    const rp = rangeProblem(net, path, mark);
    if (rp !== null) {
      // a mark for the client shift without arrivals by appointment is dead (it says nothing about a network
      // number); a shift range that cannot be applied (shift with exponential/lognormal) does not affect the
      // outcome — no "at least"
      if (lateParamOf(path) !== null) {
        if (paramValue(net, path) === undefined) continue;
        out.push({ path, paramId: id, why: rp, acts: false });
        continue;
      }
      out.push({ path, paramId: id, why: rp, acts: !(path === 'source.cv' && net.source.profile !== undefined) && deadCvProblem(net, path) === null });
      continue;
    }
    /*
     * Client shift (arrival by appointment). The tornado deliberately has no lever for it: tornado levers move a
     * number by ±% of the base, while the base of the shift is 0 h (a relative shift from zero is undefined), and
     * the tornado measures lead time, not lateness against the plan (which the shift affects through the arrival
     * shift). The range goes into the sweep and the calibration instead; the number does affect the outcome, so
     * an unaccounted range makes the uncertainty sum "at least".
     */
    if (lateParamOf(path) !== null) {
      out.push({ path, paramId: null, why: 'сдвиг клиента: рычаг торнадо не заведён — вилка идёт в перебор и калибровку', acts: true });
      continue;
    }
    // ranges of rates, job types and the time unit: the tornado has no lever for them; they used to vanish silently
    if (/^person\.[^.]+\.rate$|^[^.]+\.rate$/.test(path)) {
      out.push({ path, paramId: null, why: 'ставка: на время прохода не действует (деньги) — торнадо по времени её не считает', acts: false });
      continue;
    }
    if (/^class\.[^.]+\.(?:serviceMean|share)$/.test(path)) {
      out.push({ path, paramId: null, why: 'тип заявок: рычага в торнадо нет — вилка идёт в перебор', acts: true });
      continue;
    }
    // travel, class flow by profile, agent numbers, speed in the pool — the tornado has no lever for them; the
    // range goes into the sweep and into the verdict flip (`withParam`). Agent call price is money: no effect on time
    const extra = extraParamOf(path);
    if (extra !== null) {
      if (paramValue(net, path) === undefined) continue;
      const money = (extra.kind === 'stAgent' || extra.kind === 'poolAgent') && extra.field === 'costPerCall';
      out.push({ path, paramId: null, why: money ? 'цена вызова агента: на время прохода не действует (деньги) — торнадо по времени её не считает' : 'рычага в торнадо нет — вилка идёт в перебор и в проверку «держится ли вывод»', acts: !money });
      continue;
    }
    if (path === 'costs.unitsPerWeek') {
      out.push({ path, paramId: null, why: 'единица времени: не число процесса — на время прохода не действует', acts: false });
      continue;
    }
    const lever = id === null ? undefined : levers.find((p) => p.id === id);
    // every network number has a lever; if not, the mark is dead (no such step) and says nothing about a network
    // number (pruneMarks removes it). A share without a lever (single exit) does not get here: its range cannot
    // be swept — refused above (`rangeProblem`)
    if (lever === undefined) continue;
    if (lever.blocked === undefined) continue;
    if (absoluteEligible(lever, ranged)) {
      if (useRanges) continue;
      out.push({ path, paramId: id, why: 'доля 0: относительный сдвиг от нуля не определён — абсолютно до края вилки её двигает только торнадо «по вилкам»', acts: true });
      continue;
    }
    out.push({ path, paramId: id, why: `рычаг заблокирован: ${lever.blocked}`, acts: false });
  }
  return out;
}

/** A line about ranges the tornado did not touch (empty — there are none). */
export function unusedRangeNote(u: { unusedRanges?: readonly UnusedRange[] }): string {
  const xs = u.unusedRanges ?? [];
  if (xs.length === 0) return '';
  const named = xs.slice(0, 3).map((x) => `${x.path} (${x.why})`).join('; ');
  const more = xs.length > 3 ? ` и ещё ${xs.length - 3}` : '';
  const acts = xs.some((x) => x.acts);
  return ` ⚠ Вилки без рычага в торнадо: ${named}${more}.${acts ? ' Их неточность в сумму не вошла — сумма неполная.' : ''}`;
}

export interface TornadoPlan {
  /** levers that actually go into the tornado */
  params: SensParam[];
  /** levers that cannot be moved — with reasons (reported, not silenced) */
  blocked: SensParam[];
  /** levers cut off by the `maxParams` limit */
  dropped: SensParam[];
  /** number of engine runs: R·(2P+1) */
  runs: number;
  /** estimate of the total number of events */
  events: number;
  /** non-empty string = the tornado is not started, and this is why (with numbers) */
  refusal?: string;
}

/**
 * Plan and gate. A separate function because a refusal must be VISIBLE BEFORE
 * the tab stalls: "⛔ too expensive" with a number beats 40 seconds of a blank
 * screen.
 */
export function planTornado(net: SandboxNet, cfg: SensRunCfg): TornadoPlan {
  // parameters with a range go first, otherwise the lever limit cuts off exactly them (order within groups is unchanged)
  const ranged = cfg.useRanges === true ? paramRanges(net) : new Map<string, ParamRange>();
  // a share of 0 with a range gets a lever with an absolute shift to the edge of the range (as in the sweep)
  const all = listSensitivityParams(net).map((p): SensParam => {
    if (!absoluteEligible(p, ranged)) return p;
    const { blocked: _b, ...rest } = p;
    return { ...rest, absolute: true };
  });
  const free = all.filter((p) => p.blocked === undefined);
  // within the group with a range — widest first (relative to the number), so the limit cuts the narrow ones
  /*
   * The queue under the lever limit:
   *   0) a range around the number (by relative spread, wider first);
   *   1) a range "at the edge": it does not count towards the uncertainty, but the tornado needs it (an arm to
   *      the edge — "what if the truth is there");
   *   2) levers without a range — in the original order;
   *   3) a range without arms (a point, no integer inside): the tornado gives nothing for it — at the very end.
   * A log measurement cut off by the limit is not lost: splitUncertainty names it and the total becomes "at least".
   */
  const rank = (p: SensParam): number => {
    const r = ranged.get(p.id);
    // presence without a range goes before other levers without a range: a model that sets it waits "at the
    // wrong hours" (most of the waiting in a large model), and the lever limit must not cut exactly that one
    if (r === undefined) return p.kind === 'presence' ? 1.5 : 2;
    // a share of 0 is a number at the edge of its range: treated as a range "at the edge"
    if (p.absolute === true) return 1;
    const g = rangeOf(net, p);
    if (g !== null && g.inside) return 0;
    // a range without arms (zero width, no integer inside) gives the tornado nothing — it takes no slot
    const arms = rangeArms(p.value, r, p.kind === 'servers');
    // an arm of −1.5e-16 (0.1+0.2 against a range 0.3…0.3) is not an arm
    return Math.abs(arms.down) > ARM_EPS || Math.abs(arms.up) > ARM_EPS ? 1 : 3;
  };
  const spread = (p: SensParam): number => {
    const g = rangeOf(net, p);
    return g !== null && g.inside ? g.sd / p.value : 0;
  };
    // weak mark (0) before strong (1) — only with `markPriority`
  const weak = (p: SensParam): number => (cfg.markPriority === true && !isWeakMark(net, p) ? 1 : 0);
  const movable = [...free].sort((a, b) => rank(a) - rank(b) || weak(a) - weak(b) || (rank(a) === 0 ? spread(b) - spread(a) : 0));
  const blocked = all.filter((p) => p.blocked !== undefined);
  const cap = cfg.maxParams ?? TORNADO_MAX_PARAMS;
  const params = movable.slice(0, cap);
  const dropped = movable.slice(cap);
  const runs = cfg.R * (2 * params.length + 1);
  const perRun = cfg.R > 0 ? estimateEventCount(net, cfg.horizon, cfg.R) / cfg.R : 0;
  const events = perRun * runs;

  let refusal: string | undefined;
  if (!(cfg.R >= 2)) {
    refusal = `репликаций ${cfg.R}: парные разности и SE эластичности требуют R ≥ 2`;
  } else if (params.length === 0) {
    refusal = `подвижных параметров нет (${blocked.length} заблокировано) — двигать нечего`;
  } else if (events > TORNADO_EVENT_BUDGET) {
    refusal =
      `торнадо на ${params.length} рычагах × R=${cfg.R} даёт ~${Math.round(events).toLocaleString('ru-RU')} событий ` +
      `(бюджет ${TORNADO_EVENT_BUDGET.toLocaleString('ru-RU')}); снизь R/horizon/λ или число рычагов`;
  }
  return { params, blocked, dropped, runs, events, ...(refusal !== undefined ? { refusal } : {}) };
}

/* ═══════════════════════ 4. tornado ═══════════════════════ */

export interface TornadoEntry {
  param: SensParam;
  /** actual relative shift down (< 0) and up (> 0); NaN — the arm failed */
  relDown: number;
  relUp: number;
  /** reason the arm failed (a NaN must name its reason) */
  downNote?: string;
  upNote?: string;
  /** mean metric values on the arms */
  yDown: number;
  yUp: number;
  /** DIMENSIONLESS elasticity (Δy/ȳ)/(Δθ/θ) — central, or one-sided */
  elasticity: number;
  /** SE of the elasticity from PAIRED (CRN) differences */
  elasticitySe: number;
  /** |E| > t₉₅·SE — the effect is distinguishable from run noise */
  significant: boolean;
  /** one-sided arm (the other one is blocked) */
  oneSided: boolean;
  /** the shift was rounded (integer lever) — the rank was obtained on a different arm */
  rounded: boolean;
  /**
   * MEASURED gain from common random numbers on this lever (`crnGainOf`).
   * It replaced the speculative `crnStrength` label, which a measurement refuted.
   * NaN — nothing to measure from; < 1 — pairing HURTS on this lever.
   */
  crnGain: number;
  /** absolute swing of the outcome between the arms, in metric units (the classic bar) */
  swing: number;
  /** the arms come from the mark's range, not from ±shift */
  range?: ParamRange;
  /** caveat about the range: the base is outside the range, or the range edge of an integer coincided with the base */
  rangeNote?: string;
}

/**
 * Arms from a range. The down arm goes only to an edge BELOW the base, the up arm only to an edge ABOVE; if both
 * edges are on one side (the base is outside the range, or min = max), there is a single arm — to the far edge,
 * with a caveat. For integers (people) the edge is rounded here so that the arm does not leave the range; if it
 * coincides with the base there is no arm (rel 0).
 */
export function rangeArms(base: number, range: { lo: number; hi: number }, integer: boolean): { down: number; up: number; note?: string } {
  // for integers — the nearest integers INSIDE the range (as in the calibration), not rounding outwards
  let lo = integer ? Math.max(1, Math.ceil(Math.min(range.lo, range.hi))) : Math.min(range.lo, range.hi);
  let hi = integer ? Math.floor(Math.max(range.lo, range.hi)) : Math.max(range.lo, range.hi);
  if (integer && lo > hi) return { down: 0, up: 0, note: 'в вилке нет ни одного целого числа — двигать некуда; поправь вилку' };
  const rel = (x: number): number => x / base - 1;
  // float tolerance applies here in the executor too, not only in the queue (0.1+0.2 against 0.3 gave an arm of
  // 2e-16 and an "elasticity" of noise/1e-16). An edge that coincides with the base is the base.
  if (near(lo, base)) lo = base;
  if (near(hi, base)) hi = base;
  if (lo < base && hi > base) return { down: rel(lo), up: rel(hi) };
  if (lo >= base && hi > base) {
    return { down: 0, up: rel(hi), ...(lo > base ? { note: `база ${numText(base, integer)} ниже вилки — плечо одно, до верхнего края; поправь вилку или число` } : {}) };
  }
  if (hi <= base && lo < base) {
    return { down: rel(lo), up: 0, ...(hi < base ? { note: `база ${numText(base, integer)} выше вилки — плечо одно, до нижнего края; поправь вилку или число` } : {}) };
  }
  return { down: 0, up: 0, note: integer ? 'вилка у целого числа после округления совпала с базой — двигать некуда' : 'вилка совпала с базой — двигать некуда' };
}

export interface TornadoReport {
  metric: SensMetricId;
  metricLabel: string;
  shift: number;
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  baseMean: number;
  baseSe: number;
  /** metric value of the base network PER REPLICATION (raw material for the other blocks) */
  basePerRep: number[];
  /** raw results of the base run — the variance decomposition is computed from them */
  baseReps: RunResult[];
  entries: TornadoEntry[];
  blocked: SensParam[];
  dropped: SensParam[];
  runs: number;
  events: number;
  refusal?: string;
  /** mark ranges the tornado did not touch — with the reason */
  unusedRanges?: UnusedRange[];
}

const meanOf = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

const sdOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return NaN;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

/**
 * Maximum by a NUMERIC key, robust to NaN.
 *
 * A naive `reduce` comparing `v > best` picks the FIRST element as the winner
 * if its key is NaN: any comparison with NaN is false, and no later candidate
 * can displace it. Measured before the fix: a node with a NaN share was declared
 * both the "source of spread" and the "bottleneck", although the only node with
 * real numbers stood right next to it. Non-numbers are SKIPPED here: "not
 * computed" cannot beat a computed value, and if nobody is computed the answer
 * is null, not garbage.
 */
function maxByFinite<T>(xs: readonly T[], key: (x: T) => number): T | null {
  let best: T | null = null;
  let bestV = -Infinity;
  for (const x of xs) {
    const v = key(x);
    if (!Number.isFinite(v)) continue;
    if (best === null || v > bestV) { best = x; bestV = v; }
  }
  return best;
}

export interface PairedElasticity {
  /** dimensionless elasticity (Δy/ȳ)/(Δθ/θ) */
  elasticity: number;
  /** SE from paired (CRN) differences */
  elasticitySe: number;
  /** |E| > t₉₅·SE — the effect is distinguishable from run noise */
  significant: boolean;
  /** number of pairs used */
  pairs: number;
  /**
   * MEASURED gain from common random numbers on THIS lever: how many times the
   * SE of the paired estimate is narrower than the one independent runs would
   * give. NaN — nothing to measure from (no differences at all). See `crnGainOf`.
   */
  crnGain: number;
}

/**
 * CRN GAIN, MEASURED WITHOUT A SINGLE EXTRA RUN.
 *
 * Identity: Var(hi − lo) = Var(hi) + Var(lo) − 2·Cov(hi, lo). If the arms were
 * taken on DIFFERENT seeds, the covariance would be zero and the difference
 * would have variance Var(hi) + Var(lo). So the ratio
 *     √(Var(hi) + Var(lo)) / SD(hi − lo)
 * is exactly how many times common seeds narrowed the estimate — from THE SAME
 * numbers that are already computed. There is no need to pay for a second set
 * of runs (another R·2P simulations and a blown event budget).
 *
 * THE ESTIMATE WAS CHECKED BY RE-RUNNING: for every lever of two scenes the gain
 * was computed both by this formula and by actually re-running the lower arm on
 * three independent seeds. Spearman rank correlation = **0.991** on both scenes
 * (n=11 each), the ratio of the estimates is 0.81–1.07 on nine levers out of
 * eleven. The estimate diverges only on share levers with a clipped arm
 * (A>B.route: ×2.04 versus ×4.17) — the differences are non-Gaussian there and
 * both estimates are noisy. The formula reproduces the order of the levers, and
 * the number to within ±20 %.
 *
 * < 1 means that pairing HURTS on THIS lever (the arms are anti-correlated).
 * This is not hypothetical: `FRAGILE>SINK.route` on `divergentScene` gives ×0.66.
 */
export function crnGainOf(hi: readonly number[], lo: readonly number[]): number {
  const n = Math.min(hi.length, lo.length);
  if (n < 2) return NaN;
  const d: number[] = [];
  for (let r = 0; r < n; r++) d.push(hi[r]! - lo[r]!);
  const sPaired = sdOf(d);
  const sIndep = Math.hypot(sdOf(hi.slice(0, n)), sdOf(lo.slice(0, n)));
  // no differences at all (a dead lever, bitwise identical runs): 0/0 is not "×∞"
  // but "nothing to compare", and that is NaN, not a made-up number
  if (!(sPaired > 0) || !Number.isFinite(sIndep)) return NaN;
  return sIndep / sPaired;
}

/**
 * Elasticity estimate from PAIRED differences — factored out because all the
 * protection against FALSE POSITIVES rests on it, and it must be testable
 * without running the engine.
 *
 * `hi`/`lo` — metric values PER REPLICATION on the two arms, taken on THE SAME
 * seeds; `span` — the difference of the actual relative shifts (for a one-sided
 * arm it is just the shift itself, and the second array is the base).
 *
 * Normalisation uses the COMMON `baseMean`, not the per-replication value:
 * dividing by a noisy denominator turns the estimate into a ratio of two random
 * variables and introduces a bias that a paired scheme must not have.
 *
 * The significance threshold is t₉₅·SE (the project rule, same as in scenario
 * comparison). SE = 0 with ZERO differences means "NO effect AT ALL" (bitwise
 * identical runs) — that is NOT significance but its absence, and the `se > 0`
 * branch is mandatory.
 */
export function pairedElasticity(
  hi: readonly number[],
  lo: readonly number[],
  baseMean: number,
  span: number,
): PairedElasticity {
  const n = Math.min(hi.length, lo.length);
  if (!(n >= 2) || !Number.isFinite(baseMean) || baseMean === 0 || !Number.isFinite(span) || span === 0) {
    return { elasticity: NaN, elasticitySe: NaN, significant: false, pairs: n, crnGain: NaN };
  }
  const per: number[] = [];
  for (let r = 0; r < n; r++) per.push((hi[r]! - lo[r]!) / baseMean / span);
  const elasticity = meanOf(per);
  const sd = sdOf(per);
  const se = Number.isFinite(sd) ? sd / Math.sqrt(per.length) : NaN;
  const tCrit = tCritical95(per.length - 1);
  const significant = Number.isFinite(elasticity) && Number.isFinite(se) && se > 0
    ? Math.abs(elasticity) > tCrit * se
    : false;
  return { elasticity, elasticitySe: se, significant, pairs: n, crnGain: crnGainOf(hi, lo) };
}

function runNet(net: SandboxNet, cfg: SensRunCfg): RunResult[] {
  return replicateReps(toNetworkCfg(net), {
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
  });
}

/**
 * Tornado. Runs the base once and two arms for every movable lever.
 *
 * `onProgress` is needed only by the UI tab: R·(2P+1) runs take seconds, and a
 * silent interface during that time is indistinguishable from a hung one.
 */
export function runTornado(
  net: SandboxNet,
  cfg: SensRunCfg,
  onProgress?: (done: number, total: number, label: string) => void,
): TornadoReport {
  const metric = sensMetric(cfg.metric);
  const shift = Math.abs(cfg.shift ?? TORNADO_DEFAULT_SHIFT);
  const plan = planTornado(net, cfg);
  const head = {
    metric: cfg.metric,
    metricLabel: metric.label,
    shift,
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    blocked: plan.blocked,
    dropped: plan.dropped,
    runs: plan.runs,
    events: plan.events,
    unusedRanges: unusedRanges(net, cfg.useRanges === true),
  };
  const errors = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R })
    .filter((i) => i.severity === 'error');
  const refusal = plan.refusal ?? (errors.length > 0
    ? `базовая сеть невалидна: ${errors.map((e) => (e.where ? `[${e.where}] ${e.text}` : e.text)).join('; ')}`
    : undefined);
  if (refusal !== undefined) {
    return {
      ...head, baseMean: NaN, baseSe: NaN, basePerRep: [], baseReps: [], entries: [], refusal,
    };
  }

  const ranges = cfg.useRanges === true ? paramRanges(net) : new Map<string, ParamRange>();
  const total = plan.params.length * 2 + 1;
  onProgress?.(0, total, 'база');
  const baseReps = runNet(net, cfg);
  const basePerRep = baseReps.map(metric.pick);
  const baseMean = meanOf(basePerRep);
  const baseSd = sdOf(basePerRep);
  const baseSe = Number.isFinite(baseSd) ? baseSd / Math.sqrt(basePerRep.length) : NaN;
  let done = 1;

  /*
   * A share of 0 with a range. There is no relative shift from zero — a single absolute arm to the upper edge of
   * the range, via the same `withParam` the sweep uses (other exits shrink proportionally). There is no elasticity
   * (NaN, the reason is in `rangeNote`) but there is a swing from the base; significance comes from paired
   * differences against the base on the same seeds.
   */
  const absoluteEntry = (param: SensParam, range: ParamRange): TornadoEntry => {
    const lo = Math.min(range.lo, range.hi);
    const hi = Math.max(range.lo, range.hi);
    onProgress?.(done, total, param.label);
    done++;
    const downNote = 'доля 0 — ниже некуда';
    onProgress?.(done, total, param.label);
    done++;
    let upNote: string | undefined;
    let per: number[] = [];
    try {
      const shifted = withParam(net, originPathOf(param)!, hi);
      const issues = validateSandbox(shifted, { horizon: cfg.horizon, replications: cfg.R }).filter((i) => i.severity === 'error');
      if (issues.length > 0) upNote = `сдвинутая сеть невалидна: ${issues[0]!.text}`;
      else per = runNet(shifted, cfg).map(metric.pick);
    } catch (x) {
      upNote = x instanceof Error ? x.message : String(x);
    }
    const est = per.length > 0 ? pairedElasticity(per, basePerRep, baseMean, 1) : null;
    const yUp = per.length > 0 ? meanOf(per) : NaN;
    const swing = Number.isFinite(yUp) ? Math.abs(yUp - baseMean) : NaN;
    return {
      param,
      relDown: NaN, relUp: NaN,
      downNote,
      ...(upNote !== undefined ? { upNote } : {}),
      yDown: NaN, yUp,
      elasticity: NaN, elasticitySe: NaN,
      significant: est?.significant ?? false,
      oneSided: true,
      rounded: false,
      crnGain: est?.crnGain ?? NaN,
      swing,
      range,
      rangeNote: `доля 0 на краю вилки ${lo}…${hi}: относительный сдвиг от нуля не определён — плечо одно, абсолютное, до ${hi}; ` +
        (Number.isFinite(swing) ? `эластичности нет, размах итога ${fmt(swing)}` : `плечо не удалось: ${upNote ?? '—'}`) +
        (lo > 0 ? '; база ниже вилки — поправь вилку или число' : ''),
    };
  };

  const entries: TornadoEntry[] = plan.params.map((param) => {
    /**
     * One arm: shift → run → per-replication values.
     *
     * ⚠ The `done` counter grows on EVERY arm, including failed ones. It used
     * to grow only on successful ones while the denominator was always 2P+1 —
     * on `divergentScene` the bar stopped at 23/27 and NEVER reached the end
     * (three arms out of twenty-six fail by construction of the scene: a share
     * that hit its bound and two single-server nodes). Progress that routinely
     * does not reach the end reads as "hung".
     */
    const arm = (rel: number): { rel: number; per: number[]; rounded: boolean; note?: string } => {
      onProgress?.(done, total, param.label);
      done++;
      if (Math.abs(rel) <= ARM_EPS) return { rel: NaN, per: [], rounded: false, note: 'вилка с этой стороны совпадает с базой — плеча нет' };
      const sh = shiftParam(net, param.id, rel);
      if (!sh.ok) return { rel: NaN, per: [], rounded: false, note: sh.reason };
      if (Math.abs(sh.actualRel) < MIN_ARM_FRACTION * Math.abs(rel)) {
        return {
          rel: NaN, per: [], rounded: sh.rounded,
          note: `плечо ${rel > 0 ? 'вверх' : 'вниз'} набрало лишь ${(sh.actualRel * 100).toFixed(1)} % вместо ${(rel * 100).toFixed(1)} % ` +
            '(параметр упёрся в границу) — плечо не засчитано, оценка односторонняя',
        };
      }
      const issues = validateSandbox(sh.net, { horizon: cfg.horizon, replications: cfg.R })
        .filter((i) => i.severity === 'error');
      if (issues.length > 0) {
        return {
          rel: NaN, per: [], rounded: sh.rounded,
          note: `сдвинутая сеть невалидна: ${issues[0]!.text}`,
        };
      }
      return { rel: sh.actualRel, per: runNet(sh.net, cfg).map(metric.pick), rounded: sh.rounded };
    };
    // a range from the mark: the arms go exactly to its edges (base > 0, otherwise the relative shift is undefined)
    const range = ranges.get(param.id);
    if (param.absolute === true && range !== undefined) return absoluteEntry(param, range);
    const useRange = range !== undefined && param.value > 0;
    const plan = useRange ? rangeArms(param.value, range, param.kind === 'servers') : null;
    const down = arm(plan !== null ? plan.down : -shift);
    const up = arm(plan !== null ? plan.up : +shift);

    /*
     * Paired differences ON COMMON SEEDS (CRN): for each replication r we take
     * (y⁺ᵣ − y⁻ᵣ) and only then average. Averaging first and subtracting
     * afterwards would throw away exactly the correlation CRN exists for.
     * If one arm failed, the second member of the pair is the BASE — it was
     * taken on the same seeds, so the pairing is preserved.
     */
    let relDown = down.rel;
    let relUp = up.rel;
    let oneSided = false;
    let est: PairedElasticity;
    if (down.per.length > 0 && up.per.length > 0) {
      est = pairedElasticity(up.per, down.per, baseMean, relUp - relDown);
    } else if (up.per.length > 0) {
      oneSided = true;
      relDown = NaN;
      est = pairedElasticity(up.per, basePerRep, baseMean, relUp);
    } else if (down.per.length > 0) {
      oneSided = true;
      relUp = NaN;
      est = pairedElasticity(down.per, basePerRep, baseMean, relDown);
    } else {
      est = { elasticity: NaN, elasticitySe: NaN, significant: false, pairs: 0, crnGain: NaN };
    }
    const { elasticity, elasticitySe: se, significant } = est;

    const yDown = down.per.length > 0 ? meanOf(down.per) : NaN;
    const yUp = up.per.length > 0 ? meanOf(up.per) : NaN;
    return {
      param,
      relDown, relUp,
      ...(down.note !== undefined ? { downNote: down.note } : {}),
      ...(up.note !== undefined ? { upNote: up.note } : {}),
      yDown, yUp,
      elasticity,
      elasticitySe: se,
      significant,
      oneSided,
      rounded: down.rounded || up.rounded,
      crnGain: est.crnGain,
      // a single arm: swing from the base (it used to be NaN, and such a lever sank in the by-range ranking)
      swing: Number.isFinite(yUp) && Number.isFinite(yDown) ? Math.abs(yUp - yDown)
        : Number.isFinite(yUp) ? Math.abs(yUp - baseMean)
          : Number.isFinite(yDown) ? Math.abs(yDown - baseMean) : NaN,
      ...(useRange ? { range } : {}),
      ...(plan?.note !== undefined ? { rangeNote: plan.note } : {}),
    };
  });

  /*
   * Ranking by |E| — i.e. by the DIMENSIONLESS elasticity, not by the swing in
   * metric units. With an equal relative shift the swing gives the same order
   * except for integer levers, whose actual shift differs; |E| is fairer there.
   * Insignificant entries go to the bottom: "an effect within the noise" must
   * not stand above a measured effect because of a random spike.
   */
  // by ranges — rank by the swing of the outcome (ranges of different width are the very question); otherwise by |E|
  const byRange = entries.some((e) => e.range !== undefined);
  entries.sort((a, b) => {
    if (a.significant !== b.significant) return a.significant ? -1 : 1;
    if (byRange) {
      const sa = Number.isFinite(a.swing) ? a.swing : -1;
      const sb = Number.isFinite(b.swing) ? b.swing : -1;
      return sb - sa;
    }
    const ea = Number.isFinite(a.elasticity) ? Math.abs(a.elasticity) : -1;
    const eb = Number.isFinite(b.elasticity) ? Math.abs(b.elasticity) : -1;
    return eb - ea;
  });

  // the bar must reach the end: unfinished progress is indistinguishable from a hang
  onProgress?.(total, total, 'готово');
  return { ...head, baseMean, baseSe, basePerRep, baseReps, entries };
}

/** Top tornado lever (a significant one); null — there are no significant ones. */
export function tornadoTop(rep: TornadoReport): TornadoEntry | null {
  const e = rep.entries.find((x) => x.significant);
  return e ?? null;
}

/* ═══════════════════════ 5. variance decomposition ═══════════════════════ */

export interface VarianceShare {
  nodeId: string;
  label: string;
  /** Cov(y, xₖ)/Var(y) — the share of the OUTCOME variance attributed to the node */
  share: number;
  covariance: number;
  /** mean LEVEL of the node's contribution to the outcome (for contrast with the variance share) */
  meanLevel: number;
  /** total waiting at the node (`delayContribution`), averaged over replications */
  delayContribution: number;
}

export interface VarianceDecomposition {
  /** the decomposition is defined ONLY for an additive metric — the mean lead time */
  metric: 'leadMean';
  varTotal: number;
  R: number;
  shares: VarianceShare[];
  /** node with the largest VARIANCE SHARE — the source of the spread */
  topVarianceNodeId: string | null;
  /** node with the largest `delayContribution` — the bottleneck (WHERE IT IS SLOW) */
  bottleneckNodeId: string | null;
  /** reason there is no decomposition */
  note?: string;
}

/** Label of the identity's residual: service and window edge effects end up here. */
export const VARIANCE_RESIDUAL_ID = '(остаток)';

/**
 * Decomposition of the OUTCOME variance by node — EXACT, without a single extra run.
 *
 * Idea. For each replication r define the contribution of node k to the mean time:
 *   xₖ(r) = delayContributionₖ(r) / departures(r)   — "how much waiting at node k
 *   falls on one departed job",
 * and the residual is exactly what the waits do not explain:
 *   res(r) = leadMean(r) − Σₖ xₖ(r)   (service + jobs that did not manage to leave).
 * Then y(r) = Σₖ xₖ(r) + res(r) holds IDENTICALLY, and by bilinearity of covariance
 *   Var(y) = Σₖ Cov(y, xₖ) + Cov(y, res).
 * The shares sum to 1 EXACTLY — this is neither an approximation nor a heuristic.
 *
 * ⚠ A share can be NEGATIVE: if the waiting at node k grows where the outcome
 * falls (load flowing between nodes), the covariance is negative. That is not
 * an error — it is a node that STABILISES the outcome. Negative shares are not
 * clipped: clipping would break the sum, and the sum is the only guarantee that
 * the decomposition is sound.
 *
 * ⚠ The decomposition answers "who is the source of the OUTCOME spread", NOT
 * "where the waiting is large". The second question is `delayContribution`, kept
 * right here (`bottleneckNodeId`) so that the divergence is seen, not imagined.
 */
export function decomposeVariance(reps: readonly RunResult[]): VarianceDecomposition {
  const R = reps.length;
  const empty: VarianceDecomposition = {
    metric: 'leadMean', varTotal: NaN, R, shares: [],
    topVarianceNodeId: null, bottleneckNodeId: null,
  };
  if (R < 2) return { ...empty, note: `репликаций ${R}: дисперсию итога считать не из чего (нужно ≥ 2)` };
  if (reps.some((r) => !(r.departures > 0))) {
    return { ...empty, note: 'в окне есть репликации без уходов: вклад «на одну заявку» не определён' };
  }

  const y = reps.map((r) => r.leadMean);
  if (y.some((v) => !Number.isFinite(v))) {
    return { ...empty, note: 'среднее время в системе не определено хотя бы в одной репликации' };
  }
  const ids: string[] = [];
  for (const r of reps) for (const s of r.stations) if (!ids.includes(s.id)) ids.push(s.id);

  const my = meanOf(y);
  const cov = (x: readonly number[]): number => {
    let c = 0;
    for (let i = 0; i < R; i++) c += (x[i]! - meanOf(x)) * (y[i]! - my);
    return c / (R - 1);
  };
  const varTotal = cov(y);

  const perNode = new Map<string, number[]>();
  for (const id of ids) {
    perNode.set(id, reps.map((r) => (r.stations.find((s) => s.id === id)?.delayContribution ?? 0) / r.departures));
  }
  const residual = reps.map((r, i) => {
    let s = 0;
    for (const id of ids) s += perNode.get(id)![i]!;
    return y[i]! - s;
  });

  const shares: VarianceShare[] = ids.map((id) => {
    const x = perNode.get(id)!;
    const c = cov(x);
    return {
      nodeId: id,
      label: id,
      share: varTotal > 0 ? c / varTotal : NaN,
      covariance: c,
      meanLevel: meanOf(x),
      delayContribution: meanOf(reps.map((r) => r.stations.find((s) => s.id === id)?.delayContribution ?? 0)),
    };
  });
  const cRes = cov(residual);
  shares.push({
    nodeId: VARIANCE_RESIDUAL_ID,
    label: 'обслуживание + незавершённые (остаток тождества)',
    share: varTotal > 0 ? cRes / varTotal : NaN,
    covariance: cRes,
    meanLevel: meanOf(residual),
    delayContribution: NaN,
  });

  const stationShares = shares.filter((s) => s.nodeId !== VARIANCE_RESIDUAL_ID);
  const topVar = maxByFinite(stationShares, (s) => s.share);
  const bottleneck = maxByFinite(stationShares, (s) => s.delayContribution);

  const note = varTotal > 0
    ? undefined
    : 'дисперсия итога равна нулю: разброса нет, делить нечего (доли — NaN, а не нули)';
  return {
    metric: 'leadMean',
    varTotal,
    R,
    shares: shares.sort((a, b) => (Number.isFinite(b.share) ? b.share : -Infinity) - (Number.isFinite(a.share) ? a.share : -Infinity)),
    topVarianceNodeId: topVar?.nodeId ?? null,
    bottleneckNodeId: bottleneck?.nodeId ?? null,
    ...(note !== undefined ? { note } : {}),
  };
}

/* ═══════════════════════ 6. two sources of uncertainty ═══════════════════════ */

/**
 * ── HOW THE SPLIT IS DEFINED ─────────────────────────────────────────────────
 *
 * TWO sources of spread in the answer are separated, and they have DIFFERENT
 * REMEDIES:
 *
 *  1. RUN NOISE (Monte-Carlo error). The parameters are treated as known
 *     EXACTLY; the spread comes from the randomness of the simulation itself.
 *     The estimate is the SE of the mean over replications: s/√R. It decreases
 *     as 1/√R ⇒ it is CURED BY REPLICATIONS, and we can even say how many are
 *     needed.
 *
 *  2. PARAMETER UNCERTAINTY (input uncertainty). τ, cv, λ themselves are not
 *     numbers but ESTIMATES from a finite sample (`SandboxNet.provenance`),
 *     each with its own interval. It is propagated to the output through the
 *     elasticities already computed:
 *         SD_param = ȳ · √Σ_θ ( E_θ · SE(θ)/θ )²
 *     (delta method: relative error of the parameter × elasticity = relative
 *     error of the output; the terms are added in quadrature, assuming the
 *     parameter estimates are independent — they were taken from different
 *     nodes of the log).
 *     This part does NOT decrease with R AT ALL ⇒ REPLICATIONS WILL NOT HELP,
 *     one has to go and MEASURE.
 *
 * These are two fundamentally different answers for the user. They cannot be
 * told apart "by eye": both look like "the number jumps".
 *
 * ⚠ KNOWN LIMITATIONS:
 *  • The split is computed for ONE network. To compare two network topologies
 *    it has to be called twice and compared by hand.
 *  • It is computed for the metric chosen in the tornado (`SensRunCfg.metric`),
 *    one at a time. A simultaneous multi-metric variant is NOT implemented.
 *  • Correlation between parameter estimates is ignored (quadrature). If τ and
 *    cv of one node were estimated from the same sample, they are correlated
 *    and the quadrature sum is biased. Provenance does not store correlations,
 *    so there is nothing to compute it from.
 */

/**
 * Threshold for "this part of the spread can be ignored". A 0.2 share of the
 * VARIANCE means that eliminating it completely shrinks the total SD by only
 * 1 − √0.8 = 10.6 %. Less than a tenth is no reason to change the action, which
 * is why the boundary is here and not set "by eye". The symmetric boundary 0.8
 * is the same thing from the other side.
 */
export const UNCERTAINTY_DOMINANCE = 0.8;
export const UNCERTAINTY_NEGLIGIBLE = 0.2;

/** Default target half-width of the answer: ±2 % of the metric value. */
export const UNCERTAINTY_TARGET_REL = 0.02;

export interface ParamUncertaintyTerm {
  paramId: string;
  label: string;
  /** elasticity from the tornado */
  elasticity: number;
  /** relative SE of the parameter measurement: SE(θ)/θ */
  relSe: number;
  /** where the inaccuracy comes from: a log measurement or a "min–max" range from the mark (assumed / interview) */
  basis?: RelSeBasis;
  /** contribution to the relative uncertainty of the output: |E·relSe| */
  contribution: number;
  /** reason the contribution is NaN */
  note?: string;
}

/**
 * A MEASURED lever whose contribution to `paramSd` is NOT counted (see `OmittedLever` below).
 *
 * Such a lever is a hole in the answer: the log knows its accuracy, but it has
 * no elasticity, so there is nothing to propagate the inaccuracy to the output
 * with. This must not be silenced: without the list, "±X" reads as the FULL
 * parametric uncertainty although it is only PART of it. Project rule: whatever
 * is dropped must be NAMED.
 */
/** A lever whose range is not around the number: the number is at its edge or outside it. */
export interface ShiftedLever {
  paramId: string; label: string; lo: number; hi: number; value: number;
  /** the tornado has a COMPUTED bar for it (a lever without arms is present in the tornado but has no swing) */
  inTornado: boolean;
  /** not in the tornado because of the lever limit (otherwise — in the tornado, but without an arm) */
  cut?: boolean;
  integer?: boolean;
}

export interface OmittedLever {
  paramId: string;
  label: string;
  /** relative SE of the measurement — what is known and NOT used */
  relSe: number;
  /** where the inaccuracy comes from: the log or a range */
  basis?: RelSeBasis;
  /** why there is no elasticity */
  reason: string;
}

export interface UncertaintySplit {
  metric: SensMetricId;
  metricLabel: string;
  mean: number;
  R: number;
  /** RUN NOISE: SE of the mean over replications */
  runSe: number;
  /** PARAMETER UNCERTAINTY: SD of the output due to measurement inaccuracy; NaN = not computed */
  paramSd: number;
  terms: ParamUncertaintyTerm[];
  /** measured levers NOT included in `paramSd` — each with a reason */
  omitted: OmittedLever[];
  /** mark ranges without a lever in the tornado (from `rep.unusedRanges`) — with the reason */
  unusedRanges?: UnusedRange[];
  /** how many measured levers were actually summed into `paramSd` */
  counted: number;
  /** levers "on a measurement" whose accuracy is unknown — not included in the sum */
  unsized: Array<{ paramId: string; label: string }>;
  /** levers whose range is not around the number (edge / outside) — a shift, not a spread; not included in the sum */
  shifted: ShiftedLever[];
  /** true = NOT all measured levers are counted, `paramSd` is a LOWER BOUND */
  paramSdIsLowerBound: boolean;
  /** √(runSe² + paramSd²); NaN if the parametric part is not computed */
  totalSd: number;
  /** share of the VARIANCE attributed to parameter uncertainty */
  paramShare: number;
  /** target half-width for which "how many replications are needed" is computed */
  target: number;
  /** how many replications the target needs; null = replications cannot reach the target */
  repsForTarget: number | null;
  /** why the parametric part is NaN */
  paramNote?: string;
}

/**
 * How the inaccuracy of a number is known: `journal` — SE of the measurement from the log (provenance),
 * `range` — a "min–max" range from the mark (`net.params`): assumed / interview / manual measurement.
 */
export type RelSeBasis = { kind: 'journal' } | { kind: 'range'; tag: ParamMark['tag']; lo: number; hi: number };

/**
 * "Go and MEASURE" sees not only the log but also the ranges entered in the UI.
 * The log measurement comes first (it is statistical); without it — the mark's range. A "min–max" range is read
 * as uniform: SD = (max − min)/√12 — a crude and explicitly labelled assumption, not a measurement.
 * A zero-width range says nothing about the spread and is not used.
 */
export function paramRelSe(net: SandboxNet, param: SensParam): { relSe: number; note?: string; basis?: RelSeBasis } {
  const j = journalRelSe(net, param);
  if (Number.isFinite(j.relSe)) return { ...j, basis: { kind: 'journal' } };
  const g = rangeOf(net, param);
  if (g !== null && g.inside) return { relSe: g.sd / param.value, basis: { kind: 'range', tag: g.tag, lo: g.lo, hi: g.hi } };
  const shown = g !== null ? distinct(param.value, [g.lo, g.hi], param.kind === 'servers') : [];
  if (g !== null) return { relSe: NaN, note: `число ${shown[0]} на краю или вне вилки ${shown[1]}…${shown[2]}: вилка задаёт сдвиг, а не разброс вокруг числа — в неточность не идёт` };
  return j;
}

/**
 * Range of a lever from its mark: the edges, whether the number is STRICTLY inside, and the SD of a uniform
 * distribution on it.
 * A number at the edge or outside the range: the range speaks of a SHIFT ("at least s", "not there"), not of a
 * spread around the number (the scheme built from a log gives people a range s…s+2 = "estimate from below").
 * People are integers; discrete uniform on k values: SD = √((k²−1)/12), not (max−min)/√12.
 * null — there is no range, it has zero width, or the number is ≤ 0.
 */
export function rangeOf(net: SandboxNet, param: SensParam): { lo: number; hi: number; tag: ParamMark['tag']; inside: boolean; sd: number } | null {
  const r = paramRanges(net).get(param.id);
  if (r === undefined || !(param.value > 0)) return null;
  const rawLo = Math.min(r.lo, r.hi);
  const rawHi = Math.max(r.lo, r.hi);
  // for people the edges are integers, as in the tornado arms (`rangeArms`): 1.5…3.2 = {2, 3}, at least 1 person
  const integer = param.kind === 'servers';
  const lo = integer ? Math.max(1, Math.ceil(rawLo)) : rawLo;
  const hi = integer ? Math.floor(rawHi) : rawHi;
  /*
   * For people, rounding may leave no width (4 with 1.5…2.5 = {2}; 2.2…2.8 = no integer at all). That is not
   * "no range" but a SHIFT: the number is not where the range is — the lever must get into the list
   * (inside=false). Returning null silently would lose it and drop the "at least".
   */
  if (!(hi > lo)) {
    // a point range (or a single integer) equal to the number itself says nothing about the spread; "equal" is with a float tolerance
    if (hi === lo && near(param.value, lo)) return null;
    return hi >= lo ? { lo, hi, tag: r.tag, inside: false, sd: 0 } : { lo: rawLo, hi: rawHi, tag: r.tag, inside: false, sd: 0 };
  }
  const inside = param.value > lo && param.value < hi;
  const k = hi - lo + 1;
  const sd = integer ? Math.sqrt((k * k - 1) / 12) : (hi - lo) / Math.sqrt(12);
  return { lo, hi, tag: r.tag, inside, sd };
}

/** Relative tolerance for "the same number" (float: 0.1 + 0.2 versus 0.3). */
const ARM_EPS = 1e-9;
function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= ARM_EPS * Math.max(1, Math.abs(a), Math.abs(b));
}

/** relSe(θ) for a lever — only where the parameter is ACTUALLY measured (provenance). */
function journalRelSe(net: SandboxNet, param: SensParam): { relSe: number; note?: string } {
  /*
   * The log estimate comes from the shared "where the number comes from" (`originOf`), not from reading
   * `net.provenance` directly. This also closes two old holes: the input cv was taken from the FIRST step with an
   * estimate (someone else's node), and a number edited by hand after import kept the log's interval (scenarios in
   * `uncertainty.ts` already checked for that, this code did not).
   */
  const path = originPathOf(param);
  // a share has a mark path, but the log does not estimate it with an interval — the note stays the structural one
  if (path === null || param.kind === 'route') return { relSe: NaN, note: 'структурный параметр (буфер/доля) не измеряется журналом, а назначается' };
  if (!net.provenance) return { relSe: NaN, note: 'у сети нет происхождения параметров: SE замера неизвестна' };
  const o = originOf(net, path);
  if (o.journal === undefined) return { relSe: NaN, note: o.journalNote ?? 'журнал это число не оценил' };
  if (!Number.isFinite(o.journal.se) || !(param.value > 0)) return { relSe: NaN, note: 'интервал журнала вырожден — SE неизвестна' };
  return { relSe: o.journal.se / param.value };
}

/**
 * Split of the uncertainty sources for ONE chosen metric.
 * Requires a finished tornado: the elasticities are the bridge from input
 * inaccuracy to output inaccuracy.
 */
export function splitUncertainty(
  net: SandboxNet,
  rep: TornadoReport,
  targetRel: number = UNCERTAINTY_TARGET_REL,
): UncertaintySplit {
  const metric = sensMetric(rep.metric);
  const mean = rep.baseMean;
  const runSe = rep.baseSe;
  const terms: ParamUncertaintyTerm[] = rep.entries.map((e) => {
    const { relSe, note, basis } = paramRelSe(net, e.param);
    const contribution = Number.isFinite(relSe) && Number.isFinite(e.elasticity)
      ? Math.abs(e.elasticity * relSe)
      : NaN;
    /*
     * The lever is MEASURED but its elasticity was not computed (both arms
     * failed) — a separate reason for skipping, and the note must name exactly
     * that instead of staying silent: `paramRelSe` returns note=undefined here
     * because from its point of view everything is fine.
     */
    const why = note ?? (Number.isFinite(relSe) && !Number.isFinite(e.elasticity)
      ? 'замер есть, но эластичность НЕ ПОСЧИТАНА (плечи торнадо не удались) — перенести неточность на выход нечем'
      : undefined);
    return {
      paramId: e.param.id,
      label: e.param.label,
      elasticity: e.elasticity,
      relSe,
      ...(basis !== undefined ? { basis } : {}),
      contribution,
      ...(why !== undefined ? { note: why } : {}),
    };
  });
  const measured = terms.filter((t) => Number.isFinite(t.contribution));

  /*
   * ⚠ `paramSd` is summed ONLY over the tornado levers. Three categories stay
   * outside it, and some of them may be MEASURED by the log:
   *   • cut off by the `maxParams` limit (`plan.dropped`),
   *   • blocked (`plan.blocked`) — e.g. λ under a λ(t) profile,
   *   • included but without an elasticity (the arms failed).
   * The first two categories used to be absent from the report ALTOGETHER, and
   * `paramNote` was set only when there were zero measured levers. Measured
   * before the fix: a network of 6 stations, all with provenance; the limit of
   * 16 cut off 4 levers, among them the MEASURED S6.tau (relSe = 0.20), and the
   * verdict printed "replications will not help: ±3.59 remains, go and MEASURE
   * τ S5" — a number from a truncated set presented as the full parametric
   * uncertainty, without a word about the cut.
   */
  const omitted: OmittedLever[] = [];
  const collect = (params: readonly SensParam[], reason: string, blockedList = false): void => {
    for (const p of params) {
      const { relSe, basis } = paramRelSe(net, p);
      // a blocked lever with only a range (people from the pool, cv under a λ(t) profile): the number has no
      // effect or must not be moved; we do not declare the total a lower bound because of it
      if (blockedList && basis?.kind === 'range') continue;
      if (Number.isFinite(relSe)) omitted.push({ paramId: p.id, label: p.label, relSe, ...(basis !== undefined ? { basis } : {}), reason });
    }
  };
  collect(rep.dropped, `отрезан лимитом рычагов (${rep.entries.length + rep.dropped.length} подвижных, в торнадо вошло ${rep.entries.length})`);
  collect(rep.blocked, 'рычаг заблокирован — двигать его нечестно, а значит и эластичности у него нет', true);
  for (const t of terms) {
    if (Number.isFinite(t.relSe) && !Number.isFinite(t.contribution)) {
      omitted.push({ paramId: t.paramId, label: t.label, relSe: t.relSe, ...(t.basis !== undefined ? { basis: t.basis } : {}), reason: 'эластичность не посчитана (плечи торнадо не удались)' });
    }
  }
  /*
   * ⚠ "No data" is NaN AND A NOTE, not zero. A network without provenance is
   * not "perfectly accurate" — nothing is known about its parameters, and
   * putting 0 here would declare a hand-built network more accurate than a
   * measured one.
   */
  const paramSd = measured.length > 0
    ? Math.abs(mean) * Math.sqrt(measured.reduce((a, t) => a + t.contribution * t.contribution, 0))
    : NaN;
  /*
   * What else is not in the sum — over ALL movable levers (those in the tornado and those cut off by the limit;
   * blocked ones have no effect or must not be moved):
   *   • shifted — there is a range, but the number is at its edge or outside: a shift ("at least s"), not a spread;
   *   • unsized — "on a measurement", but the measurement accuracy is unknown (a scheme built from a log: τ is
   *     measured, SE is not recorded).
   * Both make the sum incomplete: "at least".
   */
  const pool = [...rep.entries.map((e) => e.param), ...rep.dropped];
  // a share of 0 (absolute arm) has no elasticity by construction — the bar counts as computed if there is a swing
  const inTornado = new Set(rep.entries.filter((e) => Number.isFinite(e.elasticity) || (e.param.absolute === true && Number.isFinite(e.swing))).map((e) => e.param.id));
  const ranges = paramRanges(net);
  const unused = rep.unusedRanges ?? unusedRanges(net, false);
  const cutIds = new Set(rep.dropped.map((p) => p.id));
  const shifted: ShiftedLever[] = [];
  const unsized: Array<{ paramId: string; label: string }> = [];
  for (const p of pool) {
    if (Number.isFinite(paramRelSe(net, p).relSe)) continue;
    const g = rangeOf(net, p);
    if (g !== null) shifted.push({ paramId: p.id, label: p.label, lo: g.lo, hi: g.hi, value: p.value, inTornado: inTornado.has(p.id), ...(cutIds.has(p.id) ? { cut: true } : {}), ...(p.kind === 'servers' ? { integer: true } : {}) });
    // a share of 0 with a range (rangeOf is silent for a number of 0): the number is at the edge of the range — a shift, not a spread
    else if (p.absolute === true && ranges.has(p.id)) {
      const r = ranges.get(p.id)!;
      shifted.push({ paramId: p.id, label: p.label, lo: Math.min(r.lo, r.hi), hi: Math.max(r.lo, r.hi), value: p.value, inTornado: inTornado.has(p.id), ...(cutIds.has(p.id) ? { cut: true } : {}) });
    }
    else if (markTagOf(net, p) === 'measured') unsized.push({ paramId: p.id, label: p.label });
  }
  const paramNote = measured.length > 0
    ? undefined
    : (omitted.length + shifted.length + unsized.length + unused.length > 0
      ? 'в сумму не вошёл ни один рычаг (почему — ниже): параметрическая неопределённость НЕ ПОСЧИТАНА (это не ноль)'
      : 'ни у одного рычага неточность не известна (нет SE замера из журнала и нет вилки «мин–макс» вокруг числа): ' +
        'параметрическая неопределённость НЕ ПОСЧИТАНА (это не ноль)');

  const totalSd = Number.isFinite(paramSd) ? Math.sqrt(runSe * runSe + paramSd * paramSd) : NaN;
  const paramShare = Number.isFinite(paramSd) && totalSd > 0 ? (paramSd * paramSd) / (totalSd * totalSd) : NaN;
  const target = Math.abs(mean) * targetRel;

  /*
   * How many replications are needed: SE ∝ 1/√R ⇒ R' = R·(SE/target)². But if
   * the target is already exceeded by the PARAMETRIC part, "add more runs" is a
   * lie: no amount of runs gets below SD_param. Then the answer is null.
   */
  let repsForTarget: number | null = null;
  if (Number.isFinite(runSe) && target > 0) {
    if (Number.isFinite(paramSd) && paramSd >= target) repsForTarget = null;
    else if (runSe <= target) repsForTarget = rep.R;
    else repsForTarget = Math.ceil(rep.R * (runSe / target) ** 2);
  }

  return {
    metric: rep.metric,
    metricLabel: metric.label,
    mean,
    R: rep.R,
    runSe,
    paramSd,
    terms: terms.sort((a, b) => (Number.isFinite(b.contribution) ? b.contribution : -1) - (Number.isFinite(a.contribution) ? a.contribution : -1)),
    omitted: omitted.sort((a, b) => b.relSe - a.relSe),
    counted: measured.length,
    paramSdIsLowerBound: omitted.length > 0 || unsized.length > 0 || shifted.length > 0 || unused.some((x) => x.acts),
    unusedRanges: unused,
    unsized,
    shifted,
    totalSd,
    paramShare,
    target,
    repsForTarget,
    ...(paramNote !== undefined ? { paramNote } : {}),
  };
}

/* ═══════════════════════ 7. text — PURE functions ═══════════════════════ */

/*
 * The project has no component tests, so all the text a person reads and ACTS
 * on lives here as pure functions — and the regression tests are on them, not
 * on the markup. A test on a visible string via a regex over JSX would be
 * decoration.
 */

const fmt = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pct = (x: number, d = 0): string => (Number.isFinite(x) ? `${(x * 100).toFixed(d)} %` : '—');

/**
 * Note about levers that were LEFT OUT — an empty string if nothing was left out.
 *
 * It is a separate function because ALL branches of the verdict must print it:
 * a note visible in only one outcome out of four is the same silent omission,
 * just disguised.
 */
export function omissionNote(u: UncertaintySplit): string {
  if (u.omitted.length === 0) return '';
  const named = u.omitted.slice(0, 3).map((o) => `${o.label} (${o.basis?.kind === 'range' ? 'по вилке' : 'SE'} ${pct(o.relSe, 1)})`).join(', ');
  const more = u.omitted.length > 3 ? ` и ещё ${u.omitted.length - 3}` : '';
  /*
   * The tail depends on whether there is anything to call a lower bound at all:
   * with paramSd = NaN the phrase "±— is a LOWER BOUND" would be nonsense, and
   * the meaning there is different and harsher — NOTHING was computed although
   * the measurements are at hand.
   */
  const tail = Number.isFinite(u.paramSd)
    ? `Значит ±${fmt(u.paramSd)} — это НИЖНЯЯ ГРАНИЦА, а не полная неопределённость параметров.`
    : 'Параметрическая часть при этом НЕ ПОСЧИТАНА ВООБЩЕ — хотя неточность этих рычагов известна.';
  return ` ⚠ УЧТЕНО НЕ ВСЁ: сложено ${u.counted} рычагов с известной неточностью, а ещё ${u.omitted.length} с замером или вилкой в сумму НЕ вошли — ${named}${more}. ` +
    `Причина первого: ${u.omitted[0]!.reason}. ${tail}`;
}

/** Caveat: numbers "on a measurement" without a known accuracy are not in the sum. */
export function unsizedNote(u: UncertaintySplit): string {
  if (u.unsized.length === 0) return '';
  const named = u.unsized.slice(0, 3).map((x) => x.label).join(', ');
  const more = u.unsized.length > 3 ? ` и ещё ${u.unsized.length - 3}` : '';
  return ` ⚠ На замере, но точность замера неизвестна — в сумму не вошли: ${named}${more}. Задай им вилку «мин–макс» вокруг числа.`;
}

/** Caveat: a range that is not around the number is a shift and does not go into the spread sum. */
export function shiftedNote(u: UncertaintySplit): string {
  if (u.shifted.length === 0) return '';
  const named = u.shifted.slice(0, 3).map((x) => `${x.label} (${shiftedText(x)})`).join(', ');
  const more = u.shifted.length > 3 ? ` и ещё ${u.shifted.length - 3}` : '';
  const outs = u.shifted.filter((x) => !x.inTornado);
  const out = outs.length;
  const cut = outs.filter((x) => x.cut === true).length;
  const why = cut === out ? 'лимит рычагов' : cut === 0 ? 'полоса не посчитана — причина в строке торнадо' : 'лимит рычагов или полоса не посчитана';
  return ` ⚠ Вилка не вокруг числа — это сдвиг, а не разброс; в сумму не вошли: ${named}${more}. Настоящее значение может лежать в стороне` +
    (out === 0 ? ' — насколько это двигает итог, видно в торнадо.' : ` — в торнадо их ${out === u.shifted.length ? 'нет' : `нет у ${out}`} (${why}).`);
}

/** "number 1, range 1…3" (+ "not in the tornado") — shared text for the verdict and the list. */
export function shiftedText(x: ShiftedLever): string {
  const [v, lo, hi] = distinct(x.value, [x.lo, x.hi], x.integer === true);
  return `число ${v}, вилка ${lo}…${hi}${x.inTornado ? '' : ', не в торнадо'}`;
}

/** People are integers and are printed without a fractional part ("2", not "2.00"). */
function numText(v: number, integer: boolean, d = 2): string {
  return integer && Number.isInteger(v) ? String(v) : fmt(v, d);
}

/**
 * The number and the range edges get as many digits as needed for different numbers to print differently
 * (0.6123 versus 0.61 at 2 digits would read "0.61 outside the range 0.61…0.61"). [number, edge, edge].
 */
function distinct(v: number, edges: readonly number[], integer: boolean): string[] {
  for (let d = 2; d <= 8; d++) {
    const t = numText(v, integer, d);
    // the edges must be distinguishable from each other too (0.6101…0.6102 is not "0.61…0.61", i.e. not a point range)
    const all = [v, ...edges];
    const ok = all.every((a, i) => all.every((b, j) => j <= i || near(a, b) || numText(a, integer, d) !== numText(b, integer, d)));
    if (ok) return [t, ...edges.map((e) => numText(e, integer, d))];
  }
  return [String(v), ...edges.map(String)];
}

/** Remark next to "go and MEASURE": the number is known only by a range — that is not a measurement. */
function basisNote(b: RelSeBasis | undefined): string {
  if (b === undefined || b.kind !== 'range') return '';
  return ` (сейчас только вилка ${fmt(b.lo)}…${fmt(b.hi)}, ${TAG_LABEL[b.tag]})`;
}

/** Caveat: part of the inaccuracy comes from ranges, not from the log. */
export function rangeNote(u: UncertaintySplit): string {
  const n = u.terms.filter((t) => Number.isFinite(t.contribution) && t.basis?.kind === 'range').length;
  if (n === 0) return '';
  return ` ⚠ ${n} из ${u.counted} — по вилкам «мин–макс», не по журналу: вилка считается равномерной, это грубая оценка.`;
}

/** Verdict line for the split of uncertainty sources. */
export function uncertaintyVerdict(u: UncertaintySplit): string {
  if (!(u.R >= 2)) return `Репликаций ${u.R}: шум прогона не оценён — сравнивать нечего.`;
  if (!Number.isFinite(u.runSe)) return 'Шум прогона не оценён (метрика не определена на репликациях).';
  const head = `${u.metricLabel} = ${fmt(u.mean)}; шум прогона ±${fmt(u.runSe)} (R=${u.R}).`;
  const cut = omissionNote(u) + shiftedNote(u) + unsizedNote(u) + unusedRangeNote(u);
  if (!Number.isFinite(u.paramSd)) {
    return `${head} ⚠ ${u.paramNote ?? 'параметрическая часть не посчитана'} — доля неизвестна, ` +
      'и «добавь прогонов» тут отвечает только за ПОЛОВИНУ картины.' + cut;
  }
  const bound = u.paramSdIsLowerBound ? 'не менее ' : '';
  const tail = `Параметры ${bound}±${fmt(u.paramSd)}, вместе ${bound}±${fmt(u.totalSd)}; на параметры приходится ${u.paramSdIsLowerBound ? 'не менее ' : ''}${pct(u.paramShare)} дисперсии${u.paramSdIsLowerBound ? ' (по неполной сумме)' : ''}.${rangeNote(u)}`;
  if (u.paramShare >= UNCERTAINTY_DOMINANCE) {
    const worst = u.terms.find((t) => Number.isFinite(t.contribution));
    return `${head} ${tail} ⛔ РЕПЛИКАЦИИ НЕ ПОМОГУТ: даже при R=∞ останется ${bound}±${fmt(u.paramSd)}. ` +
      `Идти МЕРЯТЬ: ${worst?.label ?? 'параметры сети'}${worst !== undefined ? basisNote(worst.basis) : ''}.` + cut;
  }
  /*
   * The sum is incomplete (shifts, unmeasured, cut off) — a small share proves nothing: an unaccounted lever may
   * move the outcome more than the noise. "Cured by replications" and "R=N" would be a false promise here.
   */
  if (u.paramShare <= UNCERTAINTY_NEGLIGIBLE && u.paramSdIsLowerBound) {
    return `${head} ${tail} ⚠ В ПОСЧИТАННОЙ части почти всё — шум прогона, но сумма НЕПОЛНАЯ: рычаги ниже в неё не вошли ` +
      'и могут двигать итог сильнее шума — что с каждым делать, сказано ниже. «Добавь прогонов» пока не вывод.' + cut;
  }
  if (u.paramShare <= UNCERTAINTY_NEGLIGIBLE) {
    const need = u.repsForTarget;
    return `${head} ${tail} ✔ Это почти целиком ШУМ ПРОГОНА — лечится репликациями: ` +
      (need === null
        ? `цель ±${fmt(u.target)} репликациями не достижима.`
        : `до ±${fmt(u.target)} нужно R=${need}.`) + cut;
  }
  return `${head} ${tail} ⚖ Источники сопоставимы: репликации ужмут только ${pct(1 - u.paramShare)} дисперсии, ` +
    `ниже ${bound}±${fmt(u.paramSd)} без новых замеров не опуститься.` + cut;
}

/**
 * Caveat for a variance share above 100 %.
 *
 * The identity Var(y) = Σ Cov(y, xₖ) + Cov(y, res) allows shares > 1 when some
 * terms are NEGATIVE: a node whose waiting grows where the outcome falls
 * STABILISES the spread. Measurement: seed=7, R=6 on `divergentScene` gives
 * RARE 1.097 with FRAGILE −0.134 — and the user used to see a bare "110 % of the
 * outcome variance", an arithmetic absurdity with no explanation. The share
 * cannot be clipped (the sum would break), so it has to be explained.
 */
export function overHundredNote(vd: VarianceDecomposition, share: number): string {
  if (!(Number.isFinite(share) && share > 1)) return '';
  const negatives = vd.shares.filter((s) => Number.isFinite(s.share) && s.share < 0);
  const who = negatives.length > 0
    ? negatives.map((s) => `${s.nodeId} ${pct(s.share)}`).join(', ')
    : 'остаток тождества';
  return ` ⚠ Больше 100 % — не ошибка: доли складываются в 1 РОВНО, а этот узел перевесил, потому что ` +
    `вклад других ОТРИЦАТЕЛЕН (${who}) — они итог СТАБИЛИЗИРУЮТ. Обрезать долю до 100 % значило бы сломать сумму.`;
}

/** Line about the divergence between "where it is slow" and "who is the source of the spread". */
export function divergenceVerdict(
  vd: VarianceDecomposition,
  rep: TornadoReport | null,
): string {
  if (vd.note !== undefined) return `Разложение дисперсии не посчитано: ${vd.note}`;
  const b = vd.bottleneckNodeId;
  const v = vd.topVarianceNodeId;
  const top = rep ? tornadoTop(rep) : null;
  const topNode = top?.param.nodeId ?? null;
  const varShare = vd.shares.find((s) => s.nodeId === v);
  const parts: string[] = [];
  parts.push(`ГДЕ ДОЛГО: ${b ?? '—'} (максимум delayContribution).`);
  parts.push(`КТО ИСТОЧНИК РАЗБРОСА: ${v ?? '—'} (${pct(varShare?.share ?? NaN)} дисперсии итога).${overHundredNote(vd, varShare?.share ?? NaN)}`);
  parts.push(top
    ? `ЧТО ДВИГАЕТ РЕЗУЛЬТАТ: ${top.param.label} (эластичность ${fmt(top.elasticity)}), узел ${topNode ?? '—'}.`
    : 'ЧТО ДВИГАЕТ РЕЗУЛЬТАТ: значимых рычагов не найдено — все сдвиги в пределах шума прогона.');
  const distinct = new Set([b, v, topNode].filter((x): x is string => x !== null));
  if (distinct.size >= 2) {
    parts.push('⚠ Ответы РАЗНЫЕ: чинить узкое место и гасить разброс — разные работы на разных узлах.');
  } else {
    parts.push('Все три ответа указывают на один узел — редкий и удобный случай.');
  }
  return parts.join(' ');
}

/**
 * Note about common random numbers — BY MEASUREMENT, not by lever kind.
 *
 * The thresholds are stated as numbers: ×1.2 is the boundary below which the
 * narrowing of the interval is smaller than the spread of the gain estimate
 * itself (±20 % per the re-run check), i.e. there is no basis to say "CRN
 * helped".
 */
export const CRN_GAIN_USEFUL = 1.2;

export function crnGainText(gain: number): string {
  if (!Number.isFinite(gain)) return ' · CRN: мерить не из чего (разностей нет)';
  if (gain < 1) return ` · ⚠ CRN ВРЕДИТ: ×${gain.toFixed(2)} — на этом рычаге парность ХУЖЕ независимых сидов`;
  if (gain < CRN_GAIN_USEFUL) return ` · CRN не помог (×${gain.toFixed(2)})`;
  return ` · CRN сузил SE в ${gain.toFixed(2)} раза`;
}

/** One-liner for a tornado bar (significance must be in the text, not in the colour). */
export function tornadoRowText(e: TornadoEntry): string {
  const sig = e.significant ? '' : ' · в пределах шума';
  const rounded = e.rounded ? ' · сдвиг округлён (целочисленный рычаг)' : '';
  const one = e.oneSided ? ' · одностороннее плечо' : '';
  if (!Number.isFinite(e.elasticity)) {
    // a range has its own reason ("no integer inside the range") — it takes precedence over the generic "no arm"
    return `${e.param.label}: эластичность НЕ ПОСЧИТАНА — ${e.rangeNote ?? e.downNote ?? e.upNote ?? 'оба плеча не удались'}`;
  }
  // for people — the same integer edges as in the arms and in the verdict (1.5…3.2 → 2…3)
  const int = e.param.kind === 'servers';
  const eLo = Math.min(e.range?.lo ?? 0, e.range?.hi ?? 0);
  const eHi = Math.max(e.range?.lo ?? 0, e.range?.hi ?? 0);
  const iLo = int ? Math.max(1, Math.ceil(eLo)) : eLo;
  const iHi = int ? Math.floor(eHi) : eHi;
  const [shLo, shHi] = int && iLo > iHi ? [eLo, eHi] : [iLo, iHi];
  const byRange = e.range !== undefined ? ` · по вилке ${numText(shLo, int)}…${numText(shHi, int)} (${TAG_LABEL[e.range.tag]}), размах итога ${fmt(e.swing)}${e.rangeNote !== undefined ? ` · ⚠ ${e.rangeNote}` : ''}` : '';
  return `${e.param.label}: E = ${fmt(e.elasticity)} ± ${fmt(e.elasticitySe)}${byRange}${sig}${one}${rounded}${crnGainText(e.crnGain)}`;
}

/** Caption under the tornado: without the shift size the ranking is meaningless. */
export function tornadoCaption(rep: TornadoReport): string {
  if (rep.refusal !== undefined) return `⛔ Торнадо не построено: ${rep.refusal}`;
  const sig = rep.entries.filter((e) => e.significant).length;
  const ranged = rep.entries.filter((e) => e.range !== undefined).length;
  if (ranged > 0) {
    return (
      `Метрика: ${rep.metricLabel}. По вилкам: ${ranged} параметр(ов) двигались до краёв своей вилки из меток ` +
      `(замер / условно / интервью), остальные ±${pct(rep.shift)}. Ранг — по размаху итога: что сильнее двигает ` +
      `результат при том, что мы про параметр знаем. Общие случайные числа (seed=${rep.seed}, R=${rep.R}). ` +
      `Значимых ${sig} из ${rep.entries.length}; ${rep.blocked.length} заблокировано. Прогонов ${rep.runs}. ` +
      `⚠ Параметры без вилки (±${pct(rep.shift)}) и с вилкой сравнимы лишь условно — задай вилки, где знаешь разброс.`
    );
  }
  return (
    `Метрика: ${rep.metricLabel}. Сдвиг КАЖДОГО параметра ±${pct(rep.shift)} — одинаковый ОТНОСИТЕЛЬНЫЙ, ` +
    `поэтому рычаги разной размерности сопоставимы; E безразмерна (Δитог/итог на Δпараметр/параметр). ` +
    `Общие случайные числа (seed=${rep.seed}, R=${rep.R}), разности парные. ` +
    `Значимых рычагов ${sig} из ${rep.entries.length}; ${rep.blocked.length} заблокировано. ` +
    `Прогонов ${rep.runs}, событий ~${Math.round(rep.events).toLocaleString('ru-RU')}. ` +
    `⚠ Ранг зависит от размера сдвига: при другом ±% порядок может измениться.`
  );
}

/* ═══════════════════════ 8. reference divergence scene ═══════════════════════ */

/**
 * A SCENE WHERE THE THREE ANSWERS POINT AT THREE DIFFERENT NODES.
 * Built on purpose; the measurement is in `sensitivity.test.ts` (the "DoD" block).
 *
 * Topology: SRC → SLOW → FRAGILE →(0.5 %)→ RARE → SINK, otherwise straight to SINK.
 *
 *  • `SLOW` — THE BOTTLENECK BY LEVEL. A single server at ρ=0.78: ALL jobs pass
 *    through it, and the total waiting (`delayContribution`) there is the
 *    largest. Yet the waiting accumulates evenly, varies little from run to
 *    run, and its lever is mediocre (ρ is far from one).
 *
 *  • `RARE` — THE SOURCE OF THE SPREAD. 1 job in 200 goes there, but stays long
 *    (τ=100 against neighbours' τ ≈1 and ≈9). The total waiting there is
 *    SMALLER than at `SLOW` — nobody would call it the bottleneck. But it is
 *    what throws the outcome around from run to run: the spread of a node's
 *    mean is ∝ cv²/n, and at ≈90 visits per window (versus ≈18 000 for the
 *    neighbours) it takes most of the outcome variance.
 *
 *  • `FRAGILE` — THE LEVER. A multi-server node (12 servers) at ρ≈0.78. The
 *    waiting there is smaller than at `SLOW` (many servers average well), but
 *    it is the closest to the cliff: a relative change of its τ or its server
 *    count hits the outcome harder than any other lever. In addition it holds
 *    the branch into `RARE` — the most sensitive share in the network.
 *
 * ⚠ The scene is NOT degenerate: the nodes differ in τ (0.78 / 9.36 / 100),
 * server count (1 / 12 / 1) and flow share (1 / 1 / 0.005). A scene with
 * identical stations could not tell "the tornado works" from "the tornado
 * returned the first node".
 *
 * ── 🔴 WHY ρ=0.78 AND A WINDOW OF 20 000 HERE, NOT 0.70 AND 12 000 ──────────
 *
 * Changing ONLY the seed 42 → 11 made the regular DoD test fail: "where it is
 * slow" gave `RARE` instead of `SLOW`, and three nodes collapsed into two.
 * A sweep over 16 seeds on the OLD scene (ρ=0.70, window 12 000, R=10):
 *
 *   three different nodes — 11 seeds out of 16;
 *   5 broken: on seeds 2, 5, 11, 64 the `delayContribution` of RARE OVERTOOK
 *   SLOW (the SLOW/RARE ratio dropped to 0.72 against the claimed "three times
 *   larger"), on seed 8 the source of the spread turned out to be FRAGILE, not
 *   RARE.
 *
 * So the DoD held by seed luck — a result that was an artefact of one seed.
 *
 * THE CAUSE, not the symptom. The waiting level at RARE is a SUM over ≈50
 * visits per old window, each of them huge at cv=2 and τ=100: the relative
 * spread of such a sum is ∝ 1/√n ≈ 14 %, and the tail easily covered the 1.5×
 * gap to SLOW. ALL jobs pass through SLOW in the same window (≈10 000 then,
 * ≈18 000 now), and its sum stands rock-solid — measured over 12 seeds on the
 * current scene: 44 758–48 559, a spread of 8 %.
 *
 * FIXED ON TWO FRONTS BY THE PHYSICS, not by picking a seed:
 *
 *  1. WINDOW 12 000 → 20 000. Visits to RARE become ≈90 instead of ≈50, and
 *     the relative spread of its LEVEL drops by √(90/50) ≈ 1.34 times. The
 *     window has almost no effect on the variance SHARES: both the numerator
 *     and the denominator are window means, their variances decrease alike, so
 *     RARE remains the source of the spread. The measurement confirms it (see
 *     below).
 *  2. ρ of SLOW 0.70 → 0.78. The waiting in M/G/1 grows as
 *     ρ/(1−ρ)·(1+cv²)/2·τ, i.e. per job from 1.63 to 2.77 (×1.7).
 *
 * Together (more jobs × longer each) the level of SLOW rises from ≈14 700 to
 * ≈46 200 — the measurement gives 46 230 on the regular seed, and the gap to
 * RARE is no longer 1.5×.
 *
 * MEASUREMENT AFTER THE FIX (12 seeds, including ALL FIVE that broke the old scene):
 *
 *   three different nodes — 12 out of 12;
 *   min SLOW/RARE by level = 1.21 (was 0.72), max = 4.47;
 *   min SLOW/FRAGILE = 2.11 (was 1.23);
 *   variance share of RARE ≥ 0.437 (was 0.28), share of SLOW ≤ 0.345;
 *   min (share of RARE − share of FRAGILE) = 0.211 — the source of the spread
 *   is not decided "by a hair".
 *
 * ⚠ AND STILL THIS IS A STATEMENT ABOUT THE SCENE, NOT ABOUT THE WORLD. The
 * regression test runs ALL 12 seeds, not one: if a future engine change brings
 * the instability back, the test fails, not the user. The wording "THREE TIMES
 * smaller" from the earlier doc block was REMOVED because it did not match the
 * measurement (it was 1.54×).
 */
export function divergentScene(): SandboxNet {
  return {
    source: { lambda: 1, cv: 1 },
    stations: [
      {
        id: 'SLOW', label: 'узкое место',
        serviceMean: 0.78, serviceCv: 1, servers: 1,
        out: [{ to: 'FRAGILE', prob: 1 }],
      },
      {
        id: 'FRAGILE', label: 'у края',
        serviceMean: 9.36, serviceCv: 1, servers: 12,
        out: [{ to: 'RARE', prob: 0.005 }, { to: SANDBOX_SINK, prob: 0.995 }],
      },
      {
        id: 'RARE', label: 'редкий и длинный',
        serviceMean: 100, serviceCv: 2, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
    ],
  };
}

/** Run parameters on which `divergentScene` was measured (both the DoD and the budget). */
export const DIVERGENT_CFG: SensRunCfg = {
  seed: 42, R: 10, warmup: 2_000, horizon: 20_000, metric: 'leadMean',
};

/**
 * Seeds on EACH of which the scene must yield three different nodes.
 *
 * The list is NOT random: 2, 5, 8, 11 and 64 are exactly the ones on which the
 * old scene broke. A test built from seeds where everything is fine anyway is
 * not a test.
 */
export const DIVERGENT_SEEDS: readonly number[] = [42, 1, 2, 3, 5, 7, 8, 11, 13, 64, 99, 2026];
