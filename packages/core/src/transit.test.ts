/**
 * DELAY NODE (transit).
 *
 * The reference is EXTERNAL and exact: M/G/∞. The mean number in transit = λ·E[S] (Little's law with
 * infinite servers), and with Poisson input the number in transit is POISSON distributed —
 * the variance equals the mean (Takács' theorem). These are two INDEPENDENT
 * routes: the first checks the first moment, the second — the second, and both cannot be
 * fitted by a single error.
 *
 * A lesson that is verified here as well: A TRANSIT DOES NOT CREATE A QUEUE. Adding
 * a transit shifts the lead time by exactly the travel time and does NOT touch station
 * utilization — unlike a station, where the same time would create both a queue and a
 * bottleneck.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';
import { mgInfinity } from '@ops/analytic';

const RUN = { seed: 20260811, warmup: 2_000, horizon: 60_000 };

/** SRC → TRANSIT → SINK: pure M/G/∞, no stations nearby. */
function transitOnly(lambda: number, time: NetworkCfg['nodes'][number] extends never ? never : {
  kind: 'exponential' | 'deterministic' | 'lognormal'; mean: number; cv?: number;
}): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'T' },
      { id: 'T', kind: 'transit', time: time as never, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

describe('Ф53: среднее число в пути сходится с λ·E[S]', () => {
  /* Three DIFFERENT time shapes with the same mean: for M/G/∞ the answer does not
     depend on the shape at all, and this is its most verifiable property. */
  const cases: Array<[string, number, { kind: 'exponential' | 'deterministic' | 'lognormal'; mean: number; cv?: number }]> = [
    ['экспоненциальное', 0.8, { kind: 'exponential', mean: 5 }],
    ['детерминированное', 0.8, { kind: 'deterministic', mean: 5 }],
    ['лог-нормальное cv=2', 0.8, { kind: 'lognormal', mean: 5, cv: 2 }],
    ['длинное плечо', 2.0, { kind: 'exponential', mean: 12 }],
  ];

  for (const [name, lambda, time] of cases) {
    it(`${name}: L = λ·E[S] в полосе ±10 % (Прил.E)`, () => {
      const r = simulate(transitOnly(lambda, time), RUN);
      const t = r.transits![0]!;
      const ref = mgInfinity(lambda, time.mean);
      expect(t.inTransitMean).toBeGreaterThan(ref.L * 0.9);
      expect(t.inTransitMean).toBeLessThan(ref.L * 1.1);
      // and the actual travel time is the configured mean measured, not the config echoed back
      expect(t.meanTime).toBeGreaterThan(time.mean * 0.9);
      expect(t.meanTime).toBeLessThan(time.mean * 1.1);
    });
  }

  it('🔴 ФОРМА времени на среднее число в пути НЕ влияет — свойство M/G/∞', () => {
    const det = simulate(transitOnly(0.8, { kind: 'deterministic', mean: 5 }), RUN).transits![0]!;
    const hi = simulate(transitOnly(0.8, { kind: 'lognormal', mean: 5, cv: 2 }), RUN).transits![0]!;
    // spread ×2 versus zero — yet the number in transit is the same
    expect(Math.abs(det.inTransitMean - hi.inTransitMean) / det.inTransitMean).toBeLessThan(0.1);
  });
});

describe('🔴 Ф53: ВТОРОЙ независимый маршрут — дисперсия пуассоновская', () => {
  it('Var[N] ≈ E[N] (теорема Такача), а не что попало', () => {
    const r = simulate(transitOnly(0.8, { kind: 'exponential', mean: 5 }), RUN);
    const t = r.transits![0]!;
    const ratio = t.inTransitVar / t.inTransitMean;
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.15);
  });

  it('и при ДЕТЕРМИНИРОВАННОМ времени тоже — форма не меняет и второй момент', () => {
    const r = simulate(transitOnly(0.8, { kind: 'deterministic', mean: 5 }), RUN);
    const t = r.transits![0]!;
    const ratio = t.inTransitVar / t.inTransitMean;
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.15);
  });

  it('сцена не вырождена: дисперсия не ноль и не равна среднему тождественно', () => {
    const r = simulate(transitOnly(0.8, { kind: 'exponential', mean: 5 }), RUN);
    const t = r.transits![0]!;
    expect(t.inTransitVar).toBeGreaterThan(0);
    expect(t.inTransitVar).not.toBe(t.inTransitMean); // this is a MEASUREMENT, not a substitution
  });
});

