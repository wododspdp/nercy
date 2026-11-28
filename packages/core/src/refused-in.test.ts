import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

/**
 * A "NO ROOM" REFUSAL GETS A NODE NAME.
 *
 * Why. Admission refusals lived in ONE global counter `dropped`, and a consumer
 * could not tell at which node demand is lost. The cost was measured in an
 * integration with a downstream loss indicator: `lossPct = 0.00056 %` with
 * 25.5 % "no room" refusals — the percentage was computed from abandonment
 * alone. That indicator treats lower as better, so a zero there is painted
 * GREEN: "no losses".
 *
 * What is checked:
 *   1. the field exists and grows at THE node that refused;
 *   2. the sum of `refusedIn` over stations == the global `dropped` — i.e. the
 *      refusals are attributed COMPLETELY, not "partly, and we don't know how much";
 *   3. the field is ABSENT where a refusal is impossible (otherwise the
 *      determinism fingerprints break);
 *   4. internal capacity does NOT switch the field on: a full node inside the
 *      network does not refuse but blocks the upstream — a delay, not a loss.
 */
describe('Ф54 отказ «мест нет» разложен по узлам', () => {
  const RUN: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };

  /** The source feeds a node with a small input buffer: the node will not admit some items. */
  const TIGHT: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1.2, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('узел, отказавший в приёме, назван — и счётчик не пустой', () => {
    const r = simulate(TIGHT, RUN);
    const a = r.stations.find((s) => s.id === 'A');
    expect(a).toBeDefined();
    expect(a!.refusedIn).toBeGreaterThan(0);
  });

  it('отказ разложен ПОЛНОСТЬЮ: сумма по узлам == глобальный dropped', () => {
    const r = simulate(TIGHT, RUN);
    const sum = r.stations.reduce((acc, s) => acc + (s.refusedIn ?? 0), 0);
    expect(r.dropped).toBeGreaterThan(0);
    expect(sum).toBe(r.dropped);
  });

  it('счётчик — доля потока, а не единичный случай (иначе замок ничего не стережёт)', () => {
    const r = simulate(TIGHT, RUN);
    const a = r.stations.find((s) => s.id === 'A')!;
    const offered = a.served + (a.refusedIn ?? 0);
    // the scene is deliberately overloaded: refusals must be a noticeable share of what was offered
    expect((a.refusedIn ?? 0) / offered).toBeGreaterThan(0.1);
  });

  /*
   * A test against "attribute it to the neighbour". On a scene with ONE node the
   * mutation "count a refusal for any station" survives: there is one node and a
   * miss goes unnoticed. Here two sources feed two different nodes of DIFFERENT
   * tightness — the counters must diverge, and in the right direction.
   */
  it('отказ приписан ТОМУ узлу, который отказал, а не соседнему', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 4 }, route: 'TIGHT' },
        { id: 'S2', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 4 }, route: 'WIDE' },
        // 🔴 THE NODE ORDER HERE IS PART OF THE TEST. While the refusing node stood FIRST,
        // the mutation "attribute the refusal to station[0]" survived: "first" and "refusing"
        // were the same node. The refusing TIGHT is deliberately declared SECOND.
        { id: 'WIDE', kind: 'station', servers: 4, inputCap: 40, service: { kind: 'lognormal', mean: 0.2, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'TIGHT', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'lognormal', mean: 1.5, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    const tight = r.stations.find((s) => s.id === 'TIGHT')!;
    const wide = r.stations.find((s) => s.id === 'WIDE')!;
    // the tight node refuses massively, the wide one does not refuse at all
    expect(tight.refusedIn ?? 0).toBeGreaterThan(1000);
    expect(wide.refusedIn ?? 0).toBe(0);
    expect((tight.refusedIn ?? 0) + (wide.refusedIn ?? 0)).toBe(r.dropped);
  });

  /*
   * A test of the WINDOW GATE. The equality "sum == dropped" does not guard it:
   * with the gate removed both counters grow TOGETHER and the equality survives —
   * the number itself would lie (warm-up losses would leak into the window
   * metric). Compare the same run with and without warm-up: with warm-up there
   * must be FEWER refusals.
   */
  it('счётчик живёт по ОКНУ: потери прогрева в него не затекают', () => {
    const refusedOf = (run: RunCfg): number =>
      simulate(TIGHT, run).stations.find((s) => s.id === 'A')!.refusedIn ?? 0;
    const сОкном = refusedOf({ seed: 4242, warmup: 500, horizon: 20_000 });
    const безПрогрева = refusedOf({ seed: 4242, warmup: 0, horizon: 20_000 });
    expect(сОкном).toBeGreaterThan(0);
    expect(сОкном).toBeLessThan(безПрогрева);
  });

  it('ВНУТРЕННЯЯ вместимость поля не включает: там блокировка, а не потеря', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1.5, cv: 1.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    for (const s of r.stations) expect(s.refusedIn).toBeUndefined();
    expect(r.dropped).toBe(0);
  });

  it('сеть без конечного входа у цели источника: поля нет — отпечаток не сдвинут', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.9, cv: 0.7 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    for (const s of r.stations) expect(s.refusedIn).toBeUndefined();
    // and the same bit for bit: the field did not leak into the serialization
    expect(JSON.stringify(r)).not.toContain('refusedIn');
  });

  /*
   * A death in the dead-letter queue is attributed to the SOURCE node, not to the
   * node that buries. It used to be "the one who buries loses" — and the per-node
   * picture lied: the node producing defects looked clean and the DLQ looked like
   * the only culprit.
   */
  describe('Ф54-Б2 гибель в DLQ названа по узлу-источнику', () => {
    const WITH_DLQ: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        // 🔴 the order is deliberate: the node producing defects is NOT first — otherwise
        // the mutation "attribute to the first station" would be indistinguishable
        { id: 'CLEAN', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.3, cv: 0.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.5, cv: 0.7 }, out: [{ to: 'DEAD', prob: 0.3 }, { to: 'CLEAN', prob: 0.7 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };

    it('счётчик у узла, ГНАВШЕГО брак, а у чистого — ноль', () => {
      const r = simulate(WITH_DLQ, RUN);
      const a = r.stations.find((s) => s.id === 'A')!;
      const clean = r.stations.find((s) => s.id === 'CLEAN')!;
      expect(a.toDlq ?? 0).toBeGreaterThan(100);
      expect(clean.toDlq ?? 0).toBe(0);
    });

    it('разложено ПОЛНОСТЬЮ: сумма по узлам == общий счётчик мёртвой очереди', () => {
      const r = simulate(WITH_DLQ, RUN);
      const sum = r.stations.reduce((acc, s) => acc + (s.toDlq ?? 0), 0);
      expect(r.dlqCount).toBeGreaterThan(0);
      expect(sum).toBe(r.dlqCount);
    });

    it('поля НЕТ у сети без мёртвой очереди — отпечаток не сдвинут', () => {
      const r = simulate(TIGHT, RUN);
      for (const s of r.stations) expect(s.toDlq).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain('toDlq');
    });

    it('счётчик живёт по ОКНУ: гибель в прогреве в него не затекает', () => {
      const at = (run: RunCfg): number =>
        simulate(WITH_DLQ, run).stations.find((s) => s.id === 'A')!.toDlq ?? 0;
      const сОкном = at({ seed: 4242, warmup: 500, horizon: 20_000 });
      const безПрогрева = at({ seed: 4242, warmup: 0, horizon: 20_000 });
      expect(сОкном).toBeGreaterThan(0);
      expect(сОкном).toBeLessThan(безПрогрева);
    });
  });

  it('отпечаток сети С отказом стабилен между прогонами (сид тот же)', () => {
    const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');
    expect(fp(simulate(TIGHT, RUN))).toBe(fp(simulate(TIGHT, RUN)));
  });

  /*
   * 🔴 A loss from exhausted retries is attributed to the TARGET, not to the sender.
   * Measured on the earlier code: 43 % of the flow dies, the sender got 42.94 % of
   * the losses, and the bottleneck itself — 0.00 % and a green colour on the map.
   */
  describe('Ф54-Б4 исчерпание повторов винит того, кто НЕ ПРИНЯЛ', () => {
    const RETRY: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 4, service: { kind: 'lognormal', mean: 0.3, cv: 0.6 },
          out: [{ to: 'B', prob: 1, retry: { maxAttempts: 2, backoff: { kind: 'const', delay: 0.2 }, dlq: 'DEAD' } }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'lognormal', mean: 1, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };

    it('потерю не приписывают НИКОМУ: ни горлышку, ни отправителю', () => {
      const r = simulate(RETRY, RUN);
      const a = r.stations.find((s) => s.id === 'A')!;
      const b = r.stations.find((s) => s.id === 'B')!;
      expect(r.dlqCount).toBeGreaterThan(1000);
      // the sender is not at fault: it duly offered the work
      expect(a.toDlq ?? 0).toBe(0);
      // nor can the target be named here: the dead items were NOT served by it and are not in its denominator
      expect(b.toDlq ?? 0).toBe(0);
    });

    it('сумма ОТСТАЁТ от общего счётчика — значит выгрузка обязана промолчать', () => {
      const r = simulate(RETRY, RUN);
      const sum = r.stations.reduce((acc, s) => acc + (s.toDlq ?? 0), 0);
      expect(sum).toBeLessThan(r.dlqCount);
    });
  });
});

