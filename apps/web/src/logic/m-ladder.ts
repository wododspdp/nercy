import type { JournalEntry } from '../db.js';

/**
 * The M-ladder: a gradation of the UNCERTAINTY of the problem statement (not of the number of nodes).
 *  M1 — the model and parameters are given (design/predict); M2 — estimate the parameters (estimate);
 *  M3 — the data is given, build the model (m3); M4 — demand is non-stationary, forecast it (f);
 *  M5 — multi-stage. The theory gate is outside the ladder (theory).
 */
export type MLevel = 1 | 2 | 3 | 4 | 5;

export function modeToMLevel(mode?: string): MLevel | null {
  switch (mode ?? 'design') {
    case 'design':
    case 'predict':
      return 1;
    case 'estimate':
      return 2;
    case 'm3':
      return 3;
    case 'f':
      return 4;
    case 'm5':
      return 5;
    default:
      return null; // gate and the rest are not an M-level
  }
}

export const MLEVEL_LABEL: Record<MLevel, string> = {
  1: 'M1 · модель+параметры даны',
  2: 'M2 · оцени параметры',
  3: 'M3 · построй модель',
  4: 'M4 · прогноз спроса',
  5: 'M5 · multi-stage',
};

export interface MLevelStat {
  mLevel: MLevel;
  label: string;
  passed: number;
  total: number;
}

/** Profile breakdown by M-level (from the journal; the level is derived from mode). */
export function mLevelProfile(entries: JournalEntry[]): MLevelStat[] {
  const agg = new Map<MLevel, { passed: number; total: number }>();
  for (const e of entries) {
    const lvl = e.mLevel ?? modeToMLevel(e.mode);
    if (lvl === null) continue;
    const a = agg.get(lvl) ?? { passed: 0, total: 0 };
    a.total++;
    if (e.passed) a.passed++;
    agg.set(lvl, a);
  }
  return ([1, 2, 3, 4, 5] as MLevel[])
    .filter((l) => agg.has(l))
    .map((l) => ({ mLevel: l, label: MLEVEL_LABEL[l], passed: agg.get(l)!.passed, total: agg.get(l)!.total }));
}

/** The highest M-level passed (for "how far did the player get"). */
export function highestMLevelReached(entries: JournalEntry[]): MLevel | 0 {
  let hi: MLevel | 0 = 0;
  for (const e of entries) {
    if (!e.passed) continue;
    const lvl = e.mLevel ?? modeToMLevel(e.mode);
    if (lvl !== null && lvl > hi) hi = lvl;
  }
  return hi;
}
