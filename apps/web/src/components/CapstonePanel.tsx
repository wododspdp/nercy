import { useState, useEffect, useMemo, useCallback } from 'react';
import { useStore } from '../store.js';
import { loadCapstone, saveCapstone } from '../db.js';
import {
  CAPSTONE_ID, CAPSTONE_STAGES, CAP_M3_TASK, CAP_F_TASK, CAP_M5_TASK, CAP_SHOCKS,
  initialProgress, isStageUnlocked, advanceProgress, capstoneComplete,
  stageFeedback, resumeStage, sanitizeCaseIdx,
  STAGE_STREAK, startSession, withSalt, answerScene, sceneSeed, playerSceneSeed, playerSceneIndex, capShock, shockQuestion, stageSession,
  type CapProgress, type CapStageDef, type StageSession, type CapShock,
} from '../logic/capstone.js';
import {
  CLINIC_ID, CLINIC_STAGES, CLINIC_M3_TASK, CLINIC_F_TASK, CLINIC_M5_TASK, CLINIC_SHOCKS,
  generateClinicWeek, gradeClinicForensics, type ClinicWeek,
  CLINIC_WEEK_VARIANTS,
} from '../logic/capstone-clinic.js';
import { generateForensics, forensicsView, gradeForensics, DASH_LABEL, type DashMetric, generateSpot, gradeSpot, WS_STEPS, WS_LABEL, type WsStep } from '../logic/pool.js';
import { generateM3Log, logHints, trueStationIds, scoreM3Design, m3SceneTask, m3BudgetLayouts, M3_DESIGN_SEED, type M3Task } from '../logic/m3.js';
import { generateFData, baselineForecast, scoreF, type FTask } from '../logic/f-mode.js';
import { runTrajectory, solveM5, submitM5Stage, m5SceneTask, m5CostBudget, M5_SCENE_SEED, type M5Decision, type M5Task, type M5Submission } from '../logic/m5.js';

// ══ case registry ════════════════════════════════════════════════════════════
interface CaseDef {
  id: string;
  title: string;
  intro: string;
  stages: CapStageDef[];
  m3Task: M3Task;
  fTask: FTask;
  m5Task: M5Task;
  /** mechanic of the 1st sub-episode: dashboard audit (case 1) or week summary (clinic) */
  forensics: 'dash' | 'clinic-week';
  /** hidden defense shocks: one per scene (the answer alternates — see capstone.ts) */
  shocks: readonly CapShock[];
}

const CASES: CaseDef[] = [
  {
    id: CAPSTONE_ID,
    title: 'Трансграничная логистика',
    intro: 'Сквозной кейс: аудит → модель → прогноз → план → защита. Под-эпизоды короткие, прогресс сохраняется автоматически — можно закрыть и вернуться (resume). Истина везде — движок.',
    stages: CAPSTONE_STAGES, m3Task: CAP_M3_TASK, fTask: CAP_F_TASK, m5Task: CAP_M5_TASK,
    forensics: 'dash',
    shocks: CAP_SHOCKS,
  },
  {
    id: CLINIC_ID,
    title: 'Клиника: приёмный поток',
    intro: 'Сервисная операционка: триаж/осмотр/палаты, rework-петля повторных осмотров, эпид-волна. Тот же каскад аудит → модель → прогноз → план → защита; прогресс отдельный от логистики. Истина везде — движок.',
    stages: CLINIC_STAGES, m3Task: CLINIC_M3_TASK, fTask: CLINIC_F_TASK, m5Task: CLINIC_M5_TASK,
    forensics: 'clinic-week',
    shocks: CLINIC_SHOCKS,
  },
];

// ══ orchestrator ═════════════════════════════════════════════════════════════
const CASE_IDX_KEY = 'capstone.caseIdx';

