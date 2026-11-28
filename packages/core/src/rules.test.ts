/**
 * Regression tests for trigger rules and the DBR/CONWIP "rope".
 *
 * This block has NO analytic reference: the system is controlled over time, and
 * no closed forms exist for it. So the tests rest on conservation laws and on
 * COMPARING two runs rather than on a formula:
 *
 *  1. equivalence — a network without rules runs bit-for-bit as before;
 *  2. a rule really fires and really releases (does not get stuck);
 *  3. THE ROPE DOES NOT LOSE DEMAND: everything held either enters or is reported;
 *  4. the cost is stated: waiting outside the system does not vanish from the lead time.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

const RUN: RunCfg = { seed: 4242, warmup: 2000, horizon: 42000 };

/**
 * A tandem: a fast entry S1 and a bottleneck S2. Without the rope items pile up
 * in the S2 queue; with the rope the release is held until the bottleneck clears.
 */
function tandem(rope?: { above: number; below?: number }): NetworkCfg {
  const net: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.85 }, route: 'S1' },
      { id: 'S1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.4 }, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  if (rope) {
    net.rules = [{
      id: 'верёвка',
      when: { kind: 'queue', station: 'S2', above: rope.above, ...(rope.below !== undefined ? { below: rope.below } : {}) },
      then: { kind: 'hold', source: 'SRC' },
    }];
  }
  return net;
}

describe('Ф50-Б5 эквивалентность: сеть без правил — как прежде', () => {
  it('пустой список правил и отсутствие поля дают побитово одно и то же', () => {
    const a = simulate(tandem(), RUN);
    const withEmpty = tandem();
    withEmpty.rules = [];
    const b = simulate(withEmpty, RUN);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.throughput).toBe(a.throughput);
  });

  it('поле rules НЕ появляется в результате, когда правил нет', () => {
    expect(simulate(tandem(), RUN).rules).toBeUndefined();
  });
});

describe('Ф50-Б5 правило живёт: срабатывает, отпускает, не залипает', () => {
  it('срабатывает много раз и отпускает — доля активности строго между 0 и 1', () => {
    const r = simulate(tandem({ above: 5, below: 2 }), RUN);
    const rule = r.rules![0]!;
    expect(rule.fired).toBeGreaterThan(10);
    expect(rule.activeShare).toBeGreaterThan(0.01);
    expect(rule.activeShare).toBeLessThan(0.99);   // not stuck forever
    expect(r.hold![0]!.held).toBeGreaterThan(50);
  });

  /**
   * HYSTERESIS. With a single threshold the rule chatters: fired — the queue is
   * one shorter — released — fired again. The measurement shows the difference
   * in the NUMBER OF FIRINGS on one and the same network.
   */
  it('широкий гистерезис уменьшает дребезг в разы', () => {
    const tight = simulate(tandem({ above: 5 }), RUN).rules![0]!;              // below = above
    const wide = simulate(tandem({ above: 5, below: 1 }), RUN).rules![0]!;
    expect(tight.fired).toBeGreaterThan(wide.fired * 2);
    // while both configurations really work
    expect(wide.fired).toBeGreaterThan(5);
  });

  it('порог отпускания ВЫШЕ порога включения — громкий отказ (иначе не отпустит никогда)', () => {
    const bad = tandem({ above: 3, below: 9 });
    expect(() => simulate(bad, RUN)).toThrow(/не отпустит никогда/);
  });
});

