/**
 * Regression tests for an ITEM CLASS WITH ITS OWN ROUTE and for classes with
 * several input flows.
 *
 * What is guarded here. Branching used to be ONLY probabilistic (`Edge.prob`): a
 * split answered "what share goes here" but not "who goes here". There was no
 * way to build "urgent items are served by a dedicated team, regular ones by the
 * shared one", and breaking metrics down by item class was forbidden altogether,
 * because classes were read from the FIRST source and items of the others
 * silently settled in the last class of a foreign set.
 *
 * The lesson behind every test below: **silent corruption of the flow
 * composition is indistinguishable from a correct result**. The metrics come out
 * plausible, the totals add up, and only an explicit measurement of "who exactly
 * arrived" reveals the substitution. So what is checked is neither "a rejection
 * happened" nor "the numbers diverged" but the COMPOSITION: how many items of
 * each class reached each node.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

const LONG: RunCfg = { seed: 5150, warmup: 5000, horizon: 105000 };

/**
 * TWO input flows, each with ITS OWN item class. The classes do not overlap —
 * this is exactly the scene where the old physics broke: items of the second
 * source went to the shelf of the last class of the first source's set.
 *
 * The λ of the two sources are deliberately DIFFERENT (0.2 and 0.6) so that the
 * flow composition cannot be guessed: with equal shares, substituting one class
 * for another would not move the counters and the test would pass on broken
 * physics.
 */
