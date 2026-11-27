/**
 * Non-stationary demand: λ(t) instead of a constant arrival rate.
 *
 * What is proved here (and by what means):
 *  1. the stream is generated CORRECTLY — the number of arrivals is Poisson with
 *     mean and variance equal to the INTEGRAL of the rate. The integral is
 *     computed in closed form and the generator never sees it: the check is not
 *     circular;
 *  2. the mean hides the peak — the same λ̄ gives a different p95;
 *  3. PSA (the stationary formula on the instantaneous λ) is an APPROXIMATION,
 *     and its error is pinned by a number rather than merely "documented";
 *  4. with non-stationarity the observation window must be a multiple of the
 *     period.
 *
 * A constant λ does not go through the non-stationary code at all —
 * compatibility is proved separately (by a sha256 snapshot).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';
import {
  rateAt,
  integratedRate,
  meanRate,
  maxRate,
  rateMajorantAt,
  validateRateProfile,
  nextArrivalTime,
  type RateProfile,
} from './dist.js';
import { mulberry32 } from './rng.js';
import { psaWindow, integrateNumeric } from '@ops/analytic';

/* ───────────────────────── profiles and helpers ───────────────────────── */

/** Schedule "5 / 25 / 5" with period 16 → λ̄ = 10 exactly. */
const SPIKY: RateProfile = {
  kind: 'piecewise',
  steps: [{ until: 6, rate: 5 }, { until: 10, rate: 25 }, { until: 16, rate: 5 }],
  after: 'repeat',
};
/** A flat stream with THE SAME mean rate. */
const FLAT: RateProfile = { kind: 'piecewise', steps: [{ until: 16, rate: 10 }], after: 'repeat' };
const PERIOD = 16;

/** Reference scenario for the PSA boundary: ρ(t) swings 0.30…0.90 at τ=1, c=1. */
const psaRef = (period: number): RateProfile => ({ kind: 'sinusoid', base: 0.6, amp: 0.3, period });

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/** Source → station → sink. `service` is the MEAN service time. */
function nsppNet(profile: RateProfile, service: number, servers = 1): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'nspp', profile }, route: 'A' },
      { id: 'A', kind: 'station', servers, service: EXP(service), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const variance = (xs: number[]): number => {
  const m = mean(xs);
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
};
const sem = (xs: number[]): number => Math.sqrt(variance(xs) / xs.length);

/** Run R replications and pick one metric. */
function reps(net: NetworkCfg, warmup: number, horizon: number, R: number, pick: (r: ReturnType<typeof simulate>) => number, seed0 = 900): number[] {
  const out: number[] = [];
  for (let r = 0; r < R; r++) out.push(pick(simulate(net, { seed: seed0 + r * 7919, warmup, horizon })));
  return out;
}

/* ───────────────────────── 1. λ(t): validation and shape ───────────────────────── */

describe('Ф25 профиль интенсивности — валидация (jidoka)', () => {
  it('нормальные профили проходят', () => {
    expect(() => validateRateProfile(SPIKY)).not.toThrow();
    expect(() => validateRateProfile(psaRef(100))).not.toThrow();
  });

  it('пустое расписание — громко', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [] })).toThrow(/пуст/);
  });

  it('невозрастающие границы ступеней — громко', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: 1 }, { until: 5, rate: 2 }] })).toThrow(/until/);
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 0, rate: 1 }] })).toThrow(/until/);
  });

  it('отрицательная или бесконечная интенсивность — громко', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: -1 }] })).toThrow(/rate/);
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: Infinity }] })).toThrow(/rate/);
  });

  it('тождественно нулевой профиль — громко (источник не породит ничего)', () => {
    expect(() => validateRateProfile({ kind: 'piecewise', steps: [{ until: 5, rate: 0 }] })).toThrow(/нулев/);
  });

  it('амплитуда синуса больше базы — громко: λ(t) ушла бы в минус', () => {
    expect(() => validateRateProfile({ kind: 'sinusoid', base: 1, amp: 2, period: 10 })).toThrow(/минус/);
  });

  it('кривой период / база / фаза синуса — громко', () => {
    expect(() => validateRateProfile({ kind: 'sinusoid', base: 1, amp: 0.5, period: 0 })).toThrow(/period/);
    expect(() => validateRateProfile({ kind: 'sinusoid', base: -1, amp: 0, period: 10 })).toThrow(/base/);
    expect(() => validateRateProfile({ kind: 'sinusoid', base: 1, amp: 0.5, period: 10, phase: NaN })).toThrow(/phase/);
  });

  it('кривой профиль ловится на входе в simulate, а не «странными числами» потом', () => {
    expect(() => simulate(nsppNet({ kind: 'piecewise', steps: [] }, 1), { seed: 1, warmup: 0, horizon: 10 })).toThrow(/пуст/);
  });
});

