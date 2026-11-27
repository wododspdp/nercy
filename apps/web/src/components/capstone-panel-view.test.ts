/**
 * THE CAPSTONE PANEL WAS NOT EXECUTED BY A SINGLE TEST.
 *
 * Measured: a `throw new Error(...)` as the first line of the `CapstonePanel`
 * body — and the full suite stayed GREEN, exit 0. The two "panel tests" the
 * project had read the file as TEXT (`readFileSync` + greps over the source):
 * they guard spelling, not behaviour, and a dead component is indistinguishable
 * from a live one for them. That is how this project once kept
 * `task-graph::layout` green while the component calling it lay unmounted.
 *
 * Here the panel and EVERY sub-episode are really rendered
 * (`renderToStaticMarkup`, as in transient-panel.test.ts and
 * gate-requirement-view.test.ts), and the VISIBLE text is checked. JSX is not
 * written here on purpose: the runner collects only `*.test.ts`, a `.tsx` file
 * would simply not run.
 */
import { describe, it, expect } from 'vitest';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CapstonePanel, ForensicsStage, ClinicForensicsStage, M3Stage, ForecastStage, M5Stage, DefenseStage,
} from './CapstonePanel.js';
import {
  CAP_M3_TASK, CAP_F_TASK, CAP_M5_TASK, CAP_SHOCKS, CAPSTONE_ID, CAPSTONE_STAGES, STAGE_STREAK,
  sceneSeed, capShock, shockQuestion, initialProgress, advanceProgress, answerScene, startSession,
  stageSession, type CapProgress, type StageSession,
} from '../logic/capstone.js';
import { CLINIC_M5_TASK, CLINIC_SHOCKS, generateClinicWeek } from '../logic/capstone-clinic.js';
import { m3SceneTask, generateM3Log, logHints, trueStationIds, scoreM3Design, m3BudgetLayouts, M3_DESIGN_SEED } from '../logic/m3.js';
import { m5SceneTask, m5CostBudget, submitM5Stage, solveM5 } from '../logic/m5.js';
import { generateForensics, generateSpot } from '../logic/pool.js';
import { generateFData } from '../logic/f-mode.js';
import { visibleText } from './Why.js';

const noop = (): void => undefined;
const text = (el: Parameters<typeof renderToStaticMarkup>[0]): string => visibleText(renderToStaticMarkup(el));

describe('капстоун: панель РЕАЛЬНО исполняется, а не грепается как текст', () => {
  const t = text(createElement(CapstonePanel));

  it('оркестратор смонтирован: заголовок, оба кейса, карта под-эпизодов', () => {
    expect(t).toContain('Капстоун');
    expect(t).toContain('Трансграничная логистика');
    expect(t).toContain('Клиника: приёмный поток');
    for (const s of CAPSTONE_STAGES) expect(t, `под-эпизод ${s.id}`).toContain(s.title);
  });

  it('до загрузки прогресса панель честно говорит, что грузится', () => {
    expect(t).toContain('загрузка прогресса');
  });
});