describe('Ф50-Б5 верёвка НЕ теряет спрос — она переносит ожидание', () => {
  /**
   * The main test of the block. The rope must CONSERVE the flow: whatever is held
   * has either entered or stands in a reported queue at the end of the window. If
   * held items simply vanished, "the rope reduced WIP" would be bought with
   * discarded demand — the same "survivor metric" defect yet again.
   */
  it('пропускная способность НЕ падает: тот же поток на выходе', () => {
    const free = simulate(tandem(), RUN);
    const roped = simulate(tandem({ above: 5, below: 2 }), RUN);
    expect(roped.throughput).toBeGreaterThan(free.throughput * 0.97);
    expect(roped.dropped).toBe(0);
    // and nobody is lost: those waiting to enter are reported on a separate line
    expect(roped.hold![0]!.heldAtEnd).toBeGreaterThanOrEqual(0);
  });

  it('WIP внутри системы падает — это и есть смысл верёвки', () => {
    const free = simulate(tandem(), RUN);
    const roped = simulate(tandem({ above: 5, below: 2 }), RUN);
    expect(roped.Lsystem).toBeLessThan(free.Lsystem * 0.8);
    // the queue at the bottleneck is shorter too
    expect(roped.stations[1]!.Lq).toBeLessThan(free.stations[1]!.Lq * 0.8);
  });

  /**
   * THE COST, stated as a number. It got calmer inside, but the waiting did not
   * vanish: it moved OUTSIDE the perimeter. Whoever looks only at station Lq sees
   * success; whoever looks at the customer's lead time sees no improvement.
   */
  it('ожидание вне системы НЕ исчезает из времени прохода', () => {
    const free = simulate(tandem(), RUN);
    const roped = simulate(tandem({ above: 5, below: 2 }), RUN);
    const hold = roped.hold![0]!;
    expect(hold.heldTime).toBeGreaterThan(0);
    expect(hold.heldMean).toBeGreaterThan(0.1);
    // lead time is counted from ARRIVAL, so the holding cannot be hidden
    expect(roped.leadMean).toBeGreaterThan(free.leadMean * 0.85);
  });

  it('чем туже верёвка, тем меньше WIP и тем длиннее очередь снаружи', () => {
    const loose = simulate(tandem({ above: 12, below: 6 }), RUN);
    const tightRope = simulate(tandem({ above: 2, below: 1 }), RUN);
    expect(tightRope.Lsystem).toBeLessThan(loose.Lsystem);
    expect(tightRope.hold![0]!.heldMean).toBeGreaterThan(loose.hold![0]!.heldMean);
    // the flow is conserved in both cases — the rope does not cut demand
    expect(tightRope.throughput).toBeGreaterThan(loose.throughput * 0.95);
  });
});

/**
 * Findings of an INDEPENDENT REVIEW. The main one — items got STUCK forever with
 * two rules on one source: the hold queue belonged to a rule and was drained
 * only when that very rule released while the others were silent.
 */
