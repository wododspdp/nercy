import { describe, it, expect } from 'vitest';
import { gradeEpisode } from './grade.js';

describe('gradeEpisode', () => {
  it('🟢 pass с первой попытки', () => {
    expect(gradeEpisode({ fails: 0, hiddenPass: true, anyWrongDiagnosis: false })).toBe('🟢');
  });
  it('🟡 pass после фейлов', () => {
    expect(gradeEpisode({ fails: 2, hiddenPass: true, anyWrongDiagnosis: true })).toBe('🟡');
  });
  it('🔴 не сдал + неверный диагноз', () => {
    expect(gradeEpisode({ fails: 3, hiddenPass: false, anyWrongDiagnosis: true })).toBe('🔴');
  });
  it('🟡 не сдал, но диагнозы верные', () => {
    expect(gradeEpisode({ fails: 3, hiddenPass: false, anyWrongDiagnosis: false })).toBe('🟡');
  });
});
