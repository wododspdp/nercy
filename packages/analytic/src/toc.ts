/**
 * Theory of Constraints as a DECISION-MAKING MODE (core, no UI).
 *
 * ToC in this project is not a separate piece of math but a change of lens: the
 * system is not a set of independent functions but a CHAIN, and its output is set
 * by the weakest link. If node A digests 1000 requests/min and the next node B
 * falls over at 50, speeding up A buys nothing — except growing work in process
 * in front of B.
 *
 * Here that claim is turned from a slogan into a computable procedure. Each of
 * Goldratt's five focusing steps is a function that returns a NUMBER, not advice:
 *
 *   1. identifyConstraint  — where the chain breaks (and do not confuse a station with the market);
 *   2. exploitConstraint   — exploit the constraint without buying capacity;
 *   3. subordinateRelease  — subordinate release to the pace of the constraint (rope);
 *   4. elevateConstraint   — elevate and see where the constraint migrated;
 *   5. inertiaCheck        — the cost of the policy staying with the old bottleneck.
 *
 * MODEL BOUNDARY, stated out loud. The fluid model of the line here is
 * DETERMINISTIC: no variability, no Kingman queues. That is deliberate — it
 * answers exactly one question ("how much does the system output and where does
 * WIP pile up"), and answers it exactly. The second question — "how long does a
 * request spend in the system" — is not for this model: when a non-bottleneck is
 * subordinated exactly to the drum pace its ρ→1, and by Kingman the waiting time
 * explodes although output does not change by a single unit.
 * That is why `bufferProtection` computes protective capacity separately: a chain
 * without protective capacity delivers its rated output only until the first
 * disruption.
 *
 * Project invariant: numbers are computed by analytic, not by an LLM. The LP part
 * relies on the existing `lp.ts` core (simplex with Bland's rule + duality) —
 * there is no solver of its own here.
 */

import { simplexMax, type LpResult } from './lp.js';

// ─────────────────────────────────────────────────────────────────────────────
// 1. The system as a chain
// ─────────────────────────────────────────────────────────────────────────────

/** A station of a serial line. */
export interface TocStation {
  id: string;
  /** number of parallel servers c_i (≥ 1, not necessarily an integer — it is capacity) */
  servers: number;
  /** rate of ONE server μ_i, units/h */
  rate: number;
  /**
   * visit ratio v_i — how many times one unit of product passes through the station.
   * Rework and returns live here. ToC trap #2: the "slowest station" is the one with
   * a small μ; the CONSTRAINT is the one with a small `c·μ/v`. These are different
   * stations.
   */
  visits?: number;
  /** share of time the station is actually available (changeovers, lunches, breakdowns) */
  availability?: number;
  /** share of good units at the station output; scrap is cut off right after it */
  yield?: number;
}

export interface TocSystem {
  /** stations in flow order: 0 → 1 → … → n−1 */
  stations: readonly TocStation[];
  /**
   * market demand, units of good output/h. It is a FULL-FLEDGED constraint of the
   * chain: if it is below the capacity of every station, buying equipment gives zero.
   */
  demand: number;
}

function num(v: number | undefined, dflt: number): number {
  return v === undefined ? dflt : v;
}

function checkStation(st: TocStation, i: number): void {
  const where = `станция ${i} (${st.id})`;
  if (!(st.servers > 0) || !Number.isFinite(st.servers)) throw new Error(`toc: ${where}: servers должно быть > 0`);
  if (!(st.rate > 0) || !Number.isFinite(st.rate)) throw new Error(`toc: ${where}: rate должно быть > 0`);
  const v = num(st.visits, 1);
  if (!(v > 0) || !Number.isFinite(v)) throw new Error(`toc: ${where}: visits должно быть > 0`);
  const a = num(st.availability, 1);
  if (!(a > 0) || a > 1) throw new Error(`toc: ${where}: availability должно быть в (0, 1]`);
  const y = num(st.yield, 1);
  if (!(y > 0) || y > 1) throw new Error(`toc: ${where}: yield должно быть в (0, 1]`);
}

export function checkSystem(sys: TocSystem): void {
  if (sys.stations.length === 0) throw new Error('toc: в цепи должна быть хотя бы одна станция');
  sys.stations.forEach(checkStation);
  if (!(sys.demand > 0) || !Number.isFinite(sys.demand)) throw new Error('toc: demand должен быть > 0 и конечен');
}

/**
 * "Raw" capacity of a station — how many units it can PASS through itself per
 * hour given repeat visits and availability: `c·μ·A / v`.
 * Yield is not included: part of what passes will turn out to be scrap.
 */
export function rawCapacity(st: TocStation): number {
  return (st.servers * st.rate * num(st.availability, 1)) / num(st.visits, 1);
}

/**
 * Capacity of every station IN UNITS OF GOOD OUTPUT OF THE WHOLE CHAIN.
 *
 * For one good unit to appear at the end of the line, station j must pass
 * `1 / Π_{k≥j} y_k` units — downstream scrap devalues its work after the fact.
 * Hence `capacity_j = rawCapacity_j · Π_{k=j..n−1} y_k`.
 */
export function systemCapacities(stations: readonly TocStation[]): number[] {
  const n = stations.length;
  const out = new Array<number>(n).fill(0);
  let suffix = 1;
  for (let j = n - 1; j >= 0; j--) {
    suffix *= num(stations[j]!.yield, 1);
    out[j] = rawCapacity(stations[j]!) * suffix;
  }
  return out;
}

/** Product of all yields — release exceeds good output by this factor. */
export function totalYield(stations: readonly TocStation[]): number {
  return stations.reduce((acc, st) => acc * num(st.yield, 1), 1);
}

