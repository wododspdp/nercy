/**
 * Отдельный store вкладки «🛠 Конструктор». Числа-истина — только DES
 * (@ops/core.simulate, сидирование как у replicate) + аналитический оверлей
 * (sandbox.analyticOverlay). Любая правка сети инвалидирует прошлый результат.
 */
import { enterNumber, type EnterInput, type EnterResult } from './logic/enter-number.js';
import { addClaim as addClaimTo, removeClaim as removeClaimFrom, acceptClaim as acceptClaimIn, takeClaimRange as takeClaimRangeIn, type ClaimInput } from './logic/claims.js';
import { setMark, retagMark, markGaps, dropGaps, restoreMarks, marksNote, confidenceNote, edgePath, STATION_FIELDS, type ParamMark, type ParamTag } from './logic/param-marks.js';
import type { RateProfile } from '@ops/core';
import { create } from 'zustand';
import { simulate, usesPool, type StationMetrics, type RunResult, type LeadDistribution, type WaitCause } from '@ops/core';
import type { Task, Config } from '@ops/tasks';
import {
  defaultSandboxNet, validateSandbox, analyticOverlay, toNetworkCfg, estimateEventCount,
  addStation as addStationPure, sandboxTelemetryPlan, telemetryBucket, ensureEdgeKeys, freshPersonId, removeStation as removeStationPure, removeStationBlockReason, removeStationRetryBlock, makeParallelBlockReason, addStationRetryNote, type RetryConflictChoice,
  addBranch as addBranchPure, makeParallel as makeParallelPure, unmakeParallel as unmakeParallelPure,
  hasForkJoin, taskToSandboxNet, SANDBOX_SRC, SANDBOX_SINK,
  SANDBOX_PRESETS, SANDBOX_EVENT_BUDGET, exportSandbox, importSandbox,
  type SandboxNet, type SandboxStation, type SandboxEdge, type SandboxIssue, type SandboxOverlay, type XY,
  type SandboxResource, type SandboxRule, type SandboxClass, type PeopleExport, type PeopleFields,
  MAX_SERVERS, QUEUE_UNTIL_SHIFT_MAX,
} from './logic/sandbox.js';
import {
  CHALLENGES, CHALLENGE_EVENT_BUDGET, CHALLENGE_RUN, challengeStartNet, challengeIssues, challengeRep,
  challengeVerdictFromReps, challengeJournalEntry, applyChallengePhysics,
  type SandboxChallenge, type ChallengeVerdict,
} from './logic/sandbox-challenges.js';
import { setBusinessInfo, type BusinessPatch } from './logic/business-info.js';
import { setStationDepartment, findDepartment } from './logic/departments.js';
import { addDepartment as addDepartmentTo, removeDepartment as removeDepartmentFrom, setPersonDepartment as setPersonDepartmentIn, setPersonIncome as setPersonIncomeIn, updateDepartment } from './logic/motivation-edit.js';
import type { DepartmentDef, RoleIncome } from './logic/sandbox.js';
import { replaceConfirmText, FULL_REPLACE, RUN_DEFAULTS, type ReplaceScope } from './logic/cold-entry.js';
import { type RunExportMeta } from './logic/export-run.js';
import {
  distCfgFor, normalizeThreshold, pooledLeadDist, repsWithLeadDist, DIST_SCENES,
} from './logic/dist-view.js';
import type { GpiDomain } from './logic/export-gpi.js';
import { buildTimeline, compareBottleneck, migrationCount, maxQueue as maxQueueOf, type HeatFrame, type BottleneckAgreement } from './logic/heatmap.js';
import { buildRunContext, type RunContext } from './logic/run-context.js';
import { buildCostCurve, DEFAULT_ECONOMICS, economicsOf, type EconomicsSpec, type CostCurve } from './logic/economics.js';
import { approvalSummaryMean, type ApprovalSummary } from './logic/approval.js';
import { moneyOfFindings, ECONOMICS_COST_KEYS, economicsCostOk, type MoneyReport } from './logic/findings-money.js';
import { optimize, type OptReport } from './logic/optimize.js';
import { leverCard, type LeverCard } from './logic/lever-card.js';
import { buildDecision, type DecisionArtifact } from './logic/decision.js';
import { candidateInterventions, focusFromTimeline, type LeverKind } from './logic/interventions.js';
import { buildScenarios } from './logic/uncertainty.js';
import { aggregateJoins } from './logic/assembly-aggregate.js';
import {
  upsertJournalByTaskId, listJournal, loadSandboxNet, deleteSandboxNet, listSandboxNets,
  listLayerValues, deleteLayerSystem, saveNetWithLayers, type SavedLayerValue,
  putVariable, deleteVariable, listVariables,
  commitVersion, loadHistory, loadSnapshot, putRef, archiveBranch,
} from './db.js';
import { runReplications, syncExecutor, type RepExecutor } from './logic/rep-pool.js';
import {
  takeSnapshot, snapshotValues, snapshotHash, makeCommit, refKey, MAIN_BRANCH, semanticDiff, diffSummary,
  type ModelSnapshot, type VersionCommit, type VersionRef, type SemanticDiff,
} from './logic/versions.js';
import type { LayerId, LayerValues, LayersConfig, ValueNs } from './logic/layers/types.js';
import type { VarDef, InputRecord } from './logic/vars/types.js';
import { encodeInput } from './logic/vars/engine.js';
import { DEFAULT_LAYERS_CONFIG } from './logic/layers/config.js';
import { LAYERS } from './logic/layers/registry.js';
import { setField, parseKeyFor, valuesForSystem } from './logic/layers/values.js';
import { putCyber, cyberFromValuesReport, toRegistry, type Kind as CyberKind } from './logic/layers/cyber.js';
import { findingsFromValuesReport, putFinding } from './logic/registry.js';
import { redactSecrets } from './logic/secrets.js';
import {
  DRAFT_SYSTEM, systemIdForTask, systemIdForNet, copySystem, dropSystem, keepNetTargets,
  exportLayers, importLayersReport, rekeySystem, rekeySnapshots, type LayerSnapshot,
} from './logic/layers/system.js';
import { useStore } from './store.js';
import { withRework, withRetryLoop, retryText, pctText } from './logic/rework.js';
import { unitShort } from './logic/plain-words.js';
import { loopEdges } from './logic/loops.js';
import { DRAFT_KEY, DRAFT_DEBOUNCE_MS, draftStorage, packDraft, unpackDraft, draftTime, type DraftStorage } from './logic/draft-autosave.js';
import { expandHidden, meetingSummaryMean, type MeetingSummary } from './logic/meeting.js';
import { whyWait } from './logic/system-headline.js';
import { BUSINESS_TEMPLATES, DRAFT_WHY } from './logic/business-templates.js';

/* Дефолты прогона — как VISIBLE в logic/profiles.ts (warmup 1000, horizon 8000). */
export const SANDBOX_DEFAULTS = { ...RUN_DEFAULTS };

/**
 * Ф51-Б2: сколько времени обязано остаться на НАБЛЮДЕНИЕ после прогрева.
 * Не «красивое» число, а граница смысла: на пустом окне движок вернёт метрики,
 * посчитанные по нулю наблюдений, и они будут выглядеть как результат.
 */
export const MIN_OBSERVED_WINDOW = 100;

/**
 * Ф51-Б2 (ревью HIGH-4): сколько ДОШЕДШИХ заявок на репликацию нужно, чтобы
 * вердикт вообще имел право называться результатом.
 *
 * Три — не вкус, а граница определённости: по одному наблюдению выборочная
 * дисперсия не определена (делится на n−1 = 0), по двум определена, но интервал
 * шире любого решения. Это НЕ порог достаточной точности (её меряет диагностика
 * длины прогона), а порог «есть ли что показывать вообще».
 */
export const MIN_OBSERVATIONS = 3;

/**
 * Ф51 (ревью-3): СКОЛЬКО НАБЛЮДЕНИЙ НУЖНО СТАНЦИИ, чтобы её хвост что-то значил.
 *
 * 🔴 Почему НЕ `MIN_OBSERVATIONS`. Тот порог — про прогон целиком и про средние
 * ПО РЕПЛИКАМ; станцию он не охраняет. Замер (ветка с долей маршрута, дефолты
 * конструктора): доля 0.001 → 7.4 обслуженных, 0.005 → 28.2, 0.02 → 108.4,
 * 0.1 → 553.4. С порогом 3 пометка не загоралась НИ НА ОДНОЙ из этих сцен —
 * то есть охраняла пустоту.
 *
 * Порог 20 — не вкус, а граница определённости перцентиля: чтобы p95 отсекал
 * сверху хотя бы одно наблюдение, нужно n > 1/(1−0.95) = 20. Ниже этого p95
 * СОВПАДАЕТ С МАКСИМУМОМ выборки и про хвост не говорит ничего, а `WqP95`
 * станции печатается и на экране, и в `stations.csv`.
 *
 * Само `Wq = 0` при этом честно (на редком маршруте очереди правда нет) —
 * пометка предупреждает не о нуле, а о том, что по такой горстке нельзя судить
 * ни о хвосте, ни о среднем.
 */
export const STATION_TAIL_MIN = 20;

/** Глубина undo-стека (Ф20-полировка г). */
export const UNDO_MAX = 20;
/** Ф21: точки ряда на прогон — константа живёт рядом с проверкой потолка ряда (logic/sandbox.ts). */
export { SANDBOX_TELEMETRY_POINTS } from './logic/sandbox.js';
import { headlinePrecision, worstOf, nextReps, maxRepsByEvents, precisionNote, precisionVerdict, PRECISION_MAX_REPS, PRECISION_EVENT_CAP, type RunPrecision } from './logic/precision.js';
/** Ф41: потолок числа интервенций в артефакте — защита от взрыва прогонов. */
export const MAX_DECISION_CANDIDATES = 12;

export interface SandboxStationResult {
  /** У3: доли площади очереди по причинам (среднее по репликациям); Б-680: `asset` — у шага с `needs` (ждут место/прибор) */
  waitCause?: WaitCause;
  /** У3: доля прибывших, когда в смене никого */
  arrivedOffShift?: number;
  id: string;
  /** DES (усреднение по репликациям) */
  rho: number;
  wq: number;
  lq: number;
  blockedShare: number;
  /**
   * 🔴 РЕВЬЮ-2 (MED): ЗНАМЕНАТЕЛЬ СТАНЦИИ. Замер ревьюера: узел `RARE` с долей
   * маршрута 0.001 печатал `Wq=0, WqP50=0, WqP95=0` — полный набор перцентилей
   * ПО 17 НАБЛЮДЕНИЯМ, и ничто на экране этого не называло. Глобальный признак
   * «мерить не на чем» смотрит на прогон целиком и такую станцию не видит.
   */
  served: number;
  /** аналитический оверлей */
  rhoAn: number;
  wqAn: number;
  /**
   * Ф50-Б2: среднее число приборов В СМЕНЕ за окно (∫c dt / окно). Есть только
   * у станций с расписанием — рядом со «штатом» это и есть та разница, которую
   * модель «servers = одно число» выразить не могла.
   */
  serversMean?: number;
  /** Ф50-Б3: среднее число людей, занятых этой станцией (есть только при пуле) */
  poolLoad?: number;
  /** Ф50-Б3: ρ не определена — люди делятся между станциями (подпись к прочерку) */
  rhoUndefined?: 'shared-pool';
  /** Ф50-Б6: ожидание по классам (среднее по репликациям) */
  byClass?: Array<{
    id: string; priority: number; Wq: number; WqP95: number; served: number;
    abandonedCls?: number;
    /** в скольких репликациях класс вообще обслуживался (знаменатель к Wq/p95) */
    replicationsWithData: number;
    replications: number;
  }>;
  /**
   * Ф50-Б1 (находка ревью, HIGH-2): ушедшие С ЭТОГО узла. Без колонки Wq узла
   * читается как «столько ждут все», хотя он посчитан ПО ДОЖДАВШИМСЯ, и понять,
   * на каком именно узле сгорели лиды, было нечем. Седьмой раз в проекте — тот
   * же дефект «метрика по выжившим».
   */
  abandoned?: number;
}

/**
 * Ф50-Б3 — итог по одному человеку за прогон (среднее по репликациям).
 * ⚠ Не рейтинг сотрудников: загрузка смешана с тем, какие направления ему
 * достались и насколько они нагружены.
 */
export interface SandboxResourceResult {
  id: string;
  /** доля СМЕННОГО времени в работе */
  utilization: number;
  served: number;
  switches: number;
  /** доля окна, когда человек был в смене (только при расписании) */
  availableShare?: number;
  /** Ф50-Б4: среднее число дел в руках, пока занят (только при многозадачности) */
  concurrentMean?: number;
  /** Ф50-Б4: доля окна, когда дел было больше одного */
  multiShare?: number;
  /** Ф50-Б4: сколько времени съели подхваты */
  switchLost?: number;
  /** У6: вызовов «по звонку» за окно и суммарный отклик (только у дежурящего) */
  calls?: number;
  callTime?: number;
  byStation: Array<{ station: string; served: number }>;
}

/** Ф50-Б5: что сделало правило за прогон (среднее по репликациям). */
/**
 * Ф53 — итоги узла-задержки, среднее по репликациям.
 *
 * Здесь НЕТ ни очереди, ни загрузки: их у дороги не существует, и печатать их
 * нулями значило бы врать молчанием. Зато есть «сколько в среднем в пути» —
 * величина, которой у станции нет.
 */
export interface SandboxTransitResult {
  id: string;
  label?: string;
  /** среднее число В ПУТИ (M/G/∞: должно сходиться с λ·E[S]) */
  inTransitMean: number;
  /** дисперсия числа в пути — при пуассоновском входе равна среднему */
  inTransitVar: number;
  /** фактическое среднее время в пути по доехавшим */
  meanTime: number;
  entered: number;
  exited: number;
  /** доехали, но следующий узел не принял — это уже НЕ дорога */
  blockedMean: number;
  /** Фаза 8 (ревью): только у партии — в среднем ждут рейса, рейсов за окно, средний размер */
  heldMean?: number;
  batches?: number;
  meanBatch?: number;
  /** Фаза 8 (ревью): только у места с вместимостью — отказов источнику за окно */
  refusedIn?: number;
}

/**
 * Сквозной прогон private reference case (11.11): если больше половины ожидания — «никого нет в смене», карточка решения обязана
 * сказать, что её рычаги не про эту причину (лекарство — смены, проверка — вариантами).
 */
export function causeNoteOf(perStation: Parameters<typeof whyWait>[0]): string | undefined {
  const w = whyWait(perStation);
  if (w === null || w.zone !== 'red') return undefined;
  return `Главная причина ожидания — ${w.value}. Рычаги ниже — про мощность и скорость шагов, а не про смены: `
    + 'лекарство по этой причине — смены и присутствие людей (проверяйте вариантами в «⇔ Сравнить»).';
}

/** Ревью 532ba06 (H1): снять метки хозяина, которого больше нет (тип заявок, человек), — по префиксу пути. */
export function dropMarksOf(net: SandboxNet, prefix: string): SandboxNet {
  if (net.params === undefined) return net;
  const kept = Object.entries(net.params).filter(([p]) => !p.startsWith(prefix));
  if (kept.length === Object.keys(net.params).length) return net;
  const { params: _p, ...rest } = net;
  return kept.length > 0 ? { ...rest, params: Object.fromEntries(kept) } : rest;
}

export interface SandboxRuleResult {
  id: string;
  fired: number;
  activeShare: number;
  /** В4: тревог снято до реакции (только у правил с задержкой) */
  cancelled?: number;
  /** В4: добавлено человеко-времени за окно (только у «+люди») */
  addedTime?: number;
}

/**
 * Ф50-Б5 (ревью): удержание принадлежит ИСТОЧНИКУ — очередь ждущих входа общая
 * для всех правил, которые его держат.
 */
export interface SandboxHoldResult {
  source: string;
  /** пришло всего за окно — знаменатель «сколько спроса не вошло» */
  offered: number;
  held: number;
  heldMean: number;
  heldTime: number;
  heldAtEnd: number;
  /** терпение задержанных не тратится — допущение, которое надо показать */
  patienceIgnored?: true;
}

export interface SandboxRunResult {
  /**
   * Калькулятор 12.11: точность главных чисел по повторам и сколько их понадобилось (добор до ±1%).
   * Нет поля — прогон без добора (выключен или старый результат).
   */
  precision?: RunPrecision;
  /** У5: время прохода по классам — p50/p95 среднее по репликациям, n — среднее ушедших/реп */
  leadByClass?: Array<{ id: string; n: number; p50: number; p95: number }>;
  /** У12: деньги на находках (только если у сети заданы цены `net.costs`) — в неделю, с 95% ДИ */
  money?: MoneyReport;
  /** У9: по меткам пути — ушло с меткой (ср./реп), среднее и p95 их времени прохода (ср. по репликациям) */
  tagged?: Array<{ tag: string; departed: number; leadMean: number; leadP95: number }>;
  perStation: SandboxStationResult[];
  /** Ф50-Б5: итоги правил; пустой массив, если правил нет */
  perRule: SandboxRuleResult[];
  /** В8: согласования после шагов — среднее по репликациям; пусто — согласований нет */
  perApproval: ApprovalSummary[];
  /** В7: планёрки после шагов — среднее по репликациям; пусто — планёрок нет */
  perMeeting: MeetingSummary[];
  /** Ф53: узлы-задержки; пустой массив у сетей без дороги */
  perTransit: SandboxTransitResult[];
  /** Ф50-Б5: удержание запуска по источникам */
  perHold: SandboxHoldResult[];
  /** Ф50-Б3: по людям; пустой массив, если пула нет */
  perResource: SandboxResourceResult[];
  overlay: SandboxOverlay;
  leadP50: number;
  leadP95: number;
  throughput: number;
  /** СРЕДНЕЕ по репликациям (в UI подписывается «dropped/реп»), не сумма */
  dropped: number;
  /** Ф29: попало в мёртвую очередь, среднее/реп */
  dlq: number;
  /** Ф29: доля вошедших заявок, погибших в DLQ (Σdlq / Σarrivals) */
  dlqShare: number;
  /**
   * Ф50-Б1: ушли из очереди, не дождавшись (среднее/реп). ОТДЕЛЬНО от `dropped`:
   * отказ на входе лечится буфером, уход по нетерпению — скоростью ответа.
   */
  abandoned: number;
  /** Ф50-Б1: доля вошедших, ушедших не дождавшись */
  abandonedShare: number;
  /** Ф29: добавочная нагрузка от повторов — попыток на одну вошедшую заявку */
  retryAttemptsPerEntity: number;
  /** Ф29: успехи по номеру попытки (суммарно по репликациям) */
  successByAttempt: number[];
  replications: number;
  /**
   * Ф27: сводка сборки, СРЕДНЯЯ по репликациям; отсутствует, если барьеров нет.
   * Здесь и живёт урок фазы: `assemblyMean` сравнивается не со средним по ветвям,
   * а с максимумом — параллельность оплачивается ожиданием самой медленной ветви.
   */
  joins?: Array<{
    id: string;
    /** собранных родителей суммарно по репликациям (0 → времена = NaN, «нет данных») */
    assembled: number;
    assemblyMean: number;
    assemblyP95: number;
    branchSojournMean: number[];
    branchWaitMean: number;
    lateBranches: number;
    orphanBranches: number;
  }>;
  /** Ф27: сколько родителей не собралось из-за погибшей ветви (фантомный WIP) */
  abortedParents?: number;
  /**
   * Число репликаций с leadP95 ≤ SLO задачи-источника (origin); null — origin
   * не задан. СПРАВОЧНО: НЕ критерий сдачи (сдача = passRate≥0.9 на R=100 с
   * λ-джиттером + бюджет — в Тренажёре).
   */
  sloRepsOk: number | null;
  /**
   * Ф51-Б1: форма времени прохода ПО ВСЕМ репликациям сразу — гистограмма, CDF,
   * P99, максимум, асимметрия, P99/P50 и доли за порогом. Считает `@ops/core`
   * (`leadDistribution`), а не панель: числа на экране и в выгрузке обязаны
   * приходить из одного кода.
   */
  leadDist: LeadDistribution;
  /** Ф22: сырые результаты репликаций (с сериями) — сырьё для выгрузки «как есть» */
  reps: RunResult[];
  /** Ф22: всё, что нужно, чтобы повторить прогон снаружи */
  meta: RunExportMeta;
  /**
   * 🔴 РЕВЬЮ-2 (MED): «МЕРИТЬ НЕ НА ЧЕМ» ЖИЛО В `message` И СТИРАЛОСЬ.
   *
   * Предупреждение печаталось только строкой статуса, а `result` ложился в стор
   * без пометки. Замер: один клик по соседней кнопке («💰 Кривая») перетирал
   * сообщение своим, мусорный прогон оставался и питал кривую, артефакт и
   * выгрузку, а `meta.csv` был неотличим от честного.
   *
   * Поэтому признак едет ВМЕСТЕ С РЕЗУЛЬТАТОМ: он переживает любой следующий
   * клик, его видят все потребители, и он попадает в выгрузку.
   */
  scarce: {
    /** дошло всего за прогон — это знаменатель ОБЪЕДИНЁННОЙ выборки */
    observed: number;
    /** на репликацию — знаменатель средних ПО РЕПЛИКАМ */
    perReplication: number;
    /** порог, с которым сравнивали (на репликацию) */
    threshold: number;
    /**
     * 🔴 РЕВЬЮ-2 (MED): ЗНАМЕНАТЕЛЬ ГЕЙТА НЕ СОВПАДАЛ СО ЗНАМЕНАТЕЛЕМ ТОГО,
     * ЧТО ОН ОХРАНЯЕТ. Гейт делит на реплики, а панель распределения строит
     * форму по ОБЪЕДИНЁННОЙ выборке (`pooledLeadDist`). Замер ревьюера: λ=0.02,
     * R=50, окно 110 → 101 наблюдение (2.02 на реплику) — для средних по
     * репликам это горстка, а для формы 101 значение нормальны, и панель
     * честно считала p95 = 2.563.
     *
     * Поэтому признак называет ОБА числа и говорит, какие метрики затронуты, а
     * не выносит один приговор всему экрану. Второго порога здесь нет намеренно:
     * выдуманная константа для пула была бы ровно тем, за что этот проект уже
     * платил («порог не из своего замера»).
     */
    affects: 'per-replication' | 'both';
  } | null;
  /** Ф23: запись первой репликации по бакетам — кадры тепловой карты */
  timeline: HeatFrame[];
  /** Ф23: сверка вердиктов записи и агрегатов (совпадать они НЕ обязаны) */
  agreement: BottleneckAgreement;
  /** Ф23: сколько раз затор переезжал на другой узел */
  migrations: number;
  /** Ф23: максимум очереди по записи — масштаб индикатора */
  maxQueue: number;
  /** этап 2 слияния: тот же контекст разбора, что у Тренажёра */
  ctx: RunContext;
}

type StationPatch = Partial<Pick<SandboxStation, 'label' | 'serviceMean' | 'serviceCv' | 'shape' | 'servers' | 'inputCap' | 'approval' | 'meeting' | 'staffing' | 'dispatch'>>;

/** Откуда загружена сеть («🛠 В конструктор» из тренажёра) — справочный контекст. */
export interface SandboxOrigin {
  taskId: string;
  title: string;
  sloP95: number;
  budget: number;
  /**
   * true — сеть после загрузки структурно/параметрически правилась (аудит-5):
   * сравнение с SLO задачи лишь ориентировочно. label/позиции — косметика,
   * modified НЕ ставят.
   */
  modified: boolean;
}

interface SandboxState {
  net: SandboxNet;
  seed: number;
  replications: number;
  /** калькулятор 12.11: прогон сам добирает повторы до ±1% по главным числам (по умолчанию — да) */
  autoPrecision: boolean;
  /**
   * Б-3/Б-75: потолок добора повторов. В UI/CLI не выведен (умолчание — PRECISION_MAX_REPS = 200); замки точности
   * ставят PRECISION_LOCK_MAX_REPS (400) через setState. «↺ Сброс» возвращает умолчание.
   */
  precisionMaxReps: number;
  /** Б-75: потолок событий добора — как `precisionMaxReps`: в UI/CLI не выведен, умолчание PRECISION_EVENT_CAP */
  precisionEventCap: number;
  warmup: number;
  horizon: number;
  /** id станции или 'SRC' */
  selectedId: string | null;
  /** сохранённые (драгом) позиции нод; нет ключа = автолэйаут. КОСМЕТИКА: не влияет на числа */
  positions: Record<string, XY>;
  /** задан после loadFromTask; сбрасывается «↺ Сброс» */
  origin: SandboxOrigin | null;
  issues: SandboxIssue[];
  result: SandboxRunResult | null;
  running: boolean;
  message: string;
  /** активный челлендж (Ф20): источник залочен, сдача через submitChallenge */
  challenge: SandboxChallenge | null;
  /** вердикт последней сдачи; правка сети его сбрасывает (иначе ложь) */
  challengeResult: ChallengeVerdict | null;
  /** список сохранённых сетей (имя+ts) для панели «💾 Мои сети» */
  savedNets: Array<{ name: string; ts: number }>;
  /**
   * Справочник направлений ТЕНАНТА, вычитанный из выгрузки GPI. `null` — выгрузку
   * не давали, действует дефолтная шестёрка веток.
   *
   * 🔴 Зачем в сторе, а не в панели: выбирается направление в ИНСПЕКТОРЕ узла, а
   * файл тенанта загружается в панели выгрузки — если бы справочник жил в панели,
   * инспектор продолжал бы предлагать чужой дефолт, и узлы уезжали бы в «system»,
   * которого у тенанта может не быть вовсе (тогда редактор доменов в GPI отвечает
   * 409 и чинить приходится уже не там).
   */
  gpiDomains: GpiDomain[] | null;
  /** имя файла, из которого взят справочник — чтобы на экране было видно, чей он */
  gpiDomainsSource: string | null;
  /** undo-стек: до UNDO_MAX прошлых сетей (позиции НЕ откатываются — косметика) */
  undoStack: SandboxNet[];