describe('капстоун: под-эпизоды монтируются и называют механику попыток', () => {
  it('forensics (дашборд): таблица метрик + строка попытки, истина не раскрыта', () => {
    const t = text(createElement(ForensicsStage, { seed: CAPSTONE_STAGES[0]!.seed!, onDone: noop }));
    expect(t).toContain('Обвинить метрику');
    expect(t).toContain('Throughput');
    expect(t).toContain('попытка 1');
    expect(t).toContain(`верных подряд 0 из ${STAGE_STREAK}`);
    expect(t).toContain('Сцена меняется после КАЖДОЙ попытки');
    expect(t, 'до сдачи разбор не показывается').not.toContain('Врала:');
  });

  it('forensics (клиника): сводка недели + строка попытки', () => {
    const t = text(createElement(ClinicForensicsStage, { onDone: noop }));
    expect(t).toContain('Назвать узкое место');
    expect(t).toContain('Осмотр врача');
    expect(t).toContain(`верных подряд 0 из ${STAGE_STREAK}`);
    expect(t, 'до сдачи узкое место не названо').not.toContain('Узкое место (по суммарному ожиданию');
  });

  it('defense: ведомость + вопрос про шок + строка попытки, сломанный шаг скрыт', () => {
    const t = text(createElement(DefenseStage, {
      seed: CAPSTONE_STAGES[4]!.seed!,
      m5Task: CLINIC_M5_TASK,
      shocks: CLINIC_SHOCKS,
      onDone: noop,
    }));
    expect(t).toContain('Сдать защиту');
    expect(t).toContain('Ведомость аналитика');
    expect(t).toContain(`верных подряд 0 из ${STAGE_STREAK}`);
    expect(t).not.toContain('Сломан:');
  });

  it('forecast: точки прогноза + строка попытки (ряд ротируется между попытками)', () => {
    const t = text(createElement(ForecastStage, { task: CAP_F_TASK, onDone: noop }));
    expect(t).toContain('Сдать прогноз');
    expect(t).toContain(`верных подряд 0 из ${STAGE_STREAK}`);
  });

  /**
   * m3 and m5 are stages where the answer is COMPUTED, not picked from a short list.
   * The check seed of scoreM3Design is hard-coded in m3.ts, so there is no scene
   * rotation here; the trade-off is stated openly and the number of checks is shown.
   */
  it('m3: БЮДЖЕТ ПОСТОВ назван на экране — «поставить всем побольше» больше не проходит', () => {
    const t = text(createElement(M3Stage, { task: CAP_M3_TASK, onDone: noop }));
    expect(t).toContain('Проверить на истинной сети');
    // without a budget the stage was passed WITHOUT COMPUTING: servers cost nothing, and
    // "nine everywhere" held the SLO from the first click — the hidden grader was a "pass" button
    expect(t).toContain('бюджет постов');
    expect(t, 'число бюджета берётся из задачи, а не из литерала в тесте')
      .toContain(String(CAP_M3_TASK.maxServers));
  });

  it('m5: БЮДЖЕТ СТОИМОСТИ сцены назван на экране', () => {
    const t = text(createElement(M5Stage, { task: CAP_M5_TASK, onDone: noop }));
    expect(t).toContain('Проверить траекторию');
    expect(t).toContain('бюджет стоимости сцены');
  });
});

/**
 * A LOCK ON THE FEATURE, NOT ON A PURE FUNCTION.
 *
 * The "an attempt costs a scene" mechanic is guarded by `capstone-attempts.test.ts` —
 * but those tests call `sceneSeed`/`answerScene` DIRECTLY. If the component stops
 * calling them (goes back to a hard-coded seed), those tests stay green: a lock
 * on a function is not a lock on a feature. `renderToStaticMarkup` renders once
 * and cannot click a button, and the project has no jsdom — so the component
 * body is executed with a SUBSTITUTED hook dispatcher (as in hook-order.test.ts):
 * the attempt state is supplied from outside, and we check WHAT the component
 * drew on that attempt.
 */
type Dispatcher = Record<string, (...a: unknown[]) => unknown>;
function dispatcherSlot(): { current: Dispatcher | null } {
  const internals = (React as unknown as Record<string, unknown>)[
    '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED'
  ] as { ReactCurrentDispatcher: { current: Dispatcher | null } } | undefined;
  if (!internals?.ReactCurrentDispatcher) {
    throw new Error('React сменил внутренний слот диспетчера — замок надо переписать, а не выключать');
  }
  return internals.ReactCurrentDispatcher;
}

/**
 * Executes the component BODY, feeding values into useState in order, and
 * REMEMBERS everything the body passed to setters: without that the WRITE path
 * (what the component puts into the progress on submission) would stay unchecked.
 *
 * `useSyncExternalStore`/`useDebugValue` are not a luxury here: zustand v5 reads
 * state through exactly them, and the `CapstonePanel` body (two `useStore`)
 * would simply not run under a reduced dispatcher.
 */
