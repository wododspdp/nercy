import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg, type ClassCfg, type NodeCfg } from './sim.js';

/**
 * В5 — «ВИД СЛУЧАЯ» В DES: равный приоритет = ОДНА общая очередь по времени прихода,
 * плюс своё время обслуживания «вид × станция» (`ClassCfg.serviceAt`).
 *
 * Все сцены с ручной трассой — на детерминированных временах и двоичных дробях
 * (1.125, 1.875, 0.625 …): сравнение `toBe`, без допусков. Ничьих «приход в тот же миг,
 * что конец обслуживания» в трассах нет — проверено при расчёте, иначе ответ зависел бы от
 * порядка событий в куче, а не от дисциплины.
 */

const RUN: RunCfg = { seed: 1, warmup: 0, horizon: 1000 };
const det = (mean: number) => ({ kind: 'deterministic' as const, mean });

/** источник с ОДНИМ видом: вид заявки известен без розыгрыша — трасса считается руками */
function src(id: string, every: number, n: number, route: string, cls: ClassCfg): NodeCfg {
  return { id, kind: 'source', interarrival: det(every), limit: n, route, classes: [cls] };
}

const byCls = (r: ReturnType<typeof simulate>, st: string, c: string) =>
  r.stations.find((s) => s.id === st)!.byClass!.find((x) => x.id === c)!;

