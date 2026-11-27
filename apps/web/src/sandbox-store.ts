/**
 * The separate store of the "🛠 Constructor" tab. The source-of-truth numbers are DES only
 * (@ops/core.simulate, seeded like replicate) + the analytic overlay
 * (sandbox.analyticOverlay). Any network edit invalidates the previous result.
 */
import { enterNumber, type EnterInput, type EnterResult } from './logic/enter-number.js';
import { addClaim as addClaimTo, removeClaim as removeClaimFrom, acceptClaim as acceptClaimIn, takeClaimRange as takeClaimRangeIn, type ClaimInput } from './logic/claims.js';
import { setMark, retagMark, markGaps, dropGaps, restoreMarks, marksNote, confidenceNote, edgePath, STATION_FIELDS, type ParamMark, type ParamTag } from './logic/param-marks.js';
import type { RateProfile } from '@ops/core';
import { create } from 'zustand';
import { simulate, usesPool, type StationMetrics, type RunResult, type LeadDistribution, type WaitCause } from '@ops/core';
import type { Task, Config } from '@ops/tasks';
import {
  defaultSandboxNet, validateSandbox, analyticOverlay, toNetworkCfg, estimateEventCount,
  addStation as addStationPure, sandboxTelemetryPlan, telemetryBucket, ensureEdgeKeys, freshPersonId, removeStation as removeStationPure, removeStationBlockReason, removeStationRetryBlock, makeParallelBlockReason, addStationRetryNote, type RetryConflictChoice,
  addBranch as addBranchPure, makeParallel as makeParallelPure, unmakeParallel as unmakeParallelPure,
  hasForkJoin, taskToSandboxNet, SANDBOX_SRC, SANDBOX_SINK,
  SANDBOX_PRESETS, SANDBOX_EVENT_BUDGET, exportSandbox, importSandbox,
  type SandboxNet, type SandboxStation, type SandboxEdge, type SandboxIssue, type SandboxOverlay, type XY,
  type SandboxResource, type SandboxRule, type SandboxClass, type PeopleExport, type PeopleFields,
  MAX_SERVERS, QUEUE_UNTIL_SHIFT_MAX,
} from './logic/sandbox.js';
import {
  CHALLENGES, CHALLENGE_EVENT_BUDGET, CHALLENGE_RUN, challengeStartNet, challengeIssues, challengeRep,
  challengeVerdictFromReps, challengeJournalEntry, applyChallengePhysics,
  type SandboxChallenge, type ChallengeVerdict,
} from './logic/sandbox-challenges.js';
import { setBusinessInfo, type BusinessPatch } from './logic/business-info.js';
import { setStationDepartment, findDepartment } from './logic/departments.js';
import { addDepartment as addDepartmentTo, removeDepartment as removeDepartmentFrom, setPersonDepartment as setPersonDepartmentIn, setPersonIncome as setPersonIncomeIn, updateDepartment } from './logic/motivation-edit.js';
import type { DepartmentDef, RoleIncome } from './logic/sandbox.js';
import { replaceConfirmText, FULL_REPLACE, RUN_DEFAULTS, type ReplaceScope } from './logic/cold-entry.js';
import { type RunExportMeta } from './logic/export-run.js';
import {
  distCfgFor, normalizeThreshold, pooledLeadDist, repsWithLeadDist, DIST_SCENES,
} from './logic/dist-view.js';
import type { GpiDomain } from './logic/export-gpi.js';
import { buildTimeline, compareBottleneck, migrationCount, maxQueue as maxQueueOf, type HeatFrame, type BottleneckAgreement } from './logic/heatmap.js';
import { buildRunContext, type RunContext } from './logic/run-context.js';
import { buildCostCurve, DEFAULT_ECONOMICS, economicsOf, type EconomicsSpec, type CostCurve } from './logic/economics.js';
import { approvalSummaryMean, type ApprovalSummary } from './logic/approval.js';
import { moneyOfFindings, ECONOMICS_COST_KEYS, economicsCostOk, type MoneyReport } from './logic/findings-money.js';
import { optimize, type OptReport } from './logic/optimize.js';
import { leverCard, type LeverCard } from './logic/lever-card.js';
import { buildDecision, type DecisionArtifact } from './logic/decision.js';
import { candidateInterventions, focusFromTimeline, type LeverKind } from './logic/interventions.js';
import { buildScenarios } from './logic/uncertainty.js';
import { aggregateJoins } from './logic/assembly-aggregate.js';
import {
  upsertJournalByTaskId, listJournal, loadSandboxNet, deleteSandboxNet, listSandboxNets,
  listLayerValues, deleteLayerSystem, saveNetWithLayers, type SavedLayerValue,
  putVariable, deleteVariable, listVariables,
  commitVersion, loadHistory, loadSnapshot, putRef, archiveBranch,
} from './db.js';
import { runReplications, syncExecutor, type RepExecutor } from './logic/rep-pool.js';
import {
  takeSnapshot, snapshotValues, snapshotHash, makeCommit, refKey, MAIN_BRANCH, semanticDiff, diffSummary,
  type ModelSnapshot, type VersionCommit, type VersionRef, type SemanticDiff,
} from './logic/versions.js';
import type { LayerId, LayerValues, LayersConfig, ValueNs } from './logic/layers/types.js';
import type { VarDef, InputRecord } from './logic/vars/types.js';
import { encodeInput } from './logic/vars/engine.js';
import { DEFAULT_LAYERS_CONFIG } from './logic/layers/config.js';
import { LAYERS } from './logic/layers/registry.js';
import { setField, parseKeyFor, valuesForSystem } from './logic/layers/values.js';
import { putCyber, cyberFromValuesReport, toRegistry, type Kind as CyberKind } from './logic/layers/cyber.js';
import { findingsFromValuesReport, putFinding } from './logic/registry.js';
import { redactSecrets } from './logic/secrets.js';
import {
  DRAFT_SYSTEM, systemIdForTask, systemIdForNet, copySystem, dropSystem, keepNetTargets,
  exportLayers, importLayersReport, rekeySystem, rekeySnapshots, type LayerSnapshot,
} from './logic/layers/system.js';
import { useStore } from './store.js';
import { withRework, withRetryLoop, retryText, pctText } from './logic/rework.js';
import { unitShort } from './logic/plain-words.js';
import { loopEdges } from './logic/loops.js';
import { DRAFT_KEY, DRAFT_DEBOUNCE_MS, draftStorage, packDraft, unpackDraft, draftTime, type DraftStorage } from './logic/draft-autosave.js';
import { expandHidden, meetingSummaryMean, type MeetingSummary } from './logic/meeting.js';
import { whyWait } from './logic/system-headline.js';
import { BUSINESS_TEMPLATES, DRAFT_WHY } from './logic/business-templates.js';

/* Run defaults — as VISIBLE in logic/profiles.ts (warmup 1000, horizon 8000). */
export const SANDBOX_DEFAULTS = { ...RUN_DEFAULTS };

/**
 * How much time must remain for OBSERVATION after the warm-up.
 * Not a "nice" number but a boundary of meaning: on an empty window the engine returns metrics
 * computed from zero observations, and they would look like a result.
 */
export const MIN_OBSERVED_WINDOW = 100;

/**
 * How many items must GET THROUGH per replication for the
 * verdict to have any right to be called a result.
 *
 * Three is not taste but a boundary of definedness: with one observation the sample
 * variance is undefined (division by n−1 = 0), with two it is defined but the interval
 * is wider than any decision. This is NOT a threshold of sufficient precision (the run-length
 * diagnosis measures that) but a threshold of "is there anything to show at all".
 */
export const MIN_OBSERVATIONS = 3;

/**
 * HOW MANY OBSERVATIONS A STATION NEEDS for its tail to mean anything.
 *
 * 🔴 Why NOT `MIN_OBSERVATIONS`. That threshold is about the run as a whole and about means
 * OVER REPLICATIONS; it does not guard a station. Measured (a branch with a route share, constructor
 * defaults): share 0.001 → 7.4 served, 0.005 → 28.2, 0.02 → 108.4,
 * 0.1 → 553.4. With a threshold of 3 the mark did not light up IN ANY of these scenes —
 * i.e. it guarded nothing.
 *
 * The threshold of 20 is not taste but the boundary of definedness of a percentile: for p95 to cut
 * off at least one observation from above, n > 1/(1−0.95) = 20 is needed. Below that p95
 * COINCIDES WITH THE MAXIMUM of the sample and says nothing about the tail, while the station's
 * `WqP95` is printed both on screen and in `stations.csv`.
 *
 * `Wq = 0` itself is honest here (a rare route really has no queue) —
 * the mark warns not about the zero but about the fact that such a handful supports no judgement
 * about either the tail or the mean.
 */
export const STATION_TAIL_MIN = 20;

/** The depth of the undo stack. */
export const UNDO_MAX = 20;
/** Series points per run — the constant lives next to the check of the series cap (logic/sandbox.ts). */
export { SANDBOX_TELEMETRY_POINTS } from './logic/sandbox.js';
import { headlinePrecision, worstOf, nextReps, maxRepsByEvents, precisionNote, precisionVerdict, PRECISION_MAX_REPS, PRECISION_EVENT_CAP, type RunPrecision } from './logic/precision.js';
/** The cap on the number of interventions in the artifact — a guard against an explosion of runs. */
export const MAX_DECISION_CANDIDATES = 12;

export interface SandboxStationResult {
  /** shares of the queue area by cause (mean over replications); `asset` — for a step with `needs` (waiting for a place/server) */
  waitCause?: WaitCause;
  /** the share of arrivals when nobody is on shift */
  arrivedOffShift?: number;
  id: string;
  /** DES (averaged over replications) */
  rho: number;
  wq: number;
  lq: number;
  blockedShare: number;
  /**
   * 🔴 THE STATION'S DENOMINATOR. Measured: the node `RARE` with a route
   * share of 0.001 printed `Wq=0, WqP50=0, WqP95=0` — a full set of percentiles
   * FROM 17 OBSERVATIONS, and nothing on screen said so. The global
   * "nothing to measure on" flag looks at the run as a whole and does not see such a station.
   */
  served: number;
  /** the analytic overlay */
  rhoAn: number;
  wqAn: number;
  /**
   * The mean number of servers ON SHIFT over the window (∫c dt / window). Present only
   * for stations with a schedule — next to the "staff" this is exactly the difference
   * the "servers = one number" model could not express.
   */
  serversMean?: number;
  /** the mean number of people busy with this station (present only with a pool) */
  poolLoad?: number;
  /** ρ is undefined — people are shared between stations (the label for the dash) */
  rhoUndefined?: 'shared-pool';
  /** waiting by class (mean over replications) */
  byClass?: Array<{
    id: string; priority: number; Wq: number; WqP95: number; served: number;
    abandonedCls?: number;
    /** in how many replications the class was served at all (the denominator for Wq/p95) */
    replicationsWithData: number;
    replications: number;
  }>;
  /**
   * Those who left FROM THIS node. Without the column the node's Wq
   * reads as "everyone waits this long", although it is computed OVER THOSE WHO WAITED IT OUT, and there was no way
   * to tell at which node the leads were lost. The same "metric over survivors"
   * defect, seen in the project several times.
   */
  abandoned?: number;
}

/**
 * The outcome for one person over a run (mean over replications).
 * ⚠ Not a ranking of employees: utilisation is mixed with which directions the person
 * got and how loaded they are.
 */
export interface SandboxResourceResult {
  id: string;
  /** the share of SHIFT time at work */
  utilization: number;
  served: number;
  switches: number;
  /** the share of the window when the person was on shift (only with a schedule) */
  availableShare?: number;
  /** the mean number of items in hand while busy (only with multitasking) */
  concurrentMean?: number;
  /** the share of the window with more than one item in hand */
  multiShare?: number;
  /** how much time the switches consumed */
  switchLost?: number;
  /** "on call" calls over the window and the total response (only for a person on duty) */
  calls?: number;
  callTime?: number;
  byStation: Array<{ station: string; served: number }>;
}

/** What a rule did over a run (mean over replications). */
/**
 * The outcome of a delay node, mean over replications.
 *
 * There is NEITHER a queue nor utilisation here: a road has none, and printing them
 * as zeros would be lying by silence. But there is "how many are in transit on average" —
 * a quantity a station does not have.
 */
export interface SandboxTransitResult {
  id: string;
  label?: string;
  /** the mean number IN TRANSIT (M/G/∞: must converge to λ·E[S]) */
  inTransitMean: number;
  /** the variance of the number in transit — equal to the mean under Poisson input */
  inTransitVar: number;
  /** the actual mean travel time over those who arrived */
  meanTime: number;
  entered: number;
  exited: number;
  /** arrived, but the next node did not accept — that is NOT the road any more */
  blockedMean: number;
  /** only for a batch — waiting for a trip on average, trips over the window, the mean size */
  heldMean?: number;
  batches?: number;
  meanBatch?: number;
  /** only for a place with a capacity — refusals to the source over the window */
  refusedIn?: number;
}

/**
 * If more than half of the waiting is "nobody on shift", the decision card must
 * say that its levers are not about this cause (the cure is shifts, the check is variants).
 */
export function causeNoteOf(perStation: Parameters<typeof whyWait>[0]): string | undefined {
  const w = whyWait(perStation);
  if (w === null || w.zone !== 'red') return undefined;
  return `Главная причина ожидания — ${w.value}. Рычаги ниже — про мощность и скорость шагов, а не про смены: `
    + 'лекарство по этой причине — смены и присутствие людей (проверяйте вариантами в «⇔ Сравнить»).';
}

/** Drops the marks of an owner that no longer exists (an item class, a person) — by path prefix. */
export function dropMarksOf(net: SandboxNet, prefix: string): SandboxNet {
  if (net.params === undefined) return net;
  const kept = Object.entries(net.params).filter(([p]) => !p.startsWith(prefix));
  if (kept.length === Object.keys(net.params).length) return net;
  const { params: _p, ...rest } = net;
  return kept.length > 0 ? { ...rest, params: Object.fromEntries(kept) } : rest;
}

export interface SandboxRuleResult {
  id: string;
  fired: number;
  activeShare: number;
  /** alarms cancelled before the reaction (only for rules with a delay) */
  cancelled?: number;
  /** person-time added over the window (only for "+people") */
  addedTime?: number;
}

/**
 * The hold belongs to the SOURCE — the queue of those waiting to enter is shared
 * by all rules that hold it.
 */
export interface SandboxHoldResult {
  source: string;
  /** arrived in total over the window — the denominator of "how much demand did not enter" */
  offered: number;
  held: number;
  heldMean: number;
  heldTime: number;
  heldAtEnd: number;
  /** the patience of held items is not spent — an assumption that must be shown */
  patienceIgnored?: true;
}

export interface SandboxRunResult {
  /**
   * The precision of the main numbers over replications and how many were needed (topping up to ±1%).
   * No field — a run without topping up (switched off, or an old result).
   */
  precision?: RunPrecision;
  /** lead time by class — p50/p95 as a mean over replications, n — the mean departed per replication */
  leadByClass?: Array<{ id: string; n: number; p50: number; p95: number }>;
  /** money on findings (only if the network has prices `net.costs`) — per week, with a 95% CI */
  money?: MoneyReport;
  /** by path tags — departed with the tag (mean per replication), the mean and p95 of their lead time (mean over replications) */
  tagged?: Array<{ tag: string; departed: number; leadMean: number; leadP95: number }>;
  perStation: SandboxStationResult[];
  /** rule outcomes; an empty array if there are no rules */
  perRule: SandboxRuleResult[];
  /** approvals after steps — mean over replications; empty — no approvals */
  perApproval: ApprovalSummary[];
  /** stand-up meetings after steps — mean over replications; empty — no meetings */
  perMeeting: MeetingSummary[];
  /** delay nodes; an empty array for networks without a road */
  perTransit: SandboxTransitResult[];
  /** the start hold by source */
  perHold: SandboxHoldResult[];
  /** by person; an empty array if there is no pool */
  perResource: SandboxResourceResult[];
  overlay: SandboxOverlay;
  leadP50: number;
  leadP95: number;
  throughput: number;
  /** the MEAN over replications (labelled "dropped/rep" in the UI), not a sum */
  dropped: number;
  /** got into the dead-letter queue, mean per replication */
  dlq: number;
  /** the share of entered items lost in the DLQ (Σdlq / Σarrivals) */
  dlqShare: number;
  /**
   * Left the queue without waiting it out (mean per replication). SEPARATE from `dropped`:
   * a refusal at the entry is cured by a buffer, leaving out of impatience — by response speed.
   */
  abandoned: number;
  /** the share of entered items that left without waiting it out */
  abandonedShare: number;
  /** the extra load from retries — attempts per entered item */
  retryAttemptsPerEntity: number;
  /** successes by attempt number (summed over replications) */
  successByAttempt: number[];
  replications: number;
  /**
   * The join summary, a MEAN over replications; absent if there are no barriers.
   * The key lesson lives here: `assemblyMean` is compared not with the mean over branches
   * but with the maximum — parallelism is paid for by waiting for the slowest branch.
   */
  joins?: Array<{
    id: string;
    /** assembled parents in total over replications (0 → times = NaN, "no data") */
    assembled: number;
    assemblyMean: number;
    assemblyP95: number;
    branchSojournMean: number[];
    branchWaitMean: number;
    lateBranches: number;
    orphanBranches: number;
  }>;
  /** how many parents were not assembled because of a lost branch (phantom WIP) */
  abortedParents?: number;
  /**
   * The number of replications with leadP95 ≤ the SLO of the source task (origin); null — origin
   * is not set. FOR REFERENCE: NOT the pass criterion (passing = passRate≥0.9 at R=100 with
   * λ jitter + the budget — in the Trainer).
   */
  sloRepsOk: number | null;
  /**
   * The shape of the lead time OVER ALL replications at once — histogram, CDF,
   * P99, maximum, skewness, P99/P50 and the shares over the threshold. Computed by `@ops/core`
   * (`leadDistribution`), not by the panel: the numbers on screen and in the export must
   * come from one code.
   */
  leadDist: LeadDistribution;
  /** raw replication results (with series) — the raw material for the "as is" export */
  reps: RunResult[];
  /** everything needed to repeat the run outside */
  meta: RunExportMeta;
  /**
   * 🔴 "NOTHING TO MEASURE ON" LIVED IN `message` AND WAS WIPED.
   *
   * The warning was printed only in the status line, while `result` went into the store
   * without a flag. Measured: one click on a neighbouring button (the cost curve) overwrote
   * the message with its own, the garbage run stayed and fed the curve, the artifact and
   * the export, and `meta.csv` was indistinguishable from an honest one.
   *
   * So the flag travels TOGETHER WITH THE RESULT: it survives any next
   * click, all consumers see it, and it gets into the export.
   */
  scarce: {
    /** got through in total over the run — the denominator of the POOLED sample */
    observed: number;
    /** per replication — the denominator of the means OVER REPLICATIONS */
    perReplication: number;
    /** the threshold compared against (per replication) */
    threshold: number;
    /**
     * 🔴 THE GATE'S DENOMINATOR DID NOT MATCH THE DENOMINATOR OF WHAT
     * IT GUARDS. The gate divides by replications, while the distribution panel builds
     * the shape from the POOLED sample (`pooledLeadDist`). Measured: λ=0.02,
     * R=50, window 110 → 101 observations (2.02 per replication) — for means over
     * replications that is a handful, while for the shape 101 values are fine, and the panel
     * honestly computed p95 = 2.563.
     *
     * So the flag names BOTH numbers and says which metrics are affected,
     * rather than passing one verdict on the whole screen. There is deliberately no second threshold here:
     * an invented constant for the pool would be exactly what this project has already
     * paid for ("a threshold not from its own measurement").
     */
    affects: 'per-replication' | 'both';
  } | null;
  /** the recording of the first replication by buckets — heat map frames */
  timeline: HeatFrame[];
  /** the cross-check of the verdicts of the recording and of the aggregates (they need NOT match) */
  agreement: BottleneckAgreement;
  /** how many times the congestion moved to another node */
  migrations: number;
  /** the queue maximum over the recording — the indicator scale */
  maxQueue: number;
  /** the same analysis context as in the Trainer */
  ctx: RunContext;
}

type StationPatch = Partial<Pick<SandboxStation, 'label' | 'serviceMean' | 'serviceCv' | 'shape' | 'servers' | 'inputCap' | 'approval' | 'meeting' | 'staffing' | 'dispatch'>>;

/** Where the network was loaded from ("🛠 to the constructor" from the trainer) — reference context. */
export interface SandboxOrigin {
  taskId: string;
  title: string;
  sloP95: number;
  budget: number;
  /**
   * true — the network was edited structurally/parametrically after loading:
   * a comparison with the task SLO is only indicative. label/positions are cosmetic
   * and do NOT set modified.
   */
  modified: boolean;
}

interface SandboxState {
  net: SandboxNet;
  seed: number;
  replications: number;
  /** the run itself tops up replications to ±1% on the main numbers (on by default) */
  autoPrecision: boolean;
  /**
   * The cap on topping up replications. Not exposed in the UI/CLI (the default is PRECISION_MAX_REPS = 200); precision locks
   * set PRECISION_LOCK_MAX_REPS (400) through setState. "↺ reset" restores the default.
   */
  precisionMaxReps: number;
  /** the event cap of the top-up — like `precisionMaxReps`: not exposed in the UI/CLI, the default is PRECISION_EVENT_CAP */
  precisionEventCap: number;
  warmup: number;
  horizon: number;
  /** a station id or 'SRC' */
  selectedId: string | null;
  /** saved (dragged) node positions; no key = auto-layout. COSMETIC: does not affect numbers */
  positions: Record<string, XY>;
  /** set after loadFromTask; cleared by "↺ reset" */
  origin: SandboxOrigin | null;
  issues: SandboxIssue[];
  result: SandboxRunResult | null;
  running: boolean;
  message: string;
  /** the active challenge: the source is locked, submission through submitChallenge */
  challenge: SandboxChallenge | null;
  /** the verdict of the last submission; a network edit clears it (otherwise it would lie) */
  challengeResult: ChallengeVerdict | null;
  /** the list of saved networks (name+ts) for the "💾 my networks" panel */
  savedNets: Array<{ name: string; ts: number }>;
  /**
   * The TENANT's directory of directions, read from a GPI export. `null` — no export
   * was given, the default six branches are in effect.
   *
   * 🔴 Why in the store and not in the panel: a direction is chosen in the node INSPECTOR, while
   * the tenant file is loaded in the export panel — if the directory lived in the panel,
   * the inspector would keep offering a foreign default, and nodes would go to "system",
   * which the tenant may not have at all (then the GPI domain editor answers
   * 409 and the fix has to be made elsewhere).
   */
  gpiDomains: GpiDomain[] | null;
  /** the name of the file the directory was taken from — so that the screen shows whose it is */
  gpiDomainsSource: string | null;
  /** the undo stack: up to UNDO_MAX earlier networks (positions are NOT rolled back — cosmetic) */
  undoStack: SandboxNet[];

