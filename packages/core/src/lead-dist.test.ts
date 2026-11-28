/**
 * Distribution IN THE ENGINE: the fields are conditional, networks without the
 * feature run bit-for-bit as before, the reservoir has a separate RNG stream, and
 * the KEY MEASUREMENT — a bimodal scene where p95 and the histogram lead to
 * OPPOSITE conclusions.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg, type RunResult } from './sim.js';
import { replicate } from './replicate.js';
import type { DistributionCfg } from './distribution.js';
import { quantileSorted, STATION_RESERVOIR_MAX, DEFAULT_STATION_RESERVOIR } from './distribution.js';

const fp = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex');

/* ═══════════════ scenes ═══════════════ */

/**
 * BIMODAL SERVICE: 97 % of items are served fast (exp, τ=1), 3 % go to a
 * "heavy" station with a deterministic 25 time units. A mixture of two modes —
 * exactly the case the distribution block was built for.
 */
const BIMODAL: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.5 }, route: 'A' },
    {
      id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
      out: [{ to: 'SINK', prob: 0.97 }, { to: 'H', prob: 0.03 }],
    },
    { id: 'H', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 25 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

/**
 * A UNIMODAL TWIN, tuned so that its p95 is THE SAME (even slightly WORSE).
 * M/M/1 with λ = 0.615: an ordinary queue without a second mode.
 */
const UNIMODAL: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.615 }, route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

const LONG: RunCfg = { seed: 4242, warmup: 5000, horizon: 205_000 };
const DIST: DistributionCfg = { bins: 40, slo: [12, 15, 20, 25], stationReservoir: 1000 };

/* ═══════════════ 1. Conditionality: without the feature the fields DO NOT exist ═══════════════ */

describe('Ф51-Б1 поле УСЛОВНОЕ: сеть без фичи идёт бит-в-бит как прежде', () => {
  /**
   * The fingerprints were taken FROM THE ENGINE BEFORE the distribution block
   * existed (a full snapshot of six networks, including `leadTimes` element by
   * element, telemetry series, classes+patience+preemption, fork/join and the
   * pool, compared byte for byte: before == after). The same values are PINNED
   * here so that a regression turns red without a manual snapshot.
   */
  it('обычная сеть без единой фичи — тот же sha256', () => {
    expect(fp(simulate(UNIMODAL, LONG)))
      .toBe('371f21d2d9aa4a718af354be7d885a65a64954872b7a125799350fa496be1d6b');
  });

  it('ни одного нового ключа в результате и в метриках станций', () => {
    const r = simulate(BIMODAL, LONG);
    expect(r.leadDist).toBeUndefined();
    expect('leadDist' in r).toBe(false);
    for (const st of r.stations) {
      expect('WqP99' in st).toBe(false);
      expect('WqMax' in st).toBe(false);
      expect('waitSample' in st).toBe(false);
    }
  });

  /**
   * 🔴 THE MAIN INVARIANT: observation DOES NOT TOUCH THE PHYSICS. The reservoir
   * is randomness, and if it used the shared RNG stream, turning the histogram on
   * would shift EVERY subsequent service and routing draw.
   */
  it('включение фичи не меняет НИ ОДНОГО числа физики (leadTimes поэлементно)', () => {
    const без = simulate(BIMODAL, LONG);
    const с = simulate(BIMODAL, { ...LONG, distribution: DIST });
    const { leadDist: _ld, stations: sС, ...хвостС } = с;
    const { stations: sБ, ...хвостБ } = без;
    expect(JSON.stringify(хвостС)).toBe(JSON.stringify(хвостБ)); // including the whole leadTimes array
    expect(sС).toHaveLength(sБ.length);
    sС.forEach((st, i) => {
      const { WqP99: _a, WqMax: _b, waitSample: _c, ...чистая } = st;
      expect(JSON.stringify(чистая)).toBe(JSON.stringify(sБ[i]));
    });
  });

  it('РАЗМЕР резервуара тоже не меняет физику (свой поток, а не общий)', () => {
    const a = simulate(BIMODAL, { ...LONG, distribution: { stationReservoir: 10 } });
    const b = simulate(BIMODAL, { ...LONG, distribution: { stationReservoir: 5000 } });
    expect(JSON.stringify(a.leadTimes)).toBe(JSON.stringify(b.leadTimes));
    expect(a.throughput).toBe(b.throughput);
    expect(a.stations[0]!.Wq).toBe(b.stations[0]!.Wq);
    // while the samples themselves are DIFFERENT — otherwise the test checks nothing
    expect(a.stations[0]!.waitSample!.values).toHaveLength(10);
    expect(b.stations[0]!.waitSample!.values).toHaveLength(5000);
  });

  it('репликации получают настройку и каждая считает свою форму', () => {
    const rs = replicate(BIMODAL, { seed: 7, R: 3, warmup: 5000, horizon: 60_000, distribution: DIST });
    expect(rs.every((r) => r.leadDist !== undefined)).toBe(true);
    const p95 = rs.map((r) => r.leadDist!.p95);
    expect(new Set(p95).size).toBe(3); // replications are independent, not copies
    // without the setting — still not a single new key
    expect(replicate(BIMODAL, { seed: 7, R: 1, warmup: 5000, horizon: 60_000 })[0]!.leadDist).toBeUndefined();
  });
});

