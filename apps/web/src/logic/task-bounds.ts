/**
  * Leaving the task's bounds: report, do not forbid.
 *
  * Product decision: the Trainer and the Builder merge COMPLETELY, i.e. in a
  * task the topology can be changed too, not only servers and buffer within
  * the given limits.
 *
  * The named risk: "fit the budget on the GIVEN network" stops being a
  * constraint if the network can be extended. A task solved by adding a
  * station stops teaching what it was written for, and the mastery ladder loses
  * its footing — it counts as passed tasks that were solved by bypassing the condition.
 *
  * The compromise within that decision: freedom is complete, but **the fact of leaving the
  * original bounds is computed and shown**. The player is free to build
  * anything, and the journal knows whether the task was solved under its own conditions. Staying
  * silent is not an option — otherwise the product teaches that constraints can be ignored.
 */
import type { Task, Config } from '@ops/tasks';
import { taskToSandboxNet, type SandboxNet } from './sandbox.js';

export type BoundsBreach =
  | { kind: 'topology-added'; detail: string }
  | { kind: 'topology-removed'; detail: string }
  | { kind: 'servers-out-of-range'; station: string; value: number; min: number; max: number }
  | { kind: 'buffer-out-of-range'; station: string; value: number; min: number; max: number }
  | { kind: 'service-changed'; station: string; from: number; to: number }
  | { kind: 'source-changed'; from: number; to: number }
  | { kind: 'service-cv-changed'; station: string; from: number; to: number }
  | { kind: 'source-cv-changed'; from: number; to: number }
  | { kind: 'routing-changed'; station: string; from: string; to: string }
  | { kind: 'buffer-added'; station: string }
  | { kind: 'over-budget'; spent: number; budget: number };

export interface BoundsReport {
    /** the solution stayed within the task's conditions */
  withinTask: boolean;
  breaches: BoundsBreach[];
    /** human-readable, for the journal and the verdict */
  summary: string;
}

const EPS = 1e-9;

/** Cost of the solution by the task's price list (servers + buffer, as in the hidden submission). */
export function taskSpend(task: Task, net: SandboxNet): number {
  let total = 0;
  for (const st of net.stations) {
    const decision = task.stations.find((s) => s.id === st.id);
    if (decision === undefined) continue; // a station the task did not have
    total += st.servers * (decision.servers?.costPerServer ?? 0);
    const cap = st.inputCap;
    if (cap !== undefined && decision.buffer !== undefined) {
      total += cap * decision.buffer.costPerUnit;
    }
  }
  return total;
}

/**
  * Checks the actual network against the task's conditions.
 *
  * Returns ALL breaches, not the first: a player who added a station and
  * went over budget must see both reasons — otherwise, having fixed one, they
  * would think the solution became legitimate.
 */
/** A station's routing in words: target, share, attempts — in a stable order. */
function routingKey(out: SandboxNet['stations'][number]['out']): string {
  return out
    .map((e) => `${e.to} ${(e.prob * 100).toFixed(1)}%${e.retry !== undefined ? ` ×${e.retry.maxAttempts}` : ''}`)
    .sort()
    .join(', ');
}

