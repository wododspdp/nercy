import { defineConfig } from 'vitest/config';
import { PERF_TESTS } from './vitest.config.js';

/**
 * Perf tests with a time budget — separate from the common run and in a single process (no neighbours that steal
 * CPU and make the budget meaningless). Run: `pnpm test:perf`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: PERF_TESTS,
    fileParallelism: false,
    testTimeout: 600_000,
  },
});