  /** the recording frame number; null — show the run aggregates, not a moment */
  frame: number | null;
  setFrame: (i: number | null) => void;

  /* ── the lead time distribution ── */
  /**
   * The SLO threshold for the share over the threshold. `null` — there is NO threshold, and the share is not shown
   * at all: the threshold is about the business, and the tool has no right to invent it (the same rule
   * as in the engine's `DistributionCfg.slo`).
   */
  sloThreshold: number | null;
  /**
   * Changing the threshold does NOT require a run: the physics does not depend on it. But EVERYTHING
   * must be recomputed — the screen, `meta` and the `leadDist` of every replication — otherwise
   * the export would stay with the old threshold under a new number on screen.
   */
  setSloThreshold: (v: number | undefined) => void;
  /** loads a comparison scene (bimodal / its single-peak twin) */
  loadDistScene: (id: string) => void;

  /* ── unit economics ── */
  economics: EconomicsSpec;
  setEconomics: (patch: Partial<EconomicsSpec>) => void;
  /** the U-curve over the number of servers of the selected station */
  curve: CostCurve | null;
  curveRunning: boolean;
  buildCurve: (stationId: string) => Promise<void>;

  /* ── the decision artifact ── */
  decision: DecisionArtifact | null;
  decisionRunning: boolean;
  /** one-off prices of interventions (entered by the user; not set ≠ zero) */
  capex: Partial<Record<LeverKind, number>>;
  setCapex: (kind: LeverKind, value: number | undefined) => void;
  /** a search over interventions × parameter scenarios; requires a fresh run (the congestion trace is needed) */
  buildDecisionArtifact: () => Promise<void>;
  /** a search over the MODEL's levers (`net.levers`) — the same numbers as `ops optimize`; `net` — for which network */
  leverCard: { net: SandboxNet; run: LeverRun; report: OptReport; card: LeverCard } | null;
  /**
   * A refusal of the lever search (an `optimize` error) — for which network and run, and why. The report panel shows
   * it as a "no data: the lever search refused: …" section (like `ops report --levers`), not only in the message line.
   * A new search clears it; a card and a refusal do not coexist.
   */
  leverCardError: { net: SandboxNet; run: LeverRun; error: string } | null;
  buildLeverCard: () => Promise<void>;

  select: (id: string | null) => void;
  setSeed: (n: number) => void;
  setReplications: (n: number) => void;
  /** precision top-up on/off (the R field switches it off by itself; this brings it back) */
  setAutoPrecision: (on: boolean) => void;
  /** Warm-up and horizon together — the observation window must not collapse. */
  setRunWindow: (warmup: number, horizon: number) => void;
  /**
   * Besides λ and cv the source accepts a λ(t) PROFILE. `profile: undefined`
   * is a meaningful value "return to a constant flow", so the patch
   * distinguishes "field not passed" from "undefined passed".
   */
  setSource: (patch: Partial<{ lambda: number; cv: number; shape: SandboxStation['shape']; profile: RateProfile | undefined; patienceMean: number | undefined }>) => void;
  updateStation: (id: string, patch: StationPatch) => void;
  /** the linkage of a person's presence (block, h); undefined — "every step anew" */
  setResourceBlock: (resourceId: string, block: number | undefined) => void;
  /** schema fields outside physics — calibration targets, finding prices, levers, the optimisation goal */
  setNetExtras: (patch: Partial<Pick<SandboxNet, 'calibration' | 'costs' | 'levers' | 'optimize'>>) => void;
  /** a label edit is cosmetic: does NOT invalidate the run (bypasses the withNet reset) */
  setLabel: (id: string, label: string) => void;
  /**
   * The business description of a node for the GPI link (name, direction, result,
   * what is handed over, acceptance, visibility to the customer). Texts are NOT physics: no number
   * changes, so the run is NOT invalidated (as with `setLabel`).
   * An edit of a non-existing node is a refusal with the reason in `message`, not a silent
   * ghost in `business` (it would go into the file and keep the node on the GPI map).
   */
  setBusiness: (id: string, patch: BusinessPatch) => void;
  /**
   * The step's department (a name or id; empty — clear; a new one is created). Org structure, not physics: the run stays alive.
   * In the STOP phase of a diagnosis — only an existing department (a new name is a refusal with the lock message).
   */
  setDepartment: (id: string, name: string) => void;
  /**
   * The step assumption "a queue until the shift is normal because…" (`stations[].queueUntilShift`) — set or
   * cleared by hand. Empty — clear. It does not change the physics (the run stays alive) but changes the meaning of finding L004 — closed in the STOP phase.
   */
  setQueueUntilShift: (id: string, why: string) => void;
  /**
   * Edits of departments and of the income of roles and people go through NAMED actions (`logic/motivation-edit.ts`), not
   * a function: the name shows whether it is cosmetic or semantic. Not physics — the run, the curve and the verdict stay alive — but the edit goes
   * into the ↶/↷ history and sets "scene changed". Semantic ones (income, requirements, source role, department membership, a person's department and
   * income) are locked in the STOP phase of a diagnosis like other edits; a department label is cosmetic (like a step name).
   */
  orgRenameDepartment: (id: string, title: string) => void;
  orgAddDepartment: (title: string) => void;
  orgRemoveDepartment: (id: string) => void;
  orgUpdateRole: (id: string, patch: Partial<Pick<DepartmentDef, 'income' | 'requires' | 'drawnFrom'>>) => void;
  orgSetPersonDepartment: (personId: string, depId: string | undefined) => void;
  orgSetPersonIncome: (personId: string, income: RoleIncome | undefined) => void;
  /** the mark/range of a number ("S1.serviceMean"); undefined — clear. A description, not physics: the run stays alive. */
  setParamMark: (path: string, mark: ParamMark | undefined) => void;
  /** a person chose a mark (measurement/conditional/…) — a claim about the CURRENT number (`retagMark`) */
  retagParamMark: (path: string, tag: ParamTag | undefined) => void;
  /** a number in one action — value, range, source, "decided" (`enterNumber`). Returns the refusal reason or null. */
  enterParamNumber: (path: string, input: EnterInput) => string | null;
  /** records a claim in the feed (not physics: the run stays alive). Returns the refusal reason or null. */
  addClaim: (input: ClaimInput) => string | null;
  /** removes a claim from the feed */
  removeClaim: (id: string) => void;
  /** accepts a claim's number into the model (`acceptClaim` → `enterNumber`). The refusal reason or null. */
  acceptClaim: (id: string) => string | null;
  /** a range from claims → the mark of the number (min–max). Not physics: the run stays alive. The refusal reason or null. */
  takeClaimRange: (path: string) => string | null;
  setGpiDomains: (domains: GpiDomain[] | null, source: string | null) => void;
  setEdge: (id: string, index: number, patch: Partial<SandboxEdge>) => void;
  addEdge: (id: string) => void;
  /** a return for rework in one action — share p, the other exits split 1 − p in the earlier proportion */
  addRework: (id: string, to: string, p: number) => void;
  /** a retry of the attempt in words — "failed with p → retry after a pause, up to N times, then lost" */
  setRetryLoop: (id: string, p: number, repeats: number, pause: number | null) => void;
  /** removes the step's retry: the share of the retry loop returns to the forward exits */
  removeRetryLoop: (id: string) => void;
  removeEdge: (id: string, index: number) => void;
  addStation: (afterId: string | null) => void;
  /** on a conflict between entry and exit retries `choice` is required (without it — a loud refusal) */
  removeStation: (id: string, choice?: RetryConflictChoice) => void;
  /* ── the people pool ── */
  /** switches a station between "its own servers" and "people from the pool" */
  setStationPooled: (id: string, pooled: boolean) => void;
  /** adds a person (by default — a skill for all pool stations with speed 1) */
  addResource: () => void;
  removeResource: (id: string) => void;
  /** a skill: speed > 0 — present, undefined — remove the skill */
  setSkill: (resourceId: string, stationId: string, speed: number | undefined) => void;
  setResourceLabel: (resourceId: string, label: string) => void;
  /** the rate of a step (its own people) or of a pool person per time unit; undefined — clear (the training server price) */
  setRate: (kind: 'station' | 'person', id: string, rate: number | undefined) => string | null;
  /** a person's shift: undefined — always available */
  /** `dropBlock` — drop the linkage in the same edit (one undo entry, undo does not produce an invalid network) */
  setResourceShift: (resourceId: string, shift: SandboxResource['staffing'], dropBlock?: boolean) => void;
  /** how many items in hand and what picking up a new one costs */
  setMultitask: (resourceId: string, patch: { concurrency?: number; switchCost?: number }) => void;
  /* ── item classes ── */
  addClass: () => void;
  removeClass: (id: string) => void;
  updateClass: (id: string, patch: Partial<Omit<SandboxClass, 'id'>>) => void;
  /* ── "IF … THEN hold the start" rules ── */
  addRule: () => void;
  removeRule: (id: string) => void;
  updateRule: (id: string, patch: Partial<Omit<SandboxRule, 'id'>>) => void;
  /** "+ branch": a parallel station 50/50 from the parent (logic/sandbox.addBranch) */
  addBranch: (parentId: string) => void;
  /**
   * Turns a step into parallel branches with a join (or takes them apart again).
   * The difference from addBranch is fundamental: there it is XOR (an item goes to one of the branches),
   * here AND (it goes to all and waits for the join).
   */
  makeParallel: (stationId: string, k: number) => void;
  unmakeParallel: () => void;
  /** the node position after a drag — cosmetic: does NOT invalidate result */
  setPosition: (id: string, pos: XY) => void;
  /** "🛠 to the constructor": a network from the task + the player's actual solution */
  /** `confirmed` — the caller has already asked (the task dock: the question comes BEFORE the task change); otherwise the guard asks. */
  loadFromTask: (task: Task, config: Config, confirmed?: boolean) => void;
  /** async: replications in chunks per macrotask (the tab stays responsive, running gets rendered) */
  run: () => Promise<void>;
  reset: () => void;

  /* ── challenges ── */
  startChallenge: (id: string) => void;
  exitChallenge: () => void;
  /** submission: R=hiddenSeeds hidden replications with λ jitter, in chunks; verdict + journal */
  submitChallenge: () => Promise<void>;

  /* ── polish ── */
  applyPreset: (id: string) => void;
  /** "💾" = a commit to the "fact" branch with a "why"; `revertOf` — a revert commit */
  saveNet: (name: string, why?: string, revertOf?: string) => Promise<boolean>;
  /** the history of the current system (a saved network only; null for a draft and a task) */
  history: { systemId: string; commits: VersionCommit[]; refs: VersionRef[] } | null;
  refreshHistory: () => Promise<void>;
  /** a rollback = a new commit with the snapshot of the chosen version (history is not rewritten) */
  rollbackTo: (commitId: string) => Promise<void>;
  /** a version tag (with the data period) */
  tagVersion: (commitId: string, name: string, period?: { from: string; to: string }) => Promise<void>;
  /** the semantic diff of two versions (a → b) */
  diffVersions: (a: string, b: string) => Promise<SemanticDiff>;
  loadNet: (name: string) => Promise<void>;
  deleteNet: (name: string) => Promise<void>;
  refreshNets: () => Promise<void>;
  exportJson: () => string;
  /** JSON import: parse + validateSandbox; broken JSON → message, not a crash */
  importJson: (text: string) => void;
  /** Accepts a network built from the user's measurements (the data tab). */
  adoptNet: (net: SandboxNet, note: string) => void;
  /**
   * Shows a variant ("as is" / "as it could be"). The variant's network and positions
   * replace the canvas by the same path as an import (`withNet`: edge keys, validation, run
   * reset), but switching writes no undo (↶) — a variant has its own history.
   * Layer values and the system are shared by the variants. false — a refusal (the diagnosis lock).
   */
  loadVariantNet: (net: SandboxNet, positions: Record<string, XY>, note: string) => boolean;
  /** ↶: a rollback to the previous network from the undo stack (invalidates result) */
  undo: () => void;
  /**
   * The redo stack. "↶" puts the removed network here with the layer values of its system;
   * "↷" brings it back. Any NEW network edit (or replacing the whole network) clears the stack — that history branch is gone.
   */
  redoStack: RedoEntry[];
  /** ↷: redoes the last undone step (invalidates result, like any edit) */
  redo: () => void;

  /* ── the Designer: layers next to the graph ── */
  /** which system is on the canvas — part of the key of layer values (see logic/layers/system.ts) */
  systemId: string;
  /** the layer values of ALL loaded systems: key "system|layer|target" → fields */
  layerValues: LayerValues;
  /** which layers are on (rings, cards, "all layers"); `soon` layers cannot be turned on */
  layersOn: Record<LayerId, boolean>;
  /** the active layer: its inspector section is expanded, its tools are in the strip */
  activeLayer: LayerId;
  layersConfig: LayersConfig;
  /**
   * LAYER SNAPSHOTS NEXT TO THE UNDO STACK: `layerUndo[i]` — the system and its values
   * at the moment the canvas held the network `undoStack[i]`. "↶" brings back the network AND
   * the layers together, including across a system change (preset, network load).
   * Maintained by one subscription (below), not in every action.
   */
  layerUndo: LayerSnapshot[];
  /** internal: the current network replacement is a "new network" boundary (see LayerSnapshot.boundary) */
  layerBoundary: boolean;
  setLayerField: (layer: ValueNs, targetId: string, field: string, value: number | string | boolean | null | undefined) => void;

  /* ── the Designer: the variable system ── */
  /**
   * The catalogue of variable passports. GLOBAL (not per system): "step time" is
   * one quantity for all models; values are each system's own
   * (layerValues, the 'vars' space). Written to Dexie at once (like a setting),
   * not part of the network undo.
   */
  variables: VarDef[];
  /** adds or replaces a passport by id */
  upsertVariable: (def: VarDef) => void;
  removeVariable: (id: string) => void;
  /** erases inputs with this id in all systems in memory (explicitly, from the editor) */
  wipeVarInputs: (id: string) => void;
  /** a variable input at a target (a node, an edge "from>to", a person, @system, @period); undefined — erase */
  setVarInput: (varId: string, target: string, rec: InputRecord | undefined) => void;
  /** Writes a cyber-layer model record; a refusal (a secret, an extra field, a broken reference) is a loud message, nothing is saved. */
  putCyberItem: (kind: CyberKind, x: Record<string, unknown> | { id: string; delete: true }) => boolean;
  /** Findings with a FAIR estimate go to the registry (the status and plan of existing ones are kept). Returns how many were written. */
  sendCyberToRegistry: () => number;
  toggleLayer: (id: LayerId) => void;
  setActiveLayer: (id: LayerId) => void;
  setLayersConfig: (patch: Partial<LayersConfig>) => void;
}

/** A layer is turned on only if it is active (not "soon"). */
const LAYER_ACTIVE: Record<LayerId, boolean> = Object.fromEntries(
  // the owner's decision: all active layers are ON by default. A layer without data is neutral
  // (key-nodes.ts, countedLayers) — turning "Systems" off by default used to hide a threshold bug
  LAYERS.map((l) => [l.id, l.status === 'active']),
) as Record<LayerId, boolean>;

/**
 * LAYER VALUES BEHAVE LIKE THE NETWORK: to disk — only
 * on "💾 Save", as a whole, together with the network; from disk — only on "📂",
 * in one step with the network. Writing "on every edit" diverged from the network, which
 * is written only by the button: the disk ended up holding values of nodes that are not in
 * the saved network, and a rollback erased what was saved.
 */
function layerRecords(values: LayerValues, systemId: string): SavedLayerValue[] {
  const ts = Date.now();
  const out: SavedLayerValue[] = [];
  for (const [key, fields] of Object.entries(valuesForSystem(values, systemId))) {
    const p = parseKeyFor(systemId, key);
    if (p !== null) out.push({ key, systemId, layerId: p.layer, targetId: p.targetId, fields, ts });
  }
  return out;
}

/**
 * The "💾" queue: saves run strictly one at a time, in click order.
 * Parallel transactions of one name interleaved and left on disk
 * the union of two snapshots.
 */
let saveQueue: Promise<void> = Promise.resolve();

/**
 * The executor of run replications. By default — the main thread (tests, an environment without
 * Worker); main.tsx installs a worker pool factory — the pool is created on the first ▶.
 */
let repExecFactory: (() => RepExecutor) | null = null;
let repExec: RepExecutor | null = null;
let repParallel = 1;
export function setRepExecutorFactory(f: (() => RepExecutor) | null, parallel = 1): void {
  repExecFactory = f;
  repExec = null;
  repParallel = f === null ? 1 : Math.max(1, parallel);
}

/**
 * The event budget protected the MAIN thread from freezing. In a worker pool
 * replications run simultaneously and do not hold the tab — the budget is computed per wave
 * of parallel replications (as if R were ⌈R / workers⌉). Without a pool — as before.
 */
function runBudget(replications: number): number {
  return SANDBOX_EVENT_BUDGET * Math.max(1, Math.min(repParallel, replications));
}
/** the same executor (workers) as the ▶ button uses — for comparing variants with precision top-up */
export function currentRepExecutor(): RepExecutor {
  return repExecutor();
}
function repExecutor(): RepExecutor {
  if (repExec === null) repExec = repExecFactory?.() ?? syncExecutor;
  return repExec;
}

/**
 * A network from the past (↶, a version rollback) comes back with ITS
 * OWN id counters — take the maximum with the current ones, otherwise deleted ids
 * would be issued again.
 */
function seqsForward(back: SandboxNet, cur: SandboxNet): SandboxNet {
  const seq = (a: number | undefined, b: number | undefined): number | undefined =>
    (a === undefined && b === undefined ? undefined : Math.max(a ?? 0, b ?? 0));
  const idSeq = seq(back.idSeq, cur.idSeq);
  const edgeSeq = seq(back.edgeSeq, cur.edgeSeq);
  const personSeq = seq(back.personSeq, cur.personSeq);
  return {
    ...back,
    ...(idSeq !== undefined ? { idSeq } : {}),
    ...(edgeSeq !== undefined ? { edgeSeq } : {}),
    ...(personSeq !== undefined ? { personSeq } : {}),
  };
}

/**
 * Writes a version of the system — a commit to "Fact" from the current head; the "what" is
 * the semantic diff from the parent's snapshot. The head has moved ahead — a loud refusal (db.ts).
 */
async function writeVersion(systemId: string, snap: ModelSnapshot, why: string, revertOf?: string): Promise<VersionCommit> {
  const { commits, refs } = await loadHistory(systemId);
  const bk = refKey(systemId, 'branch', MAIN_BRANCH);
  const head = refs.find((r) => r.key === bk)?.commit;
  let what = 'первая версия';
  if (head !== undefined) {
    const hc = commits.find((c) => c.id === head);
    const ps = hc === undefined ? undefined : await loadSnapshot(hc.snapshot);
    what = ps === undefined ? '⚠ снимок родителя не найден' : diffSummary(semanticDiff(ps, snap));
  }
  const hash = snapshotHash(snap);
  const c = makeCommit({
    systemId, parents: head === undefined ? [] : [head], snapshot: hash, why: why.trim(), what, ts: Date.now(),
    ...(revertOf !== undefined ? { revertOf } : {}),
  });
  await commitVersion({ hash, snapshot: snap }, c, bk, head);
  return c;
}

/**
 * The generation of the network on the canvas: grows on every "new network" (preset, import,
 * 📂, task, reset). "💾" renames the system only if no other network appeared on
 * the canvas during the write (an import during
 * "💾" used to get the name of the saved network).
 */
let netGeneration = 0;
/** "↷" is in progress — the growth of the undo stack caused by it does not count as a new edit (does not clear the redo stack) */
let redoing = false;

/** saving/deleting a network renames the system — redo entries follow it (like layerUndo) */
function rekeyRedo(stack: readonly RedoEntry[], from: string, to: string): RedoEntry[] {
  return stack.map((r) => (r.systemId === from ? { ...r, systemId: to, values: rekeySystem(r.values, from, to) } : r));
}

/** The prices of the money screen (keys `ECONOMICS_COST_KEYS`) — from `cur`, other prices (of findings) — from `next`. Empty — undefined. */
function carryPriceKeys(next: SandboxNet['costs'], cur: SandboxNet['costs']): SandboxNet['costs'] {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next ?? {})) if (!(ECONOMICS_COST_KEYS as readonly string[]).includes(k)) out[k] = v;
  for (const k of ECONOMICS_COST_KEYS) if (cur?.[k] !== undefined) out[k] = cur[k];
  return Object.keys(out).length > 0 ? out as NonNullable<SandboxNet['costs']> : undefined;
}

/** step and people names, the business description — from the current network for nodes present in both; the claim feed — the current one (texts are not physics and are not written to history) */
function keepDescriptions(next: SandboxNet, cur: SandboxNet): SandboxNet {
  // a rate is money, not physics (like a name): it is edited bypassing history, ↶/↷ do not roll it back
  const stations = next.stations.map((s) => {
    const c = cur.stations.find((x) => x.id === s.id);
    if (c === undefined) return s;
    const { label: _l, rate: _r, ...rest } = s;
    return { ...rest, ...(c.label !== undefined ? { label: c.label } : {}), ...(c.rate !== undefined ? { rate: c.rate } : {}) };
  });
  // the description of a node that exists now and leaves with this step is not carried over (otherwise a "ghost" in the export);
  // a node present in both — the current one (including "cleared"); a returned one — from the entry; other keys (forks, descriptions
  // from a file without a node) the tool does not touch — the current ones
  const nodeIds = (n: SandboxNet) => new Set([...n.stations, ...(n.transits ?? []), ...(n.joins ?? []), ...(n.forks ?? [])].map((x) => x.id));
  const curIds = nodeIds(cur);
  const nextIds = nodeIds(next);
  const business: NonNullable<SandboxNet['business']> = {};
  for (const k of new Set([...Object.keys(next.business ?? {}), ...Object.keys(cur.business ?? {})])) {
    if (curIds.has(k) && !nextIds.has(k)) continue;
    const v = nextIds.has(k) && !curIds.has(k) ? next.business?.[k] : cur.business?.[k] ?? (curIds.has(k) ? undefined : next.business?.[k]);
    if (v !== undefined) business[k] = v;
  }
  // the name of a pool person is also edited bypassing history (setResourceLabel)
  const resources = next.resources?.map((r) => {
    const c = cur.resources?.find((x) => x.id === r.id);
    if (c === undefined) return r;
    const { label: _l, rate: _r, ...rest } = r;
    return { ...rest, ...(c.label !== undefined ? { label: c.label } : {}), ...(c.rate !== undefined ? { rate: c.rate } : {}) };
  });
  // the claim feed is a record of a conversation, not physics: ↶/↷ of a number edit do not roll it back
  // a department label is like a step name (orgRenameDepartment bypasses history): for a department that exists now — the current one
  const departments = next.departments?.map((d) => {
    const c = cur.departments?.find((x) => x.id === d.id);
    if (c === undefined) return d;
    const { title: _t, ...rest } = d;
    return c.title !== undefined ? { ...rest, title: c.title } : rest;
  });
  // the prices of the money screen (`net.costs`, EconomicsSpec keys) are money, not physics, like a rate:
  // they are edited bypassing history, ↶/↷ of an edit inside a network do not roll them back — the current ones are taken (the screen == net.costs always)
  const costs = carryPriceKeys(next.costs, cur.costs);
  const { business: _b, resources: _r, claims: _c, departments: _d, costs: _co, ...base } = next;
  return {
    ...base, stations,
    ...(costs !== undefined ? { costs } : {}),
    ...(departments !== undefined ? { departments } : {}),
    ...(resources !== undefined ? { resources } : {}),
    ...(Object.keys(business).length > 0 ? { business } : {}),
    ...(cur.claims !== undefined ? { claims: cur.claims } : {}),
  };
}
/** the network removed by "↶" and the layer values of its system at that moment */
export interface RedoEntry {
  net: SandboxNet; systemId: string; values: LayerValues;
  /** the undone step was a replacement of the whole network — redo returns it as is, with its names */
  boundary?: boolean;
}