export interface ConstraintReport {
  /** 'market' — capacity is sufficient, demand is the limit; 'station' — a link breaks */
  kind: 'market' | 'station';
  /** the weakest station (always filled, even when the market is the limit) */
  stationIndex: number;
  stationId: string;
  /** maximum achievable system output: `min(demand, min_j capacity_j)` */
  thMax: number;
  /** station capacities in units of good system output */
  capacities: number[];
  /** load ρ_j = demand / capacity_j; ρ > 1 — the station physically cannot carry the demand */
  loads: number[];
  /** gap between the first and the second ρ — anti-gaming for the task generator (≥ 0.1 required) */
  gap: number;
  /** the station that becomes the next constraint */
  nextStationIndex: number;
  /** the limit the system hits after the current constraint is elevated */
  nextLimit: number;
}

/**
 * STEP 1 — IDENTIFY THE CONSTRAINT.
 *
 * Two traps closed here by a number:
 * · the constraint may be the MARKET — then `kind:'market'`, and any capacity
 *   purchase gives exactly zero output gain (checked by a test);
 * · the "slowest station" ≠ the bottleneck: `c·μ·A/v` is compared, not bare μ.
 */
export function identifyConstraint(sys: TocSystem): ConstraintReport {
  checkSystem(sys);
  const caps = systemCapacities(sys.stations);
  let idx = 0;
  for (let j = 1; j < caps.length; j++) if (caps[j]! < caps[idx]!) idx = j;

  // the second weakest — what we hit after elevating the current one
  let nextIdx = -1;
  for (let j = 0; j < caps.length; j++) {
    if (j === idx) continue;
    if (nextIdx === -1 || caps[j]! < caps[nextIdx]!) nextIdx = j;
  }
  const nextCap = nextIdx === -1 ? Number.POSITIVE_INFINITY : caps[nextIdx]!;

  const minCap = caps[idx]!;
  const loads = caps.map((c) => sys.demand / c);
  const sorted = [...loads].sort((a, b) => b - a);
  const gap = sorted.length > 1 ? sorted[0]! - sorted[1]! : Number.POSITIVE_INFINITY;

  return {
    kind: minCap < sys.demand ? 'station' : 'market',
    stationIndex: idx,
    stationId: sys.stations[idx]!.id,
    thMax: Math.min(sys.demand, minCap),
    capacities: caps,
    loads,
    gap,
    nextStationIndex: nextIdx,
    nextLimit: Math.min(sys.demand, nextCap),
  };
}

/** Achievable system output — the same `min(demand, min capacity)`, in short. */
export function throughput(sys: TocSystem): number {
  checkSystem(sys);
  return Math.min(sys.demand, Math.min(...systemCapacities(sys.stations)));
}

/** A new system with a changed station (pure function, the input is not mutated). */
export function withStation(sys: TocSystem, index: number, patch: Partial<TocStation>): TocSystem {
  if (index < 0 || index >= sys.stations.length) throw new Error(`toc: нет станции с индексом ${index}`);
  const stations = sys.stations.map((st, i) => (i === index ? { ...st, ...patch } : st));
  return { ...sys, stations };
}

