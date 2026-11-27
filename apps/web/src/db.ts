import Dexie, { type DexieOptions, type Table } from 'dexie';
import type { Journal } from './logic/grade.js';
import type { Config } from '@ops/tasks';
import type { SandboxNet, XY } from './logic/sandbox.js';
import type { ExperimentRecord } from './logic/experiment.js';
import type { LayerFields, LayerId, ValueNs } from './logic/layers/types.js';
import type { VarDef } from './logic/vars/types.js';
import type { ModelSnapshot, VersionCommit, VersionRef } from './logic/versions.js';

export interface JournalEntry {
  id?: number;
  taskId: string;
  /** tier и теги в самой записи → mastery/профиль переживают перезагрузку,
   *  даже если сгенерированная задача больше не в списке (в памяти). */
  tier: 1 | 2;
  principleTags: string[];
  journal: Journal;
  /** сдан ли hidden-зачёт (для mastery/профиля — journal-эмодзи неоднозначен) */
  passed: boolean;
  cost: number;
  passRate: number;
  fails: number;
  diagnosisCorrect: boolean;
  ts: number;
  /** режим эпизода. Отсутствует → 'design' (backward-compat старых записей).
   *  'gate' — theory gate (принцип-блок в principleTags[0]); 'm3' — M3; 'f' — forecast; 'm5' — multi-stage;
   *  'sandbox-challenge' — сдача челленджа конструктора (Ф20). */
  mode?: 'design' | 'predict' | 'estimate' | 'gate' | 'm3' | 'f' | 'm5' | 'pool' | 'capstone' | 'sandbox-challenge';
  /** пул Ф15: какая механика (spot/calibration/forensics/sensitivity). */
  /**
   * Механика Пула. Юнион ДУБЛИРОВАЛСЯ здесь и в сторе, и они уже разошлись:
   * добавление механики компилировалось, а запись в журнал — нет. Список
   * расширяется в обоих местах одновременно, иначе исход теряется молча.
   */
  poolMechanic?: 'spot' | 'calibration' | 'forensics' | 'sensitivity' | 'chain'
  | 'funnel' | 'service' | 'optics' | 'abtest';
  /** gate: сид варианта чисел (параметризация) — по нему разбор воспроизводим. */
  gateSeed?: number;
  /** капстоун Ф16: id под-эпизода. */
  capStage?: string;
  /** predict-режим: первый разошедшийся шаг worksheet (null=точно), для профиля. */
  predictFirstDivergent?: string | null;
  // ── ХУКИ v3 (§1, зарезервировано — заполняются в фазах 10–16) ──────────────
  /** M-уровень эпизода → разрез профиля тема×M-уровень (Ф12+). */
  mLevel?: 1 | 2 | 3 | 4 | 5;
  /** F-режим (Ф11): прогноз игрока и метрики (mase/pinball/baseline). */
  forecast?: Record<string, unknown>;
  /** M3 (Ф10): результат fit-чека модели игрока против hold-out лога. */
  fit?: Record<string, unknown>;
  /** M5 (Ф13): решения по этапам multi-stage эпизода. */
  stageDecisions?: unknown[];
  /** калибровка (Ф15): 80%-интервалы игрока для coverage/Brier. */
  confidenceIntervals?: unknown[];
}

export interface SavedConfig {
  taskId: string; // pk
  config: Config;
}

/** Прогресс капстоуна (Ф16): каскад под-эпизодов, чекпоинт+resume. */
export interface SavedCapstone {
  caseId: string; // pk
  current: number;
  stages: Record<string, { done: boolean; pass: boolean; ts: number }>;
  /**
   * Состояние ПОПЫТКИ по под-эпизодам (ревью 15.09): номер сцены и серия
   * переживают F5 и переход на соседний под-эпизод. Раньше это жило только в
   * `useState` панели, и перезагрузка возвращала сцену 0 — механика «попытка
   * стоит сцены» обходилась кнопкой F5.
   *
   * Поле НЕиндексируемое и необязательное: Dexie кладёт его в ту же запись,
   * версия схемы не меняется, а записи, сделанные до правки, читаются как
   * «сессий нет» (см. `stageSession` в logic/capstone.ts).
   */
  sessions?: Record<string, { attempts: number; streak: number; passed: boolean; salt?: number; saltFrom?: number }>;
}

/** Сохранённая сеть конструктора (Ф20: «💾 Мои сети»). */
export interface SavedSandboxNet {
  name: string; // pk
  net: SandboxNet;
  positions: Record<string, XY>;
  ts: number;
}

/* ── Проектировщик (v5): слои и риск-ядро — только типы и таблицы ─────────── */

