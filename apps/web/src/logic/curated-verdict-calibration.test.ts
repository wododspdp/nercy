/**
 * THE TASK BANK CALIBRATION IS CHECKED ON THE WINDOW THE VERDICT USES.
 *
 * The measurement this lock was written for. The bank's calibration
 * lock lives in `packages/solver/src/curated.test.ts` and measures the margin
 * of the reference answer on `DEFAULT_SOLVE_OPTS` — the FAST search window
 * (R=20, warm-up 1 000, horizon 8 000). The player's verdict, however, is issued on the
 * `HIDDEN` profile. While the windows coincided there was no discrepancy; once the verdict window
 * was lengthened, calibration and verdict DIVERGED, and no test noticed:
 * for `t1-buffer-ward` the solver lock printed 0.95 ("there is margin") while a real
 * submission gave 0.88 ("not passed") — the cheap correct answer stopped passing.
 *
 * This lock removes the very possibility of such a divergence: it takes the `HIDDEN` object
 * (not copied numbers) and checks that the reference answer of EVERY task
 * holds its threshold with margin EXACTLY where the verdict is computed. If the profile changes,
 * the lock is recomputed with it and goes red on the task whose calibration
 * the profile broke.
 *
 * What the lock does NOT do: it does not enumerate configurations again (that is the
 * solver's job on the fast window) and does not prove the reference is OPTIMAL on the long
 * window — only that it PASSES there with margin.
 */
import { describe, it, expect } from 'vitest';
import { CURATED, type Config, type Task } from '@ops/tasks';
import { solveTask, configCost } from '@ops/solver';
import { simulateTask } from './simulate-task.js';
import { summarize } from './summary.js';
import { HIDDEN } from './profiles.js';

describe('банк калиброван на профиле вердикта', () => {
  for (const task of CURATED) {
    it(`${task.id}: эталонный ответ держит порог на HIDDEN с запасом`, () => {
      const best = solveTask(task).best;
      expect(best, `${task.id}: солвер не нашёл решения`).toBeDefined();
      const cfg: Config = best!.config;
      const s = summarize(task, cfg, simulateTask(task, cfg, HIDDEN), 'hidden');
      expect(s.pass, `${task.id}: эталон НЕ сдаётся на профиле вердикта (pr=${s.passRate.toFixed(2)})`).toBe(true);
      expect(s.passRate, `${task.id}: эталон на кромке порога (pr=${s.passRate.toFixed(2)})`)
        .toBeGreaterThanOrEqual(task.slo.passRate + 0.02);
    }, 300_000);
  }
});

/*
 * THE OTHER SIDE OF CALIBRATION. The lock above only guarded that the
 * reference PASSES. Nobody guarded that a cheap wrong answer does NOT pass:
 * for `t2-buffer-sizing` buffer 1 (half the cost of the reference) passed on the production seed
 * right on the 0.90 edge, although on 10 other seeds it held the threshold only on two.
 * The candidates are ALL configurations cheaper than the reference (full enumeration over the task's
 * ranges), re-run where the verdict is issued. Taking only
 * the solver shortlist (`verified`) is not enough: 7 cheap configurations lie outside it.
 */
function allConfigs(task: Task): Config[] {
  let acc: Config[] = [{ servers: {}, buffer: {} }];
  for (const st of task.stations) {
    const next: Config[] = [];
    for (const c of acc) {
      for (let n = st.servers.min; n <= st.servers.max; n++) {
        if (st.buffer === undefined) {
          next.push({ servers: { ...c.servers, [st.id]: n }, buffer: c.buffer });
          continue;
        }
        for (let b = st.buffer.min; b <= st.buffer.max; b++) {
          next.push({ servers: { ...c.servers, [st.id]: n }, buffer: { ...c.buffer, [st.id]: b } });
        }
      }
    }
    acc = next;
  }
  return acc;
}

describe('банк: дешевле эталона на профиле вердикта не сдаётся', () => {
  for (const task of CURATED) {
    it(`${task.id}: ни одно решение дешевле эталона не сдаётся на HIDDEN`, () => {
      const solved = solveTask(task);
      const best = solved.best!;
      const cheaper = allConfigs(task).filter((c) => configCost(task, c) < best.cost);
      // the solver shortlist must be a subset of the enumeration — otherwise the enumeration is incomplete
      for (const v of solved.verified.filter((x) => x.cost < best.cost)) {
        expect(cheaper.some((c) => JSON.stringify(c) === JSON.stringify(v.config)), `${task.id}: перебор не видит ${JSON.stringify(v.config)}`).toBe(true);
      }
      const leaks = cheaper
        .map((c) => ({ c, s: summarize(task, c, simulateTask(task, c, HIDDEN), 'hidden') }))
        .filter((x) => x.s.pass)
        .map((x) => `cost ${x.s.cost} pr=${x.s.passRate.toFixed(2)} ${JSON.stringify(x.c)}`);
      expect(leaks, `${task.id}: дешёвый ответ сдаётся мимо эталона`).toEqual([]);
    }, 600_000);
  }
});