describe('🔴 Ф53: ДОРОГА НЕ СОЗДАЁТ ОЧЕРЕДИ — главный урок фазы', () => {
  const base: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  /** The same network, but between the station and the sink there is a transit of exactly 5 time units. */
  const withTransit: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'T', prob: 1 }] },
      { id: 'T', kind: 'transit', time: { kind: 'deterministic', mean: 5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('загрузка станции НЕ меняется от добавления дороги', () => {
    const a = simulate(base, RUN).stations.find((s) => s.id === 'A')!;
    const b = simulate(withTransit, RUN).stations.find((s) => s.id === 'A')!;
    expect(b.rho).toBeCloseTo(a.rho, 10);
    expect(b.Lq).toBeCloseTo(a.Lq, 10);
    expect(b.Wq).toBeCloseTo(a.Wq, 10);
  });

  it('🔴 а время прохода сдвигается на детерминированное плечо', () => {
    const a = simulate(base, RUN);
    const b = simulate(withTransit, RUN);
    /* ⚠ The shift of EVERY item is exactly 5, but of the MEAN — only almost: the sets of
       completed items differ. An item that reached the sink 3 units before the
       horizon is still in transit in the second run and is not in the mean. Measured
       discrepancy: 0.0012 at a shift of 5 (0.02 %). Requiring exact equality here
       would mean requiring that the window has no end. */
    for (const d of [b.leadMean - a.leadMean, b.leadP50 - a.leadP50, b.leadP95 - a.leadP95]) {
      expect(Math.abs(d - 5)).toBeLessThan(0.05);
    }
  });

  it('🔴 ТА ЖЕ задержка СТАНЦИЕЙ — это уже очередь и узкое место', () => {
    /* The contrast this node exists for: replace the transit with a station of the same
       time — and you get ρ, a queue and a shift that the transit does not have. */
    const asStation: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'T', prob: 1 }] },
        { id: 'T', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(asStation, RUN);
    const tr = simulate(withTransit, RUN);
    const stT = st.stations.find((s) => s.id === 'T')!;
    /* A station with τ=5 at λ=0.8 is overloaded: nominally ρ=4, but the MEASURED
       utilization is capped at 1 — a server cannot be busy more than all the
       time. The sign of overload here is not ρ but a queue growing without bound. */
    expect(stT.rho).toBeCloseTo(1, 2);
    expect(stT.Lq).toBeGreaterThan(100);
    // while a transit with the same time accumulates nothing: in transit ≈ λ·E[S] = 4
    expect(tr.transits![0]!.inTransitMean).toBeLessThan(6);
    // and the lead time differs by orders of magnitude — that is the price of a modelling error
    expect(st.leadMean).toBeGreaterThan(tr.leadMean * 10);
  });
});

describe('🔴 Ф53: хвост окна не теряется — сцена, где он решает', () => {
  /* The mutation "do not advance the integrals to the horizon" SURVIVED the first version of the suite:
     on a window of 58 000 the lost tail is negligible. Here the scene is DETERMINISTIC and
     short, and the answer is computed by hand — then the loss of the tail shows at once.

     Arrivals exactly every 50, the travel time is huge (nobody leaves):
     N(t) = 0 on [0,50), 1 on [50,100), 2 on [100,120).
     ∫N dt = 50·1 + 20·2 = 90, window 120 → the mean is EXACTLY 0.75.
     The last event is the arrival at t=100; without advancing, the tail [100,120] is lost
     and the mean drops to 50/120 = 0.4167. */
  it('среднее в пути = 0.75 на сцене, посчитанной руками', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 50 }, route: 'T' },
        { id: 'T', kind: 'transit', time: { kind: 'deterministic', mean: 1e9 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 120 });
    const t = r.transits![0]!;
    expect(t.entered).toBe(2);        // the scene is exactly as described
    expect(t.exited).toBe(0);         // nobody arrived — the whole contribution comes from the tail
    expect(t.inTransitMean).toBeCloseTo(0.75, 9);
  });
});

describe('Ф53: границы, названные вслух', () => {
  it('сеть БЕЗ транзита не получает поля вовсе — отпечатки прежних сетей целы', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, RUN);
    expect(r.transits).toBeUndefined();
  });

  it('поток заявок сохраняется: вошло в дорогу ≈ вышло (± то, что в пути на горизонте)', () => {
    const r = simulate(transitOnly(0.8, { kind: 'exponential', mean: 5 }), RUN);
    const t = r.transits![0]!;
    expect(t.entered).toBeGreaterThan(1_000); // the scene is not degenerate
    expect(t.entered - t.exited).toBeLessThan(t.entered * 0.02);
  });

  it('🔴 ожидание НА РАЗГРУЗКЕ считается отдельно от «в пути»', () => {
    /* A finite buffer behind the transit: those that arrived wait to be accepted. This waiting is real, but
       has nothing to do with the transit — otherwise the buffer would silently attribute a queue to it. */
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.9 }, route: 'T' },
        { id: 'T', kind: 'transit', time: { kind: 'exponential', mean: 2 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 2 }, inputCap: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const t = simulate(net, RUN).transits![0]!;
    expect(t.blockedMean).toBeGreaterThan(0);              // the scene is not degenerate
    // in transit — still about λ_passed·E[S], not "in transit + stuck"
    expect(t.inTransitMean).toBeGreaterThan(0);
    expect(t.inTransitMean).toBeLessThan(3);
  });
});