/** Значения одного слоя на одном узле/ребре системы (PK = layerKey). */
export interface SavedLayerValue {
  /** `layerKey(systemId, layerId, targetId)` */
  key: string;
  systemId: string;
  layerId: ValueNs;
  targetId: string;
  fields: LayerFields;
  ts: number;
}

export interface SavedRisk {
  id: string;
  systemId: string;
  layerId: LayerId;
  nodeIds: string[];
  cause: string;
  /** вероятность 0..1 */
  probability: number;
  /** ущерб, деньги */
  damage: number;
  owner: string;
}

export interface SavedControl {
  id: string;
  systemId: string;
  riskIds: string[];
  type: string;
  stationId?: string;
}

export interface SavedEvidence {
  id: string;
  systemId: string;
  controlId: string;
  note: string;
  ts: number;
}

export interface SavedIncident {
  id: string;
  systemId: string;
  riskId?: string;
  nodeId?: string;
  ts: number;
  status: 'open' | 'closed';
  note: string;
}

export const DB_NAME = 'ops-architect';

/**
 * Экспортируется ради тестов: миграционный тест открывает БД под своим именем
 * и со своей фабрикой IndexedDB. Приложение пользуется только `db` ниже.
 */
export class OpsDB extends Dexie {
  journal!: Table<JournalEntry, number>;
  configs!: Table<SavedConfig, string>;
  capstone!: Table<SavedCapstone, string>;
  sandboxNets!: Table<SavedSandboxNet, string>;
  /** Ф51-Б6: журнал экспериментов (PK = `версия движка|runHash`) */
  experiments!: Table<ExperimentRecord, string>;
  layerValues!: Table<SavedLayerValue, string>;
  /** v6: каталог переменных (паспорта; глобальный, не по системам) */
  variables!: Table<VarDef, string>;
  commits!: Table<VersionCommit, string>;
  snapshots!: Table<SavedSnapshot, string>;
  refs!: Table<VersionRef, string>;
  risks!: Table<SavedRisk, string>;
  controls!: Table<SavedControl, string>;
  evidence!: Table<SavedEvidence, string>;
  incidents!: Table<SavedIncident, string>;

  constructor(name: string = DB_NAME, options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
    });
    // v2: добавлен store капстоуна (существующие journal/configs сохраняются).
    this.version(2).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
    });
    // v3 (Ф20): сохранённые сети конструктора; существующие store не меняются
    // (Dexie дописывает новую таблицу, старые записи переживают апгрейд).
    this.version(3).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
    });
    /**
     * v4 (Ф51-Б6): журнал экспериментов. Как и v3 — ТОЛЬКО добавление таблицы:
     * схемы `journal`/`configs`/`capstone`/`sandboxNets` повторены байт-в-байт,
     * поэтому Dexie не трогает существующие записи (миграция без потерь).
     *
     * Индексы: `netHash` — «все прогоны этой сети», `ts` — сортировка ленты,
     * `planId` — «точки одного плана». Первичный ключ `key` включает версию
     * движка, поэтому строки разных движков физически не могут слиться.
     */
    this.version(4).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
      experiments: 'key, netHash, ts, planId',
    });
    /**
     * v5 (Проектировщик): слои и риск-ядро. ТОЛЬКО добавление таблиц; схемы v4
     * повторены байт-в-байт (замок — db-migration.test.ts).
     */
    this.version(5).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
      experiments: 'key, netHash, ts, planId',
      layerValues: 'key, systemId, layerId, targetId',
      risks: 'id, systemId, layerId',
      controls: 'id, systemId, stationId',
      evidence: 'id, systemId, controlId',
      incidents: 'id, systemId, riskId, ts',
    });
    /**
     * v6 (Проектировщик, переменные): каталог паспортов переменных. Как и прежде —
     * ТОЛЬКО добавление таблицы, схемы v5 повторены байт-в-байт. Значения
     * переменных живут в `layerValues` (пространство 'vars'), новой таблицы не нужно.
     */
    this.version(6).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
      experiments: 'key, netHash, ts, planId',
      layerValues: 'key, systemId, layerId, targetId',
      risks: 'id, systemId, layerId',
      controls: 'id, systemId, stationId',
      evidence: 'id, systemId, controlId',
      incidents: 'id, systemId, riskId, ts',
      variables: 'id',
    });
    /**
     * v7 (фаза 5 «Рамка и версии», §3б): история модели — коммиты, снимки по
     * хэшу содержимого (без дублей), ветки и метки. ТОЛЬКО добавление таблиц,
     * схемы v6 повторены байт-в-байт.
     */
    this.version(7).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
      experiments: 'key, netHash, ts, planId',
      layerValues: 'key, systemId, layerId, targetId',
      risks: 'id, systemId, layerId',
      controls: 'id, systemId, stationId',
      evidence: 'id, systemId, controlId',
      incidents: 'id, systemId, riskId, ts',
      variables: 'id',
      commits: 'id, systemId, ts',
      snapshots: 'hash',
      refs: 'key, systemId',
    });
  }
}

