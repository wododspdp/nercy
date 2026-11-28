/**
 * EXPERIMENT JOURNAL AND RUN PLAN.
 *
 * ── The gap this block closes ────────────────────────────────────────────────
 *
 * Every run lived on its own. TWO scenarios could be compared side by side
 * (`ScenarioCompare`) — and that was all. The question "what if τ goes up at
 * the second station AND a server is added at the first" took a dozen manual
 * runs, and half an hour later nobody remembered which number belonged to
 * which network. There was nowhere to record it and nothing to repeat it from.
 *
 * Three things here together give a series instead of a scatter:
 *
 *  1. **JOURNAL** — "network hash + run hash → result". The key is computed by
 *     THE SAME functions as the export header (`hashNetwork`/`hashRun` from
 *     `export-run.ts`), so a journal record and a CSV header are about the same
 *     experiment by construction.
 *  2. **PLAN** — a grid or a Latin hypercube over 2–3 parameters in ONE launch,
 *     with the budget stated as a NUMBER BEFORE the start.
 *  3. **RESPONSE SURFACE** — honestly labelled: where it is a node, where it is
 *     interpolation and where it is EXTRAPOLATION.
 *
 * ── 🔴 THE JOURNAL RESTS ON THE HASH, AND THE HASH ALONE IS NOT ENOUGH ───────
 *
 * `hashRun` covers the network and the physics of the run but NOT the engine
 * version: `ENGINE_VERSION` sits in the export as a separate field next to the
 * hashes. For a header that is enough (the reader sees both lines); for the
 * journal KEY it is not: the journal looks up by key and silently returns what
 * it found. A matching `runHash` across engine versions would mean "numbers
 * from an old engine passed off as today's" — the same class of defect that
 * made the hash 64-bit (an FNV-32 collision on a sweep with step 1e-6) and
 * added `telemetryBucket` to it (the header was lying for any real export).
 *
 * So the journal key = `ENGINE_VERSION` + `runHash`, and a test locks this
 * (`experiment.test.ts`, "версия движка входит в ключ").
 *
 * ── 🔴 A SURVIVOR METRIC ─────────────────────────────────────────────────────
 *
 * `leadMean`/`leadP95` are computed over requests that REACHED the sink. On a
 * network with losses (patience, a finite buffer, the circulation fuse) a
 * response surface on such a metric can FALL as the system gets worse: the
 * longest requests leave the denominator. So every plan point carries its own
 * counters (`completed`/`arrived`/`dropped`/`abandoned`/`dlq`), and
 * `surfaceDenominatorNote` lifts this into the caption.
 *
 * ── 🔴 "100.1 % GOT THROUGH" — TWO DIFFERENT WINDOWS UNDER ONE FRACTION BAR ──
 *
 * The first version computed the share as `completed / arrived`, and that is
 * NOT A SHARE: the engine counts `arrived` by ARRIVALS in the window and
 * `completed` (`leadTimes.length`) by DEPARTURES in the window. A request that
 * entered during warm-up and left in the window is in the numerator and not in
 * the denominator. Measurement (M/M/1, warmup 1000, horizon 8000, NO losses AT ALL):
 *
 * | λ    | R | seed | in    | out   | "share"   |
 * |------|---|------|-------|-------|-----------|
 * | 0.9  | 1 | 7    |  6242 |  6256 | 100.2243 %|
 * | 0.8  | 1 | 1    |  5601 |  5610 | 100.1607 %|
 * | 0.5  | 5 | 42   | 17455 | 17448 |  99.9599 %|
 *
 * So the quantity lied IN BOTH DIRECTIONS: it printed "more got through than
 * arrived", and it also raised the "not everyone got through" banner on a
 * network where NOT A SINGLE request was lost. The share that got through is
 * therefore computed FROM LOSSES, not from the difference of two windows
 * (`completionShareOf`), while the flow balance (`flowRatioOf`) lives
 * separately under its own name — it catches queue build-up (see
 * `FLOW_BALANCE_TOLERANCE`).
 *
 * ── The prohibition ──────────────────────────────────────────────────────────
 *
 * There is no second numeric stack: the same `@ops/core`, covered by its
 * tests, does the computing. Interpolation/extrapolation is arithmetic over
 * nodes the engine has ALREADY COMPUTED, and it is honestly called by its own
 * name, not a "forecast".
 */
import { ENGINE_VERSION, hashNetwork, mulberry32, simulate, type RunResult } from '@ops/core';
import { hashRun, type RunExportMeta } from './export-run.js';
import {
  toNetworkCfg, validateSandbox, hashableNet, estimateEventCount, SANDBOX_EVENT_BUDGET, SANDBOX_SINK,
  type SandboxNet,
} from './sandbox.js';
import {
  listSensitivityParams, shiftParam, sensMetric,
  type SensMetricId, type SensParam,
} from './sensitivity.js';
import { cmpCode } from './cmp.js';

/* ═══════════════════════ 1. journal key ═══════════════════════ */

export interface ExperimentKey {
  /** PHYSICS version: the same parameters on another engine give other numbers */
  engineVersion: string;
  /** network hash (topology + node parameters) */
  netHash: string;
  /** experiment hash: the network TOGETHER with the run parameters */
  runHash: string;
}

/**
 * Run key.
 *
 * What is hashed is NOT `SandboxNet` but `toNetworkCfg(net)` — exactly what
 * goes into the export (`RunTools`/`SandboxPanel` call `runExportFiles(toNetworkCfg(net), …)`).
 * Two reasons, both essential:
 *
 *  1. A journal record and the `meta.csv` header must match character for
 *     character, otherwise "find the run from this export in the journal" stops working.
 *  2. `SandboxNet` carries COSMETICS (`label`, provenance from a log) that the
 *     numbers do not depend on. Hashing it would bloat the journal with twin
 *     rows: rename a station — and an already computed point is "not found".
 *     `NetworkCfg` is exactly what the engine sees, no more and no less.
 */
export function experimentKey(net: SandboxNet, meta: RunExportMeta): ExperimentKey {
  const cfg = toNetworkCfg(net);
  return { engineVersion: ENGINE_VERSION, netHash: hashNetwork(cfg), runHash: hashRun(cfg, meta) };
}

/**
 * Primary key of a record. The separator `|` occurs neither in the version
 * (`1.1.0`) nor in a hex hash, so the concatenation is reversible and two
 * different pairs cannot give the same string.
 */
export function experimentKeyString(k: ExperimentKey): string {
  return `${k.engineVersion}|${k.runHash}`;
}

/* ═══════════════════════ 2. journal record ═══════════════════════ */

/**
 * The outcome of a run in a form suitable for a SERIES.
 *
 * The denominators sit next to the values on purpose: without them `leadMean`
 * is a survivor metric, and comparing two plan points turns into comparing two
 * different samples under one name.
 */
