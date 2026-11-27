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

/** Точек записи на прогон задачи — как в Конструкторе (SANDBOX_TELEMETRY_POINTS). */
export const TRAINER_TELEMETRY_POINTS = 100;

export type Phase = 'build' | 'diagnosing' | 'passed';

/**
 * Механики Пула, чьи исходы пишутся в журнал. Список вынесен в тип, потому что
 * инлайн-юнион уже расходился с фактическим набором механик: добавить механику
 * и забыть журнал — значит потерять её результаты молча.
 */
export type PoolMechanic =
  | 'spot' | 'calibration' | 'forensics' | 'sensitivity' | 'chain' | 'funnel'
  | 'service' | 'optics' | 'abtest';

/** Разделы приложения. Один список — чтобы навигация и стор не расходились. */
export type View =
  | 'today' | 'trainer' | 'gates' | 'm3' | 'f' | 'm5'
  | 'gloss' | 'pool' | 'capstone' | 'sandbox' | 'import' | 'designer' | 'learn';

/** Ключ выключателя подсказок. Настройка экрана, не прогресс — localStorage. */
const HINTS_KEY = 'ui.hints';
/** Решение владельца 07.11 (2а): режим «Эксперт» — λ/τ/cv на холсте; по умолчанию — слова. Настройка экрана. */
const EXPERT_KEY = 'ui.expert';
/** Ключ открытой вкладки: перезагрузка выбрасывала из работы на «Сегодня» (ревью 17.09). */
const VIEW_KEY = 'ui.view';
/**
 * Все значения `View`. `satisfies Record<View, true>` держит список полным:
 * новый вид, забытый здесь, не компилируется — а раньше молча превращался
 * в «Сегодня» при перезагрузке.
 */
const VIEW_SET = {
  today: true, trainer: true, gates: true, m3: true, f: true, m5: true,
  gloss: true, pool: true, capstone: true, sandbox: true, import: true, designer: true, learn: true,
} as const satisfies Record<View, true>;
const VIEWS: readonly View[] = Object.keys(VIEW_SET) as View[];

/** Мусор и записи прошлых версий → рабочее окно по умолчанию (И1), а не пустота. */
export function sanitizeView(raw: string | null | undefined): View {
  // Ревью И1 (LOW): устаревший «trainer» открывал Конструктор, но ни шапка, ни меню
  // не показывали, где человек находится, — переводим в сам Конструктор
  if (raw === 'trainer') return 'sandbox';
  return raw != null && (VIEWS as readonly string[]).includes(raw) ? (raw as View) : DEFAULT_VIEW;
}

function readView(): View {
  try { return sanitizeView(localStorage.getItem(VIEW_KEY)); } catch { return DEFAULT_VIEW; }
}