export function CapstonePanel(): JSX.Element {
  // caseIdx is persisted — a clinic player stays in the clinic after F5
  const [caseIdx, setCaseIdx] = useState(() => {
    try { return sanitizeCaseIdx(localStorage.getItem(CASE_IDX_KEY), CASES.length); } catch { return 0; }
  });
  const [progressByCase, setProgressByCase] = useState<Record<string, CapProgress>>(
    () => Object.fromEntries(CASES.map((c) => [c.id, initialProgress(c.id)])),
  );
  const [active, setActive] = useState<number>(0);
  const [loaded, setLoaded] = useState(false);
  const persist = useStore((s) => s.persist);
  const record = useStore((s) => s.recordCapstone);

  const kase = CASES[caseIdx]!;
  const progress = progressByCase[kase.id] ?? initialProgress(kase.id);

  // resume: load the progress of ALL cases, go to the current sub-episode of the active one
  useEffect(() => {
    let alive = true;
    (async () => {
      if (persist) {
        try {
          const loadedMap: Record<string, CapProgress> = {};
          for (const c of CASES) {
            const saved = await loadCapstone(c.id);
            if (saved) loadedMap[c.id] = saved;
          }
          if (alive && Object.keys(loadedMap).length > 0) {
            setProgressByCase((prev) => ({ ...prev, ...loadedMap }));
            // the entry point follows the progress of the SELECTED case (not always CASES[0])
            const c = CASES[caseIdx] ?? CASES[0]!;
            const cur = loadedMap[c.id];
            if (cur) setActive(resumeStage(cur, c.stages));
          }
        } catch { /* no IndexedDB */ }
      }
      if (alive) setLoaded(true);
    })();
    return () => { alive = false; };
    // caseIdx is deliberately NOT in deps: the case restored on mount is needed, not later clicks
  }, [persist]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchCase = (i: number): void => {
    setCaseIdx(i);
    try { localStorage.setItem(CASE_IDX_KEY, String(i)); } catch { /* no localStorage */ }
    const c = CASES[i]!;
    const p = progressByCase[c.id] ?? initialProgress(c.id);
    setActive(resumeStage(p, c.stages));
  };

  /**
   * THE ATTEMPT IS STORED TOGETHER WITH THE PROGRESS.
   * Earlier only the outcome (`pass`) arrived here, and the attempt counter stayed in
   * the sub-episode's `useState` — it died on any remount. Now a sub-episode hands
   * over ITS session, and it is saved by the same `saveCapstone` as `stages`.
   */
  const onStageAttempt = useCallback(async (stage: CapStageDef, pass: boolean, ses: StageSession) => {
    const next = advanceProgress(progress, stage.id, pass, Date.now(), kase.stages, ses);
    setProgressByCase((prev) => ({ ...prev, [kase.id]: next }));
    if (persist) { try { await saveCapstone(next); } catch { /* no IndexedDB */ } }
    void record(stage.id, stage.kind, stage.mLevel, pass);
    if (pass && next.current < kase.stages.length) setActive(next.current); // auto-advance to the next one
  }, [progress, kase, persist, record]);

  const done = capstoneComplete(progress, kase.stages);
  const stage = kase.stages[active]!;
  const unlocked = isStageUnlocked(progress, active, kase.stages);
  // The sub-episode entry point is the SAVED attempt, not a clean session: otherwise F5
  // and switching to a neighbouring stage returned scene 0 and bypassed the whole mechanic.
  const ses = stageSession(progress, stage.id);

  return (
    <div style={{ padding: 16, maxWidth: 900, margin: '0 auto', overflowY: 'auto', height: '100%' }}>
      <h2 style={{ marginTop: 0 }}>🎓 Капстоун · {kase.title}</h2>

      {/* case selector — progress is SEPARATE (its own caseId in Dexie) */}
      <div className="row" style={{ gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
        {CASES.map((c, i) => {
          const p = progressByCase[c.id];
          const passed = c.stages.filter((s) => p?.stages[s.id]?.pass).length;
          return (
            <button key={c.id} className={i === caseIdx ? 'primary' : ''} onClick={() => switchCase(i)}>
              {c.title} · {passed}/{c.stages.length}
            </button>
          );
        })}
      </div>

      <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>{kase.intro}</div>

      {/* progress map */}
      <div className="panel">
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {kase.stages.map((s, i) => {
            const st = progress.stages[s.id];
            const unl = isStageUnlocked(progress, i, kase.stages);
            // the lock has priority: a locked sub-episode does not show an old ✅ (cascade regression)
            const icon = !unl ? '🔒' : st?.pass ? '✅' : st?.done ? '⚠' : '▶';
            return (
              <button key={s.id} disabled={!unl} className={i === active ? 'primary' : ''}
                onClick={() => setActive(i)} title={s.brief}
                style={{ opacity: unl ? 1 : 0.5 }}>
                {icon} {s.title}
              </button>
            );
          })}
        </div>
        {done && <div style={{ marginTop: 8, color: 'var(--good-text)', fontWeight: 600 }}>🏁 Кейс «{kase.title}» пройден — все 5 под-эпизодов сданы.</div>}
      </div>

      {!loaded && <div className="muted">загрузка прогресса…</div>}
      {loaded && !unlocked && (
        <div className="panel" style={{ borderColor: 'var(--warn-text)', background: 'var(--warn-wash)' }}>
          🔒 Сначала сдай предыдущие под-эпизоды — кейс проходится по порядку.
        </div>
      )}
      {loaded && unlocked && (
        <div className="panel" key={stage.id}>
          <div style={{ fontSize: 13, marginBottom: 6 }}><b>{stage.title}</b> · {stage.est} · M{stage.mLevel}</div>
          <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>{stage.brief}</div>
          {progress.stages[stage.id]?.pass && (
            <div className="muted" style={{ fontSize: 'var(--t-note)', marginBottom: 6, color: 'var(--good-text)' }}>✅ уже сдано — можешь переиграть (в журнал пойдёт последний результат).</div>
          )}
          {stage.kind === 'forensics' && kase.forensics === 'dash' && <ForensicsStage seed={stage.seed!} session={ses} onDone={(p, s) => onStageAttempt(stage, p, s)} />}
          {stage.kind === 'forensics' && kase.forensics === 'clinic-week' && <ClinicForensicsStage session={ses} onDone={(p, s) => onStageAttempt(stage, p, s)} />}
          {stage.kind === 'm3' && <M3Stage task={kase.m3Task} session={ses} onDone={(p, s) => onStageAttempt(stage, p, s)} />}
          {stage.kind === 'forecast' && <ForecastStage task={kase.fTask} session={ses} onDone={(p, s) => onStageAttempt(stage, p, s)} />}
          {stage.kind === 'm5' && <M5Stage task={kase.m5Task} session={ses} onDone={(p, s) => onStageAttempt(stage, p, s)} />}
          {stage.kind === 'defense' && <DefenseStage seed={stage.seed!} m5Task={kase.m5Task} shocks={kase.shocks} session={ses} onDone={(p, s) => onStageAttempt(stage, p, s)} />}
        </div>
      )}
    </div>
  );
}

// ══ 0. attempt state: the "brute force ↔ dead end" trade-off is stated OPENLY ══
/** Shared sub-episode props: the attempt from storage + the report upward. */
export interface StageProps {
  /** the saved attempt (none — a clean session: old Dexie records). */
  session?: StageSession;
  /** every submission hands up BOTH the outcome AND ITS session — otherwise the counter cannot be saved. */
  onDone: (pass: boolean, ses: StageSession) => void;
}

/**
 * THE ONLY PLACE WHERE A SUB-EPISODE TAKES ITS ATTEMPT.
 *
 * Before: `useState<StageSession>(startSession)` in each of the six sub-episodes —
 * six places where the scene counter was reborn on every mount.
 * Now: one point of application. A mutation here disables the mechanic in all six
 * stages at once — as it should, because all six had the hole.
 */
function useStageSession(session: StageSession | undefined): [StageSession, (s: StageSession) => void] {
  return useState<StageSession>(() => session ?? startSession());
}

/**
 * AN HONEST CAVEAT ABOUT THE ORACLE.
 *
 * A statement stronger than the truth once stood here: that the stage cannot be
 * passed by brute force. It cannot be passed with a GUARANTEE, but the "holds /
 * does not hold" feedback is still an ORACLE that answers without limit, and m3
 * has only six placements within the scene budget. This must not be hidden: an
 * unnamed trade-off is exactly the hole. So the screen shows how many checks were
 * MADE, how many variants exist IN TOTAL and what guessing costs.
 */
export function OracleLine({ attempts, variants }: { attempts: number; variants?: number }): JSX.Element {
  const tail = variants !== undefined && Number.isFinite(variants)
    ? ` — расстановок в бюджете сцены всего ${variants}`
    : '';
  return (
    <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
      проверок скрытым грейдером сделано: {attempts}. Здесь их неограниченно — осознанный
      размен: ответ не выбирается из короткого списка, а СЧИТАЕТСЯ по данным, и тупик
      обошёлся бы дороже подбора. Подбор при этом ВОЗМОЖЕН{tail}, но стоит СЦЕНЫ:
      следующая проверка считается на других данных, а промах обнуляет серию. Счётчик на виду.
    </div>
  );
}

/**
 * On-screen line of the "an attempt costs a scene" mechanic (see capstone.ts). The
 * player must see the rule that closes a stage BEFORE starting to click:
 * otherwise a scene change looks like a failure, not like a rule of the game.
 */
export function AttemptLine({ ses }: { ses: StageSession }): JSX.Element {
  if (ses.passed) {
    return (
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6, color: 'var(--good-text)' }}>
        этап сдан: {STAGE_STREAK} верных подряд на разных сценах; попыток всего — {ses.attempts}
      </div>
    );
  }
  return (
    <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
      попытка {ses.attempts + 1} · верных подряд {ses.streak} из {STAGE_STREAK}.
      {/*
        * A statement that the stage "cannot be passed by brute force" used to stand
        * here — STRONGER THAN THE TRUTH. The "right / wrong" feedback is still an
        * oracle, and brute force IS POSSIBLE: a bot with memory needs about 45
        * attempts per stage (statistics on 200 bases, not a proof of impossibility).
        * The honest thing is to name the price, not to promise impossibility.
        */}
      {' '}Сцена меняется после КАЖДОЙ попытки: подбор возможен, но каждая попытка
      стоит сцены — нужно {STAGE_STREAK} верных ответа подряд на РАЗНЫХ данных.
      Ошибка ничего не запирает: она обнуляет серию и даёт новую сцену.
    </div>
  );
}

// ══ 1a. forensics — dashboard audit (the logistics case) ═════════════════════
export function ForensicsStage({ seed, session, onDone }: StageProps & { seed: number }): JSX.Element {
  /*
   * The stage used to be passable by BRUTE FORCE. Removing the block on a wrong
   * answer opened an endless oracle: the seed was hard-coded, the generator is
   * deterministic, there are six variants, so ≤6 clicks closed the stage with a
   * guarantee and no computing. Now the scene is tied to the ATTEMPT NUMBER
   * (sceneSeed), and passing requires STAGE_STREAK correct answers in a row: an
   * already tried metric cannot be crossed out, and one lucky hit does not close the stage.
   */
  const [ses, setSes] = useStageSession(session);
  const [picked, setPicked] = useState<DashMetric | null>(null);
  const [answered, setAnswered] = useState(false);
  // after passing we show the SCENE just solved, not the next one
  const sceneIdx = ses.passed ? Math.max(0, ses.attempts - 1) : ses.attempts;
  const sc = useMemo(() => generateForensics(playerSceneSeed(seed, sceneIdx, ses)), [seed, sceneIdx, ses]);
  const view = useMemo(() => forensicsView(sc), [sc]);
  const done = ses.passed;
  const submit = () => {
    if (!picked || done) return;
    // the salt is created WITH THE ANSWER and saved together with it (see StageSession.salt)
    const next = answerScene(withSalt(ses), gradeForensics(sc, picked).correct);
    setSes(next); setPicked(null); setAnswered(true); onDone(next.passed, next);
  };
  return (
    <div>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>τ={sc.tau.toFixed(3)}; не сходятся: <b>{view.brokenIds.join(', ') || '—'}</b></div>
      <table style={{ width: '100%', fontSize: 13, marginTop: 4 }}>
        <tbody>
          {view.rows.map((row) => (
            <tr key={row.metric}>
              <td style={{ width: 28 }}><input type="radio" name="cap-f" disabled={done} checked={picked === row.metric} onChange={() => setPicked(row.metric)} /></td>
              <td style={{ width: 190 }}>{DASH_LABEL[row.metric]}</td>
              <td style={{ fontFamily: 'monospace' }}>{row.value.toFixed(4)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="go" style={{ marginTop: 8 }} disabled={!picked || done} onClick={submit}>Обвинить метрику</button>
      <AttemptLine ses={ses} />
      {/* the truth is revealed ONLY by passing the stage: otherwise the breakdown becomes a hint for brute force again */}
      {answered && <div className="muted" style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>{stageFeedback(ses, `✅ Верно. Врала: ${DASH_LABEL[sc.injected]}`)}</div>}
    </div>
  );
}

// ══ 1b. forensics — week summary (the clinic case) ═══════════════════════════
const CLINIC_STATION_LABEL: Record<string, string> = {
  TRIAGE: 'Триаж (сортировка)', OSMOTR: 'Осмотр врача', WARD: 'Палата (наблюдение)',
};
export function ClinicForensicsStage({ session, onDone }: StageProps): JSX.Element {
  /*
   * Brute force was even cheaper here: three stations and ONE hard-coded scene — the
   * answer was memorised on the first pass. Now each attempt takes its own
   * PLACEMENT OF RATES (CLINIC_WEEK_VARIANTS), and different placements have
   * different bottlenecks (measured by DES): ρ has to be computed from the shown
   * rows anew every time.
   */
  const [ses, setSes] = useStageSession(session);
  const [picked, setPicked] = useState<string | null>(null);
  const [answered, setAnswered] = useState(false);
  const sceneIdx = ses.passed ? Math.max(0, ses.attempts - 1) : ses.attempts;
  // the week placement is taken round-robin — the cycle is shifted by the learner's salt
  const week: ClinicWeek = useMemo(
    () => generateClinicWeek(playerSceneIndex(sceneIdx, ses, CLINIC_WEEK_VARIANTS.length)), [sceneIdx, ses]);
  const done = ses.passed;
  const submit = () => {
    if (!picked || done) return;
    const next = answerScene(withSalt(ses), gradeClinicForensics(week, picked).correct);
    setSes(next); setPicked(null); setAnswered(true); onDone(next.passed, next);
  };
  return (
    <div>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        окно наблюдения T={week.windowLen.toFixed(0)}; выпуск ≈ {week.throughputHat.toFixed(2)} пациента/ед. времени. Подсказка: ρ = принято·τ̂ / (ставки·T).
      </div>
      <table style={{ width: '100%', fontSize: 13, marginTop: 4 }}>
        <thead><tr className="muted"><td /><td>пост</td><td>ставок</td><td>принято</td><td>ср. сервис τ̂</td></tr></thead>
        <tbody>
          {week.rows.map((r) => (
            <tr key={r.id}>
              <td style={{ width: 28 }}><input type="radio" name="cl-forensics" disabled={done} checked={picked === r.id} onChange={() => setPicked(r.id)} /></td>
              <td style={{ width: 190 }}>{CLINIC_STATION_LABEL[r.id] ?? r.id}</td>
              <td>{r.servers}</td>
              <td style={{ fontFamily: 'monospace' }}>{r.served}</td>
              <td style={{ fontFamily: 'monospace' }}>{r.meanServiceHat.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="go" style={{ marginTop: 8 }} disabled={!picked || done} onClick={submit}>Назвать узкое место</button>
      <AttemptLine ses={ses} />
      {answered && (
        <div className="muted" style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>
          {stageFeedback(ses, `✅ Верно. Узкое место (по суммарному ожиданию, DES): ${CLINIC_STATION_LABEL[week.bottleneck] ?? week.bottleneck}`)}
        </div>
      )}
    </div>
  );
}

// ══ 2. m3 (design from a log) ════════════════════════════════════════════════
export function M3Stage({ task, session, onDone }: StageProps & { task: M3Task }): JSX.Element {
  /*
   * THE ORACLE HERE WAS ENDLESS, AND THAT WAS NOT THE ONLY HOLE. The check seed was
   * hard-coded in scoreM3Design (the scene did not change), and servers cost
   * nothing — so "nine servers everywhere" held the SLO from the FIRST click, and
   * the grader was a "pass" button rather than a brute-force oracle.
   * Fixed by a pair:
   *   · a server BUDGET (task.maxServers) — the SLO must be held with exactly the needed number;
   *   · the SCENE is burnt with the attempt (m3SceneTask): another mean service time
   *     of the stations ⇒ another correct answer ({1,3} → {3,1} → {2,2}, measured in capstone.ts).
   * Passing — STAGE_STREAK correct in a row on DIFFERENT data; a mistake locks nothing.
   */
  const [ses, setSes] = useStageSession(session);
  const [sol, setSol] = useState<Record<string, number>>({});
  const [res, setRes] = useState<{ pass: boolean; p95: number; total: number; budget: number; withinBudget: boolean } | null>(null);
  // after passing we show the SCENE just solved, not the next one
  const sceneIdx = ses.passed ? Math.max(0, ses.attempts - 1) : ses.attempts;
  const scened = useMemo(() => m3SceneTask(task, sceneIdx), [task, sceneIdx]);
  const logSeed = useMemo(() => sceneSeed(M3_DESIGN_SEED, sceneIdx), [sceneIdx]);
  const hints = useMemo(() => logHints(generateM3Log(scened.trueNet, scened.lambda, scened.demandCv, logSeed, 200)), [scened, logSeed]);
  const ids = useMemo(() => trueStationIds(scened), [scened]);
  const budget = scened.maxServers ?? Infinity;
  const done = ses.passed;
  // a new scene means new data: the previous placement belonged to another log
  useEffect(() => { setSol({}); }, [sceneIdx]);
  const submit = () => {
    if (done) return;
    const d = scoreM3Design(sol, scened, sceneSeed(M3_DESIGN_SEED, sceneIdx));
    setRes({ pass: d.pass, p95: d.p95, total: d.total, budget: d.budget, withinBudget: d.withinBudget });
    const next = answerScene(ses, d.pass);
    setSes(next); onDone(next.passed, next);
  };
  const picked = (id: string): number => sol[id] ?? 1;
  const planned = ids.reduce((acc, id) => acc + picked(id), 0);
  return (
    <div>
      <div className="panel" style={{ background: 'var(--warn-wash)', borderColor: 'var(--warn-text)', whiteSpace: 'pre-line', fontSize: 13 }}>{task.narrative}</div>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        λ̂={hints.lambdaHat.toFixed(3)}; SLO p95 ≤ {scened.slo}
        {Number.isFinite(budget) && <> · бюджет постов: не больше {budget} суммарно (сейчас {planned})</>}
      </div>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 4 }}>
        <thead><tr className="muted"><td>станция</td><td>сервис ср̂</td><td>ĈV</td><td>маршруты (доли)</td><td>серверов</td></tr></thead>
        <tbody>
          {hints.stations.map((s) => (
            <tr key={s.id}>
              <td>{s.id}</td><td>{s.meanHat.toFixed(2)}</td><td>{s.cvHat.toFixed(2)}</td>
              <td className="muted" style={{ fontSize: 'var(--t-note)' }}>{s.routing.map((r) => `→${r.to} ${(r.frac * 100).toFixed(0)}%`).join(' · ')}</td>
              <td><input type="number" min={1} disabled={done} value={picked(s.id)} onChange={(e) => setSol((x) => ({ ...x, [s.id]: parseInt(e.target.value) || 1 }))} style={{ width: 56 }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>станции для решения: {ids.join(', ')}</div>
      <button className="go" style={{ marginTop: 8 }} disabled={done} onClick={submit}>Проверить на истинной сети</button>
      <AttemptLine ses={ses} />
      {/* the trade-off is stated openly: the grader is an oracle, the placements within the budget are finite */}
      <OracleLine attempts={ses.attempts} variants={m3BudgetLayouts(scened)} />
      {res && (
        <div className="muted" style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>
          p95={res.p95.toFixed(1)} / SLO {scened.slo} — {res.p95 <= scened.slo ? 'держит ✅' : 'не держит ❌'}
          {Number.isFinite(res.budget) && <> · постов {res.total} / бюджет {res.budget} — {res.withinBudget ? 'в бюджете ✅' : 'перебор мощности ❌'}</>}
        </div>
      )}
    </div>
  );
}

// ══ 3. forecast ══════════════════════════════════════════════════════════════
export function ForecastStage({ task, session, onDone }: StageProps & { task: FTask }): JSX.Element {
  /*
   * The hidden grader used to answer without limit on THE SAME data — the points
   * could be tweaked until pinball dropped below the baseline. That is fitting to a
   * REALISATION, exactly the skill this stage must not teach. Now each attempt
   * gives its own demand realisation (sceneSeed on task.seed), and passing requires
   * STAGE_STREAK wins in a row: a fit to one series does not carry over to the next.
   * Passability is MEASURED, not promised: the "baseline + announced uplifts"
   * player beats the baseline on scenes 0..9 of both cases (see capstone.test.ts).
   */
  const [ses, setSes] = useStageSession(session);
  const sceneIdx = ses.passed ? Math.max(0, ses.attempts - 1) : ses.attempts;
  const scened = useMemo(() => ({ ...task, seed: sceneSeed(task.seed, sceneIdx) }), [task, sceneIdx]);
  const data = useMemo(() => generateFData(scened), [scened]);
  const baseline = useMemo(() => baselineForecast(scened, data.history), [scened, data]);
  const [point, setPoint] = useState<number[]>(() => [...baseline]);
  const [hw, setHw] = useState(8);
  const [res, setRes] = useState<{ pass: boolean; pinball: number; base: number } | null>(null);
  // a new scene means new hint points: the previous numbers belonged to another series
  useEffect(() => { setPoint([...baseline]); }, [baseline]);
  const done = ses.passed;
  const submit = () => {
    if (done) return;
    const sc = scoreF(scened, point, hw, data);
    const next = answerScene(ses, sc.pass);
    setRes({ pass: sc.pass, pinball: sc.pinball, base: sc.pinballBaseline });
    setSes(next); onDone(next.passed, next);
  };
  return (
    <div>
      <div className="panel" style={{ background: 'var(--warn-wash)', borderColor: 'var(--warn-text)', whiteSpace: 'pre-line', fontSize: 13 }}>{task.narrative}</div>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>история (последние 10): {data.history.slice(-10).map((x) => x.toFixed(0)).join(', ')}; период {task.period}</div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {point.map((pt, i) => (
          <div key={i} style={{ textAlign: 'center' }}>
            <div className="muted" style={{ fontSize: 'var(--t-note)' }}>t+{i + 1}</div>
            <input type="number" step="any" disabled={done} value={pt} onChange={(e) => setPoint((arr) => arr.map((x, j) => (j === i ? parseFloat(e.target.value) || 0 : x)))} style={{ width: 54 }} />
          </div>
        ))}
      </div>
      <div className="row" style={{ marginTop: 8, gap: 6, alignItems: 'center' }}>
        <span className="muted">интервал ±</span>
        <input type="number" step="any" disabled={done} value={hw} onChange={(e) => setHw(parseFloat(e.target.value) || 0)} style={{ width: 56 }} />
        <button className="go" disabled={done} onClick={submit}>Сдать прогноз</button>
      </div>
      <AttemptLine ses={ses} />
      {res && <div className="muted" style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>pinball {res.pinball.toFixed(2)} vs бейслайн {res.base.toFixed(2)} — {res.pass ? 'бьёт ✅' : 'не бьёт ❌'}</div>}
    </div>
  );
}

// ══ 4. m5 (capacity plan; with task.cheap — an irreversible technology choice) ══
export function M5Stage({ task, session, onDone }: StageProps & { task: M5Task }): JSX.Element {
  /*
   * submitM5Stage used to take no seed at all, and PASS depended ONLY on the SLO —
   * capacity cost nothing at submission. "Hire the maximum at every stage" passed
   * from the first click (measured: cost 221 versus 96 for the solver, both
   * "passed"). Fixed by a pair:
   *   · a cost BUDGET (task.costSlack) — extra capacity now costs the pass;
   *   · the SCENE is burnt with the attempt (m5SceneTask): its own demand profile ⇒
   *     its own hiring moment, and the scene seed also moves the DES verification replications.
   */
  const [ses, setSes] = useStageSession(session);
  const [dec, setDec] = useState<M5Decision[]>(() => task.stages.map(() => ({ hire: 0, fire: 0 })));
  const [res, setRes] = useState<{ sub: M5Submission; solverCost: number } | null>(null);
  const sceneIdx = ses.passed ? Math.max(0, ses.attempts - 1) : ses.attempts;
  const scened = useMemo(() => m5SceneTask(task, sceneIdx), [task, sceneIdx]);
  const budget = useMemo(() => m5CostBudget(scened), [scened]);
  const done = ses.passed;
  // a new scene means a new demand profile: the previous plan belonged to another peak
  useEffect(() => { setDec(task.stages.map(() => ({ hire: 0, fire: 0 }))); }, [sceneIdx, task]);
  const setHire = (i: number, v: number) => setDec((d) => d.map((x, j) => (j === i ? { ...x, hire: v } : x)));
  const setFire = (i: number, v: number) => setDec((d) => d.map((x, j) => (j === i ? { ...x, fire: v } : x)));
  const setTech = (t: 'flex' | 'cheap') => setDec((d) => d.map((x, j) => (j === 0 ? { ...x, tech: t } : x)));
  const submit = () => {
    if (done) return;
    // the "(DES)" button used to compute ONLY the analytic proxy.
    // Now PASS = proxy pre-filter AND cost budget AND DES verification.
    const sub = submitM5Stage(scened, dec, sceneSeed(M5_SCENE_SEED, sceneIdx));
    const solver = solveM5(scened);
    setRes({ sub, solverCost: solver.trajectory.totalCost });
    const next = answerScene(ses, sub.pass);
    setSes(next); onDone(next.passed, next);
  };
  const fmtP95 = (p: number): string => (Number.isFinite(p) ? p.toFixed(2) : '∞');
  return (
    <div>
      {task.narrative && (
        <div className="panel" style={{ background: 'var(--warn-wash)', borderColor: 'var(--warn-text)', whiteSpace: 'pre-line', fontSize: 13 }}>{task.narrative}</div>
      )}
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>старт мощность {task.initialCapacity}, лаг найма {task.hireLag} этап; μ={task.serviceMean}. Найм приходит через лаг; увольнение — сразу.</div>
      {task.cheap && (
        <div className="row" style={{ gap: 12, marginTop: 6, fontSize: 13, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600 }}>Технология (необратимо, выбор на 1-м этапе):</span>
          <label className="row" style={{ gap: 4 }}>
            <input type="radio" name="cap-tech" disabled={done} checked={dec[0]?.tech !== 'cheap'} onChange={() => setTech('flex')} />
            свой штат ({task.flex.costPerStage}/мощн, потолок {task.flex.maxCapacity})
          </label>
          <label className="row" style={{ gap: 4 }}>
            <input type="radio" name="cap-tech" disabled={done} checked={dec[0]?.tech === 'cheap'} onChange={() => setTech('cheap')} />
            аутсорс ({task.cheap.costPerStage}/мощн, потолок {task.cheap.maxCapacity})
          </label>
        </div>
      )}
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>бюджет стоимости сцены: не дороже {Number.isFinite(budget) ? budget : '∞'} (план солвера + допуск)</div>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', marginTop: 4 }}>
        <thead><tr className="muted"><td>этап</td><td>λ</td><td>SLO p95</td><td>нанять</td><td>уволить</td></tr></thead>
        <tbody>
          {scened.stages.map((s, i) => (
            <tr key={i}>
              <td>{i + 1}</td><td>{s.lambda}</td><td>{s.slo}</td>
              <td><input type="number" min={0} max={task.maxHirePerStage} disabled={done} value={dec[i]!.hire} onChange={(e) => setHire(i, parseInt(e.target.value) || 0)} style={{ width: 52 }} /></td>
              <td><input type="number" min={0} disabled={done} value={dec[i]!.fire} onChange={(e) => setFire(i, parseInt(e.target.value) || 0)} style={{ width: 52 }} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="go" style={{ marginTop: 8 }} disabled={done} onClick={submit}>Проверить траекторию (прокси M/M/c → DES)</button>
      <AttemptLine ses={ses} />
      {/* the same trade-off as in m3: the plans within the budget cannot be counted here, but the oracle is named */}
      <OracleLine attempts={ses.attempts} />
      {res && (
        <div className="muted" style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>
          <div>прокси M/M/c (p95≈3·W) по этапам: [{res.sub.proxy.stages.map((s) => fmtP95(s.p95)).join(', ')}] — {res.sub.proxy.feasible ? 'предфильтр пройден' : 'нарушен ❌ (DES не запускался)'}</div>
          {res.sub.des && (
            <div>DES-верификация (R=5) по этапам: [{res.sub.des.map((s) => fmtP95(s.p95)).join(', ')}] — {res.sub.des.every((s) => s.pass) ? 'подтверждено' : 'нарушен ❌'}</div>
          )}
          <div>стоимость плана {res.sub.proxy.totalCost} / бюджет {Number.isFinite(res.sub.budget) ? res.sub.budget : '∞'} (солвер {res.solverCost}) — {res.sub.withinBudget ? 'в бюджете ✅' : 'перебор мощности ❌'}</div>
          <div>итог: этап {res.sub.pass ? 'сдан ✅ (SLO прокси И DES, и в бюджете)' : 'не сдан ❌'}</div>
        </div>
      )}
    </div>
  );
}

// ══ 5. defense (spot-the-error + the case's hidden shock) ════════════════════
export function DefenseStage({ seed, m5Task, shocks, session, onDone }: StageProps & { seed: number; m5Task: M5Task; shocks: readonly CapShock[] }): JSX.Element {
  /*
   * The statement used to change with the scene BUT THE SHOCK ANSWER DID NOT.
   * The shock derived from the unchanged m5Task and one hard-coded (stage,
   * multiplier) pair, so the boolean answer was THE SAME on all scenes: half of the
   * task was closed from memory. Now every scene has ITS OWN demand profile AND its
   * own shock, and the outcomes ALTERNATE (measured in capstone.ts /
   * capstone-clinic.ts): a player who always presses one button NEVER gets a streak.
   */
  const [ses, setSes] = useStageSession(session);
  const sceneIdx = ses.passed ? Math.max(0, ses.attempts - 1) : ses.attempts;
  const sc = useMemo(() => generateSpot(playerSceneSeed(seed, sceneIdx, ses)), [seed, sceneIdx, ses]);
  // the shock cycle is shifted by the salt too: otherwise the shock answer could be read from the parity of the scene number
  const shock = useMemo(() => capShock(shocks, playerSceneIndex(sceneIdx, ses, shocks.length)), [shocks, sceneIdx, ses]);
  // hidden shock: demand at stage shock.stageIdx is higher by shock.factor — does the OPTIMAL plan hold?
  const shockRes = useMemo(() => {
    const base = m5SceneTask(m5Task, sceneIdx); // each scene has its own demand profile
    const shocked = { ...base, stages: base.stages.map((st, i) => (i === shock.stageIdx ? { ...st, lambda: st.lambda * shock.factor } : st)) };
    const solved = solveM5(base); // the plan computed WITHOUT the shock
    return { holds: runTrajectory(shocked, solved.decisions).feasible };
  }, [m5Task, shock, sceneIdx]);
  const [picked, setPicked] = useState<WsStep | null>(null);
  const [shockAns, setShockAns] = useState<boolean | null>(null);
  const [answered, setAnswered] = useState(false);
  const done = ses.passed;
  const submit = () => {
    if (!picked || shockAns === null || done) return;
    const ok = gradeSpot(sc, picked).correct && shockAns === shockRes.holds;
    const next = answerScene(withSalt(ses), ok);
    setSes(next); setPicked(null); setShockAns(null); setAnswered(true); onDone(next.passed, next);
  };
  return (
    <div>
      <div style={{ fontSize: 13, fontWeight: 600 }}>a) Ведомость аналитика (λ={sc.lambda.toFixed(2)}, μ={sc.mu.toFixed(2)}, c={sc.c}, CV={sc.cv.toFixed(2)}) — найди сломанный шаг:</div>
      <table style={{ width: '100%', fontSize: 13, marginTop: 4 }}>
        <tbody>
          {WS_STEPS.map((st) => (
            <tr key={st}>
              <td style={{ width: 28 }}><input type="radio" name="cap-def" disabled={done} checked={picked === st} onChange={() => setPicked(st)} /></td>
              <td style={{ width: 190 }}>{WS_LABEL[st]}</td>
              <td style={{ fontFamily: 'monospace' }}>{sc.shown[st].toFixed(4)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 10 }}>{shockQuestion(shock)}</div>
      <div className="row" style={{ gap: 12, marginTop: 4 }}>
        <label className="row" style={{ gap: 4 }}><input type="radio" name="cap-shock" disabled={done} checked={shockAns === true} onChange={() => setShockAns(true)} /> Да, устоит</label>
        <label className="row" style={{ gap: 4 }}><input type="radio" name="cap-shock" disabled={done} checked={shockAns === false} onChange={() => setShockAns(false)} /> Нет, сорвёт SLO</label>
      </div>
      <button className="go" style={{ marginTop: 8 }} disabled={picked === null || shockAns === null || done} onClick={submit}>Сдать защиту</button>
      <AttemptLine ses={ses} />
      {/* the truth (the broken step and the shock outcome) is revealed only by PASSING the stage */}
      {answered && (
        <div className="muted" style={{ marginTop: 6, fontSize: 'var(--t-note)' }}>
          {stageFeedback(ses, `✅ Верно. Сломан: ${WS_LABEL[sc.injected]}; шок: план ${shockRes.holds ? 'УСТОЯЛ' : 'СОРВАН'}`)}
        </div>
      )}
    </div>
  );
}
