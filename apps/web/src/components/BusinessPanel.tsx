/**
 * SCREEN FOR TASKS ON MEASURED BUSINESS MATERIAL.
 *
 * Before this screen `logic/business-tasks.ts` was complete, `BUSINESS_M3_TASKS`
 * reached the screen through `M3_TASKS`, but `BUSINESS_TASKS` themselves were
 * read by NOBODY except their own test (`business-tasks.test.ts`). Four tasks
 * existed and were unreachable: "the code exists" ≠ "it is visible".
 *
 * WHAT MUST BE VISIBLE HERE (and is locked by `business-panel.test.ts`):
 *  1. The task statement.
 *  2. EVERY number with its PROVENANCE — measured versus conditional — and the
 *     original source. This is not decoration: the package rule forbids mixing
 *     them silently, "an invented number presented as business data is worse
 *     than no task". A screen that prints them alike breaks the very invariant
 *     the package exists for.
 *  3. The case BOUNDS — what these numbers must not be used to compare.
 *  4. ALL inputs without which the answer cannot be computed (the LoadTask flow,
 *     the TransitTask scenes): a task that physically cannot be solved is not a
 *     task but a dead end.
 *  5. Answer fields and a verdict with the REFERENCE, the TOLERANCE and the tolerance rule.
 *
 * `computeTruth()` IS NOT CALLED DURING RENDER. The reference of transit tasks is
 * computed by the engine (`replicate`, R=8, horizon 2000) — seconds of work per
 * frame. A call from the component body would freeze the screen on each
 * keystroke. It is called exactly once — on the check button, inside `checkBusiness`.
 */
import { useState } from 'react';
import { useStore } from '../store.js';
import {
  BUSINESS_TASKS, checkBusiness, shiftCapacityHours,
  type BusinessTask, type BusinessVerdict, type BusinessFigure,
} from '../logic/business-tasks.js';
import { SANDBOX_SINK } from '../logic/sandbox.js';
import { Why } from './Why.js';

/** The number is printed AS IS: rounding here would misrepresent the original source. */
function raw(v: number): string {
  return String(v);
}

/* ── provenance of a number: measured versus conditional ───────────────────── */

/**
 * The icon is NOT the only carrier of meaning (WCAG 1.4.1 and the `styles.css` rule):
 * a WORD always stands next to the icon. Colour alone must not tell "measured" from
 * "conditional" either — with dyslexia and in print it is the first thing to vanish.
 */
function KindMark({ kind }: { kind: BusinessFigure['kind'] }): JSX.Element {
  return kind === 'замер'
    ? <b style={{ color: 'var(--good-text)' }}>📏 ЗАМЕР</b>
    : <b style={{ color: 'var(--caution-text)' }}>~ УСЛОВНОЕ</b>;
}

