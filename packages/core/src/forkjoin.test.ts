/**
 * Fork/join and the synchronization barrier in the engine.
 *
 * THREE ROUTES OF CONFIRMATION (no closed form exists for the barrier at k>2,
 * so one route is not enough):
 *   1. **bounds without any reference** — `max_i W_i ≤ W_join ≤ Σ_i W_i`;
 *   2. **degenerate cases with a known answer** — k=1 (the barrier must be transparent
 *      BIT FOR BIT) and deterministic equal branches (`W_join` = branch duration);
 *   3. **the published exact solution for k=2** (Flatto–Hahn / Nelson–Tantawi 1988) —
 *      a number computed outside this project.
 *   (+ a fourth, offline one: cross-validation against SimPy, `crossval.test.ts` and
 *      `tools/crossval`.)
 *
 * No test here checks the engine against the harmonic approximation as if it were the
 * truth — on the contrary, the approximation's error is MEASURED (the same project rule
 * as for PSA in the non-stationary tests).
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunResult } from './sim.js';
// `Dist` lives in dist.ts and is NOT re-exported from sim.js — importing it from there broke
// tsc, and no test run caught it (vite/vitest erase types)
import type { Dist } from './dist.js';
import { forkJoinK2MM1, harmonicNumber, parallelSpeedup } from '../../analytic/src/forkjoin.js';

const E = (mean: number): Dist => ({ kind: 'exponential', mean });
const D = (mean: number): Dist => ({ kind: 'deterministic', mean });
const LN = (mean: number, cv: number): Dist => ({ kind: 'lognormal', mean, cv });

/** src → F → k stations → J → sink. The canonical fork/join network. */
function fjNet(arr: Dist, branches: Dist[], opts: { require?: number; servers?: number } = {}): NetworkCfg {
  const ids = branches.map((_, i) => `B${i}`);
  return {
    nodes: [
      { id: 'src', kind: 'source', interarrival: arr, route: 'F' },
      { id: 'F', kind: 'fork', branches: ids },
      ...branches.map((s, i) => ({
        id: ids[i]!, kind: 'station' as const, servers: opts.servers ?? 1, service: s,
        out: [{ to: 'J', prob: 1 }],
      })),
      { id: 'J', kind: 'join', ...(opts.require !== undefined ? { require: opts.require } : {}), out: [{ to: 'sink', prob: 1 }] },
      { id: 'sink', kind: 'sink' },
    ],
  };
}

const reps = (net: NetworkCfg, R: number, warmup: number, horizon: number, seed = 777): RunResult[] =>
  Array.from({ length: R }, (_, r) => simulate(net, { seed, replication: r, warmup, horizon }));