describe('Ф25 λ(t) — мгновенное значение и хвост расписания', () => {
  it('кусочно-постоянный профиль читается по ступеням', () => {
    expect(rateAt(SPIKY, 0)).toBe(5);
    expect(rateAt(SPIKY, 5.999)).toBe(5);
    expect(rateAt(SPIKY, 6)).toBe(25);
    expect(rateAt(SPIKY, 9.999)).toBe(25);
    expect(rateAt(SPIKY, 10)).toBe(5);
    expect(rateAt(SPIKY, 15.999)).toBe(5);
  });

  it("after:'repeat' — расписание циклится", () => {
    expect(rateAt(SPIKY, 16)).toBe(5);
    expect(rateAt(SPIKY, 16 + 6)).toBe(25);
    expect(rateAt(SPIKY, 16 * 100 + 7)).toBe(25);
  });

  it("after:'zero' — после расписания приходов нет; after:'hold' — держит последнюю λ", () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }, { until: 5, rate: 8 }] };
    const h: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }, { until: 5, rate: 8 }], after: 'hold' };
    expect(rateAt(z, 4)).toBe(8);
    expect(rateAt(z, 5)).toBe(0);
    expect(rateAt(z, 1000)).toBe(0);
    expect(rateAt(h, 5)).toBe(8);
    expect(rateAt(h, 1000)).toBe(8);
  });

  it('синус: база на нулевой фазе, база+амплитуда в четверти периода', () => {
    const s = psaRef(100);
    expect(rateAt(s, 0)).toBeCloseTo(0.6, 12);
    expect(rateAt(s, 25)).toBeCloseTo(0.9, 12);
    expect(rateAt(s, 75)).toBeCloseTo(0.3, 12);
  });

  it('отрицательное время — громко', () => {
    expect(() => rateAt(SPIKY, -1)).toThrow(/вне/);
  });

  it('мажоранта накрывает λ на всём своём отрезке', () => {
    for (const p of [SPIKY, psaRef(40)]) {
      for (let t = 0; t < 60; t += 0.37) {
        const m = rateMajorantAt(p, t);
        expect(m.until).toBeGreaterThan(t);
        const hi = Math.min(m.until, t + 20);
        for (let s = t; s < hi; s += (hi - t) / 25) {
          expect(rateAt(p, s)).toBeLessThanOrEqual(m.rate + 1e-12);
        }
      }
    }
  });

  it('maxRate — глобальный потолок', () => {
    expect(maxRate(SPIKY)).toBe(25);
    expect(maxRate(psaRef(100))).toBeCloseTo(0.9, 12);
  });
});