/* ═══════════════ 2. Waiting per station ═══════════════ */

describe('Ф51-Б1 хвост ожидания станции: сверка с ТОЧНОЙ формулой M/M/1', () => {
  /**
   * Independent oracle: for M/M/1 P(Wq > t) = ρ·e^{−(μ−λ)t}, so the quantile at
   * level q equals ln(ρ/(1−q))/(μ−λ). Three DIFFERENT levels give three DIFFERENT
   * numbers (1.12 / 8.80 / 14.16), so swapping p50↔p95↔p99 will not survive the test.
   */
  const λ = 0.7;
  const μ = 1;
  const mm1: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / λ }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 / μ }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  /**
   * Several INDEPENDENT replications, averaged: a single run gave a spread of up
   * to 4.6 % on p99 (measured: 14.82 against the theoretical 14.16), and the
   * tolerance would have to be raised to 7 % — letting in the mutant
   * "q=0.99 → 0.995" (16.5 %). Averaging over replications removes the spread,
   * and the 3 % tolerance sits BETWEEN the correct engine and the nearest
   * mutation, not "somewhere near".
   *
   * ⚠ With five replications p50 gave 3.11 % against the 3 % tolerance — a miss by
   * a hair. Loosening the tolerance would mean fitting to noise and letting the
   * mutant in, so the NUMBER OF REPLICATIONS was raised (5 → 12): reduce the
   * spread, not the requirement.
   */
  const reps = replicate(mm1, {
    seed: 20260805, R: 12, warmup: 20_000, horizon: 220_000,
    distribution: { stationReservoir: 4000 },
  });
  const ср = (pick: (s: RunResult['stations'][number]) => number): number =>
    reps.reduce((a, r) => a + pick(r.stations[0]!), 0) / reps.length;
  const st = reps[0]!.stations[0]!;
  const теория = (q: number): number => Math.log((λ / μ) / (1 - q)) / (μ - λ);

  it('WqP50 / WqP95 / WqP99 совпадают с ln(ρ/(1−q))/(μ−λ)', () => {
    const pairs: Array<[string, number, number]> = [
      ['p50', ср((s) => s.WqP50), теория(0.5)],
      ['p95', ср((s) => s.WqP95), теория(0.95)],
      ['p99', ср((s) => s.WqP99!), теория(0.99)],
    ];
    for (const [имя, got, want] of pairs) {
      expect(Math.abs(got - want) / want, `${имя}: ${got} против ${want}`).toBeLessThan(0.03);
    }
    // and they really DIFFER: p99 is more than 10 times p50
    expect(st.WqP99! / st.WqP50).toBeGreaterThan(10);
  });

  it('WqMax — худшее ожидание, оно ЗАМЕТНО дальше p99 (иначе хвост не виден)', () => {
    expect(st.WqMax!).toBeGreaterThan(st.WqP99!);
    expect(st.WqMax!).toBeGreaterThan(st.WqP99! * 1.5);
  });

  it('знаменатель выборки НАЗВАН: seen = число записанных ожиданий станции', () => {
    expect(st.waitSample!.seen).toBe(st.served);
    expect(st.waitSample!.seen).toBeGreaterThan(130_000);
    expect(st.waitSample!.values).toHaveLength(4000);
    expect(st.waitSample!.capacity).toBe(4000);
  });

  it('выборка ПРЕДСТАВИТЕЛЬНА: её медиана сходится с точной медианой станции', () => {
    // "4000 values instead of 360 000" must give the same middle, otherwise the
    // reservoir is just discarded data
    const s = [...st.waitSample!.values].sort((a, b) => a - b);
    expect(Math.abs(quantileSorted(s, 0.5) - st.WqP50) / st.WqP50).toBeLessThan(0.06);
    expect(Math.abs(quantileSorted(s, 0.95) - st.WqP95) / st.WqP95).toBeLessThan(0.06);
    // sample mean ≈ the station's Wq
    expect(Math.abs(s.reduce((a, b) => a + b, 0) / s.length - st.Wq) / st.Wq).toBeLessThan(0.06);
  });

  it('умолчание резервуара названо числом и применяется без явной настройки', () => {
    const d = simulate(mm1, { seed: 1, warmup: 1000, horizon: 40_000, distribution: {} }).stations[0]!;
    expect(d.waitSample!.capacity).toBe(DEFAULT_STATION_RESERVOIR);
    expect(d.waitSample!.values).toHaveLength(DEFAULT_STATION_RESERVOIR);
  });

  it('гард памяти назван числом и падает ГРОМКО ещё до прогона', () => {
    expect(() => simulate(mm1, {
      seed: 1, warmup: 1, horizon: 2, distribution: { stationReservoir: STATION_RESERVOIR_MAX + 1 },
    })).toThrow(/stationReservoir/);
    expect(() => simulate(mm1, { seed: 1, warmup: 1, horizon: 2, distribution: { bins: 0 } })).toThrow(/bins/);
  });

  it('станция без единого ожидания: NaN и пустая выборка, а не нули', () => {
    // the source is silent after t=1 ⇒ no services in the window [1000, 2000]
    const тихая: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'nspp', profile: { kind: 'piecewise', steps: [{ until: 1, rate: 5 }], after: 'zero' } },
          route: 'A',
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const s = simulate(тихая, { seed: 3, warmup: 1000, horizon: 2000, distribution: { slo: [5] } }).stations[0]!;
    expect(s.served).toBe(0);
    expect(s.WqP99).toBeNaN();
    expect(s.WqMax).toBeNaN();
    expect(s.WqMax).not.toBe(0); // a zero would read as "they waited zero"
    expect(s.waitSample!.values).toEqual([]);
    expect(s.waitSample!.seen).toBe(0);
  });
});