const meanOf = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const sdOf = (xs: number[]): number => {
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const seOf = (xs: number[]): number => sdOf(xs) / Math.sqrt(xs.length);

/** Replication means of the branch times and the assembly time of one barrier. */
function barrierStats(rs: RunResult[], joinId = 'J'): { branch: number[]; assembly: number; lead: number } {
  const js = rs.map((r) => r.joins!.find((x) => x.id === joinId)!);
  const k = js[0]!.branchSojournMean.length;
  const branch: number[] = [];
  for (let i = 0; i < k; i++) branch.push(meanOf(js.map((x) => x.branchSojournMean[i]!)));
  return { branch, assembly: meanOf(js.map((x) => x.assemblyMean)), lead: meanOf(rs.map((r) => r.leadMean)) };
}

/* ─────────────────── ROUTE 2: degenerate cases ─────────────────── */

describe('Ф27 маршрут 2a: одна ветвь ⇒ барьер ПРОЗРАЧЕН бит-в-бит', () => {
  const withBarrier: NetworkCfg = {
    nodes: [
      { id: 'src', kind: 'source', interarrival: E(1.25), route: 'F' },
      { id: 'F', kind: 'fork', branches: ['A'] },
      { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
      { id: 'sink', kind: 'sink' },
    ],
  };
  const without: NetworkCfg = {
    nodes: [
      { id: 'src', kind: 'source', interarrival: E(1.25), route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'sink', prob: 1 }] },
      { id: 'sink', kind: 'sink' },
    ],
  };

  /**
   * A hash of the FULL arrays, not of aggregates: a shift of one `leadTimes` element or
   * one telemetry series point may not move an aggregate, but the hash catches it for sure.
   */
  const fingerprint = (net: NetworkCfg): string => {
    const lines: string[] = [];
    for (let r = 0; r < 6; r++) {
      const x = simulate(net, { seed: 4242, replication: r, warmup: 200, horizon: 3000, telemetry: { bucket: 25 } });
      lines.push(JSON.stringify({
        leadTimes: x.leadTimes, series: x.series, stations: x.stations,
        throughput: x.throughput, Lsystem: x.Lsystem, leadMean: x.leadMean,
        leadP50: x.leadP50, leadP95: x.leadP95, departures: x.departures,
        arrivals: x.arrivals, dropped: x.dropped, dlqCount: x.dlqCount, retry: x.retry,
      }));
    }
    return createHash('sha256').update(lines.join('\n')).digest('hex');
  };

  it('sha256 полного поведения совпадает с прогоном БЕЗ барьера', () => {
    const a = fingerprint(withBarrier);
    expect(a).toBe(fingerprint(without));
    // a pin in case one day "they match because both broke in the same way"
    expect(a).toBe('05aea374fc020feb8ee37c5877f0ec932818367086804c075a38757a4b35f159');
  });

  it('и при этом барьер реально работал (счётчики не нулевые — иначе проверка вырождена)', () => {
    const r = simulate(withBarrier, { seed: 4242, warmup: 200, horizon: 3000 });
    expect(r.joins).toHaveLength(1);
    expect(r.joins![0]!.assembled).toBe(2272);
    // The MEASUREMENT corrected the expectation: `branchesCreated` is counted at the moment
    // of the split and `assembled` at the moment of release, so UNASSEMBLED branches remain at
    // the horizon. Equality was expected — got 2285 versus 2272; the difference 13 = WIP at the window cut.
    expect(r.forkJoin!.branchesCreated).toBe(2285);
    expect(r.forkJoin!.branchesCreated - r.joins![0]!.assembled).toBe(13);
    // a single branch never waits for anyone ⇒ the barrier WIP is exactly zero
    expect(r.joins![0]!.Lbarrier).toBe(0);
    expect(r.joins![0]!.branchWaitMean).toBe(0);
    // and the assembly time = the sojourn time of the only branch
    expect(r.joins![0]!.assemblyMean).toBeCloseTo(r.joins![0]!.branchSojournMean[0]!, 12);
    expect(r.joins![0]!.assemblyMean).toBeCloseTo(r.leadMean, 12);
  });

  it('сеть без fork/join НЕ получает полей барьера (байт выгрузки прежний)', () => {
    const r = simulate(without, { seed: 4242, warmup: 200, horizon: 3000 });
    expect(r.joins).toBeUndefined();
    expect(r.forkJoin).toBeUndefined();
    expect('joins' in r).toBe(false);
    expect('forkJoin' in r).toBe(false);
  });
});

describe('Ф27 маршрут 2b: детерминированные равные ветви ⇒ ответ известен точно', () => {
  it('k ветвей по 1.0, без очередей ⇒ W_join = 1.0 при ЛЮБОМ k', () => {
    for (const k of [1, 2, 3, 5]) {
      // λ is small and there are many servers ⇒ no waiting, assembly = branch duration
      const net = fjNet(D(20), Array.from({ length: k }, () => D(1)), { servers: 4 });
      const rs = reps(net, 4, 200, 4000);
      const { assembly, branch } = barrierStats(rs);
      expect(assembly).toBeCloseTo(1.0, 9);
      for (const b of branch) expect(b).toBeCloseTo(1.0, 9);
    }
  });

  it('детерминированные РАЗНЫЕ ветви ⇒ W_join = ровно длительность самой медленной', () => {
    const net = fjNet(D(20), [D(0.5), D(2), D(1.25)], { servers: 4 });
    const rs = reps(net, 4, 200, 4000);
    const { assembly } = barrierStats(rs);
    expect(assembly).toBeCloseTo(2.0, 9); // max(0.5, 2, 1.25)
  });
});

/* ─────────────────── ROUTE 1: bounds without a reference ─────────────────── */

