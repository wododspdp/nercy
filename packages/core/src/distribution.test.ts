/**
 * Regression tests for the DISTRIBUTION block (histogram, CDF, P99, maximum,
 * share beyond SLO, tail shape, reservoir sampling).
 *
 * ⚠ DISCIPLINE: a quantile is NOT verified by a quantile. Every test here checks
 * against an INDEPENDENT route — the theoretical quantile of a known
 * distribution, the theoretical skewness of a lognormal (`3c + c³`), a direct
 * recount of the share over a sorted copy inside the test itself.
 */
import { describe, it, expect } from 'vitest';
import { mulberry32 } from './rng.js';
import { sample } from './dist.js';
import type { DistributionCfg } from './distribution.js';
import {
  summarize, histogram, sloShare, quantileSorted, Reservoir, validateDistributionCfg,
  leadDistribution, DEFAULT_HIST_BINS, HIST_BINS_MAX, STATION_RESERVOIR_MAX,
} from './distribution.js';

/** A sample from a known distribution — material for the independent oracles. */
function draw(kind: 'exponential' | 'lognormal', n: number, seed: number, mean: number, cv = 1): number[] {
  const rng = mulberry32(seed);
  const d = kind === 'exponential' ? { kind, mean } as const : { kind, mean, cv } as const;
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(sample(d, rng));
  return out;
}

describe('Ф51-Б1 квантили: сверка с ТЕОРИЕЙ, а не сами с собой', () => {
  const xs = draw('exponential', 500_000, 20260805, 1);
  const s = summarize(xs);

  it('p50/p90/p95/p99 экспоненты совпадают с ln(1/(1−q)) — четыре РАЗНЫХ числа', () => {
    // ⚠ the scene is not degenerate: the values differ by a factor of 6.6 end to end
    const theory: Array<[number, number]> = [
      [s.p50, Math.LN2],            // 0.6931
      [s.p90, Math.log(10)],        // 2.3026
      [s.p95, Math.log(20)],        // 2.9957
      [s.p99, Math.log(100)],       // 4.6052
    ];
    for (const [got, want] of theory) expect(Math.abs(got - want) / want).toBeLessThan(0.02);
    expect(s.p99 / s.p50).toBeGreaterThan(6); // p99 and p50 really are DIFFERENT
  });

  it('mean и sd экспоненты — оба 1 (не подменены друг другом)', () => {
    expect(Math.abs(s.mean - 1)).toBeLessThan(0.01);
    expect(Math.abs(s.sd - 1)).toBeLessThan(0.02);
  });

  it('максимум — РОВНО наибольшее наблюдение, а не последнее и не p99', () => {
    let m = -Infinity;
    for (const x of xs) if (x > m) m = x;
    expect(s.max).toBe(m);
    expect(s.max).toBeGreaterThan(s.p99 * 2); // the maximum and p99 are far from the same thing
  });

  it('tailRatio — это ИМЕННО p99/p50 (для экспоненты ≈ ln100/ln2 = 6.64)', () => {
    expect(s.tailRatio).toBe(s.p99 / s.p50);
    expect(Math.abs(s.tailRatio - Math.log(100) / Math.LN2) / 6.6438).toBeLessThan(0.03);
  });
});

