import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { singleStationNet } from './builders.js';
import { kingmanWqMultiServer, checkPinnedBand } from '@ops/analytic';

/**
 * The Sakasegawa approximation (multi-server Kingman) for G/G/c previously had NO
 * DES oracle. Here: DES G/G/c (lognormal arrivals + service) against Sakasegawa
 * within a PINNED band (a number in the test, not prose).
 *
 * DOCUMENTED DISCREPANCY (as numbers, ENFORCED on 3 seeds). At LOW variability
 * (ca²=0.25, cs²=0.5625) Sakasegawa SYSTEMATICALLY OVERESTIMATES Wq; the gap
 * shrinks as ρ grows (the interpolation is calibrated to M/M/c):
 *     c=2 ρ=0.70 → ≈30% | c=2 ρ=0.85 → ≈13% | c=2 ρ=0.90 → ≈8% | c=3 ρ=0.80 → ≈23%
 * The DES is trusted: M/M/2 is validated against Erlang C within ±6% (mmc.test.ts).
 *
 * The band is TWO-SIDED [relLo, relHi] with relLo>0 — stronger than a one-sided "≤hi":
 * a broken engine returning ≈Sak (relDiff→0) will FAIL rather than slip through.
 * Each seed is checked SEPARATELY → robustness is pinned, not merely claimed.
 */
describe('Sakasegawa G/G/c vs DES в закреплённой полосе', () => {
  const cvA = 0.5;
  const cvS = 0.75;
  const seeds = [1313, 7, 2024] as const;

  // [c, ρ, horizon, [relLo, relHi]]. The bands are tight around the observed values + a modest margin.
  const configs: Array<[c: number, rho: number, horizon: number, band: [number, number]]> = [
    [2, 0.70, 400_000, [0.25, 0.35]], // observed 29.6–31.0%
    [2, 0.85, 600_000, [0.08, 0.18]], // observed 12.3–13.9%
    [2, 0.90, 800_000, [0.04, 0.13]], // observed 6.6–9.5%
    [3, 0.80, 500_000, [0.17, 0.28]], // observed 22.0–23.8%
  ];

  for (const [c, rho, horizon, [lo, hi]] of configs) {
    const lambda = rho * c; // μ=1 per server → ρ = λ/(c·μ)
    const wqK = kingmanWqMultiServer(rho, cvA * cvA, cvS * cvS, 1, c);

    for (const seed of seeds) {
      const net = singleStationNet(
        { kind: 'lognormal', mean: 1 / lambda, cv: cvA },
        { kind: 'lognormal', mean: 1, cv: cvS },
        c,
      );
      const res = simulate(net, { seed, warmup: 40_000, horizon });

      it(`c=${c} ρ=${rho} seed=${seed}: DES=${res.stations[0]!.Wq.toFixed(3)} vs Sak=${wqK.toFixed(3)}, полоса [${(lo * 100).toFixed(0)}%,${(hi * 100).toFixed(0)}%]`, () => {
        const chk = checkPinnedBand(res.stations[0]!.Wq, wqK, hi, lo);
        // eslint-disable-next-line no-console
        console.log(`   [sakasegawa c=${c} ρ=${rho} seed=${seed}] relDiff=${(chk.relDiff * 100).toFixed(1)}% (пин [${(lo * 100).toFixed(0)}%,${(hi * 100).toFixed(0)}%])`);
        expect(chk.ok, chk.detail).toBe(true);
      });
    }
  }
});