describe('Ф27 маршрут 1: границы max_i W_i ≤ W_join ≤ Σ_i W_i', () => {
  const configs: Array<[string, NetworkCfg]> = [
    ['2 ветви exp 0.4/1.6, λ=0.5 (асимметрия)', fjNet(E(2), [E(0.4), E(1.6)])],
    ['3 ветви exp по 1.0, λ=0.3 (симметрия)', fjNet(E(1 / 0.3), [E(1), E(1), E(1)])],
    ['2 ветви логнорм cv=2, λ=0.4 (cv≠1)', fjNet(E(2.5), [LN(1, 2), LN(1, 2)])],
    ['4 ветви 0.5/1/1.5/2, λ=0.25', fjNet(E(4), [E(0.5), E(1), E(1.5), E(2)])],
    ['2 ветви детерм 1.0, λ=0.5 (нижняя граница ТУГАЯ)', fjNet(E(2), [D(1), D(1)])],
    ['5 ветвей exp 0.6, λ=0.5', fjNet(E(2), [E(0.6), E(0.6), E(0.6), E(0.6), E(0.6)])],
    ['2 ветви exp, c=3, λ=1.5 (мало очередей)', fjNet(E(1 / 1.5), [E(1), E(1)], { servers: 3 })],
  ];

  it(`границы держатся на ${configs.length} конфигурациях (нужно ≥5)`, () => {
    expect(configs.length).toBeGreaterThanOrEqual(5);
    for (const [name, net] of configs) {
      const rs = reps(net, 20, 2000, 12000);
      const { branch, assembly } = barrierStats(rs);
      const lower = Math.max(...branch);
      const upper = branch.reduce((a, b) => a + b, 0);
      expect(assembly, `${name}: W_join ${assembly} < max_i W_i ${lower}`).toBeGreaterThanOrEqual(lower - 1e-9);
      expect(assembly, `${name}: W_join ${assembly} > Σ_i W_i ${upper}`).toBeLessThanOrEqual(upper + 1e-9);
    }
  });

  it('границы НЕ вырождены: на симметричных ветвях W_join лежит СТРОГО внутри', () => {
    const rs = reps(fjNet(E(1 / 0.3), [E(1), E(1), E(1)]), 20, 2000, 12000);
    const { branch, assembly } = barrierStats(rs);
    const lower = Math.max(...branch);
    const upper = branch.reduce((a, b) => a + b, 0);
    // measured: 1.4393 ≤ 2.5260 ≤ 4.3004 — a 75 % margin below and 41 % above
    expect(assembly / lower).toBeGreaterThan(1.5);
    expect(assembly / upper).toBeLessThan(0.7);
  });

  it('и Σ_i W_i — не пустая граница: на 5 симметричных ветвях сумма ВТРОЕ больше сборки', () => {
    const rs = reps(fjNet(E(2), Array.from({ length: 5 }, () => E(0.6))), 20, 2000, 12000);
    const { branch, assembly } = barrierStats(rs);
    expect(branch.reduce((a, b) => a + b, 0) / assembly).toBeGreaterThan(2.0);
  });

  it('ЧАСТИЧНЫЙ барьер обязан НАРУШАТЬ нижнюю границу (иначе проверка бессодержательна)', () => {
    const full = barrierStats(reps(fjNet(E(2), [E(0.4), E(1.6)], { require: 2 }), 20, 2000, 12000));
    const part = barrierStats(reps(fjNet(E(2), [E(0.4), E(1.6)], { require: 1 }), 20, 2000, 12000));
    const lower = Math.max(...part.branch);
    // require=2: the bound holds (8.19 ≥ 8.17)
    expect(full.assembly).toBeGreaterThanOrEqual(Math.max(...full.branch) - 1e-9);
    // require=1: assembly = the MINIMUM, the lower bound is broken by a factor of 17
    expect(part.assembly).toBeLessThan(lower);
    expect(lower / part.assembly).toBeGreaterThan(10);
    // Σ as the upper bound holds here too
    expect(part.assembly).toBeLessThanOrEqual(part.branch.reduce((a, b) => a + b, 0) + 1e-9);
  });
});

/* ─────────────────── ROUTE 3: the published exact k=2 ─────────────────── */

describe('Ф27 маршрут 3: DES против точного решения k=2 (Flatto–Hahn / Nelson–Tantawi)', () => {
  it('расхождение названо ЧИСЛОМ на ρ = 0.2 / 0.4 / 0.6 / 0.8', () => {
    const rows: Array<{ rho: number; des: number; se: number; exact: number; rel: number; sigma: number }> = [];
    for (const rho of [0.2, 0.4, 0.6, 0.8]) {
      const rs = reps(fjNet(E(1 / rho), [E(1), E(1)]), 30, 5000, 45000);
      const lm = rs.map((r) => r.leadMean);
      const des = meanOf(lm);
      const se = seOf(lm);
      const exact = forkJoinK2MM1(rho, 1);
      rows.push({ rho, des, se, exact, rel: des / exact - 1, sigma: (des - exact) / se });
    }
    for (const r of rows) {
      // eslint-disable-next-line no-console
      console.log(
        `   [Ф27 k=2 против точного] ρ=${r.rho}: DES ${r.des.toFixed(4)} ± ${r.se.toFixed(4)} · `
        + `точное ${r.exact.toFixed(4)} · ${(r.rel * 100).toFixed(2)}% = ${r.sigma.toFixed(2)}σ`,
      );
      // accepted tolerance: ±10 %; the measurement stays within 0.5 %
      expect(Math.abs(r.rel)).toBeLessThan(0.03);
      expect(Math.abs(r.sigma)).toBeLessThan(4);
    }
    // and even tighter on the most informative anchor
    const r06 = rows.find((x) => x.rho === 0.6)!;
    expect(r06.exact).toBeCloseTo(3.5625, 12);
    expect(Math.abs(r06.rel)).toBeLessThan(0.01);
  });

  it('ветви по отдельности — обычные M/M/1: W_ветви = 1/(μ−λ), четвёртый маршрут', () => {
    // the sojourn time of ONE branch in a fork-join network equals that of a standalone
    // M/M/1, because the barrier sits AFTER it and does not affect the input stream
    const rs = reps(fjNet(E(1 / 0.6), [E(1), E(1)]), 30, 5000, 45000);
    const { branch } = barrierStats(rs);
    for (const b of branch) expect(b).toBeCloseTo(2.5, 1); // 1/(1−0.6) = 2.5
    // while the assembly is NOTICEABLY larger than either of them — by 42 %
    const { assembly } = barrierStats(rs);
    expect(assembly / Math.max(...branch)).toBeGreaterThan(1.3);
  });

  it('насыщение ρ→1: точная формула даёт ∞, движок обязан РАСТИ, а не выдумывать', () => {
    expect(forkJoinK2MM1(1.0, 1)).toBe(Infinity);
    const lo = meanOf(reps(fjNet(E(1 / 0.5), [E(1), E(1)]), 8, 5000, 25000).map((r) => r.leadMean));
    const hi = meanOf(reps(fjNet(E(1 / 0.9), [E(1), E(1)]), 8, 5000, 25000).map((r) => r.leadMean));
    expect(hi).toBeGreaterThan(lo * 3);
  });
});