/** Multiply a station's capacity by a factor (buying/removing equipment). */
export function scaleStation(sys: TocSystem, index: number, factor: number): TocSystem {
  if (!(factor > 0) || !Number.isFinite(factor)) throw new Error('toc: factor должен быть > 0 и конечен');
  return withStation(sys, index, { servers: sys.stations[index]!.servers * factor });
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Fluid model of the line: what release does
// ─────────────────────────────────────────────────────────────────────────────

export interface FluidStationFlow {
  id: string;
  /** arrives at the station, units/h */
  arrivalRate: number;
  /** actually processed: `min(arrival, rawCapacity)` */
  processRate: number;
  /** leaves as good: `processRate · yield` */
  goodOutRate: number;
  /** WIP growth rate IN FRONT of the station, units/h (arrival minus processing) */
  wipGrowthRate: number;
  /** station utilization, `processRate / rawCapacity` */
  utilization: number;
  /** the station is starved — less work than it can consume */
  starved: boolean;
}

export interface FluidLineResult {
  /** release rate of RAW MATERIAL into the line, units/h */
  releaseRate: number;
  /** good system output, units/h */
  outputRate: number;
  /**
   * Total inventory accumulation rate, units/h. Identically equal to
   * `releaseRate − outputRate` at yield = 1 — what was released and did not come
   * out does not vanish.
   */
  wipGrowthRate: number;
  /**
   * Raw material that has not even entered the line (piles up IN FRONT of the
   * first station). Not shop-floor WIP yet, but already frozen money.
   */
  backlogGrowthRate: number;
  /**
   * WIP INSIDE the line — what has been released and is stuck between stations.
   * This is the quantity that grows when a non-bottleneck is sped up: material
   * moves from the yard to the floor, turning from raw material into work in
   * process, while output does not move by a single unit. Total inventory does not
   * change — so THIS number must be measured, not "all WIP".
   */
  inProcessGrowthRate: number;
  horizon: number;
  totalOutput: number;
  /** all inventory accumulated by the end of the horizon (starting from an empty line; growth is linear) */
  wipAtHorizon: number;
  /** of which — WIP inside the line */
  inProcessAtHorizon: number;
  perStation: FluidStationFlow[];
}

/**
 * Deterministic fluid model of a serial line.
 *
 * This recursion is what makes the ToC aphorism computable: the flow is capped
 * by every station at its capacity, and the difference "arrived minus processed"
 * does not vanish — it becomes WIP. System output cannot exceed the narrowest
 * place no matter how much is loaded at the input; all the excess turns into
 * inventory.
 */
export function fluidLine(sys: TocSystem, releaseRate: number, horizon = 1): FluidLineResult {
  checkSystem(sys);
  if (!(releaseRate >= 0) || !Number.isFinite(releaseRate)) throw new Error('toc: releaseRate должен быть конечным и ≥ 0');
  if (!(horizon > 0) || !Number.isFinite(horizon)) throw new Error('toc: horizon должен быть > 0 и конечен');

  const perStation: FluidStationFlow[] = [];
  let flow = releaseRate;
  let wipGrowthRate = 0;
  let inProcessGrowthRate = 0;
  let first = true;

  for (const st of sys.stations) {
    const raw = rawCapacity(st);
    const arrivalRate = flow;
    const processRate = Math.min(arrivalRate, raw);
    const goodOutRate = processRate * num(st.yield, 1);
    const growth = arrivalRate - processRate;
    wipGrowthRate += growth;
    if (!first) inProcessGrowthRate += growth;
    first = false;
    perStation.push({
      id: st.id,
      arrivalRate,
      processRate,
      goodOutRate,
      wipGrowthRate: growth,
      utilization: processRate / raw,
      starved: processRate < raw - 1e-12,
    });
    flow = goodOutRate;
  }

  return {
    releaseRate,
    outputRate: flow,
    wipGrowthRate,
    backlogGrowthRate: perStation[0]!.wipGrowthRate,
    inProcessGrowthRate,
    horizon,
    totalOutput: flow * horizon,
    wipAtHorizon: wipGrowthRate * horizon,
    inProcessAtHorizon: inProcessGrowthRate * horizon,
    perStation,
  };
}

/**
 * The "rope" release rate: exactly enough raw material for the drum not to
 * starve and for no unit to queue. With yield = 1 it is simply `thMax`.
 */
export function ropeReleaseRate(sys: TocSystem): number {
  return throughput(sys) / totalYield(sys.stations);
}

/** The "push" release rate: load everything the market asks for. */
export function pushReleaseRate(sys: TocSystem): number {
  checkSystem(sys);
  return sys.demand / totalYield(sys.stations);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. The five focusing steps — as functions
// ─────────────────────────────────────────────────────────────────────────────

export interface ExploitResult {
  /** the station the exploit was applied to */
  stationIndex: number;
  /** whether it was the constraint — if not, the gain must be zero */
  wasConstraint: boolean;
  thBefore: number;
  thAfter: number;
  gain: number;
  system: TocSystem;
}

/**
 * STEP 2 — EXPLOIT THE CONSTRAINT: raise availability and yield where the chain
 * breaks WITHOUT buying capacity. Remove changeovers from the bottleneck, do not
 * all go to lunch at once, do not feed it known scrap.
 *
 * The checkable number: the very same exploit applied to a non-bottleneck gives
 * `gain = 0`. This is "an hour saved at a non-bottleneck is a mirage", as a
 * measurement.
 */
export function exploitConstraint(
  sys: TocSystem,
  patch: { availability?: number; yield?: number },
  stationIndex?: number,
): ExploitResult {
  const before = identifyConstraint(sys);
  const idx = stationIndex === undefined ? before.stationIndex : stationIndex;
  if (idx < 0 || idx >= sys.stations.length) throw new Error(`toc: нет станции с индексом ${idx}`);
  const next: Partial<TocStation> = {};
  if (patch.availability !== undefined) next.availability = patch.availability;
  if (patch.yield !== undefined) next.yield = patch.yield;
  const system = withStation(sys, idx, next);
  checkSystem(system);
  const thAfter = throughput(system);
  return {
    stationIndex: idx,
    wasConstraint: idx === before.stationIndex && before.kind === 'station',
    thBefore: before.thMax,
    thAfter,
    gain: thAfter - before.thMax,
    system,
  };
}

export interface SubordinateResult {
  /** the drum — the pace of the constraint */
  drumRate: number;
  push: FluidLineResult;
  rope: FluidLineResult;
  /** how much output unconstrained release BOUGHT (must be 0) */
  outputGain: number;
  /** all inventory accumulated by push release above the rope by the end of the horizon */
  wipPenalty: number;
  /** of which — WIP actually sitting between the stations on the floor */
  inProcessPenalty: number;
}

/**
 * STEP 3 — SUBORDINATE: release rate = drum rate.
 *
 * The measurement this step exists for: `outputGain = 0` with `wipPenalty > 0`.
 * Push release does not buy a single extra unit of output — it buys work in
 * process. The intuition "load every station to the full" costs exactly
 * `wipPenalty` and yields nothing.
 */
export function subordinateRelease(sys: TocSystem, horizon = 1, pushRate?: number): SubordinateResult {
  const drumRate = throughput(sys);
  const push = fluidLine(sys, pushRate === undefined ? pushReleaseRate(sys) : pushRate, horizon);
  const rope = fluidLine(sys, ropeReleaseRate(sys), horizon);
  return {
    drumRate,
    push,
    rope,
    outputGain: push.totalOutput - rope.totalOutput,
    wipPenalty: push.wipAtHorizon - rope.wipAtHorizon,
    inProcessPenalty: push.inProcessAtHorizon - rope.inProcessAtHorizon,
  };
}

export interface ElevateResult {
  stationIndex: number;
  factor: number;
  thBefore: number;
  thAfter: number;
  gain: number;
  /** whether the constraint migrated to another station (or to the market) */
  migrated: boolean;
  /** the factor at which the constraint migrates: `nextLimit / capacity` */
  migrationFactor: number;
  /** capacity bought BEYOND the migration point that gave nothing, units/h */
  wastedCapacity: number;
  system: TocSystem;
  after: ConstraintReport;
}

/**
 * STEP 4 — ELEVATE: buy capacity for the constraint.
 *
 * The boundary of the step is here too: output gain is linear ONLY up to
 * `migrationFactor`; beyond it the constraint migrates and every further unit of
 * capacity bought goes into `wastedCapacity`. The closed form of the migration
 * point is `nextLimit/capacity`, and a test checks it against the numerically
 * found kink.
 */
export function elevateConstraint(sys: TocSystem, factor: number, stationIndex?: number): ElevateResult {
  const before = identifyConstraint(sys);
  const idx = stationIndex === undefined ? before.stationIndex : stationIndex;
  const system = scaleStation(sys, idx, factor);
  const after = identifyConstraint(system);
  const cap = before.capacities[idx]!;
  const nextLimit = idx === before.stationIndex ? before.nextLimit : Math.min(sys.demand, before.capacities[before.stationIndex]!);
  const migrationFactor = nextLimit / cap;
  const wasted = factor > migrationFactor ? cap * (factor - migrationFactor) : 0;
  return {
    stationIndex: idx,
    factor,
    thBefore: before.thMax,
    thAfter: after.thMax,
    gain: after.thMax - before.thMax,
    migrated: after.stationIndex !== before.stationIndex || after.kind !== before.kind,
    migrationFactor,
    wastedCapacity: wasted,
    system,
    after,
  };
}

export interface InertiaResult {
  /** the rope rate left over from the OLD constraint */
  staleDrumRate: number;
  /** what the system can output AFTER elevation */
  achievable: number;
  /** how much output the unchanged policy eats */
  loss: number;
  /** share of the bought gain lost to inertia (0..1) */
  lossShare: number;
  /** WIP the old policy will accumulate (zero: the rope is short) */
  wipUnderStalePolicy: number;
  elevate: ElevateResult;
}

/**
 * STEP 5 — DO NOT LET INERTIA BECOME THE NEW CONSTRAINT.
 *
 * The most underrated step: capacity is bought, but the rope is still tied to
 * the old drum — and output does not move. `lossShare = 1` means the whole
 * purchase was paid for and not received; the constraint is now the policy, not
 * the hardware.
 */
export function inertiaCheck(sys: TocSystem, factor: number, horizon = 1, stationIndex?: number): InertiaResult {
  const elevate = elevateConstraint(sys, factor, stationIndex);
  const staleDrumRate = elevate.thBefore;
  const stale = fluidLine(elevate.system, staleDrumRate / totalYield(elevate.system.stations), horizon);
  const loss = elevate.thAfter - stale.outputRate;
  return {
    staleDrumRate,
    achievable: elevate.thAfter,
    loss,
    lossShare: elevate.gain > 0 ? loss / elevate.gain : 0,
    wipUnderStalePolicy: stale.wipAtHorizon,
    elevate,
  };
}

export interface FocusingPlan {
  /** step 2 */
  exploit?: { availability?: number; yield?: number };
  /** step 4 */
  elevateFactor?: number;
  horizon?: number;
  pushRate?: number;
}

export interface FiveStepsTrace {
  identify: ConstraintReport;
  exploit: ExploitResult | null;
  subordinate: SubordinateResult;
  elevate: ElevateResult | null;
  inertia: InertiaResult | null;
  /** final output after the executed steps */
  thFinal: number;
}

/** The five steps in one run — what the UI plugs in as a single route. */
export function fiveFocusingSteps(sys: TocSystem, plan: FocusingPlan = {}): FiveStepsTrace {
  const horizon = plan.horizon ?? 1;
  const identify = identifyConstraint(sys);
  const exploit = plan.exploit ? exploitConstraint(sys, plan.exploit) : null;
  const afterExploit = exploit ? exploit.system : sys;
  const subordinate = subordinateRelease(afterExploit, horizon, plan.pushRate);
  const elevate = plan.elevateFactor === undefined ? null : elevateConstraint(afterExploit, plan.elevateFactor);
  const inertia = plan.elevateFactor === undefined ? null : inertiaCheck(afterExploit, plan.elevateFactor, horizon);
  return {
    identify,
    exploit,
    subordinate,
    elevate,
    inertia,
    thFinal: elevate ? elevate.thAfter : throughput(afterExploit),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Drum-Buffer-Rope: what the buffer pays with and why protective capacity is needed
// ─────────────────────────────────────────────────────────────────────────────

export interface SpeedUpEffect {
  stationIndex: number;
  factor: number;
  isConstraint: boolean;
  /** the station is upstream of the constraint */
  upstream: boolean;
  thBefore: number;
  thAfter: number;
  /** OUTPUT gain — must be 0 for a non-bottleneck */
  thGain: number;
  wipBefore: number;
  wipAfter: number;
  /**
   * Gain in TOTAL inventory. At a fixed release rate it is identically ZERO:
   * `inventory = release − output`, and since output did not change, neither did
   * the sum. That is not a justification for the speed-up but the reason to measure
   * the next field.
   */
  wipGain: number;
  inProcessBefore: number;
  inProcessAfter: number;
  /**
   * Gain in WIP INSIDE the line — must be > 0 for a non-bottleneck UPSTREAM:
   * raw material turns into work in process in front of the bottleneck, and into
   * nothing else. For a non-bottleneck DOWNSTREAM it is 0 — nothing changes there.
   */
  inProcessGain: number;
}

/**
 * Speeding up one station under unchanged (push) release.
 *
 * Three outcomes, all computable:
 * · the constraint was sped up → output grows;
 * · a non-bottleneck UPSTREAM of the constraint → output does not change, WIP piles up faster;
 * · a non-bottleneck DOWNSTREAM of the constraint → nothing changes at all, it just
 *   starves more.
 */
export function speedUpEffect(
  sys: TocSystem,
  stationIndex: number,
  factor: number,
  horizon = 1,
  pushRate?: number,
): SpeedUpEffect {
  const before = identifyConstraint(sys);
  const rate = pushRate === undefined ? pushReleaseRate(sys) : pushRate;
  const baseFlow = fluidLine(sys, rate, horizon);
  const after = scaleStation(sys, stationIndex, factor);
  const afterFlow = fluidLine(after, rate, horizon);
  return {
    stationIndex,
    factor,
    isConstraint: stationIndex === before.stationIndex && before.kind === 'station',
    upstream: stationIndex < before.stationIndex,
    thBefore: baseFlow.outputRate,
    thAfter: afterFlow.outputRate,
    thGain: afterFlow.outputRate - baseFlow.outputRate,
    wipBefore: baseFlow.wipAtHorizon,
    wipAfter: afterFlow.wipAtHorizon,
    wipGain: afterFlow.wipAtHorizon - baseFlow.wipAtHorizon,
    inProcessBefore: baseFlow.inProcessAtHorizon,
    inProcessAfter: afterFlow.inProcessAtHorizon,
    inProcessGain: afterFlow.inProcessAtHorizon - baseFlow.inProcessAtHorizon,
  };
}

export interface BufferParams {
  /** drum (constraint) rate, units/h */
  drumRate: number;
  /** buffer in front of the constraint, UNITS of work */
  bufferUnits: number;
  /** capacity of the feeding part of the line, units/h */
  upstreamCapacity: number;
  /** duration of the upstream stoppage, h */
  disruptionHours: number;
}

export interface BufferReport {
  /** buffer measured in TIME: `bufferUnits / drumRate` — the only honest measure */
  bufferHours: number;
  /** how many hours the drum stays starved */
  starvationHours: number;
  /** lost output = lost output of the WHOLE system, units */
  lostOutput: number;
  protectedFully: boolean;
  /** minimum buffer that fully covers the disruption */
  minBufferUnits: number;
  /** how much of the buffer was consumed */
  consumedUnits: number;
  /** protective capacity `upstream − drum`: without it the buffer NEVER recovers */
  protectiveCapacity: number;
  /** buffer refill time; Infinity if there is no protective capacity */
  refillHours: number;
}

/**
 * The buffer protects the constraint from starvation — but ONLY in time, and
 * only if there is protective capacity.
 *
 * Two halves of the lesson, both as numbers:
 * 1. the buffer is measured in drum hours, not pieces: `bufferHours = units/drumRate`;
 *    a longer disruption means part of the output is lost for good (an hour lost
 *    at the constraint is an hour lost by the system);
 * 2. if the feeding part was "subordinated" exactly to the drum pace
 *    (`upstream = drum`), protective capacity is zero and `refillHours = Infinity`:
 *    a buffer spent once never recovers, and the next disruption meets a bare
 *    constraint. This is exactly why subordination is NOT "cut all excess to zero".
 */
export function bufferProtection(p: BufferParams): BufferReport {
  if (!(p.drumRate > 0) || !Number.isFinite(p.drumRate)) throw new Error('toc: drumRate должен быть > 0');
  if (!(p.bufferUnits >= 0) || !Number.isFinite(p.bufferUnits)) throw new Error('toc: bufferUnits должен быть ≥ 0');
  if (!(p.disruptionHours >= 0) || !Number.isFinite(p.disruptionHours)) throw new Error('toc: disruptionHours должен быть ≥ 0');
  if (!(p.upstreamCapacity > 0) || !Number.isFinite(p.upstreamCapacity)) throw new Error('toc: upstreamCapacity должен быть > 0');

  const bufferHours = p.bufferUnits / p.drumRate;
  const starvationHours = Math.max(0, p.disruptionHours - bufferHours);
  const consumedUnits = Math.min(p.bufferUnits, p.drumRate * p.disruptionHours);
  const protectiveCapacity = p.upstreamCapacity - p.drumRate;
  return {
    bufferHours,
    starvationHours,
    lostOutput: p.drumRate * starvationHours,
    protectedFully: starvationHours <= 0,
    minBufferUnits: p.drumRate * p.disruptionHours,
    consumedUnits,
    protectiveCapacity,
    refillHours: protectiveCapacity > 0 ? consumedUnits / protectiveCapacity : Number.POSITIVE_INFINITY,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Product mix: where the ToC heuristic breaks
// ─────────────────────────────────────────────────────────────────────────────

export interface MixProduct {
  id: string;
  /** throughput per unit: price − totally variable costs (T) */
  throughputPerUnit: number;
  /** consumption of EACH resource per unit, in units of the resource's capacity */
  usage: readonly number[];
  /** market demand, units */
  demand: number;
}

export interface MixResource {
  id: string;
  /** available capacity per period */
  capacity: number;
}

export interface MixPlan {
  x: number[];
  /** Σ T_j·x_j — operating expense is NOT subtracted (this is throughput, not profit) */
  throughput: number;
  resourceUsed: number[];
  feasible: boolean;
  violations: string[];
}

function checkMix(products: readonly MixProduct[], resources: readonly MixResource[]): void {
  if (products.length === 0) throw new Error('toc: нужен хотя бы один продукт');
  if (resources.length === 0) throw new Error('toc: нужен хотя бы один ресурс');
  for (const p of products) {
    if (p.usage.length !== resources.length) throw new Error(`toc: у продукта ${p.id} usage не совпадает по длине с ресурсами`);
    if (!(p.demand >= 0) || !Number.isFinite(p.demand)) throw new Error(`toc: у продукта ${p.id} спрос должен быть конечным и ≥ 0`);
    if (!Number.isFinite(p.throughputPerUnit)) throw new Error(`toc: у продукта ${p.id} throughputPerUnit не конечен`);
    for (const u of p.usage) if (!(u >= 0) || !Number.isFinite(u)) throw new Error(`toc: у продукта ${p.id} usage должен быть конечным и ≥ 0`);
  }
  for (const r of resources) {
    if (!(r.capacity >= 0) || !Number.isFinite(r.capacity)) throw new Error(`toc: у ресурса ${r.id} мощность должна быть конечной и ≥ 0`);
  }
}

/**
 * Plan feasibility check — anti-gaming for the mechanic.
 * An unprofitable order cannot be "dumped" below zero and neither capacity nor
 * demand may be exceeded: a plan that violates this is fiction, not a plan.
 */
export function evaluateMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  x: readonly number[],
  tol = 1e-7,
): MixPlan {
  checkMix(products, resources);
  if (x.length !== products.length) throw new Error('toc: длина плана не совпадает с числом продуктов');
  const violations: string[] = [];
  const resourceUsed = resources.map((_, i) => products.reduce((acc, p, j) => acc + p.usage[i]! * x[j]!, 0));
  resources.forEach((r, i) => {
    if (resourceUsed[i]! > r.capacity + tol) violations.push(`ресурс ${r.id}: ${resourceUsed[i]!.toFixed(4)} > ${r.capacity}`);
  });
  products.forEach((p, j) => {
    if (x[j]! < -tol) violations.push(`${p.id}: отрицательный выпуск ${x[j]}`);
    if (x[j]! > p.demand + tol) violations.push(`${p.id}: выпуск ${x[j]} выше спроса ${p.demand}`);
  });
  return {
    x: [...x],
    throughput: products.reduce((acc, p, j) => acc + p.throughputPerUnit * x[j]!, 0),
    resourceUsed,
    feasible: violations.length === 0,
    violations,
  };
}

/** Resource load at FULL demand satisfaction: `Σ a_ij·d_j / b_i`. */
export function resourceLoads(products: readonly MixProduct[], resources: readonly MixResource[]): number[] {
  checkMix(products, resources);
  return resources.map((r, i) => {
    const need = products.reduce((acc, p) => acc + p.usage[i]! * p.demand, 0);
    return r.capacity > 0 ? need / r.capacity : Number.POSITIVE_INFINITY;
  });
}

export interface HeuristicMix extends MixPlan {
  /** the resource designated as the CONSTRAINT (by maximum load or forced) */
  constraintIndex: number;
  constraintForced: boolean;
  loads: number[];
  /** T/CU for the designated constraint; Infinity for products that do not consume it */
  ratios: number[];
  /** the order in which the heuristic picked products */
  order: number[];
}

/**
 * The classic ToC rule: designate ONE constraint and pick products in descending
 * order of "throughput per unit of constraint time" `T_j / a_{c,j}` (T/CU).
 *
 * The rule is provably OPTIMAL when there is exactly one binding constraint: it
 * is precisely the greedy algorithm for the fractional knapsack. Luebbe & Finch
 * (IJPR 30(6):1471–1478, 1992) showed that ToC and LP coincide ON THEIR EXAMPLES —
 * that is not a general theorem: the Discussion in IJPR 38(6) says outright
 * "these are not conclusions that can be generalized". So they must not be cited
 * as a proof of equivalence either. With two or more binding constraints the rule
 * is suboptimal: see Plenert, EJOR 70(1):126–133, 1993 (paper not read
 * first-hand), and inside the project it is a MEASUREMENT — `compareMix` sets
 * `tocHeuristicMix` against `simplexMax` and shows the gap. Luebbe & Finch must
 * NOT be cited as the source of suboptimality.
 *
 * The implementation does not cheat in its own favour: the plan is checked
 * against ALL resources, so the heuristic always returns a FEASIBLE plan — the
 * comparison with LP is fair.
 */
export function tocHeuristicMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  forcedConstraint?: number,
): HeuristicMix {
  checkMix(products, resources);
  const loads = resourceLoads(products, resources);
  let cIdx = 0;
  for (let i = 1; i < loads.length; i++) if (loads[i]! > loads[cIdx]!) cIdx = i;
  if (forcedConstraint !== undefined) {
    if (forcedConstraint < 0 || forcedConstraint >= resources.length) throw new Error(`toc: нет ресурса с индексом ${forcedConstraint}`);
    cIdx = forcedConstraint;
  }

  const ratios = products.map((p) => (p.usage[cIdx]! > 0 ? p.throughputPerUnit / p.usage[cIdx]! : Number.POSITIVE_INFINITY));
  const order = products.map((_, j) => j).sort((a, b) => (ratios[b]! - ratios[a]!) || (a - b));

  const remaining = resources.map((r) => r.capacity);
  const x = new Array<number>(products.length).fill(0);
  for (const j of order) {
    const p = products[j]!;
    if (p.throughputPerUnit <= 0) continue; // an unprofitable product is not taken at all
    let qty = p.demand;
    for (let i = 0; i < resources.length; i++) {
      if (p.usage[i]! > 0) qty = Math.min(qty, remaining[i]! / p.usage[i]!);
    }
    qty = Math.max(0, qty);
    x[j] = qty;
    for (let i = 0; i < resources.length; i++) remaining[i] = remaining[i]! - p.usage[i]! * qty;
  }

  return { ...evaluateMix(products, resources, x), constraintIndex: cIdx, constraintForced: forcedConstraint !== undefined, loads, ratios, order };
}

export interface BestSingleConstraintMix {
  /** the best result among ALL "designate resource i as the bottleneck" options */
  best: HeuristicMix;
  /** throughput for each designation — shows that the choice does not save it */
  byConstraint: number[];
}

/**
 * The strongest version of the ToC heuristic: try ALL resources as candidate
 * constraints and take the best outcome.
 *
 * Needed to close the objection "the heuristic just picked the wrong bottleneck".
 * If even the best choice of ONE constraint loses to LP, the choice is not the
 * issue — there are several binding constraints, and a one-dimensional priority
 * rule physically cannot express that.
 */
export function bestSingleConstraintMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
): BestSingleConstraintMix {
  checkMix(products, resources);
  const variants = resources.map((_, i) => tocHeuristicMix(products, resources, i));
  let best = variants[0]!;
  for (const v of variants) if (v.throughput > best.throughput) best = v;
  return { best, byConstraint: variants.map((v) => v.throughput) };
}

export interface LpMix extends MixPlan {
  lp: LpResult;
  /** shadow price of each RESOURCE — the price of elevating that bottleneck */
  shadowPrices: number[];
  /** shadow price of the DEMAND constraint of each product */
  demandPrices: number[];
  /** reduced cost of a product: why it did not enter the plan */
  reducedCosts: number[];
}

/**
 * The same mix via LP. Model: `max Σ T_j x_j` subject to `Σ a_ij x_j ≤ b_i`
 * (resources) and `x_j ≤ d_j` (demand), `x ≥ 0`.
 *
 * Reference risk, stated honestly: this is an LP relaxation, the answer may be
 * fractional. The mechanic must declare a flow (units/period), otherwise the
 * integer optimum differs — at small dimension it is found by enumeration, not
 * by rounding.
 */
export function lpMix(products: readonly MixProduct[], resources: readonly MixResource[]): LpMix {
  checkMix(products, resources);
  const n = products.length;
  const c = products.map((p) => p.throughputPerUnit);
  const A: number[][] = [
    ...resources.map((_, i) => products.map((p) => p.usage[i]!)),
    ...products.map((_, j) => Array.from({ length: n }, (_, k) => (k === j ? 1 : 0))),
  ];
  const b = [...resources.map((r) => r.capacity), ...products.map((p) => p.demand)];
  const lp = simplexMax(c, A, b);
  if (lp.status !== 'optimal') {
    return {
      x: new Array<number>(n).fill(0), throughput: NaN, resourceUsed: resources.map(() => NaN),
      feasible: false, violations: [`ЛП вернул статус ${lp.status}`],
      lp, shadowPrices: [], demandPrices: [], reducedCosts: [],
    };
  }
  const plan = evaluateMix(products, resources, lp.x);
  return {
    ...plan,
    lp,
    shadowPrices: resources.map((_, i) => lp.dual[i]!),
    demandPrices: products.map((_, j) => lp.dual[resources.length + j]!),
    reducedCosts: [...lp.reducedCosts],
  };
}

export interface MixComparison {
  heuristic: HeuristicMix;
  lp: LpMix;
  /** how much throughput the heuristic left on the table; always ≥ 0 */
  gap: number;
  gapPct: number;
  heuristicOptimal: boolean;
  /** resources actually binding at the LP optimum */
  bindingResources: number[];
  /** how many resources are overloaded at full demand: 1 — the heuristic is right, ≥2 — in question */
  overloadedResources: number;
}

/**
 * The main function of this section: make the gap between the heuristic and LP
 * COMPUTABLE.
 *
 * Not "ToC is outdated" and not "LP is harder" — but: here are two numbers and
 * the difference between them. With one overloaded resource it is zero, with two
 * it can reach tens of percent.
 */
export function compareMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  forcedConstraint?: number,
  tol = 1e-7,
): MixComparison {
  const heuristic = tocHeuristicMix(products, resources, forcedConstraint);
  const lp = lpMix(products, resources);
  const gap = lp.throughput - heuristic.throughput;
  const loads = heuristic.loads;
  const binding: number[] = [];
  resources.forEach((r, i) => {
    if (Math.abs(lp.resourceUsed[i]! - r.capacity) <= tol && r.capacity > 0) binding.push(i);
  });
  return {
    heuristic,
    lp,
    gap,
    gapPct: lp.throughput > 0 ? (gap / lp.throughput) * 100 : 0,
    heuristicOptimal: Math.abs(gap) <= tol,
    bindingResources: binding,
    overloadedResources: loads.filter((l) => l > 1 + tol).length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Shadow price as the price of elevating the bottleneck + its validity range
// ─────────────────────────────────────────────────────────────────────────────

export interface RhsRange {
  constraint: number;
  /** shadow price y_i from the dual problem */
  shadowPrice: number;
  z: number;
  /** how far b_i can be raised while the price still holds (Infinity — no limit) */
  allowableIncrease: number;
  /** how far b_i can be lowered (bounded above by b_i itself: the class requires b ≥ 0) */
  allowableDecrease: number;
  upper: number;
  lower: number;
  /** marginal rate just BEYOND the upper bound — must be strictly less than y_i */
  rateAbove: number;
  /** marginal rate just BEYOND the lower bound — must be strictly greater than y_i */
  rateBelow: number;
  /** no kink found within `maxDelta` — the price holds "up to the search horizon" */
  increaseCapped: boolean;
  /** the downward search hit `b_i ≥ 0` (canonical class), not a real kink */
  decreaseCapped: boolean;
}

/**
 * The range in which the shadow price HOLDS.
 *
 * A shadow price is the derivative of the optimum with respect to the right-hand
 * side, not a constant. `z(b_i)` is concave and piecewise linear: inside the range
 * every extra unit of resource is worth exactly `y_i`, beyond it — strictly less
 * (the basis changed, the money ran out). "Elevate the bottleneck while the price
 * is positive" is wrong advice; the right one is "until the range ends".
 *
 * Method: the deviation `|z(b_i+δ) − (z₀ + y·δ)|` is monotonically non-decreasing
 * in |δ| (a consequence of the concavity of `z`), so the predicate
 * "deviation ≤ tol" is monotone and the kink is found by bisection. Simplex is
 * used as a black box — the range is NOT read from the same tableau the price
 * came from, and therefore checks it independently.
 */
export function rhsRange(
  c: readonly number[],
  A: readonly (readonly number[])[],
  b: readonly number[],
  i: number,
  opts: { maxDelta?: number; tol?: number } = {},
): RhsRange {
  if (i < 0 || i >= A.length) throw new Error(`toc: нет ограничения с индексом ${i}`);
  const base = simplexMax(c, A, b);
  if (base.status !== 'optimal') throw new Error(`toc: диапазон определён только для оптимального ЛП (статус ${base.status})`);
  const y = base.dual[i]!;
  const z0 = base.z;
  const maxDelta = opts.maxDelta ?? 1e6;
  const tol = opts.tol ?? 1e-9;
  const thresh = tol * Math.max(1, Math.abs(z0));

  const zAt = (delta: number): number => {
    const bb = [...b];
    bb[i] = b[i]! + delta;
    if (bb[i]! < 0) return Number.NaN;
    const r = simplexMax(c, A, bb);
    return r.status === 'optimal' ? r.z : Number.NaN;
  };
  /** "the shadow-price prediction still holds" */
  const holds = (delta: number): boolean => {
    const z = zAt(delta);
    return Number.isFinite(z) && Math.abs(z - (z0 + y * delta)) <= thresh;
  };

  // ── up
  let incCapped = false;
  let inc: number;
  {
    let lo = 0;
    let hi = 0;
    let step = 1;
    while (step <= maxDelta && holds(step)) {
      lo = step;
      step *= 2;
    }
    // step > maxDelta means the doubling hit the search ceiling, not a kink
    if (step > maxDelta && holds(maxDelta)) {
      inc = Number.POSITIVE_INFINITY;
      incCapped = true;
    } else {
      hi = Math.min(step, maxDelta);
      for (let k = 0; k < 200 && hi - lo > 1e-10 * Math.max(1, lo); k++) {
        const mid = (lo + hi) / 2;
        if (holds(mid)) lo = mid;
        else hi = mid;
      }
      inc = lo;
    }
  }

  // ── down (b_i cannot go below zero: the canonical class requires b ≥ 0)
  const maxDown = Math.min(maxDelta, b[i]!);
  let decCapped = false;
  let dec: number;
  {
    let lo = 0;
    let step = 1;
    while (step <= maxDown && holds(-step)) {
      lo = step;
      step *= 2;
    }
    if (step > maxDown && holds(-maxDown)) {
      dec = maxDown;
      decCapped = true;
    } else {
      let hi = Math.min(step, maxDown);
      for (let k = 0; k < 200 && hi - lo > 1e-10 * Math.max(1, lo); k++) {
        const mid = (lo + hi) / 2;
        if (holds(-mid)) lo = mid;
        else hi = mid;
      }
      dec = lo;
    }
  }

  const probeUp = Math.max(1e-6, 1e-3 * Math.max(1, Number.isFinite(inc) ? inc : 1));
  const rateAbove = Number.isFinite(inc) ? (zAt(inc + probeUp) - zAt(inc)) / probeUp : y;
  const probeDown = Math.max(1e-6, 1e-3 * Math.max(1, dec));
  const rateBelow = decCapped ? y : (zAt(-dec) - zAt(-dec - probeDown)) / probeDown;

  return {
    constraint: i,
    shadowPrice: y,
    z: z0,
    allowableIncrease: inc,
    allowableDecrease: dec,
    upper: b[i]! + inc,
    lower: b[i]! - dec,
    rateAbove,
    rateBelow,
    increaseCapped: incCapped,
    decreaseCapped: decCapped,
  };
}

export interface ElevationPrice extends RhsRange {
  resourceId: string;
  /** how much more capacity of this resource is worth buying */
  worthBuying: number;
  /** total gain from buying the whole meaningful amount */
  maxGain: number;
}

/**
 * The price of elevating the bottleneck in the product mix problem — the same
 * `rhsRange`, but named in plain terms: "what an extra minute of the constraint
 * is worth and up to what amount it is worth buying at all".
 *
 * This is where ToC meets duality: the shadow price of a resource equals the
 * T/CU of the product that elevation lets you finish AT THE MARGIN, not of the
 * most profitable one.
 */
export function elevationPrice(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  resourceIndex: number,
  opts: { maxDelta?: number; tol?: number } = {},
): ElevationPrice {
  checkMix(products, resources);
  if (resourceIndex < 0 || resourceIndex >= resources.length) throw new Error(`toc: нет ресурса с индексом ${resourceIndex}`);
  const n = products.length;
  const c = products.map((p) => p.throughputPerUnit);
  const A: number[][] = [
    ...resources.map((_, i) => products.map((p) => p.usage[i]!)),
    ...products.map((_, j) => Array.from({ length: n }, (_, k) => (k === j ? 1 : 0))),
  ];
  const b = [...resources.map((r) => r.capacity), ...products.map((p) => p.demand)];
  const range = rhsRange(c, A, b, resourceIndex, opts);
  return {
    ...range,
    resourceId: resources[resourceIndex]!.id,
    worthBuying: range.allowableIncrease,
    maxGain: Number.isFinite(range.allowableIncrease) ? range.allowableIncrease * range.shadowPrice : Number.POSITIVE_INFINITY,
  };
}
