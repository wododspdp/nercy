import { defineConfig } from 'vitest/config';
import { SLOW_TESTS } from './vitest.config.js';

/**
 * Slow locks (bank precision on 5 seeds with a ceiling of 800 replications, ~10 min) — separate from the common
 * run, a single process. Run: `pnpm test:slow`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: SLOW_TESTS,
    fileParallelism: false,
    testTimeout: 600_000,
  },
});