export interface ExpMetrics {
  leadMean: number;
  leadP95: number;
  throughput: number;
  Lsystem: number;
  /** LEFT to the sink in the window. ⚠ The departure window ≠ the arrival window — see `flowRatioOf`. */
  completed: number;
  /** ENTERED the system in the window (nominal input) */
  arrived: number;
  /** cut by the circulation fuse / rejected at the entry */
  dropped: number;
  /** left the queue out of impatience (0 if the network has no patience) */
  abandoned: number;
  /**
   * Went to the dead-letter queue in the window (retries exhausted). A third
   * loss channel, and it too removes a request from the numerator of `leadMean`.
   *
   * The field is OPTIONAL: records saved to IndexedDB BEFORE it was added do not
   * have it, and the journal is now read from disk (`listExperiments`). Read it
   * only through `lostOf`, which has the `?? 0`.
   */
  dlq?: number;
  /** how many replications were averaged */
  replications: number;
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** Aggregate over replications. Counts are SUMMED, rates are averaged. */
export function metricsOf(reps: readonly RunResult[]): ExpMetrics {
  return {
    leadMean: mean(reps.map((r) => r.leadMean)),
    leadP95: mean(reps.map((r) => r.leadP95)),
    throughput: mean(reps.map((r) => r.throughput)),
    Lsystem: mean(reps.map((r) => r.Lsystem)),
    completed: sum(reps.map((r) => r.leadTimes.length)),
    arrived: sum(reps.map((r) => r.arrivals)),
    dropped: sum(reps.map((r) => r.dropped)),
    abandoned: sum(reps.map((r) => r.abandoned ?? 0)),
    dlq: sum(reps.map((r) => r.dlqCount)),
    replications: reps.length,
  };
}

/**
 * EXPLICITLY LOST in the window: rejected at the entry + abandoned out of impatience + dead-letter queue.
 * All three are counted by the engine OVER THE WINDOW and all three remove a request from `leadTimes`.
 */
export function lostOf(m: ExpMetrics): number {
  return m.dropped + m.abandoned + (m.dlq ?? 0);
}

/**
 * 🔴 THE SHARE THAT GOT THROUGH IS COMPUTED FROM LOSSES, NOT FROM THE DIFFERENCE OF TWO WINDOWS.
 *
 * `1 − losses/entered`. It cannot exceed 100 % BY CONSTRUCTION: losses are
 * non-negative, so the expression cannot exceed one under any arithmetic of
 * window boundaries. The earlier form `completed/arrived` did not have this
 * property and printed 100.2 % for real (measurement in the file header).
 *
 * The floor at zero protects against the remainder at the window boundary: a
 * request that entered during warm-up and was lost in the window is in the
 * numerator of losses but not in the denominator. The size of this remainder
 * is bounded by the contents of the system, but formally it could drag the
 * share below zero, and "−3 % got through" is as meaningless as "100.1 % got through".
 */
export function completionShareOf(m: ExpMetrics): number {
  if (!(m.arrived > 0)) return NaN;
  return Math.max(0, 1 - lostOf(m) / m.arrived);
}

/**
 * FLOW BALANCE: left / entered in the window. This is NOT the share that got
 * through — the numerator and the denominator are counted over different
 * windows (departures against arrivals), so the value can legitimately exceed
 * 1. It needs its own name precisely so that it is never again printed as "got through".
 *
 * It is useful for something else: steadily below 1 means the queue was
 * GROWING, and those who did not get out in time are not in `leadMean`. This
 * is the second face of the "survivor metric", and the share that got through
 * does not see it (at ρ>1 there are no losses at all — requests just stand there).
 */
export function flowRatioOf(m: ExpMetrics): number {
  if (!(m.arrived > 0)) return NaN;
  return m.completed / m.arrived;
}

/** Entered but NOT left and NOT lost: still inside (or the remainder at the window boundaries). */
export function unaccountedOf(m: ExpMetrics): number {
  return m.arrived - m.completed - lostOf(m);
}

/**
 * 🔴 THE WINDOW-BOUNDARY TOLERANCE IS MEASURED, NOT INVENTED.
 *
 * For a healthy network `unaccounted` is the difference in WIP at the two
 * window edges, i.e. noise. M/M/1 measurement (warmup 1000, horizon 8000, seeds 42/7, R 1/3/5):
 *
 * | λ            | max |not out| / entered    |
 * |--------------|--------------------------|
 * | 0.3…0.95     | 0.25 %  (stable)         |
 * | 1.05         | 4.4 %                    |
 * | 1.3          | 22 %                     |
 * | 2.0          | 50 %                     |
 *
 * Between 0.25 % and 4.4 % there is a 17-fold gap; 1 % lies inside it and also
 * matches the readability threshold on screen. The threshold is 4 times
 * coarser than the noise and 4 times finer than real build-up.
 */
export const FLOW_BALANCE_TOLERANCE = 0.01;

/** The queue was GROWING: more did not leave and were not lost than window boundaries explain. */
export function isBackloggedOf(m: ExpMetrics): boolean {
  if (!(m.arrived > 0)) return false;
  return unaccountedOf(m) > FLOW_BALANCE_TOLERANCE * m.arrived;
}

/** One journal row. Everything needed to REPEAT and to COMPARE. */
export interface ExperimentRecord {
  /** PK: `engineVersion|runHash` */
  key: string;
  engineVersion: string;
  netHash: string;
  runHash: string;
  /** timestamp; it comes FROM OUTSIDE — the module stays deterministic */
  ts: number;
  /** human-readable label of the row (optional) */
  label?: string;
  /** plan id, if the point came from a run plan */
  planId?: string;
  /** factor values at this plan point (`S1.tau` → 1.4) */
  factors?: Record<string, number>;
  /** everything that defines the run (the same as in the export header) */
  meta: RunExportMeta;
  metrics: ExpMetrics;
}

export function makeRecord(args: {
  net: SandboxNet;
  meta: RunExportMeta;
  reps: readonly RunResult[];
  ts: number;
  label?: string;
  planId?: string;
  factors?: Record<string, number>;
}): ExperimentRecord {
  const k = experimentKey(args.net, args.meta);
  return {
    key: experimentKeyString(k),
    engineVersion: k.engineVersion,
    netHash: k.netHash,
    runHash: k.runHash,
    ts: args.ts,
    ...(args.label !== undefined ? { label: args.label } : {}),
    ...(args.planId !== undefined ? { planId: args.planId } : {}),
    ...(args.factors !== undefined ? { factors: args.factors } : {}),
    meta: args.meta,
    metrics: metricsOf(args.reps),
  };
}

/**
 * The in-memory journal. Persistence (Dexie) lives in `db.ts` and works with
 * THE SAME records: the journal need not know about storage, nor storage about physics.
 *
 * A write is IDEMPOTENT by key: repeating the same experiment does not multiply
 * rows. This is not "deduplication for tidiness" — if equal keys piled up, the
 * lookup "what have I already computed" would return an arbitrary copy.
 */
export class ExperimentJournal {
  private readonly byKey = new Map<string, ExperimentRecord>();

  constructor(records: readonly ExperimentRecord[] = []) {
    for (const r of records) this.byKey.set(r.key, r);
  }

  put(rec: ExperimentRecord): void {
    this.byKey.set(rec.key, rec);
  }

  /**
   * 🔴 LOAD WHAT WAS SAVED WITHOUT OVERWRITING WHAT WAS COMPUTED.
   *
   * Reading from disk is asynchronous, while the "Прогнать план" (run the plan)
   * button is available at once. The order "launched first, hydration arrived
   * later" is not exotic but the usual case on a slow IndexedDB, and
   * `new ExperimentJournal(records)` at that moment would throw away a result the
   * user already sees on screen.
   *
   * So hydration ADDS only unknown keys. A matching key means the same physics on
   * the same engine version (key = `ENGINE_VERSION|runHash`), i.e. the numbers
   * would match anyway, while the `ts`/`planId`/`label` of the fresh record are
   * more up to date. Returns how many rows were actually added.
   */
  hydrate(records: readonly ExperimentRecord[]): number {
    let added = 0;
    for (const r of records) {
      if (this.byKey.has(r.key)) continue;
      this.byKey.set(r.key, r);
      added++;
    }
    return added;
  }

  /** Whether there is already a computed result for exactly this network and these parameters. */
  lookup(net: SandboxNet, meta: RunExportMeta): ExperimentRecord | undefined {
    return this.byKey.get(experimentKeyString(experimentKey(net, meta)));
  }

  get(key: string): ExperimentRecord | undefined {
    return this.byKey.get(key);
  }

  get size(): number {
    return this.byKey.size;
  }

  /** Newest first. The order is stable: at equal `ts` — by key. */
  list(): ExperimentRecord[] {
    return [...this.byKey.values()].sort((a, b) => (b.ts - a.ts) || cmpCode(a.key, b.key));
  }

  /** All runs of one and the same NETWORK (different seed/horizon/…). */
  byNet(netHash: string): ExperimentRecord[] {
    return this.list().filter((r) => r.netHash === netHash);
  }