  /** Ф23: номер кадра записи; null — показывать агрегаты прогона, а не момент */
  frame: number | null;
  setFrame: (i: number | null) => void;

  /* ── Ф51-Б1: распределение времени прохода ── */
  /**
   * Порог SLO для доли за порогом. `null` — порога НЕТ, и доля не показывается
   * вовсе: порог про бизнес, и выдумать его инструмент не вправе (то же правило,
   * что в `DistributionCfg.slo` у движка).
   */
  sloThreshold: number | null;
  /**
   * Смена порога НЕ требует прогона: физика от него не зависит. Но пересчитать
   * обязана ВСЁ — и экран, и `meta`, и `leadDist` каждой репликации, — иначе
   * выгрузка осталась бы со старым порогом при новом числе на экране.
   */
  setSloThreshold: (v: number | undefined) => void;
  /** Ф51-Б1: загрузить сцену сравнения (бимодальная / одногорбый близнец) */
  loadDistScene: (id: string) => void;

  /* ── Ф24: юнит-экономика ── */
  economics: EconomicsSpec;
  setEconomics: (patch: Partial<EconomicsSpec>) => void;
  /** U-кривая по числу серверов выбранной станции */
  curve: CostCurve | null;
  curveRunning: boolean;
  buildCurve: (stationId: string) => Promise<void>;

  /* ── Ф41: артефакт решения ── */
  decision: DecisionArtifact | null;
  decisionRunning: boolean;
  /** разовые цены интервенций (вводит пользователь; не задана ≠ ноль) */
  capex: Partial<Record<LeverKind, number>>;
  setCapex: (kind: LeverKind, value: number | undefined) => void;
  /** перебор интервенций × сценариев параметров; требует свежего прогона (нужен след затора) */
  buildDecisionArtifact: () => Promise<void>;
  /** W4b (М5): перебор рычагов МОДЕЛИ (`net.levers`) — те же числа, что `ops optimize`; `net` — для какой сети */
  leverCard: { net: SandboxNet; run: LeverRun; report: OptReport; card: LeverCard } | null;
  /**
   * Б-451: отказ перебора рычагов (ошибка `optimize`) — для какой сети и прогона и почему. Панель «Отчёт» показывает
   * его разделом «Нет данных: перебор рычагов отказан: …» (как `ops report --levers`), а не только строкой сообщений.
   * Новый перебор сбрасывает; карточка и отказ вместе не живут.
   */
  leverCardError: { net: SandboxNet; run: LeverRun; error: string } | null;
  buildLeverCard: () => Promise<void>;

  select: (id: string | null) => void;
  setSeed: (n: number) => void;
  setReplications: (n: number) => void;
  /** калькулятор 12.11: добор точности вкл/выкл (поле R выключает его само; здесь — вернуть) */
  setAutoPrecision: (on: boolean) => void;
  /** Ф51-Б2: прогрев и горизонт вместе — окно наблюдения не должно схлопнуться. */
  setRunWindow: (warmup: number, horizon: number) => void;
  /**
   * Ф25: помимо λ и cv источник принимает ПРОФИЛЬ λ(t). `profile: undefined`
   * — это осмысленное значение «вернуть постоянный поток», поэтому патч
   * различает «поле не передано» и «передано undefined».
   */
  setSource: (patch: Partial<{ lambda: number; cv: number; shape: SandboxStation['shape']; profile: RateProfile | undefined; patienceMean: number | undefined }>) => void;
  updateStation: (id: string, patch: StationPatch) => void;
  /** П3: связность присутствия человека (блок, ч); undefined — «каждая ступень заново» */
  setResourceBlock: (resourceId: string, block: number | undefined) => void;
  /** П3: поля схемы вне физики — цели калибровки, цены находок, рычаги, цель оптимизации */
  setNetExtras: (patch: Partial<Pick<SandboxNet, 'calibration' | 'costs' | 'levers' | 'optimize'>>) => void;
  /** правка label — косметика: НЕ инвалидирует прогон (мимо withNet-сброса) */
  setLabel: (id: string, label: string) => void;
  /**
   * Шаг 4 связки с GPI: бизнес-описание узла (название, направление, результат,
   * что сдаётся, приёмка, видимость клиенту). Тексты — НЕ физика: ни одно число
   * не меняется, поэтому прогон НЕ инвалидируется (как у `setLabel`).
   * Правка по несуществующему узлу — отказ с причиной в `message`, а не тихий
   * призрак в `business` (он уехал бы в файл и удержал узел на карте GPI).
   */
  setBusiness: (id: string, patch: BusinessPatch) => void;
  /**
   * П10: отдел шага (название или id; пусто — снять; новый — заводится). Орг-структура, не физика: прогон жив.
   * Б-300: в СТОП-фазе диагноза — только заведённый отдел (новое имя — отказ с сообщением замка).
   */
  setDepartment: (id: string, name: string) => void;
  /**
   * Б-412: допущение шага «очередь до смены — норма, потому что…» (`stations[].queueUntilShift`) — поставить или
   * снять руками. Пусто — снять. Физику не меняет (прогон жив), но меняет смысл находки L004 — в СТОП-фазе закрыто.
   */
  setQueueUntilShift: (id: string, why: string) => void;
  /**
   * Б-281 (24.11): правка отделов, дохода ролей и людей — ИМЕНОВАННЫМИ экшенами (`logic/motivation-edit.ts`), а не
   * функцией: по имени видно, косметика это или смысл. Не физика — прогон, кривая и вердикт живы, — но правка входит
   * в историю ↶/↷ и ставит «сцена изменена». Смысловые (доход, требования, роль-источник, состав отделов, отдел и
   * доход человека) в СТОП-фазе диагноза заперты, как прочие правки; подпись отдела — косметика (как имя шага).
   */
  orgRenameDepartment: (id: string, title: string) => void;
  orgAddDepartment: (title: string) => void;
  orgRemoveDepartment: (id: string) => void;
  orgUpdateRole: (id: string, patch: Partial<Pick<DepartmentDef, 'income' | 'requires' | 'drawnFrom'>>) => void;
  orgSetPersonDepartment: (personId: string, depId: string | undefined) => void;
  orgSetPersonIncome: (personId: string, income: RoleIncome | undefined) => void;
  /** У2: метка/вилка числа («S1.serviceMean»); undefined — снять. Описание, не физика: прогон жив. */
  setParamMark: (path: string, mark: ParamMark | undefined) => void;
  /** ревью a5061b5: человек выбрал метку (замер/условно/…) — утверждение о ТЕКУЩЕМ числе (`retagMark`) */
  retagParamMark: (path: string, tag: ParamTag | undefined) => void;
  /** А1: число одним действием — значение, вилка, источник, «решено» (`enterNumber`). Возвращает причину отказа или null. */
  enterParamNumber: (path: string, input: EnterInput) => string | null;
  /** А2: записать утверждение в ленту (не физика: прогон жив). Возвращает причину отказа или null. */
  addClaim: (input: ClaimInput) => string | null;
  /** А2: убрать утверждение из ленты */
  removeClaim: (id: string) => void;
  /** А2: принять число утверждения в модель (`acceptClaim` → `enterNumber`). Причина отказа или null. */
  acceptClaim: (id: string) => string | null;
  /** А3: вилка из утверждений → метка числа (мин–макс). Не физика: прогон жив. Причина отказа или null. */
  takeClaimRange: (path: string) => string | null;
  setGpiDomains: (domains: GpiDomain[] | null, source: string | null) => void;
  setEdge: (id: string, index: number, patch: Partial<SandboxEdge>) => void;
  addEdge: (id: string) => void;
  /** Циклы, шаг 2: возврат на доработку одним действием — доля p, остальные выходы делят 1 − p в прежней пропорции */
  addRework: (id: string, to: string, p: number) => void;
  /** Циклы, шаг 3: повтор попытки словами — «не получилось p → повтор через паузу, до N раз, потом — потерян» */
  setRetryLoop: (id: string, p: number, repeats: number, pause: number | null) => void;
  /** снять повтор попытки шага: доля петли-повтора возвращается выходам вперёд */
  removeRetryLoop: (id: string) => void;
  removeEdge: (id: string, index: number) => void;
  addStation: (afterId: string | null) => void;
  /** У3: при конфликте повторов входа и выхода — `choice` обязателен (без него — громкий отказ) */
  removeStation: (id: string, choice?: RetryConflictChoice) => void;
  /* ── Ф50-Б3: пул людей ── */
  /** переключить станцию между «свои приборы» и «люди из пула» */
  setStationPooled: (id: string, pooled: boolean) => void;
  /** добавить человека (по умолчанию — навык на все пулевые станции со скоростью 1) */
  addResource: () => void;
  removeResource: (id: string) => void;
  /** навык: скорость > 0 — есть, undefined — убрать навык */
  setSkill: (resourceId: string, stationId: string, speed: number | undefined) => void;
  setResourceLabel: (resourceId: string, label: string) => void;
  /** Д4: ставка шага (свои люди) или человека пула за единицу времени; undefined — снять (учебная цена прибора) */
  setRate: (kind: 'station' | 'person', id: string, rate: number | undefined) => string | null;
  /** смена человека: undefined — доступен всегда */
  /** `dropBlock` — снять связность в той же правке (ревью-2 П3: одна запись отмены, откат не даёт невалидную сеть) */
  setResourceShift: (resourceId: string, shift: SandboxResource['staffing'], dropBlock?: boolean) => void;
  /** Ф50-Б4: сколько дел в руках и во что обходится подхват нового */
  setMultitask: (resourceId: string, patch: { concurrency?: number; switchCost?: number }) => void;
  /* ── Ф50-Б6: классы заявок ── */
  addClass: () => void;
  removeClass: (id: string) => void;
  updateClass: (id: string, patch: Partial<Omit<SandboxClass, 'id'>>) => void;
  /* ── Ф50-Б5: правила «ЕСЛИ … ТО придержать запуск» ── */
  addRule: () => void;
  removeRule: (id: string) => void;
  updateRule: (id: string, patch: Partial<Omit<SandboxRule, 'id'>>) => void;
  /** «+ ветка»: параллельная станция 50/50 от родителя (logic/sandbox.addBranch) */
  addBranch: (parentId: string) => void;
  /**
   * Ф27: превратить шаг в параллельные ветки со сборкой (или разобрать обратно).
   * Отличие от addBranch принципиальное: там XOR (заявка уходит в одну из ветвей),
   * здесь AND (уходит во все и ждёт сборки).
   */
  makeParallel: (stationId: string, k: number) => void;
  unmakeParallel: () => void;
  /** позиция ноды после драга — косметика: НЕ инвалидирует result */
  setPosition: (id: string, pos: XY) => void;
  /** «🛠 В конструктор»: сеть из задачи + фактического решения игрока */
  /** `confirmed` — вызывающий уже спросил (док задач: вопрос ДО смены задачи); иначе спрашивает гард. */
  loadFromTask: (task: Task, config: Config, confirmed?: boolean) => void;
  /** async: репликации чанками по макротику (вкладка дышит, running отрисовывается) */
  run: () => Promise<void>;
  reset: () => void;

  /* ── Ф20: челленджи ── */
  startChallenge: (id: string) => void;
  exitChallenge: () => void;
  /** сдача: R=hiddenSeeds скрытых реплик с λ-джиттером, чанками; вердикт+журнал */
  submitChallenge: () => Promise<void>;

  /* ── Ф20: полировка ── */
  applyPreset: (id: string) => void;
  /** Ф5: «💾» = коммит в ветку «Факт» с «зачем»; `revertOf` — коммит-откат */
  saveNet: (name: string, why?: string, revertOf?: string) => Promise<boolean>;
  /** Ф5: история текущей системы (только сохранённая сеть; у черновика и задачи — null) */
  history: { systemId: string; commits: VersionCommit[]; refs: VersionRef[] } | null;
  refreshHistory: () => Promise<void>;
  /** Ф5: откат = новый коммит со снимком выбранной версии (история не переписывается) */
  rollbackTo: (commitId: string) => Promise<void>;
  /** Ф5: метка версии (с периодом данных) */
  tagVersion: (commitId: string, name: string, period?: { from: string; to: string }) => Promise<void>;
  /** Ф5: смысловой диф двух версий (a → b) */
  diffVersions: (a: string, b: string) => Promise<SemanticDiff>;
  loadNet: (name: string) => Promise<void>;
  deleteNet: (name: string) => Promise<void>;
  refreshNets: () => Promise<void>;
  exportJson: () => string;
  /** импорт JSON: парс+validateSandbox; битый JSON → message, не крэш */
  importJson: (text: string) => void;
  /** Ф40: принять сеть, собранную по замерам пользователя (вкладка «Данные»). */
  adoptNet: (net: SandboxNet, note: string) => void;
  /**
   * И7: показать вариант («как есть» / «как может быть»). Сеть и позиции варианта
   * подменяют холст тем же путём, что импорт (`withNet`: ключи рёбер, проверка, сброс
   * прогона), но откат (↶) переключение не пишет — у варианта своя история.
   * Значения слоёв и система — общие для вариантов. false — отказ (замок диагноза).
   */
  loadVariantNet: (net: SandboxNet, positions: Record<string, XY>, note: string) => boolean;
  /** ↶: откат к предыдущей сети из undo-стека (инвалидирует result) */
  undo: () => void;
  /**
   * UX-аудит 07.11: стек повтора отменённого. «↶» кладёт сюда снятую сеть со значениями слоёв её системы;
   * «↷» возвращает. Любая НОВАЯ правка сети (или замена сети целиком) стек очищает — ветка истории ушла.
   */
  redoStack: RedoEntry[];
  /** ↷: повтор последнего отменённого (инвалидирует result, как любая правка) */
  redo: () => void;

  /* ── Проектировщик, Ф-П2: слои рядом с графом ── */
  /** какая система на холсте — часть ключа значений слоёв (см. logic/layers/system.ts) */
  systemId: string;
  /** значения слоёв ВСЕХ загруженных систем: ключ «система|слой|цель» → поля */
  layerValues: LayerValues;
  /** какие слои включены (кольца, карточки, «Все слои»); `soon`-слои включить нельзя */
  layersOn: Record<LayerId, boolean>;
  /** активный слой: его секция инспектора раскрыта, его инструменты в полосе */
  activeLayer: LayerId;
  layersConfig: LayersConfig;
  /**
   * СНИМКИ СЛОЁВ РЯДОМ СО СТЕКОМ ОТКАТА: `layerUndo[i]` — система и её значения
   * в момент, когда на холсте была сеть `undoStack[i]`. «↶» возвращает сеть И
   * слои вместе, в том числе через смену системы (пресет, загрузка сети).
   * Ведётся одной подпиской (ниже), а не в каждом действии.
   */
  layerUndo: LayerSnapshot[];
  /** служебный: текущая замена сети — граница «новой сети» (см. LayerSnapshot.boundary) */
  layerBoundary: boolean;
  setLayerField: (layer: ValueNs, targetId: string, field: string, value: number | string | boolean | null | undefined) => void;

  /* ── Проектировщик, фаза 3: система переменных ── */
  /**
   * Каталог паспортов переменных. ГЛОБАЛЬНЫЙ (не по системам): «время шага» —
   * одна величина для всех моделей; значения — у каждой системы свои
   * (layerValues, пространство 'vars'). Пишется в Dexie сразу (как настройка),
   * в откат сети не входит.
   */
  variables: VarDef[];
  /** добавить или заменить паспорт по id */
  upsertVariable: (def: VarDef) => void;
  removeVariable: (id: string) => void;
  /** стереть вводы с этим id во всех системах в памяти (явно, из редактора) */
  wipeVarInputs: (id: string) => void;
  /** ввод переменной у цели (узел, ребро «откуда>куда», человек, @system, @period); undefined — стереть */
  setVarInput: (varId: string, target: string, rec: InputRecord | undefined) => void;
  /** Блок 3: запись модели кибер-слоя; отказ (секрет, лишнее поле, битая ссылка) — громкое сообщение, ничего не сохранено. */
  putCyberItem: (kind: CyberKind, x: Record<string, unknown> | { id: string; delete: true }) => boolean;
  /** Блок 3, ревью: находки с оценкой FAIR — в реестр (статус и план уже заведённых сохраняются). Возвращает, сколько записано. */
  sendCyberToRegistry: () => number;
  toggleLayer: (id: LayerId) => void;
  setActiveLayer: (id: LayerId) => void;
  setLayersConfig: (patch: Partial<LayersConfig>) => void;
}

/** Слой включается только если он активен (не «скоро»). */
const LAYER_ACTIVE: Record<LayerId, boolean> = Object.fromEntries(
  // решение владельца 29.09: все активные слои по умолчанию ВКЛ. Слой без данных нейтрален
  // (key-nodes.ts, countedLayers) — выключение «Систем» по умолчанию (ревью Ф10) прятало баг порога
  LAYERS.map((l) => [l.id, l.status === 'active']),
) as Record<LayerId, boolean>;

/**
 * ЗНАЧЕНИЯ СЛОЁВ ВЕДУТ СЕБЯ КАК СЕТЬ (повторное ревью Ф-П2): на диск — только
 * по «💾 Сохранить», целиком, вместе с сетью; с диска — только при «📂»,
 * одним шагом с сетью. Запись «на каждую правку» расходилась с сетью, которая
 * пишется лишь по кнопке: на диске оказывались значения узлов, которых нет в
 * сохранённой сети, и откат стирал сохранённое.
 */
function layerRecords(values: LayerValues, systemId: string): SavedLayerValue[] {
  const ts = Date.now();
  const out: SavedLayerValue[] = [];
  for (const [key, fields] of Object.entries(valuesForSystem(values, systemId))) {
    const p = parseKeyFor(systemId, key);
    if (p !== null) out.push({ key, systemId, layerId: p.layer, targetId: p.targetId, fields, ts });
  }
  return out;
}

/**
 * Очередь «💾»: сохранения выполняются строго по одному, в порядке нажатия.
 * Параллельные транзакции одного имени перемежались и оставляли на диске
 * объединение двух снимков (финальное ревью Ф-П2, находка 3).
 */
let saveQueue: Promise<void> = Promise.resolve();

/**
 * Ф5а: исполнитель реплик прогона. По умолчанию — главный поток (тесты, среда без
 * Worker); main.tsx ставит фабрику пула воркеров — пул создаётся при первом ▶.
 */
let repExecFactory: (() => RepExecutor) | null = null;
let repExec: RepExecutor | null = null;
let repParallel = 1;
export function setRepExecutorFactory(f: (() => RepExecutor) | null, parallel = 1): void {
  repExecFactory = f;
  repExec = null;
  repParallel = f === null ? 1 : Math.max(1, parallel);
}

/**
 * Ф5а: бюджет событий защищал ГЛАВНЫЙ поток от заморозки. В пуле воркеров
 * реплики идут одновременно и вкладку не держат — бюджет считается на волну
 * параллельных реплик (как если бы R было ⌈R / воркеров⌉). Без пула — как было.
 */
function runBudget(replications: number): number {
  return SANDBOX_EVENT_BUDGET * Math.max(1, Math.min(repParallel, replications));
}
/** калькулятор 12.11: тот же исполнитель (воркеры), что у кнопки ▶, — для сравнения вариантов с добором */
export function currentRepExecutor(): RepExecutor {
  return repExecutor();
}
function repExecutor(): RepExecutor {
  if (repExec === null) repExec = repExecFactory?.() ?? syncExecutor;
  return repExec;
}

/**
 * Ф4 (ревью MED-2) / Ф5: сеть из прошлого (↶, откат версии) возвращается со
 * СВОИМИ счётчиками id — берём максимум с текущими, иначе удалённые id
 * выдались бы снова.
 */
function seqsForward(back: SandboxNet, cur: SandboxNet): SandboxNet {
  const seq = (a: number | undefined, b: number | undefined): number | undefined =>
    (a === undefined && b === undefined ? undefined : Math.max(a ?? 0, b ?? 0));
  const idSeq = seq(back.idSeq, cur.idSeq);
  const edgeSeq = seq(back.edgeSeq, cur.edgeSeq);
  const personSeq = seq(back.personSeq, cur.personSeq);
  return {
    ...back,
    ...(idSeq !== undefined ? { idSeq } : {}),
    ...(edgeSeq !== undefined ? { edgeSeq } : {}),
    ...(personSeq !== undefined ? { personSeq } : {}),
  };
}

/**
 * Ф5: записать версию системы — коммит в «Факт» от текущей головы; «что» —
 * смысловой диф от снимка родителя. Голова ушла вперёд — громкий отказ (db.ts).
 */
async function writeVersion(systemId: string, snap: ModelSnapshot, why: string, revertOf?: string): Promise<VersionCommit> {
  const { commits, refs } = await loadHistory(systemId);
  const bk = refKey(systemId, 'branch', MAIN_BRANCH);
  const head = refs.find((r) => r.key === bk)?.commit;
  let what = 'первая версия';
  if (head !== undefined) {
    const hc = commits.find((c) => c.id === head);
    const ps = hc === undefined ? undefined : await loadSnapshot(hc.snapshot);
    what = ps === undefined ? '⚠ снимок родителя не найден' : diffSummary(semanticDiff(ps, snap));
  }
  const hash = snapshotHash(snap);
  const c = makeCommit({
    systemId, parents: head === undefined ? [] : [head], snapshot: hash, why: why.trim(), what, ts: Date.now(),
    ...(revertOf !== undefined ? { revertOf } : {}),
  });
  await commitVersion({ hash, snapshot: snap }, c, bk, head);
  return c;
}

/**
 * Поколение сети на холсте: растёт на каждой «новой сети» (пресет, импорт,
 * 📂, задача, сброс). «💾» переименовывает систему, только если за время
 * записи на холсте не появилась другая сеть (находка 4: импорт во время
 * «💾» получал имя сохранённой сети).
 */
let netGeneration = 0;
/** UX-аудит 07.11: идёт «↷» — рост стека отката от него не считается новой правкой (не чистит стек повтора) */
let redoing = false;

/** ревью-2 07.11: сохранение/удаление сети переименовывает систему — записи повтора следуют за ней (как layerUndo) */
function rekeyRedo(stack: readonly RedoEntry[], from: string, to: string): RedoEntry[] {
  return stack.map((r) => (r.systemId === from ? { ...r, systemId: to, values: rekeySystem(r.values, from, to) } : r));
}

/** Цены экрана денег (ключи `ECONOMICS_COST_KEYS`) — из `cur`, прочие цены (находок) — из `next`. Пусто — undefined. */
function carryPriceKeys(next: SandboxNet['costs'], cur: SandboxNet['costs']): SandboxNet['costs'] {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next ?? {})) if (!(ECONOMICS_COST_KEYS as readonly string[]).includes(k)) out[k] = v;
  for (const k of ECONOMICS_COST_KEYS) if (cur?.[k] !== undefined) out[k] = cur[k];
  return Object.keys(out).length > 0 ? out as NonNullable<SandboxNet['costs']> : undefined;
}

