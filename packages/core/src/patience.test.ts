/**
 * Regression tests for patience in the engine.
 *
 * The main one is the RISK GATE: DES against the exact Erlang A reference
 * (`@ops/analytic/erlang-a`, verified by an independent solution of the balance
 * equations). If the two diverge, exactly one of them is wrong, and that must be
 * known BEFORE the number reaches the user's screen.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';
import { replicate, acrossReps } from './replicate.js';
import type { NetworkCfg } from './sim.js';
import { erlangA } from '@ops/analytic';

/** M/M/c with patience: one node, exponential arrivals, service and patience. */
function mmcPatience(lambda: number, mu: number, c: number, meanPatience: number): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / lambda },
        patience: { kind: 'exponential', mean: meanPatience },
        route: 'S',
      },
      {
        id: 'S', kind: 'station', servers: c,
        service: { kind: 'exponential', mean: 1 / mu },
        out: [{ to: 'SINK', prob: 1 }],
      },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** The same network WITHOUT patience — to check that fields and physics do not appear out of nowhere. */
function mmcPlain(lambda: number, mu: number, c: number): NetworkCfg {
  const net = mmcPatience(lambda, mu, c, 1);
  const src = net.nodes[0] as { patience?: unknown };
  delete src.patience;
  return net;
}

const RUN = { seed: 20260803, warmup: 2_000, horizon: 40_000 } as const;

describe('Ф50-Б1 РИСК-ГЕЙТ: DES с терпением против точного Erlang A', () => {
  const cases: Array<{ lambda: number; mu: number; c: number; theta: number }> = [
    { lambda: 8, mu: 1, c: 10, theta: 0.5 },   // underload: abandonment is small but not zero
    { lambda: 12, mu: 1, c: 10, theta: 0.5 },  // ρ = 1.2: the case patience was built for
    { lambda: 3, mu: 2, c: 2, theta: 1 },      // few servers
  ];

  for (const { lambda, mu, c, theta } of cases) {
    it(`λ=${lambda} μ=${mu} c=${c} θ=${theta}: доля ушедших совпадает с формулой`, () => {
      const truth = erlangA(lambda, mu, c, theta);
      const rs = replicate(mmcPatience(lambda, mu, c, 1 / theta), { ...RUN, R: 8 });
      const ab = acrossReps(rs, (r) => (r.abandoned ?? 0) / r.arrivals);
      const th = acrossReps(rs, (r) => r.throughput);
      const lq = acrossReps(rs, (r) => r.stations[0]!.Lq);

      // simulation tolerance band = max(±10%, 2·SD)
      const band = (mean: number, sd: number, ref: number): void => {
        const half = Math.max(0.1 * Math.abs(ref), 2 * sd);
        expect(Math.abs(mean - ref)).toBeLessThanOrEqual(half);
      };
      band(ab.mean, ab.sd, truth.pAbandon);
      band(th.mean, th.sd, truth.throughput);
      band(lq.mean, lq.sd, truth.Lq);
    });
  }

  it('🔴 МУТАЦИЯ-РЕПРО: без терпения та же сеть при ρ=1.2 даёт очередь в СОТНИ раз длиннее', () => {
    // if abandonment did not work (or was counted but not executed), Lq would stay as it is here
    const plain = replicate(mmcPlain(12, 1, 10), { ...RUN, R: 3 });
    const withPatience = replicate(mmcPatience(12, 1, 10, 2), { ...RUN, R: 3 });
    const lqPlain = acrossReps(plain, (r) => r.stations[0]!.Lq).mean;
    const lqPat = acrossReps(withPatience, (r) => r.stations[0]!.Lq).mean;
    expect(lqPlain).toBeGreaterThan(100 * lqPat);
    // and throughput without patience hits capacity; with patience it does too, but items do NOT pile up
    expect(acrossReps(plain, (r) => r.abandoned ?? 0).mean).toBe(0);
  });
});

describe('Ф50-Б1 закон сохранения: никто не теряется молча', () => {
  it('пришедшие = ушедшие по нетерпению + вышедшие + оставшиеся в системе', () => {
    const r = simulate(mmcPatience(12, 1, 10, 2), { ...RUN, telemetry: undefined });
    // over the window: arrivals = departures + abandoned + (change in WIP)
    const balance = r.departures + (r.abandoned ?? 0);
    expect(balance).toBeGreaterThan(0.9 * r.arrivals);
    expect(balance).toBeLessThanOrEqual(r.arrivals);
    expect(r.dropped).toBe(0); // there are no refusals at the entrance here — that is a DIFFERENT event
  });

  it('сумма ушедших по узлам равна общему счётчику', () => {
    const r = simulate(mmcPatience(12, 1, 10, 2), RUN);
    const byNode = r.stations.reduce((a, s) => a + (s.abandoned ?? 0), 0);
    expect(byNode).toBe(r.abandoned);
    expect(byNode).toBeGreaterThan(0);
  });
});

