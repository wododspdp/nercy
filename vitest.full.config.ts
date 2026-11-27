import { configDefaults, defineConfig } from 'vitest/config';
import base, { PERF_TESTS, SLOW_TESTS } from './vitest.config.js';
import { HEAVY_MEM_TESTS, STAGES, type Stage } from './vitest.budget.js';

/**
 * A stage of the full run with a memory budget (`vitest.budget.ts`). Started by `scripts/test-full.ts`
 * (`pnpm test:full`); the stage is set by `OPS_TEST_STAGE`:
 *   · light — the common suite without `HEAVY_MEM_TESTS`, `LIGHT_WORKERS` workers;
 *   · heavy — only `HEAVY_MEM_TESTS`, one at a time;
 *   · measure — per-file measurement (`--measure <files>`): the common suite, one worker, heavy-stage heap ceiling.
 * Checks, timeouts and the queue are the same as in `vitest.config.ts` (its `test` is taken whole, without
 * mergeConfig: that one concatenates arrays, and the heavy stage's `include` would become "everything + heavy");
 * only the stage composition and memory change.
 */
const stage = (process.env['OPS_TEST_STAGE'] ?? 'light') as Stage | 'measure';
const s = STAGES[stage === 'measure' ? 'heavy' : stage];
const one = stage !== 'light';
const baseTest = (base as { test?: Record<string, unknown> }).test ?? {};

export default defineConfig({
  test: {
    ...baseTest,
    ...(stage === 'heavy' ? { include: [...HEAVY_MEM_TESTS] } : {}),
    exclude: [...configDefaults.exclude, ...PERF_TESTS, ...SLOW_TESTS, ...(stage === 'light' ? HEAVY_MEM_TESTS : [])],
    pool: 'forks',
    poolOptions: { forks: { isolate: true, execArgv: [`--max-old-space-size=${s.heapMb}`] } },
    minWorkers: 1,
    maxWorkers: one ? 1 : s.workers,
    fileParallelism: !one,
    setupFiles: ['./scripts/test-mem-probe.ts'],
    reporters: ['default', './scripts/test-mem-reporter.ts'],
  },
});
