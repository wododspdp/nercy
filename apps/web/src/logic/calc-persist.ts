/**
 * Results computed on demand ("Показатели → Отделы", the sections of the "Отчёт" panel) survive a page reload.
 * They are stored in the browser's localStorage (a local single-user tool; same as the network draft), bound to
 * the model and the run:
 *   • model — a hash of the WHOLE network (departments, income, labels — everything the calculation reads),
 *     without service ids (edge keys and counters: importing a draft reissues them while the network is the same)
 *     + the engine version;
 *   • run — seed, warm-up, window (and, for the report, the replications field — the tornado runs on it);
 *   • replications — the number actually computed by the run (precision top-up): after a reload there is no run
 *     yet, and until one is made a matching model and run means "saved", not "fresh".
 * Nothing foreign is passed off: an entry for another model is not shown at all (there is nothing to render it
 * on), and an entry for the same model with a different replication count is "stale".
 * The pure part: key, matching, packing (NaN/∞ get an explicit tag: JSON cannot carry them) and the entry list.
 * No browser dependencies — the storage is passed in as a parameter.
 */
import { ENGINE_VERSION, hashNetwork } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import type { DraftStorage } from './draft-autosave.js';

/** How many entries a slot keeps (the latest; different models and runs are different entries). */
export const CALC_SLOT_MAX = 6;

export interface CalcKey {
  /** model hash + engine version */
  model: string;
  /** seed · warm-up · window (· replications field) */
  run: string;
  /** replications actually computed by the run */
  reps: number;
}

/** Matching input: no replication count for the current run (null) — there has been no run yet (after a reload or an edit). */
export interface CalcCur { model: string; run: string; reps: number | null }

export type CalcMatch = 'fresh' | 'saved' | 'stale' | 'none';

/**
 * What the "departments and motivation" calculation reads from `net.costs` (departments.ts, motivation.ts,
 * org-view.ts, OrgPanel.tsx — the test `calc-persist-scope.test.ts` checks this against the sources). Other
 * prices (money screen, perLost…) do not change its numbers, so they are excluded from the `org` model hash; the
 * report hashes ALL prices (its money depends on them).
 */
export const ORG_COST_KEYS = ['waitPerHour', 'currency', 'unitsPerWeek'] as const;

/** Whose hash: `all` — the whole network (report), `org` — without the prices the departments view does not read. */
export type CalcScope = 'all' | 'org';

const hashCache: Record<CalcScope, WeakMap<SandboxNet, string>> = { all: new WeakMap(), org: new WeakMap() };

/** Network for hashing: without edge keys and id counters (service data), everything else as is. */
function hashable(net: SandboxNet, scope: CalcScope): unknown {
  const strip = (xs: ReadonlyArray<{ out: ReadonlyArray<{ key?: string }> }> | undefined): unknown =>
    xs?.map((h) => ({ ...h, out: h.out.map(({ key: _k, ...e }) => e) }));
  const { idSeq: _i, edgeSeq: _e, personSeq: _p, ...rest } = net;
  const costs = scope === 'org' && net.costs !== undefined
    ? Object.fromEntries(Object.entries(net.costs).filter(([k]) => (ORG_COST_KEYS as readonly string[]).includes(k)))
    : net.costs;
  return {
    ...rest,
    ...(costs !== undefined ? { costs } : {}),
    stations: strip(net.stations),
    ...(net.transits !== undefined ? { transits: strip(net.transits) } : {}),
    ...(net.joins !== undefined ? { joins: strip(net.joins) } : {}),
  };
}

/** Numbers JSON cannot carry get a tag (otherwise "buffer ∞" and "not set" would hash the same). */
function tagNonFinite(x: unknown): unknown {
  if (typeof x === 'number') return Number.isFinite(x) ? x : { '#num': String(x) };
  if (x === null || typeof x !== 'object') return x;
  if (Array.isArray(x)) return x.map(tagNonFinite);
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, v]) => v !== undefined).map(([k, v]) => [k, tagNonFinite(v)]));
}