function bodyRun(body: () => JSX.Element, states: unknown[]): { el: JSX.Element; sets: unknown[] } {
  let idx = 0;
  const sets: unknown[] = [];
  const fake: Dispatcher = {
    useState: (init: unknown) => {
      const given = states[idx++];
      const value = given === undefined ? (typeof init === 'function' ? (init as () => unknown)() : init) : given;
      return [value, (v: unknown) => { sets.push(v); }];
    },
    useMemo: (f: unknown) => (f as () => unknown)(),
    useEffect: () => undefined,
    useLayoutEffect: () => undefined,
    useCallback: (f: unknown) => f,
    useRef: (v: unknown) => ({ current: v }),
    useDebugValue: () => undefined,
    useSyncExternalStore: (_sub: unknown, get: unknown) => (get as () => unknown)(),
  };
  const slot = dispatcherSlot();
  const prev = slot.current;
  slot.current = fake;
  let el: JSX.Element;
  try { el = body(); } finally { slot.current = prev; }
  return { el, sets };
}

function bodyText(body: () => JSX.Element, states: unknown[]): string {
  return visibleText(renderToStaticMarkup(bodyRun(body, states).el));
}

/** The first descendant of the given type in the element tree (props as passed). */
function findByType(node: unknown, type: unknown): Record<string, unknown> | null {
  if (node === null || node === undefined || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const c of node) { const f = findByType(c, type); if (f) return f; }
    return null;
  }
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if (el.type === type) return el.props ?? {};
  return el.props ? findByType(el.props.children, type) : null;
}

const session = (attempts: number) => ({ attempts, streak: 0, passed: false });

