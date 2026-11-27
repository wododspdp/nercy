/**
 * LOCK: THE SUBMISSION SCREEN DOES NOT STATE THE REPLICATION COUNT AS A LITERAL.
 *
 * The measurement this lock was written for. The verdict profile
 * was switched from a hundred replications to twenty — while FOUR on-screen strings kept
 * promising "R=100": the submission message, the button tooltip, the verdict banner and the caption in
 * the builder. No test guarded them: the number was typed by hand, and code and
 * screen drifted apart silently.
 *
 * The lock reads the SOURCES and requires that no hard-coded replication count stands next to the word «джиттер» (jitter; it marks
 * every submission-related string). The value must
 * come from `HIDDEN.R`.
 *
 * ⚠ An honest limitation: the lock is textual and sees only these three files. It does not
 * forbid hard-coding the number SOMEWHERE ELSE and does not check that the screen shows
 * exactly that value — the neighbouring render tests guard that.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILES = ['../store.ts', '../components/TaskDock.tsx', '../components/SandboxPanel.tsx'];

describe('строки сдачи не врут о числе репликаций', () => {
  for (const rel of FILES) {
    it(`${rel}: число репликаций не вписано рядом со словом «джиттер»`, () => {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
      const bad = src.split(/\r?\n/)
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => /джиттер/i.test(line) && /R=\d/.test(line));
      expect(bad.map((b) => `${b.n}: ${b.line.trim().slice(0, 90)}`), 'вписанное число репликаций').toEqual([]);
    });
  }

  it('значение берётся из профиля, а не из литерала', () => {
    for (const rel of FILES) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
      expect(src, `${rel}: нет обращения к HIDDEN.R`).toContain('HIDDEN.R');
    }
  });
});

/**
 * LOCK: THE SCREEN DOES NOT PROMISE THAT GUESSING IS IMPOSSIBLE.
 *
 * Measured: a bot that computes nothing but remembers its tries passes a capstone
 * stage in about 45 attempts (statistics on 200 bases). So guessing IS
 * POSSIBLE — it is just expensive, because every attempt burns a scene.
 * The string «перебором этап не сдаётся» ("the stage cannot be brute-forced") once replaced the honest
 * caveat about an unlimited oracle; the lock keeps it from coming back.
 */
describe('капстоун не обещает того, чего не доказано', () => {
  it('на экране нет обещания «перебором не сдаётся»', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/CapstonePanel.tsx', import.meta.url)), 'utf8');
    const visible = src.split(/\r?\n/).filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'));
    expect(visible.join('\n'), 'обещание невозможности подбора вернулось на экран')
      .not.toContain('перебором этап не сдаётся');
  });
});
