import { configDefaults, defineConfig } from 'vitest/config';
import base, { PERF_TESTS, SLOW_TESTS } from './vitest.config.js';
import { HEAVY_MEM_TESTS, STAGES, type Stage } from './vitest.budget.js';

/**
 * U2-П8: стадия полного прогона с бюджетом памяти (`vitest.budget.ts`). Запускает `scripts/test-full.mjs`
 * (`pnpm test:full`), стадию задаёт `OPS_TEST_STAGE`:
 *   · light — общий набор без `HEAVY_MEM_TESTS`, `LIGHT_WORKERS` воркеров;
 *   · heavy — только `HEAVY_MEM_TESTS`, по одному;
 *   · measure — замер по одному файлу (`--measure <файлы>`): общий набор, один воркер, потолок кучи тяжёлой стадии.
 * Проверки, таймауты и очередь — те же, что у `vitest.config.ts` (его `test` целиком, без mergeConfig: тот
 * склеивает массивы, и `include` тяжёлой стадии стал бы «всё + тяжёлые»); меняются только состав стадии и память.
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