/**
 * Reads the system's values from disk. There is NO IndexedDB AT ALL (`MissingAPIError`:
 * tests, restricted browser modes) — then there can be no saved
 * values: empty. Any OTHER read failure is rethrown — "📂" then does not
 * open the network instead of passing the failure off as "no values".
 */
async function readLayerValues(systemId: string): Promise<SavedLayerValue[]> {
  try {
    return await listLayerValues(systemId);
  } catch (e) {
    if (e instanceof Error && e.name === 'MissingAPIError') return [];
    throw e;
  }
}

/** A new network in the draft — a patch into THE SAME `set` as the network itself (the undo snapshot takes the previous state). */
function draftPatch(values: LayerValues): Pick<SandboxState, 'systemId' | 'layerValues' | 'layerBoundary'> {
  return { systemId: DRAFT_SYSTEM, layerValues: dropSystem(values, DRAFT_SYSTEM), layerBoundary: true };
}

/**
 * private reference case: the values of the system's "People" layer → the `people` field of the scene file (family/critical for a step, on-duty for
 * a person). The selection of fields and network ids is in `exportSandbox` (cleanPeople).
 */
export function peopleForExport(values: LayerValues, systemId: string): PeopleExport {
  const out: PeopleExport = {};
  for (const [k, v] of Object.entries(valuesForSystem(values, systemId))) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.layer !== 'people') continue;
    const f: PeopleFields = {};
    if (typeof v['family'] === 'string') f.family = v['family'];
    if (typeof v['critical'] === 'boolean') f.critical = v['critical'];
    if (typeof v['service'] === 'boolean') f.service = v['service'];
    if (Object.keys(f).length > 0) out[p.targetId] = f;
  }
  return out;
}

/** The fields of the `people` file field (family/critical/on-duty) — removed from the values of the system's "People" layer; other layer fields are intact. */
function withoutPeopleFields(values: LayerValues, systemId: string): LayerValues {
  let next = values;
  for (const k of Object.keys(values)) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.layer !== 'people') continue;
    for (const f of ['family', 'critical', 'service'] as const) next = setField(next, systemId, 'people', p.targetId, f, undefined);
  }
  return next;
}

/** The `people` field of the file → the values of the system's "People" layer (over what came in `layers`: field by field). */
export function peopleIntoValues(values: LayerValues, systemId: string, people: PeopleExport): LayerValues {
  let next = values;
  for (const [id, f] of Object.entries(people)) {
    for (const [name, v] of Object.entries(f) as [keyof PeopleFields, string | boolean | undefined][]) {
      if (v !== undefined) next = setField(next, systemId, 'people', id, name, v);
    }
  }
  return next;
}

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

/**
 * Applies an edit to ALL edges of the network: stations, transits, barriers.
 *
 * One place instead of three traversals: a route by class lives on any node with
 * a fork, and a class edit forgotten in one of the lists leaves a network
 * that refers to a non-existing class — exactly what was once
 * found in `removeClass`.
 */
function mapNetEdges(net: SandboxNet, f: (e: SandboxEdge) => SandboxEdge): SandboxNet {
  return {
    ...net,
    stations: net.stations.map((s) => ({ ...s, out: s.out.map(f) })),
    ...(net.transits ? { transits: net.transits.map((t) => ({ ...t, out: t.out.map(f) })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: j.out.map(f) })) } : {}),
  };
}

/**
 * 🔴 The mean over replications WITH DATA, not over all of them.
 *
 * A plain `mean` does not ignore NaN, so ONE replication in which the class was not
 * served even once erased the result of the others. Measured (λ=1.02,
 * classes 0.995/0.005, R=10): the `served` of the outlier by replication
 * `[37,0,0,28,20,0,7,0,0,0]` — in FOUR of ten the class was served, the mean
 * wait over them ≈1959, while the table printed a self-contradictory row:
 * served 11, Wq a dash, p95 a dash.
 *
 * It also returns HOW MANY replications gave data: a dash without this number
 * reads as "no data at all", and these are different things.
 */
export const meanDefined = (xs: number[]): { value: number; n: number } => {
  const ok = xs.filter((x) => Number.isFinite(x));
  return { value: ok.length === 0 ? Number.NaN : ok.reduce((a, b) => a + b, 0) / ok.length, n: ok.length };
};

/**
 * Every structural/parametric edit of the network → validation is recomputed (including
 * the event budget for the current horizon/replications) + the stale
 * result is reset (both the ordinary one and the challenge verdict) + origin.modified=true
 * + the previous network is pushed to the undo stack.
 */
/**
 * An edge edit; the target changed — it is another edge, the key is removed
 * (`withNet` will issue a new one), otherwise the values of edge S1→S2 would move to S1→S3.
 */
/**
 * Whose edge carries the share mark `step.to.target` when two edges lead to the target (temporarily:
 * "+ edge" gives {SINK, 0}). A mark is set only on an unambiguous path (`setMark`), and an edge that came to the target later
 * ("+ edge", a target change) gets a NEW, larger key — so the owner is the one that has led to the target longer: the smaller key
 * (a network without keys, a test literal — the first in order). The owner's index in `out`; -1 — no edges lead to the target.
 */
function markOwner(st: SandboxStation, to: string): number {
  const num = (e: SandboxEdge): number => (e.key !== undefined && /^e\d+$/.test(e.key) ? Number(e.key.slice(1)) : Infinity);
  let best = -1;
  st.out.forEach((e, i) => {
    if (e.to !== to) return;
    if (best < 0 || num(e) < num(st.out[best]!)) best = i;
  });
  return best;
}

/**
 * The share mark of edge `index` of step `id` — remove it if this edge is its owner (`markOwner`) and it leaves the target (a target
 * change, a deletion). There used to be a `pruneMarks` over the whole network here: it also removed the mark of a LIVE edge while the path was temporarily
 * ambiguous, and when the owner left it handed the mark to the new edge with share 0.
 */
function dropLeavingMark(net: SandboxNet, id: string, index: number): SandboxNet {
  const st = net.stations.find((s) => s.id === id);
  const e = st?.out[index];
  if (st === undefined || e === undefined || net.params === undefined) return net;
  const path = edgePath(id, e.to);
  if (net.params[path] === undefined || markOwner(st, e.to) !== index) return net;
  const { [path]: _gone, ...params } = net.params;
  const { params: _old, ...rest } = net;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

function retarget(e: SandboxEdge, patch: Partial<SandboxEdge>): SandboxEdge {
  const next = { ...e, ...patch };
  if (patch.to !== undefined && patch.to !== e.to) delete next.key;
  return next;
}

function withNet(
  net: SandboxNet,
  s: {
    net: SandboxNet;
    horizon: number;
    replications: number;
    origin: SandboxOrigin | null;
    undoStack: SandboxNet[];
  },
): Pick<SandboxState, 'net' | 'issues' | 'result' | 'frame' | 'curve' | 'decision' | 'origin' | 'challengeResult' | 'undoStack' | 'economics'> {
  // any edit and any load of a network pass through here — edges without
  // a key (addEdge, old networks) get a key. Comparing with the previous network here
  // is NOT ALLOWED: on a load it is a foreign network, and its e1 is not the same edge. A change of an edge's
  // ends removes the key in the action itself (`updateEdge`) and in the pure reducers.
  // A copy — an edit shares edge objects with the previous network (the undo history)
  net = ensureEdgeKeys(structuredClone(net));
  return {
    net,
    issues: validateSandbox(net, { horizon: s.horizon, replications: s.replications, eventBudget: runBudget(s.replications) }),
    result: null,
    // the recording frame dies together with the recording — otherwise the player shows a moment
    // from a run that no longer exists
    frame: null,
    curve: null, // the curve was about another network
    decision: null, // the verdict was about another network — and that is not "stale" but "lying"
    challengeResult: null,
    origin: s.origin === null ? null : { ...s.origin, modified: true },
    undoStack: [...s.undoStack.slice(-(UNDO_MAX - 1)), s.net],
    // the prices of the money screen — from the network's price table (`net.costs`); no keys — the training ones, as in old files
    economics: economicsOf(net),
  };
}

/**
 * An edit of the ORG STRUCTURE (departments, the income of roles and people, a step's department) is not physics: the run, the curve and the verdict stay alive
 * (it does not go into the engine or the hash, `hashableNet`), but the network is different — the previous one goes to the undo stack (↶/↷ bring it back),
 * the scene is "changed". An edit without changes (the same value) does not litter the history.
 */
function withOrgNet(
  next: SandboxNet,
  s: { net: SandboxNet; origin: SandboxOrigin | null; undoStack: SandboxNet[] },
): Partial<Pick<SandboxState, 'net' | 'origin' | 'undoStack' | 'message'>> {
  if (JSON.stringify(next) === JSON.stringify(s.net)) return { message: '' };
  return {
    net: next,
    message: '',
    origin: s.origin === null ? null : { ...s.origin, modified: true },
    undoStack: [...s.undoStack.slice(-(UNDO_MAX - 1)), s.net],
  };
}

/** The network without the org structure (departments, the department of a step/road/person, a person's income) — for "differ only by org". */
function orgFree(n: SandboxNet): unknown {
  const { departments: _d, ...rest } = n;
  return {
    ...rest,
    stations: n.stations.map(({ department: _x, ...st }) => st),
    ...(n.resources !== undefined ? { resources: n.resources.map(({ department: _x, income: _i, ...r }) => r) } : {}),
    ...(n.transits !== undefined ? { transits: n.transits.map(({ department: _x, ...t }) => t) } : {}),
  };
}
/** JSON with keys in alphabetical order: key order (a rollback rebuilds objects) does not make networks "different". */
const canonJson = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (v !== null && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : v));
/** Two networks differ ONLY by org structure — an undo/redo of such an edit does not drop the run. */
export function onlyOrgDiffers(a: SandboxNet, b: SandboxNet): boolean {
  return canonJson(orgFree(a)) === canonJson(orgFree(b));
}

/**
 * The STOP phase of a diagnosis locks network edits.
 *
 * The lock is in the STORE, not in `disabled` on the inputs: a UI block is bypassed
 * by presets, "+ station", JSON import and node dragging, i.e. it is not
 * a lock at all. There is one point of refusal — the mutating action.
 *
 * The meaning of the phase: the Constructor lets you turn any knob, so without the lock
 * a failure would be cured at random, and the "why it did not converge" analysis would lose its subject.
 * Cosmetics (a label, a node position) are not blocked — they do not change the physics.
 */
const DROPPABLE = [['result', 'прогон'], ['curve', 'кривая затрат'], ['decision', 'артефакт решения'], ['challengeResult', 'вердикт челленджа']] as const;
type Droppable = { [K in (typeof DROPPABLE)[number][0]]: unknown };
/** which of the results exist now (and will be dropped by an edit of run parameters) — by name. */
const heldResults = (s: Droppable, keys: ReadonlyArray<(typeof DROPPABLE)[number][0]> = ['result', 'curve', 'decision']): string[] =>
  DROPPABLE.filter(([k]) => keys.includes(k) && s[k] !== null).map(([, name]) => name);
const hadResults = (s: { result: unknown; curve: unknown; decision: unknown }): boolean => s.result !== null || s.curve !== null || s.decision !== null;

/**
 * Applies a number entry (`enterNumber`, `acceptClaim`). The number differs — the run and the decision were about the previous network
 * (like any number edit); the same number — only the mark: the run stays alive, the rows of the decision card are recomputed.
 * The previous refusal is cleared SEPARATELY, and the network is set without touching the message — otherwise the subscriber that
 * reports what the change dropped sees a message change and stays silent (the frequent "made a mistake → fixed it" path).
 */
function applyEnter(r: EnterResult): void {
  const st = useSandboxStore.getState();
  if (r.changed) {
    if (st.message !== '') useSandboxStore.setState({ message: '' });
    useSandboxStore.setState(withNet(r.net, useSandboxStore.getState()));
  } else {
    const d = st.decision;
    useSandboxStore.setState({ net: r.net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(r.net), confidenceNote: confidenceNote(r.net) } } : {}) });
  }
}

function netEditBlocked(): boolean {
  try {
    return useStore.getState().phase === 'diagnosing';
  } catch {
    return false; // the main store is unavailable (an isolated test) — do not interfere
  }
}

/**
 * The SINGLE guard of replacing the whole network. Earlier only the task dock asked about the list of losses, while reset,
 * preset, challenge, import, load, version rollback, scene and "network from measurements" erased the run silently.
 * Nothing to lose — no question; a refusal — the network and the work are intact, the message says it was cancelled.
 * The confirmation is `window.confirm`; outside a browser (tests) it is replaced through `setReplaceConfirm`.
 */
const browserConfirm = (text: string): boolean => (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(text) : true);
let replaceConfirm: (text: string) => boolean = browserConfirm;
export function setReplaceConfirm(fn: ((text: string) => boolean) | null): void { replaceConfirm = fn ?? browserConfirm; }
export const REPLACE_CANCELLED = 'Замена сети отменена — текущая сеть и результаты сохранены.';
/**
 * Who to tell that "the canvas network is being replaced as a whole" (import, preset, load,
 * reset, challenge, task) — the "as is / as it could be" variants are not about this network after that.
 * Switching variants (`loadVariantNet`) does not go through here.
 */
const netReplacedListeners = new Set<() => void>();
export function onNetReplaced(fn: () => void): () => void {
  netReplacedListeners.add(fn);
  return () => { netReplacedListeners.delete(fn); };
}

export function guardReplace(what: string, scope: ReplaceScope = FULL_REPLACE): boolean {
  const text = replaceConfirmText(useSandboxStore.getState(), what, scope);
  if (text === null || replaceConfirm(text)) {
    for (const fn of netReplacedListeners) fn();
    // the lever card and the refusal of the search are about the previous network; after loading another model the panel
    // used to say "stale" about a search that never ran for this model. An edit of the same model does not go through here — there
    // "the model changed after the search" stays.
    useSandboxStore.setState({ leverCard: null, leverCardError: null });
    return true;
  }
  useSandboxStore.setState({ message: REPLACE_CANCELLED });
  return false;
}

/** What each action erases (by action code: withNet puts the previous network into ↶; reset/startChallenge clear the stack). */
const UNDOABLE: ReplaceScope = { keepsUndo: true, closesChallenge: false, resetsRun: false, resetsPositions: true, dropsTaskLink: true };
export const REPLACE_SCOPES = {
  scene: UNDOABLE,
  preset: UNDOABLE,
  importJson: UNDOABLE,
  adopt: UNDOABLE,
  rollback: { ...UNDOABLE, resetsPositions: false, dropsTaskLink: false },
  task: { ...UNDOABLE, closesChallenge: true, dropsTaskLink: false },
  loadNet: { ...UNDOABLE, closesChallenge: true },
  challenge: { keepsUndo: false, closesChallenge: true, resetsRun: false, resetsPositions: true, dropsTaskLink: true },
  reset: FULL_REPLACE,
} satisfies Record<string, ReplaceScope>;

/** The fingerprint of the work: if it changed during a long operation (a disk read, task generation) — ask again. */
type Work = Pick<SandboxState, 'net' | 'result' | 'curve' | 'decision' | 'challenge' | 'challengeResult' | 'layerValues' | 'capex' | 'positions'>;
const workOf = (s: Work): Work => ({ net: s.net, result: s.result, curve: s.curve, decision: s.decision, challenge: s.challenge, challengeResult: s.challengeResult, layerValues: s.layerValues, capex: s.capex, positions: s.positions });
const sameWork = (a: Work, b: Work): boolean => (Object.keys(a) as Array<keyof Work>).every((k) => a[k] === b[k]);

/**
 * Question → long operation → replacement. `work` returned null (the task did not change, generation
 * failed) — nothing is loaded. The work changed during the operation — `apply(…, false)`: the guard will ask again.
 */
export async function guardedReplaceAfter<T>(what: string, scope: ReplaceScope, work: () => Promise<T | null>, apply: (t: T, confirmed: boolean) => void): Promise<void> {
  if (!guardReplace(what, scope)) return;
  const before = workOf(useSandboxStore.getState());
  const t = await work();
  if (t === null) return;
  apply(t, sameWork(before, workOf(useSandboxStore.getState())));
}

export const DIAGNOSIS_LOCK_MESSAGE =
  '⛔ Сначала диагноз: назови причину провала в панели задачи — потом правь сеть.';