/** Подсказки включены по умолчанию: новичок видит объяснения, знающий их гасит. */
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
  /** общий контекст разбора: запись, графики, деньги — те же, что в Конструкторе */
  runContext: RunContext | null;
  /** кадр записи; null — итоги, а не момент */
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
  persist: boolean; // false в тестах (без Dexie)

  // predict-режим (Ф7)
  worksheet: Worksheet;
  predictCheck: WorksheetCheck | null;
  predictTruth: AnalyticTruth | null;
  runsUsed: number;
  practiceOnly: boolean;

  // theory gates (Ф8)
  view: View;
  /**
   * С4 (06.11): карточка Справочника, открытая из окна «Схема» (причина ожидания, механизм связи/людей,
   * итог прогона), и вид, куда вернуться. Не прогресс и не настройка — в localStorage не пишется.
   */
  refFocus: string | null;
  refReturn: View | null;
  /**
   * С4 (CDP-пруф 06.11): вход в Проектировщик снимает выбор узла (ревью M3 — сначала сводка), и «← назад»
   * из карточки выбрасывал из контекста. Флаг — «вернулись по „назад“»: один вход без сброса выбора.
   */
  refBack: boolean;
  /**
   * ПОДСКАЗКИ НА ЭКРАНЕ. Владелец: «подсказки очень полезные, но если я понимаю
   * как работает, то это мешает». Поэтому пояснения — отдельный СЛОЙ, который
   * гасится целиком, а не вырезается из продукта. Гасятся только ОБЪЯСНЕНИЯ
   * (класс `hint`); предупреждения, ошибки и оговорки к вердикту остаются
   * всегда — они не подсказки, а часть честности числа.
   */
  hints: boolean;
  /** режим «Эксперт»: формулы и обозначения на холсте вместо слов */
  expert: boolean;
  gateBlock: string | null;
  gateAnswers: Record<string, GateAnswer>;
  gateResult: GateResult | null;
  /**
   * Инстансы задач блока (параметризация): числа выбраны по сиду, эталон пересчитан
   * oracle. Хранятся В СТОРЕ, потому что панель и оценка ОБЯЗАНЫ смотреть на ОДИН
   * инстанс — иначе игрок решает одни числа, а оценивают его по другим.
   */
  gateProblems: Problem[];
  /** сид текущего варианта (пишется в журнал → разбор воспроизводим) */
  gateSeed: number;

  // estimate-режим (Ф9)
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

  // predict-режим
  isPredict: () => boolean;
  runBudget: () => number;
  setWorksheetField: (step: PredictStep, value: number) => void;
  togglePractice: () => void;
  runPractice: () => Promise<void>;
  submitPrediction: () => Promise<void>;

  // theory gates (Ф8)
  setView: (v: View) => void;
  /** С4: открыть Справочник на карточке `id` (запомнив, откуда пришли) */
  openRef: (id: string) => void;
  /** С4: снять фокус карточки; `back` — вернуться туда, откуда открыли */
  closeRef: (back?: boolean) => void;
  toggleHints: () => void;
  toggleExpert: () => void;
  selectGateBlock: (block: string | null, seed?: number) => void;
  regenerateGate: () => void;
  setGateAnswer: (id: string, ans: GateAnswer) => void;
  submitGate: () => Promise<void>;

  // M3 (Ф10)
  recordM3: (taskId: string, fitPass: boolean, designPass: boolean) => Promise<void>;
  // F-режим (Ф11)
  recordF: (taskId: string, beatsBaseline: boolean) => Promise<void>;
  // M5 (Ф13)
  recordM5: (taskId: string, feasible: boolean, beatsSolverCost: boolean) => Promise<void>;
  // Пул механик (Ф15)
  recordPool: (mechanic: PoolMechanic, pass: boolean, extra?: Record<string, unknown>) => Promise<void>;
  // Капстоун (Ф16)
  recordCapstone: (stageId: string, kind: string, mLevel: 1 | 2 | 3 | 4 | 5, pass: boolean) => Promise<void>;

  // estimate-режим (Ф9)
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
        /* нет IndexedDB (тест) */
      }
    }
    if (!get().task && CURATED[0]) await get().selectTask(CURATED[0].id);
  },

  selectTask: async (id) => {
    // нельзя менять задачу во время прогона или незакрытого диагноза
    // (иначе устаревший результат прилетит в новую задачу / обход блокировки)
    if (get().running || get().phase === 'diagnosing') return;
    const task = get().tasks.find((t) => t.id === id) ?? null;
    if (!task) return;
    // mastery-gate: T2 закрыт, пока не сдано 3 задачи T1 с покрытием тегов
    if (task.tier === 2 && !get().t2Unlocked()) {
      const m = masteryGate(get().journalEntries);
      set({ message: `🔒 T2 закрыт: ${m.missing.join(', ')}` });
      return;
    }
    // связка «блок → режим» (Ф9): estimate закрыт, пока не сдан gate-блок «statistics»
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
    // estimate: генерим СКРЫТУЮ выборку (истина в estimateTruth, UI её не показывает)
    let estimateSample: EstimateSample | null = null;
    let estimateTruth: EstimateTruth | null = null;
    if (task.mode === 'estimate') {
      // сид 2 — репрезентативная выборка: верный игрок проходит ГРЕЙДЯЩИЕСЯ λ/μ/ρ (их
      // полоса z·SE честно калибрована ~95%, тест покрытия по N сидам). ĈV НЕ грейдится
      // (тяжёлый хвост → SE не даёт 95% ни по одной формуле) — показывается informational.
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
      // ревью: контекст разбора не сбрасывался при смене задачи, и панели
      // (запись, графики, деньги, шапка выгрузки с чужим source) продолжали
      // показывать ПРЕДЫДУЩУЮ задачу — условие их рендера не требует visible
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
      // слабые принципы из профиля → генератор бьёт в них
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
    // ревью (M-3): правка ВО ВРЕМЯ прогона создавала гонку — стор чистил результат,
    // а завершившийся прогон клал контекст, построенный по СТАРОЙ конфигурации
    if (get().phase !== 'build' || get().running || !task) return;
    const st = task.stations.find((s) => s.id === id);
    if (!st) return;
    const v = Math.max(st.servers.min, Math.min(st.servers.max, n));
    const next: Config = { servers: { ...config.servers, [id]: v }, buffer: { ...config.buffer } };
    // любая правка инвалидирует прошлый прогон: «Сдать» требует свежего visible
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
      // Ф21-телеметрия включена и здесь: без неё в разборе задачи нет ни записи
      // затора, ни графиков — инструменты v4 жили только в Конструкторе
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

      // разбор через LLM (fire-and-forget, с фолбэком на факты движка).
      // Захватываем id задачи: медленный ответ не должен прилететь в другую задачу.
      const dg = get().lastDiagnosis;
      const genId = task.id;
      set({ reviewLoading: true, review: '' });
      void (async () => {
        const input = buildExplainInput(task, config, summary, dg);
        const text = await fetchExplain(input);
        if (get().task?.id !== genId) return; // задача сменилась — игнор
        set({ review: text ?? fallbackReview(input), reviewLoading: false });
      })();
      if (summary.pass) {
        set({ hidden: summary, phase: 'passed', message: `🏁 Сдано! Журнал: ${journal}` });
      } else {
        // провал hidden ТОЖЕ журналируется (иначе ветка 🔴 мертва). Урок вариабельности:
        // visible прошёл на своих сидах, hidden (джиттер λ) — нет.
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

  // ── predict-режим (Ф7) ────────────────────────────────────────────────
  isPredict: () => get().task?.mode === 'predict',
  runBudget: () => get().task?.runBudget ?? 3,

  setWorksheetField: (step, value) => {
    // правка прогноза сбрасывает прошлый результат степ-чека (не путать игрока)
    set({ worksheet: { ...get().worksheet, [step]: value }, predictCheck: null });
  },

  togglePractice: () => set({ practiceOnly: !get().practiceOnly }),

  // Практический прогон: показывает числа, но НЕ пишет журнал/mastery (practice_only).
  runPractice: async () => {
    const { task, config, runner } = get();
    if (!task || get().running || !get().practiceOnly) return;
    set({ running: true, message: 'Практический прогон (в журнал не идёт)…' });
    try {
      const results = await runner.run({ task, config, opts: VISIBLE });
      const summary = summarize(task, config, results, 'visible');
      set({
        visible: summary,
        // практический прогон идёт без телеметрии — показывать запись от прошлого нельзя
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

  // Сдать прогноз: прогон DES → эталон (аналитика ρ/Wq/CT/L + p95 из DES) → степ-чек.
  // Пишет predict-журнал (mode:'predict'), если это НЕ practice-only.
  submitPrediction: async () => {
    const { task, config, runner } = get();
    if (!task || get().running || task.mode !== 'predict') return;
    set({ running: true, message: 'Сдаю прогноз (DES + аналитика-эталон)…' });
    try {
      // PREDICT-сид ≠ VISIBLE (practice): p95 нельзя списать с практического прогона
      const results = await runner.run({ task, config, opts: PREDICT });
      const summary = summarize(task, config, results, 'visible');
      const truth = analyticTruth(task, config);
      const check = checkWorksheet(get().worksheet, truth, summary.p95, summary.p95Sd);
      const runsUsed = get().runsUsed + 1;
      set({
        visible: summary,
        // сдача прогноза считается на СВОЁМ сиде — запись от visible не про неё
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
          /* нет IndexedDB (тест) */
        }
      }
    } catch (e) {
      set({ message: `Ошибка сдачи прогноза: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  // ── theory gates (Ф8) ─────────────────────────────────────────────────
  setView: (v) => {
    // С4: флаг «вернулись по „назад“» живёт до следующей навигации (эффект входа его только читает —
    // в StrictMode эффект запускается дважды, и гасить флаг в нём значило бы сбросить выбор вторым запуском)
    // С4, ревью: уход не в Справочник снимает фокус карточки — иначе «Открыто из окна „Схема“» и «← назад»
    // всплывали в «Обучении» и при следующем входе в Справочник, давно после ухода из «Схемы»
    set({ view: v, refBack: false, ...(v !== 'gloss' ? { refFocus: null, refReturn: null } : {}) });
    // где человек работал — часть его сессии, а не прогресс: localStorage
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* нет localStorage */ }
  },
  openRef: (id) => {
    const from = get().view;
    // повторный переход внутри Справочника не затирает, откуда пришли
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
    try { localStorage.setItem(EXPERT_KEY, next ? 'on' : 'off'); } catch { /* нет localStorage */ }
  },
  toggleHints: () => {
    const next = !get().hints;
    set({ hints: next });
    try { localStorage.setItem(HINTS_KEY, next ? 'on' : 'off'); } catch { /* нет localStorage */ }
  },
  selectGateBlock: (block, seed) => {
    if (!block) {
      set({ gateBlock: null, gateAnswers: {}, gateResult: null, gateProblems: [], gateSeed: 0 });
      return;
    }
    // новый заход в блок = новый вариант чисел (реиграбельность)
    const s = seed ?? Math.floor(Math.random() * 1e9);
    const problems = problemsOfBlock(block).map((t) => instantiateProblem(t, s).problem);
    set({ gateBlock: block, gateAnswers: {}, gateResult: null, gateProblems: problems, gateSeed: s });
  },

  /** «Другой вариант» — те же задачи, новые числа. Ответы сбрасываются. */
  regenerateGate: () => {
    const block = get().gateBlock;
    if (!block) return;
    get().selectGateBlock(block);
    set({ message: '🎲 Новый вариант чисел — задачи те же, ответы другие.' });
  },

  setGateAnswer: (id, ans) => {
    // правка ответа сбрасывает прошлый результат (не путать игрока)
    set({ gateAnswers: { ...get().gateAnswers, [id]: ans }, gateResult: null });
  },

  // Сдать гейт: оценка по эталонам движка (oracle), порог ≥80%. Пишет журнал mode='gate'.
  submitGate: async () => {
    const block = get().gateBlock;
    if (!block) return;
    // ОЦЕНКА ИДЁТ ПО ТЕМ ЖЕ ИНСТАНСАМ, что показаны игроку (не по шаблонам банка):
    // иначе при параметризации эталон считался бы по другим числам.
    // фолбэк не берёт ГОЛЫЕ шаблоны банка: их statement содержит сырые {плейсхолдеры}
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
        gateSeed: get().gateSeed, // вариант чисел → разбор воспроизводим
      };
      try {
        await addJournal(entry);
        set({ journalEntries: await listJournal() });
      } catch {
        /* нет IndexedDB (тест) */
      }
    }
  },

  // ── M3 thin-slice (Ф10) ───────────────────────────────────────────────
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
      /* нет IndexedDB (тест) */
    }
  },

  // ── F-режим (Ф11) ─────────────────────────────────────────────────────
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
      /* нет IndexedDB (тест) */
    }
  },

  // ── M5 multi-stage (Ф13) ──────────────────────────────────────────────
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
      /* нет IndexedDB (тест) */
    }
  },

  // ── Пул механик (Ф15) ─────────────────────────────────────────────────
  recordPool: async (mechanic, pass, extra) => {
    const label: Record<string, string> = {
      spot: 'Spot-the-error', calibration: 'Калибровка', forensics: 'Форензика', sensitivity: 'Sensitivity', chain: 'Цепочка',
      funnel: 'Воронка Деминга', service: 'Два уровня сервиса',
    };
    set({ message: `Пул · ${label[mechanic]}: ${pass ? '✅' : '❌'}` });
    if (!get().persist) return;
    // РЕВЬЮ cdc7009 (H2): без записи для 'chain' сюда уходил principleTags:[undefined].
    // «Цепочка» междисциплинарна — теги перечисляем все, что она задействует.
    const tags: Record<string, string[]> = {
      spot: ['statistics'], calibration: ['forecasting'], forensics: ['little'], sensitivity: ['toc'],
      chain: ['little', 'kingman', 'toc'],
      // Ф30/Ф31 — первые механики v5: предметы вне очередей
      funnel: ['statistics'], service: ['newsvendor'],
      // Ф45: ревью нашло, что механика стыков падала в фолбэк ['little'] —
      // междисциплинарная работа кормила планировщик как закон Литтла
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
      /* нет IndexedDB (тест) */
    }
  },

  // ── Капстоун (Ф16) ────────────────────────────────────────────────────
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
      await upsertJournalByTaskId(entry); // идемпотентно: пересдача не плодит дубли
      set({ journalEntries: await listJournal() });
    } catch {
      /* нет IndexedDB (тест) */
    }
  },

  // ── estimate-режим (Ф9) ───────────────────────────────────────────────
  isEstimate: () => get().task?.mode === 'estimate',
  estimateUnlockedNow: () => estimateUnlocked(get().journalEntries),

  setEstimateField: (param, value) => {
    set({ estimateWorksheet: { ...get().estimateWorksheet, [param]: value }, estimateCheck: null });
  },

  // Сдать оценки: проверка против ИСТИНЫ по z·SE (SE из выборки). Журнал mode='estimate'.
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
        /* нет IndexedDB (тест) */
      }
    }
  },
}));