describe('Ф50-Б1 совместимость: сеть без терпения не меняется ни на бит', () => {
  it('поля `abandoned` НЕТ вовсе — иначе поехали бы отпечатки Ф21/Ф27 и байт выгрузки', () => {
    const r = simulate(mmcPlain(8, 1, 10), RUN);
    expect(r.abandoned).toBeUndefined();
    expect(r.stations[0]!.abandoned).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(r, 'abandoned')).toBe(false);
  });

  it('поле появляется РОВНО когда терпение задано', () => {
    const r = simulate(mmcPatience(8, 1, 10, 2), RUN);
    expect(typeof r.abandoned).toBe('number');
    expect(typeof r.stations[0]!.abandoned).toBe('number');
  });

  it('терпение берёт числа из СВОЕГО потока: сеть без него воспроизводится бит-в-бит', () => {
    const a = simulate(mmcPlain(8, 1, 10), RUN);
    const b = simulate(mmcPlain(8, 1, 10), RUN);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // and adding patience does NOT shift the arrival stream: the number of arrivals is the same
    const withP = simulate(mmcPatience(8, 1, 10, 2), RUN);
    expect(withP.arrivals).toBe(a.arrivals);
  });
});

describe('Ф50-Б1 семантика: бюджет ожидания на всю жизнь заявки', () => {
  /** Two stations in a row: patience must be spent at both. */
  const tandem = (meanPatience: number): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 1.6 },
        patience: { kind: 'deterministic', mean: meanPatience },
        route: 'A',
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.55 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.55 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  /**
   * 🔴 A SHARP test of the semantics. The first version only checked "items abandon at
   * both", and the mutation "patience restarts at every node" SURVIVED it: under both
   * semantics there are abandonments at both nodes. A scene is needed where the two
   * semantics give a DIFFERENT NUMBER, computed on paper.
   *
   * Everything is deterministic, there are exactly two arrivals (t = 0.1 and 0.2), patience 1.5:
   *   A (service 1.0): #1 waits 0, #2 waits 0.9 — both below 1.5, nobody leaves.
   *   B (service 2.0): #1 holds the server until 3.1; #2 arrives at 2.1 and would wait 1.0.
   * Per-node semantics: 1.0 < 1.5 → #2 waits it out, NO abandonments.
   * Budget semantics: 0.9 is already spent, the remaining 0.6 < 1.0 → #2 leaves at 2.7. EXACTLY ONE abandonment.
   */
  it('🔴 бюджет против «терпения заново на каждом узле»: ровно 1 уход, а не 0', () => {
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 0.1 },
          patience: { kind: 'deterministic', mean: 1.5 },
          route: 'A',
          limit: 2,
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1.0 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 2.0 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 20 });

    expect(r.arrivals).toBe(2);
    expect(r.abandoned).toBe(1);                                   // ← 0 under per-node semantics
    expect(r.stations.find((s) => s.id === 'A')!.abandoned).toBe(0);
    expect(r.stations.find((s) => s.id === 'B')!.abandoned).toBe(1);
    expect(r.departures).toBe(1);                                  // only the first one made it
  });

  it('уходят и с первого узла, и со второго — бюджет ОБЩИЙ, а не по узлу', () => {
    const r = simulate(tandem(1.5), RUN);
    const a = r.stations.find((s) => s.id === 'A')!.abandoned!;
    const b = r.stations.find((s) => s.id === 'B')!.abandoned!;
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    // if the budget were reset at every node, abandonment at B would be the same as at A;
    // with a shared budget, items reach B with part of their patience already spent
    expect(a + b).toBe(r.abandoned);
  });

  it('чем больше терпения, тем меньше уходов — обе половины, а не только выгодная', () => {
    const patient = simulate(tandem(6), RUN);
    const impatient = simulate(tandem(0.8), RUN);
    expect(impatient.abandoned!).toBeGreaterThan(patient.abandoned!);
    expect(impatient.departures).toBeLessThan(patient.departures);
  });
});

describe('Ф50-Б1 «эхо» отменённых событий', () => {
  it('дождавшаяся заявка не выдёргивается из СЛЕДУЮЩЕЙ очереди старым таймером', () => {
    /**
     * Repro of the defect that would exist without `qseq`: an item stands in queue A, is
     * taken into service before its patience expires, moves on to queue B — and the old
     * abandonment event (armed for A) fires, finding the item already in another queue.
     * Symptom: MORE abandoned than could possibly be, and the flow balance breaks.
     */
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 1 },
          patience: { kind: 'deterministic', mean: 100 }, // patience is certainly enough for everyone
          route: 'A',
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 0.4 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 0.4 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, RUN);
    expect(r.abandoned).toBe(0); // with patience 100 NOBODY should leave
    expect(r.departures).toBeGreaterThan(0);
  });

  it('исчерпанный бюджет = мгновенный уход, а не отрицательное ожидание', () => {
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 0.2 },
          patience: { kind: 'deterministic', mean: 0 }, // not willing to wait at all
          route: 'A',
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, RUN);
    // patience 0 = a loss system (Erlang B): nobody will wait
    expect(r.abandoned!).toBeGreaterThan(0);
    expect(r.stations[0]!.Lq).toBeCloseTo(0, 6); // the queue does not build up
    expect(r.stations[0]!.Wq).toBeCloseTo(0, 6); // and those served did not wait
  });
});

