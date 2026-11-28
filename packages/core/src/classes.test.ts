/**
 * Regression tests for item classes and priorities.
 *
 * The lesson: **priority does not create capacity**. It redistributes waiting,
 * and the total being redistributed is fixed. Verified by three independent
 * routes:
 *
 *  1. equivalence — a single class runs exactly like a network with no classes;
 *  2. Cobham against the MEASUREMENT — the formula and the engine agree;
 *  3. the CONSERVATION LAW on the measurement — Σ ρ_k·Wq_k does not change when
 *     priorities are permuted, although each class's wait changes a lot.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type NodeCfg, type RunCfg } from './sim.js';
import { cobhamWq, conservationCheck, type PriorityClass } from '@ops/analytic';

const LONG: RunCfg = { seed: 5150, warmup: 5000, horizon: 105000 };

/**
 * One station, two classes. λ=0.8, τ=1 (ρ=0.8): VIP is a quarter of the flow.
 * `swap` exchanges the priorities — this is the "permutation" the conservation
 * law must survive.
 */
function twoClasses(swap = false): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.8 },
        route: 'A',
        classes: [
          { id: 'vip', share: 0.25, priority: swap ? 2 : 1 },
          { id: 'обычный', share: 0.75, priority: swap ? 1 : 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** The same classes for the analytic side: class λ = share × source λ. */
const ANALYTIC: PriorityClass[] = [
  { id: 'vip', lambda: 0.8 * 0.25, meanService: 1, priority: 1 },
  { id: 'обычный', lambda: 0.8 * 0.75, meanService: 1, priority: 2 },
];

describe('Ф50-Б6 эквивалентность: один класс ≡ сеть без классов', () => {
  it('единственный класс не меняет НИЧЕГО — метрики совпадают точно', () => {
    const plain: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const withOne: NetworkCfg = JSON.parse(JSON.stringify(plain)) as NetworkCfg;
    (withOne.nodes[0] as { classes?: unknown }).classes = [{ id: 'все', share: 1, priority: 1 }];
    const a = simulate(plain, LONG);
    const b = simulate(withOne, LONG);
    expect(b.stations[0]!.Wq).toBe(a.stations[0]!.Wq);
    expect(b.leadTimes).toEqual(a.leadTimes);
  });

  it('поля классов НЕ появляются у сети без классов (условность)', () => {
    const plain = twoClasses();
    delete (plain.nodes[0] as { classes?: unknown }).classes;
    expect(simulate(plain, LONG).stations[0]!.byClass).toBeUndefined();
  });
});

describe('Ф50-Б6 приоритет ПЕРЕКЛАДЫВАЕТ ожидание', () => {
  it('важный класс ждёт меньше, неважный — БОЛЬШЕ (обе части, а не выгодная)', () => {
    const r = simulate(twoClasses(), LONG).stations[0]!;
    const vip = r.byClass!.find((c) => c.id === 'vip')!;
    const ord = r.byClass!.find((c) => c.id === 'обычный')!;
    expect(vip.Wq).toBeLessThan(r.Wq);      // the important class does better than average
    expect(ord.Wq).toBeGreaterThan(r.Wq);   // the rest do WORSE — the price is stated
    /*
     * The difference is stated as a NUMBER, not "below average": Cobham's formula
     * gives 1.0 versus 5.0, i.e. fivefold. Without this the test would also pass
     * with a shared FIFO queue, where class waits are almost equal.
     */
    expect(ord.Wq / vip.Wq).toBeGreaterThan(3);
    expect(vip.served).toBeGreaterThan(1000);
    expect(ord.served).toBeGreaterThan(3000);
  });

  it('перестановка приоритетов МЕНЯЕТ ожидание каждого класса', () => {
    const direct = simulate(twoClasses(false), LONG).stations[0]!.byClass!;
    const swapped = simulate(twoClasses(true), LONG).stations[0]!.byClass!;
    const vipD = direct.find((c) => c.id === 'vip')!.Wq;
    const vipS = swapped.find((c) => c.id === 'vip')!.Wq;
    expect(vipS).toBeGreaterThan(vipD * 1.5);   // a VIP that became unimportant waits longer
  });

  /**
   * THE MAIN TEST — Kleinrock's conservation law ON THE MEASUREMENT.
   *
   * The right-hand side is computed from residual work and knows nothing about
   * the discipline; the left-hand side — from the engine's MEASURED waits. Their
   * agreement proves both the correctness of the priority queue and the lesson
   * itself: priority redistributes waiting, it does not create capacity.
   */
  it('Σ ρ_k·Wq_k НЕ меняется от перестановки приоритетов (невязка < 5%)', () => {
    for (const swap of [false, true]) {
      const st = simulate(twoClasses(swap), LONG).stations[0]!;
      const wq: Record<string, number> = {};
      for (const c of st.byClass!) wq[c.id] = c.Wq;
      const check = conservationCheck(ANALYTIC, wq);
      expect(check.applicable).toBe(true);
      expect(check.gap, `swap=${swap}: Σ=${check.weighted.toFixed(3)} против ${check.invariant.toFixed(3)}`)
        .toBeLessThan(0.05);
    }
  });

  it('и на ТРЁХ классах с разным временем обслуживания — тоже', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.75 },
          route: 'A',
          classes: [
            { id: 'A', share: 0.2, priority: 1, service: { kind: 'exponential', mean: 0.5 } },
            { id: 'B', share: 0.3, priority: 2 },
            { id: 'C', share: 0.5, priority: 3, service: { kind: 'exponential', mean: 1.2 } },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, LONG).stations[0]!;
    const cls: PriorityClass[] = [
      { id: 'A', lambda: 0.75 * 0.2, meanService: 0.5, priority: 1 },
      { id: 'B', lambda: 0.75 * 0.3, meanService: 1, priority: 2 },
      { id: 'C', lambda: 0.75 * 0.5, meanService: 1.2, priority: 3 },
    ];
    const wq: Record<string, number> = {};
    for (const c of st.byClass!) wq[c.id] = c.Wq;
    expect(conservationCheck(cls, wq).gap).toBeLessThan(0.08);
    // and the order of the waits matches the priorities
    expect(wq['A']!).toBeLessThan(wq['B']!);
    expect(wq['B']!).toBeLessThan(wq['C']!);
  });

  /**
   * A class's OWN service time is really applied.
   *
   * Checked through UTILIZATION, not waiting: waiting also changes with
   * priority, so the mutation "ignore the class's service" slipped through. Here
   * the class τ values are chosen so that the mean work is certainly DIFFERENT
   * from the station's τ: 0.5·0.2 + 0.5·2 = 1.1 versus 1.0 — and ρ must show it.
   */
  it('своё время обслуживания класса меняет ЗАГРУЗКУ станции', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'A',
          classes: [
            { id: 'быстрый', share: 0.5, priority: 1, service: { kind: 'exponential', mean: 0.2 } },
            { id: 'долгий', share: 0.5, priority: 2, service: { kind: 'exponential', mean: 2 } },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const rho = simulate(net, LONG).stations[0]!.rho;
    expect(rho).toBeGreaterThan(0.53);   // λ·(0.5·0.2 + 0.5·2) = 0.55
    expect(rho).toBeLessThan(0.57);
    // if the class's own τ were ignored, it would be exactly λ·τ_station = 0.50
    expect(Math.abs(rho - 0.5)).toBeGreaterThan(0.02);
  });
});