export const db = new OpsDB();

/** Автосейв конфигурации задачи (атомарно через put). */
export async function saveConfig(taskId: string, config: Config): Promise<void> {
  await db.configs.put({ taskId, config });
}

export async function loadConfig(taskId: string): Promise<Config | undefined> {
  return (await db.configs.get(taskId))?.config;
}

export async function addJournal(entry: JournalEntry): Promise<void> {
  await db.journal.add(entry);
}

/** Идемпотентная запись: заменяет прошлые записи с тем же taskId (капстоун —
 *  пересдача под-эпизода не должна плодить дубли в журнале/матрице профиля). */
export async function upsertJournalByTaskId(entry: JournalEntry): Promise<void> {
  await db.transaction('rw', db.journal, async () => {
    await db.journal.where('taskId').equals(entry.taskId).delete();
    await db.journal.add(entry);
  });
}

export async function listJournal(): Promise<JournalEntry[]> {
  return db.journal.orderBy('ts').reverse().toArray();
}

/** Автосейв прогресса капстоуна (атомарно через put). */
export async function saveCapstone(p: SavedCapstone): Promise<void> {
  await db.capstone.put(p);
}

export async function loadCapstone(caseId: string): Promise<SavedCapstone | undefined> {
  return db.capstone.get(caseId);
}

/* ── Ф20: сохранённые сети конструктора ─────────────────────────────────── */

/** Сохранить/перезаписать сеть по имени (атомарно через put). */
export async function saveSandboxNet(rec: SavedSandboxNet): Promise<void> {
  await db.sandboxNets.put(rec);
}

export async function loadSandboxNet(name: string): Promise<SavedSandboxNet | undefined> {
  return db.sandboxNets.get(name);
}

export async function deleteSandboxNet(name: string): Promise<void> {
  await db.sandboxNets.delete(name);
}

/** Список сохранённых сетей (по имени; PK = name). */
export async function listSandboxNets(): Promise<SavedSandboxNet[]> {
  return db.sandboxNets.orderBy('name').toArray();
}

/* ── Ф51-Б6: журнал экспериментов ───────────────────────────────────────── */

/**
 * Потолок строк журнала. Одна запись — это шапка прогона и десяток чисел
 * (~1 КБ), но план на 64 точки пишет 64 строки за нажатие, и без потолка
 * хранилище растёт без предела на каждом свипе. 2000 строк ≈ 30 планов.
 */
export const EXPERIMENTS_MAX = 2000;

/** Идемпотентно по ключу: повтор того же эксперимента не плодит строк. */
export async function putExperiment(rec: ExperimentRecord): Promise<void> {
  await db.experiments.put(rec);
}

/** Пакетная запись точек плана — одной транзакцией, а не 64 отдельными. */
export async function putExperiments(recs: ExperimentRecord[]): Promise<void> {
  if (recs.length === 0) return;
  await db.experiments.bulkPut(recs);
}

export async function listExperiments(limit = 200): Promise<ExperimentRecord[]> {
  return db.experiments.orderBy('ts').reverse().limit(limit).toArray();
}

export async function clearExperiments(): Promise<void> {
  await db.experiments.clear();
}

/**
 * Обрезка старых строк. Отдельной функцией, а не внутри `putExperiment`:
 * удаление — необратимая операция, и запускать её на каждой записи значило бы
 * платить сканом таблицы за каждую точку плана.
 */
export async function trimExperiments(max = EXPERIMENTS_MAX): Promise<number> {
  const n = await db.experiments.count();
  if (n <= max) return 0;
  const stale = await db.experiments.orderBy('ts').limit(n - max).primaryKeys();
  await db.experiments.bulkDelete(stale);
  return stale.length;
}

/* ── Проектировщик: значения слоёв ──────────────────────────────────────── */

/** Записать/перезаписать значения слоя на цели (атомарно через put). */
export async function putLayerValue(rec: SavedLayerValue, target: OpsDB = db): Promise<void> {
  await target.layerValues.put(rec);
}

export async function deleteLayerValue(key: string, target: OpsDB = db): Promise<void> {
  await target.layerValues.delete(key);
}