export const useSandboxStore = create<SandboxState>((set, get) => ({
  net: ensureEdgeKeys(defaultSandboxNet()),
  seed: SANDBOX_DEFAULTS.seed,
  replications: SANDBOX_DEFAULTS.replications,
  autoPrecision: true,
  precisionMaxReps: PRECISION_MAX_REPS,
  precisionEventCap: PRECISION_EVENT_CAP,
  warmup: SANDBOX_DEFAULTS.warmup,
  horizon: SANDBOX_DEFAULTS.horizon,
  selectedId: 'S1',
  positions: {},
  origin: null,
  issues: validateSandbox(defaultSandboxNet()),
  result: null,
  running: false,
  message: 'Собери сеть и нажми ▶ Прогон схемы. Каждое поле каждого узла редактируемо.',
  challenge: null,
  challengeResult: null,
  savedNets: [],
  history: null,
  gpiDomains: null,
  gpiDomainsSource: null,
  systemId: DRAFT_SYSTEM,
  layerValues: {},
  layersOn: { ...LAYER_ACTIVE },
  activeLayer: 'flow',
  layersConfig: DEFAULT_LAYERS_CONFIG,
  layerUndo: [],
  layerBoundary: false,
  variables: [],
  undoStack: [],
  redoStack: [],
  frame: null,
  economics: DEFAULT_ECONOMICS,
  curve: null,
  curveRunning: false,
  decision: null,
  decisionRunning: false,
  leverCard: null,
  leverCardError: null,
  capex: {},
  sloThreshold: null,

  setSloThreshold: (v) => {
    const threshold = normalizeThreshold(v);
    const r = get().result;
    if (r === null) {
      set({ sloThreshold: threshold });
      return;
    }
    // the same cfg goes both into reps and into the export header: a divergence between the screen and
    // `slo.csv` is exactly the "header lies" defect that metaCsv guards against
    const cfg = distCfgFor(threshold);
    const reps = repsWithLeadDist(r.reps, cfg);
    const meta: RunExportMeta = { ...r.meta, distribution: cfg };
    set({
      sloThreshold: threshold,
      result: {
        ...r,
        reps,
        meta,
        leadDist: pooledLeadDist(reps, cfg),
        ctx: { ...r.ctx, reps, meta },
      },
    });
  },

  loadDistScene: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const scene = DIST_SCENES.find((s) => s.id === id);
    if (!scene) return;
    if (!guardReplace(`сцена «${scene.id}»`, REPLACE_SCOPES.scene)) return;
    const net = scene.make();
    const ch = get().challenge;
    // as in applyPreset: under a challenge the source is locked and stays from demand
    if (ch !== null) net.source = { lambda: ch.demand.lambda, cv: ch.demand.cv };
    set({
      ...draftPatch(get().layerValues),
      ...withNet(net, get()),
      positions: {},
      origin: null,
      selectedId: net.stations[0]?.id ?? null,
      message: `⛰ Сцена «${scene.label}» загружена — жми ▶ Прогон и смотри распределение.`,
    });
  },

  setEconomics: (patch) => {
    // prices now live in the network (`net.costs`) and decide the money/the submission — in the STOP phase
    // of a diagnosis the edit is closed, as for the other network actions (not cosmetic)
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // prices change the CONCLUSION, not the physics: the run stays valid, the curve does not.
    // The decision artifact even more so — its whole verdict is built on these prices
    // one price table — a price edit is written to `net.costs` (travels into the network file); the physics does not change
    // (`costs` is not part of the network hash), so the run stays alive
    // the same check as when parsing a file — a broken price is not accepted (otherwise after
    // an export/load it would silently become a training one)
    const bad = (Object.keys(patch) as Array<keyof EconomicsSpec>).filter((k) => !economicsCostOk(k, patch[k]));
    if (bad.length > 0) {
      set({ message: `⛔ Цена не принята: ${bad.map((k) => `${k} = ${String(patch[k])}`).join(', ')} — нужна ${bad.includes('sloLeadTime') ? 'длительность > 0 / ' : ''}цена ≥ 0.` });
      return;
    }
    const net = get().net;
    const nx: SandboxNet = { ...net, costs: { ...(net.costs ?? {}), ...patch } };
    // a price edit is a scene edit (like a rate): replacing the network will ask whether to lose it
    const origin = get().origin;
    set({ net: nx, economics: economicsOf(nx), curve: null, decision: null, ...(origin !== null ? { origin: { ...origin, modified: true } } : {}) });
  },

  setCapex: (kind, value) => {
    const capex = { ...get().capex };
    // undefined means "not set", and it DIFFERS from zero: zero would mean
    // "pays off at once", i.e. it would pass ignorance off as good news
    if (value === undefined || !Number.isFinite(value) || value < 0) delete capex[kind];
    else capex[kind] = value;
    set({ capex, decision: null });
  },

  /**
   * The decision artifact. Runs in chunks with the same guards as the U-curve:
   * the event budget per ONE configuration, cancellation when the network or prices change.
   *
   * Requires a fresh run: candidates are taken from the congestion TRACE, not from
   * mean utilisation — without a recording it is unknown where congestion is born and whether it moves.
   */
  buildDecisionArtifact: async () => {
    const { net, seed, replications, warmup, horizon, economics, result, capex } = get();
    // symmetric to `buildLeverCard` — busy, a second one does not start (otherwise the first, on finishing,
    // would clear the flag under the running second, and the second button on the tab would come alive again mid-calculation)
    if (get().decisionRunning) {
      set({ message: '⏳ Уже считается (перебор рычагов или артефакт решения) — дождитесь конца.' });
      return;
    }
    const errors = validateSandbox(net, { horizon, replications }).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Артефакт невозможен: ${errors[0]!.text}` });
      return;
    }
    if (!result) {
      set({ message: '⛔ Сначала ▶ Прогон: кандидаты берутся из записи затора, а не из общих соображений.' });
      return;
    }
    const focus = focusFromTimeline(result.timeline);
    /**
     * The cap on the number of candidates is SET explicitly: without it a network of ten nodes
     * produced ~60 interventions and about a hundred configurations × R — the `max` parameter
     * exists exactly for this.
     */
    const candidates = candidateInterventions(net, { focus, capex, max: MAX_DECISION_CANDIDATES });
    const scenarios = buildScenarios(net);

    /**
     * The event budget is checked against the HEAVIEST configuration, not the base one:
     * the "λ at the upper bound" scenario runs with an intensity above the measured one
     * (on a thin log Garwood gives a several-fold margin), and a gate on the base did not see it.
     */
    let heaviest = net;
    let perConfig = estimateEventCount(net, horizon, replications);
    for (const sc of scenarios.scenarios) {
      const n = estimateEventCount(sc.net, horizon, replications);
      if (n > perConfig) {
        perConfig = n;
        heaviest = sc.net;
      }
    }
    if (perConfig > SANDBOX_EVENT_BUDGET) {
      const why = heaviest === net ? 'базовая конфигурация' : 'сценарий с наибольшей нагрузкой';
      set({ message: `⛔ Артефакт невозможен: ${why} даёт ~${Math.round(perConfig)} событий (бюджет ${SANDBOX_EVENT_BUDGET}); снизь λ/horizon/репликации` });
      return;
    }
    set({
      decisionRunning: true,
      decision: null,
      message: `Считаю артефакт: ${candidates.length} интервенций × ${scenarios.scenarios.length} сценариев параметров…`,
    });
    try {
      const artifact = await buildDecision({
        net,
        spec: economics,
        candidates,
        scenarios,
        meta: { seed, replications, warmup, horizon, source: get().origin?.taskId ?? 'конструктор' },
        bottleneck: { node: result.agreement.bySeries, migrations: result.migrations },
        ...(causeNoteOf(result.perStation) !== undefined ? { causeNote: causeNoteOf(result.perStation)! } : {}),
        run: async (variant) => {
          const cfg = toNetworkCfg(variant);
          const reps: RunResult[] = [];
          for (let r = 0; r < replications; r++) {
            // a tick before EVERY replication — as in run()/buildCurve: otherwise the event-loop
            // block grows linearly in R and the tab stops responding
            await new Promise((resolve) => setTimeout(resolve, 0));
            reps.push(simulate(cfg, { seed, replication: r, warmup, horizon }));
          }
          return reps;
        },
        onProgress: (done, total, what) => {
          set({ message: `Артефакт: прогон ${done}/${total} — ${what}` });
        },
      });
      const fresh = get();
      // the same two guards as for the curve: the network and the prices could change right
      // during the calculation, and the verdict would land in the store about another system
      if (fresh.net !== net) {
        set({ message: '⚠ Сеть изменилась во время расчёта — артефакт отброшен.' });
        return;
      }
      if (fresh.economics !== economics) {
        set({ message: '⚠ Цены изменились во время расчёта — артефакт отброшен, запусти заново.' });
        return;
      }
      if (fresh.warmup !== warmup || fresh.horizon !== horizon
        || fresh.seed !== seed || fresh.replications !== replications) {
        set({ message: '⚠ Окно прогона изменилось во время расчёта — артефакт отброшен, запусти заново.' });
        return;
      }
      // in the message too — otherwise "Benefit $6 278" without the caveat reads as the business's money
      set({ decision: artifact, message: `📄 ${artifact.pricesNote ? `⚠ ${artifact.pricesNote} ` : ''}${artifact.verdict.text}` });
    } catch (e) {
      set({ message: `Ошибка расчёта артефакта: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ decisionRunning: false });
    }
  },

  /**
   * The "what to change" card from the model's levers. The same `optimize` search as in `ops optimize`
   * (seed, replications, window — of the schema run; each variant is a `simulate` on the same seeds). The busy flag is shared with
   * the decision artifact (one tab, one calculation at a time).
   * Busy (a search or an artifact is already running) — a second one does not start (otherwise the first, on finishing, would clear the flag under
   * the running second); the network or the run window changed during the search — the card is discarded (its numbers are about something else).
   */
  buildLeverCard: async () => {
    const { net, seed, replications, warmup, horizon } = get();
    if (get().decisionRunning) {
      set({ message: '⏳ Уже считается (перебор рычагов или артефакт решения) — дождитесь конца.' });
      return;
    }
    if ((net.levers ?? []).length === 0) {
      set({ message: '⛔ Рычагов в модели нет — задайте net.levers (правки с ценой в неделю).' });
      return;
    }
    set({ decisionRunning: true, leverCard: null, leverCardError: null, message: `Перебираю рычаги модели (${(net.levers ?? []).length})…` });
    try {
      const report = await optimize(net, async (variant, opts) => {
        const cfg = toNetworkCfg(variant);
        const reps: RunResult[] = [];
        const R = opts?.replications ?? replications;
        for (let r = 0; r < R; r++) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          reps.push(simulate(cfg, { seed: opts?.seed ?? seed, replication: r, warmup, horizon }));
        }
        return reps;
      }, horizon - warmup, { seed });
      const fresh = get();
      if (fresh.net !== net) {
        set({ message: '⚠ Сеть изменилась во время перебора — карточка отброшена.' });
        return;
      }
      const run: LeverRun = { seed, replications, warmup, horizon };
      if (!sameLeverRun(fresh, run)) {
        set({ message: '⚠ Окно прогона изменилось во время перебора — карточка отброшена, переберите заново.' });
        return;
      }
      const card = leverCard(net, report);
      set({ leverCard: { net, run, report, card }, message: `📄 ${card.verdict}` });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // a refusal goes into the store with the network and the run (the "Report" panel shows it as a section), not only as a message
      set({ leverCardError: { net, run: { seed, replications, warmup, horizon }, error }, message: `Ошибка перебора рычагов: ${error}` });
    } finally {
      set({ decisionRunning: false });
    }
  },

  /**
   * A sweep over the number of servers at a station with a money calculation.
   * In chunks by point (like run: a synchronous loop froze the tab) and with THE SAME event
   * budget as an ordinary run — otherwise a separate button
   * bypasses the gate and freezes the tab for 8 seconds.
   */
  buildCurve: async (stationId) => {
    const { net, seed, replications, warmup, horizon, economics } = get();
    const errors = validateSandbox(net, { horizon, replications }).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Кривая невозможна: ${errors[0]!.text}` });
      return;
    }
    const st = net.stations.find((s) => s.id === stationId);
    if (!st) {
      set({ message: `⛔ Станции «${stationId}» нет в сети.` });
      return;
    }
    /**
     * 🔴 For a pool station `servers` has no effect — the engine
     * overwrites it with the number of people with the skill. The curve swept this knob and
     * got IDENTICAL physics at a growing price (measured: ρ=0.8161 and
     * p95=10.652 at every c from 1 to 6, cost 31325 → 40325), after which it honestly
     * declared "c=1 is the most profitable". Advice bought on a knob that does
     * nothing is worse than no advice.
     */
    if (st.staffedBy === 'pool') {
      set({
        message:
          `⛔ Кривая по «${stationId}» невозможна: станция берёт людей из пула, и число приборов у неё `
          + 'не действует. Меняй состав пула (кого добавить, кого чему научить) — это и есть её мощность.',
      });
      return;
    }
    // the range around the current value: minimum 1, maximum +5 to the current one
    const range: number[] = [];
    for (let c = Math.max(1, st.servers - 2); c <= st.servers + 4 && c <= MAX_SERVERS; c++) range.push(c);
    // the budget protects against a FREEZE of one synchronous chunk, while the curve
    // runs in chunks — comparing the whole series with the same cap would mean demanding that
    // the user change the physics of the task for the sake of its own economics. The gate is per
    // configuration; about the duration of the series we only warn
    const perConfig = estimateEventCount(net, horizon, replications);
    if (perConfig > SANDBOX_EVENT_BUDGET) {
      set({ message: `⛔ Кривая невозможна: одна конфигурация даёт ~${Math.round(perConfig)} событий (бюджет ${SANDBOX_EVENT_BUDGET}); снизь λ/horizon/репликации` });
      return;
    }
    const totalEvents = perConfig * range.length;

    set({
      curveRunning: true,
      curve: null,
      message: `Считаю кривую по ${stationId} (${range.length} конфигураций, ~${Math.round(totalEvents / 1000)}k событий)…`,
    });
    try {
      // linked by VALUE, not by iteration order: earlier the callback
      // ignored the passed variant and returned runs by a counter
      const byServers = new Map<number, RunResult[]>();
      for (let i = 0; i < range.length; i++) {
        const c = range[i]!;
        set({ message: `Кривая ${stationId}: конфигурация ${i + 1}/${range.length} (c=${c})…` });
        const variant: SandboxNet = {
          ...net,
          stations: net.stations.map((s) => (s.id === stationId ? { ...s, servers: c } : s)),
        };
        const cfg = toNetworkCfg(variant);
        const reps: RunResult[] = [];
        for (let r = 0; r < replications; r++) {
          // a tick before EVERY replication, as in run() (earlier
          // the event-loop block grew linearly in R — measured 187 ms against 57 ms)
          await new Promise((resolve) => setTimeout(resolve, 0));
          reps.push(simulate(cfg, { seed, replication: r, warmup, horizon }));
        }
        byServers.set(c, reps);
      }
      const fresh = get();
      if (fresh.net !== net) {
        set({ message: '⚠ Сеть изменилась во время расчёта — кривая отброшена.' });
        return;
      }
      // the prices could change right during the calculation, and the curve
      // landed in the store with the OLD price list under new numbers in the panel
      if (fresh.economics !== economics) {
        set({ message: '⚠ Цены изменились во время расчёта — кривая отброшена, запусти заново.' });
        return;
      }
      const curve = buildCostCurve(net, stationId, range, economics, (variant) => {
        const c = variant.stations.find((s) => s.id === stationId)!.servers;
        return byServers.get(c)!;
      }, warmup);
      // the window is the same kind of calculation parameter as the network and the prices. The check
      // here also catches future paths that forget to set their own flag
      if (fresh.warmup !== warmup || fresh.horizon !== horizon
        || fresh.seed !== seed || fresh.replications !== replications) {
        set({ message: '⚠ Окно прогона изменилось во время расчёта — кривая отброшена, запусти заново.' });
        return;
      }
      set({ curve, message: `💰 Кривая по ${stationId}: ${curve.verdict.text}` });
    } catch (e) {
      set({ message: `Ошибка расчёта кривой: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ curveRunning: false });
    }
  },

  setFrame: (i) => {
    const tl = get().result?.timeline;
    if (i === null || !tl || tl.length === 0) {
      set({ frame: null });
      return;
    }
    set({ frame: Math.max(0, Math.min(tl.length - 1, Math.trunc(i))) });
  },

  select: (id) => set({ selectedId: id }),
  setSeed: (n) => {
    if (!Number.isFinite(n)) return;
    /**
     * 🔴 THE GUARD WAS TIED TO ONE PARAMETER. The window was protected, while
     * the seed and the replications were not: `buildCurve` → `setSeed(7)` nulls the curve, and
     * at the end of the calculation it is RESURRECTED in the store, computed on seed 42. The same
     * defect that was fixed for the window — just another conjunct.
     */
    const busy = get();
    if (busy.running || busy.curveRunning || busy.decisionRunning) {
      set({ message: '⏳ Идёт расчёт — сид менять нельзя: результат будет про другой прогон.' });
      return;
    }
    // the result is nulled — the "run ready" status must not stay on screen
    // say so when ANYTHING was dropped — the run, the curve or the decision
    set({ seed: Math.trunc(n), result: null, frame: null, curve: null, decision: null, ...(hadResults(get()) ? { message: `Сид изменён — сняты: ${heldResults(get()).join(', ')}. Нажми ▶ Прогон схемы.` } : {}) });
  },
  setAutoPrecision: (on) => {
    if (get().running) return;
    set({ autoPrecision: on, result: null, frame: null, ...(hadResults(get()) ? { message: `Добор точности ${on ? 'включён' : 'выключен'} — нажми ▶ Прогон схемы.` } : {}) });
  },

  setReplications: (n) => {
    if (!Number.isFinite(n)) return;
    const busyR = get();
    if (busyR.running || busyR.curveRunning || busyR.decisionRunning) {
      set({ message: '⏳ Идёт расчёт — число репликаций менять нельзя: результат будет про другой прогон.' });
      return;
    }
    // the cap is the same as for the top-up (200): otherwise a run with a top-up cannot be repeated from the header
    const replications = Math.max(1, Math.min(PRECISION_MAX_REPS, Math.trunc(n)));
    // the same number that is already set is not a choice — the top-up is not switched off
    if (replications === busyR.replications) return;
    // R is part of the event budget → issues are recomputed; origin.modified is NOT touched
    // (R is a run parameter, not a network edit)
    set({
      replications,
      // an explicitly set R is a conscious choice (the expert field, `--R` in the CLI): the precision top-up is switched off;
      // "↺ Reset" brings it back
      autoPrecision: false,
      // the previous run is dropped — say so instead of leaving the "run ready" status
      ...(hadResults(get()) ? { message: `Число репликаций изменено — сняты: ${heldResults(get()).join(', ')}. Нажми ▶ Прогон схемы.` } : {}),
      result: null,
      frame: null,
      curve: null, // the curve was computed at another R
      decision: null, // and the artifact too: R is part of the estimate of run noise
      issues: validateSandbox(get().net, { horizon: get().horizon, replications, eventBudget: runBudget(replications) }),
    });
  },

  /**
   * THE RUN WINDOW — warm-up and horizon in ONE action.
   *
   * 🔴 Why a setter at all: the steady-state diagnosis measures that at ρ=0.95
   * the default warm-up of 1000 is not enough and ~2850 (2.9×) is needed — and until now
   * there was NOTHING to apply this with: the warm-up lived as a constant, there was no setter.
   * A diagnosis that cannot be acted on does not exist by the project's rule.
   *
   * ⚠ Why one setter and not two. Observation runs on the window
   * `horizon − warmup`: by raising the warm-up alone a person silently SHORTENS the window and
   * pays for an honest start with a loss of precision — exactly what the setter was
   * made to avoid. So both numbers are set together, and the caller explicitly decides
   * whether to keep the window (the panel button says so in words on itself).
   *
   * The clamp is physical: the window must stay positive, otherwise the run
   * will count zero observations and present empty metrics as a result.
   */
  setRunWindow: (warmupRaw, horizonRaw) => {
    if (!Number.isFinite(warmupRaw) || !Number.isFinite(horizonRaw)) return;
    /**
     * 🔴 A RACE WITH THE CHUNKED RUN. `run()` goes by replications
     * through a macrotask, and the window could be changed IN THE MIDDLE of it. Measured: the store
     * 3000/10000, the result header 1000/8000, and the "run ready" status on screen —
     * `result: null`, set by this setter, was RESURRECTED by the end of the run, and
     * the "start ▶ again" warning was overwritten by the green tick.
     *
     * Recomputing, as with the SLO threshold, is NOT POSSIBLE here: the physics itself depends on the window
     * (what counts as warm-up and how long to observe), not shares on top of a ready
     * sample. So — an honest refusal: the window is changed between runs.
     */
    /**
     * 🔴 THE GUARD WAS TIED TO ONE CALLER. It looked
     * only at `running`, while there are three long operations: `buildCurve` sets
     * `curveRunning`, `buildDecisionArtifact` — `decisionRunning`. Measured: the window
     * was changed right during the curve, and the just-nulled `curve` was RESURRECTED
     * by the end of the calculation — exactly what the guard was written against.
     */
    const st = get();
    if (st.running || st.curveRunning || st.decisionRunning) {
      set({ message: '⏳ Идёт расчёт — окно менять нельзя: от него зависит сама физика. Дождись конца и повтори.' });
      return;
    }
    const warmup = Math.max(0, Math.trunc(warmupRaw));
    const horizon = Math.max(warmup + MIN_OBSERVED_WINDOW, Math.trunc(horizonRaw));
    const clamped = horizon !== Math.trunc(horizonRaw);
    const held = heldResults(get()); // name what a window change will drop
    set({
      warmup,
      horizon,
      // everything computed on ANOTHER window must die: the recording, the curve
      // and the decision artifact — otherwise the screen shows numbers of two different runs
      result: null,
      frame: null,
      curve: null,
      decision: null,
      // the horizon is part of the event budget — as in setReplications
      issues: validateSandbox(get().net, { horizon, replications: get().replications, eventBudget: runBudget(get().replications) }),
      message: clamped
        ? `Окно: прогрев ${warmup}, горизонт поднят до ${horizon} — наблюдать нужно хотя бы ${MIN_OBSERVED_WINDOW} единиц времени.`
        : `Окно прогона: прогрев ${warmup}, горизонт ${horizon} (наблюдение ${horizon - warmup}).${held.length > 0 ? ` Сняты: ${held.join(', ')}.` : ''} Запусти ▶ заново.`,
    });
  },

  setSource: (patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (get().challenge !== null) {
      // under an active challenge the source is locked (demand is fixed)
      set({ message: `🔒 λ/cv источника залочены челленджем «${get().challenge!.title}» — «✕ выйти», чтобы разлочить.` });
      return;
    }
    const net = get().net;
    const source = { ...net.source, ...patch };
    // `profile: undefined` in a patch WITH THE KEY means "remove the profile", not
    // "leave as is": a spread does not distinguish these, so the field is deleted explicitly
    if ('profile' in patch && patch.profile === undefined) delete source.profile;
    // the same for patience — "remove" means "waits as long as needed", and that
    // must differ from "leave as is" (otherwise the field cannot be switched off)
    if ('patienceMean' in patch && patch.patienceMean === undefined) { delete source.patienceMean; delete source.patienceShape; delete source.patienceCv; } // a shape without a mean is a validation error
    // the "default" shape = no field (a network without a choice takes the previous path bit for bit)
    if ('shape' in patch && patch.shape === undefined) delete source.shape;
    // typed in your own number — "not set" is cleared
    const typed = (['lambda', 'cv'] as const).filter((f) => f in patch && patch[f] !== net.source[f]).map((f) => `source.${f}`);
    set(withNet(dropGaps({ ...net, source, stations: net.stations }, typed), get()));
  },

  updateStation: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) => {
      if (s.id !== id) return s;
      const nx = { ...s, ...patch };
      // inputCap: undefined in a patch with the key = "erase" (∞)
      if ('inputCap' in patch && patch.inputCap === undefined) delete nx.inputCap;
      // the same for the shift schedule — "remove" means "round the clock"
      if ('staffing' in patch && patch.staffing === undefined) delete nx.staffing;
      // the dispatch mode — "remove" means "any free one"
      if ('dispatch' in patch && patch.dispatch === undefined) delete nx.dispatch;
      // "remove the approval"
      if ('approval' in patch && patch.approval === undefined) delete nx.approval;
      // "remove the stand-up meeting"
      if ('meeting' in patch && patch.meeting === undefined) delete nx.meeting;
      // the "default" shape = no field
      if ('shape' in patch && patch.shape === undefined) delete nx.shape;
      return nx;
    });
    // typed in your own number — "not set" is cleared
    const old = net.stations.find((s) => s.id === id);
    const typed = STATION_FIELDS.filter((f) => f in patch && old !== undefined && patch[f] !== old[f]).map((f) => `${id}.${f}`);
    set(withNet(dropGaps({ ...net, stations }, typed), get()));
  },

  setResourceBlock: (resourceId, block) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const nx = { ...r };
      if (block === undefined) delete nx.presenceBlock; else nx.presenceBlock = block;
      return nx;
    });
    set(withNet({ ...net, resources }, get()));
  },

  setNetExtras: (patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const nx: SandboxNet = { ...get().net };
    // calibration targets, finding prices, levers, the optimisation goal — undefined with the key = "remove"
    for (const k of ['calibration', 'costs', 'levers', 'optimize'] as const) {
      if (!(k in patch)) continue;
      if (patch[k] === undefined) delete nx[k]; else (nx as unknown as Record<string, unknown>)[k] = patch[k];
    }
    set(withNet(nx, get()));
  },

  setLabel: (id, label) => {
    const net = get().net;
    const stations = net.stations.map((s) => (s.id === id ? { ...s, label } : s));
    // a label affects neither validation nor numbers — result is kept
    // the "not on a measurement" row names steps by name — recompute it
    const next = { ...net, stations };
    const d = get().decision;
    set({ net: next, ...(d !== null ? { decision: { ...d, marksNote: marksNote(next), confidenceNote: confidenceNote(next) } } : {}) });
  },

  setGpiDomains: (domains, source) => set({ gpiDomains: domains, gpiDomainsSource: source }),

  setBusiness: (id, patch) => {
    try {
      // texts do not change the physics → bypassing withNet: the run, the curve and the verdict stay alive
      set({ net: setBusinessInfo(get().net, id, patch), message: '' });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setDepartment: (id, name) => {
    try {
      // a department does not change the physics → bypassing withNet (like setBusiness): the run, the curve and the verdict stay alive
      // but it goes into the ↶/↷ history and "scene changed" — through withOrgNet; allowed in the STOP phase (cosmetic)
      // in the STOP phase — only an existing department (or clear it): a new name would create a department, and
      // the set of departments is locked in STOP (orgAddDepartment)
      if (netEditBlocked() && name.trim() !== '' && findDepartment(get().net, name) === undefined) {
        set({ message: `${DIAGNOSIS_LOCK_MESSAGE} Отдел шага сейчас — только из заведённых: «${name.trim()}» нет.` });
        return;
      }
      set(withOrgNet(setStationDepartment(get().net, id, name), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setQueueUntilShift: (id, why) => {
    // not in the STOP phase: an "accepted assumption" changes the meaning of finding L004, and findings are what is being analysed now
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const t = why.trim();
    // the same bound as in file parsing (importSandbox): a non-empty string of up to 300 characters
    if (t.length > QUEUE_UNTIL_SHIFT_MAX) {
      set({ message: `⛔ Допущение не принято: ${t.length} символов — нужно до ${QUEUE_UNTIL_SHIFT_MAX} (почему очередь до смены — норма).` });
      return;
    }
    const net = get().net;
    if (!net.stations.some((s) => s.id === id)) return;
    const stations = net.stations.map((s) => {
      if (s.id !== id) return s;
      const { queueUntilShift: _q, ...rest } = s;
      return t === '' ? rest : { ...rest, queueUntilShift: t };
    });
    // not physics → bypassing withNet (like a step's department): the run stays alive; into the ↶/↷ history and "scene changed" — through withOrgNet
    set(withOrgNet({ ...net, stations }, get()));
  },

  orgRenameDepartment: (id, title) => {
    try {
      // a department label is like a step name (setLabel): cosmetic, bypassing history (↶/↷ do not roll it back —
      // keepDescriptions), does not change the scene; it is edited letter by letter — a history entry per letter would be garbage
      set({ net: updateDepartment(get().net, id, { title }), message: '' });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  orgAddDepartment: (title) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    set(withOrgNet(addDepartmentTo(get().net, title), get()));
  },

  orgRemoveDepartment: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    set(withOrgNet(removeDepartmentFrom(get().net, id), get()));
  },

  orgUpdateRole: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    try {
      set(withOrgNet(updateDepartment(get().net, id, patch), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  orgSetPersonDepartment: (personId, depId) => {
    // in the STOP phase — as for a step: choosing an existing department or clearing it is allowed, a new one is
    // not (the set of departments is locked in STOP, orgAddDepartment)
    if (netEditBlocked() && depId !== undefined && !(get().net.departments ?? []).some((d) => d.id === depId)) {
      set({ message: `${DIAGNOSIS_LOCK_MESSAGE} Отдел человека сейчас — только из заведённых: «${depId}» нет.` });
      return;
    }
    try {
      set(withOrgNet(setPersonDepartmentIn(get().net, personId, depId), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  orgSetPersonIncome: (personId, income) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    try {
      set(withOrgNet(setPersonIncomeIn(get().net, personId, income), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setParamMark: (path, mark) => {
    try {
      // a mark does not change the physics → bypassing withNet (like setBusiness): the run, the curve and the verdict stay alive
      // …but the "not on a measurement" row in the decision card is about marks, so recompute it
      const net = setMark(get().net, path, mark);
      const d = get().decision;
      set({ net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(net), confidenceNote: confidenceNote(net) } } : {}) });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  enterParamNumber: (path, input) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      const ch = get().challenge;
      if (ch !== null && path.startsWith('source.')) throw new Error(`λ/cv источника залочены челленджем «${ch.title}» — «✕ выйти», чтобы разлочить`);
      applyEnter(enterNumber(get().net, path, input));
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  addClaim: (input) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      // a claim is a record, not physics: the run and the decision stay alive (a number gets into the model only by acceptance)
      set({ net: addClaimTo(get().net, input), message: '' });
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  takeClaimRange: (path) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      // marks of entry numbers under a challenge — as for a number entry
      const ch = get().challenge;
      if (ch !== null && path.startsWith('source.')) throw new Error(`λ/cv источника залочены челленджем «${ch.title}» — «✕ выйти», чтобы разлочить`);
      // a range is a mark of a number (a description, not physics): like setParamMark — the run stays alive, the rows of the decision card are recomputed
      const net = takeClaimRangeIn(get().net, path);
      const d = get().decision;
      set({ net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(net), confidenceNote: confidenceNote(net) } } : {}) });
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  removeClaim: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    set({ net: removeClaimFrom(get().net, id) });
  },

  acceptClaim: (id) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      const c = (get().net.claims ?? []).find((x) => x.id === id);
      const ch = get().challenge;
      if (ch !== null && c?.path?.startsWith('source.')) throw new Error(`λ/cv источника залочены челленджем «${ch.title}» — «✕ выйти», чтобы разлочить`);
      applyEnter(acceptClaimIn(get().net, id));
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  retagParamMark: (path, tag) => {
    try {
      const net = retagMark(get().net, path, tag);
      const d = get().decision;
      set({ net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(net), confidenceNote: confidenceNote(net) } } : {}) });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setEdge: (id, index, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const cur = get().net;
    const old = cur.stations.find((s) => s.id === id)?.out[index];
    // the share mark of an edge whose target changed is about the previous transition (removed if the edge is its owner)
    const net = old !== undefined && patch.to !== undefined && patch.to !== old.to ? dropLeavingMark(cur, id, index) : cur;
    const stations = net.stations.map((s) =>
      s.id === id ? { ...s, out: s.out.map((e, i) => (i === index ? retarget(e, patch) : e)) } : s,
    );
    set(withNet({ ...net, stations }, get()));
  },

  addEdge: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) =>
      s.id === id ? { ...s, out: [...s.out, { to: 'SINK', prob: 0 }] } : s,
    );
    set(withNet({ ...net, stations }, get()));
  },

  addRework: (id, to, p) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const st = net.stations.find((s) => s.id === id);
    if (st === undefined) return;
    let out: SandboxEdge[];
    // the step's earlier returns (and the self-loop) are not squeezed — the remainder is split among the forward exits
    const keep = new Set(loopEdges(net).filter((e) => e.from === id).map((e) => e.to));
    try { out = withRework(st.out, to, p, keep); } catch (e) { set({ message: `⛔ Возврат: ${e instanceof Error ? e.message : String(e)}` }); return; }
    const stations = net.stations.map((s) => (s.id === id ? { ...s, out } : s));
    const nm = (x: string) => net.stations.find((s) => s.id === x)?.label?.trim() || x;
    set({ ...withNet({ ...net, stations }, get()), message: `↩ Возврат на доработку: «${nm(id)}» → «${nm(to)}» ${pctText(p)}; выходы вперёд разделили остаток в прежней пропорции, прежние возвраты не тронуты.` });
  },

  setRetryLoop: (id, p, repeats, pause) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const st = net.stations.find((s) => s.id === id);
    if (st === undefined) return;
    const keep = new Set(loopEdges(net).filter((e) => e.from === id && !e.retry).map((e) => e.to));
    let out: SandboxEdge[];
    try { out = withRetryLoop(st.out, id, p, repeats, pause, keep); } catch (e) { set({ message: `⛔ Повтор: ${e instanceof Error ? e.message : String(e)}` }); return; }
    const stations = net.stations.map((s) => (s.id === id ? { ...s, out } : s));
    const nm = st.label?.trim() || id;
    const line = retryText(out.find((e) => e.to === id && e.retry !== undefined)!, id, unitShort(net.costs?.unitsPerWeek), (x) => x);
    set({ ...withNet({ ...net, stations }, get()), message: `🔁 Повтор попытки у «${nm}»: ${line} (мёртвая очередь).` });
  },

  removeRetryLoop: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const st = net.stations.find((s) => s.id === id);
    const i = st?.out.findIndex((e) => e.to === id && e.retry !== undefined) ?? -1;
    if (st === undefined || i < 0) return;
    const p = st.out[i]!.prob;
    const keep = new Set(loopEdges(net).filter((e) => e.from === id && !e.retry).map((e) => e.to));
    const rest = st.out.reduce((a, e, j) => a + (j !== i && !keep.has(e.to) ? e.prob : 0), 0);
    if (!(rest > 0)) { set({ message: '⛔ Повтор: у шага нет выхода вперёд, которому вернуть долю' }); return; }
    const k = (rest + p) / rest;
    const out = st.out.filter((_, j) => j !== i).map((e) => (keep.has(e.to) ? e : { ...e, prob: e.prob * k }));
    const stations = net.stations.map((s) => (s.id === id ? { ...s, out } : s));
    // the share mark of the removed self-loop (if the loop is its owner)
    set({ ...withNet({ ...dropLeavingMark(net, id, i), stations }, get()), message: `🔁 Повтор попытки у «${st.label?.trim() || id}» снят — его доля вернулась выходам вперёд.` });
  },

  removeEdge: (id, index) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) =>
      s.id === id ? { ...s, out: s.out.filter((_, i) => i !== index) } : s,
    );
    // the share mark of a deleted edge does not linger (if the edge is its owner; a neighbour's mark to the same target is intact)
    set(withNet({ ...dropLeavingMark(net, id, index), stations }, get()));
  },

  addStation: (afterId) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // the node's loops (rework in place, a return) stay with it — the same ones the canvas draws as an arc
    const loopTo = afterId === null ? undefined : new Set(loopEdges(get().net).filter((l) => l.from === afterId).map((l) => l.to));
    const note = addStationRetryNote(get().net, afterId, loopTo);
    const raw = addStationPure(get().net, afterId, loopTo);
    const added = raw.stations.find((s) => !get().net.stations.some((p) => p.id === s.id));
    // the 1/1/1 of a new step is a placeholder, not business data
    const next = added === undefined ? raw : markGaps(raw, STATION_FIELDS.map((f) => `${added.id}.${f}`));
    set({ ...withNet(next, get()), selectedId: added?.id ?? get().selectedId, ...(note !== null ? { message: `⚠ ${note}.` } : {}) });
  },

  removeStation: (id, choice) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const reason = removeStationBlockReason(get().net, id) ?? removeStationRetryBlock(get().net, id, choice);
    if (reason !== null) {
      set({ message: `⚠ ${reason}.` });
      return;
    }
    const next = removeStationPure(get().net, id, choice);
    if (next === get().net) return;
    const sel = get().selectedId;
    // the position of the deleted node is no longer needed (the id may be reused by freshId)
    const positions = { ...get().positions };
    delete positions[id];
    set({ ...withNet(next, get()), positions, selectedId: sel === id ? next.stations[0]?.id ?? null : sel });
    // the layer values of the deleted node become orphaned — by the reconciliation after a network change (below, subscribe)
  },

  /* ── the people pool ──
     Pool edits go through withNet: any of them changes the physics of the run, so
     the previous result no longer applies to this network and must be reset. */

  setStationPooled: (id, pooled) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) => {
      if (s.id !== id) return s;
      const nx = { ...s };
      if (pooled) {
        nx.staffedBy = 'pool';
        // station shifts are forbidden with a pool: they belong to the person
        delete nx.staffing;
      } else {
        delete nx.staffedBy;
        // only a pool station has a dispatch mode — otherwise it would hang as an error with no way to remove it
        delete nx.dispatch;
      }
      return nx;
    });
    /**
     * When a station is moved to its own servers, the skills for it are removed: otherwise
     * a "dead" skill would remain, which validation declares an error, and the person would not understand
     * where it came from — they switched the station, not the people.
     */
    const stripped = pooled
      ? net.resources
      : (net.resources ?? []).map((r) => {
        const skills = { ...r.skills };
        delete skills[id];
        return { ...r, skills };
      });
    // a person without a single skill cannot stay in the model (that is a validation
    // error), so they drop out — but they must not drop out SILENTLY
    const resources = stripped?.filter((r) => Object.keys(r.skills).length > 0);
    const lost = (stripped ?? []).length - (resources ?? []).length;
    set({
      ...withNet({ ...net, stations, ...(resources ? { resources } : {}) }, get()),
      /**
       * 🔴 Together with the skill the person's name and shift disappeared, and
       * not a word was said about it. A loss of data must be named —
       * then it is visible that it can be rolled back with the ↶ button.
       */
      ...(lost > 0
        ? { message: `⚠ «${id}» вернулась на свои приборы; ${lost} чел. без других навыков убрано из пула (↶ вернёт).` }
        : {}),
    });
  },

  addResource: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // a monotonic counter — a deleted R2 does not hand its values to a new person
    const net = { ...get().net };
    const pid = freshPersonId(net);
    const pooled = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
    // if there are no pool stations yet, the pool is turned on for a station of the network: a person
    // without a single skill is useless, and creating one silently means creating an error
    /**
     * 🔴 The pool used to be turned on always for the FIRST station, not
     * the selected one, and did not remove its shifts — "+ person" on a station with a schedule
     * created an invalid model by itself ("station shifts and a pool at the same time"),
     * which the person did not create.
     */
    const seed = get().selectedId ?? net.stations[0]?.id;
    const targets = pooled.length > 0 ? pooled : (seed !== undefined ? [seed] : []);
    const stations = pooled.length > 0
      ? net.stations
      : net.stations.map((s) => {
        if (s.id !== seed) return s;
        const nx = { ...s, staffedBy: 'pool' as const };
        delete nx.staffing; // with a pool the shifts belong to the person
        return nx;
      });
    const skills: Record<string, number> = {};
    for (const sid of targets) skills[sid] = 1;
    const resources = [...(net.resources ?? []), { id: pid, skills }];
    set(withNet({ ...net, stations, resources }, get()));
  },

  removeResource: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).filter((r) => r.id !== id);
    // the person was an approver — the approval is removed and this is NAMED (otherwise the network would become invalid by itself)
    const lost = net.stations.filter((s) => s.approval?.by === id);
    const stations = lost.length === 0 ? net.stations
      : net.stations.map((s) => (s.approval?.by === id ? (({ approval: _a, ...rest }) => rest)(s) : s));
    set({
      // the rate mark of a deleted person is garbage
      ...withNet(dropMarksOf({ ...net, resources, stations }, `person.${id}.`), get()),
      ...(lost.length > 0 ? { message: `Снято согласование после: ${lost.map((s) => `«${s.label?.trim() || s.id}»`).join(', ')} — согласующего больше нет.` } : {}),
    });
  },

  setSkill: (resourceId, stationId, speed) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const skills = { ...r.skills };
      if (speed === undefined) delete skills[stationId];
      else skills[stationId] = speed;
      return { ...r, skills };
    });
    set(withNet({ ...net, resources }, get()));
  },

  setRate: (kind, id, rate) => {
    // a rate changes the money conclusion — locked for the duration of a diagnosis, like a network edit
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return DIAGNOSIS_LOCK_MESSAGE; }
    if (rate !== undefined && !(Number.isFinite(rate) && rate >= 0)) {
      const why = 'ставка — число ≥ 0 (пусто — учебная цена прибора)';
      set({ message: `⛔ ${why}` });
      return why;
    }
    const net = get().net;
    const put = <T extends { id: string; rate?: number }>(x: T): T => {
      if (x.id !== id) return x;
      const { rate: _r, ...rest } = x;
      return (rate === undefined ? rest : { ...rest, rate }) as T;
    };
    const next = kind === 'station'
      ? { ...net, stations: net.stations.map(put) }
      : { ...net, resources: (net.resources ?? []).map(put) };
    // a rate is money, not physics: the run is valid (like prices), the cost curve and the decision are not; the scene is changed
    const origin = get().origin;
    set({ net: next, curve: null, decision: null, message: '', ...(origin !== null ? { origin: { ...origin, modified: true } } : {}) });
    return null;
  },

  setResourceLabel: (resourceId, label) => {
    const net = get().net;
    // as with a station, a name is cosmetic: the run result stays valid
    const resources = (net.resources ?? []).map((r) => (r.id === resourceId ? { ...r, label } : r));
    set({ net: { ...net, resources } });
  },

  setResourceShift: (resourceId, shift, dropBlock) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const nx = { ...r };
      if (shift === undefined) delete nx.staffing;
      else nx.staffing = shift;
      if (dropBlock === true) delete nx.presenceBlock;
      return nx;
    });
    set(withNet({ ...net, resources }, get()));
  },

  setMultitask: (resourceId, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const nx = { ...r };
      if ('concurrency' in patch) {
        if (patch.concurrency === undefined || patch.concurrency === 1) delete nx.concurrency;
        else nx.concurrency = patch.concurrency;
        // one item in hand — nothing to switch from, the price loses its meaning
        if ((nx.concurrency ?? 1) === 1) delete nx.switchCost;
      }
      if ('switchCost' in patch) {
        if (patch.switchCost === undefined || patch.switchCost === 0) delete nx.switchCost;
        else nx.switchCost = patch.switchCost;
      }
      return nx;
    });
    set(withNet({ ...net, resources }, get()));
  },

  addClass: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const cur = net.source.classes ?? [];
    /**
     * The first call creates TWO classes AT ONCE: one class is the absence of
     * classes, and a person who pressed the button would get a model that changes
     * nothing but looks configured. Priorities must differ, so
     * the second gets the next number.
     */
    const add: SandboxClass[] = cur.length === 0
      ? [{ id: 'важный', share: 0.3, priority: 1 }, { id: 'обычный', share: 0.7, priority: 2 }]
      : [{ id: `класс ${cur.length + 1}`, share: 0.2, priority: Math.max(...cur.map((c) => c.priority)) + 1 }];
    /*
     * 🔴 A new class is not admitted to any
     * restricted edge, and the network at once becomes invalid — the run button
     * goes dark, and every edge has to be fixed by hand. The tool has no right
     * to break the model itself: the new type gets access to all edges whose
     * list is set explicitly. Narrowing is the person's decision, and it is visible in words.
     */
    const opened = mapNetEdges(net, (e) =>
      e.classes === undefined ? e : { ...e, classes: [...e.classes, ...add.map((c) => c.id)] });
    set(withNet({ ...opened, source: { ...net.source, classes: [...cur, ...add] } }, get()));
  },

  removeClass: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const rest = (net.source.classes ?? []).filter((c) => c.id !== id);
    // one class is the same as no classes: the field is removed entirely,
    // otherwise the model would stay "configured" without a single consequence
    const source = { ...net.source };
    if (rest.length <= 1) delete source.classes;
    else source.classes = rest;
    /*
     * 🔴 Edges kept referring to
     * the deleted class, and the network became invalid (the source no longer has
     * that class). The precedent nearby: `removeStation` cleans rules and skills
     * exactly so that the tool does not break the model itself.
     *
     * An edge that lost its last class becomes SHARED, not dead:
     * "an edge nobody travels" is an error, and creating it by deleting
     * a class is not allowed.
     */
    const alive = new Set((source.classes ?? []).map((c) => c.id));
    const cleaned = mapNetEdges(net, (e) => {
      if (e.classes === undefined) return e;
      const kept = e.classes.filter((c) => alive.has(c));
      if (kept.length === 0 || kept.length === alive.size) {
        const { classes: _drop, ...rest2 } = e;
        return rest2;
      }
      return { ...e, classes: kept };
    });
    // marks of a deleted type are garbage, and dangerous garbage: addClass issues the same id, and the new
    // type silently inherited someone else's "measurement" mark
    // with one remaining type the class field is removed entirely — then the marks of the REMAINING one are garbage too: clean all that left
    const gone = (net.source.classes ?? []).map((c) => c.id).filter((c) => !alive.has(c));
    set(withNet(gone.reduce((n, c) => dropMarksOf(n, `class.${c}.`), { ...cleaned, source } as SandboxNet), get()));
  },

  updateClass: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const classes = (net.source.classes ?? []).map((c) => {
      if (c.id !== id) return c;
      const nx = { ...c, ...patch };
      if ('serviceMean' in patch && patch.serviceMean === undefined) delete nx.serviceMean;
      if ('serviceCv' in patch && patch.serviceCv === undefined) delete nx.serviceCv;
      return nx;
    });
    /*
     * `updateClass` cannot rename a class by its type
     * (`Partial<Omit<SandboxClass, 'id'>>`), so edges need not be touched —
     * a reference by id stays valid. If the id ever becomes mutable,
     * routes will have to be rewritten right here, otherwise they will point nowhere.
     */
    set(withNet({ ...net, source: { ...net.source, classes } }, get()));
  },

  addRule: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const used = new Set((net.rules ?? []).map((r) => r.id));
    let n = used.size + 1;
    while (used.has(`R${n}`)) n++;
    // by default we watch the bottleneck — the station with the longest queue by
    // the analytics; if there is none, the last one. Thresholds 8/4 give a noticeable hysteresis
    const target = net.stations[net.stations.length - 1]?.id;
    const rule: SandboxRule = {
      id: `R${n}`,
      watch: target !== undefined ? { kind: 'queue', station: target } : { kind: 'wip' },
      above: 8,
      below: 4,
    };
    set(withNet({ ...net, rules: [...(net.rules ?? []), rule] }, get()));
  },

  removeRule: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    set(withNet({ ...net, rules: (net.rules ?? []).filter((r) => r.id !== id) }, get()));
  },

  updateRule: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    // undefined in the patch = remove the field (reaction "+people" → back to "hold the entry", a delay → instant)
    const drop = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    const rules = (net.rules ?? []).map((r) => (r.id === id ? drop({ ...r, ...patch }) : r));
    set(withNet({ ...net, rules }, get()));
  },

  addBranch: (parentId) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const prev = get().net;
    const raw = addBranchPure(prev, parentId);
    if (raw === prev) return;
    const added = raw.stations.find((s) => !prev.stations.some((p) => p.id === s.id));
    const next = added === undefined ? raw : markGaps(raw, STATION_FIELDS.map((f) => `${added.id}.${f}`));
    set({ ...withNet(next, get()), selectedId: added?.id ?? get().selectedId });
  },

  makeParallel: (stationId, k) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const prev = get().net;
    if (hasForkJoin(prev)) {
      set({ message: '⚠ Сборка уже есть: вложенные барьеры не поддержаны — сначала «разобрать сборку».' });
      return;
    }
    const block = makeParallelBlockReason(prev, stationId);
    if (block !== null) { set({ message: `⚠ ${block}.` }); return; }
    const next = makeParallelPure(prev, stationId, k);
    if (next === prev) {
      set({ message: '⚠ Параллельные ветки не созданы: нужна станция и k ≥ 2.' });
      return;
    }
    set({
      ...withNet(next, get()),
      selectedId: stationId,
      message: `⑂ «${stationId}» разложен на ${k} ветви со сборкой. Аналитический эталон для сетей с барьером не выведен — судите по замеру DES и границам max ≤ W ≤ Σ.`,
    });
  },

  unmakeParallel: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const prev = get().net;
    const next = unmakeParallelPure(prev);
    if (next === prev) return;
    set({ ...withNet(next, get()), selectedId: next.stations[0]?.id ?? null, message: '↩ Сборка разобрана — осталась первая ветвь.' });
  },

  setPosition: (id, pos) => {
    // cosmetic (like label): bypassing withNet — the run stays valid.
    // a guard: an unknown id → ignored, ghost keys are not accumulated
    // ('SRC'/'SINK' are legitimate graph nodes, their positions move too)
    const known =
      id === SANDBOX_SRC || id === SANDBOX_SINK || get().net.stations.some((s) => s.id === id);
    if (!known) return;
    set({ positions: { ...get().positions, [id]: pos } });
  },

  loadFromTask: (task, config, confirmed) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (confirmed !== true && !guardReplace(`сеть задачи «${task.title}»`, REPLACE_SCOPES.task)) return;
    const net = taskToSandboxNet(task, config);
    const taskSys = systemIdForTask(task.id);
    set({
      // the task's system lives in session memory (the task network is built from the statement and is not written to disk);
      // values of nodes absent from the rebuilt network are cut off
      systemId: taskSys,
      layerBoundary: true,
      layerValues: keepNetTargets(get().layerValues, taskSys, net),
      ...withNet(net, get()),
      positions: {},
      selectedId: net.stations[0]?.id ?? null,
      // a fresh load: modified=false (overrides the modified set by withNet)
      origin: { taskId: task.id, title: task.title, sloP95: task.slo.p95LeadTime, budget: task.budget, modified: false },
      // loading from a task closes the active challenge (otherwise the source lock lies)
      challenge: null,
      challengeResult: null,
      message: `🔗 Загружено из задачи «${task.title}» (servers/buffer — твоё текущее решение). Экспериментируй: журнал не пишется.`,
    });
  },

  /**
   * A run: R replications of @ops/core.simulate — IN CHUNKS of one replication per
   * macrotask (a synchronous loop froze the tab, running was not rendered).
   * Seeded bit for bit like replicate: simulate(cfg, {seed, replication: r}).
   */
  run: async () => {
    const { net, seed, replications, warmup, horizon } = get();
    const errors = validateSandbox(net, { horizon, replications, eventBudget: runBudget(replications) }).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Прогон невозможен: ${errors[0]!.text}${errors.length > 1 ? ` (+ ещё ${errors.length - 1})` : ''}` });
      return;
    }
    set({ running: true, message: `Прогон DES (R=${replications}, seed=${seed})…` });
    try {
      const cfg = toNetworkCfg(net);
      // telemetry is always on — the cost is ×1.00 (measured by perf.test), and without series
      // there is nothing to export and nothing to show how congestion is born on
      /**
       * Series breakdowns are requested ONLY when the network has something to break down by —
       * the engine answers an extra flag with an exception (jidoka), and requesting them
       * "just in case" would mean crashing the run of an ordinary network.
       * And only while the series fits the kernel cap — otherwise the plan trims
       * breakdowns/points and the run says so (validateSandbox — a warning).
       */
      const plan = sandboxTelemetryPlan(net);
      if ('error' in plan) throw new Error(plan.error);
      const bucket = telemetryBucket(horizon - warmup, plan, net);
      const cutByClass = plan.byClass && ((cfg.nodes.find((n) => n.kind === 'source') as { classes?: unknown[] } | undefined)?.classes?.length ?? 0) > 0;
      const cutByResource = plan.byResource && usesPool(cfg);
      const telemetry = {
        bucket,
        // wait causes — accounting only (the physics and the earlier metrics are bit for bit, the kernel lock wait-cause.test.ts)
        waitCause: true as const,
        // lead time by class — accounting only (the kernel lock lead-by-class.test.ts)
        leadByClass: true as const,
        ...(cutByClass ? { byClass: true as const } : {}),
        ...(cutByResource ? { byResource: true as const } : {}),
      };
      /**
       * Observation of the distribution is ALWAYS on. It does not touch
       * the physics (the kernel lock `lead-dist.test.ts`: leadTimes are element-wise the same,
       * the reservoir takes its own RNG stream), and without it the panel would again show
       * two numbers and hide the second peak. The SLO threshold is the only part of
       * the setting a person sets.
       */
      const порогНаСтарте = get().sloThreshold;
      const cfgНаСтарте = distCfgFor(порогНаСтарте);
      // replications are independent (their own RNG stream by number) — they are computed in parallel in workers,
      // the numbers are the same, the order is the same; without Worker (tests) — one at a time with a macrotask, as before
      const exec = repExecutor();
      const runs = Array.from({ length: replications }, (_, r) => ({
        seed, replication: r, warmup, horizon, telemetry, distribution: cfgНаСтарте,
      }));
      const cutNote = 'error' in plan || plan.cut.length === 0 ? '' : ` · ряд без: ${plan.cut.join('; ')}`;
      set({ message: `Прогон DES: 0/${replications} реплик (seed=${seed}, параллельно ${Math.min(exec.parallel, replications)})…${cutNote}` });
      const reps: RunResult[] = await runReplications(cfg, runs, exec, (d, t) => {
        set({ message: `Прогон DES: ${d}/${t} реплик (seed=${seed})…${cutNote}` });
      });
      /**
       * The main numbers must not depend on the seed. Replications are topped up
       * with CONTINUED numbering (the same seed → the same replications → a repeat from the header is the same) until the least precise
       * quantity of the "Summary" fits within ±1% — up to the cap on replications and events. Not reached — the outcome says so.
       */
      let precision: RunPrecision | undefined;
      if (get().autoPrecision) {
        let eventsPerRep = 0;
        try { eventsPerRep = estimateEventCount(net, horizon, 1); } catch { eventsPerRep = 0; }
        const maxReps = get().precisionMaxReps;
        const cap = maxRepsByEvents(eventsPerRep, replications, maxReps, get().precisionEventCap);
        for (;;) {
          const byKey = headlinePrecision(reps);
          const worst = worstOf(byKey);
          const want = nextReps(reps.length, worst.excess, cap);
          if (want <= reps.length || get().net !== net) {
            precision = precisionVerdict(reps.length, byKey, cap, maxReps);
            break;
          }
          const more = Array.from({ length: want - reps.length }, (_, k) => ({ ...runs[0]!, replication: reps.length + k }));
          const base = reps.length;
          set({ message: `Прогон DES: добираю точность — ${base}/${want} повторов…${cutNote}` });
          reps.push(...await runReplications(cfg, more, exec, (d) => {
            set({ message: `Прогон DES: добираю точность — ${base + d}/${want} повторов…${cutNote}` });
          }));
        }
      }
      const repCount = reps.length;
      if (get().net !== net) {
        // the network was edited during the chunked run — the result is about the OLD network
        set({ message: '⚠ Сеть изменилась во время прогона — результат отброшен, запусти ▶ заново.' });
        return;
      }
      /**
       * 🔴 A THRESHOLD RACE. The run is chunked, there is a macrotask between
       * replications — and a person has time to change the SLO threshold right during
       * the run. `setSloThreshold` then edits the OLD `result` (there is no new one
       * yet), while we used to arrive here with the `cfg` taken BEFORE the loop: the store received
       * a result with the OLD threshold under a new `sloThreshold`.
       *
       * The screen degraded honestly (`sloVerdict` did not find the threshold and printed
       * a "threshold changed" note), but the EXPORT silently carried the old threshold into
       * `meta.distribution` and into `slo.csv` — i.e. "the header lies", exactly the
       * defect `metaCsv` was written against.
       *
       * The recomputation is CHEAP and does not touch the physics: only the shares depend on the threshold
       * (`repsWithLeadDist`), while the shape and the sample of waits do not. So here it is not
       * "discard the result", as with the network, but honestly recompute for the current threshold.
       */
      const порогСейчас = get().sloThreshold;
      const distCfg = порогСейчас === порогНаСтарте ? cfgНаСтарте : distCfgFor(порогСейчас);
      if (порогСейчас !== порогНаСтарте) {
        // ⚠ exactly HERE, before result is assembled: below `distCfg` goes into leadDist,
        // into meta and into ctx — all three must be about ONE threshold
        reps.splice(0, reps.length, ...repsWithLeadDist(reps, distCfg));
      }
      const overlay = analyticOverlay(net);
      const serversById: Record<string, number> = {};
      // the engine's series also contain the hidden approval steps — their capacity comes from the expanded network
      for (const st of expandHidden(net).stations) serversById[st.id] = st.servers;
      const timeline = buildTimeline(reps[0]!, serversById);
      const perStation: SandboxStationResult[] = net.stations.map((st) => {
        const ms: StationMetrics[] = [];
        for (const r of reps) {
          const m = r.stations.find((x) => x.id === st.id);
          if (m) ms.push(m);
        }
        return {
          id: st.id,
          rho: mean(ms.map((m) => m.rho)),
          wq: mean(ms.map((m) => m.Wq)),
          lq: mean(ms.map((m) => m.Lq)),
          blockedShare: mean(ms.map((m) => m.blockedShare)),
          served: mean(ms.map((m) => m.served)),
          /**
           * When the overlay has declared itself
           * unavailable (`unavailable`), it has NO numbers. Substituting zero
           * means printing "ρ an. 0.00 · Wq≈King 0.00" next to a measurement of 2.40,
           * i.e. exactly the plausible lie the `unavailable` mechanism
           * itself was written against. No data means NaN and a dash.
           */
          rhoAn: overlay.stations[st.id]?.rho ?? NaN,
          // wait causes — the mean of the shares over replications; the share arrived outside the shift — a mean
          ...(ms.some((m) => m.waitCause !== undefined)
            ? {
              waitCause: {
                offShift: mean(ms.map((m) => m.waitCause?.offShift ?? 0)),
                busy: mean(ms.map((m) => m.waitCause?.busy ?? 0)),
                blocked: mean(ms.map((m) => m.waitCause?.blocked ?? 0)),
                other: mean(ms.map((m) => m.waitCause?.other ?? 0)),
                // "waiting for a place/server" (a step with `needs`) — without it the shares did not sum to 1 (cases: car service −42 %, restaurant −60 %)
                ...(ms.some((m) => m.waitCause?.asset !== undefined) ? { asset: mean(ms.map((m) => m.waitCause?.asset ?? 0)) } : {}),
              },
              arrivedOffShift: meanDefined(ms.map((m) => m.arrivedOffShift ?? NaN)).value,
            }
            : {}),
          wqAn: overlay.stations[st.id]?.wq ?? NaN,
          ...(st.staffing !== undefined || ms.some((m) => m.serversMean !== undefined)
            ? { serversMean: mean(ms.map((m) => m.serversMean ?? NaN)) }
            : {}),
          ...(ms.some((m) => m.abandoned !== undefined) ? { abandoned: mean(ms.map((m) => m.abandoned ?? 0)) } : {}),
          // "how many people the station consumed" — a quantity that always
          // exists, unlike ρ with a shared pool
          ...(ms.some((m) => m.poolLoad !== undefined) ? { poolLoad: mean(ms.map((m) => m.poolLoad ?? NaN)) } : {}),
          ...(ms.some((m) => m.rhoUndefined !== undefined) ? { rhoUndefined: 'shared-pool' as const } : {}),
          ...(ms[0]?.byClass !== undefined
            ? {
              byClass: ms[0].byClass.map((c0, k) => ({
                id: c0.id,
                priority: c0.priority,
                // the mean over replications WITH DATA + how many there were (see meanDefined)
                Wq: meanDefined(ms.map((m) => m.byClass?.[k]?.Wq ?? NaN)).value,
                WqP95: meanDefined(ms.map((m) => m.byClass?.[k]?.WqP95 ?? NaN)).value,
                replicationsWithData: meanDefined(ms.map((m) => m.byClass?.[k]?.Wq ?? NaN)).n,
                replications: ms.length,
                served: mean(ms.map((m) => m.byClass?.[k]?.served ?? NaN)),
                // the field is conditional — present only with patience (otherwise the denominator
                // of those who left would be zero on screen where nobody ever leaves)
                ...(c0.abandonedCls !== undefined
                  ? { abandonedCls: mean(ms.map((m) => m.byClass?.[k]?.abandonedCls ?? NaN)) }
                  : {}),
              })),
            }
            : {}),
        };
      });
      /**
       * The outcome by PEOPLE. The order is as in the pool, so that the table does not jump
       * between runs. The "this is not a ranking" badge is drawn in the panel: speed
       * is mixed here with which stations the person got.
       */
      const perResource = (net.resources ?? []).map((r) => {
        const ms = reps.map((rep) => rep.resources?.find((x) => x.id === r.id)).filter((x) => x !== undefined);
        return {
          id: r.id,
          utilization: mean(ms.map((m) => m!.utilization)),
          served: mean(ms.map((m) => m!.served)),
          switches: mean(ms.map((m) => m!.switches)),
          ...(ms.some((m) => m!.availableShare !== undefined)
            ? { availableShare: mean(ms.map((m) => m!.availableShare ?? NaN)) }
            : {}),
          ...(ms.some((m) => m!.concurrentMean !== undefined)
            ? {
              concurrentMean: mean(ms.map((m) => m!.concurrentMean ?? NaN)),
              multiShare: mean(ms.map((m) => m!.multiShare ?? NaN)),
              switchLost: mean(ms.map((m) => m!.switchLost ?? NaN)),
            }
            : {}),
          ...(ms.some((m) => m!.calls !== undefined)
            ? { calls: mean(ms.map((m) => m!.calls ?? NaN)), callTime: mean(ms.map((m) => m!.callTime ?? NaN)) }
            : {}),
          byStation: Object.keys(r.skills).map((sid) => ({
            station: sid,
            served: mean(ms.map((m) => m!.servedByStation.find((x) => x.station === sid)?.served ?? 0)),
          })),
        };
      });
      /** Rule outcomes, mean over replications. */
      const perRule = (net.rules ?? []).map((cfg) => {
        const ms = reps.map((rep) => rep.rules?.find((x) => x.id === cfg.id)).filter((x) => x !== undefined);
        return {
          id: cfg.id,
          fired: mean(ms.map((m) => m!.fired)),
          activeShare: mean(ms.map((m) => m!.activeShare)),
          // the keys exist only for rules where the engine returned them
          ...(cfg.delay !== undefined ? { cancelled: mean(ms.map((m) => m!.cancelled ?? 0)) } : {}),
          ...(cfg.react !== undefined ? { addedTime: mean(ms.map((m) => m!.addedTime ?? 0)) } : {}),
        };
      });
      /** Approval outcomes (hidden steps of the expansion), mean over replications. */
      const perApproval = approvalSummaryMean(net, reps);
      /** Stand-up meeting outcomes (hidden batches of the expansion), mean over replications. */
      const perMeeting = meetingSummaryMean(net, reps);
      /** Road outcomes, mean over replications. */
      const perTransit = (net.transits ?? []).map((cfg) => {
        const ms = reps.map((rep) => rep.transits?.find((x) => x.id === cfg.id)).filter((x) => x !== undefined);
        return {
          id: cfg.id,
          ...(cfg.label !== undefined ? { label: cfg.label } : {}),
          inTransitMean: mean(ms.map((m) => m!.inTransitMean)),
          inTransitVar: mean(ms.map((m) => m!.inTransitVar)),
          meanTime: mean(ms.map((m) => m!.meanTime)),
          entered: mean(ms.map((m) => m!.entered)),
          exited: mean(ms.map((m) => m!.exited)),
          blockedMean: mean(ms.map((m) => m!.blockedMean)),
          ...(cfg.batch !== undefined
            ? {
              heldMean: mean(ms.map((m) => m!.heldMean ?? NaN)),
              batches: mean(ms.map((m) => m!.batches ?? NaN)),
              meanBatch: mean(ms.map((m) => m!.meanBatch ?? NaN)),
            }
            : {}),
          ...(cfg.capacity !== undefined ? { refusedIn: mean(ms.map((m) => m!.refusedIn ?? NaN)) } : {}),
        };
      });
      /** The start hold — by SOURCE, the queue is shared by the rules. */
      const perHold = (reps[0]?.hold ?? []).map((h0) => {
        const ms = reps.map((rep) => rep.hold?.find((x) => x.source === h0.source)).filter((x) => x !== undefined);
        return {
          source: h0.source,
          offered: mean(ms.map((m) => m!.offered)),
          held: mean(ms.map((m) => m!.held)),
          heldMean: mean(ms.map((m) => m!.heldMean)),
          heldTime: mean(ms.map((m) => m!.heldTime)),
          heldAtEnd: mean(ms.map((m) => m!.heldAtEnd)),
          ...(ms.some((m) => m!.patienceIgnored) ? { patienceIgnored: true as const } : {}),
        };
      });
      const result: SandboxRunResult = {
        // filled in below, once the observations are counted: nothing to fill with yet
        scarce: null,
        perStation,
        perRule,
        perApproval,
        perMeeting,
        perTransit,
        perHold,
        perResource,
        overlay,
        leadP50: mean(reps.map((r) => r.leadP50)),
        leadP95: mean(reps.map((r) => r.leadP95)),
        // lead time by class — a mean over replications (like leadP95, a mean over replications)
        ...(reps[0]?.leadByClass !== undefined
          ? {
            leadByClass: reps[0].leadByClass.map((c0, k) => ({
              id: c0.id,
              n: mean(reps.map((r) => r.leadByClass?.[k]?.n ?? 0)),
              p50: meanDefined(reps.map((r) => r.leadByClass?.[k]?.p50 ?? NaN)).value,
              p95: meanDefined(reps.map((r) => r.leadByClass?.[k]?.p95 ?? NaN)).value,
            })),
          }
          : {}),
        // money on findings — a fold of the metrics of EVERY replication done by code (not an LLM), window = horizon − warmup
        ...((): { money?: MoneyReport } => {
          const money = net.costs !== undefined ? moneyOfFindings(net, reps, horizon - warmup) : undefined;
          return money !== undefined ? { money } : {};
        })(),
        // path memory — a mean over replications
        ...(reps[0]?.tagged !== undefined
          ? {
            tagged: reps[0].tagged.map((t0, k) => ({
              tag: t0.tag,
              departed: mean(reps.map((r) => r.tagged?.[k]?.departed ?? 0)),
              leadMean: meanDefined(reps.map((r) => r.tagged?.[k]?.leadMean ?? NaN)).value,
              leadP95: meanDefined(reps.map((r) => r.tagged?.[k]?.leadP95 ?? NaN)).value,
            })),
          }
          : {}),
        throughput: mean(reps.map((r) => r.throughput)),
        dropped: mean(reps.map((r) => r.dropped)), // mean per replication, like the other metrics
        dlq: mean(reps.map((r) => r.dlqCount)),
        abandoned: mean(reps.map((r) => r.abandoned ?? 0)),
        abandonedShare:
          reps.reduce((a, r) => a + r.arrivals, 0) > 0
            ? reps.reduce((a, r) => a + (r.abandoned ?? 0), 0) / reps.reduce((a, r) => a + r.arrivals, 0)
            : 0,
        dlqShare:
          reps.reduce((a, r) => a + r.arrivals, 0) > 0
            ? reps.reduce((a, r) => a + r.dlqCount, 0) / reps.reduce((a, r) => a + r.arrivals, 0)
            : 0,
        retryAttemptsPerEntity:
          reps.reduce((a, r) => a + r.arrivals, 0) > 0
            ? reps.reduce((a, r) => a + r.retry.attempts, 0) / reps.reduce((a, r) => a + r.arrivals, 0)
            : 0,
        successByAttempt: reps.reduce<number[]>((acc, r) => {
          r.retry.successByAttempt.forEach((v, i) => (acc[i] = (acc[i] ?? 0) + v));
          return acc;
        }, []),
        replications: repCount,
        ...(precision !== undefined ? { precision } : {}),
        /*
         * The join aggregate over replications.
         *
         * 🔴 The first version promised in a comment to average "over its own", but did
         * something else — and a live measurement caught it. A replication that assembled
         * NOT A SINGLE item in the window returns assemblyMean = 0 and entered the mean
         * on a par with the others, while the branch time was averaged only over
         * those that arrived. The outcome on screen: join 2542 against the slowest branch 2689,
         * i.e. the panel put its number OUTSIDE its own envelope and printed
         * "0.97× longer" — the join looked FASTER than a branch, exactly the opposite
         * of the lesson. The understatement reached −80% (5528 → 1106).
         *
         * Now: the join time is weighted by the number of ASSEMBLED parents
         * (`assembled`) — a replication without joins has no vote, because
         * it has nothing to say about the join time. The branch time is averaged over its own
         * observations (`branchSojournCount`). The number of branches is taken as the MAXIMUM over
         * replications, not from the zeroth one: otherwise "0 branches" and the envelope "∞ ≤ join ≤ 0".
         */
        ...(reps.some((r) => r.joins !== undefined && r.joins.length > 0)
          ? {
            // the aggregate lives in logic/assembly-aggregate.ts so that the lock tests check
            // THE SAME code, not their own copy of the formula (see the module comment)
            joins: aggregateJoins(reps),
            abortedParents: mean(reps.map((r) => r.forkJoin?.abortedParents ?? 0)),
          }
          : {}),
        // the per-replication count against the SLO of the source task (for reference,
        // NOT the pass criterion — passing: passRate≥0.9, R=100, λ jitter, the budget)
        sloRepsOk:
          get().origin === null ? null : reps.filter((r) => r.leadP95 <= get().origin!.sloP95).length,
        // the shape over the POOLED sample of all replications — see pooledLeadDist
        leadDist: pooledLeadDist(reps, distCfg),
        reps,
        // telemetryBucket is mandatory in the header: without it a repeat from the export gives
        // a run WITHOUT series, i.e. not the same result.
        // distribution — for the same reason: without it a repeat gives a run
        // without the histogram and the shares over the threshold under the same header
        meta: {
          seed, replications: repCount, warmup, horizon, telemetryBucket: bucket,
          distribution: distCfg, source: get().origin?.taskId ?? 'конструктор',
        },
        // the recording is built from the FIRST replication — playing a mean over replications
        // is not possible, averaging kills exactly what we show (the birth of congestion)
        timeline,
        agreement: compareBottleneck(timeline, reps[0]!.stations),
        // the same RunContext the Trainer builds: nodes, panels and the export
        // read ONE data type regardless of the tab
        ctx: buildRunContext({
          source: 'sandbox',
          title: get().origin?.title ?? 'свободная сеть',
          net,
          reps,
          meta: {
            seed, replications: repCount, warmup, horizon, telemetryBucket: bucket,
            distribution: distCfg, source: get().origin?.taskId ?? 'конструктор',
          },
        }),
        migrations: migrationCount(timeline),
        maxQueue: maxQueueOf(timeline),
      };
      /**
       * 🔴 A "RUN READY" STATUS ON ZERO OBSERVATIONS.
       *
       * The window threshold (`MIN_OBSERVED_WINDOW`) is set in TIME UNITS, while what it
       * must guard is the NUMBER OF OBSERVATIONS — there is no link between them: on the allowed window 100
       * at λ=0.001 the engine honestly returns `TH=0.000, p95=NaN` from ZERO
       * items that got through, and this was printed as a success (measured, reproduced).
       *
       * So the verdict looks at what it guards — at the observations themselves. The threshold
       * is not a "nice number": a confidence interval for the mean from one observation is not
       * defined at all, from two it is meaningless. Below three the system must
       * say "nothing to measure on" instead of showing metrics.
       */
      const observed = reps.reduce((a, r) => a + r.leadTimes.length, 0);
      const perRep = observed / Math.max(1, reps.length);
      const scarce = perRep < MIN_OBSERVATIONS
        ? {
          observed,
          perReplication: perRep,
          threshold: MIN_OBSERVATIONS,
          // the pooled sample can be sufficient even when there is little per replication
          affects: observed < MIN_OBSERVATIONS ? ('both' as const) : ('per-replication' as const),
        }
        : null;
      set({
        /* 🔴 The flag travels INTO THE EXPORT HEADER TOO. Earlier the promise "gets into
           the export" rested on trust: the `meta.csv` of a garbage run
           was indistinguishable from an honest one.

           🔴 And that was not enough. `ctx` is assembled ABOVE, before
           the flag is computed, while the Trainer's export (`ExportTool`) reads
           exactly `ctx.meta` — there `scarce` stayed `undefined`, and the header again
           wrote "no". Worse: `setSloThreshold` fixed `ctx` after the fact, so
           ONE AND THE SAME run gave two different headers depending on
           whether the slider was touched. The flag is put INTO BOTH places at once. */
        result: {
          ...result,
          scarce,
          meta: { ...result.meta, scarce },
          ctx: { ...result.ctx, meta: { ...result.ctx.meta, scarce } },
        },
        frame: null,
        message: perRep < MIN_OBSERVATIONS
          ? `⚠ Мерить не на чем: за окно дошло ${observed} заявок на ${reps.length} реплик`
            + ` (${perRep.toFixed(1)} на реплику). Числа на экране посчитаны по этой горстке —`
            + ` увеличь окно наблюдения (горизонт − прогрев) или интенсивность.`
          /**
           * 🔴 MEASURED LIVE (CDP, window 1536×914, the default network):
           * `lead p95=15.5` was printed here — WITHOUT A NAME. That is `mean(reps.p95)`,
           * the mean of quantiles over replications. But the SLO verdict and the share over the threshold
           * are computed over the POOLED sample, and in THE SAME run it gives
           * 15.8 (a 1.9 % divergence). I.e. next to the button stood NOT THE number
           * the verdict is passed on, and unnamed at that.
           *
           * This is exactly the "two p95 under one name" defect that the project had already
           * fixed INSIDE the result panel (see `SANDBOX_P95_NOTE`) — next to
           * the button it stayed alive.
           *
           * The numbers moved into the strip under the button (`RunSummaryView`), where
           * each has its own NAME and it is said outright which one the verdict is passed on.
           * The status line carries the OUTCOME, not an unnamed metric: a bare `p95` without
           * a name would bring the defect back, and a duplicate of both numbers next to the strip
           * would mean one and the same number in two formats on one screen.
           */
          : `✅ Прогон готов${precision !== undefined ? ` · ${precisionNote(precision)}` : ''}${overlay.approx ? ' · оверлей ≈ (петли: 1 итерация)' : ''}`,
      });
    } catch (e) {
      set({ message: `Ошибка прогона: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  reset: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (!guardReplace('сеть по умолчанию (↺ Сброс)', REPLACE_SCOPES.reset)) return;
    set({
      ...draftPatch(get().layerValues),
      ...withNet(defaultSandboxNet(), get()),
      selectedId: 'S1',
      positions: {}, // resets both positions (drag) and origin (the link to the task)
      origin: null,
      challenge: null,
      challengeResult: null,
      undoStack: [], // a fresh constructor session — nothing to roll back
      seed: SANDBOX_DEFAULTS.seed,
      replications: SANDBOX_DEFAULTS.replications,
      autoPrecision: true,
      precisionMaxReps: PRECISION_MAX_REPS,
      precisionEventCap: PRECISION_EVENT_CAP,
      // 🔴 the run window used to be immutable, and reset did not
      // know about it. Once the setter appeared, "↺ Reset" left someone else's warm-up: a person
      // "reset everything" and kept measuring on their own window without knowing it.
      warmup: SANDBOX_DEFAULTS.warmup,
      horizon: SANDBOX_DEFAULTS.horizon,
      capex: {}, // the one-off prices were about the previous system
      message: 'Сеть сброшена к стартовой.',
    });
  },

  /* ── challenges ─────────────────────────────────────────────────── */

  startChallenge: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const ch = CHALLENGES.find((c) => c.id === id);
    if (!ch) return;
    if (!guardReplace('сеть челленджа', REPLACE_SCOPES.challenge)) return;
    const net = challengeStartNet(ch);
    set({
      ...draftPatch(get().layerValues),
      ...withNet(net, get()),
      challenge: ch,
      challengeResult: null,
      origin: null, // a challenge and an origin task are mutually exclusive contexts
      positions: {},
      // an undo to the network BEFORE startChallenge bypassed the source lock
      // (λ=3.33 in the state under 🔒) — the stack is cleared, there is nothing of the dossier to roll back
      undoStack: [],
      selectedId: net.stations[0]?.id ?? null,
      message: `🎯 Челлендж «${ch.title}»: источник залочен (λ=${ch.demand.lambda}, cv=${ch.demand.cv}). Собери сеть и жми 🏁 Сдать сборку.`,
    });
  },

  exitChallenge: () => {
    if (get().challenge === null) return;
    set({ challenge: null, challengeResult: null, message: '✕ Челлендж закрыт — источник разлочен, сеть осталась.' });
  },

  submitChallenge: async () => {
    const { net, challenge: ch } = get();
    if (ch === null || get().running) return;
    const errors = validateSandbox(net).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Сдача невозможна: ${errors[0]!.text}` });
      return;
    }
    const chErrs = challengeIssues(net, ch);
    if (chErrs.length > 0) {
      set({ message: `⛔ Сдача невозможна: ${chErrs[0]!}` });
      return;
    }
    /**
     * The event budget of a submission: the rework physics increases Σv → compute by it.
     *
     * 🔴 THE GATE MEASURED THE WRONG WINDOW. `get().horizon` stood here, and
     * that matched the truth BY ACCIDENT — while the horizon was an immutable
     * constant 8000. A submission always runs on ITS OWN window (`CHALLENGE_RUN`),
     * so once the setter appeared the gate diverged from reality in both directions:
     * with a window of 30 000 — "⛔ too heavy, ~4 800 000 events" on a submission
     * that fits the budget three times over (measured: 1 280 000); with a window of 100 —
     * an 80-fold underestimate, i.e. the protection against a tab freeze was removed by one
     * field in a neighbouring panel.
     */
    try {
      const events = estimateEventCount(applyChallengePhysics(net, ch), CHALLENGE_RUN.horizon, ch.hiddenSeeds);
      if (events > CHALLENGE_EVENT_BUDGET) {
        set({ message: `⛔ Сеть слишком тяжёлая для сдачи: ~${Math.round(events)} событий (потолок ${CHALLENGE_EVENT_BUDGET}); упрости сеть.` });
        return;
      }
    } catch {
      set({ message: '⛔ Сдача невозможна: вырожденная сеть (замкнутая петля?).' });
      return;
    }
    set({ running: true, challengeResult: null, message: `🏁 Скрытый прогон: 0/${ch.hiddenSeeds}…` });
    try {
      const reps: RunResult[] = [];
      for (let r = 0; r < ch.hiddenSeeds; r++) {
        set({ message: `🏁 Скрытый прогон: реплика ${r + 1}/${ch.hiddenSeeds} (λ-джиттер ±${ch.lambdaJitter * 100}%)…` });
        // a macrotask: the tab stays responsive; a guard — the network/challenge could change between chunks
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (get().net !== net || get().challenge !== ch) {
          set({ message: '⚠ Сеть или челлендж изменились во время сдачи — вердикт отброшен, сдай заново.' });
          return;
        }
        reps.push(challengeRep(net, ch, r));
      }
      if (get().net !== net || get().challenge !== ch) {
        set({ message: '⚠ Сеть или челлендж изменились во время сдачи — вердикт отброшен, сдай заново.' });
        return;
      }
      const verdict = challengeVerdictFromReps(net, ch, reps);
      set({
        challengeResult: verdict,
        message: verdict.passed
          ? `✅ СДАНО: passRate=${verdict.passRate.toFixed(2)} (${verdict.repsOk}/${verdict.R}) ≥ ${ch.passRate} · cost=${verdict.cost} ≤ ${ch.budget}`
          : `❌ НЕ СДАНО: passRate=${verdict.passRate.toFixed(2)} (${verdict.repsOk}/${verdict.R}, нужно ≥ ${ch.passRate})` +
            `${verdict.withinBudget ? '' : ` · cost=${verdict.cost} > бюджета ${ch.budget}`}`,
      });
      // the journal: idempotent by taskId (like the capstone) — resubmissions of a challenge
      // do NOT multiply entries and do not distort the profile
      try {
        await upsertJournalByTaskId(challengeJournalEntry(ch, verdict, Date.now()));
        useStore.setState({ journalEntries: await listJournal() });
      } catch {
        /* no IndexedDB (a test) */
      }
    } catch (e) {
      set({ message: `Ошибка сдачи: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  /* ── polish ─────────────────────────────────────────────────── */

  applyPreset: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // a business template takes the same path as a training preset; its numbers are marked as conditional template examples
    const biz = BUSINESS_TEMPLATES.find((x) => x.id === id);
    const p = biz ?? SANDBOX_PRESETS.find((x) => x.id === id);
    if (!p) {
      // a draft or an unknown id — an explicit refusal, not silence (the network is the same; the message is visible in the header)
      const why = DRAFT_WHY[id];
      set({ message: why !== undefined
        ? `⛔ Заготовка «${id}» — черновик, не загружена: ${why}.`
        : `⛔ Заготовки или пресета «${id}» нет — ничего не загружено.` });
      return;
    }
    if (!guardReplace(`${biz !== undefined ? 'заготовка' : 'пресет'} «${p.label}»`, REPLACE_SCOPES.preset)) return;
    const net = p.make();
    const ch = get().challenge;
    if (ch !== null && biz === undefined) {
      // under a challenge the source is locked: the preset is applied with the challenge's demand
      net.source = { lambda: ch.demand.lambda, cv: ch.demand.cv };
    }
    set({
      ...draftPatch(get().layerValues),
      ...withNet(net, get()),
      positions: {},
      origin: null,
      selectedId: net.stations[0]?.id ?? null,
      message: biz !== undefined
        ? `🏭 Заготовка «${p.label}» загружена: все числа — пример (помечены «условно»), подмени их данными клиента.`
        : `⚙ Пресет «${p.label}» загружен.`,
    });
  },

  saveNet: async (name, why = '', revertOf) => {
    const nm = name.trim();
    if (nm === '') {
      set({ message: '⚠ Дай сети имя перед сохранением.' });
      return false;
    }
    try {
      // layer values are captured TOGETHER with the network, before the first await: an edit during the write
      // must not go to disk with a network that does not contain its node
      const net = get().net;
      const from = get().systemId;
      const to = systemIdForNet(nm);
      const gen = netGeneration;
      const records = layerRecords(copySystem(valuesForSystem(get().layerValues, from), from, to), to);
      // the version snapshot — at the same moment as the network and the values (before the first await)
      const snap = takeSnapshot({ net, variables: get().variables, layerValues: get().layerValues, systemId: from });
      const rec = { name: nm, net, positions: get().positions, ts: Date.now() };
      // atomically (network + values in one transaction) and in turn; an error goes into the message, not into silence
      const job = saveQueue.then(() => saveNetWithLayers(rec, to, records));
      saveQueue = job.catch(() => {});
      await job;
      await get().refreshNets();
      // a saved network is its own system; but only if the canvas still holds THE SAME network
      if (netGeneration === gen && get().systemId === from && from !== to) {
        // a draft BECOMES a saved network — the values move. A copy of
        // a saved network or a task ("💾" under another name) — the values are COPIED:
        // the source system keeps them (a task's values live only in memory)
        const values = from === DRAFT_SYSTEM
          ? rekeySystem(get().layerValues, from, to)
          : copySystem(dropSystem(get().layerValues, to), from, to);
        set({ layerValues: values, systemId: to, layerUndo: rekeySnapshots(get().layerUndo, from, to), redoStack: rekeyRedo(get().redoStack, from, to) });
      }
      // "💾" = a commit. The network is already on disk; the version was not written — loudly, not silently
      try {
        const vjob = saveQueue.then(() => writeVersion(to, snap, why, revertOf));
        saveQueue = vjob.then(() => {}, () => {});
        await vjob;
      } catch (ve) {
        set({ message: `💾 Сеть «${nm}» сохранена, ⚠ версия НЕ записана: ${ve instanceof Error ? ve.message : String(ve)}` });
        return false;
      }
      if (get().systemId === to) await get().refreshHistory();
      set({ message: `💾 Сеть «${nm}» сохранена${why.trim() === '' ? ' · версия без «зачем»' : ''}.` });
      return true;
    } catch (e) {
      set({ message: `⚠ Сохранение не удалось: ${e instanceof Error ? e.message : String(e)}` });
      return false;
    }
  },

  refreshHistory: async () => {
    const sys = get().systemId;
    if (!sys.startsWith('net:')) { set({ history: null }); return; }
    const h = await loadHistory(sys);
    if (get().systemId === sys) set({ history: { systemId: sys, ...h } });
  },

  rollbackTo: async (commitId) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const sys = get().systemId;
    const h = get().history;
    const c = h?.systemId === sys ? h.commits.find((x) => x.id === commitId) : undefined;
    if (!sys.startsWith('net:') || c === undefined) {
      set({ message: '⚠ Откат: версия не найдена в истории этой сети.' });
      return;
    }
    const snap = await loadSnapshot(c.snapshot);
    if (snap === undefined) {
      set({ message: `⚠ Откат: снимок версии ${c.id} не найден — история повреждена.` });
      return;
    }
    // another network was opened during the read — this one's snapshot is not applied to it
    if (get().systemId !== sys) { set({ message: '⚠ Откат отменён: пока читалась версия, открыта другая сеть.' }); return; }
    // the variable catalogue is shared by all systems — a rollback of one network does not touch it
    const back = snapshotValues(snap, sys);
    // inputs that did not exist in the version are removed — this is named, not silent
    const dropped = Object.entries(valuesForSystem(get().layerValues, sys))
      .reduce((n, [k, f]) => n + Object.keys(f).filter((fld) => back[k]?.[fld] === undefined).length, 0);
    // ask once the version is found and read — and with no await before the replacement;
    // the layer values being removed are in the question, not after it
    const when0 = new Date(c.ts).toLocaleString('ru-RU');
    if (!guardReplace(`версия от ${when0}${dropped > 0 ? ` (снимет ${dropped} значений слоёв, которых нет в той версии)` : ''}`, REPLACE_SCOPES.rollback)) return;
    set({
      ...withNet(seqsForward(snap.net, get().net), get()),
      layerValues: { ...dropSystem(get().layerValues, sys), ...back },
    });
    const when = new Date(c.ts).toLocaleString('ru-RU');
    await get().saveNet(sys.slice('net:'.length), `↶ откат к версии от ${when}${c.why ? ` («${c.why}»)` : ''}`, c.id);
    if (dropped > 0) {
      set({ message: `${get().message} ⚠ снято ${dropped} значений, которых не было в той версии (вернуть — откатом к предыдущей).` });
    }
  },

  tagVersion: async (commitId, name, period) => {
    const sys = get().systemId;
    const nm = name.trim();
    if (!sys.startsWith('net:') || nm === '') { set({ message: '⚠ Метка: нужна сохранённая сеть и имя метки.' }); return; }
    if (period !== undefined && !(period.from <= period.to)) { set({ message: '⚠ Метка: период данных «с» позже «по».' }); return; }
    // a taken tag name is not overwritten silently
    const taken = get().history?.refs.find((r) => r.key === refKey(sys, 'tag', nm));
    if (taken !== undefined && taken.commit !== commitId) { set({ message: `⚠ Метка «${nm}» уже стоит на другой версии — выбери другое имя.` }); return; }
    await putRef({
      key: refKey(sys, 'tag', nm), systemId: sys, kind: 'tag', name: nm, commit: commitId,
      ...(period !== undefined ? { period } : {}),
    });
    await get().refreshHistory();
    set({ message: `🏷 Метка «${nm}» поставлена.` });
  },

  diffVersions: async (a, b) => {
    const h = get().history;
    const find = (id: string): VersionCommit => {
      const c = h?.commits.find((x) => x.id === id);
      if (c === undefined) throw new Error(`версия ${id} не найдена`);
      return c;
    };
    const [sa, sb] = await Promise.all([loadSnapshot(find(a).snapshot), loadSnapshot(find(b).snapshot)]);
    if (sa === undefined || sb === undefined) throw new Error('снимок версии не найден — история повреждена');
    return semanticDiff(sa, sb);
  },

  loadNet: async (name) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    try {
      const rec = await loadSandboxNet(name);
      if (!rec) {
        set({ message: `⚠ Сеть «${name}» не найдена.` });
        return;
      }
      // loadNet did not reset the challenge and did not force the source —
      // λ from the saved network replaced demand under 🔒. As in loadFromTask:
      // loading one's own network CLOSES the challenge (the source lock does not lie).
      const hadChallenge = get().challenge !== null;
      // values — from disk in ONE step with the network (no race with edits) and only for its nodes
      const sys = systemIdForNet(name);
      const loaded: LayerValues = {};
      // a read failure is NOT "no values": the network is not loaded, otherwise the next "💾" would overwrite
      // what was saved with empty. The error goes to the catch below.
      for (const r of await readLayerValues(sys)) loaded[r.key] = r.fields;
      // ask once the network is found and read — and with no await before the replacement
      if (!guardReplace(`сохранённая сеть «${name}»`, REPLACE_SCOPES.loadNet)) return;
      // targets are reconciled with the network AFTER keys are issued — in an old network
      // with parallel edges the target "S1>SINK" became "S1>SINK>e1"; reconciling with the raw
      // network left a ghost in memory, which "💾" wrote back
      const w = withNet(rec.net, get());
      const kept = keepNetTargets(loaded, sys, w.net);
      const lost = Object.keys(loaded).length - Object.keys(kept).length;
      set({
        systemId: sys,
        layerBoundary: true,
        layerValues: { ...dropSystem(get().layerValues, sys), ...kept },
        ...w,
        positions: rec.positions ?? {},
        origin: null,
        challenge: null,
        challengeResult: null,
        selectedId: rec.net.stations[0]?.id ?? null,
        message: (hadChallenge
          ? `📂 Сеть «${name}» загружена · челлендж закрыт: загружена своя сеть (источник разлочен).`
          : `📂 Сеть «${name}» загружена.`)
          + (lost > 0 ? ` ⚠ ${lost} записей значений без цели в сети не загружены (параллельные рёбра адресуются ключом).` : ''),
      });
    } catch (e) {
      set({ message: `⚠ Загрузка не удалась: ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  deleteNet: async (name) => {
    try {
      await deleteSandboxNet(name);
      await get().refreshNets();
      // the layer values of the deleted network are removed, otherwise a new network with the same name would resurrect them
      const sys = systemIdForNet(name);
      void deleteLayerSystem(sys).catch(() => {});
      // the history of the deleted network goes to an archive tag; a new network with the same name starts from scratch
      await archiveBranch(sys, refKey(sys, 'branch', MAIN_BRANCH));
      if (get().systemId === sys) {
        // the network on the canvas stays — its values live on as a draft (in memory)
        set({ layerValues: rekeySystem(get().layerValues, sys, DRAFT_SYSTEM), systemId: DRAFT_SYSTEM, layerUndo: rekeySnapshots(get().layerUndo, sys, DRAFT_SYSTEM), redoStack: rekeyRedo(get().redoStack, sys, DRAFT_SYSTEM) });
      } else {
        // a redo leading into the deleted network would resurrect its system — such a redo is removed
        // entries are removed up to and including the topmost entry of the deleted network; those above do not lead to it
        const rs = get().redoStack;
        let top = -1;
        rs.forEach((r, i) => { if (r.systemId === sys) top = i; });
        set({ layerValues: dropSystem(get().layerValues, sys), ...(top >= 0 ? { redoStack: rs.slice(top + 1) } : {}) });
      }
      set({ message: `🗑 Сеть «${name}» удалена.` });
    } catch (e) {
      set({ message: `⚠ Удаление не удалось: ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  refreshNets: async () => {
    try {
      const all = await listSandboxNets();
      set({ savedNets: all.map((r) => ({ name: r.name, ts: r.ts })) });
    } catch {
      /* no IndexedDB (a test) — the panel is simply empty */
    }
  },

  /* Layer values travel in the same export in the `layers` field (the network format does not change: `importSandbox`
     does not read the `layers` field, `importJson` reads it). The "People" fields (family/critical/on-duty) are written TWICE — into
     `layers.people` and into the `people` field for reading by hand; on import the `people` field, if present, takes precedence as a whole. */
  exportJson: () => {
    // private reference case: "People" (family/critical/on-duty) — also as the scene's `people` field, readable by hand
    const text = exportSandbox(get().net, get().positions, peopleForExport(get().layerValues, get().systemId));
    let layers: ReturnType<typeof exportLayers>;
    try {
      layers = exportLayers(get().layerValues, get().systemId);
    } catch (e) {
      // a secret in "Registry"/"Systems" — the export is not given out (the file will go to git); empty = no export
      set({ message: `⛔ ${redactSecrets(e instanceof Error ? e.message : String(e))}` });
      return '';
    }
    if (Object.keys(layers).length === 0) return text;
    return JSON.stringify({ ...(JSON.parse(text) as object), layers }, null, 2);
  },

  importJson: (text) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (!guardReplace('сеть из JSON', REPLACE_SCOPES.importJson)) return;
    try {
      const { net, positions, warnings: netWarnings, people, peopleWarnings } = importSandbox(text);
      // layers are checked BEFORE the network is replaced; failures are local, not "all or nothing": a broken field/record is discarded and
      // named, the network is accepted; a refusal of the whole — only for an unreadable layer structure and a secret (protective)
      const rawFile = JSON.parse(text) as Record<string, unknown>;
      const rawLayers = rawFile['layers'];
      const { values: importedLayers, dropped: droppedLayers } = importLayersReport(rawLayers, DRAFT_SYSTEM);
      const ch = get().challenge;
      if (ch !== null) {
        // the source is locked by the challenge: the imported network does not override it
        net.source = { ...net.source, lambda: ch.demand.lambda, cv: ch.demand.cv };
      }
      /*
       * The message used to claim "and valid" UNCONDITIONALLY — including
       * when the challenge lock replaced the source and the network stopped converging. The word
       * "valid" has the right to appear only after the check.
       */
      const next = withNet(net, get());
      const errs = next.issues.filter((i) => i.severity === 'error');
      // losses are counted on ONE set — the `layers` records (the `people` records are already reconciled
      // with the network in `cleanPeople`, and added after the reconciliation they would mute the warning about lost ones)
      const keptLayers = keepNetTargets(importedLayers, DRAFT_SYSTEM, next.net);
      const lostImp = Object.keys(importedLayers).length - Object.keys(keptLayers).length;
      // the scene's `people` field (an object) FULLY replaces the "People" fields from `layers` (erased by hand in `people` — removed);
      // no field (an old file) or it is not an object (a warning already exists) — "People" from `layers`, as before
      const peopleRaw = rawFile['people'];
      const peopleOwns = typeof peopleRaw === 'object' && peopleRaw !== null && !Array.isArray(peopleRaw);
      const keptImp = peopleIntoValues(peopleOwns ? withoutPeopleFields(keptLayers, DRAFT_SYSTEM) : keptLayers, DRAFT_SYSTEM, people);
      set({
        // an import is a new network: a draft holding only the values from the file
        systemId: DRAFT_SYSTEM,
        layerBoundary: true,
        layerValues: { ...dropSystem(get().layerValues, DRAFT_SYSTEM), ...keptImp },
        ...next,
        positions,
        origin: null,
        selectedId: net.stations[0]?.id ?? null,
        message: (errs.length === 0
          ? '📥 Импорт: сеть загружена и валидна.'
          : `📥 Импорт: сеть загружена, но НЕ валидна (${errs.length}): ${errs[0]!.text}`)
          + (lostImp > 0 ? ` ⚠ ${lostImp} записей значений без цели в сети не загружены.` : '')
          + (peopleWarnings.length > 0 ? ` ⚠ Люди: не загружено ${peopleWarnings.length} — ${redactSecrets(peopleWarnings.slice(0, 3).join('; '))}${peopleWarnings.length > 3 ? ' …' : ''}` : '')
          + (droppedLayers.length > 0 ? ` ⚠ Слои: не загружено ${droppedLayers.length} — ${redactSecrets(droppedLayers.slice(0, 3).join('; '))}${droppedLayers.length > 3 ? ' …' : ''}` : '')
          + (netWarnings.length > 0 ? ` ⚠ Сеть: не загружено ${netWarnings.length} — ${redactSecrets(netWarnings.slice(0, 3).join('; '))}${netWarnings.length > 3 ? ' …' : ''}` : ''),
      });
    } catch (e) {
      // the refusal text may carry a value from the file — pass it through redaction
      set({ message: `⛔ Импорт отклонён: ${redactSecrets(e instanceof Error ? e.message : String(e))}` });
    }
  },

  /**
   * A network built from the user's MEASUREMENTS. Behaves like importJson:
   * resets the task origin, and under an active challenge does NOT override
   * the locked source (otherwise an import would become a bypass of the anti-cheat).
   */
  adoptNet: (net, note) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (!guardReplace('сеть по замерам', REPLACE_SCOPES.adopt)) return;
    const ch = get().challenge;
    const adopted: SandboxNet =
      ch === null ? net : { ...net, source: { ...net.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    set({
      ...draftPatch(get().layerValues),
      ...withNet(adopted, get()),
      positions: {},
      origin: null,
      selectedId: adopted.stations[0]?.id ?? null,
      message: note,
    });
  },

  loadVariantNet: (net, positions, note) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return false; }
    const ch = get().challenge;
    const shown: SandboxNet = ch === null ? net : { ...net, source: { ...net.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    set({ ...withNet(shown, get()), undoStack: [], positions: { ...positions }, selectedId: null, message: note });
    return true;
  },

  undo: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const stack = get().undoStack;
    const prev = stack[stack.length - 1];
    if (prev === undefined) {
      set({ message: '↶ Откатывать нечего.' });
      return;
    }
    // a safety net (on top of clearing the stack in startChallenge): under
    // an active challenge the source is forced from demand (like importJson) — undo
    // cannot unlock λ/cv and lead the UI into the dead end "🔒 with a foreign λ"
    const ch = get().challenge;
    const back: SandboxNet =
      ch === null ? prev : { ...prev, source: { ...prev.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    // undo returns the network but NOT the id counters — otherwise "+ station"
    // after "↶" would again issue S2/e2/R1, which have already gone outside (GPI, exports)
    const restoredRaw = seqsForward(back, get().net);
    // marks of numbers are a description, edited bypassing history; an undo of physics does not take them away
    const restoredBase = restoreMarks(restoredRaw, restoredRaw.params, get().net);
    // step and people names and the business description are edited bypassing history — undo does not erase them (nor does redo)
    // an undo of a REPLACEMENT of the whole network (import, preset, 📂, network from measurements) returns the previous network with its names —
    // current texts can be kept only when undoing an edit inside one network (the boundary is the layer snapshot)
    const boundary = get().layerUndo[get().layerUndo.length - 1]?.boundary === true;
    const restored: SandboxNet = boundary ? restoredRaw : keepDescriptions(restoredBase, get().net);
    // the values of a returned node are restored by the reconciliation after a network change (subscribe below)
    const sel = get().selectedId;
    const st0 = get();
    const redoEntry: RedoEntry = { net: st0.net, systemId: st0.systemId, values: valuesForSystem(st0.layerValues, st0.systemId), ...(boundary ? { boundary: true } : {}) };
    // an undo of an edit of departments/income (the networks differ only by org) — the run, the curve and the verdict are the same, not dropped
    const orgOnly = onlyOrgDiffers(restored, st0.net);
    set({
      redoStack: [...st0.redoStack.slice(-(UNDO_MAX - 1)), redoEntry],
      net: restored,
      issues: validateSandbox(restored, { horizon: get().horizon, replications: get().replications, eventBudget: runBudget(get().replications) }),
      ...(orgOnly ? {} : {
        result: null, // the run was about another network → invalidation
        frame: null, // the frame must die together with the recording on this path too
        curve: null, // the curve was about ANOTHER network
        challengeResult: null,
        decision: null, // the decision verdict was about another network — as in withNet
      }),
      undoStack: stack.slice(0, -1),
      // the screen prices — from the returned network (replacing a network rolls back its prices too)
      economics: economicsOf(restored),
      // positions are NOT rolled back (cosmetic); origin.modified is not "unmodified"
      selectedId:
        sel !== null && sel !== SANDBOX_SRC && !restored.stations.some((st) => st.id === sel)
          ? restored.stations[0]?.id ?? null
          : sel,
      message: '↶ Откат к предыдущей сети.',
    });
  },

  redo: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const stack = get().redoStack;
    const entry = stack[stack.length - 1];
    if (entry === undefined) { set({ message: '↷ Повторять нечего.' }); return; }
    // as in undo: under a challenge the source comes from demand; id counters only go forward; marks of numbers — the current ones
    const ch = get().challenge;
    const fwd: SandboxNet = ch === null ? entry.net : { ...entry.net, source: { ...entry.net.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    const raw = seqsForward(fwd, get().net);
    // a step name and the business description are edited bypassing history — redo does not erase what was done after "↶"
    // marks are the current ones, but a returned number brings its own mark
    const withParams: SandboxNet = restoreMarks(raw, raw.params, get().net);
    const next: SandboxNet = entry.boundary === true ? raw : keepDescriptions(withParams, get().net);
    const sel = get().selectedId;
    redoing = true;
    try {
      // through withNet: the previous network goes to the undo stack (and the layer snapshot — by the subscription), the run is dropped
      // a redo of an edit of departments/income — through withOrgNet: into the undo stack, the run stays alive
      set({
        ...(onlyOrgDiffers(next, get().net) ? withOrgNet(next, get()) : withNet(next, get())),
        redoStack: stack.slice(0, -1),
        selectedId: sel !== null && sel !== SANDBOX_SRC && !next.stations.some((s) => s.id === sel) ? next.stations[0]?.id ?? null : sel,
        message: '↷ Повтор отменённого.',
      });
    } finally {
      redoing = false;
    }
    // the layer values of returned nodes: from the entry; for live nodes the current ones take precedence (as with "↶")
    const s = get();
    if (entry.systemId === s.systemId) {
      const merged = keepNetTargets({ ...entry.values, ...valuesForSystem(s.layerValues, s.systemId) }, s.systemId, s.net);
      set({ layerValues: { ...dropSystem(s.layerValues, s.systemId), ...merged } });
    } else {
      set({ systemId: entry.systemId, layerValues: { ...dropSystem(s.layerValues, entry.systemId), ...keepNetTargets(entry.values, entry.systemId, s.net) } });
    }
  },

  /* ── the Designer: layers ── */
  upsertVariable: (def) => {
    set({ variables: [...get().variables.filter((v) => v.id !== def.id), def] });
    void putVariable(def).catch(() => { /* no IndexedDB (a test) — the catalogue lives in memory */ });
  },
  removeVariable: (id) => {
    // The PASSPORT is deleted, the values stay: the deletion is reversible (recreate with the same id —
    // the numbers are back). A new variable on an id occupied by values warns in the editor
    // and erases them only explicitly (wipeVarInputs).
    set({ variables: get().variables.filter((v) => v.id !== id) });
    void deleteVariable(id).catch(() => {});
  },
  wipeVarInputs: (id) => {
    const values: LayerValues = {};
    for (const [k, fields] of Object.entries(get().layerValues)) {
      if (!k.includes('|vars|') || !Object.prototype.hasOwnProperty.call(fields, id)) { values[k] = fields; continue; }
      const rest = { ...fields };
      delete rest[id];
      if (Object.keys(rest).length > 0) values[k] = rest;
    }
    set({ layerValues: values });
  },
  setVarInput: (varId, target, rec) => {
    get().setLayerField('vars', target, varId, rec === undefined ? undefined : encodeInput(rec));
  },
  setLayerField: (layer, targetId, field, value) => {
    const sys = get().systemId;
    const prevValues = get().layerValues;
    set({ layerValues: setField(prevValues, sys, layer, targetId, field, value) });
  },
  putCyberItem: (kind, x) => {
    try {
      set({ layerValues: putCyber(get().layerValues, get().systemId, kind, x) });
      return true;
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
      return false;
    }
  },
  sendCyberToRegistry: () => {
    const sys = get().systemId;
    try {
      // discarded cyber-layer records — name them (they did not go to the registry)
      const cy = cyberFromValuesReport(get().layerValues, sys);
      const { ready, needsFair } = toRegistry(cy.model);
      // failures are local, not "all or nothing": a broken finding in the registry does not fail the sending of all — it is not overwritten
      const stored = findingsFromValuesReport(get().layerValues, sys);
      const have = new Map(stored.findings.map((f) => [f.id, f]));
      const broken = new Set(stored.rejected.map((r) => r.id));
      let v = get().layerValues;
      let sent = 0;
      const skipped: string[] = [];
      const refused: string[] = [];
      const sentIds = new Set<string>();
      for (const f of ready) {
        if (broken.has(f.id)) { skipped.push(f.id); continue; }
        const old = have.get(f.id);
        // a finding whose earlier plan/decision carries a secret (written before the check) does not fail
        // the sending of the others — it is not updated and is named
        try {
          v = putFinding(v, sys, old === undefined ? f : { ...f, status: old.status, ...(old.plan !== undefined ? { plan: old.plan } : {}), ...(old.resolution !== undefined ? { resolution: old.resolution } : {}), ...(old.fixCost !== undefined ? { fixCost: old.fixCost } : {}) });
        } catch (e) {
          refused.push(`${f.id} — ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        sent++;
        sentIds.add(f.id);
      }
      const bad = (stored.rejected.length > 0 ? redactSecrets(` ⚠ В реестре битые находки (не тронуты${skipped.length > 0 ? `, не обновлены: ${skipped.join(', ')}` : ''}): ${stored.rejected.map((r) => `${r.id} — ${r.reason}`).slice(0, 3).join('; ')}.`) : '')
        + (refused.length > 0 ? redactSecrets(` ⚠ Не обновлены (отказ записи): ${refused.slice(0, 3).join('; ')}${refused.length > 3 ? ' …' : ''}.`) : '');
      const lost = cy.dropped.length > 0 ? redactSecrets(` ⚠ Кибер-слой: не загружено записей ${cy.dropped.length} — в реестр не ушли: ${cy.dropped.slice(0, 3).join('; ')}${cy.dropped.length > 3 ? ' …' : ''}.`) : '';
      // those sent now are overwritten with fresh money; name the others (sending will not fix them)
      const stale = stored.recomputed.filter((x) => !sentIds.has(x.id));
      const recomp = stale.length > 0 ? redactSecrets(` ⚠ В реестре деньги разошлись с оценкой FAIR — показано по оценке, проверьте карточку: ${stale.map((x) => x.id).slice(0, 5).join(', ')}${stale.length > 5 ? ' …' : ''}.`) : '';
      set({ layerValues: v, message: `🛡 В реестр: ${sent}.${needsFair.length > 0 ? ` Без оценки FAIR не ушло: ${needsFair.length}.` : ''}${lost}${bad}${recomp}` });
      return sent;
    } catch (e) {
      set({ message: `⛔ ${redactSecrets(e instanceof Error ? e.message : String(e))}` });
      return 0;
    }
  },
  toggleLayer: (id) => {
    if (!LAYER_ACTIVE[id]) return; // a "soon" layer is not turned on
    set({ layersOn: { ...get().layersOn, [id]: !get().layersOn[id] } });
  },
  setActiveLayer: (id) => set({ activeLayer: id }),
  setLayersConfig: (patch) => set({ layersConfig: { ...get().layersConfig, ...patch } }),
}));

/**
 * LAYERS FOLLOW THE NETWORK — one subscription for all paths.
 *
 *  1. The undo stack grew → a layer snapshot of the PREVIOUS state is put next to it.
 *  2. The undo stack shrank by one (↶) → the system returns to the snapshot;
 *     the values of live nodes are taken as current (layer edits made after that network
 *     edit are not lost), and returned nodes get theirs from the snapshot.
 *  3. The stack was cleared (reset, challenge) → no snapshots.
 *  4. The network changed within the same system → values of nodes no longer in the
 *     network are cut off: a new station with the same id will not get them. Only
 *     "↶" can bring them back — from the snapshot.
 */
/*
 * The variable catalogue — from disk at start. A failure of ANY kind (no IndexedDB,
 * a read refusal, the storage module replaced without this function) does not break the creation
 * of the store: the catalogue is then empty and lives in memory. A synchronous throw is caught too —
 * found by a full run: the experiment journal test replaces db.js entirely.
 */
try {
  void listVariables().then((vs) => {
    if (vs.length === 0) return;
    // edits made before the disk answered take precedence (by id)
    const mine = new Map(useSandboxStore.getState().variables.map((v) => [v.id, v]));
    useSandboxStore.setState({ variables: [...vs.filter((v) => !mine.has(v.id)), ...mine.values()] });
  }).catch(() => {});
} catch { /* the catalogue is in memory */ }

/**
 * Any edit of the network or prices drops the run, the curve and the decision (they are about another network). If the action
 * did not say so itself (the message did not change) — we say it, otherwise the "run ready" status stays on screen.
 */
/** What the lever card was computed on — seed, replications, window (they changed — the card is about something else). */
export interface LeverRun { seed: number; replications: number; warmup: number; horizon: number }
export const sameLeverRun = (a: LeverRun, b: LeverRun): boolean =>
  a.seed === b.seed && a.replications === b.replications && a.warmup === b.warmup && a.horizon === b.horizon;

/** names EXACTLY what was dropped — also on a partial drop (a price dropped the decision, the run is intact). */
export const droppedText = (names: readonly string[]): string => `Изменение сняло: ${names.join(', ')} (посчитано для прежней сети или цен). Пересчитай.`;
useSandboxStore.subscribe((s, prev) => {
  if (s.message !== prev.message) return;
  const gone = DROPPABLE.filter(([k]) => prev[k] !== null && s[k] === null).map(([, name]) => name);
  if (gone.length > 0) useSandboxStore.setState({ message: droppedText(gone) });
});

useSandboxStore.subscribe((s, prev) => {
  if (s.undoStack !== prev.undoStack) {
    const n = s.undoStack.length;
    const pn = prev.undoStack.length;
    const popped = n === pn - 1 && s.undoStack.every((x, i) => x === prev.undoStack[i]);
    // "↶" down to an empty stack is still an undo, not a clear: checked FIRST
    if (popped) {
      const snap = prev.layerUndo[prev.layerUndo.length - 1];
      const rest = prev.layerUndo.slice(0, -1);
      if (snap === undefined) {
        useSandboxStore.setState({ layerUndo: rest, layerValues: keepNetTargets(s.layerValues, s.systemId, s.net) });
      } else {
        // the boundary of a new network — the snapshot as is; otherwise live nodes keep their later edits
        const current = !snap.boundary && snap.systemId === s.systemId ? valuesForSystem(s.layerValues, s.systemId) : {};
        const merged = keepNetTargets({ ...snap.values, ...current }, snap.systemId, s.net);
        useSandboxStore.setState({
          layerUndo: rest,
          systemId: snap.systemId,
          layerValues: { ...dropSystem(s.layerValues, snap.systemId), ...merged },
        });
      }
      return;
    } else if (n === 0) {
      if (s.layerUndo.length > 0) useSandboxStore.setState({ layerUndo: [] });
      // a replacement of the whole network (reset, variant, draft, task) — nothing left to redo
      if (s.redoStack.length > 0) useSandboxStore.setState({ redoStack: [] });
    } else if (s.undoStack[n - 1] === prev.net) {
      const snap: LayerSnapshot = { systemId: prev.systemId, values: valuesForSystem(prev.layerValues, prev.systemId), boundary: s.layerBoundary };
      useSandboxStore.setState({ layerUndo: [...prev.layerUndo, snap].slice(-n) });
      // a new edit after "↶" — the history branch is gone, the redo of the undone is removed (except "↷" itself)
      if (!redoing && s.redoStack.length > 0) useSandboxStore.setState({ redoStack: [] });
    } else if (s.layerUndo.length > n) {
      useSandboxStore.setState({ layerUndo: s.layerUndo.slice(-n) });
    }
  }
  if (useSandboxStore.getState().layerBoundary) {
    netGeneration++;
    useSandboxStore.setState({ layerBoundary: false });
  }
  const cur = useSandboxStore.getState();
  if (cur.net !== prev.net && cur.systemId === prev.systemId) {
    const kept = keepNetTargets(cur.layerValues, cur.systemId, cur.net);
    if (kept !== cur.layerValues) useSandboxStore.setState({ layerValues: kept });
  }
});

/* ── draft autosave ───────────────────────────────────────────────────────────
 * Without it a reload/closed tab erased the built network. Written when the network, the layout or
 * the layer values change (not the run and not the selection) and there is no challenge (its network is restored from the task). The write uses the same
 * export as "Import/export": a secret in layers → the export refuses → the draft is NOT written (the secret does not go
 * into localStorage). */

/** The draft text or null (a secret in layers — do not save). */
export function draftText(s: Pick<SandboxState, 'net' | 'positions' | 'layerValues' | 'systemId'>): string | null {
  try {
    const text = exportSandbox(s.net, s.positions);
    const layers = exportLayers(s.layerValues, s.systemId);
    return Object.keys(layers).length === 0 ? text : JSON.stringify({ ...(JSON.parse(text) as object), layers }, null, 2);
  } catch {
    return null;
  }
}

/**
 * A draft exists only for a FREE network (a draft, without a task or a challenge). A saved network is stored in
 * "My networks", a task — in the bank; restoring them as a nameless draft would mean losing the name, the SLO and the budget.
 */
export function draftEligible(s: Pick<SandboxState, 'systemId' | 'origin' | 'challenge'>): boolean {
  return s.systemId === DRAFT_SYSTEM && s.origin === null && s.challenge === null;
}

/** A secret in layers — writing is impossible; the previous draft is erased (otherwise a stale one would come back). */
export const DRAFT_SECRET_MESSAGE = '⚠ Автосохранение черновика остановлено: в слоях есть похожее на секрет. Прежний черновик стёрт, чтобы при перезагрузке не вернулась устаревшая сеть.';
let draftSecretWarned = false;

function writeDraftNow(store: DraftStorage, now: () => Date): void {
  const s = useSandboxStore.getState();
  if (!draftEligible(s)) return;
  const text = draftText(s);
  if (text === null) {
    try { store.removeItem(DRAFT_KEY); } catch { /* private mode */ }
    if (!draftSecretWarned) { draftSecretWarned = true; useSandboxStore.setState({ message: DRAFT_SECRET_MESSAGE }); }
    return;
  }
  draftSecretWarned = false;
  try { store.setItem(DRAFT_KEY, packDraft(text, now())); } catch { /* quota / private mode — silently, this is a convenience */ }
}

let draftTimer: ReturnType<typeof setTimeout> | null = null;
let draftPending: (() => void) | null = null;
export function scheduleDraftSave(store: DraftStorage | null = draftStorage(), now: () => Date = () => new Date()): void {
  if (store === null) return;
  if (draftTimer !== null) clearTimeout(draftTimer);
  draftPending = () => writeDraftNow(store, now);
  draftTimer = setTimeout(() => { draftTimer = null; const f = draftPending; draftPending = null; f?.(); }, DRAFT_DEBOUNCE_MS);
}

/** An edit in the last 0.6 s before the tab closes — write it out at once. */
export function flushDraftSave(): void {
  if (draftTimer !== null) { clearTimeout(draftTimer); draftTimer = null; }
  const f = draftPending; draftPending = null; f?.();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushDraftSave);

useSandboxStore.subscribe((s, prev) => {
  if (s.net === prev.net && s.positions === prev.positions && s.layerValues === prev.layerValues) return;
  scheduleDraftSave();
});

/**
 * Restores the draft at start (once, from App). Only over an untouched state: the undo stack is empty and
 * there is no challenge — otherwise the person is already working, and replacing their network is not allowed. An undo down to an empty network is not needed —
 * the stack is clean after the restore.
 */
let draftRestoreTried = false;
/** for tests: allow one more restore attempt */
export function resetDraftRestoreForTest(): void { draftRestoreTried = false; }
export function restoreDraft(store: DraftStorage | null = draftStorage()): boolean {
  if (store === null) return false;
  // StrictMode calls the effect twice — the second call went into importJson over the restored state and
  // asked "replace the network?" on every reload. The restore happens once per app start.
  if (draftRestoreTried) return false;
  draftRestoreTried = true;
  const s = useSandboxStore.getState();
  if (s.undoStack.length > 0 || s.challenge !== null || s.origin !== null) return false;
  let raw: string | null = null;
  try { raw = store.getItem(DRAFT_KEY); } catch { return false; }
  const rec = unpackDraft(raw);
  if (rec === null) return false;
  s.importJson(rec.text);
  const after = useSandboxStore.getState();
  // an import refusal or a cancelled replacement is not "restored"
  if (after.message.startsWith('⛔') || after.message === REPLACE_CANCELLED) return false;
  useSandboxStore.setState({ undoStack: [], layerUndo: [], message: `↺ Восстановлен черновик от ${draftTime(rec.at)} (автосохранение). ${after.message.replace(/^📥 Импорт: /, '')}` });
  return true;
}