/* ─────────────────── Approximation error ─────────────────── */

describe('Ф27 ошибка гармонического приближения — ЗАМЕР, а не эталон', () => {
  it('H₂/μ против DES: −9 % при ρ=0.1, −48 % при ρ=0.5, −79 % при ρ=0.8', () => {
    const approx = harmonicNumber(2); // μ=1 ⇒ H₂/μ = 1.5
    const got: Array<[number, number, number]> = [];
    for (const rho of [0.1, 0.2, 0.5, 0.8]) {
      const des = meanOf(reps(fjNet(E(1 / rho), [E(1), E(1)]), 30, 5000, 45000).map((r) => r.leadMean));
      got.push([rho, des, approx / des - 1]);
    }
    for (const [rho, des, rel] of got) {
      // eslint-disable-next-line no-console
      console.log(`   [Ф27 приближение H₂] ρ=${rho}: DES ${des.toFixed(4)} · H₂=1.5 · ошибка ${(rel * 100).toFixed(2)}%`);
      expect(rel).toBeLessThan(0); // the approximation ALWAYS underestimates: it does not see queues
    }
    expect(got[0]![2]).toBeCloseTo(-0.0927, 2);
    expect(got[1]![2]).toBeCloseTo(-0.1863, 2);
    expect(got[2]![2]).toBeCloseTo(-0.4779, 2);
    expect(got[3]![2]).toBeCloseTo(-0.7864, 2);
    // monotonically worse as utilization grows
    for (let i = 1; i < got.length; i++) expect(got[i]![2]).toBeLessThan(got[i - 1]![2]);
  });

  it('граница применимости ρ = 0.108: DES подтверждает ровно −10 %', () => {
    const rho = 1.2 / 11.1;
    const des = meanOf(reps(fjNet(E(1 / rho), [E(1), E(1)]), 40, 5000, 45000).map((r) => r.leadMean));
    const rel = harmonicNumber(2) / des - 1;
    // eslint-disable-next-line no-console
    console.log(`   [Ф27 граница приближения] ρ=${rho.toFixed(6)}: DES ${des.toFixed(4)}, ошибка ${(rel * 100).toFixed(2)}% (аналитика: −10.00 %)`);
    expect(rel).toBeCloseTo(-0.10, 2);
  });
});

/* ─────────────────── Spread and the number of branches ─────────────────── */

describe('Ф27 главный урок: при РАВНЫХ средних решает РАЗБРОС', () => {
  it('4 набора со средним ветви ровно 1.0: W_join расходится в 6 раз, p95 — в 13', () => {
    const lam = 0.4;
    const rows: Array<[string, number, number]> = [];
    for (const [name, s] of [
      ['cv=0 (детерм)', D(1)], ['cv=1 (exp)', E(1)], ['cv=2 (логнорм)', LN(1, 2)], ['cv=3 (логнорм)', LN(1, 3)],
    ] as const) {
      const rs = reps(fjNet(E(1 / lam), [s, s]), 30, 5000, 45000);
      rows.push([name, meanOf(rs.map((r) => r.leadMean)), meanOf(rs.map((r) => r.leadP95))]);
    }
    for (const [name, w, p] of rows) {
      // eslint-disable-next-line no-console
      console.log(`   [Ф27 разброс, среднее ветви 1.0] ${name}: W_join ${w.toFixed(4)}, p95 ${p.toFixed(3)}`);
    }
    // the order is strict both in the mean and in the tail
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]![1]).toBeGreaterThan(rows[i - 1]![1]);
      expect(rows[i]![2]).toBeGreaterThan(rows[i - 1]![2]);
    }
    // the numbers of the lesson
    expect(rows[0]![1]).toBeCloseTo(1.33, 1);
    expect(rows[3]![1]).toBeCloseTo(8.2, 0);
    expect(rows[3]![1] / rows[0]![1]).toBeGreaterThan(5); // ×6.2
    expect(rows[3]![2] / rows[0]![2]).toBeGreaterThan(10); // p95 ×12.7
  });

  it('и это НЕ эффект загрузки: ρ одинаков во всех четырёх наборах', () => {
    const lam = 0.4;
    for (const s of [D(1), E(1), LN(1, 2), LN(1, 3)]) {
      const rs = reps(fjNet(E(1 / lam), [s, s]), 20, 5000, 45000);
      const rho = meanOf(rs.map((r) => r.stations[0]!.rho));
      expect(rho).toBeCloseTo(0.4, 2);
    }
  });
});