describe('Ф51-Б1 асимметрия: независимый оракул — теория логнормали 3c + c³', () => {
  /**
   * For a lognormal with coefficient of variation c the skewness is EXACTLY
   * `3c + c³`. Three DIFFERENT c give three DIFFERENT answers (0.927 / 2.016 /
   * 4.000) — with equal cv the test would be degenerate and would survive almost
   * any mutation of the formula.
   */
  it.each([
    [0.3, 0.9 + 0.027],
    [0.6, 1.8 + 0.216],
    [1.0, 3 + 1],
  ])('cv=%s → skew ≈ %s', (cv, want) => {
    const s = summarize(draw('lognormal', 400_000, 555 + Math.round(cv * 10), 1, cv));
    expect(Math.abs(s.skewness - want) / want).toBeLessThan(0.12);
  });

  it('у экспоненты асимметрия 2 — и это ОТЛИЧАЕТСЯ от логнормали c=1 (4)', () => {
    const e = summarize(draw('exponential', 400_000, 9091, 1));
    expect(Math.abs(e.skewness - 2) / 2).toBeLessThan(0.1);
  });

  it('симметричная выборка даёт НОЛЬ, а не «что-нибудь»', () => {
    const sym: number[] = [];
    for (let i = -5000; i <= 5000; i++) sym.push(i);
    expect(Math.abs(summarize(sym).skewness)).toBeLessThan(1e-9);
  });

  it('нет данных = NaN: n<3 и нулевой разброс не дают выдуманного числа', () => {
    /*
     * The `n > 2` check is LIVE: at n = 2 the third moment is identically zero
     * (`(−d)³ + d³ = 0`), so the mutant `n > 2 → n > 1` would return a genuine
     * zero instead of NaN — and turn red here. "Symmetric" and "nothing to judge
     * by" are different answers, and the second must not be replaced by the first.
     */
    expect(summarize([1, 5]).skewness).toBeNaN();
    expect(summarize([7]).skewness).toBeNaN();
    expect(summarize([]).skewness).toBeNaN();
    /*
     * 🔴 There used to be a guard `varPop > 0` here with the comment "the
     * mutation varPop > 0 → true revives the second conjunct: division by zero".
     * The comment was WRONG and the test VACUOUS: at zero spread `m3` is zero
     * too, both branches gave NaN, and the mutant always survived. The guard was
     * removed, and the test now checks the RESULT at zero spread — that 0/0
     * really reaches the caller as NaN, not as zero and not as Infinity.
     */
    const flat = summarize([3, 3, 3, 3, 3]);
    expect(flat.skewness).toBeNaN();
    expect(flat.skewness).not.toBe(0);        // a "zero" would read as "symmetric"
    expect(flat.skewness).not.toBe(Infinity);
    expect(summarize([3, 3, 3, 3, 3]).sd).toBe(0); // whereas the spread here IS MEASURED and it is zero
    // sd: a single observation — the spread does NOT exist as a quantity, rather than being "zero"
    expect(summarize([7]).sd).toBeNaN();
    expect(summarize([7]).mean).toBe(7);
  });

  /**
   * 🔴 A surviving mutant. `sd` was not pinned AT ALL: the mutant
   * `Math.sqrt(m2/(n−1))` → `Math.sqrt(m2/n)` survived every test of the block,
   * because the only check ran on a sample of 500 000 points, where the
   * difference between n and n−1 is in the fifth digit. Yet `sd` goes into the
   * exported lead-time distribution.
   */
  it('sd — ВЫБОРОЧНОЕ СКО (знаменатель n−1), и это видно на маленькой выборке', () => {
    // [0, 10]: m2 = 50. n−1 ⇒ √50 = 7.0711; population n ⇒ √25 = 5
    expect(summarize([0, 10]).sd).toBeCloseTo(Math.SQRT2 * 5, 12);
    expect(summarize([0, 10]).sd).not.toBeCloseTo(5, 6);
    // [2, 4, 4, 4, 5, 5, 7, 9]: m2 = 32, n = 8 ⇒ n−1 gives √(32/7) = 2.13809
    const xs = [2, 4, 4, 4, 5, 5, 7, 9];
    expect(summarize(xs).sd).toBeCloseTo(Math.sqrt(32 / 7), 12);
    expect(summarize(xs).sd).not.toBeCloseTo(Math.sqrt(32 / 8), 6); // 2.0 for the mutant
    // and the two answers are really distinguishable: the gap exceeds 6 %
    expect(Math.abs(summarize(xs).sd - 2) / 2).toBeGreaterThan(0.06);
  });

  it('tailRatio при нулевой середине — NaN, а не Infinity', () => {
    // 96 % zeros ⇒ p50 = 0 but p99 > 0: division is impossible, and "an infinite tail" would be a lie here
    const xs = new Array<number>(9600).fill(0).concat(new Array<number>(400).fill(5));
    const s = summarize(xs);
    expect(s.p50).toBe(0);
    expect(s.p99).toBeGreaterThan(0);
    expect(s.tailRatio).toBeNaN();
    expect(s.tailRatio).not.toBe(Infinity);
  });
});

