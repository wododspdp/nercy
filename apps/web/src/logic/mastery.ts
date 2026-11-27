import type { JournalEntry } from '../db.js';

export function passedTaskIds(entries: JournalEntry[]): Set<string> {
  return new Set(entries.filter((e) => e.passed).map((e) => e.taskId));
}

export interface MasteryState {
  t2Unlocked: boolean;
  passedT1: number;
  coveredTags: Set<string>;
  /** сданные theory gate-блоки */
  gateBlocks: Set<string>;
  /** сдан ли theory gate T1 (little + kingman + pool∨buf) */
  gateT1Passed: boolean;
  /** чего не хватает до разблокировки T2 */
  missing: string[];
}

/** Сданные theory gate-блоки (mode='gate', passed). Блок — в principleTags[0]. */
export function gatePassedBlocks(entries: JournalEntry[]): Set<string> {
  const blocks = new Set<string>();
  for (const e of entries) {
    if (e.mode === 'gate' && e.passed && e.principleTags[0]) blocks.add(e.principleTags[0]);
  }
  return blocks;
}

/** Связка «блок → режим» (Ф9): сдан gate-блок «statistics» → открыт Estimate-режим. */
export function estimateUnlocked(entries: JournalEntry[]): boolean {
  return gatePassedBlocks(entries).has('statistics');
}

/** Ф14 §7: M3 требует sim-грамотность-мини; M4 требует forecasting-тему (мягкий замок). */
export function m3Unlocked(entries: JournalEntry[]): boolean {
  return gatePassedBlocks(entries).has('sim-literacy');
}
export function m4Unlocked(entries: JournalEntry[]): boolean {
  return gatePassedBlocks(entries).has('forecasting');
}

/**
 * Mastery-gate T1→T2: T2 открывается после PASS ≥3 РАЗНЫХ задач T1 (design),
 * покрывающих {little, kingman, pooling ∨ buffer}, И сдан theory gate T1 (§8) —
 * те же темы в теорминимуме. Считаем по записям журнала (переживает перезагрузку).
 */
export function masteryGate(entries: JournalEntry[]): MasteryState {
  const passedT1Ids = new Set<string>();
  const tags = new Set<string>();
  for (const e of entries) {
    // design-часть gate: predict/estimate/gate не идут в счётчик задач T1.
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