describe('Ф27 число ветвей: постановка фазы ПОПРАВЛЕНА замером', () => {
  const lam = 0.3;

  it('(а) неизменная работа НА ВЕТВЬ ⇒ W_join РАСТЁТ как H_k: ×2.17 от 1 к 5 ветвям', () => {
    const w: number[] = [];
    for (const k of [1, 2, 3, 5]) {
      w.push(meanOf(reps(fjNet(E(1 / lam), Array.from({ length: k }, () => E(1))), 20, 5000, 45000).map((r) => r.leadMean)));
    }
    // eslint-disable-next-line no-console
    console.log(`   [Ф27 ветви, работа на ветвь = 1.0] W_join по k=1,2,3,5: ${w.map((x) => x.toFixed(4)).join(' · ')}`);
    for (let i = 1; i < w.length; i++) expect(w[i]!).toBeGreaterThan(w[i - 1]!);
    expect(w[1]! / w[0]!).toBeCloseTo(1.47, 1); // adding a SECOND branch: +47 %
    expect(w[3]! / w[0]!).toBeCloseTo(2.17, 1);
    // the important part: adding a branch worsens the response although EVERY branch is fast
    expect(w[3]!).toBeGreaterThan(2 * w[0]!);
  });

  it('(б) неизменная СУММАРНАЯ работа ⇒ W_join ПАДАЕТ — постановка была неверна', () => {
    // The original task asked to show "by what factor W_join GROWS as the number of branches
    // increases at constant total work". Measured: at fixed total work W_join FALLS
    // (τ·H_k/k decreases). What grows is not the time but the LOSS against the ideal.
    const w: number[] = [];
    for (const k of [1, 2, 4, 8]) {
      w.push(meanOf(reps(fjNet(E(1 / lam), Array.from({ length: k }, () => E(1 / k))), 20, 5000, 45000).map((r) => r.leadMean)));
    }
    // eslint-disable-next-line no-console
    console.log(`   [Ф27 ветви, суммарная работа = 1.0] W_join по k=1,2,4,8: ${w.map((x) => x.toFixed(4)).join(' · ')}`);
    for (let i = 1; i < w.length; i++) expect(w[i]!).toBeLessThan(w[i - 1]!);
  });

  it('(в) при РАВНОЙ мощности и равной работе: 8 ветвей дают ×2.86, а не ×8', () => {
    const C = 8;
    const seq: NetworkCfg = {
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1 / lam), route: 'A' },
        { id: 'A', kind: 'station', servers: C, service: E(1), out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    };
    const w0 = meanOf(reps(seq, 20, 5000, 45000).map((r) => r.leadMean));
    const rows: Array<[number, number, number]> = [];
    for (const k of [2, 4, 8]) {
      const net = fjNet(E(1 / lam), Array.from({ length: k }, () => E(1 / k)), { servers: C / k });
      const w = meanOf(reps(net, 20, 5000, 45000).map((r) => r.leadMean));
      rows.push([k, w0 / w, parallelSpeedup(k)]);
    }
    for (const [k, got, limit] of rows) {
      // eslint-disable-next-line no-console
      console.log(`   [Ф27 равная мощность] k=${k}: ускорение ×${got.toFixed(3)} (идеал ×${k}, предел барьера ×${limit.toFixed(3)})`);
      // the measured speedup NEVER reaches the ideal k — the barrier sets the ceiling
      expect(got).toBeLessThan(k * 0.75);
      // and stays near the harmonic limit (±10 %)
      expect(Math.abs(got / limit - 1)).toBeLessThan(0.1);
    }
    // the headline number: 8 branches ⇒ ×2.86 for 8-fold parallelization
    expect(rows[2]![1]).toBeCloseTo(2.86, 1);
  });
});

