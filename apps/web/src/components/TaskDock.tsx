/**
 * A task inside the sandbox. The separate trainer tab is gone.
 *
 * The trainer is reduced to an optional, small function of the sandbox, and the
 * sandbox itself has AI task generation with AUTOMATIC node placement for the task.
 *
 * What is new compared with the earlier "to sandbox" bridge. Choosing a task used
 * to change it in the main store while the sandbox network stayed its own: two
 * states lived side by side and diverged silently, and a transfer took a separate
 * action. Now choosing a task and AI generation place the nodes THEMSELVES
 * (`taskToSandboxNet` + `loadFromTask`), so "open a task" and "see its network"
 * are one event, not two.
 *
 * The learning loop is not dropped but compressed: the statement, help on this
 * task's topics, a run on visible seeds, the STOP phase of a diagnosis before an
 * edit and a hidden submission on the HIDDEN profile with a λ jitter. The
 * diagnosis stays mandatory precisely because the sandbox lets the network be
 * edited freely: without it a failure would be treated at random, while the
 * point of the phase is to name the cause before turning knobs.
 */
import { useState } from 'react';
import { useStore } from '../store.js';
import { useSandboxStore, guardedReplaceAfter, REPLACE_SCOPES } from '../sandbox-store.js';
import { HintBox } from './HintBox.js';
import { PredictPanel } from './PredictPanel.js';
import { EstimatePanel } from './EstimatePanel.js';
import { CAUSES, diagnosisTruth } from '../logic/diagnosis.js';
import { canvasTaskDiff, type CanvasTaskDiff } from '../logic/task-bounds.js';
import { applyNetToTask } from './TaskBoundsBar.js';
import type { RunSummary } from '../logic/summary.js';
import { P95_CI_LEVEL, undecidedAgainstSlo } from '../logic/p95-interval.js';
import { rhoColor } from './StationNode.js';
import { masteryGate } from '../logic/mastery.js';
import { principleProfile } from '../logic/profile.js';
import { mLevelProfile, highestMLevelReached } from '../logic/m-ladder.js';
import { PRINCIPLE_SOURCES, type Task } from '@ops/tasks';
import { HIDDEN } from '../logic/profiles.js';

/**
 * VERDICT LINE: p95 with a confidence interval.
 *
 * The main number of the product used to be shown as a bare mean. Measured on
 * thirty replications (ρ=0.85, cv=1.5): mean 34.92 with min 30.53 and max 47.20 —
 * a spread of almost one and a half times. The player saw a point and decided
 * "within the SLO" without knowing that it lies inside its own noise.
 *
 * Three things are fixed HERE.
 *
 * 1. The number of replications and the "95 %" level were NOT on screen: they
 *    lived in the `title` attribute, i.e. only under the mouse. The project rule
 *    is direct: a hover hint is not on-screen text (it is seen neither from a
 *    keyboard nor on a phone). Now both the level and the count are printed.
 * 2. The "95 %" label refers to the spread BETWEEN replications and does NOT cure
 *    the bias of a short run: measured coverage of the truth on a heavy tail
 *    (cv=4, ρ=0.8) was 60 % on the earlier short window, not 95 %. The verdict
 *    window has since been fixed (see profiles.ts), but the player's debug run
 *    stayed short, so the caveat next to the interval is still needed — in
 *    words, not hidden in a comment (details and numbers — `p95-interval.ts`).
 * 3. The "difference not proven" caveat was ONE-SIDED — shown only to those who
 *    passed. Now it is about the SLO lying INSIDE the interval, from either
 *    side (`undecidedAgainstSlo`).
 *
 * There is NOT a single element with the hidden attribute or a display-none
 * style here: text that cannot be read does not count as printed in this line
 * (lock — `visibleText`).
 */
/**
 * LOSSES WERE NOT ON THE TASK SCREEN. `summary.loss` was computed but printed
 * nowhere, and a learner saw a green p95 of the survivors with 40 % of demand
 * lost. Now the loss share stands in the verdict line next to the task limit.
 */