describe('🔴 компонент действительно ротирует сцену по номеру попытки', () => {
  it('forensics (дашборд): τ на экране = τ сцены sceneSeed(seed, попытка)', () => {
    const seed = CAPSTONE_STAGES[0]!.seed!;
    const tauOf = (t: string): string => /τ=([\d.]+)/.exec(t)![1]!;
    const at = (n: number): string => bodyText(() => ForensicsStage({ seed, onDone: noop }), [session(n)]);
    for (const n of [0, 1, 2]) {
      expect(tauOf(at(n)), `попытка ${n + 1}`).toBe(generateForensics(sceneSeed(seed, n)).tau.toFixed(3));
    }
    expect(new Set([0, 1, 2].map((n) => tauOf(at(n)))).size, 'три попытки — три разные сцены').toBe(3);
    expect(at(1)).toContain('попытка 2');
  });

  it('defense: ведомость пересчитана на сцене попытки', () => {
    const seed = CAPSTONE_STAGES[4]!.seed!;
    const at = (n: number): string => bodyText(() => DefenseStage({
      seed, m5Task: CLINIC_M5_TASK,
      shocks: CLINIC_SHOCKS,
      onDone: noop,
    }), [session(n)]);
    for (const n of [0, 1, 2]) {
      expect(at(n), `попытка ${n + 1}: λ ведомости`).toContain(`λ=${generateSpot(sceneSeed(seed, n)).lambda.toFixed(2)}`);
    }
  });

  it('forensics (клиника): расстановка ставок меняется с попыткой', () => {
    const at = (n: number): string => bodyText(() => ClinicForensicsStage({ onDone: noop }), [session(n)]);
    for (const n of [0, 1, 2]) {
      const week = generateClinicWeek(n);
      expect(at(n), `попытка ${n + 1}: выпуск недели`).toContain(week.throughputHat.toFixed(2));
    }
    expect(new Set([0, 1, 2].map(at)).size, 'три попытки — три разные сводки').toBe(3);
  });

  it('forecast: ряд спроса пересчитан на сцене попытки', () => {
    const at = (n: number): string => bodyText(() => ForecastStage({ task: CAP_F_TASK, onDone: noop }), [session(n)]);
    for (const n of [0, 1, 2]) {
      const hist = generateFData({ ...CAP_F_TASK, seed: sceneSeed(CAP_F_TASK.seed, n) }).history;
      expect(at(n), `попытка ${n + 1}: последние значения истории`).toContain(hist.slice(-3).map((x) => x.toFixed(0)).join(', '));
    }
    expect(new Set([0, 1, 2].map(at)).size, 'три попытки — три разных ряда').toBe(3);
  });

  /*
   * THE FIRST VERSION OF THIS LOCK WAS BLIND, and a mutation caught it.
   * It compared the screens of three attempts and required them to differ. But
   * the LOG SEED also changes with the attempt number — so "three different
   * screens" came out even when the scene did not rotate at all: the mutation
   * "m3SceneTask returns the task as is" survived it. The lock was blind to a
   * change of ANOTHER parameter.
   * Fixed by a pair: scenes must differ in DATA (the pure side), and the attempt
   * screen must show the data of EXACTLY its scene (the feature side).
   */
  it('сцены отличаются ДАННЫМИ, а не только номером', () => {
    const meansOf = (n: number): string => m3SceneTask(CAP_M3_TASK, n).trueNet.nodes
      .filter((x) => x.kind === 'station')
      .map((x) => `${x.id}:${JSON.stringify((x as { service: unknown }).service)}`).join('|');
    expect(new Set([0, 1, 2].map(meansOf)).size, 'm3: три сцены — три разных набора сервисов').toBe(3);

    const lamOf = (n: number): string => m5SceneTask(CAP_M5_TASK, n).stages.map((s) => s.lambda).join('|');
    expect(new Set([0, 1, 2].map(lamOf)).size, 'm5: три сцены — три разных профиля спроса').toBe(3);
  });

  it('m3: экран попытки показывает замеры ИМЕННО своей сцены', () => {
    // Without this the lock held only the pure function: the mutation "the component
    // calls m3SceneTask(task, 0)" survived the suite — the scene exists in code but does
    // not reach the screen. The judge is an independent recomputation of hints for the attempt's scene.
    for (const n of [0, 1, 2]) {
      const scened = m3SceneTask(CAP_M3_TASK, n);
      const hints = logHints(generateM3Log(scened.trueNet, scened.lambda, scened.demandCv, sceneSeed(M3_DESIGN_SEED, n), 200));
      const screen = bodyText(() => M3Stage({ task: CAP_M3_TASK, onDone: noop }), [session(n)]);
      expect(screen, `попытка ${n + 1}: λ̂ сцены`).toContain(hints.lambdaHat.toFixed(3));
      for (const s of hints.stations) {
        expect(screen, `попытка ${n + 1}: сервис ${s.id} по сцене`).toContain(s.meanHat.toFixed(2));
      }
    }
  });

  it('m5: экран попытки показывает λ ИМЕННО своей сцены', () => {
    for (const n of [0, 1, 2]) {
      const screen = bodyText(() => M5Stage({ task: CAP_M5_TASK, onDone: noop }), [session(n)]);
      for (const s of m5SceneTask(CAP_M5_TASK, n).stages) {
        expect(screen, `попытка ${n + 1}: λ этапа ${s.lambda} на экране`).toContain(String(s.lambda));
      }
    }
  });

  it('m5: план ДОРОЖЕ бюджета сцены не проходит, даже если SLO держит', () => {
    const solved = solveM5(CAP_M5_TASK);
    const budget = m5CostBudget(CAP_M5_TASK);
    expect(Number.isFinite(budget), 'у сцены капстоуна обязан быть бюджет').toBe(true);
    // the same plan plus extra hires at the first stage: the SLO holds with a margin, the cost is higher
    const fat = solved.decisions.map((d, i) => (i === 0 ? { ...d, hire: d.hire + 6 } : { ...d }));
    const sub = submitM5Stage(CAP_M5_TASK, fat, 0);
    expect(sub.proxy.totalCost, 'перекормленный план обязан быть дороже бюджета').toBeGreaterThan(budget);
    expect(sub.withinBudget).toBe(false);
    expect(sub.pass, 'вне бюджета — этап не сдан').toBe(false);
  });

  /**
   * AN ASYMMETRY BETWEEN m5 AND m3.
   *
   * m5 has the lock above, and the mutation "the budget has no effect" breaks it.
   * m3 had NO such lock: the mutation `withinBudget = total <= budget` → `= true`
   * survived a full apps/web run (113 files, 2316 tests, exit 0). Checked and
   * recorded before the fix.
   *
   * The technique is the same as next door: take a placement that HOLDS the SLO and
   * fail it ONLY by the budget. The p95 control is mandatory — without it the lock
   * could catch an SLO failure and silently miss the conjunct it exists for.
   */
  it('m3: расстановка ВНЕ бюджета постов не проходит, даже если SLO держит', () => {
    const scened = m3SceneTask(CAP_M3_TASK, 0);
    const budget = scened.maxServers!;
    expect(Number.isFinite(budget), 'у сцены капстоуна обязан быть бюджет постов').toBe(true);
    // "nine everywhere" — the very move that passed the stage WITHOUT COMPUTING
    const fat = Object.fromEntries(trueStationIds(scened).map((id) => [id, 9]));
    const d = scoreM3Design(fat, scened, sceneSeed(M3_DESIGN_SEED, 0));
    expect(d.total, 'перекормленная расстановка обязана быть дороже бюджета').toBeGreaterThan(budget);
    expect(d.p95, 'КОНТРОЛЬ: SLO она как раз ДЕРЖИТ — иначе замок ловил бы не бюджет')
      .toBeLessThanOrEqual(scened.slo);
    expect(d.withinBudget).toBe(false);
    expect(d.pass, 'вне бюджета — этап не сдан').toBe(false);
  }, 120_000);

  /**
   * THE DEFENSE SHOCK ROTATES — ON SCREEN, NOT ONLY IN THE ARRAY.
   * The mutation `capShock` → `shocks[0]` used to survive a full run: no lock
   * guarded the rotation.
   */
  it('defense: вопрос про шок на экране — шок ИМЕННО этой сцены', () => {
    const seed = CAPSTONE_STAGES[4]!.seed!;
    const at = (n: number): string => bodyText(() => DefenseStage({
      seed, m5Task: CAP_M5_TASK, shocks: CAP_SHOCKS, onDone: noop,
    }), [session(n)]);
    for (let n = 0; n < CAP_SHOCKS.length; n++) {
      expect(at(n), `попытка ${n + 1}: вопрос обязан быть про шок своей сцены`)
        .toContain(shockQuestion(capShock(CAP_SHOCKS, n)));
    }
    // and the questions must DIFFER: otherwise "rotation" would be just a word
    const asked = new Set(CAP_SHOCKS.map((_, n) => shockQuestion(capShock(CAP_SHOCKS, n))));
    expect(asked.size, `на ${CAP_SHOCKS.length} сценах вопросов: ${asked.size}`).toBeGreaterThan(1);
  });

  /**
   * HONESTY OF THE TEXT (the caveat is back).
   * `OracleLine` — the truthful line "N checks made; they are unlimited here" — had
   * once been removed and replaced with a statement stronger than the truth.
   * The "holds / does not hold" feedback is still an ORACLE, and there are only six
   * placements within the scene budget. The screen must name both numbers.
   */
  it('m3: экран называет число сделанных проверок И цену подбора', () => {
    const t = text(createElement(M3Stage, { task: CAP_M3_TASK, onDone: noop }));
    expect(t).toContain('проверок скрытым грейдером сделано: 0');
    expect(t).toContain('неограниченно');
    expect(t, 'число расстановок берётся из задачи, а не из литерала в тесте')
      .toContain(`расстановок в бюджете сцены всего ${m3BudgetLayouts(CAP_M3_TASK)}`);
    expect(t, 'подбор назван ВОЗМОЖНЫМ, а не объявлен невозможным').toContain('ВОЗМОЖЕН');
    // the counter must MOVE with the attempts, not be a decorative zero
    expect(bodyText(() => M3Stage({ task: CAP_M3_TASK, onDone: noop }), [session(3)]))
      .toContain('проверок скрытым грейдером сделано: 3');
  });

  it('m5: та же оговорка про оракул на экране плана мощности', () => {
    const t = text(createElement(M5Stage, { task: CAP_M5_TASK, onDone: noop }));
    expect(t).toContain('проверок скрытым грейдером сделано: 0');
    expect(t).toContain('ВОЗМОЖЕН');
  });
});