/* ─────────────────── WHAT MUST NOT BREAK ─────────────────── */

describe('Ф27 закон Литтла на сети с барьером — ПО РОДИТЕЛЯМ', () => {
  it('L = λ·W сходится на асимметричном барьере (расхождение < 0.5 %)', () => {
    const rs = reps(fjNet(E(2), [E(0.4), E(1.6)]), 20, 5000, 45000);
    const L = meanOf(rs.map((r) => r.Lsystem));
    const th = meanOf(rs.map((r) => r.throughput));
    const W = meanOf(rs.map((r) => r.leadMean));
    expect(Math.abs(L / (th * W) - 1)).toBeLessThan(0.005);
  });

  it('ЛОВУШКА названа числом: считать по ВЕТВЯМ завышает λ·W ровно в k раз', () => {
    const rs = reps(fjNet(E(2), [E(0.4), E(1.6)]), 20, 5000, 45000);
    const L = meanOf(rs.map((r) => r.Lsystem));
    const th = meanOf(rs.map((r) => r.throughput));
    const W = meanOf(rs.map((r) => r.leadMean));
    // there are twice as many branches as parents — that is the whole "×2"
    const branchRate = meanOf(rs.map((r) => r.forkJoin!.branchesCreated / r.windowLen));
    expect(branchRate / th).toBeCloseTo(2, 1);
    expect(Math.abs(L / (branchRate * W) - 1)).toBeGreaterThan(0.45); // error ≈ ×2
  });

  it('и на ВЛОЖЕННЫХ барьерах тоже (там ветвей уже 3 на родителя)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(4), route: 'F1' },
        { id: 'F1', kind: 'fork', branches: ['A', 'F2'] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J1', prob: 1 }] },
        { id: 'F2', kind: 'fork', branches: ['B', 'C'] },
        { id: 'B', kind: 'station', servers: 1, service: E(0.8), out: [{ to: 'J2', prob: 1 }] },
        { id: 'C', kind: 'station', servers: 1, service: E(1.2), out: [{ to: 'J2', prob: 1 }] },
        { id: 'J2', kind: 'join', out: [{ to: 'J1', prob: 1 }] },
        { id: 'J1', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    };
    const rs = reps(net, 20, 2000, 22000);
    const L = meanOf(rs.map((r) => r.Lsystem));
    const th = meanOf(rs.map((r) => r.throughput));
    const W = meanOf(rs.map((r) => r.leadMean));
    expect(Math.abs(L / (th * W) - 1)).toBeLessThan(0.01);
    // 2 branches of the outer fork + 2 of the inner one = 4 per parent
    expect(meanOf(rs.map((r) => r.forkJoin!.branchesCreated / r.departures))).toBeCloseTo(4, 1);
    // the outer barrier is slower than the inner one — otherwise nesting would be fictitious
    const j1 = barrierStats(rs, 'J1');
    const j2 = barrierStats(rs, 'J2');
    expect(j1.assembly).toBeGreaterThan(j2.assembly);
    expect(j1.branch[1]).toBeCloseTo(j2.assembly, 1); // branch "F2" = assembly of the inner barrier
  });

  it('баланс РОДИТЕЛЕЙ закрыт: arrivals = departures + dlq + dropped (± хвост окна)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(3), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, service: E(0.5), out: [{ to: 'J', prob: 1 }] },
        {
          id: 'B', kind: 'station', servers: 1, service: E(1),
          out: [{ to: 'J', prob: 0.7, retry: { maxAttempts: 2, dlq: 'dead' } }, { to: 'B', prob: 0.3 }],
        },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'dead', kind: 'dlq' },
        { id: 'sink', kind: 'sink' },
      ],
    };
    const r = simulate(net, { seed: 99, warmup: 500, horizon: 20000, maxVisits: 6, dlqOnMaxVisits: 'dead' });
    expect(r.arrivals).toBe(6662);
    expect(r.departures + r.dlqCount + r.dropped).toBe(6662);
    // an assembly failure is accounted for explicitly rather than turning into phantom WIP
    expect(r.forkJoin!.abortedParents).toBe(8);
    expect(r.dlqCount).toBe(8);
    // every dead branch has exactly one orphan sibling
    expect(r.forkJoin!.orphanBranches).toBe(8);
    expect(r.joins![0]!.orphanBranches).toBe(8);
    // branches were created in pairs
    expect(r.forkJoin!.branchesCreated).toBe(2 * r.arrivals);
  });
});