export function LossNote({ loss }: { loss: NonNullable<RunSummary['loss']> }): JSX.Element {
  const over = loss.share > loss.maxAllowed + 1e-9;
  return (
    <b className={over ? 't-crit' : 'muted'}>
      {' '}· потеряно <span className="num">{(loss.share * 100).toFixed(1)}%</span> спроса
      {' '}(лимит {(loss.maxAllowed * 100).toFixed(1)}%){over && ' — реплики с потерями выше лимита не засчитаны'}
    </b>
  );
}

/**
 * The task solution is submitted, not the diagram — and this is now said RIGHT AT
 * THE SUBMIT BUTTON (see `canvasTaskDiff`). Presentational: the state comes as
 * props, so the text is locked by a render without stores.
 */
export function CanvasDiffNote(
  { diff, canApply, onApply, applyNote }: { diff: CanvasTaskDiff; canApply: boolean; onApply: () => void; applyNote?: string | null },
): JSX.Element | null {
  if (diff.kind === 'same') return null;
  if (diff.kind === 'not-loaded') {
    return (
      <div className="callout callout--warn note" style={{ marginTop: 6 }}>
        <b>⚠ На схеме не сеть этой задачи.</b> «🏁 Сдать» и «▶ Прогон задачи» считают сеть
        по условию задачи, а не то, что на холсте: правки холста на вердикт не влияют.
        {/* The control is on its OWN line: inside a paragraph it broke the text (measured at 390px). */}
        <div style={{ marginTop: 6 }}>
          <button className="go" disabled={!canApply} onClick={onApply}>🛠 Открыть схему задачи</button>
        </div>
      </div>
    );
  }
  if (diff.kind === 'changed-problem') {
    return (
      <div className="callout callout--warn note" style={{ marginTop: 6 }}>
        ⚠ Схема в конструкторе — уже другая задача. «🏁 Сдать» сдаёт решение по условию задачи, а не эту схему.
      </div>
    );
  }
  return (
    <div className="callout callout--warn note" style={{ marginTop: 6 }}>
      <b>⚠ Схема не совпадает с тем, что уйдёт в сдачу.</b> {diff.diffs.join('; ')}.
      <div style={{ marginTop: 6 }}>
        <button className="go" disabled={!canApply} onClick={onApply}>↩ перенести схему в задачу</button>
      </div>
      {/* without this line the warning stayed unexplained after a transfer with clamping */}
      {applyNote != null && <div style={{ marginTop: 4 }}>↩ {applyNote}</div>}
    </div>
  );
}

export function P95Line({ s }: { s: RunSummary }): JSX.Element {
  const level = s.p95CiLevel ?? P95_CI_LEVEL;
  const hasCi = Number.isFinite(s.p95Ci.lo) && Number.isFinite(s.p95Ci.hi);
  const undecided = undecidedAgainstSlo(s.p95Ci, s.slo);
  const weak = s.p95Weak;
  return (
    <span className="note">
      p95 <b className="num">{Number.isFinite(s.p95) ? s.p95.toFixed(1) : '—'}</b>{' '}
      {hasCi
        ? (
          <span className="num">
            [{s.p95Ci.lo.toFixed(1)}; {s.p95Ci.hi.toFixed(1)}]
          </span>
        )
        : <b className="t-warn">интервала нет</b>}
      {' '}· номинальные {(level * 100).toFixed(0)} % по {s.replications} репликациям
      {' '}/ {s.slo}
      {undecided && <b className="t-warn"> · SLO внутри интервала — разница не доказана</b>}
      {' '}· доля реплик <b className="num">{(s.passRate * 100).toFixed(0)}%</b>
      {s.loss !== undefined && <LossNote loss={s.loss} />}
      {s.bottleneck !== undefined && s.bottleneck !== null && <> · узкое место <b>{s.bottleneck}</b></>}
      {weak !== undefined && (
        <b className="t-warn">
          {' '}· мало данных: годных репликаций {weak.usable} из {s.replications}
          {weak.clampedAtZero && ', нижняя граница упёрлась в ноль'}
        </b>
      )}
      {' '}<span className="muted">интервал — разброс между репликациями; смещение короткого прогона он не лечит</span>
    </span>
  );
}