  clear(): void {
    this.byKey.clear();
  }
}

/**
 * Journal rows computed by ANOTHER engine. Not "garbage" and not "wrong" —
 * just not comparable with today's, and they must not be silently mixed into one table.
 */
export function staleRecords(records: readonly ExperimentRecord[], engineVersion = ENGINE_VERSION): ExperimentRecord[] {
  return records.filter((r) => r.engineVersion !== engineVersion);
}

/* ═══════════════════════ 3. plan factors ═══════════════════════ */

/**
 * A plan axis: a network lever and the range over which it is moved.
 *
 * `levels` is the number of grid levels (≥2). The Latin hypercube does not use
 * it: there the number of points is set by the plan as a whole, not per axis.
 */
export interface ExpFactor {
  paramId: string;
  lo: number;
  hi: number;
  levels: number;
}

/** Grid levels along an axis: evenly from `lo` to `hi` inclusive. */
export function factorLevels(f: ExpFactor): number[] {
  const n = Math.max(2, Math.floor(f.levels));
  if (n === 2) return [f.lo, f.hi];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(f.lo + (i * (f.hi - f.lo)) / (n - 1));
  // the edge is taken EXACTLY: accumulated division error would shift the right node by
  // 1e-16, and a "grid node" would stop being recognised as a node
  out[n - 1] = f.hi;
  return out;
}

/**
 * SET a parameter to an ABSOLUTE value (the sensitivity module only shifts relatively).
 *
 * It reuses `shiftParam` instead of repeating it: for routing shares that
 * function holds non-trivial simplex arithmetic (raise one edge — shrink the
 * others proportionally), and a second copy would diverge from the first at the
 * very first edit.
 */
export type SetParamResult =
  | { ok: true; net: SandboxNet; actual: number }
  | { ok: false; reason: string };

export function setParam(net: SandboxNet, paramId: string, target: number): SetParamResult {
  const param = listSensitivityParams(net).find((p) => p.id === paramId);
  if (!param) return { ok: false, reason: `параметр «${paramId}» в этой сети не найден` };
  if (param.blocked !== undefined) return { ok: false, reason: param.blocked };
  if (!Number.isFinite(target)) return { ok: false, reason: `значение ${target} не имеет смысла` };
  if (param.value === 0) return { ok: false, reason: `базовое значение 0: относительная установка не определена` };
  if (target === param.value) return { ok: true, net, actual: target };
  const rel = target / param.value - 1;
  const r = shiftParam(net, paramId, rel);
  if (!r.ok) return { ok: false, reason: r.reason };
  const actual = param.value * (1 + r.actualRel);
  return { ok: true, net: r.net, actual };
}

/** The network at a plan point: applies ALL factors in turn. */
export function netAtPoint(
  net: SandboxNet,
  values: Record<string, number>,
): { ok: true; net: SandboxNet; actual: Record<string, number> } | { ok: false; reason: string } {
  let cur = net;
  const actual: Record<string, number> = {};
  // the key order is fixed by sorting: applying factors is NOT commutative
  // for routing shares (each edit re-normalises the other edges), and
  // "the same point" must give the same network for any key order in the object
  for (const id of Object.keys(values).sort()) {
    const r = setParam(cur, id, values[id]!);
    if (!r.ok) return { ok: false, reason: `${id}: ${r.reason}` };
    cur = r.net;
    actual[id] = r.actual;
  }
  return { ok: true, net: cur, actual };
}

/* ═══════════════════════ 4. budget ═══════════════════════ */

/**
 * Plan budget in EVENTS. The same number as the tornado chart's, and for the
 * same reason: the engine does ≈0.9–1.4 million events per second on a typical
 * machine, so 20 million ≈ 15–22 s of continuous computing — the upper bound of
 * what a person will wait without considering the tab frozen.
 *
 * 🔴 The gate is mandatory right here. A grid of 3 factors × 10 levels × R=10
 * replications = 10 000 runs; the tab has already been frozen once by a
 * synchronous `run()` at λ=100 (16.5 s) and by a compare button that bypassed
 * the event budget (8 s).
 */
export const EXPERIMENT_EVENT_BUDGET = 20_000_000;

/** Ceiling on plan points: 64 = 4×4×4 or 8×8. Nobody reads more anyway. */
export const EXPERIMENT_MAX_POINTS = 64;

/** 2–3 parameters. A fourth axis cannot be drawn as small multiples and cannot be read. */
export const EXPERIMENT_MAX_FACTORS = 3;

export type PlanKind = 'grid' | 'lhs';

export interface ExpPlanCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: SensMetricId;
  maxVisits?: number;
  /** seed for PLACING the LHS points; unrelated to the engine seeds */
  designSeed?: number;
}

export interface ExpDesignPoint {
  index: number;
  /** requested factor values */
  values: Record<string, number>;
  /** stratum indices along each axis (LHS: exactly one point per stratum) */
  strata?: Record<string, number>;
}

export interface ExpPlan {
  kind: PlanKind;
  factors: ExpFactor[];
  points: ExpDesignPoint[];
  cfg: ExpPlanCfg;
  /** engine runs = points × R */
  runs: number;
  /** event estimate for ONE run set (R replications) */
  eventsPerPoint: number;
  /** event estimate for the whole plan */
  events: number;
  /** levers that cannot be moved — with the reason (reported, not silenced) */
  blocked: Array<{ paramId: string; reason: string }>;
  /** a non-empty string = the plan does not start, and here is why (WITH NUMBERS) */
  refusal?: string;
}

/**
 * What it costs — IN ONE LINE and BEFORE the start.
 * "⛔ дорого" (too expensive) with a number is more useful than 40 seconds of a white screen.
 */
export function planCostText(plan: ExpPlan): string {
  return `${plan.points.length} точек × R=${plan.cfg.R} = ${plan.runs} прогонов движка, `
    + `~${Math.round(plan.events).toLocaleString('ru-RU')} событий `
    + `(бюджет ${EXPERIMENT_EVENT_BUDGET.toLocaleString('ru-RU')})`;
}