/* ═══════════════ 3. Acceptance: p95 versus the histogram ═══════════════ */

/**
 * 🔴 THE ACCEPTANCE CRITERION OF THE BLOCK — AND ITS CORRECTED WORDING.
 *
 * AN EARLIER VERSION CLAIMED: "p95 ranks the twin WORSE (7.903 versus 7.747) —
 * so by p95 the bimodal network would be chosen", and the test asserted exactly
 * that: `expect(twin.p95).toBeGreaterThan(bimodal.p95)`. The claim held ON SEED
 * 4242 only. Measurement on 8 seeds (warm-up 5 000, horizon 205 000):
 *
 *   seed    p95 bimod.  p95 twin     ratio       share>20 bimod. share>20 twin
 *   4242      7.7469      7.8141      1.0087       3.0354 %       0.0065 %
 *      1      7.6831      7.7117      1.0037       2.9803 %       0.0364 %
 *      2      7.5701      7.7573      1.0247       2.9673 %       0.0308 %
 *      3      7.7227      7.7010      0.9972 ←     2.9989 %       0.0685 %
 *     42      7.6339      7.7174      1.0109       2.9268 %       0.0853 %
 *      7      7.6257      7.6622      1.0048       2.9772 %       0.0360 %
 *    555      7.8968      7.9297      1.0042       3.0888 %       0.0545 %
 *  31337      8.0187      7.7760      0.9697 ←     3.1094 %       0.0463 %
 *
 * The sign of the difference flips on 2 seeds out of 8 (arrows), and the gap is
 * below 2.5 % everywhere — i.e. WITHIN noise. "p95 ranks the twin worse" must not
 * be published: it is a property of the seed, not of the network. The same was
 * confirmed on the app's default settings (`dist-view.test.ts`): a flip on 6
 * seeds out of 10 there.
 *
 * THE NEW WORDING — what holds on EVERY seed:
 *   • p95 DOES NOT DISTINGUISH the networks: ratio 0.9697…1.0247, sign undefined;
 *   • the share beyond threshold 20 always does: 2.93…3.11 % versus
 *     0.0065…0.0853 %, i.e. by a factor of 34…468; beyond threshold 25 — by a
 *     factor of 216 or more.
 * This is STRONGER than the earlier conclusion: "the boundary answers the wrong
 * question" is a more general lesson than "the boundary got the sign wrong on
 * one run".
 *
 * HOW EXACTLY p95 LIES. The heavy mode takes 3 % of the flow, i.e. fits ENTIRELY
 * inside the 5 % about which p95 says nothing. A quantile is a BOUNDARY, not a
 * measure: it answers "where is the cut-off", not "how many are there and how
 * far". The worst customer of the bimodal network waits 115 versus 29 for the
 * twin.
 */
