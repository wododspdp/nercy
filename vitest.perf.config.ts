import { defineConfig } from 'vitest/config';
import { PERF_TESTS } from './vitest.config.js';

/**
 * Перф-тесты с бюджетом времени — отдельно от общего прогона и по одному процессу (без соседей,
 * которые крадут процессор и делают бюджет ложным). Запуск: `pnpm test:perf`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: PERF_TESTS,
    fileParallelism: false,
    testTimeout: 600_000,
  },
});