describe('Ф27 барьер сосуществует с прежней физикой', () => {
  it('блокировка ПОСЛЕ барьера: собранная заявка ждёт, Литтл держится', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(3), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, service: E(0.5), out: [{ to: 'J', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'Z', prob: 1 }] },
        { id: 'Z', kind: 'station', servers: 1, inputCap: 0, service: E(1.5), out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    };
    const r = simulate(net, { seed: 5, warmup: 2000, horizon: 22000 });
    // parents really stood at the barrier's exit — otherwise the LblockedOut channel would be decoration
    expect(r.joins![0]!.LblockedOut).toBeGreaterThan(0.1);
    expect(Math.abs(r.Lsystem / (r.throughput * r.leadMean) - 1)).toBeLessThan(0.01);
  });

  it('fork упирается в ПОЛНЫЕ буферы ветвей: апстрим блокируется АТОМАРНО', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(2), route: 'P' },
        { id: 'P', kind: 'station', servers: 1, service: E(0.3), out: [{ to: 'F', prob: 1 }] },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, inputCap: 0, service: E(1.7), out: [{ to: 'J', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: E(0.4), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    };
    const r = simulate(net, { seed: 11, warmup: 2000, horizon: 22000 });
    const P = r.stations.find((s) => s.id === 'P')!;
    // the upstream was really blocked (68 % of server-time) rather than losing branches
    expect(P.blockedShare).toBeGreaterThan(0.5);
    expect(r.dropped).toBe(0);
    // atomicity: exactly twice as many branches as assembled parents, none lost
    // (a difference is possible only for uncounted WIP at the horizon — here it is zero)
    expect(r.forkJoin!.branchesCreated - 2 * r.forkJoin!.assembled).toBe(0);
    expect(r.forkJoin!.abortedParents).toBe(0);
    expect(Math.abs(r.Lsystem / (r.throughput * r.leadMean) - 1)).toBeLessThan(0.01);
  });

  it('телеметрия НЕ меняет физику барьера (sha256 до/после)', () => {
    const net = fjNet(E(2), [E(0.4), E(1.6)]);
    const h = (tel: boolean): string => {
      const r = simulate(net, {
        seed: 7, warmup: 2000, horizon: 22000, ...(tel ? { telemetry: { bucket: 100 } } : {}),
      });
      return createHash('sha256')
        .update(JSON.stringify({ lt: r.leadTimes, st: r.stations, j: r.joins, fj: r.forkJoin }))
        .digest('hex');
    };
    expect(h(true)).toBe(h(false));
  });

  it('rework-петля в ветви и предохранитель maxVisits работают внутри ветви', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(3), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, service: E(0.5), out: [{ to: 'J', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: E(0.6), out: [{ to: 'J', prob: 0.75 }, { to: 'B', prob: 0.25 }] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    };
    const noGuard = simulate(net, { seed: 3, warmup: 2000, horizon: 22000 });
    expect(noGuard.forkJoin!.abortedParents).toBe(0);
    // rework makes branch B slower than branch A although the service is almost the same
    const s = barrierStats([noGuard]);
    expect(s.branch[1]!).toBeGreaterThan(s.branch[0]! * 1.5);
    // and the visit limit cuts off some items — visible as an ASSEMBLY FAILURE, not as silence
    const guarded = simulate(net, { seed: 3, warmup: 2000, horizon: 22000, maxVisits: 2 });
    expect(guarded.forkJoin!.abortedParents).toBeGreaterThan(0);
    expect(guarded.dropped).toBe(guarded.forkJoin!.abortedParents);
    expect(guarded.departures).toBeLessThan(noGuard.departures);
  });

  it('частичный барьер: опоздавшие ветви ДОРАБАТЫВАЮТ (мощность занята честно)', () => {
    const netFull = fjNet(E(2), [E(0.4), E(1.6)], { require: 2 });
    const netPart = fjNet(E(2), [E(0.4), E(1.6)], { require: 1 });
    const rf = simulate(netFull, { seed: 21, warmup: 2000, horizon: 22000 });
    const rp = simulate(netPart, { seed: 21, warmup: 2000, horizon: 22000 });
    // the response collapsed to the fast branch
    expect(rp.leadMean).toBeLessThan(rf.leadMean / 10);
    // but the utilization of the SLOW branch did not change: the work has not gone anywhere
    const bFull = rf.stations.find((s) => s.id === 'B1')!;
    const bPart = rp.stations.find((s) => s.id === 'B1')!;
    expect(bPart.rho).toBeCloseTo(bFull.rho, 6);
    expect(bPart.Wq).toBeCloseTo(bFull.Wq, 6);
    // late branches are counted separately rather than "lost"
    expect(rp.forkJoin!.lateBranches).toBeGreaterThan(0);
    expect(rf.forkJoin!.lateBranches).toBe(0);
    expect(rp.joins![0]!.branchesAbsorbed).toBe(rp.joins![0]!.assembled + rp.joins![0]!.lateBranches);
  });

  it('require > k схлопывается к k (барьер ждёт всех, а не висит вечно)', () => {
    const rBig = simulate(fjNet(E(2), [E(0.4), E(1.6)], { require: 99 }), { seed: 31, warmup: 2000, horizon: 22000 });
    const rAll = simulate(fjNet(E(2), [E(0.4), E(1.6)], { require: 2 }), { seed: 31, warmup: 2000, horizon: 22000 });
    expect(rBig.leadMean).toBeCloseTo(rAll.leadMean, 12);
    expect(rBig.departures).toBe(rAll.departures);
  });
});

