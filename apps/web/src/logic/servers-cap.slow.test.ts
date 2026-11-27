/**
 * Б-415 (вариант 1): бюджет ВРЕМЕНИ прогона «пул из 200 людей» (П2.1) — отдельно от общего прогона.
 *
 * В общем прогоне (`servers-cap.test.ts`) бюджет 60 с был впритык: на одном коммите 55–71 с — дрожание нагретой
 * машины, не регрессия. Корректность (Эрланг C) осталась там; здесь — только время, без соседей по процессу.
 * МЕДЛЕННЫЙ набор (`SLOW_TESTS` в vitest.config.ts), запуск: `pnpm test:slow`.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/** тот же прогон, что в `servers-cap.test.ts`: пул из 200 людей, λ = 190, 3 сида × горизонт 8000 */
const pool200 = (): SandboxNet => ({
  source: { lambda: 190, cv: 1, shape: 'gamma' },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, shape: 'gamma', servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  resources: Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, skills: { S: 1 } })),
} as SandboxNet);

describe('Б-415: потолок исполнителей — время прогона', () => {
  it('пул из 200 людей: 3 прогона × 1,5 млн заявок — в бюджете 60 с', () => {
    const t0 = Date.now();
    for (const seed of [11, 29, 47]) simulate(toNetworkCfg(pool200()), { seed, warmup: 1000, horizon: 8000 });
    const ms = Date.now() - t0;
    // замер одного прогона ~1,6 с; бюджет с запасом (тот же порог, что был в общем прогоне)
    expect(ms, `${ms} мс`).toBeLessThan(60_000);
  }, 300_000);
});
