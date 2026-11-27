/**
 * Ф49 — задача внутри Конструктора. Вкладка «Тренажёр» упраздняется.
 *
 * Решение владельца: «Вкладка тренажёра вообще не нужна и сводится к
 * опциональной и небольшой функции конструктора», а в самом Конструкторе нужна
 * генерация задач ИИ с АВТОМАТИЧЕСКОЙ расстановкой нод под задачу.
 *
 * Что здесь принципиально ново по сравнению с прежним мостом «🛠 В конструктор».
 * Раньше выбор задачи менял её в главном сторе, а сеть Конструктора оставалась
 * своей: два состояния жили рядом и расходились молча, а перенос требовал
 * отдельного действия. Теперь выбор задачи и генерация ИИ САМИ выставляют ноды
 * (`taskToSandboxNet` + `loadFromTask`), поэтому «открыть задачу» и «увидеть её
 * сеть» — одно событие, а не два.
 *
 * Учебный контур не выброшен, а сжат: условие, справка по темам этой задачи,
 * прогон на видимых сидах, СТОП-фаза диагноза до правки и скрытая сдача на профиле HIDDEN с
 * джиттером λ. Диагноз остаётся обязательным именно потому, что Конструктор
 * позволяет править сеть свободно: без него провал лечился бы наугад, а смысл
 * фазы — назвать причину прежде, чем крутить ручки.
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
 * СТРОКА ВЕРДИКТА: p95 с доверительным интервалом.
 *
 * Аудит 15.09: главное число продукта показывалось голым средним. Замер на
 * тридцати репликациях (ρ=0.85, cv=1.5): среднее 34.92 при min 30.53 и max 47.20 —
 * разброс почти в полтора раза. Игрок видел точку и решал «уложились в SLO»,
 * не зная, что она лежит внутри собственного шума.
 *
 * 🔴 Независимое ревью 15.09 нашло тут три вещи, и все три чинятся ЗДЕСЬ.
 *
 * 1. Числа репликаций и уровня «95 %» на экране НЕ БЫЛО: они жили в атрибуте
 *    `title`, то есть только под мышью. Правило проекта прямое: подсказка при
 *    наведении — не текст на экране (её не видно ни с клавиатуры, ни на
 *    телефоне). Теперь и уровень, и число репликаций напечатаны.
 * 2. Ярлык «95 %» относится к разбросу МЕЖДУ репликациями и НЕ лечит смещение
 *    короткого прогона: замер покрытия по истине на тяжёлом хвосте (cv=4, ρ=0.8)
 *    давало 60 % на прежнем коротком окне, а не 95 %. Окно вердикта с тех пор
 *    исправлено (см. profiles.ts), но отладочный прогон игрока остался коротким,
 *    поэтому оговорка рядом с интервалом нужна по-прежнему — словами, а не
 *    спрятано в комментарии (подробности и числа — `p95-interval.ts`).
 * 3. Оговорка «разница не доказана» была ОДНОСТОРОННЕЙ — доставалась только
 *    прошедшим. Теперь она про то, что SLO лежит ВНУТРИ интервала, с любой
 *    стороны (`undecidedAgainstSlo`).
 *
 * Здесь НЕТ ни одного элемента со `hidden`/`display:none`: текст, который нельзя
 * прочитать, в этой строке не считается напечатанным (замок — `visibleText`).
 */
/**
 * 🔴 Проверка 17.09: ПОТЕРЬ НА ЭКРАНЕ ЗАДАЧИ НЕ БЫЛО. `summary.loss` считался, но
 * не печатался нигде, и ученик видел зелёный p95 выживших при 40 % потерянного
 * спроса. Теперь доля потерь стоит в строке вердикта рядом с лимитом задачи.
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
 * 🔴 Проверка 17.09: сдаётся решение задачи, а не схема — и об этом теперь сказано
 * ПРЯМО У КНОПКИ СДАЧИ (см. `canvasTaskDiff`). Презентационный: состояние
 * приходит пропсами, поэтому текст запирается рендером без сторов.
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
        {/* Орган — СВОЕЙ строкой: внутри абзаца он разрывал текст (замер 390px). */}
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
      {/* ревью 17.09: без этой строки после переноса с урезанием предупреждение оставалось без объяснения */}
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
 * ШАПКА ЗАДАЧИ: цель и шаг, на котором человек стоит.
 *
 * Панель начиналась со списка задач и сразу проваливалась в текст условия: где
 * я в решении и что от меня требуется числом — нигде. Владелец (ADHD) читает
 * экран сверху: первым должен стоять ответ «что сейчас делать», а не элемент
 * управления. Шаг выводится из состояния стора, а не из памяти игрока.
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