/**
 * TASK HEADER: the goal and the step the person is at.
 *
 * The panel used to start with the task list and drop straight into the statement
 * text: where I am in the solution and what is required of me as a number — nowhere.
 * The screen is read from the top: the answer to "what to do now" must come
 * first, not a control. The step is derived from the store state, not from the player's memory.
 */
export function TaskSteps({ phase, hasRun, runPassed, submitted }: {
  phase: string; hasRun: boolean; runPassed: boolean; submitted: 'pass' | 'fail' | null;
}): JSX.Element {
  const step = submitted !== null ? 4
    : phase === 'diagnosing' ? 2
      : runPassed ? 4
        : hasRun ? 3
          : 1;
  const labels = ['Прогон', 'Диагноз', 'Правка', 'Сдача'];
  const hint = submitted === 'pass' ? 'Задача сдана — можно взять следующую'
    : submitted === 'fail' ? 'Сдача не прошла: правь решение и прогоняй снова'
      : phase === 'diagnosing' ? 'Назови узел и причину — до этого правка сети закрыта'
        : runPassed ? 'Прогон прошёл — можно сдавать на скрытых сидах'
          : hasRun ? 'Прогон не прошёл: меняй решение и прогоняй снова'
            : 'Запусти прогон — он покажет, где затор';
  return (
    <div className="steps" aria-label="Шаг решения">
      <ol className="steps__list">
        {labels.map((l, i) => (
          <li key={l} className={`steps__item${i + 1 === step ? ' steps__item--on' : ''}${i + 1 < step ? ' steps__item--done' : ''}`}>
            <span className="steps__num">{i + 1}</span>{l}
          </li>
        ))}
      </ol>
      <div className="steps__hint">{hint}</div>
    </div>
  );
}

/** The task goal in numbers: threshold, budget, loss limit. This is the statement, not a hint. */
export function TaskGoal({ task }: { task: Task }): JSX.Element {
  return (
    <div className="goal">
      <span className="goal__item">p95 ≤ <b className="num">{task.slo.p95LeadTime}</b></span>
      <span className="goal__item">бюджет <b className="num">{task.budget}</b></span>
      <span className="goal__item">реплик ≥ <b className="num">{(task.slo.passRate * 100).toFixed(0)}%</b></span>
      {task.slo.maxLossRate > 0 && (
        <span className="goal__item">потери ≤ <b className="num">{(task.slo.maxLossRate * 100).toFixed(1)}%</b></span>
      )}
    </div>
  );
}

/**
 * THE TASK RESULT IS IN THE INDICATORS COLUMN, NOT IN THE TASK PANEL.
 *
 * Measured: the task panel took 889px of the 1649px left column, and most of it
 * was the verdict, the contribution table and the diagnosis, i.e. "what came
 * out". The reverse side: the indicators column stayed empty after a task run,
 * because it shows the run of the DIAGRAM. Now the left side is what I do
 * (statement, steps, controls), the right side is what came out, including the
 * task verdict.
 */
