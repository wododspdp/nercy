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
 * Reserved hook: a profile cut by topic × M-level. The data is already being
 * collected (JournalEntry.mLevel); the function comes later (for now only the schema —
 * no dead buttons in the UI). Key of the future matrix: `${tag}@M${mLevel}`.
 */
export type MLevelProfileKey = `${string}@M${1 | 2 | 3 | 4 | 5}`;

/**
 * Profile by principles: per-principle counters from the journal (tags are taken from the
 * entry itself — self-contained, survives reloads/generated tasks).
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
    // the principle profile uses DESIGN episodes: in predict, "passed" means prediction accuracy —
    // different semantics, must not be mixed. Old entries without mode count as design.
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
