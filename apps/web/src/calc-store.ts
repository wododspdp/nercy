/**
 * Store for results computed on demand: the live entry of this session (with the network it was computed on) plus
 * entries saved in localStorage (without the network: shown only for the SAME model, rendered against the current
 * network, which matches by hash). Key and matching live in `logic/calc-persist.ts`.
 */
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { SandboxNet } from './logic/sandbox.js';
import { draftStorage, type DraftStorage } from './logic/draft-autosave.js';
import { matchCalc, pickSaved, readSlot, writeSlot, type CalcCur, type CalcKey, type SavedCalc } from './logic/calc-persist.js';

export interface LiveCalc<T> { key: CalcKey; net: SandboxNet; data: T }

export interface CalcStoreState<T> {
  /** last result computed in this session (rendered as "stale" after an edit, judged by its network) */
  live: LiveCalc<T> | null;
  /** saved entries of the slot (newest first); null — not read yet */
  saved: Array<SavedCalc<T>> | null;
  put: (net: SandboxNet, key: CalcKey, data: T) => void;
}

export function createCalcStore<T>(slot: string, valid: (d: unknown) => d is T, storage: () => DraftStorage | null = draftStorage): UseBoundStore<StoreApi<CalcStoreState<T>>> {
  return create<CalcStoreState<T>>((set, get) => ({
    live: null,
    saved: null,
    put: (net, key, data) => {
      const items = get().saved ?? readSlot(storage(), slot, valid);
      const saved = writeSlot(storage(), slot, items, { key, at: new Date().toISOString(), data });
      set({ live: { key, net, data }, saved });
    },
  }));
}

/** Saved entries are read once, lazily (on first display), not at module import. */
export function ensureSaved<T>(store: UseBoundStore<StoreApi<CalcStoreState<T>>>, slot: string, valid: (d: unknown) => d is T, storage: () => DraftStorage | null = draftStorage): void {
  if (store.getState().saved === null) store.setState({ saved: readSlot(storage(), slot, valid) });
}

export type CalcViewState = 'no-run' | 'none' | 'fresh' | 'saved' | 'stale';

/**
 * What to show for the current model and run:
 *  • an entry of the same model and run (live or saved) — fresh / saved (no run yet) / stale (different
 *    replication count); rendered against the current network;
 *  • otherwise the live entry of this session — "stale" by its own network (no run — "run first");
 *  • a saved entry of ANOTHER model is never shown.
 */
export function resolveCalc<T>(s: Pick<CalcStoreState<T>, 'live' | 'saved'>, net: SandboxNet, cur: CalcCur): { state: CalcViewState; net: SandboxNet | null; data: T | null } {
  const same = (k: CalcKey): boolean => k.model === cur.model && k.run === cur.run;
  const hit = s.live !== null && same(s.live.key) ? { key: s.live.key, data: s.live.data } : pickSaved(s.saved ?? [], cur);
  if (hit !== null) {
    const m = matchCalc(hit.key, cur);
    return { state: m, net, data: hit.data };
  }
  if (cur.reps === null) return { state: 'no-run', net: null, data: null };
  if (s.live !== null) return { state: 'stale', net: s.live.net, data: s.live.data };
  return { state: 'none', net: null, data: null };
}