/**
 * THE ATTEMPT COUNTER SURVIVES A REMOUNT — OTHERWISE THE WHOLE MECHANIC IS BYPASSED BY F5.
 *
 * The hole: `useState<StageSession>(startSession)` in each of the six
 * sub-episodes, while only `CapProgress` went to storage. F5 or a switch to a
 * neighbouring sub-episode → `attempts=0` → scene 0 again. Measured: a bot that
 * computes nothing but remembers its tries passed the stage in 16 attempts
 * honestly and in 14 with a reload.
 *
 * The lock covers the WHOLE chain, not a pure function: the panel reads the
 * session from the progress → passes it to the sub-episode as a prop → the
 * sub-episode starts from it → a submission returns a new session upward and it lands in the progress.
 */
describe('🔴 попытка живёт в ХРАНИЛИЩЕ, а не в состоянии экрана', () => {
  const FORENSICS_ID = CAPSTONE_STAGES[0]!.id;
  const SEED = CAPSTONE_STAGES[0]!.seed!;
  /** progress after n failed attempts at the first sub-episode (as the panel writes it). */
  const afterFails = (n: number): CapProgress => {
    let p = initialProgress(CAPSTONE_ID);
    let s = startSession();
    for (let i = 0; i < n; i++) {
      s = answerScene(s, false);
      p = advanceProgress(p, FORENSICS_ID, false, 1_000 + i, CAPSTONE_STAGES, s);
    }
    return p;
  };
  /** the panel body on active sub-episode 0 with the progress already loaded. */
  const panel = (p: CapProgress): { el: JSX.Element; sets: unknown[] } =>
    bodyRun(() => CapstonePanel(), [0, { [CAPSTONE_ID]: p }, 0, true]);
  const panelText = (p: CapProgress): string => visibleText(renderToStaticMarkup(panel(p).el));

  it('после «F5» под-эпизод продолжает СВОЮ сцену, а не первую', () => {
    const t = panelText(afterFails(2));
    expect(t, 'счётчик попыток пережил перезагрузку').toContain('попытка 3');
    expect(t, 'и сцена на экране — сцена этой попытки')
      .toContain(`τ=${generateForensics(sceneSeed(SEED, 2)).tau.toFixed(3)}`);

    // CONTROL: clean progress (and all Dexie records from before attempts were stored) gives the first scene
    const fresh = panelText(initialProgress(CAPSTONE_ID));
    expect(fresh).toContain('попытка 1');
    expect(fresh).toContain(`τ=${generateForensics(SEED).tau.toFixed(3)}`);
    expect(fresh, 'иначе замок был бы зелёным при любом поведении')
      .not.toContain(`τ=${generateForensics(sceneSeed(SEED, 2)).tau.toFixed(3)}`);
  });

  it('панель ЗАПИСЫВАЕТ попытку в прогресс при каждой сдаче (путь записи)', () => {
    const start = initialProgress(CAPSTONE_ID);
    const { el, sets } = panel(start);
    const stage = findByType(el, ForensicsStage);
    expect(stage, 'под-эпизод обязан быть смонтирован панелью').not.toBeNull();
    const ses = answerScene(startSession(), false);
    (stage!.onDone as (p: boolean, s: StageSession) => void)(false, ses);

    const prev = { [CAPSTONE_ID]: start };
    const produced = sets
      .map((v) => (typeof v === 'function' ? (v as (p: typeof prev) => typeof prev)(prev) : v))
      .filter((v): v is typeof prev => !!v && typeof v === 'object' && CAPSTONE_ID in (v as object));
    expect(produced.length, 'панель обязана обновить прогресс кейса').toBeGreaterThan(0);
    expect(
      produced.some((m) => stageSession(m[CAPSTONE_ID]!, FORENSICS_ID).attempts === 1),
      'записанный прогресс обязан нести попытку под-эпизода',
    ).toBe(true);
  });

  it('под-эпизод, которому попытку отдали, стартует ИМЕННО с неё', () => {
    const given = { attempts: 4, streak: 0, passed: false };
    const t = text(createElement(ForensicsStage, { seed: SEED, session: given, onDone: noop }));
    expect(t).toContain('попытка 5');
    expect(t).toContain(`τ=${generateForensics(sceneSeed(SEED, 4)).tau.toFixed(3)}`);
  });
});
