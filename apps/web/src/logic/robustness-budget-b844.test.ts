/**
 * Lock: "after the first pair corner that does not fit, no new corners of this variant are computed" (`pairsCut` in
 * `robustness.ts`). A surviving mutant: "after one that does not fit, try the next ones" — in the scene of `robustness-budget.test.ts`
 * corners cost the same (the flow range is narrow), so if one does not fit neither do the next. Here the flow has a WIDE range: a corner
 * with the flow at its edge costs more than a corner without the flow — the next corner is cheaper and would fit. The cost of a corner (`estimateEventCount`)
 * is proportional to the flow; cv does not affect it.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, estimateEventCount, type SandboxNet } from './sandbox.js';
import { verdictFlips } from './robustness.js';

const P = {
  // the flow is the widest range (first in the queue): corners with it — (λ, cv), (λ, service cv); without it — (cv, cv)
  'source.lambda': { tag: 'assumed' as const, lo: 0.15, hi: 0.45 },
  'source.cv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
  'S1.serviceCv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
};
const mm = (servers: number, tau: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params: P,
});
const FCFG = { seed: 5, R: 8, warmup: 300, horizon: 4000, metric: 'leadMean' as const };
const specsOf = () => [
  { id: 'v0', label: 'как есть', net: mm(1, 1), baseline: true },
  { id: 'v1', label: 'два медленных', net: mm(2, 1.7) },
];
const costAt = (lambda: number): number => specsOf().reduce((t, s) => t + estimateEventCount({ ...s.net, source: { ...s.net.source, lambda } }, FCFG.horizon, FCFG.R), 0);

describe('🔴 Б-844: после невлезшего угла новые углы варианта не считаются, даже если следующий дешевле', () => {
  it('сцена: вариант «хуже», поток не переворачивает в одиночку; угол с потоком на краю дороже угла без потока', () => {
    const full = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: Infinity });
    expect(full.checks.filter((c) => c.flips)).toEqual([]);
    expect(full.pairs!.checked).toBe(3);
    // towards the "worse" flip the difference goes to zero: flow up (the base sags more) — the corner costs more than one without the flow
    expect(costAt(P['source.lambda'].hi)).toBeGreaterThan(1.2 * costAt(0.3));
  }, 120_000);

  it('доля пар между ценой угла без потока и с потоком: первый угол не влез — остальные «не проверено» (не 1 из 3)', () => {
    const cBase = costAt(0.3);
    const cHi = costAt(P['source.lambda'].hi);
    // the pair share of one variant = budget / 2; midway between the cheap and the expensive corner
    const budget = 2 * ((cBase + cHi) / 2);
    const rep = verdictFlips(specsOf(), { ...FCFG, jointEventBudget: budget });
    expect(rep.pairs!.checked).toBe(0);
    expect(rep.pairs!.skipped).toBe(3);
    expect(rep.pairs!.skippedBy).toEqual([{ variantId: 'v1', variantLabel: 'два медленных', skipped: 3 }]);
  }, 120_000);
});