/**
 * Ручная трасса: 2 вида × 2 станции, по одному прибору.
 *   A (вид a): приходы 1, 2, 3.        B (вид b): приходы 1.125, 2.25, 3.375.
 *   S1: a — 1.875, b — 0.625.           S2: a — 0.25,  b — 3.
 * У станций своё время 100 и у вида a своё `service` 99 — оба ПЕРЕКРЫТЫ `serviceAt`.
 *
 * S1 (FIFO между видами): a1 1→2.875; b1 2.875→3.5 (ждал 1.75); a2 3.5→5.375 (1.5);
 *   b2 5.375→6 (3.125); a3 6→7.875 (3); b3 7.875→8.5 (4.5).
 *   Wq(a) = (0+1.5+3)/3 = 1.5;  Wq(b) = (1.75+3.125+4.5)/3 = 3.125.
 * S2: a1 2.875→3.125; b1 3.5→6.5; a2 (пришёл 5.375) 6.5→6.75 (1.125); b2 (6) 6.75→9.75 (0.75);
 *   a3 (7.875) 9.75→10 (1.875); b3 (8.5) 10→13 (1.5).
 *   Wq(a) = (0+1.125+1.875)/3 = 1;  Wq(b) = (0+0.75+1.5)/3 = 0.75.
 * Цикл (в порядке ухода): a1 2.125, b1 5.375, a2 4.75, b2 7.5, a3 7, b3 9.625.
 *
 * Приоритет (любой из двух) дал бы ДРУГОЙ порядок: при a ≺ b в 2.875 взяли бы a2,
 * при b ≺ a в 3.5 — b2, а на S2 в 9.75 — b3. Значит трасса различает FIFO и обе дисциплины.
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
  /** один вид, две станции: S1 из `serviceAt`, S2 — своё `service` вида, S3 — время станции */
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
    // и виды реально разные полки: обслужено по видам в сумме = всего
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
  /** станция с вытеснением; виды из трёх источников по одной заявке */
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
    // a: 1→4 (3); b приходит в 2, ждёт до 4, 4→5 (1). Wq(b) = 2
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
   * Уровни {h} ≺ {c, d}. c: приход 1, работа 3 → на приборе; d: приход 1.5, ждёт;
   * h: приход 2, вытесняет c (остаток 2), 2→3. В 3 на уровне {c,d}: c СТОЯЛ ВПЕРЕДИ (его уже
   * взяли в работу) — продолжает 3→5, потом d 5→6.
   *   Wq(c) = 0 + (3−2) = 1;  Wq(d) = 5 − 1.5 = 3.5.
   * Если бы вернувшийся c встал в хвост своего уровня: d 3→4, c 4→6 → Wq(d) = 1.5, Wq(c) = 2.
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
   * Уровень, а не номер полки: y объявлен ПЕРВЫМ (полка 0), x — вторым (полка 1), приоритет
   * один. x на приборе (1→5), y приходит в 2. Сравнение по номеру полки сочло бы y важнее
   * и прервало бы x; по уровню они равны — y ждёт 2→5.
   */
  it('уровень, а не номер полки: заявка вида y НЕ вытесняет вид x того же приоритета', () => {
    // y объявлен ПЕРВЫМ (полка 0), x — вторым (полка 1): по номерам полок y «важнее» x
    const r = simulate(pre([
      { c: { id: 'y', share: 1, priority: 2, service: det(1) }, at: 2 },
      { c: { id: 'x', share: 1, priority: 2, service: det(4) }, at: 1 },
    ]), RUN);
    expect(r.stations[0]!.preemptions).toBe(0);
    // x 1→5, y ждёт 2→5
    expect(byCls(r, 'S', 'y').Wq).toBe(3);
  });

  it('жертва — начатый ПОЗЖЕ среди равных по уровню, даже если его полка раньше', () => {
    // два прибора: q (приход 1, работа 10) и p (приход 1.5, работа 10) — приоритет 5, разные виды;
    // p объявлен первым (полка раньше q). h (приоритет 1) в 2 прерывает p (начат ПОЗЖЕ):
    // p сделал 0.5, ждёт 2→3, доделывает 9.5 → уходит в 12.5 (цикл 11); q 1→11 (10); h 2→3 (1).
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
   * Один человек R, навыки P1 и P2. Виды a и b — один приоритет.
   *   Z (вид a) → P2: приходы 1.5 и 3 (a на P2 — 10);  X (вид b) → P1: приход 2.5 (b на P1 — 1);
   *   Y (вид a) → P1: приход 4 (a на P1 — 1).
   * 1.5: R берёт a@P2 до 11.5. Ждут: P1 — b(2.5), a(4); P2 — a(3).
   * 11.5: голова P1 по FIFO уровня — b(2.5), она старше a(3) на P2 → b 11.5→12.5 (ждал 9);
   * 12.5: P1 a(4) против P2 a(3) → P2: 12.5→22.5 (ждал 9.5); 22.5: P1 a 22.5→23.5 (ждал 18.5).
   * Если бы голова P1 бралась с ПЕРВОЙ полки (a(4)), в 11.5 выиграла бы P2 — b ждал бы 19.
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
   * B (вид b): рождения 1, 2, 3 → S1b (0.5) → S: приходы 1.5, 2.5, 3.5.
   * A (вид a): рождение 1.25 → S1a (3) → S: приход 4.25.
   * S (1 прибор, order oldest): b на S — 3, a — 1. b1 1.5→4.5. В 4.5 ждут b2 (рожд. 2),
   * b3 (3), a1 (1.25) → старше всех a1: 4.5→5.5 (ждал 0.25); b2 5.5→8.5 (3); b3 8.5→11.5 (5).
   * По приходу на S (FIFO) первым был бы b2.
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
    // массив иначе прошёл бы как объект с ключом «0» — и отказ был бы про «станцию 0», не про форму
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
    // тот же serviceAt (в другом порядке ключей) — не отказ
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
   * c и d родились в 1 (оба), приоритет 5; h (приоритет 1) приходит в 2 и прерывает того,
   * кто на приборе. Внутри полки `insertBy` ставит вернувшегося ПОСЛЕ равных по рождению;
   * между полками то же правило держит номер постановки. Значит в 3 первым идёт ждавший.
   *   на приборе c (1→2, остаток 2): d 3→4, c 4→6 → Wq(d) = 2, Wq(c) = 0 + (4 − 2) = 2.
   *   (если бы вернувшийся встал впереди: c 3→5, d 5→6 → Wq(d) = 4, Wq(c) = 1)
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
    // кто из c/d первым взят в 1 — порядок событий; трасса выше — для c на приборе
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
   * Один прибор, без вытеснения. Уровни {h} (1) ≺ {a, b} (2).
   * a: приход 1, работа 2 → 1→3. b: приход 1.5 (ждёт). h: приход 2 (ждёт).
   * В 3 первым идёт h (важнее, хоть и пришёл позже b): 3→4, потом b 4→5.
   *   Wq(h) = 1, Wq(b) = 2.5. Если бы уровни слились в одну FIFO: b 3→4, h 4→5 → Wq(b) = 1.5.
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
   * 2 прибора, вытеснение с возобновлением. x (объявлен первым): приход 2, работа 10; y: приход 1, работа 10.
   * Важный h: приходы 3 и 3.5, работа 1.
   * Руками: в 3 прерван x (начат позже, остаток 9), в 3.5 — y (остаток 7.5). В 4 освобождается прибор h1 —
   * первым возвращается y (начат раньше): ждал 4 − 3.5 = 0.5, уходит 4 + 7.5 = 11.5 (цикл 10.5).
   * В 4.5 освобождается h2 — возвращается x: ждал 4.5 − 3 = 1.5, уходит 4.5 + 9 = 13.5 (цикл 11.5).
   * Если бы решала полка (порядок объявления), первым вернулся бы x.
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