describe('Ф51-Б1 гистограмма и CDF', () => {
  const xs = draw('exponential', 200_000, 31337, 1);
  const h = histogram([...xs].sort((a, b) => a - b), 50);

  it('ни одно наблюдение не потеряно и не удвоено', () => {
    expect(h.counts.reduce((a, b) => a + b, 0)).toBe(xs.length);
    expect(h.n).toBe(xs.length);
    expect(h.counts).toHaveLength(50);
  });

  it('границы: первая корзина начинается с минимума, последняя КОНЧАЕТСЯ максимумом', () => {
    const sorted = [...xs].sort((a, b) => a - b);
    expect(h.lo).toBe(sorted[0]);
    expect(h.hi).toBe(sorted[sorted.length - 1]);
    // the mutation "remove edges[bins-1] = hi" leaves the maximum BEYOND the histogram
    expect(h.edges[h.edges.length - 1]).toBe(h.hi);
    expect(h.width).toBeCloseTo((h.hi - h.lo) / 50, 12);
  });

  it('CDF сходится с ТЕОРЕТИЧЕСКОЙ 1−e^{−x} на всех границах (независимый маршрут)', () => {
    let worst = 0;
    for (let i = 0; i < h.edges.length; i++) {
      worst = Math.max(worst, Math.abs(h.cdf[i]! - (1 - Math.exp(-h.edges[i]!))));
    }
    expect(worst).toBeLessThan(0.005);
    expect(h.cdf[h.cdf.length - 1]).toBe(1);
  });

  it('CDF — это ИМЕННО доля наблюдений ≤ границы (пересчёт прямым счётом)', () => {
    const sorted = [...xs].sort((a, b) => a - b);
    for (const i of [0, 3, 17, 49]) {
      let c = 0;
      for (const x of sorted) if (x <= h.edges[i]!) c++;
      expect(h.cdf[i]).toBeCloseTo(c / sorted.length, 12);
    }
  });

  /**
   * 🔴 THE DOC PROMISED "≤" WHILE THE CODE COMPUTED "<".
   *
   * The test above ran on a CONTINUOUS exponential, where the probability of
   * landing exactly on a bin edge is zero — so it was green under both
   * conventions and checked nothing. Repro of the defect:
   * `histogram([0,1,2,3,4], 4)` gave `cdf = [0.2, 0.4, 0.6, 1]` (the share
   * STRICTLY below the edge), whereas the doc promised `[0.4, 0.6, 0.8, 1]`. On
   * the same data with threshold 2 the SLO report said "60 % within"
   * (`v > threshold`) while the CDF at the edge said 40 %.
   *
   * Here the data are DISCRETE and land on the edges EXACTLY.
   */
  it('на границе корзины наблюдение идёт ВЛЕВО: cdf = доля ≤ границы', () => {
    const d = histogram([0, 1, 2, 3, 4], 4);
    expect(d.edges).toEqual([1, 2, 3, 4]);
    // 0 and 1 → the first bin [0,1]; 2 → (1,2]; 3 → (2,3]; 4 → (3,4]
    expect(d.counts).toEqual([2, 1, 1, 1]);
    expect(d.cdf).toEqual([0.4, 0.6, 0.8, 1]);
    // the mutation `ceil(…)−1` → `floor(…)` gives [1,1,1,2] and cdf [0.2,0.4,0.6,1]
    expect(d.counts[0]).not.toBe(1);
  });

  /**
   * 🔴 THE INVARIANT THE CONVENTION WAS CHOSEN FOR: at a threshold coinciding
   * with a bin edge, "the share beyond the threshold" and "one minus the CDF"
   * are ONE NUMBER. While they diverged, the screen and the SLO report
   * contradicted each other for no reason, and there was no telling which one
   * was wrong.
   */
  it('1 − cdf(граница) РАВНА доле за порогом до последнего бита', () => {
    const vals = [0, 1, 1, 2, 2, 2, 3, 3, 4, 5, 5, 8];
    const sorted = [...vals].sort((a, b) => a - b);
    const g = histogram(sorted, 8); // lo=0, hi=8, width=1 ⇒ integer edges
    for (let i = 0; i < g.edges.length; i++) {
      const t = g.edges[i]!;
      const s = sloShare(vals, t, vals.length);
      expect(1 - g.cdf[i]!, `порог ${t}`).toBeCloseTo(s.overAmongCompleted, 12);
    }
    // the scene is not degenerate: at the first edge (1) 9 of 12 are beyond the threshold, at the last — zero
    expect(1 - g.cdf[0]!).toBeCloseTo(9 / 12, 12);
    expect(1 - g.cdf[g.cdf.length - 1]!).toBe(0);
    // and the scene does have hits EXACTLY on an edge — otherwise the invariant tests nothing
    expect(vals.filter((v) => g.edges.includes(v))).not.toHaveLength(0);
  });

  it('CDF не убывает, а counts — не «одна корзина на всё»', () => {
    for (let i = 1; i < h.cdf.length; i++) expect(h.cdf[i]!).toBeGreaterThanOrEqual(h.cdf[i - 1]!);
    expect(h.counts.filter((c) => c > 0).length).toBeGreaterThan(20);
  });

  it('вырожденная выборка: ширина НОЛЬ, а не выдуманный разброс', () => {
    const d = histogram([4, 4, 4, 4], 8);
    expect(d.width).toBe(0);
    expect(d.lo).toBe(4);
    expect(d.hi).toBe(4);
    expect(d.counts[0]).toBe(4);
    expect(d.counts.slice(1).every((c) => c === 0)).toBe(true);
    expect(d.cdf.every((c) => c === 1)).toBe(true);
  });

  it('пустая выборка: NaN и пустые массивы, а не нули', () => {
    const e = summarize([]);
    expect(e.n).toBe(0);
    for (const v of [e.mean, e.sd, e.p50, e.p95, e.p99, e.max, e.skewness, e.tailRatio]) expect(v).toBeNaN();
    expect(e.hist.counts).toEqual([]);
    expect(e.hist.lo).toBeNaN();
  });

  it('число корзин берётся из настройки, умолчание названо числом', () => {
    expect(summarize(xs).hist.counts).toHaveLength(DEFAULT_HIST_BINS);
    expect(summarize(xs, 7).hist.counts).toHaveLength(7);
  });
});