/** Все значения слоёв одной системы (по индексу systemId). */
export async function listLayerValues(systemId: string, target: OpsDB = db): Promise<SavedLayerValue[]> {
  return target.layerValues.where('systemId').equals(systemId).toArray();
}

/**
 * «💾» АТОМАРНО: сеть, стирание прежних значений системы и запись новых — ОДНОЙ
 * rw-транзакцией. Сбой на любом шаге откатывает всё: на диске либо прежнее
 * состояние, либо новое целиком, но не «сеть новая, значения стёрты»
 * (финальное ревью Ф-П2: запись по одному вне транзакции оставляла диск пустым
 * под сообщением «сохранена»).
 */
export async function saveNetWithLayers(
  rec: SavedSandboxNet,
  systemId: string,
  layers: SavedLayerValue[],
  target: OpsDB = db,
): Promise<void> {
  await target.transaction('rw', target.sandboxNets, target.layerValues, async () => {
    await target.sandboxNets.put(rec);
    await target.layerValues.where('systemId').equals(systemId).delete();
    if (layers.length > 0) await target.layerValues.bulkPut(layers);
  });
}

/** Все значения слоёв системы — прочь (удалена или пересохранена сохранённая сеть). */
export async function deleteLayerSystem(systemId: string, target: OpsDB = db): Promise<void> {
  await target.layerValues.where('systemId').equals(systemId).delete();
}

/* ── v6: каталог переменных ─────────────────────────────────────────────── */

export async function putVariable(v: VarDef, target: OpsDB = db): Promise<void> {
  await target.variables.put(v);
}

export async function deleteVariable(id: string, target: OpsDB = db): Promise<void> {
  await target.variables.delete(id);
}

export async function listVariables(target: OpsDB = db): Promise<VarDef[]> {
  return target.variables.toArray();
}

/* ── v7: история модели (фаза 5) ─────────────────────────────────────────── */

export interface SavedSnapshot {
  hash: string;
  snapshot: ModelSnapshot;
}

/**
 * «💾» = коммит: снимок (по хэшу, без дублей) + коммит + сдвиг ветки — одной
 * транзакцией. Ветка ушла вперёд с момента чтения головы (вторая вкладка) —
 * громкая ошибка, а не молча потерянный коммит.
 */
export async function commitVersion(
  snap: { hash: string; snapshot: ModelSnapshot },
  commit: VersionCommit,
  branchKey: string,
  expectedHead: string | undefined,
  target: OpsDB = db,
): Promise<void> {
  await target.transaction('rw', target.snapshots, target.commits, target.refs, async () => {
    const ref = await target.refs.get(branchKey);
    if (ref?.commit !== expectedHead) {
      throw new Error('история ушла вперёд в другом окне — перезагрузи историю и повтори');
    }
    if ((await target.snapshots.get(snap.hash)) === undefined) await target.snapshots.put(snap);
    await target.commits.put(commit);
    await target.refs.put({
      ...(ref ?? { key: branchKey, systemId: commit.systemId, kind: 'branch' as const, name: branchKey.split('|').at(-1)! }),
      commit: commit.id,
    });
  });
}

export async function loadHistory(systemId: string, target: OpsDB = db): Promise<{ commits: VersionCommit[]; refs: VersionRef[] }> {
  const [commits, refs] = await Promise.all([
    target.commits.where('systemId').equals(systemId).toArray(),
    target.refs.where('systemId').equals(systemId).toArray(),
  ]);
  return { commits, refs };
}

export async function loadSnapshot(hash: string, target: OpsDB = db): Promise<ModelSnapshot | undefined> {
  return (await target.snapshots.get(hash))?.snapshot;
}

export async function putRef(ref: VersionRef, target: OpsDB = db): Promise<void> {
  await target.refs.put(ref);
}

/**
 * Удалили сохранённую сеть — её ветка «Факт» НЕ должна стать родителем новой
 * сети с тем же именем (ревью Ф5, MED-3). Коммиты не удаляются: голова уходит в
 * метку-архив «удалена …», ветки больше нет — новая сеть начнёт историю с нуля.
 */
export async function archiveBranch(systemId: string, branchKey: string, target: OpsDB = db): Promise<void> {
  await target.transaction('rw', target.refs, async () => {
    const ref = await target.refs.get(branchKey);
    if (ref === undefined) return;
    const name = `удалена ${new Date().toISOString()}`;
    await target.refs.put({ key: `${systemId}|tag|${name}`, systemId, kind: 'tag', name, commit: ref.commit });
    await target.refs.delete(branchKey);
  });
}
