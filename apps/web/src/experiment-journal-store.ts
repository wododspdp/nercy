/**
 * THE EXPERIMENT JOURNAL SURVIVES A RELOAD.
 *
 * ── 🔴 WHAT IT WAS: WRITE-ONLY STORAGE ────────────────────────────────────────
 *
 * `db.listExperiments()` was written, exported — and CALLED NOWHERE:
 * the only occurrence of the name in all of `src` was its own definition.
 * `ExperimentPanel` created the journal through `useRef(new ExperimentJournal())`,
 * i.e. EMPTY, and never loaded records from disk.
 *
 * A live measurement: run a plan (9 records on screen) → F5 → no table,
 * `exp-journal-count` is absent, while IndexedDB holds the same 9 rows with keys
 * like `1.1.0|0a0a814b…`. So `putExperiments`/`trimExperiments` wrote and
 * DELETED data nobody would read, reuse of points
 * (`surface.reused`) worked only within one tab, and the promise
 * "a journal by hashes, to recall it half an hour later" was not kept at all.
 *
 * This was the THIRD case of "a function written and never called" (before it —
 * `wipPlacementCheck` in the laws showcase). An earlier lock of this class grepped
 * the panel SOURCE — and a grep is blind both to `{false && …}` and to a commented-out
 * line. So a BEHAVIOUR lock stands here: the panel IS RENDERED into markup, and
 * the test looks for the saved hash in the markup itself (`experiment-journal-store.test.ts`).
 *
 * ── WHY AN EXTERNAL STORE, NOT A `useEffect` IN THE PANEL ──────────────────────────
 *
 * A `useEffect` lives in the component, and "forgetting it" is exactly the class of error
 * being fixed. Here loading hangs on ACCESS to the state: anyone who reads
 * the snapshot (including the very first render of the panel) thereby starts hydration.
 * The call cannot be skipped without ceasing to read the data at all — and then the screen
 * shows nothing, and that is visible.
 *
 * ⚠ There are no numbers here. The store only holds `ExperimentJournal` from `logic/experiment.ts`
 * and moves records to/from Dexie — no second numeric stack is introduced.
 */
import { ExperimentJournal, type ExperimentRecord } from './logic/experiment.js';
import { listExperiments } from './db.js';

/**
 * How many rows to load from disk. The same number as the `listExperiments`
 * default: the on-screen table is cut to 40 rows anyway, and keeping the whole
 * cap of 2000 records in memory is pointless — reuse of plan points
 * works on the most recent ones.
 */
export const EXPERIMENT_HYDRATE_LIMIT = 200;

export interface ExperimentJournalSnapshot {
  journal: ExperimentJournal;
  /** grows on EVERY change: by it React knows it is time to re-render */
  version: number;
  /** hydration finished (with success or failure) */
  hydrated: boolean;
  /** how many rows were loaded from disk at start */
  restored: number;
  /** a non-empty string = the journal could not be loaded from disk, and this is why */
  error: string | null;
}

let snapshot: ExperimentJournalSnapshot = {
  journal: new ExperimentJournal(),
  version: 0,
  hydrated: false,
  restored: 0,
  error: null,
};

const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;

function commit(patch: Partial<ExperimentJournalSnapshot>): void {
  // the REFERENCE must change: `useSyncExternalStore` compares snapshots by `===`,
  // and an in-place mutation would wake no subscriber
  snapshot = { ...snapshot, ...patch, version: snapshot.version + 1 };
  for (const l of [...listeners]) l();
}

/**
 * Loads the journal from disk. Idempotent: parallel calls wait for the same
 * load, repeated calls after completion do nothing.
 */
export async function ensureExperimentJournalHydrated(): Promise<void> {
  if (snapshot.hydrated) return;
  if (inFlight !== null) return inFlight;
  inFlight = (async (): Promise<void> => {
    try {
      const recs = await listExperiments(EXPERIMENT_HYDRATE_LIMIT);
      /*
       * 🔴 ORDER: HYDRATION AGAINST THE FIRST RUN. The "run the plan" button
       * is available from the first frame, while the IndexedDB read is asynchronous. If the plan
       * finished before the load, `hydrate` does NOT touch keys already
       * computed (see `ExperimentJournal.hydrate`) — a result
       * the person sees on screen cannot be overwritten by the disk.
       */
      const restored = snapshot.journal.hydrate(recs);
      commit({ hydrated: true, restored, error: null });
    } catch (e) {
      /*
       * A storage failure must NOT bring the panel down: private mode, disabled
       * IndexedDB, a schema upgrade race. The journal stays usable in memory, and
       * the reason goes to the screen — "empty" and "broken" must be distinguishable.
       */
      commit({ hydrated: true, restored: 0, error: e instanceof Error ? e.message : String(e) });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** The subscription for `useSyncExternalStore`. The very fact of subscribing starts hydration. */
export function subscribeExperimentJournal(cb: () => void): () => void {
  listeners.add(cb);
  void ensureExperimentJournalHydrated();
  return () => { listeners.delete(cb); };
}

/**
 * The snapshot for `useSyncExternalStore`.
 *
 * ⚠ Returns a CACHED reference (React requires stability between
 * changes) and arms hydration on the way. The side effect here is deliberate:
 * so "read the journal" and "load the journal from disk" become one action,
 * and the second cannot be forgotten without giving up the first.
 */
export function getExperimentJournalSnapshot(): ExperimentJournalSnapshot {
  void ensureExperimentJournalHydrated();
  return snapshot;
}

/** The journal as an object — the same instance that lies in the snapshot. */
export function experimentJournal(): ExperimentJournal {
  return snapshot.journal;
}

/**
 * Tells subscribers that the journal was changed from outside (`runPlan` writes to it
 * directly — that is its design, the journal does not know about React).
 */
export function notifyExperimentJournalChanged(): void {
  commit({});
}

/** For tests only: returns the store to its initial state. */
export function resetExperimentJournalStoreForTests(records: readonly ExperimentRecord[] = []): void {
  snapshot = {
    journal: new ExperimentJournal(records),
    version: 0,
    hydrated: false,
    restored: 0,
    error: null,
  };
  listeners.clear();
  inFlight = null;
}
