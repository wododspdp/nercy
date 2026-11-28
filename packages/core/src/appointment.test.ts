/**
 * "Arrival by appointment" (private reference case): an item has a PLANNED time T, the actual arrival is
 * A = max(0, T+L), L ~ lateness (may be < 0). The metric is "lateness against the plan" = the moment the
 * `measureAt` step starts/ends − T, per class: p50/p95/mean and shares beyond thresholds (strict:
 * threshold < 0 → share of x < threshold, threshold ≥ 0 → share of x > threshold).
 *
 * The references are INDEPENDENT of the engine: zeros and shifts are scene arithmetic, the queue is the
 * M/M/1 formula Wq = λ/(μ(μ−λ)), and shifting a Poisson stream by iid L gives a Poisson stream again
 * (the displacement theorem), so the formula applies with L ≠ 0 as well.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type AppointmentCfg, type SourceCfg } from './sim.js';
import { sampleShift, validateShiftDist, shiftDistMin, type ShiftDist } from './dist.js';
import { latenessAcrossReps } from './replicate.js';

const H = 1; // the time unit is an hour

/** entry → S (service) → SINK; capacity `servers` */
function net(appt: AppointmentCfg, opts: { servers?: number; svc?: number; ia?: SourceCfg['interarrival'] } = {}): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: opts.ia ?? { kind: 'exponential', mean: 0.5 }, route: 'S', appointment: appt },
      { id: 'S', kind: 'station', servers: opts.servers ?? 100_000, service: { kind: 'deterministic', mean: opts.svc ?? 0.25 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}
const RUN = { seed: 3, warmup: 20, horizon: 2000 };
const det = (x: number): ShiftDist => ({ kind: 'deterministic', mean: x });

describe('распределение-сдвиг (empirical по квантилям)', () => {
  it('обратная функция — линейная интерполяция по точкам [q, x]', () => {
    const d: ShiftDist = { kind: 'empirical', points: [[0, -2], [0.5, 0], [1, 4]] };
    expect(sampleShift(d, () => 0)).toBe(-2);
    expect(sampleShift(d, () => 0.25)).toBe(-1);
    expect(sampleShift(d, () => 0.5)).toBe(0);
    expect(sampleShift(d, () => 0.75)).toBe(2);
    expect(shiftDistMin(d)).toBe(-2);
    expect(shiftDistMin(det(-1.5))).toBe(-1.5);
    expect(shiftDistMin({ kind: 'exponential', mean: 2 })).toBe(0);
  });
  it('битое — громкая ошибка с причиной', () => {
    expect(() => validateShiftDist({ kind: 'empirical', points: [[0.1, 0], [1, 1]] })).toThrow(/q=0/);
    expect(() => validateShiftDist({ kind: 'empirical', points: [[0, 0], [0.9, 1]] })).toThrow(/q=1/);
    expect(() => validateShiftDist({ kind: 'empirical', points: [[0, 0], [0.5, 2], [1, 1]] })).toThrow(/убыва/);
    expect(() => validateShiftDist({ kind: 'empirical', points: [[0, 0], [0.5, 1], [0.5, 2], [1, 3]] })).toThrow(/возраста/);
    expect(() => validateShiftDist({ kind: 'empirical', points: [[0, 0]] })).toThrow(/две/);
    expect(() => validateShiftDist(det(Number.NaN))).toThrow();
    expect(() => validateShiftDist({ kind: 'lognormal', mean: -1, cv: 1 })).toThrow();
  });
});

describe('приход по записи: опоздание к плану', () => {
  it('L ≡ 0, бесконечная мощность: at:start → ровно 0; at:end → ровно время шага', () => {
    const s = simulate(net({ lateness: det(0), measureAt: { station: 'S', at: 'start' } }), RUN).appointment!;
    expect(s).toHaveLength(1);
    expect(s[0]!.id).toBe('SRC');
    expect(s[0]!.n).toBeGreaterThan(3000);
    for (const v of [s[0]!.p50, s[0]!.p95, s[0]!.mean, s[0]!.min, s[0]!.max]) expect(v).toBeCloseTo(0, 9);
    const e = simulate(net({ lateness: det(0), measureAt: { station: 'S', at: 'end' } }), RUN).appointment![0]!;
    for (const v of [e.p50, e.p95, e.min, e.max]) expect(v).toBeCloseTo(0.25, 9);
  });

  it('по умолчанию: шаг входа источника, at:end, пороги [−1, 3, 12]', () => {
    const r = simulate(net({ lateness: det(0) }), RUN).appointment![0]!;
    expect(r.station).toBe('S');
    expect(r.at).toBe('end');
    expect(r.shares.map((x) => x.threshold)).toEqual([-1 * H, 3 * H, 12 * H]);
  });

  it('L = +2 ч детерминированно → p50 = p95 = 2', () => {
    const r = simulate(net({ lateness: det(2), measureAt: { station: 'S', at: 'start' } }), RUN).appointment![0]!;
    expect(r.p50).toBeCloseTo(2, 9);
    expect(r.p95).toBeCloseTo(2, 9);
    expect(r.shares.find((x) => x.threshold === 3)!.share).toBe(0);
  });

  it('граница строгая: L = −1 → доля «раньше плана >1 ч» = 0; L = −1.5 → 1', () => {
    const a = simulate(net({ lateness: det(-1), measureAt: { station: 'S', at: 'start' } }), RUN).appointment![0]!;
    expect(a.p50).toBeCloseTo(-1, 9);
    expect(a.shares.find((x) => x.threshold === -1)!.share).toBe(0);
    const b = simulate(net({ lateness: det(-1.5), measureAt: { station: 'S', at: 'start' } }), RUN).appointment![0]!;
    expect(b.shares.find((x) => x.threshold === -1)!.share).toBe(1);
    expect(b.p95).toBeCloseTo(-1.5, 9);
  });

  it('порог ≥ 0 тоже строгий: L = 3 → доля > 3 = 0; L = 3.01 → 1', () => {
    const a = simulate(net({ lateness: det(3), measureAt: { station: 'S', at: 'start' } }), RUN).appointment![0]!;
    expect(a.shares.find((x) => x.threshold === 3)!.share).toBe(0);
    const b = simulate(net({ lateness: det(3.01), measureAt: { station: 'S', at: 'start' } }), RUN).appointment![0]!;
    expect(b.shares.find((x) => x.threshold === 3)!.share).toBe(1);
  });

  it('приход не раньше 0: план T=1,2,3…, L=−1.5 → первая заявка пришла в 0 (опоздание −1), остальные −1.5', () => {
    const r = simulate(
      net({ lateness: det(-1.5), measureAt: { station: 'S', at: 'start' }, thresholds: [-1.2] }, { ia: { kind: 'deterministic', mean: 1 } }),
      { seed: 1, warmup: 0, horizon: 100.5 },
    ).appointment![0]!;
    // plans 1..102 (plan event at T−1.5 ≤ 100.5) → arrivals 0, 0.5, …, 100.5 — 102 of them
    expect(r.n).toBe(102);
    expect(r.arrived).toBe(102);
    expect(r.max).toBeCloseTo(-1, 9);
    expect(r.min).toBeCloseTo(-1.5, 9);
    expect(r.shares[0]!.share).toBe(101 / 102);
  });

  it('эмпирический сдвиг: доли за порогами сходятся к заданным квантилям', () => {
    // L: P(L < −1) = 0.25, P(L > 3) = 0.125, median 0
    const lat: ShiftDist = { kind: 'empirical', points: [[0, -2], [0.5, 0], [1, 4]] };
    const r = simulate(net({ lateness: lat, measureAt: { station: 'S', at: 'start' }, thresholds: [-1, 3] }), { seed: 5, warmup: 20, horizon: 20_000 }).appointment![0]!;
    expect(r.n).toBeGreaterThan(30_000);
    const se = (p: number): number => Math.sqrt((p * (1 - p)) / r.n);
    expect(Math.abs(r.shares[0]!.share - 0.25)).toBeLessThan(4 * se(0.25));
    expect(Math.abs(r.shares[1]!.share - 0.125)).toBeLessThan(4 * se(0.125));
    expect(Math.abs(r.p50)).toBeLessThan(0.05);
    expect(r.min).toBeGreaterThanOrEqual(-2 - 1e-9);
  });

  it('M/M/1 ρ=0.8: среднее опоздание at:start = E[L] + Wq, Wq = λ/(μ(μ−λ)) = 4 — в 95% ДИ по репликациям', () => {
    const lam = 0.8;
    const mu = 1;
    const wq = lam / (mu * (mu - lam));
    // L uniform on [−0.5, 1.5]: E[L] = 0.5
    const lat: ShiftDist = { kind: 'empirical', points: [[0, -0.5], [1, 1.5]] };
    const cfg: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lam }, route: 'S', appointment: { lateness: lat, measureAt: { station: 'S', at: 'start' } } },
        { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 / mu }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const R = 12;
    const means: number[] = [];
    for (let k = 0; k < R; k++) means.push(simulate(cfg, { seed: 41, replication: k, warmup: 2000, horizon: 40_000 }).appointment![0]!.mean);
    const m = means.reduce((a, b) => a + b, 0) / R;
    const sd = Math.sqrt(means.reduce((a, b) => a + (b - m) ** 2, 0) / (R - 1));
    const half = 2.201 * sd / Math.sqrt(R); // t(0.975, 11)
    expect(Math.abs(m - (0.5 + wq))).toBeLessThan(half);
    expect(half).toBeLessThan(0.6); // the CI is not degenerately wide
  });

  it('по классам: у класса свой сдвиг; результат по id класса в порядке приоритета', () => {
    const cfg: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 0.5 }, route: 'S',
          appointment: { lateness: det(1), measureAt: { station: 'S', at: 'start' } },
          classes: [
            { id: 'приёмка', share: 0.5, priority: 2 },
            { id: 'выдача', share: 0.5, priority: 1, appointment: { lateness: det(-2), measureAt: { station: 'S', at: 'start' } } },
          ] },
        { id: 'S', kind: 'station', servers: 100_000, service: { kind: 'deterministic', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(cfg, RUN).appointment!;
    expect(r.map((x) => x.id)).toEqual(['выдача', 'приёмка']);
    for (const v of [r[0]!.min, r[0]!.max]) expect(v).toBeCloseTo(-2, 9);
    for (const v of [r[1]!.min, r[1]!.max]) expect(v).toBeCloseTo(1, 9);
    const n = r[0]!.n + r[1]!.n;
    expect(Math.abs(r[0]!.n / n - 0.5)).toBeLessThan(0.03);
  });

  it('класс без записи у источника без записи — не измеряется (поля по нему нет)', () => {
    const cfg: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 0.5 }, route: 'S',
          classes: [
            { id: 'a', share: 0.5, priority: 1, appointment: { lateness: det(0.5), measureAt: { station: 'S', at: 'start' } } },
            { id: 'b', share: 0.5, priority: 2 },
          ] },
        { id: 'S', kind: 'station', servers: 100_000, service: { kind: 'deterministic', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(cfg, RUN);
    expect(r.appointment!.map((x) => x.id)).toEqual(['a']);
    expect(r.appointment![0]!.p50).toBeCloseTo(0.5, 9);
  });

  it('шаг замера не первый: опоздание = путь до него (S1 0.25 → S2 начало = 0.25; конец S2 = 0.25 + 0.5)', () => {
    const two = (at: 'start' | 'end'): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 0.5 }, route: 'S1', appointment: { lateness: det(0), measureAt: { station: 'S2', at } } },
        { id: 'S1', kind: 'station', servers: 100_000, service: { kind: 'deterministic', mean: 0.25 }, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', kind: 'station', servers: 100_000, service: { kind: 'deterministic', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    });
    const s = simulate(two('start'), RUN).appointment![0]!;
    for (const v of [s.min, s.max]) expect(v).toBeCloseTo(0.25, 9);
    const e = simulate(two('end'), RUN).appointment![0]!;
    for (const v of [e.min, e.max]) expect(v).toBeCloseTo(0.75, 9);
  });

  it('окно: замеры до прогрева не считаются; arrived — вошедшие за окно', () => {
    // a plan every 1 h from T=1, L=0, measured at:start → in the window [10.5, 100.5] measurements at 11..100 → 90 of them
    const r = simulate(
      net({ lateness: det(0), measureAt: { station: 'S', at: 'start' } }, { ia: { kind: 'deterministic', mean: 1 } }),
      { seed: 1, warmup: 10.5, horizon: 100.5 },
    ).appointment![0]!;
    expect(r.n).toBe(90);
    expect(r.arrived).toBe(90);
  });

  it('порог 0 — «позже плана вообще» (x > 0): L = −0.5 → 0; L = +0.5 → 1', () => {
    const a = simulate(net({ lateness: det(-0.5), measureAt: { station: 'S', at: 'start' }, thresholds: [0] }), RUN).appointment![0]!;
    expect(a.shares[0]!.share).toBe(0);
    const b = simulate(net({ lateness: det(0.5), measureAt: { station: 'S', at: 'start' }, thresholds: [0] }), RUN).appointment![0]!;
    expect(b.shares[0]!.share).toBe(1);
  });

  it('повторный визит на шаг (петля) — меряется только первый', () => {
    const cfg: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 0.5 }, route: 'S', appointment: { lateness: det(0), measureAt: { station: 'S', at: 'end' } } },
        { id: 'S', kind: 'station', servers: 100_000, service: { kind: 'deterministic', mean: 0.25 }, out: [{ to: 'S', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(cfg, RUN).appointment![0]!;
    for (const v of [r.min, r.max]) expect(v).toBeCloseTo(0.25, 9);
  });

  it('детерминизм: тот же seed — те же числа', () => {
    const c = net({ lateness: { kind: 'empirical', points: [[0, -1], [0.5, 1], [1, 6]] } }, { servers: 1, svc: 0.4 });
    expect(JSON.stringify(simulate(c, RUN))).toBe(JSON.stringify(simulate(c, RUN)));
  });

  it('битая настройка — громкий отказ движка с причиной', () => {
    expect(() => simulate(net({ lateness: det(0), measureAt: { station: 'НЕТ', at: 'start' } }), RUN)).toThrow(/НЕТ/);
    expect(() => simulate(net({ lateness: det(0), measureAt: { station: 'S', at: 'mid' as 'start' } }), RUN)).toThrow(/at/);
    expect(() => simulate(net({ lateness: det(0), thresholds: [Number.NaN] }), RUN)).toThrow(/порог/);
    expect(() => simulate(net({ lateness: { kind: 'empirical', points: [[0, 1], [0.5, 0], [1, 2]] } }), RUN)).toThrow(/убыва/);
  });

  it('агрегация по репликациям: среднее p50/p95/долей, n — среднее на реплику', () => {
    const c = net({ lateness: { kind: 'empirical', points: [[0, -1], [1, 5]] }, measureAt: { station: 'S', at: 'start' } });
    const reps = [0, 1, 2].map((k) => simulate(c, { ...RUN, replication: k }));
    const agg = latenessAcrossReps(reps)!;
    const one = reps.map((r) => r.appointment![0]!);
    expect(agg[0]!.id).toBe('SRC');
    expect(agg[0]!.p50).toBeCloseTo((one[0]!.p50 + one[1]!.p50 + one[2]!.p50) / 3, 12);
    expect(agg[0]!.n).toBeCloseTo((one[0]!.n + one[1]!.n + one[2]!.n) / 3, 12);
    expect(agg[0]!.shares[1]!.share).toBeCloseTo((one[0]!.shares[1]!.share + one[1]!.shares[1]!.share + one[2]!.shares[1]!.share) / 3, 12);
    expect(latenessAcrossReps([simulate(net({ lateness: det(0) }), RUN)].map(({ appointment: _a, ...r }) => r))).toBeUndefined();
  });
});

