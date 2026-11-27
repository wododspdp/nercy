import { defineConfig } from 'vitest/config';
import { SLOW_TESTS } from './vitest.config.js';

/**
 * Медленные замки (Б-310: точность банка на 5 сидах при потолке 800 повторов, ~10 мин) — отдельно от общего
 * прогона, один процесс. Запуск: `pnpm test:slow`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: SLOW_TESTS,
    fileParallelism: false,
    testTimeout: 600_000,
  },
});