describe('Ф50-Б6 Cobham против ЗАМЕРА', () => {
  it('формула и движок сходятся по каждому классу (расхождение < 12%)', () => {
    const st = simulate(twoClasses(), LONG).stations[0]!;
    const formula = cobhamWq(ANALYTIC);
    for (const c of formula.classes) {
      const measured = st.byClass!.find((x) => x.id === c.id)!.Wq;
      expect(Math.abs(measured - c.Wq) / c.Wq, `${c.id}: замер ${measured.toFixed(3)} против ${c.Wq.toFixed(3)}`)
        .toBeLessThan(0.12);
    }
  });

  it('положительный контроль: БЕЗ приоритета замер расходится с Cobham', () => {
    // "no priority" — a FIFO network (equal priority for both classes would give the same)
    const plain = twoClasses();
    delete (plain.nodes[0] as { classes?: unknown }).classes;
    const fifoWq = simulate(plain, LONG).stations[0]!.Wq;
    const vipCobham = cobhamWq(ANALYTIC).classes[0]!.Wq;
    // FIFO waits noticeably longer than VIP under priority — otherwise the test above is vacuous
    expect(fifoWq).toBeGreaterThan(vipCobham * 2);
  });
});

/**
 * Spots the design of this feature warned about IN ADVANCE ("where this may
 * lie"). Checked separately because each one is a mistake the project has
 * already made before.
 */
describe('Ф50-Б6 стыки, названные дизайном как опасные', () => {
  it('классы + ТЕРПЕНИЕ: ушедшие не копятся мёртвым грузом в очередях классов', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 1.2 },
          route: 'A',
          patience: { kind: 'exponential', mean: 3 },
          classes: [
            { id: 'важный', share: 0.3, priority: 1 },
            { id: 'обычный', share: 0.7, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, { seed: 21, warmup: 2000, horizon: 42000 });
    const st = r.stations[0]!;
    /*
     * The LIVE queue length must stay finite and meaningful. If abandoned items
     * remained uncounted in the class queues, Lq would grow linearly into the
     * hundreds — "the system is clogged" with an empty queue.
     */
    expect(st.Lq).toBeGreaterThan(0);
    expect(st.Lq).toBeLessThan(20);
    expect(r.abandoned!).toBeGreaterThan(100);   // the scenario is meaningful: abandonments do occur
    // and the flow balances: entered = served + abandoned (plus those still in the system)
    expect(r.departures + r.abandoned!).toBeGreaterThan(r.arrivals * 0.95);
  });

  it('ГОЛОДАНИЕ видно и в ДВИЖКЕ: низший класс почти не обслуживается', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 1.1 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.85, priority: 1 },
            { id: 'низший', share: 0.15, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, { seed: 22, warmup: 2000, horizon: 42000 }).stations[0]!;
    const high = st.byClass!.find((c) => c.id === 'важный')!;
    const low = st.byClass!.find((c) => c.id === 'низший')!;
    // the important class is fine: its load is 0.935 < 1
    expect(high.Wq).toBeLessThan(30);
    // the lowest class is squeezed out: it waits an ORDER OF MAGNITUDE longer — this is starvation as measured
    expect(low.Wq).toBeGreaterThan(high.Wq * 10);
  });

  it('p95 считается по СВОЕМУ классу, а не по общему потоку', () => {
    const r = simulate(twoClasses(), LONG).stations[0]!;
    const vip = r.byClass!.find((c) => c.id === 'vip')!;
    const ord = r.byClass!.find((c) => c.id === 'обычный')!;
    /*
     * The TAIL of the important class is SHORTER — more than fourfold (measured:
     * 3.7 versus 20.0 in a live run). Checking "p95 ≥ Wq" is pointless: it also
     * holds when both rows get the shared array of waits — that mutation passed.
     */
    expect(vip.WqP95).toBeLessThan(ord.WqP95 / 3);
    // and next to the tail stands the denominator: how many items of the class got through
    expect(vip.served).toBeGreaterThan(1000);
    expect(ord.served).toBeGreaterThan(1000);
  });
});