function planShell(
  net: SandboxNet,
  kind: PlanKind,
  factors: ExpFactor[],
  points: ExpDesignPoint[],
  cfg: ExpPlanCfg,
): ExpPlan {
  const params = listSensitivityParams(net);
  const blocked: Array<{ paramId: string; reason: string }> = [];
  for (const f of factors) {
    const p = params.find((x) => x.id === f.paramId);
    if (!p) blocked.push({ paramId: f.paramId, reason: 'рычага нет в этой сети' });
    else if (p.blocked !== undefined) blocked.push({ paramId: f.paramId, reason: p.blocked });
  }
  const runs = points.length * cfg.R;
  /**
   * 🔴 The budget is computed FOR EVERY POINT, not for the base network. A plan
   * moves exactly the levers the number of events depends on (λ first of all),
   * and an estimate on the base would understate the budget by as many times as
   * the top level of the axis exceeds the base: a sweep of λ 0.5→5 is ×10. An
   * understated gate has already cost a ×13.3 underestimate once, and the price
   * was a frozen tab.
   */
  let eventsPerPoint = estimateEventCount(net, cfg.horizon, cfg.R);
  let events = 0;
  for (const p of points) {
    const built = netAtPoint(net, p.values);
    const e = built.ok
      ? estimateEventCount(built.net, cfg.horizon, cfg.R)
      : estimateEventCount(net, cfg.horizon, cfg.R);
    eventsPerPoint = Math.max(eventsPerPoint, e);
    events += e;
  }

  let refusal: string | undefined;
  const errors = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R }).filter((i) => i.severity === 'error');
  if (factors.length === 0) {
    refusal = 'фактор не выбран: план без оси — это обычный прогон';
  } else if (factors.length > EXPERIMENT_MAX_FACTORS) {
    refusal = `факторов ${factors.length}: больше ${EXPERIMENT_MAX_FACTORS} план не берёт `
      + '(четвёртую ось нечем показать — малые кратные раскладываются по двум)';
  } else if (blocked.length > 0) {
    refusal = `${blocked[0]!.paramId}: ${blocked[0]!.reason}`;
  } else if (!(cfg.R >= 1)) {
    refusal = `репликаций ${cfg.R}: прогон без репликаций не даёт ни одного числа`;
  } else if (errors.length > 0) {
    refusal = `сеть не проходит проверку: ${errors[0]!.text}`;
  } else if (points.length === 0) {
    refusal = 'точек в плане ноль — считать нечего';
  } else if (points.length > EXPERIMENT_MAX_POINTS) {
    refusal = `точек ${points.length}: потолок ${EXPERIMENT_MAX_POINTS} `
      + '(сетка 3 факторов растёт как произведение уровней — уменьши уровни или число осей)';
  } else if (eventsPerPoint > SANDBOX_EVENT_BUDGET) {
    /**
     * 🔴 THE SECOND GATE — PER POINT. The overall plan budget does not replace it:
     * a plan of ONE point with 12 million events fits into 20 million and would be
     * admitted, yet that is 10 s of synchronous computing in one piece. The same
     * threshold as an ordinary ▶ run (`SANDBOX_EVENT_BUDGET`), and for the same
     * reason — a chunk must not be longer than what a person will wait without
     * signs of life.
     *
     * Checked on the WORST point: `validateSandbox` looks only at the base
     * network, while the plan moves precisely λ.
     */
    refusal = `самая тяжёлая точка плана стоит ~${Math.round(eventsPerPoint).toLocaleString('ru-RU')} событий `
      + `при потолке ${SANDBOX_EVENT_BUDGET.toLocaleString('ru-RU')} на одну конфигурацию; снизь верхний уровень оси/horizon/R`;
  } else if (events > EXPERIMENT_EVENT_BUDGET) {
    refusal = `план стоит ~${Math.round(events).toLocaleString('ru-RU')} событий `
      + `при бюджете ${EXPERIMENT_EVENT_BUDGET.toLocaleString('ru-RU')} `
      + `(${points.length} точек × R=${cfg.R} × horizon=${cfg.horizon}); снизь уровни/R/horizon/λ`;
  }

  return {
    kind, factors, points, cfg, runs, eventsPerPoint, events, blocked,
    ...(refusal !== undefined ? { refusal } : {}),
  };
}

/* ═══════════════════════ 5. grid ═══════════════════════ */

/**
 * FULL FACTORIAL PLAN: all combinations of levels.
 *
 * The point order is lexicographic by level indices (the last factor changes
 * fastest). It also defines the layout of the small multiples, so it must not
 * be changed without editing `smallMultiples`.
 */
export function planGrid(net: SandboxNet, factors: ExpFactor[], cfg: ExpPlanCfg): ExpPlan {
  const axes = factors.map(factorLevels);
  const points: ExpDesignPoint[] = [];
  const total = axes.reduce((a, ax) => a * ax.length, 1);
  // protection against an explosion BEFORE the points are materialised: 5 factors × 10 levels = 100 000
  // objects, and the tab would stall while building the plan, before any run
  if (factors.length > 0 && factors.length <= EXPERIMENT_MAX_FACTORS && total <= EXPERIMENT_MAX_POINTS * 4) {
    const idx = new Array<number>(axes.length).fill(0);
    for (let n = 0; n < total; n++) {
      const values: Record<string, number> = {};
      const strata: Record<string, number> = {};
      for (let d = 0; d < axes.length; d++) {
        values[factors[d]!.paramId] = axes[d]![idx[d]!]!;
        strata[factors[d]!.paramId] = idx[d]!;
      }
      points.push({ index: n, values, strata });
      for (let d = axes.length - 1; d >= 0; d--) {
        idx[d] = idx[d]! + 1;
        if (idx[d]! < axes[d]!.length) break;
        idx[d] = 0;
      }
    }
  } else if (total > EXPERIMENT_MAX_POINTS * 4) {
    // the points are not built, but the plan must return a NUMBER, not nothing
    return {
      ...planShell(net, 'grid', factors, [], cfg),
      refusal: `сетка на ${total.toLocaleString('ru-RU')} точек: потолок ${EXPERIMENT_MAX_POINTS} `
        + '(уменьши число уровней или осей)',
    };
  }
  return planShell(net, 'grid', factors, points, cfg);
}

/* ═══════════════════════ 6. Latin hypercube ═══════════════════════ */

/**
 * LATIN HYPERCUBE (LHS): `n` points, and along EVERY axis the range is split
 * into `n` strata with exactly one point in each.
 *
 * Why it sits next to the grid: a grid on 3 factors with 4 levels is 64 runs,
 * with only 4 distinct values along each axis. An LHS on 16 points gives 16
 * distinct values along EVERY axis — it covers the range four times more
 * densely at a quarter of the price. The cost is that a surface over it can no
 * longer be interpolated regularly (see `probeSurface`).
 *
 * The property that makes this an LHS rather than "random points" is checked
 * INDEPENDENTLY OF THE GENERATOR: `stratumOf` along each axis must give a
 * permutation of `0..n-1` (see `lhsStratification`).
 */
export function planLhs(net: SandboxNet, factors: ExpFactor[], n: number, cfg: ExpPlanCfg): ExpPlan {
  const count = Math.max(0, Math.floor(n));
  const points: ExpDesignPoint[] = [];
  if (count > 0 && count <= EXPERIMENT_MAX_POINTS * 4 && factors.length > 0) {
    const rng = mulberry32(cfg.designSeed ?? cfg.seed);
    /** permutation of strata along each axis (Fisher–Yates on the same RNG) */
    const perms = factors.map(() => {
      const p = Array.from({ length: count }, (_, i) => i);
      for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [p[i], p[j]] = [p[j]!, p[i]!];
      }
      return p;
    });
    for (let k = 0; k < count; k++) {
      const values: Record<string, number> = {};
      const strata: Record<string, number> = {};
      for (let d = 0; d < factors.length; d++) {
        const f = factors[d]!;
        const s = perms[d]![k]!;
        /*
         * `u` is strictly in [0,1): at u=1 the point would land on the boundary of
         * the NEXT stratum and `stratumOf` would return s+1 — stratification would
         * break silently, on the very property the LHS exists for.
         */
        const u = Math.min(rng(), 1 - 1e-12);
        values[f.paramId] = f.lo + ((s + u) * (f.hi - f.lo)) / count;
        strata[f.paramId] = s;
      }
      points.push({ index: k, values, strata });
    }
  }
  return planShell(net, 'lhs', factors, points, cfg);
}

/**
 * WHICH STRATUM a value fell into. Computed FROM THE VALUE ITSELF, not from
 * what the generator recorded: a test comparing `point.strata` with
 * `point.strata` would be a tautology and would miss a generator that records
 * one stratum and places the point in another.
 */
export function stratumOf(value: number, lo: number, hi: number, n: number): number {
  if (!(n > 0) || !(hi > lo)) return -1;
  const t = (value - lo) / (hi - lo);
  if (t < 0 || t >= 1) return -1;
  return Math.min(n - 1, Math.floor(t * n));
}

export interface LhsStratification {
  paramId: string;
  /** strata computed FROM the point values */
  strata: number[];
  /** every stratum exactly once — the LHS property itself */
  ok: boolean;
  /** strata without a point */
  missing: number[];
  /** strata with two or more points */
  duplicated: number[];
}