function FiguresTable({ figures }: { figures: BusinessFigure[] }): JSX.Element {
  const measured = figures.filter((f) => f.kind === 'замер').length;
  return (
    <div className="panel">
      <h3>Числа задачи: что замерено, а что условно</h3>
      {/* the DENOMINATOR is in view: "some numbers are conditional" without a count is an estimate, not a fact */}
      <div className="note" style={{ marginBottom: 4 }}>
        Замеренных <b>{measured}</b> из <b>{figures.length}</b>; остальные — условные, взяты как порядок
        величины. Вывод задачи держится на СТРУКТУРЕ, а не на условных числах.
      </div>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <thead>
          <tr className="muted"><td>величина</td><td>значение</td><td>ед.</td><td>происхождение</td><td>откуда</td></tr>
        </thead>
        <tbody>
          {figures.map((f) => (
            <tr key={f.label}>
              <td>{f.label}</td>
              <td className="num"><b>{raw(f.value)}</b></td>
              <td className="muted">{f.unit}</td>
              <td><KindMark kind={f.kind} /></td>
              <td className="muted">{f.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── inputs without which the task cannot be solved ────────────────────────── */

/**
 * The LoadTask flow is printed IN FULL. The legend does not name every branching
 * (the follow-up shares are not in it), and without them labour demand cannot be
 * computed: the task would be unsolvable, and "wrong answer" would mean missing data, not ignorance.
 */
function FlowTable({ task }: { task: Extract<BusinessTask, { kind: 'load' }> }): JSX.Element {
  return (
    <div className="panel">
      <h3>Поток работы (все ветвления)</h3>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <thead>
          <tr className="muted"><td>узел</td><td>что делает</td><td>τ, ч</td><td>кто делает</td><td>куда дальше</td></tr>
        </thead>
        <tbody>
          {task.flow.map((n) => (
            <tr key={n.id}>
              <td><b>{n.id}</b></td>
              <td>{n.label}</td>
              <td className="num">{raw(n.tauHours)}</td>
              {/* "people/robot" decides whether the node enters LABOUR demand — that is not a detail */}
              <td>{n.pool ? '👥 люди из пула' : '🤖 робот (людей не занимает)'}</td>
              <td className="muted">
                {n.out.map((e) => `${e.to === SANDBOX_SINK ? 'выход' : e.to}: ${(e.prob * 100).toFixed(4)}%`).join(' · ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 style={{ marginTop: 8 }}>Смены</h3>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <thead><tr className="muted"><td>человек</td><td>часов в день</td><td>дней в неделю</td><td>часов в неделю</td></tr></thead>
        <tbody>
          {task.shifts.map((s) => (
            <tr key={s.id}>
              <td>{s.label}</td>
              <td className="num">{raw(s.hoursPerDay)}</td>
              <td className="num">{raw(s.daysPerWeek)}</td>
              <td className="num">{raw(s.hoursPerDay * s.daysPerWeek)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {/* the sum is shown AT ONCE: it is an input, not an answer (it is also asked
          as a separate question — but hiding an input for the sake of a question
          would make the other three questions unsolvable) */}
      <div className="note" style={{ marginTop: 4 }}>
        Вход задачи: <b>{raw(task.arrivalsPerWeek)}</b> обращений в неделю ·
        {' '}мощность смен <b className="num">{shiftCapacityHours(task.shifts).toFixed(1)}</b> ч/нед ·
        {' '}целевая ρ <b className="num">{raw(task.targetRho)}</b>
      </div>
    </div>
  );
}

/** TransitTask scenes: the network the engine runs — in numbers, not words. */
function ScenesTable({ task }: { task: Extract<BusinessTask, { kind: 'transit' }> }): JSX.Element {
  const names = Object.keys(task.scenes);
  return (
    <div className="panel">
      <h3>Сцены прогона ({names.length})</h3>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <thead><tr className="muted"><td>сцена</td><td>источник</td><td>станции</td><td>дороги (узлы-задержки)</td></tr></thead>
        <tbody>
          {names.map((name) => {
            const net = task.scenes[name]!;
            return (
              <tr key={name}>
                <td><b>{name}</b></td>
                <td className="muted">λ={raw(net.source.lambda)}, cv={raw(net.source.cv)} → {net.source.route}</td>
                <td className="muted">
                  {net.stations.map((s) => (
                    `${s.id}: ср=${raw(s.serviceMean)}, cv=${raw(s.serviceCv)}, приборов=${raw(s.servers)}`
                    + (s.inputCap === undefined ? '' : `, мест на входе=${raw(s.inputCap)}`)
                  )).join(' · ')}
                </td>
                <td className="muted">
                  {(net.transits ?? []).length === 0
                    ? <i>дороги нет</i>
                    : (net.transits ?? []).map((t) => `${t.id}: ср=${raw(t.meanTime)}, cv=${raw(t.cv)}`).join(' · ')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="note muted" style={{ marginTop: 4 }}>
        Дорога — узел-ЗАДЕРЖКА: приборов бесконечно; без рейса и без вместимости места очереди нет. У неё нет ни ρ, ни Lq — этих величин
        не существует, а не «они равны нулю». С рейсом появляется ожидание отправления, с вместимостью — отказы и блокировка станции перед местом.
      </div>
    </div>
  );
}

/* ── verdict ───────────────────────────────────────────────────────────────── */

/** The tolerance rule is named BEFORE the answer: otherwise "wrong" reads as arbitrary. */
function ruleNote(task: BusinessTask): string {
  return task.kind === 'transit'
    ? 'Допуск: max(10 % эталона, 2·SD между репликациями) — эталон считает движок, у него есть разброс.'
    : 'Допуск: ±10 % эталона (величина считается уравнениями, разброса у неё нет).';
}

function VerdictList({ verdicts }: { verdicts: BusinessVerdict[] }): JSX.Element {
  const ok = verdicts.filter((v) => v.ok).length;
  return (
    <div className="panel" data-testid="business-verdicts">
      <h3>Вердикт</h3>
      <div style={{ marginBottom: 6 }}>
        <b>{ok === verdicts.length ? '✅' : '❌'} Сошлось {ok} из {verdicts.length}</b>
      </div>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <thead><tr className="muted"><td>вопрос</td><td>твой ответ</td><td>эталон</td><td>допуск ±</td><td>как считан допуск</td></tr></thead>
        <tbody>
          {verdicts.map((v) => (
            <tr key={v.question}>
              <td>{v.ok ? '✅' : '❌'} {v.prompt}</td>
              {/* a skipped answer gives NaN — print that as a word, not as a blank */}
              <td className="num">{Number.isFinite(v.actual) ? v.actual.toPrecision(4) : <i>не введён</i>} {v.unit}</td>
              <td className="num"><b>{v.expected.toPrecision(4)}</b></td>
              <td className="num">{v.band.toPrecision(3)}</td>
              <td className="muted">{v.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── pure task markup (this is what the render lock covers) ─────────────────── */

export function BusinessTaskView({ task, answers, verdicts, onAnswer, onCheck, onReset, busy = false }: {
  task: BusinessTask;
  /** raw input as a string: `0.` and `-` must not vanish while typing */
  answers: Record<string, string>;
  verdicts: BusinessVerdict[] | null;
  onAnswer: (id: string, v: string) => void;
  onCheck: () => void;
  onReset: () => void;
  busy?: boolean;
}): JSX.Element {
  return (
    <div>
      <div className="panel">
        <h3>{task.title}</h3>
        <div style={{ whiteSpace: 'pre-line' }}>{task.narrative}</div>
      </div>

      <FiguresTable figures={task.figures} />

      {/*
        BOUNDS ARE A WARNING, not prose: they must not be collapsed. An empty list
        is forbidden by the package itself (a task without named bounds provokes
        exactly the conclusions that had to be withdrawn before), and the screen
        must show this, not imply it.
      */}
      <div
        className="panel"
        data-testid="business-boundaries"
        style={{ background: 'var(--warn-wash)', borderColor: 'var(--warn-line)' }}
      >
        <h3 className="t-warn">⚠ Границы кейса: чего этими числами делать НЕЛЬЗЯ</h3>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--t-note)' }}>
          {task.boundaries.map((b) => <li key={b}>{b}</li>)}
        </ul>
      </div>

      {task.kind === 'load' ? <FlowTable task={task} /> : <ScenesTable task={task} />}

      <div className="panel">
        <h3>Ответы</h3>
        <div className="note" style={{ marginBottom: 6 }}>{ruleNote(task)}</div>
        <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
          <tbody>
            {task.questions.map((q) => (
              <tr key={q.id}>
                <td style={{ paddingRight: 8 }}>{q.prompt}</td>
                <td style={{ width: 130 }}>
                  <input
                    type="number" step="any"
                    aria-label={q.prompt}
                    value={answers[q.id] ?? ''}
                    disabled={verdicts !== null || busy}
                    onChange={(e) => onAnswer(q.id, e.target.value)}
                    style={{ width: 110 }}
                  />
                </td>
                <td className="muted" style={{ width: 90 }}>{q.unit}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8 }}>
          <button className="primary" disabled={verdicts !== null || busy} onClick={onCheck}>
            {busy ? '⏳ Считаю эталон движком…' : '✔ Проверить'}
          </button>
          <button onClick={onReset}>↺ Ответить заново</button>
          {task.kind === 'transit' && (
            <span className="note muted">
              Эталон считает движок — первая проверка занимает несколько секунд.
            </span>
          )}
        </div>
      </div>

      {verdicts !== null && <VerdictList verdicts={verdicts} />}

      {/*
        The breakdown comes AFTER the answer and only then: before the answer it is the answer.
        Nothing to collapse here: it is no longer "an explanation instead of a number" but the lesson itself.
      */}
      {verdicts !== null && (
        <div className="panel" data-testid="business-lesson">
          <h3>💡 Чему учит сцена</h3>
          <div>{task.lesson}</div>
        </div>
      )}
    </div>
  );
}

/* ── panel with the task list ──────────────────────────────────────────────── */

export function BusinessTasksPanel(): JSX.Element {
  /* ⚠ ALL hooks come before any early `return` (see `hook-order.test.ts`). */
  const [taskId, setTaskId] = useState<string>(BUSINESS_TASKS[0]!.id);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [verdicts, setVerdicts] = useState<BusinessVerdict[] | null>(null);
  const [busy, setBusy] = useState(false);
  const record = useStore((s) => s.recordPool);

  const task = BUSINESS_TASKS.find((t) => t.id === taskId) ?? BUSINESS_TASKS[0]!;

  const pick = (id: string): void => { setTaskId(id); setAnswers({}); setVerdicts(null); };
  const reset = (): void => { setAnswers({}); setVerdicts(null); };

  const check = (): void => {
    if (busy || verdicts !== null) return;
    setBusy(true);
    /*
      The reference of transit tasks is computed by the engine — blocking work for
      seconds. A frame is yielded to the browser so that the "computing" label can
      appear: otherwise the button silently hangs and the person clicks again.
     */
    setTimeout(() => {
      const nums: Record<string, number> = {};
      for (const q of task.questions) nums[q.id] = parseFloat(answers[q.id] ?? '');
      const v = checkBusiness(task, nums);
      setVerdicts(v);
      setBusy(false);
      /* Journal: the 'forensics' mechanic — its tag is `little`, and the questions of
         these tasks are Little's law (λ·E[S] in transit, demand versus capacity). The
         mechanic deliberately has no id of its own: the `PoolMechanic` type lives in
         the store, and adding one there is outside the scope of this screen. */
      void record('forensics', v.every((x) => x.ok), { kind: 'business-task', taskId: task.id });
    }, 0);
  };

  return (
    <div>
      <div className="panel">
        <h3>🏭 Задачи на замеренных данных бизнеса</h3>
        <div className="note">
          Числа здесь — не легенда про «станцию S1»: часть из них ЗАМЕРЕНА в этом репозитории
          (синтетический кейс отдела продаж), часть названа условной прямо в задаче. У каждой задачи видно, что
          именно замерено и откуда.
        </div>
        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          {BUSINESS_TASKS.map((t) => (
            <button key={t.id} className={t.id === taskId ? 'primary' : ''} onClick={() => pick(t.id)}>
              {t.title}
            </button>
          ))}
        </div>
        <Why label="почему задачи на своих числах, а не на кофейне">
          Замер по репозиторию: из 41 учебной задачи 24 стояли на абстрактной легенде, 12 — на чужой
          отрасли, и ни одна не стояла на замеренных числах владельца. Перенести вывод с выдуманной
          сцены на свой бизнес нельзя — не потому, что «не похоже», а потому, что не с чем сверить.
        </Why>
      </div>
      <BusinessTaskView
        task={task}
        answers={answers}
        verdicts={verdicts}
        busy={busy}
        onAnswer={(id, v) => setAnswers((prev) => ({ ...prev, [id]: v }))}
        onCheck={check}
        onReset={reset}
      />
    </div>
  );
}
