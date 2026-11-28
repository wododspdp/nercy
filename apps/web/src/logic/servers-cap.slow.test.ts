/**
 * The TIME budget of the "pool of 200 people" run — separate from the common run.
 *
 * In the common run (`servers-cap.test.ts`) the 60 s budget was just barely enough: 55–71 s on one commit — jitter of a warmed-up
 * machine, not a regression. Correctness (Erlang C) stayed there; here — only time, without process neighbours.
 * The SLOW set (`SLOW_TESTS` in vitest.config.ts), run with `pnpm test:slow`.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/** the same run as in `servers-cap.test.ts`: a pool of 200 people, λ = 190, 3 seeds × horizon 8000 */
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
    // one run measures ~1.6 s; the budget has a margin (the same threshold as in the common run)
    expect(ms, `${ms} мс`).toBeLessThan(60_000);
  }, 300_000);
});