export function lhsStratification(plan: ExpPlan): LhsStratification[] {
  const n = plan.points.length;
  return plan.factors.map((f) => {
    const strata = plan.points.map((p) => stratumOf(p.values[f.paramId] ?? NaN, f.lo, f.hi, n));
    const counts = new Map<number, number>();
    for (const s of strata) counts.set(s, (counts.get(s) ?? 0) + 1);
    const missing: number[] = [];
    const duplicated: number[] = [];
    for (let s = 0; s < n; s++) {
      const c = counts.get(s) ?? 0;
      if (c === 0) missing.push(s);
      else if (c > 1) duplicated.push(s);
    }
    return { paramId: f.paramId, strata, ok: missing.length === 0 && duplicated.length === 0, missing, duplicated };
  });
}

/* ═══════════════════════ 7. running the plan ═══════════════════════ */

export interface ExpSurfacePoint {
  index: number;
  /** REQUESTED factor values (the grid is built from them) */
  values: Record<string, number>;
  /** ACTUAL values (integer levers are rounded) */
  actual: Record<string, number>;
  /** response: the chosen metric, mean over replications */
  y: number;
  metrics: ExpMetrics;
  record: ExperimentRecord;
}

export interface ExpSurface {
  kind: PlanKind;
  planId: string;
  factors: ExpFactor[];
  metric: SensMetricId;
  metricLabel: string;
  cfg: ExpPlanCfg;
  points: ExpSurfacePoint[];
  /** levels along the axes (grid only); empty for LHS */
  axes: number[][];
  /** points that could not be computed — with the reason */
  failed: Array<{ index: number; values: Record<string, number>; reason: string }>;
  /** how many engine runs were actually made (excluding those taken from the journal) */
  simulated: number;
  /** how many points were found in the journal and NOT recomputed */
  reused: number;
}

export interface RunPlanHooks {
  onProgress?: (done: number, total: number, label: string) => void;
  /** a macrotask between points: without it the tab stalls for the whole plan */
  tick?: () => Promise<void>;
  /** true = abandon the plan (the network changed underneath) */
  aborted?: () => boolean;
  /** record timestamp; from outside — the module stays deterministic */
  now?: () => number;
  /** journal: a point already in it is NOT recomputed */
  journal?: ExperimentJournal;
}

/** plan id: determined by the network, the factors and the run parameters. */
export function planId(net: SandboxNet, plan: ExpPlan): string {
  return hashNetwork({
    net: hashableNet(net),
    kind: plan.kind,
    factors: plan.factors,
    cfg: plan.cfg,
    points: plan.points.map((p) => p.values),
  });
}

/**
 * Running the plan — IN CHUNKS BY POINT.
 *
 * A synchronous loop is not acceptable here: even a cheap plan is dozens of
 * engine runs, and the tab would stall exactly as it did on `run()` at λ=100
 * (measured: 16.5 s) and on the compare button (8 s). Between points there is
 * a macrotask, as in `run()`/`buildCurve`.
 */
export async function runPlan(
  net: SandboxNet,
  plan: ExpPlan,
  hooks: RunPlanHooks = {},
): Promise<ExpSurface> {
  const metric = sensMetric(plan.cfg.metric);
  const id = planId(net, plan);
  const now = hooks.now ?? ((): number => Date.now());
  const points: ExpSurfacePoint[] = [];
  const failed: ExpSurface['failed'] = [];
  let simulated = 0;
  let reused = 0;

  if (plan.refusal !== undefined) {
    throw new Error(`runPlan: план не запускается — ${plan.refusal}`);
  }

  for (const dp of plan.points) {
    if (hooks.aborted?.() === true) break;
    hooks.onProgress?.(points.length + failed.length, plan.points.length, describePoint(dp, plan.factors));
    if (hooks.tick) await hooks.tick();

    const built = netAtPoint(net, dp.values);
    if (!built.ok) {
      failed.push({ index: dp.index, values: dp.values, reason: built.reason });
      continue;
    }
    const meta: RunExportMeta = {
      seed: plan.cfg.seed,
      replications: plan.cfg.R,
      warmup: plan.cfg.warmup,
      horizon: plan.cfg.horizon,
      ...(plan.cfg.maxVisits !== undefined ? { maxVisits: plan.cfg.maxVisits } : {}),
      source: `план ${id}`,
    };
    /*
     * A point already computed by THE SAME engine on THE SAME network with THE
     * SAME parameters is not computed again: the result is deterministic, and an
     * extra run costs seconds. The key includes the engine version, so "take from
     * the journal" cannot slip in numbers from old physics.
     *
     * ⚠ `source` is NOT part of the key (`hashRun` drops it) — otherwise a point
     * computed by another plan would not be found although the physics is the same.
     */
    const hit = hooks.journal?.lookup(built.net, meta);
    let record: ExperimentRecord;
    if (hit !== undefined) {
      reused++;
      record = { ...hit, planId: id, factors: built.actual };
    } else {
      /**
       * A chunk is ONE REPLICATION, not one point. At R=10 and a point of 2 million
       * events a whole point would hold the thread for a couple of seconds, and the
       * tab would not even paint the progress — the same defect that was fixed in
       * `run()` (a synchronous loop at λ=100 froze it for 16.5 s).
       *
       * The seeding REPEATS `replicate` exactly (`simulate(cfg, {seed,
       * replication: r, …})`), and not by eye: the test "at grid nodes the surface
       * = a direct run" compares the result with `replicate` bit for bit.
       */
      const engineCfg = toNetworkCfg(built.net);
      const reps: RunResult[] = [];
      for (let r = 0; r < plan.cfg.R; r++) {
        if (r > 0 && hooks.tick) await hooks.tick();
        reps.push(simulate(engineCfg, {
          seed: plan.cfg.seed,
          replication: r,
          warmup: plan.cfg.warmup,
          horizon: plan.cfg.horizon,
          ...(plan.cfg.maxVisits !== undefined ? { maxVisits: plan.cfg.maxVisits } : {}),
        }));
      }
      simulated += plan.cfg.R;
      record = makeRecord({
        net: built.net, meta, reps, ts: now(), planId: id, factors: built.actual,
        label: describePoint(dp, plan.factors),
      });
      hooks.journal?.put(record);
    }
    points.push({
      index: dp.index,
      values: dp.values,
      actual: built.actual,
      y: pickMetric(record.metrics, plan.cfg.metric),
      metrics: record.metrics,
      record,
    });
  }
  hooks.onProgress?.(plan.points.length, plan.points.length, 'готово');

  return {
    kind: plan.kind,
    planId: id,
    factors: plan.factors,
    metric: plan.cfg.metric,
    metricLabel: metric.label,
    cfg: plan.cfg,
    points,
    axes: plan.kind === 'grid' ? plan.factors.map(factorLevels) : [],
    failed,
    simulated,
    reused,
  };
}

/**
 * A metric from the journal aggregate. Deliberately separate from
 * `SENS_METRICS.pick`: that one picks from the `RunResult` of one replication,
 * this one from an already averaged aggregate, and merging them into one
 * function would mean averaging twice.
 */
export function pickMetric(m: ExpMetrics, id: SensMetricId): number {
  switch (id) {
    case 'leadMean': return m.leadMean;
    case 'leadP95': return m.leadP95;
    case 'throughput': return m.throughput;
    case 'Lsystem': return m.Lsystem;
    default: return NaN;
  }
}

export function describePoint(dp: ExpDesignPoint, factors: readonly ExpFactor[]): string {
  return factors.map((f) => `${f.paramId}=${fmtNum(dp.values[f.paramId] ?? NaN)}`).join(' · ');
}

function fmtNum(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 100) return x.toFixed(0);
  const s = a >= 1 ? x.toFixed(3) : x.toPrecision(3);
  // trailing zeros are trimmed THE SAME WAY in both branches: otherwise one and the same axis
  // printed "0.800 · 1 · 1.2" and read as three different precisions
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/**
 * 🔴 A SHARE THAT MUST NOT ROUND TO 100 %.
 *
 * Found in a live browser run: the note printed "not everyone got through …
 * the worst is 100.0 %", because 27857 of 27861 is 99.9856 % and `toFixed(1)`
 * rounds up. The reader sees a self-refuting line and stops believing the
 * warning altogether — the guard on the "survivor metric" turns into noise
 * exactly where losses are small but real.
 */
