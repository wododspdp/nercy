import type { JournalEntry } from '../db.js';

export function passedTaskIds(entries: JournalEntry[]): Set<string> {
  return new Set(entries.filter((e) => e.passed).map((e) => e.taskId));
}

export interface MasteryState {
  t2Unlocked: boolean;
  passedT1: number;
  coveredTags: Set<string>;
  /** passed theory gate blocks */
  gateBlocks: Set<string>;
  /** whether theory gate T1 is passed (little + kingman + pool∨buf) */
  gateT1Passed: boolean;
  /** what is missing to unlock T2 */
  missing: string[];
}

/** Passed theory gate blocks (mode='gate', passed). The block is in principleTags[0]. */
export function gatePassedBlocks(entries: JournalEntry[]): Set<string> {
  const blocks = new Set<string>();
  for (const e of entries) {
    if (e.mode === 'gate' && e.passed && e.principleTags[0]) blocks.add(e.principleTags[0]);
  }
  return blocks;
}

/** The "block → mode" link: the gate block "statistics" passed → the Estimate mode is open. */
export function estimateUnlocked(entries: JournalEntry[]): boolean {
  return gatePassedBlocks(entries).has('statistics');
}

/** M3 requires the simulation-literacy mini block; M4 requires the forecasting topic (a soft lock). */
export function m3Unlocked(entries: JournalEntry[]): boolean {
  return gatePassedBlocks(entries).has('sim-literacy');
}
export function m4Unlocked(entries: JournalEntry[]): boolean {
  return gatePassedBlocks(entries).has('forecasting');
}

/**
 * Mastery gate T1→T2: T2 opens after a PASS on ≥3 DIFFERENT T1 tasks (design)
 * covering {little, kingman, pooling ∨ buffer}, AND theory gate T1 passed —
 * the same topics in the theory minimum. Counted from journal entries (survives a reload).
 */
export function masteryGate(entries: JournalEntry[]): MasteryState {
  const passedT1Ids = new Set<string>();
  const tags = new Set<string>();
  for (const e of entries) {
    // the design part of the gate: predict/estimate/gate do not count towards the T1 task counter.
    if ((e.mode ?? 'design') !== 'design') continue;
    if (e.passed && e.tier === 1) {
      passedT1Ids.add(e.taskId);
      for (const tag of e.principleTags) tags.add(tag);
    }
  }
  const passedT1 = passedT1Ids.size;
  const hasLittle = tags.has('little');
  const hasKingman = tags.has('kingman');
  const hasPoolOrBuf = tags.has('pooling') || tags.has('buffer');
  const enoughCount = passedT1 >= 3;

  const gateBlocks = gatePassedBlocks(entries);
  const gateT1Passed = gateBlocks.has('little') && gateBlocks.has('kingman') && (gateBlocks.has('pooling') || gateBlocks.has('buffer'));

  const t2Unlocked = enoughCount && hasLittle && hasKingman && hasPoolOrBuf && gateT1Passed;

  const missing: string[] = [];
  if (!enoughCount) missing.push(`сдай ещё ${3 - passedT1} задач T1`);
  if (!hasLittle) missing.push('принцип little');
  if (!hasKingman) missing.push('принцип kingman');
  if (!hasPoolOrBuf) missing.push('pooling или buffer');
  if (!gateT1Passed) missing.push('сдай theory gate (little/kingman/pool∨buf)');

  return { t2Unlocked, passedT1, coveredTags: tags, gateBlocks, gateT1Passed, missing };
}