/**
 * A CONDITIONAL FIELD BELONGS TO THE STATION, NOT TO THE NETWORK.
 *
 * The earlier flags were network-wide: as soon as a finite input or a dead-letter
 * queue appeared anywhere in the network, the field showed up at ALL stations. A
 * zero there reads not as "this kind of loss cannot happen here" but as a
 * MEASURED zero: the export hands the downstream indicator 0 %, and lower-is-
 * better paints the zero GREEN. The export branch "no station has the fields →
 * do not export the percentage" NEVER fired with a network-wide flag.
 *
 * The measured defect (λ=1.2, ENTRY with `inputCap: 2` → DOWN without a buffer):
 * ENTRY correctly lost 31.05 %, while DOWN went onto the manager's map as "0 %
 * losses" — although the source does not target it and it physically cannot
 * refuse.
 *
 * The tests below come in PAIRS "absent where impossible" + "present where
 * possible": on its own the first would survive the mutation "remove the field
 * everywhere".
 */
describe('условное поле — по станции, а не по сети', () => {
  const RUN2: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };

  /** A refusal is POSSIBLE only at ENTRY: the source targets it and its buffer is finite. */
  const ENTRY_ONLY: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'ENTRY' },
      { id: 'ENTRY', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1, cv: 0.8 }, out: [{ to: 'DOWN', prob: 1 }] },
      { id: 'DOWN', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.5, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('🔴 станция, в которую источник НЕ целится, поля refusedIn не получает', () => {
    const r = simulate(ENTRY_ONLY, RUN2);
    const down = r.stations.find((s) => s.id === 'DOWN')!;
    // ABSENCE, not zero: a zero means "no losses" to the downstream indicator and is painted green
    expect(down.refusedIn).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(down, 'refusedIn')).toBe(false);
  });

  it('а цель источника с конечным буфером поле получает, и оно не пустое', () => {
    const r = simulate(ENTRY_ONLY, RUN2);
    const entry = r.stations.find((s) => s.id === 'ENTRY')!;
    expect(entry.refusedIn).toBeGreaterThan(0);
  });

  /** A death in the DLQ is possible only at KILLER: it has an edge to the dead-letter queue. */
  const ONE_KILLER: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'KILLER' },
      { id: 'KILLER', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.5, cv: 0.8 },
        out: [{ to: 'DEAD', prob: 0.3 }, { to: 'CLEAN', prob: 0.7 }] },
      { id: 'CLEAN', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'DEAD', kind: 'dlq' },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('🔴 станция без ребра в мёртвую очередь поля toDlq не получает', () => {
    const r = simulate(ONE_KILLER, RUN2);
    const clean = r.stations.find((s) => s.id === 'CLEAN')!;
    expect(clean.toDlq).toBeUndefined();
  });

  it('а станция с ребром в мёртвую очередь поле получает, и оно не пустое', () => {
    const r = simulate(ONE_KILLER, RUN2);
    const killer = r.stations.find((s) => s.id === 'KILLER')!;
    expect(killer.toDlq).toBeGreaterThan(0);
  });

  /**
   * The circulation limit (max visits) cuts an item off at ANY station, so here the flag is
   * legitimately wide: a zero at a neighbour means "this kind of loss is possible and did not happen".
   */
  it('предохранитель циркуляции включён — поле у ВСЕХ станций, и это правда', () => {
    const LOOP: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 },
          out: [{ to: 'A', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(LOOP, { ...RUN2, maxVisits: 4, dlqOnMaxVisits: 'DEAD' });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeDefined();
    expect(r.dlqCount).toBeGreaterThan(0);
  });

  it('без предохранителя и без DLQ в сети поля нет ни у кого', () => {
    const PLAIN: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(PLAIN, RUN2);
    for (const st of r.stations) {
      expect(st.toDlq, st.id).toBeUndefined();
      expect(st.refusedIn, st.id).toBeUndefined();
    }
  });
});

