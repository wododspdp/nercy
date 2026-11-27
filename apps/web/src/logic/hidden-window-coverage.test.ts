/**
 * A LOCK ON THE VERDICT WINDOW: run length versus number of replications.
 *
 * The measurement this lock was written for. The "Submit" verdict
 * was computed on R=100 replications of a 1 000/8 000 window, and on a heavy tail it lied:
 * the per-replication p95 of a short run is BIASED DOWNWARD, and replications do not cure
 * bias — they suppress noise. A hundred short runs narrow the interval around a biased
 * point, and coverage FALLS AS R GROWS (measured: 79 → 76 → 53 % at R=5/20/100).
 *
 * The cure is not the estimator but the WINDOW LENGTH, and the trade is free: 25 long runs
 * cost as much as 100 short ones (604 vs 685 ms per set), while
 * coverage returns to nominal.
 *
 * The lock is COMPARATIVE: it does not check coverage against an invented threshold but requires
 * the verdict window to be BETTER than the previous one in both bias and coverage. A threshold
 * derived from its own measurement would guard nothing — and the gap here
 * (53 % vs 95 %) is wider than any noise at this number of sets.
 *
 * ⚠ What the lock does NOT prove: it runs ONE scene (one station, lognormal
 * cv=4, ρ=0.8) and T=20 sets — statistics, not a theorem. The scene is chosen as
 * the worst of three measured; on light scenes the trade does not hurt either
 * (ρ=0.85 cv=1.5: 100 % → 95 %, exponential ρ=0.6: 85 % → 93 %).
 */
import { describe, it, expect } from 'vitest';
import { replicate, type NetworkCfg } from '@ops/core';
import { tCritical95 } from '@ops/analytic';
import { HIDDEN } from './profiles.js';

function station(lambda: number, cv: number): NetworkCfg {
  const service = cv === 1 ? { kind: 'exponential' as const, mean: 1 } : { kind: 'lognormal' as const, mean: 1, cv };
  return { nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S' },
    { id: 'S', kind: 'station', servers: 1, service, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ] };
}
const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const med = (xs: readonly number[]): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const sdOf = (xs: readonly number[]): number => { const m = avg(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)); };

const NET = station(0.8, 4);
const T = 20;

/**
 * Coverage of the truth, point bias and MEAN HALF-WIDTH for a given window.
 *
 * Seeds do NOT depend on R (mixing R into the seed would put the two branches
 * of the comparison on different sets). The comparison is paired.
 */
function measure(R: number, warmup: number, horizon: number, truth: number): { cov: number; bias: number; half: number } {
  const pts: number[] = [];
  let covered = 0;
  let halfSum = 0;
  for (let t = 0; t < T; t++) {
    const reps = replicate(NET, { seed: 3_000 + t * 53, R, warmup, horizon });
    const perRep = reps.map((r) => r.leadP95).filter((x) => Number.isFinite(x));
    const point = avg(perRep);
    const half = tCritical95(perRep.length - 1) * sdOf(perRep) / Math.sqrt(perRep.length);
    pts.push(point); halfSum += half;
    if (point - half <= truth && truth <= point + half) covered++;
  }
  return { cov: covered / T, bias: med(pts) / truth - 1, half: halfSum / T };
}

describe('окно вердикта: длина прогона важнее числа репликаций', () => {
  it('🔴 окно HIDDEN бьёт прежнее (R=100, 1 000/8 000) и по смещению, и по покрытию', () => {
    // the truth is a pool of observations from a very long run (an independent route)
    const long = replicate(NET, { seed: 777, R: 3, warmup: 20_000, horizon: 400_000 });
    const all = long.flatMap((r) => r.leadTimes).sort((a, b) => a - b);
    const truth = all[Math.floor((all.length - 1) * 0.95)]!;

    const now = measure(HIDDEN.R, HIDDEN.warmup, HIDDEN.horizon, truth);
    const before = measure(100, 1_000, 8_000, truth);
    // eslint-disable-next-line no-console
    console.log(`   [окно] истина=${truth.toFixed(1)} | HIDDEN R=${HIDDEN.R} ${HIDDEN.warmup}/${HIDDEN.horizon}: смещение ${(100 * now.bias).toFixed(1)} % покрытие ${(100 * now.cov).toFixed(0)} % полуширина ${now.half.toFixed(1)} | прежнее R=100 1000/8000: смещение ${(100 * before.bias).toFixed(1)} % покрытие ${(100 * before.cov).toFixed(0)} % полуширина ${before.half.toFixed(1)} (раздутие ×${(now.half / before.half).toFixed(2)})`);

    expect(Math.abs(now.bias), 'смещение окна вердикта обязано быть меньше прежнего').toBeLessThan(Math.abs(before.bias));
    expect(now.cov, 'покрытие окна вердикта обязано быть выше прежнего').toBeGreaterThan(before.cov);

    /*
     * A HOLE IN THE FIRST VERSION. The coverage criterion
     * is MONOTONE IN WIDTH: an interval can always "cover the truth" by inflating. The mutation
     * `R: 20 → 2` passed this lock with 100 % coverage — at a half-width of 465.8
     * against 22.2 for the previous profile. R=2 would have shipped.
     * So coverage is accepted ONLY together with its price: the verdict interval must
     * not inflate more than threefold against the previous one. The measurement gives ×2.06
     * on this scene (and ×1.75 on average over the bank), the degenerate R=2 gives ×21: the threshold
     * sits between them, an order of magnitude below the degenerate case.
     */
    expect(now.half / before.half, 'интервал вердикта раздулся против прежнего больше чем втрое').toBeLessThan(3);
    expect(HIDDEN.R, 't-интервал по двум точкам — не интервал; репликаций должно быть не меньше десяти').toBeGreaterThanOrEqual(10);
  }, 900_000);
});