/**
 * Findings of an INDEPENDENT REVIEW of the class feature (the findings came
 * from reading the code, and each one is verified here by measurement).
 */
describe('Ф50-Б6 ревью: находки внешнего ревьюера', () => {
  it('BLOCKER: классы + НЕСКОЛЬКО источников — громкий отказ, а не чужой класс', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC1',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.4 },
          route: 'A',
          classes: [{ id: 'vip', share: 0.5, priority: 1 }, { id: 'common', share: 0.5, priority: 2 }],
        },
        { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    /*
     * The SRC2 flow used to fall silently into the LAST class of SRC1's set: the
     * per-class table looked valid while the flow composition was wrong.
     *
     * The general ban "classes + more than one source" is LIFTED (the engine now
     * handles several sets), but THIS PARTICULAR configuration must keep being
     * rejected — SRC2 has no classes, so its items would be counted towards a
     * foreign class. The rejection is checked by MEANING (the class-less source
     * is named), not by the former wording about the number of sources: the old
     * text would keep guarding itself even after the physics were swapped.
     */
    expect(() => simulate(net, LONG)).toThrow(/SRC2/);
    expect(() => simulate(net, LONG)).toThrow(/ЧУЖОЙ класс/);
    // a single source with classes is still legal
    expect(() => simulate(twoClasses(), LONG)).not.toThrow();
  });

  /**
   * 🔴 Historical bug: the class queue lives in `qcls`, while the pool used to read the
   * old `queue` — items piled up, `pumpPool` did not see them, and the system
   * stalled SILENTLY. Measured: 15 986 arrived, 0 departed, ρ = 0, Lq = 8723.
   */
  it('BLOCKER: классы + ПУЛ исполнителей работают (система не встаёт)', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.8 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.3, priority: 1 },
            { id: 'обычный', share: 0.7, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { A: 1 } }],
    };
    const r = simulate(net, LONG);
    expect(r.departures).toBeGreaterThan(1000);      // the flow moves instead of stalling
    expect(r.throughput).toBeGreaterThan(0.7);
    expect(r.stations[0]!.Lq).toBeLessThan(30);      // the queue does not grow linearly
    // and priority works AT THE SAME TIME: the important class waits noticeably less
    const byClass = r.stations[0]!.byClass!;
    const vip = byClass.find((c) => c.id === 'важный')!;
    const ord = byClass.find((c) => c.id === 'обычный')!;
    expect(vip.served).toBeGreaterThan(500);
    expect(ord.Wq).toBeGreaterThan(vip.Wq * 2);
  });

  it('BLOCKER: классы + МНОГОЗАДАЧНОСТЬ (Б4) тоже живут', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.8 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.3, priority: 1 },
            { id: 'обычный', share: 0.7, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 4 }],
    };
    const r = simulate(net, LONG);
    expect(r.departures).toBeGreaterThan(1000);
    expect(r.resources![0]!.concurrentMean!).toBeGreaterThan(1);
  });

  it('HIGH: своё распределение класса ПРОВЕРЯЕТСЯ до прогона', () => {
    const bad = twoClasses();
    (bad.nodes[0] as unknown as { classes: Array<Record<string, unknown>> }).classes[0]!['service'] = {
      kind: 'deterministic', mean: -1,
    };
    // a negative duration would schedule the completion IN THE PAST
    expect(() => simulate(bad, LONG)).toThrow(/длительность обязана быть конечной/);

    const weird = twoClasses();
    (weird.nodes[0] as unknown as { classes: Array<Record<string, unknown>> }).classes[0]!['service'] = {
      kind: 'нетакого', mean: 1,
    };
    expect(() => simulate(weird, LONG)).toThrow(/своё обслуживание/);
  });

  /**
   * The former starvation test only checked "the lowest class waits 10 times
   * longer" — rightly called insufficient: a merely large number still passes.
   * Now a DIFFERENCE IN KIND is required: the lowest class is hardly served at
   * all, and that shows in the share served, not in the size of the wait.
   */
  it('MEDIUM: голодание — это НЕ обслуживание, а не большое ожидание', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 1.15 },
          route: 'A',
          classes: [
            { id: 'важный', share: 0.9, priority: 1 },
            { id: 'низший', share: 0.1, priority: 2 },
          ],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, { seed: 33, warmup: 2000, horizon: 42000 }).stations[0]!;
    const high = st.byClass!.find((c) => c.id === 'важный')!;
    const low = st.byClass!.find((c) => c.id === 'низший')!;
    // the lowest class's share of served items is FAR from its share of the flow (0.1):
    // capacity does not reach it, and this is a fact about COMPOSITION, not magnitude
    const shareServed = low.served / (low.served + high.served);
    expect(shareServed).toBeLessThan(0.08);
    // and the formula declares it starving — as a verdict, not a number
    const cob = cobhamWq([
      { id: 'важный', lambda: 1.15 * 0.9, meanService: 1, priority: 1 },
      { id: 'низший', lambda: 1.15 * 0.1, meanService: 1, priority: 2 },
    ]);
    expect(cob.classes.find((c) => c.id === 'низший')!.starved).toBe(true);
  });
});