function twoSources(): NetworkCfg {
  return {
    nodes: [
      {
        id: 'ВЕБ',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.2 },
        route: 'A',
        classes: [{ id: 'веб', share: 1, priority: 1 }],
      },
      {
        id: 'ЗВОНОК',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.6 },
        route: 'A',
        classes: [{ id: 'звонок', share: 1, priority: 2 }],
      },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

describe('Ф54-cls: класс берётся из СВОЕГО источника, а не у первого', () => {
  it('состав потока по классам отвечает λ каждого источника, а не сваливается в один', () => {
    const r = simulate(twoSources(), LONG);
    const byClass = r.stations[0]!.byClass!;
    const web = byClass.find((c) => c.id === 'веб')!;
    const call = byClass.find((c) => c.id === 'звонок')!;

    /*
     * An EXTERNAL reference, not "the numbers diverged": over a window of
     * horizon−warmup = 100 000 the source with λ=0.2 must give ≈20 000 items and
     * the one with λ=0.6 — ≈60 000. The 5% tolerance covers the spread of a
     * Poisson stream; it is much narrower than the distance between 20 000 and
     * 60 000 that the test is about.
     *
     * On BROKEN physics (a class is assigned only to items of the first source)
     * items of the "call" source would go to the shelf of the last class: "web"
     * would have ≈20 000 and "call" — ≈60 000 FOREIGN ones, and this can only be
     * told apart by checking against λ, not by comparing classes to each other.
     */
    expect(web.served).toBeGreaterThan(19_000);
    expect(web.served).toBeLessThan(21_000);
    expect(call.served).toBeGreaterThan(57_000);
    expect(call.served).toBeLessThan(63_000);

    // and both classes really exist as separate shelves, not as one
    expect(byClass).toHaveLength(2);
  });

  it('доли внутри источника нормируются СВОИМ потоком, а не общим', () => {
    /*
     * The "web" source has two classes of its own with shares 3:1, the "call"
     * source has one. If shares were normalized over the union, the paid web
     * class would get a quarter of the WHOLE flow (≈20 000) instead of a quarter
     * of its own (≈5 000).
     */
    const net = twoSources();
    (net.nodes[0] as { classes: unknown }).classes = [
      { id: 'веб', share: 0.75, priority: 1 },
      { id: 'веб-платный', share: 0.25, priority: 3 },
    ];
    const byClass = simulate(net, LONG).stations[0]!.byClass!;
    const paid = byClass.find((c) => c.id === 'веб-платный')!;
    expect(paid.served).toBeGreaterThan(4_500);
    expect(paid.served).toBeLessThan(5_500);
  });

  it('ОДИН класс у двух источников: доли СВОИ у каждого, полка общая', () => {
    /*
     * This test was found by MUTATION, not by reading: "the last source
     * overwrites the first in the union" survived the whole suite, which exposed
     * a real bug — shares were taken from the object that entered the union first.
     *
     * Scene: the "web" source (λ=0.2) has 75% urgent, the "call" source (λ=0.6) —
     * 25%. The shares are DELIBERATELY mirrored: if one set were substituted for
     * the other, the per-class totals would swap rather than "shift slightly".
     *
     * External reference, computed outside the engine:
     *   urgent  = 0.2·0.75·100000 + 0.6·0.25·100000 = 15 000 + 15 000 = 30 000;
     *   regular = 0.2·0.25·100000 + 0.6·0.75·100000 =  5 000 + 45 000 = 50 000.
     * On broken physics (the first source's shares for both) it would be
     * 0.8·0.75·100000 = 60 000 urgent — off by an order of magnitude more than
     * the tolerance.
     */
    const net = twoSources();
    (net.nodes[0] as { classes: unknown }).classes = [
      { id: 'срочный', share: 0.75, priority: 1 },
      { id: 'обычный', share: 0.25, priority: 2 },
    ];
    (net.nodes[1] as { classes: unknown }).classes = [
      { id: 'срочный', share: 0.25, priority: 1 },
      { id: 'обычный', share: 0.75, priority: 2 },
    ];
    const byClass = simulate(net, LONG).stations[0]!.byClass!;
    const fast = byClass.find((c) => c.id === 'срочный')!;
    const slow = byClass.find((c) => c.id === 'обычный')!;
    expect(fast.served).toBeGreaterThan(28_500);
    expect(fast.served).toBeLessThan(31_500);
    expect(slow.served).toBeGreaterThan(47_500);
    expect(slow.served).toBeLessThan(52_500);
  });

  it('источник без классов рядом с источником с классами — ГРОМКИЙ отказ', () => {
    const net = twoSources();
    delete (net.nodes[1] as { classes?: unknown }).classes;
    expect(() => simulate(net, LONG)).toThrow(/ЗВОНОК/);
    expect(() => simulate(net, LONG)).toThrow(/ЧУЖОЙ класс/);
  });

  it('один id класса с РАЗНЫМ приоритетом у двух источников — отказ', () => {
    const net = twoSources();
    (net.nodes[1] as { classes: unknown }).classes = [{ id: 'веб', share: 1, priority: 5 }];
    expect(() => simulate(net, LONG)).toThrow(/РАЗНЫМ приоритетом/);
  });

  it('один id класса с РАЗНЫМ своим обслуживанием у двух источников — отказ', () => {
    const net = twoSources();
    (net.nodes[0] as { classes: unknown }).classes = [
      { id: 'веб', share: 1, priority: 1, service: { kind: 'exponential', mean: 2 } },
    ];
    (net.nodes[1] as { classes: unknown }).classes = [
      { id: 'веб', share: 1, priority: 1, service: { kind: 'exponential', mean: 3 } },
    ];
    expect(() => simulate(net, LONG)).toThrow(/РАЗНЫМ своим обслуживанием/);
  });

  it('В5: РАЗНЫЕ классы с ОДНИМ приоритетом из разных источников — общая очередь, порядок источников не решает', () => {
    // this used to be rejected ("priorities must differ across the whole network"). Now one level = FIFO
    // by arrival; selection within a level goes by enqueue sequence number, not by shelf number
    const net = twoSources();
    (net.nodes[1] as { classes: unknown }).classes = [{ id: 'звонок', share: 1, priority: 1 }];
    const swapped: NetworkCfg = { ...net, nodes: [net.nodes[1]!, net.nodes[0]!, ...net.nodes.slice(2)] };
    const a = simulate(net, LONG);
    const b = simulate(swapped, LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(a.stations[0]!.byClass!.map((c) => c.id)).toEqual(['веб', 'звонок']);
    expect(b.stations[0]!.byClass!.map((c) => c.id)).toEqual(['звонок', 'веб']);
  });
});

/**
 * A network with a branch point: urgent items take their own branch, regular
 * ones theirs. `FAST` and `SLOW` are two stations, and the test asks exactly one
 * question: WHO went where.
 */
function split(fastClasses?: string[], slowClasses?: string[]): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.8 },
        route: 'ПРИЁМ',
        classes: [
          { id: 'срочный', share: 0.25, priority: 1 },
          { id: 'обычный', share: 0.75, priority: 2 },
        ],
      },
      {
        id: 'ПРИЁМ',
        kind: 'station',
        servers: 4,
        service: { kind: 'exponential', mean: 1 },
        out: [
          { to: 'FAST', prob: 0.5, ...(fastClasses ? { classes: fastClasses } : {}) },
          { to: 'SLOW', prob: 0.5, ...(slowClasses ? { classes: slowClasses } : {}) },
        ],
      },
      { id: 'FAST', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SLOW', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const servedOf = (net: NetworkCfg, station: string, cls: string): number => {
  const st = simulate(net, LONG).stations.find((s) => s.id === station)!;
  return st.byClass!.find((c) => c.id === cls)!.served;
};

