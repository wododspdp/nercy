import { describe, it, expect } from 'vitest';
import { principleProfile } from './profile.js';
import type { JournalEntry } from '../db.js';

const entry = (passed: boolean, diag: boolean, tags: string[]): JournalEntry => ({
  taskId: 't', tier: 1, principleTags: tags, journal: passed ? '🟢' : '🔴', passed,
  cost: 100, passRate: passed ? 1 : 0, fails: passed ? 0 : 1, diagnosisCorrect: diag, ts: 1,
});

describe('principleProfile', () => {
  it('агрегирует по тегам принципов из записи', () => {
    const entries = [
      entry(true, true, ['little']),
      entry(false, false, ['little']),
      entry(true, true, ['kingman']),
    ];
    const prof = principleProfile(entries);
    const little = prof.find((p) => p.tag === 'little')!;
    expect(little.attempts).toBe(2);
    expect(little.passes).toBe(1);
    expect(little.fails).toBe(1);
    expect(little.diagnosisCorrect).toBe(1);
    expect(prof.find((p) => p.tag === 'kingman')!.passes).toBe(1);
  });

  it('пустой журнал → пустой профиль', () => {
    expect(principleProfile([])).toEqual([]);
  });
});