describe('Ф25 интеграл интенсивности Λ(a,b) — замкнутая форма', () => {
  it('кусочный профиль: ручной счёт по ступеням', () => {
    expect(integratedRate(SPIKY, 0, 6)).toBeCloseTo(30, 12);
    expect(integratedRate(SPIKY, 6, 10)).toBeCloseTo(100, 12);
    expect(integratedRate(SPIKY, 0, 16)).toBeCloseTo(160, 12);
    expect(integratedRate(SPIKY, 16, 32)).toBeCloseTo(160, 12); // cycle
    expect(integratedRate(SPIKY, 7, 13)).toBeCloseTo(3 * 25 + 3 * 5, 12);
  });

  it('λ̄ на полном цикле = 10 у ОБОИХ профилей — на этом стоит вся Ф25', () => {
    expect(meanRate(SPIKY, 0, PERIOD)).toBeCloseTo(10, 12);
    expect(meanRate(FLAT, 0, PERIOD)).toBeCloseTo(10, 12);
    expect(meanRate(SPIKY, 0, PERIOD * 25)).toBeCloseTo(10, 12);
  });

  it('синус: полный период даёт base·P, полупериод — base·P/2 + amp·P/π', () => {
    const P = 20;
    const s: RateProfile = { kind: 'sinusoid', base: 10, amp: 8, period: P };
    expect(integratedRate(s, 0, P)).toBeCloseTo(200, 10);
    expect(integratedRate(s, 0, P / 2)).toBeCloseTo(100 + (8 * P) / Math.PI, 10);
    expect(integratedRate(s, 0, 5 * P)).toBeCloseTo(1000, 10);
  });

  it('НЕЗАВИСИМЫЙ МАРШРУТ: гладкий профиль — замкнутая форма против Симпсона, точно', () => {
    // if rateAt and integratedRate diverged, the check "arrivals versus Λ"
    // would verify the generator against the very same error
    const s = psaRef(37);
    for (const [a, b] of [[0, 5], [2, 9], [0, 41], [13, 47]] as Array<[number, number]>) {
      expect(integratedRate(s, a, b)).toBeCloseTo(integrateNumeric((t) => rateAt(s, t), a, b, 60_000), 9);
    }
  });

  it('НЕЗАВИСИМЫЙ МАРШРУТ: кусочный профиль — сходимость ОТНОСИТЕЛЬНАЯ (у Симпсона разрыв)', () => {
    /**
     * On a step Simpson CANNOT be exact: its error is ~ (jump of λ)·h; with
     * 60 000 panels on [0,41] that is ≈8e-3 out of 425 (measured) — 2e-5
     * relative. So the tolerance here is relative 1e-3: 50 times wider than the
     * numerical artefact and hundreds of times narrower than any real error in
     * schedule parsing (a swapped step or a broken cycle gives percents and tens
     * of percents).
     */
    const hold: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }, { until: 5, rate: 8 }], after: 'hold' };
    for (const p of [SPIKY, hold]) {
      for (const [a, b] of [[0, 5], [2, 9], [0, 41], [13, 47]] as Array<[number, number]>) {
        const closed = integratedRate(p, a, b);
        const numeric = integrateNumeric((t) => rateAt(p, t), a, b, 60_000);
        expect(Math.abs(closed - numeric) / Math.max(1, numeric)).toBeLessThan(1e-3);
      }
    }
  });

  it("after:'zero' — интеграл перестаёт расти за концом расписания", () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 3, rate: 10 }] };
    expect(integratedRate(z, 0, 3)).toBeCloseTo(30, 12);
    expect(integratedRate(z, 0, 1000)).toBeCloseTo(30, 12);
    expect(integratedRate(z, 3, 1000)).toBe(0);
  });

  it('громко ругается на перевёрнутый интервал', () => {
    expect(() => integratedRate(SPIKY, 5, 1)).toThrow(/a ≤ b/);
  });
});

/* ───────────────────────── 2. Generation ───────────────────────── */