/** Цель задачи числами: порог, бюджет, лимит потерь. Это условие, не подсказка. */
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
 * РЕЗУЛЬТАТ ЗАДАЧИ — В КОЛОНКЕ ПОКАЗАТЕЛЕЙ, А НЕ В ПАНЕЛИ ЗАДАЧИ.
 *
 * Замер CDP 18.09: панель задачи занимала 889px из 1649px левой колонки, и
 * бо́льшая часть — это вердикт, таблица вклада и диагноз, то есть «что
 * получилось». Ревью 17.09 отдельно отметило обратную сторону: колонка
 * показателей после «▶ Прогон задачи» оставалась пустой, потому что показывает
 * прогон СХЕМЫ. Теперь слева — что делаю (условие, шаги, органы), справа — что
 * получилось, включая вердикт задачи.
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
                🔴 Верификатор: таблица станций осталась в неренедренном
                RightPanel, и в СТОП-фазе игрок обязан был назвать причину
                провала, НЕ ВИДЯ, где рождался затор. Диагноз вслепую — это
                угадывание, а не разбор, поэтому вклад в задержку возвращён
                сюда и стоит ДО кнопок диагноза.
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
              {/* Не `hint`: это оговорка к ЧИСЛУ в таблице выше — по нему игрок
                  называет причину затора. Погасив её, он читает систематически
                  заниженный вклад как полный (ревью 17.09). */}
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
  // схема сверяется, только если она загружена из ЭТОЙ задачи
  const canvasDiff: CanvasTaskDiff | null = task === null
    ? null
    : origin !== null && origin.taskId === task.id
      ? canvasTaskDiff(task, sandboxNet, config)
      : { kind: 'not-loaded' };

  /**
   * Открыть задачу И сразу выставить её ноды.
   *
   * Читаем задачу из состояния ПОСЛЕ `selectTask`, а не из списка `tasks`:
   * стор восстанавливает сохранённое решение (`config`) из Dexie, и сеть надо
   * строить по нему. Иначе ноды показывали бы дефолтное решение, а панель
   * бюджета — сохранённое, и числа на экране противоречили бы друг другу.
   */
  const openTask = async (id: string): Promise<void> => {
    /*
     * Верификатор (LOW): смена задачи заменяла правленую сеть МОЛЧА. Откат через
     * undo существует, но человек о потере не узнавал — а в Конструкторе сеть
     * может быть результатом получаса работы. Спрашиваем ровно тогда, когда
     * терять есть что: сеть загружена из задачи и с тех пор правилась.
     */
    // В3 (ревью): спрашиваем ДО смены задачи и при ЛЮБОМ реальном открытии (в т.ч. той же задачи — сеть
    // заменится её схемой). Грузим только если открылась ИМЕННО эта задача; работа сменилась за время
    // чтения — гард спросит снова (guardedReplaceAfter)
    if (id === '') { await selectTask(id); return; }
    await guardedReplaceAfter(
      `сеть задачи «${useStore.getState().tasks.find((t) => t.id === id)?.title ?? id}»`, REPLACE_SCOPES.task,
      async () => { await selectTask(id); const st = useStore.getState(); return st.task !== null && st.task.id === id ? st : null; },
      (st, ok) => loadFromTask(st.task!, st.config, ok),
    );
  };

  const generateAndOpen = async (): Promise<void> => {
    // В3 (ревью): «✨ Новая» заменяет сеть — спрашиваем ДО генерации. Генерация не удалась (задача прежняя) —
    // ничего не грузим; работа сменилась за время генерации — гард спросит снова
    // ревью-3 (С1): id задаёт генератор и может совпасть — сравниваем сам объект задачи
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
        {/* Заголовок панели снят: ниже стоит заголовок САМОЙ задачи, и два
            заголовка подряд в колонке 300px — шум, а не иерархия. */}
        <span className="sec-title" style={{ margin: 0 }}>🎓 Задача</span>
        <button
          aria-expanded={open}
          title={open ? 'свернуть учебный блок' : 'развернуть учебный блок'}
          onClick={() => setOpen(!open)}
        >{open ? '▾' : '▸'}</button>
      </div>

      {/* Выбор и генерация — одной строкой: в колонке 300px они занимали две. */}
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
              🔴 Верификатор: здесь стояла отсылка «решается на своей вкладке» —
              а вкладки этой НЕТ. Единственным местом рендера PredictPanel и
              EstimatePanel был RightPanel, который вместе с вкладкой «Тренажёр»
              перестал рендериться; задачи 🔮 при этом остались НЕ заблокированы.
              То есть режимы стали недостижимы, а интерфейс отправлял в никуда —
              ровно та болезнь «код есть, входа нет», которую эта фаза лечила.
              Панели теперь живут здесь же: worksheet вместо правки сети.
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
                    // схема не из этой задачи — не «перенести с холста», а ОТКРЫТЬ задачу на холсте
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
                Ревью собственной работы: вместе с удалённой вкладкой стал
                НЕДОСТИЖИМ practice-режим — стор его поддерживает и тесты есть, а
                включить было нечем. Ровно та болезнь, которую эта фаза и лечила:
                код есть, входа нет.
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
 * Прогресс: замок T2, M-лестница, профиль по принципам и последние записи
 * журнала. Всё это жило в правой панели удалённой вкладки и исчезло бы вместе с
 * ней — а это единственное место, где человек видит, что он уже сдал.
 *
 * Свёрнут по умолчанию: при СДВГ раскрытая простыня статистики перетягивает
 * внимание с задачи, из-за которой человек сюда пришёл.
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
