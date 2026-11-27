/**
 * The Dexie v4 → v5 migration (the Designer): old data survives the upgrade.
 *
 * The v4 database is created by a SEPARATE Dexie declaration — a copy of the v1..v4 schemas from db.ts,
 * — then the same file is opened by the application class `OpsDB` (v5). The IndexedDB
 * factory is separate for every test (fake-indexeddb), the global one is untouched.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { OpsDB, putLayerValue, listLayerValues, deleteLayerValue, putVariable, listVariables, commitVersion, loadHistory, loadSnapshot, type SavedSandboxNet } from './db.js';
import { makeCommit, refKey, MAIN_BRANCH, takeSnapshot, snapshotHash } from './logic/versions.js';
import { layerKey } from './logic/layers/types.js';
import { defaultSandboxNet } from './logic/sandbox.js';

/** The v1..v4 schemas — exactly as in db.ts (checked by the lock below). */
const V1 = { journal: '++id, taskId, ts', configs: 'taskId' };
const V2 = { ...V1, capstone: 'caseId' };
const V3 = { ...V2, sandboxNets: 'name' };
const V4 = { ...V3, experiments: 'key, netHash, ts, planId' };
const V5 = {
  ...V4,
  layerValues: 'key, systemId, layerId, targetId',
  risks: 'id, systemId, layerId',
  controls: 'id, systemId, stationId',
  evidence: 'id, systemId, controlId',
  incidents: 'id, systemId, riskId, ts',
};

const V6 = { ...V5, variables: 'id' };

function openV4(name: string, indexedDB: IDBFactory): Dexie {
  const d = new Dexie(name, { indexedDB, IDBKeyRange });
  d.version(1).stores(V1);
  d.version(2).stores(V2);
  d.version(3).stores(V3);
  d.version(4).stores(V4);
  return d;
}