/**
 * Model hash used to bind computed results: the same for a network after export → import (draft), different
 * after an edit to anything the calculation reads (`scope`: `all` — the whole network, `org` — prices only from
 * `ORG_COST_KEYS`).
 */
export function calcModelHash(net: SandboxNet, scope: CalcScope = 'all'): string {
  const cache = hashCache[scope];
  const hit = cache.get(net);
  if (hit !== undefined) return hit;
  const h = `${hashNetwork(tagNonFinite(hashable(net, scope)))}@${ENGINE_VERSION}`;
  cache.set(net, h);
  return h;
}

export function calcRunKey(run: { seed: number; warmup: number; horizon: number; replications?: number }): string {
  return [run.seed, run.warmup, run.horizon, ...(run.replications !== undefined ? [`R${run.replications}`] : [])].join('·');
}

/**
 * Matches an entry against the current model and run: another model or run — "stale" (none — no entry);
 * the same — "fresh" if the replications match the run, "stale" if not, "saved" if there has been no run yet.
 */
export function matchCalc(key: CalcKey | null, cur: CalcCur): CalcMatch {
  if (key === null) return 'none';
  if (key.model !== cur.model || key.run !== cur.run) return 'stale';
  if (cur.reps === null) return 'saved';
  return key.reps === cur.reps ? 'fresh' : 'stale';
}

/** JSON with NaN/∞ tags — the departments calculation carries NaN ("no departures in this replication"), which JSON would turn into null. */
export function packCalcData(x: unknown): string {
  return JSON.stringify(tagNonFinite(x));
}
export function unpackCalcData(s: string): unknown {
  return JSON.parse(s, (_k, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const ks = Object.keys(v);
      if (ks.length === 1 && ks[0] === '#num') return Number((v as { '#num': string })['#num']);
    }
    return v;
  });
}

export interface SavedCalc<T> { key: CalcKey; at: string; data: T }

const isKey = (k: unknown): k is CalcKey => {
  const o = k as Partial<CalcKey> | null;
  return o !== null && typeof o === 'object' && typeof o.model === 'string' && typeof o.run === 'string' && typeof o.reps === 'number' && Number.isFinite(o.reps);
};

/** Slot entries (newest first). Broken data, another version, or data failing validation is dropped (startup does not crash). */
export function readSlot<T>(store: DraftStorage | null, slot: string, valid: (d: unknown) => d is T): Array<SavedCalc<T>> {
  if (store === null) return [];
  let raw: string | null = null;
  try { raw = store.getItem(slot); } catch { return []; }
  if (raw === null) return [];
  try {
    const o = unpackCalcData(raw) as { v?: unknown; items?: unknown };
    if (o === null || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.items)) return [];
    return (o.items as Array<Partial<SavedCalc<unknown>>>).filter((x): x is SavedCalc<T> =>
      x !== null && typeof x === 'object' && isKey(x.key) && typeof x.at === 'string' && valid(x.data));
  } catch {
    return [];
  }
}

/** A new entry goes first; the same model and run are replaced; `CALC_SLOT_MAX` entries are kept. Quota / private mode errors are swallowed. */
export function writeSlot<T>(store: DraftStorage | null, slot: string, items: ReadonlyArray<SavedCalc<T>>, entry: SavedCalc<T>): Array<SavedCalc<T>> {
  const next = [entry, ...items.filter((x) => x.key.model !== entry.key.model || x.key.run !== entry.key.run)].slice(0, CALC_SLOT_MAX);
  if (store !== null) {
    try { store.setItem(slot, packCalcData({ v: 1, items: next })); } catch { /* a convenience, not data */ }
  }
  return next;
}

/** The entry for the current model and run (same model and run, any replication count); none — null. */
export function pickSaved<T>(items: ReadonlyArray<SavedCalc<T>>, cur: CalcCur): SavedCalc<T> | null {
  return items.find((x) => x.key.model === cur.model && x.key.run === cur.run) ?? null;
}
