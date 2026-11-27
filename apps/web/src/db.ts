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
  /** tier and tags are in the record itself → mastery/profile survive a reload
   *  even if the generated task is no longer in the list (in memory). */
  tier: 1 | 2;
  principleTags: string[];
  journal: Journal;
  /** whether the hidden test was passed (for mastery/profile — the journal emoji is ambiguous) */
  passed: boolean;
  cost: number;
  passRate: number;
  fails: number;
  diagnosisCorrect: boolean;
  ts: number;
  /** the episode mode. Absent → 'design' (backward compatibility with old records).
   *  'gate' — the theory gate (the principle block is in principleTags[0]); 'm3' — M3; 'f' — forecast; 'm5' — multi-stage;
   *  'sandbox-challenge' — passing a constructor challenge. */
  mode?: 'design' | 'predict' | 'estimate' | 'gate' | 'm3' | 'f' | 'm5' | 'pool' | 'capstone' | 'sandbox-challenge';
  /** the pool: which mechanic (spot/calibration/forensics/sensitivity). */
  /**
   * The pool mechanic. The union was DUPLICATED here and in the store, and they have already diverged:
   * adding a mechanic compiled, while writing to the journal did not. The list
   * is extended in both places at once, otherwise the outcome is lost silently.
   */
  poolMechanic?: 'spot' | 'calibration' | 'forensics' | 'sensitivity' | 'chain'
  | 'funnel' | 'service' | 'optics' | 'abtest';
  /** gate: the seed of the number variant (parametrisation) — the walkthrough is reproducible by it. */
  gateSeed?: number;
  /** the capstone: the sub-episode id. */
  capStage?: string;
  /** predict mode: the first diverged worksheet step (null = exact), for the profile. */
  predictFirstDivergent?: string | null;
  // ── v3 HOOKS (reserved — filled in by later features) ──────────────
  /** The episode's M-level → the profile breakdown topic×M-level. */
  mLevel?: 1 | 2 | 3 | 4 | 5;
  /** F mode: the player's forecast and metrics (mase/pinball/baseline). */
  forecast?: Record<string, unknown>;
  /** M3: the result of the fit check of the player's model against the hold-out log. */
  fit?: Record<string, unknown>;
  /** M5: decisions by stage of a multi-stage episode. */
  stageDecisions?: unknown[];
  /** calibration: the player's 80% intervals for coverage/Brier. */
  confidenceIntervals?: unknown[];
}

export interface SavedConfig {
  taskId: string; // pk
  config: Config;
}

/** Capstone progress: a cascade of sub-episodes, checkpoint + resume. */
export interface SavedCapstone {
  caseId: string; // pk
  current: number;
  stages: Record<string, { done: boolean; pass: boolean; ts: number }>;
  /**
   * The state of an ATTEMPT per sub-episode: the scene number and the streak
   * survive F5 and a move to a neighbouring sub-episode. Earlier this lived only in
   * the panel's `useState`, and a reload returned scene 0 — the mechanic "an attempt
   * costs a scene" was bypassed with the F5 key.
   *
   * The field is NON-indexed and optional: Dexie puts it into the same record,
   * the schema version does not change, and records made before the change read as
   * "no sessions" (see `stageSession` in logic/capstone.ts).
   */
  sessions?: Record<string, { attempts: number; streak: number; passed: boolean; salt?: number; saltFrom?: number }>;
}

/** A saved constructor network ("💾 my networks"). */
export interface SavedSandboxNet {
  name: string; // pk
  net: SandboxNet;
  positions: Record<string, XY>;
  ts: number;
}

/* ── the Designer (v5): layers and the risk core — types and tables only ─────────── */

/** The values of one layer at one node/edge of a system (PK = layerKey). */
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
  /** probability 0..1 */
  probability: number;
  /** damage, money */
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
 * Exported for the tests: the migration test opens a database under its own name
 * and with its own IndexedDB factory. The application uses only `db` below.
 */
export class OpsDB extends Dexie {
  journal!: Table<JournalEntry, number>;
  configs!: Table<SavedConfig, string>;
  capstone!: Table<SavedCapstone, string>;
  sandboxNets!: Table<SavedSandboxNet, string>;
  /** the experiment journal (PK = `engine version|runHash`) */
  experiments!: Table<ExperimentRecord, string>;
  layerValues!: Table<SavedLayerValue, string>;
  /** v6: the variable catalogue (passports; global, not per system) */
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
    // v2: the capstone store is added (the existing journal/configs are kept).
    this.version(2).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
    });
    // v3: saved constructor networks; the existing stores do not change
    // (Dexie appends the new table, old records survive the upgrade).
    this.version(3).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
    });
    /**
     * v4: the experiment journal. Like v3 — ONLY a table is added:
     * the `journal`/`configs`/`capstone`/`sandboxNets` schemas are repeated byte for byte,
     * so Dexie does not touch existing records (a lossless migration).
     *
     * Indexes: `netHash` — "all runs of this network", `ts` — sorting the feed,
     * `planId` — "the points of one plan". The primary key `key` includes the engine
     * version, so rows of different engines physically cannot merge.
     */
    this.version(4).stores({
      journal: '++id, taskId, ts',
      configs: 'taskId',
      capstone: 'caseId',
      sandboxNets: 'name',
      experiments: 'key, netHash, ts, planId',
    });
    /**
     * v5 (the Designer): layers and the risk core. ONLY tables are added; the v4 schemas
     * are repeated byte for byte (the lock — db-migration.test.ts).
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
     * v6 (the Designer, variables): the catalogue of variable passports. As before —
     * ONLY a table is added, the v5 schemas are repeated byte for byte. Variable
     * values live in `layerValues` (the 'vars' space), no new table is needed.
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
     * v7 (frame and versions): the model history — commits, snapshots by
     * content hash (no duplicates), branches and tags. ONLY tables are added,
     * the v6 schemas are repeated byte for byte.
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

/** Autosave of the task configuration (atomic through put). */
export async function saveConfig(taskId: string, config: Config): Promise<void> {
  await db.configs.put({ taskId, config });
}