describe('Ф50-Б6 конфигурация: отказ ГРОМКИЙ', () => {
  const bad = (patch: (c: Record<string, unknown>[]) => void): NetworkCfg => {
    const net = twoClasses();
    patch((net.nodes[0] as unknown as { classes: Record<string, unknown>[] }).classes);
    return net;
  };

  it('В5: одинаковый приоритет больше НЕ ошибка — это общая очередь (замки в shared-priority.test.ts)', () => {
    // formerly rejected with "priorities must differ". Now equal classes are one level,
    // FIFO among them; with the same service time this is exactly a network without classes
    const eq = bad((c) => { c[1]!['priority'] = 1; });
    const plain = twoClasses();
    delete (plain.nodes[0] as { classes?: unknown }).classes;
    const SHORT: RunCfg = { seed: 5150, warmup: 500, horizon: 20000 };
    expect(simulate(eq, SHORT).leadTimes).toEqual(simulate(plain, SHORT).leadTimes);
  });

  it('пустой id, дубликат, доля ≤ 0, нечисловой приоритет', () => {
    expect(() => simulate(bad((c) => { c[0]!['id'] = '  '; }), LONG)).toThrow(/пустой id/);
    expect(() => simulate(bad((c) => { c[1]!['id'] = 'vip'; }), LONG)).toThrow(/id повторяется/);
    expect(() => simulate(bad((c) => { c[0]!['share'] = 0; }), LONG)).toThrow(/доля 0/);
    expect(() => simulate(bad((c) => { c[0]!['priority'] = Number.NaN; }), LONG)).toThrow(/приоритет NaN/);
  });

  it('пустой список классов — тоже отказ', () => {
    const net = twoClasses();
    (net.nodes[0] as { classes: unknown[] }).classes = [];
    expect(() => simulate(net, LONG)).toThrow(/пустым списком/);
  });
});

/**
 * 🔴 A CLASS IS INHERITED BY A BRANCH.
 *
 * `enterFork` used to create a branch without `cls` — the same defect as once
 * with patience, only louder. All three consequences at once: priority did not
 * act at all behind the fork; `enqueue` put the branch into the queue of the
 * LAST class (`st.qcls[entry.cls ?? st.qcls.length - 1]`); `recordWait` with
 * `cls===undefined` did not write the breakdown — the measurement gave
 * `served=15986` with zeros per class.
 *
 * The scenario is deliberately NOT degenerate (lesson: "a degenerate scenario
 * = a dead test"): the classes have DIFFERENT shares, DIFFERENT priorities and
 * DIFFERENT service times, and the branch load is 0.8 — so there is a queue and
 * priority has something to redistribute on it. With equal shares and τ the
 * per-class zeros would still be caught, but "priority acts" would not.
 */
describe('Ф50-Б6 × Ф27: классы за расщепителем', () => {
  const forkWithClasses = (): NetworkCfg => ({
    nodes: [
      {
        id: 'src',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.8 },
        route: 'F',
        classes: [
          { id: 'срочный', share: 0.25, priority: 1, service: { kind: 'exponential', mean: 0.6 } },
          { id: 'обычный', share: 0.75, priority: 2, service: { kind: 'exponential', mean: 1.0 } },
        ],
      },
      { id: 'F', kind: 'fork', branches: ['B0', 'B1'] },
      { id: 'B0', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'B1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', out: [{ to: 'sink', prob: 1 }] },
      { id: 'sink', kind: 'sink' },
    ],
  });

  it('разрез по классам НЕ пустой на обеих ветвях, и состав потока сохранён', () => {
    const r = simulate(forkWithClasses(), LONG);
    for (const id of ['B0', 'B1']) {
      const st = r.stations.find((s) => s.id === id)!;
      expect(st.byClass, `${id}: разрез по классам обязан существовать`).toBeDefined();
      const срочный = st.byClass!.find((c) => c.id === 'срочный')!;
      const обычный = st.byClass!.find((c) => c.id === 'обычный')!;
      // THE MAIN POINT: without inheritance both counters are zero (recordWait writes no breakdown)
      expect(срочный.served, `${id}: срочных обслужено`).toBeGreaterThan(0);
      expect(обычный.served, `${id}: обычных обслужено`).toBeGreaterThan(0);
      // the COMPOSITION of the flow is preserved: the urgent share = 0.25, not "everything into the last class"
      const share = срочный.served / (срочный.served + обычный.served);
      expect(share, `${id}: доля срочных`).toBeGreaterThan(0.22);
      expect(share, `${id}: доля срочных`).toBeLessThan(0.28);
    }
  });

  it('ветви видят ОДИН И ТОТ ЖЕ состав: заявка расщепляется, а не пересэмплируется', () => {
    const r = simulate(forkWithClasses(), LONG);
    const b0 = r.stations.find((s) => s.id === 'B0')!.byClass!;
    const b1 = r.stations.find((s) => s.id === 'B1')!.byClass!;
    for (const c of b0) {
      const other = b1.find((x) => x.id === c.id)!;
      // both branches serve THE SAME items — a difference only at the window edge
      expect(Math.abs(c.served - other.served) / c.served, `класс ${c.id}`).toBeLessThan(0.02);
    }
  });

  it('за расщепителем приоритет ДЕЙСТВУЕТ: срочный ждёт кратно меньше обычного', () => {
    const r = simulate(forkWithClasses(), LONG);
    const st = r.stations.find((s) => s.id === 'B0')!;
    const срочный = st.byClass!.find((c) => c.id === 'срочный')!;
    const обычный = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(Number.isFinite(срочный.Wq)).toBe(true);
    expect(Number.isFinite(обычный.Wq)).toBe(true);
    // ρ≈0.8 and non-preemptive priority: the gap is a multiple, not "a few percent"
    expect(срочный.Wq).toBeLessThan(обычный.Wq / 2);
  });
});