describe('Ф51-Б1 DoD: p95 НЕ различает сети, а доля за порогом различает', () => {
  const бимодальная = simulate(BIMODAL, { ...LONG, distribution: DIST }).leadDist!;
  const близнец = simulate(UNIMODAL, { ...LONG, distribution: DIST }).leadDist!;
  const доля = (d: typeof бимодальная, t: number): number =>
    d.slo.find((s) => s.threshold === t)!.overAmongCompleted;

  /** The same measurement on 8 seeds — used to check the STABLE claims of the block. */
  const СИДЫ = [4242, 1, 2, 3, 42, 7, 555, 31337] as const;
  const свип = СИДЫ.map((seed) => ({
    seed,
    б: simulate(BIMODAL, { ...LONG, seed, distribution: DIST }).leadDist!,
    у: simulate(UNIMODAL, { ...LONG, seed, distribution: DIST }).leadDist!,
  }));

  it('сцена НЕ вырождена: обе сети живые, обе дали ≥ 100 000 наблюдений', () => {
    expect(бимодальная.n).toBeGreaterThan(100_000);
    expect(близнец.n).toBeGreaterThan(100_000);
    // and this holds on EVERY seed of the sweep, otherwise part of the measurement is meaningless
    for (const { seed, б, у } of свип) {
      expect(б.n, `сид ${seed}`).toBeGreaterThan(95_000);
      expect(у.n, `сид ${seed}`).toBeGreaterThan(95_000);
    }
  });

  /**
   * 🔴 TEST FROM MEASUREMENT #1: p95 DOES NOT DISTINGUISH. Two independent pieces
   * of evidence — the sign wanders both ways AND the size of the difference is
   * small everywhere. The sign alone is not enough (it could wander under a huge
   * spread), the size alone is not enough (it could be small yet one-sided).
   */
  it('ЗНАК разницы p95 переворачивается от сида к сиду — порядка НЕТ', () => {
    const хужеБлизнец = свип.filter(({ б, у }) => у.p95 > б.p95).map((x) => x.seed);
    const хужеБимодальная = свип.filter(({ б, у }) => у.p95 <= б.p95).map((x) => x.seed);
    // measured: 6 versus 2 (flip on seeds 3 and 31337)
    expect(хужеБлизнец, 'сиды, где p95 ставит близнеца хуже').not.toHaveLength(0);
    expect(хужеБимодальная, 'сиды, где p95 ставит хуже бимодальную').not.toHaveLength(0);
  });

  it('РАЗМЕР разницы p95 всюду внутри шума: отношение не уходит от 1 и на 5 %', () => {
    for (const { seed, б, у } of свип) {
      // measured: 0.9697…1.0247, worst deviation 3.03 %
      expect(Math.abs(у.p95 / б.p95 - 1), `сид ${seed}: ${у.p95} против ${б.p95}`).toBeLessThan(0.05);
    }
  });

  /**
   * 🔴 TEST FROM MEASUREMENT #2: THE SHARE ALWAYS DISTINGUISHES. Neither sign nor
   * size wanders here — on each of the 8 seeds the gap is at least 34×. This is
   * the essence of the block.
   */
  it('а ДОЛЯ ЗА ПОРОГОМ различает на КАЖДОМ сиде — в ДЕСЯТКИ И СОТНИ РАЗ', () => {
    for (const { seed, б, у } of свип) {
      // measured: share>20 bimodal 2.9268…3.1094 %, twin 0.0065…0.0853 %
      expect(доля(б, 20), `сид ${seed}`).toBeGreaterThan(0.025);
      expect(доля(у, 20), `сид ${seed}`).toBeLessThan(0.005);
      // factor: measured 34.3…467.9 at threshold 20 and 215.7…∞ at threshold 25
      expect(доля(б, 20) / доля(у, 20), `сид ${seed} порог 20`).toBeGreaterThan(15);
      expect(доля(б, 25) / доля(у, 25), `сид ${seed} порог 25`).toBeGreaterThan(50);
    }
    // the worst factor over the sweep is still TENS, not "slightly above the tolerance"
    expect(Math.min(...свип.map(({ б, у }) => доля(б, 20) / доля(у, 20)))).toBeGreaterThan(25);
  });

  it('p95 ниже SLO=12 — и всё равно 3.2 % клиентов за порогом, а худший в 9.6 раза дальше', () => {
    expect(бимодальная.p95).toBeLessThan(12);            // "SLO met with a 36 % margin"
    expect(доля(бимодальная, 12)).toBeGreaterThan(0.03); // …with 3.2 % violations
    expect(бимодальная.max / 12).toBeGreaterThan(9);     // …and a maximum of 9.6 × SLO
    expect(бимодальная.p99 / 12).toBeGreaterThan(2.5);   // p99 alone is 2.7 times above the SLO
  });

  it('форма хвоста разводит сети НА КАЖДОМ СИДЕ там, где p95 их путает', () => {
    // minima of the ratios over 8 seeds: P99/P50 3.34, skewness 3.02, max 3.96, p99 2.69
    for (const { seed, б, у } of свип) {
      expect(б.tailRatio / у.tailRatio, `сид ${seed} P99/P50`).toBeGreaterThan(2.5);
      expect(б.skewness / у.skewness, `сид ${seed} асимметрия`).toBeGreaterThan(2);
      expect(б.max / у.max, `сид ${seed} максимум`).toBeGreaterThan(3);
      expect(б.p99 / у.p99, `сид ${seed} p99`).toBeGreaterThan(2);
    }
  });

  /**
   * THE SECOND HUMP — AS A NUMBER. Measure: the largest rise of the count AFTER
   * a dip, as a share of all observations. A unimodal distribution can only be
   * noisy at the very tail; a bimodal one gives a real second peak.
   * Measured: bimodal 0.926 %, twin 0.005 % — the 0.2 % threshold sits BETWEEN them.
   */
  const втораяГорка = (counts: number[]): number => {
    const n = counts.reduce((a, b) => a + b, 0);
    let пик = 0;
    for (let i = 1; i < counts.length; i++) if (counts[i]! > counts[пик]!) пик = i;
    let провал = Number.POSITIVE_INFINITY;
    let лучший = 0;
    for (let j = пик + 1; j < counts.length; j++) {
      лучший = Math.max(лучший, counts[j]! - провал);
      провал = Math.min(провал, counts[j]!);
    }
    return лучший / n;
  };

  /**
   * 🔴 A SECOND SEED ARTEFACT, FOUND BY THE SAME SWEEP. An earlier version of the
   * test required an EMPTY bin between the humps:
   * `expect(c.slice(4, 8).some((x) => x === 0)).toBe(true)`. Measured on 8 seeds:
   * an empty bin in that window exists only on seeds 4242, 42 and 7 — i.e. on 3
   * out of 8. "Exactly zero observations" is a property of a particular draw, not
   * of bimodality: the dip between the humps may be shallow but not zero.
   *
   * What is pinned is the MEASURE of the rise after the dip — it is stable. Ranges
   * over 8 seeds: bimodal 0.9021…1.4530 %, twin 0.0020…0.0081 %, ratio ≥ 111.
   */
  it('гистограмма ВИДИТ вторую горку на КАЖДОМ сиде — а у близнеца её нет', () => {
    for (const { seed, б, у } of свип) {
      const a = втораяГорка(б.hist.counts);
      const b = втораяГорка(у.hist.counts);
      expect(a, `сид ${seed}: бимодальная обязана дать второй пик`).toBeGreaterThan(0.006);
      expect(b, `сид ${seed}: одногорбая — не обязана и не даёт`).toBeLessThan(0.0003);
      expect(a / b, `сид ${seed}`).toBeGreaterThan(50);
      // after the dip the count rises to hundreds again — a boulder, not tail noise
      // (measured: maximum of bins 8…12 in the range 622…1453)
      expect(Math.max(...б.hist.counts.slice(8, 12)), `сид ${seed}`).toBeGreaterThan(500);
      // the twin has no empty bins in the middle at all
      expect(у.hist.counts.slice(0, 30).every((x) => x > 0), `сид ${seed}`).toBe(true);
    }
  });

  it('CDF показывает ровно ту же правду: 96.8 % против 99.9 % на пороге 20', () => {
    const cdfНа = (d: typeof бимодальная, t: number): number => {
      let i = d.hist.edges.findIndex((e) => e >= t);
      if (i < 0) i = d.hist.edges.length - 1;
      return d.hist.cdf[i]!;
    };
    expect(cdfНа(бимодальная, 20)).toBeLessThan(0.98);
    expect(cdfНа(близнец, 20)).toBeGreaterThan(0.995);
    // and this agrees with the share beyond SLO computed INDEPENDENTLY from the raw data
    expect(1 - cdfНа(бимодальная, 20)).toBeGreaterThan(доля(бимодальная, 20) * 0.7);
  });
});