export function checkTaskBounds(task: Task, net: SandboxNet, config: Config): BoundsReport {
  const breaches: BoundsBreach[] = [];
  const ref = taskToSandboxNet(task, { servers: {}, buffer: {} });

  const taskIds = new Set(task.stations.map((s) => s.id));
  const netIds = new Set(net.stations.map((s) => s.id));

  for (const id of netIds) {
    if (!taskIds.has(id)) breaches.push({ kind: 'topology-added', detail: id });
  }
  for (const id of taskIds) {
    if (!netIds.has(id)) breaches.push({ kind: 'topology-removed', detail: id });
  }

  for (const st of net.stations) {
    const decision = task.stations.find((s) => s.id === st.id);
    if (decision === undefined) continue;

    if (decision.servers !== undefined) {
      const { min, max } = decision.servers;
      if (st.servers < min || st.servers > max) {
        breaches.push({ kind: 'servers-out-of-range', station: st.id, value: st.servers, min, max });
      }
    }
    if (decision.buffer !== undefined) {
      const { min, max } = decision.buffer;
      /*
         * A buffer erased on the diagram (∞) must not pass silently — checking
         * only a set value would miss it. An infinite queue instead of the task's buffer is
         * out of range, not "matches".
       */
      const cap = st.inputCap ?? Infinity;
      if (cap < min || cap > max) {
        breaches.push({ kind: 'buffer-out-of-range', station: st.id, value: cap, min, max });
      }
    } else if (st.inputCap !== undefined) {
        // the task has no buffer — a finite capacity on the diagram changes the system itself
      breaches.push({ kind: 'buffer-added', station: st.id });
    }
    /*
       * Service time and source rate are NOT decided by the task: they
       * describe the system, not the solution. Editing them is not an "expensive solution" but
       * a substitution of the condition, so they are checked separately from the ranges.
     */
    if (Math.abs(st.serviceMean - decision.serviceMean) > EPS) {
      breaches.push({ kind: 'service-changed', station: st.id, from: decision.serviceMean, to: st.serviceMean });
    }
    /*
       * Service CV and routing (split shares, retry
       * attempts) are also a CONDITION: without this check a 95/5 split on a 60/40 task
       * gave "matches", and a learner ran one network on the canvas and submitted another.
       * The reference for edges is the same task transferred to the builder (`taskToSandboxNet`):
       * the same renames and edge merging on both sides.
     */
    if (Math.abs(st.serviceCv - decision.serviceCv) > EPS) {
      breaches.push({ kind: 'service-cv-changed', station: st.id, from: decision.serviceCv, to: st.serviceCv });
    }
    const refSt = ref.stations.find((s) => s.id === st.id);
    if (refSt !== undefined) {
      const from = routingKey(refSt.out);
      const to = routingKey(st.out);
      if (from !== to) breaches.push({ kind: 'routing-changed', station: st.id, from, to });
    }
  }
  if (Math.abs(net.source.cv - task.demand.cv) > EPS) {
    breaches.push({ kind: 'source-cv-changed', from: task.demand.cv, to: net.source.cv });
  }

    // the demand rate lives in task.demand (the task's source describes the route),
    // and it is a CONDITION, not a decision: editing it changes the task itself
  if (Math.abs(net.source.lambda - task.demand.lambda) > EPS) {
    breaches.push({ kind: 'source-changed', from: task.demand.lambda, to: net.source.lambda });
  }

  const spent = taskSpend(task, net);
  if (spent > task.budget + EPS) {
    breaches.push({ kind: 'over-budget', spent, budget: task.budget });
  }
  void config;

  return {
    withinTask: breaches.length === 0,
    breaches,
    summary: describeBreaches(breaches),
  };
}

/**
  * Reverse transfer: a solution assembled in the Builder → the task's `Config`.
 *
  * Why the transfer is needed at all and why it is partial. Submission goes through
  * `runner.run({ task, config })`: the runner builds the network itself from the task and the decision,
  * so the journal physically cannot accept an arbitrary topology. Hence
  * the merge works both ways only for what the task can score —
  * servers and buffer. Everything else (an added station, a changed τ or λ)
  * cannot be transferred, and there is no pretending here: returning half a solution and
  * calling it a task submission is the same lie as silently trimming the constraints.
 *
  * Returns `null` if the network is no longer about this task; the UI must then
  * say what exactly is in the way, not just disable the button.
 */
export function configFromNet(task: Task, net: SandboxNet): Config | null {
  const severity = breachSeverity(checkTaskBounds(task, net, { servers: {}, buffer: {} }).breaches);
  if (severity === 'changed-problem') return null;

  const servers: Record<string, number> = {};
  const buffer: Record<string, number> = {};
  for (const st of net.stations) {
    const decision = task.stations.find((s) => s.id === st.id);
    if (decision === undefined) continue;
    if (decision.servers !== undefined) servers[st.id] = st.servers;
    if (decision.buffer !== undefined && st.inputCap !== undefined) buffer[st.id] = st.inputCap;
  }
  return { servers, buffer };
}

