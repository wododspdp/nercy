/**
 * Ф54 п.3 — ЭКРАН ДЛЯ ЗАДАЧ НА ЗАМЕРЕННОМ МАТЕРИАЛЕ БИЗНЕСА.
 *
 * ЗАМЕР ПЕРЕД ПРАВКОЙ: `logic/business-tasks.ts` собран (4 задачи, 399 строк
 * тестов), `BUSINESS_M3_TASKS` доехали до экрана через `M3_TASKS`, а сами
 * `BUSINESS_TASKS` не читал НИКТО, кроме собственного теста — грепом по
 * `apps/web/src` их единственный потребитель это `business-tasks.test.ts`.
 * То есть четыре задачи существовали и были недостижимы: «код есть» ≠ «видно».
 *
 * ЧТО ЗДЕСЬ ОБЯЗАНО БЫТЬ ВИДНО (и заперто `business-panel.test.ts`):
 *  1. Условие задачи.
 *  2. КАЖДОЕ число с его ПРОИСХОЖДЕНИЕМ — `замер` против `условное` — и
 *     первоисточником. Это не украшение: правило пакета прямо запрещает
 *     смешивать их молча, «выдуманное число, поданное как данные бизнеса, хуже
 *     отсутствия задачи». Экран, который печатает их одинаково, ломает ровно
 *     тот инвариант, ради которого пакет и заведён.
 *  3. ГРАНИЦЫ кейса — что этими числами сравнивать нельзя.
 *  4. ВСЕ входные данные, без которых ответ не посчитать (поток LoadTask,
 *     сцены TransitTask): задача, которую физически нельзя решить, — это не
 *     задача, а тупик.
 *  5. Поля ответов и вердикт с ЭТАЛОНОМ, ДОПУСКОМ и правилом допуска.
 *
 * 🔴 `computeTruth()` НЕ ЗОВЁТСЯ В РЕНДЕРЕ. Эталон транзитных задач считает
 * движок (`replicate`, R=8, горизонт 2000) — это секунды работы на кадр. Зов из
 * тела компонента подвесил бы экран на каждом нажатии клавиши. Он вызывается
 * ровно один раз — по кнопке «Проверить», внутри `checkBusiness`.
 */
import { useState } from 'react';
import { useStore } from '../store.js';
import {
  BUSINESS_TASKS, checkBusiness, shiftCapacityHours,
  type BusinessTask, type BusinessVerdict, type BusinessFigure,
} from '../logic/business-tasks.js';
import { SANDBOX_SINK } from '../logic/sandbox.js';
import { Why } from './Why.js';

/** Число печатается КАК ЕСТЬ: округление здесь соврало бы про первоисточник. */
function raw(v: number): string {
  return String(v);
}

/* ── происхождение числа: замер против условного ───────────────────────────── */

/**
 * 🔴 Значок НЕ единственный носитель смысла (WCAG 1.4.1 и правило `styles.css`):
 * рядом со значком всегда стоит СЛОВО. Цветом отличать «замер» от «условного»
 * тоже нельзя — при дислексии и на печати это исчезает первым.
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
      {/* ЗНАМЕНАТЕЛЬ на виду: «часть чисел условна» без счёта — это оценка, а не факт */}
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

/* ── входные данные, без которых задачу не решить ──────────────────────────── */

/**
 * Поток LoadTask печатается ЦЕЛИКОМ. Легенда называет не все ветвления (доли
 * дожимов в ней нет), а без них спрос на труд не посчитать: задача была бы
 * нерешаемой, и «неверный ответ» означал бы недостачу данных, а не незнание.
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
              {/* «люди/робот» решает, войдёт ли узел в спрос на ТРУД — это не деталь */}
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
      {/* сумма показана СРАЗУ: это входное данное, а не ответ (её же спрашивают
          отдельным вопросом — но спрятать вход ради вопроса значило бы сделать
          остальные три вопроса нерешаемыми) */}
      <div className="note" style={{ marginTop: 4 }}>
        Вход задачи: <b>{raw(task.arrivalsPerWeek)}</b> обращений в неделю ·
        {' '}мощность смен <b className="num">{shiftCapacityHours(task.shifts).toFixed(1)}</b> ч/нед ·
        {' '}целевая ρ <b className="num">{raw(task.targetRho)}</b>
      </div>
    </div>
  );
}

/** Сцены TransitTask: сеть, которую прогоняет движок, — числами, а не словами. */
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

/* ── вердикт ───────────────────────────────────────────────────────────────── */

/** Правило допуска называется ДО ответа: иначе «неверно» читается как произвол. */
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
              {/* пропуск ответа даёт NaN — печатаем это словом, а не пустотой */}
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

/* ── чистая разметка задачи (её и запирают рендером) ───────────────────────── */

export function BusinessTaskView({ task, answers, verdicts, onAnswer, onCheck, onReset, busy = false }: {
  task: BusinessTask;
  /** сырой ввод строкой: `0.` и `-` не имеют права пропадать под руками */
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
        🔴 ГРАНИЦЫ — ПРЕДУПРЕЖДЕНИЕ, а не проза: их нельзя сворачивать. Пустой
        список запрещён самим пакетом («задача без названных границ провоцирует
        ровно те выводы, которые владелец уже отзывал»), и экран обязан это
        показывать, а не подразумевать.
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
        Разбор — ПОСЛЕ ответа и только тогда: до ответа он и есть ответ.
        Здесь сворачивать нечего, это уже не «объяснение вместо числа», а сам урок.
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

/* ── панель со списком задач ───────────────────────────────────────────────── */

export function BusinessTasksPanel(): JSX.Element {
  /* ⚠ ВСЕ хуки — выше любого раннего `return` (см. `hook-order.test.ts`). */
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
      Эталон транзитных задач считает движок — это блокирующая работа на
      секунды. Кадр отдаётся браузеру, чтобы надпись «считаю» успела появиться:
      иначе кнопка молча зависает и человек жмёт ещё раз.
    */
    setTimeout(() => {
      const nums: Record<string, number> = {};
      for (const q of task.questions) nums[q.id] = parseFloat(answers[q.id] ?? '');
      const v = checkBusiness(task, nums);
      setVerdicts(v);
      setBusy(false);
      /* Журнал: механика 'forensics' — её тег `little`, а вопросы этих задач и
         есть закон Литтла (λ·E[S] в пути, спрос против мощности). Своего id у
         механики нет намеренно: тип `PoolMechanic` живёт в сторе, а сюда его
         заводить — правка вне зоны этой задачи. */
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