describe('Ф50-Б5 ревью: спрос сохраняется при ЛЮБОМ числе правил', () => {
  /** Finite demand: if an item got stuck, the balance at the end shows it. */
  const twoRules = (): NetworkCfg => {
    const net = tandem();
    (net.nodes.find((n) => n.id === 'SRC') as { limit?: number }).limit = 60;
    (net.nodes.find((n) => n.id === 'SRC') as { interarrival: unknown }).interarrival = { kind: 'exponential', mean: 1 / 0.9 };
    net.rules = [
      { id: 'горло', when: { kind: 'queue', station: 'S2', above: 3, below: 1 }, then: { kind: 'hold', source: 'SRC' } },
      { id: 'conwip', when: { kind: 'wip', above: 6, below: 2 }, then: { kind: 'hold', source: 'SRC' } },
    ];
    return net;
  };

  it('B-1: ни одна заявка не зависает навсегда (замер ревью: 20 из 60 не вошли)', () => {
    // on 20 seeds: arrived == entered, nobody waiting at the end, demand exhausted
    for (let seed = 1; seed <= 20; seed++) {
      const r = simulate(twoRules(), { seed, warmup: 0, horizon: 100000 });
      const hold = r.hold![0]!;
      expect(hold.offered, `seed=${seed}`).toBe(60);
      expect(hold.heldAtEnd, `seed=${seed}`).toBe(0);
      expect(r.arrivals, `seed=${seed}`).toBe(60);
      expect(r.departures, `seed=${seed}`).toBe(60);
    }
  });

  it('B-1: очередь удержания ОБЩАЯ — оба правила видят одно и то же число ждущих', () => {
    const r = simulate(twoRules(), { seed: 17, warmup: 0, horizon: 100000 });
    expect(r.rules).toHaveLength(2);
    expect(r.hold).toHaveLength(1);           // one queue, not one per rule
    expect(r.hold![0]!.source).toBe('SRC');
  });

  it('M-4: знаменатель НАЗВАН — пришло = вошло + ждут в конце', () => {
    const r = simulate(twoRules(), { seed: 3, warmup: 0, horizon: 100000 });
    const hold = r.hold![0]!;
    expect(hold.offered).toBe(r.arrivals + hold.heldAtEnd);
    expect(hold.held).toBeGreaterThan(0);     // holds really happened
    expect(hold.held).toBeLessThanOrEqual(hold.offered);
  });

  it('M-2: ожидание вне системы клампится по окну (не больше самого окна)', () => {
    const net = tandem({ above: 2, below: 1 });
    const r = simulate(net, { seed: 5, warmup: 900, horizon: 1000 });
    const hold = r.hold![0]!;
    // the mean wait of one held item cannot exceed the window length
    if (hold.held > 0) expect(hold.heldTime / hold.held).toBeLessThanOrEqual(100);
    // and Little's law for the EXTERNAL queue: heldMean·window ≈ heldTime (up to the tails)
    expect(hold.heldMean * 100).toBeGreaterThan(hold.heldTime * 0.5);
  });

  /**
   * Patience is NOT spent while an item is held — a modelling assumption ("the
   * rope controls the release of WORK, not the retention of the customer").
   * Measured: otherwise the rope "saves" 11% of abandoned leads and "raises" the
   * flow by 5%. The assumption must be VISIBLE in the result, not live in a code
   * comment.
   */
  it('H-2: верёвка + терпение — допущение объявлено в результате', () => {
    const net = tandem({ above: 2, below: 1 });
    (net.nodes.find((n) => n.id === 'SRC') as { patience?: unknown }).patience = { kind: 'exponential', mean: 4 };
    const r = simulate(net, RUN);
    expect(r.hold![0]!.patienceIgnored).toBe(true);
    // without patience there is no flag — otherwise it would mean nothing
    expect(simulate(tandem({ above: 2, below: 1 }), RUN).hold![0]!.patienceIgnored).toBeUndefined();
  });

  /**
   * The threshold is STRICT — "hold when MORE than above". The mutation to `>=`
   * used to survive: a shift by one was invisible. The scene is deterministic so
   * that the difference is caught by arithmetic, not by statistics.
   */
  it('L-1: порог строгий — при значении РОВНО above правило молчит', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'A', limit: 4 },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 10 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      // threshold 2: exactly 2 items in the queue — too early to hold
      rules: [{ id: 'r', when: { kind: 'queue', station: 'A', above: 2, below: 1 }, then: { kind: 'hold', source: 'SRC' } }],
    };
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 50 });
    /*
     * Arrivals at 1, 2, 3, 4; service 10 — the queue grows 0→1→2→3.
     * With the STRICT threshold 2 no hold ever happens: when the rule first sees
     * a queue of 3, there is nobody left to arrive (the limit is exhausted).
     * The mutation to `>=` would fire at a queue of 2 and hold the fourth item —
     * the difference shows in the HOLD count, not in the firing counter.
     */
    expect(r.hold![0]!.held).toBe(0);
    expect(r.hold![0]!.offered).toBe(4);
    expect(r.departures).toBe(4);           // all demand served
  });

  /**
   * Window gates. `fired` and `held` are counted ONLY within the observation
   * window — otherwise warm-up events leak into the report (the same pitfall as
   * with `dropped`).
   */
  it('L-2: срабатывания и задержания считаются ПО ОКНУ, а не за весь прогон', () => {
    const net = tandem({ above: 2, below: 1 });
    const full = simulate(net, { seed: 8, warmup: 0, horizon: 20000 });
    const late = simulate(net, { seed: 8, warmup: 10000, horizon: 20000 });
    // the window is half as long — roughly half as many firings and holds
    expect(late.rules![0]!.fired).toBeLessThan(full.rules![0]!.fired * 0.65);
    expect(late.rules![0]!.fired).toBeGreaterThan(full.rules![0]!.fired * 0.35);
    expect(late.hold![0]!.held).toBeLessThan(full.hold![0]!.held * 0.65);
    expect(late.hold![0]!.held).toBeGreaterThan(full.hold![0]!.held * 0.35);
  });

  /**
   * The former test "heldAtEnd ≥ 0" was DECORATION — true for any counter. Check
   * it meaningfully: with a tight rope and finite demand somebody MUST be waiting
   * at the end of the window, and that number matches the balance.
   */
  it('L-3: «не вошли» — реальное число, а не всегда ноль', () => {
    const net = tandem({ above: 1, below: 0 });
    (net.nodes.find((n) => n.id === 'SRC') as { interarrival: unknown }).interarrival = { kind: 'exponential', mean: 1 / 5 };
    const r = simulate(net, { seed: 2, warmup: 0, horizon: 300 });
    const hold = r.hold![0]!;
    expect(hold.heldAtEnd).toBeGreaterThan(5);           // the outside queue is real
    expect(hold.offered).toBe(r.arrivals + hold.heldAtEnd);
  });

  it('M-1: «срабатываний» — это ПОЖАРЫ, а не бухгалтерия выпуска', () => {
    const net = tandem();
    // degenerate CONWIP: the rule never switches off
    net.rules = [{ id: 'always', when: { kind: 'wip', above: 0, below: 0 }, then: { kind: 'hold', source: 'SRC' } }];
    const r = simulate(net, RUN);
    expect(r.rules![0]!.activeShare).toBeGreaterThan(0.99);
    // this used to report "16 267 firings" for a rule that never switched off
    expect(r.rules![0]!.fired).toBeLessThan(5);
  });
});