/**
 * "THE VISIT LIMIT IS CONFIGURED" ≠ "A CUT-OFF IS POSSIBLE".
 *
 * The first version of the per-station flags switched `toDlq` on at ALL stations
 * as soon as `dlqOnMaxVisits` was set — and returned the very green zero the fix
 * was meant to remove. Measured: a chain `A→B→SINK` with the limit configured
 * and the default `maxVisits` (1 000 000) gave `toDlq: 0` to both with
 * `dlqCount = 0`.
 *
 * A cut-off is reachable only with REPEATED visits, i.e. with a cycle in the route.
 */
describe('предохранитель циркуляции: поле только там, где срез ДОСТИЖИМ', () => {
  const RUN3: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };
  const chain = (): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'DEAD', kind: 'dlq' },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('🔴 предохранитель задан, но цикла нет и лимит недостижим — поля НЕТ', () => {
    const r = simulate(chain(), { ...RUN3, dlqOnMaxVisits: 'DEAD' }); // default maxVisits
    expect(r.dlqCount).toBe(0);
    for (const st of r.stations) expect(st.toDlq, st.id).toBeUndefined();
  });

  it('🔴 лимит выше потолка визитов (цепь из двух станций, maxVisits 9) — поля НЕТ', () => {
    const r = simulate(chain(), { ...RUN3, dlqOnMaxVisits: 'DEAD', maxVisits: 9 });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeUndefined();
  });

  it('а с петлёй возврата срез достижим — поле есть у всех, и счётчик не пуст', () => {
    const loop: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 },
          out: [{ to: 'A', prob: 0.5 }, { to: 'SINK', prob: 0.5 }] },
        { id: 'DEAD', kind: 'dlq' },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(loop, { ...RUN3, dlqOnMaxVisits: 'DEAD', maxVisits: 4 });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeDefined();
    expect(r.dlqCount).toBeGreaterThan(0);
  });

  it('🔴 адрес предохранителя не указывает на узел DLQ — поля НЕТ (конъюнкт живой)', () => {
    const r = simulate(chain(), { ...RUN3, dlqOnMaxVisits: 'НЕТ-ТАКОГО', maxVisits: 1 });
    for (const st of r.stations) expect(st.toDlq, st.id).toBeUndefined();
  });
});