export function describeBreaches(breaches: BoundsBreach[]): string {
  if (breaches.length === 0) return 'Решение получено в условиях задачи.';
  const parts = breaches.map((b) => {
    switch (b.kind) {
      case 'topology-added': return `добавлена станция «${b.detail}»`;
      case 'topology-removed': return `убрана станция «${b.detail}»`;
      case 'servers-out-of-range':
        return `приборов на «${b.station}»: ${b.value} вне диапазона ${b.min}…${b.max}`;
      case 'buffer-out-of-range':
        return `буфер на «${b.station}»: ${b.value} вне диапазона ${b.min}…${b.max}`;
      case 'service-changed':
        return `время обслуживания «${b.station}» изменено ${b.from} → ${b.to} — это условие, а не решение`;
      case 'source-changed':
        return `интенсивность потока изменена ${b.from} → ${b.to} — это условие, а не решение`;
      case 'service-cv-changed':
        return `разброс обслуживания «${b.station}» изменён ${b.from} → ${b.to} — это условие, а не решение`;
      case 'source-cv-changed':
        return `разброс прихода изменён ${b.from} → ${b.to} — это условие, а не решение`;
      case 'routing-changed':
        return `маршрут из «${b.station}» изменён: было ${b.from}, стало ${b.to} — это условие, а не решение`;
      case 'buffer-added':
        return `на «${b.station}» появился буфер, которого в задаче нет — это условие, а не решение`;
      case 'over-budget':
        return `бюджет превышен: ${b.spent.toFixed(0)} против ${b.budget}`;
      default: return 'неизвестное отклонение';
    }
  });
  return `Решение вышло за условия задачи: ${parts.join('; ')}.`;
}

/**
  * The split matters for the journal: "more expensive than allowed" and "solved a different task"
  * are different things. The first is still comparable with other solutions, the second is not.
 */
export function breachSeverity(breaches: BoundsBreach[]): 'none' | 'over-budget' | 'changed-problem' {
  if (breaches.length === 0) return 'none';
  const changesProblem = breaches.some((b) =>
    b.kind === 'topology-added' || b.kind === 'topology-removed'
    || b.kind === 'service-changed' || b.kind === 'source-changed'
    || b.kind === 'service-cv-changed' || b.kind === 'source-cv-changed'
    || b.kind === 'routing-changed' || b.kind === 'buffer-added');
  return changesProblem ? 'changed-problem' : 'over-budget';
}

/**
  * WHAT IS SUBMITTED IS NOT WHAT IS ON THE DIAGRAM. The Builder and
  * the task are two stores; the "🏁 Submit" button takes the task's decision, and a canvas edit gets
  * there only via "↩ apply to task" in the strip above the diagram. Reproduced:
  * the canvas had the hand-over station at c=1 (spent 270), but the submission counted the previous c=2 (360),
  * and nothing near the submit button said so.
 *
  * The function answers exactly "does the diagram match what will be submitted"
  * and lists the mismatches in words. The comparison is by the value the runner will actually
  * get (`config[id] ?? min`), not by the presence of a key.
 */
export type CanvasTaskDiff =
  | { kind: 'same' }
  | { kind: 'changed-problem' }
  /**
     * The task is selected but the canvas holds a FOREIGN network
     * (a free sandbox after a reload). A player changed servers from 1 to 16 —
     * the verdict did not change by a byte, because the submission computes the network from the task's
     * conditions and the canvas node is not in it at all. The mismatch
     * used to be computed only when the diagram came FROM this task, so the screen stayed silent.
   */
  | { kind: 'not-loaded' }
  | { kind: 'differs'; diffs: string[] };

export function canvasTaskDiff(task: Task, net: SandboxNet, config: Config): CanvasTaskDiff {
  const fromNet = configFromNet(task, net);
  if (fromNet === null) return { kind: 'changed-problem' };
  const diffs: string[] = [];
  for (const st of task.stations) {
    if (st.servers !== undefined && fromNet.servers[st.id] !== undefined) {
      const sent = config.servers[st.id] ?? st.servers.min;
      if (fromNet.servers[st.id] !== sent) diffs.push(`приборы ${st.id}: на схеме ${fromNet.servers[st.id]}, сдаётся ${sent}`);
    }
    if (st.buffer !== undefined) {
      const sent = config.buffer[st.id] ?? st.buffer.min;
      const onCanvas = net.stations.find((x) => x.id === st.id);
      if (onCanvas !== undefined && onCanvas.inputCap === undefined) {
          // the buffer is erased on the diagram: the queue there is unbounded, but a finite one will be submitted
        diffs.push(`буфер ${st.id}: на схеме без ограничения, сдаётся ${sent}`);
      } else if (fromNet.buffer[st.id] !== undefined && fromNet.buffer[st.id] !== sent) {
        diffs.push(`буфер ${st.id}: на схеме ${fromNet.buffer[st.id]}, сдаётся ${sent}`);
      }
    }
  }
  return diffs.length === 0 ? { kind: 'same' } : { kind: 'differs', diffs };
}