export function pctStrictlyBelow100(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const p = x * 100;
  const short = p.toFixed(1);
  /*
   * 🔴 THE OTHER SIDE, WHICH USED TO BE MISSING. The function guarded only
   * against rounding up (`x<1` → "100.0 %") and SILENTLY printed "100.1 %" when
   * given a share above one. That is how the defect reached the screen: the
   * quantity lied and the format covered for it. The source is now rejected by
   * construction (`completionShareOf`), but the formatter must shout, not
   * smooth over: if a share > 100 % ever comes back, it must be VISIBLE, not plausible.
   */
  if (x > 1) return `🔴 ${short} % (доля > 100 % — величина посчитана неверно)`;
  if (x < 1 && parseFloat(short) >= 100) return `${p.toPrecision(6)} %`;
  return `${short} %`;
}

/* ═══════════════════════ 8. response surface ═══════════════════════ */

export type SurfaceKind = 'node' | 'interpolated' | 'extrapolated';

export interface SurfaceProbe {
  y: number;
  kind: SurfaceKind;
  /** HONEST LABEL: what exactly this number is */
  label: string;
  /** axes along which we left the grid, and by how much (as a fraction of the axis's full span) */
  outside: Array<{ paramId: string; by: number; direction: 'below' | 'above' }>;
  /** plan point index, if we hit a node exactly */
  nodeIndex?: number;
}

/**
 * Relative tolerance for "hit a node". 1e-9 is 7 orders of magnitude coarser
 * than machine epsilon (so it survives the arithmetic of building the levels)
 * and 3 orders finer than the sweep step 1e-6 on which the hash collision was
 * caught: two NEIGHBOURING nodes of a real plan will never merge into one.
 */
export const NODE_EPS = 1e-9;

const near = (a: number, b: number): boolean => {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= NODE_EPS * scale;
};

/**
 * The value of the surface at an arbitrary point — WITH AN HONEST LABEL.
 *
 *  • `node`          — we hit a grid node: this is the RESULT OF A DIRECT engine
 *                      RUN, nothing about the number is made up.
 *  • `interpolated`  — between nodes: multilinear interpolation OVER ALREADY
 *                      COMPUTED nodes. This is ARITHMETIC, not simulation.
 *  • `extrapolated`  — BEYOND the grid boundary: the same linear form continued
 *                      outwards. 🔴 Beyond the edge it has no right to be called
 *                      an estimate: the response of a queueing network is convex
 *                      (Wq ~ ρ/(1−ρ)), and a secant continued outwards runs
 *                      BELOW the true curve — it systematically PROMISES BETTER
 *                      than reality.
 *
 * An LHS has no regular grid — there is nothing to interpolate over; the
 * function honestly refuses instead of passing off the nearest neighbour as the surface.
 */
export function probeSurface(surface: ExpSurface, at: Record<string, number>): SurfaceProbe {
  if (surface.kind !== 'grid') {
    return {
      y: NaN, kind: 'extrapolated', outside: [],
      label: 'план — латинский гиперкуб: регулярной сетки нет, интерполировать не по чему. '
        + 'Поверхность строится только по сетке; ЛГК даёт разброс точек, а не решётку.',
    };
  }
  const axes = surface.axes;
  if (axes.length === 0 || surface.points.length === 0) {
    return { y: NaN, kind: 'extrapolated', outside: [], label: 'поверхности нет: план не считался' };
  }

  // point index by the multi-index of levels (the point order is as in planGrid)
  const byKey = new Map<string, ExpSurfacePoint>();
  for (const p of surface.points) {
    byKey.set(surface.factors.map((f) => nodeIndexOf(axes, surface.factors, f.paramId, p.values[f.paramId] ?? NaN)).join(','), p);
  }

  const outside: SurfaceProbe['outside'] = [];
  /** per axis: the index of the cell's left node and the weight inside it (may be outside [0,1]) */
  const cell: Array<{ i0: number; w: number }> = [];
  let exactIdx: number[] | null = [];

  for (let d = 0; d < surface.factors.length; d++) {
    const f = surface.factors[d]!;
    const ax = axes[d]!;
    const v = at[f.paramId];
    if (v === undefined || !Number.isFinite(v)) {
      return { y: NaN, kind: 'extrapolated', outside: [], label: `не задано значение по оси «${f.paramId}»` };
    }
    const span = ax[ax.length - 1]! - ax[0]!;
    if (v < ax[0]! && !near(v, ax[0]!)) {
      outside.push({ paramId: f.paramId, by: span !== 0 ? (ax[0]! - v) / span : Infinity, direction: 'below' });
    } else if (v > ax[ax.length - 1]! && !near(v, ax[ax.length - 1]!)) {
      outside.push({ paramId: f.paramId, by: span !== 0 ? (v - ax[ax.length - 1]!) / span : Infinity, direction: 'above' });
    }
    // the cell: the last one whose left node ≤ v (beyond the edges — the outermost cell)
    let i0 = 0;
    for (let i = 0; i < ax.length - 1; i++) if (v >= ax[i]!) i0 = i;
    const lo = ax[i0]!;
    const hi = ax[i0 + 1]!;
    const w = hi === lo ? 0 : (v - lo) / (hi - lo);
    cell.push({ i0, w });
    // a node?
    const hit = ax.findIndex((x) => near(x, v));
    if (hit >= 0 && exactIdx !== null) exactIdx.push(hit);
    else exactIdx = null;
  }

  if (exactIdx !== null) {
    const p = byKey.get(exactIdx.join(','));
    if (p !== undefined) {
      return {
        y: p.y,
        kind: 'node',
        nodeIndex: p.index,
        outside: [],
        label: 'УЗЕЛ СЕТКИ — прямой прогон движка (R=' + String(surface.cfg.R)
          + `, seed=${surface.cfg.seed}); число не интерполировано`,
      };
    }
  }

  // multilinear blend over the 2^d corners of the cell
  const d = surface.factors.length;
  let y = 0;
  let weightSeen = 0;
  for (let corner = 0; corner < (1 << d); corner++) {
    let w = 1;
    const idx: number[] = [];
    for (let k = 0; k < d; k++) {
      const up = (corner >> k) & 1;
      w *= up === 1 ? cell[k]!.w : 1 - cell[k]!.w;
      idx.push(cell[k]!.i0 + up);
    }
    if (w === 0) continue;
    const p = byKey.get(idx.join(','));
    if (p === undefined) continue;
    y += w * p.y;
    weightSeen += w;
  }
  if (weightSeen === 0 || !Number.isFinite(y)) {
    return { y: NaN, kind: 'extrapolated', outside, label: 'угол ячейки не посчитан — значение восстановить не из чего' };
  }

  if (outside.length > 0) {
    /**
     * 🔴 ALL AXES THAT WENT OUTSIDE ARE NAMED, NOT ONLY THE WORST ONE.
     *
     * Live measurement: the "за сетку" (beyond the grid) button takes BOTH inputs
     * past the limit (0.74 > 0.65 and 1.48 > 1.3); the `outside` array honestly
     * held both — but the label printed only `worst`, and "cv" was not mentioned
     * at all. A reader who sees one axis assumes "the other is inside" and takes
     * the miss to be half its real size. The order is from the largest overshoot
     * to the smallest: first comes what spoils the answer most.
     */
    const named = [...outside]
      .sort((a, b) => b.by - a.by)
      .map((o) => `«${o.paramId}» на ${(o.by * 100).toFixed(0)} % ${o.direction === 'above' ? 'вверх' : 'вниз'}`)
      .join(', ');
    const head = outside.length === 1
      ? `за сетку вышла 1 ось из ${surface.factors.length} — ${named}`
      : `за сетку вышли ${outside.length} оси из ${surface.factors.length}: ${named}`;
    return {
      y,
      kind: 'extrapolated',
      outside,
      label: `🔴 ЭКСТРАПОЛЯЦИЯ: ${head} (в долях размаха оси). `
        + 'Это ПРОДОЛЖЕНИЕ ПРЯМОЙ, а не прогон. Отклик очереди выпуклый, и продолженная секущая '
        + 'систематически обещает ЛУЧШЕЕ, чем даст движок. Нужен ответ — расширь сетку и посчитай.',
    };
  }
  return {
    y,
    kind: 'interpolated',
    outside: [],
    label: 'интерполяция между узлами (линейно по каждой оси). Это АРИФМЕТИКА над посчитанными узлами, '
      + 'а не прогон: на выпуклом участке она завышает, на вогнутом занижает. Нужна точность — добавь уровень.',
  };
}