/**
 * 🔴 A FALSE THEOREM IN THE COMMENT OF `StationMetrics.byClass`.
 *
 * It said: "permuting priorities does not change the station's mean Wq at all
 * (conservation law)". The conservation law fixes Σ ρ_k·Wq_k, whereas the
 * station's mean Wq is Σ λ_k·Wq_k / λ. The weights are DIFFERENT and coincide
 * exactly when all classes have the same τ — i.e. in the only scenario the
 * claim was ever checked on.
 *
 * The test is deliberately PAIRED: one scenario shows that the claim is false,
 * the other — that it looks true with equal τ. Without the second half the test
 * cannot tell "the theorem is wrong" from "the scenario does not discriminate".
 *
 * 🔴 CORRECTED LATER. The first version of the second half asserted BIT-FOR-BIT
 * equality (`toBe`) and held by seed luck: on 5150/7/1 the equality holds, but
 * on **31337** (0.6641165427930918 versus 0.6640967263229263) and **424242** it
 * does not. The reason: with equal τ the service order still changes when items
 * of DIFFERENT classes are in the queue at the same time; at low load this is
 * rare, which is why the trajectory coincided on most seeds. The invariant here
 * is ASYMPTOTIC, not bitwise — the test was rewritten with a tolerance and
 * SEVERAL seeds; otherwise it would be a self-made falsely green test.
 */
describe('Ф50-Б6 средний Wq станции: перестановка приоритетов ЕГО МЕНЯЕТ', () => {
  const scene = (
    swap: boolean, tauFast: number, tauSlow: number, cvFast = 1, cvSlow = 1,
  ): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.4 },
        route: 'A',
        classes: [
          { id: 'быстрый', share: 0.25, priority: swap ? 2 : 1, service: { kind: 'lognormal', mean: tauFast, cv: cvFast } },
          { id: 'долгий', share: 0.75, priority: swap ? 1 : 2, service: { kind: 'lognormal', mean: tauSlow, cv: cvSlow } },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const SEEDS = [5150, 31337, 424242, 7, 1];
  /** by what factor the station's mean Wq changes when priorities are permuted */
  const ratio = (seed: number, f: number, s: number, cvF = 1, cvS = 1): number => {
    const w = (swap: boolean): number =>
      simulate(scene(swap, f, s, cvF, cvS), { seed, warmup: 5000, horizon: 205000 }).stations[0]!.Wq;
    return w(true) / w(false);
  };
  const wqOf = (swap: boolean, f: number, s: number): number =>
    simulate(scene(swap, f, s), { seed: 5150, warmup: 5000, horizon: 205000 }).stations[0]!.Wq;

  it('РАЗНЫЕ τ: пропустить короткие вперёд — это SPT, и эффект держится на ВСЕХ сидах', () => {
    // measured (τ 0.2 versus 2): 1.5573 / 1.5357 / 1.5804 / 1.5334 / 1.5100
    for (const seed of SEEDS) {
      expect(ratio(seed, 0.2, 2), `сид ${seed}`).toBeGreaterThan(1.4);
    }
    expect(wqOf(false, 0.2, 2)).toBeGreaterThan(0);
  });

  it('РАВНЫЕ τ: инвариант АСИМПТОТИЧЕСКИЙ — допуск, а не «бит-в-бит»', () => {
    // measured (τ=1, cv=1 for both): deviation ≤ 3.0e-5 on five seeds
    for (const seed of SEEDS) {
      expect(Math.abs(ratio(seed, 1, 1) - 1), `сид ${seed}`).toBeLessThan(1e-3);
    }
    /*
     * And THE MAIN POINT — the invariant holds by τ, NOT by cv: the class spreads
     * are set apart (0.25 versus 3) at the same τ. Measured: 0.9998 / 1.0054 /
     * 1.0146 / 0.9800 / 0.9786 — i.e. ±2%, run noise, not a discipline effect.
     * Without this part the test would not tell "equal τ" from "identical
     * distributions".
     */
    for (const seed of SEEDS) {
      expect(Math.abs(ratio(seed, 1, 1, 0.25, 3) - 1), `сид ${seed}`).toBeLessThan(0.05);
    }
  });

  it('а закон сохранения на ТОЙ ЖЕ сцене держится: Σ ρ_k·Wq_k не шелохнулся', () => {
    const cls = (swap: boolean): PriorityClass[] => [
      { id: 'быстрый', lambda: 0.4 * 0.25, meanService: 0.2, cv: 1, priority: swap ? 2 : 1 },
      { id: 'долгий', lambda: 0.4 * 0.75, meanService: 2, cv: 1, priority: swap ? 1 : 2 },
    ];
    const weighted = (swap: boolean): number => {
      const r = simulate(scene(swap, 0.2, 2), { seed: 5150, warmup: 5000, horizon: 205000 });
      const by = r.stations[0]!.byClass!;
      const wq: Record<string, number> = {};
      for (const c of by) wq[c.id] = c.Wq;
      return conservationCheck(cls(swap), wq).weighted;
    };
    const a = weighted(false);
    const b = weighted(true);
    // THIS sum is the invariant — unlike the station's mean Wq above
    expect(Math.abs(a - b) / a).toBeLessThan(0.05);
  });
});