describe('Ф54-cls: маршрут по типу заявки', () => {
  it('БЕЗ маршрутов по классу оба типа идут в обе ветки (это и есть прежняя физика)', () => {
    const net = split();
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(1_000);
    expect(servedOf(net, 'SLOW', 'срочный')).toBeGreaterThan(1_000);
  });

  it('ребро, закрытое по классу, НЕ пропускает чужой тип — замер, а не намерение', () => {
    const net = split(['срочный'], ['обычный']);
    /*
     * The main test of this feature. It checks ZERO for the foreign class — not
     * "fewer", not "the share dropped": an edge has no right to let "a few
     * foreign items" through, and any mutation of the filter (remove the filter,
     * invert the condition, skip the transit branch) gives a non-zero number here.
     */
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    expect(servedOf(net, 'SLOW', 'срочный')).toBe(0);
    // while its own items did arrive, in a quantity matching the class's share of the flow
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(15_000);
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(50_000);
  });

  it('общее ребро рядом с закрытым доступно ОБОИМ, доли нормируются на доступные', () => {
    // FAST is for urgent only, SLOW is shared
    const net = split(['срочный'], undefined);
    /*
     * Exactly one edge out of two is open to regular items — so their WHOLE flow
     * goes to SLOW, not half of it (normalization over the open edges, not "the
     * 0.5 share vanished"). External reference: 0.75 × 0.8 × 100 000 ≈ 60 000.
     */
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(57_000);
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    // both are open to urgent items — and both are really used
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(5_000);
    expect(servedOf(net, 'SLOW', 'срочный')).toBeGreaterThan(5_000);
  });

  it('доли ДОСТУПНЫХ рёбер нормируются на их сумму, а не на единицу', () => {
    /*
     * This test was found by MUTATION: "remove the normalization" survived the
     * first suite, because in all scenes of that time the open edges summed to
     * exactly 1 or there was only one — i.e. the family of scenes was narrow, not
     * the physics reliable.
     *
     * Here urgent items have TWO open edges of 0.25 each (sum 0.5), regular ones —
     * one edge of 0.5. Expectation: urgent items split EVENLY between A and B.
     * Without normalization `u = rng()` would land beyond 0.5 half of the time
     * and all those items would go to the last open edge — giving 25/75, i.e. a
     * threefold difference. The test checks EQUALITY of the two arms within 5%,
     * not "both greater than zero".
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.8 },
          route: 'ПРИЁМ',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        {
          id: 'ПРИЁМ',
          kind: 'station',
          servers: 4,
          service: { kind: 'exponential', mean: 1 },
          out: [
            { to: 'A', prob: 0.25, classes: ['срочный'] },
            { to: 'B', prob: 0.25, classes: ['срочный'] },
            { to: 'C', prob: 0.5, classes: ['обычный'] },
          ],
        },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'C', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const a = servedOf(net, 'A', 'срочный');
    const b = servedOf(net, 'B', 'срочный');
    expect(a).toBeGreaterThan(15_000);
    expect(b).toBeGreaterThan(15_000);
    expect(Math.abs(a - b) / (a + b)).toBeLessThan(0.05);
  });

  it('маршрут по классу действует и ПОСЛЕ БАРЬЕРА СБОРКИ (fork/join, Ф27)', () => {
    /*
     * 🔴 Added after a mutation BROKE the copy of the edge draw
     * at the join barrier (the mutation "routeFromJoin leads to dead code") and
     * the whole suite stayed green — there was no barrier scene in this file at
     * all, although the header promises to guard against divergence of all three
     * copies (station / barrier / transit).
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'F1',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        { id: 'F1', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1 }] },
        {
          id: 'J1',
          kind: 'join',
          out: [
            { to: 'FAST', prob: 0.5, classes: ['срочный'] },
            { to: 'SLOW', prob: 0.5, classes: ['обычный'] },
          ],
        },
        { id: 'FAST', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SLOW', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    expect(servedOf(net, 'SLOW', 'срочный')).toBe(0);
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(20_000);
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(20_000);
  });

  it('маршрут по классу действует и ПОСЛЕ УЗЛА-ЗАДЕРЖКИ (дорога, Ф53)', () => {
    /*
     * Three copies of the edge draw (station, barrier, transit) invite
     * divergence: a change gets forgotten in one of them, and "urgent items do
     * not enter the shared warehouse" turns out true after a station and false
     * after a transit.
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'ПУТЬ',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        {
          id: 'ПУТЬ',
          kind: 'transit',
          time: { kind: 'exponential', mean: 2 },
          out: [
            { to: 'FAST', prob: 0.5, classes: ['срочный'] },
            { to: 'SLOW', prob: 0.5, classes: ['обычный'] },
          ],
        },
        { id: 'FAST', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SLOW', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(servedOf(net, 'FAST', 'обычный')).toBe(0);
    expect(servedOf(net, 'SLOW', 'срочный')).toBe(0);
    expect(servedOf(net, 'FAST', 'срочный')).toBeGreaterThan(20_000);
    expect(servedOf(net, 'SLOW', 'обычный')).toBeGreaterThan(20_000);
  });
});

describe('Ф54-cls: отказы по маршрутам — ДО прогона, а не молча', () => {
  it('неизвестный id класса на ребре — отказ (опечатка = ребро для никого)', () => {
    expect(() => simulate(split(['сроный'], ['обычный']), LONG)).toThrow(/класса «сроный» в сети нет/);
  });

  it('пустой список классов на ребре — отказ', () => {
    expect(() => simulate(split([], ['обычный']), LONG)).toThrow(/список классов пуст/);
  });

  it('маршрут по классам в сети БЕЗ классов — отказ', () => {
    const net = split(['срочный'], ['обычный']);
    delete (net.nodes[0] as { classes?: unknown }).classes;
    expect(() => simulate(net, LONG)).toThrow(/классов в сети нет/);
  });

  it('класс без единого доступного выхода — отказ, а не застрявшая заявка', () => {
    // both edges are for urgent only: regular items have nowhere to go
    expect(() => simulate(split(['срочный'], ['срочный']), LONG)).toThrow(/для класса «обычный» не открыто/);
  });

  it('тупик по классу ЗА РАСЩЕПИТЕЛЕМ тоже ловится до прогона', () => {
    /*
     * Found by the MUTATION "reachability does not expand a fork": it survived
     * the suite because no scene checked a node that a class reaches THROUGH a
     * fork. Branches inherit the parent's class, so a dead end on a branch is
     * just as much a dead end, and it must not go unreported.
     */
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC',
          kind: 'source',
          interarrival: { kind: 'exponential', mean: 1 / 0.5 },
          route: 'F1',
          classes: [
            { id: 'срочный', share: 0.5, priority: 1 },
            { id: 'обычный', share: 0.5, priority: 2 },
          ],
        },
        { id: 'F1', kind: 'fork', branches: ['A', 'B'] },
        // on branch A regular items have nowhere to go — and they get here precisely through the fork
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1, classes: ['срочный'] }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'J1', prob: 1 }] },
        { id: 'J1', kind: 'join', out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, LONG)).toThrow(/узел «A»[\s\S]*для класса «обычный» не открыто/);
  });

  it('🔴 ВТОРАЯ СТУПЕНЬ маршрута законна: узел, куда класс не доходит, не требует выхода', () => {
    /*
     * A FALSE rejection used to happen here: the requirement "an
     * exit for every class" was checked at EVERY annotated node regardless of
     * whether the class gets there at all. It was impossible to build "urgent →
     * FAST, regular → SLOW, and SLOW splits ITS flow between two warehouses":
     * the engine refused, saying the urgent class would get stuck at SLOW —
     * although urgent items never arrive at SLOW. The feature worked for exactly
     * one branch point.
     */
    const net = split(['срочный'], ['обычный']);
    const slow = net.nodes.find((n) => n.id === 'SLOW') as { out: unknown };
    net.nodes.push({
      id: 'СКЛАД1', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 },
      out: [{ to: 'SINK', prob: 1 }],
    });
    net.nodes.push({
      id: 'СКЛАД2', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 },
      out: [{ to: 'SINK', prob: 1 }],
    });
    slow.out = [
      { to: 'СКЛАД1', prob: 0.5, classes: ['обычный'] },
      { to: 'СКЛАД2', prob: 0.5, classes: ['обычный'] },
    ];
    expect(() => simulate(net, LONG)).not.toThrow();
    // and this is not "the rejection was switched off": a real dead end is still caught
    slow.out = [{ to: 'СКЛАД1', prob: 1, classes: ['срочный'] }];
    expect(() => simulate(net, LONG)).toThrow(/для класса «обычный» не открыто/);
  });
});
