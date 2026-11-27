import { describe, it, expect } from 'vitest';
import { modeToMLevel, mLevelProfile, highestMLevelReached } from './m-ladder.js';
import type { JournalEntry } from '../db.js';

const e = (mode: JournalEntry['mode'], passed: boolean): JournalEntry => ({
  taskId: `${mode}-${passed}-${Math.random()}`, tier: 1, principleTags: ['x'], journal: passed ? '🟢' : '🔴',
  passed, cost: 0, passRate: passed ? 1 : 0, fails: 0, diagnosisCorrect: true, ts: 1, mode,
});

describe('modeToMLevel: mode → уровень неопределённости', () => {
  it('design/predict→M1, estimate→M2, m3→M3, f→M4, gate→null', () => {
    expect(modeToMLevel('design')).toBe(1);
    expect(modeToMLevel(undefined)).toBe(1); // old records = design
    expect(modeToMLevel('predict')).toBe(1);
    expect(modeToMLevel('estimate')).toBe(2);
    expect(modeToMLevel('m3')).toBe(3);
    expect(modeToMLevel('f')).toBe(4);
    expect(modeToMLevel('gate')).toBeNull();
  });
});

describe('mLevelProfile: разрез по M-уровню', () => {
  it('считает passed/total по уровням, gate не учитывает', () => {
    const entries = [
      e('design', true), e('design', false),
      e('estimate', true),
      e('m3', true), e('m3', true),
      e('f', false),
      e('gate', true), // не M-уровень
    ];
    const p = mLevelProfile(entries);
    expect(p.find((x) => x.mLevel === 1)).toEqual({ mLevel: 1, label: expect.any(String), passed: 1, total: 2 });
    expect(p.find((x) => x.mLevel === 2)!.passed).toBe(1);
    expect(p.find((x) => x.mLevel === 3)!.passed).toBe(2);
    expect(p.find((x) => x.mLevel === 4)!.total).toBe(1);
    expect(p.some((x) => x.mLevel > 4)).toBe(false); // no M5 records
  });
});

describe('highestMLevelReached', () => {
  it('макс уровень со сдачей', () => {
    expect(highestMLevelReached([e('design', true), e('m3', true)])).toBe(3);
    expect(highestMLevelReached([e('f', false)])).toBe(0); // did not pass
    expect(highestMLevelReached([])).toBe(0);
  });
});
