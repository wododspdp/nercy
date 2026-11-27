/**
 * FRESHNESS OF A REPORT RELATIVE TO THE RUN WINDOW.
 *
 * The sensitivity and experiment panels keep their result in local
 * state but print the header LIVE from the store. While the window was an
 * immutable constant there could be no mismatch. With a setter there can: under
 * the live label "warm-up 2850, window 9850" there could be numbers computed on
 * 1000/8000, with nothing to tell them apart.
 *
 * The decision is deliberately moved out of JSX: four mutations of the
 * markup survived the whole test suite — what lives in a component is
 * checked by nothing.
 */
export interface RunWindow {
  warmup: number;
  horizon: number;
}

/** Whether the windows differ. `null` snapshot — no report yet, nothing to compare. */
export function isStaleWindow(snapshot: RunWindow | null, current: RunWindow): boolean {
  if (snapshot === null) return false;
  return snapshot.warmup !== current.warmup || snapshot.horizon !== current.horizon;
}

/**
 * Warning text — with the numbers of BOTH windows.
 *
 * "Stale, recompute" without numbers does not let a person see what exactly
 * changed and how much it matters: a difference of 50 warm-up units and a
 * four-fold difference read the same.
 */
export function staleWindowNote(snapshot: RunWindow | null, current: RunWindow): string | null {
  if (!isStaleWindow(snapshot, current)) return null;
  const s = snapshot as RunWindow;
  return `Отчёт посчитан на ДРУГОМ окне (прогрев ${s.warmup}, горизонт ${s.horizon}), `
    + `а в прогоне сейчас прогрев ${current.warmup}, горизонт ${current.horizon}. `
    + 'Числа сравнимы только внутри одного окна — пересчитай.';
}
