/**
 * The "task ↔ sandbox" strip: the only place that shows whether what was built
 * is still a solution of THIS task.
 *
 * The merge is full: the topology can be edited inside a task too. Earlier a
 * single "(CHANGED — the SLO comparison is approximate)" phrase reported this,
 * without telling apart two very different situations: the solution went over
 * budget (same task, expensive solution) and the statement was replaced (a
 * station added, τ or λ changed — another task). The first is comparable with
 * other solutions and the frontier, the second is not.
 *
 * The second hole was one-sidedness. There was a way in (the "to sandbox" button
 * in LeftPanel) but no way out: a built solution returned to the task only by
 * hand, anew. So the sandbox read as a place for sketches ("the journal is not
 * written"), not as a working tool for solving the task.
 *
 * The reverse transfer is honestly partial. Submission goes through
 * `runner.run({task, config})`: the runner builds the network itself, so the
 * journal physically cannot accept an added station. Servers and the buffer are
 * transferred — what the task can grade; everything else is rejected with an
 * explanation, not silently lost. And if the task's guards clamped a value into
 * the allowed range, the strip says what exactly was cut: a transfer that
 * silently halved the solution would be a worse version of the same lie.
 */
import { useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { useStore } from '../store.js';
import { checkTaskBounds, taskSpend, breachSeverity, configFromNet } from '../logic/task-bounds.js';
import type { SandboxNet } from '../logic/sandbox.js';
import type { Config, Task } from '@ops/tasks';

/**
 * Transfer of servers and the buffer from the diagram into the task solution.
 * Returns what the task guards cut (a check of the FACT, not the intent), or null
 * if the statement was changed and there is nothing to transfer. Shared by the
 * strip above the diagram and the warning at the submit button — so that the two buttons behave alike.
 */
export function applyNetToTask(task: Task, net: SandboxNet): string[] | null {
  const cfg = configFromNet(task, net);
  if (cfg === null) return null;
  const { setServers, setBuffer } = useStore.getState();
  for (const [id, n] of Object.entries(cfg.servers)) setServers(id, n);
  for (const [id, n] of Object.entries(cfg.buffer)) setBuffer(id, n);
  const after = useStore.getState().config;
  const cut: string[] = [];
  for (const [id, n] of Object.entries(cfg.servers)) {
    if (after.servers[id] !== n) cut.push(`приборы ${id}: ${n} → ${after.servers[id]}`);
  }
  for (const [id, n] of Object.entries(cfg.buffer)) {
    if (after.buffer[id] !== n) cut.push(`буфер ${id}: ${n} → ${after.buffer[id]}`);
  }
  return cut;
}

export function TaskBoundsBar(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const origin = useSandboxStore((s) => s.origin);
  const task = useStore((s) => s.task);
  const config = useStore((s) => s.config);
  const phase = useStore((s) => s.phase);
  const [applied, setApplied] = useState<{ text: string; net: SandboxNet; cfg: Config } | null>(null);

  if (origin === null) return null;

  // the task may have been changed in the trainer after loading: then there is nothing to compute the bounds from
  const sameTask = task !== null && task.id === origin.taskId;
  const report = sameTask ? checkTaskBounds(task, net, config) : null;
  const severity = report === null ? null : breachSeverity(report.breaches);
  const spent = sameTask ? taskSpend(task, net) : null;

  const apply = (): void => {
    if (task === null) return;
    const cut = applyNetToTask(task, net);
    if (cut === null) return;
    const after = useStore.getState().config;
    /*
     * The report is remembered TOGETHER with the network and the solution it refers
     * to: the line "cut: servers BAR 16 → 4" kept hanging after the servers became
     * 2 and read as a description of the current state.
     */
    setApplied({
      text: cut.length === 0
        ? 'Решение перенесено в задачу целиком. Прогон задачи сброшен — «Сдать» требует свежего.'
        : `Перенесено с урезанием до разрешённых диапазонов: ${cut.join('; ')}.`,
      net,
      cfg: after,
    });
  };

  const canApply = sameTask && severity !== 'changed-problem' && phase === 'build';

  return (
    <div
      /*
        Two things were wrong here. First: the tokens have NO `callout--ok` class
        (there is `--good`), so the "green" block was simply colourless. The second
        is more serious — the `severity === null` branch (nothing to check against:
        the task has something else open) fell into the same case as `'none'`, and
        the panel wrote a green "within the task conditions" next to the warning
        that the bounds are unavailable.
      NOT CHECKED ≠ CHECKED AND GOOD.
       */
      className={`callout callout--${
        severity === 'changed-problem' ? 'crit'
          : severity === 'over-budget' ? 'warn'
            : severity === null ? 'warn'
              : 'good'
      } bounds-bar`}
    >
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <b>
          {severity === 'changed-problem' ? '⛔ Это уже другая задача'
            : severity === 'over-budget' ? '⚠ В условиях задачи, но за бюджетом'
              : severity === null ? '⚠ Сеть с задачей НЕ сверена'
                : '✓ В условиях задачи'}
        </b>
        <span className="note">
          «{origin.title}» · SLO p95 ≤ <b className="num">{origin.sloP95}</b> · бюджет{' '}
          <b className="num">{origin.budget}</b>
          {spent !== null && <> · потрачено <b className="num">{spent.toFixed(0)}</b></>}
        </span>
        <button
          className={canApply ? 'go' : ''}
          disabled={!canApply}
          title={
            !sameTask ? 'в панели задачи открыта другая задача'
              : severity === 'changed-problem' ? 'постановка изменена — переносить нечего'
                : phase !== 'build' ? 'задача уже сдана или считается'
                  : 'перенести приборы и буфер в решение задачи'
          }
          onClick={apply}
        >↩ применить к задаче</button>
      </div>

      {report !== null && !report.withinTask && (
        <div className="note" style={{ marginTop: 4 }}>{report.summary}</div>
      )}

      {severity === 'changed-problem' && (
        <div className="note" style={{ marginTop: 4 }}>
          Строить так можно и это полезно — но журнал такое решение не зачтёт: сдача считает
          сеть по условию задачи, а не по вашей. Чтобы сравнить две сети между собой,
          пользуйтесь панелью сравнения сценариев ниже.
        </div>
      )}

      {!sameTask && (
        <div className="note t-warn" style={{ marginTop: 4 }}>
          ⚠ Открыта другая задача — сверять эту сеть не с чем: границы и перенос недоступны.
        </div>
      )}

      {applied !== null && applied.net === net && applied.cfg === config && (
        <div className="note" style={{ marginTop: 4 }}>↩ {applied.text}</div>
      )}
    </div>
  );
}
