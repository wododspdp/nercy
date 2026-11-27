import type { JournalEntry } from '../db.js';

/**
 * M-лестница (Ф12): градация НЕОПРЕДЕЛЁННОСТИ постановки (не числа узлов).
 *  M1 — модель+параметры даны (design/predict); M2 — параметры оцени (estimate);
 *  M3 — данные даны, модель построй (m3); M4 — спрос нестационарен, прогнозируй (f);
 *  M5 — multi-stage (Ф13). theory gate — вне лестницы (теория).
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
      return null; // gate и прочее — не M-уровень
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

/** Разрез профиля по M-уровню (из журнала; уровень выводится из mode). */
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

/** Максимальный M-уровень со сдачей (для «докуда добрался»). */
export function highestMLevelReached(entries: JournalEntry[]): MLevel | 0 {
  let hi: MLevel | 0 = 0;
  for (const e of entries) {
    if (!e.passed) continue;
    const lvl = e.mLevel ?? modeToMLevel(e.mode);
    if (lvl !== null && lvl > hi) hi = lvl;
  }
  return hi;
}