function nodeIndexOf(axes: number[][], factors: readonly ExpFactor[], paramId: string, v: number): number {
  const d = factors.findIndex((f) => f.paramId === paramId);
  if (d < 0) return -1;
  return axes[d]!.findIndex((x) => near(x, v));
}

/**
 * The full caption of the surface: how it was computed, from how many points,
 * and what the space between them means. Without it the picture reads as "we
 * know this everywhere".
 */
export function surfaceCaption(surface: ExpSurface): string {
  const axesText = surface.factors
    .map((f, d) => `${f.paramId} ∈ [${fmtNum(f.lo)}; ${fmtNum(f.hi)}]`
      + (surface.kind === 'grid' ? ` (${surface.axes[d]?.length ?? f.levels} уровней)` : ''))
    .join(' × ');
  const head = surface.kind === 'grid'
    ? `Сетка ${axesText}: ${surface.points.length} узлов`
    : `Латинский гиперкуб ${axesText}: ${surface.points.length} точек`;
  const cost = `${surface.simulated} прогонов движка`
    + (surface.reused > 0 ? ` (+${surface.reused} точек взято из журнала)` : '');
  const tail = surface.kind === 'grid'
    ? 'В УЗЛАХ — прямой прогон. МЕЖДУ узлами — интерполяция. ЗА сеткой — экстраполяция, и она помечена.'
    : 'Точки покрывают диапазон по каждой оси слоями; регулярной решётки нет — поверхность по ним не строится.';
  return `${head}, R=${surface.cfg.R}, seed=${surface.cfg.seed}, horizon=${surface.cfg.horizon}. ${cost}. `
    + `Отклик: ${surface.metricLabel}. ${tail}`;
}

/**
 * 🔴 THE DENOMINATOR OF THE RESPONSE. If at even one point not everyone got
 * through, the lead-time metric is a SURVIVOR metric, and the surface can
 * improve as the system gets worse. Returns `null` when there is nothing to object to.
 */
export function surfaceDenominatorNote(surface: ExpSurface): string | null {
  const timeMetric = surface.metric === 'leadMean' || surface.metric === 'leadP95';
  const clauses: string[] = [];

  /* (1) EXPLICIT LOSSES: the request dropped out and will never get into `leadTimes`. */
  const lossy = surface.points.filter((p) => lostOf(p.metrics) > 0);
  if (lossy.length > 0) {
    const worst = lossy.reduce((a, b) => (completionShareOf(b.metrics) < completionShareOf(a.metrics) ? b : a));
    clauses.push(
      `⚠ Дошли не все: в ${lossy.length} из ${surface.points.length} точек заявки терялись `
      + `(отказ на входе / ушли не дождавшись / мёртвая очередь). Худшая — `
      + `${pctStrictlyBelow100(completionShareOf(worst.metrics))}: потеряно ${lostOf(worst.metrics)} `
      + `из ${worst.metrics.arrived} вошедших.`,
    );
  }

  /*
   * (2) BUILD-UP. There may be no losses at all and the metric is still a
   * "survivor" one: at ρ>1 requests are not lost, they STAND — and do not get
   * into `leadTimes` because they did not leave. The earlier version caught this
   * by accident (the share went through `completed`), and by the same accident
   * raised the banner on a network without a single loss. Now it is a separate
   * case with its own name.
   */
  const stuck = surface.points.filter((p) => isBackloggedOf(p.metrics));
  if (stuck.length > 0) {
    const worst = stuck.reduce((a, b) => (flowRatioOf(b.metrics) < flowRatioOf(a.metrics) ? b : a));
    clauses.push(
      `⚠ Очередь РОСЛА: в ${stuck.length} из ${surface.points.length} точек вышло заметно меньше, чем вошло `
      + `(худшая — вошло ${worst.metrics.arrived}, вышло ${worst.metrics.completed}, `
      + `осталось внутри ${unaccountedOf(worst.metrics)}). Не вышедшие в отклик не попали вовсе.`,
    );
  }

  if (clauses.length === 0) return null;
  const tail = timeMetric
    ? `«${surface.metricLabel}» считается ПО ДОШЕДШИМ: там, где выбывших больше, поверхность умеет `
      + 'ОПУСКАТЬСЯ от ухудшения системы — самые долгие заявки уходят из знаменателя. Читай вместе с долей дошедших.'
    : 'Знаменатель разный в разных точках — сравнивай с оглядкой на него.';
  return `${clauses.join(' ')} ${tail}`;
}

/* ═══════════════════════ 9. small multiples instead of spaghetti ═══════════════════════ */

export interface SmallMultiplePanel {
  /** values of the fixed factors (2nd and 3rd); for LHS — bin MIDPOINTS */
  fixed: Record<string, number>;
  title: string;
  series: Array<{ x: number; y: number; index: number; kind: SurfaceKind }>;
}

export interface SmallMultiplesView {
  /** the X axis is the FIRST factor of the plan */
  xParam: string;
  xLabel: string;
  yLabel: string;
  panels: SmallMultiplePanel[];
  /**
   * 🔴 A COMMON Y scale for all panels. This is the whole point of the technique:
   * panels with their own scales show identical-looking curves that differ by an
   * order of magnitude — that is spaghetti, merely laid out in cells.
   */
  yDomain: [number, number];
  xDomain: [number, number];
  note: string;
  /**
   * 🔴 WHETHER TO JOIN POINTS WITH SEGMENTS.
   *
   * In a grid the points of a panel differ ONLY in the first factor — a segment
   * between them is interpolation along that axis, and the caption may call it
   * so. In an LHS the points inside a bin also differ along the other axes: a
   * line between them is not a slice of the surface but a zigzag over three
   * coordinates at once. Drawing it would promise a dependence the chart does not have.
   */
  connect: boolean;
  /** how many bins along each of the remaining axes (LHS); for a grid — 0 (no bins) */
  bins: number;
}

/**
 * How many points per panel we consider the readable minimum. Below three a
 * curve stops being a curve; four leaves a margin for uneven filling of bins.
 */
const SM_TARGET_PER_PANEL = 4;

/**
 * 🔴 BINNING FOR LHS — OTHERWISE "SMALL MULTIPLES" DEGENERATE INTO A SCATTER OF SINGLETONS.
 *
 * Live measurement: an LHS plan of 12 points gave 12 panels with ONE point
 * each — twelve empty frames with a lone circle, and the caption below promised
 * "segments between them are interpolation" although there was not a single
 * segment. The cause is the nature of LHS: grouping goes by the VALUE of the
 * second factor, and in a hypercube every value occurs exactly once — by construction.
 *
 * The neighbour (`probeSurface`) honestly REFUSES in this situation. A refusal
 * here would be wasteful: the spread over an LHS is readable if the other axes
 * are grouped into A FEW BINS instead of exact values. Bin boundaries come from
 * the FACTOR's range (`lo`/`hi`), not from observed values: otherwise the same
 * point would change bins depending on which points happened to be in the plan.
 */
export function smallMultipleBins(pointCount: number, restAxes: number): number {
  if (restAxes <= 0) return 0;
  const wanted = Math.max(1, Math.floor(pointCount / SM_TARGET_PER_PANEL));
  return Math.max(1, Math.round(wanted ** (1 / restAxes)));
}