/**
 * 🔴 WHY THE CONSERVATION-LAW GAP DOES NOT REACH ≤1% — ROOT CAUSE FOUND BY MEASUREMENT.
 *
 * The remaining gap of the conservation law is NOT window noise and NOT an
 * implementation error but a VIOLATED PREMISE: Kleinrock's law is derived for
 * POISSON input (via PASTA), while the builder makes inter-arrival times
 * LOGNORMAL — the project convention "all distributions are lognormal by
 * mean+cv".
 *
 * The test runs the experiment ALL ELSE BEING EQUAL: ONLY the inter-arrival law
 * changes. Measured (λ=0.6, τ=1, cv=1, warmup 5000, window 205000, seeds
 * 5150/7/424242):
 *   exponential — 1.73% / 1.10% / 3.62%
 *   lognormal   — 9.35% / 15.20% / 13.16%
 * The bands DO NOT OVERLAP, and that is the main claim of the test. Making the
 * window four times longer does not remove the gap (measured on a tandem:
 * S1 9.3 → 13.7%, S2 stays at ~20%), i.e. this is bias, not spread.
 */
describe('Ф50-Б6 предпосылка закона: вход обязан быть ПУАССОНОВСКИМ', () => {
  const oneStation = (arr: 'exponential' | 'lognormal'): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: arr === 'exponential'
          ? { kind: 'exponential', mean: 1 / 0.6 }
          : { kind: 'lognormal', mean: 1 / 0.6, cv: 1 },
        route: 'S1',
        classes: [
          { id: 'важный', share: 0.3, priority: 1 },
          { id: 'обычный', share: 0.7, priority: 2 },
        ],
      },
      { id: 'S1', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 1, cv: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const CLS_06: PriorityClass[] = [
    { id: 'важный', lambda: 0.18, meanService: 1, cv: 1, priority: 1 },
    { id: 'обычный', lambda: 0.42, meanService: 1, cv: 1, priority: 2 },
  ];
  const gapsOf = (arr: 'exponential' | 'lognormal'): number[] =>
    [5150, 7, 424242].map((seed) => {
      const st = simulate(oneStation(arr), { seed, warmup: 5000, horizon: 205000 }).stations[0]!;
      const wq: Record<string, number> = {};
      for (const c of st.byClass!) wq[c.id] = c.Wq;
      return conservationCheck(CLS_06, wq).gap;
    });

  it('пуассоновский вход — закон держится; логнормальный — систематически хуже', () => {
    const exp = gapsOf('exponential');
    const logn = gapsOf('lognormal');
    for (const g of exp) expect(g).toBeLessThan(0.05);
    for (const g of logn) expect(g).toBeGreaterThan(0.08);
    // THE MAIN POINT: the bands do not overlap — the difference cannot be blamed on the seed
    expect(Math.max(...exp)).toBeLessThan(Math.min(...logn));
  });
});

/**
 * 🔴 BREAKDOWN OF `abandoned` BY CLASS.
 *
 * A class's `Wq` is computed over those WHO GOT SERVED. As long as abandonments
 * are not visible in the breakdown, a system that drops the lowest class shows
 * it a short wait and looks healthier than an honest one — the fourth instance
 * of the "survivor metric" defect in this project.
 *
 * The scenario is overloaded ON PURPOSE (ρ=1.3): only there is the lowest class
 * really dropped, and the lesson "the lowest class does not wait — it is lost"
 * becomes a visible number.
 */
