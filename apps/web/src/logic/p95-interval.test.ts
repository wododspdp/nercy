/**
 * THE CONFIDENCE INTERVAL ON THE MAIN NUMBER.
 *
 * ── What was wrong here before ───────────────────────────────────────────────
 *
 * An earlier version of this file REWROTE the interval formula inside the test (it
 * computed sd itself and multiplied by 2.093) and called neither `confidenceIntervalT` nor
 * `summarize`. A mutation at the POINT OF USE (`summary.ts`) —
 * replacing the interval with the constant `p95 ± 3/√n`, which ignores the data entirely —
 * survived the whole suite. On a reference scene (ρ=0.85, cv=1.5,
 * R=20) the real half-width is 5.59, the mutant's 0.67: 8.3 times narrower, and no
 * lock noticed, because none looked at the SCALE.
 *
 * So there are three locks on the scale here, and all three call the SHIPPED code
 * (`summarize` / `p95Estimate`):
 *   · the half-width equals one recomputed independently from THE SAME data;
 *   · reaction to spread: a scene with a larger spread has a wider interval, wider by exactly
 *     the ratio of the spreads;
 *   · COVERAGE, measured as a number rather than asserted in words.
 *
 * ── What this interval is NOT ────────────────────────────────────────────────
 *
 * Its target is μ_R, the mean p95 of a replication of THE SAME length, not the stationary p95.
 * This is not a formality: on a heavy tail a short window systematically UNDERESTIMATES,
 * and coverage of the truth falls AS R GROWS. Measured (200 sets
 * per scene, product window warmup 1 000 / horizon 8 000, scene cv=4 ρ=0.8):
 * 79.0 % at R=5, 76.0 % at R=20, 70.5 % at R=100.
 * With a different estimate of the truth it came out harsher (75.8 / 69.2 / 60.0 %);
 * the direction and the conclusion are the same. On scenes without a heavy tail coverage is honest:
 * exponential ρ=0.6 → 95.5 % at R=100, ρ=0.85 cv=1.5 → 94.0 %.
 * The bias is locked separately ("a short window underestimates"), and on screen a caveat
 * stands next to the interval (lock — `p95-line-view.test.ts`).
 */
import { describe, it, expect } from 'vitest';
import { replicate, type NetworkCfg } from '@ops/core';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { buildNetwork } from '@ops/solver';
import { tCritical95 } from '@ops/analytic';
import { summarize } from './summary.js';
import { p95Estimate, undecidedAgainstSlo, P95_CI_LEVEL } from './p95-interval.js';

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

const runReps = (task: Task, R: number, seed: number): ReturnType<typeof replicate> =>
  replicate(buildNetwork(task, cfgOf(task)), { seed, R, warmup: 1_000, horizon: 20_000 });

const runSummary = (task: Task, R: number, seed: number): ReturnType<typeof summarize> =>
  summarize(task, cfgOf(task), runReps(task, R, seed), 'visible');

