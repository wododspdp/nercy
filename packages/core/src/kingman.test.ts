import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { mm1Net } from './builders.js';
import { kingmanWq, checkPinnedBand, checkAnalytic } from '@ops/analytic';

/**
 * Kingman G/G/1. Two classes:
 *  A) M/G/1 (Poisson input) — Kingman is EXACT (Pollaczek–Khinchine): narrow tolerance.
 *  B) G/G/1 (lognormal input + service) — an approximation: the discrepancy stays within a PINNED
 *     numeric band at ρ ∈ {0.7, 0.85, 0.95}. The band grows as ρ→1.
 */
describe('Кингман: M/G/1 точен (пуассоновский вход) — интерьер cs² по DES', () => {
  // INDEPENDENT (simulation) confirmation of P–K for INTERIOR cs² on both sides
  // of 1 — closes the circularity that the analytic tests delegated here.
  const lambda = 0.7;
  for (const cvS of [0.7, 1.5] as const) { // cs² = 0.49 and 2.25
    const net = mm1Net(
      { kind: 'exponential', mean: 1 / lambda },
      { kind: 'lognormal', mean: 1, cv: cvS },
    );
    const res = simulate(net, { seed: 555, warmup: 20_000, horizon: 400_000 });
    const wqK = kingmanWq(0.7, 1, cvS * cvS, 1);

    it(`cs²=${(cvS * cvS).toFixed(2)}: Wq DES=${res.stations[0]!.Wq.toFixed(4)} vs PK=${wqK.toFixed(4)} (±8%)`, () => {
      const c = checkAnalytic(res.stations[0]!.Wq, wqK, 0.08);
      expect(c.ok, c.detail).toBe(true);
    });
  }
});

describe('Кингман: G/G/1 аппроксимация в закреплённой полосе', () => {
  const cvA = 0.5;
  const cvS = 0.75;
  // pinned upper bounds on the relative DES↔Kingman discrepancy.
  // Set tight to the observed values (19.8 / 9.3 / 6.1 %) plus a modest margin,
  // so that a broken engine cannot slip through a wide gap.
  const bands: Record<string, number> = { '0.7': 0.26, '0.85': 0.15, '0.95': 0.12 };

  for (const rho of [0.7, 0.85, 0.95] as const) {
    const lambda = rho; // μ=1 → ρ=λ
    const net = mm1Net(
      { kind: 'lognormal', mean: 1 / lambda, cv: cvA },
      { kind: 'lognormal', mean: 1, cv: cvS },
    );
    // higher ρ → longer queue → a longer horizon is needed
    const horizon = rho >= 0.95 ? 600_000 : 300_000;
    const res = simulate(net, { seed: 909, warmup: 30_000, horizon });
    const wqK = kingmanWq(rho, cvA * cvA, cvS * cvS, 1);
    const hi = bands[String(rho)]!;

    it(`ρ=${rho}: DES=${res.stations[0]!.Wq.toFixed(3)} vs K=${wqK.toFixed(3)}, полоса ≤${(hi * 100).toFixed(0)}%`, () => {
      const c = checkPinnedBand(res.stations[0]!.Wq, wqK, hi);
      // print the actual discrepancy into the report
      // eslint-disable-next-line no-console
      console.log(`   [kingman ρ=${rho}] relDiff=${(c.relDiff * 100).toFixed(1)}% (пин ≤${(hi * 100).toFixed(0)}%)`);
      expect(c.ok, c.detail).toBe(true);
    });
  }
});