describe('Ф50-Б6 уходы по классам: знаменатель к Wq', () => {
  const overloaded = (patience: boolean): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 1.3 },
        route: 'A',
        ...(patience ? { patience: { kind: 'exponential' as const, mean: 10 } } : {}),
        classes: [
          { id: 'важный', share: 0.3, priority: 1 },
          { id: 'обычный', share: 0.7, priority: 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('низший класс РОНЯЮТ, и это видно числом, а не по короткому ожиданию', () => {
    const st = simulate(overloaded(true), LONG).stations[0]!;
    const важный = st.byClass!.find((c) => c.id === 'важный')!;
    const обычный = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(важный.abandonedCls).toBeDefined();
    expect(обычный.abandonedCls).toBeDefined();
    /*
     * SHARES are compared, not counters: the classes differ in size (0.3 versus
     * 0.7), and absolute numbers mix flow composition with damage.
     *
     * Measured (λ=1.3, patience 10, seed 5150): important — 4620 abandoned /
     * 34428 served = 11.8%, Wq 1.16; regular — 33035 / 58285 = 36.2%, Wq 3.75.
     * This is why the Wq column alone is not enough: by waiting the lowest class
     * is "only three times worse", while in fact EVERY THIRD of its items leaves
     * without being served.
     */
    const доля = (c: { abandonedCls?: number; served: number }): number =>
      (c.abandonedCls ?? 0) / ((c.abandonedCls ?? 0) + c.served);
    expect(доля(обычный)).toBeGreaterThan(0.30);
    expect(доля(важный)).toBeLessThan(0.20);
    expect(доля(обычный)).toBeGreaterThan(доля(важный) * 2.5);
    /*
     * CONSERVATION OF COUNTERS — the part of the test that cannot be gamed: the
     * sum over classes must match the station's total counter. A test of "one
     * number is larger than another" can be faked by any stub; this one cannot.
     */
    const сумма = st.byClass!.reduce((a, c) => a + (c.abandonedCls ?? 0), 0);
    expect(сумма).toBe(st.abandoned);
  });

  it('поле УСЛОВНОЕ: без терпения его нет вовсе (иначе отпечатки поедут)', () => {
    const st = simulate(overloaded(false), LONG).stations[0]!;
    for (const c of st.byClass!) expect(c.abandonedCls).toBeUndefined();
    expect(st.abandoned).toBeUndefined();
  });
});

/**
 * 🔴 SEAMS NOT COVERED BY ANY OTHER TEST.
 *
 * Exactly such a seam hosted an earlier severe bug: classes + a performer pool
 * stalled COMPLETELY and SILENTLY — 15 986 arrived, 0 departed, ρ=0, not a
 * single exception. So what is checked here is not "does not crash" but TWO
 * facts:
 *   1. the flow balances (entered = served + remaining + lost) — against a
 *      silent stall;
 *   2. priority ACTS (the highest class waits less than the lowest) — against
 *      "the feature exists but has no effect", as happened with patience behind
 *      a fork.
 */
describe('Ф50-Б6 стыки: классы × остальные механики фазы', () => {
  const src = (extra: Record<string, unknown> = {}): NodeCfg => ({
    id: 'SRC',
    kind: 'source',
    interarrival: { kind: 'exponential', mean: 1 / 0.8 },
    route: 'A',
    classes: [
      { id: 'важный', share: 0.3, priority: 1 },
      { id: 'обычный', share: 0.7, priority: 2 },
    ],
    ...extra,
  } as NodeCfg);

  /** the highest class must wait less than the lowest, and both must be served */
  const priorityWorks = (st: { byClass?: Array<{ id: string; Wq: number; served: number }> }): void => {
    const hi = st.byClass!.find((c) => c.id === 'важный')!;
    const lo = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(hi.served).toBeGreaterThan(0);
    expect(lo.served).toBeGreaterThan(0);
    expect(hi.Wq).toBeLessThan(lo.Wq);
  };

  it('классы × servers > 1: приоритет действует и на нескольких приборах', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        { id: 'A', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 3 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations[0]!);
    // the flow balances: no stall
    expect(r.departures).toBeGreaterThan(0);
    expect(r.arrivals - r.departures).toBeLessThan(r.arrivals * 0.05);
  });

  it('классы × inputCap (блокировка апстрима): ничего не залипает молча', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations.find((s) => s.id === 'A')!);
    priorityWorks(r.stations.find((s) => s.id === 'B')!);
    expect(r.departures).toBeGreaterThan(0);
    // blocking really occurs — otherwise the scenario is degenerate and the seam is not tested
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare!).toBeGreaterThan(0);
  });

  it('классы × повторы и DLQ: заявки доходят до мёртвой очереди, разрез цел', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        {
          id: 'A',
          kind: 'station',
          servers: 1,
          service: { kind: 'exponential', mean: 0.8 },
          out: [
            { to: 'A', prob: 0.35, retry: { maxAttempts: 3, dlq: 'DEAD' } },
            { to: 'SINK', prob: 0.65 },
          ],
        },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations[0]!);
    expect(r.dlqCount!).toBeGreaterThan(0);         // the seam is really exercised
  });

  it('классы × верёвка (правило hold): спрос не зависает навсегда', () => {
    const net: NetworkCfg = {
      nodes: [
        src(),
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      rules: [{ id: 'верёвка', when: { kind: 'queue', station: 'A', above: 4 }, then: { kind: 'hold', source: 'SRC' } }],
    };
    const r = simulate(net, LONG);
    priorityWorks(r.stations[0]!);
    // the rule DID FIRE (otherwise the scenario is degenerate), and the flow still moves
    expect(r.rules![0]!.fired).toBeGreaterThan(0);
    expect(r.departures).toBeGreaterThan(0);
  });
});

/**
 * 🔴 The policy "no data = NaN, not zero" WAS NOT GUARDED BY A TEST.
 *
 * Shown by mutation: return `meanOf(st.waitsByClass[k] ?? [])` (i.e. the former
 * bug) — and the FULL test suite stays green. On screen this reads as "the
 * outcast is served instantly": "Wq 0.00 · served 0".
 *
 * Scenario: a class with a 1% share under overload ρ=1.4 is not served AT ALL.
 */
