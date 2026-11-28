import { create } from 'zustand';
import { DEFAULT_VIEW } from './screens-meta.js';
import { CURATED, PREDICT_TASKS, ESTIMATE_TASKS, type Task, type Config, type Problem } from '@ops/tasks';
import { fullConfig, problemsOfBlock, instantiateProblem } from '@ops/solver';
import { gradeGate, gateNeeded, type GateAnswer, type GateResult } from './logic/gate.js';
import {
  generateEstimateSample, checkEstimates,
  type EstimateSample, type EstimateTruth, type EstimateWorksheet, type EstimateCheck, type EstimateParam,
} from './logic/estimate.js';
import { estimateUnlocked } from './logic/mastery.js';
import { SyncRunner, type SimRunner } from './logic/runner.js';
import { summarize, type RunSummary } from './logic/summary.js';
import { gradeDiagnosis, diagnosisTruth, type Cause, type Diagnosis, type DiagnosisGrade } from './logic/diagnosis.js';
import { gradeEpisode, type Journal } from './logic/grade.js';
import { VISIBLE, HIDDEN, PREDICT } from './logic/profiles.js';
import { contextFromTask, type RunContext } from './logic/run-context.js';
import { masteryGate } from './logic/mastery.js';
import { principleProfile } from './logic/profile.js';
import { buildExplainInput, fallbackReview } from './logic/explain-input.js';
import { fetchExplain, fetchGenerate } from './logic/llm-client.js';
import {
  analyticTruth, checkWorksheet, PREDICT_STEPS,
  type Worksheet, type WorksheetCheck, type AnalyticTruth, type PredictStep,
} from './logic/predict.js';
import { saveConfig, loadConfig, addJournal, upsertJournalByTaskId, listJournal, type JournalEntry } from './db.js';

const EMPTY_WORKSHEET: Worksheet = { rho: 0, wq: 0, ct: 0, l: 0, p95: 0 };

/** Recording points per task run — as in the Constructor (SANDBOX_TELEMETRY_POINTS). */
export const TRAINER_TELEMETRY_POINTS = 100;

export type Phase = 'build' | 'diagnosing' | 'passed';

/**
 * Pool mechanics whose outcomes are written to the journal. The list is a type because
 * an inline union already diverged from the actual set of mechanics: adding a mechanic
 * and forgetting the journal means losing its results silently.
 */
export type PoolMechanic =
  | 'spot' | 'calibration' | 'forensics' | 'sensitivity' | 'chain' | 'funnel'
  | 'service' | 'optics' | 'abtest';

/** App sections. One list — so that navigation and the store do not diverge. */
export type View =
  | 'today' | 'trainer' | 'gates' | 'm3' | 'f' | 'm5'
  | 'gloss' | 'pool' | 'capstone' | 'sandbox' | 'import' | 'designer' | 'learn';

/** The key of the hints switch. A screen setting, not progress — localStorage. */
const HINTS_KEY = 'ui.hints';
/** Owner decision: the "Expert" mode — λ/τ/cv on the canvas; by default — words. A screen setting. */
const EXPERT_KEY = 'ui.expert';
/** The key of the open tab: a reload used to throw the person out of work onto the "Today" screen. */
const VIEW_KEY = 'ui.view';
/**
 * All `View` values. `satisfies Record<View, true>` keeps the list complete:
 * a new view forgotten here does not compile — while earlier it silently turned
 * into "Today" on reload.
 */
const VIEW_SET = {
  today: true, trainer: true, gates: true, m3: true, f: true, m5: true,
  gloss: true, pool: true, capstone: true, sandbox: true, import: true, designer: true, learn: true,
} as const satisfies Record<View, true>;
const VIEWS: readonly View[] = Object.keys(VIEW_SET) as View[];

/** Garbage and records of earlier versions → the default work window, not emptiness. */
export function sanitizeView(raw: string | null | undefined): View {
  // the obsolete "trainer" opened the Constructor, but neither the header nor the menu
  // showed where the person was — map it to the Constructor itself
  if (raw === 'trainer') return 'sandbox';
  return raw != null && (VIEWS as readonly string[]).includes(raw) ? (raw as View) : DEFAULT_VIEW;
}

function readView(): View {
  try { return sanitizeView(localStorage.getItem(VIEW_KEY)); } catch { return DEFAULT_VIEW; }
}

