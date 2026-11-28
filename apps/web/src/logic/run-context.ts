/**
 * A shared layer for analysis tools: the jam recording, charts, money and
 * export must work THE SAME in the Trainer and in the Builder.
 *
 * Before this, all of that lived only in the Builder: in a task one could neither see
 * how the jam emerged nor learn what the mistake cost — the network had to be moved
 * to another tab by hand. That was not a design, it was a skew, and `RunContext`
 * removes it: panels read the context, not a specific store.
 */
import type { RunResult } from '@ops/core';
import type { Task, Config } from '@ops/tasks';
import { taskToSandboxNet, type SandboxNet } from './sandbox.js';
import {
  buildTimeline,
  compareBottleneck,
  migrationCount,
  maxQueue as maxQueueOf,
  type HeatFrame,
  type BottleneckAgreement,
} from './heatmap.js';
import type { RunExportMeta } from './export-run.js';
import { expandHidden } from './meeting.js';

export interface RunContext {
  /** where the run comes from: a Trainer task or a free Builder network */
  source: 'task' | 'sandbox';
  /** human-readable source title (for the export header and caption) */
  title: string;
  /** the network in builder terms — the common language for economics and charts */
  net: SandboxNet;
  /** raw engine replications */
  reps: RunResult[];
  /** recording frames of the first replication */
  timeline: HeatFrame[];
  agreement: BottleneckAgreement;
  migrations: number;
  maxQueue: number;
  meta: RunExportMeta;
  /** how many replications are averaged in the totals (the recording shows the first) */
  replications: number;
}

/** Builds the context from already computed replications (the engine is not run again). */
export function buildRunContext(args: {
  source: 'task' | 'sandbox';
  title: string;
  net: SandboxNet;
  reps: RunResult[];
  meta: RunExportMeta;
}): RunContext {
  const servers: Record<string, number> = {};
  // hidden approval steps are in the engine's series too
  for (const st of expandHidden(args.net).stations) servers[st.id] = st.servers;
  const timeline = args.reps[0] ? buildTimeline(args.reps[0], servers) : [];
  return {
    source: args.source,
    title: args.title,
    net: args.net,
    reps: args.reps,
    timeline,
    agreement: compareBottleneck(timeline, args.reps[0]?.stations ?? []),
    migrations: migrationCount(timeline),
    maxQueue: maxQueueOf(timeline),
    meta: args.meta,
    replications: args.reps.length,
  };
}

/**
 * Context from a Trainer task. The network is built by the same bridge as the
 * "🛠 To builder" button, so the numbers and structure match what the player
 * sees when opening the task in the sandbox.
 */
export function contextFromTask(
  task: Task,
  config: Config,
  reps: RunResult[],
  opts: { seed: number; warmup: number; horizon: number; telemetryBucket?: number; kind: 'visible' | 'hidden' },
): RunContext {
  return buildRunContext({
    source: 'task',
    title: `${task.title} · ${opts.kind === 'visible' ? 'проверка' : 'сдача'}`,
    net: taskToSandboxNet(task, config),
    reps,
    meta: {
      seed: opts.seed,
      replications: reps.length,
      warmup: opts.warmup,
      horizon: opts.horizon,
      ...(opts.telemetryBucket !== undefined ? { telemetryBucket: opts.telemetryBucket } : {}),
      source: task.id,
    },
  });
}