describe('Ф50-Б6 «нет данных» — это NaN, а не ноль', () => {
  const almostStarved: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.4 }, route: 'A',
        classes: [
          { id: 'важный', share: 0.99, priority: 1 },
          { id: 'изгой', share: 0.01, priority: 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('класс, который не обслужился НИ РАЗУ, даёт NaN — не 0.00', () => {
    const st = simulate(almostStarved, { seed: 5150, warmup: 40000, horizon: 90000 }).stations[0]!;
    const изгой = st.byClass!.find((c) => c.id === 'изгой')!;
    expect(изгой.served, 'сцена: класс обязан остаться необслуженным').toBe(0);
    expect(Number.isNaN(изгой.Wq), 'ноль читался бы как «обслуживают мгновенно»').toBe(true);
    expect(Number.isNaN(изгой.WqP95)).toBe(true);

    // while a class WITH data has a real number — otherwise the test would catch "always NaN"
    const важный = st.byClass!.find((c) => c.id === 'важный')!;
    expect(важный.served).toBeGreaterThan(1000);
    expect(Number.isFinite(важный.Wq)).toBe(true);
    expect(важный.Wq).toBeGreaterThan(0);
  });
});

/**
 * 🔴 Seams classes × pool / multitasking / shifts HAD NO TESTS.
 *
 * The physics had been checked by hand (Σ over classes matches exactly, no
 * stall), but there were no tests — and it was the "classes + pool" seam that
 * hosted an earlier severe bug: the system stalled COMPLETELY and SILENTLY,
 * 15 986 arrived, 0 departed, not a single exception.
 *
 * The test checks TWO facts at each seam:
 *   1. CONSERVATION OF COUNTERS — Σ over classes == the station counter. A
 *      "greater than zero" value can be faked by any stub; this one cannot;
 *   2. the flow moves (departures > 0) and priority ACTS.
 */
describe('Ф50-Б6 стыки с механиками ресурса: классы × пул / PS / смены', () => {
  const srcNode = (): NodeCfg => ({
    id: 'SRC',
    kind: 'source',
    interarrival: { kind: 'exponential', mean: 1 / 0.8 },
    route: 'A',
    classes: [
      { id: 'важный', share: 0.3, priority: 1 },
      { id: 'обычный', share: 0.7, priority: 2 },
    ],
  } as NodeCfg);

  const checkSeam = (r: ReturnType<typeof simulate>, nodeId: string): void => {
    const st = r.stations.find((s) => s.id === nodeId)!;
    expect(st.byClass, `${nodeId}: разрез по классам`).toBeDefined();
    // 1. conservation of counters — Σ over classes matches the station
    const sum = st.byClass!.reduce((a, c) => a + c.served, 0);
    expect(sum, `${nodeId}: Σ served по классам`).toBe(st.served);
    // 2. the flow moves and priority acts
    expect(r.departures).toBeGreaterThan(0);
    const hi = st.byClass!.find((c) => c.id === 'важный')!;
    const lo = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(hi.served).toBeGreaterThan(0);
    expect(lo.served).toBeGreaterThan(0);
    expect(hi.Wq, `${nodeId}: важный обязан ждать меньше`).toBeLessThan(lo.Wq);
  };

  it('классы × ОБЩИЙ пул людей (тут жил BLOCKER: вставало намертво и молча)', () => {
    const net: NetworkCfg = {
      nodes: [
        srcNode(),
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [
        { id: 'Аня', skills: { A: 1, B: 1 } },
        { id: 'Боря', skills: { A: 1, B: 1 } },
      ],
    };
    const r = simulate(net, LONG);
    checkSeam(r, 'A');
    checkSeam(r, 'B');
  });

  it('классы × МНОГОЗАДАЧНОСТЬ (processor sharing)', () => {
    const net: NetworkCfg = {
      nodes: [
        srcNode(),
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'Аня', skills: { A: 1 }, concurrency: 3 }],
    };
    const r = simulate(net, LONG);
    const st = r.stations[0]!;
    expect(st.byClass!.reduce((a, c) => a + c.served, 0)).toBe(st.served);
    expect(r.departures).toBeGreaterThan(0);
    /*
     * ⚠ Under PS "the important class waits less" does NOT have to hold: hardly
     * anyone stands in the queue, all tasks run concurrently and just slower. So
     * the COMPOSITION is checked here (counters match, both classes are served),
     * not the order — otherwise the test would demand something the system does
     * not do.
     */
    for (const c of st.byClass!) expect(c.served).toBeGreaterThan(0);
  });

  it('классы × СМЕНЫ (расписание c(t))', () => {
    const net: NetworkCfg = {
      nodes: [
        srcNode(),
        {
          id: 'A',
          kind: 'station',
          servers: 1,
          service: { kind: 'exponential', mean: 0.8 },
          staffing: { period: 24, steps: [{ until: 16, servers: 2 }, { until: 24, servers: 0 }] },
          out: [{ to: 'SINK', prob: 1 }],
        },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, LONG);
    checkSeam(r, 'A');
    // the scenario is not degenerate: the schedule really acts (capacity is not constant)
    expect(r.stations[0]!.serversMean).toBeLessThan(2);
  });
});

/**
 * 🔴 The per-class quantile was not guarded — the mutation p95 → p90 survived,
 * and a different number would have stood on screen under the label "p95 of
 * waiting".
 *
 * The test cannot be gamed and is NOT circular: with a SINGLE class the
 * per-class breakdown must coincide with the station ENTIRELY — the waits are
 * the very same, and any swapped quantile would separate two values computed by
 * different routes.
 */
describe('Ф50-Б6 квантиль по классу — та же, что у станции', () => {
  it('один класс: Wq, p95 и число обслуженных совпадают со станцией ТОЧНО', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A',
          classes: [{ id: 'все', share: 1, priority: 1 }],
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 1, cv: 2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const st = simulate(net, LONG).stations[0]!;
    const c = st.byClass![0]!;
    expect(c.served).toBe(st.served);
    expect(c.Wq).toBe(st.Wq);
    expect(c.WqP95, 'подмена квантиля развела бы эти два числа').toBe(st.WqP95);
    // the scenario is not degenerate: the tail is heavy, p95 is well above the mean
    expect(st.WqP95).toBeGreaterThan(st.Wq * 2);
  });
});