/** Hints are on by default: a newcomer sees explanations, an experienced user turns them off. */
function readHints(): boolean {
  try { return localStorage.getItem(HINTS_KEY) !== 'off'; } catch { return true; }
}

function readExpert(): boolean {
  try { return localStorage.getItem(EXPERT_KEY) === 'on'; } catch { return false; }
}

interface StoreState {
  runner: SimRunner;
  tasks: Task[];
  task: Task | null;
  config: Config;
  phase: Phase;
  running: boolean;
  visible: RunSummary | null;
  hidden: RunSummary | null;
  /** the shared analysis context: recording, charts, money — the same as in the Constructor */
  runContext: RunContext | null;
  /** the recording frame; null — totals, not a moment */
  frame: number | null;
  setFrame: (i: number | null) => void;
  selectedNode: string | null;
  lastDiagnosis: DiagnosisGrade | null;
  fails: number;
  anyWrongDiagnosis: boolean;
  message: string;
  journalEntries: JournalEntry[];
  review: string;
  reviewLoading: boolean;
  generating: boolean;
  persist: boolean; // false in tests (without Dexie)

  // predict mode
  worksheet: Worksheet;
  predictCheck: WorksheetCheck | null;
  predictTruth: AnalyticTruth | null;
  runsUsed: number;
  practiceOnly: boolean;

  // theory gates
  view: View;
  /**
   * The Reference card opened from the diagram window (a waiting cause, a linkage/people mechanism,
   * a run outcome), and the view to return to. Neither progress nor a setting — not written to localStorage.
   */
  refFocus: string | null;
  refReturn: View | null;
  /**
   * Entering the Designer clears the node selection (the summary comes first), and "← back"
   * from a card threw the person out of context. The flag means "returned by back": one entry without clearing the selection.
   */
  refBack: boolean;
  /**
   * ON-SCREEN HINTS. The owner: "the hints are very useful, but once I understand
   * how it works, they get in the way". So explanations are a separate LAYER that
   * is turned off as a whole, not cut out of the product. Only EXPLANATIONS are turned off
   * (the `hint` class); warnings, errors and caveats to a verdict always
   * stay — they are not hints but part of the honesty of a number.
   */
  hints: boolean;
  /** the "Expert" mode: formulas and notation on the canvas instead of words */
  expert: boolean;
  gateBlock: string | null;
  gateAnswers: Record<string, GateAnswer>;
  gateResult: GateResult | null;
  /**
   * Instances of the block's problems (parametrisation): the numbers are chosen by seed, the reference is recomputed
   * by the oracle. They are kept IN THE STORE because the panel and the grading MUST look at ONE
   * instance — otherwise the player solves one set of numbers and is graded on another.
   */
  gateProblems: Problem[];
  /** the seed of the current variant (written to the journal → the walkthrough is reproducible) */
  gateSeed: number;

  // estimate mode
  estimateSample: EstimateSample | null;
  estimateTruth: EstimateTruth | null;
  estimateWorksheet: EstimateWorksheet;
  estimateCheck: EstimateCheck | null;

  setRunner: (r: SimRunner) => void;
  setPersist: (p: boolean) => void;
  init: () => Promise<void>;
  t2Unlocked: () => boolean;
  selectTask: (id: string) => Promise<void>;
  generateTask: () => Promise<void>;
  setServers: (id: string, n: number) => void;
  setBuffer: (id: string, n: number) => void;
  selectNode: (id: string | null) => void;
  runVisible: () => Promise<void>;
  submitDiagnosis: (cause: Cause) => void;
  submitHidden: () => Promise<void>;
  canEdit: () => boolean;
  canSubmit: () => boolean;

  // predict mode
  isPredict: () => boolean;
  runBudget: () => number;
  setWorksheetField: (step: PredictStep, value: number) => void;
  togglePractice: () => void;
  runPractice: () => Promise<void>;
  submitPrediction: () => Promise<void>;

  // theory gates
  setView: (v: View) => void;
  /** opens the Reference on card `id` (remembering where from) */
  openRef: (id: string) => void;
  /** clears the card focus; `back` — return to where it was opened from */
  closeRef: (back?: boolean) => void;
  toggleHints: () => void;
  toggleExpert: () => void;
  selectGateBlock: (block: string | null, seed?: number) => void;
  regenerateGate: () => void;
  setGateAnswer: (id: string, ans: GateAnswer) => void;
  submitGate: () => Promise<void>;