const net1: SavedSandboxNet = {
  name: 'Цех А',
  net: defaultSandboxNet(),
  positions: { S1: { x: 10, y: 20 } },
  ts: 1_700_000_000_000,
};
const net2: SavedSandboxNet = {
  name: 'Склад|Б',
  net: {
    ...defaultSandboxNet(),
    stations: [
      { id: 'A', serviceMean: 2, serviceCv: 0.5, servers: 3, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', serviceMean: 1.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  },
  positions: { A: { x: 0, y: 0 }, B: { x: 200, y: 0 } },
  ts: 1_700_000_001_000,
};

describe('Dexie v4 → v5', () => {
  it('sandboxNets / journal / experiments переживают апгрейд байт-в-байт; layerValues работает', async () => {
    const idb = new IDBFactory();
    const name = 'mig-test';
    const old = openV4(name, idb);
    await old.open();
    expect(old.verno).toBe(4);
    await old.table('sandboxNets').bulkPut([net1, net2]);
    const journal = {
      taskId: 't1', tier: 1, principleTags: ['little'], journal: {}, passed: true,
      cost: 12.5, passRate: 0.9, fails: 0, diagnosisCorrect: true, ts: 42, mode: 'design',
    };
    const jid = await old.table('journal').add(journal);
    const exp = { key: '1.1.0|abc', netHash: 'h1', ts: 7, planId: 'p1', payload: { rho: [0.5, 0.7] } };
    await old.table('experiments').put(exp);
    const before = {
      nets: JSON.stringify(await old.table('sandboxNets').orderBy('name').toArray()),
      journal: JSON.stringify(await old.table('journal').toArray()),
      experiments: JSON.stringify(await old.table('experiments').toArray()),
    };
    old.close();

    const db = new OpsDB(name, { indexedDB: idb, IDBKeyRange });
    await db.open();
    expect(db.verno).toBe(7); // v4 opens straight in the latest schema
    expect(JSON.stringify(await db.sandboxNets.orderBy('name').toArray())).toBe(before.nets);
    expect(JSON.stringify(await db.journal.toArray())).toBe(before.journal);
    expect(JSON.stringify(await db.experiments.toArray())).toBe(before.experiments);
    expect(await db.sandboxNets.count()).toBe(2);
    expect((await db.journal.get(jid as number))?.taskId).toBe('t1');
    expect((await db.sandboxNets.get('Склад|Б'))?.net.stations).toHaveLength(2);

    for (const t of ['layerValues', 'risks', 'controls', 'evidence', 'incidents']) {
      expect(db.tables.map((x) => x.name)).toContain(t);
    }
    const key = layerKey('Цех А', 'finance', 'S1');
    await putLayerValue(
      { key, systemId: 'Цех А', layerId: 'finance', targetId: 'S1', fields: { unitCost: 3, sod: true }, ts: 1 },
      db,
    );
    await putLayerValue(
      { key: layerKey('other', 'flow', 'S1'), systemId: 'other', layerId: 'flow', targetId: 'S1', fields: { x: 1 }, ts: 2 },
      db,
    );
    const mine = await listLayerValues('Цех А', db);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.fields).toEqual({ unitCost: 3, sod: true });
    await deleteLayerValue(key, db);
    expect(await listLayerValues('Цех А', db)).toEqual([]);
    db.close();
  });
});

/*
 * ── lock: the v1–v4 schemas in db.ts did not change, v5 repeats v4 ──────────────
 *
 * WHY A STRUCTURAL LOCK when there is a behavioural test above. A mutation
 * measurement: a table OMITTED in v5 is carried over from v4 by Dexie 4 itself — the data
 * is intact, the behavioural test is green. Only an explicit `sandboxNets:
 * null` loses data (both tests catch it). The db.ts rule "repeat schemas byte for byte"
 * is not checked by behaviour — only this lock guards it.
 */

/** The db.ts source without comments (the lock must not read its own comments). */
function dbSource(): string {
  const src = readFileSync(fileURLToPath(new URL('./db.ts', import.meta.url)), 'utf8');
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** The `this.version(n).stores({...})` schema from the source → an object. */
function storesOf(src: string, n: number): Record<string, string> {
  const m = new RegExp(`this\\.version\\(${n}\\)\\.stores\\(\\{([\\s\\S]*?)\\}\\)`).exec(src);
  if (!m) throw new Error(`version(${n}) не найдена в db.ts`);
  const out: Record<string, string> = {};
  for (const line of m[1]!.split('\n')) {
    const p = /^\s*(\w+):\s*'([^']*)',?\s*$/.exec(line);
    if (p) out[p[1]!] = p[2]!;
    else if (line.trim() !== '') throw new Error(`неразобранная строка схемы v${n}: ${line}`);
  }
  return out;
}

describe('замок схем db.ts', () => {
  it('v1..v4 байт-в-байт как были', () => {
    const src = dbSource();
    expect(storesOf(src, 1)).toEqual(V1);
    expect(storesOf(src, 2)).toEqual(V2);
    expect(storesOf(src, 3)).toEqual(V3);
    expect(storesOf(src, 4)).toEqual(V4);
  });

  it('v5 повторяет КАЖДУЮ схему v4 байт-в-байт и только добавляет таблицы', () => {
    const src = dbSource();
    const v5 = storesOf(src, 5);
    for (const [t, schema] of Object.entries(V4)) expect(v5[t], `v5.${t}`).toBe(schema);
    expect(v5).toEqual(V5);
  });

  it('v6 повторяет КАЖДУЮ схему v5 байт-в-байт и только добавляет каталог переменных', () => {
    const v6 = storesOf(dbSource(), 6);
    for (const [t, schema] of Object.entries(V5)) expect(v6[t], `v6.${t}`).toBe(schema);
    expect(v6).toEqual({ ...V5, variables: 'id' });
  });
});

describe('Dexie v5 → v6 (переменные)', () => {
  it('сети, значения слоёв и журнал переживают апгрейд; каталог переменных работает', async () => {
    const idb = new IDBFactory();
    const name = 'mig-v5-v6';
    const old = new Dexie(name, { indexedDB: idb, IDBKeyRange });
    old.version(1).stores(V1);
    old.version(2).stores(V2);
    old.version(3).stores(V3);
    old.version(4).stores(V4);
    old.version(5).stores(V5);
    await old.open();
    await old.table('sandboxNets').bulkPut([net1, net2]);
    const lv = { key: layerKey('net:Цех А', 'finance', 'S1'), systemId: 'net:Цех А', layerId: 'finance', targetId: 'S1', fields: { unitCost: 7 }, ts: 3 };
    await old.table('layerValues').put(lv);
    const before = {
      nets: JSON.stringify(await old.table('sandboxNets').orderBy('name').toArray()),
      layers: JSON.stringify(await old.table('layerValues').toArray()),
    };
    old.close();

    const db = new OpsDB(name, { indexedDB: idb, IDBKeyRange });
    await db.open();
    expect(db.verno).toBe(7);
    expect(JSON.stringify(await db.sandboxNets.orderBy('name').toArray())).toBe(before.nets);
    expect(JSON.stringify(await db.layerValues.toArray())).toBe(before.layers);
    await putVariable({ id: 'step_time', name: 'Время шага', meaning: '', unit: 'ч', scope: 'node', kind: 'input' }, db);
    expect((await listVariables(db)).map((v) => v.id)).toEqual(['step_time']);
    db.close();
  });
});

describe('Dexie v7 (фаза 5, история модели)', () => {
  it('v7 повторяет КАЖДУЮ схему v6 байт-в-байт и только добавляет commits/snapshots/refs', () => {
    const v7 = storesOf(dbSource(), 7);
    for (const [t, schema] of Object.entries(V6)) expect(v7[t], `v7.${t}`).toBe(schema);
    expect(v7).toEqual({ ...V6, commits: 'id, systemId, ts', snapshots: 'hash', refs: 'key, systemId' });
  });

  it('v6 → v7: сети, значения и каталог переживают апгрейд; коммит пишется, ветка двигается, чужая голова — громкий отказ', async () => {
    const idb = new IDBFactory();
    const name = 'mig-v6-v7';
    const old = new Dexie(name, { indexedDB: idb, IDBKeyRange });
    old.version(1).stores(V1); old.version(2).stores(V2); old.version(3).stores(V3);
    old.version(4).stores(V4); old.version(5).stores(V5); old.version(6).stores(V6);
    await old.open();
    await old.table('sandboxNets').bulkPut([net1, net2]);
    await old.table('variables').put({ id: 'step_time', name: 'Время шага', meaning: '', unit: 'ч', scope: 'node', kind: 'input' });
    const before = JSON.stringify(await old.table('sandboxNets').orderBy('name').toArray());
    old.close();

    const db = new OpsDB(name, { indexedDB: idb, IDBKeyRange });
    await db.open();
    expect(db.verno).toBe(7);
    expect(JSON.stringify(await db.sandboxNets.orderBy('name').toArray())).toBe(before);
    expect((await listVariables(db)).map((v) => v.id)).toEqual(['step_time']);

    const snap = takeSnapshot({ net: defaultSandboxNet(), variables: [], layerValues: {}, systemId: 'net:A' });
    const hash = snapshotHash(snap);
    const c1 = makeCommit({ systemId: 'net:A', parents: [], snapshot: hash, why: 'первая', what: '', ts: 1 });
    const branch = refKey('net:A', 'branch', MAIN_BRANCH);
    await commitVersion({ hash, snapshot: snap }, c1, branch, undefined, db);
    const c2 = makeCommit({ systemId: 'net:A', parents: [c1.id], snapshot: hash, why: 'вторая', what: '', ts: 2 });
    await commitVersion({ hash, snapshot: snap }, c2, branch, c1.id, db);
    const h = await loadHistory('net:A', db);
    expect(h.commits.map((c) => c.why).sort()).toEqual(['вторая', 'первая']);
    expect(h.refs).toEqual([{ key: branch, systemId: 'net:A', kind: 'branch', name: MAIN_BRANCH, commit: c2.id }]);
    expect(await db.snapshots.count()).toBe(1); // an identical snapshot — no duplicate
    expect(await loadSnapshot(hash, db)).toEqual(snap);
    // the branch moved ahead (a second tab) while we write from the old head — a loud refusal, nothing written
    const stale = makeCommit({ systemId: 'net:A', parents: [c1.id], snapshot: hash, why: 'устаревшая', what: '', ts: 3 });
    await expect(commitVersion({ hash, snapshot: snap }, stale, branch, c1.id, db)).rejects.toThrow(/ушла вперёд/);
    expect(await db.commits.count()).toBe(2);
    db.close();
  });
});