describe('Ф51-Б1 доля за SLO: ЗНАМЕНАТЕЛЬ НАЗЫВАЕТСЯ', () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it('«за порогом» — строго БОЛЬШЕ порога; равные порогу не нарушители', () => {
    expect(sloShare(xs, 7, 10).over).toBe(3); // 8, 9, 10
    expect(sloShare(xs, 10, 10).over).toBe(0); // the mutation > → ≥ would give 1
    expect(sloShare(xs, 0, 10).over).toBe(10);
  });

  it('два знаменателя: по ДОШЕДШИМ и по ВСЕМ ПРИШЕДШИМ (верхняя граница)', () => {
    // 20 arrived, 10 completed ⇒ the 10 "missing" ones are counted as violators in the worst case
    const s = sloShare(xs, 7, 20);
    expect(s.completed).toBe(10);
    expect(s.arrived).toBe(20);
    expect(s.notCompleted).toBe(10);
    expect(s.overAmongCompleted).toBeCloseTo(3 / 10, 12);
    expect(s.overAmongArrivedWorstCase).toBeCloseTo(13 / 20, 12);
    // the survivor metric is TWICE as optimistic — this gap is why the field exists
    expect(s.overAmongArrivedWorstCase).toBeGreaterThan(s.overAmongCompleted * 2);
  });

  it('ушедших больше, чем пришло (окно ≠ когорта) — граница НЕ уезжает ниже факта', () => {
    // the mutation "remove Math.max(0, notCompleted)" gives a share BELOW the true one
    const s = sloShare(xs, 7, 8);
    expect(s.notCompleted).toBe(-2); // the negative value is published as is
    expect(s.overAmongArrivedWorstCase).toBeCloseTo(3 / 8, 12);
    expect(s.overAmongArrivedWorstCase).toBeGreaterThan(s.overAmongCompleted);
  });

  it('нет наблюдений — NaN, а не ноль («никто не нарушил»)', () => {
    const s = sloShare([], 5, 0);
    expect(s.overAmongCompleted).toBeNaN();
    expect(s.overAmongArrivedWorstCase).toBeNaN();
    expect(s.over).toBe(0);
  });

  it('порогов нет — долей нет вовсе: движок не выдумывает SLO за человека', () => {
    expect(leadDistribution(xs, 10, {}).slo).toEqual([]);
    expect(leadDistribution(xs, 10, { slo: [3, 7] }).slo.map((s) => s.threshold)).toEqual([3, 7]);
  });
});