/** Bin index of a value on the factor axis; the edges belong to the outermost bins. */
export function binOf(v: number, f: ExpFactor, bins: number): number {
  if (!(bins > 0) || !Number.isFinite(v)) return 0;
  const span = f.hi - f.lo;
  if (!(span > 0)) return 0;
  return Math.min(bins - 1, Math.max(0, Math.floor(((v - f.lo) / span) * bins)));
}

/**
 * Small multiples: one chart per combination of levels of the SECOND and THIRD
 * factors, the first factor along X, COMMON scales.
 *
 * Why not "spaghetti" (all curves in one set of axes): on three factors with
 * four levels that is 16 lines of one colour in one field — the only thing
 * readable in them is that "there are many lines". Small multiples replace
 * telling colours apart with comparing POSITION, which the eye does without a legend.
 */
export function smallMultiples(surface: ExpSurface): SmallMultiplesView {
  const f0 = surface.factors[0];
  const rest = surface.factors.slice(1);
  const ys = surface.points.map((p) => p.y).filter((y) => Number.isFinite(y));
  const xs = surface.points.map((p) => p.values[f0?.paramId ?? ''] ?? NaN).filter((x) => Number.isFinite(x));
  const yDomain: [number, number] = ys.length > 0 ? [Math.min(...ys), Math.max(...ys)] : [0, 1];
  const xDomain: [number, number] = xs.length > 0 ? [Math.min(...xs), Math.max(...xs)] : [0, 1];

  /*
   * A grid is grouped by the EXACT level value — it repeats in every panel by
   * construction. An LHS is grouped by BINS (see `smallMultipleBins`): there are
   * no exact repeats there at all, and grouping by value would give exactly as
   * many panels as points.
   */
  const binned = surface.kind !== 'grid' && rest.length > 0;
  const bins = binned ? smallMultipleBins(surface.points.length, rest.length) : 0;

  const panelsByKey = new Map<string, SmallMultiplePanel>();
  for (const p of surface.points) {
    const fixed: Record<string, number> = {};
    const parts: string[] = [];
    for (const f of rest) {
      const v = p.values[f.paramId] ?? NaN;
      if (binned) {
        const b = binOf(v, f, bins);
        const w = (f.hi - f.lo) / bins;
        // the bin caption is its BOUNDARIES, not "about here": otherwise the panel
        // reads as "the factor is fixed" although it wanders inside
        fixed[f.paramId] = f.lo + w * (b + 0.5);
        parts.push(`${f.paramId} ∈ [${fmtNum(f.lo + w * b)}; ${fmtNum(f.lo + w * (b + 1))}]`);
      } else {
        fixed[f.paramId] = v;
        parts.push(`${f.paramId}=${fmtNum(v)}`);
      }
    }
    const key = parts.join(' · ');
    let panel = panelsByKey.get(key);
    if (!panel) {
      panel = { fixed, title: key === '' ? 'все точки' : key, series: [] };
      panelsByKey.set(key, panel);
    }
    panel.series.push({
      x: p.values[f0?.paramId ?? ''] ?? NaN,
      y: p.y,
      index: p.index,
      // every drawn point is a NODE: a line between them is interpolation,
      // and the caption must say so, otherwise the chart reads as continuous knowledge
      kind: 'node',
    });
    panel.series.sort((a, b) => a.x - b.x);
  }

  const panels = [...panelsByKey.values()].sort((a, b) => {
    for (const f of rest) {
      const d = (a.fixed[f.paramId] ?? 0) - (b.fixed[f.paramId] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  });

  /*
   * Points may be joined with segments only when the points of a panel differ in
   * EXACTLY the first factor. For a grid this holds by construction; for a
   * one-axis LHS too (there are no other axes); for an LHS with bins it does not.
   */
  const connect = !binned;
  const solo = panels.filter((p) => p.series.length < 2).length;
  const noteTail = connect
    ? 'Точки — прогоны движка, отрезки между ними — интерполяция, а не измерения.'
    : `Точки — прогоны движка. Отрезков НЕТ намеренно: план — латинский гиперкуб, `
      + `внутри панели точки отличаются не только «${f0?.paramId ?? ''}», но и остальными осями `
      + `(они сгруппированы в ${bins} ${bins === 1 ? 'корзину' : 'корзины'} по диапазону, а не зафиксированы). `
      + 'Линия здесь обещала бы срез поверхности, которого нет.';
  const soloNote = solo > 0
    ? ` В ${solo} ${solo === 1 ? 'панели' : 'панелях'} осталось меньше двух точек — на них смотреть нечего, добавь точек в план.`
    : '';

  return {
    xParam: f0?.paramId ?? '',
    xLabel: f0?.paramId ?? '',
    yLabel: surface.metricLabel,
    panels,
    yDomain,
    xDomain,
    connect,
    bins,
    note: `Панелей ${panels.length}, шкалы ОБЩИЕ (Y: ${fmtNum(yDomain[0])}…${fmtNum(yDomain[1])}). `
      + noteTail + soloNote,
  };
}

/* ═══════════════════════ 10. reading the journal ═══════════════════════ */

export interface JournalRow {
  key: string;
  short: string;
  netHash: string;
  runHash: string;
  engineVersion: string;
  stale: boolean;
  ts: number;
  label: string;
  seed: number;
  R: number;
  horizon: number;
  y: number;
  /** share that got through, computed FROM LOSSES (see `completionShareOf`): never above 100 % */
  completionShare: number;
  /** flow balance left/entered — a separate quantity so that it is not confused with the share */
  flowRatio: number;
  /** explicitly lost in the window (count) — the share's denominator is read together with it */
  lost: number;
  arrived: number;
  /** the queue was growing: noticeably fewer left than entered (see `isBackloggedOf`) */
  backlogged: boolean;
}

/** Journal rows for the table. `metric` — which response to show as a column. */
export function journalRows(
  records: readonly ExperimentRecord[],
  metric: SensMetricId,
  engineVersion = ENGINE_VERSION,
): JournalRow[] {
  return records.map((r) => ({
    key: r.key,
    // a short form for the eye: 8 hex characters out of 16 — enough to
    // TELL rows APART on screen; comparison always uses the FULL key
    short: r.runHash.slice(0, 8),
    netHash: r.netHash,
    runHash: r.runHash,
    engineVersion: r.engineVersion,
    stale: r.engineVersion !== engineVersion,
    ts: r.ts,
    label: r.label ?? (r.factors !== undefined
      ? Object.keys(r.factors).sort().map((k) => `${k}=${fmtNum(r.factors![k]!)}`).join(' · ')
      : 'одиночный прогон'),
    seed: r.meta.seed,
    R: r.meta.replications,
    horizon: r.meta.horizon,
    y: pickMetric(r.metrics, metric),
    /*
     * 🔴 COMPUTE FROM THE COUNTERS, DO NOT READ THE STORED SHARE.
     *
     * The journal is now loaded from disk, and it holds rows written with the
     * EARLIER formula `completed/arrived` — the one that printed 100.1 %. Trusting
     * the stored derived field would bring the defect back to the screen through
     * hydration. The raw counters are always in the record, and the share is
     * recomputed from them — the same way for old and new rows.
     */
    completionShare: completionShareOf(r.metrics),
    flowRatio: flowRatioOf(r.metrics),
    lost: lostOf(r.metrics),
    arrived: r.metrics.arrived,
    backlogged: isBackloggedOf(r.metrics),
  }));
}

/**
 * A demo scene: a network whose response is CONVEX in λ (Wq ~ ρ/(1−ρ)).
 * It is needed precisely so that the difference "node / interpolation /
 * extrapolation" is VISIBLE as a number rather than degenerate (on a linear
 * response interpolation is exact, and the test "extrapolation is flagged"
 * would prove nothing).
 */
export function convexScene(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

export type { SensParam, SensMetricId };