export function TaskVerdictPanel(): JSX.Element | null {
  const task = useStore((s) => s.task);
  const visible = useStore((s) => s.visible);
  const hidden = useStore((s) => s.hidden);
  const phase = useStore((s) => s.phase);
  const selectedNode = useStore((s) => s.selectedNode);
  const submitDiagnosis = useStore((s) => s.submitDiagnosis);
  const lastDiagnosis = useStore((s) => s.lastDiagnosis);
  const review = useStore((s) => s.review);
  const reviewLoading = useStore((s) => s.reviewLoading);
  const selectedId = useSandboxStore((s) => s.selectedId);
  if (task === null || (visible === null && hidden === null)) return null;
  return (
    <div className="panel task-verdict">
      <h3>Результат задачи</h3>
          {visible !== null && (
            <>
              <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                <b className={visible.pass ? 't-good' : 't-crit'}>{visible.pass ? 'PASS' : 'FAIL'}</b>
                <span className="note">
                  <P95Line s={visible} />
                </span>
              </div>

              {/*
                The station table had stayed in the unrendered RightPanel, and in
                the STOP phase the player had to name the cause of the failure
                WITHOUT SEEING where the congestion arose. A blind diagnosis is
                guessing, not analysis, so the delay contribution is back here
                and stands BEFORE the diagnosis buttons.
              */}
              <table className="data" style={{ marginTop: 6 }}>
                <thead>
                  <tr>
                    <th>узел</th><th className="n">ρ</th><th className="n">Lq</th>
                    <th className="n">p95 ожид.</th><th className="n">вклад</th>
                  </tr>
                </thead>
                <tbody>
                  {[...visible.stations]
                    .sort((a, b) => b.delayContribution - a.delayContribution)
                    .map((st) => (
                      <tr key={st.id}>
                        <td>{st.id === visible.bottleneck ? '🔴 ' : ''}{st.id}</td>
                        <td className="n num" style={{ color: rhoColor(st.rho) }}>{st.rho.toFixed(2)}</td>
                        <td className="n num">{st.Lq.toFixed(1)}</td>
                        <td className="n num">{st.WqP95.toFixed(1)}</td>
                        <td className="n num">{st.delayContribution.toFixed(0)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {/* Not `hint`: this is a caveat to the NUMBER in the table above — the player
                  names the cause of congestion by it. With it turned off, they read a
                  systematically understated contribution as the full one. */}
              <div className="note muted" style={{ marginTop: 2 }}>
                вклад в задержку считается при СТАРТЕ обслуживания: застрявшие в очереди на
                горизонте в него не попадают — сверяйтесь с записью прогона.
              </div>
            </>
          )}

          {phase === 'diagnosing' && visible !== null && (
            <div className="callout callout--warn" style={{ marginTop: 8 }}>
              <b className="t-warn">⛔ Сначала диагноз — правка сети заблокирована</b>
              <div className="note" style={{ marginTop: 4 }}>
                Выбран узел: <b>{selectedId ?? '— кликни узел на графе'}</b>. Назови причину:
              </div>
              <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                {CAUSES.map((c) => (
                  <button
                    key={c.id}
                    disabled={selectedNode === null && selectedId === null}
                    style={{ textAlign: 'left' }}
                    onClick={() => submitDiagnosis(c.id)}
                  >{c.label}</button>
                ))}
              </div>
            </div>
          )}

          {lastDiagnosis !== null && phase !== 'diagnosing' && (
            <div className="note" style={{ marginTop: 6 }}>
              {lastDiagnosis.correct
                ? <span className="t-good">🎯 Диагноз был верен</span>
                : <span className="t-crit">
                    Диагноз неверен → истина: {diagnosisTruth(lastDiagnosis)}
                  </span>}
            </div>
          )}

          {hidden !== null && (
            <div className={`callout callout--${hidden.pass ? 'good' : 'crit'}`} style={{ marginTop: 8 }}>
              <b className={hidden.pass ? 't-good' : 't-crit'}>{hidden.pass ? '🏁 СДАНО' : 'НЕ СДАНО'}</b>
              <div className="note" style={{ marginTop: 4 }}>
                скрытые сиды: доля реплик <b className="num">{(hidden.passRate * 100).toFixed(0)}%</b>{' '}
                (R={HIDDEN.R}, джиттер λ) · стоимость <b className="num">{hidden.cost}</b> из {task.budget}
                {hidden.loss !== undefined && <LossNote loss={hidden.loss} />}
              </div>
            </div>
          )}

          {(reviewLoading || review !== '') && (
            <div style={{ marginTop: 8, borderTop: '1px solid var(--line)', paddingTop: 6 }}>
              <div className="note muted">разбор — интерпретация; числа-истина в метриках прогона</div>
              {reviewLoading
                ? <div className="note muted" style={{ marginTop: 4 }}>Разбор готовится…</div>
                : <div className="note" style={{ whiteSpace: 'pre-line', marginTop: 4 }}>{review}</div>}
            </div>
          )}
    </div>
  );
}

export function TaskDock(): JSX.Element {
  const tasks = useStore((s) => s.tasks);
  const task = useStore((s) => s.task);
  const running = useStore((s) => s.running);
  const generating = useStore((s) => s.generating);
  const selectTask = useStore((s) => s.selectTask);
  const generateTask = useStore((s) => s.generateTask);
  const runVisible = useStore((s) => s.runVisible);
  const submitHidden = useStore((s) => s.submitHidden);
  const canSubmit = useStore((s) => s.canSubmit());
  const sandboxNet = useSandboxStore((s) => s.net);
  const config = useStore((s) => s.config);
  const phase = useStore((s) => s.phase);
  const visible = useStore((s) => s.visible);
  const hidden = useStore((s) => s.hidden);
  const journal = useStore((s) => s.journalEntries);
  const isPredict = useStore((s) => s.isPredict());
  const isEstimate = useStore((s) => s.isEstimate());
  const practiceOnly = useStore((s) => s.practiceOnly);
  const togglePractice = useStore((s) => s.togglePractice);
  const runPractice = useStore((s) => s.runPractice);

  const loadFromTask = useSandboxStore((s) => s.loadFromTask);
  const origin = useSandboxStore((s) => s.origin);
  const [open, setOpen] = useState(true);
  const [applyNote, setApplyNote] = useState<string | null>(null);

  const mastery = masteryGate(journal);
  // the diagram is checked only if it was loaded from THIS task
  const canvasDiff: CanvasTaskDiff | null = task === null
    ? null
    : origin !== null && origin.taskId === task.id
      ? canvasTaskDiff(task, sandboxNet, config)
      : { kind: 'not-loaded' };

  /**
   * Open a task AND place its nodes at once.
   *
   * The task is read from the state AFTER `selectTask`, not from the `tasks` list:
   * the store restores the saved solution (`config`) from Dexie, and the network
   * must be built from it. Otherwise the nodes would show the default solution and
   * the budget panel the saved one, and the numbers on screen would contradict each other.
   */
  const openTask = async (id: string): Promise<void> => {
    /*
     * A task change used to replace an edited network SILENTLY. Undo exists, but the
     * person did not learn about the loss — and in the sandbox a network may be the
     * result of half an hour of work. We ask exactly when there is something to
     * lose: the network was loaded from a task and has been edited since.
     */
    // we ask BEFORE the task change and on ANY real opening (including the same task — the network will be
    // replaced by its diagram). We load only if EXACTLY this task opened; if the work changed while
    // reading — the guard asks again (guardedReplaceAfter)
    if (id === '') { await selectTask(id); return; }
    await guardedReplaceAfter(
      `сеть задачи «${useStore.getState().tasks.find((t) => t.id === id)?.title ?? id}»`, REPLACE_SCOPES.task,
      async () => { await selectTask(id); const st = useStore.getState(); return st.task !== null && st.task.id === id ? st : null; },
      (st, ok) => loadFromTask(st.task!, st.config, ok),
    );
  };

  const generateAndOpen = async (): Promise<void> => {
    // the "new task" button replaces the network — we ask BEFORE generation. Generation failed (the task is the
    // previous one) — nothing is loaded; the work changed during generation — the guard asks again.
    // The id is set by the generator and may coincide — we compare the task object itself
    const prev = useStore.getState().task;
    await guardedReplaceAfter(
      'сеть новой задачи', REPLACE_SCOPES.task,
      async () => { await generateTask(); const st = useStore.getState(); return st.task !== null && st.task !== prev ? st : null; },
      (st, ok) => loadFromTask(st.task!, st.config, ok),
    );
  };

  const special = isPredict || isEstimate;

  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        {/* The panel heading is removed: the heading of the TASK itself is below, and two
            headings in a row in a 300px column are noise, not hierarchy. */}
        <span className="sec-title" style={{ margin: 0 }}>🎓 Задача</span>
        <button
          aria-expanded={open}
          title={open ? 'свернуть учебный блок' : 'развернуть учебный блок'}
          onClick={() => setOpen(!open)}
        >{open ? '▾' : '▸'}</button>
      </div>

      {/* Selection and generation are on one line: in a 300px column they took two. */}
      <div className="task-pick">
        <select
          value={task?.id ?? ''}
          onChange={(e) => void openTask(e.target.value)}
          disabled={running || phase === 'diagnosing'}
        >
          <option value="">— выбери задачу —</option>
          {tasks.map((t) => {
            const estLocked = t.mode === 'estimate' && !mastery.gateBlocks.has('statistics');
            const locked = (t.tier === 2 && !mastery.t2Unlocked) || estLocked;
            const badge = t.mode === 'predict' ? '🔮 ' : t.mode === 'estimate' ? '📊 ' : `T${t.tier} · `;
            return (
              <option key={t.id} value={t.id} disabled={locked}>
                {locked ? '🔒 ' : ''}{badge}{t.title}
              </option>
            );
          })}
        </select>
        <button
          className="icon"
          disabled={generating || running || phase === 'diagnosing'}
          title="Сгенерировать задачу: ИИ придумает условие, движок посчитает эталон, узлы выставятся автоматически"
          onClick={() => void generateAndOpen()}
        >✨ Новая{generating ? '…' : ''}</button>
      </div>

      {task === null && (
        <div className="note muted" style={{ marginTop: 6 }}>
          Без задачи Конструктор — свободная песочница: строй что угодно, журнал не пишется.
        </div>
      )}

      {!mastery.t2Unlocked && (
        <div className="note muted" style={{ marginTop: 4 }}>🔒 T2 откроется: {mastery.missing.join(', ')}</div>
      )}

      {open && <ProgressBlock />}

      {task !== null && open && (
        <>
          <div className="task-head">
            <h2 className="task-head__title">{task.title}</h2>
            <TaskGoal task={task} />
          </div>
          {!special && (
            <TaskSteps
              phase={phase}
              hasRun={visible !== null}
              runPassed={visible?.pass === true}
              submitted={hidden === null ? null : hidden.pass ? 'pass' : 'fail'}
            />
          )}
          <div className="task-narrative" style={{ whiteSpace: 'pre-line' }}>{task.narrative}</div>
          <div style={{ marginTop: 6 }}>
            {task.principleTags.map((t) => (
              <span key={t} className="tag" title={PRINCIPLE_SOURCES[t]}>{t}</span>
            ))}
          </div>
          <HintBox principleTags={task.principleTags} compact />

          {special ? (
            /*
              A note "solved on its own tab" used to stand here — but that tab does NOT
              exist. The only render place of PredictPanel and EstimatePanel was
              RightPanel, which stopped rendering together with the trainer tab; the
              prediction tasks stayed NOT blocked. So the modes became unreachable
              while the UI pointed to nowhere — the "code exists, no entry" problem.
              The panels now live right here: a worksheet instead of a network edit.
              (They replace the network editing controls for such tasks.)
             */
            <div style={{ marginTop: 8 }}>
              {isPredict ? <PredictPanel /> : <EstimatePanel />}
            </div>
          ) : (
            <>
              <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                <button
                  className="primary"
                  disabled={running || phase === 'diagnosing'}
                  title="прогон на видимых сидах (R=20) — это ещё не сдача"
                  onClick={() => void runVisible()}
                >▶ Прогон задачи</button>
                <button
                  className="go"
                  disabled={!canSubmit}
                  title={canSubmit ? `скрытые сиды R=${HIDDEN.R} с джиттером λ` : 'сначала нужен успешный прогон на видимых сидах'}
                  onClick={() => void submitHidden()}
                >🏁 Сдать</button>
              </div>
              {canvasDiff !== null && (
                <CanvasDiffNote
                  diff={canvasDiff}
                  canApply={phase === 'build' && !running}
                  applyNote={applyNote}
                  onApply={() => {
                    if (task === null) return;
                    // the diagram is not from this task — not "transfer from the canvas" but OPEN the task on the canvas
                    if (canvasDiff?.kind === 'not-loaded') {
                      loadFromTask(task, config);
                      setApplyNote(null);
                      return;
                    }
                    const cut = applyNetToTask(task, sandboxNet);
                    setApplyNote(cut === null
                      ? 'перенос невозможен: на схеме изменено условие задачи'
                      : cut.length > 0
                        ? `перенесено с урезанием до границ задачи: ${cut.join('; ')}. Остальное правится на схеме.`
                        : null);
                  }}
                />
              )}

              {/*
                Together with the removed tab the practice mode became
                UNREACHABLE — the store supports it and tests exist, but there
                was nothing to turn it on with: the code exists, the entry does not.
              */}
              <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                <input
                  type="checkbox"
                  checked={practiceOnly}
                  disabled={running || phase === 'diagnosing'}
                  onChange={() => togglePractice()}
                />
                тренировка: прогон без оценки и записи в журнал
              </label>
              {practiceOnly && (
                <div className="row" style={{ marginTop: 4 }}>
                  <button disabled={running} onClick={() => void runPractice()}>👁 Практический прогон</button>
                </div>
              )}

            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Progress: the T2 lock, the M ladder, the profile by principles and the latest
 * journal entries. All of this lived in the right panel of the removed tab and
 * would have vanished with it — and it is the only place where a person sees what they have already passed.
 *
 * Collapsed by default: an expanded sheet of statistics pulls attention away
 * from the task the person came here for.
 */
function ProgressBlock(): JSX.Element {
  const journal = useStore((s) => s.journalEntries);
  const [open, setOpen] = useState(false);
  const mastery = masteryGate(journal);
  const profile = principleProfile(journal);
  const ladder = mLevelProfile(journal);
  const hi = highestMLevelReached(journal);

  return (
    <div style={{ marginTop: 8, borderTop: '1px solid var(--line)', paddingTop: 6 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="note muted">
          прогресс · {mastery.t2Unlocked ? 'T2 открыт ✅' : `T2 🔒 (сдано T1: ${mastery.passedT1}/3)`}
          {hi > 0 && ` · M${hi}`}
        </span>
        <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button>
      </div>

      {open && (
        <>
          {ladder.length > 0 && (
            <table className="data" style={{ marginTop: 6 }}>
              <thead><tr><th>уровень</th><th className="n">сдано</th></tr></thead>
              <tbody>
                {ladder.map((l) => (
                  <tr key={l.mLevel}><td>{l.label}</td><td className="n num">{l.passed}/{l.total}</td></tr>
                ))}
              </tbody>
            </table>
          )}

          {profile.length === 0
            ? <div className="note muted" style={{ marginTop: 6 }}>по принципам данных пока нет</div>
            : (
              <table className="data" style={{ marginTop: 6 }}>
                <thead><tr><th>принцип</th><th className="n">сдано / нет</th><th className="n">диагноз</th></tr></thead>
                <tbody>
                  {profile.map((pr) => (
                    <tr key={pr.tag}>
                      <td>{pr.tag}</td>
                      <td className="n num">{pr.passes} / {pr.fails}</td>
                      <td className="n num">{pr.diagnosisCorrect}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

          <div className="note muted" style={{ marginTop: 6 }}>последние записи журнала</div>
          {journal.length === 0
            ? <div className="note muted">пусто</div>
            : (
              <ul className="note" style={{ margin: '2px 0 0 16px' }}>
                {journal.slice(0, 8).map((e) => (
                  <li key={e.id}>
                    {e.journal} {e.taskId} · стоимость {e.cost} · доля реплик {(e.passRate * 100).toFixed(0)}%
                  </li>
                ))}
              </ul>
            )}
        </>
      )}
    </div>
  );
}