/** имена шагов и людей, бизнес-описание — из текущей сети у узлов, что есть в обеих; лента утверждений — текущая (тексты не физика, в историю не пишутся) */
function keepDescriptions(next: SandboxNet, cur: SandboxNet): SandboxNet {
  // Д4: ставка — деньги, не физика (как имя): правится мимо истории, ↶/↷ её не откатывают
  const stations = next.stations.map((s) => {
    const c = cur.stations.find((x) => x.id === s.id);
    if (c === undefined) return s;
    const { label: _l, rate: _r, ...rest } = s;
    return { ...rest, ...(c.label !== undefined ? { label: c.label } : {}), ...(c.rate !== undefined ? { rate: c.rate } : {}) };
  });
  // ревью-3/4: описание узла, который есть сейчас и уходит этим шагом, — не переносим (иначе «призрак» в экспорте);
  // узел есть в обеих — текущее (в том числе «снято»); вернувшийся — из записи; прочие ключи (развилки, описания
  // из файла без узла) инструмент сам не трогает — текущие
  const nodeIds = (n: SandboxNet) => new Set([...n.stations, ...(n.transits ?? []), ...(n.joins ?? []), ...(n.forks ?? [])].map((x) => x.id));
  const curIds = nodeIds(cur);
  const nextIds = nodeIds(next);
  const business: NonNullable<SandboxNet['business']> = {};
  for (const k of new Set([...Object.keys(next.business ?? {}), ...Object.keys(cur.business ?? {})])) {
    if (curIds.has(k) && !nextIds.has(k)) continue;
    const v = nextIds.has(k) && !curIds.has(k) ? next.business?.[k] : cur.business?.[k] ?? (curIds.has(k) ? undefined : next.business?.[k]);
    if (v !== undefined) business[k] = v;
  }
  // ревью-3: имя человека пула тоже правится мимо истории (setResourceLabel)
  const resources = next.resources?.map((r) => {
    const c = cur.resources?.find((x) => x.id === r.id);
    if (c === undefined) return r;
    const { label: _l, rate: _r, ...rest } = r;
    return { ...rest, ...(c.label !== undefined ? { label: c.label } : {}), ...(c.rate !== undefined ? { rate: c.rate } : {}) };
  });
  // ревью a69554e (H1): лента утверждений — запись разговора, не физика: ↶/↷ правки числа её не откатывают
  // Б-281: подпись отдела — как имя шага (orgRenameDepartment мимо истории): у отдела, который есть сейчас, — текущая
  const departments = next.departments?.map((d) => {
    const c = cur.departments?.find((x) => x.id === d.id);
    if (c === undefined) return d;
    const { title: _t, ...rest } = d;
    return c.title !== undefined ? { ...rest, title: c.title } : rest;
  });
  // ревью слияния w3-money №2: цены экрана денег (`net.costs`, ключи EconomicsSpec) — деньги, не физика, как ставка:
  // правятся мимо истории, ↶/↷ правки внутри сети их не откатывают — берутся текущие (экран == net.costs всегда)
  const costs = carryPriceKeys(next.costs, cur.costs);
  const { business: _b, resources: _r, claims: _c, departments: _d, costs: _co, ...base } = next;
  return {
    ...base, stations,
    ...(costs !== undefined ? { costs } : {}),
    ...(departments !== undefined ? { departments } : {}),
    ...(resources !== undefined ? { resources } : {}),
    ...(Object.keys(business).length > 0 ? { business } : {}),
    ...(cur.claims !== undefined ? { claims: cur.claims } : {}),
  };
}
/** снятая «↶» сеть и значения слоёв её системы на тот момент */
export interface RedoEntry {
  net: SandboxNet; systemId: string; values: LayerValues;
  /** ревью-5: отменённым шагом была замена сети целиком — повтор возвращает её как есть, с её именами */
  boundary?: boolean;
}

/**
 * Чтение значений системы с диска. IndexedDB нет ВОВСЕ (`MissingAPIError`:
 * тесты, закрытые режимы браузера) — значит, сохранённых значений быть не
 * может: пусто. Любой ДРУГОЙ сбой чтения пробрасывается — «📂» тогда не
 * открывает сеть, а не выдаёт сбой за «значений нет».
 */
async function readLayerValues(systemId: string): Promise<SavedLayerValue[]> {
  try {
    return await listLayerValues(systemId);
  } catch (e) {
    if (e instanceof Error && e.name === 'MissingAPIError') return [];
    throw e;
  }
}

/** Новая сеть в черновике — патч в ТОТ ЖЕ `set`, что и сама сеть (снимок отката берёт прежнее). */
function draftPatch(values: LayerValues): Pick<SandboxState, 'systemId' | 'layerValues' | 'layerBoundary'> {
  return { systemId: DRAFT_SYSTEM, layerValues: dropSystem(values, DRAFT_SYSTEM), layerBoundary: true };
}

/**
 * private reference case: значения слоя «Люди» системы → поле `people` файла сцены (семья/критичный у шага, служебный у
 * человека). Отбор полей и id сети — в `exportSandbox` (cleanPeople).
 */
export function peopleForExport(values: LayerValues, systemId: string): PeopleExport {
  const out: PeopleExport = {};
  for (const [k, v] of Object.entries(valuesForSystem(values, systemId))) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.layer !== 'people') continue;
    const f: PeopleFields = {};
    if (typeof v['family'] === 'string') f.family = v['family'];
    if (typeof v['critical'] === 'boolean') f.critical = v['critical'];
    if (typeof v['service'] === 'boolean') f.service = v['service'];
    if (Object.keys(f).length > 0) out[p.targetId] = f;
  }
  return out;
}

/** Поля файла `people` (семья/критичный/служебный) — прочь из значений слоя «Люди» системы; прочие поля слоя целы. */
function withoutPeopleFields(values: LayerValues, systemId: string): LayerValues {
  let next = values;
  for (const k of Object.keys(values)) {
    const p = parseKeyFor(systemId, k);
    if (p === null || p.layer !== 'people') continue;
    for (const f of ['family', 'critical', 'service'] as const) next = setField(next, systemId, 'people', p.targetId, f, undefined);
  }
  return next;
}

/** Поле `people` файла → значения слоя «Люди» системы (поверх того, что пришло в `layers`: поле за полем). */
export function peopleIntoValues(values: LayerValues, systemId: string, people: PeopleExport): LayerValues {
  let next = values;
  for (const [id, f] of Object.entries(people)) {
    for (const [name, v] of Object.entries(f) as [keyof PeopleFields, string | boolean | undefined][]) {
      if (v !== undefined) next = setField(next, systemId, 'people', id, name, v);
    }
  }
  return next;
}

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

/**
 * Ф54-cls — применить правку ко ВСЕМ рёбрам сети: станции, транзиты, барьеры.
 *
 * Одно место вместо трёх обходов: маршрут по классу живёт на любом узле с
 * развилкой, и правка классов, забытая в одном из списков, оставляет сеть,
 * которая ссылается на несуществующий класс — ровно то, что независимое ревью
 * нашло у `removeClass`.
 */
function mapNetEdges(net: SandboxNet, f: (e: SandboxEdge) => SandboxEdge): SandboxNet {
  return {
    ...net,
    stations: net.stations.map((s) => ({ ...s, out: s.out.map(f) })),
    ...(net.transits ? { transits: net.transits.map((t) => ({ ...t, out: t.out.map(f) })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: j.out.map(f) })) } : {}),
  };
}

/**
 * 🔴 Третье ревью (MEDIUM): среднее по репликациям С ДАННЫМИ, а не по всем.
 *
 * Обычный `mean` не игнорирует NaN, поэтому ОДНА репликация, в которой класс не
 * обслужился ни разу, стирала результат остальных. Замер ревьюера (λ=1.02,
 * классы 0.995/0.005, R=10): `served` изгоя по репликациям
 * `[37,0,0,28,20,0,7,0,0,0]` — в ЧЕТЫРЁХ из десяти класс обслуживался, среднее
 * ожидание по ним ≈1959, а таблица печатала самопротиворечивую строку
 * «обслужено 11 · Wq — · p95 —».
 *
 * Возвращается ещё и СКОЛЬКО репликаций дали данные: прочерк без этого числа
 * читается как «нет данных вообще», а это разные вещи.
 */
export const meanDefined = (xs: number[]): { value: number; n: number } => {
  const ok = xs.filter((x) => Number.isFinite(x));
  return { value: ok.length === 0 ? Number.NaN : ok.reduce((a, b) => a + b, 0) / ok.length, n: ok.length };
};

/**
 * Каждая структурная/параметрическая правка сети → пересчёт валидации (включая
 * бюджет событий по текущим horizon/replications) + сброс устаревшего
 * результата (и обычного, и челлендж-вердикта) + origin.modified=true (аудит-5)
 * + push прежней сети в undo-стек (Ф20-полировка г).
 */
/**
 * Ф4 (R3): правка ребра; сменилась цель — это другое ребро, ключ снимается
 * (новый выдаст `withNet`), иначе значения ребра S1→S2 уехали бы на S1→S3.
 */
/**
 * Аудит a19dd77 (HIGH-1, MED-5): чьё ребро несёт метку доли `шаг.to.цель`, когда в цель ведут два ребра (временно:
 * «+ ребро» даёт {SINK, 0}). Метку ставят только на однозначный путь (`setMark`), а ребро, пришедшее в цель позже
 * («+ ребро», смена цели), получает НОВЫЙ, бóльший ключ — значит хозяин тот, что ведёт в цель дольше: меньший ключ
 * (сеть без ключей, литерал теста — первое по порядку). Индекс хозяина в `out`; -1 — в цель рёбер нет.
 */
function markOwner(st: SandboxStation, to: string): number {
  const num = (e: SandboxEdge): number => (e.key !== undefined && /^e\d+$/.test(e.key) ? Number(e.key.slice(1)) : Infinity);
  let best = -1;
  st.out.forEach((e, i) => {
    if (e.to !== to) return;
    if (best < 0 || num(e) < num(st.out[best]!)) best = i;
  });
  return best;
}

/**
 * Метка доли ребра `index` шага `id` — снять, если это ребро её хозяин (`markOwner`), а оно уходит из цели (смена
 * цели, удаление). Раньше тут был `pruneMarks` по всей сети: он снимал и метку ЖИВОГО ребра, пока путь временно
 * неоднозначен, а при уходе хозяина оставлял метку новому ребру с долей 0.
 */
function dropLeavingMark(net: SandboxNet, id: string, index: number): SandboxNet {
  const st = net.stations.find((s) => s.id === id);
  const e = st?.out[index];
  if (st === undefined || e === undefined || net.params === undefined) return net;
  const path = edgePath(id, e.to);
  if (net.params[path] === undefined || markOwner(st, e.to) !== index) return net;
  const { [path]: _gone, ...params } = net.params;
  const { params: _old, ...rest } = net;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

function retarget(e: SandboxEdge, patch: Partial<SandboxEdge>): SandboxEdge {
  const next = { ...e, ...patch };
  if (patch.to !== undefined && patch.to !== e.to) delete next.key;
  return next;
}

function withNet(
  net: SandboxNet,
  s: {
    net: SandboxNet;
    horizon: number;
    replications: number;
    origin: SandboxOrigin | null;
    undoStack: SandboxNet[];
  },
): Pick<SandboxState, 'net' | 'issues' | 'result' | 'frame' | 'curve' | 'decision' | 'origin' | 'challengeResult' | 'undoStack' | 'economics'> {
  // Ф4 (R3, R4): любая правка и любая загрузка сети проходят здесь — рёбра без
  // ключа (addEdge, старые сети) получают ключ. Сравнивать с прежней сетью здесь
  // НЕЛЬЗЯ: при загрузке это чужая сеть, и её e1 не то же ребро. Смена концов
  // ребра снимает ключ в самом действии (`updateEdge`) и в чистых редьюсерах.
  // Копия — правка делит объекты рёбер с прежней сетью (история отмены)
  net = ensureEdgeKeys(structuredClone(net));
  return {
    net,
    issues: validateSandbox(net, { horizon: s.horizon, replications: s.replications, eventBudget: runBudget(s.replications) }),
    result: null,
    // Ф23: кадр записи умирает вместе с записью — иначе плеер показывает момент
    // из прогона, которого больше нет
    frame: null,
    curve: null, // Ф24: кривая была про другую сеть
    decision: null, // Ф41: вердикт был про другую сеть — и это не «устарел», а «врёт»
    challengeResult: null,
    origin: s.origin === null ? null : { ...s.origin, modified: true },
    undoStack: [...s.undoStack.slice(-(UNDO_MAX - 1)), s.net],
    // Б-375: цены экрана денег — из таблицы цен сети (`net.costs`); нет ключей — учебные, как у старых файлов
    economics: economicsOf(net),
  };
}

/**
 * Б-281: правка ОРГ-СТРУКТУРЫ (отделы, доход ролей и людей, отдел шага) — не физика: прогон, кривая и вердикт живы
 * (в движок и в хэш не идёт, `hashableNet`), но сеть другая — прежняя уходит в стек отката (↶/↷ её возвращают),
 * сцена — «изменена». Правка без изменений (то же значение) историю не засоряет.
 */
function withOrgNet(
  next: SandboxNet,
  s: { net: SandboxNet; origin: SandboxOrigin | null; undoStack: SandboxNet[] },
): Partial<Pick<SandboxState, 'net' | 'origin' | 'undoStack' | 'message'>> {
  if (JSON.stringify(next) === JSON.stringify(s.net)) return { message: '' };
  return {
    net: next,
    message: '',
    origin: s.origin === null ? null : { ...s.origin, modified: true },
    undoStack: [...s.undoStack.slice(-(UNDO_MAX - 1)), s.net],
  };
}

/** Сеть без орг-структуры (отделы, отдел шага/дороги/человека, доход человека) — для «отличаются только оргом». */
function orgFree(n: SandboxNet): unknown {
  const { departments: _d, ...rest } = n;
  return {
    ...rest,
    stations: n.stations.map(({ department: _x, ...st }) => st),
    ...(n.resources !== undefined ? { resources: n.resources.map(({ department: _x, income: _i, ...r }) => r) } : {}),
    ...(n.transits !== undefined ? { transits: n.transits.map(({ department: _x, ...t }) => t) } : {}),
  };
}
/** JSON с ключами по алфавиту: порядок ключей (откат пересобирает объекты) не делает сети «разными». */
const canonJson = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (v !== null && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  : v));
/** Б-281: две сети отличаются ТОЛЬКО орг-структурой — откат/повтор такой правки прогон не снимает. */
export function onlyOrgDiffers(a: SandboxNet, b: SandboxNet): boolean {
  return canonJson(orgFree(a)) === canonJson(orgFree(b));
}

/**
 * Ф49 — СТОП-фаза диагноза лочит правку сети.
 *
 * Замок стоит в СТОРЕ, а не в `disabled` на инпутах: UI-блокировка обходится
 * пресетами, «+ станция», импортом JSON и драгом нод, то есть не является
 * замком вообще. Точка отказа одна — мутирующий экшен.
 *
 * Смысл фазы: Конструктор позволяет крутить любые ручки, поэтому без замка
 * провал лечился бы наугад, а разбор «почему не сошлось» терял бы предмет.
 * Косметика (метка, позиция ноды) не блокируется — она не меняет физику.
 */
const DROPPABLE = [['result', 'прогон'], ['curve', 'кривая затрат'], ['decision', 'артефакт решения'], ['challengeResult', 'вердикт челленджа']] as const;
type Droppable = { [K in (typeof DROPPABLE)[number][0]]: unknown };
/** ревью-4: что из результатов сейчас есть (и будет снято правкой параметров прогона) — по именам. */
const heldResults = (s: Droppable, keys: ReadonlyArray<(typeof DROPPABLE)[number][0]> = ['result', 'curve', 'decision']): string[] =>
  DROPPABLE.filter(([k]) => keys.includes(k) && s[k] !== null).map(([, name]) => name);
const hadResults = (s: { result: unknown; curve: unknown; decision: unknown }): boolean => s.result !== null || s.curve !== null || s.decision !== null;

/**
 * А1/А2: применить ввод числа (`enterNumber`, `acceptClaim`). Число другое — прогон и решение были про прежнюю сеть
 * (как любая правка числа); то же — только метка: прогон жив, строки карточки решения пересчитать.
 * Ревью b62ebf0 (MED-2): прежний отказ снимаем ОТДЕЛЬНО, а сеть ставим, не трогая сообщение, — иначе подписчик
 * «Изменение сняло: прогон…» видит смену сообщения и молчит (частый путь «ошибся → исправил»).
 */
function applyEnter(r: EnterResult): void {
  const st = useSandboxStore.getState();
  if (r.changed) {
    if (st.message !== '') useSandboxStore.setState({ message: '' });
    useSandboxStore.setState(withNet(r.net, useSandboxStore.getState()));
  } else {
    const d = st.decision;
    useSandboxStore.setState({ net: r.net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(r.net), confidenceNote: confidenceNote(r.net) } } : {}) });
  }
}

function netEditBlocked(): boolean {
  try {
    return useStore.getState().phase === 'diagnosing';
  } catch {
    return false; // главный стор недоступен (изолированный тест) — не мешаем
  }
}

/**
 * В3 (ревью): ЕДИНЫЙ гард замены сети целиком. Раньше перечень потерь спрашивал только док задач, а сброс,
 * пресет, челлендж, импорт, загрузка, откат версии, сцена и «сеть по замерам» стирали прогон молча.
 * Терять нечего — не спрашиваем; отказ — сеть и работа целы, сообщение говорит об отмене.
 * Подтверждение — `window.confirm`; вне браузера (тесты) — подменяется `setReplaceConfirm`.
 */
const browserConfirm = (text: string): boolean => (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(text) : true);
let replaceConfirm: (text: string) => boolean = browserConfirm;
export function setReplaceConfirm(fn: ((text: string) => boolean) | null): void { replaceConfirm = fn ?? browserConfirm; }
export const REPLACE_CANCELLED = 'Замена сети отменена — текущая сеть и результаты сохранены.';
/**
 * И7 (ревью MED): кому сказать «сеть холста заменяется целиком» (импорт, пресет, загрузка,
 * сброс, челлендж, задача) — варианты «как есть / как может быть» после этого не про эту сеть.
 * Переключение вариантов (`loadVariantNet`) сюда не ходит.
 */
const netReplacedListeners = new Set<() => void>();
export function onNetReplaced(fn: () => void): () => void {
  netReplacedListeners.add(fn);
  return () => { netReplacedListeners.delete(fn); };
}

export function guardReplace(what: string, scope: ReplaceScope = FULL_REPLACE): boolean {
  const text = replaceConfirmText(useSandboxStore.getState(), what, scope);
  if (text === null || replaceConfirm(text)) {
    for (const fn of netReplacedListeners) fn();
    // ревью В3 (Б-451): карточка рычагов и отказ перебора — про прежнюю сеть; после загрузки другой модели панель
    // писала «устарело» про перебор, которого для этой модели не было. Правка той же модели сюда не ходит — там
    // «модель изменилась после перебора» остаётся.
    useSandboxStore.setState({ leverCard: null, leverCardError: null });
    return true;
  }
  useSandboxStore.setState({ message: REPLACE_CANCELLED });
  return false;
}

/** Что стирает каждое действие (по коду действия: withNet кладёт прежнюю сеть в ↶; reset/startChallenge стек чистят). */
const UNDOABLE: ReplaceScope = { keepsUndo: true, closesChallenge: false, resetsRun: false, resetsPositions: true, dropsTaskLink: true };
export const REPLACE_SCOPES = {
  scene: UNDOABLE,
  preset: UNDOABLE,
  importJson: UNDOABLE,
  adopt: UNDOABLE,
  rollback: { ...UNDOABLE, resetsPositions: false, dropsTaskLink: false },
  task: { ...UNDOABLE, closesChallenge: true, dropsTaskLink: false },
  loadNet: { ...UNDOABLE, closesChallenge: true },
  challenge: { keepsUndo: false, closesChallenge: true, resetsRun: false, resetsPositions: true, dropsTaskLink: true },
  reset: FULL_REPLACE,
} satisfies Record<string, ReplaceScope>;

/** Отпечаток работы: если за время долгой операции (чтение диска, генерация задачи) он сменился — спросить заново. */
type Work = Pick<SandboxState, 'net' | 'result' | 'curve' | 'decision' | 'challenge' | 'challengeResult' | 'layerValues' | 'capex' | 'positions'>;
const workOf = (s: Work): Work => ({ net: s.net, result: s.result, curve: s.curve, decision: s.decision, challenge: s.challenge, challengeResult: s.challengeResult, layerValues: s.layerValues, capex: s.capex, positions: s.positions });
const sameWork = (a: Work, b: Work): boolean => (Object.keys(a) as Array<keyof Work>).every((k) => a[k] === b[k]);

/**
 * Ревью В3 (В1, В2): вопрос → долгая операция → замена. `work` вернула null (задача не сменилась, генерация
 * не удалась) — ничего не грузим. Работа изменилась за время операции — `apply(…, false)`: гард спросит снова.
 */
export async function guardedReplaceAfter<T>(what: string, scope: ReplaceScope, work: () => Promise<T | null>, apply: (t: T, confirmed: boolean) => void): Promise<void> {
  if (!guardReplace(what, scope)) return;
  const before = workOf(useSandboxStore.getState());
  const t = await work();
  if (t === null) return;
  apply(t, sameWork(before, workOf(useSandboxStore.getState())));
}

export const DIAGNOSIS_LOCK_MESSAGE =
  '⛔ Сначала диагноз: назови причину провала в панели задачи — потом правь сеть.';