/** One station: λ sets ρ (service mean = 1), cv sets the tail shape. */
function station(lambda: number, cv: number): NetworkCfg {
  const service = cv === 1
    ? { kind: 'exponential' as const, mean: 1 }
    : { kind: 'lognormal' as const, mean: 1, cv };
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, service, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const sdOf = (xs: readonly number[]): number => {
  const m = avg(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

describe('p95 приходит с доверительным интервалом', () => {
  const task = CURATED[0]!;

  it('интервал непустой, содержит само среднее, знает число прогонов и уровень', () => {
    const s = runSummary(task, 8, 42);
    expect(s.replications).toBe(8);
    expect(s.p95CiLevel).toBe(P95_CI_LEVEL);
    expect(s.p95Ci.lo).toBeLessThanOrEqual(s.p95);
    expect(s.p95Ci.hi).toBeGreaterThanOrEqual(s.p95);
    expect(s.p95Ci.hi).toBeGreaterThan(s.p95Ci.lo);
    expect(s.p95Weak).toBeUndefined(); // eight replications are enough: there must be no caveat
  });

  it('🔴 интервал СУЖАЕТСЯ с ростом числа репликаций — иначе он декоративен', () => {
    const few = runSummary(task, 5, 7);
    const many = runSummary(task, 40, 7);
    const width = (x: { p95Ci: { lo: number; hi: number } }): number => x.p95Ci.hi - x.p95Ci.lo;
    expect(width(many)).toBeLessThan(width(few));
  });

  /*
   * SCALE LOCK 1. The half-width returned by `summarize` is recomputed
   * HERE from the very same per-replication numbers — through the Student table
   * (`tCritical95`, which has its own external anchor in `textbook-tables.test.ts`), not
   * through the same interval function. Any substitution at the point of use — a constant,
   * another multiplier, foreign data — drives the two numbers apart.
   */
  it('🔴 полуширина РАВНА пересчитанной по тем же данным (t·s/√n), а не «какому-то» числу', () => {
    for (const R of [6, 20]) {
      const reps = runReps(task, R, 2024);
      const s = summarize(task, cfgOf(task), reps, 'visible');
      const xs = reps.map((r) => r.leadP95);
      const half = tCritical95(xs.length - 1) * (sdOf(xs) / Math.sqrt(xs.length));
      expect(half).toBeGreaterThan(0);
      expect(s.p95Ci.hi - s.p95, `R=${R}: верхняя граница`).toBeCloseTo(half, 9);
      expect(s.p95 - s.p95Ci.lo, `R=${R}: нижняя граница`).toBeCloseTo(half, 9);
    }
  });

  /*
   * SCALE LOCK 2. The interval must REACT to the data. Two scenes with
   * the same R and DIFFERENT spread between replications: the ratio of half-widths
   * must match the ratio of the SDs. A constant interval gives a ratio of 1 where
   * the real ratio is several-fold — and dies right here.
   */
  it('🔴 ширина интервала следует за РАЗБРОСОМ данных, а не живёт своей жизнью', () => {
    const R = 16;
    const measure = (cv: number): { half: number; sd: number } => {
      const reps = replicate(station(0.8, cv), { seed: 4242, R, warmup: 1_000, horizon: 8_000 });
      const xs = reps.map((r) => r.leadP95);
      const e = p95Estimate(xs);
      return { half: (e.ci.hi - e.ci.lo) / 2, sd: sdOf(xs) };
    };
    const calm = measure(1);
    const wild = measure(4);
    // the scenes are chosen so that the spread differs several-fold — otherwise the lock guards nothing
    expect(wild.sd / calm.sd).toBeGreaterThan(3);
    expect(wild.half / calm.half).toBeCloseTo(wild.sd / calm.sd, 6);
  });

  it('🔴 интервал НАКРЫВАЕТ истину на сцене с ЗАКРЫТОЙ ФОРМОЙ (зовётся поставляемый код)', () => {
    /*
     * The truth is taken not from our own run but from a property of the model: in M/M/1
     * the time in system is exponential with mean W, so
     * p95 = W·ln(20). The interval is computed by the SHIPPED `p95Estimate`, not by a formula
     * rewritten here: otherwise the test would be guarding itself.
     */
    const lambda = 0.6;
    const truth = (1 / (1 - lambda)) * Math.log(20);
    let covered = 0;
    const tries = [1, 2, 3, 4, 5];
    for (const seed of tries) {
      const reps = replicate(station(lambda, 1), { seed, R: 20, warmup: 5_000, horizon: 120_000 });
      const e = p95Estimate(reps.map((r) => r.leadP95));
      if (truth >= e.ci.lo && truth <= e.ci.hi) covered++;
    }
    expect(covered, `накрыто ${covered} из ${tries.length}, истина ${truth.toFixed(3)}`).toBeGreaterThanOrEqual(4);
  });
});

/*
 * ═══ COVERAGE — AS A NUMBER, NOT IN WORDS ═══════════════════════════════════
 *
 * The "95 %" label on screen is a claim about frequency. Here it is checked by frequency:
 * a heavy-tail scene, the target (μ_R) is estimated from a LARGE independent
 * set of replications of the same window, then T independent sets of R
 * replications are run and the share of covering intervals is counted.
 *
 * The corridor is two-sided ON PURPOSE: the lower bound catches a shrunken interval (the
 * "constant 3/√n" mutation gives coverage near zero), the upper one catches inflation (×2 in
 * width pushes coverage above 96 %). A one-sided "coverage at least" would not catch
 * the second half of the mutations at all.
 */
describe('покрытие интервала измерено, а не заявлено', () => {
  const NET = station(0.8, 4); // heavy tail — the worst case for the t-interval
  const W = 500;
  const H = 5_000;

  /** μ_R: the mean p95 of a replication of THIS window, over 800 independent replications */
  const targetMu = (): number => {
    const xs: number[] = [];
    for (let k = 0; k < 20; k++) {
      for (const r of replicate(NET, { seed: 900_000 + k, R: 40, warmup: W, horizon: H })) {
        if (Number.isFinite(r.leadP95)) xs.push(r.leadP95);
      }
    }
    return avg(xs);
  };

  it('🔴 накрывает СВОЮ цель в названном коридоре (тяжёлый хвост, R=8)', () => {
    const mu = targetMu();
    const T = 100;
    let covered = 0;
    for (let t = 0; t < T; t++) {
      const reps = replicate(NET, { seed: 1_000 + t * 13, R: 8, warmup: W, horizon: H });
      const e = p95Estimate(reps.map((r) => r.leadP95));
      if (e.ci.lo <= mu && mu <= e.ci.hi) covered++;
    }
    const cov = covered / T;
    // eslint-disable-next-line no-console
    console.log(`   [p95ci] покрытие μ_R при R=8 на cv=4: ${(cov * 100).toFixed(1)}% (T=${T}, μ_R=${mu.toFixed(2)})`);
    /*
     * The corridor is set by MEASUREMENT, not by the nominal value: on a heavy tail
     * the per-replication p95 is strongly right-skewed, and the t-interval honestly falls
     * short of 95 %. Measured: here (R=8, T=100) — 86.0 %; on the product window over 200 sets —
     * 83.5 % (R=5), 84.5 % (R=20), 87.5 % (R=100). That is why the screen
     * says "nominal 95 %" with a caveat rather than a bare "95 %".
     */
    expect(cov).toBeGreaterThanOrEqual(0.78);
    expect(cov).toBeLessThanOrEqual(0.96);
  }, 60_000);

  /*
   * SHORT-WINDOW BIAS — the thing the interval does NOT cure and which is stated on
   * screen. The lock holds the FACT and its order of magnitude: lengthening the window 20-fold
   * raises the estimate noticeably, i.e. a short window systematically underestimates.
   *
   * The corridor bounds are wide ON PURPOSE — the size of the bias on a heavy tail is itself
   * noisy. Measured on three seeds (short R=100 vs long R=60,
   * H=5 000 vs H=60 000): −36.0 %, −34.6 %, −12.3 %. The direction is the same for
   * all, the magnitude varies threefold. Pinning the magnitude would create a flaky test;
   * what is pinned is the SIGN and that the bias does not drown in noise.
   */
  it('🔴 короткое окно ЗАНИЖАЕТ p95 — репликациями это не лечится', () => {
    const shortRun: number[] = [];
    for (const r of replicate(NET, { seed: 31_337, R: 40, warmup: W, horizon: H })) {
      if (Number.isFinite(r.leadP95)) shortRun.push(r.leadP95);
    }
    const longRun: number[] = [];
    for (const r of replicate(NET, { seed: 31_337, R: 20, warmup: W, horizon: 100_000 })) {
      if (Number.isFinite(r.leadP95)) longRun.push(r.leadP95);
    }
    const bias = (avg(shortRun) - avg(longRun)) / avg(longRun);
    // eslint-disable-next-line no-console
    console.log(`   [p95ci] смещение короткого окна (H=${H} против H=100000): ${(bias * 100).toFixed(1)}%`);
    expect(bias).toBeLessThan(-0.05);
    expect(bias).toBeGreaterThan(-0.60);
  }, 60_000);
});

/*
 * ═══ DEGRADATIONS ═══════════════════════════════════════════════════════════
 * All three were reproduced by rendering, and all three used to reach the screen silently.
 */
describe('мало данных названо, а не подсунуто числом', () => {
  const task = CURATED[0]!;

  it('R=1: интервала НЕТ (а не «[NaN; NaN]»), и это видно по признаку', () => {
    const s = runSummary(task, 1, 5);
    expect(Number.isFinite(s.p95)).toBe(true);
    expect(Number.isFinite(s.p95Ci.lo)).toBe(false);
    expect(Number.isFinite(s.p95Ci.hi)).toBe(false);
    expect(s.p95Weak).toEqual({ usable: 1, clampedAtZero: false });
  });

  it('🔴 нижняя граница НЕ уходит в минус: времени меньше нуля не бывает', () => {
    const e = p95Estimate([1, 2, 100]); // t(2)=4.3027 · s/√3 ≫ the mean
    expect(e.ci.lo).toBe(0);
    expect(e.clampedAtZero).toBe(true);
    expect(e.ci.hi).toBeGreaterThan(e.p95);
  });

  it('🔴 репликация без выходов не превращает ВСЮ сводку в NaN', () => {
    const reps = runReps(task, 4, 11);
    const holed = reps.map((r, i) => (i === 1 ? { ...r, leadP95: NaN } : r));
    const s = summarize(task, cfgOf(task), holed, 'visible');
    expect(Number.isFinite(s.p95)).toBe(true);
    expect(Number.isFinite(s.p95Ci.lo)).toBe(true);
    expect(s.replications).toBe(4);
    expect(s.p95Weak).toEqual({ usable: 3, clampedAtZero: false });
  });

  it('вообще без годных репликаций — ни числа, ни интервала, и признак на месте', () => {
    const e = p95Estimate([NaN, NaN]);
    expect(Number.isNaN(e.p95)).toBe(true);
    expect(Number.isNaN(e.ci.lo)).toBe(true);
    expect(e.usable).toBe(0);
  });
});

/*
 * ═══ THE "INDISTINGUISHABLE" CAVEAT IS SYMMETRIC ════════════════════════════
 * The earlier condition `hi > slo && p95 <= slo` gave the caveat ONLY to those who passed.
 * The scene "point above the SLO, interval covers the SLO" was silent, although "did not pass"
 * is just as unproven there.
 */
describe('неразличимость с SLO — с обеих сторон', () => {
  it('SLO внутри интервала → не доказано, с какой бы стороны ни лежала точка', () => {
    expect(undecidedAgainstSlo({ lo: 8.1, hi: 11.2 }, 10)).toBe(true);  // point below the SLO
    expect(undecidedAgainstSlo({ lo: 9.0, hi: 14.0 }, 10)).toBe(true);  // point ABOVE the SLO
  });

  it('интервал целиком по одну сторону → решено, оговорки нет', () => {
    expect(undecidedAgainstSlo({ lo: 3.5, hi: 4.6 }, 10)).toBe(false);
    expect(undecidedAgainstSlo({ lo: 12.9, hi: 15.1 }, 10)).toBe(false);
  });

  it('интервала нет → и оговорки нет: сказать нечего', () => {
    expect(undecidedAgainstSlo({ lo: NaN, hi: NaN }, 10)).toBe(false);
  });
});
