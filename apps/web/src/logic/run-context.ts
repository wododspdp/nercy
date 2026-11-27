/**
 * Общий слой для инструментов разбора: запись затора (Ф23), графики, деньги (Ф24),
 * выгрузка (Ф22) должны работать ОДИНАКОВО в Тренажёре и в Конструкторе.
 *
 * До этого весь v4 жил только в Конструкторе: в задаче нельзя было ни посмотреть,
 * как рождался затор, ни узнать, сколько стоила ошибка — приходилось вручную
 * переносить сеть в другую вкладку. Это не задумка, это перекос, и `RunContext`
 * его закрывает: панели читают контекст, а не конкретный store.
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
  /** откуда прогон: задача Тренажёра или свободная сеть Конструктора */
  source: 'task' | 'sandbox';
  /** человекочитаемое название источника (для шапки выгрузки и подписи) */
  title: string;
  /** сеть в терминах конструктора — общий язык для экономики и графиков */
  net: SandboxNet;
  /** сырые репликации движка */
  reps: RunResult[];
  /** кадры записи первой репликации */
  timeline: HeatFrame[];
  agreement: BottleneckAgreement;
  migrations: number;
  maxQueue: number;
  meta: RunExportMeta;
  /** сколько репликаций усреднено в итогах (запись показывает первую) */
  replications: number;
}

/** Собирает контекст из уже посчитанных репликаций (движок больше не гоняется). */
export function buildRunContext(args: {
  source: 'task' | 'sandbox';
  title: string;
  net: SandboxNet;
  reps: RunResult[];
  meta: RunExportMeta;
}): RunContext {
  const servers: Record<string, number> = {};
  // В8: скрытые шаги согласования тоже в рядах движка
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
 * Контекст из задачи Тренажёра. Сеть строится тем же мостом, что и кнопка
 * «🛠 В конструктор» (Ф19), поэтому числа и структура совпадают с тем, что игрок
 * увидит, если откроет задачу в песочнице.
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
