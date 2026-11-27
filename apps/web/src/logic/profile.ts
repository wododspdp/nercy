import type { JournalEntry } from '../db.js';
import { cmpCode } from './cmp.js';

export interface PrincipleStat {
  tag: string;
  attempts: number;
  passes: number;
  fails: number;
  diagnosisCorrect: number;
}

/**
 * ХУК v3 (§1, зарезервировано): разрез профиля тема × M-уровень. Данные уже
 * копятся (JournalEntry.mLevel), функцию строим в Ф12+ (сейчас — только схема,
 * мёртвых кнопок в UI не заводим). Ключ будущей матрицы: `${tag}@M${mLevel}`.
 */
export type MLevelProfileKey = `${string}@M${1 | 2 | 3 | 4 | 5}`;

/**
 * Профиль по принципам: счётчики per-принцип из журнала (теги берутся из самой
 * записи — самодостаточно, переживает перезагрузку/сгенерированные задачи).
 */
export function principleProfile(entries: JournalEntry[]): PrincipleStat[] {
  const stats = new Map<string, PrincipleStat>();
  const get = (tag: string): PrincipleStat => {
    let s = stats.get(tag);
    if (!s) {
      s = { tag, attempts: 0, passes: 0, fails: 0, diagnosisCorrect: 0 };
      stats.set(tag, s);
    }
    return s;
  };
  for (const e of entries) {
    // профиль принципов — по DESIGN-эпизодам: у predict «passed» = точность прогноза,
    // семантика иная, смешивать нельзя. Старые записи без mode = design.
    if ((e.mode ?? 'design') !== 'design') continue;
    for (const tag of e.principleTags) {
      const s = get(tag);
      s.attempts++;
      if (e.passed) s.passes++;
      else s.fails++;
      if (e.diagnosisCorrect) s.diagnosisCorrect++;
    }
  }
  return [...stats.values()].sort((a, b) => cmpCode(a.tag, b.tag));
}