/* ─────────────────── JIDOKA: configurations that must fail ─────────────────── */

describe('Ф27 jidoka: молчаливая потеря родителя запрещена конструкцией', () => {
  const run = (net: NetworkCfg): void => {
    simulate(net, { seed: 1, warmup: 10, horizon: 200 });
  };

  it('ветвь ведёт прямо в sink — статическая проверка топологии', () => {
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: E(1), out: [{ to: 'sink', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/минуя барьер/);
  });

  it('ветвь ведёт в sink ВЛОЖЕННО (после внутреннего барьера) — рантайм-контур', () => {
    // the static check stops at J2 here and misses the defect;
    // the second line of defence — `recordDeparture` — catches it
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F1' },
        { id: 'F1', kind: 'fork', branches: ['A', 'F2'] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J1', prob: 1 }] },
        { id: 'F2', kind: 'fork', branches: ['B'] },
        { id: 'B', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J2', prob: 1 }] },
        { id: 'J2', kind: 'join', out: [{ to: 'sink', prob: 1 }] }, // ← defect: should go to J1
        { id: 'J1', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/дошла до sink, минуя барьер/);
  });

  it('заявка без fork пришла на барьер', () => {
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/не пройдя через fork/);
  });

  it('ветви одной группы разошлись по РАЗНЫМ барьерам', () => {
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J1', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J2', prob: 1 }] },
        { id: 'J1', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'J2', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/РАЗНЫЕ барьеры/);
  });

  it('fork без ветвей', () => {
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F' },
        { id: 'F', kind: 'fork', branches: [] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/без ветвей/);
  });

  it('ветвь ведёт в несуществующий узел / в join / в dlq напрямую', () => {
    const mk = (target: string): NetworkCfg => ({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', target] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'dead', kind: 'dlq' },
        { id: 'sink', kind: 'sink' },
      ],
    });
    expect(() => run(mk('NOPE'))).toThrow(/несуществующий узел/);
    expect(() => run(mk('J'))).toThrow(/обязана начинаться станцией или другим fork/);
    expect(() => run(mk('dead'))).toThrow(/обязана начинаться станцией или другим fork/);
    expect(() => run(mk('sink'))).toThrow(/обязана начинаться станцией или другим fork/);
  });

  it('цикл из fork-узлов (иначе canAcceptNode рекурсировала бы бесконечно)', () => {
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F1' },
        { id: 'F1', kind: 'fork', branches: ['F2'] },
        { id: 'F2', kind: 'fork', branches: ['F1'] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/цикл из fork-узлов/);
  });

  it('барьер: require нецелое/нулевое, пустой out, ребро в никуда, retry на ребре', () => {
    const mk = (j: Record<string, unknown>): NetworkCfg => ({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A'] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', ...j } as never,
        { id: 'dead', kind: 'dlq' },
        { id: 'sink', kind: 'sink' },
      ],
    });
    expect(() => run(mk({ require: 0, out: [{ to: 'sink', prob: 1 }] }))).toThrow(/require должно быть целым ≥ 1/);
    expect(() => run(mk({ require: 1.5, out: [{ to: 'sink', prob: 1 }] }))).toThrow(/require должно быть целым ≥ 1/);
    expect(() => run(mk({ out: [] }))).toThrow(/без выхода/);
    expect(() => run(mk({ out: [{ to: 'NOPE', prob: 1 }] }))).toThrow(/несуществующий узел/);
    expect(() => run(mk({
      out: [{ to: 'sink', prob: 1, retry: { maxAttempts: 2, dlq: 'dead' } }],
    }))).toThrow(/политика повторов на ребре join/);
  });

  it('источник направлен прямо в барьер', () => {
    expect(() => run({
      nodes: [
        { id: 'src', kind: 'source', interarrival: E(1), route: 'J' },
        { id: 'F', kind: 'fork', branches: ['A'] },
        { id: 'A', kind: 'station', servers: 1, service: E(1), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
        { id: 'sink', kind: 'sink' },
      ],
    })).toThrow(/нужна станция или fork/);
  });

  it('источник ПРЯМО в fork — законно и работает', () => {
    const r = simulate(fjNet(E(2), [E(0.4), E(1.6)]), { seed: 2, warmup: 500, horizon: 5000 });
    expect(r.forkJoin!.assembled).toBeGreaterThan(1000);
    expect(r.departures).toBe(r.forkJoin!.assembled);
  });
});