describe('Ф50-Б5 конфигурация: отказ ГРОМКИЙ', () => {
  it('условие на несуществующую станцию и удержание несуществующего источника', () => {
    const badStation = tandem({ above: 5 });
    (badStation.rules![0]!.when as { station: string }).station = 'НЕТУ';
    expect(() => simulate(badStation, RUN)).toThrow(/такой станции нет/);

    const badSource = tandem({ above: 5 });
    badSource.rules![0]!.then = { kind: 'hold', source: 'НЕТУ' };
    expect(() => simulate(badSource, RUN)).toThrow(/источника «НЕТУ» в сети нет/);
  });

  it('пустой id, дубликат, отрицательный порог, неизвестное действие', () => {
    const empty = tandem({ above: 5 });
    empty.rules![0]!.id = '  ';
    expect(() => simulate(empty, RUN)).toThrow(/пустой id/);

    const dup = tandem({ above: 5 });
    dup.rules!.push({ ...dup.rules![0]! });
    expect(() => simulate(dup, RUN)).toThrow(/id повторяется/);

    const neg = tandem({ above: 5 });
    (neg.rules![0]!.when as { above: number }).above = -1;
    expect(() => simulate(neg, RUN)).toThrow(/порог срабатывания/);

    const weird = tandem({ above: 5 });
    (weird.rules![0]!.then as { kind: string }).kind = 'взорвать';
    expect(() => simulate(weird, RUN)).toThrow(/действие «взорвать» неизвестно/);

    // the twin check for the CONDITION KIND was not covered — the mutation survived
    const badWhen = tandem({ above: 5 });
    (badWhen.rules![0]!.when as { kind: string }).kind = 'погода';
    expect(() => simulate(badWhen, RUN)).toThrow(/условие «погода» неизвестно/);
  });

  it('условие по WIP работает так же, как по очереди', () => {
    const net = tandem();
    net.rules = [{ id: 'conwip', when: { kind: 'wip', above: 4, below: 2 }, then: { kind: 'hold', source: 'SRC' } }];
    const r = simulate(net, RUN);
    expect(r.rules![0]!.fired).toBeGreaterThan(10);
    // CONWIP caps work in progress: the mean number in the system is below the threshold
    expect(r.Lsystem).toBeLessThan(5);
  });
});