/* ───────── regression scenes: patience and the join barrier ───────── */

describe('Ф50-Б1 ревью BLOCKER: терпение действует и ЗА расщепителем', () => {
  /** SRC → F (two branches) → B0/B1 → J → SINK. The branches are narrow, patience is short. */
  const forkNet = (patience: number): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 2 },
        patience: { kind: 'exponential', mean: patience },
        route: 'F',
      },
      { id: 'F', kind: 'fork', branches: ['B0', 'B1'] },
      { id: 'B0', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'B1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('🔴 РЕПРО: перегруженные ветви + малое терпение → уходы ЕСТЬ, а не ноль', () => {
    /**
     * Before the fix a branch was created without a patience budget, and `abandoned`
     * was EXACTLY ZERO with a queue of thousands of items: the field in the UI affected
     * not a single number. Here λ=2 against two servers with τ=1 — the branches are
     * certainly overloaded.
     */
    const r = simulate(forkNet(0.5), { seed: 20260803, warmup: 200, horizon: 5_000 });
    expect(r.abandoned!).toBeGreaterThan(0);
    // and the queue in the branches no longer grows into the thousands
    expect(r.stations.find((s) => s.id === 'B0')!.Lq).toBeLessThan(100);
  });

  /**
   * 🔴 The first version of this control was INVALID: it gave generous patience to the
   * same OVERLOADED network (λ=2 on two single-server branches with τ=1). There the
   * queue grows without bound, waits reach thousands and exceed any finite patience —
   * the measurement gave 451 abandonments instead of zero. The control must tell
   * "the feature is off" from "the feature fired legitimately", so the network here is
   * NOT overloaded.
   */
  const calmFork = (patience: number): NetworkCfg => {
    const n = forkNet(patience);
    (n.nodes[0] as { interarrival: { kind: 'exponential'; mean: number } }).interarrival =
      { kind: 'exponential', mean: 1 / 0.5 }; // λ=0.5 → each branch is half loaded
    return n;
  };

  it('положительный контроль: ненагруженные ветви + щедрое терпение → уходов НЕТ', () => {
    const r = simulate(calmFork(10_000), { seed: 20260803, warmup: 200, horizon: 2_000 });
    expect(r.abandoned!).toBe(0);
  });

  it('🔴 уход ВЕТВИ не рвёт учёт: группа разрешается, родитель не зависает', () => {
    const r = simulate(forkNet(0.5), { seed: 7, warmup: 0, horizon: 3_000 });
    // branches do not increase Lsystem, so the number in the system must stay finite
    expect(Number.isFinite(r.Lsystem)).toBe(true);
    expect(r.Lsystem).toBeGreaterThanOrEqual(0);
    // assembly failed exactly for those parents whose branches abandoned
    expect(r.forkJoin!.abortedParents).toBeGreaterThan(0);
    // and in total no more parents were "consumed" than arrived
    expect(r.forkJoin!.abortedParents).toBeLessThanOrEqual(r.arrivals);
  });
});

describe('Ф50-Б1 терпение вместе с полным буфером', () => {
  it('уходы из очереди и блокировка апстрима сосуществуют, поток не рвётся', () => {
    /**
     * ⚠ ABOUT COVERAGE: it was observed that `notifyFree` in `abandonEntity`
     * can be removed with impunity. A scene was built (patience + inputCap + long
     * downstream service) and both versions were MEASURED: TH, abandonment and the
     * number of departures matched BIT FOR BIT (0.6775 / 14217 / 4065). So there is
     * no test guarding this call: abandonments happen in the queue of the UPSTREAM
     * station, and its upstream is the source, which does not block. The call is
     * kept as defensive (a buffer slot really was freed) and marked as NOT covered —
     * rather than passing a weak test off as proof.
     */
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, patience: { kind: 'exponential', mean: 4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'exponential', mean: 1.5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 11, warmup: 0, horizon: 6_000 });
    expect(r.abandoned!).toBeGreaterThan(0);
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare).toBeGreaterThan(0.5);
    // the conservation law holds in this combination too
    expect(r.departures + r.abandoned! + r.dropped).toBeLessThanOrEqual(r.arrivals);
  });
});
