import { configDefaults, defineConfig } from 'vitest/config';
import { CostFirstSequencer } from './vitest.sequencer.js';

/**
 * The core perf test with a time budget runs SEPARATELY (`pnpm test:perf`): under the load of the common run it
 * failed spuriously (1.82 against a threshold of 1.78, green on its own) and could hide a real failure. It is not
 * part of the common run; the budget is guarded by the separate run.
 */
/** Tests expect the default language: a NERCY_LANG left in the developer's shell must not leak into them (tests that need en set it themselves). Every config imports this module. */
delete process.env['NERCY_LANG'];

export const PERF_TESTS = ['packages/core/src/perf.test.ts'];
/**
 * Slow locks run SEPARATELY (`pnpm test:slow`): the bank precision lock on 5 seeds with a ceiling of 800
 * replications takes ~10 min, so it is not part of the common run.
 */
export const SLOW_TESTS = ['apps/*/src/**/*.slow.test.ts'];

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, ...PERF_TESTS, ...SLOW_TESTS],
    // The longest files go first (vitest 2.1.9 does not read its own timing cache and puts small heavy files at the
    // tail); the order is locked by apps/web/src/test-order.test.ts
    sequence: { sequencer: CostFirstSequencer },
    /*
     * THE TIMEOUT IS A MEASURED NUMBER, NOT "LARGE ENOUGH TO STOP FLICKERING".
     *
     * What was wrong with the earlier raise from 5 to 20 s. Its justification ("the heaviest tests take 0.3–2.5 s")
     * was WRONG, and the raise itself was almost inert: going back to 5 s gives a full suite with exit 0 and not a
     * single timeout, while the heaviest file takes 18 s and is not subject to the threshold at all.
     *
     * The reason is HOW the vitest timeout works: it does not interrupt a SYNCHRONOUS test body. While the body spins
     * a DES in one stack, the event loop has no chance to step in, and the threshold never fires at any value.
     *
     * MEASUREMENT on a full run (json reporter, machine under parallel load from other processes — exactly the mode
     * in which the flakes were caught):
     *
     *   · async bodies: 137 of 4104 `it(...)` declarations, in 24 files (3.3 %).
     *     ONLY these can be interrupted by this threshold.
     *   · the longest async body: 5 646 ms (`decision.test.ts`). EXACTLY ONE is longer than 5 s, none longer than 20 s.
     *   · synchronous bodies longer than 5 s: 67, longer than 20 s: 11, record 59 633 ms
     *     (`capstone-clinic.test.ts`). All of them passed: the threshold does not apply to them.
     *
     * Hence the real cause of the earlier "Test timed out in 5000ms" failures: under load the worst async body sits
     * RIGHT AT the five-second threshold (5.6 s against a limit of 5.0 s). This is not "a flake hidden by a timeout" —
     * it is a threshold that cuts through the real distribution of run times.
     *
     * Value: ×2.5 of the worst measured async body (5.65 s) ≈ 14 s, rounded to 15 s. Not 20 — the extra five seconds
     * cover nothing and only prolong a run that is really hung.
     *
     * ⚠ WHAT THIS THRESHOLD DOES NOT DO. It does not guard 96.7 % of the tests: a synchronous body stuck in an
     * infinite loop will hang the run forever at any value. If such a guard is needed, it is separate work (a
     * subprocess with an external killer), not a line in the config — do not pretend it already exists.
     */
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
