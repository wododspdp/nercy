/**
 * Б-303: стор посчитанного по кнопке — живая запись этой сессии (с сетью, на которой посчитано) + сохранённые в
 * localStorage (без сети: показываются только на ТОЙ ЖЕ модели, рендер — по текущей сети, она с той же по хэшу).
 * Ключ и сверка — `logic/calc-persist.ts`.
 */
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { SandboxNet } from './logic/sandbox.js';
import { draftStorage, type DraftStorage } from './logic/draft-autosave.js';
import { matchCalc, pickSaved, readSlot, writeSlot, type CalcCur, type CalcKey, type SavedCalc } from './logic/calc-persist.js';

export interface LiveCalc<T> { key: CalcKey; net: SandboxNet; data: T }

export interface CalcStoreState<T> {
  /** последнее посчитанное в этой сессии (рендер «устарело» после правки — по его сети) */
  live: LiveCalc<T> | null;
  /** сохранённые записи слота (новые первыми); null — ещё не читали */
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

/** Сохранённое читается один раз, лениво (на первом показе), — не на импорте модуля. */
export function ensureSaved<T>(store: UseBoundStore<StoreApi<CalcStoreState<T>>>, slot: string, valid: (d: unknown) => d is T, storage: () => DraftStorage | null = draftStorage): void {
  if (store.getState().saved === null) store.setState({ saved: readSlot(storage(), slot, valid) });
}

export type CalcViewState = 'no-run' | 'none' | 'fresh' | 'saved' | 'stale';

/**
 * Что показать для текущих модели и прогона:
 *  • запись той же модели и прогона (живая или сохранённая) — свежо / сохранено (прогона ещё нет) / устарело (другие
 *    повторы); рендер — по текущей сети;
 *  • иначе живая запись этой сессии — «устарело» по её сети (прогона нет — «сначала прогон»);
 *  • сохранённая запись ДРУГОЙ модели не показывается никогда.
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