  // M3
  recordM3: (taskId: string, fitPass: boolean, designPass: boolean) => Promise<void>;
  // F mode
  recordF: (taskId: string, beatsBaseline: boolean) => Promise<void>;
  // M5
  recordM5: (taskId: string, feasible: boolean, beatsSolverCost: boolean) => Promise<void>;
  // the pool of mechanics
  recordPool: (mechanic: PoolMechanic, pass: boolean, extra?: Record<string, unknown>) => Promise<void>;
  // the capstone
  recordCapstone: (stageId: string, kind: string, mLevel: 1 | 2 | 3 | 4 | 5, pass: boolean) => Promise<void>;

  // estimate mode
  isEstimate: () => boolean;
  estimateUnlockedNow: () => boolean;
  setEstimateField: (param: EstimateParam, value: number) => void;
  submitEstimate: () => Promise<void>;
}

const EMPTY_ESTIMATE: EstimateWorksheet = { lambda: 0, mu: 0, cv: 0, rho: 0 };

export const useStore = create<StoreState>((set, get) => ({
  runner: new SyncRunner(),
  tasks: [...CURATED, ...PREDICT_TASKS, ...ESTIMATE_TASKS],
  task: null,
  config: { servers: {}, buffer: {} },
  phase: 'build',
  running: false,
  visible: null,
  hidden: null,
  runContext: null,
  frame: null,
  selectedNode: null,
  lastDiagnosis: null,
  fails: 0,
  anyWrongDiagnosis: false,
  message: '',
  journalEntries: [],
  review: '',
  reviewLoading: false,
  generating: false,
  persist: true,

  worksheet: EMPTY_WORKSHEET,
  predictCheck: null,
  predictTruth: null,
  runsUsed: 0,
  practiceOnly: false,

  view: readView(),
  refFocus: null,
  refReturn: null,
  refBack: false,
  hints: readHints(),
  expert: readExpert(),
  gateBlock: null,
  gateAnswers: {},
  gateResult: null,
  gateProblems: [],
  gateSeed: 0,

  estimateSample: null,
  estimateTruth: null,
  estimateWorksheet: EMPTY_ESTIMATE,
  estimateCheck: null,

  setRunner: (r) => set({ runner: r }),
  setPersist: (p) => set({ persist: p }),
  t2Unlocked: () => masteryGate(get().journalEntries).t2Unlocked,

  init: async () => {
    if (get().persist) {
      try {
        set({ journalEntries: await listJournal() });
      } catch {
        /* no IndexedDB (test) */
      }
    }
    if (!get().task && CURATED[0]) await get().selectTask(CURATED[0].id);
  },

  selectTask: async (id) => {
    // the task must not change during a run or an unclosed diagnosis
    // (otherwise a stale result lands in the new task / the lock is bypassed)
    if (get().running || get().phase === 'diagnosing') return;
    const task = get().tasks.find((t) => t.id === id) ?? null;
    if (!task) return;
    // mastery gate: T2 is closed until 3 T1 tasks covering the tags are passed
    if (task.tier === 2 && !get().t2Unlocked()) {
      const m = masteryGate(get().journalEntries);
      set({ message: `🔒 T2 закрыт: ${m.missing.join(', ')}` });
      return;
    }
    // the "block → mode" link: estimate is closed until the "statistics" gate block is passed
    if (task.mode === 'estimate' && !estimateUnlocked(get().journalEntries)) {
      set({ message: '🔒 Estimate закрыт: сдай gate-блок «statistics» (вкладка Gates)' });
      return;
    }
    let config = fullConfig(task);
    if (get().persist) {
      try {
        const saved = await loadConfig(id);
        if (saved) config = { servers: { ...config.servers, ...saved.servers }, buffer: { ...config.buffer, ...saved.buffer } };
      } catch {
        /* ignore */
      }
    }
    // estimate: generate a HIDDEN sample (the truth is in estimateTruth, the UI does not show it)
    let estimateSample: EstimateSample | null = null;
    let estimateTruth: EstimateTruth | null = null;
    if (task.mode === 'estimate') {
      // seed 2 is a representative sample: a correct player passes the GRADED λ/μ/ρ (their
      // z·SE band is honestly calibrated to ~95%, a coverage test over N seeds). ĈV is NOT graded
      // (a heavy tail → SE gives 95% by no formula) — it is shown as informational.
      const gen = generateEstimateSample(task, config, 2, 50);
      estimateSample = gen.sample;
      estimateTruth = gen.truth;
    }
    set({
      task,
      config,
      phase: 'build',
      visible: null,
      hidden: null,
      // the analysis context was not reset on a task change, and the panels
      // (recording, charts, money, the export header with a foreign source) kept
      // showing the PREVIOUS task — their render condition does not require visible
      runContext: null,
      frame: null,
      selectedNode: null,
      lastDiagnosis: null,
      fails: 0,
      anyWrongDiagnosis: false,
      review: '',
      worksheet: EMPTY_WORKSHEET,
      predictCheck: null,
      predictTruth: null,
      runsUsed: 0,
      practiceOnly: false,
      estimateSample,
      estimateTruth,
      estimateWorksheet: EMPTY_ESTIMATE,
      estimateCheck: null,
      message: task.mode === 'predict'
        ? `🔮 Predict: ${task.title}. Заполни worksheet и сдай прогноз.`
        : task.mode === 'estimate'
          ? `📊 Estimate: ${task.title}. Оцени λ̂/μ̂/ĈV/ρ̂ по выборке.`
          : `Задача: ${task.title}`,
    });
  },

  generateTask: async () => {
    if (get().generating) return;
    set({ generating: true, message: '🎲 Генерирую задачу (LLM → solver-фильтр)…' });
    try {
      // weak principles from the profile → the generator targets them
      const prof = principleProfile(get().journalEntries);
      const weak = prof.filter((p) => p.fails >= p.passes).map((p) => p.tag).slice(0, 3);
      const task = await fetchGenerate({ tier: 1, weakPrinciples: weak.length ? weak : ['kingman'] });
      if (!task) {
        set({ message: '⚠ LLM недоступен или генерация отбракована — играем curated.' });
        return;
      }
      const tasks = [task, ...get().tasks.filter((t) => t.id !== task.id)];
      set({ tasks });
      await get().selectTask(task.id);
      set({ message: `✨ Сгенерирована: ${task.title}` });
    } finally {
      set({ generating: false });
    }
  },

  setServers: (id, n) => {
    const { task, config } = get();
    // an edit DURING a run created a race — the store cleared the result,
    // while the finished run put in a context built from the OLD configuration
    if (get().phase !== 'build' || get().running || !task) return;
    const st = task.stations.find((s) => s.id === id);
    if (!st) return;
    const v = Math.max(st.servers.min, Math.min(st.servers.max, n));
    const next: Config = { servers: { ...config.servers, [id]: v }, buffer: { ...config.buffer } };
    // any edit invalidates the previous run: "Submit" requires a fresh visible
    set({ config: next, visible: null, hidden: null, runContext: null, frame: null });
    if (get().persist && task) void saveConfig(task.id, next);
  },

  setBuffer: (id, n) => {
    const { task, config } = get();
    if (get().phase !== 'build' || get().running || !task) return;
    const st = task.stations.find((s) => s.id === id);
    if (!st?.buffer) return;
    const v = Math.max(st.buffer.min, Math.min(st.buffer.max, n));
    const next: Config = { servers: { ...config.servers }, buffer: { ...config.buffer, [id]: v } };
    set({ config: next, visible: null, hidden: null, runContext: null, frame: null });
    if (get().persist && task) void saveConfig(task.id, next);
  },

  selectNode: (id) => set({ selectedNode: id }),

  setFrame: (i) => {
    const tl = get().runContext?.timeline;
    if (i === null || !tl || tl.length === 0) {
      set({ frame: null });
      return;
    }
    set({ frame: Math.max(0, Math.min(tl.length - 1, Math.trunc(i))) });
  },

  runVisible: async () => {
    const { task, config, runner } = get();
    if (!task || get().running || get().phase === 'diagnosing') return;
    set({ running: true, message: 'Прогон (visible)…' });
    try {
      // telemetry is on here too: without it the task analysis has neither the congestion
      // recording nor charts — those tools lived only in the Constructor
      const bucket = (VISIBLE.horizon - VISIBLE.warmup) / TRAINER_TELEMETRY_POINTS;
      const results = await runner.run({ task, config, opts: { ...VISIBLE, telemetry: { bucket } } });
      const summary = summarize(task, config, results, 'visible');
      const ctx = contextFromTask(task, config, results, {
        seed: VISIBLE.seed, warmup: VISIBLE.warmup, horizon: VISIBLE.horizon, telemetryBucket: bucket, kind: 'visible',
      });
      if (summary.pass) {
        set({ visible: summary, runContext: ctx, frame: null, phase: 'build', message: '✅ visible пройден — можно «Сдать»' });
      } else {
        set({
          visible: summary,
          runContext: ctx,
          frame: null,
          phase: 'diagnosing',
          fails: get().fails + 1,
          selectedNode: summary.bottleneck,
          message: '❌ не прошёл. Поставь диагноз (узел + причина), затем правь.',
        });
      }
    } catch (e) {
      set({ message: `Ошибка прогона: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  submitDiagnosis: (cause) => {
    const { task, visible, selectedNode } = get();
    if (!task || !visible || !selectedNode || get().phase !== 'diagnosing') return;
    const d: Diagnosis = { nodeId: selectedNode, cause };
    const grade = gradeDiagnosis(d, visible, task);
    set({
      lastDiagnosis: grade,
      anyWrongDiagnosis: get().anyWrongDiagnosis || !grade.correct,
      phase: 'build',
      message: grade.correct
        ? '🎯 диагноз верен. Теперь правь конфигурацию.'
        : `🔍 диагноз неверен. Истина: ${diagnosisTruth(grade)}. Правь и пробуй.`,
    });
  },

  submitHidden: async () => {
    const { task, config, runner } = get();
    if (!task || get().running || !get().visible?.pass) return;
    set({ running: true, message: `Сдаю на hidden-сидах (R=${HIDDEN.R}, джиттер λ)…` });
    try {
      const results = await runner.run({ task, config, opts: HIDDEN });
      const summary = summarize(task, config, results, 'hidden');
      const journal: Journal = gradeEpisode({
        fails: get().fails,
        hiddenPass: summary.pass,
        anyWrongDiagnosis: get().anyWrongDiagnosis,
      });
      const entry: JournalEntry = {
        taskId: task.id,
        tier: task.tier,
        principleTags: task.principleTags,
        journal,
        passed: summary.pass,
        cost: summary.cost,
        passRate: summary.passRate,
        fails: get().fails,
        diagnosisCorrect: !get().anyWrongDiagnosis,
        ts: Date.now(),
      };

      // the analysis through an LLM (fire-and-forget, with a fallback to engine facts).
      // The task id is captured: a slow answer must not land in another task.
      const dg = get().lastDiagnosis;
      const genId = task.id;
      set({ reviewLoading: true, review: '' });
      void (async () => {
        const input = buildExplainInput(task, config, summary, dg);
        const text = await fetchExplain(input);
        if (get().task?.id !== genId) return; // the task changed — ignore
        set({ review: text ?? fallbackReview(input), reviewLoading: false });
      })();
      if (summary.pass) {
        set({ hidden: summary, phase: 'passed', message: `🏁 Сдано! Журнал: ${journal}` });
      } else {
        // a hidden fail is journalled TOO (otherwise the 🔴 branch is dead). The lesson in variability:
        // visible passed on its seeds, hidden (λ jitter) did not.
        set({
          hidden: summary,
          message: `⚠ visible прошёл, hidden — нет (pass_rate ${(summary.passRate * 100).toFixed(0)}%). Журнал: ${journal}. Урок про вариабельность.`,
        });
      }
      if (get().persist) {
        try {
          await addJournal(entry);
          set({ journalEntries: await listJournal() });
        } catch {
          /* ignore */
        }
      }
    } catch (e) {
      set({ message: `Ошибка сдачи: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  canEdit: () => get().phase === 'build',
  canSubmit: () => !!get().visible?.pass && get().phase !== 'diagnosing' && !get().running,

  // ── predict mode ────────────────────────────────────────────────
  isPredict: () => get().task?.mode === 'predict',
  runBudget: () => get().task?.runBudget ?? 3,

  setWorksheetField: (step, value) => {
    // editing the forecast resets the previous step-check result (so as not to confuse the player)
    set({ worksheet: { ...get().worksheet, [step]: value }, predictCheck: null });
  },

  togglePractice: () => set({ practiceOnly: !get().practiceOnly }),

  // A practice run: shows numbers but does NOT write the journal/mastery (practice_only).
  runPractice: async () => {
    const { task, config, runner } = get();
    if (!task || get().running || !get().practiceOnly) return;
    set({ running: true, message: 'Практический прогон (в журнал не идёт)…' });
    try {
      const results = await runner.run({ task, config, opts: VISIBLE });
      const summary = summarize(task, config, results, 'visible');
      set({
        visible: summary,
        // a practice run goes without telemetry — the recording from the previous one must not be shown
        runContext: null,
        frame: null,
        runsUsed: get().runsUsed + 1,
        message: `👁 Практика: p95=${summary.p95.toFixed(1)}. Прогноз не оценён (practice-only).`,
      });
    } catch (e) {
      set({ message: `Ошибка прогона: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  // Submit the forecast: a DES run → the reference (analytics ρ/Wq/CT/L + p95 from DES) → the step check.
  // Writes the predict journal (mode:'predict') unless it is practice-only.
  submitPrediction: async () => {
    const { task, config, runner } = get();
    if (!task || get().running || task.mode !== 'predict') return;
    set({ running: true, message: 'Сдаю прогноз (DES + аналитика-эталон)…' });
    try {
      // the PREDICT seed ≠ VISIBLE (practice): p95 cannot be copied from the practice run
      const results = await runner.run({ task, config, opts: PREDICT });
      const summary = summarize(task, config, results, 'visible');
      const truth = analyticTruth(task, config);
      const check = checkWorksheet(get().worksheet, truth, summary.p95, summary.p95Sd);
      const runsUsed = get().runsUsed + 1;
      set({
        visible: summary,
        // the forecast submission is computed on ITS OWN seed — the recording from visible is not about it
        runContext: null,
        frame: null,
        predictCheck: check,
        predictTruth: truth,
        runsUsed,
        message: check.firstDivergent
          ? `${check.grade} Первый разрыв: ${PREDICT_STEPS.indexOf(check.firstDivergent) + 1}-й шаг (${check.firstDivergent}). Ниже — где разошлось.`
          : `${check.grade} Прогноз точен по всем шагам!`,
      });
      if (get().persist) {
        const entry: JournalEntry = {
          taskId: task.id,
          tier: task.tier,
          principleTags: task.principleTags,
          journal: check.grade,
          passed: check.firstDivergent === null,
          cost: summary.cost,
          passRate: summary.passRate,
          fails: 0,
          diagnosisCorrect: true,
          ts: Date.now(),
          mode: 'predict',
          predictFirstDivergent: check.firstDivergent,
        };
        try {
          await addJournal(entry);
          set({ journalEntries: await listJournal() });
        } catch {
          /* no IndexedDB (test) */
        }
      }
    } catch (e) {
      set({ message: `Ошибка сдачи прогноза: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  // ── theory gates ─────────────────────────────────────────────────
  setView: (v) => {
    // the "returned by back" flag lives until the next navigation (the entry effect only reads it —
    // in StrictMode an effect runs twice, and clearing the flag in it would reset the selection on the second run)
    // leaving for anything but the Reference clears the card focus — otherwise "opened from the diagram window" and "← back"
    // surfaced in Learning and at the next entry into the Reference, long after leaving the diagram
    set({ view: v, refBack: false, ...(v !== 'gloss' ? { refFocus: null, refReturn: null } : {}) });
    // where the person worked is part of the session, not progress: localStorage
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* no localStorage */ }
  },
  openRef: (id) => {
    const from = get().view;
    // a repeated move inside the Reference does not overwrite where the person came from
    get().setView('gloss');
    set({ refFocus: id, refReturn: from === 'gloss' ? get().refReturn : from });
  },
  closeRef: (back = false) => {
    const ret = get().refReturn;
    set({ refFocus: null, refReturn: null });
    if (back && ret !== null) { get().setView(ret); set({ refBack: true }); }
  },
  toggleExpert: () => {
    const next = !get().expert;
    set({ expert: next });
    try { localStorage.setItem(EXPERT_KEY, next ? 'on' : 'off'); } catch { /* no localStorage */ }
  },
  toggleHints: () => {
    const next = !get().hints;
    set({ hints: next });
    try { localStorage.setItem(HINTS_KEY, next ? 'on' : 'off'); } catch { /* no localStorage */ }
  },
  selectGateBlock: (block, seed) => {
    if (!block) {
      set({ gateBlock: null, gateAnswers: {}, gateResult: null, gateProblems: [], gateSeed: 0 });
      return;
    }
    // a new entry into the block = a new variant of numbers (replayability)
    const s = seed ?? Math.floor(Math.random() * 1e9);
    const problems = problemsOfBlock(block).map((t) => instantiateProblem(t, s).problem);
    set({ gateBlock: block, gateAnswers: {}, gateResult: null, gateProblems: problems, gateSeed: s });
  },

  /** "Another variant" — the same problems, new numbers. Answers are reset. */
  regenerateGate: () => {
    const block = get().gateBlock;
    if (!block) return;
    get().selectGateBlock(block);
    set({ message: '🎲 Новый вариант чисел — задачи те же, ответы другие.' });
  },

  setGateAnswer: (id, ans) => {
    // editing an answer resets the previous result (so as not to confuse the player)
    set({ gateAnswers: { ...get().gateAnswers, [id]: ans }, gateResult: null });
  },

  // Submit the gate: grading against the engine references (oracle), threshold ≥80%. Writes the journal with mode='gate'.
  submitGate: async () => {
    const block = get().gateBlock;
    if (!block) return;
    // GRADING USES THE SAME INSTANCES shown to the player (not the bank templates):
    // otherwise under parametrisation the reference would be computed on other numbers.
    // the fallback does not take BARE bank templates: their statement contains raw {placeholders}
    const problems = get().gateProblems.length
      ? get().gateProblems
      : problemsOfBlock(block).map((t) => instantiateProblem(t, 0).problem);
    const result = gradeGate(problems, get().gateAnswers);
    set({
      gateResult: result,
      message: `${result.passed ? '✅ Гейт сдан' : '❌ Не сдан'}: ${result.correct}/${result.total} (${(result.score * 100).toFixed(0)}%, нужно было ${gateNeeded(result.total)} из ${result.total})`,
    });
    if (get().persist) {
      const entry: JournalEntry = {
        taskId: `gate-${block}`,
        tier: 1,
        principleTags: [block],
        journal: result.passed ? '🟢' : '🔴',
        passed: result.passed,
        cost: 0,
        passRate: result.score,
        fails: 0,
        diagnosisCorrect: true,
        ts: Date.now(),
        mode: 'gate',
        gateSeed: get().gateSeed, // the variant of numbers → the walkthrough is reproducible
      };
      try {
        await addJournal(entry);
        set({ journalEntries: await listJournal() });
      } catch {
        /* no IndexedDB (test) */
      }
    }
  },

  // ── M3 thin slice ───────────────────────────────────────────────
  recordM3: async (taskId, fitPass, designPass) => {
    set({ message: `M3 «${taskId}»: fit ${fitPass ? '✅' : '❌'}, design ${designPass ? '✅' : '❌'}` });
    if (!get().persist) return;
    const entry: JournalEntry = {
      taskId, tier: 1, principleTags: ['toc'], journal: fitPass && designPass ? '🟢' : fitPass ? '🟡' : '🔴',
      passed: fitPass && designPass, cost: 0, passRate: fitPass ? 1 : 0, fails: 0,
      diagnosisCorrect: fitPass, ts: Date.now(), mode: 'm3',
    };
    try {
      await addJournal(entry);
      set({ journalEntries: await listJournal() });
    } catch {
      /* no IndexedDB (test) */
    }
  },

  // ── F mode ─────────────────────────────────────────────────────
  recordF: async (taskId, beatsBaseline) => {
    set({ message: `F «${taskId}»: ${beatsBaseline ? '✅ бьёт бейслайн' : '❌ не бьёт наивный'}` });
    if (!get().persist) return;
    const entry: JournalEntry = {
      taskId, tier: 1, principleTags: ['forecasting'], journal: beatsBaseline ? '🟢' : '🔴',
      passed: beatsBaseline, cost: 0, passRate: beatsBaseline ? 1 : 0, fails: 0,
      diagnosisCorrect: beatsBaseline, ts: Date.now(), mode: 'f',
    };
    try {
      await addJournal(entry);
      set({ journalEntries: await listJournal() });
    } catch {
      /* no IndexedDB (test) */
    }
  },

  // ── M5 multi-stage ──────────────────────────────────────────────
  recordM5: async (taskId, feasible, beatsSolverCost) => {
    set({ message: `M5 «${taskId}»: SLO ${feasible ? '✅' : '❌'}, cost vs солвер ${beatsSolverCost ? '✅' : '≥'}` });
    if (!get().persist) return;
    const entry: JournalEntry = {
      taskId, tier: 1, principleTags: ['toc'], journal: feasible && beatsSolverCost ? '🟢' : feasible ? '🟡' : '🔴',
      passed: feasible, cost: 0, passRate: feasible ? 1 : 0, fails: 0,
      diagnosisCorrect: feasible, ts: Date.now(), mode: 'm5',
    };
    try {
      await addJournal(entry);
      set({ journalEntries: await listJournal() });
    } catch {
      /* no IndexedDB (test) */
    }
  },

  // ── the pool of mechanics ─────────────────────────────────────────────────
  recordPool: async (mechanic, pass, extra) => {
    const label: Record<string, string> = {
      spot: 'Spot-the-error', calibration: 'Калибровка', forensics: 'Форензика', sensitivity: 'Sensitivity', chain: 'Цепочка',
      funnel: 'Воронка Деминга', service: 'Два уровня сервиса',
    };
    set({ message: `Пул · ${label[mechanic]}: ${pass ? '✅' : '❌'}` });
    if (!get().persist) return;
    // without an entry for 'chain' principleTags:[undefined] went out from here.
    // The "chain" is cross-disciplinary — all the tags it involves are listed.
    const tags: Record<string, string[]> = {
      spot: ['statistics'], calibration: ['forecasting'], forensics: ['little'], sensitivity: ['toc'],
      chain: ['little', 'kingman', 'toc'],
      // the first mechanics on subjects outside queues
      funnel: ['statistics'], service: ['newsvendor'],
      // the hand-offs mechanic used to fall into the ['little'] fallback —
      // cross-disciplinary work fed the scheduler as Little's law
      optics: ['crossdisc'],
      abtest: ['statistics'],
    };
    const entry: JournalEntry = {
      taskId: `pool-${mechanic}`, tier: 1, principleTags: tags[mechanic] ?? ['little'], journal: pass ? '🟢' : '🔴',
      passed: pass, cost: 0, passRate: pass ? 1 : 0, fails: 0,
      diagnosisCorrect: pass, ts: Date.now(), mode: 'pool', poolMechanic: mechanic,
      ...(extra ?? {}),
    };
    try {
      await addJournal(entry);
      set({ journalEntries: await listJournal() });
    } catch {
      /* no IndexedDB (test) */
    }
  },

  // ── the capstone ────────────────────────────────────────────────────
  recordCapstone: async (stageId, kind, mLevel, pass) => {
    set({ message: `Капстоун · ${stageId}: ${pass ? '✅' : '❌'}` });
    if (!get().persist) return;
    const tag: Record<string, string> = { forensics: 'little', m3: 'toc', forecast: 'forecasting', m5: 'toc', defense: 'statistics' };
    const entry: JournalEntry = {
      taskId: `cap-${stageId}`, tier: 1, principleTags: [tag[kind] ?? 'toc'], journal: pass ? '🟢' : '🔴',
      passed: pass, cost: 0, passRate: pass ? 1 : 0, fails: 0,
      diagnosisCorrect: pass, ts: Date.now(), mode: 'capstone', mLevel, capStage: stageId,
    };
    try {
      await upsertJournalByTaskId(entry); // idempotent: a retake does not breed duplicates
      set({ journalEntries: await listJournal() });
    } catch {
      /* no IndexedDB (test) */
    }
  },

  // ── estimate mode ───────────────────────────────────────────────
  isEstimate: () => get().task?.mode === 'estimate',
  estimateUnlockedNow: () => estimateUnlocked(get().journalEntries),

  setEstimateField: (param, value) => {
    set({ estimateWorksheet: { ...get().estimateWorksheet, [param]: value }, estimateCheck: null });
  },

  // Submit the estimates: a check against the TRUTH by z·SE (SE from the sample). The journal with mode='estimate'.
  submitEstimate: async () => {
    const { task, estimateSample, estimateTruth } = get();
    if (!task || !estimateSample || !estimateTruth) return;
    const check = checkEstimates(get().estimateWorksheet, estimateSample, estimateTruth);
    set({
      estimateCheck: check,
      message: check.allOk
        ? '✅ Все оценки в пределах z·SE!'
        : `❌ Вне полосы: ${check.verdicts.filter((v) => !v.ok).map((v) => v.param).join(', ')}`,
    });
    if (get().persist) {
      const entry: JournalEntry = {
        taskId: task.id,
        tier: task.tier,
        principleTags: task.principleTags,
        journal: check.allOk ? '🟢' : '🟡',
        passed: check.allOk,
        cost: 0,
        passRate: check.verdicts.filter((v) => v.ok).length / check.verdicts.length,
        fails: 0,
        diagnosisCorrect: true,
        ts: Date.now(),
        mode: 'estimate',
      };
      try {
        await addJournal(entry);
        set({ journalEntries: await listJournal() });
      } catch {
        /* no IndexedDB (test) */
      }
    }
  },
}));
