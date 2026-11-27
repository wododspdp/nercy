/**
 * MAP DECISIONS, EXTRACTED FROM THE DOM.
 *
 * 🔴 The whole "link as state" feature used to live in `mount.ts` — a file no
 * test imported and no mutation touched. Switching it off entirely (not
 * reading `?pain`, not writing the address, not reacting to an external
 * selection) left 341 tests and `tsc` green. Nobody guarded the main promise
 * of the feature.
 *
 * The cause was structural: `vitest` runs in the `node` environment here, so
 * there is nowhere to write a DOM test. Hence whatever can be checked without
 * the DOM — the decisions themselves — is extracted from it. `mount.ts` keeps
 * only events and markup substitution.
 */
import { SYMPTOMS } from '../config/symptoms.js';
import type { MapState } from './render.js';

/** Whether the item is known at all — a foreign id must not change the state. */
export function знаемПункт(id: string): boolean {
  return SYMPTOMS.some((s) => s.id === id);
}

/**
 * Check or uncheck an item.
 *
 * Returns a NEW state; the original is left untouched — otherwise a test has
 * nothing to compare the markup with, and a half-applied selection can easily
 * end up on screen.
 */
export function togglePain(state: MapState, id: string): MapState {
  if (!знаемПункт(id)) return state;
  const было = state.picked.includes(id);
  return {
    ...state,
    picked: было ? state.picked.filter((x) => x !== id) : [...state.picked, id],
    /*
      The selected node may have stopped being lit — the focus is cleared so that
      the map does not stay dimmed around a node the visitor no longer selects.
      The whole-zone highlight from a link goes away too: the visitor started
      choosing personally.
    */
    focus: null,
    zone: null,
  };
}

/** Tap on a node: a repeated tap clears the selection. */
export function toggleNode(state: MapState, id: string): MapState {
  return { ...state, focus: state.focus === id ? null : id };
}

/**
 * State from the parsed address.
 *
 * A separate function because it is exactly what must not be switched off
 * unnoticed: without it an arrival from a video link silently turns into an
 * empty map.
 */
export function stateFromLink(
  base: MapState,
  link: { pains: string[]; zone: string | null; utm: Array<[string, string]>; extra: Array<[string, string]> },
): MapState {
  return {
    ...base,
    picked: link.pains,
    focus: null,
    zone: link.zone,
    // whatever the visitor came with stays visible, even after unchecking it
    fromLink: link.pains,
    /*
      🔴 ALL TAGS GO TO THE DIAGNOSTIC, NOT ONLY `utm_*`. `gclid` was carefully
      preserved on the landing page and lost exactly on the transition — i.e.
      where the conversion is counted. Google Ads auto-tagging sets `gclid`.
    */
    utm: link.extra,
  };
}