export async function loadConfig(taskId: string): Promise<Config | undefined> {
  return (await db.configs.get(taskId))?.config;
}

export async function addJournal(entry: JournalEntry): Promise<void> {
  await db.journal.add(entry);
}

/** An idempotent write: replaces earlier records with the same taskId (the capstone —
 *  retaking a sub-episode must not breed duplicates in the journal/profile matrix). */
export async function upsertJournalByTaskId(entry: JournalEntry): Promise<void> {
  await db.transaction('rw', db.journal, async () => {
    await db.journal.where('taskId').equals(entry.taskId).delete();
    await db.journal.add(entry);
  });
}

export async function listJournal(): Promise<JournalEntry[]> {
  return db.journal.orderBy('ts').reverse().toArray();
}

/** Autosave of capstone progress (atomic through put). */
export async function saveCapstone(p: SavedCapstone): Promise<void> {
  await db.capstone.put(p);
}

export async function loadCapstone(caseId: string): Promise<SavedCapstone | undefined> {
  return db.capstone.get(caseId);
}

/* ── saved constructor networks ─────────────────────────────────── */

/** Saves/overwrites a network by name (atomic through put). */
export async function saveSandboxNet(rec: SavedSandboxNet): Promise<void> {
  await db.sandboxNets.put(rec);
}

export async function loadSandboxNet(name: string): Promise<SavedSandboxNet | undefined> {
  return db.sandboxNets.get(name);
}

export async function deleteSandboxNet(name: string): Promise<void> {
  await db.sandboxNets.delete(name);
}

/** The list of saved networks (by name; PK = name). */
export async function listSandboxNets(): Promise<SavedSandboxNet[]> {
  return db.sandboxNets.orderBy('name').toArray();
}

/* ── the experiment journal ───────────────────────────────────────── */

/**
 * The cap on journal rows. One record is a run header and a dozen numbers
 * (~1 KB), but a 64-point plan writes 64 rows per click, and without a cap
 * the storage grows without bound on every sweep. 2000 rows ≈ 30 plans.
 */
export const EXPERIMENTS_MAX = 2000;

/** Idempotent by key: repeating the same experiment does not breed rows. */
export async function putExperiment(rec: ExperimentRecord): Promise<void> {
  await db.experiments.put(rec);
}

/** A batch write of plan points — in one transaction, not 64 separate ones. */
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
 * Trims old rows. A separate function, not inside `putExperiment`:
 * deletion is irreversible, and running it on every write would mean
 * paying a table scan for every plan point.
 */
export async function trimExperiments(max = EXPERIMENTS_MAX): Promise<number> {
  const n = await db.experiments.count();
  if (n <= max) return 0;
  const stale = await db.experiments.orderBy('ts').limit(n - max).primaryKeys();
  await db.experiments.bulkDelete(stale);
  return stale.length;
}

/* ── the Designer: layer values ──────────────────────────────────────── */

/** Writes/overwrites layer values at a target (atomic through put). */
export async function putLayerValue(rec: SavedLayerValue, target: OpsDB = db): Promise<void> {
  await target.layerValues.put(rec);
}

export async function deleteLayerValue(key: string, target: OpsDB = db): Promise<void> {
  await target.layerValues.delete(key);
}

/** All layer values of one system (by the systemId index). */
export async function listLayerValues(systemId: string, target: OpsDB = db): Promise<SavedLayerValue[]> {
  return target.layerValues.where('systemId').equals(systemId).toArray();
}

/**
 * "💾" ATOMICALLY: the network, erasing the system's earlier values and writing the new ones — in ONE
 * rw transaction. A failure at any step rolls everything back: the disk holds either the earlier
 * state or the new one in full, but not "the network is new, the values are erased"
 * (writing one by one outside a transaction left the disk empty
 * under the message "saved").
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

/** All layer values of a system — removed (a saved network was deleted or re-saved). */
export async function deleteLayerSystem(systemId: string, target: OpsDB = db): Promise<void> {
  await target.layerValues.where('systemId').equals(systemId).delete();
}

/* ── v6: the variable catalogue ─────────────────────────────────────────────── */

export async function putVariable(v: VarDef, target: OpsDB = db): Promise<void> {
  await target.variables.put(v);
}

export async function deleteVariable(id: string, target: OpsDB = db): Promise<void> {
  await target.variables.delete(id);
}

export async function listVariables(target: OpsDB = db): Promise<VarDef[]> {
  return target.variables.toArray();
}

/* ── v7: the model history ─────────────────────────────────────────── */

export interface SavedSnapshot {
  hash: string;
  snapshot: ModelSnapshot;
}

/**
 * "💾" = a commit: a snapshot (by hash, no duplicates) + a commit + moving the branch — in one
 * transaction. The branch moved ahead since the head was read (a second tab) —
 * a loud error, not a silently lost commit.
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
 * A saved network was deleted — its "fact" branch must NOT become the parent of a new
 * network with the same name. Commits are not deleted: the head goes into
 * an archive tag "deleted …", the branch no longer exists — a new network starts its history from scratch.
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