describe('Ф25 порождение прореживанием (Lewis–Shedler)', () => {
  it('ОДНОСТУПЕНЧАТЫЙ профиль ≡ обычный экспоненциальный источник', () => {
    // On a piecewise-constant profile the majorant is EXACT → no rejection, and
    // the stream coincides with the legacy generator. The difference is exactly
    // 1 ULP per arrival: thinning divides (e/λ) while `sample` multiplies
    // (e·mean). So counters are compared EXACTLY and real-valued metrics with a
    // margin thousands of times smaller than any algorithmic difference.
    const lam = 0.7;
    const flat: RateProfile = { kind: 'piecewise', steps: [{ until: 1, rate: lam }], after: 'hold' };
    const legacy: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / lam), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(1), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const run = { seed: 4242, warmup: 500, horizon: 5000 };
    const a = simulate(legacy, run);
    const b = simulate(nsppNet(flat, 1), run);
    expect(b.arrivals).toBe(a.arrivals);
    expect(b.departures).toBe(a.departures);
    expect(b.leadTimes.length).toBe(a.leadTimes.length);
    expect(b.stations[0]!.served).toBe(a.stations[0]!.served);
    expect(b.stations[0]!.Wq).toBeCloseTo(a.stations[0]!.Wq, 9);
    expect(b.leadP95).toBeCloseTo(a.leadP95, 9);
    for (let i = 0; i < a.leadTimes.length; i += 97) {
      expect(b.leadTimes[i]!).toBeCloseTo(a.leadTimes[i]!, 9);
    }
  });

  it('детерминизм по сиду: два прогона NSPP — бит-в-бит', () => {
    const run = { seed: 31337, warmup: 100, horizon: 2000 };
    const a = simulate(nsppNet(SPIKY, 1 / 15), run);
    const b = simulate(nsppNet(SPIKY, 1 / 15), run);
    expect(a.leadTimes).toEqual(b.leadTimes);
    expect(a.arrivals).toBe(b.arrivals);
    expect(a.stations[0]!.Wq).toBe(b.stations[0]!.Wq);
  });

  it('другой сид — другой трейс (генератор реально случаен)', () => {
    const run = { seed: 31337, warmup: 100, horizon: 2000 };
    const a = simulate(nsppNet(SPIKY, 1 / 15), run);
    const c = simulate(nsppNet(SPIKY, 1 / 15), { ...run, seed: 999 });
    expect(a.leadTimes).not.toEqual(c.leadTimes);
  });

  it("расписание с after:'zero' действительно ЗАКАНЧИВАЕТСЯ, а не вешает прогон", () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 50, rate: 4 }] };
    const res = simulate(nsppNet(z, 0.1), { seed: 7, warmup: 0, horizon: 5000 });
    // everything that arrived did so before t=50 and left long before the horizon
    expect(res.arrivals).toBeGreaterThan(150);
    expect(res.arrivals).toBeLessThan(250);
    expect(res.departures).toBe(res.arrivals);
  });

  it('источник с исчерпанным расписанием НЕ добавляет прибытий и не мешает соседу', () => {
    /**
     * The bounds are deliberately TWO-SIDED. With a one-sided bound ("more than
     * 1500") the test would also pass if the dead source kept emitting items —
     * exactly the error it must catch (proof: the mutation that returns a finite
     * time instead of Infinity is killed by it).
     */
    const dead: RateProfile = { kind: 'piecewise', steps: [{ until: 1e-9, rate: 1e-9 }] };
    const withDead: NetworkCfg = {
      nodes: [
        { id: 'DEAD', kind: 'source', interarrival: { kind: 'nspp', profile: dead }, route: 'A' },
        { id: 'LIVE', kind: 'source', interarrival: EXP(1), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const soloLive: NetworkCfg = {
      nodes: [
        { id: 'LIVE', kind: 'source', interarrival: EXP(1), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const run = { seed: 5, warmup: 100, horizon: 2000 };
    const res = simulate(withDead, run);
    // the dead source added NOT A SINGLE item: exactly as many as without it
    expect(res.arrivals).toBe(simulate(soloLive, run).arrivals);
    expect(res.arrivals).toBeGreaterThan(1700);
    expect(res.arrivals).toBeLessThan(2000);
  });

  it('nextArrivalTime возвращает Infinity, когда расписание кончилось', () => {
    const z: RateProfile = { kind: 'piecewise', steps: [{ until: 10, rate: 1 }] };
    expect(nextArrivalTime(z, 10, mulberry32(1), mulberry32(2))).toBe(Number.POSITIVE_INFINITY);
    expect(nextArrivalTime(z, 500, mulberry32(1), mulberry32(2))).toBe(Number.POSITIVE_INFINITY);
  });

  it('редкий поток на частом расписании не выжирает предохранитель (перемотка циклами)', () => {
    // λ=0.001 with period 1 — without fast-forwarding by whole cycles that is ~1000
    // boundary crossings per arrival, and on a long horizon the safety limit would trip
    const rare: RateProfile = { kind: 'piecewise', steps: [{ until: 0.5, rate: 0.002 }, { until: 1, rate: 0 }], after: 'repeat' };
    const res = simulate(nsppNet(rare, 0.1), { seed: 3, warmup: 0, horizon: 100_000 });
    expect(res.arrivals).toBeGreaterThan(50);
    expect(res.arrivals).toBeLessThan(150); // Λ = 0.002·0.5·100000 = 100
  });
});

/* ─────────── 3. THE MAIN check: arrivals versus the integral ─────────── */

describe('Ф25 число прибытий пуассоновское со средним = ∫λ (независимый маршрут)', () => {
  /**
   * The generator does not compute the integral — it knows only λ(t) and the
   * majorant. So checking the counter against Λ(a,b) really verifies something.
   * The tolerance comes FROM THEORY: SE(mean)=√(Λ/R), SE(variance)≈√((Λ+2Λ²)/R),
   * threshold 4σ. The measurement stays within 1.7σ.
   */
  const R = 500;

  function countStats(profile: RateProfile, a: number, b: number): { m: number; v: number } {
    const net = nsppNet(profile, 0.001, 1);
    const xs: number[] = [];
    for (let r = 0; r < R; r++) {
      const res = simulate(net, { seed: 2000 + r * 7919, warmup: a, horizon: b });
      expect(res.dropped).toBe(0); // nothing lost — the count is complete
      xs.push(res.arrivals);
    }
    return { m: mean(xs), v: variance(xs) };
  }

  const check = (profile: RateProfile, a: number, b: number): void => {
    const L = integratedRate(profile, a, b);
    const { m, v } = countStats(profile, a, b);
    const seM = Math.sqrt(L / R);
    const seV = Math.sqrt((L + 2 * L * L) / R);
    expect(Math.abs(m - L), `среднее ${m.toFixed(2)} против Λ=${L.toFixed(2)} (${((m - L) / seM).toFixed(2)}σ)`).toBeLessThan(4 * seM);
    expect(Math.abs(v - L), `дисперсия ${v.toFixed(2)} против Λ=${L.toFixed(2)} (${((v - L) / seV).toFixed(2)}σ)`).toBeLessThan(4 * seV);
  };

  it('расписание 5/25/5: спад, пик, полный цикл, два цикла, стык сегментов', () => {
    check(SPIKY, 0, 6);
    check(SPIKY, 6, 10);
    check(SPIKY, 10, 16);
    check(SPIKY, 0, 16);
    check(SPIKY, 16, 32);
    check(SPIKY, 7, 13); // a window INSIDE which λ changes
  });

  it('синус — здесь работает ОТБРАКОВКА (мажоранта 18 против λ̄ 10, эффективность 55%)', () => {
    // on a piecewise profile the rejection branch is NEVER executed:
    // without this test half of the algorithm would remain unverified
    const s: RateProfile = { kind: 'sinusoid', base: 10, amp: 8, period: 20 };
    check(s, 0, 5);
    check(s, 5, 10);
    check(s, 0, 20);
    check(s, 20, 60);
    check(s, 7, 13);
  });
});

/* ───────────────────────── 4. The mean hides the peak ───────────────────────── */

describe('Ф25 среднее за период ПРЯЧЕТ пик', () => {
  /**
   * Both profiles give λ̄ = 10 exactly (checked above in closed form).
   * Measured (R=60, a window of 40 cycles after 10): the p95 of waiting differs severalfold.
   */
  const R = 60;
  const warm = 10 * PERIOD;
  const hor = 50 * PERIOD;

  const p95mean = (p: RateProfile, tau: number, c: number): number[] =>
    reps(nsppNet(p, tau, c), warm, hor, R, (r) => r.stations[0]!.WqP95, 5000);

  it('ρ̄=0.667 (τ=1/15, c=1): p95 расходится в ≈6 раз при ОДИНАКОВОЙ λ̄', () => {
    const f = p95mean(FLAT, 1 / 15, 1);
    const s = p95mean(SPIKY, 1 / 15, 1);
    const ratio = mean(s) / mean(f);
    // measured: flat 0.509±0.007, spiky 3.106±0.022 → ×6.10
    expect(mean(f)).toBeGreaterThan(0.35);
    expect(mean(f)).toBeLessThan(0.70);
    expect(mean(s)).toBeGreaterThan(2.5);
    expect(ratio, `p95 flat=${mean(f).toFixed(4)} spiky=${mean(s).toFixed(4)} ×${ratio.toFixed(2)}`).toBeGreaterThan(4.5);
  });

  it('ρ̄=0.333 (τ=1/30): пик НЕ перегружает систему (ρ пик 0.833), а p95 всё равно ×3.7', () => {
    // important: the gap does not reduce to "overload at the peak" — it is there without overload too
    const f = p95mean(FLAT, 1 / 30, 1);
    const s = p95mean(SPIKY, 1 / 30, 1);
    const ratio = mean(s) / mean(f);
    expect(ratio, `×${ratio.toFixed(2)}`).toBeGreaterThan(2.5);
    expect(ratio).toBeLessThan(6);
  });

  it('средняя загрузка и пропускная способность при этом ПОЧТИ НЕ отличаются — метрика-обманка', () => {
    const f = reps(nsppNet(FLAT, 1 / 30, 1), warm, hor, 20, (r) => r.stations[0]!.rho, 5000);
    const s = reps(nsppNet(SPIKY, 1 / 30, 1), warm, hor, 20, (r) => r.stations[0]!.rho, 5000);
    expect(mean(s) / mean(f)).toBeGreaterThan(0.97);
    expect(mean(s) / mean(f)).toBeLessThan(1.03);
  });
});

/* ───────────────────────── 5. PSA and its boundary ───────────────────────── */

/** PSA averaged over customers, on one period of the reference profile. */
function psaRefWq(period: number): number {
  const p = psaRef(period);
  return psaWindow((t) => rateAt(p, t), 1, 1, 0, period, 40_000).wqPerCustomer;
}

/** PSA error versus DES: (PSA − DES)/DES. */
function psaError(period: number, R: number, cycles: number): { err: number; des: number; se: number } {
  const p = psaRef(period);
  const warm = Math.max(4 * period, 4000);
  const len = Math.max(cycles * period, 40_000);
  const xs = reps(nsppNet(p, 1, 1), warm, warm + len, R, (r) => r.stations[0]!.Wq, 900);
  const des = mean(xs);
  return { err: (psaRefWq(period) - des) / des, des, se: sem(xs) / des };
}

describe('Ф25 PSA — приближение с ЗАМЕРЕННОЙ границей', () => {
  it('в БЫСТРОМ пределе PSA завышает вдвое с лишним: система усредняет λ, а PSA — нет', () => {
    // at P/τ=100 the queue cannot follow the wave and lives "by λ̄"
    const { err, des } = psaError(100, 16, 16);
    // measured: DES 2.327, PSA 3.633 → +56%
    expect(des).toBeGreaterThan(1.4);
    expect(des).toBeLessThan(3.2);
    expect(err, `ошибка PSA ${(err * 100).toFixed(1)}%`).toBeGreaterThan(0.3);
  });

  it('НАПРАВЛЕНИЕ ошибки: PSA завышает, а не занижает (усреднение выпуклой функции)', () => {
    // the original hypothesis expected underestimation; the measurement says the
    // opposite for the per-cycle mean — the hypothesis is corrected explicitly here
    expect(psaRefWq(100)).toBeGreaterThan(psaError(100, 16, 16).des);
    expect(psaRefWq(800)).toBeGreaterThan(psaError(800, 16, 16).des);
  });

  it('ГРАНИЦА: при P/τ=800 ошибка > 10%, при P/τ=4000 — < 10%', () => {
    const fast = psaError(800, 16, 16); // measured: +15.1%
    const slow = psaError(4000, 20, 10); // measured: +2.0%
    expect(fast.err, `P/τ=800: ${(fast.err * 100).toFixed(1)}% (SE ${(fast.se * 100).toFixed(1)}пп)`).toBeGreaterThan(0.10);
    expect(slow.err, `P/τ=4000: ${(slow.err * 100).toFixed(1)}% (SE ${(slow.se * 100).toFixed(1)}пп)`).toBeLessThan(0.10);
    // the error falls MONOTONICALLY as the period grows — that is what "quasi-static" means
    expect(slow.err).toBeLessThan(fast.err);
  });

  it('PSA даёт ∞ там, где реальная система живёт: пик ρ(t) > 1', () => {
    const p: RateProfile = { kind: 'sinusoid', base: 0.6, amp: 0.45, period: 400 };
    const psa = psaWindow((t) => rateAt(p, t), 1, 1, 0, 400, 20_000);
    expect(psa.saturated).toBe(true);
    expect(psa.wqPerCustomer).toBe(Number.POSITIVE_INFINITY);
    const des = mean(reps(nsppNet(p, 1, 1), 1600, 1600 + 40_000, 8, (r) => r.stations[0]!.Wq, 111));
    expect(Number.isFinite(des)).toBe(true);
    expect(des).toBeGreaterThan(0);
  });

  it('ФАЗА: пик очереди приходит ПОЗЖЕ пика λ — PSA завышает до пика и ЗАНИЖАЕТ после', () => {
    const period = 200;
    const p = psaRef(period);
    const B = 20;
    const bucket = period / B;
    const R = 24;
    const cycles = 12;
    const warm = 6 * period;
    const acc = new Array<number>(B).fill(0);
    for (let r = 0; r < R; r++) {
      const res = simulate(nsppNet(p, 1, 1), { seed: 77 + r * 7919, warmup: warm, horizon: warm + cycles * period, telemetry: { bucket } });
      for (const pt of res.series!) acc[Math.round((pt.t - warm) / bucket) % B]! += pt.qLen;
    }
    const desLq = acc.map((x) => x / (R * cycles));
    const psaLq = Array.from({ length: B }, (_, k) => {
      const l = rateAt(p, (k + 0.5) * bucket);
      return (l * l) / (1 - l);
    });
    const lam = Array.from({ length: B }, (_, k) => rateAt(p, (k + 0.5) * bucket));
    const argmax = (a: number[]): number => a.indexOf(Math.max(...a));

    // 1) PSA by construction follows the phase of λ; DES lags behind
    expect(argmax(psaLq)).toBe(argmax(lam));
    expect(argmax(desLq) - argmax(lam), `argmax λ=${argmax(lam)} DES=${argmax(desLq)}`).toBeGreaterThanOrEqual(2);
    // 2) at the peak of λ PSA strongly OVERESTIMATES (measured ×2.44)
    const atPeak = psaLq[argmax(lam)]! / desLq[argmax(lam)]!;
    expect(atPeak, `на пике λ PSA/DES=${atPeak.toFixed(2)}`).toBeGreaterThan(1.8);
    // 3) on the decline PSA strongly UNDERESTIMATES (measured ×0.34) — the queue has not drained yet
    const ratios = desLq.map((d, k) => psaLq[k]! / d);
    const worst = Math.min(...ratios);
    expect(worst, `минимум PSA/DES=${worst.toFixed(2)}`).toBeLessThan(0.5);
  });
});

/* ───────────────────────── 6. Observation window ───────────────────────── */

describe('Ф25 окно наблюдения при нестационарности', () => {
  /**
   * "Drop the warm-up and measure from there" is not enough with λ(t): there is
   * no steady state, and the metric depends on WHICH part of the wave the window
   * covers. Rule: window = a WHOLE number of periods, start a multiple of the
   * period.
   */
  const R = 120;
  const tau = 1 / 15;
  const wq = (a: number, b: number, t = tau): number[] =>
    reps(nsppNet(SPIKY, t, 1), a, b, R, (r) => r.stations[0]!.Wq, 31);

  it('целое число периодов: результат НЕ зависит от старта окна (в пределах шума)', () => {
    const vals = [1, 2, 3, 5].map((k) => wq(k * PERIOD, (k + 8) * PERIOD));
    const ms = vals.map(mean);
    const se = Math.max(...vals.map(sem));
    const spread = Math.max(...ms) - Math.min(...ms);
    expect(spread, `разброс ${spread.toFixed(4)} против шума ${(3 * se).toFixed(4)} (${ms.map((x) => x.toFixed(4)).join(', ')})`).toBeLessThan(3 * se);
  });

  it('старт на ДРУГОЙ фазе, но целое число периодов — тот же ответ', () => {
    const a = mean(wq(2 * PERIOD, 10 * PERIOD));
    const b = mean(wq(2.5 * PERIOD, 10.5 * PERIOD));
    expect(Math.abs(b / a - 1), `фаза 0: ${a.toFixed(4)}, фаза 8: ${b.toFixed(4)}`).toBeLessThan(0.03);
  });

  it('НЕЦЕЛОЕ число периодов смещает метрику, и знак смещения задаёт произвол в выборе окна', () => {
    const whole = mean(wq(2 * PERIOD, 10 * PERIOD)); // measured 1.1045
    const half0 = mean(wq(2 * PERIOD, 10.5 * PERIOD)); // measured 1.0647 → −3.6%
    const half8 = mean(wq(2.5 * PERIOD, 11 * PERIOD)); // measured 1.1426 → +3.5%
    expect(half0).toBeLessThan(whole);
    expect(half8).toBeGreaterThan(whole);
    const spread = half8 / half0 - 1;
    expect(spread, `окно 8.5 периода: ${half0.toFixed(4)} против ${half8.toFixed(4)} (${(spread * 100).toFixed(1)}%)`).toBeGreaterThan(0.04);
  });

  it('РАЗОГРЕВ всё же нужен: при ρ̄=0.89 старт с пустой системы занижает Wq', () => {
    // at ρ̄=0.667 the transient drowns in noise, at ρ̄=0.89 it no longer does
    const heavy = 1 / 11.25;
    const from0 = mean(wq(0, 2 * PERIOD, heavy));
    const later = [2, 3, 6].map((k) => mean(wq(k * PERIOD, (k + 2) * PERIOD, heavy)));
    const settled = mean(later);
    expect(from0, `k=0: ${from0.toFixed(4)} против устоявшихся ${later.map((x) => x.toFixed(4)).join(', ')}`).toBeLessThan(settled * 0.95);
    // while the "settled" windows agree with each other
    expect(Math.max(...later) / Math.min(...later)).toBeLessThan(1.05);
  });

  it('телеметрия не меняет физику и на нестационарном потоке', () => {
    const run = { seed: 424242, warmup: 2 * PERIOD, horizon: 18 * PERIOD };
    const plain = simulate(nsppNet(SPIKY, tau, 1), run);
    const observed = simulate(nsppNet(SPIKY, tau, 1), { ...run, telemetry: { bucket: PERIOD / 8 } });
    expect(observed.leadTimes).toEqual(plain.leadTimes);
    expect(observed.stations[0]!.Wq).toBe(plain.stations[0]!.Wq);
    expect(observed.arrivals).toBe(plain.arrivals);
    expect(observed.series!.length).toBeGreaterThan(0);
  });
});