describe('Ф51-Б1 резервуар: равновероятная подвыборка из ОТДЕЛЬНОГО потока', () => {
  const N = 20_000;
  const CAP = 200;

  it('пока поток короче резервуара — это вся совокупность, без розыгрышей', () => {
    const r = new Reservoir(CAP, mulberry32(1));
    for (let i = 0; i < 50; i++) r.offer(i);
    expect(r.toSample().values).toEqual([...Array(50).keys()]);
    expect(r.seen).toBe(50);
  });

  it('переполнение: размер ровно capacity, а seen считает ВЕСЬ поток', () => {
    const r = new Reservoir(CAP, mulberry32(2));
    for (let i = 0; i < N; i++) r.offer(i);
    const s = r.toSample();
    expect(s.values).toHaveLength(CAP);
    expect(s.seen).toBe(N);
    expect(s.capacity).toBe(CAP);
    // and these are NEITHER the first NOR the last CAP values
    expect(s.values.every((v) => v < CAP)).toBe(false);
    expect(s.values.every((v) => v >= N - CAP)).toBe(false);
  });

  it('выборка РАВНОВЕРОЯТНА: по децилям поток покрыт ровно, а не краями', () => {
    /*
     * An independent oracle: for a uniform sample from 1..N every decile must
     * get ≈10 % of the values. The mutation "take the last CAP" gives 100 % in
     * the last decile, "take the first" — 100 % in the first; both show at once.
     */
    const deciles = new Array<number>(10).fill(0);
    let sum = 0;
    let total = 0;
    for (let seed = 0; seed < 300; seed++) {
      const r = new Reservoir(CAP, mulberry32(1000 + seed));
      for (let i = 0; i < N; i++) r.offer(i);
      for (const v of r.toSample().values) {
        deciles[Math.min(9, Math.floor((v / N) * 10))]!++;
        sum += v;
        total++;
      }
    }
    expect(total).toBe(300 * CAP);
    for (const d of deciles) expect(Math.abs(d / total - 0.1)).toBeLessThan(0.01);
    // sample mean ≈ the stream mean (N−1)/2 = 9999.5
    expect(Math.abs(sum / total - (N - 1) / 2) / ((N - 1) / 2)).toBeLessThan(0.02);
  });

  it('нулевой резервуар: значений нет, но seen честно считает поток', () => {
    const r = new Reservoir(0, mulberry32(3));
    for (let i = 0; i < 100; i++) r.offer(i);
    expect(r.toSample().values).toEqual([]);
    expect(r.toSample().seen).toBe(100);
  });
});

describe('Ф51-Б1 настройка проверяется ГРОМКО (jidoka)', () => {
  it.each([
    [{ bins: 0 }, 'bins'],
    [{ bins: 2.5 }, 'bins'],
    [{ bins: HIST_BINS_MAX + 1 }, 'bins'],
    [{ stationReservoir: -1 }, 'stationReservoir'],
    [{ stationReservoir: STATION_RESERVOIR_MAX + 1 }, 'stationReservoir'],
    [{ slo: [Number.NaN] }, 'slo'],
    [{ slo: [-3] }, 'slo'],
    [{ slo: [Number.POSITIVE_INFINITY] }, 'slo'],
  ] as Array<[DistributionCfg, string]>)('%o падает (поле %s)', (cfg) => {
    expect(() => validateDistributionCfg(cfg)).toThrow();
  });

  it('законная настройка проходит, в том числе на границах', () => {
    expect(() => validateDistributionCfg({})).not.toThrow();
    expect(() => validateDistributionCfg({ bins: 1 })).not.toThrow();
    expect(() => validateDistributionCfg({ bins: HIST_BINS_MAX })).not.toThrow();
    expect(() => validateDistributionCfg({ stationReservoir: 0 })).not.toThrow();
    expect(() => validateDistributionCfg({ stationReservoir: STATION_RESERVOIR_MAX })).not.toThrow();
    expect(() => validateDistributionCfg({ slo: [0, 12.5] })).not.toThrow();
  });
});

describe('Ф51-Б1 quantileSorted — та же формула, что у движка', () => {
  it('интерполирует между соседями, а не округляет к ближайшему', () => {
    expect(quantileSorted([0, 10], 0.5)).toBe(5);
    expect(quantileSorted([0, 10], 0.25)).toBe(2.5);
    expect(quantileSorted([1, 2, 3, 4], 0.5)).toBe(2.5);
  });

  it('вырожденные входы', () => {
    expect(quantileSorted([], 0.5)).toBeNaN();
    expect(quantileSorted([9], 0.99)).toBe(9);
  });
});
