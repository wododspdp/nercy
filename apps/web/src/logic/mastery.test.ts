import { describe, it, expect } from 'vitest';
import { masteryGate } from './mastery.js';
import type { JournalEntry } from '../db.js';

const entry = (taskId: string, passed: boolean, tags: string[]): JournalEntry => ({
  taskId, tier: 1, principleTags: tags, journal: passed ? '🟢' : '🔴', passed,
  cost: 100, passRate: passed ? 1 : 0, fails: 0, diagnosisCorrect: true, ts: 1,
});

/** a theory gate pass of a block (mode='gate'). */
const gate = (block: string): JournalEntry => ({
  taskId: `gate-${block}`, tier: 1, principleTags: [block], journal: '🟢', passed: true,
  cost: 0, passRate: 1, fails: 0, diagnosisCorrect: true, ts: 1, mode: 'gate',
});
/** the passed theory gate T1 (little+kingman+buffer). */
const GATE_T1 = [gate('little'), gate('kingman'), gate('buffer')];

describe('masteryGate T1→T2', () => {
  it('пусто → T2 закрыт', () => {
    const m = masteryGate([]);
    expect(m.t2Unlocked).toBe(false);
    expect(m.passedT1).toBe(0);
  });

  it('3 T1 {little,kingman,buffer} + theory gate T1 → T2 открыт', () => {
    const entries = [
      entry('a', true, ['little']),
      entry('b', true, ['kingman']),
      entry('c', true, ['buffer']),
      ...GATE_T1,
    ];
    const m = masteryGate(entries);
    expect(m.passedT1).toBe(3);
    expect(m.gateT1Passed).toBe(true);
    expect(m.t2Unlocked).toBe(true);
  });

  it('3 T1 БЕЗ theory gate → T2 закрыт, указывает недостачу gate (§8)', () => {
    const entries = [entry('a', true, ['little']), entry('b', true, ['kingman']), entry('c', true, ['buffer'])];
    const m = masteryGate(entries);
    expect(m.t2Unlocked).toBe(false);
    expect(m.missing.some((x) => x.includes('theory gate'))).toBe(true);
  });

  it('3 T1, но без kingman → закрыт, указывает недостачу', () => {
    const entries = [
      entry('a', true, ['little']),
      entry('b', true, ['buffer']),
      entry('c', true, ['pooling']),
    ];
    const m = masteryGate(entries);
    expect(m.t2Unlocked).toBe(false);
    expect(m.missing).toContain('принцип kingman');
  });

  it('повтор ОДНОЙ задачи не даёт 3 разных (защита от фермы)', () => {
    const entries = [
      entry('a', true, ['little', 'kingman', 'buffer']),
      entry('a', true, ['little', 'kingman', 'buffer']),
      entry('a', true, ['little', 'kingman', 'buffer']),
    ];
    expect(masteryGate(entries).passedT1).toBe(1); // one task
    expect(masteryGate(entries).t2Unlocked).toBe(false);
  });

  it('проваленные задачи не считаются', () => {
    const entries = [entry('a', false, ['little']), entry('b', false, ['kingman'])];
    expect(masteryGate(entries).passedT1).toBe(0);
  });
});

describe('masteryGate: границы режимов (Ф7)', () => {
  const design = (id: string, tags: string[]): JournalEntry => ({
    taskId: id, tier: 1, principleTags: tags, journal: '🟢', passed: true,
    cost: 100, passRate: 1, fails: 0, diagnosisCorrect: true, ts: 1,
  });
  const predict = (id: string, tags: string[]): JournalEntry => ({
    ...design(id, tags), mode: 'predict', predictFirstDivergent: null,
  });

  it('predict-записи НЕ разблокируют T2 (связка режимов — Ф9)', () => {
    const entries = [predict('p1', ['little']), predict('p2', ['kingman']), predict('p3', ['buffer'])];
    expect(masteryGate(entries).t2Unlocked).toBe(false);
    expect(masteryGate(entries).passedT1).toBe(0); // predict does not count
  });

  it('старые записи без mode = design (backward-compat) + gate T1 → открыт', () => {
    const entries = [design('a', ['little']), design('b', ['kingman']), design('c', ['buffer']), ...GATE_T1];
    expect(masteryGate(entries).t2Unlocked).toBe(true);
  });
});
