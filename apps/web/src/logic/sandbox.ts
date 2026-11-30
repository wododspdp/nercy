/**
 * Sandbox (model builder): free-form network construction on top of @ops/core.
 * PURE functions, no React. Project invariant: the numbers of record come only
 * from the DES (@ops/core) and closed forms (@ops/analytic); this module does
 * validation, flow algebra (visit ratios) and an analytic overlay (Kingman) as a
 * REFERENCE approximation.
 */
import { parseParams, pruneMarks, stampLogMarks, edgeMarkProblems, type ParamMark } from './param-marks.js';
import { parseCalibration, type CalTarget } from './calibration.js';
import { parseClaims, type Claim } from './claims.js';
import { parseCosts, type CostsSpec } from './findings-money.js';
import { parseLevers, parseOptimize, type Lever, type OptimizeSpec } from './optimize.js';
import { looksLikeSecret } from './secrets.js';
import { expandHidden, hasMeetings, meetingOwner, type SandboxMeeting } from './meeting.js';
import { hasApprovals, approvalOwner, expandApprovals, type SandboxApproval } from './approval.js';
import { hasAgents, agentProblems, expandAgents, poolAgentProblems, poolAgentCore, type SandboxAgent, type SandboxSubtask, type SandboxAgentFit, type SandboxPoolAgent } from './agent.js';
import {
  validateRateProfile, validateStaffing, validateServicePace, capacityIntegral, SERIES_POINT_BUDGET, calendarClosed, type CalendarCfg,
  validateAssets, type AssetCfg,
  type NetworkCfg, type NodeCfg, type RateProfile, type Dist, type StationCfg, validateDispatch,
  type TimeWindows, validateTimeRoutes, validateTags,
  appointmentProblem, validateShiftDist, type AppointmentCfg, type ShiftDist,
  timeDistProblem, quantilePointsProblem, quantilePointsMoments, getLang,
} from '@ops/core';

/** Series points per run: ~100 buckets stay readable both on a chart and in a table. */
export const SANDBOX_TELEMETRY_POINTS = 100;

/**
 * How many observation-series values a sandbox run will request: points × stations × (1 + 4·classes +
 * pool people) — exactly as the core counts it (`sim.ts`, SERIES_POINT_BUDGET). The horizon cancels out:
 * series step = window / SANDBOX_TELEMETRY_POINTS. Breakdowns are on only when classes / a pool exist.
 */
export function sandboxSeriesValues(net: SandboxNet): { values: number; stations: number; classes: number; people: number } {
  const classes = net.source.classes?.length ?? 0;
  const people = net.stations.some((s) => s.staffedBy === 'pool') ? (net.resources?.length ?? 0) : 0;
  const stations = Math.max(1, net.stations.length);
  return { values: SANDBOX_TELEMETRY_POINTS * stations * (1 + 4 * classes + people), stations, classes, people };
}
/**
 * Observation-series plan that fits the core's budget. A large network (about
 * 200 nodes / 100 people) used to be refused outright. Now the run takes the
 * richest series that fits and NAMES what it cut: first the per-person breakdown
 * (100 series per station), then the per-class one, then fewer points (no fewer
 * than 10). If even that does not fit, it fails loudly.
 */
export interface TelemetryPlan {
  points: number;
  byClass: boolean;
  byResource: boolean;
  values: number;
  /** what was cut, for the message; empty means the series is complete */
  cut: string[];
}

export const SANDBOX_TELEMETRY_MIN_POINTS = 10;

export function sandboxTelemetryPlan(net: SandboxNet): TelemetryPlan | { error: string } {
  // The engine runs the EXPANDED network, so the estimate must also count the hidden approval steps
  net = expandHidden(net);
  const t = sandboxSeriesValues(net);
  const values = (points: number, cls: boolean, res: boolean): number =>
    points * t.stations * (1 + (cls ? 4 * t.classes : 0) + (res ? t.people : 0));
  const hasCls = t.classes > 0;
  const hasRes = t.people > 0;
  const tries: Array<{ cls: boolean; res: boolean; cut: string[] }> = [
    { cls: hasCls, res: hasRes, cut: [] },
    ...(hasRes ? [{ cls: hasCls, res: false, cut: [`ряд по людям пула (${t.people} чел.)`] }] : []),
    ...(hasCls ? [{ cls: false, res: false, cut: [...(hasRes ? [`ряд по людям пула (${t.people} чел.)`] : []), `ряд по классам (${t.classes})`] }] : []),
  ];
  for (const tr of tries) {
    const full = values(SANDBOX_TELEMETRY_POINTS, tr.cls, tr.res);
    if (full <= SERIES_POINT_BUDGET) {
      return { points: SANDBOX_TELEMETRY_POINTS, byClass: tr.cls, byResource: tr.res, values: full, cut: tr.cut };
    }
  }
  const per = values(1, false, false);
  const points = Math.floor(SERIES_POINT_BUDGET / per);
  if (points < SANDBOX_TELEMETRY_MIN_POINTS) {
    return {
      error: `модель не запустится: даже ${SANDBOX_TELEMETRY_MIN_POINTS} точек ряда без разрезов — `
        + `${(per * SANDBOX_TELEMETRY_MIN_POINTS).toLocaleString('ru-RU')} значений при потолке `
        + `${SERIES_POINT_BUDGET.toLocaleString('ru-RU')} (${t.stations} станций). Разбей модель на участки`,
    };
  }
  return {
    points, byClass: false, byResource: false, values: points * per,
    cut: [...tries[tries.length - 1]!.cut, `точек ряда ${points} вместо ${SANDBOX_TELEMETRY_POINTS}`],
  };
}

/**
 * Series step for a plan: the core counts points as `window / step` in floating
 * point, so exactly at the budget it got 100.00000000000001 and the run failed
 * although the plan "fit". The step is nudged up until the core counts no more than the plan.
 */
export function telemetryBucket(window: number, plan: TelemetryPlan, net: SandboxNet): number {
  // The engine runs the EXPANDED network, so the estimate must also count the hidden approval steps
  net = expandHidden(net);
  const t = sandboxSeriesValues(net);
  const per = t.stations * (1 + (plan.byClass ? 4 * t.classes : 0) + (plan.byResource ? t.people : 0));
  let bucket = window / plan.points;
  for (let k = 0; k < 8 && (window / bucket) * per > SERIES_POINT_BUDGET; k++) bucket *= 1 + 2 ** -40;
  return bucket;
}

import type { Task, Config } from '@ops/tasks';
import {
  kingmanWqMultiServer, departureScv, poolingBounds, cobhamWq, conservationCheck,
  erlangA, psaSchedule, averagingTrap,
  type Estimate, type RateEstimate, type Diagnosis, type PoolingVerdict,
  type PriorityResult, type ConservationResult, type PriorityClass,
  type ErlangAResult, type SchedulePsaResult, type ScheduleShape,
} from '@ops/analytic';

/* ───────────────────────── Types ───────────────────────── */

export const SANDBOX_SINK = 'SINK';
export const SANDBOX_SRC = 'SRC';
/** Dead-letter queue. The node appears in the network as soon as some edge has a retry policy. */
export const SANDBOX_DLQ = 'DLQ';

/** Pause before a retry: without it, retrying after a "busy" rejection is pointless. */
export type SandboxBackoff =
  | { kind: 'const'; delay: number }
  | { kind: 'expo'; base: number; factor?: number; cap?: number; jitter?: 'none' | 'full' };

/** Retry policy of an edge: how many attempts and with what pause; when exhausted, the entity goes to the DLQ. */
export interface SandboxRetry {
  maxAttempts: number;
  backoff?: SandboxBackoff;
}

export interface SandboxEdge {
  /** station id or 'SINK' */
  to: string;
  prob: number;
  /** Traversing the edge is one attempt; running out of attempts sends the entity to the DLQ */
  retry?: SandboxRetry;
  /**
   * WHO may use this edge: a list of class ids. Without the field the edge is shared.
   *
   * `prob` answers "what SHARE goes here", and that alone cannot express "urgent
   * requests are served by a dedicated crew, regular ones by the common crew".
   * Shares are computed over the edges that REMAIN open to the class, so a closed
   * edge does not swallow its share into nothing.
   */
  classes?: string[];
  /**
   * Per-class share of the edge — `{ "R": 0.6 }`: requests of class R go here with share 0.6
   * instead of the common `prob`. For every class mentioned, the shares over the node's edges
   * open to it sum to 1 (like Σprob). Zero closes the edge for the class. Passed to the engine as is.
   */
  probByClass?: Record<string, number>;
  /**
   * Time windows: the edge is open only within `windows` inside the `period` cycle (day 24,
   * week 168; `[20, 8]` wraps past midnight). Passed to the engine as is; same validation.
   */
  when?: TimeWindows;
  /** Traversing the edge puts a path tag on the request (e.g. "released without a certificate") */
  tag?: string;
  /**
   * Edge weight for a tagged request instead of `prob` ("without a certificate: review in 40%"). The first
   * matching tag wins; it overrides the class share. For every tag mentioned, the node's exit shares sum to 1.
   */
  probByTag?: Record<string, number>;
  /**
   * The edge's own key `e<n>`, taken from the network's monotonic counter
   * (`SandboxNet.edgeSeq`) and never reused. It lives while the edge keeps the
   * same endpoints: if "from" or "to" changes, or duplicates are merged, it is a
   * new edge with a new key (`settleEdgeKeys`). Not passed to the engine
   * (`toNetworkCfg`) and not part of the network hashes (`physicsNet`).
   */
  key?: string;
}

/** Max length of the "queue until the shift starts is normal" assumption text — one limit for file parsing and the UI field. */
export const QUEUE_UNTIL_SHIFT_MAX = 300;

export interface SandboxStation {
  id: string;
  label?: string;
  serviceMean: number;
  serviceCv: number;
  /**
   * SHAPE of the spread for the same "mean + cv" pair. Without the field it is 'lognormal' (long tail,
   * fewer short values). 'gamma' matches queueing calculators: at cv = 1 it is exactly exponential
   * (agrees with Erlang), at cv < 1 it is Erlang-k. The shape changes the wait (M/M/3 ρ=0.73: −12% for lognormal).
   * 'weibull' is a Weibull for the same pair. 'quantiles' is an empirical shape given by `serviceQuantiles`.
   */
  shape?: DistShape;
  /**
   * EMPIRICAL shape of the service time — points `[q, x]` (q from 0 to 1, x in model units), usually taken from
   * an event log (`ops apply-fit`). Used only with `shape: 'quantiles'`. The points set the SHAPE, `serviceMean`
   * the scale: time = x · serviceMean / (mean of the points). Changing serviceMean stretches the quantiles proportionally.
   * The spread comes from the points themselves; `serviceCv` is kept equal to their cv (the formulas — Kingman, Erlang — read it).
   */
  serviceQuantiles?: Array<[number, number]>;
  servers: number;
  /**
   * SHIFT SCHEDULE. Without it `servers` work around the clock — a model where
   * "7 people on staff" and "7 people on shift" are the same thing.
   *
   * A step is in effect UNTIL the moment `until`; with `period` the schedule is
   * cyclic (day/week). After the last step there are NO servers: silently
   * extending the shift would turn the night into working time.
   */
  staffing?: { steps: Array<{ until: number; servers: number }>; period?: number; breaks?: StaffingBreak[] };
  /**
   * FINISH THE QUEUE after the shift ends: those leaving stay while someone is waiting in the queue, then leave
   * once it is cleared. Without the field, whoever arrives at the end of the shift waits until morning. Only for
   * a step with its own people and shifts (or a calendar).
   */
  finishQueue?: boolean;
  /**
   * Step PACE by time of day: a duration multiplier chosen by the moment work starts (`factor` until `until`, over
   * the `period` cycle; 1 after the last step). "Intake is 20% slower by evening" = `{ until: 17, factor: 1 }, { until: 21, factor: 1.2 }`.
   */
  servicePace?: { steps: Array<{ until: number; factor: number }>; period?: number };
  /**
   * PRIORITY PREEMPTION. No field: "the urgent one waits" (non-preemptive class priority).
   * `resume`: the urgent request interrupts, and the interrupted one later FINISHES the remainder; `repeat`: the
   * interrupted one starts THE SAME work OVER (work done is discarded). Needs classes with different priorities; not available on a people pool.
   */
  preemption?: 'resume' | 'repeat';
  /** Time cost of preemption: a setup on every return of an interrupted request to the step (hours, ≥ 0) */
  preemptionSetup?: number;
  /**
   * The step's resource SET — ids of shared resources (`SandboxNet.assets`: room / machine / lift), one unit of
   * each. Work starts only when both the performer and all resources of the set are free (seized at once).
   */
  needs?: string[];
  /**
   * HOLDING ALONG A PATH SEGMENT — resources from `needs` that the request carries away from the step and holds
   * until it passes a step with `release` (or leaves the system): a dentist's chair, a repair bay, a restaurant table.
   * While it holds them, steps along the path seize nothing (same check as the engine's, `heldSpanProblem`). No field: nothing is held.
   */
  keep?: string[];
  /** Give back the held resources (`keep` of an earlier step) when leaving this step. No field: nothing is released */
  release?: string[];
  /**
   * The STEP'S OWN PATIENCE — a mean (exponential, like the source's): how long a customer is willing to wait in
   * the queue of THIS step ("10 min at the desk", "2 days for a mechanic"). Waiting here does not spend the shared
   * `source.patienceMean` budget. No field (or ≤ 0): the step's queue uses the shared budget.
   */
  patienceMean?: number;
  /**
   * PATIENCE SHAPE instead of exponential (no field: exponential, bit-for-bit the previous behaviour): 'lognormal' |
   * 'gamma' | 'weibull' with mean `patienceMean` and spread `patienceCv` (both required). Real patience is rarely
   * memoryless: in call centres and at desks people leave not at once but after a threshold (Weibull with cv < 1) or
   * there is a long tail of patient ones (lognormal). The Erlang A reference holds only for exponential: with a shape the reference is refused.
   */
  patienceShape?: PatienceShape;
  patienceCv?: number;
  /**
   * The station has no servers of its own and takes people from the shared pool
   * (`SandboxNet.resources`). Then `servers` has no effect and shifts belong to
   * the PERSON, not the station.
   */
  staffedBy?: 'pool';
  /** input buffer capacity; undefined = ∞ */
  inputCap?: number;
  /** Rate of one person of the step per unit of model time (payroll; not physics — outside the scenario hash) */
  rate?: number;
  /**
   * Queue order — `oldest`: "the oldest (longest in the system) goes first";
   * with classes it applies within a class ("urgent → documents → oldest"). No field: FIFO.
   */
  order?: 'oldest';
  /**
   * How a pool station's work is split between people — `priority` (order of people) or
   * `owner` (the request is assigned to a person by shares and waits for that person). No field: any
   * free person, fastest first. Passed to the engine as is; same validation as in the engine.
   */
  dispatch?: StationCfg['dispatch'];
  /**
   * The step is a CONTROL for a finding (prevents / detects / corrects).
   * Its physics is that of an ordinary station: the DES computes the cost of the control (time, queue, P95).
   */
  control?: { findingId: string; kind: 'prevent' | 'detect' | 'correct' };
  /** After the step some requests need an approval (who, how long, what share) — see `approval.ts` */
  approval?: SandboxApproval;
  /** After the step some requests need a meeting decision (cadence, duration, share) — see `meeting.ts` */
  meeting?: SandboxMeeting;
  /** The step is done (or assisted) by an AI agent — speed, call cost, rework, escalation (`agent.ts`) */
  agent?: SandboxAgent;
  /** Subtasks of the step with time shares (Σ timeShare = 1 — L023); in the agent's assist mode the agent takes its own */
  subtasks?: SandboxSubtask[];
  /** Fitness of the step for an agent; only `bypassShare` (assist mode) changes the physics */
  agentFit?: SandboxAgentFit;
  /** Department of the step — an id from `SandboxNet.departments` (org structure, not physics: not passed to the engine or the hash) */
  department?: string;
  /**
   * ACCEPTED ASSUMPTION: in hours when the step has 0 people but requests keep arriving, the queue builds up
   * until the shift starts, and that is NORMAL (a warehouse, a bank: it piles up overnight until morning). The
   * text says why. Not physics: not passed to the engine or the scenario hash; L004 does not disappear but says
   * "accepted assumption", and the assumptions list names it. No field: L004 as usual.
   */
  queueUntilShift?: string;
  out: SandboxEdge[];
}

/**
 * A PERSON in the model. Not a "station server" but an entity that stations
 * share: one employee covers several lines of work and works at a different
 * speed on each.
 */
export interface SandboxResource {
  id: string;
  label?: string;
  /** station → relative speed (1 — as set on the station, 2 — twice as fast) */
  skills: Record<string, number>;
  /**
   * The person's OWN SPREAD on a step — station → cv (≥ 0). The person's time has the same shape as the step's,
   * with mean `serviceMean ÷ speed` and THIS cv (usually from an event log: `ops apply-fit --performers speed+cv`).
   * No field (or no entry for the step): step time ÷ speed, bit-for-bit as before. Refused for a step with a quantile shape.
   */
  skillCv?: Record<string, number>;
  /**
   * The PERSON's shift: steps with value 1 (on shift) or 0 (off).
   * `presence` is the probability of showing up for that step, in (0; 1]; `onCall` means that off shift (0)
   * the person is "on call": takes work after a response delay (a time distribution).
   */
  staffing?: {
    steps: Array<{ until: number; servers: number; presence?: number; onCall?: Dist }>;
    period?: number;
    /** A break (lunch) as a single entry — on `[from, to)` the shift has `servers` (0 or 1; default 0) */
    breaks?: StaffingBreak[];
  };
  /**
   * How many cases the person handles AT ONCE (1 — one at a time). The cases share
   * the person's speed: five chats get a fifth of the attention each.
   */
  concurrency?: number;
  /** The person's rate per unit of model time (payroll; not physics — outside the scenario hash) */
  rate?: number;
  /** presence coherence: one random number per block of this length (a day is 24) — "did not show up today" rather than "flickers" every hour */
  presenceBlock?: number;
  /** Cost of picking up a new case while the hands are already busy (in time units) */
  switchCost?: number;
  /**
   * The performer is EXTERNAL — works on our steps (a carrier that sorts, weighs
   * and scans by itself); availability is set by a shift, like for our own
   * people. The passport does not change the physics.
   */
  external?: ExternalParty;
  /** The performer is an AI agent (no field: a human); speed comes from `skills` */
  executorType?: 'human' | 'agent';
  /** Outcome of an agent pass (rework, escalation), call cost, passport — `agent.ts` */
  agent?: SandboxPoolAgent;
  /** The person's home department — an id from `SandboxNet.departments` (not physics: not passed to the engine or the hash) */
  department?: string;
  /** The person's income (overrides the income of their role, `departments[].income`); not physics — outside the hash and the engine */
  income?: RoleIncome;
}

/**
 * An "IF … THEN hold the release" rule.
 *
 * `above` is the value at which it switches on, `below` the one at which it lets
 * go. Two thresholds rather than one: with a single one the rule chatters on every request.
 */
export interface SandboxRule {
  id: string;
  /** what is watched: a station's queue or the total work in progress (CONWIP) */
  watch: { kind: 'queue'; station: string } | { kind: 'wip' };
  above: number;
  below?: number;
  /**
   * The reaction. No field: "hold the input" (the rope). `staff`: while the rule is on, the step
   * `station` has `add` more people (only a step with its own people, not a pool one).
   */
  react?: { kind: 'staff'; station: string; add: number };
  /** Reaction delay, in time units (noticed → called → came in). No field: instant. */
  delay?: number;
}

/**
 * Customer-lateness calibration: a sandbox appointment = the engine's appointment record + two CALIBRATABLE numbers.
 * L' = lateShift + lateScale · L — a shift and a stretch of the distribution of the customer's lateness against the
 * plan. The numbers are separate fields rather than edits of the points: they have a mark and a range
 * (`source.lateShift`, `class.<id>.lateScale`), the search iterates over them and calibration fits them, while the
 * shape of the distribution (the measured points) stays as recorded. They are not passed to the engine: `toNetworkCfg`
 * applies them to `lateness` (`engineAppointment`).
 */
export interface SandboxAppointment extends AppointmentCfg {
  /** shift, hours, any sign; default 0 */
  lateShift?: number;
  /** stretch, > 0; default 1 */
  lateScale?: number;
}

/**
 * Why the shift/stretch cannot be applied (null — it can). exponential/lognormal have support ≥ 0 and a shift would
 * move it past zero: the engine has no such shape, so their shift can only be 0 (a stretch is fine: mean·k, same cv).
 */
export function lateTransformProblem(a: SandboxAppointment): string | null {
  if (a.lateShift !== undefined && !(typeof a.lateShift === 'number' && Number.isFinite(a.lateShift))) return `lateShift: ${String(a.lateShift)} — нужно конечное число (часы, любой знак)`;
  if (a.lateScale !== undefined && !(typeof a.lateScale === 'number' && Number.isFinite(a.lateScale) && a.lateScale > 0)) return `lateScale: ${String(a.lateScale)} — нужно число > 0`;
  const k = a.lateness?.kind;
  if ((a.lateShift ?? 0) !== 0 && (k === 'exponential' || k === 'lognormal')) {
    return `lateShift ${a.lateShift} при сдвиге ${k}: носитель ${k} ≥ 0, сдвиг такой формы не выразить — задайте lateness как empirical (точки квантилей) или deterministic`;
  }
  // After the transform the numbers may overflow to infinity (lateScale 1e307) — diagnose before the run
  if (a.lateShift !== undefined || a.lateScale !== undefined) {
    const b = a.lateShift ?? 0;
    const k = a.lateScale ?? 1;
    const d = a.lateness;
    const t: ShiftDist | null = d?.kind === 'empirical' ? { kind: 'empirical', points: d.points.map(([q, x]) => [q, b + k * x] as [number, number]) }
      : d?.kind === 'deterministic' ? { kind: 'deterministic', mean: b + k * d.mean } : null;
    if (t !== null) {
      try { validateShiftDist(t); } catch (e) { return `после lateShift/lateScale сдвиг негоден: ${e instanceof Error ? e.message : String(e)}`; }
    }
  }
  return null;
}

/** The record for the engine: without the fields — a copy as is (byte-for-byte as before); with them — a transformed `lateness`. */
export function engineAppointment(a: SandboxAppointment): AppointmentCfg {
  if (a.lateShift === undefined && a.lateScale === undefined) return structuredClone(a);
  const why = lateTransformProblem(a);
  if (why !== null) throw new Error(`приход по записи: ${why}`);
  const { lateShift, lateScale, ...rest } = structuredClone(a);
  const b = lateShift ?? 0;
  const k = lateScale ?? 1;
  const d = rest.lateness;
  const lateness: ShiftDist = d.kind === 'empirical'
    ? { kind: 'empirical', points: d.points.map(([q, x]) => [q, b + k * x] as [number, number]) }
    : d.kind === 'deterministic' ? { kind: 'deterministic', mean: b + k * d.mean }
      // exponential / lognormal: the shift is 0 here (`lateTransformProblem`), the stretch is mean·k, cv unchanged
      : { ...d, mean: k * d.mean };
  return { ...rest, lateness };
}

/** Shape of the spread for a "mean + cv" pair — see `shape` on the source, the step and the travel leg. */
export type DistShape = 'lognormal' | 'gamma' | 'weibull' | 'quantiles';
/** Patience shape (no field: exponential) */
export type PatienceShape = 'lognormal' | 'gamma' | 'weibull';
export const PATIENCE_SHAPES: readonly PatienceShape[] = ['lognormal', 'gamma', 'weibull'];
/** Patience distribution: exponential (the default) or a shape with a mean and a cv */
export function patienceDist(mean: number, shape: PatienceShape | undefined, cv: number | undefined): Dist {
  if (shape === undefined || cv === undefined) return { kind: 'exponential', mean };
  return shapedDist(shape, mean, cv);
}
export const DIST_SHAPES: readonly DistShape[] = ['lognormal', 'gamma', 'weibull', 'quantiles'];
/** The quantile shape is only for a step's service time (arrivals and travel have no points) */
export const MEAN_CV_SHAPES: readonly DistShape[] = ['lognormal', 'gamma', 'weibull'];
/** human-readable shape name, for reports and warnings */
export const SHAPE_WORD: Readonly<Record<DistShape, string>> = {
  lognormal: 'логнормаль', gamma: 'гамма', weibull: 'Вейбулл', quantiles: 'по квантилям журнала',
};
const SHAPE_WORD_EN: Readonly<Record<DistShape, string>> = { lognormal: 'lognormal', gamma: 'gamma', weibull: 'Weibull', quantiles: 'by journal quantiles' };
/** SHAPE_WORD in the CLI language (`--lang`) */
export const distShapeWord = (s: DistShape): string => (getLang() === 'en' ? SHAPE_WORD_EN : SHAPE_WORD)[s];
/**
 * A distribution by mean and cv in the chosen shape; without a shape it is lognormal (bit-for-bit the previous behaviour).
 * 'quantiles' with points is an empirical shape scaled by `mean`; without points (a broken file) validation rejects
 * it, and here it is a loud failure rather than a silent lognormal.
 */
export function shapedDist(shape: DistShape | undefined, mean: number, cv: number, points?: Array<[number, number]>): Dist {
  if (shape === 'gamma') return { kind: 'gamma', mean, cv };
  if (shape === 'weibull') return { kind: 'weibull', mean, cv };
  if (shape === 'quantiles') {
    if (points === undefined) throw new Error('форма «по квантилям» без точек (serviceQuantiles)');
    return { kind: 'quantiles', mean, points };
  }
  return { kind: 'lognormal', mean, cv };
}
/** Is the shape exactly exponential at cv = 1? (gamma and Weibull — yes; lognormal and quantiles — no) */
export function isExpAtCv1(shape: DistShape | undefined): boolean {
  return shape === 'gamma' || shape === 'weibull';
}

export interface SandboxSource {
  /**
   * Mean arrival rate. With a `profile` set it remains a REFERENCE for the
   * analytic estimates and validation, but the flow is generated by the profile:
   * the two must not be mixed, or the "mean load" and the actual one diverge silently.
   */
  lambda: number;
  cv: number;
  /**
   * SHAPE of the spread for the same "mean + cv" pair. Without the field it is 'lognormal' (long tail,
   * fewer short values). 'gamma' matches queueing calculators: at cv = 1 it is exactly exponential
   * (agrees with Erlang), at cv < 1 it is Erlang-k. The shape changes the wait (M/M/3 ρ=0.73: −12% for lognormal).
   */
  shape?: DistShape;
  /** explicit entry point; default — the first station */
  route?: string;
  /**
   * Non-stationary demand. Without it the question "will we survive the morning
   * peak" cannot be asked at all — the engine would only see a constant λ.
   *
   * ⚠ Measured: the mean rate HIDES the peak. With the same λ̄, a flat flow and a
   * flow with a threefold peak give a p95 wait that differs by a factor of 3.7–6.8,
   * while the mean load differs by less than 3%. So with a profile set,
   * ρ and throughput stop being health indicators.
   */
  profile?: RateProfile;
  /**
   * MEAN PATIENCE of a customer: how long they are willing to wait in queues
   * before leaving unserved. Not set (or ≤0) = waits indefinitely.
   *
   * Patience is exponential (the Erlang A model): this is both the classical
   * assumption and the only form for which we have an EXACT reference. The spread
   * of patience is not a separate field here — otherwise the overlay would
   * silently lose its reference.
   *
   * ⚠ Why this changes the diagnosis: without patience an overload (ρ≥1) looks
   * like "the queue grows to infinity" and is treated with a buffer. With
   * patience the same overload is a LOSS of customers at a finite queue, and a
   * buffer does not help at all. Different diseases with the same ρ.
   */
  patienceMean?: number;
  /**
   * PATIENCE SHAPE instead of exponential (no field: exponential, bit-for-bit the previous behaviour): 'lognormal' |
   * 'gamma' | 'weibull' with mean `patienceMean` and spread `patienceCv` (both required). Real patience is rarely
   * memoryless: in call centres and at desks people leave not at once but after a threshold (Weibull with cv < 1) or
   * there is a long tail of patient ones (lognormal). The Erlang A reference holds only for exponential: with a shape the reference is refused.
   */
  patienceShape?: PatienceShape;
  patienceCv?: number;
  /**
   * Request CLASSES. No field = all requests are alike.
   * `share` is the share of the flow (normalised), `priority` — lower means more
   * important, `serviceMean` — the class's own service time (without it the station's τ is used).
   *
   * ⚠ Priority does not create capacity: it shifts waiting between classes,
   * and the weighted sum is fixed by Kleinrock's conservation law.
   */
  classes?: SandboxClass[];
  /**
   * ARRIVAL BY APPOINTMENT (e.g. car rental): the flow (λ / profile) generates PLANNED times T, the actual
   * arrival is A = max(0, T + L), L ~ `lateness` (may be < 0). The run measures "lateness against the plan" =
   * the moment `measureAt` − T (by default the end of the entry step). No field: an ordinary flow.
   * A class's own field overrides this one.
   */
  appointment?: SandboxAppointment;
}

export interface SandboxClass {
  id: string;
  share: number;
  priority: number;
  /** own mean service time; without it — the station's */
  serviceMean?: number;
  /**
   * The class's own service SPREAD. Without it a class had to inherit the
   * station's cv, yet in the conservation law the second moment
   * `E[S²] = mean²(cv²+1)` is half of the formula: "an incident takes longer and
   * is LESS PREDICTABLE than a planned request" could not be expressed.
   */
  serviceCv?: number;
  /**
   * The class's OWN hourly ARRIVAL PROFILE (λ(t)), e.g. in car rental. A class with a profile
   * goes to the engine as a separate source (`SRC_<id>`), so pick-ups and returns each arrive
   * at their own time rather than as one mix with constant shares (in that case the mix shifted
   * p95 by up to 6%). No field: the class stays in the common flow.
   * With a profile `share` has no effect: the profile sets the class's rate.
   */
  profile?: RateProfile;
  /** ARRIVAL BY APPOINTMENT for a class (pick-ups and returns are late in different ways); see `SandboxSource.appointment` */
  appointment?: SandboxAppointment;
}

/**
 * Where a node's number came from. Log-based estimates come as TRIPLES
 * (value, interval, n) while the network stores a single point — without this
 * field all measurement uncertainty dies at the `netFromEstimates` boundary, and
 * the decision artifact sounds more confident than the data allow.
 */
export interface StationProvenance {
  /** station id in the network (after the log node name is cut to 24 characters) */
  id: string;
  /** original node name in the log */
  logNode: string;
  records: number;
  serviceMean?: Estimate;
  serviceCv?: Estimate;
  /** λ of the node — for the entry station it equals the λ of the network's source */
  lambda?: RateEstimate;
  arrivalCv?: Estimate;
  /** observed maximum concurrency: a LOWER bound on the number of servers */
  observedConcurrency?: number;
}

/**
 * The log split, recorded IN THE NETWORK. Otherwise discover/log --holdout and backtest --holdout agree only by
 * using the same share: with different shares (or backtest without the flag) the comparison would also cover the
 * cases the model was built from, and "built and checked on the same data" would go unnoticed. A description, not
 * physics: not part of the engine input or the scenario hash.
 */
export interface SandboxLogSplit {
  /** share of the late (held-out) part */
  holdout: number;
  /** cut moment — ABSOLUTE seconds: Unix epoch for an ISO log, raw timestamps for a numeric one */
  cut: number;
  /** kind of log timestamps: a cut of an ISO log is not comparable with a numeric log */
  iso: boolean;
  /** unit of a numeric log (--unit; none — seconds): a cut in another unit is not comparable */
  unit?: string;
  trainCases: number;
  testCases: number;
  /** the cut in words (an ISO timestamp, or the number of seconds for a numeric log) */
  label: string;
}

export interface SandboxProvenance {
  kind: 'log-import';
  /** how many log records took part */
  records: number;
  window: { from: number; to: number };
  stations: StationProvenance[];
  /** what is ASSUMED rather than measured (topology, number of servers, default cv) */
  assumptions: string[];
  /** honesty diagnoses of the log estimates — a "stop" must be raised to the artifact header */
  diagnoses: Diagnosis[];
}

/**
 * Fork: the request goes down ALL branches at once. The difference from `out`
 * with probabilities is fundamental: that is XOR (one of), this is AND (all).
 */
export interface SandboxFork {
  id: string;
  label?: string;
  /** branch stations; order = branch index in the join metrics */
  branches: string[];
}

/**
 * DELAY NODE: travel, delivery, curing. An item spends its time here and moves
 * on; there is no queue and the number of servers is infinite.
 *
 * A separate node kind rather than a station with a large `servers`: a station
 * has utilisation and a queue by definition, and modelling a delivery leg as a
 * station makes the model attribute a bottleneck to the road that cannot exist there.
 */
export interface SandboxTransit {
  id: string;
  label?: string;
  /** mean travel time */
  meanTime: number;
  /** coefficient of variation of the travel time; 0 — exactly `meanTime` */
  cv: number;
  /**
   * SHAPE of the spread for the same "mean + cv" pair. Without the field it is 'lognormal' (long tail,
   * fewer short values). 'gamma' matches queueing calculators: at cv = 1 it is exactly exponential
   * (agrees with Erlang), at cv < 1 it is Erlang-k. The shape changes the wait (M/M/3 ρ=0.73: −12% for lognormal).
   */
  shape?: DistShape;
  out: SandboxEdge[];
  /**
   * An EXTERNAL party — a "black box" (carrier, bank, government agency):
   * a lead time with spread (which is the travel itself), a contract and a risk; no internals.
   * The passport does not change the physics and is not passed to the engine.
   */
  external?: ExternalParty;
  /**
   * BATCH (a trip): accumulate up to `size`, up to `timeout` since the first item, or until
   * the scheduled departure (`period`, the first one at `offset`); it leaves as a whole.
   */
  batch?: { size?: number; timeout?: number; period?: number; offset?: number };
  /** SPACE: capacity (in transit + waiting for a trip + waiting to unload); when full it blocks/rejects */
  capacity?: number;
  /**
   * Department of the travel leg — an id from `SandboxNet.departments` (not physics: not passed to the engine or
   * the hash). Travel time is attributed to this department when the path step → transit → step is unambiguous;
   * without the field it is reported as "at the handoff" / "outside steps".
   */
  department?: string;
}

/** Passport of an external party: who, contract, risk. */
export interface ExternalParty {
  /** who (role/company; no personal data) */
  party: string;
  /** contractual lead time, in the network's time units; undefined — no lead-time agreement */
  contractTime?: number;
  /** contract: number/clause/link, as text */
  contract?: string;
  /** risk in words (failure to deliver, penalty, single-supplier dependency) */
  risk?: string;
}

/** Join: waits for the branches of one parent and releases ONE request onward. */
export interface SandboxJoin {
  id: string;
  label?: string;
  /** how many branches to wait for ("m of k"); undefined = all */
  require?: number;
  out: SandboxEdge[];
}

/**
 * BUSINESS DESCRIPTION OF A NODE — the language in which a non-engineer reads the process.
 *
 * Why a separate section rather than station fields. The physics (`serviceMean`,
 * `servers`, `out`) describes HOW the flow moves; this describes WHAT the work is
 * and how to tell that it is done. Mixing them in one object loses the boundary:
 * renaming would look like a model change, and a diff of two versions would no
 * longer answer "did the physics change or only the wording".
 *
 * It exists for the GPI integration: a GPI node has 20 fields, and 14 of them
 * were not filled by the sandbox model at all. GPI silently substitutes empty
 * fields (a placeholder title, stage 0, cost 0) — the map renders and is empty in
 * meaning, which is exactly the kind of lie the whole tool stands against.
 *
 * ⚠ WHAT IS NOT HERE AND NEVER WILL BE: the cost and time to BUILD the function.
 * By design they are maintained in GPI and must survive a model load. So the
 * export from the sandbox is a MERGE by id, not a whole-node replacement.
 */
export interface BusinessInfo {
  /** human-readable name: "Request intake" rather than "S1" */
  title?: string;
  /** business domain/branch — a grouping that the physics does not have */
  branch?: string;
  /** what this work produces */
  outcome?: string;
  /** what exactly is handed down the chain */
  deliverable?: string;
  /** how to tell that the work is accepted (a criterion, not a wish) */
  acceptance?: string;
  /** whether the customer sees this from outside */
  clientVisible?: boolean;
  /**
   * The work at this node is done by PEOPLE.
   *
   * The flag is needed for exactly one GPI metric — "Manual labour, h/month". The
   * server physics of a bot and of an operator is the same and the engine cannot
   * tell them apart: `rho × servers` is "how many servers are busy on average",
   * while the business question is "how many person-hours automation will free".
   * Without the flag manual hours would either have to be invented for all nodes
   * (then the GPI aggregate "hours freed per month" lies on automatic steps) or
   * not exported at all.
   *
   * No flag = "not stated", and the metric is exported EMPTY rather than as zero:
   * GPI reads zero as "no manual labour".
   */
  manual?: boolean;
  /**
   * STEP TYPE for industry priors — an explicit label set by a person (e.g. "doctor-visit", "car-wash"), not an LLM guess.
   * Not physics (outside the engine). No field: the step does not feed the priors.
   */
  stepType?: string;
  /** Type of a step's exit by target id (e.g. "SINK" → "no-show") — the share of that exit feeds the route prior */
  routeTypes?: Record<string, string>;
}

/**
 * A BREAK within a shift as a single entry (lunch): on `[from, to)` inside the shift cycle the shift has `servers`
 * (default 0). Exactly the same as manual steps "before lunch / lunch / after".
 */
export interface StaffingBreak { from: number; to: number; servers?: number }

/**
 * DEPARTMENT. For now an id and a title. Open for extension (goals/KPIs, role income structure, role requirements):
 * new keys go here, and steps and people are bound by their ids (`stations[].department`, `resources[].department`).
 */
export interface DepartmentDef {
  id: string;
  title?: string;
  /** Role income (base pay, role bonus, piece-rate part of steps) — for the department's people unless a person has their own */
  income?: RoleIncome;
  /** What the role requires: presence (a share of the run window) and/or removal from steps (usually the selling ones) */
  requires?: RoleRequires;
  /** Source role — the department people are drawn from for this role (income comparison "target role vs source") */
  drawnFrom?: string;
}

/**
 * MONTHLY INCOME of a role or a person. Not physics — report/explain/linter only.
 * Total = base × (1 + roleBonusPct/100) + Σ piece-rate parts; a step's piece-rate part per month = requests taken at the step
 * (run log) × (perItem | value × pctOfValue/100) × share. Month = week × 52/12 (needs `costs.unitsPerWeek`).
 */
export interface RoleIncome {
  /** base pay per month */
  base?: number;
  /** role bonus, PERCENT of base pay (15 means "+15 %") */
  roleBonusPct?: number;
  /** piece-rate part: paid for an action at a step */
  piece?: RolePiece[];
}

export interface RolePiece {
  step: string;
  /** money per one request of the step */
  perItem?: number;
  /** percent of the sale value at the step (10 means 10 %); the value of one sale is `value` */
  pctOfValue?: number;
  value?: number;
  /** share of the step's requests where the action happens (insurance is not sold at every pick-up); default 1 */
  share?: number;
}

export interface RoleRequires {
  /** share of the WHOLE run window (not of the shift) during which a person of the role must be present (1 — always in the office);
   *  the actual figure is counted the same way — a share of the window, so 1 is unreachable without shift hours covering the whole window */
  presence?: number;
  /** steps the role is removed from (usually the selling ones) — the role does not get their piece-rate part */
  offSteps?: string[];
}

export interface SandboxNet {
  source: SandboxSource;
  stations: SandboxStation[];
  /**
   * CALENDAR — holidays and closed days on top of the weekly profile: `closedDays` (day number from the start,
   * 0 is the first; day length `day`, default 24) and/or `closed` intervals [from, to) from the start. In closed
   * time there are no arrivals and no people at any step. It is physics and is part of the hash. Without the field the run is bit-for-bit unchanged.
   */
  calendar?: CalendarCfg;
  /** shared pool of people; no field = each station has its own servers */
  resources?: SandboxResource[];
  /** shared resources (room / machine / vehicle / lift) — capacity and their own schedule; no field: there are none */
  assets?: AssetCfg[];
  /**
   * Rules "IF the queue has grown THEN hold the release" (the DBR/CONWIP "rope").
   * The field is optional: without it the network runs as before.
   */
  rules?: SandboxRule[];
  /** parallel branches with a join; no field = an ordinary network */
  forks?: SandboxFork[];
  joins?: SandboxJoin[];
  /**
   * Business description of nodes by id. No field = a purely physical network:
   * no existing run changes.
   */
  business?: Record<string, BusinessInfo>;
  /**
   * DEPARTMENTS — the list is defined by the user (there is no built-in one). A step refers to it via
   * `stations[].department`, a person via `resources[].department` (the "home department"). Not physics: not passed
   * to the engine or the scenario hash. Separate from `business[].branch`: a branch is a GPI map domain (GPI replaces an unknown one with "system").
   */
  departments?: DepartmentDef[];
  /** delay nodes (travel); no field = the network is computed as before */
  transits?: SandboxTransit[];
  /**
   * Provenance of the parameters. The ABSENCE of the field is a state of its own
   * ("unknown where the numbers came from"), NOT zero uncertainty: a network built
   * by hand is no more accurate than one built from a log — nothing is known about it.
   */
  provenance?: SandboxProvenance;
  /** Log cut: the numbers are built from the early part (discover/log --holdout); backtest checks against it */
  logSplit?: SandboxLogSplit;
  /**
   * Marks of numbers ("measured / assumed / from an interview"), their source and range (min–max), keyed by path
   * ("S1.serviceMean", "source.lambda"). A description, not physics: not passed to the engine and not part of
   * the scenario hash. No field: nothing is said about provenance.
   */
  params?: Record<string, ParamMark>;
  /** Calibration targets — measurements that ranged assumptions are fitted to (not physics, outside the hash) */
  calibration?: CalTarget[];
  /** Claims feed — raw "who said what" (not physics, outside the hash; enters the model only by acceptance) */
  claims?: Claim[];
  /** Finding prices — an hour of waiting per class, a skipped step (tag), a loss (not physics, outside the hash) */
  costs?: CostsSpec;
  /** optimisation levers — changes with a weekly price (not physics, outside the hash) */
  levers?: Lever[];
  /** optimisation goal and budget */
  optimize?: OptimizeSpec;
  /**
   * Monotonic id counters — a deleted id is never reused (variable and layer
   * values or the GPI node of a deleted S2 must not pass to a new one).
   * No field = counting continues from the largest number present in the network.
   */
  idSeq?: number;
  edgeSeq?: number;
  personSeq?: number;
}

export interface SandboxIssue {
  severity: 'error' | 'warn';
  /** id of the node it relates to (or undefined — system-wide) */
  where?: string;
  text: string;
}

/** Initial network: SRC(λ=0.8, cv=1) → S1(mean=1, cv=1, c=1) → SINK. */
export function defaultSandboxNet(): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

/** Source entry point: the explicit route or the first station. */
export function sourceRoute(net: SandboxNet): string {
  return net.source.route ?? net.stations[0]?.id ?? '';
}

function cloneNet(net: SandboxNet): SandboxNet {
  return {
    source: {
      ...net.source,
      ...(net.source.profile ? { profile: JSON.parse(JSON.stringify(net.source.profile)) as RateProfile } : {}),
      ...(net.source.classes ? { classes: net.source.classes.map((c) => ({ ...c, ...(c.appointment ? { appointment: structuredClone(c.appointment) } : {}) })) } : {}),
      // appointment arrivals: lateness points and thresholds are arrays, so the copy must be deep
      ...(net.source.appointment ? { appointment: structuredClone(net.source.appointment) } : {}),
    },
    /*
     * 🔴 THE COPY IS DEEP: `{ ...s }` does not copy `staffing`, so the shift
     * schedule stayed SHARED between the copy, the original and the source
     * network. Measured: editing a shift in the copy changed the shift in the
     * network BEFORE the edit — i.e. the undo history shared objects with the
     * current model. Same for an edge's `classes` and for `retry`/`backoff`.
     */
    stations: net.stations.map((s) => ({
      ...s,
      ...(s.staffing ? { staffing: { ...s.staffing, steps: s.staffing.steps.map((x) => ({ ...x })), ...(s.staffing.breaks ? { breaks: s.staffing.breaks.map((b) => ({ ...b })) } : {}) } } : {}),
      ...(s.servicePace ? { servicePace: { ...s.servicePace, steps: s.servicePace.steps.map((x) => ({ ...x })) } } : {}),
      ...(s.needs ? { needs: [...s.needs] } : {}),
      ...(s.keep ? { keep: [...s.keep] } : {}),
      ...(s.release ? { release: [...s.release] } : {}),
      ...(s.dispatch ? { dispatch: structuredClone(s.dispatch) } : {}),
      ...(s.approval ? { approval: { ...s.approval } } : {}),
      ...(s.meeting ? { meeting: { ...s.meeting } } : {}),
      ...(s.agent ? { agent: { ...s.agent } } : {}),
      ...(s.subtasks ? { subtasks: s.subtasks.map((t) => ({ ...t })) } : {}),
      ...(s.agentFit ? { agentFit: { ...s.agentFit } } : {}),
      out: s.out.map((e) => ({
        ...e,
        ...(e.classes ? { classes: [...e.classes] } : {}),
        ...(e.probByClass ? { probByClass: { ...e.probByClass } } : {}),
        ...(e.when ? { when: structuredClone(e.when) } : {}),
        ...(e.probByTag ? { probByTag: { ...e.probByTag } } : {}),
        ...(e.retry ? { retry: { ...e.retry, ...(e.retry.backoff ? { backoff: { ...e.retry.backoff } } : {}) } } : {}),
      })),
    })),
    ...(net.resources
      ? {
        resources: net.resources.map((r) => ({
          ...r,
          skills: { ...r.skills },
          ...(r.skillCv ? { skillCv: { ...r.skillCv } } : {}),
          ...(r.external ? { external: { ...r.external } } : {}),
          ...(r.agent ? { agent: { ...r.agent } } : {}),
          ...(r.staffing ? { staffing: { ...r.staffing, steps: r.staffing.steps.map((x) => ({ ...x, ...(x.onCall ? { onCall: { ...x.onCall } } : {}) })), ...(r.staffing.breaks ? { breaks: r.staffing.breaks.map((b) => ({ ...b })) } : {}) } } : {}),
        })),
      }
      : {}),
    ...(net.assets ? { assets: net.assets.map((a) => structuredClone(a)) } : {}),
    ...(net.rules ? { rules: net.rules.map((r) => ({ ...r, watch: { ...r.watch }, ...(r.react ? { react: { ...r.react } } : {}) })) } : {}),
    // calendar: arrays inside, so the copy is deep
    ...(net.calendar ? { calendar: structuredClone(net.calendar) } : {}),
    ...(net.forks ? { forks: net.forks.map((f) => ({ ...f, branches: [...f.branches] })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: j.out.map((e) => ({ ...e, ...(e.classes ? { classes: [...e.classes] } : {}), ...(e.probByClass ? { probByClass: { ...e.probByClass } } : {}), ...(e.when ? { when: structuredClone(e.when) } : {}), ...(e.probByTag ? { probByTag: { ...e.probByTag } } : {}) })) })) } : {}),
    /*
     * 🔴 TRANSITS AND THE BUSINESS DESCRIPTION ARE COPIED HERE, and this is not a formality.
     * Measured: without these lines `addStation` returned a network where `transits`
     * became `undefined` — i.e. ANY sandbox edit (adding a station, a branch, a
     * person) silently erased the delivery leg. The only visible symptom was the
     * cycle time suddenly dropping threefold.
     */
    ...(net.transits ? { transits: net.transits.map((t) => ({ ...t, ...(t.external ? { external: { ...t.external } } : {}), ...(t.batch ? { batch: { ...t.batch } } : {}), out: t.out.map((e) => ({ ...e, ...(e.classes ? { classes: [...e.classes] } : {}), ...(e.probByClass ? { probByClass: { ...e.probByClass } } : {}), ...(e.when ? { when: structuredClone(e.when) } : {}), ...(e.probByTag ? { probByTag: { ...e.probByTag } } : {}) })) })) } : {}),
    ...(net.business
      ? { business: Object.fromEntries(Object.entries(net.business).map(([id, b]) => [id, { ...b }])) }
      : {}),
    // provenance is carried over, NOT lost on copy: staleness is caught by comparing
    // values at the moment of use (`logic/uncertainty.ts`), not by dropping the field —
    // otherwise any harmless edit (position, label) would erase the honest part of the report
    ...(net.provenance ? { provenance: net.provenance } : {}),
    ...(net.logSplit ? { logSplit: { ...net.logSplit } } : {}),
    /*
     * 🔴 Measured: without these lines "+ step", "+ branch", deleting a step and assembly silently erased
     * the marks of numbers (measured / assumed / ranges), prices and the time unit, levers, calibration and
     * optimiser targets — after `addStation` the network kept only source, stations, idSeq.
     */
    ...(net.params ? { params: structuredClone(net.params) } : {}),
    ...(net.calibration ? { calibration: structuredClone(net.calibration) } : {}),
    ...(net.claims ? { claims: structuredClone(net.claims) } : {}),
    ...(net.costs ? { costs: structuredClone(net.costs) } : {}),
    ...(net.levers ? { levers: structuredClone(net.levers) } : {}),
    ...(net.optimize ? { optimize: structuredClone(net.optimize) } : {}),
    ...(net.idSeq !== undefined ? { idSeq: net.idSeq } : {}),
    ...(net.edgeSeq !== undefined ? { edgeSeq: net.edgeSeq } : {}),
    ...(net.personSeq !== undefined ? { personSeq: net.personSeq } : {}),
  };
}

const EPS_PROB = 1e-6;

/**
 * Cap on performers at a step. The core has no cap (measured: the cost of an event does not depend on c, and the
 * DES Wq against Erlang C stays within 1.3% up to c = 200). 1000 is the common-sense limit for a single step; above
 * `MANY_SERVERS` the spread between runs is large (at c = 200, ρ = 0.8 — 18% between seeds) and the linter warns.
 */
export const MAX_SERVERS = 1000;
export const MANY_SERVERS = 200;
const P_MIN = 1e-12; // an edge "exists" for reachability purposes

/**
 * The id '__proto__' used to pass validation, and Record stores
 * (visitRatios/positions) on a plain object silently replaced the prototype →
 * NaN in the numbers with no error. JS prototype service names are forbidden explicitly.
 */
/**
 * Besides the three prototype names, Object methods are forbidden too:
 * `skills['toString']` returns an INHERITED function rather than undefined, so a
 * station with such an id passed the "is there anyone to work here" check,
 * got a non-existent performer and NaN instead of a duration (measured:
 * TH = 0 with 1003 "served" and not a single exception). The core closes the same
 * class of bug with `skillOf` (hasOwnProperty); here the names themselves are banned.
 */
const FORBIDDEN_IDS = new Set([
  '__proto__', 'constructor', 'prototype',
  'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable',
  'toLocaleString', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__',
]);

/** Maximum attempts: above this a run degenerates into grinding through retries. */
const MAX_RETRY_ATTEMPTS = 50;

/**
 * For a rejection SELF-LOOP a finite number of attempts gives FEWER visits than
 * an infinite loop. The exact visit ratio for m passes: `Σ_{k=0..m} p^k = (1−p^(m+1))/(1−p)`.
 * The linear system in visitRatios only knows an "infinite" return probability,
 * so we substitute an equivalent `p_eff` that yields the same series:
 * `1/(1−p_eff) = (1−p^(m+1))/(1−p)`. The difference `p − p_eff` is the leak into the DLQ.
 *
 * ⚠ Applied ONLY to a self-edge. On a forward edge `A → B`, `prob` is a ROUTING
 * probability, not a rejection one: the request goes to B with probability prob
 * and does not leak into the DLQ at all (while B accepts). Substituting p_eff
 * there underestimated the downstream λ and ρ by up to 47%.
 */
export function effectiveRetryProb(prob: number, maxAttempts: number): number {
  if (!(prob > 0) || prob >= 1) return prob;
  const series = (1 - Math.pow(prob, maxAttempts + 1)) / (1 - prob);
  return 1 - 1 / series;
}

/* ───────────────────────── Event budget ───────────────────────── */

/**
 * Cap on the events of one run: above it the synchronous DES freezes the browser tab
 * (measured: λ=100 → 16.5 s at R=5/horizon 8000).
 */
export const SANDBOX_EVENT_BUDGET = 2_000_000;

/**
 * Rough estimate of the number of events in a run: λ·horizon arrivals, each passing
 * Σv_i stations (visit ratios account for rework loops), roughly one event per source
 * arrival and per station visit → λ·horizon·(1+Σv_i)·R.
 * For M/M/1 (Σv=1): λ·horizon·2·R.
 * Throws if visitRatios is degenerate (a closed p=1 loop).
 */
/**
 * `throughTransits`: visits are also counted THROUGH transits (otherwise steps behind a transit get zero visits and
 * the freeze gate underestimates, while it must overestimate). Enabled only for the run gate (`validateSandbox`).
 * Without the option the old count is used: the caps on precision top-up repeats, the combination budget and the
 * lock budget rest on it, and switching them would change the numbers of models with transits (warehouse template:
 * top-up cap 108 → 81).
 */
export function estimateEventCount(net: SandboxNet, horizon: number, replications: number, opts: { throughTransits?: boolean } = {}): number {
  // Hidden approval steps are stations; their visits are counted like everyone else's.
  // Meetings are transits and `visitRatios` does not see them: their events are added explicitly below
  const meetingSteps = net.stations.filter((s) => s.meeting !== undefined);
  net = expandApprovals(net);
  // Through transits: steps behind a transit get their visits; a transit visit is events too (enter/leave)
  const through = opts.throughTransits === true;
  const v = visitRatios(net, { throughTransits: through });
  const sumV = net.stations.reduce((a, s) => a + (v[s.id] ?? 0), 0) + (through ? (net.transits ?? []).reduce((a, t) => a + (v[t.id] ?? 0), 0) : 0);
  // Retries produce THEIR OWN events and easily exceed services by an order of
  // magnitude (measured: 7.58M attempts against 205K services). They are counted
  // conservatively, by the maxAttempts cap: the gate against a tab freeze must
  // overestimate, not underestimate.
  let retryEvents = 0;
  for (const st of net.stations) {
    for (const e of st.out) {
      if (!e.retry) continue;
      retryEvents += (v[st.id] ?? 0) * e.prob * e.retry.maxAttempts;
    }
  }
  /*
   * Patience adds one event for EVERY enqueue. Counted by the upper bound, as if
   * every visit joins a queue: underestimating the budget has already led to a
   * tab-freeze risk (retries were once underestimated by a factor of 13.3).
   */
  // A step's own patience: one event per enqueue into ITS queue (upper bound — all visits of the step)
  const patienceEvents = net.source.patienceMean !== undefined && net.source.patienceMean > 0 ? sumV
    : net.stations.reduce((a, st) => a + ((st.patienceMean ?? 0) > 0 ? v[st.id] ?? 0 : 0), 0);
  // Releasing held resources: a dispatch event on every visit to the releasing step
  const spanEvents = net.stations.reduce((a, st) => a + ((st.release?.length ?? 0) > 0 ? v[st.id] ?? 0 : 0), 0);
  /*
   * Shift changes are events, and their number does NOT depend on λ. They are a
   * separate term (otherwise they would "dissolve" at a small λ, while a daily
   * schedule over a long horizon has tens of thousands of them).
   */
  let shiftEvents = 0;
  const countShifts = (sc: SandboxStation['staffing']): void => {
    if (sc === undefined) return;
    const cycle = sc.period ?? (sc.steps[sc.steps.length - 1]?.until ?? horizon);
    if (cycle > 0) shiftEvents += (horizon / cycle) * sc.steps.length * replications;
  };
  for (const st of net.stations) countShifts(st.staffing);
  /**
   * 🔴 Shift changes of PEOPLE were not in the budget at all, and pool stations
   * cannot have a schedule of their own — so on a "pool + daily shifts" network
   * the gate against a tab freeze was low by exactly all those events
   * (for retries such an underestimate was ×13.3).
   */
  for (const r of net.resources ?? []) countShifts(r.staffing);
  /*
   * Events of shared resources do not depend on λ: schedule steps, a failure + repair per cycle (plus one
   * rescheduled completion per occupied unit) and two boundaries per maintenance window.
   */
  for (const a of net.assets ?? []) {
    countShifts(a.schedule);
    if (a.failure !== undefined) {
      const cycle = a.failure.up.mean + a.failure.down.mean;
      if (cycle > 0) shiftEvents += (horizon / cycle) * (2 + a.capacity) * replications;
    }
    const m = a.maintenance;
    if (m !== undefined && m.period > 0) shiftEvents += (horizon / m.period) * 2 * m.windows.length * replications;
  }
  // Every request through a meeting is a transit enter and leave; every meeting releases a batch on each edge of the step
  let meetingVisits = 0;
  let meetingDeparts = 0;
  for (const st of meetingSteps) {
    meetingVisits += (v[st.id] ?? 0) * st.meeting!.share * 2;
    if (st.meeting!.period > 0) meetingDeparts += (horizon / st.meeting!.period) * st.out.length * replications;
  }
  /*
   * A preemption = a stale completion in the heap + a new one on return (2 events). Only an ARRIVING request
   * preempts, and at most one victim, so preemptions ≤ visits to the step — an upper bound, as the
   * `StationCfg.preemption` docstring requires (for repeat too: every restart comes from its own arrival).
   */
  let preemptEvents = 0;
  for (const st of net.stations) if (st.preemption !== undefined) preemptEvents += 2 * (v[st.id] ?? 0);
  return totalArrivalRate(net) * horizon * (1 + sumV + retryEvents + patienceEvents + spanEvents + meetingVisits + preemptEvents) * replications + shiftEvents + meetingDeparts;
}

/** Some class has its own arrival profile (then `source.lambda` is the flow of only the classes without a profile). */
export const hasClassProfile = (net: SandboxNet): boolean => (net.source.classes ?? []).some((c) => c.profile !== undefined);

/** Mean rate of a profile: for steps — the duration-weighted mean, for a sinusoid — the base. */
export function profileMeanRate(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base;
  let prev = 0; let area = 0;
  for (const s of p.steps) { area += s.rate * Math.max(0, s.until - prev); prev = s.until; }
  return prev > 0 ? area / prev : 0;
}

/**
 * The flow the engine actually generates: λ of the common source (if it still has classes
 * without a profile, or there are no classes) + the mean rates of the class profiles
 * (the event budget must not count `source.lambda` alone).
 */
export function totalArrivalRate(net: SandboxNet): number {
  const cls = net.source.classes ?? [];
  const own = cls.filter((c) => c.profile !== undefined);
  const mainOn = cls.length === 0 || own.length < cls.length;
  return (mainOn ? net.source.lambda : 0) + own.reduce((a, c) => a + profileMeanRate(c.profile!), 0);
}

/* ───────────────────────── Validation ───────────────────────── */

/**
 * run (optional): run parameters for the event-budget check — a network that
 * cannot be run without freezing the tab gets an error and is blocked until
 * λ/horizon/replications are reduced.
 */
/** Whether the network has patience — at the source or a step's own (queue abandonment is possible) */
export function hasAnyPatience(net: SandboxNet): boolean {
  return (net.source.patienceMean ?? 0) > 0 || net.stations.some((st) => (st.patienceMean ?? 0) > 0);
}

export function validateSandbox(
  net: SandboxNet,
  /**
   * `eventBudget`: the gate of the exam submit button used to measure the network
   * against the SANDBOX budget (2 000 000), while the submission itself runs against
   * its own (4 000 000). Measured: three checkouts in a row → "network too heavy:
   * ~2 560 000 (budget 2 000 000)", the button disabled, although the submission fit
   * with a ×1.56 margin. The caller must be able to pass the budget it will actually use.
   */
  run?: { horizon: number; replications: number; eventBudget?: number },
): SandboxIssue[] {
  const issues: SandboxIssue[] = [];
  const err = (text: string, where?: string): void => {
    issues.push({ severity: 'error', text, ...(where !== undefined ? { where } : {}) });
  };
  // The calendar is checked by the same arithmetic as the engine (loudly, before the run)
  if (net.calendar !== undefined) {
    try { calendarClosed(net.calendar); } catch (e) { err(e instanceof Error ? e.message : String(e)); }
  }

  if (net.stations.length === 0) {
    err('нужна хотя бы одна станция');
    return issues;
  }

  // source
  if (!(Number.isFinite(net.source.lambda) && net.source.lambda > 0)) err('λ источника должна быть > 0', SANDBOX_SRC);
  if (!(Number.isFinite(net.source.cv) && net.source.cv >= 0)) err('CV источника должен быть ≥ 0', SANDBOX_SRC);
  // The shape must be from the list; with a profile arrivals are Poisson and the shape has no effect — say so.
  // Arrivals and transits take "mean + cv" shapes (lognormal/gamma/weibull); a step also takes "quantiles"
  const badShape = (x: unknown, allowed: readonly DistShape[]): boolean => x !== undefined && !allowed.includes(x as DistShape);
  const shapeHint = (allowed: readonly DistShape[]): string => `нужна ${allowed.join(', ')}`;
  if (badShape(net.source.shape, MEAN_CV_SHAPES)) {
    err(`форма разброса прихода «${String(net.source.shape)}» — ${shapeHint(MEAN_CV_SHAPES)}${net.source.shape === 'quantiles' ? ' (по квантилям — только время работы шага)' : ''}`, SANDBOX_SRC);
  }
  if (net.source.shape !== undefined && net.source.profile !== undefined) {
    issues.push({ severity: 'warn', where: SANDBOX_SRC, text: 'форма разброса прихода не действует: при профиле по часам приход пуассоновский (разброс задаёт сам профиль)' });
  }
  // A Weibull cv outside the shape's range is rejected at input rather than thrown mid-run
  const weibullBad = (mean: number, cv: number): string | undefined => (cv > 0 && Number.isFinite(cv) ? timeDistProblem({ kind: 'weibull', mean: Math.max(mean, 1), cv }) : undefined);
  if (net.source.shape === 'weibull') { const w = weibullBad(1, net.source.cv); if (w !== undefined) err(`приход, форма Вейбулл: ${w}`, SANDBOX_SRC); }
  for (const t of patienceShapeProblems(net.source)) err(`терпение клиента: ${t}`, SANDBOX_SRC);
  for (const s of net.stations) {
    if (badShape(s.shape, DIST_SHAPES)) { err(`форма разброса «${String(s.shape)}» — ${shapeHint(DIST_SHAPES)}`, s.id); continue; }
    if (s.shape === 'weibull') { const w = weibullBad(1, s.serviceCv); if (w !== undefined) err(`форма Вейбулл: ${w}`, s.id); }
    // Quantile shape: points are required and validated; without the shape the points have no effect — say so
    if (s.shape === 'quantiles') {
      const why = s.serviceQuantiles === undefined ? 'нет точек serviceQuantiles' : quantilePointsProblem(s.serviceQuantiles);
      if (why !== undefined) err(`форма «по квантилям»: ${why}`, s.id);
      else {
        const m = quantilePointsMoments(s.serviceQuantiles!);
        // the points set the spread; the formulas (Kingman, Erlang) read serviceCv — report a mismatch > 2%
        if (Number.isFinite(s.serviceCv) && Math.abs(s.serviceCv - m.cv) > 0.02 * Math.max(m.cv, 1e-9)) {
          issues.push({ severity: 'warn', where: s.id, text: `разброс задают точки формы (cv ${+m.cv.toFixed(3)}), а serviceCv = ${s.serviceCv} — симуляция возьмёт точки, формулы (Кингман, Эрланг) — serviceCv; поставьте serviceCv = ${+m.cv.toFixed(3)}` });
        }
      }
    } else if (s.serviceQuantiles !== undefined) {
      issues.push({ severity: 'warn', where: s.id, text: `точки формы (serviceQuantiles) заданы, но форма — ${s.shape === undefined ? 'не выбрана (логнормаль)' : SHAPE_WORD[s.shape]}: точки не действуют; чтобы взять их, поставьте shape: quantiles` });
    }
  }
  for (const t of net.transits ?? []) {
    if (badShape(t.shape, MEAN_CV_SHAPES)) err(`форма разброса «${String(t.shape)}» — ${shapeHint(MEAN_CV_SHAPES)}${t.shape === 'quantiles' ? ' (по квантилям — только время работы шага)' : ''}`, t.id);
    else if (t.shape === 'weibull') { const w = weibullBad(1, t.cv); if (w !== undefined) err(`форма Вейбулл: ${w}`, t.id); }
  }

  // ids: non-empty, unique, not reserved
  const seen = new Set<string>();
  for (const st of net.stations) {
    if (!st.id || st.id.trim() === '') err('пустой id станции');
    else if (st.id === SANDBOX_SINK || st.id === SANDBOX_SRC) err(`id «${st.id}» зарезервирован`, st.id);
    else if (FORBIDDEN_IDS.has(st.id)) err(`id «${st.id}» запрещён (служебное имя JS-объекта ломает хранилища)`, st.id);
    else if (seen.has(st.id)) err(`дублирующийся id «${st.id}»`, st.id);
    seen.add(st.id);
  }

  /*
   * The λ(t) profile is validated HERE, not only in the engine. Without this
   * check the diagnosis panel printed numbers for an impossible profile
   * ("λ̄ = 0.800, at the peak 0.160 (×1.80)" with a negative amplitude), with
   * 0 errors, and the failure came only on Run. A diagnosis of a
   * non-existent system is worse than a refusal: it looks like a result.
   */
  if (net.source.profile !== undefined) {
    try {
      validateRateProfile(net.source.profile);
    } catch (e) {
      err(`профиль λ(t): ${e instanceof Error ? e.message : String(e)}`, SANDBOX_SRC);
    }
  }
  /*
   * Arrival by appointment: the same check as in the engine (`appointmentProblem` — a single source of truth),
   * but BEFORE the run — otherwise a broken record would surface as an exception on Run.
   */
  {
    const route = sourceRoute(net);
    const isStation = (id: string): boolean => net.stations.some((st) => st.id === id);
    /*
     * A measurement step inside a fork branch: a branch request carries no plan, so lateness would silently
     * not be measured (n = 0). Steps reachable from branches before the join are rejected with a reason.
     */
    const inBranch = new Set<string>();
    {
      const stack = (net.forks ?? []).flatMap((f) => f.branches);
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (inBranch.has(id)) continue;
        // a join and other non-stations end the branch: the traversal goes no further
        // a transit inside a branch is a pass-through node; the branch continues behind it
        const outs = net.stations.find((x) => x.id === id)?.out ?? (net.transits ?? []).find((x) => x.id === id)?.out;
        if (outs === undefined) continue;
        inBranch.add(id);
        for (const e of outs) stack.push(e.to);
      }
    }
    const branchProblem = (a: SandboxAppointment): string | null => {
      const station = a.measureAt?.station ?? route;
      return inBranch.has(station) ? `шаг замера «${station}» — внутри ветви расщепителя: ветви план заявки не несут, опоздание не измерится; мерьте до расщепителя или после барьера` : null;
    };
    if (net.source.appointment !== undefined) {
      const bad = appointmentProblem(net.source.appointment, route, isStation) ?? lateTransformProblem(net.source.appointment) ?? branchProblem(net.source.appointment);
      if (bad !== null) err(`приход по записи: ${bad}`, SANDBOX_SRC);
    }
    for (const c of net.source.classes ?? []) {
      if (c.appointment === undefined) continue;
      const bad = appointmentProblem(c.appointment, route, isStation) ?? lateTransformProblem(c.appointment) ?? branchProblem(c.appointment);
      if (bad !== null) err(`класс «${c.id}», приход по записи: ${bad}`, SANDBOX_SRC);
    }
  }
  // A CLASS profile gets the same pre-run check as the source profile
  for (const c of net.source.classes ?? []) {
    if (c.profile === undefined) continue;
    try {
      validateRateProfile(c.profile);
    } catch (e) {
      err(`класс «${c.id}», профиль λ(t): ${e instanceof Error ? e.message : String(e)}`, SANDBOX_SRC);
    }
  }

  /* ── People pool ──
     The checks live HERE, not only in the engine: the diagnosis panel must say
     "a station without people" before the run. An error that arrives as an
     exception on Run looks like a broken tool rather than an incomplete model. */
  {
    const pooledStations = net.stations.filter((s) => s.staffedBy === 'pool');
    const people = net.resources ?? [];
    /*
     * ⚠ There used to be a `stationById` set here — stations ONLY — and the
     * "id is taken by a node" check ran against it. A person with id "SINK"
     * passed it and failed with an engine exception on Run — a model error
     * arriving as a tool failure. It was replaced by `allNodeIds` below
     * (stations + forks + joins + service nodes); the dead set was removed so
     * that nobody starts checking against it again.
     */
    for (const st of pooledStations) {
      if (st.staffing !== undefined) {
        err(`станция «${st.id}»: смены станции и пул людей одновременно — при пуле смена принадлежит человеку`, st.id);
      }
      if (!people.some((r) => r.skills[st.id] !== undefined)) {
        err(`станция «${st.id}» берёт людей из пула, но никто не умеет на ней работать — она не обслужит ничего`, st.id);
      }
    }
    /**
     * 🔴 The check used to cover stations only, while the core checks against
     * ALL nodes. A person with id "SINK" passed UI validation and failed with
     * an engine exception on Run — a model error arriving as a tool failure
     * (invariant: "diagnosis BEFORE the run").
     */
    /* Dispatch mode: THE SAME check as in the engine (single source of truth): a typo in a
       person, a person without the skill, the bounds of "wait for the owner" — before the Run button, at the station. */
    for (const s of net.stations) {
      if (s.dispatch === undefined) continue;
      try {
        validateDispatch({
          nodes: [
            { id: SANDBOX_SRC, kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: s.id, ...(net.source.classes ? { classes: net.source.classes.map((c) => ({ id: c.id, share: c.share, priority: c.priority })) } : {}) },
            { id: s.id, kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [], ...(s.staffedBy ? { staffedBy: s.staffedBy } : {}), ...(s.inputCap !== undefined ? { inputCap: s.inputCap } : {}), dispatch: s.dispatch },
          ],
          ...(net.resources ? { resources: net.resources.map((r) => ({ id: r.id, skills: r.skills, ...(s.dispatch?.mode === 'idle' && r.concurrency !== undefined ? { concurrency: r.concurrency } : {}) })) } : {}), // idle × multitasking
        } as NetworkCfg);
      } catch (e) {
        err(e instanceof Error ? e.message : String(e), s.id);
      }
    }
    /* Time windows: THE SAME check as in the engine: a gap in time (a class has nowhere to
       go at some hour), different cycles at one branching, malformed windows — before the Run button, at the node. */
    const hasTags = [...net.stations.flatMap((s) => s.out), ...(net.transits ?? []).flatMap((t) => t.out), ...(net.joins ?? []).flatMap((j) => j.out)]
      .some((e) => e.tag !== undefined || e.probByTag !== undefined);
    if (hasTimeRoutes(net) || hasTags) {
      const dummy = { kind: 'exponential' as const, mean: 1 };
      const shape = {
        nodes: [
          { id: SANDBOX_SRC, kind: 'source', interarrival: dummy, route: sourceRoute(net), ...(net.source.classes ? { classes: net.source.classes.map((c) => ({ id: c.id, share: c.share, priority: c.priority })) } : {}) },
          ...net.stations.map((s) => ({ id: s.id, kind: 'station' as const, servers: 1, service: dummy, out: s.out })),
          ...(net.transits ?? []).map((t) => ({ id: t.id, kind: 'transit' as const, time: dummy, out: t.out })),
          ...(net.joins ?? []).map((j) => ({ id: j.id, kind: 'join' as const, out: j.out })),
          ...(net.forks ?? []).map((f) => ({ id: f.id, kind: 'fork' as const, branches: f.branches })),
        ],
      } as NetworkCfg;
      const check = (fn: () => void): void => {
        try { fn(); } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          err(msg, /узел «([^»]+)»/.exec(msg)?.[1]);
        }
      };
      if (hasTimeRoutes(net)) check(() => validateTimeRoutes(shape, new Set((net.source.classes ?? []).map((c) => c.id))));
      // Path memory (tags): THE SAME check as in the engine (a typo in a tag, a negative value, getting stuck)
      if (hasTags) check(() => validateTags(shape, new Set((net.source.classes ?? []).map((c) => c.id))));
      // Shares of tagged requests at a node must sum to 1 (like Σprob), otherwise the engine silently renormalises.
      // Summed over the edges OPEN to the class (as for probByClass) and with the same weight the engine uses
      const clsIds: Array<string | undefined> = (net.source.classes ?? []).length > 0 ? net.source.classes!.map((c) => c.id) : [undefined];
      for (const node of [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])]) {
        const tagsHere = new Set(node.out.flatMap((e) => Object.keys(e.probByTag ?? {})));
        for (const tg of tagsHere) {
          for (const cid of clsIds) {
            const open = node.out.filter((e) => cid === undefined || e.classes === undefined || e.classes.includes(cid));
            if (open.length === 0) continue;
            const sum = open.reduce((a, e) => a + (e.probByTag !== undefined && Object.hasOwn(e.probByTag, tg) ? e.probByTag[tg]!
              : cid !== undefined && e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]! : e.prob), 0);
            if (Number.isFinite(sum) && Math.abs(sum - 1) > EPS_PROB) {
              err(`метка «${tg}»${cid !== undefined && clsIds.length > 1 ? `, класс «${cid}»` : ''}: доли открытых выходов в сумме ${sum.toFixed(4)} ≠ 1`, node.id);
              break;
            }
          }
        }
      }
    }
    const allNodeIds = new Set<string>([
      ...net.stations.map((s) => s.id),
      ...(net.forks ?? []).map((f) => f.id),
      ...(net.joins ?? []).map((j) => j.id),
      SANDBOX_SRC, SANDBOX_SINK, SANDBOX_DLQ,
    ]);
    // An agent as a pool performer (these messages correspond to linter rule L025)
    if (people.some((r) => r.agent !== undefined || r.executorType !== undefined)) for (const t of poolAgentProblems(net)) err(t);
    const seenRes = new Set<string>();
    for (const r of people) {
      if (!r.id || r.id.trim() === '') err('пустой id человека');
      else if (FORBIDDEN_IDS.has(r.id)) err(`id человека «${r.id}» запрещён (служебное имя JS-объекта ломает хранилища)`);
      else if (seenRes.has(r.id)) err(`дублирующийся id человека «${r.id}»`);
      else if (allNodeIds.has(r.id)) err(`id «${r.id}» занят узлом сети — человек это не узел`);
      seenRes.add(r.id);
      const skills = Object.keys(r.skills);
      // Approving is work too: a person who only approves may have no skills on steps
      if (skills.length === 0 && !net.stations.some((s) => s.approval?.by === r.id)) err(`у «${r.id}» нет ни одного навыка — он никогда не получит работу`);
      for (const sid of skills) {
        const target = net.stations.find((s) => s.id === sid);
        if (target === undefined) err(`у «${r.id}» навык на несуществующую станцию «${sid}»`);
        else if (target.staffedBy !== 'pool') {
          err(`у «${r.id}» навык на «${sid}», а она работает своими приборами — навык не действует`, sid);
        }
        const sp = r.skills[sid];
        if (!(Number.isFinite(sp) && (sp as number) > 0)) {
          err(`у «${r.id}» скорость на «${sid}» должна быть числом > 0`);
        }
      }
      // Own spread: only on steps the person has a skill for, cv ≥ 0, not with a quantile shape, not with per-class service times
      for (const [sid, cv] of Object.entries(r.skillCv ?? {})) {
        const target = net.stations.find((s) => s.id === sid);
        // without the skill it is a dead field (step deleted / skill removed by an edit), like a dead skill: not an error, the engine does not see it
        if (!Object.hasOwn(r.skills, sid)) continue;
        if (!(typeof cv === 'number' && Number.isFinite(cv) && cv >= 0)) err(`у «${r.id}» свой разброс на «${sid}»: ${String(cv)} — нужно cv ≥ 0`);
        else if (target?.shape === 'quantiles') err(`у «${r.id}» свой разброс на «${sid}», а форма шага — по квантилям журнала: разброс задают точки, свой cv не применить`, sid);
        else if ((net.source.classes ?? []).some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) err(`у «${r.id}» свой разброс на «${sid}» вместе со своим временем типов заявок не поддержан — неясно, чьё время действует`, sid);
      }
      for (const [i, stp] of (r.staffing?.steps ?? []).entries()) {
        if (stp.servers !== 0 && stp.servers !== 1) {
          err(`у «${r.id}», ступень ${i + 1}: в смене 1 или не в смене 0 — «${stp.servers}» не бывает`);
        }
      }
      for (const [i, b] of (r.staffing?.breaks ?? []).entries()) {
        if (b.servers !== undefined && b.servers !== 0 && b.servers !== 1) {
          err(`у «${r.id}», перерыв ${i + 1}: в смене 1 или не в смене 0 — «${b.servers}» не бывает`);
        }
      }
      /**
       * 🔴 A STATION's schedule was checked with full arithmetic
       * (`validateStaffing`), a PERSON's only by the step value. Decreasing
       * moments, an empty step list and "NEVER on shift" passed the UI and
       * failed with an engine exception during the run.
       */
      if (r.staffing !== undefined) {
        try {
          validateStaffing(r.staffing);
        } catch (e) {
          err(`расписание «${r.id}»: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // presence coherence — the same check as in the engine, before the Run button
      if (r.presenceBlock !== undefined) {
        if (!(Number.isFinite(r.presenceBlock) && r.presenceBlock > 0)) err(`у «${r.id}» связность присутствия ${r.presenceBlock} — нужна длина блока > 0 (сутки — 24)`);
        else if (!(r.staffing?.steps.some((x) => x.presence !== undefined) ?? false)) err(`у «${r.id}» связность присутствия задана, а вероятности «на месте» в расписании нет — поле ничего не значило бы`);
      }
      // The engine does not accept on-call duty together with several cases in hand — say so before the Run button
      if (r.staffing?.steps.some((x) => x.onCall !== undefined) && ((r.concurrency ?? 1) > 1 || (r.switchCost ?? 0) > 0)) {
        err(`у «${r.id}» «по звонку» вместе с несколькими делами в руках не поддержан — отклик делился бы между делами`);
      }
      /* Multitasking. Diagnosis BEFORE the run — the same principle as with the
         schedule: a model error must never arrive from the engine. */
      if (r.rate !== undefined && !(Number.isFinite(r.rate) && r.rate >= 0)) err(`у «${r.id}» ставка «${r.rate}» — нужно число ≥ 0 (или пусто = учебная цена прибора)`);
      if (r.concurrency !== undefined && !(Number.isInteger(r.concurrency) && r.concurrency >= 1)) {
        err(`у «${r.id}» дел одновременно «${r.concurrency}» — нужно целое ≥ 1 (1 = по одному делу)`);
      }
      if (r.switchCost !== undefined) {
        if (!(Number.isFinite(r.switchCost) && r.switchCost >= 0)) {
          err(`у «${r.id}» цена переключения «${r.switchCost}» — нужно число ≥ 0`);
        } else if (r.switchCost > 0 && (r.concurrency ?? 1) === 1) {
          err(`у «${r.id}» задана цена переключения, а дело в руках одно — переключаться не с чего (нужно ≥ 2)`);
        }
      }
    }
    /**
     * 🔴 This branch used to be UNREACHABLE on a valid network: a person
     * without pool stations always got an error ("no skills" or "the skill has
     * no effect"), so nobody ever saw the warn, and the test for it gave the
     * impression of a covered feature. Now the warning describes what really
     * happens: a person with NO skill leading to a pool station is an error,
     * whereas a pool that has people while the selected station does not take
     * them is a legitimate state halfway through an edit.
     */
    /* Classes. These errors are silent: a class with a zero share never appears,
       and two classes with the same priority give a discipline that depends on the
       order in the list — which looks like a conclusion about the system, not bad input. */
    const cls = net.source.classes;
    if (cls !== undefined) {
      if (cls.length === 0) err('классы заданы пустым списком — либо убери поле, либо добавь класс', SANDBOX_SRC);
      const seenCls = new Set<string>();
      const prios = new Set<number>();
      for (const c of cls) {
        if (!c.id || c.id.trim() === '') err('пустой id класса', SANDBOX_SRC);
        else if (seenCls.has(c.id)) err(`дублирующийся id класса «${c.id}»`, SANDBOX_SRC);
        seenCls.add(c.id);
        if (!(Number.isFinite(c.share) && c.share > 0)) {
          err(`класс «${c.id}»: доля должна быть числом > 0`, SANDBOX_SRC);
        }
        // Equal priorities are allowed: the engine puts such classes on one level and
        // queues them by arrival time (a "case kind" without overtaking). An earlier ban
        // claimed "the order in the list decides" — that is no longer true for the engine.
        if (!Number.isFinite(c.priority)) err(`класс «${c.id}»: приоритет должен быть числом`, SANDBOX_SRC);
        prios.add(c.priority);
        if (c.serviceMean !== undefined && !(Number.isFinite(c.serviceMean) && c.serviceMean > 0)) {
          err(`класс «${c.id}»: своё время обслуживания должно быть числом > 0`, SANDBOX_SRC);
        }
        if (c.serviceCv !== undefined && !(Number.isFinite(c.serviceCv) && c.serviceCv >= 0)) {
          err(`класс «${c.id}»: свой разброс cv должен быть числом ≥ 0`, SANDBOX_SRC);
        }
        // The entry step has a quantile shape: the points set the spread, so the class's own cv has no effect (its time is a scale)
        if (c.serviceCv !== undefined && net.stations.find((s) => s.id === sourceRoute(net))?.shape === 'quantiles') {
          issues.push({ severity: 'warn', where: SANDBOX_SRC, text: `класс «${c.id}»: свой разброс cv не действует — у входного шага форма по квантилям журнала (разброс задают точки, своё время класса растягивает их)` });
        }
      }
    }

    /* Per-class routes. The engine throws for the same errors, but a person in
       the sandbox needs the diagnosis BEFORE the Run button, next to the node: a typo
       in a class id gives an edge closed for EVERYONE — and it looks like an
       ordinary branching that for some reason has an empty branch. */
    const knownCls = new Set((net.source.classes ?? []).map((c) => c.id));
    /*
     * 🔴 Joins are included here: their edges were once not covered by the check
     * at all, yet a per-class route lands on them automatically —
     * `makeParallel` moves the parent's `out` onto the join.
     */
    const edgesOf: Array<{ id: string; out: SandboxEdge[] }> = [
      ...net.stations.map((s) => ({ id: s.id, out: s.out })),
      ...(net.transits ?? []).map((t) => ({ id: t.id, out: t.out })),
      ...(net.joins ?? []).map((j) => ({ id: j.id, out: j.out })),
    ];
    for (const node of edgesOf) {
      const hasRouted = node.out.some((e) => e.classes !== undefined);
      if (!hasRouted) continue;
      for (const e of node.out) {
        if (e.classes === undefined) continue;
        if (knownCls.size === 0) {
          err(`ребро → «${e.to}»: маршрут задан по классам, а классов у источника нет — ограничение не действовало бы`, node.id);
          continue;
        }
        if (e.classes.length === 0) {
          err(`ребро → «${e.to}»: список классов пуст — ребро было бы закрыто для всех`, node.id);
        }
        for (const cid of e.classes) {
          if (!knownCls.has(cid)) err(`ребро → «${e.to}»: класса «${cid}» у источника нет`, node.id);
        }
      }
    }
    /*
     * 🔴 Fixes a false rejection: an exit used to be required from every class at
     * every node with class routing, so a second routing stage could not be
     * built — "urgent → FAST, regular → SLOW, and SLOW splits its flow in two"
     * blocked the run with "class 'urgent' would get stuck at SLOW", although
     * urgent requests never get there.
     *
     * The requirement now holds exactly where the class REACHES the node; reachability
     * is computed by traversing the edges open to it — the same traversal as in the engine.
     */
    /* Per-class edge share. These errors are silent: a typo in an id — the share is not applied;
       a share for a class the edge is closed to by its list — a contradiction; a class's shares at a node
       not summing to 1 — the engine silently renormalises and the "60%" on screen becomes a different number. */
    for (const node of edgesOf) {
      if (!node.out.some((e) => e.probByClass !== undefined)) continue;
      const mentioned = new Set<string>();
      for (const e of node.out) {
        if (e.probByClass === undefined) continue;
        if (knownCls.size === 0) { err(`ребро → «${e.to}»: доли по классам заданы, а классов у источника нет`, node.id); continue; }
        for (const [cid, v] of Object.entries(e.probByClass)) {
          if (!knownCls.has(cid)) { err(`ребро → «${e.to}»: доля для класса «${cid}», а его у источника нет`, node.id); continue; }
          if (!Number.isFinite(v) || v < 0) err(`ребро → «${e.to}»: доля класса «${cid}» = ${String(v)} — нужна доля ≥ 0`, node.id);
          if (e.classes !== undefined && !e.classes.includes(cid)) err(`ребро → «${e.to}»: доля для класса «${cid}», но ребро ему закрыто списком классов`, node.id);
          mentioned.add(cid);
        }
      }
      for (const cid of mentioned) {
        const open = node.out.filter((e) => e.classes === undefined || e.classes.includes(cid));
        const sum = open.reduce((a, e) => a + (e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]! : e.prob), 0);
        if (Number.isFinite(sum) && Math.abs(sum - 1) > EPS_PROB) err(`класс «${cid}»: доли по открытым ему рёбрам в сумме ${sum.toFixed(4)} ≠ 1`, node.id);
      }
    }
    for (const cid of knownCls) {
      for (const nodeId of reachableForClass(net, cid)) {
        const node = edgesOf.find((x) => x.id === nodeId);
        if (node === undefined || node.out.length === 0) continue;
        if (!node.out.some(classRouted)) continue;
        if (!node.out.some((e) => (e.classes === undefined || e.classes.includes(cid)) && !zeroForClass(e, cid))) {
          err(`классу «${cid}» не открыто ни одно исходящее ребро — заявки этого типа ДОХОДЯТ сюда и застряли бы`, node.id);
        }
      }
    }

    /* Approval: loud and BEFORE the run; segregation of duties is a warning */
    /* Meeting: loud and BEFORE the run */
    for (const st of net.stations) {
      if (meetingOwner(st.id) !== null) err('id шага не может содержать «~планёрка~» — так называются скрытые узлы планёрок', st.id);
      const m = st.meeting;
      if (m === undefined) continue;
      if (!(Number.isFinite(m.share) && m.share > 0 && m.share <= 1)) err('планёрка: доля заявок — число в (0; 1]', st.id);
      if (!(Number.isFinite(m.period) && m.period > 0)) err('планёрка: как часто — число > 0', st.id);
      if (!(Number.isFinite(m.at) && m.at >= 0 && (!(m.period > 0) || m.at < m.period))) err('планёрка: когда первая — число от 0 до периода', st.id);
      if (!(Number.isFinite(m.mean) && m.mean > 0)) err('планёрка: через сколько решение — число > 0', st.id);
      if (st.out.some((e) => e.retry !== undefined)) err('планёрка не ставится на шаг с повторами на выходе (повтор принадлежит шагу)', st.id);
      if (st.out.length === 0) err('планёрка после шага без выхода — заявкам некуда идти после неё', st.id);
      if (st.approval !== undefined) err('у шага и согласование, и планёрка — оставь одно (порядок «сначала что» не задан)', st.id);
      // No meeting happens within the run: requests awaiting a decision get stuck while the rest look "faster" — a silent gain
      if (run !== undefined && Number.isFinite(m.at) && m.at > run.horizon) {
        err(`планёрка: первая в ${m.at} — позже конца прогона ${run.horizon}; ждущие решения не дождутся, итоги были бы ложью`, st.id);
      }
      issues.push({ severity: 'warn', where: st.id, text: 'планёрка: оценка по формуле ожидание планёрки не учитывает — верь прогону' });
    }
    for (const tr of net.transits ?? []) {
      if (meetingOwner(tr.id) !== null) err('id дороги не может содержать «~планёрка~» — так называются скрытые узлы планёрок', tr.id);
    }
    for (const st of net.stations) {
      if (approvalOwner(st.id) !== null) err('id шага не может содержать «~согласование~» — так называются скрытые шаги согласования', st.id);
    }
    for (const st of net.stations) {
      const a = st.approval;
      if (a === undefined) continue;
      if (!(Number.isFinite(a.share) && a.share > 0 && a.share <= 1)) err(`согласование: доля заявок — число в (0; 1]`, st.id);
      if (!(Number.isFinite(a.mean) && a.mean > 0)) err(`согласование: время — число > 0`, st.id);
      if (a.cv !== undefined && !(Number.isFinite(a.cv) && a.cv >= 0)) err(`согласование: разброс — число ≥ 0`, st.id);
      const who = (net.resources ?? []).find((r) => r.id === a.by);
      if (who === undefined) err(`согласует «${a.by}», а такого человека в пуле нет`, st.id);
      if (st.out.some((e) => e.retry !== undefined)) err('согласование не ставится на шаг с повторами на выходе (повтор принадлежит шагу)', st.id);
      if (st.out.length === 0) err('согласование после шага без выхода — заявкам некуда идти после него', st.id);
      // A route window is resolved at the step's exit; after the approval the request follows the path already chosen
      if (st.out.some((e) => e.when !== undefined)) {
        issues.push({ severity: 'warn', where: st.id, text: 'окна на выходе шага решают маршрут ДО согласования: согласованная после закрытия окна заявка всё равно идёт выбранным путём' });
      }
      if (who !== undefined && ((who.concurrency ?? 1) > 1 || (who.switchCost ?? 0) > 0)) {
        issues.push({ severity: 'warn', where: st.id, text: `у «${who.label?.trim() || who.id}» несколько дел сразу или цена переключения — «время на согласовании» в итогах считается по заданному времени и занижено` });
      }
      if (who !== undefined && st.staffedBy === 'pool' && (who.skills[st.id] ?? 0) > 0) {
        issues.push({
          severity: 'warn',
          where: st.id,
          text: `разделение обязанностей: «${who.label?.trim() || who.id}» и делает этот шаг, и согласует — в модели исполнитель `
            + 'может утвердить сам (запрета «не свою заявку» в движке пока нет)',
        });
      }
    }

    /* Rules. Diagnosis BEFORE the run — a rule error is silent: the rule simply
       never fires, and that reads as "the rope does not help". */
    const seenRule = new Set<string>();
    for (const r of net.rules ?? []) {
      if (!r.id || r.id.trim() === '') err('пустой id правила');
      else if (seenRule.has(r.id)) err(`дублирующийся id правила «${r.id}»`);
      seenRule.add(r.id);
      const watch = r.watch;
      if (watch.kind === 'queue' && !net.stations.some((s) => s.id === watch.station)) {
        err(`правило «${r.id}» смотрит на станцию «${watch.station}», а её нет`);
      }
      if (!(Number.isFinite(r.above) && r.above >= 0)) {
        err(`правило «${r.id}»: порог срабатывания должен быть числом ≥ 0`);
      }
      if (r.below !== undefined) {
        if (!(Number.isFinite(r.below) && r.below >= 0)) {
          err(`правило «${r.id}»: порог отпускания должен быть числом ≥ 0`);
        } else if (r.below > r.above) {
          err(`правило «${r.id}»: порог отпускания (${r.below}) выше порога срабатывания (${r.above}) — не отпустит никогда`);
        }
      }
      // The "+people" reaction and the delay: errors are loud and BEFORE the run
      const react = r.react;
      if (react !== undefined) {
        const st = net.stations.find((s) => s.id === react.station);
        if (st === undefined) err(`правило «${r.id}»: людей добавлять некуда — шага «${react.station}» нет`);
        else if (st.staffedBy === 'pool') {
          err(`правило «${r.id}»: шаг «${react.station}» ведут люди пула — «+люди» пока только для шагов со своими людьми`);
        }
        if (!(Number.isInteger(react.add) && react.add >= 1)) err(`правило «${r.id}»: добавить людей — целое число ≥ 1`);
      }
      if (r.delay !== undefined && !(Number.isFinite(r.delay) && r.delay >= 0)) {
        err(`правило «${r.id}»: задержка реакции — число ≥ 0`);
      }
    }

    if (people.length > 0 && pooledStations.length === 0) {
      issues.push({
        severity: 'warn',
        text:
          'люди заданы, но ни одна станция не берёт их из пула — включи это в инспекторе станции '
          + '(«👥 Кто работает»), иначе пул в прогоне не участвует',
      });
    }
    for (const st of net.stations) {
      if (st.staffedBy === 'pool') continue;
      if (people.some((r) => r.skills[st.id] !== undefined)) continue;
      if (people.length > 0 && pooledStations.length > 0) {
        issues.push({
          severity: 'warn',
          where: st.id,
          text: `станция «${st.id}» работает своими приборами, пока соседние берут людей из пула — так и задумано?`,
        });
      }
    }
  }

  // Edges may lead to a fork/join, so an "existing node" is not only a
  // station. Without this an edge into a join would be reported as an error.
  const forks = net.forks ?? [];
  const joins = net.joins ?? [];
  /* A delay node is a legitimate edge target too. Without this line any edge
     into a transit would be reported as "an edge to a non-existent node", and
     the feature would be unreachable while the code formally lives. */
  const transits = net.transits ?? [];
  const ids = new Set([...net.stations.map((s) => s.id), ...forks.map((f) => f.id), ...joins.map((j) => j.id),
    ...transits.map((t) => t.id)]);

  // ── Joins. A wrongly assembled join must fail loudly: a branch that
  // bypasses the join leaves the parent waiting forever, and that looks
  // like "the system is slow" rather than a model error.
  const stationIds = new Set(net.stations.map((s) => s.id));

  /**
   * 🔴 NAME RESERVATION MUST COVER ALL NODE KINDS, NOT ONLY STATIONS.
   *
   * A transit, a fork and a join are engine network nodes as well, and their id
   * goes into the same FLAT `nodes` list. The "id is reserved/forbidden" check
   * used to sit in the loop over stations and did not exist for the other kinds.
   *
   * MEASURED: a network with station "SHOP" and a transit with id "SINK" gave
   * 0 validation errors, while `toNetworkCfg` produced the nodes
   * `SRC:source | SHOP:station | SINK:transit | SINK:sink`: TWO nodes with one id.
   * The run silently computed the wrong network, and exactly the same JSON was
   * silently accepted by `importSandbox` — i.e. the input is reachable by hand,
   * via a file import. A fork with id "SRC" and a join with id "DLQ" passed too.
   *
   * JS service names are here for the same reason as for stations: a node id is
   * a key in Record stores (visitRatios/positions), and `toString` would return
   * an INHERITED function from them instead of undefined.
   */
  const reservableNodes: Array<{ id: string; what: string }> = [
    ...transits.map((t) => ({ id: t.id, what: 'дороги' })),
    ...forks.map((f) => ({ id: f.id, what: 'расщепителя' })),
    ...joins.map((j) => ({ id: j.id, what: 'барьера' })),
  ];
  for (const node of reservableNodes) {
    if (!node.id || node.id.trim() === '') continue; // an empty id is caught by the checks of the node's own kind
    if (node.id === SANDBOX_SINK || node.id === SANDBOX_SRC || node.id === SANDBOX_DLQ) {
      err(`id ${node.what} «${node.id}» зарезервирован`, node.id);
    } else if (FORBIDDEN_IDS.has(node.id)) {
      err(`id ${node.what} «${node.id}» запрещён (служебное имя JS-объекта ломает хранилища)`, node.id);
    }
  }

  /*
   * Transit checks. A malformed transit must not be accepted silently: a node
   * without an exit swallows the whole flow (requests leave and never come
   * back), and on screen that looks like "the system loses requests" rather
   * than a model error.
   */
  const seenTransit = new Set<string>();
  for (const tr of transits) {
    if (!tr.id || tr.id.trim() === '') err('у узла-задержки пустой id');
    else if (stationIds.has(tr.id)) err(`id «${tr.id}» занят станцией — узел не может быть и дорогой, и станцией`, tr.id);
    else if (seenTransit.has(tr.id)) err(`дублирующийся id узла-задержки «${tr.id}»`, tr.id);
    seenTransit.add(tr.id);
    if (!(tr.meanTime > 0)) {
      err(`дорога «${tr.id}»: время в пути ${tr.meanTime} — должно быть > 0 (нулевая дорога это просто ребро)`, tr.id);
    }
    if (!(tr.cv >= 0)) err(`дорога «${tr.id}»: cv ${tr.cv} — должен быть ≥ 0`, tr.id);
    if (tr.out.length === 0) err(`дорога «${tr.id}»: нет исходящих рёбер — заявки уедут и не вернутся`, tr.id);
    for (const e of tr.out) {
      if (e.to !== SANDBOX_SINK && e.to !== SANDBOX_DLQ && !ids.has(e.to)) {
        err(`дорога «${tr.id}»: ребро в несуществующий узел «${e.to}»`, tr.id);
      }
    }
    const sum = tr.out.reduce((a, e) => a + e.prob, 0);
    if (tr.out.length > 0 && Math.abs(sum - 1) > 1e-6) {
      err(`дорога «${tr.id}»: сумма вероятностей выхода ${sum.toFixed(4)} ≠ 1`, tr.id);
    }
  }

  for (const f of forks) {
    if (f.branches.length < 2) err(`расщепитель «${f.id}»: ветвей меньше двух — это не параллельность`, f.id);
    if (new Set(f.branches).size !== f.branches.length) err(`расщепитель «${f.id}»: одна ветвь указана дважды`, f.id);
    for (const b of f.branches) {
      // A branch may start with a transit ("in parallel we wait 72 h for a supplier") — the engine allows it
      if (!stationIds.has(b) && !transits.some((t) => t.id === b)) {
        err(`расщепитель «${f.id}»: ветвь «${b}» не станция и не дорога — ветвь без работы смысла не имеет`, f.id);
      }
    }
  }
  /*
   * A branch that bypasses the join must be caught here: a branch redirected
   * straight to SINK used to pass validation, and only the engine failed
   * during the run. In that case the parent is never assembled.
   */
  const joinIds = new Set(joins.map((j) => j.id));
  /*
   * A branch must REACH a join but need not lead into it directly.
   *
   * 🔴 The first version required a direct edge and rejected a perfectly
   * legitimate scenario — "parallel + join", then "+ station" on a branch:
   * the chain `S1_2 → S2 → JS1` was reported as an error and the run was blocked.
   * The check also ignored probability, so an edge into the join with prob = 0
   * ("the branch never goes there") counted as reaching it.
   */
  /*
   * The traversal used to follow stations only, so a branch "purchase → supplier transit → assembly" was reported
   * as "bypassing the join" (manufacturing case). A transit is a pass-through node of a branch just the same (the
   * engine allows a branch through a transit).
   */
  const outOfBranchNode = (id: string): SandboxEdge[] | undefined =>
    net.stations.find((x) => x.id === id)?.out ?? transits.find((x) => x.id === id)?.out;
  const reachesAnyJoin = (from: string): boolean => {
    const seen = new Set<string>([from]);
    const stack = [from];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const outs = outOfBranchNode(cur);
      if (outs === undefined) continue;
      for (const e of outs) {
        if (e.prob <= P_MIN) continue; // a zero-probability edge is not a path
        if (joinIds.has(e.to)) return true;
        if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
      }
    }
    return false;
  };
  for (const f of forks) {
    for (const b of f.branches) {
      if (outOfBranchNode(b) === undefined) continue; // reported above
      if (!reachesAnyJoin(b)) {
        err(`ветвь «${b}» уходит мимо барьера — собранный родитель не дождётся её никогда`, b);
      }
    }
  }

  for (const j of joins) {
    if (j.out.length === 0) err(`барьер «${j.id}»: нет выхода — собранная заявка исчезнет`, j.id);
    for (const e of j.out) {
      if (e.to !== SANDBOX_SINK && !ids.has(e.to)) err(`барьер «${j.id}»: ребро в несуществующий узел «${e.to}»`, j.id);
      if (e.retry !== undefined) err(`барьер «${j.id}»: политика повторов на выходе барьера запрещена`, j.id);
    }
    if (j.require !== undefined) {
      /*
       * The comparison used to be against the MAXIMUM over all forks, so a join
       * with require=3 fed by a two-branch fork passed. We compare with its own
       * fork: the one whose branches lead into this very join.
       */
      // a transit branch feeds the join just like a station branch
      const feeding = forks.filter((f) =>
        f.branches.some((b) => outOfBranchNode(b)?.some((e) => e.to === j.id) === true));
      const k = feeding.length > 0 ? Math.min(...feeding.map((f) => f.branches.length)) : 0;
      if (!(Number.isInteger(j.require) && j.require >= 1)) err(`барьер «${j.id}»: «дождаться» — целое ≥ 1`, j.id);
      else if (k > 0 && j.require > k) {
        err(`барьер «${j.id}»: ждёт ${j.require} ветвей, а кормящий расщепитель даёт ${k} — заявка не выйдет никогда`, j.id);
      }
    }
  }
  if (forks.length > 0 && joins.length === 0) {
    err('есть расщепитель, но нет барьера: ветви разойдутся и родитель не соберётся');
  }
  if (joins.length > 0 && forks.length === 0) {
    err('есть барьер, но нет расщепителя: собирать нечего');
  }

  // station parameters
  for (const st of net.stations) {
    /*
     * The error names the field THE SAME WAY it is labelled on screen: a user used
     * to read "[BAR] serviceMean must be > 0" next to the field labelled
     * "service time" and had to guess what to fix. The field name from
     * the export stays in parentheses so that the message matches the network file.
     */
    if (!(Number.isFinite(st.serviceMean) && st.serviceMean > 0)) err('«Время обслуживания» (serviceMean) должно быть > 0', st.id);
    if (!(Number.isFinite(st.serviceCv) && st.serviceCv >= 0)) err('«Разброс времени» (serviceCv) должен быть ≥ 0', st.id);
    // A step's own patience: mean ≥ 0 (0 — none of its own)
    if (st.patienceMean !== undefined && !(Number.isFinite(st.patienceMean) && st.patienceMean >= 0)) err('«Терпение на шаге» (patienceMean) — число ≥ 0', st.id);
    for (const t of patienceShapeProblems(st)) err(`терпение на шаге: ${t}`, st.id);
    if (!(Number.isInteger(st.servers) && st.servers >= 1 && st.servers <= MAX_SERVERS)) err(`«Исполнителей» (servers) — целое от 1 до ${MAX_SERVERS}`, st.id);
    if (st.staffing !== undefined) {
      try {
        validateStaffing(st.staffing);
        for (const step of st.staffing.steps) {
          if (step.servers > MAX_SERVERS) err(`расписание смен: ${step.servers} приборов — максимум ${MAX_SERVERS}`, st.id);
        }
        for (const b of st.staffing.breaks ?? []) {
          if ((b.servers ?? 0) > MAX_SERVERS) err(`перерыв смены: ${b.servers} приборов — максимум ${MAX_SERVERS}`, st.id);
        }
      } catch (e) {
        err(e instanceof Error ? e.message : String(e), st.id);
      }
    }
    // "Finish the queue": the same rejections as the engine's, but before the run and with the step's address
    if (st.finishQueue !== undefined) {
      if (typeof st.finishQueue !== 'boolean') err('«доработать очередь» — да/нет', st.id);
      else if (st.finishQueue) {
        if (st.staffedBy === 'pool') err('«доработать очередь» у шага с людьми из пула не поддержан — смены там у людей', st.id);
        else if (st.staffing === undefined && net.calendar === undefined) err('«доработать очередь» без смен (и без календаря) ничего не значит — смена не кончается', st.id);
        if ((net.rules ?? []).some((r) => r.react?.station === st.id)) err('«доработать очередь» вместе с правилом «+люди» на этот шаг не поддержан', st.id);
      }
    }
    if (st.servicePace !== undefined) {
      try { validateServicePace(st.servicePace); } catch (e) { err(e instanceof Error ? e.message : String(e), st.id); }
    }
    // The same bounds as the engine's, but in words at the step rather than as a run exception
    if (st.preemption !== undefined) {
      if (st.preemption !== 'resume' && st.preemption !== 'repeat') err(`прерывание — resume или repeat, а не «${String(st.preemption)}»`, st.id);
      if ((net.source.classes ?? []).length === 0) err('прерывание по приоритету без классов заявок — прерывать некому: задайте классы с приоритетами', st.id);
      if (st.staffedBy === 'pool') err('прерывание на шаге из пула людей не поддержано — у работы есть владелец-человек', st.id);
    }
    if (st.preemptionSetup !== undefined) {
      if (st.preemption === undefined) err('переналадка за прерывание без режима прерывания — платить некому', st.id);
      if (!(Number.isFinite(st.preemptionSetup) && st.preemptionSetup >= 0)) err('переналадка за прерывание — время ≥ 0', st.id);
    }
    // Agent, subtasks, fitness — in words at the step
    if (st.agent !== undefined || st.subtasks !== undefined || st.agentFit !== undefined) for (const t of agentProblems(net, st)) err(t, st.id);
    if (st.rate !== undefined && !(Number.isFinite(st.rate) && st.rate >= 0)) err('ставка — число ≥ 0 (или пусто = учебная цена прибора)', st.id);
    if (st.inputCap !== undefined && !(Number.isInteger(st.inputCap) && st.inputCap >= 0)) {
      err('inputCap — целое ≥ 0 (или пусто = ∞)', st.id);
    }
    // edges
    if (st.out.length === 0) {
      err('нет исходящих рёбер', st.id);
    } else {
      let sum = 0;
      for (const e of st.out) {
        if (!(Number.isFinite(e.prob) && e.prob >= 0 && e.prob <= 1)) err(`prob ребра → ${e.to} вне [0,1]`, st.id);
        else sum += e.prob;
        if (e.to !== SANDBOX_SINK && !ids.has(e.to)) err(`ребро в несуществующий узел «${e.to}»`, st.id);
        if (e.retry !== undefined) {
          const r = e.retry;
          if (!(Number.isInteger(r.maxAttempts) && r.maxAttempts >= 1 && r.maxAttempts <= MAX_RETRY_ATTEMPTS)) {
            err(`попытки на ребре → ${e.to}: целое 1..${MAX_RETRY_ATTEMPTS}`, st.id);
          }
          const b = r.backoff;
          if (b !== undefined) {
            if (b.kind === 'const' && !(Number.isFinite(b.delay) && b.delay >= 0)) {
              err(`пауза повтора → ${e.to} должна быть ≥ 0`, st.id);
            }
            if (b.kind === 'expo') {
              if (!(Number.isFinite(b.base) && b.base > 0)) err(`база backoff → ${e.to} должна быть > 0`, st.id);
              if (b.factor !== undefined && !(Number.isFinite(b.factor) && b.factor >= 1)) {
                err(`множитель backoff → ${e.to} должен быть ≥ 1`, st.id);
              }
              if (b.cap !== undefined && !(Number.isFinite(b.cap) && b.cap > 0)) {
                err(`потолок backoff → ${e.to} должен быть > 0`, st.id);
              }
            }
          } else {
            issues.push({
              severity: 'warn',
              where: st.id,
              text: `повторы → ${e.to} без паузы: при отказе «занято» все попытки сгорают в один момент — задай backoff`,
            });
          }
          // On a forward edge a leak into the DLQ is possible only through an admission rejection,
          // which the analytic overlay does not model at all — warn explicitly
          const targetCap = net.stations.find((s) => s.id === e.to)?.inputCap;
          if (e.to !== st.id && targetCap !== undefined) {
            issues.push({
              severity: 'warn',
              where: st.id,
              text: `повторы → ${e.to} при конечном буфере цели: потери в DLQ идут через отказ приёма — оверлей их не видит, верь DES`,
            });
          }
        }
      }
      if (Math.abs(sum - 1) > EPS_PROB) err(`Σprob = ${sum.toFixed(4)} ≠ 1`, st.id);
    }
  }
  // Shared resources and step resource sets: validated by the same check as the engine (single source of truth)
  if ((net.assets?.length ?? 0) > 0 || net.stations.some((s) => (s.needs?.length ?? 0) > 0 || (s.keep?.length ?? 0) > 0 || (s.release?.length ?? 0) > 0)) {
    try {
      // Holding along a path segment: the check needs the graph (entry, edges, buffer, transits, fork/join); otherwise a flat node list is enough
      const spanNet = net.stations.some((x) => x.keep !== undefined || x.release !== undefined);
      const flow = (out: SandboxEdge[]): Array<{ to: string; prob: number }> => (spanNet ? out.map((e) => ({ to: e.to, prob: e.prob })) : []);
      validateAssets({
        nodes: [
          ...(spanNet ? [{ id: SANDBOX_SRC, kind: 'source' as const, interarrival: { kind: 'exponential' as const, mean: 1 }, route: sourceRoute(net) }] : []),
          ...net.stations.map((s) => ({
            id: s.id, kind: 'station' as const, servers: 1, service: { kind: 'exponential' as const, mean: 1 }, out: flow(s.out),
            ...(s.needs ? { needs: s.needs } : {}),
            ...(s.keep ? { keep: s.keep } : {}),
            ...(s.release ? { release: s.release } : {}),
            ...(spanNet && s.inputCap !== undefined ? { inputCap: s.inputCap } : {}),
          })),
          ...(spanNet ? [
            ...(net.transits ?? []).map((t) => ({ id: t.id, kind: 'transit' as const, time: { kind: 'exponential' as const, mean: 1 }, out: flow(t.out) })),
            ...(net.forks ?? []).map((f) => ({ id: f.id, kind: 'fork' as const, branches: f.branches })),
            ...(net.joins ?? []).map((j) => ({ id: j.id, kind: 'join' as const, out: flow(j.out) })),
          ] : []),
        ],
        ...(net.resources ? { resources: net.resources.map((r) => ({ id: r.id, skills: r.skills })) } : {}),
        ...(net.assets ? { assets: net.assets } : {}),
      });
    } catch (e) {
      err(e instanceof Error ? e.message : String(e));
    }
  }

  // the source route exists
  const route = sourceRoute(net);
  if (!ids.has(route)) err(`вход источника «${route}» не существует`, SANDBOX_SRC);

  /**
   * WHETHER AN EDGE IS PASSABLE for the reachability graph.
   *
   * 🔴 Found by a LIVE MEASUREMENT in the browser, not by a test: a new edge is
   * created with `prob = 0`, and the network "urgent → S2, regular → S3" was at once
   * reported as "S3 is unreachable from the source" — although the engine does
   * send requests along that edge. The reason: when a class has EXACTLY ONE edge
   * open to it, `pickEdge` returns it without a draw and `prob` means nothing.
   * Reachability computed from `prob` alone blocked building two-stage routes.
   *
   * So an edge is passable if it has a probability OR it is the only open exit
   * for some class.
   */
  const knownClsIds = (net.source.classes ?? []).map((c) => c.id);
  const passable = (out: SandboxEdge[], e: SandboxEdge): boolean => {
    /*
     * With per-class shares, passability is decided by the CLASS share, not the common
     * `prob`: "prob 0 but 1 for class P" is a live edge (else a false "unreachable"), "prob 1 but
     * 0 for all classes" is a dead one. A class without a key uses `prob`.
     */
    if (e.probByClass !== undefined && knownClsIds.length > 0) {
      const pbc = e.probByClass;
      return knownClsIds.some((cid) => {
        if (e.classes !== undefined && !e.classes.includes(cid)) return false;
        const w = Object.hasOwn(pbc, cid) ? pbc[cid]! : e.prob;
        if (w > P_MIN) return true;
        // the class's only open exit (an explicit zero is excluded from the open ones — hence e itself)
        const open = out.filter((x) => (x.classes === undefined || x.classes.includes(cid)) && !zeroForClass(x, cid));
        return open.length === 1 && open[0] === e;
      });
    }
    if (e.prob > P_MIN) return true;
    if (knownClsIds.length === 0 || !out.some((x) => x.classes !== undefined)) return false;
    return knownClsIds.some((cid) => {
      const open = out.filter((x) => x.classes === undefined || x.classes.includes(cid));
      return open.length === 1 && open[0] === e;
    });
  };
  // reachability: every station from the source; SINK from every station
  const adj = new Map<string, string[]>();
  for (const st of net.stations) {
    adj.set(
      st.id,
      st.out.filter((e) => passable(st.out, e) && (e.to === SANDBOX_SINK || ids.has(e.to))).map((e) => e.to),
    );
    // Agent escalation is a route branch to a human step (the edge appears on expansion)
    const a = st.agent;
    if (a?.escalateTo !== undefined && (a.escalateShare ?? 0) > 0 && ids.has(a.escalateTo)) adj.get(st.id)!.push(a.escalateTo);
    // Pool-agent escalation: a branch from every step where the agent works
    if (st.staffedBy === 'pool') {
      for (const r of net.resources ?? []) {
        const to = poolAgentCore(r)?.escalateTo;
        if (to !== undefined && r.skills[st.id] !== undefined && ids.has(to)) adj.get(st.id)!.push(to);
      }
    }
  }
  /* A transit is a full node of the reachability graph too. Without this block
     a station feeding a transit would be reported as "SINK is unreachable from
     the station": the path to the sink goes THROUGH the transit, which was not
     in the graph. That would be a false error on EVERY valid network with a
     delivery leg (caught by the regression test "a valid network has no errors"). */
  for (const tr of transits) {
    adj.set(
      tr.id,
      tr.out.filter((e) => passable(tr.out, e) && (e.to === SANDBOX_SINK || ids.has(e.to))).map((e) => e.to),
    );
  }
  // Forks and joins are full nodes of the reachability graph. Without them branches
  // would count as unreachable from the source (the path goes through the fork), and
  // SINK as unreachable from the branches (the exit goes through the join): two false
  // errors on EVERY valid parallel block.
  for (const f of forks) adj.set(f.id, [...f.branches]);
  for (const j of joins) {
    adj.set(j.id, j.out.filter((e) => passable(j.out, e) && (e.to === SANDBOX_SINK || ids.has(e.to))).map((e) => e.to));
  }
  if (ids.has(route)) {
    const fromSrc = new Set<string>([route]);
    const stack = [route];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const nx of adj.get(cur) ?? []) {
        if (nx !== SANDBOX_SINK && !fromSrc.has(nx)) {
          fromSrc.add(nx);
          stack.push(nx);
        }
      }
    }
    for (const st of net.stations) {
      if (!fromSrc.has(st.id)) err('станция недостижима от источника', st.id);
    }
  }
  // SINK from every station: a reverse traversal from SINK over the transposed graph
  const canReachSink = new Set<string>();
  {
    const rev = new Map<string, string[]>();
    for (const [from, tos] of adj) {
      for (const to of tos) {
        const arr = rev.get(to) ?? [];
        arr.push(from);
        rev.set(to, arr);
      }
    }
    const stack = [...(rev.get(SANDBOX_SINK) ?? [])];
    for (const s of stack) canReachSink.add(s);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const pr of rev.get(cur) ?? []) {
        if (!canReachSink.has(pr)) {
          canReachSink.add(pr);
          stack.push(pr);
        }
      }
    }
  }
  for (const st of net.stations) {
    if (!canReachSink.has(st.id)) err('из станции недостижим SINK', st.id);
  }

  // warning (non-blocking): a finite inputCap — the overlay does not model losses
  for (const st of net.stations) {
    if (st.inputCap !== undefined && Number.isInteger(st.inputCap) && st.inputCap >= 0) {
      issues.push({
        severity: 'warn',
        where: st.id,
        text: 'конечный буфер (inputCap): аналитический оверлей не учитывает потери/блокировку — верь DES',
      });
    }
  }

  // event budget: a heavy run freezes the tab → error, the run is blocked
  if (run !== undefined && issues.filter((i) => i.severity === 'error').length === 0) {
    try {
      const budget = run.eventBudget ?? SANDBOX_EVENT_BUDGET;
      const n = estimateEventCount(net, run.horizon, run.replications, { throughTransits: true });
      if (n > budget) {
        err(`сеть слишком тяжёлая для прогона: ~${Math.round(n)} событий (бюджет ${budget}); снизь λ/horizon/репликации`);
      }
    } catch {
      /* degenerate visitRatios — the edge errors are already caught above */
    }
  }

  // warnings (non-blocking): analytic ρ ≥ 0.95
  if (issues.filter((i) => i.severity === 'error').length === 0) {
    try {
      // Load of a step with an agent is computed on the expanded network (time ÷ speed, rework loop, escalation branch)
      const an = expandAgents(net);
      const lam = effectiveLambda(an);
      for (const st of an.stations) {
        /**
         * A pool station has no servers of its own and `servers` has no effect —
         * dividing by it would raise an alarm about a number that does not exist
         * in the model. The load of the SHARED pool is computed below, as one number.
         */
        if (st.staffedBy === 'pool') continue;
        /**
         * 🔴 The threshold used to be computed from the STATION's τ, while with
         * classes the station serves a mix. For {0.25 @ τ=0.2} + {0.75 @ τ=2}
         * the real work is 1.55 against the station's 1: the DES was jammed (ρ=1.000)
         * with NO warning at all — the check was looking past the physics.
         */
        /**
         * A station with SHIFTS has two loads — at full shift (the one the overlay
         * uses) and by mean capacity over the period. Reporting only the first one
         * understates it: measured ρ=0.40 against an actual 0.84. The text lives in
         * `stationLoadWarning` so that the regression test pins the VISIBLE line
         * rather than the mere fact that "a warning appeared".
         */
        const warnText = stationLoadWarning(an, st, lam[st.id] ?? 0);
        if (warnText !== null) {
          issues.push({ severity: 'warn', where: st.id, text: warnText });
        }
      }
      /**
       * POOL load — the only meaningful "ρ" when people are shared.
       * Demand is counted in person-hours (work time divided by skill speed),
       * capacity in people adjusted for shifts. This is an ESTIMATE: who exactly
       * takes a request is known only from a run, so the mean speed of those able is used.
       */
      const people = net.resources ?? [];
      if (usesResourcePool(net) && people.length > 0) {
        let demand = 0;
        for (const st of an.stations) {
          if (st.staffedBy !== 'pool') continue;
          const speeds = people.filter((r) => r.skills[st.id] !== undefined).map((r) => r.skills[st.id]!);
          if (speeds.length === 0) continue;
          const meanSpeed = speeds.reduce((a, b) => a + b, 0) / speeds.length;
          demand += ((lam[st.id] ?? 0) * st.serviceMean) / meanSpeed;
        }
        const capacity = people.reduce((acc, r) => acc + shiftShare(r.staffing), 0);
        const rhoPool = capacity > 0 ? demand / capacity : Number.POSITIVE_INFINITY;
        if (rhoPool >= 0.95) {
          issues.push({
            severity: 'warn',
            text:
              `загрузка ПУЛА ≈ ${rhoPool.toFixed(2)} ≥ 0.95 — людей впритык или не хватает `
              + '(спрос в человеко-часах против людей в смене; кто именно возьмёт заявку, покажет замер)',
          });
        }
      }
    } catch {
      /* degenerate system (a p=1 loop) — the edge errors are already caught above */
    }
  }

  // Core observation-series budget: a model used to pass validation and fail only after Run
  // (a telemetry budget error of 500000, measured on 202 nodes with a pool) — silent before
  // the launch, and the "increase bucket" advice cannot be followed in the UI. Now it is reported at once, with a reason.
  // Batch and space: the rule is checked before the run (as in the engine), with a "trust the DES" warning
  for (const tr of net.transits ?? []) {
    const b = tr.batch;
    if (b !== undefined) {
      if (b.size === undefined && b.timeout === undefined && b.period === undefined) err('партия: нужен выпуск — до N, до T или по расписанию', tr.id);
      if (b.size !== undefined && !(Number.isInteger(b.size) && b.size >= 1)) err('партия: N — целое ≥ 1', tr.id);
      if ([b.timeout, b.period].some((v) => v !== undefined && !(Number.isFinite(v) && v > 0))) err('партия: T и период — > 0', tr.id);
      if (b.offset !== undefined && (b.period === undefined || !(Number.isFinite(b.offset) && b.offset >= 0))) err('партия: первое отправление — ≥ 0 и только вместе с периодом', tr.id);
    }
    if (tr.capacity !== undefined && !(Number.isInteger(tr.capacity) && tr.capacity >= 1)) err('место: вместимость — целое ≥ 1', tr.id);
    if (b?.size !== undefined && tr.capacity !== undefined && b.size > tr.capacity && b.timeout === undefined && b.period === undefined) {
      err(`партия: N = ${b.size} больше вместимости ${tr.capacity}, а таймаута и рейса нет — место встанет навсегда`, tr.id);
    }
    // the first trip is later than the end of the run — everything would silently keep waiting for the trip
    const firstTrip = b?.period === undefined ? undefined : (b.offset ?? b.period);
    if (run !== undefined && firstTrip !== undefined && firstTrip > run.horizon) {
      issues.push({ severity: 'warn', where: tr.id, text: `партия: первый рейс в ${firstTrip} — позже конца прогона ${run.horizon}; все единицы останутся ждать рейса` });
    }
    if (b !== undefined || tr.capacity !== undefined) {
      issues.push({
        severity: 'warn',
        where: tr.id,
        text: `${b !== undefined ? 'партия' : 'место с вместимостью'}: аналитический оверлей не учитывает ожидание рейса и блокировку — верь DES`,
      });
    }
  }

  // An external party that is on average slower than the contractual lead time is a finding, not silence
  for (const tr of net.transits ?? []) {
    const c = tr.external?.contractTime;
    if (c !== undefined && tr.meanTime > c) {
      issues.push({
        severity: 'warn',
        where: tr.id,
        text: `внешний участник «${tr.external!.party}»: среднее время ${tr.meanTime} дольше договорного ${c} — срок срывается в среднем, не только в хвосте`,
      });
    }
  }

  // The full series does not fit: the run cuts the breakdowns itself and names what was cut (a warning);
  // an error only when even the minimal series does not fit
  const tel = sandboxTelemetryPlan(net);
  if ('error' in tel) err(tel.error);
  else if (tel.cut.length > 0) {
    issues.push({
      severity: 'warn',
      text: `ряд наблюдения не влезает в потолок ядра (${SERIES_POINT_BUDGET.toLocaleString('ru-RU')} значений) — `
        + `прогон пойдёт без: ${tel.cut.join('; ')}. Итоговые метрики это не трогает, только графики по времени`,
    });
  }

  return issues;
}

/* ───────────────────────── Visit ratios ───────────────────────── */

/**
 * Effective visit ratios: v_j = e_j + Σ_i v_i·p_ij,
 * where e is the unit inflow from the source. Rework loops are allowed.
 * Solves (I − Pᵀ)·v = e with a small Gaussian elimination with partial pivoting.
 */
/**
 * Whether the net has at least one edge closed to some job class.
 *
 * ONE predicate for everyone who must refuse: the flow equations (`analyticOverlay`),
 * the per-class reference (`classFrameRefusal`), the sensitivity levers. Three copies
 * of the condition would drift apart — one would be forgotten, and exactly there the
 * tool would start computing with wrong λ without saying a word.
 */
/**
 * Builder nodes that jobs of the class ACTUALLY reach.
 *
 * The UI-side twin of the engine's `reachableFor`: a traversal from the source entry
 * over the edges open to this class, expanding forks. The same computation lives in
 * two places — the price of the builder having to name the error before the run
 * button, while the engine must never let a net with a per-class dead end into a run.
 */
export function reachableForClass(net: SandboxNet, cid: string): Set<string> {
  const outOf = new Map<string, SandboxEdge[]>([
    ...net.stations.map((s) => [s.id, s.out] as const),
    ...(net.transits ?? []).map((t) => [t.id, t.out] as const),
    ...(net.joins ?? []).map((j) => [j.id, j.out] as const),
  ]);
  const forks = new Map((net.forks ?? []).map((f) => [f.id, f.branches] as const));
  const seen = new Set<string>();
  const queue: string[] = [sourceRoute(net)];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const branches = forks.get(id);
    if (branches !== undefined) {
      for (const b of branches) queue.push(b);
      continue;
    }
    for (const e of outOf.get(id) ?? []) {
      if (e.classes !== undefined && !e.classes.includes(cid)) continue;
      if (zeroForClass(e, cid)) continue; // an explicit zero share for the class closes the edge to that class
      queue.push(e.to);
    }
  }
  return seen;
}

/**
 * Why a class was NEVER served at a node.
 *
 * The UI used to explain zero served jobs with a single reason — "capacity does not
 * reach them" — and sent the user off to fix priorities and servers. With per-class
 * routing the reason is different, and it is the USER'S OWN DECISION: jobs of this
 * type do not go here. Different diseases behind the same zero in the column.
 */
export function zeroServedReason(net: SandboxNet, stationId: string, classId: string): 'no-route' | 'starved' {
  return reachableForClass(net, classId).has(stationId) ? 'starved' : 'no-route';
}

/** The route depends on the class: an "open to" list or a per-class share. */
const classRouted = (e: SandboxEdge): boolean => e.classes !== undefined || e.probByClass !== undefined;
/** The edge is closed to the class by an explicit zero in its own share. */
const zeroForClass = (e: SandboxEdge, cid: string): boolean => (
  e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) && e.probByClass[cid] === 0
);
/** Whether any edge has path-tag consequences (the share depends on the job's history — the analytics cannot know it). */
export function hasTagRoutes(net: SandboxNet): boolean {
  const t = (e: SandboxEdge): boolean => e.probByTag !== undefined;
  return net.stations.some((s) => s.out.some(t)) || (net.transits ?? []).some((x) => x.out.some(t)) || (net.joins ?? []).some((j) => j.out.some(t));
}
const TAG_ROUTES_MSG = 'В сети есть последствия пропуска шага (доля ребра зависит от пути заявки): уравнения потока считают постоянные доли `prob` и не помнят, где заявка была. Судить по замеру DES.';
/** Whether any edge has time windows (the analytics does not know them and refuses). */
export function hasTimeRoutes(net: SandboxNet): boolean {
  const t = (e: SandboxEdge): boolean => e.when !== undefined;
  return net.stations.some((s) => s.out.some(t)) || (net.transits ?? []).some((x) => x.out.some(t)) || (net.joins ?? []).some((j) => j.out.some(t));
}
const TIME_ROUTES_MSG = 'В сети есть рёбра с окнами времени («ночью — сюда, днём — туда»): уравнения потока считают постоянные доли `prob` и не знают, что маршрут меняется по часам. Судить по замеру DES.';
export function hasClassRoutes(net: SandboxNet): boolean {
  return net.stations.some((s) => s.out.some(classRouted))
    || (net.transits ?? []).some((t) => t.out.some(classRouted))
    || (net.joins ?? []).some((j) => j.out.some(classRouted));
}

/**
 * `throughTransits` — roads (transits) are nodes of the system too: flow through a road reaches the steps BEHIND it
 * (without this their visits are zero and the event budget is underestimated). The output then also holds road visits
 * (by road id). Without the option the behaviour is the old one (steps only; ρ / loops rely on it — their numbers do not change).
 */
export function visitRatios(net: SandboxNet, opts: { throughTransits?: boolean } = {}): Record<string, number> {
  const nodes: ReadonlyArray<{ id: string; out: readonly SandboxEdge[] }> = opts.throughTransits === true ? [...net.stations, ...(net.transits ?? [])] : net.stations;
  const ids = nodes.map((s) => s.id);
  const n = ids.length;
  const idx = new Map(ids.map((id, i) => [id, i] as const));

  // A[j][i] = δ_ji − p_ij
  const A: number[][] = Array.from({ length: n }, (_, j) =>
    Array.from({ length: n }, (_, i) => (i === j ? 1 : 0)),
  );
  for (const st of nodes) {
    const i = idx.get(st.id)!;
    for (const e of st.out) {
      const j = idx.get(e.to);
      // On a SELF-LOOP with a retry policy part of the flow leaves to the DLQ — use p_eff;
      // on a forward edge prob is a routing probability and the correction would be wrong
      const isSelfLoop = e.to === st.id;
      if (j !== undefined) {
        A[j]![i]! -= e.retry && isSelfLoop ? effectiveRetryProb(e.prob, e.retry.maxAttempts) : e.prob;
      }
    }
  }
  const b: number[] = new Array<number>(n).fill(0);
  const r = idx.get(sourceRoute(net));
  if (r === undefined) throw new Error('visitRatios: вход источника не найден среди станций');
  b[r] = 1;

  // Gaussian elimination with partial pivoting
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row]![col]!) > Math.abs(A[piv]![col]!)) piv = row;
    }
    if (Math.abs(A[piv]![col]!) < 1e-12) {
      throw new Error('visitRatios: вырожденная система (замкнутая p=1 петля без выхода?)');
    }
    if (piv !== col) {
      [A[col], A[piv]] = [A[piv]!, A[col]!];
      [b[col], b[piv]] = [b[piv]!, b[col]!];
    }
    for (let row = col + 1; row < n; row++) {
      const f = A[row]![col]! / A[col]![col]!;
      if (f === 0) continue;
      for (let k = col; k < n; k++) A[row]![k]! -= f * A[col]![k]!;
      b[row]! -= f * b[col]!;
    }
  }
  const x: number[] = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let s = b[row]!;
    for (let k = row + 1; k < n; k++) s -= A[row]![k]! * x[k]!;
    x[row] = s / A[row]![row]!;
  }

  // Object.create(null) is defence in depth: an id '__proto__' on a plain object
  // would replace the prototype instead of storing a number (NaN without an error)
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  ids.forEach((id, i) => {
    out[id] = x[i]!;
  });
  return out;
}

/** Effective arrival rate at a station: λ·v_i. */
export function effectiveLambda(net: SandboxNet): Record<string, number> {
  const v = visitRatios(net);
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const st of net.stations) out[st.id] = net.source.lambda * (v[st.id] ?? 0);
  return out;
}

/* ───────────────────────── Analytic overlay ───────────────────────── */

export interface OverlayStation {
  /** effective λ at the node */
  lambda: number;
  rho: number;
  /** SCV of the arrival flow (after decomposition, with Whitt's splitting correction) */
  ca2: number;
  /** SCV of the departure flow (Whitt): Cd² = 1 + (1−ρ²)(Ca²−1) + (ρ²/√c)(Cs²−1) */
  cd2: number;
  /** Wq by Kingman–Sakasegawa (kingmanWqMultiServer, same as predict/estimate); ρ≥1 → Infinity */
  wq: number;
  /** true — the station has a finite inputCap: the overlay ignores losses/blocking (trust the DES) */
  capApprox: boolean;
}

export interface SandboxOverlay {
  stations: Record<string, OverlayStation>;
  /** true — the net has loops: decomposition by a single fixed-point iteration */
  approx: boolean;
  /**
   * The reason why there is NO analytic reference (undefined — there is one).
   *
   * Staying silent here is not an option. `visitRatios` solves the flow equations
   * over stations and knows nothing about fork/join: an edge into a fork points to
   * a node that is not among the stations, so the branches come out unreachable
   * and get v = 0 — that is ρ = 0 and Wq = 0 WITHOUT a single error. An empty
   * overlay next to a DES measurement reads as "the analytics says all is well",
   * and that is the worst kind of lie: a plausible one.
   *
   * There are no closed forms for nets with a join barrier in general; instead
   * there are the bounds `max_i W_i ≤ W_join ≤ Σ_i W_i` (see `@ops/analytic/forkjoin`).
   */
  unavailable?: string;
  /**
   * The net defines patience, and the overlay (Kingman/Sakasegawa) knows nothing about it.
   *
   * Silence is ruled out for the same reason as with fork/join, only here the lie
   * is ONE-SIDED and therefore more plausible: the formula assumes everyone waits
   * to the end, so it OVERSTATES the queue and the wait, and at ρ≥1 it yields
   * infinity where the real system simply loses customers. The exact reference for
   * a single-node M/M/c+M is `erlangA` in @ops/analytic; a network has no closed
   * forms, so the overlay stays but is declared an UPPER BOUND, not an estimate.
   */
  ignoresPatience?: boolean;
  /**
   * The net has a shift schedule, and the overlay treats capacity as constant.
   *
   * It takes `servers` (the headcount), so in the hours when fewer people are on
   * shift it understates utilization and the queue; and "averaging the capacity"
   * is exactly the trap shift schedules exist to expose: average capacity hides
   * the dip. The number stays but is declared a FULL-SHIFT GUIDE VALUE.
   */
  ignoresStaffing?: boolean;
  /**
   * The net has CLASSES, and the overlay computes one aggregated flow.
   *
   * It is right "on average" — and that is exactly why it is dangerous: next to
   * the class table its Wq reads as the wait of EACH class, whereas reordering
   * priorities does not change the aggregate at all (conservation law) but changes
   * the per-class waits several-fold. The same defect as with the join barrier:
   * a plausible number.
   */
  aggregatesClasses?: boolean;
}

/** Whether the net has parallel branches with a join. */
export function hasForkJoin(net: SandboxNet): boolean {
  return (net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0;
}

/** Topological order of the stations (Kahn); null — there is a cycle. */
function topoOrder(net: SandboxNet): string[] | null {
  const ids = net.stations.map((s) => s.id);
  const idSet = new Set(ids);
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const st of net.stations) {
    for (const e of st.out) {
      if (idSet.has(e.to) && e.prob > P_MIN) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    const st = net.stations.find((s) => s.id === cur)!;
    for (const e of st.out) {
      if (!idSet.has(e.to) || e.prob <= P_MIN) continue;
      const d = (indeg.get(e.to) ?? 0) - 1;
      indeg.set(e.to, d);
      if (d === 0) queue.push(e.to);
    }
  }
  return order.length === ids.length ? order : null;
}

/**
 * A deterministic station traversal order for the decomposition that does NOT
 * depend on the insertion order of nodes in the array: Kahn picking the smallest
 * id among the ready ones; on a cycle (no nodes with indeg=0) — the smallest id
 * among the remaining ones (a loop component is traversed in lexicographic
 * order). For an acyclic net this is a valid topological order.
 */
function iterationOrder(net: SandboxNet): string[] {
  const ids = [...net.stations.map((s) => s.id)].sort();
  const idSet = new Set(ids);
  const indeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const outAdj = new Map<string, string[]>();
  for (const st of net.stations) {
    const tos = st.out
      .filter((e) => idSet.has(e.to) && e.prob > P_MIN && e.to !== st.id)
      .map((e) => e.to);
    outAdj.set(st.id, tos);
    for (const to of tos) indeg.set(to, (indeg.get(to) ?? 0) + 1);
  }
  const remaining = new Set(ids);
  const ready = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const order: string[] = [];
  while (remaining.size > 0) {
    ready.sort();
    let cur = ready.shift();
    while (cur !== undefined && !remaining.has(cur)) cur = ready.shift();
    if (cur === undefined) {
      // cycle: take the smallest id among the remaining ones
      cur = [...remaining].sort()[0]!;
    }
    remaining.delete(cur);
    order.push(cur);
    for (const to of outAdj.get(cur) ?? []) {
      if (!remaining.has(to)) continue;
      const d = (indeg.get(to) ?? 0) - 1;
      indeg.set(to, d);
      if (d === 0) ready.push(to);
    }
  }
  return order;
}

/**
 * The "📐 the overlay does NOT know everything about this net" banner — as a
 * LIST, not as markup.
 *
 * While the text lived right in the JSX, the `aggregatesClasses` field was not
 * read ANYWHERE, and its test was decorative — it checked that the flag gets set,
 * not that the user sees it. Here the text became a value, and the regression
 * test catches the VISIBLE string.
 */
export function overlayCaveats(ov: SandboxOverlay): string[] {
  const out: string[] = [];
  if (ov.ignoresPatience === true) {
    out.push(
      'Терпение он не учитывает: считает, что дожидаются ВСЕ, поэтому его Wq и очередь — '
      + 'верхняя граница, а при ρ≥1 он даёт ∞ там, где живая система теряет клиентов. '
      + `Точный эталон — ниже, блок «${ERLANG_A_TITLE}» (там же сказано, если он неприменим).`,
    );
  }
  if (ov.ignoresStaffing === true) {
    out.push(
      'Смены он не учитывает: мощность берётся постоянной (штат станции или все люди пула '
      + 'круглосуточно), поэтому в часы неполной смены загрузка и очередь ЗАНИЖЕНЫ. Это '
      + 'ориентир при полной смене, а не оценка. '
      + `Поступенчатая оценка — ниже, блок «${PSA_TITLE_PREFIX}».`,
    );
  }
  if (ov.aggregatesClasses === true) {
    out.push(
      'Классы он усредняет: время обслуживания берётся СМЕСЬЮ по долям (Σ доля_k·τ_k), а '
      + 'очередь считается как одна общая. Ожидания КЛАССА в этих колонках нет вовсе — оно '
      + 'ниже, в таблице «🎫 Классы», и именно оно меняется от перестановки приоритетов.',
    );
  }
  return out;
}

/**
 * With classes a station serves a MIXTURE.
 *
 * The overlay used to take the station's τ and ignore the classes' own service
 * time. Measured size of the lie: classes {share 0.25, τ=0.2} and {share 0.75, τ=2}
 * at λ=0.8 give real work 0.25·0.2 + 0.75·2 = 1.55, i.e. ρ=1.24 — the system is
 * STUCK (DES: ρ=1.000, Wq=2984.8). The screen showed ρ=0.80 and Wq=4.00, and the
 * validator stayed silent.
 *
 * Rule of correspondence with the engine (`toNetworkCfg`): a class with its OWN
 * time carries it to ALL stations of the route; a class without one is served
 * with the time of the station it is at. The mixture is computed from moments,
 * not from means:
 *
 *     τ_mix = Σ p_k·τ_k,   E[S²]_mix = Σ p_k·τ_k²(cv_k²+1),   cv²_mix = E[S²]/τ² − 1
 *
 * Adding the cv values directly would be wrong: the spread lives in the SECOND
 * moment, and a mixture of two near-deterministic classes with different τ by
 * itself yields a large cv (that is the bimodality the formula must see).
 */
export function classMixtureAt(
  net: SandboxNet,
  st: SandboxStation,
): { mean: number; cv: number } | null {
  const cls = net.source.classes;
  if (cls === undefined || cls.length === 0) return null;
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const total = cls.reduce((a, c) => a + c.share, 0);
  if (!(total > 0)) return null;
  let m1 = 0;
  let m2 = 0;
  for (const c of cls) {
    const p = c.share / total;
    // exactly the same criterion as in toNetworkCfg: whether the class has its own time
    const own = c.serviceMean !== undefined || c.serviceCv !== undefined;
    const mean = own ? (c.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean;
    const cv = own ? (c.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv;
    m1 += p * mean;
    m2 += p * mean * mean * (cv * cv + 1);
  }
  if (!(m1 > 0)) return null;
  return { mean: m1, cv: Math.sqrt(Math.max(0, m2 / (m1 * m1) - 1)) };
}

/**
 * The service-time cv of each pool person at the step — their own (`skillCv`, when the engine would use it: the skill
 * exists and the shape is not quantile-based) or the step's cv. undefined — nobody has their own (analytics unchanged bit for bit).
 */
export function poolPersonCvs(net: SandboxNet, st: SandboxStation, mine?: readonly SandboxResource[]): number[] | undefined {
  if (st.staffedBy !== 'pool' || st.shape === 'quantiles') return undefined;
  const ppl = mine ?? (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined);
  if (!ppl.some((r) => r.skillCv?.[st.id] !== undefined)) return undefined;
  return ppl.map((r) => r.skillCv?.[st.id] ?? st.serviceCv);
}

export function analyticOverlay(net: SandboxNet): SandboxOverlay {
  // Hidden approval steps are stations, so the formula sees them.
  // The meeting is NOT expanded — `visitRatios` cannot handle roads and would lose the meeting's share of flow
  // at the following steps (ρ 0.45 instead of 0.9); the formula does not know the meeting wait — the pre-run check says so
  net = expandApprovals(net);
  /**
   * People shared between stations. Kingman treats `servers` as the station's
   * own servers — with a shared pool that is FALSE in both directions: it knows
   * neither that a person leaves to help the neighbours nor that the neighbours
   * come here to help. There is no closed form for skill-based routing; instead
   * of a number there is a frame (`poolFrame`) that the panel shows as a separate block.
   */
  /**
   * A net with rules is CONTROLLED over time — its capacity and flow depend on
   * its own state. There are no closed forms for such systems at all, and
   * Kingman would compute a steady state that does not exist here: it knows
   * neither about holding back the release nor that part of the jobs wait
   * OUTSIDE the system.
   */
  // A class has its own profile — Kingman knows one constant λ; the number would be a false reference
  if (hasClassProfile(net)) {
    return { stations: {}, approx: false, unavailable: 'у класса свой профиль λ(t): вход нестационарный и несколько потоков, а формула выведена для одной постоянной λ. Судить по замеру DES.' };
  }
  if ((net.rules?.length ?? 0) > 0) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'В сети есть правило «ЕСЛИ … ТО …»: система управляет собой во времени, и стационарной '
        + 'формулы для неё не существует. Кингман посчитал бы режим, которого нет, и не увидел бы '
        + 'заявок, ждущих ВНЕ системы. Судить только по замеру DES — и сравнивать с прогоном без правила.',
    };
  }
  /**
   * Kingman describes FCFS — "one server, one job, the rest wait". Multitasking
   * is a DIFFERENT discipline (processor sharing): nobody waits in a queue, but
   * every job progresses more slowly. Measured: with five jobs in hand the
   * formula gave Wq ≈ 2.3 where the measurement gives ≈ 0 — and said nothing
   * about it. An exact anchor for PS exists (`mg1ps`), but it describes the limit
   * k → ∞ with no penalty, i.e. NOT the system the user specified.
   */
  if ((net.resources ?? []).some((r) => (r.concurrency ?? 1) > 1)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'Люди ведут несколько дел одновременно: это processor sharing, а Кингман знает только '
        + 'очередь по одному (FCFS) — он посчитал бы ожидание, которого здесь нет, и не увидел бы '
        + 'замедления каждого дела. Точный якорь M/G/1-PS существует только для предела «сколько '
        + 'угодно дел без цены переключения». Судить по замеру DES.',
    };
  }
  if (usesResourcePool(net) && poolIsShared(net)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'Люди работают сразу на нескольких станциях (общий пул): закрытой формы для такой '
        + 'маршрутизации по навыкам не существует, а формула по «приборам станции» посчитала бы '
        + 'чужую мощность своей. Вместо числа — РАМКА (пул не хуже раздельных) и замер DES.',
    };
  }
  if (hasForkJoin(net)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'Сеть содержит барьер (fork/join): закрытой формы для неё нет, а уравнения потока по станциям'
        + ' дали бы нули на ветвях без единой ошибки. Эталон — замер DES и границы max ≤ W_сборки ≤ Σ.',
    };
  }
  /**
   * The flow equations (`visitRatios` → `effectiveLambda`) know only `prob` and
   * do not know that an edge is closed to a class. With routing by job type they
   * split the flow evenly where it does not split at all.
   *
   * Measured: a net where urgent jobs (25 %) go to FAST and regular ones (75 %)
   * to SLOW. The equations give λ 0.8 and 0.8 against the true 0.4 and 1.2; the
   * overlay prints `SLOW ρ=0.800 Wq=4.000`, while the DES measures
   * `ρ=1.000, Lq=6289` — the system is stuck, the screen says "there is slack",
   * and the utilization warning is silent.
   *
   * Computing honestly means solving the flow equations PER CLASS. The model
   * does not have them, so instead of a wrong number — a refusal with a reason.
   */
  if (hasTimeRoutes(net)) return { stations: {}, approx: false, unavailable: TIME_ROUTES_MSG };
  if (hasTagRoutes(net)) return { stations: {}, approx: false, unavailable: TAG_ROUTES_MSG };
  if (hasClassRoutes(net)) {
    return {
      stations: {},
      approx: false,
      unavailable:
        'В сети есть рёбра, закрытые по классу заявки: уравнения потока считают долю по `prob` и '
        + 'НЕ знают, что часть заявок этим путём не идёт. Они разделили бы поток поровну там, где '
        + 'он не делится, и показали бы запас мощности на станции, которая стоит. Уравнений потока '
        + 'по классам в модели пока нет. Судить по замеру DES.',
    };
  }
  const lam = effectiveLambda(net);
  const route = sourceRoute(net);
  const byId = new Map(net.stations.map((s) => [s.id, s] as const));
  const cv02 = net.source.cv * net.source.cv;

  // With classes the station's service is a MIXTURE (see classMixtureAt).
  // Computed once per station: the value does not depend on the run.
  const mixes = new Map<string, { mean: number; cv: number } | null>(
    net.stations.map((s) => [s.id, classMixtureAt(net, s)] as const),
  );
  const svcMean = (st: SandboxStation): number => mixes.get(st.id)?.mean ?? st.serviceMean;
  // Pool people have their own spread (`skillCv`) — the formula uses IT rather than the step's cv (so does the DES)
  const effCv = new Map<string, number>();
  const svcCv = (st: SandboxStation): number => effCv.get(st.id) ?? mixes.get(st.id)?.cv ?? st.serviceCv;

  /**
   * For a station with DEDICATED people the capacity is its people, not the
   * `servers` field (which has no effect with a pool), and their skill level
   * divides the service time. Different speeds inside one station have no closed
   * form: Kingman knows a single server of a single speed — so it is more honest to refuse.
   */
  const effC = new Map<string, number>();
  const effMean = new Map<string, number>();
  if (usesResourcePool(net)) {
    for (const st of net.stations) {
      if (st.staffedBy !== 'pool') continue;
      const mine = (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined);
      const speeds = mine.map((r) => r.skills[st.id]!);
      if (speeds.length === 0 || speeds.some((s) => s !== speeds[0])) {
        return {
          stations: {},
          approx: false,
          unavailable:
            `На станции «${st.id}» люди работают с РАЗНОЙ скоростью: формула знает приборы одной `
            + 'производительности, поэтому числа не будет. Смотреть замер DES и рамку пула.',
        };
      }
      effC.set(st.id, speeds.length);
      effMean.set(st.id, svcMean(st) / speeds[0]!);
      // People's own spread: the same for everyone → it is the servers' cv; different → there is no closed form
      const own = poolPersonCvs(net, st, mine);
      if (own !== undefined) {
        if (own.some((c) => c !== own[0])) {
          return {
            stations: {}, approx: false,
            unavailable: `На станции «${st.id}» у людей РАЗНЫЙ свой разброс времени (skillCv: ${own.join(' / ')}): формула знает приборы одной формы, поэтому числа не будет. Смотреть замер DES.`,
          };
        }
        effCv.set(st.id, own[0]!);
      }
    }
  }
  const cOf = (st: SandboxStation): number => effC.get(st.id) ?? st.servers;
  const meanOfSt = (st: SandboxStation): number => effMean.get(st.id) ?? svcMean(st);

  const rho = new Map<string, number>();
  for (const st of net.stations) {
    rho.set(st.id, ((lam[st.id] ?? 0) * meanOfSt(st)) / cOf(st));
  }

  const ca2 = new Map<string, number>();
  const cd2 = new Map<string, number>();
  const cd2Of = (id: string): number => {
    const st = byId.get(id)!;
    const r = Math.min(rho.get(id) ?? 0, 1);
    const cs2 = svcCv(st) * svcCv(st);
    const a = ca2.get(id) ?? cv02;
    // Whitt linking equation with the actual c (ρ²/√c); at c=1 ≡ (1−ρ²)·Ca² + ρ²·Cs²
    // `cOf`, not the raw `servers` — on a pool station that field has no effect,
    // yet through cd² it silently leaked DOWNSTREAM
    // (measured: a neighbour's Wq changed by −37% because of a "non-existent" number)
    return departureScv(r, a, cs2, cOf(st));
  };
  /**
   * ca² of node j = the λ-weighted mean of the SCVs of its incoming flows.
   * Whitt's splitting correction: a branch with probability p out of node i
   * carries NOT the whole cd²(i) but 1 + p·(cd²(i)−1) (random thinning smooths the flow).
   */
  const mergeCa2 = (j: string): number => {
    let wSum = 0;
    let sSum = 0;
    if (j === route) {
      wSum += net.source.lambda;
      sSum += net.source.lambda * cv02;
    }
    for (const st of net.stations) {
      for (const e of st.out) {
        if (e.to !== j || e.prob <= P_MIN) continue;
        const w = (lam[st.id] ?? 0) * e.prob;
        wSum += w;
        const cd = cd2.get(st.id) ?? cv02;
        sSum += w * (1 + e.prob * (cd - 1));
      }
    }
    return wSum > 0 ? sSum / wSum : cv02;
  };

  const approx = topoOrder(net) === null;
  // deterministic order: topological for an acyclic net, lexicographic inside
  // a loop component — the numbers do NOT depend on node insertion order
  const order = iterationOrder(net);
  if (!approx) {
    // acyclic: strictly in topological order (inputs are already computed)
    for (const id of order) {
      ca2.set(id, mergeCa2(id));
      cd2.set(id, cd2Of(id));
    }
  } else {
    // loops: start with ca²=cv₀², one fixed-point iteration
    for (const id of order) {
      ca2.set(id, cv02);
      cd2.set(id, cd2Of(id));
    }
    for (const id of order) {
      ca2.set(id, mergeCa2(id));
      cd2.set(id, cd2Of(id));
    }
  }

  const stations: Record<string, OverlayStation> = {};
  for (const st of net.stations) {
    const r = rho.get(st.id) ?? 0;
    const a2 = ca2.get(st.id) ?? cv02;
    const cs2 = svcCv(st) * svcCv(st);
    // project convention (predict.ts / estimate.ts): multi-server Kingman–Sakasegawa
    const wq = r >= 1
      ? Number.POSITIVE_INFINITY
      : kingmanWqMultiServer(r, a2, cs2, meanOfSt(st), cOf(st));
    stations[st.id] = {
      lambda: lam[st.id] ?? 0,
      rho: r,
      ca2: a2,
      cd2: cd2.get(st.id) ?? cv02,
      wq,
      capApprox: st.inputCap !== undefined,
    };
  }
  return {
    stations,
    approx,
    // declare OURSELVES an upper bound: the formula assumes everyone waits to the end
    ...(hasAnyPatience(net) ? { ignoresPatience: true } : {}), // the step's own patience counts too
    /**
     * The flag used to look only at STATION schedules. With a pool the shifts
     * belong to the PERSON, while `effC` counts everyone as available around the
     * clock — measured: the overlay showed ρ=0.40 where the average capacity of
     * 0.83 person gives ρ≈0.96 (understated 2.4×), and said nothing about it.
     */
    ...(net.stations.some((st) => st.staffing !== undefined)
      || (net.resources ?? []).some((r) => r.staffing !== undefined)
      ? { ignoresStaffing: true }
      : {}),
    ...((net.source.classes?.length ?? 0) > 1 ? { aggregatesClasses: true } : {}),
  };
}

/**
 * The per-CLASS reference and the conservation-law check.
 *
 * `classFrame` returns null when there are no classes. Otherwise — the Cobham
 * waits and the residual of Kleinrock's law computed from the RESIDUAL WORK (not
 * by substituting the formula into itself), so that it can be checked against a measurement.
 */
export type ClassFrame =
  | { cobham: PriorityResult; conservation: ConservationResult; unavailable?: undefined }
  | { cobham?: undefined; conservation?: undefined; unavailable: string };

/**
 * Why a refusal is a SEPARATE value and not null.
 *
 * `null` here means "no classes", and the panel legitimately stays silent on it.
 * But on a fork net the formula is not merely inaccurate — the per-station flow
 * equations cannot be written for it at all: `visitRatios` does not find the
 * source entry among the stations and THROWS. The throw happened right in the
 * `ClassResults` render → a blank screen. `analyticOverlay` guards this case,
 * `classFrame` did not.
 *
 * The rule fixed here: where the overlay refused, the per-class reference must
 * refuse for THE SAME reason. Otherwise a confident per-class number stands next
 * to the unavailable analytics of the same net — the worst kind of silence.
 */
function classFrameRefusal(net: SandboxNet, stationId?: string): string | null {
  /**
   * Cobham is a formula for ONE server (M/G/1), yet the refusal used to look
   * only at whether the OVERLAY refused. `servers > 1` is not on the overlay's
   * list, so the reference was silently computed with the single-server formula.
   *
   * Measured (τ=1, cv=1, classes 0.25/0.75, λ=0.6·c, seed 5150, window 220000):
   *   c=1 — Cobham ρ=0.60, DES ρ=0.605, lowest class 1.765 vs 1.585 ✔
   *   c=2 — Cobham ρ=**1.20**, DES ρ=0.603; the screen printed "STARVING" on a class
   *         the engine served **180 557** times with a mean wait of 0.564;
   *   c=4 — Cobham ρ=**2.40**, DES ρ=0.602, the same "STARVING" at 360 836.
   * Plus the red "capacity does not reach it" banner and "utilization ≥ 1" —
   * three false statements about a live system, with `validateSandbox` empty.
   *
   * Why the regression tests missed it: EVERY scene with classes had
   * `servers = 1` — a degenerate scene.
   *
   * A shift schedule (`staffing`) is the same kind of case: capacity changes
   * over time there, and Cobham knows one constant c.
   */
  const at = stationId ?? sourceRoute(net);
  const st = net.stations.find((s) => s.id === at);
  /**
   * ROUTING BY CLASS breaks the premise this whole reference stands on.
   * `buildPriorityClasses` takes a class's λ as "source share × λ" — that holds
   * while all classes take the same path. Once some edges are closed by type, the
   * flow mix AT A NODE is determined by routing: regular jobs never arrive at the
   * station for urgent ones, so their λ there is zero, not "their share".
   *
   * Computing honestly would mean solving the flow equations PER CLASS. Until
   * they exist the formula is not shown — exactly the same principle as with
   * `servers > 1`: a silent computation with wrong λ would produce plausible
   * numbers about a system that does not exist.
   */
  if (hasTimeRoutes(net)) return TIME_ROUTES_MSG;
  if (hasTagRoutes(net)) return TAG_ROUTES_MSG;
  if (hasClassRoutes(net)) {
    return 'В сети есть рёбра, закрытые по классу заявки: состав потока на узле задаёт МАРШРУТ, '
      + 'а не доля класса в источнике. Cobham считает λ класса по доле источника — здесь это была бы '
      + 'другая система. Уравнений потока по классам в модели пока нет, поэтому эталон не '
      + 'показывается. Судить по замеру DES.';
  }
  /**
   * The `staffedBy !== 'pool'` conjunct used to be uncovered by any scene, and a
   * REAL hole hid behind it: on a pool station the `servers` field has no effect,
   * so a check based on it let through a station where TWO PEOPLE WORK. The
   * capacity there is just as multi-server, and M/G/1 is just as inapplicable.
   * Count the people who have the skill, not the inactive field.
   */
  if (st !== undefined && st.staffedBy === 'pool') {
    const умеют = (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined).length;
    if (умеют > 1) {
      return `Станцию «${st.id}» обслуживают ${умеют} человека, а Cobham — формула для ОДНОГО `
        + 'прибора (M/G/1). Многосерверного точного решения для приоритетов нет. Судить по замеру DES.';
    }
  }
  if (st !== undefined && st.staffedBy !== 'pool' && st.servers > 1) {
    return `На станции «${st.id}» ${st.servers} прибора, а Cobham — формула для ОДНОГО (M/G/1). `
      + 'Многосерверного точного решения для приоритетов нет, и одноприборная формула тут не '
      + 'приближение, а другая система: она объявила бы голодание там, где очередь разбирают. '
      + 'Судить по замеру DES.';
  }
  if (st?.staffing !== undefined) {
    return `У станции «${st.id}» расписание смен: мощность меняется во времени, а Cobham знает `
      + 'одно постоянное число приборов. Стационарного режима, который он считает, здесь нет. '
      + 'Судить по замеру DES.';
  }
  const ov = analyticOverlay(net);
  if (ov.unavailable === undefined) return null;
  return `${ov.unavailable} По классам эталона тоже нет: Cobham описывает ОДНУ станцию M/G/1 `
    + 'со стационарным потоком, а здесь его нет. Судить только по замеру DES.';
}

export function classFrame(net: SandboxNet, stationId?: string): ClassFrame | null {
  // order matters: "no classes" is checked BEFORE building — `buildPriorityClasses` itself
  // calls `effectiveLambda`, which throws on a fork net
  if ((net.source.classes?.length ?? 0) === 0) return null;
  const refusal = classFrameRefusal(net, stationId);
  if (refusal !== null) return { unavailable: refusal };
  const built = buildPriorityClasses(net, stationId);
  if (built === null) return null;
  const cobham = cobhamWq(built);
  const wq: Record<string, number> = {};
  for (const c of cobham.classes) wq[c.id] = c.Wq;
  return { cobham, conservation: conservationCheck(built, wq) };
}

/**
 * The conservation law on MEASURED waits.
 *
 * This is the check that makes the point: plug in Wq from the DES and see that
 * the weighted sum matches the invariant computed from the residual work — i.e.
 * the engine invented nothing and the priority created nothing.
 */
export function classConservationOfMeasured(
  net: SandboxNet,
  wqByClass: Record<string, number>,
  stationId?: string,
): ConservationResult | null {
  if ((net.source.classes?.length ?? 0) === 0) return null;
  // the same guard as in `classFrame`: without a stationary flow there is nothing to compare the invariant with,
  // and on a fork net the flow equations cannot be written at all (a throw inside render)
  const refusal = classFrameRefusal(net, stationId);
  if (refusal !== null) {
    return { weighted: NaN, invariant: NaN, gap: NaN, applicable: false, reason: refusal };
  }
  const built = buildPriorityClasses(net, stationId);
  return built === null ? null : conservationCheck(built, wqByClass);
}

/**
 * A VERDICT on the conservation-law residual, not a bare number.
 *
 * The threshold is named because "13.6%" and "205%" used to be printed with THE
 * SAME text, "the right-hand side does not depend on the discipline": it read as
 * a confirmation of the theory exactly where the theory was off by a factor of two.
 *
 * THE MAIN FINDING OF THE MEASUREMENTS (and the reason a ≤1% residual is not
 * achievable here): the remaining residual is NOT window noise and NOT an
 * implementation error but a VIOLATED PREMISE. Kleinrock's law is derived for
 * POISSON arrivals (via PASTA), while the builder makes interarrival times
 * LOGNORMAL (project convention: all distributions are lognormal by mean+cv,
 * `toNetworkCfg` / `build-network.ts`).
 *
 * Measured ALL ELSE EQUAL (one station, two classes, λ=0.6, τ=1, cv=1,
 * warm-up 5000, window 405000, three seeds):
 *   exponential arrivals — residual **2.00% / 0.23% / 2.23%**;
 *   lognormal arrivals   — residual **11.61% / 15.09% / 14.22%**.
 * And it does NOT go away with the window: on a tandem, quadrupling the window
 * moves S1 from 9.3 to 13.7% and S2 stays at ~20% (so it is a bias, not scatter).
 *
 * That is why "borderline" is NOT called noise here: the quantity has a NAME.
 * The 10–25% band is the expected price of non-Poisson arrivals; above it is
 * something else.
 *
 * A non-entry station is fed by the DEPARTURE flow of the previous one (never
 * Poisson even with a Poisson source), so its band is wider by construction.
 */
export interface ConservationScene {
  /** the station is the source entry, there is NOTHING upstream */
  atEntry?: boolean;
  /** jobs abandon at THIS station → the measured Wq is over those who waited to the end */
  lossesHere?: boolean;
  /** flow is lost UPSTREAM of this very station → its λ is overstated */
  lossesUpstream?: boolean;
  /** a shift schedule on the path → capacity is not constant */
  staffing?: boolean;
  /** cv of the source interarrival time: the law requires Poisson arrivals */
  sourceCv?: number;
}

/**
 * What in THIS scene is known to break the premises of the law — as a list, not
 * as a single guess. An empty list means "nothing explains it", and only then
 * may the verdict say so.
 */
export function conservationBreakers(scene: ConservationScene): string[] {
  const out: string[] = [];
  if (scene.staffing === true) {
    out.push('на пути есть расписание смен — мощность меняется во времени, а эталон считает её '
      + 'постоянной (замер: невязка доходила до 1087%)');
  }
  if (scene.lossesUpstream === true) {
    out.push('поток теряется ВЫШЕ по течению (терпение / DLQ / конечный буфер), а эталон считает, '
      + 'что доходят все — значит λ этой станции завышена, и вместе с ней инвариант');
  }
  if (scene.lossesHere === true) {
    out.push('на этой станции уходят не дождавшись: замеренный Wq — по ДОЖДАВШИМСЯ, а инвариант '
      + 'считает всех, кто пришёл');
  }
  if (scene.atEntry === false) {
    out.push('вход этой станции — поток УХОДОВ предыдущей, он не пуассоновский по построению');
  }
  const cv = scene.sourceCv;
  if (cv !== undefined && Math.abs(cv - 1) > 0.25) {
    out.push(`разброс межприхода cv=${cv.toFixed(2)} далёк от пуассоновского (замер: при cv 0.2 и 2.5 `
      + 'невязка уходит на десятки и сотни процентов)');
  }
  return out;
}

export function conservationVerdict(
  gap: number,
  opts: ConservationScene = {},
): { ok: boolean; text: string } {
  if (!Number.isFinite(gap) || gap < 0) {
    return { ok: false, text: 'невязку посчитать не из чего — нет данных' };
  }
  const pct = `${(gap * 100).toFixed(1)}%`;
  /**
   * Two past defects of this function — both about CONFIDENTLY naming a cause
   * that was not there:
   *
   * (1) "neither arrivals nor the window can explain this" — false in at least
   *     three reproducible cases: a shift schedule (residual 1087% with the
   *     "it ignores shifts" banner one paragraph above), source cv ≠ 1 (at 0.2
   *     and 2.5 the residual is 50–166%), and losses at the station itself.
   * (2) `lossyUpstream` was a WHOLE-NET flag, while the text said "upstream of
   *     THIS station". On a single station that is itself the entry, the screen
   *     sent the user to fix a non-existent upstream, although the real cause
   *     ("Wq over those who waited") stood one line below on the same screen.
   *
   * The cure is not a new guess but a LIST: what in this scene is known to break
   * the premises. An empty list is the only ground for saying "nothing explains it".
   */
  const breakers = conservationBreakers(opts);
  /**
   * Found by a live measurement (not by tests): the verdict argued with its own
   * banner. On a tandem with patience and an overloaded S1 the screen showed for
   * S2 "DIVERGES 72.5%, neither arrivals nor the window can explain this", while
   * the explanation stood one paragraph above: the overlay assumes EVERYONE
   * ARRIVES, whereas S1 was losing customers. The λ of the second station is
   * overstated, and the invariant with it (0.60 vs the measured 0.17). Two honest
   * messages contradicting each other are worse than one silence: the user fixes
   * the wrong thing.
   */
  if (gap <= 0.10) return { ok: true, text: `✅ сходится (невязка ${pct} ≤ 10%)` };

  /**
   * The builder's baseline price: interarrival times here are LOGNORMAL, while
   * the law is derived for Poisson arrivals. Measured all else equal (λ=0.6, τ=1,
   * cv=1, window 205000, three seeds): exponential 1.73/1.10/3.62% vs lognormal
   * 9.35/15.20/13.16%. The bands do not overlap, and a ×4 window does not bring
   * them closer.
   *
   * ⚠ But it must NOT be called "not run noise": with Poisson arrivals and a
   * class with cv=3, eight seeds give 1.3…12.9%. Hence the wording is "made up
   * of the PRICE OF THE ARRIVAL PROCESS and seed scatter", not "this is
   * definitely not noise".
   */
  const base = 'межприход в конструкторе логнормальный, а закон выведен для пуассоновского входа '
    + '(замер при прочих равных: ~2% против ~14%); плюс разброс по сидам, который на классах с '
    + 'большим cv сам доходит до 13%';
  const list = breakers.length > 0 ? ` ПРИЧИНЫ: ${breakers.join('; ')}.` : '';

  if (gap <= 0.25) {
    return {
      ok: true,
      text: `🟡 расхождение ${pct} в ожидаемой полосе: ${base}.${list}`,
    };
  }
  if (breakers.length > 0) {
    return {
      ok: false,
      text: `🔴 расхождение ${pct}, но причина НАЗВАНА.${list} Сравнивать с инвариантом можно только `
        + 'после того, как сцена вернётся в предпосылки закона.',
    };
  }
  return {
    ok: false,
    text: `🔴 РАСХОДИТСЯ (невязка ${pct} > 25%), и на этой сцене объяснить это нечем: ни потерь, ни `
      + 'смен, ни чужого входа. Либо ρ≥1 / вытеснение / нестационарность, либо сравниваются РАЗНЫЕ вещи.',
  };
}

/**
 * UI classes → analytics classes FOR A SPECIFIC STATION.
 *
 * The ENTRY station used to be hard-wired here, and the panel silently applied
 * the resulting reference to any station with classes. On a tandem this gave a
 * conservation-law residual of 205% at the second station — and read as "the law
 * does not hold", although it was the COMPARISON that did not hold: S2 has a
 * different λ (visit ratio) and a different τ, i.e. the reference had been built
 * for another node.
 *
 * The rule of correspondence with the engine is the same as in `classMixtureAt`:
 * a class with its own time carries it to all stations; a class without one is
 * served with the time of THE station it is at.
 */
function buildPriorityClasses(net: SandboxNet, stationId?: string): PriorityClass[] | null {
  const cls = net.source.classes;
  if (cls === undefined || cls.length === 0) return null;
  const lam = effectiveLambda(net);
  const at = stationId ?? sourceRoute(net);
  const st = net.stations.find((s) => s.id === at);
  if (st === undefined) return null;
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const total = cls.reduce((a, c) => a + c.share, 0);
  return cls.map((c) => {
    const own = c.serviceMean !== undefined || c.serviceCv !== undefined;
    return {
      id: c.id,
      lambda: ((lam[at] ?? 0) * c.share) / total,
      meanService: own ? (c.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean,
      // the class's own spread — otherwise the analytics and the engine compute DIFFERENT physics
      cv: own ? (c.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv,
      priority: c.priority,
    };
  });
}

/* ───────────────────────── Bridge to @ops/core ───────────────────────── */

/**
 * SandboxNet → NetworkCfg. Distributions follow the project-wide convention
 * (solver/build-network.ts): lognormal by mean+cv for interarrival and service times.
 */
export function toNetworkCfg(net: SandboxNet): NetworkCfg {
  // Approval is a property of a step; the engine gets the expanded net with hidden approval steps.
  // An agent on a step is the same expansion (its entry point is `expandApprovals`); the field is stripped, so the recursion ends
  if (hasApprovals(net) || hasMeetings(net) || hasAgents(net)) return toNetworkCfg(expandHidden(net));
  // the station the flow enters: a class without its own τ and cv inherits them from it
  const entryStation = net.stations.find((s) => s.id === sourceRoute(net));
  const nodes: NodeCfg[] = [
    {
      id: SANDBOX_SRC,
      kind: 'source',
      /*
       * With a profile the source becomes a non-homogeneous Poisson process, and
       * `cv` does NOT apply to it: for an NSPP the spread is set by λ(t) itself,
       * not by a separate coefficient. Silently ignoring cv would be a lie, so
       * the UI must show that the cv field has no effect when a profile is set.
       */
      interarrival: net.source.profile !== undefined
        ? { kind: 'nspp', profile: net.source.profile }
        : shapedDist(net.source.shape, 1 / net.source.lambda, net.source.cv),
      // Patience is exponential — exactly the Erlang A model, for which we
      // have an exact reference (`erlangA` in @ops/analytic)
      ...(net.source.patienceMean !== undefined && net.source.patienceMean > 0
        ? { patience: patienceDist(net.source.patienceMean, net.source.patienceShape, net.source.patienceCv) }
        : {}),
      // Classes go to the engine as is; a class's own τ becomes a distribution
      // of the same shape as the station's (lognormal by mean+cv) — the shape of
      // the spread belongs to the work, the class only sets its duration
      ...(( net.source.classes?.length ?? 0) > 0
        ? {
          classes: net.source.classes!.map((c) => ({
            id: c.id,
            share: c.share,
            priority: c.priority,
            /**
             * cv used to be taken from the FIRST station of the array rather than
             * from the station of the source ROUTE. On a net whose entry is not
             * `stations[0]` the engine got a foreign spread (measured:
             * E[S²] = 5 instead of 1) while the analytics used the right one — and
             * the mismatch read as "measurement noise" although it was a wiring bug.
             */
            ...(c.serviceMean !== undefined || c.serviceCv !== undefined
              ? {
                // the shape comes from the entry step's work (as does the default spread)
                service: shapedDist(entryStation?.shape, c.serviceMean ?? entryStation?.serviceMean ?? 1, c.serviceCv ?? entryStation?.serviceCv ?? 1, entryStation?.serviceQuantiles),
              }
              : {}),
            // the client's shift/stretch are applied here; without the fields — a copy as is
            ...(c.appointment !== undefined ? { appointment: engineAppointment(c.appointment) } : {}),
          })),
        }
        : {}),
      route: sourceRoute(net),
      // arrivals by appointment go to the engine as is (checked by validateSandbox and the engine); no field — no key
      ...(net.source.appointment !== undefined ? { appointment: engineAppointment(net.source.appointment) } : {}),
    },
  ];
  /*
   * A class with its own profile is a separate source `SRC_<id>` (NSPP by the profile, a single class,
   * the same entry and patience). The shared source remains for the classes WITHOUT a profile; if there
   * are none, it is dropped. Order: class sources first (as in the exact private reference case harness), then
   * the shared one. Without class profiles the engine net is exactly the old one.
   */
  const own = (net.source.classes ?? []).filter((c) => c.profile !== undefined);
  if (own.length > 0) {
    const main = nodes[0] as Extract<NodeCfg, { kind: 'source' }>;
    const rest = (main.classes ?? []).filter((c) => !own.some((o) => o.id === c.id));
    const extra = own.map((c) => ({
      ...main,
      id: `${SANDBOX_SRC}_${c.id}`,
      interarrival: { kind: 'nspp' as const, profile: c.profile! },
      classes: (main.classes ?? []).filter((x) => x.id === c.id).map((x) => ({ ...x, share: 1 })),
    }));
    nodes.splice(0, 1, ...extra, ...(rest.length > 0 ? [{ ...main, classes: rest }] : []));
  }
  let hasRetry = false;
  for (const st of net.stations) {
    const node: NodeCfg = {
      id: st.id,
      kind: 'station',
      servers: st.servers,
      service: shapedDist(st.shape, st.serviceMean, st.serviceCv, st.serviceQuantiles),
      out: st.out.map((e) => {
        // Per-class routing goes to the engine as is; an empty list is not "everyone"
        // but an error, caught by validation rather than by silently dropping the field
        const cls = {
          ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
          // the class's own share goes to the engine as is (checked by validateSandbox and the engine)
          ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
          // time windows go to the engine as is
          ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
          // path memory goes to the engine as is
          ...(e.tag !== undefined ? { tag: e.tag } : {}),
          ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
        };
        if (!e.retry) return { to: e.to, prob: e.prob, ...cls };
        hasRetry = true;
        const policy = { maxAttempts: e.retry.maxAttempts, dlq: SANDBOX_DLQ };
        if (e.retry.backoff) (policy as { backoff?: SandboxBackoff }).backoff = e.retry.backoff;
        return { to: e.to, prob: e.prob, retry: policy, ...cls };
      }),
    };
    if (st.inputCap !== undefined) (node as { inputCap?: number }).inputCap = st.inputCap;
    if (st.order === 'oldest') (node as { order?: 'oldest' }).order = 'oldest';
    // the dispatch mode goes to the engine as is (a copy: editing the net does not touch an already built config)
    if (st.dispatch !== undefined) (node as { dispatch?: StationCfg['dispatch'] }).dispatch = structuredClone(st.dispatch);
    // the schedule goes to the engine as is (the shapes match structurally)
    if (st.staffing !== undefined) {
      (node as { staffing?: SandboxStation['staffing'] }).staffing = st.staffing;
    }
    // the step pace goes to the engine as is (the shapes match)
    if (st.servicePace !== undefined) (node as { servicePace?: SandboxStation['servicePace'] }).servicePace = st.servicePace;
    // "finish the queue" — only on `true` (false = same as no field, not sent to the engine)
    if (st.finishQueue === true) (node as { finishQueue?: boolean }).finishQueue = true;
    // the preemption mode and its time cost go to the engine as is
    if (st.preemption !== undefined) (node as StationCfg).preemption = st.preemption;
    if (st.preemptionSetup !== undefined) (node as StationCfg).preemptionSetup = st.preemptionSetup;
    // the step's resource set goes to the engine as is; an empty one is not sent (bit-for-bit with a net without the field)
    if (st.needs !== undefined && st.needs.length > 0) (node as { needs?: string[] }).needs = [...st.needs];
    // holding over a segment and the step's own patience go to the engine; empty / ≤ 0 are not sent (bit-for-bit)
    if (st.keep !== undefined && st.keep.length > 0) (node as StationCfg).keep = [...st.keep];
    if (st.release !== undefined && st.release.length > 0) (node as StationCfg).release = [...st.release];
    if (st.patienceMean !== undefined && st.patienceMean > 0) (node as StationCfg).patience = patienceDist(st.patienceMean, st.patienceShape, st.patienceCv); // shape
    // the "take people from the pool" flag
    if (st.staffedBy === 'pool') (node as { staffedBy?: 'pool' }).staffedBy = 'pool';
    nodes.push(node);
  }
  for (const f of net.forks ?? []) {
    nodes.push({ id: f.id, kind: 'fork', branches: [...f.branches] });
  }
  for (const tr of net.transits ?? []) {
    /* The time shape uses THE SAME family as a station (lognormal by mean and
       cv), so that `cv` means the same thing across the whole model. For the mean
       number in transit the shape does not matter at all (an M/G/∞ property),
       but it does affect the p95 of the passage time — silently swapping it
       would be untrue. */
    nodes.push({
      id: tr.id,
      kind: 'transit',
      time: shapedDist(tr.shape, tr.meanTime, tr.cv),
      out: tr.out.map((e) => ({
        to: e.to,
        prob: e.prob,
        ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
        ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
        ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
        ...(e.tag !== undefined ? { tag: e.tag } : {}),
        ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
      })),
      // batch and place capacity go to the engine (numbers are checked there too, loudly)
      ...(tr.batch !== undefined ? { batch: { ...tr.batch } } : {}),
      ...(tr.capacity !== undefined ? { capacity: tr.capacity } : {}),
    });
  }
  for (const j of net.joins ?? []) {
    /*
     * The join's edges used to go to the engine as `{to, prob}` — without
     * `classes`. Yet `makeParallel` moves the parent's route ONTO the join, and
     * the engine can execute it. Measured: the net had
     * `joins[0].out = [{to:'FAST',classes:['urgent']}, …]`, the engine config
     * had the same edges WITHOUT the field, and `validateSandbox` was empty. The
     * user pressed "⑂ parallel + join", the restriction vanished, and the numbers
     * stayed plausible.
     */
    const node: NodeCfg = {
      id: j.id,
      kind: 'join',
      out: j.out.map((e) => ({
        to: e.to,
        prob: e.prob,
        ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
        ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
        ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
        ...(e.tag !== undefined ? { tag: e.tag } : {}),
        ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
      })),
    };
    if (j.require !== undefined) (node as { require?: number }).require = j.require;
    nodes.push(node);
  }
  nodes.push({ id: SANDBOX_SINK, kind: 'sink' });
  if (hasRetry) nodes.push({ id: SANDBOX_DLQ, kind: 'dlq' });
  /**
   * The pool goes to the engine only when somebody uses it. Otherwise the
   * `resources` field would appear on nets without a pool and switch on the
   * per-person metrics block in the result — changing the export byte-for-byte.
   */
  // Rules go to the engine as is; the field is conditional
  const rulesCfg = (net.rules ?? []).map((r) => ({
    id: r.id,
    when: r.watch.kind === 'wip'
      ? { kind: 'wip' as const, above: r.above, ...(r.below !== undefined ? { below: r.below } : {}) }
      : { kind: 'queue' as const, station: r.watch.station, above: r.above, ...(r.below !== undefined ? { below: r.below } : {}) },
    // the reaction is "+people on a step" or (by default) "hold the entry"; a delay only when set
    then: r.react !== undefined
      ? { kind: 'staff' as const, station: r.react.station, add: r.react.add }
      : { kind: 'hold' as const, source: SANDBOX_SRC },
    ...(r.delay !== undefined ? { delay: r.delay } : {}),
  }));
  // the calendar goes to the engine as is (the shapes match); the field is conditional
  const calCfg = net.calendar !== undefined ? { calendar: structuredClone(net.calendar) } : {};
  // shared assets go to the engine only when present (otherwise the `assets` field in the result would change the export bytes)
  const assetsCfg = (net.assets?.length ?? 0) > 0 ? { assets: net.assets!.map((a) => structuredClone(a)) } : {};
  const pooled = net.stations.some((s) => s.staffedBy === 'pool');
  if (pooled && (net.resources?.length ?? 0) > 0) {
    return {
      nodes,
      ...(rulesCfg.length > 0 ? { rules: rulesCfg } : {}),
      ...calCfg,
      ...assetsCfg,
      resources: net.resources!.map((r) => ({
        id: r.id,
        skills: { ...r.skills },
        ...(r.staffing !== undefined ? { staffing: r.staffing } : {}),
        // multitasking is sent only when set — the field is conditional, and
        // a net without it takes the old path bit for bit
        ...(r.concurrency !== undefined && r.concurrency !== 1 ? { concurrency: r.concurrency } : {}),
        ...(r.switchCost !== undefined && r.switchCost > 0 ? { switchCost: r.switchCost } : {}),
        ...(r.presenceBlock !== undefined ? { presenceBlock: r.presenceBlock } : {}),
        // the outcome of an agent pass — only shares > 0 (otherwise the engine takes the old path bit for bit)
        ...((ag) => (ag !== undefined ? { agent: ag } : {}))(poolAgentCore(r)),
        // a person's own spread → their own time distribution in the engine (the step's shape, mean ÷ speed)
        ...ownServiceCfg(net, r),
      })),
    };
  }
  /**
   * Found by a LIVE measurement: rules used to be returned ONLY from the pool
   * branch, so in an ordinary net the rule (the "rope") silently vanished — the
   * screen showed "0 firings" with a queue twice above the threshold. The test
   * did not catch it because its fixture was a net WITH a pool: a regression
   * test built on a scene where the defect does not show checks nothing.
   */
  return { nodes, ...(rulesCfg.length > 0 ? { rules: rulesCfg } : {}), ...calCfg, ...assetsCfg };
}

/**
 * A person's `skillCv` → the engine's `serviceAt`: for every step listed in the field — the step's shape (`shape`),
 * the mean `serviceMean ÷ speed`, the person's cv. A step without the skill or with a quantile-based shape is not sent
 * to the engine (`validateSandbox` refuses it). No field — an empty object: no `serviceAt` key, the run is the old one bit for bit.
 */
export function ownServiceCfg(net: SandboxNet, r: SandboxResource): { serviceAt?: Record<string, Dist> } {
  if (r.skillCv === undefined) return {};
  const at: Record<string, Dist> = {};
  for (const [sid, cv] of Object.entries(r.skillCv)) {
    const st = net.stations.find((x) => x.id === sid);
    const sp = Object.hasOwn(r.skills, sid) ? r.skills[sid] : undefined;
    if (st === undefined || sp === undefined || !(sp > 0) || st.shape === 'quantiles') continue;
    at[sid] = shapedDist(st.shape, st.serviceMean / sp, cv);
  }
  return Object.keys(at).length > 0 ? { serviceAt: at } : {};
}

/**
 * The share of time a person spends on shift (1 — no schedule).
 * A separate function because the number goes into the denominator of the pool
 * utilization, and an error here turns "not enough people" into "there is slack".
 */
export function shiftShare(sched: SandboxResource['staffing']): number {
  if (sched === undefined || sched.steps.length === 0) return 1;
  const period = sched.period ?? sched.steps[sched.steps.length - 1]!.until;
  if (!(period > 0)) return 0;
  let prev = 0;
  let acc = 0;
  for (const s of sched.steps) {
    // the probability of being present reduces the expected capacity; an on-call duty
    // does provide capacity (the person takes the work) — its price is the response time, not absence
    const on = s.servers > 0 ? s.servers : s.onCall !== undefined ? 1 : 0;
    acc += on * (s.presence ?? 1) * Math.max(0, s.until - prev);
    prev = s.until;
  }
  return acc / period;
}

/**
 * Whether station `to` is reachable from station `from` over edges with a
 * non-zero probability. Needed to tell INDEPENDENT lines from STAGES of a single
 * job: the pool frame is valid only for the former.
 */
function reachable(net: SandboxNet, from: string, to: string): boolean {
  const seen = new Set<string>([from]);
  const stack = [from];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const next: string[] = [];
    const st = net.stations.find((s) => s.id === cur);
    if (st !== undefined) {
      for (const e of st.out) if (e.prob > P_MIN) next.push(e.to);
    } else {
      /**
       * The traversal used to walk ONLY over stations and stopped at fork/join —
       * two pool stations separated by a join were declared independent lines
       * although they are stages of one job. What saved it from a wrong number
       * was luck (λ=0 on the branches), not this check.
       */
      const f = (net.forks ?? []).find((x) => x.id === cur);
      if (f !== undefined) next.push(...f.branches);
      const j = (net.joins ?? []).find((x) => x.id === cur);
      if (j !== undefined) for (const e of j.out) if (e.prob > P_MIN) next.push(e.to);
    }
    for (const id of next) {
      if (id === to) return true;
      if (!seen.has(id)) {
        seen.add(id);
        stack.push(id);
      }
    }
  }
  return false;
}

/** Whether the net uses a shared pool of people. */
export function usesResourcePool(net: SandboxNet): boolean {
  return net.stations.some((s) => s.staffedBy === 'pool');
}

/**
 * Whether people split themselves between stations. This decides whether a
 * station's utilization exists as a quantity at all: with a shared pool the
 * denominator belongs to several nodes at once.
 */
export function poolIsShared(net: SandboxNet): boolean {
  return (net.resources ?? []).some((r) => Object.keys(r.skills).length > 1);
}

/**
 * The pool FRAME — what is shown instead of the missing number.
 *
 * Returns null when there is no pool at all (the ordinary overlay works then).
 * In all other cases it returns a verdict: a point, bounds, or an honest
 * "cannot be derived because…". Shifts are NOT taken into account here — the
 * verdict itself says so, otherwise the frame would silently treat people as
 * available around the clock.
 */
export function poolFrame(net: SandboxNet): PoolingVerdict | null {
  if (!usesResourcePool(net)) return null;
  try {
    return poolFrameInner(net);
  } catch (e) {
    /**
     * An exception from here used to bring down the WHOLE panel render — the
     * app has no `ErrorBoundary`, so the entire React tree crashed. Repro:
     * "+ person" → "⑂ parallel + join" → a skill on a branch → "▶ Run" passes
     * (TH=0.505), and rendering the result kills the tab, because
     * `effectiveLambda` throws on a source that leads into a fork.
     *
     * The frame is an auxiliary value: its absence must be a line saying
     * "no number because…", not a blank screen on top of an honest measurement.
     */
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason: `рамка не строится: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

function poolFrameInner(net: SandboxNet): PoolingVerdict {
  const lam = effectiveLambda(net);
  const pooledIds = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
  /**
   * The frame is derived for M/M/c — Poisson arrivals and EXPONENTIAL service.
   * `serviceCv`/`source.cv` are not part of it, and at cv=3 the panel printed
   * "Wq = 1.08, the value is EXACT" next to Kingman's 5.54: a ×5.1 mismatch,
   * and the lying number was the one marked exact. Variability is the first
   * cause of queues in this project; staying silent about it here would repeat
   * the tandem mistake in different clothes.
   */
  const cvOff = net.stations
    .filter((s) => s.staffedBy === 'pool')
    .filter((s) => s.serviceCv !== 1);
  // Pool people's own spread (skillCv ≠ 1) is not exponential either; the DES sees it, so the frame must too
  const ownOff = cvOff.length > 0 ? [] : net.stations
    .filter((s) => s.staffedBy === 'pool')
    .flatMap((s) => (poolPersonCvs(net, s) ?? []).some((c) => c !== 1) ? [`${s.id} (${poolPersonCvs(net, s)!.join('/')})`] : []);
  if (cvOff.length > 0 || ownOff.length > 0 || net.source.cv !== 1) {
    const what = cvOff.length > 0
      ? `разброс обслуживания cv=${cvOff.map((s) => s.serviceCv).join('/')} на ${cvOff.map((s) => s.id).join(', ')}`
      : ownOff.length > 0
        ? `свой разброс людей пула (skillCv) на ${ownOff.join(', ')}`
        : `разброс входа cv=${net.source.cv}`;
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason:
        `${what} — рамка выведена для M/M/c (пуассоновский вход, экспоненциальное обслуживание) `
        + 'и при таком разбросе неприменима: она занизила бы ожидание в разы. Судить по замеру DES.',
    };
  }
  /**
   * Found by a LIVE measurement: the frame is derived for INDEPENDENT lines (m
   * flows of λ each). If pool stations sit on one path they are STAGES of a
   * single job, and the same formula declared "Wq = 1.78, the value is EXACT"
   * next to a measured 2.40. A plausible number is worse than a dash, hence the
   * refusal here.
   */
  if (pooledIds.some((from) => pooledIds.some((to) => from !== to && reachable(net, from, to)))) {
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason:
        'станции пула стоят ОДНА ЗА ДРУГОЙ: это этапы одной заявки, а не независимые направления. '
        + 'Рамка выведена для параллельных линий и здесь неприменима — судить по замеру DES.',
    };
  }
  // the spread is passed to the module EXPLICITLY: the module itself decides whether the shape is applicable
  const lines = net.stations
    .filter((s) => s.staffedBy === 'pool')
    .map((s) => ({
      id: s.id,
      lambda: lam[s.id] ?? 0,
      meanService: s.serviceMean,
      serviceCv: s.serviceCv,
      arrivalCv: net.source.cv,
    }));
  const people = (net.resources ?? []).map((r) => ({ id: r.id, skills: { ...r.skills } }));
  const v = poolingBounds(lines, people);
  const notes: string[] = [];
  if ((net.resources ?? []).some((r) => r.staffing !== undefined)) {
    notes.push('⚠ Смены людей рамка НЕ учитывает — она считает всех доступными постоянно.');
  }
  /**
   * A finite buffer breaks the very premise "a pool is no worse than dedicated
   * people" — shared people get blocked at the output and get in each other's way
   * (measured on a chain with buffer 1: pool TH 0.4532 vs 0.5690 for dedicated
   * people). The frame is built for a net without blocking, and that must be
   * said right where the frame is shown.
   */
  if (net.stations.some((s) => s.inputCap !== undefined)) {
    notes.push(
      '⚠ В сети есть конечный буфер: рамка построена БЕЗ блокировки, а при ней общие люди '
      + 'мешают друг другу — пул может оказаться ХУЖЕ раздельных. Верить замеру.',
    );
  }
  return notes.length > 0 ? { ...v, reason: `${v.reason} ${notes.join(' ')}` } : v;
}

/* ═════ EXACT references where Kingman lies (Erlang A / PSA) ═════ */

/**
 * `erlangA`, `psaSchedule` and `capacityIntegral` used to be unconnected to the
 * UI: Kingman was shown next to the measurement, although Kingman is known to
 * lie under patience and under shifts.
 *
 * The price of that silence is MEASURED, not assumed:
 *  • PATIENCE. At ρ=1.2 Kingman gives Wq=∞ ("the queue grows without bound"),
 *    while a system with patience does not build a queue — it loses ~30% of its
 *    customers. These are different diseases with the same ρ: the first is cured
 *    by a buffer, the second by response speed.
 *  • SHIFTS. The constant-capacity overlay showed ρ=0.40 / Wq=0.10 against the
 *    actual 0.84 / 5.13 — off by a factor of 51 in the wait.
 *
 * The answer takes the form of a CARD: either numbers or an honest refusal with
 * a reason. Invariant (locked by a regression test): `applicable === false` ⇒
 * `lines` is EMPTY and `reason` is non-empty. A card with numbers next to a
 * refusal would read as "it was computed after all" — the same worst kind of
 * lie that brought `unavailable` into the overlay.
 */
export interface ReferenceLine {
  label: string;
  /** an already formatted value; '—' = no data (never a zero) */
  value: string;
}

export interface ReferenceCard {
  /** a stable key (React + regression tests) */
  id: string;
  title: string;
  /**
   * What kind of number this is — in ONE line next to the title. Erlang A is
   * EXACT, PSA is an APPROXIMATION, and calling both "reference" would be lying
   * in exactly the manner Kingman lied next to the measurement.
   */
  headline: string;
  /** true — `lines` holds numbers; false — there are NO numbers and `reason` is required */
  applicable: boolean;
  lines: ReferenceLine[];
  /** what this reference says about THIS net and how it differs from Kingman */
  note: string;
  reason?: string;
}

/** The titles are constants: regression tests key on them and the eye looks for them on screen. */
export const ERLANG_A_TITLE = '📐 Эталон при терпении — Erlang A (M/M/c+M)';
export const PSA_TITLE_PREFIX = '📐 Эталон при сменах — PSA';

/** What kind of number is shown: exact, an approximation, or none at all. */
export const HEADLINE_EXACT = 'ТОЧНОЕ значение (M/M/c+M), а не приближение';
export const HEADLINE_APPROX = 'ПРИБЛИЖЕНИЕ, а не эталон: на замере ЗАВЫШАЕТ очередь на 11.4%';
export const HEADLINE_NONE = 'числа НЕТ';
/** The formula is exact for the exponential, while the model's spread has another shape (a lognormal with cv = 1 is not exponential) */
export const HEADLINE_OTHER_FORM = 'ТОЧНОЕ для экспоненты (M/M/c+M) — у вас другая форма разброса, замер разойдётся';

/**
 * Why there is NO exact patience reference for this net (null — there is one).
 *
 * Erlang A describes ONE M/M/c+M queue: Poisson arrivals, exponential service,
 * a constant number of servers, exponential patience. Every check is a separate
 * premise, and dropping any one turns the reference into a different system.
 * Patience in the engine is a budget for the job's WHOLE life, so "one station"
 * is not nitpicking here: on a tandem jobs abandon at both nodes at once.
 */
/** Patience shape check (empty — valid, or no shape set) */
export function patienceShapeProblems(x: { patienceMean?: number; patienceShape?: PatienceShape; patienceCv?: number }): string[] {
  const out: string[] = [];
  if (x.patienceShape === undefined && x.patienceCv === undefined) return out;
  if (x.patienceShape !== undefined && !(PATIENCE_SHAPES as readonly string[]).includes(x.patienceShape)) out.push(`форма «${String(x.patienceShape)}» — ${PATIENCE_SHAPES.join(' | ')} (экспонента — без поля)`);
  if (x.patienceShape === undefined || x.patienceCv === undefined) out.push('форма терпения задаётся парой patienceShape + patienceCv');
  else if (!(Number.isFinite(x.patienceCv) && x.patienceCv > 0)) out.push('patienceCv — число > 0');
  else if (x.patienceShape === 'weibull') { const w = timeDistProblem({ kind: 'weibull', mean: Math.max(x.patienceMean ?? 1, 1), cv: x.patienceCv }); if (w !== undefined) out.push(`Вейбулл: ${w}`); }
  if (!(x.patienceMean !== undefined && x.patienceMean > 0)) out.push('форма терпения без patienceMean > 0 не действует — задайте среднее');
  return out;
}

export function erlangARefusal(net: SandboxNet): string | null {
  // Erlang A is derived for exponential patience
  const shaped = [net.source, ...net.stations].some((x) => x.patienceShape !== undefined);
  if (shaped) {
    return 'терпение задано формой (логнормаль / гамма / Вейбулл), а Erlang A выведен для ЭКСПОНЕНЦИАЛЬНОГО терпения '
      + '(уход с постоянной интенсивностью). Точного эталона для такой формы нет — судить по замеру DES.';
  }
  if (hasForkJoin(net)) {
    return 'сеть содержит барьер (fork/join): заявка ждёт сборки, а Erlang A знает одну очередь '
      + 'без ветвлений. Судить по замеру DES и границам max ≤ W_сборки ≤ Σ.';
  }
  if ((net.rules?.length ?? 0) > 0) {
    return 'в сети есть правило «ЕСЛИ … ТО …»: часть заявок ждёт ВНЕ системы, и стационарного '
      + 'режима, который считает формула, здесь не существует. Судить по замеру DES.';
  }
  if (usesResourcePool(net)) {
    return 'станции берут людей из общего пула: число приборов принадлежит нескольким узлам сразу, '
      + 'а Erlang A знает постоянное c у ОДНОЙ станции. Судить по замеру DES и рамке пула.';
  }
  if ((net.source.classes?.length ?? 0) > 0) {
    return 'заданы классы заявок: очередь разбирается по приоритету, а Erlang A знает одну общую '
      + 'очередь FCFS. Судить по замеру DES и таблице «🎫 Классы».';
  }
  if (net.source.profile !== undefined) {
    return 'задан профиль λ(t): вход нестационарный, а Erlang A выведен для постоянной λ. '
      + 'Судить по замеру DES.';
  }
  if (net.stations.length !== 1) {
    return `в сети ${net.stations.length} станции, а Erlang A описывает ОДНУ очередь. Терпение здесь — `
      + 'бюджет на ВСЮ жизнь заявки, поэтому уходят сразу с нескольких узлов, и сложить их '
      + 'одноузловой формулой нельзя. Судить по замеру DES (колонка «ушли» стоит у каждого узла).';
  }
  const st = net.stations[0]!;
  if (st.staffing !== undefined) {
    return 'у станции расписание смен: мощность меняется во времени, а M/M/c+M знает одно постоянное '
      + 'число приборов. Ни Кингман, ни Erlang A такую систему не описывают — судить по замеру DES.';
  }
  if (st.out.some((e) => e.to !== SANDBOX_SINK)) {
    return 'у станции есть возврат/доработка: поток на входе перестаёт быть пуассоновским, а Erlang A '
      + 'выведен для пуассоновского входа. Судить по замеру DES.';
  }
  if (st.out.some((e) => e.retry !== undefined)) {
    return 'на ребре задана политика повторов: попытки и паузы Erlang A не моделирует вовсе. '
      + 'Судить по замеру DES.';
  }
  if (st.inputCap !== undefined) {
    return 'у станции конечный буфер: часть заявок теряется на ВХОДЕ («мест нет»), а Erlang A знает '
      + 'только уход из очереди по нетерпению. Это две разные потери — судить по замеру DES.';
  }
  if (net.source.cv !== 1) {
    return `разброс входа cv=${net.source.cv}: Erlang A выведен для ПУАССОНОВСКОГО входа (cv=1), и при `
      + 'другом разбросе он считает чужую систему. Судить по замеру DES.';
  }
  if (st.serviceCv !== 1) {
    return `разброс обслуживания cv=${st.serviceCv}: Erlang A выведен для ЭКСПОНЕНЦИАЛЬНОГО обслуживания `
      + '(cv=1). Разброс — первая причина очередей в этом проекте, молчать о нём нельзя. Судить по замеру DES.';
  }
  return null;
}

/**
 * The "Erlang A" card. null means the net has no patience at all (so there is
 * nothing to build a card from), NOT "could not compute": a refusal is
 * `applicable: false` with a reason.
 */
export function patienceReference(net: SandboxNet): ReferenceCard | null {
  // a single step with its own patience: that patience governs its queue (the shared budget is not spent there)
  const own = net.stations.length === 1 ? net.stations[0]!.patienceMean : undefined;
  const patience = own !== undefined && own > 0 ? own : net.source.patienceMean;
  if (patience === undefined || !(patience > 0)) return null;
  const id = 'erlang-a';
  const noteOff =
    'Терпение задано, а точного эталона для ЭТОЙ сети нет. Кингман в колонке «Wq≈King» терпения не '
    + 'знает вовсе: он считает, что дожидаются ВСЕ, поэтому его ожидание — верхняя граница, а при ρ≥1 '
    + 'он даёт ∞ там, где живая система просто теряет клиентов.';
  const refusal = erlangARefusal(net);
  if (refusal !== null) {
    return { id, title: ERLANG_A_TITLE, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff, reason: refusal };
  }
  const st = net.stations[0]!;
  const lambda = net.source.lambda;
  const mu = 1 / st.serviceMean;
  let r: ErlangAResult;
  try {
    r = erlangA(lambda, mu, st.servers, 1 / patience);
  } catch (e) {
    return {
      id, title: ERLANG_A_TITLE, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff,
      reason: `эталон отказался считать: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  const rho = (lambda * st.serviceMean) / st.servers;
  const king = rho >= 1
    ? Number.POSITIVE_INFINITY
    : kingmanWqMultiServer(rho, net.source.cv * net.source.cv, st.serviceCv * st.serviceCv, st.serviceMean, st.servers);
  const lost = `${(r.pAbandon * 100).toFixed(1)}%`;
  const lines: ReferenceLine[] = [
    { label: 'ушли, не дождавшись', value: lost },
    { label: 'Wq по ВСЕМ пришедшим (Lq/λ)', value: fmtMetric(r.Wq) },
    { label: 'Wq у дождавшихся — ВЕРХНЯЯ граница', value: fmtMetric(r.WqServedUpper) },
    { label: 'в очереди в среднем (Lq)', value: fmtMetric(r.Lq) },
    { label: 'ждали вообще (не попали на свободный прибор)', value: `${(r.pWait * 100).toFixed(1)}%` },
    { label: 'фактический поток (обслужено за единицу времени)', value: fmtMetric(r.throughput, 3) },
    { label: 'ρ по ФАКТИЧЕСКИ обслуженным', value: fmtMetric(r.rhoEffective) },
    { label: 'Кингман, Wq (то же, что в колонке «Wq≈King»)', value: fmtMetric(king) },
  ];
  /*
   * Two numbers side by side — and a caption saying WHICH one answers what.
   * Merely replacing Kingman would be half the job: the user must see that it is
   * the questions that differ, not the "accuracy".
   */
  const note = rho >= 1
    ? `Номинальная ρ=${rho.toFixed(2)} ≥ 1, и Кингман даёт Wq=∞ — «очередь растёт без предела». `
      + `Erlang A: очередь КОНЕЧНА (Lq=${fmtMetric(r.Lq)}), а цена перегрузки — ${lost} ушедших и поток `
      + `${fmtMetric(r.throughput, 3)} вместо ${fmtMetric(lambda, 3)}. Разные диагнозы при одном ρ: буфер `
      + 'здесь не лечит вовсе, лечит скорость ответа или люди.'
    : `Кингман считает, что дожидаются ВСЕ, поэтому его Wq=${fmtMetric(king)} — верхняя граница. `
      + `Erlang A на той же сцене: Wq=${fmtMetric(r.Wq)} по всем пришедшим при ${lost} ушедших. `
      + 'Разница — не «точность формулы», а другой вопрос: сколько клиентов вы теряете, пока они ждут.';
  /*
   * cv = 1 is not yet exponential. With no shape set (lognormal) and with a quantile-based shape, service/arrivals at cv = 1
   * are NOT exponential, and the DES simulates a neighbouring system: the call-center preset gives ~12% abandoned vs 13.3% by
   * the formula. The formula's numbers are honest (it is M/M/c+M), but "exact" refers to another system; the headline and the note say so.
   */
  const offForm = [
    ...(isExpAtCv1(st.shape) ? [] : [`работы — ${st.shape === undefined ? 'логнормаль (форма не выбрана)' : SHAPE_WORD[st.shape]}`]),
    ...(isExpAtCv1(net.source.shape) ? [] : [`прихода — ${net.source.shape === undefined ? 'логнормаль (форма не выбрана)' : SHAPE_WORD[net.source.shape]}`]),
  ];
  if (offForm.length > 0) {
    const formNote = `⚠ Форма разброса ${offForm.join(', ')}: при cv = 1 это НЕ экспонента, а Erlang A выведен для экспоненты. `
      + 'Числа карточки — точные для M/M/c+M, но ваша модель в симуляции — другая система, и замер разойдётся с ними '
      + '(колл-центр заготовки: ~12% ушедших против 13,3%). Для сверки с формулой поставьте форму «как в калькуляторах» (gamma); '
      + 'если форма взята из журнала — верьте замеру, а не карточке.';
    return { id, title: ERLANG_A_TITLE, headline: HEADLINE_OTHER_FORM, applicable: true, lines, note: `${formNote} ${note}` };
  }
  return { id, title: ERLANG_A_TITLE, headline: HEADLINE_EXACT, applicable: true, lines, note };
}

/**
 * `psaSchedule` does NOT VALIDATE its input — unlike its neighbours
 * (`validateStaffing`, `poolingBounds`). On a broken schedule (steps not
 * increasing, negative servers, an empty list) it would silently do arithmetic
 * on garbage. The check lives here, at the UI boundary: `@ops/analytic` is
 * treated as read-only here, and that does not make a silent NaN on screen legitimate.
 */
export function scheduleInputProblem(s: ScheduleShape, lambda: number, mu: number): string | null {
  try {
    validateStaffing(s);
  } catch (e) {
    return `расписание не проходит проверку: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (!(Number.isFinite(lambda) && lambda > 0)) return `λ на станции = ${lambda}: нужно число > 0`;
  if (!(Number.isFinite(mu) && mu > 0)) return `μ станции = ${mu}: нужно число > 0 (τ обслуживания > 0)`;
  return null;
}

/** `psaSchedule` with input validation: garbage yields a REFUSAL WITH A REASON, not arithmetic. */
export function psaScheduleChecked(s: ScheduleShape, lambda: number, mu: number): SchedulePsaResult {
  const bad = scheduleInputProblem(s, lambda, mu);
  if (bad !== null) {
    return { steps: [], meanServers: NaN, Lq: NaN, overloadedSteps: [], applicable: false, reason: bad };
  }
  return psaSchedule(s, lambda, mu);
}

/**
 * The averaging trap with the refusal PASSED THROUGH.
 *
 * `averagingTrap` in `@ops/analytic` returns `psaLq`/`ratio` = NaN when PSA is
 * not applicable and does NOT say why — a silent NaN, which this project treats
 * as a defect. Here the reason travels with the numbers; `naiveLq` is kept even
 * in a refusal: it is exactly the reassuring number that averaging would have
 * shown in place of the missing estimate.
 */
export interface AveragingTrapChecked {
  applicable: boolean;
  psaLq: number;
  naiveLq: number;
  naiveServers: number;
  /** by what factor averaging the capacity UNDERSTATES the queue; NaN — no estimate */
  ratio: number;
  reason?: string;
}

export function averagingTrapChecked(s: ScheduleShape, lambda: number, mu: number): AveragingTrapChecked {
  const psa = psaScheduleChecked(s, lambda, mu);
  if (!psa.applicable) {
    const naiveServers = Math.max(1, Math.ceil(Number.isFinite(psa.meanServers) ? psa.meanServers : 1));
    const rhoNaive = lambda / (naiveServers * mu);
    const naiveLq = Number.isFinite(rhoNaive) && rhoNaive < 1 ? averagingTrap(s, lambda, mu).naiveLq : Number.POSITIVE_INFINITY;
    return {
      applicable: false,
      psaLq: NaN,
      naiveLq,
      naiveServers,
      ratio: NaN,
      reason: psa.reason ?? 'приближение неприменимо (причина не названа — это дефект)',
    };
  }
  const t = averagingTrap(s, lambda, mu);
  return { applicable: true, psaLq: t.psaLq, naiveLq: t.naiveLq, naiveServers: t.naiveServers, ratio: t.ratio };
}

/**
 * Why PSA is not applicable to the net as a whole (null — applicable). Separate
 * from `psaSchedule`: that one looks at the schedule, this one at everything
 * else that turns the stationary M/M/c of a schedule step into a different system.
 */
export function psaNetRefusal(net: SandboxNet): string | null {
  if (hasForkJoin(net)) {
    return 'сеть содержит барьер (fork/join): закрытой формы для ступени с ветвями нет. Судить по замеру DES.';
  }
  if ((net.rules?.length ?? 0) > 0) {
    return 'в сети есть правило «ЕСЛИ … ТО …»: часть заявок ждёт ВНЕ системы, и стационарного режима '
      + 'на ступени не существует. Судить по замеру DES.';
  }
  if (usesResourcePool(net)) {
    /**
     * Found by MUTATION testing (the conjunct was not covered by any scene): the
     * refusal is needed not only for the pool station. In a net with a pool both
     * capacity and flow depend on which people are on shift right now — and PSA
     * sees only the schedule of the station ITSELF. So even for a neighbour with
     * its own servers the arrivals stop being stationary, and the stationary
     * M/M/c of a schedule step computes the wrong system.
     */
    return 'в сети есть станции на общем пуле людей: смены принадлежат ЧЕЛОВЕКУ, а не станции, поэтому '
      + 'и мощность, и поток зависят от того, кто сейчас в смене, — расписание станции этого не '
      + 'описывает. Судить по замеру DES и таблице «👥 Люди».';
  }
  if (hasAnyPatience(net)) { // the step's own patience counts too
    return 'задано терпение: на ступени с нехваткой мощности клиенты уходят, а M/M/c ступени считает, '
      + 'что дожидаются все. Совместной закрытой формы «смены + терпение» нет. Судить по замеру DES.';
  }
  if ((net.source.classes?.length ?? 0) > 0) {
    return 'заданы классы заявок: очередь разбирается по приоритету, а M/M/c ступени знает одну общую. '
      + 'Судить по замеру DES.';
  }
  if (net.source.profile !== undefined) {
    return 'задан профиль λ(t): нестационарны И спрос, И мощность, а PSA умеет усреднять только по '
      + 'ступеням мощности. Судить по замеру DES.';
  }
  if (net.source.cv !== 1) {
    return `разброс входа cv=${net.source.cv}: ступень считается по M/M/c (пуассоновский вход). Судить по замеру DES.`;
  }
  return null;
}

/**
 * PSA cards — PER STATION (each has its own λ, its own τ and its own schedule).
 *
 * `capacityIntegral` from `@ops/core` is wired in here as well: the mean
 * capacity over the period is computed by a SECOND, independent route (the
 * analytic integral over the schedule steps) and checked against what
 * `psaSchedule` computed. If they differ, exactly one is wrong, and that must be
 * known BEFORE the number reaches the screen.
 */
export function staffingReferences(net: SandboxNet): ReferenceCard[] {
  const staffed = net.stations.filter((s) => s.staffing !== undefined);
  const poolShifts = (net.resources ?? []).some((r) => r.staffing !== undefined);
  if (staffed.length === 0 && !poolShifts) return [];
  /**
   * THIS NOTE USED TO ARGUE WITH A NUMBER ON THE SAME SCREEN.
   *
   * It said "so it UNDERSTATES utilization and the queue" — as a static string,
   * regardless of the net. Meanwhile the "Wq≈King" column next to it showed
   * **∞**, i.e. the maximum OVERSTATEMENT: that station had a headcount of 1
   * with a mean shift of 2.50, and Kingman saw LESS capacity than the actual.
   *
   * The direction of the error is derived from the net: Kingman uses the
   * HEADCOUNT, PSA the mean shift capacity. Headcount larger — Kingman
   * understates the queue; smaller — overstates. One and the same note for both
   * cases would be a lie in half of them.
   *
   * A second defect found at the same time: NUMBERS FROM A FOREIGN MEASUREMENT
   * were hard-coded here ("ρ=0.40 / Wq=0.10 vs 0.84 / 5.13, off by a factor of
   * 51") and printed next to the live ones — word for word the same on two
   * DIFFERENT nets. The user read them as a property of their own net. Removed:
   * the contrast on this screen is computed from the LIVE net anyway, by the
   * "by what factor averaging understates the queue" line.
   */
  const noteFor = (station?: SandboxStation): string => {
    const shape = station?.staffing;
    const period = shape?.period;
    const mean = shape === undefined || period === undefined || !(period > 0)
      ? Number.NaN
      : capacityIntegral(shape, 0, period) / period;
    const staff = station?.servers ?? Number.NaN;
    const dir = Number.isFinite(mean) && Number.isFinite(staff)
      ? (staff > mean
        ? `он ЗАНИЖАЕТ загрузку и очередь: штат ${staff} против ${mean.toFixed(2)} в смене — он видит мощности БОЛЬШЕ, чем есть`
        : `он ЗАВЫШАЕТ загрузку и очередь: штат ${staff} против ${mean.toFixed(2)} в смене — он видит мощности МЕНЬШЕ, чем есть`)
      : 'направление его ошибки зависит от того, больше штат или средняя мощность смены';
    return 'Смены заданы, а точной формулы для этой сети нет. Кингман в колонке «Wq≈King» берёт ШТАТ '
      + `станции и считает мощность постоянной, поэтому ${dir}.`;
  };
  const noteOff = noteFor(undefined);
  const netRefusal = psaNetRefusal(net);
  if (staffed.length === 0) {
    return [{
      id: 'psa:pool', title: `${PSA_TITLE_PREFIX} (смены людей)`, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff,
      reason: 'смены принадлежат ЛЮДЯМ пула, а не станции: мощность узла складывается из чужих расписаний, '
        + 'и поточечно-стационарного приближения для неё нет. Судить по замеру DES и таблице «👥 Люди».',
    }];
  }
  /*
   * Order matters: the net-level refusal is checked BEFORE the flow equations.
   * Otherwise on a fork net the user would read "the equations cannot be
   * written" instead of "the net has a join barrier" — a technical reason
   * instead of their own, and on such a net `effectiveLambda` also THROWS (such
   * a throw from render once produced a blank screen).
   */
  const refuseAll = (reason: string): ReferenceCard[] => staffed.map((st) => ({
    id: `psa:${st.id}`, title: `${PSA_TITLE_PREFIX} · ${st.id}`, headline: HEADLINE_NONE,
    applicable: false, lines: [], note: noteOff, reason,
  }));
  if (netRefusal !== null) return refuseAll(netRefusal);
  let lam: Record<string, number> = {};
  try {
    lam = effectiveLambda(net);
  } catch (e) {
    // a net in the middle of editing (a closed loop without an exit) — a string, not an exception
    return refuseAll(`уравнения потока не составляются: ${e instanceof Error ? e.message : String(e)}`);
  }
  return staffed.map((st) => {
    const id = `psa:${st.id}`;
    const title = `${PSA_TITLE_PREFIX} · ${st.id}`;
    const sched = st.staffing!;
    const lambda = lam[st.id] ?? 0;
    const mu = 1 / st.serviceMean;
    const localRefusal = netRefusal ?? (st.serviceCv !== 1
      ? `разброс обслуживания cv=${st.serviceCv}: ступень считается по M/M/c (экспоненциальное `
        + 'обслуживание), и при другом разбросе очередь ступени — чужая величина. Судить по замеру DES.'
      : st.inputCap !== undefined
        ? 'у станции конечный буфер: часть заявок теряется на входе, а M/M/c ступени считает очередь '
          + 'бесконечной. Судить по замеру DES.'
        : st.out.some((e) => e.retry !== undefined)
          ? 'на ребре задана политика повторов: попытки и паузы приближение не моделирует. Судить по замеру DES.'
          : null);
    if (localRefusal !== null) {
      return { id, title, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff, reason: localRefusal };
    }
    const trap = averagingTrapChecked(sched, lambda, mu);
    const psa = psaScheduleChecked(sched, lambda, mu);
    if (!psa.applicable) {
      /*
       * The naive number is NOT printed as a metric line (it would read as an
       * estimate) — it lives inside the reason as a counterexample: "averaging
       * would have shown this much, and there is no estimate here at all".
       */
      const naive = Number.isFinite(trap.naiveLq)
        ? `Усреднение мощности (постоянные c=${trap.naiveServers}) показало бы Lq=${fmtMetric(trap.naiveLq)} — `
          + 'спокойное число вместо отсутствующей оценки; ровно эта ловушка и делает «среднюю мощность» опасной.'
        : `Даже усреднённая модель (постоянные c=${trap.naiveServers}) не сходится — мощности не хватает и в среднем.`;
      return { id, title, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff, reason: `${psa.reason ?? ''} ${naive}`.trim() };
    }
    /* The SECOND route to the mean capacity: the analytic ∫c(t)dt over the schedule steps. */
    const period = sched.period ?? (sched.steps[sched.steps.length - 1]?.until ?? 0);
    const meanCap = period > 0 ? capacityIntegral(sched, 0, period) / period : NaN;
    if (!(Math.abs(meanCap - psa.meanServers) < 1e-9)) {
      return {
        id, title, headline: HEADLINE_NONE, applicable: false, lines: [], note: noteOff,
        reason: `два независимых маршрута к средней мощности разошлись: ∫c dt/период = ${fmtMetric(meanCap)}, `
          + `а приближение считает ${fmtMetric(psa.meanServers)}. Значит неверен ровно один — числа не показываем.`,
      };
    }
    const king = analyticOverlay(net).stations[st.id]?.wq;
    const lines: ReferenceLine[] = [
      { label: 'в смене в среднем (∫c dt / период)', value: fmtMetric(meanCap) },
      { label: 'штат станции (его и берёт Кингман)', value: `${st.servers}` },
      ...psa.steps.map((s, i) => ({
        label: `ступень ${i + 1}: ${fmtMetric(s.duration, 1)} ед. времени · c=${s.servers}`,
        value: `ρ=${fmtMetric(s.rho)} · Lq=${fmtMetric(s.Lq)}`,
      })),
      { label: 'Lq по PSA (взвешено по ВРЕМЕНИ ступеней)', value: fmtMetric(psa.Lq) },
      /* like-for-like with the "Wq≈King" column: that one is a wait, not a queue length */
      { label: 'Wq по PSA (Литтл: Lq/λ)', value: fmtMetric(lambda > 0 ? psa.Lq / lambda : NaN) },
      { label: 'Кингман, Wq (то же, что в колонке «Wq≈King»)', value: king === undefined ? '—' : fmtMetric(king) },
      /*
       * `naiveServers = ceil(mean)`, and with a mean of 2.50 that is 3 — exactly
       * the BEST step of the schedule. The contrast "averaging understates by a
       * factor of 4.57" came out flattering: the comparison was against the
       * maximum, not the mean. The rounding is now named on screen, and a
       * coincidence with the maximum is flagged separately.
       */
      {
        label: `усреднение мощности (округлено вверх до c=${trap.naiveServers} из ${fmtMetric(meanCap)}`
          + `${trap.naiveServers === Math.max(...psa.steps.map((x) => x.servers)) ? ' — это МАКСИМУМ расписания' : ''}) дало бы Lq`,
        value: fmtMetric(trap.naiveLq),
      },
      { label: 'во сколько раз усреднение ЗАНИЖАЕТ очередь', value: fmtMetric(trap.ratio) },
    ];
    /*
     * The approximation is pinned with a NUMBER, and the number is named
     * unambiguously: "11.4%" is the gap as a fraction of the PSA value itself
     * (that is how the regression test in `staffing.test.ts` computes it), while
     * relative to the measurement the same gap is 12.8%. Without this caveat one
     * and the same measurement would be printed as two different percentages.
     */
    /*
     * The numbers "PSA Lq=1.083 vs DES 0.960" come from the project's REFERENCE
     * scene, not from this net, and they used to be printed so that the user
     * read them as a property of THEIR OWN net (word for word the same on
     * different nets). The project rule "pin an approximation with a NUMBER"
     * still stands — the number stayed, but now it says WHOSE it is.
     */
    const note = `${noteFor(st)} PSA — приближение, а не эталон: на длинных сменах без перегрузки она `
      + 'ЗАВЫШАЕТ очередь. НА ЭТАЛОННОЙ СЦЕНЕ ПРОЕКТА (не на вашей сети) это 11.4% от собственной '
      + 'оценки: PSA Lq=1.083 против замера DES 0.960 (тот же разрыв сверх замера — 12.8% сверх замера). '
      + 'Причина: стационарный уровень ступени берётся '
      + 'целиком, а очередь к нему внутри смены ещё только идёт. Насколько она мимо ЗДЕСЬ — покажет '
      + 'сравнение строк «Lq по PSA» и замера DES в таблице выше.';
    return { id, title, headline: HEADLINE_APPROX, applicable: true, lines, note };
  });
}

/** All reference cards for this network (empty array: neither patience nor shifts). */
export function analyticReferences(net: SandboxNet): ReferenceCard[] {
  const out: ReferenceCard[] = [];
  const p = patienceReference(net);
  if (p !== null) out.push(p);
  out.push(...staffingReferences(net));
  return out;
}

/* ───── OVERTIME ≠ OVERLOAD (legitimate ρ>1 under shifts) ───── */

/**
 * Under shifts **ρ > 1 is LEGITIMATE** (measured: 1.05). The denominator is the
 * PLAN (∫c dt over the schedule), the numerator is the server-time ACTUALLY
 * worked: a job taken before the shift ends is finished after it. Hiding this by
 * dividing by max(plan, actual) would erase an operational fact.
 *
 * Before this function such a ρ got THE SAME alarm as real saturation, i.e. two
 * different things shared one word and one colour. Here they get DIFFERENT
 * words, a different tone and a different hint.
 *
 * The text is a value, not markup: the project has no component tests at all
 * (`environment: 'node'`), so only a pure function can be locked by a test.
 */
export type RhoKind = 'shared-pool' | 'no-data' | 'overtime' | 'saturated' | 'load';

export interface RhoVerdict {
  kind: RhoKind;
  /** VISIBLE string in the ρ cell */
  text: string;
  /** tone for the colour; 'none' means no colour (a dash must never be green) */
  tone: 'crit' | 'warn' | 'caution' | 'good' | 'none';
  /** hint (title): why exactly this word */
  title: string;
}

/** Saturation threshold at CONSTANT capacity: the servers are busy practically all the time. */
export const RHO_SATURATED = 0.98;

export function rhoVerdict(
  rho: number,
  scene: { scheduled?: boolean; sharedPool?: boolean } = {},
): RhoVerdict {
  if (scene.sharedPool === true) {
    return {
      kind: 'shared-pool',
      text: '— общий пул',
      tone: 'none',
      title: 'люди делятся между станциями — доля занятых приборов станции не определена как величина; '
        + 'смотри «людей занято» и таблицу «👥 Люди»',
    };
  }
  if (!Number.isFinite(rho)) {
    return {
      kind: 'no-data',
      text: fmtMetric(rho),
      tone: 'none',
      title: 'нет данных: за окно прогона узел не отработал ничего, по чему можно считать загрузку',
    };
  }
  if (scene.scheduled === true && rho > 1) {
    return {
      kind: 'overtime',
      text: `${fmtMetric(rho)} ⏱ переработка`,
      tone: 'warn',
      title: 'ρ > 1 при сменах ЗАКОННА: знаменатель — ПЛАН смен (∫c dt), числитель — ФАКТ отработанного '
        + 'серверо-времени. Заявка, взятая до конца смены, доигрывается после неё — это переработка, '
        + 'а не нестабильность, и делить на max(план, факт) значило бы стереть операционный факт. '
        + 'Устойчива ли смена, по одной ρ не видно: смотри Lq и колонку «ушли».',
    };
  }
  if (rho >= RHO_SATURATED) {
    return {
      kind: 'saturated',
      text: `${fmtMetric(rho)} 🔴 перегрузка`,
      tone: 'crit',
      title: scene.scheduled === true
        ? 'смена выбрана под завязку: работой занято практически всё запланированное серверо-время, '
          + 'запаса на всплеск нет. Это ещё не переработка (ρ ≤ 1), но следующий всплеск станет ею.'
        : 'приборы заняты практически всё время, а мощность здесь ПОСТОЯННА: это насыщение — очередь '
          + 'ограничена только длиной прогона, а не системой. Это НЕ переработка: доработать сверх '
          + 'смены здесь некому, смен нет.',
    };
  }
  const tone = rho >= 0.9 ? 'crit' : rho >= 0.8 ? 'warn' : rho >= 0.6 ? 'caution' : 'good';
  return {
    kind: 'load',
    text: fmtMetric(rho),
    tone,
    title: scene.scheduled === true
      ? 'загрузка считается от РЕАЛЬНО отработанного серверо-времени по расписанию (∫c dt), а не от штата'
      : 'загрузка: доля времени, когда приборы заняты',
  };
}

/**
 * Load warning BEFORE the run (in the diagnosis panel).
 *
 * A station with shifts has TWO such loads, and only one used to be named:
 * the overlay uses the HEADCOUNT (a reference for a full shift), while the mean
 * capacity over the period can be three times lower. Measured: overlay ρ=0.40
 * where ρ≈0.96 by mean capacity. Staying silent about it is the same as
 * painting overtime with an alarm: one value, two questions.
 */
export function stationLoadWarning(net: SandboxNet, st: SandboxStation, lambdaAt: number): string | null {
  /**
   * The warning used to be computed from the very λ that knows nothing about
   * class-based routes. Measured case (λ=1; 10% urgent go to FAST with prob 0.99,
   * 90% regular go to SLOW with 0.01): the screen printed "FAST: analytic ρ=0.99
   * ≥ 0.95 — the node is on the edge of saturation" at a measured ρ=0.10, and
   * NOT A WORD about SLOW with ρ=0.90 and Wq=8.7.
   *
   * The tool must not refuse in one panel (the overlay already refuses) and
   * confidently assert in another from the same wrong number.
   */
  if (hasClassRoutes(net) || hasTimeRoutes(net) || hasTagRoutes(net)) return null;
  const mean = classMixtureAt(net, st)?.mean ?? st.serviceMean;
  const work = lambdaAt * mean;
  const rhoStaff = work / st.servers;
  if (st.staffing === undefined) {
    return rhoStaff >= 0.95
      ? `аналитическая ρ=${rhoStaff.toFixed(2)} ≥ 0.95 — узел на грани (или за гранью) насыщения`
      : null;
  }
  const sched = st.staffing;
  const period = sched.period ?? (sched.steps[sched.steps.length - 1]?.until ?? 0);
  const meanCap = period > 0 ? capacityIntegral(sched, 0, period) / period : 0;
  const rhoMean = meanCap > 0 ? work / meanCap : Number.POSITIVE_INFINITY;
  if (rhoMean >= 0.95) {
    return `по СРЕДНЕЙ мощности смен ρ=${fmtMetric(rhoMean)} ≥ 0.95 (в смене в среднем ${fmtMetric(meanCap)} `
      + `приборов, а не ${st.servers} по штату) — смена не покрывает поток. При ПОЛНОЙ смене ρ=${rhoStaff.toFixed(2)}, `
      + 'и именно это заниженное число показывает оверлей';
  }
  return rhoStaff >= 0.95
    ? `аналитическая ρ=${rhoStaff.toFixed(2)} ≥ 0.95 при ПОЛНОЙ смене — узел на грани насыщения даже при `
      + `полном штате (по средней мощности смен ρ=${fmtMetric(rhoMean)})`
    : null;
}

/* ───────────────────────── add/remove reducers ───────────────────────── */

/** Largest number `<prefix><n>` among the strings (0 if there is none). */
function maxNumbered(ids: Iterable<string>, prefix: string): number {
  let max = 0;
  for (const id of ids) {
    const tail = id.startsWith(prefix) ? id.slice(prefix.length) : '';
    if (tail !== '' && [...tail].every((c) => c >= '0' && c <= '9')) max = Math.max(max, Number(tail));
  }
  return max;
}

/** Ids of all network nodes: stations, transits, forks, joins. */
function allNodeIds(net: SandboxNet): string[] {
  return [
    ...net.stations.map((s) => s.id),
    ...(net.transits ?? []).map((t) => t.id),
    ...(net.forks ?? []).map((f) => f.id),
    ...(net.joins ?? []).map((j) => j.id),
  ];
}

/**
 * A new id of the form S<n>: the number is greater than the `idSeq` counter AND
 * greater than any `S<n>` among ALL node kinds, so a deleted id is never reused and
 * never collides with a transit id. Advances the network counter (mutates `net` — call on a copy).
 */
function freshId(net: SandboxNet): string {
  // The id of a deleted step that claims refer to is not given to a new step — otherwise statements about the
  // old step would "stick" to the new one (in networks without idSeq — all private reference case files — a deleted id was reused)
  const said = (net.claims ?? []).map((c) => c.about);
  const n = Math.max(net.idSeq ?? 0, maxNumbered([...allNodeIds(net), ...said], 'S')) + 1;
  net.idSeq = n;
  return `S${n}`;
}

/** A new pool person id R<n>; same principle as `freshId`. Mutates `net`. */
export function freshPersonId(net: SandboxNet): string {
  const n = Math.max(net.personSeq ?? 0, maxNumbered((net.resources ?? []).map((r) => r.id), 'R')) + 1;
  net.personSeq = n;
  return `R${n}`;
}

/** Edge holders with their own `out`: stations, transits, joins (deterministic order). */
function edgeHolders(net: SandboxNet): Array<{ id: string; out: SandboxEdge[] }> {
  return [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])];
}

/**
 * Assigns keys to all edges without a key or with a duplicated one — deterministically,
 * in order (stations, transits, joins; by index inside each), using `edgeSeq`.
 * Mutates `net` (call on a copy or on a freshly built network).
 * Two loads of the same keyless network yield the same keys; a network where
 * every edge has its own key is left unchanged.
 */
export function ensureEdgeKeys(net: SandboxNet): SandboxNet {
  const holders = edgeHolders(net);
  const seen = new Set<string>();
  let seq = net.edgeSeq ?? 0;
  for (const h of holders) for (const e of h.out) {
    if (e.key !== undefined) seq = Math.max(seq, maxNumbered([e.key], 'e'));
  }
  let changed = false;
  for (const h of holders) {
    for (const e of h.out) {
      if (e.key !== undefined && !seen.has(e.key)) { seen.add(e.key); continue; }
      e.key = `e${++seq}`;
      seen.add(e.key);
      changed = true;
    }
  }
  if (changed || (net.edgeSeq ?? 0) < seq) net.edgeSeq = seq;
  return net;
}

/**
 * An edge key lives as long as the edge has THE SAME endpoints. An edge whose key in
 * `prev` led from a different node or to a different node is a new edge (splicing in
 * `removeStation`, moving outputs in `addStation`, a target change): the key
 * is dropped and a new one is issued. Mutates `next` (a copy).
 */
export function settleEdgeKeys(prev: SandboxNet, next: SandboxNet): SandboxNet {
  const was = new Map<string, string>();
  for (const h of edgeHolders(prev)) for (const e of h.out) {
    if (e.key !== undefined) was.set(e.key, `${JSON.stringify([h.id, e.to])}`);
  }
  for (const h of edgeHolders(next)) for (const e of h.out) {
    if (e.key === undefined) continue;
    const ends = was.get(e.key);
    if (ends !== undefined && ends !== `${JSON.stringify([h.id, e.to])}`) delete e.key;
  }
  // the counter never rolls back: keys issued in prev are not issued again
  if ((prev.edgeSeq ?? 0) > (next.edgeSeq ?? 0)) next.edgeSeq = prev.edgeSeq;
  return ensureEdgeKeys(next);
}

/**
 * The network for hashing — without service ids (edge keys, counters): a network with
 * keys and the same network without them share one `netHash`/`planId`, so the experiment
 * log does not break. `descriptive` also strips the description (business, provenance) — for
 * the scenario hash, where only the physics matters. `planId` does NOT strip the description:
 * otherwise the ids of already recorded plans would change.
 */
/**
 * Node descriptions for hashing — without prior type labels (`stepType`, `routeTypes`): labelling does not change planId.
 * A network without labels yields the same object (planId stays bit-for-bit); an entry that held only labels is treated as absent.
 */
function businessForHash(business: Record<string, BusinessInfo>): { business?: Record<string, BusinessInfo> } {
  if (!Object.values(business).some((b) => b.stepType !== undefined || b.routeTypes !== undefined)) return { business };
  const kept: Array<[string, BusinessInfo]> = [];
  for (const [id, b] of Object.entries(business)) {
    const { stepType: _st, routeTypes: _rt, ...rest } = b;
    if (Object.keys(rest).length > 0 || (b.stepType === undefined && b.routeTypes === undefined)) kept.push([id, rest]);
  }
  return kept.length > 0 ? { business: Object.fromEntries(kept) } : {};
}

export function hashableNet(net: SandboxNet, opts: { descriptive?: boolean } = {}): SandboxNet {
  const strip = (out: SandboxEdge[]): SandboxEdge[] => out.map(({ key: _k, ...e }) => e);
  // Number marks (`params`) are NEVER part of the hash — editing a mark must not change
  // planId and break the experiment log; old networks have no marks, so their ids stay the same
  const { idSeq: _i, edgeSeq: _e, personSeq: _p, logSplit: _ls /* description, not physics */, business, provenance, params: _params, calibration: _cal, claims: _claims, costs: _costs, levers: _lev, optimize: _opt, departments: _dep, ...rest } = net;
  return {
    ...rest,
    // the rate is money, not physics: editing a rate does not change planId or break the experiment log
    // the department is org structure, not physics: department labelling does not change planId
    // the accepted assumption "a queue before the shift is normal" is text, not physics: it does not change planId
    stations: net.stations.map(({ rate: _r, department: _d, queueUntilShift: _q, ...s }) => ({ ...s, out: strip(s.out) })),
    ...(net.resources ? { resources: net.resources.map(({ rate: _r, department: _d, income: _inc, ...r }) => r) } : {}),
    ...(net.transits ? { transits: net.transits.map(({ department: _d, ...t }) => ({ ...t, out: strip(t.out) })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: strip(j.out) })) } : {}),
    // type labels for priors (stepType/routeTypes) are description and do not change planId; networks without them yield the same object
    ...(!opts.descriptive && business !== undefined ? businessForHash(business) : {}),
    ...(!opts.descriptive && provenance !== undefined ? { provenance } : {}),
  };
}

/** The network already lives with edge keys (it has a key or the counter). */
export function hasEdgeKeys(net: SandboxNet): boolean {
  return net.edgeSeq !== undefined || edgeHolders(net).some((h) => h.out.some((e) => e.key !== undefined));
}

/**
 * Reducer + edge keys. A refusal (the same network) leaves the original untouched. A network
 * without keys stays without keys (pure functions on literals, old exports) —
 * the store gives it keys on load (`withNet` → `ensureEdgeKeys`), and from then on
 * every edit works on a keyed network.
 */
const keyed = (net: SandboxNet, next: SandboxNet): SandboxNet =>
  // marks of deleted steps must not linger (if the number is reused, the mark would pass to the new step)
  pruneMarks(next === net || !hasEdgeKeys(net) ? next : settleEdgeKeys(net, next));

/**
 * `loopTo` — targets of the loop edges of `afterId` (rework in place, return back) that stay with it; the
 * caller determines them by the same rule the canvas draws with (`loopEdges`). Without it the whole output moves
 * to the new step (legacy behaviour; production code always passes the list).
 */
export function addStation(net: SandboxNet, afterId: string | null, loopTo?: ReadonlySet<string>): SandboxNet {
  return keyed(net, addStationRaw(net, afterId, loopTo));
}
/** Whose retry policy to keep on the spliced path when the incoming and outgoing ones differ. */
export type RetryConflictChoice = 'incoming' | 'outgoing';

export function removeStation(net: SandboxNet, id: string, choice?: RetryConflictChoice): SandboxNet {
  return keyed(net, removeStationRaw(net, id, choice));
}
export function addBranch(net: SandboxNet, parentId: string): SandboxNet {
  return keyed(net, addBranchRaw(net, parentId));
}
export function makeParallel(net: SandboxNet, stationId: string, k = 2): SandboxNet {
  return keyed(net, makeParallelRaw(net, stationId, k));
}
export function unmakeParallel(net: SandboxNet): SandboxNet {
  return keyed(net, unmakeParallelRaw(net));
}

/**
 * Add a station with defaults (mean=1, cv=1, c=1) inserted into the chain:
 * afterId — its out moves to the new one, afterId.out = [{to: new, prob: 1}];
 * null — "before SINK": all edges into SINK are redirected to the new one.
 */
/** The outputs of `afterId` carry several DIFFERENT retry policies — the insertion leaves them on the new station's outputs. */
export function addStationRetryNote(net: SandboxNet, afterId: string | null, loopTo?: ReadonlySet<string>): string | null {
  const after = afterId === null ? undefined : net.stations.find((s) => s.id === afterId);
  if (after === undefined) return null;
  // loops that stay with the node are not "outputs of the new station"
  // with class/time-of-day routing the insertion moves the whole output (loops too) — then the hint covers them as well
  const routed = after.out.some((e) => e.classes !== undefined || e.probByClass !== undefined || e.when !== undefined);
  const outs = after.out.filter((e) => e.to !== after.id && (routed || !(loopTo?.has(e.to) ?? false)));
  const withR = outs.filter((e) => e.retry !== undefined);
  const distinct = new Set(withR.map((e) => JSON.stringify(e.retry)));
  return distinct.size > 1 || (withR.length > 0 && withR.length < outs.length)
    ? `у выходов «${after.id}» ${distinct.size > 1 ? 'разные политики повторов' : 'повторы не у всех'} — они остались на выходах новой станции; проверь, чья это попытка`
    : null;
}

function addStationRaw(net: SandboxNet, afterId: string | null, loopTo?: ReadonlySet<string>): SandboxNet {
  const next = cloneNet(net);
  const id = freshId(next);
  const nova: SandboxStation = { id, serviceMean: 1, serviceCv: 1, servers: 1, out: [] };

  if (next.stations.length === 0) {
    nova.out = [{ to: SANDBOX_SINK, prob: 1 }];
    next.stations.push(nova);
    return next;
  }

  const after = afterId !== null ? next.stations.find((s) => s.id === afterId) : undefined;
  if (after) {
    /*
     * "+ step after" button: the loops of `after` — rework in place (an edge to itself) and a return back
     * (an edge to a node from which `after` is reachable again) — are a decision of `after` ITSELF. They used to
     * move to the new step: "S1 reworks 20%" became "the new step returns to S1". Now the loops stay and
     * only the forward flow goes to the new step. Edges with class/time-of-day routing behave as before (their
     * shares cannot be folded into one edge).
     */
    const routed = after.out.some((e) => e.classes !== undefined || e.probByClass !== undefined || e.when !== undefined);
    // "after is reachable from the target" also caught FORWARD flow (the next step itself returns to after) —
    // a loop is only what the canvas draws (traversal from the entry); the caller passes it in
    // rework in place is always a loop (the canvas does not see a step reached only by a share of one class)
    const keep = routed || loopTo === undefined ? [] : after.out.filter((e) => e.to === after.id || loopTo.has(e.to));
    const fwd = keep.length === 0 ? after.out : after.out.filter((e) => !keep.includes(e));
    if (keep.length > 0 && fwd.length > 0) {
      const share = fwd.reduce((a, e) => a + e.prob, 0);
      nova.out = fwd.map((e) => ({ ...e, prob: e.prob / share }));
      after.out = [...keep, { to: id, prob: share }];
      const iNew = after.out.length - 1;
      const outs0 = nova.out;
      const rs0 = outs0.filter((e) => e.retry !== undefined).map((e) => e.retry!);
      if (rs0.length === outs0.length && new Set(rs0.map((r) => JSON.stringify(r))).size === 1) {
        after.out[iNew]!.retry = { ...rs0[0]!, ...(rs0[0]!.backoff ? { backoff: { ...rs0[0]!.backoff } } : {}) };
        nova.out = nova.out.map((e) => { const { retry: _r, ...rest } = e; return rest; });
      }
      next.stations.splice(next.stations.indexOf(after) + 1, 0, nova);
      return next;
    }
    nova.out = after.out;
    after.out = [{ to: id, prob: 1 }];
    /*
     * Retries are a policy of the ATTEMPT to hand the job on, and the attempt is made by
     * `after`. A single policy on the outputs stays on after→new and is removed from the new
     * station (it used to move to new→S3: the meaning shifted to someone else's step). Several DIFFERENT
     * policies cannot be reduced to one edge — they stay on the new station's outputs (see addStationRetryNote).
     */
    const outs = nova.out.filter((e) => e.to !== after.id);
    const rs = outs.filter((e) => e.retry !== undefined).map((e) => e.retry!);
    const distinct = new Set(rs.map((r) => JSON.stringify(r)));
    // some outputs have no retries — moving the policy to after→new would extend it to SOMEONE ELSE's flow
    if (distinct.size === 1 && rs.length === outs.length) {
      after.out[0]!.retry = { ...rs[0]!, ...(rs[0]!.backoff ? { backoff: { ...rs[0]!.backoff } } : {}) };
      nova.out = nova.out.map((e) => {
        if (e.retry === undefined || e.to === after.id) return e;
        const { retry: _r, ...rest } = e;
        return rest;
      });
    }
    const i = next.stations.indexOf(after);
    next.stations.splice(i + 1, 0, nova);
  } else {
    /*
     * Before SINK: intercept all edges into the sink — ON TRANSITS AND ON JOINS TOO.
     *
     * The loop used to cover stations only, so the new step was inserted into only
     * PART of the flow. Measured: after insertion a network with a transit reported
     * "<station> is unreachable from the source" and "S1 is unreachable" — and where
     * reachability happened to survive, the step silently applied to only some jobs.
     */
    for (const st of next.stations) {
      for (const e of st.out) if (e.to === SANDBOX_SINK) e.to = id;
      mergeDuplicateEdges(st);
    }
    for (const tr of next.transits ?? []) {
      for (const e of tr.out) if (e.to === SANDBOX_SINK) e.to = id;
    }
    for (const j of next.joins ?? []) {
      for (const e of j.out) if (e.to === SANDBOX_SINK) e.to = id;
    }
    nova.out = [{ to: SANDBOX_SINK, prob: 1 }];
    next.stations.push(nova);
  }
  return next;
}

/**
 * Merge duplicate edges with the same target (summing prob).
 *
 * The key used to be `to` ALONE, and the function rebuilt the whole `out`,
 * losing `classes` — "urgent jobs take this branch" silently became "everyone
 * takes it", without a single error. The key is now the pair (target, who it is
 * open to): merging "0.3 for urgent" with "0.2 for regular" into one 0.5 edge
 * is wrong — these are different routes, not a duplicate.
 */
function mergeDuplicateEdges(holder: { out: SandboxEdge[] }): void {
  /*
   * The retry policy is part of the KEY and is not lost on merge: two edges into the
   * same sink with DIFFERENT maxAttempts are different rules, and their shares must
   * not be summed. Previously the `retry` field was not carried over at all, and merging
   * duplicates silently dropped retries.
   */
  const key = (e: SandboxEdge): string =>
    `${e.to} ${e.classes === undefined ? '*' : [...e.classes].sort().join(',')} ${e.retry === undefined ? '-' : JSON.stringify(e.retry)}`
    // edges with their own per-class shares are not merged (a sum of per-class shares is not a sum of prob)
    + (e.probByClass === undefined ? '' : ` pbc#${holder.out.indexOf(e)}`)
    // edges with time windows are not merged (a sum of shares with different windows is a different route)
    + (e.when === undefined ? '' : ` when#${holder.out.indexOf(e)}`)
    // the tag is part of the key (otherwise merging with an untagged edge would swallow it); consequence edges are not merged
    + (e.tag === undefined ? '' : ` tag=${e.tag}`)
    + (e.probByTag === undefined ? '' : ` pbt#${holder.out.indexOf(e)}`);
  const acc = new Map<string, { edge: SandboxEdge; prob: number; n: number }>();
  for (const e of holder.out) {
    const k = key(e);
    const prev = acc.get(k);
    if (prev) { prev.prob += e.prob; prev.n++; }
    else acc.set(k, { edge: e, prob: e.prob, n: 1 });
  }
  if (acc.size < holder.out.length) {
    holder.out = [...acc.values()].map(({ edge, prob, n }) => ({
      to: edge.to,
      prob,
      ...(edge.classes !== undefined ? { classes: [...edge.classes] } : {}),
      // the rebuild used to lose per-class shares of NON-merged neighbours — the physics changed silently
      ...(edge.probByClass !== undefined ? { probByClass: { ...edge.probByClass } } : {}),
      ...(edge.when !== undefined ? { when: structuredClone(edge.when) } : {}),
      ...(edge.tag !== undefined ? { tag: edge.tag } : {}),
      ...(edge.probByTag !== undefined ? { probByTag: { ...edge.probByTag } } : {}),
      ...(edge.retry !== undefined ? { retry: { ...edge.retry } } : {}),
      // an edge that was not merged keeps its key; a merged one is a new edge with a new key
      ...(n === 1 && edge.key !== undefined ? { key: edge.key } : {}),
    }));
  }
}

/**
 * The effective out-set of a station AS SEEN FROM AN EXTERNAL INPUT: self-loops are dropped,
 * probabilities are renormalised (the flow that leaves the station is split among the
 * remaining targets proportionally). Empty/degenerate → [{SINK, 1}].
 */
function effectiveOut(victim: SandboxStation): SandboxEdge[] {
  const rest = victim.out.filter((e) => e.to !== victim.id && e.prob > 0);
  const sum = rest.reduce((a, e) => a + e.prob, 0);
  if (rest.length === 0 || sum <= 0) return [{ to: SANDBOX_SINK, prob: 1 }];
  // "who it is open to" is part of the route, not decoration: the rebuild must keep it,
  // otherwise removing a neighbouring station silently opens the branch to everyone
  return rest.map((e) => ({
    to: e.to,
    prob: e.prob / sum,
    ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
    // retries on the OUTPUT of the removed station travel on (they used to be lost silently)
    ...(e.retry !== undefined ? { retry: e.retry } : {}),
  }));
}

const retryText = (r: SandboxRetry): string =>
  `${r.maxAttempts} попыт.${r.backoff ? `, пауза ${r.backoff.kind === 'const' ? r.backoff.delay : `${r.backoff.base}×${r.backoff.factor ?? 2}`}` : ''}`;
const sameRetry = (a: SandboxRetry, b: SandboxRetry): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What happens to retry policies when a station is removed — to be shown BEFORE the removal. */
export interface RemoveStationPlan {
  /** carried over to the spliced path, e.g. "S1→S3: 3 attempts (output of S2)" */
  carried: string[];
  /** lost together with the removed station: its self-loops, paths nobody takes */
  lost: string[];
  /** the input and the output have DIFFERENT retries — a human choice is needed */
  conflicts: Array<{ from: string; to: string; incoming: string; outgoing: string }>;
}

export function removeStationPlan(net: SandboxNet, id: string): RemoveStationPlan {
  const plan: RemoveStationPlan = { carried: [], lost: [], conflicts: [] };
  const victim = net.stations.find((s) => s.id === id);
  if (!victim) return plan;
  for (const e of victim.out) {
    if (e.to === id && e.retry !== undefined) plan.lost.push(`${id}→${id}: ${retryText(e.retry)} (петля удаляемой станции)`);
  }
  const out = effectiveOut(victim);
  // the input is not a station: source, transit, join — they hold no retries, so the output's retries are LOST
  const holders: Array<{ who: string; what: string }> = [];
  if (sourceRoute(net) === id) holders.push({ who: 'источник', what: 'у источника повторов нет' });
  for (const tr of net.transits ?? []) if (tr.out.some((e) => e.to === id)) holders.push({ who: tr.id, what: 'у дороги повторов нет' });
  for (const j of net.joins ?? []) if (j.out.some((e) => e.to === id)) holders.push({ who: j.id, what: 'у барьера повторов нет' });
  for (const h of holders) {
    for (const o of out) if (o.retry !== undefined) plan.lost.push(`${h.who}→${o.to}: ${retryText(o.retry)} (выход ${id}→${o.to}; ${h.what})`);
  }
  for (const st of net.stations) {
    if (st.id === id) continue;
    for (const e of st.out) {
      if (e.to !== id) continue;
      for (const o of out) {
        const cls = e.classes === undefined ? o.classes : o.classes === undefined ? e.classes : e.classes.filter((c) => o.classes!.includes(c));
        const dead = cls !== undefined && cls.length === 0;
        const path = `${st.id}→${o.to}`;
        if (dead) {
          for (const [r, who] of [[e.retry, `вход ${st.id}→${id}`], [o.retry, `выход ${id}→${o.to}`]] as const) {
            if (r !== undefined) plan.lost.push(`${path}: ${retryText(r)} (${who}; путём никто не идёт)`);
          }
          continue;
        }
        if (e.retry !== undefined && o.retry !== undefined && !sameRetry(e.retry, o.retry)) {
          plan.conflicts.push({ from: st.id, to: o.to, incoming: retryText(e.retry), outgoing: retryText(o.retry) });
        } else if (e.retry !== undefined || o.retry !== undefined) {
          plan.carried.push(`${path}: ${retryText((e.retry ?? o.retry)!)} (${e.retry !== undefined ? `вход ${st.id}→${id}` : `выход ${id}→${o.to}`})`);
        }
      }
    }
  }
  return plan;
}

/**
 * Why removing the station is forbidden (null — removal is allowed):
 *  - it is the last station (a network without stations is invalid);
 *  - the source points to a station with SEVERAL outputs: source.route is single and
 *    cannot branch — silently taking the first branch would lose the others.
 */
export function removeStationBlockReason(net: SandboxNet, id: string): string | null {
  const victim = net.stations.find((s) => s.id === id);
  if (!victim) return null;
  if (net.stations.length <= 1) return 'последнюю станцию удалить нельзя (сеть без станций невалидна)';
  // splicing "input × output" multiplies the common prob, while per-class shares normalise their own way — no honest recomputation
  const intoVictim = [...net.stations.flatMap((s) => s.out), ...(net.transits ?? []).flatMap((t) => t.out), ...(net.joins ?? []).flatMap((j) => j.out)].filter((e) => e.to === id);
  if ([...victim.out, ...intoVictim].some((e) => e.probByClass !== undefined)) {
    return `у рёбер «${id}» заданы свои доли классов — после склейки они стали бы другими; сначала уберите доли классов у входов и выходов «${id}»`;
  }
  // splicing "input × output" with time windows would yield an intersection of windows — no honest recomputation
  // splicing would lose the tags and the consequences of the path
  if ([...victim.out, ...intoVictim].some((e) => e.tag !== undefined || e.probByTag !== undefined)) {
    return `у рёбер «${id}» есть метки или последствия пропуска шага — после склейки память пути стала бы другой; сначала уберите их у входов и выходов «${id}»`;
  }
  if ([...victim.out, ...intoVictim].some((e) => e.when !== undefined)) {
    return `у рёбер «${id}» заданы окна времени — после склейки маршрут по часам стал бы другим; сначала уберите окна у входов и выходов «${id}»`;
  }
  if (sourceRoute(net) === id && effectiveOut(victim).length > 1) {
    return `источник входит в «${id}», у которой несколько выходов — вход источника один и ветвиться не может; сначала переключи route источника или сведи выходы станции к одному`;
  }
  return null;
}

/** A retry conflict without a human choice — the removal is stopped loudly. */
export function removeStationRetryBlock(net: SandboxNet, id: string, choice?: RetryConflictChoice): string | null {
  const c = removeStationPlan(net, id).conflicts;
  if (c.length === 0 || choice !== undefined) return null;
  return `у пути ${c.map((x) => `${x.from}→${x.to} (вход: ${x.incoming}; выход: ${x.outgoing})`).join('; ')} разные политики повторов — выбери, какую оставить`;
}

/**
 * Remove a station while preserving flow: every incoming edge (p) is replaced by the
 * FULL out-set of the removed station with probabilities multiplied (p × {S3:.5, S4:.5}
 * → two edges p·0.5), duplicates are merged. No branch is lost (previously everything
 * went to the first target, leaving orphans). If the source pointed to it → route goes to its
 * single effective target; several outputs → removal is forbidden
 * (see removeStationBlockReason) — returns unchanged.
 */
function removeStationRaw(net: SandboxNet, id: string, choice?: RetryConflictChoice): SandboxNet {
  const victim = net.stations.find((s) => s.id === id);
  if (!victim) return net;
  if (removeStationBlockReason(net, id) !== null) return net;
  if (removeStationRetryBlock(net, id, choice) !== null) return net;

  const next = cloneNet(net);
  const routeBefore = sourceRoute(next);
  const out = effectiveOut(victim);

  next.stations = next.stations.filter((s) => s.id !== id);

  for (const st of next.stations) {
    const rerouted: SandboxEdge[] = [];
    for (const e of st.out) {
      if (e.to !== id) {
        rerouted.push(e);
        continue;
      }
      /*
       * Input p × out-set of the removed station — probabilities are multiplied.
       *
       * The availability of a spliced path is the INTERSECTION of the availabilities of
       * its halves. An edge "urgent jobs come here" plus an output "regular jobs leave here"
       * gives a path nobody takes, and such an edge is not created at all:
       * otherwise the network would get a dead route indistinguishable from a live one.
       */
      for (const o of out) {
        const cls = e.classes === undefined
          ? o.classes
          : o.classes === undefined
            ? e.classes
            : e.classes.filter((c) => o.classes!.includes(c));
        if (cls !== undefined && cls.length === 0) continue;
        /*
         * Retry policy of the path: if only the input or only the output has one, it travels
         * on (the output retries of the removed station used to be lost silently); if both have
         * the same one, that one; if they differ — a human choice (`choice`); without a choice
         * the removal is stopped above (removeStationRetryBlock).
         */
        const r = e.retry !== undefined && o.retry !== undefined
          ? (choice === 'outgoing' ? o.retry : e.retry)
          : (e.retry ?? o.retry);
        rerouted.push({
          to: o.to,
          prob: e.prob * o.prob,
          ...(cls !== undefined ? { classes: [...cls] } : {}),
          ...(r !== undefined ? { retry: { ...r, ...(r.backoff ? { backoff: { ...r.backoff } } : {}) } } : {}),
        });
      }
    }
    st.out = rerouted;
    mergeDuplicateEdges(st);
  }

  if (routeBefore === id) {
    // the block gate above guarantees exactly one effective target here
    const only = out[0]!.to;
    const stationIds = new Set(next.stations.map((s) => s.id));
    next.source.route = stationIds.has(only) ? only : next.stations[0]!.id;
  } else {
    next.source.route = routeBefore;
  }

  /**
   * Rules that watched the removed station used to be left dangling — and
   * `validateSandbox` declared the network INVALID, blocking the run.
   * The tool broke the model itself, and a human had to repair it.
   * The same principle already applies to skills (`setStationPooled` drops the
   * skills for a station that went back to its own servers).
   */
  if (next.rules !== undefined) {
    // also a rule that adds people to the removed step — otherwise the network is invalid
    next.rules = next.rules.filter((r) => !(r.watch.kind === 'queue' && r.watch.station === id) && r.react?.station !== id);
    if (next.rules.length === 0) delete next.rules;
  }
  /**
   * And the SKILLS for the removed station — the same class of defect: next to the
   * dangling rules, "R1 has a skill for a non-existent station" was left for exactly
   * the same reason. A person left without any skills at all drops out: an empty
   * set is a validation error.
   */
  if (next.resources !== undefined) {
    next.resources = next.resources
      .map((r) => {
        const skills = { ...r.skills };
        delete skills[id];
        return { ...r, skills };
      })
      .filter((r) => Object.keys(r.skills).length > 0);
    if (next.resources.length === 0) delete next.resources;
  }
  /**
   * Edges of TRANSITS and JOINS used to be not rerouted at all. Measured: removing
   * a station behind a delivery leg gave "transit X: edge to a non-existent node Y"
   * and "SINK is unreachable from Z" — the run was blocked, and no error named the
   * cause ("you removed the transit's target"). Meanwhile
   * `removeStationBlockReason` ALLOWED the operation.
   *
   * Rules and skills were already being cleaned — this is the same class of defect,
   * just on other collections: when a node is removed, references to it must be
   * removed EVERYWHERE, not only where someone remembered.
   */
  const rerouteEdges = (edges: SandboxEdge[]): SandboxEdge[] => {
    const next2: SandboxEdge[] = [];
    for (const e of edges) {
      if (e.to !== id) { next2.push(e); continue; }
      // same principle as for stations: input × out-set of the removed station
      for (const o of out) {
        next2.push({
          to: o.to,
          prob: e.prob * o.prob,
          ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
        });
      }
    }
    return next2;
  };
  if (next.transits !== undefined) {
    next.transits = next.transits.map((t) => ({ ...t, out: rerouteEdges(t.out) }));
  }
  if (next.joins !== undefined) {
    next.joins = next.joins.map((j) => ({ ...j, out: rerouteEdges(j.out) }));
  }
  /*
   * And the description of the removed node: a "ghost" in `business` is not caught by
   * validation at all and ends up in the file. The contract with GPI is a MERGE by id, so an
   * orphaned entry would keep a node on the dashboard that does not exist in the model.
   */
  if (next.business !== undefined) {
    const { [id]: _gone, ...rest } = next.business;
    if (Object.keys(rest).length === 0) delete next.business;
    else next.business = rest;
  }
  return next;
}

/* ───────────── positions (drag), branching, bridge from the trainer ───────────── */

export interface XY {
  x: number;
  y: number;
}

/**
 * Positions of ALL graph nodes (SRC, stations, SINK) for React Flow.
 * Auto-layout by topological depth (the same formulas that used to live in
 * SandboxPanel.sandboxLayout) — ONLY for nodes without a saved position;
 * saved (the user's drag) always wins. Auto slots are consumed
 * regardless of saved: the layout of the other nodes does not "move" because
 * one node was dragged. A pure function — testable without a DOM.
 */
/** Default auto-layout step (Constructor). The Designer uses a wider one: its lens nodes are larger. */
export const LAYOUT_STEP: Readonly<XY> = { x: 210, y: 120 };

export function sandboxLayoutPositions(net: SandboxNet, saved: Record<string, XY> = {}, step: Readonly<XY> = LAYOUT_STEP): Record<string, XY> {
  const route = sourceRoute(net);
  // joins take part in the layout on a par with stations — otherwise the branches
  // "hang" without a layer, and the join itself gets no coordinates and is not drawn.
  const forks = net.forks ?? [];
  const joins = net.joins ?? [];
  /*
   * Transits are laid out on a par with stations. A node without coordinates
   * is not drawn at all, and the chain behind it loses its layer — the diagram
   * showed a station leading "nowhere" although in the run the job did travel.
   */
  const transits = net.transits ?? [];
  const ids = new Set([
    ...net.stations.map((s) => s.id),
    ...forks.map((f) => f.id),
    ...joins.map((j) => j.id),
    ...transits.map((t) => t.id),
  ]);
  const succ = new Map<string, string[]>();
  for (const st of net.stations) succ.set(st.id, st.out.map((e) => e.to));
  for (const f of forks) succ.set(f.id, [...f.branches]);
  for (const j of joins) succ.set(j.id, j.out.map((e) => e.to));
  for (const t of transits) succ.set(t.id, t.out.map((e) => e.to));

  const layer = new Map<string, number>();
  if (ids.has(route)) layer.set(route, 0);
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of ids) {
      const l = layer.get(id);
      if (l === undefined) continue;
      for (const to of succ.get(id) ?? []) {
        // back edges (rework) do not deepen the layer — otherwise the BFS would loop forever
        if (ids.has(to) && layer.get(to) === undefined) {
          layer.set(to, l + 1);
          changed = true;
        }
      }
    }
  }
  // detached stations (invalid network) go to layer 0 so that they stay visible.
  // STRICTLY AFTER the BFS fixpoint: inside the while loop this branch fired before
  // the wave reached the station (array order [C,B,A]), and C fell into
  // layer 0 instead of its proper layer along the chain.
  for (const id of ids) {
    if (layer.get(id) === undefined) layer.set(id, 0);
  }
  const maxLayer = Math.max(0, ...[...layer.values()]);
  const perLayer = new Map<number, number>();
  const auto = (l: number): XY => {
    const idx = perLayer.get(l) ?? 0;
    perLayer.set(l, idx + 1);
    return { x: 40 + l * step.x, y: 40 + idx * step.y };
  };

  // null prototype: position keys cannot replace the prototype (prototype pollution);
  // saved is read by OWN keys ONLY (saved['__proto__'] on a plain object
  // would return Object.prototype instead of an XY)
  const savedOf = (id: string): XY | undefined => (Object.hasOwn(saved, id) ? saved[id] : undefined);
  const out: Record<string, XY> = Object.create(null) as Record<string, XY>;
  out[SANDBOX_SRC] = savedOf(SANDBOX_SRC) ?? { x: 40, y: 40 };
  for (const st of net.stations) {
    const a = auto((layer.get(st.id) ?? 0) + 1); // the slot is always consumed — determinism
    out[st.id] = savedOf(st.id) ?? a;
  }
  for (const f of forks) {
    const a = auto((layer.get(f.id) ?? 0) + 1);
    out[f.id] = savedOf(f.id) ?? a;
  }
  for (const j of joins) {
    const a = auto((layer.get(j.id) ?? 0) + 1);
    out[j.id] = savedOf(j.id) ?? a;
  }
  for (const t of transits) {
    const a = auto((layer.get(t.id) ?? 0) + 1);
    out[t.id] = savedOf(t.id) ?? a;
  }
  const aSink = auto(maxLayer + 2);
  out[SANDBOX_SINK] = savedOf(SANDBOX_SINK) ?? aSink;
  /*
   * The dead-letter queue does not consume an auto slot (the panel puts it under the sink), but
   * a position dragged by the player must survive: a node that silently
   * snaps back reads as a broken canvas.
   */
  const savedDlq = savedOf(SANDBOX_DLQ);
  if (savedDlq !== undefined) out[SANDBOX_DLQ] = savedDlq;
  return out;
}

/**
 * "+ branch": a new station IN PARALLEL with the parent. The parent's flow is split
 * 50/50: the parent's former edges × 0.5 + a new edge → the new station (prob 0.5);
 * the new station copies the parent's FORMER out-set as a whole (several targets /
 * a rework loop — as is). Defaults of the new one are as in addStation (mean=1, cv=1, c=1).
 * A valid network stays valid: Σprob = 0.5·Σold + 0.5 = 1.
 */
function addBranchRaw(net: SandboxNet, parentId: string): SandboxNet {
  if (!net.stations.some((s) => s.id === parentId)) return net;
  const next = cloneNet(net);
  const parent = next.stations.find((s) => s.id === parentId)!;
  const id = freshId(next);
  const nova: SandboxStation = {
    id,
    serviceMean: 1,
    serviceCv: 1,
    servers: 1,
    // the parent's former set; the parent's self-loop (S1→S1) in the "parallel
    // copy" must loop on THE COPY ITSELF (S2→S2), not on the parent
    // "who it is open to" travels with the edge — both for the copy and for the parent
    // the retry policy travels with the edge (it used to be lost silently on both);
    // the copy is deep, as in cloneNet: editing the copy's retries does not touch the parent
    out: parent.out.map((e) => ({
      to: e.to === parentId ? id : e.to,
      prob: e.prob,
      ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
      ...(e.probByClass !== undefined ? { probByClass: { ...e.probByClass } } : {}),
      ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
      ...(e.tag !== undefined ? { tag: e.tag } : {}),
      ...(e.probByTag !== undefined ? { probByTag: { ...e.probByTag } } : {}),
      ...(e.retry ? { retry: { ...e.retry, ...(e.retry.backoff ? { backoff: { ...e.retry.backoff } } : {}) } } : {}),
    })),
  };
  parent.out = [
    ...parent.out.map((e) => ({
      to: e.to,
      prob: e.prob * 0.5,
      ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
      // half of the flow of EVERY class goes to the copy — its shares are split the same way as the common one
      ...(e.probByClass !== undefined ? { probByClass: Object.fromEntries(Object.entries(e.probByClass).map(([c, v]) => [c, v * 0.5])) } : {}),
      ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
      ...(e.tag !== undefined ? { tag: e.tag } : {}),
      // half of the tagged flow goes to the copy — their shares are split the same way
      ...(e.probByTag !== undefined ? { probByTag: Object.fromEntries(Object.entries(e.probByTag).map(([c, v]) => [c, v * 0.5])) } : {}),
      ...(e.retry ? { retry: e.retry } : {}),
      // same endpoints — same edge, the key stays (the copy's edges have no keys — they get new ones)
      ...(e.key !== undefined ? { key: e.key } : {}),
    })),
    { to: id, prob: 0.5 },
  ];
  next.stations.splice(next.stations.indexOf(parent) + 1, 0, nova);
  return next;
}

/**
 * Turn one step into PARALLEL branches with a join.
 *
 * The parent stops working itself and becomes a fork: its former work
 * goes to the first branch, the other branches are copies of it, and the parent's output moves
 * to the join. This keeps the main property of the analysis: before and after the edit
 * the system does the same work, so a difference in the result is a difference of the LAYOUT,
 * not a substitution of the task.
 *
 * The branches are deliberately copies, not different times: the lesson ("we wait for the slowest")
 * must be visible on EQUAL branches, where intuition promises a k-fold speed-up.
 * The user will add spread between branches themselves and see the join degrade.
 */
/**
 * Why "parallel + join" is not allowed (null — allowed). The station's output
 * moves to the join, and retries on a join's output are forbidden — previously the model broke itself
 * and the validator complained only after the edit; now the button is blocked in advance, with an explanation.
 */
export function makeParallelBlockReason(net: SandboxNet, stationId: string): string | null {
  const src = net.stations.find((s) => s.id === stationId);
  if (src === undefined) return null;
  if (src.meeting !== undefined) return 'у шага планёрка — сначала сними её, иначе каждая параллельная копия ждала бы своей';
  // the copies would inherit the approval — the job would be approved twice (1.40 per job)
  if (src.approval !== undefined) return 'у шага согласование — сначала сними его, иначе каждая параллельная копия согласовывала бы ещё раз';
  if (hasForkJoin(net)) return 'сборка уже есть: вложенные барьеры не поддержаны — сначала «разобрать сборку»';
  // and the self-loop (rework): on a join it also moves to the join
  const r = src.out.filter((e) => e.retry !== undefined).map((e) => `${stationId}→${e.to}`);
  if (r.length > 0) return `у выхода станции есть повторы (${r.join(', ')}) — после сборки выход переезжает на барьер, а повторы на выходе барьера запрещены; сначала сними повторы или перенеси их на следующий шаг`;
  return null;
}

function makeParallelRaw(net: SandboxNet, stationId: string, k = 2): SandboxNet {
  const src = net.stations.find((s) => s.id === stationId);
  if (src === undefined || k < 2) return net;
  if (makeParallelBlockReason(net, stationId) !== null) return net;
  // nested joins are not supported: one join first, then we talk
  if (hasForkJoin(net)) return net;

  const next = cloneNet(net);
  const parent = next.stations.find((s) => s.id === stationId)!;
  const forkId = `F${stationId}`;
  const joinId = `J${stationId}`;
  if (next.stations.some((s) => s.id === forkId || s.id === joinId)) return net;

  // branches: the station itself + (k-1) copies of it; all of them lead to the join
  const branches: string[] = [parent.id];
  const used = new Set(next.stations.map((s) => s.id));
  for (let i = 1; i < k; i++) {
    let id = `${parent.id}_${i + 1}`;
    while (used.has(id)) id = `${id}'`;
    used.add(id);
    branches.push(id);
    next.stations.push({
      ...parent,
      id,
      label: undefined,
      out: [{ to: joinId, prob: 1 }],
      // its own copy of the dispatch mode — editing one station does not change another
      ...(parent.dispatch !== undefined ? { dispatch: structuredClone(parent.dispatch) } : {}),
    });
    // a copy has the same numbers, hence the same marks (otherwise "not set" and "measured" were lost on the copy)
    for (const f of ['serviceMean', 'serviceCv', 'servers'] as const) {
      const m = next.params?.[`${parent.id}.${f}`];
      if (m !== undefined) next.params = { ...next.params, [`${id}.${f}`]: structuredClone(m) };
    }
  }
  /*
   * The parent's rework loop (`S1 → S1`) used to be moved to the join's output
   * verbatim, so the join handed the assembled parent BACK into a branch, bypassing
   * the fork. Validation was silent, and the engine crashed only on "Run":
   * "the job arrived at the join without passing through a fork".
   *
   * The right addressee of rework after a join is the fork: the job must
   * pass the branches again, not squeeze into one of them midway.
   */
  const parentOut = parent.out.map((e) => (e.to === parent.id ? { ...e, to: forkId } : { ...e }));
  parent.out = [{ to: joinId, prob: 1 }];

  // whoever led to the parent now leads to the fork
  for (const st of next.stations) {
    if (branches.includes(st.id)) continue;
    st.out = st.out.map((e) => (e.to === parent.id ? { ...e, to: forkId } : e));
  }
  /*
   * The source's entry is compared via `sourceRoute`, NOT via the `route` field: in
   * a network without an explicit entry the field is undefined, and the entry is implied
   * to be the first station. Checking the field missed exactly this — the most common —
   * case, and the branches became unreachable from the source.
   */
  if (sourceRoute(net) === parent.id) next.source.route = forkId;

  next.forks = [{ id: forkId, branches }];
  next.joins = [{ id: joinId, out: parentOut }];
  return next;
}

/** Dissolve the join: the join and the fork are removed, the first branch stays. */
function unmakeParallelRaw(net: SandboxNet): SandboxNet {
  if (!hasForkJoin(net)) return net;
  const fork = (net.forks ?? [])[0];
  const join = (net.joins ?? [])[0];
  if (fork === undefined || join === undefined) return net;

  const next = cloneNet(net);
  const keep = fork.branches[0]!;
  const drop = new Set(fork.branches.slice(1));
  next.stations = next.stations.filter((st) => !drop.has(st.id));
  for (const st of next.stations) {
    if (st.id === keep) {
      /*
       * A defect produced by the previous fix: the join's output was copied
       * VERBATIM, and after the rework loop was moved to the fork it contains
       * an edge `→ FS1`. The fork is removed right here, so the network would get
       * a dangling edge to a non-existent node — and the rework loop itself would be
       * silently lost. An edge to the fork means "return to this step", and the step
       * after dissolving is `keep`.
       */
      st.out = join.out.map((e) => (e.to === fork.id ? { ...e, to: keep } : { ...e }));
    } else {
      st.out = st.out.map((e) => (e.to === fork.id ? { ...e, to: keep } : e));
    }
  }
  if (sourceRoute(net) === fork.id) next.source.route = keep;
  delete next.forks;
  delete next.joins;
  /**
   * REFERENCES TO REMOVED BRANCHES: rules, skills and the business description
   * kept pointing to the vanished copies, and the network became INVALID —
   * the run was blocked with "X has a skill for a non-existent station Y_2".
   * The tool broke the model itself.
   *
   * The asymmetry with `removeStation`, which already cleans these, is the same
   * class of defect: when a node is removed, references to it must be removed EVERYWHERE.
   */
  if (next.rules !== undefined) {
    next.rules = next.rules.filter((r) => !(r.watch.kind === 'queue' && drop.has(r.watch.station))
      && !(r.react !== undefined && drop.has(r.react.station)));
    if (next.rules.length === 0) delete next.rules;
  }
  if (next.resources !== undefined) {
    next.resources = next.resources
      .map((r) => {
        const skills = { ...r.skills };
        for (const id of drop) delete skills[id];
        return { ...r, skills };
      })
      .filter((r) => Object.keys(r.skills).length > 0);
    if (next.resources.length === 0) delete next.resources;
  }
  if (next.business !== undefined) {
    const kept = Object.fromEntries(Object.entries(next.business).filter(([id]) => !drop.has(id)));
    if (Object.keys(kept).length === 0) delete next.business;
    else next.business = kept;
  }
  return next;
}

/**
 * Bridge trainer → constructor: Task + the player's actual solution (Config) →
 * SandboxNet. λ/cv come from task.demand, route from task.source.route.
 * The sink convention is as in solver/build-network: any out.to that is NOT a station
 * id (in curated tasks it is 'OUT') is a sink; here it maps to SANDBOX_SINK
 * (the sandbox has exactly one sink). The task's buffer → the station's inputCap (the value from
 * config.buffer, default buffer.min); a station without a buffer has no cap (∞).
 */
export function taskToSandboxNet(task: Task, config: Config): SandboxNet {
  const transits = task.transits ?? [];
  const forks = task.forks ?? [];
  const joins = task.joins ?? [];
  /**
   * The transfer used to read ONLY `task.stations`. Transits, forks, joins
   * and retries vanished in the constructor, and edges to them were silently
   * rewired to the sink (`stationIds.has(e.to) ? … : SINK`) — i.e. the job
   * left the system on entry. The player diagnosed ONE network and submitted
   * ANOTHER: submission goes through `buildNetwork`, which reads all node kinds.
   * In `t1-transit-leadtime` the whole point of the task is the share of cycle time
   * spent in transit, which was not on the screen at all.
   *
   * The set of "known" targets must match `buildNetwork` (solver), otherwise
   * the divergence will come back quietly. An equivalence test in
   * `sandbox-task-transfer.test.ts`.
   */
  const knownIds = new Set<string>([
    ...task.stations.map((s) => s.id),
    ...transits.map((t) => t.id),
    ...forks.map((f) => f.id),
    ...joins.map((j) => j.id),
  ]);
  /*
   * A task node with a reserved id is valid for validateTask, but in the
   * constructor it gave an eternal "id is reserved" with no way out —
   * so we rename it ('SINK' → 'SINK_1') and rewrite edges/route.
   *
   * THREE names are reserved, not two: SRC, SINK and DLQ (see the constants above).
   * DLQ was once forgotten, and a station with that name together with retries gave
   * TWO `DLQ` nodes in one network — the station and the dead-letter queue that
   * `toNetworkCfg` adds itself; the engine crashed on the duplicate. Before retries were
   * transferred the failure was unreachable, i.e. the transfer itself introduced it.
   *
   * THE FORBIDDEN NAMES ARE NOT THREE BUT NINETEEN. Besides
   * SRC/SINK/DLQ the constructor forbids 16 built-in JS object names
   * (`FORBIDDEN_IDS`: `__proto__`, `constructor`, `prototype`, `toString`, …),
   * while `validateTask` lets them through — and tasks are written by an LLM, not a human.
   * MEASURED ON CLEAN CODE: a task with a station "constructor" passes
   * `validateTask` with empty issues, is NOT renamed, and `validateSandbox`
   * answers that the id "constructor" is forbidden — the same eternal dead end
   * that renaming was introduced for, only on another set of names
   * (also reproduced for `__proto__`, `toString`, `hasOwnProperty`).
   *
   * So the "must rename" set is one for both bans: the reserved network nodes and
   * the forbidden built-in names. Splitting them into two lists means forgetting one again.
   */
  const needsRename = (id: string): boolean =>
    id === SANDBOX_SINK || id === SANDBOX_SRC || id === SANDBOX_DLQ || FORBIDDEN_IDS.has(id);
  const rename = new Map<string, string>();
  for (const id of knownIds) {
    if (!needsRename(id)) continue;
    let k = 1;
    while (knownIds.has(`${id}_${k}`)) k++;
    rename.set(id, `${id}_${k}`);
  }
  const mapId = (id: string): string => rename.get(id) ?? id;

  /**
   * Task edge → constructor edge. A target that is not among the nodes is the
   * task's external sink (`buildNetwork` treats it the same way).
   *
   * Retries are transferred AS A FACT: in a task every edge has its own named
   * dead-letter queue, in the constructor there is one per network (`SANDBOX_DLQ`, see
   * `toNetworkCfg`). The name is not transferred; the physics "attempts exhausted — dropped out"
   * is. Without it, editing capacity in the constructor would not show the growth
   * of losses that a task with retries is written for.
   */
  const edgeOf = (
    e: { to: string; prob: number; retry?: { maxAttempts: number; backoffMean: number; dlq: string } },
    /*
     * The engine executes retries ONLY on station edges: on the output of a transit or a
     * join `toNetworkCfg` does not pass them on, and `validateSandbox` explicitly calls it
     * an error. Putting the field there would be self-deception: the network would look built with
     * retries but be computed without them, and the screen would show plausible but
     * wrong numbers.
     */
    allowRetry = true,
  ): SandboxEdge => {
    const out: SandboxEdge = { to: knownIds.has(e.to) ? mapId(e.to) : SANDBOX_SINK, prob: e.prob };
    if (e.retry && allowRetry) {
      const r: SandboxRetry = { maxAttempts: e.retry.maxAttempts };
      if (e.retry.backoffMean > 0) r.backoff = { kind: 'const', delay: e.retry.backoffMean };
      out.retry = r;
    }
    return out;
  };

  const stations: SandboxStation[] = task.stations.map((st) => {
    const s: SandboxStation = {
      id: mapId(st.id),
      // config.* stay keyed by the ORIGINAL task id
      serviceMean: st.serviceMean,
      serviceCv: st.serviceCv,
      servers: config.servers[st.id] ?? st.servers.min,
      out: st.out.map((e) => edgeOf(e)),
    };
    if (rename.has(st.id)) s.label = `${st.id} (из задачи)`;
    if (st.buffer) s.inputCap = config.buffer[st.id] ?? st.buffer.min;
    mergeDuplicateEdges(s); // two different "external" sinks of the task would merge into one SINK
    return s;
  });

  const net: SandboxNet = {
    source: { lambda: task.demand.lambda, cv: task.demand.cv, route: mapId(task.source.route) },
    stations,
  };
  // conditional fields: a network without transits/joins must stay bit-for-bit the same
  if (transits.length > 0) {
    net.transits = transits.map((tr) => {
      const t: SandboxTransit = { id: mapId(tr.id), meanTime: tr.meanTime, cv: tr.cv, out: tr.out.map((e) => edgeOf(e, false)) };
      if (rename.has(tr.id)) t.label = `${tr.id} (из задачи)`;
      mergeDuplicateEdges(t);
      return t;
    });
  }
  if (forks.length > 0) {
    net.forks = forks.map((f) => {
      const node: SandboxFork = { id: mapId(f.id), branches: f.branches.map(mapId) };
      if (rename.has(f.id)) node.label = `${f.id} (из задачи)`;
      return node;
    });
  }
  if (joins.length > 0) {
    net.joins = joins.map((j) => {
      const node: SandboxJoin = { id: mapId(j.id), out: j.out.map((e) => edgeOf(e, false)) };
      if (j.require !== undefined) node.require = j.require;
      if (rename.has(j.id)) node.label = `${j.id} (из задачи)`;
      mergeDuplicateEdges(node);
      return node;
    });
  }
  // edge keys are issued by the store on load (`withNet`) — deterministically:
  // the same task yields the same keys
  return net;
}

/** Metric format for the UI: NaN → '—' (no data), ±Infinity → '∞'. */
export function fmtMetric(x: number, digits = 2): string {
  if (Number.isNaN(x)) return '—';
  if (!Number.isFinite(x)) return '∞';
  return x.toFixed(digits);
}

/* ───────────────────────── presets ───────────────────────── */

export interface SandboxPreset {
  id: string;
  label: string;
  make: () => SandboxNet;
}

/** Ready-made starter networks. Deterministic node ids; each is valid (covered by a test). */
export const SANDBOX_PRESETS: readonly SandboxPreset[] = [
  {
    id: 'preset-tandem3',
    label: 'Тандем×3',
    make: () => ({
      source: { lambda: 0.75, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
        { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    }),
  },
  {
    id: 'preset-split-5050',
    label: 'Сплит 50/50',
    make: () => ({
      source: { lambda: 0.8, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.5 }, { to: 'S3', prob: 0.5 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    }),
  },
  {
    id: 'preset-rework-20',
    label: 'Rework 20%',
    make: () => ({
      source: { lambda: 0.6, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
      ],
    }),
  },
  {
    // Stand "n8n → external API with a rate limit". Retries WITHOUT a pause: all attempts
    // burn at the same instant, and jobs pour into the DLQ. The cure is backoff
    // with jitter on the GATE→API edge — the comparison is the lesson.
    id: 'preset-retry-storm',
    label: 'Retry storm →DLQ',
    make: () => ({
      source: { lambda: 0.9, cv: 1 },
      stations: [
        {
          id: 'GATE', label: 'Приём (n8n)', serviceMean: 0.2, serviceCv: 1, servers: 2,
          out: [{ to: 'API', prob: 1, retry: { maxAttempts: 4 } }],
        },
        {
          id: 'API', label: 'Внешний API', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 2,
          out: [{ to: SANDBOX_SINK, prob: 1 }],
        },
      ],
    }),
  },
  {
    id: 'preset-pool-mm3',
    label: 'Пул M/M/3',
    make: () => ({
      source: { lambda: 2.4, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    }),
  },
];

/**
 * Honesty diagnosis codes — ONE list for the whole file.
 *
 * Kept in sync with `Diagnosis['code']` (packages/analytic). A diverged list is
 * a diagnosis the tool emits but cannot read back.
 */
const DIAGNOSIS_CODES = ['nonstationary', 'bursty', 'censored', 'thin', 'autocorrelated'] as const;

/* ─────────────────── JSON export/import ─────────────────── */

/**
 * Format marker. Kept in constants so that export and the import check
 * cannot diverge: a diverged pair is a file the tool wrote itself
 * and then rejected itself.
 */
export const SANDBOX_EXPORT_KIND = 'ops-architect/sandbox-net';
export const SANDBOX_EXPORT_VERSION = 1;

export interface SandboxExport {
  kind: typeof SANDBOX_EXPORT_KIND;
  version: typeof SANDBOX_EXPORT_VERSION;
  net: SandboxNet;
  positions: Record<string, XY>;
  /** "People" layer (private reference case): family/criticality of a step and the "service" flag of a person — see `PeopleFields`. */
  people?: PeopleExport;
}

/**
 * Fields of the "People" layer that travel in the scene file (logic/layers/people.ts): for a station — `family` (a family of similar
 * processes: switching inside it is not penalised) and `critical`; for a pool person — `service` (a service account).
 */
export interface PeopleFields { family?: string; critical?: boolean; service?: boolean }
/** network station/person id → fields. */
export type PeopleExport = Record<string, PeopleFields>;
/** Length limit of a "family" — shared by the UI field and the import. */
export const PEOPLE_FAMILY_MAX = 60;
const STATION_PEOPLE_FIELDS = ['family', 'critical'] as const;
const PERSON_PEOPLE_FIELDS = ['service'] as const;

/**
 * Checks the scene's "People" against the network: only ids of the network's stations/people, only their fields; family is a string ≤ 60
 * that does not look like a secret; critical/service are booleans. Bad entries are dropped and named (the value never goes into the warning).
 */
export function cleanPeople(raw: unknown, net: SandboxNet): { people: PeopleExport; warnings: string[] } {
  const people: PeopleExport = {};
  const warnings: string[] = [];
  if (raw === undefined) return { people, warnings };
  if (!isObj(raw)) return { people, warnings: ['«Люди»: ожидался объект { id: поля } — отброшено'] };
  const stations = new Set(net.stations.map((s) => s.id));
  const persons = new Set((net.resources ?? []).map((r) => r.id));
  const name = (s: string): string => (looksLikeSecret(s) === null ? `«${s}»` : '(имя скрыто)');
  for (const [id, fields] of Object.entries(raw)) {
    const allowed: readonly string[] = [
      ...(stations.has(id) ? STATION_PEOPLE_FIELDS : []),
      ...(persons.has(id) ? PERSON_PEOPLE_FIELDS : []),
    ];
    if (allowed.length === 0) { warnings.push(`«Люди»: ${name(id)} — нет такого шага или человека в сети, отброшено`); continue; }
    // one id for both a step and a person — whose field it is cannot be told (they share the layer values)
    if (stations.has(id) && persons.has(id)) { warnings.push(`«Люди»: ${name(id)} — это id и шаг, и человек сети, отброшено`); continue; }
    if (!isObj(fields)) { warnings.push(`«Люди»: ${name(id)} — ожидался объект полей, отброшено`); continue; }
    const clean: PeopleFields = {};
    for (const [f, v] of Object.entries(fields)) {
      if (!allowed.includes(f)) { warnings.push(`«Люди»: ${name(id)}.${name(f)} — поле не для ${stations.has(id) ? 'шага' : 'человека'}, отброшено`); continue; }
      if (f === 'family') {
        if (typeof v !== 'string') { warnings.push(`«Люди»: ${name(id)}.family — семья процесса только текст, отброшено`); continue; }
        // the length is checked after trimming (the UI field trims the same way); empty means a cleared family, not an entry
        const t = v.trim();
        if (t.length > PEOPLE_FAMILY_MAX) { warnings.push(`«Люди»: ${name(id)}.family — длиннее ${PEOPLE_FAMILY_MAX} символов, отброшено`); continue; }
        if (looksLikeSecret(t) !== null) { warnings.push(`«Люди»: ${name(id)}.family — похоже на секрет, отброшено (значение не показано)`); continue; }
        if (t !== '') clean.family = t;
        continue;
      }
      if (typeof v !== 'boolean') { warnings.push(`«Люди»: ${name(id)}.${f} — только да/нет, отброшено`); continue; }
      // `false` is a cleared checkbox (the UI writes it so that undoing someone else's edit does not resurrect it) — not an entry
      if (!v) continue;
      if (f === 'critical') clean.critical = true; else clean.service = true;
    }
    if (Object.keys(clean).length > 0) people[id] = clean;
  }
  return { people, warnings };
}

/**
 * Serialises {net, positions} to JSON (for a textarea/clipboard). `people` — the "People" layer values of the current system;
 * only what passes `cleanPeople` goes into the file (we do not write a file the import itself would reject); empty — no field.
 */
export function exportSandbox(net: SandboxNet, positions: Record<string, XY> = {}, people?: PeopleExport): string {
  const payload: SandboxExport = { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions };
  if (people !== undefined) {
    const clean = cleanPeople(people, net).people;
    if (Object.keys(clean).length > 0) payload.people = clean;
  }
  return JSON.stringify(payload, null, 2);
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Spread shape from a file — an allow-list; garbage fails loudly (otherwise a lognormal silently replaces a gamma). */
function readShape(x: unknown, where: string): DistShape | undefined {
  if (x === undefined || x === null) return undefined;
  if (typeof x === 'string' && (DIST_SHAPES as readonly string[]).includes(x)) return x as DistShape;
  throw new Error(`${where}: форма разброса «${String(x)}» — нужна ${DIST_SHAPES.join(', ')}`);
}
/**
 * Points of an empirical shape from a file — pairs of finite numbers; the semantic check (q from 0 to 1, x non-decreasing)
 * lives in `validateSandbox`, so that a bad file opens with a reason on the step instead of failing as a whole. Not an array of pairs — rejected.
 */
function readQuantiles(x: unknown, where: string): Array<[number, number]> | undefined {
  if (x === undefined || x === null) return undefined;
  const bad = (): never => { throw new Error(`${where}: точки формы — массив пар [q, x] из конечных чисел`); };
  if (!Array.isArray(x)) return bad();
  return x.map((pt) => (Array.isArray(pt) && pt.length === 2 && asNum(pt[0]) !== undefined && asNum(pt[1]) !== undefined ? [pt[0] as number, pt[1] as number] as [number, number] : bad()));
}
const asNum = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

/**
 * Arrivals by appointment from a file. Parsing is STRUCTURAL and loud (a broken value rejects the import with a reason
 * instead of silently losing the field); the meaning (increasing quantiles, the measurement step is a station) is checked by
 * `validateSandbox` with the same function the engine uses.
 */
function parseAppointment(raw: unknown, where: string): SandboxAppointment {
  if (!isObj(raw)) throw new Error(`${where}: ожидался объект { lateness, measureAt?, thresholds? }`);
  const lr = raw['lateness'];
  if (!isObj(lr) || typeof lr['kind'] !== 'string') throw new Error(`${where}.lateness: ожидалось распределение сдвига { kind, … }`);
  const num = (k: string): number => {
    const v = lr[k];
    if (typeof v !== 'number') throw new Error(`${where}.lateness.${k}: ожидалось число`);
    return v;
  };
  let lateness: ShiftDist;
  switch (lr['kind']) {
    case 'deterministic': lateness = { kind: 'deterministic', mean: num('mean') }; break;
    case 'exponential': lateness = { kind: 'exponential', mean: num('mean') }; break;
    case 'lognormal': lateness = { kind: 'lognormal', mean: num('mean'), cv: num('cv') }; break;
    case 'empirical': {
      const pts = lr['points'];
      if (!Array.isArray(pts) || pts.some((p) => !Array.isArray(p) || p.length !== 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number')) {
        throw new Error(`${where}.lateness.points: ожидался список пар чисел [q, x]`);
      }
      lateness = { kind: 'empirical', points: (pts as Array<[number, number]>).map(([q, x]) => [q, x]) };
      break;
    }
    default: throw new Error(`${where}.lateness.kind: неизвестный вид «${String(lr['kind'])}» (deterministic | exponential | lognormal | empirical)`);
  }
  let measureAt: AppointmentCfg['measureAt'];
  if (raw['measureAt'] !== undefined) {
    const m = raw['measureAt'];
    if (!isObj(m) || typeof m['station'] !== 'string' || (m['at'] !== 'start' && m['at'] !== 'end')) {
      throw new Error(`${where}.measureAt: ожидалось { station: id шага, at: 'start' | 'end' }`);
    }
    measureAt = { station: m['station'], at: m['at'] };
  }
  let thresholds: number[] | undefined;
  if (raw['thresholds'] !== undefined) {
    const t = raw['thresholds'];
    if (!Array.isArray(t) || t.some((x) => typeof x !== 'number')) throw new Error(`${where}.thresholds: ожидался список чисел`);
    thresholds = [...(t as number[])];
  }
  // the client's calibratable shift/stretch — structural check (a number); the meaning (> 0, kind of shift) is checked by `validateSandbox`
  const late: { lateShift?: number; lateScale?: number } = {};
  for (const k of ['lateShift', 'lateScale'] as const) {
    if (raw[k] === undefined) continue;
    if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) throw new Error(`${where}.${k}: ожидалось конечное число`);
    late[k] = raw[k];
  }
  return { lateness, ...(measureAt !== undefined ? { measureAt } : {}), ...(thresholds !== undefined ? { thresholds } : {}), ...late };
}

/**
 * Provenance goes through the same allow-list as everything else.
 *
 * It must not be lost silently, for the same reason the retry policy was added to
 * the list: after a round trip through JSON the network would look "the same", but
 * the claims about its accuracy would differ — the intervals would vanish, and the decision
 * artifact would stop showing the risk. Broken provenance is an error, not a reason
 * to continue quietly without it.
 */
function parseEstimate(x: unknown, what: string): Estimate {
  if (!isObj(x)) throw new Error(`provenance.${what}: ожидался объект {value, ci, n}`);
  const value = asNum(x['value']);
  const n = asNum(x['n']);
  const ciRaw = x['ci'];
  if (value === undefined || n === undefined || !isObj(ciRaw)) {
    throw new Error(`provenance.${what}: нужны числа value, n и объект ci {lo, hi}`);
  }
  // ±∞ at an interval bound is a legitimate outcome (Garwood at a zero count), so
  // the check here is softer than asNum: only NaN and non-numbers are forbidden
  const num = (v: unknown): number => (typeof v === 'number' && !Number.isNaN(v) ? v : NaN);
  const lo = num(ciRaw['lo']);
  const hi = num(ciRaw['hi']);
  if (Number.isNaN(lo) || Number.isNaN(hi)) throw new Error(`provenance.${what}.ci: lo и hi должны быть числами`);
  return { value, ci: { lo, hi }, n };
}

/** Log split from a file; a broken one is an error (soft mode: a warning, the field is dropped) */
function parseLogSplit(raw: unknown): SandboxLogSplit | undefined {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) throw new Error('logSplit должен быть объектом');
  const holdout = asNum(raw['holdout']); const cut = asNum(raw['cut']);
  const trainCases = asNum(raw['trainCases']); const testCases = asNum(raw['testCases']);
  if (holdout === undefined || cut === undefined || trainCases === undefined || testCases === undefined || typeof raw['iso'] !== 'boolean') {
    throw new Error('logSplit: нужны числа holdout, cut, trainCases, testCases и iso (да/нет)');
  }
  return { holdout, cut, iso: raw['iso'], ...(typeof raw['unit'] === 'string' ? { unit: raw['unit'] } : {}), trainCases, testCases, label: typeof raw['label'] === 'string' ? raw['label'] : String(cut) };
}

function parseProvenance(raw: unknown): SandboxProvenance | undefined {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) throw new Error('provenance должен быть объектом (или отсутствовать)');
  if (raw['kind'] !== 'log-import') throw new Error("provenance.kind должен быть 'log-import'");
  const records = asNum(raw['records']);
  const winRaw = raw['window'];
  if (records === undefined || !isObj(winRaw)) throw new Error('provenance: нужны records (число) и window {from, to}');
  const from = asNum(winRaw['from']);
  const to = asNum(winRaw['to']);
  if (from === undefined || to === undefined) throw new Error('provenance.window: from и to должны быть числами');
  const stRaw = raw['stations'];
  if (!Array.isArray(stRaw)) throw new Error('provenance.stations должен быть массивом');
  const stations: StationProvenance[] = stRaw.map((s, i) => {
    if (!isObj(s) || typeof s['id'] !== 'string' || typeof s['logNode'] !== 'string') {
      throw new Error(`provenance.stations[${i}]: нужны строковые id и logNode`);
    }
    const recs = asNum(s['records']);
    if (recs === undefined) throw new Error(`provenance.stations[${i}].records должен быть числом`);
    const out: StationProvenance = { id: s['id'], logNode: s['logNode'], records: recs };
    if (s['serviceMean'] !== undefined) out.serviceMean = parseEstimate(s['serviceMean'], `stations[${i}].serviceMean`);
    if (s['serviceCv'] !== undefined) out.serviceCv = parseEstimate(s['serviceCv'], `stations[${i}].serviceCv`);
    if (s['arrivalCv'] !== undefined) out.arrivalCv = parseEstimate(s['arrivalCv'], `stations[${i}].arrivalCv`);
    if (s['lambda'] !== undefined) {
      const base = parseEstimate(s['lambda'], `stations[${i}].lambda`);
      const lamRaw = s['lambda'] as Record<string, unknown>;
      const win = asNum(lamRaw['window']);
      if (win === undefined) throw new Error(`provenance.stations[${i}].lambda.window должен быть числом`);
      out.lambda = { ...base, window: win, windowGiven: lamRaw['windowGiven'] === true };
    }
    const conc = asNum(s['observedConcurrency']);
    if (conc !== undefined) out.observedConcurrency = conc;
    return out;
  });
  const assumptions = Array.isArray(raw['assumptions'])
    ? raw['assumptions'].filter((a): a is string => typeof a === 'string')
    : [];
  /**
   * THE CODE LIST USED TO LAG BEHIND THE TYPE.
   *
   * `Diagnosis.code` has `autocorrelated` (set by `checkAutocorrelation`
   * with level `stop`), but it was missing here — the diagnosis SILENTLY vanished when
   * a file was loaded. Measured: [autocorrelated, thin] before the round trip, [thin] after. The decision
   * artifact builds its stop header from exactly these diagnoses, i.e. after a file
   * exchange the tool stopped saying "the data cannot be trusted".
   *
   * Also, `flatMap(... return [])` SWALLOWED broken entries against the rule "broken
   * provenance is an error": a case with `message: 42` did not throw and left [].
   */
  const diagRaw = Array.isArray(raw['diagnoses']) ? raw['diagnoses'] : [];
  const diagnoses: Diagnosis[] = diagRaw.map((d, i) => {
    if (!isObj(d) || typeof d['message'] !== 'string') {
      throw new Error(`provenance.diagnoses[${i}]: нужен объект с текстовым message`);
    }
    const level = d['level'];
    if (level !== 'ok' && level !== 'warn' && level !== 'stop') {
      throw new Error(`provenance.diagnoses[${i}]: level должен быть ok/warn/stop`);
    }
    const code = d['code'];
    if (typeof code !== 'string' || !(DIAGNOSIS_CODES as readonly string[]).includes(code)) {
      throw new Error(
        `provenance.diagnoses[${i}]: неизвестный код «${String(code)}» `
        + `(известны: ${DIAGNOSIS_CODES.join(', ')})`,
      );
    }
    return {
      code: code as Diagnosis['code'],
      level,
      message: d['message'],
      detail: asNum(d['detail']) ?? 0,
    };
  });
  return { kind: 'log-import', records, window: { from, to }, stations, assumptions, diagnoses };
}

/**
 * JSON import: parse + rebuild from known fields ONLY (foreign fields/prototypes
 * are dropped, no eval) + MANDATORY validateSandbox. Broken or
 * foreign JSON → an Error with a clear text (not a crash). Accepts both the
 * SandboxExport wrapper and a bare SandboxNet.
 */
/**
 * λ(t) profile from JSON. Silently returning undefined for something "profile-like but
 * broken" is not allowed — that is exactly a silent loss; so garbage = error.
 */
function parseRateProfile(raw: unknown): RateProfile | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object') throw new Error('source.profile должен быть объектом');
  const o = raw as Record<string, unknown>;
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (o['kind'] === 'sinusoid') {
    const base = num(o['base']);
    const amp = num(o['amp']);
    const period = num(o['period']);
    if (base === undefined || amp === undefined || period === undefined) {
      throw new Error('source.profile (sinusoid): нужны числа base, amp, period');
    }
    /*
     * `phase` used to be not read, and after a round trip
     * through a file THE DEMAND PEAK SHIFTED IN TIME — the network "looked the same".
     * Measured: {phase: 1.7} → a profile without phase on output.
     */
    const phase = num(o['phase']);
    return { kind: 'sinusoid', base, amp, period, ...(phase !== undefined ? { phase } : {}) };
  }
  if (o['kind'] === 'piecewise') {
    const stepsRaw = o['steps'];
    if (!Array.isArray(stepsRaw)) throw new Error('source.profile (piecewise): нет массива steps');
    const steps = stepsRaw.map((x, i) => {
      if (typeof x !== 'object' || x === null) throw new Error(`source.profile.steps[${i}] не объект`);
      const e = x as Record<string, unknown>;
      const until = num(e['until']);
      const rate = num(e['rate']);
      if (until === undefined || rate === undefined) {
        throw new Error(`source.profile.steps[${i}]: нужны числа until и rate`);
      }
      return { until, rate };
    });
    const after = o['after'] === 'repeat' || o['after'] === 'hold' ? o['after'] : undefined;
    return { kind: 'piecewise', steps, ...(after !== undefined ? { after } : {}) };
  }
  throw new Error("source.profile.kind должен быть 'piecewise' или 'sinusoid'");
}

/** Forks from JSON. */
function parseForks(raw: unknown): SandboxFork[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('net.forks должен быть массивом');
  return raw.map((x, i) => {
    if (typeof x !== 'object' || x === null) throw new Error(`forks[${i}] не объект`);
    const o = x as Record<string, unknown>;
    const id = o['id'];
    const branches = o['branches'];
    if (typeof id !== 'string' || !Array.isArray(branches) || !branches.every((b) => typeof b === 'string')) {
      throw new Error(`forks[${i}]: нужны id (строка) и branches (массив строк)`);
    }
    const f: SandboxFork = { id, branches: branches as string[] };
    if (typeof o['label'] === 'string') f.label = o['label'];
    return f;
  });
}

/** Joins from JSON (output edges as for stations, but without a retry policy). */
/**
 * TRANSIT PARSER. It used to be missing, which broke the "save → load" round trip:
 * `exportSandbox` writes the whole network, while the import knew nothing about `transits`, so
 * a network with a delivery leg did not load at all.
 *
 * Measured before the fix: the export contains "ROAD", the import fails in a cascade —
 * "edge to a non-existent node ROAD", "S2 is unreachable from the source",
 * "SINK is unreachable from S1". The user sees three topology errors and none
 * naming the real cause.
 *
 * Parsing is by ALLOW-LIST, as for stations and joins: a silently skipped field
 * is a silent data loss, and in this file that has already cost defects twice
 * (the λ(t) profile, the retry policy).
 */
/**
 * Parses the business description. By allow-list, like everything else: a silently skipped
 * field is a silent loss, and here what is lost is not a number but the MEANING of a node, and it cannot
 * be noticed on the map (GPI substitutes a placeholder).
 */
function parseBusiness(
  raw: unknown,
  isObjFn: (v: unknown) => v is Record<string, unknown>,
): Record<string, BusinessInfo> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObjFn(raw)) throw new Error('net.business должен быть объектом «id узла → описание»');
  const out: Record<string, BusinessInfo> = {};
  for (const [id, v] of Object.entries(raw)) {
    if (!isObjFn(v)) throw new Error(`business["${id}"]: ожидался объект описания`);
    const info: BusinessInfo = {};
    for (const key of ['title', 'branch', 'outcome', 'deliverable', 'acceptance'] as const) {
      const val = v[key];
      if (val === undefined) continue;
      if (typeof val !== 'string') throw new Error(`business["${id}"].${key}: ожидалась строка`);
      info[key] = val;
    }
    if (v['clientVisible'] !== undefined) {
      if (typeof v['clientVisible'] !== 'boolean') {
        throw new Error(`business["${id}"].clientVisible: ожидалось true/false`);
      }
      info.clientVisible = v['clientVisible'];
    }
    /*
     * `manual` is in the ALLOW-LIST. A recurring defect in this project: a field forgotten in import
     * parsing VANISHES SILENTLY on a round trip through the tool's own file, and a network that
     * "looks the same" stops exporting manual hours — i.e. the main argument for
     * automation disappears without a single message.
     */
    if (v['manual'] !== undefined) {
      if (typeof v['manual'] !== 'boolean') {
        throw new Error(`business["${id}"].manual: ожидалось true/false`);
      }
      info.manual = v['manual'];
    }
    // prior labels are in the allow-list (otherwise they vanish silently on a round trip through a file, like `manual`)
    if (v['stepType'] !== undefined) {
      if (typeof v['stepType'] !== 'string') throw new Error(`business["${id}"].stepType: ожидалась строка`);
      info.stepType = v['stepType'];
    }
    if (v['routeTypes'] !== undefined) {
      const rt = v['routeTypes'];
      if (!isObjFn(rt) || Object.values(rt).some((x) => typeof x !== 'string')) throw new Error(`business["${id}"].routeTypes: ожидался объект «id цели → тип»`);
      info.routeTypes = { ...(rt as Record<string, string>) };
    }
    out[id] = info;
  }
  return out;
}

/**
 * The edge key is in the import allow-list; garbage instead of a key is a loud
 * error (a silent reset would give the edge a new key, and its values would be orphaned).
 */
/** The tag and the consequences of the path — by allow-list; garbage fails loudly. */
function readTag(e: Record<string, unknown>, where: string): { tag?: string; probByTag?: Record<string, number> } {
  const out: { tag?: string; probByTag?: Record<string, number> } = {};
  const t = e['tag'];
  if (t !== undefined && t !== null) {
    if (typeof t !== 'string') throw new Error(`${where}.tag должен быть строкой`);
    out.tag = t;
  }
  const p = e['probByTag'];
  if (p !== undefined && p !== null) {
    if (!isObj(p)) throw new Error(`${where}.probByTag должен быть объектом «метка → доля»`);
    out.probByTag = {};
    for (const [k, v] of Object.entries(p)) {
      if (typeof v !== 'number') throw new Error(`${where}.probByTag["${k}"] должен быть числом`);
      out.probByTag[k] = v;
    }
  }
  return out;
}

/** Time windows — by allow-list; the shape is checked here, the meaning (cycle, gaps) by validation. */
function readWhen(e: Record<string, unknown>, where: string): { when?: TimeWindows } {
  const raw = e['when'];
  if (raw === undefined || raw === null) return {};
  const period = isObj(raw) ? asNum(raw['period']) : undefined;
  const wins = isObj(raw) ? raw['windows'] : undefined;
  if (period === undefined || !Array.isArray(wins) || !wins.every((w) => Array.isArray(w) && w.length === 2 && w.every((x) => typeof x === 'number'))) {
    throw new Error(`${where}.when — нужно {period: число, windows: [[с, до], …]}`);
  }
  return { when: { period, windows: (wins as Array<[number, number]>).map(([a, b]) => [a, b]) } };
}

/** A class's own share of an edge — by allow-list; garbage fails loudly (otherwise the import would silently return the "common share"). */
function readProbByClass(e: Record<string, unknown>, where: string): { probByClass?: Record<string, number> } {
  const raw = e['probByClass'];
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}.probByClass должен быть объектом «класс → доля»`);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number') throw new Error(`${where}.probByClass["${k}"] должен быть числом`);
    out[k] = v;
  }
  return { probByClass: out };
}

function readEdgeKey(e: Record<string, unknown>, where: string): { key?: string } {
  const k = e['key'];
  if (k === undefined || k === null) return {};
  // only the form `e<n>`: a foreign string ("src-S1", "S1-br0") would collide with the id of another canvas edge
  if (typeof k !== 'string' || !/^e[1-9][0-9]*$/.test(k)) throw new Error(`${where}.key должен иметь вид e<номер>`);
  return { key: k };
}

/** Passport of an external party from a file — allow-list; garbage fails loudly. */
function readExternal(raw: unknown, where: string): { external?: ExternalParty } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where}.external — ожидался объект`);
  const o = raw as Record<string, unknown>;
  if (typeof o['party'] !== 'string' || o['party'].trim() === '') throw new Error(`${where}.external.party — нужна непустая строка`);
  const ext: ExternalParty = { party: o['party'] };
  const ct = o['contractTime'];
  if (ct !== undefined && ct !== null) {
    if (typeof ct !== 'number' || !Number.isFinite(ct) || ct <= 0) throw new Error(`${where}.external.contractTime — число > 0`);
    ext.contractTime = ct;
  }
  for (const k of ['contract', 'risk'] as const) {
    const v = o[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') throw new Error(`${where}.external.${k} — строка`);
    ext[k] = v;
  }
  return { external: ext };
}

/** Id counter from a file — an integer ≥ 0 or nothing; garbage is a loud error. */
function readSeq(netRaw: Record<string, unknown>, name: 'idSeq' | 'edgeSeq' | 'personSeq'): Partial<Record<typeof name, number>> {
  const v = netRaw[name];
  if (v === undefined || v === null) return {};
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`net.${name} должен быть целым числом ≥ 0`);
  return { [name]: v };
}

/**
 * A defective id counter is not dropped but
 * RECOVERED — the largest number among all mentions of `S<n>`/`e<n>`/`R<n>` in the whole file text (layers,
 * descriptions, provenance) and the number in the field itself (rounded up). Otherwise a deleted id would be issued
 * again and get glued to the references to it.
 */
function recoverSeq(netRaw: Record<string, unknown>, name: 'idSeq' | 'edgeSeq' | 'personSeq', text: string, warnings: string[]): Partial<Record<typeof name, number>> {
  try {
    return readSeq(netRaw, name);
  } catch (e) {
    const prefix = name === 'idSeq' ? 'S' : name === 'edgeSeq' ? 'e' : 'R';
    let max = 0;
    // an escaped line break inside a JSON string ("…\nS7") is not a letter before the id
    for (const m of text.replace(/\\[nrtbf]/g, ' ').matchAll(new RegExp(`(?<![A-Za-z0-9_])${prefix}(\\d{1,9})(?![0-9])`, 'g'))) max = Math.max(max, Number(m[1]));
    const v = netRaw[name];
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) max = Math.max(max, Math.min(Math.ceil(n), 1e9));
    warnings.push(`net.${name}: ${e instanceof Error ? e.message : String(e)} — восстановлен по наибольшему id в файле: ${max}`);
    return { [name]: max };
  }
}

function parseTransits(
  raw: unknown,
  asNumFn: (v: unknown) => number | undefined,
  isObjFn: (v: unknown) => v is Record<string, unknown>,
): SandboxTransit[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('net.transits должен быть массивом');
  return raw.map((x, i) => {
    if (!isObjFn(x)) throw new Error(`transits[${i}] не объект`);
    const id = x['id'];
    if (typeof id !== 'string' || id === '') throw new Error(`transits[${i}]: нужен id (непустая строка)`);
    const meanTime = asNumFn(x['meanTime']);
    const cv = asNumFn(x['cv']);
    if (meanTime === undefined || cv === undefined) {
      throw new Error(`transits[${i}] (${id}): нужны meanTime и cv (числа)`);
    }
    const outRaw = x['out'];
    if (!Array.isArray(outRaw)) throw new Error(`transits[${i}] (${id}): нет массива out`);
    const out: SandboxEdge[] = outRaw.map((e, k) => {
      if (!isObjFn(e)) throw new Error(`transits[${i}] (${id}): out[${k}] не объект`);
      const to = e['to'];
      const prob = asNumFn(e['prob']);
      if (typeof to !== 'string' || prob === undefined) {
        throw new Error(`transits[${i}] (${id}): out[${k}] нужны to (строка) и prob (число)`);
      }
      /* The engine does not execute retries on a transit's output — accepting them silently
         would bring back a "setting without effect", already caught once in tasks. */
      if (e['retry'] !== undefined && e['retry'] !== null) {
        throw new Error(`transits[${i}] (${id}): out[${k}] — повторы на выходе дороги не поддержаны`);
      }
      const clsRaw = e['classes'];
      const pbc = { ...readProbByClass(e, `transits[${i}] (${id}): out[${k}]`), ...readWhen(e, `transits[${i}] (${id}): out[${k}]`), ...readTag(e, `transits[${i}] (${id}): out[${k}]`) };
      if (clsRaw === undefined || clsRaw === null) return { to, prob, ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
      if (!Array.isArray(clsRaw) || clsRaw.some((c) => typeof c !== 'string')) {
        throw new Error(`transits[${i}] (${id}): out[${k}].classes должен быть массивом строк`);
      }
      return { to, prob, classes: clsRaw as string[], ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
    });
    const tr: SandboxTransit = { id, meanTime, cv, out, ...readExternal(x['external'], `transits[${i}] (${id})`) };
    const trShape = readShape(x['shape'], `transits[${i}] (${id}).shape`);
    if (trShape !== undefined) tr.shape = trShape;
    // batch and capacity are in the allow-list; garbage fails loudly
    const bRaw = x['batch'];
    if (bRaw !== undefined && bRaw !== null) {
      if (!isObjFn(bRaw)) throw new Error(`transits[${i}] (${id}).batch — объект`);
      const b: NonNullable<SandboxTransit['batch']> = {};
      for (const k of ['size', 'timeout', 'period', 'offset'] as const) {
        const v = bRaw[k];
        if (v === undefined || v === null) continue;
        const n = asNumFn(v);
        if (n === undefined) throw new Error(`transits[${i}] (${id}).batch.${k} — число`);
        b[k] = n;
      }
      tr.batch = b;
    }
    const capRaw = x['capacity'];
    if (capRaw !== undefined && capRaw !== null) {
      const c = asNumFn(capRaw);
      if (c === undefined || !Number.isInteger(c) || c < 1) throw new Error(`transits[${i}] (${id}).capacity — целое ≥ 1`);
      tr.capacity = c;
    }
    if (typeof x['label'] === 'string') tr.label = x['label'];
    if (x['department'] !== undefined && x['department'] !== null) {
      if (typeof x['department'] !== 'string' || x['department'] === '') throw new Error(`transits[${i}] (${id}): отдел — непустая строка (id из departments)`);
      tr.department = x['department'];
    }
    return tr;
  });
}

function parseJoins(
  raw: unknown,
  asNumFn: (v: unknown) => number | undefined,
  isObjFn: (v: unknown) => v is Record<string, unknown>,
): SandboxJoin[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('net.joins должен быть массивом');
  return raw.map((x, i) => {
    if (!isObjFn(x)) throw new Error(`joins[${i}] не объект`);
    const id = x['id'];
    if (typeof id !== 'string') throw new Error(`joins[${i}]: нужен id (строка)`);
    const outRaw = x['out'];
    if (!Array.isArray(outRaw)) throw new Error(`joins[${i}] (${id}): нет массива out`);
    const out: SandboxEdge[] = outRaw.map((e, k) => {
      if (!isObjFn(e)) throw new Error(`joins[${i}] (${id}): out[${k}] не объект`);
      const to = e['to'];
      const prob = asNumFn(e['prob']);
      if (typeof to !== 'string' || prob === undefined) {
        throw new Error(`joins[${i}] (${id}): out[${k}] нужны to (строка) и prob (число)`);
      }
      /*
       * `retry` on a join's output used to be silently dropped. Validation
       * forbids it but would never have seen it — and the user would believe the
       * retry policy was kept. Losing data quietly is not allowed: this is an error.
       */
      if (e['retry'] !== undefined && e['retry'] !== null) {
        throw new Error(`joins[${i}] (${id}): out[${k}] — политика повторов на выходе барьера запрещена`);
      }
      /*
       * `classes` used to be silently dropped here — exactly the defect
       * for which the loud `retry` refusal stands a line above.
       * The export writes them, the import returned an "edge for
       * everyone": the network looks the same, the physics differs.
       */
      const clsRaw = e['classes'];
      const pbc = { ...readProbByClass(e, `joins[${i}] (${id}): out[${k}]`), ...readWhen(e, `joins[${i}] (${id}): out[${k}]`), ...readTag(e, `joins[${i}] (${id}): out[${k}]`) };
      if (clsRaw === undefined || clsRaw === null) return { to, prob, ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
      if (!Array.isArray(clsRaw) || clsRaw.some((c) => typeof c !== 'string')) {
        throw new Error(`joins[${i}] (${id}): out[${k}].classes должен быть массивом строк`);
      }
      return { to, prob, classes: clsRaw as string[], ...pbc, ...readEdgeKey(e, `${id}: out[${k}]`) };
    });
    const j: SandboxJoin = { id, out };
    const req = asNumFn(x['require']);
    if (req !== undefined) j.require = req;
    if (typeof x['label'] === 'string') j.label = x['label'];
    return j;
  });
}

/** Shift breaks from a file — numbers from/to (and servers); garbage fails loudly. */
function parseBreaks(raw: unknown, where: string): StaffingBreak[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error(`${where}: staffing.breaks — список { from, to, servers? }`);
  return raw.map((b, j) => {
    const o = typeof b === 'object' && b !== null && !Array.isArray(b) ? b as Record<string, unknown> : undefined;
    const from = typeof o?.['from'] === 'number' ? o['from'] : undefined;
    const to = typeof o?.['to'] === 'number' ? o['to'] : undefined;
    if (from === undefined || to === undefined) throw new Error(`${where}: staffing.breaks[${j}] — нужны числа from и to`);
    const sv = o!['servers'];
    if (sv !== undefined && typeof sv !== 'number') throw new Error(`${where}: staffing.breaks[${j}].servers — число`);
    return { from, to, ...(sv !== undefined ? { servers: sv } : {}) };
  });
}

/** Calendar from a file — closed days (integers) and [from, to] intervals; garbage fails loudly. */
function parseCalendar(raw: unknown): CalendarCfg | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('net.calendar — { closedDays?, day?, closed? }');
  const o = raw as Record<string, unknown>;
  const out: CalendarCfg = {};
  if (o['closedDays'] !== undefined) {
    if (!Array.isArray(o['closedDays']) || !o['closedDays'].every((d) => typeof d === 'number')) throw new Error('net.calendar.closedDays — список номеров дней');
    out.closedDays = [...(o['closedDays'] as number[])];
  }
  if (o['day'] !== undefined) {
    if (typeof o['day'] !== 'number') throw new Error('net.calendar.day — число (длина суток)');
    out.day = o['day'];
  }
  if (o['closed'] !== undefined) {
    const c = o['closed'];
    if (!Array.isArray(c) || !c.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'number' && typeof x[1] === 'number')) {
      throw new Error('net.calendar.closed — список интервалов [from, to]');
    }
    out.closed = (c as Array<[number, number]>).map(([a, b]) => [a, b]);
  }
  calendarClosed(out); // the same refusals as in the engine — at import time, not at run time
  return out;
}

/** `net.departments` — an array of {id, title?}; ids are non-empty; other keys (future goals/KPIs) are kept as is. */
function parseDepartments(raw: unknown): DepartmentDef[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new Error('ожидался массив отделов [{id, title}]');
  return raw.map((d, i) => {
    if (!isObj(d) || typeof d['id'] !== 'string' || d['id'] === '') throw new Error(`departments[${i}]: нужен id (непустая строка)`);
    if (d['title'] !== undefined && typeof d['title'] !== 'string') throw new Error(`departments[${i}] («${d['id']}»): title — строка`);
    return { ...(d as Record<string, unknown>), id: d['id'] } as DepartmentDef;
  });
}

export function importSandbox(text: string): { net: SandboxNet; positions: Record<string, XY>; warnings: string[]; people: PeopleExport; peopleWarnings: string[] } {
  /*
   * "All or nothing" → local refusals: descriptive and
   * auxiliary parts (node descriptions, provenance, finding control, the external party of a
   * resource, id counters) — the network computes without them: a defect drops THAT part, and the import names it loudly.
   * The network core (source, stations, edges, classes, resources, profile, shifts, start rules…) — a refusal of the whole file.
   */
  const warnings: string[] = [];
  const soft = <T>(what: string, fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (e) {
      warnings.push(`${what}: ${e instanceof Error ? e.message : String(e)} — отброшено`);
      return fallback;
    }
  };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('это не JSON (синтаксическая ошибка парсинга)');
  }
  if (!isObj(raw)) throw new Error('ожидался JSON-объект {net, positions} или {source, stations}');
  /**
   * THE FORMAT VERSION AND KIND ARE CHECKED — it did not matter before file exchange,
   * now it does: the file travels to an external system and comes back.
   *
   * `exportSandbox` writes `kind` and `version`, but the import did not read them at all. So
   * a foreign JSON (or a file of a future version) would be parsed as a network: some fields
   * would fit, some would silently vanish, and the user would get "loaded" instead of
   * "this is the wrong file". A format error must be called a format error, not
   * a cascade of "edge to a non-existent node".
   *
   * A file WITHOUT the marker is accepted: this is what hand-built networks and old
   * exports look like. Forbidding them would break an existing working path for the sake of
   * strictness.
   */
  const kind = raw['kind'];
  if (kind !== undefined && kind !== SANDBOX_EXPORT_KIND) {
    throw new Error(`это файл другого вида: «${String(kind)}» (ожидался «${SANDBOX_EXPORT_KIND}»)`);
  }
  const version = raw['version'];
  if (version !== undefined) {
    if (typeof version !== 'number' || !Number.isFinite(version)) {
      throw new Error('поле version должно быть числом');
    }
    if (version > SANDBOX_EXPORT_VERSION) {
      throw new Error(
        `файл версии ${version}, а этот конструктор понимает до ${SANDBOX_EXPORT_VERSION} — `
        + 'обнови инструмент, иначе часть данных потеряется молча',
      );
    }
  }
  const netRaw = isObj(raw['net']) ? raw['net'] : raw;

  const srcRaw = netRaw['source'];
  if (!isObj(srcRaw)) throw new Error('нет поля net.source {lambda, cv}');
  const lambda = asNum(srcRaw['lambda']);
  const cv = asNum(srcRaw['cv']);
  if (lambda === undefined || cv === undefined) throw new Error('source.lambda и source.cv должны быть конечными числами');
  const route = typeof srcRaw['route'] === 'string' ? srcRaw['route'] : undefined;
  const srcShape = readShape(srcRaw['shape'], 'source.shape');

  const stRaw = netRaw['stations'];
  if (!Array.isArray(stRaw)) throw new Error('нет поля net.stations (массив станций)');
  const stations: SandboxStation[] = stRaw.map((s, i) => {
    if (!isObj(s)) throw new Error(`stations[${i}] не объект`);
    const id = typeof s['id'] === 'string' ? s['id'] : undefined;
    const serviceMean = asNum(s['serviceMean']);
    const serviceCv = asNum(s['serviceCv']);
    const servers = asNum(s['servers']);
    if (id === undefined || serviceMean === undefined || serviceCv === undefined || servers === undefined) {
      throw new Error(`stations[${i}]: нужны id (строка), serviceMean, serviceCv, servers (числа)`);
    }
    const outRaw = s['out'];
    if (!Array.isArray(outRaw)) throw new Error(`stations[${i}] (${id}): нет массива out`);
    const out: SandboxEdge[] = outRaw.map((e, j) => {
      if (!isObj(e) || typeof e['to'] !== 'string' || asNum(e['prob']) === undefined) {
        throw new Error(`stations[${i}] (${id}): out[${j}] должен быть {to: строка, prob: число}`);
      }
      const edge: SandboxEdge = { to: e['to'], prob: e['prob'] as number, ...readEdgeKey(e, `${id}: out[${j}]`) };
      /*
       * Class-based routing — by the same allow-list and for the same reason
       * as `retry` below. Without this branch the import would SILENTLY return an "edge for
       * everyone" instead of an "edge for urgent jobs": the network would look the same while
       * the physics would differ — exactly the defect already caught here.
       *
       * An empty list is kept as is: "the edge is closed to everyone" is an input
       * error, and validation must name it rather than the import swallowing it.
       */
      const clsRaw = e['classes'];
      if (clsRaw !== undefined && clsRaw !== null) {
        if (!Array.isArray(clsRaw) || clsRaw.some((c) => typeof c !== 'string')) {
          throw new Error(`stations[${i}] (${id}): out[${j}].classes должен быть массивом строк`);
        }
        edge.classes = clsRaw as string[];
      }
      Object.assign(edge, readProbByClass(e, `stations[${i}] (${id}): out[${j}]`));
      Object.assign(edge, readWhen(e, `stations[${i}] (${id}): out[${j}]`));
      Object.assign(edge, readTag(e, `stations[${i}] (${id}): out[${j}]`));
      // the retry policy is also carried over by allow-list — otherwise the import would silently
      // lose it, and the network would look the same with different physics
      const rRaw = e['retry'];
      if (isObj(rRaw)) {
        const maxAttempts = asNum(rRaw['maxAttempts']);
        if (maxAttempts === undefined) {
          throw new Error(`stations[${i}] (${id}): out[${j}].retry.maxAttempts должен быть числом`);
        }
        const retry: SandboxRetry = { maxAttempts };
        const bRaw = rRaw['backoff'];
        if (isObj(bRaw)) {
          if (bRaw['kind'] === 'const') {
            const delay = asNum(bRaw['delay']);
            if (delay === undefined) throw new Error(`stations[${i}] (${id}): backoff.delay должен быть числом`);
            retry.backoff = { kind: 'const', delay };
          } else if (bRaw['kind'] === 'expo') {
            const base = asNum(bRaw['base']);
            if (base === undefined) throw new Error(`stations[${i}] (${id}): backoff.base должен быть числом`);
            const b: SandboxBackoff = { kind: 'expo', base };
            const factor = asNum(bRaw['factor']);
            if (factor !== undefined) b.factor = factor;
            const cap = asNum(bRaw['cap']);
            if (cap !== undefined) b.cap = cap;
            if (bRaw['jitter'] === 'full' || bRaw['jitter'] === 'none') b.jitter = bRaw['jitter'];
            retry.backoff = b;
          } else {
            throw new Error(`stations[${i}] (${id}): backoff.kind должен быть 'const' или 'expo'`);
          }
        }
        edge.retry = retry;
      }
      return edge;
    });
    const st: SandboxStation = { id, serviceMean, serviceCv, servers, out };
    const stShape = readShape(s['shape'], `stations[${i}] (${id}).shape`);
    if (stShape !== undefined) st.shape = stShape;
    const stQ = readQuantiles(s['serviceQuantiles'], `stations[${i}] (${id}).serviceQuantiles`);
    if (stQ !== undefined) st.serviceQuantiles = stQ;
    if (typeof s['label'] === 'string') st.label = s['label'];
    // the step's department is in the allow-list (otherwise a round trip through a file would silently lose the labelling); a non-string fails loudly
    if (s['department'] !== undefined && s['department'] !== null) {
      if (typeof s['department'] !== 'string' || s['department'] === '') throw new Error(`stations[${i}] (${id}): отдел — непустая строка (id из net.departments)`);
      st.department = s['department'];
    }
    // the accepted assumption "a queue before the shift is normal" is in the allow-list (otherwise a round trip through a file would lose the note)
    if (s['queueUntilShift'] !== undefined && s['queueUntilShift'] !== null) {
      if (typeof s['queueUntilShift'] !== 'string' || s['queueUntilShift'].trim() === '' || s['queueUntilShift'].length > QUEUE_UNTIL_SHIFT_MAX) {
        throw new Error(`stations[${i}] (${id}): queueUntilShift — непустая строка до 300 символов (почему очередь до смены — норма)`);
      }
      st.queueUntilShift = s['queueUntilShift'];
    }
    const cap = asNum(s['inputCap']);
    if (cap !== undefined) st.inputCap = cap;
    // the rate is in the allow-list (otherwise a round trip through a file would silently lose the payroll)
    // a non-numeric rate ("15", Infinity) fails loudly instead of silently falling back to the training price
    if (s['rate'] !== undefined && s['rate'] !== null) {
      const srate = asNum(s['rate']);
      if (srate === undefined) throw new Error(`stations[${i}] (${id}): ставка «${String(s['rate'])}» — нужно число ≥ 0`);
      st.rate = srate;
    }
    // queue order is in the allow-list; garbage fails loudly
    const order = s['order'];
    if (order !== undefined && order !== null) {
      if (order !== 'oldest') throw new Error(`stations[${i}] (${id}): order — только «oldest» (или нет поля = FIFO)`);
      st.order = 'oldest';
    }
    // the dispatch mode is in the allow-list — the shape is checked here, the meaning (people, skills) by validation
    const dsp = s['dispatch'];
    if (dsp !== undefined && dsp !== null) {
      const mode = isObj(dsp) ? dsp['mode'] : undefined;
      if (mode === 'any') st.dispatch = { mode: 'any' };
      else if (mode === 'idle') st.dispatch = { mode: 'idle' }; // idle the longest
      else if (mode === 'priority' && isObj(dsp) && Array.isArray(dsp['order']) && (dsp['order'] as unknown[]).every((x) => typeof x === 'string')) {
        st.dispatch = { mode: 'priority', order: [...(dsp['order'] as string[])] };
      } else if (mode === 'owner' && isObj(dsp) && isObj(dsp['shares']) && Object.values(dsp['shares']).every((v) => typeof v === 'number')) {
        st.dispatch = { mode: 'owner', shares: { ...(dsp['shares'] as Record<string, number>) } };
      } else if (mode === 'weighted' && isObj(dsp) && isObj(dsp['weights']) && Object.values(dsp['weights']).every((v) => typeof v === 'number')
        && (dsp['order'] === undefined || (Array.isArray(dsp['order']) && (dsp['order'] as unknown[]).every((x) => typeof x === 'string')))) {
        // a random free person by weights (the meaning is checked by the engine's validation)
        st.dispatch = { mode: 'weighted', weights: { ...(dsp['weights'] as Record<string, number>) }, ...(dsp['order'] !== undefined ? { order: [...(dsp['order'] as string[])] } : {}) };
      } else {
        throw new Error(`stations[${i}] (${id}): dispatch — {mode:'any'} | {mode:'priority', order:[id…]} | {mode:'owner', shares:{id: доля}} | {mode:'weighted', weights:{id: вес}, order?:[id…]}`);
      }
    }
    // the meeting drives the simulation — a broken one fails loudly, the import is refused
    const mtg = s['meeting'];
    if (mtg !== undefined && mtg !== null) {
      const nums = isObj(mtg) ? (['share', 'period', 'at', 'mean'] as const).map((k) => asNum(mtg[k])) : [];
      if (nums.length !== 4 || nums.some((x) => x === undefined)) {
        throw new Error(`stations[${i}] (${id}): meeting — { share: доля, period: как часто, at: когда первая, mean: через сколько решение }`);
      }
      st.meeting = { share: nums[0]!, period: nums[1]!, at: nums[2]!, mean: nums[3]! };
    }
    // the approval drives the simulation — a broken one fails loudly, the import is refused
    const apr = s['approval'];
    if (apr !== undefined && apr !== null) {
      const share = isObj(apr) ? asNum(apr['share']) : undefined;
      const mean = isObj(apr) ? asNum(apr['mean']) : undefined;
      const by = isObj(apr) ? apr['by'] : undefined;
      const cvA = isObj(apr) ? asNum(apr['cv']) : undefined;
      if (share === undefined || mean === undefined || typeof by !== 'string' || (isObj(apr) && apr['cv'] !== undefined && cvA === undefined)) {
        throw new Error(`stations[${i}] (${id}): approval — { share: доля, by: id человека, mean: время, cv?: разброс }`);
      }
      st.approval = { share, by, mean, ...(cvA !== undefined ? { cv: cvA } : {}) };
    }
    // finding control is in the allow-list; garbage is dropped with a warning
    const ctl = s['control'];
    if (ctl !== undefined && ctl !== null) {
      if (!isObj(ctl) || typeof ctl['findingId'] !== 'string' || !['prevent', 'detect', 'correct'].includes(ctl['kind'] as string)) {
        warnings.push(`stations[${i}] (${id}): control — { findingId, kind: prevent | detect | correct } — связь с находкой отброшена`);
      } else {
        st.control = { findingId: ctl['findingId'], kind: ctl['kind'] as 'prevent' | 'detect' | 'correct' };
      }
    }
    // The shift schedule is in the allow-list. Without it, importing the tool's OWN export
    // would silently lose the shifts — exactly what already happened to the λ(t) profile.
    const sched = s['staffing'];
    if (isObj(sched) && Array.isArray(sched['steps'])) {
      const steps: Array<{ until: number; servers: number }> = [];
      for (const raw of sched['steps'] as unknown[]) {
        if (!isObj(raw)) throw new Error('staffing.steps: ступень не объект');
        const until = asNum(raw['until']);
        const servers = asNum(raw['servers']);
        if (until === undefined || servers === undefined) throw new Error('staffing.steps: нужны числа until и servers');
        // a station has no people of its own — silently dropping the field would lose the meaning of the file
        if (raw['presence'] !== undefined || raw['onCall'] !== undefined) {
          throw new Error(`stations[${i}] (${id}): вероятность «на месте» и «по звонку» задаются человеку из пула, а не расписанию станции`);
        }
        steps.push({ until, servers });
      }
      const period = asNum(sched['period']);
      const breaks = parseBreaks(sched['breaks'], `stations[${i}] (${id})`);
      st.staffing = { steps, ...(period !== undefined ? { period } : {}), ...(breaks !== undefined ? { breaks } : {}) };
    }
    // "finish the queue" is in the allow-list (otherwise a round trip through a file would silently bring back waiting until morning)
    const fq = s['finishQueue'];
    if (fq !== undefined) {
      if (typeof fq !== 'boolean') throw new Error(`stations[${i}] (${id}): finishQueue — true или false`);
      st.finishQueue = fq;
    }
    // the step's pace is in the allow-list (otherwise a round trip through a file would silently bring back the normal pace)
    const pace = s['servicePace'];
    if (pace !== undefined) {
      if (!isObj(pace) || !Array.isArray(pace['steps'])) throw new Error(`stations[${i}] (${id}): servicePace — { steps: [{until, factor}], period? }`);
      const steps: Array<{ until: number; factor: number }> = [];
      for (const raw of pace['steps'] as unknown[]) {
        const until = isObj(raw) ? asNum(raw['until']) : undefined;
        const factor = isObj(raw) ? asNum(raw['factor']) : undefined;
        if (until === undefined || factor === undefined) throw new Error(`stations[${i}] (${id}): servicePace.steps — нужны числа until и factor`);
        steps.push({ until, factor });
      }
      const period = asNum(pace['period']);
      st.servicePace = { steps, ...(period !== undefined ? { period } : {}) };
    }
    // preemption mode and setup time are in the allow-list (otherwise after a round trip through a file "the urgent job waits" silently)
    const pre = s['preemption'];
    if (pre !== undefined) {
      if (pre !== 'resume' && pre !== 'repeat') throw new Error(`stations[${i}] (${id}): preemption — 'resume' или 'repeat'`);
      st.preemption = pre;
    }
    if (s['preemptionSetup'] !== undefined) {
      const su = asNum(s['preemptionSetup']);
      if (su === undefined) throw new Error(`stations[${i}] (${id}): preemptionSetup — число (время переналадки)`);
      st.preemptionSetup = su;
    }
    // the step's resource set is in the allow-list (otherwise after a round trip through a file the step would silently stop waiting for the room)
    const needs = s['needs'];
    if (needs !== undefined) {
      if (!Array.isArray(needs) || needs.some((x) => typeof x !== 'string')) throw new Error(`stations[${i}] (${id}): needs — список id ресурсов`);
      st.needs = [...(needs as string[])];
    }
    // holding over a segment and the step's own patience are in the allow-list (the meaning is checked by `validateSandbox`)
    for (const k of ['keep', 'release'] as const) {
      const v = s[k];
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`stations[${i}] (${id}): ${k} — список id ресурсов`);
      st[k] = [...(v as string[])];
    }
    if (s['patienceMean'] !== undefined) {
      const pm = asNum(s['patienceMean']);
      if (pm === undefined) throw new Error(`stations[${i}] (${id}): patienceMean — число (среднее терпение на шаге)`);
      st.patienceMean = pm;
    }
    // the step's patience shape is in the allow-list (otherwise a round trip through a file silently brought back the exponential)
    if (s['patienceShape'] !== undefined) st.patienceShape = String(s['patienceShape']) as PatienceShape;
    if (s['patienceCv'] !== undefined) { const pc = asNum(s['patienceCv']); if (pc === undefined) throw new Error(`stations[${i}] (${id}): patienceCv — число`); st.patienceCv = pc; }
    // agent, subtasks, suitability are in the allow-list (otherwise after a round trip through a file people would silently do the step again).
    // The shape (field and type) is checked here, the meaning (shares, mode, escalation step) by `validateSandbox`
    const ag = s['agent'];
    if (ag !== undefined) {
      if (!isObj(ag)) throw new Error(`stations[${i}] (${id}): agent — объект { speed?, costPerCall?, reworkShare?, escalateShare?, escalateTo?, mode? }`);
      const a: SandboxAgent = {};
      if (ag['mode'] !== undefined) {
        if (ag['mode'] !== 'replace' && ag['mode'] !== 'assist') throw new Error(`stations[${i}] (${id}): agent.mode — 'replace' или 'assist'`);
        a.mode = ag['mode'];
      }
      for (const k of ['speed', 'costPerCall', 'reworkShare', 'escalateShare'] as const) {
        if (ag[k] === undefined) continue;
        const v = asNum(ag[k]);
        if (v === undefined) throw new Error(`stations[${i}] (${id}): agent.${k} — число`);
        a[k] = v;
      }
      for (const k of ['escalateTo', 'vendor', 'product', 'version'] as const) {
        if (ag[k] === undefined) continue;
        if (typeof ag[k] !== 'string') throw new Error(`stations[${i}] (${id}): agent.${k} — строка`);
        a[k] = ag[k];
      }
      st.agent = a;
    }
    const subs = s['subtasks'];
    if (subs !== undefined) {
      if (!Array.isArray(subs)) throw new Error(`stations[${i}] (${id}): subtasks — массив [{ id, timeShare, executor?, fit? }]`);
      st.subtasks = subs.map((raw, k) => {
        const tid = isObj(raw) ? raw['id'] : undefined;
        const share = isObj(raw) ? asNum(raw['timeShare']) : undefined;
        if (!isObj(raw) || typeof tid !== 'string' || share === undefined) throw new Error(`stations[${i}] (${id}): subtasks[${k}] — нужны id и число timeShare`);
        const t: SandboxSubtask = { id: tid, timeShare: share };
        if (typeof raw['label'] === 'string') t.label = raw['label'];
        const kind = raw['kind'];
        if (kind !== undefined) {
          if (!['draft', 'prepare', 'search', 'check', 'decide', 'other'].includes(kind as string)) throw new Error(`stations[${i}] (${id}): subtasks[${k}].kind — draft|prepare|search|check|decide|other`);
          t.kind = kind as SandboxSubtask['kind'];
        }
        const ex = raw['executor'];
        if (ex !== undefined) {
          if (ex !== 'human' && ex !== 'agent' && ex !== 'either') throw new Error(`stations[${i}] (${id}): subtasks[${k}].executor — human|agent|either`);
          t.executor = ex;
        }
        if (raw['fit'] !== undefined) {
          const f = asNum(raw['fit']);
          if (f === undefined) throw new Error(`stations[${i}] (${id}): subtasks[${k}].fit — число`);
          t.fit = f;
        }
        return t;
      });
    }
    const fit = s['agentFit'];
    if (fit !== undefined) {
      if (!isObj(fit)) throw new Error(`stations[${i}] (${id}): agentFit — объект`);
      const f: SandboxAgentFit = {};
      const ik = fit['inputKind'];
      if (ik !== undefined) {
        if (ik !== 'digital' && ik !== 'paper' && ik !== 'voice' && ik !== 'mixed') throw new Error(`stations[${i}] (${id}): agentFit.inputKind — digital|paper|voice|mixed`);
        f.inputKind = ik;
      }
      for (const k of ['errorCost', 'bypassShare'] as const) {
        if (fit[k] === undefined) continue;
        const v = asNum(fit[k]);
        if (v === undefined) throw new Error(`stations[${i}] (${id}): agentFit.${k} — число`);
        f[k] = v;
      }
      if (typeof fit['hasRulesKb'] === 'boolean') f.hasRulesKb = fit['hasRulesKb'];
      if (fit['physical'] !== undefined) {
        if (typeof fit['physical'] !== 'boolean') throw new Error(`stations[${i}] (${id}): agentFit.physical — true | false`);
        f.physical = fit['physical'];
      }
      if (typeof fit['bypassReason'] === 'string') f.bypassReason = fit['bypassReason'];
      st.agentFit = f;
    }
    // The "people from the pool" flag — the same story as with shifts and the λ(t)
    // profile: without the allow-list the network after a JSON round trip would look THE SAME while
    // the physics would differ (the station would silently get its `servers` back)
    if (s['staffedBy'] === 'pool') st.staffedBy = 'pool';
    return st;
  });

  /**
   * The people pool. It is read AFTER the stations and checked by the common validation
   * below: a broken pool must fail at import instead of turning into a "network without
   * people" that silently computes a completely different system.
   */
  // shared resources — an allow-list of fields; the meaning is checked by the common validation below
  const assetsRaw = netRaw['assets'];
  let assets: AssetCfg[] | undefined;
  if (assetsRaw !== undefined) {
    if (!Array.isArray(assetsRaw)) throw new Error('net.assets: ожидался массив ресурсов [{id, capacity}]');
    assets = assetsRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`assets[${i}]: ожидался объект {id, capacity}`);
      const aid = raw['id'];
      const capacity = asNum(raw['capacity']);
      if (typeof aid !== 'string' || aid === '') throw new Error(`assets[${i}]: нет id`);
      if (capacity === undefined) throw new Error(`assets[${i}] (${aid}): ёмкость capacity — число`);
      const a: AssetCfg = { id: aid, capacity };
      const sch = raw['schedule'];
      if (sch !== undefined) {
        if (!isObj(sch) || !Array.isArray(sch['steps'])) throw new Error(`assets[${i}] (${aid}): schedule — { steps: [{until, servers}], period? }`);
        const steps: Array<{ until: number; servers: number }> = [];
        for (const stp of sch['steps'] as unknown[]) {
          const until = isObj(stp) ? asNum(stp['until']) : undefined;
          const servers = isObj(stp) ? asNum(stp['servers']) : undefined;
          if (until === undefined || servers === undefined) throw new Error(`assets[${i}] (${aid}): schedule.steps — нужны числа until и servers`);
          steps.push({ until, servers });
        }
        const period = asNum(sch['period']);
        a.schedule = { steps, ...(period !== undefined ? { period } : {}) };
      }
      // failures and maintenance windows are in the allow-list too (otherwise a round trip through a file would "repair" the machine)
      const readDist = (x: unknown, what: string): Dist => {
        const mean = isObj(x) ? asNum(x['mean']) : undefined;
        if (!isObj(x) || typeof x['kind'] !== 'string' || mean === undefined) throw new Error(`assets[${i}] (${aid}): ${what} — {kind, mean[, cv]}`);
        const cv = asNum(x['cv']);
        return { kind: x['kind'], mean, ...(cv !== undefined ? { cv } : {}) } as Dist;
      };
      const fl = raw['failure'];
      if (fl !== undefined) {
        if (!isObj(fl)) throw new Error(`assets[${i}] (${aid}): failure — { up, down }`);
        a.failure = { up: readDist(fl['up'], 'failure.up'), down: readDist(fl['down'], 'failure.down') };
      }
      const mt = raw['maintenance'];
      if (mt !== undefined) {
        const period = isObj(mt) ? asNum(mt['period']) : undefined;
        if (!isObj(mt) || period === undefined || !Array.isArray(mt['windows'])) throw new Error(`assets[${i}] (${aid}): maintenance — { period, windows: [[от, до]] }`);
        const windows = (mt['windows'] as unknown[]).map((w): [number, number] => {
          const p = Array.isArray(w) && w.length === 2 ? [asNum(w[0]), asNum(w[1])] : [];
          if (p[0] === undefined || p[1] === undefined) throw new Error(`assets[${i}] (${aid}): окно обслуживания — пара чисел [от, до]`);
          return [p[0], p[1]];
        });
        a.maintenance = { period, windows };
      }
      return a;
    });
  }
  const resourcesRaw = netRaw['resources'];
  let resources: SandboxResource[] | undefined;
  // A broken `resources` used to be ignored SILENTLY — unlike
  // profile/joins, where garbage fails. A silent loss of people = different physics
  if (resourcesRaw !== undefined && !Array.isArray(resourcesRaw)) {
    throw new Error('net.resources: ожидался массив людей [{id, skills}]');
  }
  if (Array.isArray(resourcesRaw)) {
    resources = resourcesRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`resources[${i}]: ожидался объект {id, skills}`);
      const rid = raw['id'];
      if (typeof rid !== 'string' || rid === '') throw new Error(`resources[${i}]: нет id`);
      const skillsRaw = raw['skills'];
      if (!isObj(skillsRaw)) throw new Error(`resources[${i}] (${rid}): нет объекта skills`);
      const skills: Record<string, number> = {};
      for (const [station, v] of Object.entries(skillsRaw)) {
        const speed = asNum(v);
        if (speed === undefined) throw new Error(`resources[${i}] (${rid}): скорость на «${station}» не число`);
        skills[station] = speed;
      }
      const r: SandboxResource = { id: rid, skills, ...soft(`resources[${i}] (${rid}): внешний участник`, () => readExternal(raw['external'], `resources[${i}] (${rid})`), {}) };
      if (typeof raw['label'] === 'string') r.label = raw['label'];
      // the person's home department is in the allow-list; a non-string fails loudly
      if (raw['department'] !== undefined && raw['department'] !== null) {
        if (typeof raw['department'] !== 'string' || raw['department'] === '') throw new Error(`resources[${i}] (${rid}): отдел — непустая строка (id из net.departments)`);
        r.department = raw['department'];
      }
      // the person's income is description, not physics: in the allow-list (otherwise a round trip through a file would lose it); a non-object is
      // dropped and named (the run computes without it); the contents are checked by the linter (L040_INCOME)
      if (raw['income'] !== undefined && raw['income'] !== null) {
        const inc = soft(`resources[${i}] (${rid}).income`, () => {
          if (!isObj(raw['income'])) throw new Error('ожидался объект {base, roleBonusPct, piece}');
          return JSON.parse(JSON.stringify(raw['income'])) as RoleIncome;
        }, undefined);
        if (inc !== undefined) r.income = inc;
      }
      // Concurrency is in the allow-list: without it a JSON round trip would silently turn
      // a multitasking person into a single-tasking one — different physics with the same look
      const conc = asNum(raw['concurrency']);
      if (conc !== undefined) r.concurrency = conc;
      if (raw['rate'] !== undefined && raw['rate'] !== null) {
        const rrate = asNum(raw['rate']);
        if (rrate === undefined) throw new Error(`resources[${i}] (${rid}): ставка «${String(raw['rate'])}» — нужно число ≥ 0`);
        r.rate = rrate;
      }
      const sc = asNum(raw['switchCost']);
      if (sc !== undefined) r.switchCost = sc;
      // the person's own spread is in the allow-list — otherwise it would silently vanish after a round trip through a file
      const scv = raw['skillCv'];
      if (scv !== undefined) {
        if (!isObj(scv) || !Object.values(scv).every((v) => typeof v === 'number')) throw new Error(`resources[${i}] (${rid}): skillCv — объект «шаг → cv (число)»`);
        r.skillCv = { ...(scv as Record<string, number>) };
      }
      const pb = asNum(raw['presenceBlock']);
      if (pb !== undefined) r.presenceBlock = pb;
      // a pool agent is in the allow-list — otherwise after a round trip through a file the agent would silently become a human
      const et = raw['executorType'];
      if (et !== undefined) {
        if (et !== 'human' && et !== 'agent') throw new Error(`resources[${i}] (${rid}): executorType — 'human' или 'agent'`);
        r.executorType = et;
      }
      const pag = raw['agent'];
      if (pag !== undefined) {
        if (!isObj(pag)) throw new Error(`resources[${i}] (${rid}): agent — объект { costPerCall?, reworkShare?, escalateShare?, escalateTo?, vendor?, product?, version? }`);
        const a: SandboxPoolAgent = {};
        for (const k of ['costPerCall', 'reworkShare', 'escalateShare'] as const) {
          if (pag[k] === undefined) continue;
          const v = asNum(pag[k]);
          if (v === undefined) throw new Error(`resources[${i}] (${rid}): agent.${k} — число`);
          a[k] = v;
        }
        for (const k of ['escalateTo', 'vendor', 'product', 'version'] as const) {
          if (pag[k] === undefined) continue;
          if (typeof pag[k] !== 'string') throw new Error(`resources[${i}] (${rid}): agent.${k} — строка`);
          a[k] = pag[k];
        }
        r.agent = a;
      }
      const rs = raw['staffing'];
      if (isObj(rs) && Array.isArray(rs['steps'])) {
        const steps: NonNullable<SandboxResource['staffing']>['steps'] = [];
        for (const stp of rs['steps'] as unknown[]) {
          if (!isObj(stp)) throw new Error(`resources[${i}] (${rid}): ступень смены не объект`);
          const until = asNum(stp['until']);
          const servers = asNum(stp['servers']);
          if (until === undefined || servers === undefined) {
            throw new Error(`resources[${i}] (${rid}): в ступени нужны числа until и servers`);
          }
          const step: (typeof steps)[number] = { until, servers };
          // the "present" probability and on-call duty — by allow-list; garbage fails loudly
          if (stp['presence'] !== undefined) {
            const p = asNum(stp['presence']);
            if (p === undefined) throw new Error(`resources[${i}] (${rid}): presence должен быть числом`);
            step.presence = p;
          }
          const oc = stp['onCall'];
          if (oc !== undefined) {
            const kind = isObj(oc) ? oc['kind'] : undefined;
            const mean = isObj(oc) ? asNum(oc['mean']) : undefined;
            const cv = isObj(oc) ? asNum(oc['cv']) : undefined;
            if ((kind !== 'exponential' && kind !== 'lognormal' && kind !== 'deterministic') || mean === undefined || (kind === 'lognormal' && cv === undefined)) {
              throw new Error(`resources[${i}] (${rid}): onCall — нужно {kind: exponential|lognormal|deterministic, mean[, cv]}`);
            }
            step.onCall = kind === 'lognormal' ? { kind, mean, cv: cv! } : { kind, mean };
          }
          steps.push(step);
        }
        const period = asNum(rs['period']);
        const breaks = parseBreaks(rs['breaks'], `resources[${i}] (${rid})`);
        r.staffing = { steps, ...(period !== undefined ? { period } : {}), ...(breaks !== undefined ? { breaks } : {}) };
      }
      return r;
    });
  }

  /**
   * Rules are in the allow-list. Without it a JSON round trip would turn a controlled
   * system into an uncontrolled one while leaving it "looking the same" — exactly the story
   * of the λ(t) profile, shifts, the pool and multitasking.
   */
  const rulesRaw = netRaw['rules'];
  let rules: SandboxRule[] | undefined;
  // start rules drive the simulation (the model core) — the whole import is refused
  if (rulesRaw !== undefined && !Array.isArray(rulesRaw)) {
    throw new Error('net.rules: ожидался массив правил');
  }
  if (Array.isArray(rulesRaw)) {
    rules = rulesRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`rules[${i}]: ожидался объект правила`);
      const rid = raw['id'];
      if (typeof rid !== 'string' || rid === '') throw new Error(`rules[${i}]: нет id`);
      const w = raw['watch'];
      if (!isObj(w)) throw new Error(`rules[${i}] («${rid}»): нет объекта watch`);
      const above = asNum(raw['above']);
      if (above === undefined) throw new Error(`rules[${i}] («${rid}»): порог срабатывания не число`);
      const below = asNum(raw['below']);
      const watch = w['kind'] === 'wip'
        ? { kind: 'wip' as const }
        : { kind: 'queue' as const, station: String(w['station'] ?? '') };
      // reaction and delay: broken ones fail loudly (the rule drives the simulation), absent ones behave as before
      const reactRaw = raw['react'];
      let react: SandboxRule['react'];
      if (reactRaw !== undefined) {
        if (!isObj(reactRaw) || reactRaw['kind'] !== 'staff') throw new Error(`rules[${i}] («${rid}»): реакция неизвестна`);
        const add = asNum(reactRaw['add']);
        if (add === undefined) throw new Error(`rules[${i}] («${rid}»): «добавить людей» не число`);
        react = { kind: 'staff', station: String(reactRaw['station'] ?? ''), add };
      }
      const delayRaw = raw['delay'];
      const delay = asNum(delayRaw);
      if (delayRaw !== undefined && delay === undefined) throw new Error(`rules[${i}] («${rid}»): задержка реакции не число`);
      return {
        id: rid, watch, above, ...(below !== undefined ? { below } : {}),
        ...(react !== undefined ? { react } : {}), ...(delay !== undefined ? { delay } : {}),
      };
    });
  }

  const provenance = soft('net.provenance (происхождение из лога)', () => parseProvenance(netRaw['provenance']), undefined);
  const logSplit = soft('net.logSplit (срез журнала)', () => parseLogSplit(netRaw['logSplit']), undefined);
  // marks and ranges of numbers — broken ones are dropped and named, valid ones stay
  const params = parseParams(netRaw['params'], warnings);
  // calibration targets — broken ones are named and dropped
  const calibration = parseCalibration(netRaw['calibration'], warnings);
  // the claims feed — broken ones are named and dropped; claims about a deleted step stay
  const claims = parseClaims(netRaw['claims'], warnings);
  // finding costs — broken ones are named and dropped
  const costs = parseCosts(netRaw['costs'], warnings);
  const levers = parseLevers(netRaw['levers'], warnings);
  const optimizeSpec = parseOptimize(netRaw['optimize'], warnings);

  /*
   * The allow-list used to know neither `profile` nor `forks`/`joins`, although
   * the export writes the whole network. The consequences differed but were equally bad:
   * the λ(t) profile VANISHED SILENTLY — the network "looked the same" with a constant λ instead of
   * a peak; a join broke the import of the tool's own export ("edge to a non-existent node
   * JS1"). Both are a loss of user data, so we read both.
   */
  const profile = parseRateProfile(srcRaw['profile']);
  const forks = parseForks(netRaw['forks']);
  const joins = parseJoins(netRaw['joins'], asNum, isObj);
  const transits = parseTransits(netRaw['transits'], asNum, isObj);
  // node descriptions — one by one: a broken description is dropped, the rest stay
  const businessRaw = netRaw['business'];
  const business = businessRaw !== undefined && businessRaw !== null && isObj(businessRaw)
    ? Object.entries(businessRaw).reduce<Record<string, BusinessInfo>>((acc, [bid, v]) => ({ ...acc, ...soft(`business["${bid}"]`, () => parseBusiness({ [bid]: v }, isObj) ?? {}, {}) }), {})
    : soft('net.business', () => parseBusiness(businessRaw, isObj), undefined);

  // the department list is description, not physics: a broken one is dropped and named (the network computes without it)
  const departments = soft('net.departments', () => parseDepartments(netRaw['departments']), undefined);

  // Patience is in the allow-list too — otherwise the story of the profile would repeat,
  // which VANISHED SILENTLY when the tool imported its own export
  const patienceMean = asNum(srcRaw['patienceMean']);
  // the source's patience shape is in the allow-list
  const patienceShapeSrc = srcRaw['patienceShape'] !== undefined ? String(srcRaw['patienceShape']) as PatienceShape : undefined;
  const patienceCvSrc = asNum(srcRaw['patienceCv']);
  /**
   * Classes are in the allow-list. Without it a JSON round trip would turn
   * a system with priorities into one without them — "looking the same".
   */
  const classesRaw = srcRaw['classes'];
  let classes: SandboxClass[] | undefined;
  if (classesRaw !== undefined && !Array.isArray(classesRaw)) {
    throw new Error('source.classes: ожидался массив классов');
  }
  if (Array.isArray(classesRaw)) {
    classes = classesRaw.map((raw, i) => {
      if (!isObj(raw)) throw new Error(`classes[${i}]: ожидался объект класса`);
      const cid = raw['id'];
      if (typeof cid !== 'string' || cid === '') throw new Error(`classes[${i}]: нет id`);
      const share = asNum(raw['share']);
      const priority = asNum(raw['priority']);
      if (share === undefined) throw new Error(`classes[${i}] («${cid}»): доля не число`);
      if (priority === undefined) throw new Error(`classes[${i}] («${cid}»): приоритет не число`);
      const sm = asNum(raw['serviceMean']);
      const scv = asNum(raw['serviceCv']);
      // the class's own profile is in the allow-list, otherwise it would vanish silently (as the source profile once did)
      const cprof = raw['profile'] !== undefined ? parseRateProfile(raw['profile']) : undefined;
      const cappt = raw['appointment'] !== undefined ? parseAppointment(raw['appointment'], `classes[${i}] («${cid}»).appointment`) : undefined;
      return {
        id: cid, share, priority,
        ...(sm !== undefined ? { serviceMean: sm } : {}),
        ...(scv !== undefined ? { serviceCv: scv } : {}),
        ...(cprof !== undefined ? { profile: cprof } : {}),
        ...(cappt !== undefined ? { appointment: cappt } : {}),
      };
    });
  }

  // arrivals by appointment are in the allow-list (otherwise they would vanish silently, as the profile once did)
  const appointment = srcRaw['appointment'] !== undefined ? parseAppointment(srcRaw['appointment'], 'source.appointment') : undefined;
  // the calendar is in the allow-list; garbage fails loudly (a holiday that silently vanished means different physics with the same look)
  const calendar = parseCalendar(netRaw['calendar']);

  const parsedNet: SandboxNet = {
    source: {
      lambda, cv,
      ...(srcShape !== undefined ? { shape: srcShape } : {}),
      ...(route !== undefined ? { route } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(patienceMean !== undefined ? { patienceMean } : {}),
      ...(patienceShapeSrc !== undefined ? { patienceShape: patienceShapeSrc } : {}),
      ...(patienceCvSrc !== undefined ? { patienceCv: patienceCvSrc } : {}),
      ...(classes !== undefined ? { classes } : {}),
      ...(appointment !== undefined ? { appointment } : {}),
    },
    stations,
    ...(calendar !== undefined ? { calendar } : {}),
    ...(resources !== undefined ? { resources } : {}),
    ...(assets !== undefined ? { assets } : {}),
    ...(rules !== undefined ? { rules } : {}),
    ...(forks !== undefined ? { forks } : {}),
    ...(joins !== undefined ? { joins } : {}),
    ...(transits !== undefined ? { transits } : {}),
    ...(business !== undefined ? { business } : {}),
    ...(departments !== undefined ? { departments } : {}),
    ...(provenance ? { provenance } : {}),
    ...(logSplit ? { logSplit } : {}),
    ...(params ? { params } : {}),
    ...(calibration ? { calibration } : {}),
    ...(claims ? { claims } : {}),
    ...(costs ? { costs } : {}),
    ...(levers ? { levers } : {}),
    ...(optimizeSpec ? { optimize: optimizeSpec } : {}),
    ...recoverSeq(netRaw, 'idSeq', text, warnings),
    ...recoverSeq(netRaw, 'edgeSeq', text, warnings),
    ...recoverSeq(netRaw, 'personSeq', text, warnings),
  };
  /*
   * A "measured" mark without the measured number (`at`) — an old file or a hand-built one. An edit of the number after the measurement
   * cannot be seen without `at`, so the mark is bound to the number in the file — and this is reported, not done silently.
   */
  const stamped: string[] = [];
  const net = stampLogMarks(parsedNet, stamped);
  // a share mark that does not name a single edge, or whose range cannot be enumerated, is reported, not swallowed
  const edgeIssues = edgeMarkProblems(net);
  if (edgeIssues.length > 0) warnings.push(`метки долей переходов: ${edgeIssues.map((x) => `${x.path} — ${x.why}`).join('; ')}`);
  if (stamped.length > 0) {
    // marks with a source remember the number too, not only "measured" ones
    warnings.push(`метки без своего числа (${stamped.join(', ')}): «замер» и названные источники привязаны к числам файла — если число правили после замера или источника, поставь метку заново`);
  }
  // two edges with the same key mean the file is corrupted; silently reissuing a key =
  // giving the values of one edge to another
  const seenKeys = new Set<string>();
  for (const h of edgeHolders(net)) for (const e of h.out) {
    if (e.key === undefined) continue;
    if (seenKeys.has(e.key)) throw new Error(`ключ ребра «${e.key}» повторяется (${h.id} → ${e.to})`);
    seenKeys.add(e.key);
  }
  // a file without keys stays without keys — the store issues them on load (deterministically)
  if (hasEdgeKeys(net)) ensureEdgeKeys(net);
  const errs = validateSandbox(net).filter((i) => i.severity === 'error');
  if (errs.length > 0) {
    throw new Error(`сеть невалидна: ${errs.map((e) => (e.where ? `[${e.where}] ` : '') + e.text).join('; ')}`);
  }

  // null prototype: a JSON key '__proto__' in positions on a
  // plain object would pollute the prototype instead of storing coordinates
  const positions: Record<string, XY> = Object.create(null) as Record<string, XY>;
  const posRaw = isObj(raw['positions']) ? raw['positions'] : {};
  for (const [k, v] of Object.entries(posRaw)) {
    if (isObj(v)) {
      const x = asNum(v['x']);
      const y = asNum(v['y']);
      if (x !== undefined && y !== undefined) positions[k] = { x, y };
    }
  }
  // file fields the import does not know are named, not lost silently
  if (isObj(raw)) {
    const extra = Object.keys(raw).filter((k) => !['kind', 'version', 'net', 'positions', 'layers', 'people'].includes(k));
    if (extra.length > 0) warnings.push(`поля файла не загружены: ${extra.join(', ')} (пометки и вилки чисел — в net.params)`);
  }
  // the scene's "People" layer: an old file without the field gives an empty result and no warnings
  const { people, warnings: peopleWarnings } = cleanPeople(isObj(raw) ? raw['people'] : undefined, net);
  return { net, positions, warnings, people, peopleWarnings };
}
