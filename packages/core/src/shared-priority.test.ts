import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg, type ClassCfg, type NodeCfg } from './sim.js';

/**
 * ITEM CLASSES OF EQUAL PRIORITY IN THE DES: equal priority = ONE shared queue ordered by
 * arrival time, plus a per-class service time per station (`ClassCfg.serviceAt`).
 *
 * All scenes with a hand trace use deterministic times and binary fractions
 * (1.125, 1.875, 0.625 …): compared with `toBe`, no tolerances. The traces contain no ties
 * "arrival at the same instant as an end of service" — checked when computing them, otherwise
 * the answer would depend on the order of events in the heap, not on the discipline.
 */

const RUN: RunCfg = { seed: 1, warmup: 0, horizon: 1000 };
const det = (mean: number) => ({ kind: 'deterministic' as const, mean });

/** a source with ONE class: the item's class is known without a draw — the trace is computed by hand */
function src(id: string, every: number, n: number, route: string, cls: ClassCfg): NodeCfg {
  return { id, kind: 'source', interarrival: det(every), limit: n, route, classes: [cls] };
}

const byCls = (r: ReturnType<typeof simulate>, st: string, c: string) =>
  r.stations.find((s) => s.id === st)!.byClass!.find((x) => x.id === c)!;

/**
 * Hand trace: 2 classes × 2 stations, one server each.
 *   A (class a): arrivals 1, 2, 3.       B (class b): arrivals 1.125, 2.25, 3.375.
 *   S1: a — 1.875, b — 0.625.            S2: a — 0.25,  b — 3.
 * The stations have their own time 100 and class a its own `service` 99 — both are OVERRIDDEN by `serviceAt`.
 *
 * S1 (FIFO across classes): a1 1→2.875; b1 2.875→3.5 (waited 1.75); a2 3.5→5.375 (1.5);
 *   b2 5.375→6 (3.125); a3 6→7.875 (3); b3 7.875→8.5 (4.5).
 *   Wq(a) = (0+1.5+3)/3 = 1.5;  Wq(b) = (1.75+3.125+4.5)/3 = 3.125.
 * S2: a1 2.875→3.125; b1 3.5→6.5; a2 (arrived 5.375) 6.5→6.75 (1.125); b2 (6) 6.75→9.75 (0.75);
 *   a3 (7.875) 9.75→10 (1.875); b3 (8.5) 10→13 (1.5).
 *   Wq(a) = (0+1.125+1.875)/3 = 1;  Wq(b) = (0+0.75+1.5)/3 = 0.75.
 * Lead time (in departure order): a1 2.125, b1 5.375, a2 4.75, b2 7.5, a3 7, b3 9.625.
 *
 * A priority (either of the two) would give a DIFFERENT order: with a ≺ b, a2 would be taken at 2.875;
 * with b ≺ a, b2 at 3.5, and at S2 b3 at 9.75. So the trace distinguishes FIFO from both disciplines.
 */