/* ═══════════════ 4. Share beyond SLO in the engine: the denominator ═══════════════ */

describe('Ф51-Б1 доля за SLO на сети с ПОТЕРЯМИ: метрика по выжившим названа', () => {
  /**
   * A network with patience: some items abandon without being served and do NOT
   * reach the sink. The share "among completed" does not see them at all — which
   * is exactly why the second denominator must stand next to it. Yet another
   * recurrence of the "survivor metric" defect in this project.
   */
  const сПотерями: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.95 }, route: 'A',
        patience: { kind: 'exponential', mean: 3 },
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const r = simulate(сПотерями, { seed: 1234, warmup: 5000, horizon: 105_000, distribution: { slo: [4] } });
  const s = r.leadDist!.slo[0]!;

  it('оба знаменателя опубликованы и оба — настоящие числа прогона', () => {
    expect(s.completed).toBe(r.leadTimes.length);
    expect(s.arrived).toBe(r.arrivals);
    expect(s.notCompleted).toBe(r.arrivals - r.leadTimes.length);
    expect(r.abandoned!).toBeGreaterThan(1000); // the losses are real, the scene is not degenerate
  });

  it('оценка ПО ВЫЖИВШИМ заметно оптимистичнее верхней границы', () => {
    expect(s.overAmongCompleted).toBeGreaterThan(0);
    expect(s.overAmongArrivedWorstCase).toBeGreaterThan(s.overAmongCompleted * 1.5);
  });

  it('доля «по дошедшим» — это ИМЕННО доля по leadTimes (пересчёт независимо)', () => {
    let over = 0;
    for (const lt of r.leadTimes) if (lt > 4) over++;
    expect(s.over).toBe(over);
    expect(s.overAmongCompleted).toBeCloseTo(over / r.leadTimes.length, 12);
  });
});