describe('приход по записи: стыки с механиками', () => {
  /** classes + patience + rope + λ(t) profile — everything an arrival passes through */
  const base = (appt?: AppointmentCfg): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', route: 'A',
        interarrival: { kind: 'nspp', profile: { kind: 'piecewise', steps: [{ until: 8, rate: 0.6 }, { until: 16, rate: 1.1 }, { until: 24, rate: 0.3 }], after: 'repeat' } },
        patience: { kind: 'exponential', mean: 6 },
        classes: [{ id: 'срочно', share: 0.3, priority: 1 }, { id: 'обычно', share: 0.7, priority: 2 }],
        ...(appt !== undefined ? { appointment: appt } : {}) },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.9 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    rules: [{ id: 'r', when: { kind: 'queue', station: 'A', above: 4, below: 2 }, then: { kind: 'hold', source: 'SRC' } }],
  });
  const RUN2 = { seed: 9, warmup: 48, horizon: 2400 };

  it('L ≡ 0: те же приходы, классы, терпение и время прохода, что у сети без записи (поток «arr» не сдвинут)', () => {
    const off = simulate(base(), RUN2);
    const on = simulate(base({ lateness: det(0), measureAt: { station: 'A', at: 'start' } }), RUN2);
    expect(on.arrivals).toBe(off.arrivals);
    expect(on.abandoned).toBe(off.abandoned);
    expect(on.hold).toEqual(off.hold);
    expect(on.leadTimes.length).toBe(off.leadTimes.length);
    on.leadTimes.forEach((x, i) => expect(x).toBeCloseTo(off.leadTimes[i]!, 9));
    // the rope was holding → lateness at:start = waiting outside the system + in the queue ≥ 0, and sometimes > 0
    const g = on.appointment!;
    expect(g.map((x) => x.id)).toEqual(['срочно', 'обычно']);
    expect(on.hold![0]!.held).toBeGreaterThan(0);
    for (const x of g) expect(x.min).toBeGreaterThanOrEqual(-1e-9);
    expect(g[1]!.max).toBeGreaterThan(1);
    // the denominators are named: arrived by appointment = all that entered within the window; measured ≤ entered + those started before the window
    expect(g[0]!.arrived + g[1]!.arrived).toBe(on.arrivals);
  });

  it('придержанная верёвкой заявка сохраняет план: опоздание = (начало) − T, а не − момент прихода', () => {
    // L = −0.5: without the plan kept during the hold, lateness would never be below −0.5 → checks the lower bound
    const on = simulate(base({ lateness: det(-0.5), measureAt: { station: 'A', at: 'start' } }), RUN2);
    for (const x of on.appointment!) expect(x.min).toBeCloseTo(-0.5, 9);
    expect(on.hold![0]!.held).toBeGreaterThan(0);
  });
});