function trace(prioA = 1, prioB = 1): NetworkCfg {
  const a: ClassCfg = { id: 'a', share: 1, priority: prioA, service: det(99), serviceAt: { S1: det(1.875), S2: det(0.25) } };
  const b: ClassCfg = { id: 'b', share: 1, priority: prioB, serviceAt: { S1: det(0.625), S2: det(3) } };
  return {
    nodes: [
      src('A', 1, 3, 'S1', a),
      src('B', 1.125, 3, 'S1', b),
      { id: 'S1', kind: 'station', servers: 1, service: det(100), out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', kind: 'station', servers: 1, service: det(100), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

describe('В5: ручная трасса 2 вида × 2 станции (равный приоритет, время «вид × станция»)', () => {
  const r = simulate(trace(), RUN);

  it('ожидание по видам на каждой станции = ручной расчёт', () => {
    expect(byCls(r, 'S1', 'a').Wq).toBe(1.5);
    expect(byCls(r, 'S1', 'b').Wq).toBe(3.125);
    expect(byCls(r, 'S2', 'a').Wq).toBe(1);
    expect(byCls(r, 'S2', 'b').Wq).toBe(0.75);
    for (const st of ['S1', 'S2']) for (const c of ['a', 'b']) expect(byCls(r, st, c).served).toBe(3);
  });

  it('время цикла каждой заявки = ручной расчёт (порядок ухода — тоже)', () => {
    expect(r.leadTimes).toEqual([2.125, 5.375, 4.75, 7.5, 7, 9.625]);
    expect(r.departures).toBe(6);
  });

  it('положительный контроль: приоритет a ≺ b и b ≺ a дают ДРУГИЕ числа (трасса различает дисциплины)', () => {
    const ab = simulate(trace(1, 2), RUN);
    const ba = simulate(trace(2, 1), RUN);
    expect(byCls(ab, 'S1', 'b').Wq).not.toBe(3.125);
    expect(byCls(ba, 'S1', 'a').Wq).not.toBe(1.5);
    expect(ab.leadTimes).not.toEqual(r.leadTimes);
    expect(ba.leadTimes).not.toEqual(r.leadTimes);
  });

  it('порядок объявления видов НЕ решает: переставили источники — числа те же', () => {
    const net = trace();
    net.nodes = [net.nodes[1]!, net.nodes[0]!, ...net.nodes.slice(2)];
    const r2 = simulate(net, RUN);
    expect(r2.leadTimes).toEqual(r.leadTimes);
    expect(byCls(r2, 'S1', 'b').Wq).toBe(3.125);
  });
});

describe('В5: время «вид × станция» — что чем перекрывается', () => {
  /** one class, two stations: S1 from `serviceAt`, S2 — the class's own `service`, S3 — the station's time */
  function chain(cls: ClassCfg): NetworkCfg {
    return {
      nodes: [
        src('A', 10, 1, 'S1', cls),
        { id: 'S1', kind: 'station', servers: 1, service: det(1), out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', kind: 'station', servers: 1, service: det(2), out: [{ to: 'S3', prob: 1 }] },
        { id: 'S3', kind: 'station', servers: 1, service: det(4), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
  }
  it('serviceAt > service вида > время станции (цикл = 0.5 + 8 + 8)', () => {
    const r = simulate(chain({ id: 'x', share: 1, priority: 1, service: det(8), serviceAt: { S1: det(0.5) } }), RUN);
    expect(r.leadTimes).toEqual([16.5]);
  });
  it('без service вида: serviceAt на S1, остальное — станции (0.5 + 2 + 4)', () => {
    const r = simulate(chain({ id: 'x', share: 1, priority: 1, serviceAt: { S1: det(0.5) } }), RUN);
    expect(r.leadTimes).toEqual([6.5]);
  });
  it('станция с именем свойства объекта («constructor») без записи в serviceAt берёт своё время', () => {
    const net = chain({ id: 'x', share: 1, priority: 1, serviceAt: { S1: det(0.5) } });
    for (const n of net.nodes) {
      if (n.id === 'S2') n.id = 'constructor';
      if ('out' in n) for (const e of n.out) if (e.to === 'S2') e.to = 'constructor';
    }
    expect(simulate(net, RUN).leadTimes).toEqual([6.5]);
  });
});

describe('В5: равный приоритет без своих времён ≡ сеть без классов (FIFO до бита)', () => {
  const base = (): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.85 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 2, cv: 1.5 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const withKinds = (net: NetworkCfg): NetworkCfg => {
    const x = JSON.parse(JSON.stringify(net)) as NetworkCfg;
    (x.nodes[0] as { classes?: ClassCfg[] }).classes = [
      { id: 'k1', share: 0.6, priority: 3 }, { id: 'k2', share: 0.3, priority: 3 }, { id: 'k3', share: 0.1, priority: 3 },
    ];
    return x;
  };
  const LONG: RunCfg = { seed: 777, warmup: 500, horizon: 20000 };

  it('выделенные приборы: lead-трейс и Wq совпадают точно', () => {
    const a = simulate(base(), LONG);
    const b = simulate(withKinds(base()), LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.stations.map((s) => s.Wq)).toEqual(a.stations.map((s) => s.Wq));
    // and the classes really are separate shelves: served per class sums to the total
    const st = b.stations[0]!;
    expect(st.byClass!.reduce((s, c) => s + c.served, 0)).toBe(st.served);
    expect(st.byClass!.every((c) => c.served > 0)).toBe(true);
  });

  it('с ТЕРПЕНИЕМ (мёртвые записи на разных полках): совпадают точно', () => {
    const p = base();
    (p.nodes[0] as { patience?: unknown }).patience = { kind: 'exponential', mean: 3 };
    const a = simulate(p, LONG);
    const b = simulate(withKinds(p), LONG);
    expect(a.abandoned).toBeGreaterThan(100);
    expect(b.abandoned).toBe(a.abandoned);
    expect(b.leadTimes).toEqual(a.leadTimes);
  });

  it('с ПУЛОМ (двое людей на обе станции): совпадают точно', () => {
    const p = base();
    for (const n of p.nodes) if (n.kind === 'station') n.staffedBy = 'pool';
    p.resources = [{ id: 'r1', skills: { A: 1, B: 1 } }, { id: 'r2', skills: { A: 1, B: 1 } }, { id: 'r3', skills: { A: 1 } }];
    const a = simulate(p, LONG);
    const b = simulate(withKinds(p), LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.stations.map((s) => s.Wq)).toEqual(a.stations.map((s) => s.Wq));
  });

  it('с порядком «старое — первым»: совпадают точно', () => {
    const p = base();
    for (const n of p.nodes) if (n.kind === 'station') n.order = 'oldest';
    const a = simulate(p, LONG);
    const b = simulate(withKinds(p), LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
  });
});

describe('В5: вытеснение — равные НЕ вытесняют друг друга', () => {
  /** a station with preemption; classes from three sources, one item each */
  function pre(cls: { c: ClassCfg; at: number }[], station: Record<string, unknown> = {}): NetworkCfg {
    return {
      nodes: [
        ...cls.map(({ c, at }, i) => src(`Q${i}`, at, 1, 'S', c)),
        { id: 'S', kind: 'station', servers: 1, service: det(5), preemption: 'resume', out: [{ to: 'SINK', prob: 1 }], ...station } as NodeCfg,
        { id: 'SINK', kind: 'sink' },
      ],
    };
  }

  it('равный приоритет: пришедший позже ЖДЁТ, вытеснений 0 (ручная трасса)', () => {
    // a: 1→4 (3); b arrives at 2, waits until 4, 4→5 (1). Wq(b) = 2
    const r = simulate(pre([
      { c: { id: 'a', share: 1, priority: 1, service: det(3) }, at: 1 },
      { c: { id: 'b', share: 1, priority: 1, service: det(1) }, at: 2 },
    ]), RUN);
    expect(r.stations[0]!.preemptions).toBe(0);
    expect(byCls(r, 'S', 'b').Wq).toBe(2);
    expect(r.leadTimes).toEqual([3, 3]);
  });

  it('положительный контроль: b важнее — вытесняет (1 раз), Wq(b) = 0', () => {
    const r = simulate(pre([
      { c: { id: 'a', share: 1, priority: 2, service: det(3) }, at: 1 },
      { c: { id: 'b', share: 1, priority: 1, service: det(1) }, at: 2 },
    ]), RUN);
    expect(r.stations[0]!.preemptions).toBe(1);
    expect(byCls(r, 'S', 'b').Wq).toBe(0);
  });

  /**
   * Levels {h} ≺ {c, d}. c: arrival 1, work 3 → on the server; d: arrival 1.5, waits;
   * h: arrival 2, preempts c (remaining 2), 2→3. At 3 on level {c,d}: c WAS AHEAD (it had already
   * been taken into service) — it resumes 3→5, then d 5→6.
   *   Wq(c) = 0 + (3−2) = 1;  Wq(d) = 5 − 1.5 = 3.5.
   * If the returning c went to the tail of its level: d 3→4, c 4→6 → Wq(d) = 1.5, Wq(c) = 2.
   */
  it('вытесненный встаёт в ГОЛОВУ своего уровня, впереди равного вида другой полки', () => {
    const r = simulate(pre([
      { c: { id: 'c', share: 1, priority: 5, service: det(3) }, at: 1 },
      { c: { id: 'd', share: 1, priority: 5, service: det(1) }, at: 1.5 },
      { c: { id: 'h', share: 1, priority: 1, service: det(1) }, at: 2 },
    ]), RUN);
    expect(r.stations[0]!.preemptions).toBe(1);
    expect(byCls(r, 'S', 'c').Wq).toBe(1);
    expect(byCls(r, 'S', 'd').Wq).toBe(3.5);
    expect(byCls(r, 'S', 'h').Wq).toBe(0);
  });

  /**
   * Level, not shelf number: y is declared FIRST (shelf 0), x second (shelf 1), same
   * priority. x is on the server (1→5), y arrives at 2. Comparing by shelf number would deem y
   * more important and interrupt x; by level they are equal — y waits 2→5.
   */
  it('уровень, а не номер полки: заявка вида y НЕ вытесняет вид x того же приоритета', () => {
    // y is declared FIRST (shelf 0), x second (shelf 1): by shelf numbers y is "more important" than x
    const r = simulate(pre([
      { c: { id: 'y', share: 1, priority: 2, service: det(1) }, at: 2 },
      { c: { id: 'x', share: 1, priority: 2, service: det(4) }, at: 1 },
    ]), RUN);
    expect(r.stations[0]!.preemptions).toBe(0);
    // x 1→5, y waits 2→5
    expect(byCls(r, 'S', 'y').Wq).toBe(3);
  });

  it('жертва — начатый ПОЗЖЕ среди равных по уровню, даже если его полка раньше', () => {
    // two servers: q (arrival 1, work 10) and p (arrival 1.5, work 10) — priority 5, different classes;
    // p is declared first (its shelf precedes q's). h (priority 1) at 2 interrupts p (started LATER):
    // p has done 0.5, waits 2→3, finishes the remaining 9.5 → leaves at 12.5 (lead time 11); q 1→11 (10); h 2→3 (1).
    const r = simulate(pre([
      { c: { id: 'p', share: 1, priority: 5, service: det(10) }, at: 1.5 },
      { c: { id: 'q', share: 1, priority: 5, service: det(10) }, at: 1 },
      { c: { id: 'h', share: 1, priority: 1, service: det(1) }, at: 2 },
    ], { servers: 2 }), RUN);
    expect(r.stations[0]!.preemptions).toBe(1);
    expect(byCls(r, 'S', 'p').Wq).toBe(1);
    expect(byCls(r, 'S', 'q').Wq).toBe(0);
    expect(r.leadTimes.slice().sort((a, b) => a - b)).toEqual([1, 10, 11]);
  });
});

describe('В5: пул — «чья заявка ждёт дольше всех» видит FIFO уровня', () => {
  /**
   * One person R with skills P1 and P2. Classes a and b have the same priority.
   *   Z (class a) → P2: arrivals 1.5 and 3 (a at P2 — 10);  X (class b) → P1: arrival 2.5 (b at P1 — 1);
   *   Y (class a) → P1: arrival 4 (a at P1 — 1).
   * 1.5: R takes a@P2 until 11.5. Waiting: P1 — b(2.5), a(4); P2 — a(3).
   * 11.5: the head of P1 by level FIFO is b(2.5), older than a(3) at P2 → b 11.5→12.5 (waited 9);
   * 12.5: P1 a(4) versus P2 a(3) → P2: 12.5→22.5 (waited 9.5); 22.5: P1 a 22.5→23.5 (waited 18.5).
   * If the head of P1 were taken from the FIRST shelf (a(4)), P2 would win at 11.5 — b would wait 19.
   */
  it('ручная трасса на двух пулевых станциях', () => {
    const a: ClassCfg = { id: 'a', share: 1, priority: 1, serviceAt: { P1: det(1), P2: det(10) } };
    const b: ClassCfg = { id: 'b', share: 1, priority: 1, serviceAt: { P1: det(1), P2: det(10) } };
    const net: NetworkCfg = {
      nodes: [
        { id: 'Z', kind: 'source', interarrival: det(1.5), limit: 2, route: 'P2', classes: [a] },
        { id: 'X', kind: 'source', interarrival: det(2.5), limit: 1, route: 'P1', classes: [b] },
        { id: 'Y', kind: 'source', interarrival: det(4), limit: 1, route: 'P1', classes: [a] },
        { id: 'P1', kind: 'station', servers: 1, staffedBy: 'pool', service: det(100), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'P2', kind: 'station', servers: 1, staffedBy: 'pool', service: det(100), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R', skills: { P1: 1, P2: 1 } }],
    };
    const r = simulate(net, RUN);
    expect(byCls(r, 'P1', 'b').Wq).toBe(9);
    expect(byCls(r, 'P1', 'a').Wq).toBe(18.5);
    expect(byCls(r, 'P2', 'a').Wq).toBe(4.75); // (0 + 9.5) / 2
  });
});

describe('В5: «старое — первым» между видами одного уровня', () => {
  /**
   * B (class b): births 1, 2, 3 → S1b (0.5) → S: arrivals 1.5, 2.5, 3.5.
   * A (class a): birth 1.25 → S1a (3) → S: arrival 4.25.
   * S (1 server, order oldest): b at S — 3, a — 1. b1 1.5→4.5. At 4.5 waiting are b2 (born 2),
   * b3 (3), a1 (1.25) → a1 is the oldest: 4.5→5.5 (waited 0.25); b2 5.5→8.5 (3); b3 8.5→11.5 (5).
   * By arrival at S (FIFO) b2 would be first.
   */
  it('ручная трасса: выбирается самый старший по рождению, а не пришедший раньше на шаг', () => {
    const a: ClassCfg = { id: 'a', share: 1, priority: 1, serviceAt: { S: det(1) } };
    const b: ClassCfg = { id: 'b', share: 1, priority: 1, serviceAt: { S: det(3) } };
    const net: NetworkCfg = {
      nodes: [
        { id: 'B', kind: 'source', interarrival: det(1), limit: 3, route: 'S1b', classes: [b] },
        { id: 'A', kind: 'source', interarrival: det(1.25), limit: 1, route: 'S1a', classes: [a] },
        { id: 'S1b', kind: 'station', servers: 1, service: det(0.5), out: [{ to: 'S', prob: 1 }] },
        { id: 'S1a', kind: 'station', servers: 1, service: det(3), out: [{ to: 'S', prob: 1 }] },
        { id: 'S', kind: 'station', servers: 1, service: det(100), order: 'oldest', out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    expect(byCls(r, 'S', 'a').Wq).toBe(0.25);
    expect(byCls(r, 'S', 'b').Wq).toBe((0 + 3 + 5) / 3);
  });
});

describe('В5: границы и громкие отказы', () => {
  const one = (patch: Partial<ClassCfg>, extra: NodeCfg[] = []): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: det(1), limit: 3, route: 'S', classes: [{ id: 'k', share: 1, priority: 1, ...patch }, { id: 'm', share: 1, priority: 1 }] },
      { id: 'S', kind: 'station', servers: 1, service: det(0.5), out: [{ to: 'SINK', prob: 1 }] },
      ...extra,
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('равный приоритет больше НЕ ошибка', () => {
    expect(() => simulate(one({}), RUN)).not.toThrow();
  });
  it('serviceAt на несуществующий узел — отказ с именем', () => {
    expect(() => simulate(one({ serviceAt: { NOPE: det(1) } }), RUN)).toThrow(/«NOPE».*не станция|нет такой станции/);
  });
  it('serviceAt на узел, который не станция (сток), — отказ', () => {
    expect(() => simulate(one({ serviceAt: { SINK: det(1) } }), RUN)).toThrow(/«SINK»/);
  });
  it('serviceAt с отрицательным временем — отказ', () => {
    expect(() => simulate(one({ serviceAt: { S: det(-1) } }), RUN)).toThrow(/«S»/);
  });
  it('serviceAt с битым распределением (исключение sample) — отказ с адресом', () => {
    expect(() => simulate(one({ serviceAt: { S: { kind: 'bogus', mean: 1 } as unknown as ReturnType<typeof det> } }), RUN))
      .toThrow(/время на станции «S»: sample: неизвестное/);
    expect(() => simulate(one({ serviceAt: { S: det(Number.NaN) } }), RUN)).toThrow(/«S» даёт NaN/);
  });
  it('serviceAt не объект (массив / null) — отказ', () => {
    // otherwise an array would pass as an object with key "0" — and the rejection would be about "station 0", not about the shape
    expect(() => simulate(one({ serviceAt: [det(1)] as unknown as Record<string, never> }), RUN)).toThrow(/serviceAt — нужен объект.*список/);
    expect(() => simulate(one({ serviceAt: null as unknown as Record<string, never> }), RUN)).toThrow(/serviceAt — нужен объект.*null/);
  });
  it('пустой serviceAt допустим и ничего не меняет', () => {
    const a = simulate(one({}), RUN);
    const b = simulate(one({ serviceAt: {} }), RUN);
    expect(b.leadTimes).toEqual(a.leadTimes);
  });
  it('один вид у двух источников с РАЗНЫМ serviceAt — отказ (одна полка, две физики)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: det(1), limit: 2, route: 'S', classes: [{ id: 'k', share: 1, priority: 1, serviceAt: { S: det(1) } }] },
        { id: 'S2', kind: 'source', interarrival: det(1), limit: 2, route: 'S', classes: [{ id: 'k', share: 1, priority: 1, serviceAt: { S: det(2) } }] },
        { id: 'S', kind: 'station', servers: 1, service: det(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, RUN)).toThrow(/РАЗНЫМ временем по станциям/);
    // the same serviceAt (with a different key order) is not rejected
    (net.nodes[1] as { classes: ClassCfg[] }).classes[0]!.serviceAt = { S: det(1) };
    expect(() => simulate(net, RUN)).not.toThrow();
  });
  it('один вид у двух источников: serviceAt у одного есть, у другого нет — отказ', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: det(1), limit: 2, route: 'S', classes: [{ id: 'k', share: 1, priority: 1, serviceAt: { S: det(1) } }] },
        { id: 'S2', kind: 'source', interarrival: det(1), limit: 2, route: 'S', classes: [{ id: 'k', share: 1, priority: 1 }] },
        { id: 'S', kind: 'station', servers: 1, service: det(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, RUN)).toThrow(/РАЗНЫМ временем по станциям/);
  });
  it('равные приоритеты у разных источников — одна общая очередь, не ошибка', () => {
    const net = trace();
    expect(() => simulate(net, RUN)).not.toThrow();
  });
});

describe('В5: терпение на общем уровне — мёртвые сняты со СВОЕЙ полки (ряд по классам)', () => {
  function net(pooled: boolean, kinds: boolean): NetworkCfg {
    const n: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.7 }, route: 'A',
          patience: { kind: 'exponential', mean: 2 },
          ...(kinds ? { classes: [{ id: 'k1', share: 0.3, priority: 1 }, { id: 'k2', share: 0.7, priority: 1 }] } : {}),
        },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    if (pooled) {
      (n.nodes[1] as { staffedBy?: 'pool' }).staffedBy = 'pool';
      n.resources = [{ id: 'R1', skills: { A: 1 } }, { id: 'R2', skills: { A: 1 } }];
    }
    return n;
  }
  const CFG: RunCfg = { seed: 20260930, warmup: 1_000, horizon: 30_000, telemetry: { bucket: 100, byClass: true } };
  for (const pooled of [false, true]) {
    const label = pooled ? 'пул (путь headLive)' : 'свои приборы (путь shiftByPriority)';
    const r = simulate(net(pooled, true), CFG);
    it(`${label}: уходы есть, Σ qLenByClass = qLen, ни одна полка не в минусе`, () => {
      expect(r.abandoned!).toBeGreaterThan(500);
      let worst = 0;
      for (const p of r.series!) {
        worst = Math.max(worst, Math.abs(p.qLenByClass!.reduce((a, b) => a + b, 0) - p.qLen));
        for (const v of p.qLenByClass!) expect(v).toBeGreaterThanOrEqual(0);
      }
      expect(worst).toBeLessThan(1e-9);
    });
    it(`${label}: Lq и уходы — ровно как у сети без классов`, () => {
      const plain = simulate(net(pooled, false), { ...CFG, telemetry: { bucket: 100 } });
      expect(r.stations[0]!.Lq).toBe(plain.stations[0]!.Lq);
      expect(r.abandoned).toBe(plain.abandoned);
    });
  }
});

describe('В5: «старое — первым» + вытеснение: ничья по рождению — вернувшийся ЗА равными', () => {
  /**
   * c and d are both born at 1, priority 5; h (priority 1) arrives at 2 and interrupts whoever
   * is on the server. Within a shelf `insertBy` puts the returning item AFTER those equal by
   * birth; across shelves the enqueue sequence number keeps the same rule. So at 3 the one that waited goes first.
   *   c on the server (1→2, remaining 2): d 3→4, c 4→6 → Wq(d) = 2, Wq(c) = 0 + (4 − 2) = 2.
   *   (if the returning item went ahead: c 3→5, d 5→6 → Wq(d) = 4, Wq(c) = 1)
   */
  it('ручная трасса', () => {
    const net: NetworkCfg = {
      nodes: [
        src('C', 1, 1, 'S', { id: 'c', share: 1, priority: 5, service: det(3) }),
        src('D', 1, 1, 'S', { id: 'd', share: 1, priority: 5, service: det(1) }),
        src('H', 2, 1, 'S', { id: 'h', share: 1, priority: 1, service: det(1) }),
        { id: 'S', kind: 'station', servers: 1, service: det(9), preemption: 'resume', order: 'oldest', out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    expect(r.stations[0]!.preemptions).toBe(1);
    // which of c/d is taken first at 1 depends on event order; the trace above is for c on the server
    expect(byCls(r, 'S', 'c').Wq).toBe(2);
    expect(byCls(r, 'S', 'd').Wq).toBe(2);
  });
});

describe('В5: сверка serviceAt одного класса у двух источников — по ключам', () => {
  it('набор станций у одного — подмножество другого: отказ', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: det(1), limit: 2, route: 'S', classes: [{ id: 'k', share: 1, priority: 1, serviceAt: { S: det(1) } }] },
        { id: 'S2', kind: 'source', interarrival: det(1), limit: 2, route: 'S', classes: [{ id: 'k', share: 1, priority: 1, serviceAt: { S: det(1), T: det(2) } }] },
        { id: 'S', kind: 'station', servers: 1, service: det(0.5), out: [{ to: 'T', prob: 1 }] },
        { id: 'T', kind: 'station', servers: 1, service: det(0.5), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, RUN)).toThrow(/РАЗНЫМ временем по станциям/);
  });
});

describe('В5: уровни не сливаются — важный уровень впереди общего (без вытеснения)', () => {
  /**
   * One server, no preemption. Levels {h} (1) ≺ {a, b} (2).
   * a: arrival 1, work 2 → 1→3. b: arrival 1.5 (waits). h: arrival 2 (waits).
   * At 3 h goes first (more important, though it arrived after b): 3→4, then b 4→5.
   *   Wq(h) = 1, Wq(b) = 2.5. If the levels merged into one FIFO: b 3→4, h 4→5 → Wq(b) = 1.5.
   */
  it('ручная трасса', () => {
    const net: NetworkCfg = {
      nodes: [
        src('A', 1, 1, 'S', { id: 'a', share: 1, priority: 2, service: det(2) }),
        src('B', 1.5, 1, 'S', { id: 'b', share: 1, priority: 2, service: det(1) }),
        src('H', 2, 1, 'S', { id: 'h', share: 1, priority: 1, service: det(1) }),
        { id: 'S', kind: 'station', servers: 1, service: det(9), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    expect(byCls(r, 'S', 'h').Wq).toBe(1);
    expect(byCls(r, 'S', 'b').Wq).toBe(2.5);
    expect(byCls(r, 'S', 'a').Wq).toBe(0);
  });
});

describe('ревью В5 (MED-1): два вытесненных из РАЗНЫХ видов одного уровня возвращаются по порядку начала', () => {
  /**
   * 2 servers, preemptive-resume. x (declared first): arrival 2, work 10; y: arrival 1, work 10.
   * The important h: arrivals 3 and 3.5, work 1.
   * By hand: at 3 x is interrupted (started later, remaining 9), at 3.5 — y (remaining 7.5). At 4 h1's server
   * frees up — y returns first (started earlier): waited 4 − 3.5 = 0.5, leaves at 4 + 7.5 = 11.5 (lead time 10.5).
   * At 4.5 h2's server frees up — x returns: waited 4.5 − 3 = 1.5, leaves at 4.5 + 9 = 13.5 (lead time 11.5).
   * If the shelf (declaration order) decided, x would return first.
   */
  it('ручная трасса', () => {
    const net: NetworkCfg = { nodes: [
      src('X', 2, 1, 'S', { id: 'x', share: 1, priority: 5, service: det(10) }),
      src('Y', 1, 1, 'S', { id: 'y', share: 1, priority: 5, service: det(10) }),
      src('H1', 3, 1, 'S', { id: 'h', share: 1, priority: 1, service: det(1) }),
      src('H2', 3.5, 1, 'S', { id: 'h', share: 1, priority: 1, service: det(1) }),
      { id: 'S', kind: 'station', servers: 2, service: det(99), preemption: 'resume', out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ] } as NetworkCfg;
    const r = simulate(net, RUN);
    expect(byCls(r, 'S', 'y').Wq).toBe(0.5);
    expect(byCls(r, 'S', 'x').Wq).toBe(1.5);
  });
});

describe('ревью В5 (LOW-1): формула Кобхэма для общего уровня согласована с движком', () => {
  it('два вида одного приоритета, λ = 0.4 каждый, S = 1 (экспонента): Wq ≈ R/(1 − σ) = 4 у обоих', async () => {
    const { cobhamWq } = await import('@ops/analytic');
    const f = cobhamWq([
      { id: 'a', lambda: 0.4, meanService: 1, priority: 1 },
      { id: 'b', lambda: 0.4, meanService: 1, priority: 1 },
    ]);
    expect(f.classes.map((c) => c.Wq)).toEqual([expect.closeTo(4, 9), expect.closeTo(4, 9)]);
    const exp = (mean: number) => ({ kind: 'exponential' as const, mean });
    const net: NetworkCfg = { nodes: [
      { id: 'SRC', kind: 'source', interarrival: exp(1 / 0.8), route: 'S', classes: [{ id: 'a', share: 1, priority: 1 }, { id: 'b', share: 1, priority: 1 }] },
      { id: 'S', kind: 'station', servers: 1, service: exp(1), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ] } as NetworkCfg;
    const ws: number[] = [];
    for (let seed = 1; seed <= 5; seed++) {
      const r = simulate(net, { seed, warmup: 2000, horizon: 60000 });
      ws.push(byCls(r, 'S', 'a').Wq, byCls(r, 'S', 'b').Wq);
    }
    const mean = ws.reduce((x, y) => x + y, 0) / ws.length;
    expect(Math.abs(mean - 4) / 4).toBeLessThan(0.08);
  });
});

describe('раунд 8: время вида на станции, куда вид не попадает, — громкое предупреждение', () => {
  const base = (at: Record<string, ReturnType<typeof det>>): NetworkCfg => ({ nodes: [
    src('A', 1, 5, 'S1', { id: 'a', share: 1, priority: 1, serviceAt: at }),
    src('B', 1.5, 5, 'S1', { id: 'b', share: 1, priority: 1 }),
    { id: 'S1', kind: 'station', servers: 1, service: det(0.25), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'S2', kind: 'station', servers: 1, service: det(0.25), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ] } as NetworkCfg);

  it('время на недостижимую станцию — предупреждение с именами вида и станции', () => {
    const r = simulate(base({ S2: det(0.5) }), RUN);
    expect(r.warnings).toEqual(['время вида «a» на станции «S2» задано, но за окно там не обслужено ни одной заявки этого вида — '
      + 'заявки вида туда не приходили (маршрут), ждали за более важными (приоритет) или приходили только в разогреве']);
  });

  it('по предупреждению на КАЖДУЮ такую станцию (не только первую)', () => {
    const net = base({ S2: det(0.5) });
    (net.nodes as Array<{ id: string }>).splice(3, 0, { id: 'S3', kind: 'station', servers: 1, service: det(0.25), out: [{ to: 'SINK', prob: 1 }] } as never);
    const cls = (net.nodes[0] as { classes: Array<{ serviceAt?: Record<string, unknown> }> }).classes[0]!;
    cls.serviceAt = { S2: det(0.5), S3: det(0.5) };
    expect(simulate(net, RUN).warnings?.map((w) => w.match(/станции «(S\d)»/)?.[1])).toEqual(['S2', 'S3']);
  });

  it('время на станцию, где вид бывает, — поля warnings нет вовсе', () => {
    const r = simulate(base({ S1: det(0.5) }), RUN);
    expect('warnings' in r).toBe(false);
  });
});