export const useSandboxStore = create<SandboxState>((set, get) => ({
  net: ensureEdgeKeys(defaultSandboxNet()),
  seed: SANDBOX_DEFAULTS.seed,
  replications: SANDBOX_DEFAULTS.replications,
  autoPrecision: true,
  precisionMaxReps: PRECISION_MAX_REPS,
  precisionEventCap: PRECISION_EVENT_CAP,
  warmup: SANDBOX_DEFAULTS.warmup,
  horizon: SANDBOX_DEFAULTS.horizon,
  selectedId: 'S1',
  positions: {},
  origin: null,
  issues: validateSandbox(defaultSandboxNet()),
  result: null,
  running: false,
  message: 'Собери сеть и нажми ▶ Прогон схемы. Каждое поле каждого узла редактируемо.',
  challenge: null,
  challengeResult: null,
  savedNets: [],
  history: null,
  gpiDomains: null,
  gpiDomainsSource: null,
  systemId: DRAFT_SYSTEM,
  layerValues: {},
  layersOn: { ...LAYER_ACTIVE },
  activeLayer: 'flow',
  layersConfig: DEFAULT_LAYERS_CONFIG,
  layerUndo: [],
  layerBoundary: false,
  variables: [],
  undoStack: [],
  redoStack: [],
  frame: null,
  economics: DEFAULT_ECONOMICS,
  curve: null,
  curveRunning: false,
  decision: null,
  decisionRunning: false,
  leverCard: null,
  leverCardError: null,
  capex: {},
  sloThreshold: null,

  setSloThreshold: (v) => {
    const threshold = normalizeThreshold(v);
    const r = get().result;
    if (r === null) {
      set({ sloThreshold: threshold });
      return;
    }
    // тот же cfg уходит и в reps, и в шапку выгрузки: расхождение экрана и
    // `slo.csv` — это ровно тот дефект «шапка врёт», от которого стоит metaCsv
    const cfg = distCfgFor(threshold);
    const reps = repsWithLeadDist(r.reps, cfg);
    const meta: RunExportMeta = { ...r.meta, distribution: cfg };
    set({
      sloThreshold: threshold,
      result: {
        ...r,
        reps,
        meta,
        leadDist: pooledLeadDist(reps, cfg),
        ctx: { ...r.ctx, reps, meta },
      },
    });
  },

  loadDistScene: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const scene = DIST_SCENES.find((s) => s.id === id);
    if (!scene) return;
    if (!guardReplace(`сцена «${scene.id}»`, REPLACE_SCOPES.scene)) return;
    const net = scene.make();
    const ch = get().challenge;
    // как в applyPreset: при челлендже источник залочен и остаётся из demand
    if (ch !== null) net.source = { lambda: ch.demand.lambda, cv: ch.demand.cv };
    set({
      ...draftPatch(get().layerValues),
      ...withNet(net, get()),
      positions: {},
      origin: null,
      selectedId: net.stations[0]?.id ?? null,
      message: `⛰ Сцена «${scene.label}» загружена — жми ▶ Прогон и смотри распределение.`,
    });
  },

  setEconomics: (patch) => {
    // Б-375 + полный прогон после слияния: цены теперь в сети (`net.costs`) и решают деньги/сдачу — в СТОП-фазе
    // диагноза правка закрыта, как у остальных экшенов сети (не косметика)
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // цены меняют ВЫВОД, а не физику: прогон остаётся валидным, кривая — нет.
    // Ф41: артефакт решения тем более — весь его вердикт построен на этих ценах
    // Б-375: одна таблица цен — правка цены пишется в `net.costs` (уезжает в файл сети); физика не меняется
    // (`costs` не входит в хэш сети), поэтому прогон жив
    // ревью слияния №3: та же проверка, что при разборе файла — битая цена не принимается (иначе после
    // выгрузки/загрузки она молча стала бы учебной)
    const bad = (Object.keys(patch) as Array<keyof EconomicsSpec>).filter((k) => !economicsCostOk(k, patch[k]));
    if (bad.length > 0) {
      set({ message: `⛔ Цена не принята: ${bad.map((k) => `${k} = ${String(patch[k])}`).join(', ')} — нужна ${bad.includes('sloLeadTime') ? 'длительность > 0 / ' : ''}цена ≥ 0.` });
      return;
    }
    const net = get().net;
    const nx: SandboxNet = { ...net, costs: { ...(net.costs ?? {}), ...patch } };
    // ревью слияния №5: правка цены — правка сцены (как ставка): замена сети спросит, не потерять ли её
    const origin = get().origin;
    set({ net: nx, economics: economicsOf(nx), curve: null, decision: null, ...(origin !== null ? { origin: { ...origin, modified: true } } : {}) });
  },

  setCapex: (kind, value) => {
    const capex = { ...get().capex };
    // undefined — это «не задана», и оно ОТЛИЧАЕТСЯ от нуля: ноль означал бы
    // «окупается сразу», то есть выдавал бы незнание за хорошую новость
    if (value === undefined || !Number.isFinite(value) || value < 0) delete capex[kind];
    else capex[kind] = value;
    set({ capex, decision: null });
  },

  /**
   * Ф41: артефакт решения. Гоняется чанками с теми же гардами, что и U-кривая:
   * бюджет событий на ОДНУ конфигурацию, отмена при смене сети или цен.
   *
   * Требует свежего прогона: кандидаты берутся из СЛЕДА затора (Ф23), а не из
   * средней загрузки — без записи неизвестно, где рождается затор и переезжает ли он.
   */
  buildDecisionArtifact: async () => {
    const { net, seed, replications, warmup, horizon, economics, result, capex } = get();
    // ревью волны 1 (3в): симметрично `buildLeverCard` (Б-399) — занято, второй не стартует (иначе первый, закончив,
    // снял бы флаг под идущим вторым, а вторая кнопка на вкладке снова ожила бы посреди расчёта)
    if (get().decisionRunning) {
      set({ message: '⏳ Уже считается (перебор рычагов или артефакт решения) — дождитесь конца.' });
      return;
    }
    const errors = validateSandbox(net, { horizon, replications }).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Артефакт невозможен: ${errors[0]!.text}` });
      return;
    }
    if (!result) {
      set({ message: '⛔ Сначала ▶ Прогон: кандидаты берутся из записи затора, а не из общих соображений.' });
      return;
    }
    const focus = focusFromTimeline(result.timeline);
    /**
     * Потолок числа кандидатов ЗАДАН явно: без него на сети из десяти узлов
     * получалось ~60 интервенций и под сотню конфигураций × R — параметр `max`
     * существует ровно для этого (ревью Ф41, M-17).
     */
    const candidates = candidateInterventions(net, { focus, capex, max: MAX_DECISION_CANDIDATES });
    const scenarios = buildScenarios(net);

    /**
     * Бюджет событий проверяется по САМОЙ ТЯЖЁЛОЙ конфигурации, а не по базовой:
     * сценарий «λ на верхней границе» гоняется с интенсивностью выше замеренной
     * (на тонком логе Garwood даёт кратный запас), и гейт по базе его не видел.
     */
    let heaviest = net;
    let perConfig = estimateEventCount(net, horizon, replications);
    for (const sc of scenarios.scenarios) {
      const n = estimateEventCount(sc.net, horizon, replications);
      if (n > perConfig) {
        perConfig = n;
        heaviest = sc.net;
      }
    }
    if (perConfig > SANDBOX_EVENT_BUDGET) {
      const why = heaviest === net ? 'базовая конфигурация' : 'сценарий с наибольшей нагрузкой';
      set({ message: `⛔ Артефакт невозможен: ${why} даёт ~${Math.round(perConfig)} событий (бюджет ${SANDBOX_EVENT_BUDGET}); снизь λ/horizon/репликации` });
      return;
    }
    set({
      decisionRunning: true,
      decision: null,
      message: `Считаю артефакт: ${candidates.length} интервенций × ${scenarios.scenarios.length} сценариев параметров…`,
    });
    try {
      const artifact = await buildDecision({
        net,
        spec: economics,
        candidates,
        scenarios,
        meta: { seed, replications, warmup, horizon, source: get().origin?.taskId ?? 'конструктор' },
        bottleneck: { node: result.agreement.bySeries, migrations: result.migrations },
        ...(causeNoteOf(result.perStation) !== undefined ? { causeNote: causeNoteOf(result.perStation)! } : {}),
        run: async (variant) => {
          const cfg = toNetworkCfg(variant);
          const reps: RunResult[] = [];
          for (let r = 0; r < replications; r++) {
            // тик перед КАЖДОЙ репликацией — как в run()/buildCurve: иначе блокировка
            // event-loop растёт линейно по R и вкладка перестаёт дышать
            await new Promise((resolve) => setTimeout(resolve, 0));
            reps.push(simulate(cfg, { seed, replication: r, warmup, horizon }));
          }
          return reps;
        },
        onProgress: (done, total, what) => {
          set({ message: `Артефакт: прогон ${done}/${total} — ${what}` });
        },
      });
      const fresh = get();
      // те же два гарда, что у кривой (ревью Ф24): сеть и цены могли смениться прямо
      // во время расчёта, и вердикт лёг бы в стор про другую систему
      if (fresh.net !== net) {
        set({ message: '⚠ Сеть изменилась во время расчёта — артефакт отброшен.' });
        return;
      }
      if (fresh.economics !== economics) {
        set({ message: '⚠ Цены изменились во время расчёта — артефакт отброшен, запусти заново.' });
        return;
      }
      if (fresh.warmup !== warmup || fresh.horizon !== horizon
        || fresh.seed !== seed || fresh.replications !== replications) {
        set({ message: '⚠ Окно прогона изменилось во время расчёта — артефакт отброшен, запусти заново.' });
        return;
      }
      // ревью-5: в сообщении тоже — иначе «Выгода $6 278» без оговорки читается как деньги бизнеса
      set({ decision: artifact, message: `📄 ${artifact.pricesNote ? `⚠ ${artifact.pricesNote} ` : ''}${artifact.verdict.text}` });
    } catch (e) {
      set({ message: `Ошибка расчёта артефакта: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ decisionRunning: false });
    }
  },

  /**
   * W4b (М5): карточка «что изменить» из рычагов модели. Тот же перебор `optimize`, что у `ops optimize`
   * (сид, повторы, окно — прогона схемы; каждый вариант — `simulate` на тех же сидах). Флаг занятости — общий с
   * артефактом решения (одна вкладка, один расчёт за раз).
   * Б-399: занято (перебор или артефакт уже идёт) — второй не стартует (иначе первый, закончив, снял бы флаг под
   * идущим вторым); сеть или окно прогона сменились во время перебора — карточка отброшена (её числа — про другое).
   */
  buildLeverCard: async () => {
    const { net, seed, replications, warmup, horizon } = get();
    if (get().decisionRunning) {
      set({ message: '⏳ Уже считается (перебор рычагов или артефакт решения) — дождитесь конца.' });
      return;
    }
    if ((net.levers ?? []).length === 0) {
      set({ message: '⛔ Рычагов в модели нет — задайте net.levers (правки с ценой в неделю).' });
      return;
    }
    set({ decisionRunning: true, leverCard: null, leverCardError: null, message: `Перебираю рычаги модели (${(net.levers ?? []).length})…` });
    try {
      const report = await optimize(net, async (variant, opts) => {
        const cfg = toNetworkCfg(variant);
        const reps: RunResult[] = [];
        const R = opts?.replications ?? replications;
        for (let r = 0; r < R; r++) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          reps.push(simulate(cfg, { seed: opts?.seed ?? seed, replication: r, warmup, horizon }));
        }
        return reps;
      }, horizon - warmup, { seed });
      const fresh = get();
      if (fresh.net !== net) {
        set({ message: '⚠ Сеть изменилась во время перебора — карточка отброшена.' });
        return;
      }
      const run: LeverRun = { seed, replications, warmup, horizon };
      if (!sameLeverRun(fresh, run)) {
        set({ message: '⚠ Окно прогона изменилось во время перебора — карточка отброшена, переберите заново.' });
        return;
      }
      const card = leverCard(net, report);
      set({ leverCard: { net, run, report, card }, message: `📄 ${card.verdict}` });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // Б-451: отказ — в стор с сетью и прогоном (панель «Отчёт» показывает его разделом), а не только сообщением
      set({ leverCardError: { net, run: { seed, replications, warmup, horizon }, error }, message: `Ошибка перебора рычагов: ${error}` });
    } finally {
      set({ decisionRunning: false });
    }
  },

  /**
   * Ф24: перебор числа серверов на станции с подсчётом денег.
   * Чанками по точкам (как run: аудит-1 про фриз вкладки) и с ТЕМ ЖЕ бюджетом
   * событий, что у обычного прогона — ревью Ф23 показало, как отдельная кнопка
   * обходит гейт и морозит вкладку на 8 секунд.
   */
  buildCurve: async (stationId) => {
    const { net, seed, replications, warmup, horizon, economics } = get();
    const errors = validateSandbox(net, { horizon, replications }).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Кривая невозможна: ${errors[0]!.text}` });
      return;
    }
    const st = net.stations.find((s) => s.id === stationId);
    if (!st) {
      set({ message: `⛔ Станции «${stationId}» нет в сети.` });
      return;
    }
    /**
     * 🔴 Ревью-Б3 (HIGH): у станции из пула `servers` не действует — движок
     * переписывает его числом людей с навыком. Кривая перебирала эту ручку и
     * получала ОДИНАКОВУЮ физику при растущей цене (замер ревьюера: ρ=0.8161 и
     * p95=10.652 на всех c от 1 до 6, cost 31325 → 40325), после чего честно
     * объявляла «выгоднее всего c=1». Совет, купленный на ручке, которая ничего
     * не делает, хуже отсутствия совета.
     */
    if (st.staffedBy === 'pool') {
      set({
        message:
          `⛔ Кривая по «${stationId}» невозможна: станция берёт людей из пула, и число приборов у неё `
          + 'не действует. Меняй состав пула (кого добавить, кого чему научить) — это и есть её мощность.',
      });
      return;
    }
    // диапазон вокруг текущего значения: минимум 1, максимум +5 к текущему
    const range: number[] = [];
    for (let c = Math.max(1, st.servers - 2); c <= st.servers + 4 && c <= MAX_SERVERS; c++) range.push(c);
    // ревью Ф24 (M-7): бюджет защищает от ФРИЗА одного синхронного куска, а кривая
    // идёт чанками — сравнивать всю серию с тем же потолком значило требовать от
    // пользователя менять физику задачи ради её же экономики. Гейт — на одну
    // конфигурацию, про длительность серии просто предупреждаем
    const perConfig = estimateEventCount(net, horizon, replications);
    if (perConfig > SANDBOX_EVENT_BUDGET) {
      set({ message: `⛔ Кривая невозможна: одна конфигурация даёт ~${Math.round(perConfig)} событий (бюджет ${SANDBOX_EVENT_BUDGET}); снизь λ/horizon/репликации` });
      return;
    }
    const totalEvents = perConfig * range.length;

    set({
      curveRunning: true,
      curve: null,
      message: `Считаю кривую по ${stationId} (${range.length} конфигураций, ~${Math.round(totalEvents / 1000)}k событий)…`,
    });
    try {
      // связь по ЗНАЧЕНИЮ, а не по порядку итерации (ревью Ф24, L-3): раньше колбэк
      // игнорировал переданный вариант и отдавал прогоны по счётчику
      const byServers = new Map<number, RunResult[]>();
      for (let i = 0; i < range.length; i++) {
        const c = range[i]!;
        set({ message: `Кривая ${stationId}: конфигурация ${i + 1}/${range.length} (c=${c})…` });
        const variant: SandboxNet = {
          ...net,
          stations: net.stations.map((s) => (s.id === stationId ? { ...s, servers: c } : s)),
        };
        const cfg = toNetworkCfg(variant);
        const reps: RunResult[] = [];
        for (let r = 0; r < replications; r++) {
          // тик перед КАЖДОЙ репликацией, как в run() (ревью Ф24, M-8: раньше
          // блокировка event-loop росла линейно по R — замер 187 мс против 57 мс)
          await new Promise((resolve) => setTimeout(resolve, 0));
          reps.push(simulate(cfg, { seed, replication: r, warmup, horizon }));
        }
        byServers.set(c, reps);
      }
      const fresh = get();
      if (fresh.net !== net) {
        set({ message: '⚠ Сеть изменилась во время расчёта — кривая отброшена.' });
        return;
      }
      // ревью Ф24 (H-4): цены могли смениться прямо во время расчёта, и кривая
      // ложилась в стор со СТАРЫМ прайсом при новых числах в панели
      if (fresh.economics !== economics) {
        set({ message: '⚠ Цены изменились во время расчёта — кривая отброшена, запусти заново.' });
        return;
      }
      const curve = buildCostCurve(net, stationId, range, economics, (variant) => {
        const c = variant.stations.find((s) => s.id === stationId)!.servers;
        return byServers.get(c)!;
      }, warmup);
      // ревью-2: окно — такой же параметр расчёта, как сеть и цены. Проверка
      // здесь ловит и будущие пути, которые забудут выставить свой флаг
      if (fresh.warmup !== warmup || fresh.horizon !== horizon
        || fresh.seed !== seed || fresh.replications !== replications) {
        set({ message: '⚠ Окно прогона изменилось во время расчёта — кривая отброшена, запусти заново.' });
        return;
      }
      set({ curve, message: `💰 Кривая по ${stationId}: ${curve.verdict.text}` });
    } catch (e) {
      set({ message: `Ошибка расчёта кривой: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ curveRunning: false });
    }
  },

  setFrame: (i) => {
    const tl = get().result?.timeline;
    if (i === null || !tl || tl.length === 0) {
      set({ frame: null });
      return;
    }
    set({ frame: Math.max(0, Math.min(tl.length - 1, Math.trunc(i))) });
  },

  select: (id) => set({ selectedId: id }),
  setSeed: (n) => {
    if (!Number.isFinite(n)) return;
    /**
     * 🔴 РЕВЬЮ-3 (MED): ГАРД БЫЛ ПРИШИТ К ОДНОМУ ПАРАМЕТРУ. Окно защитили, а
     * сид и репликации — нет: `buildCurve` → `setSeed(7)` обнуляет кривую, и
     * концом расчёта она ВОСКРЕСАЕТ в стор, посчитанная на сиде 42. Тот же
     * дефект, что чинили для окна, — просто другой конъюнкт.
     */
    const busy = get();
    if (busy.running || busy.curveRunning || busy.decisionRunning) {
      set({ message: '⏳ Идёт расчёт — сид менять нельзя: результат будет про другой прогон.' });
      return;
    }
    // В3 (ревью L2): результат обнулён — «✅ Прогон готов» не должен оставаться на экране
    // В3 (ревью): сказать, когда снято ХОТЬ что-то — прогон, кривая или решение
    set({ seed: Math.trunc(n), result: null, frame: null, curve: null, decision: null, ...(hadResults(get()) ? { message: `Сид изменён — сняты: ${heldResults(get()).join(', ')}. Нажми ▶ Прогон схемы.` } : {}) });
  },
  setAutoPrecision: (on) => {
    if (get().running) return;
    set({ autoPrecision: on, result: null, frame: null, ...(hadResults(get()) ? { message: `Добор точности ${on ? 'включён' : 'выключен'} — нажми ▶ Прогон схемы.` } : {}) });
  },

  setReplications: (n) => {
    if (!Number.isFinite(n)) return;
    const busyR = get();
    if (busyR.running || busyR.curveRunning || busyR.decisionRunning) {
      set({ message: '⏳ Идёт расчёт — число репликаций менять нельзя: результат будет про другой прогон.' });
      return;
    }
    // ревью 87ba3fb №2: потолок — как у добора (200): иначе прогон с добором по шапке не повторить
    const replications = Math.max(1, Math.min(PRECISION_MAX_REPS, Math.trunc(n)));
    // ревью 87ba3fb №1: то же число, что уже стоит, — не выбор, добор не выключаем
    if (replications === busyR.replications) return;
    // R входит в бюджет событий → issues пересчитываем; origin.modified НЕ трогаем
    // (R — параметр прогона, не правка сети)
    set({
      replications,
      // калькулятор 12.11: явно заданное R — осознанный выбор (поле эксперта, `--R` в CLI): добор точности выключен;
      // «↺ Сброс» возвращает его
      autoPrecision: false,
      // В3 (ревью L2): прежний прогон снят — сказать об этом, а не оставлять «✅ Прогон готов»
      ...(hadResults(get()) ? { message: `Число репликаций изменено — сняты: ${heldResults(get()).join(', ')}. Нажми ▶ Прогон схемы.` } : {}),
      result: null,
      frame: null,
      curve: null, // кривая считалась на другом R
      decision: null, // и артефакт тоже: R входит в оценку шума прогона
      issues: validateSandbox(get().net, { horizon: get().horizon, replications, eventBudget: runBudget(replications) }),
    });
  },

  /**
   * ОКНО ПРОГОНА — прогрев и горизонт ОДНИМ действием (долг Ф51-Б2).
   *
   * 🔴 Зачем сеттер вообще: диагностика выхода на режим меряет, что при ρ=0.95
   * дефолтного прогрева 1000 не хватает и нужно ~2850 (2.9×), — и до сих пор
   * применить это было НЕЧЕМ: прогрев жил константой, сеттера не существовало.
   * Диагноз, который нельзя исполнить, по правилу проекта не существует.
   *
   * ⚠ Почему одним сеттером, а не двумя. Наблюдение идёт на окне
   * `horizon − warmup`: подняв один прогрев, человек молча УКОРАЧИВАЕТ окно и
   * платит за честный старт потерей точности — ровно тем, ради чего Б2 и
   * делался. Поэтому оба числа задаются вместе, а вызывающий явно решает,
   * сохранить ли окно (кнопка панели говорит это словами на себе).
   *
   * Кламп физический: окно обязано остаться положительным, иначе прогон
   * посчитает ноль наблюдений и выдаст пустые метрики как результат.
   */
  setRunWindow: (warmupRaw, horizonRaw) => {
    if (!Number.isFinite(warmupRaw) || !Number.isFinite(horizonRaw)) return;
    /**
     * 🔴 РЕВЬЮ (HIGH-3): ГОНКА С ЧАНКОВАННЫМ ПРОГОНОМ. `run()` идёт репликациями
     * через макротик, и окно можно было сменить ПОСРЕДИ него. Замер: стор
     * 3000/10000, шапка результата 1000/8000, а на экране «✅ Прогон готов» —
     * `result: null`, поставленный этим сеттером, ВОСКРЕСАЛ концом прогона, и
     * предупреждение «Запусти ▶ заново» затирала зелёная галочка.
     *
     * Пересчитать, как с порогом SLO, здесь НЕЛЬЗЯ: от окна зависит сама физика
     * (что считать разгоном и сколько наблюдать), а не доли поверх готовой
     * выборки. Поэтому — честный отказ: окно меняют между прогонами.
     */
    /**
     * 🔴 РЕВЬЮ-2 (BLOCKER): ГАРД БЫЛ ПРИШИТ К ОДНОМУ ВЫЗЫВАЮЩЕМУ. Он смотрел
     * только на `running`, а долгих операций три: `buildCurve` ставит
     * `curveRunning`, `buildDecisionArtifact` — `decisionRunning`. Замер: окно
     * менялось прямо во время кривой, и обнулённая было `curve` ВОСКРЕСАЛА
     * концом расчёта — ровно то, против чего гард и написан.
     */
    const st = get();
    if (st.running || st.curveRunning || st.decisionRunning) {
      set({ message: '⏳ Идёт расчёт — окно менять нельзя: от него зависит сама физика. Дождись конца и повтори.' });
      return;
    }
    const warmup = Math.max(0, Math.trunc(warmupRaw));
    const horizon = Math.max(warmup + MIN_OBSERVED_WINDOW, Math.trunc(horizonRaw));
    const clamped = horizon !== Math.trunc(horizonRaw);
    const held = heldResults(get()); // ревью-4: назвать, что снимет смена окна
    set({
      warmup,
      horizon,
      // всё, что посчитано на ДРУГОМ окне, обязано умереть: и запись, и кривая,
      // и артефакт решения — иначе на экране числа двух разных прогонов
      result: null,
      frame: null,
      curve: null,
      decision: null,
      // горизонт входит в бюджет событий — как и в setReplications
      issues: validateSandbox(get().net, { horizon, replications: get().replications, eventBudget: runBudget(get().replications) }),
      message: clamped
        ? `Окно: прогрев ${warmup}, горизонт поднят до ${horizon} — наблюдать нужно хотя бы ${MIN_OBSERVED_WINDOW} единиц времени.`
        : `Окно прогона: прогрев ${warmup}, горизонт ${horizon} (наблюдение ${horizon - warmup}).${held.length > 0 ? ` Сняты: ${held.join(', ')}.` : ''} Запусти ▶ заново.`,
    });
  },

  setSource: (patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (get().challenge !== null) {
      // Ф20: при активном челлендже источник залочен (demand фиксирован)
      set({ message: `🔒 λ/cv источника залочены челленджем «${get().challenge!.title}» — «✕ выйти», чтобы разлочить.` });
      return;
    }
    const net = get().net;
    const source = { ...net.source, ...patch };
    // `profile: undefined` в патче с КЛЮЧОМ означает «убрать профиль», а не
    // «оставить как было»: спред такое не различает, поэтому поле удаляется явно
    if ('profile' in patch && patch.profile === undefined) delete source.profile;
    // Ф50-Б1: то же для терпения — «убрать» значит «ждёт сколько угодно», и это
    // должно отличаться от «оставить как было» (иначе поле не выключить)
    if ('patienceMean' in patch && patch.patienceMean === undefined) { delete source.patienceMean; delete source.patienceShape; delete source.patienceCv; } // U3-П13 (Б-867): форма без среднего — ошибка проверки
    // калькулятор 11.11: форма «по умолчанию» = поля нет (сеть без выбора идёт прежним путём бит-в-бит)
    if ('shape' in patch && patch.shape === undefined) delete source.shape;
    // честность 07.11: вписал своё число — «не задано» снимается
    const typed = (['lambda', 'cv'] as const).filter((f) => f in patch && patch[f] !== net.source[f]).map((f) => `source.${f}`);
    set(withNet(dropGaps({ ...net, source, stations: net.stations }, typed), get()));
  },

  updateStation: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) => {
      if (s.id !== id) return s;
      const nx = { ...s, ...patch };
      // inputCap: undefined в patch с ключом = «стереть» (∞)
      if ('inputCap' in patch && patch.inputCap === undefined) delete nx.inputCap;
      // Ф50-Б2: то же для расписания смен — «убрать» значит «круглосуточно»
      if ('staffing' in patch && patch.staffing === undefined) delete nx.staffing;
      // П3: режим раздачи — «убрать» значит «любой свободный»
      if ('dispatch' in patch && patch.dispatch === undefined) delete nx.dispatch;
      // В8: «убрать согласование»
      if ('approval' in patch && patch.approval === undefined) delete nx.approval;
      // В7: «убрать планёрку»
      if ('meeting' in patch && patch.meeting === undefined) delete nx.meeting;
      // калькулятор 11.11: форма «по умолчанию» = поля нет
      if ('shape' in patch && patch.shape === undefined) delete nx.shape;
      return nx;
    });
    // честность 07.11: вписал своё число — «не задано» снимается
    const old = net.stations.find((s) => s.id === id);
    const typed = STATION_FIELDS.filter((f) => f in patch && old !== undefined && patch[f] !== old[f]).map((f) => `${id}.${f}`);
    set(withNet(dropGaps({ ...net, stations }, typed), get()));
  },

  setResourceBlock: (resourceId, block) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const nx = { ...r };
      if (block === undefined) delete nx.presenceBlock; else nx.presenceBlock = block;
      return nx;
    });
    set(withNet({ ...net, resources }, get()));
  },

  setNetExtras: (patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const nx: SandboxNet = { ...get().net };
    // П3: цели калибровки, цены находок, рычаги, цель оптимизации — undefined с ключом = «убрать»
    for (const k of ['calibration', 'costs', 'levers', 'optimize'] as const) {
      if (!(k in patch)) continue;
      if (patch[k] === undefined) delete nx[k]; else (nx as unknown as Record<string, unknown>)[k] = patch[k];
    }
    set(withNet(nx, get()));
  },

  setLabel: (id, label) => {
    const net = get().net;
    const stations = net.stations.map((s) => (s.id === id ? { ...s, label } : s));
    // label не влияет ни на валидацию, ни на числа — result сохраняем
    // ревью 4ab9b64: строка «не на замере» называет шаги по имени — пересчитать
    const next = { ...net, stations };
    const d = get().decision;
    set({ net: next, ...(d !== null ? { decision: { ...d, marksNote: marksNote(next), confidenceNote: confidenceNote(next) } } : {}) });
  },

  setGpiDomains: (domains, source) => set({ gpiDomains: domains, gpiDomainsSource: source }),

  setBusiness: (id, patch) => {
    try {
      // тексты не меняют физику → мимо withNet: прогон, кривая и вердикт живы
      set({ net: setBusinessInfo(get().net, id, patch), message: '' });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setDepartment: (id, name) => {
    try {
      // отдел не меняет физику → мимо withNet (как setBusiness): прогон, кривая и вердикт живы
      // Б-281: но в историю ↶/↷ и «сцена изменена» — через withOrgNet; в СТОП-фазе разрешён (П10, косметика)
      // Б-300 (владелец 24.11): в СТОП-фазе — только заведённый отдел (или снять): новое имя завело бы отдел, а
      // состав отделов в СТОП заперт (orgAddDepartment)
      if (netEditBlocked() && name.trim() !== '' && findDepartment(get().net, name) === undefined) {
        set({ message: `${DIAGNOSIS_LOCK_MESSAGE} Отдел шага сейчас — только из заведённых: «${name.trim()}» нет.` });
        return;
      }
      set(withOrgNet(setStationDepartment(get().net, id, name), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setQueueUntilShift: (id, why) => {
    // Б-412: в СТОП-фазе — нет: «принятое допущение» меняет смысл находки L004, а находки сейчас и разбирают
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const t = why.trim();
    // та же граница, что у разбора файла (importSandbox): непустая строка до 300 символов
    if (t.length > QUEUE_UNTIL_SHIFT_MAX) {
      set({ message: `⛔ Допущение не принято: ${t.length} символов — нужно до ${QUEUE_UNTIL_SHIFT_MAX} (почему очередь до смены — норма).` });
      return;
    }
    const net = get().net;
    if (!net.stations.some((s) => s.id === id)) return;
    const stations = net.stations.map((s) => {
      if (s.id !== id) return s;
      const { queueUntilShift: _q, ...rest } = s;
      return t === '' ? rest : { ...rest, queueUntilShift: t };
    });
    // не физика → мимо withNet (как отдел шага): прогон жив; в историю ↶/↷ и «сцена изменена» — через withOrgNet
    set(withOrgNet({ ...net, stations }, get()));
  },

  orgRenameDepartment: (id, title) => {
    try {
      // Б-281: подпись отдела — как имя шага (setLabel): косметика, мимо истории (↶/↷ её не откатывают —
      // keepDescriptions), сцену не меняет; правится по букве — история на каждую букву была бы мусором
      set({ net: updateDepartment(get().net, id, { title }), message: '' });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  orgAddDepartment: (title) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    set(withOrgNet(addDepartmentTo(get().net, title), get()));
  },

  orgRemoveDepartment: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    set(withOrgNet(removeDepartmentFrom(get().net, id), get()));
  },

  orgUpdateRole: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    try {
      set(withOrgNet(updateDepartment(get().net, id, patch), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  orgSetPersonDepartment: (personId, depId) => {
    // Б-326 (владелец 24.11): в СТОП-фазе — как у шага (Б-300): выбрать заведённый отдел или снять можно, нового —
    // нет (состав отделов в СТОП заперт, orgAddDepartment)
    if (netEditBlocked() && depId !== undefined && !(get().net.departments ?? []).some((d) => d.id === depId)) {
      set({ message: `${DIAGNOSIS_LOCK_MESSAGE} Отдел человека сейчас — только из заведённых: «${depId}» нет.` });
      return;
    }
    try {
      set(withOrgNet(setPersonDepartmentIn(get().net, personId, depId), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  orgSetPersonIncome: (personId, income) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    try {
      set(withOrgNet(setPersonIncomeIn(get().net, personId, income), get()));
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setParamMark: (path, mark) => {
    try {
      // метка не меняет физику → мимо withNet (как setBusiness): прогон, кривая и вердикт живы
      // ревью 4ab9b64: …но строка «не на замере» в карточке решения — про метки, её пересчитать
      const net = setMark(get().net, path, mark);
      const d = get().decision;
      set({ net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(net), confidenceNote: confidenceNote(net) } } : {}) });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  enterParamNumber: (path, input) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      const ch = get().challenge;
      if (ch !== null && path.startsWith('source.')) throw new Error(`λ/cv источника залочены челленджем «${ch.title}» — «✕ выйти», чтобы разлочить`);
      applyEnter(enterNumber(get().net, path, input));
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  addClaim: (input) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      // утверждение — запись, не физика: прогон и решение живы (в модель число идёт только принятием)
      set({ net: addClaimTo(get().net, input), message: '' });
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  takeClaimRange: (path) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      // ревью d8de4bb (L4): метки чисел входа под челленджем — как у ввода числа
      const ch = get().challenge;
      if (ch !== null && path.startsWith('source.')) throw new Error(`λ/cv источника залочены челленджем «${ch.title}» — «✕ выйти», чтобы разлочить`);
      // вилка — метка числа (описание, не физика): как setParamMark — прогон жив, строки карточки решения пересчитать
      const net = takeClaimRangeIn(get().net, path);
      const d = get().decision;
      set({ net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(net), confidenceNote: confidenceNote(net) } } : {}) });
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  removeClaim: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    set({ net: removeClaimFrom(get().net, id) });
  },

  acceptClaim: (id) => {
    try {
      if (netEditBlocked()) throw new Error(DIAGNOSIS_LOCK_MESSAGE);
      const c = (get().net.claims ?? []).find((x) => x.id === id);
      const ch = get().challenge;
      if (ch !== null && c?.path?.startsWith('source.')) throw new Error(`λ/cv источника залочены челленджем «${ch.title}» — «✕ выйти», чтобы разлочить`);
      applyEnter(acceptClaimIn(get().net, id));
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      set({ message: `⛔ ${why}` });
      return why;
    }
  },

  retagParamMark: (path, tag) => {
    try {
      const net = retagMark(get().net, path, tag);
      const d = get().decision;
      set({ net, message: '', ...(d !== null ? { decision: { ...d, marksNote: marksNote(net), confidenceNote: confidenceNote(net) } } : {}) });
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  setEdge: (id, index, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const cur = get().net;
    const old = cur.stations.find((s) => s.id === id)?.out[index];
    // Б2: метка доли ребра, у которого сменилась цель, — о прежнем переходе (снимается, если ребро — её хозяин)
    const net = old !== undefined && patch.to !== undefined && patch.to !== old.to ? dropLeavingMark(cur, id, index) : cur;
    const stations = net.stations.map((s) =>
      s.id === id ? { ...s, out: s.out.map((e, i) => (i === index ? retarget(e, patch) : e)) } : s,
    );
    set(withNet({ ...net, stations }, get()));
  },

  addEdge: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) =>
      s.id === id ? { ...s, out: [...s.out, { to: 'SINK', prob: 0 }] } : s,
    );
    set(withNet({ ...net, stations }, get()));
  },

  addRework: (id, to, p) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const st = net.stations.find((s) => s.id === id);
    if (st === undefined) return;
    let out: SandboxEdge[];
    // прежние возвраты шага (и самопетля) не ужимаются — остаток делят выходы вперёд
    const keep = new Set(loopEdges(net).filter((e) => e.from === id).map((e) => e.to));
    try { out = withRework(st.out, to, p, keep); } catch (e) { set({ message: `⛔ Возврат: ${e instanceof Error ? e.message : String(e)}` }); return; }
    const stations = net.stations.map((s) => (s.id === id ? { ...s, out } : s));
    const nm = (x: string) => net.stations.find((s) => s.id === x)?.label?.trim() || x;
    set({ ...withNet({ ...net, stations }, get()), message: `↩ Возврат на доработку: «${nm(id)}» → «${nm(to)}» ${pctText(p)}; выходы вперёд разделили остаток в прежней пропорции, прежние возвраты не тронуты.` });
  },

  setRetryLoop: (id, p, repeats, pause) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const st = net.stations.find((s) => s.id === id);
    if (st === undefined) return;
    const keep = new Set(loopEdges(net).filter((e) => e.from === id && !e.retry).map((e) => e.to));
    let out: SandboxEdge[];
    try { out = withRetryLoop(st.out, id, p, repeats, pause, keep); } catch (e) { set({ message: `⛔ Повтор: ${e instanceof Error ? e.message : String(e)}` }); return; }
    const stations = net.stations.map((s) => (s.id === id ? { ...s, out } : s));
    const nm = st.label?.trim() || id;
    const line = retryText(out.find((e) => e.to === id && e.retry !== undefined)!, id, unitShort(net.costs?.unitsPerWeek), (x) => x);
    set({ ...withNet({ ...net, stations }, get()), message: `🔁 Повтор попытки у «${nm}»: ${line} (мёртвая очередь).` });
  },

  removeRetryLoop: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const st = net.stations.find((s) => s.id === id);
    const i = st?.out.findIndex((e) => e.to === id && e.retry !== undefined) ?? -1;
    if (st === undefined || i < 0) return;
    const p = st.out[i]!.prob;
    const keep = new Set(loopEdges(net).filter((e) => e.from === id && !e.retry).map((e) => e.to));
    const rest = st.out.reduce((a, e, j) => a + (j !== i && !keep.has(e.to) ? e.prob : 0), 0);
    if (!(rest > 0)) { set({ message: '⛔ Повтор: у шага нет выхода вперёд, которому вернуть долю' }); return; }
    const k = (rest + p) / rest;
    const out = st.out.filter((_, j) => j !== i).map((e) => (keep.has(e.to) ? e : { ...e, prob: e.prob * k }));
    const stations = net.stations.map((s) => (s.id === id ? { ...s, out } : s));
    // Б2: метка доли снятой самопетли (если петля — её хозяин)
    set({ ...withNet({ ...dropLeavingMark(net, id, i), stations }, get()), message: `🔁 Повтор попытки у «${st.label?.trim() || id}» снят — его доля вернулась выходам вперёд.` });
  },

  removeEdge: (id, index) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) =>
      s.id === id ? { ...s, out: s.out.filter((_, i) => i !== index) } : s,
    );
    // Б2: метка доли удалённого ребра не висит (если ребро — её хозяин; метка соседа в ту же цель цела)
    set(withNet({ ...dropLeavingMark(net, id, index), stations }, get()));
  },

  addStation: (afterId) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // ревью 07.11: петли узла (переделка на месте, возврат) остаются у него — те же, что холст рисует дугой
    const loopTo = afterId === null ? undefined : new Set(loopEdges(get().net).filter((l) => l.from === afterId).map((l) => l.to));
    const note = addStationRetryNote(get().net, afterId, loopTo);
    const raw = addStationPure(get().net, afterId, loopTo);
    const added = raw.stations.find((s) => !get().net.stations.some((p) => p.id === s.id));
    // честность 07.11: 1/1/1 нового шага — заглушка, а не данные бизнеса
    const next = added === undefined ? raw : markGaps(raw, STATION_FIELDS.map((f) => `${added.id}.${f}`));
    set({ ...withNet(next, get()), selectedId: added?.id ?? get().selectedId, ...(note !== null ? { message: `⚠ ${note}.` } : {}) });
  },

  removeStation: (id, choice) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const reason = removeStationBlockReason(get().net, id) ?? removeStationRetryBlock(get().net, id, choice);
    if (reason !== null) {
      set({ message: `⚠ ${reason}.` });
      return;
    }
    const next = removeStationPure(get().net, id, choice);
    if (next === get().net) return;
    const sel = get().selectedId;
    // позиция удалённой ноды больше не нужна (id может быть переиспользован freshId)
    const positions = { ...get().positions };
    delete positions[id];
    set({ ...withNet(next, get()), positions, selectedId: sel === id ? next.stations[0]?.id ?? null : sel });
    // значения слоёв удалённого узла уходят в осиротевшие — сверкой после смены сети (ниже, subscribe)
  },

  /* ── Ф50-Б3: пул людей ──
     Правки пула идут через withNet: любой из них меняет физику прогона, значит
     прошлый результат больше не относится к этой сети и обязан быть сброшен. */

  setStationPooled: (id, pooled) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const stations = net.stations.map((s) => {
      if (s.id !== id) return s;
      const nx = { ...s };
      if (pooled) {
        nx.staffedBy = 'pool';
        // смены станции при пуле запрещены: они принадлежат человеку
        delete nx.staffing;
      } else {
        delete nx.staffedBy;
        // У7 (ревью LOW): режим раздачи есть только у станции из пула — иначе висел бы ошибкой без способа убрать
        delete nx.dispatch;
      }
      return nx;
    });
    /**
     * Переводя станцию на свои приборы, снимаем навыки на неё: иначе остался бы
     * «мёртвый» навык, который валидация объявит ошибкой, а человек не поймёт,
     * откуда она взялась — он-то переключал станцию, а не людей.
     */
    const stripped = pooled
      ? net.resources
      : (net.resources ?? []).map((r) => {
        const skills = { ...r.skills };
        delete skills[id];
        return { ...r, skills };
      });
    // человек без единого навыка не может остаться в модели (это ошибка
    // валидации), поэтому он выбывает — но МОЛЧА выбывать не имеет права
    const resources = stripped?.filter((r) => Object.keys(r.skills).length > 0);
    const lost = (stripped ?? []).length - (resources ?? []).length;
    set({
      ...withNet({ ...net, stations, ...(resources ? { resources } : {}) }, get()),
      /**
       * 🔴 Ревью-Б3 (MEDIUM): вместе с навыком исчезали имя и смена человека, и
       * об этом не говорилось ни слова. Пропажа данных обязана быть названной —
       * тогда видно, что откатить её можно кнопкой ↶.
       */
      ...(lost > 0
        ? { message: `⚠ «${id}» вернулась на свои приборы; ${lost} чел. без других навыков убрано из пула (↶ вернёт).` }
        : {}),
    });
  },

  addResource: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // Ф4 (R10): монотонный счётчик — удалённый R2 не отдаёт свои значения новому человеку
    const net = { ...get().net };
    const pid = freshPersonId(net);
    const pooled = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => s.id);
    // если пулевых станций ещё нет, первой станции сети включается пул: человек
    // без единого навыка бесполезен, а молча создать его — значит создать ошибку
    /**
     * 🔴 Ревью-Б3 (MEDIUM): пул включался всегда у ПЕРВОЙ станции, а не у
     * выбранной, и не снимал её смены — «+ человек» на станции с расписанием
     * сам создавал невалидную модель («смены станции и пул одновременно»),
     * которую человек не создавал.
     */
    const seed = get().selectedId ?? net.stations[0]?.id;
    const targets = pooled.length > 0 ? pooled : (seed !== undefined ? [seed] : []);
    const stations = pooled.length > 0
      ? net.stations
      : net.stations.map((s) => {
        if (s.id !== seed) return s;
        const nx = { ...s, staffedBy: 'pool' as const };
        delete nx.staffing; // смены при пуле принадлежат человеку
        return nx;
      });
    const skills: Record<string, number> = {};
    for (const sid of targets) skills[sid] = 1;
    const resources = [...(net.resources ?? []), { id: pid, skills }];
    set(withNet({ ...net, stations, resources }, get()));
  },

  removeResource: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).filter((r) => r.id !== id);
    // В8: человек согласовывал — согласование снимается и это НАЗВАНО (иначе сеть стала бы невалидной сама)
    const lost = net.stations.filter((s) => s.approval?.by === id);
    const stations = lost.length === 0 ? net.stations
      : net.stations.map((s) => (s.approval?.by === id ? (({ approval: _a, ...rest }) => rest)(s) : s));
    set({
      // ревью 532ba06 (H1): метка ставки удалённого человека — мусор
      ...withNet(dropMarksOf({ ...net, resources, stations }, `person.${id}.`), get()),
      ...(lost.length > 0 ? { message: `Снято согласование после: ${lost.map((s) => `«${s.label?.trim() || s.id}»`).join(', ')} — согласующего больше нет.` } : {}),
    });
  },

  setSkill: (resourceId, stationId, speed) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const skills = { ...r.skills };
      if (speed === undefined) delete skills[stationId];
      else skills[stationId] = speed;
      return { ...r, skills };
    });
    set(withNet({ ...net, resources }, get()));
  },

  setRate: (kind, id, rate) => {
    // ставка меняет денежный вывод — на время диагноза заперта, как правка сети
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return DIAGNOSIS_LOCK_MESSAGE; }
    if (rate !== undefined && !(Number.isFinite(rate) && rate >= 0)) {
      const why = 'ставка — число ≥ 0 (пусто — учебная цена прибора)';
      set({ message: `⛔ ${why}` });
      return why;
    }
    const net = get().net;
    const put = <T extends { id: string; rate?: number }>(x: T): T => {
      if (x.id !== id) return x;
      const { rate: _r, ...rest } = x;
      return (rate === undefined ? rest : { ...rest, rate }) as T;
    };
    const next = kind === 'station'
      ? { ...net, stations: net.stations.map(put) }
      : { ...net, resources: (net.resources ?? []).map(put) };
    // ставка — деньги, не физика: прогон валиден (как цены), кривая затрат и решение — нет; сцена — изменена
    const origin = get().origin;
    set({ net: next, curve: null, decision: null, message: '', ...(origin !== null ? { origin: { ...origin, modified: true } } : {}) });
    return null;
  },

  setResourceLabel: (resourceId, label) => {
    const net = get().net;
    // как и у станции, имя — косметика: результат прогона остаётся валидным
    const resources = (net.resources ?? []).map((r) => (r.id === resourceId ? { ...r, label } : r));
    set({ net: { ...net, resources } });
  },

  setResourceShift: (resourceId, shift, dropBlock) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const nx = { ...r };
      if (shift === undefined) delete nx.staffing;
      else nx.staffing = shift;
      if (dropBlock === true) delete nx.presenceBlock;
      return nx;
    });
    set(withNet({ ...net, resources }, get()));
  },

  setMultitask: (resourceId, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const resources = (net.resources ?? []).map((r) => {
      if (r.id !== resourceId) return r;
      const nx = { ...r };
      if ('concurrency' in patch) {
        if (patch.concurrency === undefined || patch.concurrency === 1) delete nx.concurrency;
        else nx.concurrency = patch.concurrency;
        // одно дело в руках — переключаться не с чего, цена теряет смысл
        if ((nx.concurrency ?? 1) === 1) delete nx.switchCost;
      }
      if ('switchCost' in patch) {
        if (patch.switchCost === undefined || patch.switchCost === 0) delete nx.switchCost;
        else nx.switchCost = patch.switchCost;
      }
      return nx;
    });
    set(withNet({ ...net, resources }, get()));
  },

  addClass: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const cur = net.source.classes ?? [];
    /**
     * Первый вызов создаёт СРАЗУ ДВА класса: один класс — это отсутствие
     * классов, и человек, нажавший кнопку, получил бы модель, которая ничего не
     * меняет, но выглядит настроенной. Приоритеты обязаны различаться, поэтому
     * второй получает следующий номер.
     */
    const add: SandboxClass[] = cur.length === 0
      ? [{ id: 'важный', share: 0.3, priority: 1 }, { id: 'обычный', share: 0.7, priority: 2 }]
      : [{ id: `класс ${cur.length + 1}`, share: 0.2, priority: Math.max(...cur.map((c) => c.priority)) + 1 }];
    /*
     * 🔴 Ф54-cls (найдено независимым ревью): новому классу не открыто ни одно
     * ограниченное ребро, и сеть сразу становится невалидной — кнопка «Прогон»
     * гаснет, а чинить надо каждое ребро руками. Инструмент не имеет права
     * ломать модель сам: новый тип получает доступ ко всем рёбрам, у которых
     * список задан явно. Сузить — решение человека, и оно видно словами.
     */
    const opened = mapNetEdges(net, (e) =>
      e.classes === undefined ? e : { ...e, classes: [...e.classes, ...add.map((c) => c.id)] });
    set(withNet({ ...opened, source: { ...net.source, classes: [...cur, ...add] } }, get()));
  },

  removeClass: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const rest = (net.source.classes ?? []).filter((c) => c.id !== id);
    // один класс — это то же самое, что классов нет: убираем поле целиком,
    // иначе модель осталась бы «настроенной» без единого следствия
    const source = { ...net.source };
    if (rest.length <= 1) delete source.classes;
    else source.classes = rest;
    /*
     * 🔴 Ф54-cls (найдено независимым ревью): рёбра продолжали ссылаться на
     * удалённый класс, и сеть становилась невалидной («класса «срочный» у
     * источника нет»). Прецедент рядом: `removeStation` чистит правила и навыки
     * ровно затем, чтобы инструмент не ломал модель сам.
     *
     * Ребро, потерявшее последний свой класс, становится ОБЩИМ, а не мёртвым:
     * «ребро, которым не идёт никто» — это ошибка, и создавать её удалением
     * класса нельзя.
     */
    const alive = new Set((source.classes ?? []).map((c) => c.id));
    const cleaned = mapNetEdges(net, (e) => {
      if (e.classes === undefined) return e;
      const kept = e.classes.filter((c) => alive.has(c));
      if (kept.length === 0 || kept.length === alive.size) {
        const { classes: _drop, ...rest2 } = e;
        return rest2;
      }
      return { ...e, classes: kept };
    });
    // ревью 532ba06 (H1): метки удалённого типа — мусор, и опасный: addClass выдаёт тот же id («обычный»), и новый
    // тип молча наследовал чужой «замер»
    // при одном оставшемся типе поле классов снимается целиком — тогда мусор и метки ОСТАВШЕГОСЯ: чистим всех ушедших
    const gone = (net.source.classes ?? []).map((c) => c.id).filter((c) => !alive.has(c));
    set(withNet(gone.reduce((n, c) => dropMarksOf(n, `class.${c}.`), { ...cleaned, source } as SandboxNet), get()));
  },

  updateClass: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const classes = (net.source.classes ?? []).map((c) => {
      if (c.id !== id) return c;
      const nx = { ...c, ...patch };
      if ('serviceMean' in patch && patch.serviceMean === undefined) delete nx.serviceMean;
      if ('serviceCv' in patch && patch.serviceCv === undefined) delete nx.serviceCv;
      return nx;
    });
    /*
     * Ф54-cls: переименовывать класс `updateClass` не умеет по типу
     * (`Partial<Omit<SandboxClass, 'id'>>`), поэтому рёбра трогать не нужно —
     * ссылка по id остаётся валидной. Если id когда-нибудь станет изменяемым,
     * маршруты придётся переписывать здесь же, иначе они укажут в пустоту.
     */
    set(withNet({ ...net, source: { ...net.source, classes } }, get()));
  },

  addRule: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    const used = new Set((net.rules ?? []).map((r) => r.id));
    let n = used.size + 1;
    while (used.has(`R${n}`)) n++;
    // по умолчанию следим за узким местом — станцией с самой длинной очередью по
    // аналитике; если её нет, за последней. Пороги 8/4 дают заметный гистерезис
    const target = net.stations[net.stations.length - 1]?.id;
    const rule: SandboxRule = {
      id: `R${n}`,
      watch: target !== undefined ? { kind: 'queue', station: target } : { kind: 'wip' },
      above: 8,
      below: 4,
    };
    set(withNet({ ...net, rules: [...(net.rules ?? []), rule] }, get()));
  },

  removeRule: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    set(withNet({ ...net, rules: (net.rules ?? []).filter((r) => r.id !== id) }, get()));
  },

  updateRule: (id, patch) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const net = get().net;
    // В4: undefined в правке = снять поле (реакция «+люди» → обратно «придержать вход», задержка → мгновенно)
    const drop = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    const rules = (net.rules ?? []).map((r) => (r.id === id ? drop({ ...r, ...patch }) : r));
    set(withNet({ ...net, rules }, get()));
  },

  addBranch: (parentId) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const prev = get().net;
    const raw = addBranchPure(prev, parentId);
    if (raw === prev) return;
    const added = raw.stations.find((s) => !prev.stations.some((p) => p.id === s.id));
    const next = added === undefined ? raw : markGaps(raw, STATION_FIELDS.map((f) => `${added.id}.${f}`));
    set({ ...withNet(next, get()), selectedId: added?.id ?? get().selectedId });
  },

  makeParallel: (stationId, k) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const prev = get().net;
    if (hasForkJoin(prev)) {
      set({ message: '⚠ Сборка уже есть: вложенные барьеры не поддержаны — сначала «разобрать сборку».' });
      return;
    }
    const block = makeParallelBlockReason(prev, stationId);
    if (block !== null) { set({ message: `⚠ ${block}.` }); return; }
    const next = makeParallelPure(prev, stationId, k);
    if (next === prev) {
      set({ message: '⚠ Параллельные ветки не созданы: нужна станция и k ≥ 2.' });
      return;
    }
    set({
      ...withNet(next, get()),
      selectedId: stationId,
      message: `⑂ «${stationId}» разложен на ${k} ветви со сборкой. Аналитический эталон для сетей с барьером не выведен — судите по замеру DES и границам max ≤ W ≤ Σ.`,
    });
  },

  unmakeParallel: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const prev = get().net;
    const next = unmakeParallelPure(prev);
    if (next === prev) return;
    set({ ...withNet(next, get()), selectedId: next.stations[0]?.id ?? null, message: '↩ Сборка разобрана — осталась первая ветвь.' });
  },

  setPosition: (id, pos) => {
    // косметика (как label): мимо withNet — прогон остаётся валидным.
    // гард (аудит-7): незнакомый id → игнор, ghost-ключи не копим
    // ('SRC'/'SINK' — легитимные ноды графа, их позиции тоже двигаются)
    const known =
      id === SANDBOX_SRC || id === SANDBOX_SINK || get().net.stations.some((s) => s.id === id);
    if (!known) return;
    set({ positions: { ...get().positions, [id]: pos } });
  },

  loadFromTask: (task, config, confirmed) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (confirmed !== true && !guardReplace(`сеть задачи «${task.title}»`, REPLACE_SCOPES.task)) return;
    const net = taskToSandboxNet(task, config);
    const taskSys = systemIdForTask(task.id);
    set({
      // система задачи живёт в памяти сессии (сеть задачи строится из условия, на диск не пишется);
      // значения узлов, которых в пересобранной сети нет, отсекаются
      systemId: taskSys,
      layerBoundary: true,
      layerValues: keepNetTargets(get().layerValues, taskSys, net),
      ...withNet(net, get()),
      positions: {},
      selectedId: net.stations[0]?.id ?? null,
      // свежая загрузка: modified=false (перекрывает withNet-овский modified)
      origin: { taskId: task.id, title: task.title, sloP95: task.slo.p95LeadTime, budget: task.budget, modified: false },
      // загрузка из задачи закрывает активный челлендж (иначе лок источника лжёт)
      challenge: null,
      challengeResult: null,
      message: `🔗 Загружено из задачи «${task.title}» (servers/buffer — твоё текущее решение). Экспериментируй: журнал не пишется.`,
    });
  },

  /**
   * Прогон: R репликаций @ops/core.simulate — ЧАНКАМИ по одной репликации на
   * макротик (аудит-1: синхронный цикл фризил вкладку, running не отрисовывался).
   * Сидирование бит-в-бит как у replicate: simulate(cfg, {seed, replication: r}).
   */
  run: async () => {
    const { net, seed, replications, warmup, horizon } = get();
    const errors = validateSandbox(net, { horizon, replications, eventBudget: runBudget(replications) }).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Прогон невозможен: ${errors[0]!.text}${errors.length > 1 ? ` (+ ещё ${errors.length - 1})` : ''}` });
      return;
    }
    set({ running: true, message: `Прогон DES (R=${replications}, seed=${seed})…` });
    try {
      const cfg = toNetworkCfg(net);
      // Ф21: телеметрия включена всегда — цена ×1.00 (замер perf.test), а без рядов
      // нечего выгружать и не на чем показывать, как рождается затор
      /**
       * Ф51-Б5: разрезы ряда просим ТОЛЬКО когда в сети есть, на что резать —
       * движок на лишний флаг отвечает исключением (jidoka), и просить их
       * «на всякий случай» значило бы уронить прогон обычной сети.
       * Ф5а: и только пока ряд влезает в потолок ядра — иначе план урезает
       * разрезы/точки и прогон называет это (validateSandbox — предупреждение).
       */
      const plan = sandboxTelemetryPlan(net);
      if ('error' in plan) throw new Error(plan.error);
      const bucket = telemetryBucket(horizon - warmup, plan, net);
      const cutByClass = plan.byClass && ((cfg.nodes.find((n) => n.kind === 'source') as { classes?: unknown[] } | undefined)?.classes?.length ?? 0) > 0;
      const cutByResource = plan.byResource && usesPool(cfg);
      const telemetry = {
        bucket,
        // У3: причины ожидания — только учёт (физика и прежние метрики бит-в-бит, замок ядра wait-cause.test.ts)
        waitCause: true as const,
        // У5: время прохода по классам — только учёт (замок ядра lead-by-class.test.ts)
        leadByClass: true as const,
        ...(cutByClass ? { byClass: true as const } : {}),
        ...(cutByResource ? { byResource: true as const } : {}),
      };
      /**
       * Ф51-Б1: наблюдение за распределением включено ВСЕГДА. Физику оно не
       * трогает (замок ядра `lead-dist.test.ts`: leadTimes поэлементно те же,
       * резервуар берёт свой поток ГСЧ), а без него панель снова показывала бы
       * два числа и прятала вторую горку. Порог SLO — единственная часть
       * настройки, которую задаёт человек.
       */
      const порогНаСтарте = get().sloThreshold;
      const cfgНаСтарте = distCfgFor(порогНаСтарте);
      // Ф5а: реплики независимы (свой поток ГСЧ по номеру) — считаются параллельно в воркерах,
      // числа те же, порядок тот же; без Worker (тесты) — по одной с макротиком, как было
      const exec = repExecutor();
      const runs = Array.from({ length: replications }, (_, r) => ({
        seed, replication: r, warmup, horizon, telemetry, distribution: cfgНаСтарте,
      }));
      const cutNote = 'error' in plan || plan.cut.length === 0 ? '' : ` · ряд без: ${plan.cut.join('; ')}`;
      set({ message: `Прогон DES: 0/${replications} реплик (seed=${seed}, параллельно ${Math.min(exec.parallel, replications)})…${cutNote}` });
      const reps: RunResult[] = await runReplications(cfg, runs, exec, (d, t) => {
        set({ message: `Прогон DES: ${d}/${t} реплик (seed=${seed})…${cutNote}` });
      });
      /**
       * Калькулятор 12.11 («стабильно и безальтернативно»): главные числа не должны зависеть от сида. Добираем
       * повторы с ПРОДОЛЖЕНИЕМ номеров (тот же сид → те же повторы → повтор по шапке тот же), пока самая неточная
       * величина «Сводки» не уложится в ±1% — до потолка повторов и событий. Не дотянули — сказано в итоге.
       */
      let precision: RunPrecision | undefined;
      if (get().autoPrecision) {
        let eventsPerRep = 0;
        try { eventsPerRep = estimateEventCount(net, horizon, 1); } catch { eventsPerRep = 0; }
        const maxReps = get().precisionMaxReps;
        const cap = maxRepsByEvents(eventsPerRep, replications, maxReps, get().precisionEventCap);
        for (;;) {
          const byKey = headlinePrecision(reps);
          const worst = worstOf(byKey);
          const want = nextReps(reps.length, worst.excess, cap);
          if (want <= reps.length || get().net !== net) {
            precision = precisionVerdict(reps.length, byKey, cap, maxReps);
            break;
          }
          const more = Array.from({ length: want - reps.length }, (_, k) => ({ ...runs[0]!, replication: reps.length + k }));
          const base = reps.length;
          set({ message: `Прогон DES: добираю точность — ${base}/${want} повторов…${cutNote}` });
          reps.push(...await runReplications(cfg, more, exec, (d) => {
            set({ message: `Прогон DES: добираю точность — ${base + d}/${want} повторов…${cutNote}` });
          }));
        }
      }
      const repCount = reps.length;
      if (get().net !== net) {
        // сеть правили во время чанкованного прогона — результат про СТАРУЮ сеть
        set({ message: '⚠ Сеть изменилась во время прогона — результат отброшен, запусти ▶ заново.' });
        return;
      }
      /**
       * 🔴 РЕВЬЮ (LOW-7): ГОНКА ПОРОГА. Прогон чанкованный, между репликациями
       * стоит макротик — и человек успевает изменить порог SLO прямо во время
       * прогона. `setSloThreshold` при этом правит СТАРЫЙ `result` (нового ещё
       * нет), а сюда мы приходили с `cfg`, снятым ДО цикла: в стор ложился
       * результат со СТАРЫМ порогом при новом `sloThreshold`.
       *
       * Экран деградировал честно (`sloVerdict` не находил порога и печатал
       * «Порог изменился…»), а вот ВЫГРУЗКА молча уносила старый порог в
       * `meta.distribution` и в `slo.csv` — то есть «шапка врёт», ровно тот
       * дефект, против которого написан `metaCsv`.
       *
       * Пересчёт ДЁШЕВ и физику не трогает: от порога зависят только доли
       * (`repsWithLeadDist`), а форма и выборка ожиданий — нет. Поэтому здесь не
       * «отбросить результат», как с сетью, а честно досчитать под текущий порог.
       */
      const порогСейчас = get().sloThreshold;
      const distCfg = порогСейчас === порогНаСтарте ? cfgНаСтарте : distCfgFor(порогСейчас);
      if (порогСейчас !== порогНаСтарте) {
        // ⚠ именно ЗДЕСЬ, до сборки result: ниже `distCfg` уходит и в leadDist,
        // и в meta, и в ctx — все три обязаны быть про ОДИН порог
        reps.splice(0, reps.length, ...repsWithLeadDist(reps, distCfg));
      }
      const overlay = analyticOverlay(net);
      const serversById: Record<string, number> = {};
      // В8: в рядах движка есть и скрытые шаги согласования — их мощность из развёрнутой сети
      for (const st of expandHidden(net).stations) serversById[st.id] = st.servers;
      const timeline = buildTimeline(reps[0]!, serversById);
      const perStation: SandboxStationResult[] = net.stations.map((st) => {
        const ms: StationMetrics[] = [];
        for (const r of reps) {
          const m = r.stations.find((x) => x.id === st.id);
          if (m) ms.push(m);
        }
        return {
          id: st.id,
          rho: mean(ms.map((m) => m.rho)),
          wq: mean(ms.map((m) => m.Wq)),
          lq: mean(ms.map((m) => m.Lq)),
          blockedShare: mean(ms.map((m) => m.blockedShare)),
          served: mean(ms.map((m) => m.served)),
          /**
           * Ф50-Б3 (находка ЖИВОГО замера): когда оверлей объявил себя
           * недоступным (`unavailable`), чисел у него НЕТ. Подставлять ноль —
           * значит печатать «ρ ан. 0.00 · Wq≈King 0.00» рядом с замером 2.40,
           * то есть ровно то правдоподобное враньё, против которого написан
           * сам механизм `unavailable`. Нет данных — это NaN и прочерк.
           */
          rhoAn: overlay.stations[st.id]?.rho ?? NaN,
          // У3: причины ожидания — среднее долей по репликациям; доля прибывших вне смены — среднее
          ...(ms.some((m) => m.waitCause !== undefined)
            ? {
              waitCause: {
                offShift: mean(ms.map((m) => m.waitCause?.offShift ?? 0)),
                busy: mean(ms.map((m) => m.waitCause?.busy ?? 0)),
                blocked: mean(ms.map((m) => m.waitCause?.blocked ?? 0)),
                other: mean(ms.map((m) => m.waitCause?.other ?? 0)),
                // Б-680: «ждут место/прибор» (шаг с `needs`) — без неё доли не сходились к 1 (кейсы: автосервис −42 %, ресторан −60 %)
                ...(ms.some((m) => m.waitCause?.asset !== undefined) ? { asset: mean(ms.map((m) => m.waitCause?.asset ?? 0)) } : {}),
              },
              arrivedOffShift: meanDefined(ms.map((m) => m.arrivedOffShift ?? NaN)).value,
            }
            : {}),
          wqAn: overlay.stations[st.id]?.wq ?? NaN,
          ...(st.staffing !== undefined || ms.some((m) => m.serversMean !== undefined)
            ? { serversMean: mean(ms.map((m) => m.serversMean ?? NaN)) }
            : {}),
          ...(ms.some((m) => m.abandoned !== undefined) ? { abandoned: mean(ms.map((m) => m.abandoned ?? 0)) } : {}),
          // Ф50-Б3: «сколько людей съедала станция» — величина, которая есть
          // всегда, в отличие от ρ при разделяемом пуле
          ...(ms.some((m) => m.poolLoad !== undefined) ? { poolLoad: mean(ms.map((m) => m.poolLoad ?? NaN)) } : {}),
          ...(ms.some((m) => m.rhoUndefined !== undefined) ? { rhoUndefined: 'shared-pool' as const } : {}),
          ...(ms[0]?.byClass !== undefined
            ? {
              byClass: ms[0].byClass.map((c0, k) => ({
                id: c0.id,
                priority: c0.priority,
                // среднее по репликациям С ДАННЫМИ + сколько их было (см. meanDefined)
                Wq: meanDefined(ms.map((m) => m.byClass?.[k]?.Wq ?? NaN)).value,
                WqP95: meanDefined(ms.map((m) => m.byClass?.[k]?.WqP95 ?? NaN)).value,
                replicationsWithData: meanDefined(ms.map((m) => m.byClass?.[k]?.Wq ?? NaN)).n,
                replications: ms.length,
                served: mean(ms.map((m) => m.byClass?.[k]?.served ?? NaN)),
                // Ф50-Б6: поле условное — есть только при терпении (иначе знаменатель
                // \«ушли\» на экране был бы нулём там, где уходов не бывает вовсе)
                ...(c0.abandonedCls !== undefined
                  ? { abandonedCls: mean(ms.map((m) => m.byClass?.[k]?.abandonedCls ?? NaN)) }
                  : {}),
              })),
            }
            : {}),
        };
      });
      /**
       * Ф50-Б3: итог по ЛЮДЯМ. Порядок — как в пуле, чтобы таблица не прыгала
       * между прогонами. Плашка «это не рейтинг» рисуется в панели: скорость
       * здесь смешана с тем, какие станции человеку достались (урок Б0).
       */
      const perResource = (net.resources ?? []).map((r) => {
        const ms = reps.map((rep) => rep.resources?.find((x) => x.id === r.id)).filter((x) => x !== undefined);
        return {
          id: r.id,
          utilization: mean(ms.map((m) => m!.utilization)),
          served: mean(ms.map((m) => m!.served)),
          switches: mean(ms.map((m) => m!.switches)),
          ...(ms.some((m) => m!.availableShare !== undefined)
            ? { availableShare: mean(ms.map((m) => m!.availableShare ?? NaN)) }
            : {}),
          ...(ms.some((m) => m!.concurrentMean !== undefined)
            ? {
              concurrentMean: mean(ms.map((m) => m!.concurrentMean ?? NaN)),
              multiShare: mean(ms.map((m) => m!.multiShare ?? NaN)),
              switchLost: mean(ms.map((m) => m!.switchLost ?? NaN)),
            }
            : {}),
          ...(ms.some((m) => m!.calls !== undefined)
            ? { calls: mean(ms.map((m) => m!.calls ?? NaN)), callTime: mean(ms.map((m) => m!.callTime ?? NaN)) }
            : {}),
          byStation: Object.keys(r.skills).map((sid) => ({
            station: sid,
            served: mean(ms.map((m) => m!.servedByStation.find((x) => x.station === sid)?.served ?? 0)),
          })),
        };
      });
      /** Ф50-Б5: итоги правил, среднее по репликациям. */
      const perRule = (net.rules ?? []).map((cfg) => {
        const ms = reps.map((rep) => rep.rules?.find((x) => x.id === cfg.id)).filter((x) => x !== undefined);
        return {
          id: cfg.id,
          fired: mean(ms.map((m) => m!.fired)),
          activeShare: mean(ms.map((m) => m!.activeShare)),
          // В4: ключи — только у правил, где движок их вернул
          ...(cfg.delay !== undefined ? { cancelled: mean(ms.map((m) => m!.cancelled ?? 0)) } : {}),
          ...(cfg.react !== undefined ? { addedTime: mean(ms.map((m) => m!.addedTime ?? 0)) } : {}),
        };
      });
      /** В8: итоги согласований (скрытые шаги развёртки), среднее по репликациям. */
      const perApproval = approvalSummaryMean(net, reps);
      /** В7: итоги планёрок (скрытые партии развёртки), среднее по репликациям. */
      const perMeeting = meetingSummaryMean(net, reps);
      /** Ф53: итоги дорог, среднее по репликациям. */
      const perTransit = (net.transits ?? []).map((cfg) => {
        const ms = reps.map((rep) => rep.transits?.find((x) => x.id === cfg.id)).filter((x) => x !== undefined);
        return {
          id: cfg.id,
          ...(cfg.label !== undefined ? { label: cfg.label } : {}),
          inTransitMean: mean(ms.map((m) => m!.inTransitMean)),
          inTransitVar: mean(ms.map((m) => m!.inTransitVar)),
          meanTime: mean(ms.map((m) => m!.meanTime)),
          entered: mean(ms.map((m) => m!.entered)),
          exited: mean(ms.map((m) => m!.exited)),
          blockedMean: mean(ms.map((m) => m!.blockedMean)),
          ...(cfg.batch !== undefined
            ? {
              heldMean: mean(ms.map((m) => m!.heldMean ?? NaN)),
              batches: mean(ms.map((m) => m!.batches ?? NaN)),
              meanBatch: mean(ms.map((m) => m!.meanBatch ?? NaN)),
            }
            : {}),
          ...(cfg.capacity !== undefined ? { refusedIn: mean(ms.map((m) => m!.refusedIn ?? NaN)) } : {}),
        };
      });
      /** Ф50-Б5: удержание запуска — по ИСТОЧНИКУ, очередь общая для правил. */
      const perHold = (reps[0]?.hold ?? []).map((h0) => {
        const ms = reps.map((rep) => rep.hold?.find((x) => x.source === h0.source)).filter((x) => x !== undefined);
        return {
          source: h0.source,
          offered: mean(ms.map((m) => m!.offered)),
          held: mean(ms.map((m) => m!.held)),
          heldMean: mean(ms.map((m) => m!.heldMean)),
          heldTime: mean(ms.map((m) => m!.heldTime)),
          heldAtEnd: mean(ms.map((m) => m!.heldAtEnd)),
          ...(ms.some((m) => m!.patienceIgnored) ? { patienceIgnored: true as const } : {}),
        };
      });
      const result: SandboxRunResult = {
        // заполняется ниже, когда посчитаны наблюдения: тут ещё нечем
        scarce: null,
        perStation,
        perRule,
        perApproval,
        perMeeting,
        perTransit,
        perHold,
        perResource,
        overlay,
        leadP50: mean(reps.map((r) => r.leadP50)),
        leadP95: mean(reps.map((r) => r.leadP95)),
        // У5: время прохода по классам — среднее по репликациям (как leadP95 «ср. по репликациям»)
        ...(reps[0]?.leadByClass !== undefined
          ? {
            leadByClass: reps[0].leadByClass.map((c0, k) => ({
              id: c0.id,
              n: mean(reps.map((r) => r.leadByClass?.[k]?.n ?? 0)),
              p50: meanDefined(reps.map((r) => r.leadByClass?.[k]?.p50 ?? NaN)).value,
              p95: meanDefined(reps.map((r) => r.leadByClass?.[k]?.p95 ?? NaN)).value,
            })),
          }
          : {}),
        // У12: деньги на находках — свёртка метрик КАЖДОЙ репликации кодом (не LLM), окно = horizon − warmup
        ...((): { money?: MoneyReport } => {
          const money = net.costs !== undefined ? moneyOfFindings(net, reps, horizon - warmup) : undefined;
          return money !== undefined ? { money } : {};
        })(),
        // У9: память пути — среднее по репликациям
        ...(reps[0]?.tagged !== undefined
          ? {
            tagged: reps[0].tagged.map((t0, k) => ({
              tag: t0.tag,
              departed: mean(reps.map((r) => r.tagged?.[k]?.departed ?? 0)),
              leadMean: meanDefined(reps.map((r) => r.tagged?.[k]?.leadMean ?? NaN)).value,
              leadP95: meanDefined(reps.map((r) => r.tagged?.[k]?.leadP95 ?? NaN)).value,
            })),
          }
          : {}),
        throughput: mean(reps.map((r) => r.throughput)),
        dropped: mean(reps.map((r) => r.dropped)), // среднее/реп, как остальные метрики
        dlq: mean(reps.map((r) => r.dlqCount)),
        abandoned: mean(reps.map((r) => r.abandoned ?? 0)),
        abandonedShare:
          reps.reduce((a, r) => a + r.arrivals, 0) > 0
            ? reps.reduce((a, r) => a + (r.abandoned ?? 0), 0) / reps.reduce((a, r) => a + r.arrivals, 0)
            : 0,
        dlqShare:
          reps.reduce((a, r) => a + r.arrivals, 0) > 0
            ? reps.reduce((a, r) => a + r.dlqCount, 0) / reps.reduce((a, r) => a + r.arrivals, 0)
            : 0,
        retryAttemptsPerEntity:
          reps.reduce((a, r) => a + r.arrivals, 0) > 0
            ? reps.reduce((a, r) => a + r.retry.attempts, 0) / reps.reduce((a, r) => a + r.arrivals, 0)
            : 0,
        successByAttempt: reps.reduce<number[]>((acc, r) => {
          r.retry.successByAttempt.forEach((v, i) => (acc[i] = (acc[i] ?? 0) + v));
          return acc;
        }, []),
        replications: repCount,
        ...(precision !== undefined ? { precision } : {}),
        /*
         * Ф27: агрегат сборки по репликациям.
         *
         * 🔴 Первая версия обещала в комментарии усреднение «по своим», а делала
         * иное — и ревью поймало это живым замером. Репликация, не собравшая в
         * окне НИ ОДНОЙ заявки, отдаёт assemblyMean = 0 и попадала в среднее
         * наравне с остальными, тогда как время ветвей усреднялось только по
         * дошедшим. Итог на экране: сборка 2542 против медленнейшей ветви 2689,
         * то есть панель ставила своё число ВНЕ собственной рамки и печатала
         * «в 0.97× дольше» — сборка выглядела БЫСТРЕЕ ветви, ровно наоборот
         * уроку фазы. Занижение доходило до −80% (5528 → 1106).
         *
         * Теперь: время сборки взвешивается по числу СОБРАННЫХ родителей
         * (`assembled`) — репликация без сборок не имеет права голоса, потому что
         * ей нечего сказать о времени сборки. Время ветви усредняется по своим
         * наблюдениям (`branchSojournCount`). Число ветвей берётся МАКСИМУМОМ по
         * репликациям, а не из нулевой: иначе «0 ветви» и рамка «∞ ≤ сборка ≤ 0».
         */
        ...(reps.some((r) => r.joins !== undefined && r.joins.length > 0)
          ? {
            // Ф27: агрегат — в logic/assembly-aggregate.ts, чтобы замки проверяли
            // ТОТ ЖЕ код, а не свою копию формулы (см. комментарий модуля)
            joins: aggregateJoins(reps),
            abortedParents: mean(reps.map((r) => r.forkJoin?.abortedParents ?? 0)),
          }
          : {}),
        // аудит-4: per-replication счёт против SLO задачи-источника (справочно,
        // НЕ критерий сдачи — сдача: passRate≥0.9, R=100, джиттер λ, бюджет)
        sloRepsOk:
          get().origin === null ? null : reps.filter((r) => r.leadP95 <= get().origin!.sloP95).length,
        // Ф51-Б1: форма по ОБЪЕДИНЁННОЙ выборке всех репликаций — см. pooledLeadDist
        leadDist: pooledLeadDist(reps, distCfg),
        reps,
        // telemetryBucket в шапке обязателен: без него повтор по выгрузке даст
        // прогон БЕЗ рядов, то есть не тот же самый результат (ревью-2).
        // distribution — по той же причине (Ф51-Б1): без него повтор даст прогон
        // без гистограммы и долей за порогом при той же шапке
        meta: {
          seed, replications: repCount, warmup, horizon, telemetryBucket: bucket,
          distribution: distCfg, source: get().origin?.taskId ?? 'конструктор',
        },
        // Ф23: запись строится по ПЕРВОЙ репликации — играть среднее по репликациям
        // нельзя, усреднение убивает ровно то, что мы показываем (рождение затора)
        timeline,
        agreement: compareBottleneck(timeline, reps[0]!.stations),
        // тот же RunContext, что строит Тренажёр: узлы, панели и выгрузка
        // читают ОДИН тип данных независимо от вкладки
        ctx: buildRunContext({
          source: 'sandbox',
          title: get().origin?.title ?? 'свободная сеть',
          net,
          reps,
          meta: {
            seed, replications: repCount, warmup, horizon, telemetryBucket: bucket,
            distribution: distCfg, source: get().origin?.taskId ?? 'конструктор',
          },
        }),
        migrations: migrationCount(timeline),
        maxQueue: maxQueueOf(timeline),
      };
      /**
       * 🔴 РЕВЬЮ (HIGH-4): «✅ ПРОГОН ГОТОВ» ПО НУЛЮ НАБЛЮДЕНИЙ.
       *
       * Порог окна (`MIN_OBSERVED_WINDOW`) задан в ЕДИНИЦАХ ВРЕМЕНИ, а охранять
       * должен ЧИСЛО НАБЛЮДЕНИЙ — связи между ними нет: на разрешённом окне 100
       * при λ=0.001 движок честно возвращает `TH=0.000, p95=NaN` по НУЛЮ
       * дошедших заявок, и это печаталось как успех (замер ревью, воспроизведён).
       *
       * Поэтому вердикт смотрит на то, что охраняет, — на сами наблюдения. Порог
       * не «красивое число»: интервал доверия к среднему по одному наблюдению не
       * определён вовсе, по двум — не имеет смысла. Ниже трёх система обязана
       * говорить «мерить не на чем», а не показывать метрики.
       */
      const observed = reps.reduce((a, r) => a + r.leadTimes.length, 0);
      const perRep = observed / Math.max(1, reps.length);
      const scarce = perRep < MIN_OBSERVATIONS
        ? {
          observed,
          perReplication: perRep,
          threshold: MIN_OBSERVATIONS,
          // объединённая выборка может быть достаточной, даже когда на реплику мало
          affects: observed < MIN_OBSERVATIONS ? ('both' as const) : ('per-replication' as const),
        }
        : null;
      set({
        /* 🔴 Ф52 п.3: признак едет И В ШАПКУ ВЫГРУЗКИ. Прежде обещание «попадает
           в выгрузку» держалось на честном слове: `meta.csv` мусорного прогона
           был неотличим от честного.

           🔴 РЕВЬЮ Ф52 (HIGH-3): и этого было мало. `ctx` собирается ВЫШЕ, до
           того как признак посчитан, а выгрузка Тренажёра (`ExportTool`) читает
           именно `ctx.meta` — там `scarce` оставался `undefined`, и шапка снова
           писала «нет». Хуже: `setSloThreshold` чинил `ctx` задним числом, так
           что ОДИН И ТОТ ЖЕ прогон давал две разные шапки в зависимости от
           того, трогали ли ползунок. Признак кладётся В ОБА места сразу. */
        result: {
          ...result,
          scarce,
          meta: { ...result.meta, scarce },
          ctx: { ...result.ctx, meta: { ...result.ctx.meta, scarce } },
        },
        frame: null,
        message: perRep < MIN_OBSERVATIONS
          ? `⚠ Мерить не на чем: за окно дошло ${observed} заявок на ${reps.length} реплик`
            + ` (${perRep.toFixed(1)} на реплику). Числа на экране посчитаны по этой горстке —`
            + ` увеличь окно наблюдения (горизонт − прогрев) или интенсивность.`
          /**
           * 🔴 ЗАМЕР ЖИВЬЁМ (CDP, окно 1536×914, дефолтная сеть, 2026-08-11):
           * здесь печаталось `lead p95=15.5` — БЕЗ ИМЕНИ. Это `mean(reps.p95)`,
           * среднее квантилей по репликациям. А вердикт SLO и доля за порогом
           * считаются по ОБЪЕДИНЁННОЙ выборке, и в ТОМ ЖЕ прогоне она даёт
           * 15.8 (расхождение 1.9 %). То есть у кнопки стояло НЕ ТО число, по
           * которому судят, да ещё и безымянным.
           *
           * Это ровно тот дефект «два p95 под одним именем», который проект уже
           * чинил ВНУТРИ панели «Результат» (см. `SANDBOX_P95_NOTE`), — у
           * кнопки он остался жив.
           *
           * Числа переехали в полосу под кнопкой (`RunSummaryView`), где у
           * каждого своё ИМЯ и прямо сказано, по какому выносится вердикт.
           * Статус-строка несёт ИСХОД, а не безымянную метрику: голое `p95` без
           * имени вернуло бы дефект, а дубль обоих чисел рядом с полосой
           * означал бы одно и то же число в двух форматах на одном экране.
           */
          : `✅ Прогон готов${precision !== undefined ? ` · ${precisionNote(precision)}` : ''}${overlay.approx ? ' · оверлей ≈ (петли: 1 итерация)' : ''}`,
      });
    } catch (e) {
      set({ message: `Ошибка прогона: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  reset: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (!guardReplace('сеть по умолчанию (↺ Сброс)', REPLACE_SCOPES.reset)) return;
    set({
      ...draftPatch(get().layerValues),
      ...withNet(defaultSandboxNet(), get()),
      selectedId: 'S1',
      positions: {}, // сброс и позиций (драг), и origin (связь с задачей)
      origin: null,
      challenge: null,
      challengeResult: null,
      undoStack: [], // свежая сессия конструктора — откатывать нечего
      seed: SANDBOX_DEFAULTS.seed,
      replications: SANDBOX_DEFAULTS.replications,
      autoPrecision: true,
      precisionMaxReps: PRECISION_MAX_REPS,
      precisionEventCap: PRECISION_EVENT_CAP,
      // 🔴 РЕВЬЮ (MED-6): окно прогона до Ф51 было неизменяемым, и сброс о нём не
      // знал. С появлением сеттера «↺ Сброс» оставлял чужой прогрев: человек
      // «сбросил всё» и продолжал мерить на своём окне, не зная об этом.
      warmup: SANDBOX_DEFAULTS.warmup,
      horizon: SANDBOX_DEFAULTS.horizon,
      capex: {}, // Ф41: разовые цены были про прошлую систему
      message: 'Сеть сброшена к стартовой.',
    });
  },

  /* ── Ф20: челленджи ─────────────────────────────────────────────────── */

  startChallenge: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const ch = CHALLENGES.find((c) => c.id === id);
    if (!ch) return;
    if (!guardReplace('сеть челленджа', REPLACE_SCOPES.challenge)) return;
    const net = challengeStartNet(ch);
    set({
      ...draftPatch(get().layerValues),
      ...withNet(net, get()),
      challenge: ch,
      challengeResult: null,
      origin: null, // челлендж и origin-задача — взаимоисключающие контексты
      positions: {},
      // взлом-аудит-3: undo к сети ДО startChallenge обходил лок источника
      // (λ=3.33 в стейте при 🔒) — стек очищается, откатывать досье нечего
      undoStack: [],
      selectedId: net.stations[0]?.id ?? null,
      message: `🎯 Челлендж «${ch.title}»: источник залочен (λ=${ch.demand.lambda}, cv=${ch.demand.cv}). Собери сеть и жми 🏁 Сдать сборку.`,
    });
  },

  exitChallenge: () => {
    if (get().challenge === null) return;
    set({ challenge: null, challengeResult: null, message: '✕ Челлендж закрыт — источник разлочен, сеть осталась.' });
  },

  submitChallenge: async () => {
    const { net, challenge: ch } = get();
    if (ch === null || get().running) return;
    const errors = validateSandbox(net).filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      set({ message: `⛔ Сдача невозможна: ${errors[0]!.text}` });
      return;
    }
    const chErrs = challengeIssues(net, ch);
    if (chErrs.length > 0) {
      set({ message: `⛔ Сдача невозможна: ${chErrs[0]!}` });
      return;
    }
    /**
     * Бюджет событий сдачи: физика rework увеличивает Σv → считаем по ней.
     *
     * 🔴 РЕВЬЮ (HIGH-2): ГЕЙТ МЕРИЛ НЕ ТО ОКНО. Здесь стоял `get().horizon`, и
     * это совпадало с правдой СЛУЧАЙНО — пока горизонт был неизменяемой
     * константой 8000. Сдача же всегда идёт на СВОЁМ окне (`CHALLENGE_RUN`),
     * поэтому с появлением сеттера гейт разъехался с реальностью в обе стороны:
     * при окне 30 000 — «⛔ слишком тяжёлая, ~4 800 000 событий» на сдаче,
     * которая укладывается в бюджет втрое (замер: 1 280 000); при окне 100 —
     * недооценка в 80 раз, то есть защита от фриза вкладки снималась одним
     * полем в соседней панели.
     */
    try {
      const events = estimateEventCount(applyChallengePhysics(net, ch), CHALLENGE_RUN.horizon, ch.hiddenSeeds);
      if (events > CHALLENGE_EVENT_BUDGET) {
        set({ message: `⛔ Сеть слишком тяжёлая для сдачи: ~${Math.round(events)} событий (потолок ${CHALLENGE_EVENT_BUDGET}); упрости сеть.` });
        return;
      }
    } catch {
      set({ message: '⛔ Сдача невозможна: вырожденная сеть (замкнутая петля?).' });
      return;
    }
    set({ running: true, challengeResult: null, message: `🏁 Скрытый прогон: 0/${ch.hiddenSeeds}…` });
    try {
      const reps: RunResult[] = [];
      for (let r = 0; r < ch.hiddenSeeds; r++) {
        set({ message: `🏁 Скрытый прогон: реплика ${r + 1}/${ch.hiddenSeeds} (λ-джиттер ±${ch.lambdaJitter * 100}%)…` });
        // макротик: вкладка дышит; гард — сеть/челлендж могли смениться между чанками
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (get().net !== net || get().challenge !== ch) {
          set({ message: '⚠ Сеть или челлендж изменились во время сдачи — вердикт отброшен, сдай заново.' });
          return;
        }
        reps.push(challengeRep(net, ch, r));
      }
      if (get().net !== net || get().challenge !== ch) {
        set({ message: '⚠ Сеть или челлендж изменились во время сдачи — вердикт отброшен, сдай заново.' });
        return;
      }
      const verdict = challengeVerdictFromReps(net, ch, reps);
      set({
        challengeResult: verdict,
        message: verdict.passed
          ? `✅ СДАНО: passRate=${verdict.passRate.toFixed(2)} (${verdict.repsOk}/${verdict.R}) ≥ ${ch.passRate} · cost=${verdict.cost} ≤ ${ch.budget}`
          : `❌ НЕ СДАНО: passRate=${verdict.passRate.toFixed(2)} (${verdict.repsOk}/${verdict.R}, нужно ≥ ${ch.passRate})` +
            `${verdict.withinBudget ? '' : ` · cost=${verdict.cost} > бюджета ${ch.budget}`}`,
      });
      // журнал: идемпотентно по taskId (как капстоун) — пересдачи челленджа
      // НЕ плодят записи и не искажают профиль (взлом-аудит-6)
      try {
        await upsertJournalByTaskId(challengeJournalEntry(ch, verdict, Date.now()));
        useStore.setState({ journalEntries: await listJournal() });
      } catch {
        /* нет IndexedDB (тест) */
      }
    } catch (e) {
      set({ message: `Ошибка сдачи: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      set({ running: false });
    }
  },

  /* ── Ф20: полировка ─────────────────────────────────────────────────── */

  applyPreset: (id) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    // Ж1: бизнес-заготовка — тот же путь, что учебный пресет; числа помечены «условно · пример заготовки»
    const biz = BUSINESS_TEMPLATES.find((x) => x.id === id);
    const p = biz ?? SANDBOX_PRESETS.find((x) => x.id === id);
    if (!p) {
      // Б-322: черновик или неизвестный id — явный отказ, а не молчание (сеть та же; сообщение видно в шапке)
      const why = DRAFT_WHY[id];
      set({ message: why !== undefined
        ? `⛔ Заготовка «${id}» — черновик, не загружена: ${why}.`
        : `⛔ Заготовки или пресета «${id}» нет — ничего не загружено.` });
      return;
    }
    if (!guardReplace(`${biz !== undefined ? 'заготовка' : 'пресет'} «${p.label}»`, REPLACE_SCOPES.preset)) return;
    const net = p.make();
    const ch = get().challenge;
    if (ch !== null && biz === undefined) {
      // при челлендже источник залочен: пресет кладём с demand челленджа
      net.source = { lambda: ch.demand.lambda, cv: ch.demand.cv };
    }
    set({
      ...draftPatch(get().layerValues),
      ...withNet(net, get()),
      positions: {},
      origin: null,
      selectedId: net.stations[0]?.id ?? null,
      message: biz !== undefined
        ? `🏭 Заготовка «${p.label}» загружена: все числа — пример (помечены «условно»), подмени их данными клиента.`
        : `⚙ Пресет «${p.label}» загружен.`,
    });
  },

  saveNet: async (name, why = '', revertOf) => {
    const nm = name.trim();
    if (nm === '') {
      set({ message: '⚠ Дай сети имя перед сохранением.' });
      return false;
    }
    try {
      // значения слоёв снимаются ВМЕСТЕ с сетью, до первого await: правка во время записи
      // не должна уехать на диск с сетью, в которой её узла нет (третье ревью Ф-П2, Н5)
      const net = get().net;
      const from = get().systemId;
      const to = systemIdForNet(nm);
      const gen = netGeneration;
      const records = layerRecords(copySystem(valuesForSystem(get().layerValues, from), from, to), to);
      // Ф5: снимок версии — в тот же момент, что сеть и значения (до первого await)
      const snap = takeSnapshot({ net, variables: get().variables, layerValues: get().layerValues, systemId: from });
      const rec = { name: nm, net, positions: get().positions, ts: Date.now() };
      // атомарно (сеть + значения одной транзакцией) и по очереди; ошибка — в сообщение, не в тишину
      const job = saveQueue.then(() => saveNetWithLayers(rec, to, records));
      saveQueue = job.catch(() => {});
      await job;
      await get().refreshNets();
      // сохранённая сеть — своя система; но только если на холсте всё ещё ТА ЖЕ сеть
      if (netGeneration === gen && get().systemId === from && from !== to) {
        // Ф4: черновик СТАНОВИТСЯ сохранённой сетью — значения переезжают. Копия
        // сохранённой сети или задачи («💾» под другим именем) — значения КОПИРУЮТСЯ:
        // у исходной системы они остаются (у задачи они живут только в памяти)
        const values = from === DRAFT_SYSTEM
          ? rekeySystem(get().layerValues, from, to)
          : copySystem(dropSystem(get().layerValues, to), from, to);
        set({ layerValues: values, systemId: to, layerUndo: rekeySnapshots(get().layerUndo, from, to), redoStack: rekeyRedo(get().redoStack, from, to) });
      }
      // Ф5: «💾» = коммит. Сеть уже на диске; версия не записалась — громко, не молча
      try {
        const vjob = saveQueue.then(() => writeVersion(to, snap, why, revertOf));
        saveQueue = vjob.then(() => {}, () => {});
        await vjob;
      } catch (ve) {
        set({ message: `💾 Сеть «${nm}» сохранена, ⚠ версия НЕ записана: ${ve instanceof Error ? ve.message : String(ve)}` });
        return false;
      }
      if (get().systemId === to) await get().refreshHistory();
      set({ message: `💾 Сеть «${nm}» сохранена${why.trim() === '' ? ' · версия без «зачем»' : ''}.` });
      return true;
    } catch (e) {
      set({ message: `⚠ Сохранение не удалось: ${e instanceof Error ? e.message : String(e)}` });
      return false;
    }
  },

  refreshHistory: async () => {
    const sys = get().systemId;
    if (!sys.startsWith('net:')) { set({ history: null }); return; }
    const h = await loadHistory(sys);
    if (get().systemId === sys) set({ history: { systemId: sys, ...h } });
  },

  rollbackTo: async (commitId) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const sys = get().systemId;
    const h = get().history;
    const c = h?.systemId === sys ? h.commits.find((x) => x.id === commitId) : undefined;
    if (!sys.startsWith('net:') || c === undefined) {
      set({ message: '⚠ Откат: версия не найдена в истории этой сети.' });
      return;
    }
    const snap = await loadSnapshot(c.snapshot);
    if (snap === undefined) {
      set({ message: `⚠ Откат: снимок версии ${c.id} не найден — история повреждена.` });
      return;
    }
    // ревью-3 (Н3): за время чтения открыли другую сеть — снимок этой на неё не кладём
    if (get().systemId !== sys) { set({ message: '⚠ Откат отменён: пока читалась версия, открыта другая сеть.' }); return; }
    // каталог переменных общий для всех систем — откат одной сети его не трогает (решение ночи Н12)
    const back = snapshotValues(snap, sys);
    // ревью Ф5 MED-4: вводы, которых в версии не было, снимаются — это называется, не молча
    const dropped = Object.entries(valuesForSystem(get().layerValues, sys))
      .reduce((n, [k, f]) => n + Object.keys(f).filter((fld) => back[k]?.[fld] === undefined).length, 0);
    // ревью В3 (Н1, В2): спрашиваем, когда версия найдена и прочитана, — и без await до замены;
    // ревью-3 (С2): снимаемые значения слоёв — в вопросе, а не после
    const when0 = new Date(c.ts).toLocaleString('ru-RU');
    if (!guardReplace(`версия от ${when0}${dropped > 0 ? ` (снимет ${dropped} значений слоёв, которых нет в той версии)` : ''}`, REPLACE_SCOPES.rollback)) return;
    set({
      ...withNet(seqsForward(snap.net, get().net), get()),
      layerValues: { ...dropSystem(get().layerValues, sys), ...back },
    });
    const when = new Date(c.ts).toLocaleString('ru-RU');
    await get().saveNet(sys.slice('net:'.length), `↶ откат к версии от ${when}${c.why ? ` («${c.why}»)` : ''}`, c.id);
    if (dropped > 0) {
      set({ message: `${get().message} ⚠ снято ${dropped} значений, которых не было в той версии (вернуть — откатом к предыдущей).` });
    }
  },

  tagVersion: async (commitId, name, period) => {
    const sys = get().systemId;
    const nm = name.trim();
    if (!sys.startsWith('net:') || nm === '') { set({ message: '⚠ Метка: нужна сохранённая сеть и имя метки.' }); return; }
    if (period !== undefined && !(period.from <= period.to)) { set({ message: '⚠ Метка: период данных «с» позже «по».' }); return; }
    // ревью Ф5 LOW-7: занятое имя метки не перезаписывается молча
    const taken = get().history?.refs.find((r) => r.key === refKey(sys, 'tag', nm));
    if (taken !== undefined && taken.commit !== commitId) { set({ message: `⚠ Метка «${nm}» уже стоит на другой версии — выбери другое имя.` }); return; }
    await putRef({
      key: refKey(sys, 'tag', nm), systemId: sys, kind: 'tag', name: nm, commit: commitId,
      ...(period !== undefined ? { period } : {}),
    });
    await get().refreshHistory();
    set({ message: `🏷 Метка «${nm}» поставлена.` });
  },

  diffVersions: async (a, b) => {
    const h = get().history;
    const find = (id: string): VersionCommit => {
      const c = h?.commits.find((x) => x.id === id);
      if (c === undefined) throw new Error(`версия ${id} не найдена`);
      return c;
    };
    const [sa, sb] = await Promise.all([loadSnapshot(find(a).snapshot), loadSnapshot(find(b).snapshot)]);
    if (sa === undefined || sb === undefined) throw new Error('снимок версии не найден — история повреждена');
    return semanticDiff(sa, sb);
  },

  loadNet: async (name) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    try {
      const rec = await loadSandboxNet(name);
      if (!rec) {
        set({ message: `⚠ Сеть «${name}» не найдена.` });
        return;
      }
      // взлом-аудит-4: loadNet не сбрасывал челлендж и не форсил источник —
      // λ из сохранённой сети подменяла demand при 🔒. Как loadFromTask:
      // загрузка своей сети ЗАКРЫВАЕТ челлендж (лок источника не лжёт).
      const hadChallenge = get().challenge !== null;
      // значения — с диска ОДНИМ шагом с сетью (без гонки с правками) и только для её узлов
      const sys = systemIdForNet(name);
      const loaded: LayerValues = {};
      // сбой чтения — НЕ «значений нет»: сеть не загружается, иначе следующее «💾» стёрло бы
      // сохранённое пустым (финальное ревью Ф-П2, находка 1). Ошибка уходит в catch ниже.
      for (const r of await readLayerValues(sys)) loaded[r.key] = r.fields;
      // ревью В3 (Н1, В2): спрашиваем, когда сеть найдена и прочитана, — и без await до замены
      if (!guardReplace(`сохранённая сеть «${name}»`, REPLACE_SCOPES.loadNet)) return;
      // Ф4 (ревью MED-1): цели сверяются с сетью ПОСЛЕ выдачи ключей — у старой сети
      // с параллельными рёбрами цель «S1>SINK» стала «S1>SINK>e1»; сверка с сырой
      // сетью оставляла в памяти призрак, который «💾» писал обратно
      const w = withNet(rec.net, get());
      const kept = keepNetTargets(loaded, sys, w.net);
      const lost = Object.keys(loaded).length - Object.keys(kept).length;
      set({
        systemId: sys,
        layerBoundary: true,
        layerValues: { ...dropSystem(get().layerValues, sys), ...kept },
        ...w,
        positions: rec.positions ?? {},
        origin: null,
        challenge: null,
        challengeResult: null,
        selectedId: rec.net.stations[0]?.id ?? null,
        message: (hadChallenge
          ? `📂 Сеть «${name}» загружена · челлендж закрыт: загружена своя сеть (источник разлочен).`
          : `📂 Сеть «${name}» загружена.`)
          + (lost > 0 ? ` ⚠ ${lost} записей значений без цели в сети не загружены (параллельные рёбра адресуются ключом).` : ''),
      });
    } catch (e) {
      set({ message: `⚠ Загрузка не удалась: ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  deleteNet: async (name) => {
    try {
      await deleteSandboxNet(name);
      await get().refreshNets();
      // значения слоёв удалённой сети — прочь, иначе новая сеть с тем же именем их воскресит (ревью Ф-П2)
      const sys = systemIdForNet(name);
      void deleteLayerSystem(sys).catch(() => {});
      // ревью Ф5 MED-3: история удалённой сети — в архивную метку, новая сеть с тем же именем начнёт с нуля
      await archiveBranch(sys, refKey(sys, 'branch', MAIN_BRANCH));
      if (get().systemId === sys) {
        // сеть на холсте остаётся — её значения живут дальше черновиком (в памяти)
        set({ layerValues: rekeySystem(get().layerValues, sys, DRAFT_SYSTEM), systemId: DRAFT_SYSTEM, layerUndo: rekeySnapshots(get().layerUndo, sys, DRAFT_SYSTEM), redoStack: rekeyRedo(get().redoStack, sys, DRAFT_SYSTEM) });
      } else {
        // ревью-3 07.11: повтор, ведущий в удалённую сеть, воскресил бы её систему — такой повтор снимается
        // ревью-4: снимаются записи до самой верхней записи удалённой сети включительно; те, что выше, к ней не ведут
        const rs = get().redoStack;
        let top = -1;
        rs.forEach((r, i) => { if (r.systemId === sys) top = i; });
        set({ layerValues: dropSystem(get().layerValues, sys), ...(top >= 0 ? { redoStack: rs.slice(top + 1) } : {}) });
      }
      set({ message: `🗑 Сеть «${name}» удалена.` });
    } catch (e) {
      set({ message: `⚠ Удаление не удалось: ${e instanceof Error ? e.message : String(e)}` });
    }
  },

  refreshNets: async () => {
    try {
      const all = await listSandboxNets();
      set({ savedNets: all.map((r) => ({ name: r.name, ts: r.ts })) });
    } catch {
      /* нет IndexedDB (тест) — панель просто пуста */
    }
  },

  /* Ф-П2 (R6 плана): значения слоёв едут в той же выгрузке полем `layers` (формат сети не меняется: `importSandbox`
     поле `layers` не читает, его читает `importJson`). Поля «Людей» (семья/критичный/служебный) пишутся ДВАЖДЫ — в
     `layers.people` и в поле `people` для чтения руками; при импорте поле `people`, если оно есть, главнее целиком. */
  exportJson: () => {
    // private reference case: «Люди» (семья/критичный/служебный) — ещё и полем `people` сцены, читаемым руками
    const text = exportSandbox(get().net, get().positions, peopleForExport(get().layerValues, get().systemId));
    let layers: ReturnType<typeof exportLayers>;
    try {
      layers = exportLayers(get().layerValues, get().systemId);
    } catch (e) {
      // владелец 01.10: секрет в «Реестре»/«Системах» — экспорт не отдаём (файл уйдёт в git); пусто = экспорта нет
      set({ message: `⛔ ${redactSecrets(e instanceof Error ? e.message : String(e))}` });
      return '';
    }
    if (Object.keys(layers).length === 0) return text;
    return JSON.stringify({ ...(JSON.parse(text) as object), layers }, null, 2);
  },

  importJson: (text) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (!guardReplace('сеть из JSON', REPLACE_SCOPES.importJson)) return;
    try {
      const { net, positions, warnings: netWarnings, people, peopleWarnings } = importSandbox(text);
      // слои проверяются ДО подмены сети; «всё или ничего» → локально (01.10): битое поле/запись — отброшены и
      // названы, сеть принимается; отказ целиком — только нечитаемая структура слоёв и секрет (защитный)
      const rawFile = JSON.parse(text) as Record<string, unknown>;
      const rawLayers = rawFile['layers'];
      const { values: importedLayers, dropped: droppedLayers } = importLayersReport(rawLayers, DRAFT_SYSTEM);
      const ch = get().challenge;
      if (ch !== null) {
        // источник залочен челленджем: импортированная сеть его не перекрывает
        net.source = { ...net.source, lambda: ch.demand.lambda, cv: ch.demand.cv };
      }
      /*
       * Верификатор: сообщение утверждало «и валидна» БЕЗУСЛОВНО — в том числе
       * когда лок челленджа подменил источник и сеть перестала сходиться. Слово
       * «валидна» имеет право появиться только после проверки.
       */
      const next = withNet(net, get());
      const errs = next.issues.filter((i) => i.severity === 'error');
      // аудит a19dd77 (MED-2): потери считаются на ОДНОМ множестве — записях `layers` (записи `people` уже сверены
      // с сетью в `cleanPeople`, и прибавленные после сверки они глушили бы предупреждение о потерянных)
      const keptLayers = keepNetTargets(importedLayers, DRAFT_SYSTEM, next.net);
      const lostImp = Object.keys(importedLayers).length - Object.keys(keptLayers).length;
      // поле `people` сцены (объект) ПОЛНОСТЬЮ заменяет поля «Людей» из `layers` (MED-3: стёр руками в `people` — снято);
      // поля нет (старый файл) или оно не объект (предупреждение уже есть) — «Люди» из `layers`, как раньше
      const peopleRaw = rawFile['people'];
      const peopleOwns = typeof peopleRaw === 'object' && peopleRaw !== null && !Array.isArray(peopleRaw);
      const keptImp = peopleIntoValues(peopleOwns ? withoutPeopleFields(keptLayers, DRAFT_SYSTEM) : keptLayers, DRAFT_SYSTEM, people);
      set({
        // импорт — новая сеть: черновик, в нём только значения из файла (ревью Ф-П2)
        systemId: DRAFT_SYSTEM,
        layerBoundary: true,
        layerValues: { ...dropSystem(get().layerValues, DRAFT_SYSTEM), ...keptImp },
        ...next,
        positions,
        origin: null,
        selectedId: net.stations[0]?.id ?? null,
        message: (errs.length === 0
          ? '📥 Импорт: сеть загружена и валидна.'
          : `📥 Импорт: сеть загружена, но НЕ валидна (${errs.length}): ${errs[0]!.text}`)
          + (lostImp > 0 ? ` ⚠ ${lostImp} записей значений без цели в сети не загружены.` : '')
          + (peopleWarnings.length > 0 ? ` ⚠ Люди: не загружено ${peopleWarnings.length} — ${redactSecrets(peopleWarnings.slice(0, 3).join('; '))}${peopleWarnings.length > 3 ? ' …' : ''}` : '')
          + (droppedLayers.length > 0 ? ` ⚠ Слои: не загружено ${droppedLayers.length} — ${redactSecrets(droppedLayers.slice(0, 3).join('; '))}${droppedLayers.length > 3 ? ' …' : ''}` : '')
          + (netWarnings.length > 0 ? ` ⚠ Сеть: не загружено ${netWarnings.length} — ${redactSecrets(netWarnings.slice(0, 3).join('; '))}${netWarnings.length > 3 ? ' …' : ''}` : ''),
      });
    } catch (e) {
      // ревью 01.10: текст отказа может нести значение из файла — через скрытие
      set({ message: `⛔ Импорт отклонён: ${redactSecrets(e instanceof Error ? e.message : String(e))}` });
    }
  },

  /**
   * Ф40 — сеть, собранная из ЗАМЕРОВ пользователя. Ведёт себя как importJson:
   * сбрасывает происхождение из задачи, а при активном челлендже НЕ перекрывает
   * залоченный источник (иначе импорт стал бы обходом анти-чита).
   */
  adoptNet: (net, note) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    if (!guardReplace('сеть по замерам', REPLACE_SCOPES.adopt)) return;
    const ch = get().challenge;
    const adopted: SandboxNet =
      ch === null ? net : { ...net, source: { ...net.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    set({
      ...draftPatch(get().layerValues),
      ...withNet(adopted, get()),
      positions: {},
      origin: null,
      selectedId: adopted.stations[0]?.id ?? null,
      message: note,
    });
  },

  loadVariantNet: (net, positions, note) => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return false; }
    const ch = get().challenge;
    const shown: SandboxNet = ch === null ? net : { ...net, source: { ...net.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    set({ ...withNet(shown, get()), undoStack: [], positions: { ...positions }, selectedId: null, message: note });
    return true;
  },

  undo: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const stack = get().undoStack;
    const prev = stack[stack.length - 1];
    if (prev === undefined) {
      set({ message: '↶ Откатывать нечего.' });
      return;
    }
    // страховка (взлом-аудит-3, поверх очистки стека в startChallenge): при
    // активном челлендже источник форсится из demand (как importJson) — undo
    // не может разлочить λ/cv и завести UI в тупик «🔒 при чужой λ»
    const ch = get().challenge;
    const back: SandboxNet =
      ch === null ? prev : { ...prev, source: { ...prev.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    // Ф4 (ревью MED-2): откат возвращает сеть, но НЕ счётчики id — иначе «+ станция»
    // после «↶» снова выдала бы S2/e2/R1, уже ушедшие наружу (GPI, выгрузки)
    const restoredRaw = seqsForward(back, get().net);
    // ревью У2: метки чисел — описание, правились мимо истории; откат физики их не уносит
    const restoredBase = restoreMarks(restoredRaw, restoredRaw.params, get().net);
    // ревью-4: имена шагов и людей, бизнес-описание правятся мимо истории — откат их не стирает (как и повтор)
    // ревью-5: откат ЗАМЕНЫ сети целиком (импорт, пресет, 📂, сеть по замерам) возвращает прежнюю сеть с её именами —
    // беречь текущие тексты можно только при откате правки внутри одной сети (граница — снимок слоёв)
    const boundary = get().layerUndo[get().layerUndo.length - 1]?.boundary === true;
    const restored: SandboxNet = boundary ? restoredRaw : keepDescriptions(restoredBase, get().net);
    // значения вернувшегося узла возвращает сверка после смены сети (subscribe ниже)
    const sel = get().selectedId;
    const st0 = get();
    const redoEntry: RedoEntry = { net: st0.net, systemId: st0.systemId, values: valuesForSystem(st0.layerValues, st0.systemId), ...(boundary ? { boundary: true } : {}) };
    // Б-281: откат правки отделов/дохода (сети различаются только оргом) — прогон, кривая и вердикт те же, не снимаем
    const orgOnly = onlyOrgDiffers(restored, st0.net);
    set({
      redoStack: [...st0.redoStack.slice(-(UNDO_MAX - 1)), redoEntry],
      net: restored,
      issues: validateSandbox(restored, { horizon: get().horizon, replications: get().replications, eventBudget: runBudget(get().replications) }),
      ...(orgOnly ? {} : {
        result: null, // прогон был про другую сеть → инвалидация
        frame: null, // ревью-L1: кадр обязан умирать вместе с записью и на этом пути
        curve: null, // ревью Ф24 (B-2): кривая была про ДРУГУЮ сеть
        challengeResult: null,
        decision: null, // В3 (ревью): вердикт решения был про другую сеть — как в withNet
      }),
      undoStack: stack.slice(0, -1),
      // ревью слияния w3-money №2: цены экрана — из вернувшейся сети (замена сети откатывает и её цены)
      economics: economicsOf(restored),
      // positions НЕ откатываются (косметика); origin.modified не «размодифицируется»
      selectedId:
        sel !== null && sel !== SANDBOX_SRC && !restored.stations.some((st) => st.id === sel)
          ? restored.stations[0]?.id ?? null
          : sel,
      message: '↶ Откат к предыдущей сети.',
    });
  },

  redo: () => {
    if (netEditBlocked()) { set({ message: DIAGNOSIS_LOCK_MESSAGE }); return; }
    const stack = get().redoStack;
    const entry = stack[stack.length - 1];
    if (entry === undefined) { set({ message: '↷ Повторять нечего.' }); return; }
    // как в undo: при челлендже источник из demand; счётчики id только вперёд; метки чисел — текущие
    const ch = get().challenge;
    const fwd: SandboxNet = ch === null ? entry.net : { ...entry.net, source: { ...entry.net.source, lambda: ch.demand.lambda, cv: ch.demand.cv } };
    const raw = seqsForward(fwd, get().net);
    // ревью-2 07.11: имя шага и бизнес-описание правятся мимо истории — повтор не стирает сделанное после «↶»
    // ревью cba0ad1: метки — текущие, но вернувшееся число приносит свою метку
    const withParams: SandboxNet = restoreMarks(raw, raw.params, get().net);
    const next: SandboxNet = entry.boundary === true ? raw : keepDescriptions(withParams, get().net);
    const sel = get().selectedId;
    redoing = true;
    try {
      // через withNet: прежняя сеть уходит в стек отката (и снимок слоёв — подпиской), прогон снимается
      // Б-281: повтор правки отделов/дохода — через withOrgNet: в стек отката, прогон жив
      set({
        ...(onlyOrgDiffers(next, get().net) ? withOrgNet(next, get()) : withNet(next, get())),
        redoStack: stack.slice(0, -1),
        selectedId: sel !== null && sel !== SANDBOX_SRC && !next.stations.some((s) => s.id === sel) ? next.stations[0]?.id ?? null : sel,
        message: '↷ Повтор отменённого.',
      });
    } finally {
      redoing = false;
    }
    // значения слоёв вернувшихся узлов: из записи; у живых узлов текущие главнее (как при «↶»)
    const s = get();
    if (entry.systemId === s.systemId) {
      const merged = keepNetTargets({ ...entry.values, ...valuesForSystem(s.layerValues, s.systemId) }, s.systemId, s.net);
      set({ layerValues: { ...dropSystem(s.layerValues, s.systemId), ...merged } });
    } else {
      set({ systemId: entry.systemId, layerValues: { ...dropSystem(s.layerValues, entry.systemId), ...keepNetTargets(entry.values, entry.systemId, s.net) } });
    }
  },

  /* ── Проектировщик, Ф-П2: слои ── */
  upsertVariable: (def) => {
    set({ variables: [...get().variables.filter((v) => v.id !== def.id), def] });
    void putVariable(def).catch(() => { /* нет IndexedDB (тест) — каталог живёт в памяти */ });
  },
  removeVariable: (id) => {
    // Удаляется ПАСПОРТ, значения остаются: удаление обратимо (пересоздал с тем же id —
    // числа вернулись). Новая переменная на занятом значениями id предупреждает в редакторе
    // и стирает их только явно (wipeVarInputs) — повторный аудит фазы 3, В3.
    set({ variables: get().variables.filter((v) => v.id !== id) });
    void deleteVariable(id).catch(() => {});
  },
  wipeVarInputs: (id) => {
    const values: LayerValues = {};
    for (const [k, fields] of Object.entries(get().layerValues)) {
      if (!k.includes('|vars|') || !Object.prototype.hasOwnProperty.call(fields, id)) { values[k] = fields; continue; }
      const rest = { ...fields };
      delete rest[id];
      if (Object.keys(rest).length > 0) values[k] = rest;
    }
    set({ layerValues: values });
  },
  setVarInput: (varId, target, rec) => {
    get().setLayerField('vars', target, varId, rec === undefined ? undefined : encodeInput(rec));
  },
  setLayerField: (layer, targetId, field, value) => {
    const sys = get().systemId;
    const prevValues = get().layerValues;
    set({ layerValues: setField(prevValues, sys, layer, targetId, field, value) });
  },
  putCyberItem: (kind, x) => {
    try {
      set({ layerValues: putCyber(get().layerValues, get().systemId, kind, x) });
      return true;
    } catch (e) {
      set({ message: `⛔ ${e instanceof Error ? e.message : String(e)}` });
      return false;
    }
  },
  sendCyberToRegistry: () => {
    const sys = get().systemId;
    try {
      // владелец 01.10: отброшенные записи кибер-слоя — назвать (в реестр не ушли)
      const cy = cyberFromValuesReport(get().layerValues, sys);
      const { ready, needsFair } = toRegistry(cy.model);
      // «всё или ничего» → локально (01.10): битая находка в реестре не валит отправку всех — её не перезаписываем
      const stored = findingsFromValuesReport(get().layerValues, sys);
      const have = new Map(stored.findings.map((f) => [f.id, f]));
      const broken = new Set(stored.rejected.map((r) => r.id));
      let v = get().layerValues;
      let sent = 0;
      const skipped: string[] = [];
      const refused: string[] = [];
      const sentIds = new Set<string>();
      for (const f of ready) {
        if (broken.has(f.id)) { skipped.push(f.id); continue; }
        const old = have.get(f.id);
        // ревью 01.10 (2-й раунд): находка, чьи прежние план/решение несут секрет (записаны до проверки), не валит
        // отправку остальных — не обновлена и названа
        try {
          v = putFinding(v, sys, old === undefined ? f : { ...f, status: old.status, ...(old.plan !== undefined ? { plan: old.plan } : {}), ...(old.resolution !== undefined ? { resolution: old.resolution } : {}), ...(old.fixCost !== undefined ? { fixCost: old.fixCost } : {}) });
        } catch (e) {
          refused.push(`${f.id} — ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        sent++;
        sentIds.add(f.id);
      }
      const bad = (stored.rejected.length > 0 ? redactSecrets(` ⚠ В реестре битые находки (не тронуты${skipped.length > 0 ? `, не обновлены: ${skipped.join(', ')}` : ''}): ${stored.rejected.map((r) => `${r.id} — ${r.reason}`).slice(0, 3).join('; ')}.`) : '')
        + (refused.length > 0 ? redactSecrets(` ⚠ Не обновлены (отказ записи): ${refused.slice(0, 3).join('; ')}${refused.length > 3 ? ' …' : ''}.`) : '');
      const lost = cy.dropped.length > 0 ? redactSecrets(` ⚠ Кибер-слой: не загружено записей ${cy.dropped.length} — в реестр не ушли: ${cy.dropped.slice(0, 3).join('; ')}${cy.dropped.length > 3 ? ' …' : ''}.`) : '';
      // ревью 01.10: отправленные сейчас — перезаписаны свежими деньгами; назвать остальные (их отправка не исправит)
      const stale = stored.recomputed.filter((x) => !sentIds.has(x.id));
      const recomp = stale.length > 0 ? redactSecrets(` ⚠ В реестре деньги разошлись с оценкой FAIR — показано по оценке, проверьте карточку: ${stale.map((x) => x.id).slice(0, 5).join(', ')}${stale.length > 5 ? ' …' : ''}.`) : '';
      set({ layerValues: v, message: `🛡 В реестр: ${sent}.${needsFair.length > 0 ? ` Без оценки FAIR не ушло: ${needsFair.length}.` : ''}${lost}${bad}${recomp}` });
      return sent;
    } catch (e) {
      set({ message: `⛔ ${redactSecrets(e instanceof Error ? e.message : String(e))}` });
      return 0;
    }
  },
  toggleLayer: (id) => {
    if (!LAYER_ACTIVE[id]) return; // «скоро» не включается
    set({ layersOn: { ...get().layersOn, [id]: !get().layersOn[id] } });
  },
  setActiveLayer: (id) => set({ activeLayer: id }),
  setLayersConfig: (patch) => set({ layersConfig: { ...get().layersConfig, ...patch } }),
}));

/**
 * СЛОИ СЛЕДУЮТ ЗА СЕТЬЮ — одна подписка на все пути (ревью Ф-П2).
 *
 *  1. Стек отката вырос → снимок слоёв ПРЕЖНЕГО состояния кладётся рядом.
 *  2. Стек отката укоротился на один (↶) → система возвращается к снимку;
 *     значения живых узлов берутся текущие (правки слоёв после той правки
 *     сети не теряются), а вернувшимся узлам — из снимка.
 *  3. Стек очищен (сброс, челлендж) → снимков нет.
 *  4. Сеть сменилась в той же системе → значения узлов, которых в сети больше
 *     нет, отсекаются: новая станция с тем же id их не получит. Вернуть их
 *     может только «↶» — из снимка.
 */
/*
 * Каталог переменных — с диска при старте. Сбой в ЛЮБОМ виде (нет IndexedDB,
 * отказ чтения, модуль хранилища подменён без этой функции) не роняет создание
 * стора: каталог тогда пустой и живёт в памяти. Синхронный бросок ловится тоже —
 * найдено полным прогоном: тест журнала экспериментов подменяет db.js целиком.
 */
try {
  void listVariables().then((vs) => {
    if (vs.length === 0) return;
    // правки, сделанные до ответа диска, главнее (по id)
    const mine = new Map(useSandboxStore.getState().variables.map((v) => [v.id, v]));
    useSandboxStore.setState({ variables: [...vs.filter((v) => !mine.has(v.id)), ...mine.values()] });
  }).catch(() => {});
} catch { /* каталог в памяти */ }

/**
 * Ревью В3 (С5): любая правка сети или цен снимает прогон, кривую и решение (они про другую сеть). Если действие
 * само об этом не сказало (сообщение не сменилось) — говорим, иначе на экране остаётся «✅ Прогон готов».
 */
/** Б-399: на чём посчитана карточка рычагов — сид, повторы, окно (сменились — карточка про другое). */
export interface LeverRun { seed: number; replications: number; warmup: number; horizon: number }
export const sameLeverRun = (a: LeverRun, b: LeverRun): boolean =>
  a.seed === b.seed && a.replications === b.replications && a.warmup === b.warmup && a.horizon === b.horizon;

/** ревью-3 (В2, В3): называем ИМЕННО снятое — и при частичном сносе (цена сняла решение, прогон цел). */
export const droppedText = (names: readonly string[]): string => `Изменение сняло: ${names.join(', ')} (посчитано для прежней сети или цен). Пересчитай.`;
useSandboxStore.subscribe((s, prev) => {
  if (s.message !== prev.message) return;
  const gone = DROPPABLE.filter(([k]) => prev[k] !== null && s[k] === null).map(([, name]) => name);
  if (gone.length > 0) useSandboxStore.setState({ message: droppedText(gone) });
});

useSandboxStore.subscribe((s, prev) => {
  if (s.undoStack !== prev.undoStack) {
    const n = s.undoStack.length;
    const pn = prev.undoStack.length;
    const popped = n === pn - 1 && s.undoStack.every((x, i) => x === prev.undoStack[i]);
    // «↶» до пустого стека — тоже откат, а не очистка: проверяется ПЕРВЫМ
    if (popped) {
      const snap = prev.layerUndo[prev.layerUndo.length - 1];
      const rest = prev.layerUndo.slice(0, -1);
      if (snap === undefined) {
        useSandboxStore.setState({ layerUndo: rest, layerValues: keepNetTargets(s.layerValues, s.systemId, s.net) });
      } else {
        // граница новой сети — снимок как есть; иначе живые узлы сохраняют поздние правки
        const current = !snap.boundary && snap.systemId === s.systemId ? valuesForSystem(s.layerValues, s.systemId) : {};
        const merged = keepNetTargets({ ...snap.values, ...current }, snap.systemId, s.net);
        useSandboxStore.setState({
          layerUndo: rest,
          systemId: snap.systemId,
          layerValues: { ...dropSystem(s.layerValues, snap.systemId), ...merged },
        });
      }
      return;
    } else if (n === 0) {
      if (s.layerUndo.length > 0) useSandboxStore.setState({ layerUndo: [] });
      // замена сети целиком (сброс, вариант, черновик, задача) — повторять отменённое уже не к чему
      if (s.redoStack.length > 0) useSandboxStore.setState({ redoStack: [] });
    } else if (s.undoStack[n - 1] === prev.net) {
      const snap: LayerSnapshot = { systemId: prev.systemId, values: valuesForSystem(prev.layerValues, prev.systemId), boundary: s.layerBoundary };
      useSandboxStore.setState({ layerUndo: [...prev.layerUndo, snap].slice(-n) });
      // новая правка после «↶» — ветка истории ушла, повтор отменённого снят (кроме самого «↷»)
      if (!redoing && s.redoStack.length > 0) useSandboxStore.setState({ redoStack: [] });
    } else if (s.layerUndo.length > n) {
      useSandboxStore.setState({ layerUndo: s.layerUndo.slice(-n) });
    }
  }
  if (useSandboxStore.getState().layerBoundary) {
    netGeneration++;
    useSandboxStore.setState({ layerBoundary: false });
  }
  const cur = useSandboxStore.getState();
  if (cur.net !== prev.net && cur.systemId === prev.systemId) {
    const kept = keepNetTargets(cur.layerValues, cur.systemId, cur.net);
    if (kept !== cur.layerValues) useSandboxStore.setState({ layerValues: kept });
  }
});

/* ── UX-аудит 06.11: автосохранение черновика ───────────────────────────────────────────────────────────
 * Без него перезагрузка/закрытая вкладка стирали собранную сеть. Пишем, когда меняются сеть, раскладка или
 * значения слоёв (не прогон и не выбор) и нет челленджа (его сеть восстанавливается из задачи). Запись — тем же
 * экспортом, что «Импорт/экспорт»: секрет в слоях → экспорт отказывает → черновик НЕ пишется (секрет не уходит
 * в localStorage). */

/** Текст черновика или null (секрет в слоях — не сохранять). */
export function draftText(s: Pick<SandboxState, 'net' | 'positions' | 'layerValues' | 'systemId'>): string | null {
  try {
    const text = exportSandbox(s.net, s.positions);
    const layers = exportLayers(s.layerValues, s.systemId);
    return Object.keys(layers).length === 0 ? text : JSON.stringify({ ...(JSON.parse(text) as object), layers }, null, 2);
  } catch {
    return null;
  }
}

/**
 * Ревью UX (С1): черновик — только у СВОБОДНОЙ сети (черновик, без задачи и челленджа). Сохранённая сеть хранится в
 * «Моих сетях», задача — в банке; восстанавливать их как безымянный черновик значило терять имя, SLO и бюджет.
 */
export function draftEligible(s: Pick<SandboxState, 'systemId' | 'origin' | 'challenge'>): boolean {
  return s.systemId === DRAFT_SYSTEM && s.origin === null && s.challenge === null;
}

/** Ревью UX (С2): секрет в слоях — запись невозможна; прежний черновик стирается (иначе вернётся устаревший). */
export const DRAFT_SECRET_MESSAGE = '⚠ Автосохранение черновика остановлено: в слоях есть похожее на секрет. Прежний черновик стёрт, чтобы при перезагрузке не вернулась устаревшая сеть.';
let draftSecretWarned = false;

function writeDraftNow(store: DraftStorage, now: () => Date): void {
  const s = useSandboxStore.getState();
  if (!draftEligible(s)) return;
  const text = draftText(s);
  if (text === null) {
    try { store.removeItem(DRAFT_KEY); } catch { /* приватный режим */ }
    if (!draftSecretWarned) { draftSecretWarned = true; useSandboxStore.setState({ message: DRAFT_SECRET_MESSAGE }); }
    return;
  }
  draftSecretWarned = false;
  try { store.setItem(DRAFT_KEY, packDraft(text, now())); } catch { /* квота / приватный режим — молча, это удобство */ }
}

let draftTimer: ReturnType<typeof setTimeout> | null = null;
let draftPending: (() => void) | null = null;
export function scheduleDraftSave(store: DraftStorage | null = draftStorage(), now: () => Date = () => new Date()): void {
  if (store === null) return;
  if (draftTimer !== null) clearTimeout(draftTimer);
  draftPending = () => writeDraftNow(store, now);
  draftTimer = setTimeout(() => { draftTimer = null; const f = draftPending; draftPending = null; f?.(); }, DRAFT_DEBOUNCE_MS);
}

/** Ревью UX (мелкое): правка в последние 0,6 с перед закрытием вкладки — дописать сразу. */
export function flushDraftSave(): void {
  if (draftTimer !== null) { clearTimeout(draftTimer); draftTimer = null; }
  const f = draftPending; draftPending = null; f?.();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushDraftSave);

useSandboxStore.subscribe((s, prev) => {
  if (s.net === prev.net && s.positions === prev.positions && s.layerValues === prev.layerValues) return;
  scheduleDraftSave();
});

/**
 * Восстановить черновик при старте (один раз, из App). Только поверх нетронутого состояния: стек отмены пуст и
 * нет челленджа — иначе человек уже работает, и подменять его сеть нельзя. Отмена до пустой сети не нужна —
 * стек после восстановления чистый.
 */
let draftRestoreTried = false;
/** для тестов: разрешить ещё одну попытку восстановления */
export function resetDraftRestoreForTest(): void { draftRestoreTried = false; }
export function restoreDraft(store: DraftStorage | null = draftStorage()): boolean {
  if (store === null) return false;
  // ревью UX (С3): StrictMode зовёт эффект дважды — второй вызов шёл в importJson поверх восстановленного и
  // спрашивал «заменить сеть?» на каждой перезагрузке. Восстановление — одно на запуск приложения.
  if (draftRestoreTried) return false;
  draftRestoreTried = true;
  const s = useSandboxStore.getState();
  if (s.undoStack.length > 0 || s.challenge !== null || s.origin !== null) return false;
  let raw: string | null = null;
  try { raw = store.getItem(DRAFT_KEY); } catch { return false; }
  const rec = unpackDraft(raw);
  if (rec === null) return false;
  s.importJson(rec.text);
  const after = useSandboxStore.getState();
  // отказ импорта или отмена замены — не «восстановлено»
  if (after.message.startsWith('⛔') || after.message === REPLACE_CANCELLED) return false;
  useSandboxStore.setState({ undoStack: [], layerUndo: [], message: `↺ Восстановлен черновик от ${draftTime(rec.at)} (автосохранение). ${after.message.replace(/^📥 Импорт: /, '')}` });
  return true;
}
