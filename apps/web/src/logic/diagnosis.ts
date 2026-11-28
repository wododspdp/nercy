import type { RunSummary, StationView } from './summary.js';

/** Taxonomy of causes (diagnosis before the fix). */
export type Cause = 'rho_high' | 'arrival_cv' | 'service_cv' | 'buffer_blocking' | 'wrong_split';

export const CAUSES: { id: Cause; label: string }[] = [
  { id: 'rho_high', label: 'Утилизация выше порога (ρ→1)' },
  { id: 'arrival_cv', label: 'Вариабельность прихода (CV)' },
  { id: 'service_cv', label: 'Вариабельность обслуживания (CV)' },
  { id: 'buffer_blocking', label: 'Блокировка буфером' },
  { id: 'wrong_split', label: 'Ошибочный сплит' },
];

export interface Diagnosis {
  nodeId: string;
  cause: Cause;
}

/** Engine truth: the node with the largest contribution to delay. */
export function trueBottleneck(summary: RunSummary): string | null {
  return summary.bottleneck;
}

/**
 * The minimum of a task that the heuristic needs. `source`/`demand`/`out` are optional
 * for the sake of hand-written scenes in tests: without them the corresponding cause is simply not inferred.
 */
export interface CauseTask {
  stations: { id: string; serviceCv: number; out?: { to: string; prob: number; retry?: unknown }[]; buffer?: unknown }[];
  demand?: { cv: number };
}

/** The "variability is high" threshold — the same one the service CV had. */
const HIGH_CV = 1.5;
/** A split is "wrong": the bottleneck is overloaded while a sibling branch of the same split is idle. */
const SPLIT_HOT_RHO = 0.85;
const SPLIT_GAP_RHO = 0.4;

/**
 * The true cause from the bottleneck node's metrics (engine heuristic):
 * blocking > high variability (arrival or service, whichever is larger) >
 * a skewed split > high ρ.
 *
 * 🔴 The heuristic used to know only three causes out of five, while there were
 * five buttons. "Arrival variability" and "Wrong split" could NEVER be accepted
 * — not even on a generated task with arrival cv 3 or a 90/10 split.
 * The curated bank has neither (arrival cv is 1 everywhere, the most skewed
 * split is 0.72 against 0.48), and `diagnosis.test.ts` locks that the bank's
 * verdicts did not change when the two causes were added.
 */
export function inferCause(station: StationView, task: CauseTask, all: readonly StationView[] = []): Cause {
  if (station.blockedShare > 0.05) return 'buffer_blocking';
  const cfg = task.stations.find((s) => s.id === station.id);
  const cs = cfg?.serviceCv ?? 0;
  /*
   * The arrival CV is taken as the same at all nodes — THE SAME model the solver
   * uses (`estimateConfig`: "the input SCV is the same across nodes"). The first
   * version saw it only at the node next to the source, which was physically
   * wrong: a lightly loaded station barely smooths the flow
   * (cd² = ρ²cs² + (1−ρ²)ca²), and a bursty arrival reaches the bottleneck downstream.
   */
  const ca = task.demand?.cv ?? 0;
  if (ca >= HIGH_CV && ca > cs) return 'arrival_cv';
  if (cs >= HIGH_CV) return 'service_cv';
  if (station.rho >= SPLIT_HOT_RHO && idleSibling(station, task, all)) return 'wrong_split';
  return 'rho_high';
}

/** Whether the bottleneck has a sibling branch of the same split that is idle (sibling ρ from `all`). */
function idleSibling(station: StationView, task: CauseTask, all: readonly StationView[]): boolean {
  for (const parent of task.stations) {
    const branches = (parent.out ?? []).filter((e) => e.retry === undefined && e.to !== parent.id);
    if (branches.length < 2 || !branches.some((e) => e.to === station.id)) continue;
    for (const e of branches) {
      if (e.to === station.id) continue;
      const r = all.find((x) => x.id === e.to)?.rho;
      if (r !== undefined && r <= station.rho - SPLIT_GAP_RHO) return true;
    }
  }
  return false;
}

export interface DiagnosisGrade {
  nodeCorrect: boolean;
  causeCorrect: boolean;
  /** the diagnosis is correct = BOTH the node and the cause matched */
  correct: boolean;
  trueNode: string | null;
  trueCause: Cause | null;
  /**
   * Under blocking — the station whose finite buffer holds the bottleneck. Accepted
   * on a par with `trueNode`: see `blockingBufferOf`.
   */
  blockingBuffer?: string;
}

/**
 * 🔴 In buffer tasks the "bottleneck" by contribution to delay is the node
 * BEFORE the buffer (it stands blocked: t1-buffer-ward → TRIAGE,
 * t2-buffer-sizing → S1), while the task's lever is the buffer of the NEXT
 * station (WARD, S2). A learner who pointed at "WARD + blocking" understood the
 * task correctly and got "wrong". So both nodes of the pair "blocked → holding
 * buffer" are accepted, and the screen names this pair in words.
 */
function blockingBufferOf(nodeId: string, task: CauseTask): string | undefined {
  const st = task.stations.find((s) => s.id === nodeId);
  for (const e of st?.out ?? []) {
    if (e.retry !== undefined) continue;
    if (task.stations.find((s) => s.id === e.to)?.buffer !== undefined) return e.to;
  }
  return undefined;
}

export function causeLabel(c: Cause | null): string {
  return CAUSES.find((x) => x.id === c)?.label ?? '—';
}

/** The truth of the diagnosis in words: the node (and the buffer holding it) + the cause in Russian, not an id. */
export function diagnosisTruth(g: DiagnosisGrade): string {
  const node = g.blockingBuffer !== undefined
    ? `узел ${g.trueNode} стоит заблокированным буфером ${g.blockingBuffer} (засчитывается любой из двух)`
    : `узел ${g.trueNode}`;
  return `${node}, причина «${causeLabel(g.trueCause)}»`;
}

export function gradeDiagnosis(
  d: Diagnosis,
  summary: RunSummary,
  task: CauseTask,
): DiagnosisGrade {
  const trueNode = trueBottleneck(summary);
  const st = summary.stations.find((s) => s.id === trueNode);
  const trueCause = st ? inferCause(st, task, summary.stations) : null;
  const blockingBuffer = trueCause === 'buffer_blocking' && trueNode !== null ? blockingBufferOf(trueNode, task) : undefined;
  const nodeCorrect = d.nodeId === trueNode || (blockingBuffer !== undefined && d.nodeId === blockingBuffer);
  const causeCorrect = d.cause === trueCause;
  return {
    nodeCorrect, causeCorrect, correct: nodeCorrect && causeCorrect, trueNode, trueCause,
    ...(blockingBuffer !== undefined ? { blockingBuffer } : {}),
  };
}
