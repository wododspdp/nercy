/**
 * The loop "threshold → reaction → delay". The tests:
 *  1. backward compatibility: a rule without the new fields and a rule with `delay: 0` give the same numbers; a
 *     "+people" rule that never fires does not change the physics;
 *  2. "+people on a step" really adds capacity: an overloaded step without the rule builds a queue, with it — does not;
 *  3. capacity INVARIANT: mean capacity of the step = base (shift) + added person-time ÷ window. A double
 *     engagement (a stale reaction event) or forgetting to remove the people breaks it;
 *  4. a delay worsens the loop (a larger queue), and a delay longer than the run = no reaction at all;
 *  5. an alarm that cleared by itself during the delay is cancelled and counted;
 *  6. "hold the entry" with a delay starts holding later — it holds fewer items;
 *  7. the step's utilization is divided by the capacity integral (with the added people), ρ ≤ 1;
 *  8. rejections are loud and in words.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg, type TriggerRule } from './sim.js';

const RUN: RunCfg = { seed: 77, warmup: 500, horizon: 20500 };
const WINDOW = RUN.horizon - RUN.warmup;

/** entry λ = 1 → step S (1 person, time 1.5 — overloaded ×1.5) → exit */
function overloaded(rules?: TriggerRule[], opts: { cvExp?: boolean; staffing?: NetworkCfg['nodes'][number] extends never ? never : unknown } = {}): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, service: { kind: opts.cvExp ? 'exponential' : 'deterministic', mean: 1.5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    ...(rules ? { rules } : {}),
  };
}
const boost = (extra: Partial<TriggerRule> = {}, above = 3, below = 0): TriggerRule => ({
  id: 'подмога', when: { kind: 'queue', station: 'S', above, below }, then: { kind: 'staff', station: 'S', add: 1 }, ...extra,
});
const S = (r: ReturnType<typeof simulate>) => r.stations.find((x) => x.id === 'S')!;
const rule = (r: ReturnType<typeof simulate>) => r.rules![0]!;

describe('В4: обратная совместимость', () => {
  it('«+люди», которое не срабатывает никогда, физику не меняет', () => {
    const a = simulate(overloaded(), RUN);
    const b = simulate(overloaded([boost({}, 1e9, 1e9)]), RUN);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.throughput).toBe(a.throughput);
    expect(rule(b).fired).toBe(0);
    expect(rule(b).addedTime).toBe(0);
    expect(S(b).rho).toBeCloseTo(S(a).rho, 9); // the denominator is the capacity integral, numerically the same
  });

  it('задержка 0 — то же, что без поля (ключ «снято» появляется, числа — те же)', () => {
    const hold: TriggerRule = { id: 'верёвка', when: { kind: 'wip', above: 5, below: 2 }, then: { kind: 'hold', source: 'SRC' } };
    const a = simulate(overloaded([hold]), RUN);
    const b = simulate(overloaded([{ ...hold, delay: 0 }]), RUN);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(rule(b).fired).toBe(rule(a).fired);
    expect(rule(a).cancelled).toBeUndefined();
    expect(rule(b).cancelled).toBe(0);
  });
});

describe('🔴 В4: «+люди на шаг»', () => {
  it('без правила очередь растёт без предела, с правилом — держится у порога', () => {
    const none = simulate(overloaded(), RUN);
    const ctl = simulate(overloaded([boost()]), RUN);
    expect(S(none).Lq).toBeGreaterThan(1000);
    expect(S(ctl).Lq).toBeLessThan(5);
    expect(rule(ctl).fired).toBeGreaterThan(10);
    const share = rule(ctl).activeShare;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(1);
  });

  it('ИНВАРИАНТ: средняя мощность = 1 + добавленное ÷ окно; добавленное = add × время включённости', () => {
    for (const delay of [undefined, 0.7, 3]) {
      const r = simulate(overloaded([boost(delay === undefined ? {} : { delay })], { cvExp: true }), RUN);
      const st = S(r);
      // added = engaged × add + the PAID tail of removed people finishing their work
      expect(rule(r).addedTime).toBeGreaterThanOrEqual(rule(r).activeShare * WINDOW - 1e-6);
      expect(st.serversMean).toBeCloseTo(1 + rule(r).addedTime! / WINDOW, 9);
      expect(st.serversMax).toBe(2);
      expect(st.rho).toBeLessThanOrEqual(1 + 1e-12);
    }
  });

  it('add = 2 — мощность растёт на два', () => {
    const r = simulate(overloaded([{ ...boost(), then: { kind: 'staff', station: 'S', add: 2 } }]), RUN);
    expect(rule(r).addedTime).toBeGreaterThanOrEqual(2 * rule(r).activeShare * WINDOW - 1e-6);
    expect(S(r).serversMean).toBeCloseTo(1 + rule(r).addedTime! / WINDOW, 9);
    expect(S(r).serversMax).toBe(3);
  });

  it('загрузка — по интегралу мощности: заняты ÷ (база + добавленные)', () => {
    const r = simulate(overloaded([boost()]), RUN);
    const st = S(r);
    // time 1.5 is deterministic: busy time = 1.5 × served ≈ throughput × window × 1.5
    expect(st.rho).toBeCloseTo((r.throughput * WINDOW * 1.5) / (st.serversMean! * WINDOW), 1);
    expect(st.rho).toBeLessThan(1);
  });
});

describe('🔴 В4: задержка реакции', () => {
  it('задержка ухудшает контур: очередь больше, чем при мгновенной реакции', () => {
    const fast = simulate(overloaded([boost()]), RUN);
    const slow = simulate(overloaded([boost({ delay: 8 })]), RUN);
    expect(S(slow).Lq).toBeGreaterThan(S(fast).Lq + 1);
  });

  it('задержка дольше прогона — реакции нет: как без правила', () => {
    const none = simulate(overloaded(), RUN);
    const never = simulate(overloaded([boost({ delay: 1e9 })]), RUN);
    expect(never.leadTimes).toEqual(none.leadTimes);
    expect(rule(never).fired).toBe(0);
  });

  it('тревога, рассосавшаяся за время задержки, снимается и считается', () => {
    // flow below capacity: the queue does exceed 1 at times but usually drains by itself — with a delay the alarms are cancelled
    const light: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.8 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      rules: [boost({ delay: 2 }, 1, 0)],
    };
    const r = simulate(light, RUN);
    expect(rule(r).cancelled).toBeGreaterThan(50);
    expect(rule(r).fired).toBeGreaterThan(10);
    // without a delay there is nothing to cancel
    const instant = simulate({ ...light, rules: [boost({ delay: 0 }, 1, 0)] }, RUN);
    expect(rule(instant).cancelled).toBe(0);
  });

  it('🔴 ревью 6aef862 (H1): «придержать вход» с задержкой держит потолок при выпуске отложенных', () => {
    // reproduction: S (exp. 1.5) → T (exp. 0.9), λ = 1, wip > 4 → hold; with a delay there used to be 1723 in the system
    const tandem = (delay?: number): NetworkCfg => ({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1.5 }, out: [{ to: 'T', prob: 1 }] },
        { id: 'T', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.9 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      rules: [{ id: 'верёвка', when: { kind: 'wip', above: 4, below: 2 }, then: { kind: 'hold', source: 'SRC' }, ...(delay !== undefined ? { delay } : {}) }],
    });
    const now = simulate(tandem(), RUN);
    expect(now.Lsystem).toBeLessThan(5);
    for (const d of [0.001, 1, 3]) {
      const late = simulate(tandem(d), RUN);
      // a delay adds overshoot above the cap (new items enter while we react), but not a release of the whole queue
      expect(late.Lsystem).toBeLessThan(10);
      expect(late.Lsystem).toBeGreaterThanOrEqual(now.Lsystem - 0.5);
      expect(rule(late).fired).toBeGreaterThan(10);
    }
  });
});

describe('В4: «+люди» поверх смены', () => {
  it('мощность = смена + добавленные (инвариант со сменами)', () => {
    const net = overloaded([boost({ delay: 1 })], { cvExp: true });
    const st = net.nodes.find((n) => n.id === 'S')! as Extract<NetworkCfg['nodes'][number], { kind: 'station' }>;
    st.staffing = { period: 24, steps: [{ until: 12, servers: 2 }, { until: 24, servers: 1 }] };
    const r = simulate(net, RUN);
    const base = (2 * 12 + 1 * 12) / 24; // the window is a multiple of the period up to the warm-up
    const noRule = simulate({ ...net, rules: [] }, RUN);
    expect(S(noRule).serversMean).toBeCloseTo(base, 2);
    expect(S(r).serversMean).toBeCloseTo(S(noRule).serversMean! + rule(r).addedTime! / WINDOW, 9);
    expect(S(r).serversMax).toBe(3);
  });
});

describe('В4: отказы — громко', () => {
  const pooled: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'P', skills: { S: 1 } }],
  };
  it.each([
    [{ ...boost(), then: { kind: 'staff' as const, station: 'НЕТ', add: 1 } }, /шага «НЕТ» в сети нет/],
    [{ ...boost(), then: { kind: 'staff' as const, station: 'S', add: 0 } }, /целое число ≥ 1/],
    [{ ...boost(), then: { kind: 'staff' as const, station: 'S', add: 1.5 } }, /целое число ≥ 1/],
    [boost({ delay: -1 }), /задержка реакции -1/],
    [boost({ delay: Number.NaN }), /задержка реакции NaN/],
    [boost({ delay: Number.POSITIVE_INFINITY }), /задержка реакции Infinity/],
  ])('%#', (r, why) => {
    expect(() => simulate(overloaded([r as TriggerRule]), RUN)).toThrow(why);
  });
  it('шаг пула — отказ с причиной', () => {
    expect(() => simulate({ ...pooled, rules: [boost()] }, RUN)).toThrow(/ведут люди пула/);
  });
});

describe('🔴 В4: тревога и её событие реакции (детерминированные всплески)', () => {
  /** an arrival exactly every 1; the step: 5 units without people (the queue builds up to 5) → 5 units with three (drains in ~1) */
  const bursts = (delay: number, offLen = 5, period = 10): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S' },
      { id: 'S', kind: 'station', servers: 3, staffing: { period, steps: [{ until: offLen, servers: 0 }, { until: period, servers: 3 }] }, service: { kind: 'deterministic', mean: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    rules: [{ id: 'R', when: { kind: 'queue', station: 'S', above: 3, below: 0 }, then: { kind: 'staff', station: 'S', add: 1 }, delay }],
  });
  const RUN_B: RunCfg = { seed: 1, warmup: 0, horizon: 1000, telemetry: { bucket: 100, waitCause: true } };

  it('снятая тревога людей не добавляет: каждая из 100 снята, реакций 0', () => {
    for (const d of [4, 9.5, 10.3, 10.5, 10.7, 12]) {
      // d > 10 — the reaction event of the first alarm arrives when the NEXT one is already active: it must not engage
      const r = simulate(bursts(d), RUN_B);
      expect([d, rule(r).fired, rule(r).cancelled, rule(r).addedTime]).toEqual([d, 0, 100, 0]);
    }
  });

  it('включились — работа начинается сразу: ожидание при свободном человеке («прочее») — 0', () => {
    // 10 units without people: the alarm is not cancelled, the reaction after 0.5 finds a queue
    const r = simulate(bursts(0.5, 10, 20), RUN_B);
    expect(rule(r).fired).toBeGreaterThan(10);
    expect(S(r).waitCause!.other).toBe(0);
  });
});

describe('🔴 В4: задержка не отменяет реакцию при сплошной перегрузке', () => {
  it('пока тревога идёт, таймер не перезаводится: при задержке 8 очередь ограничена', () => {
    const none = simulate(overloaded(), RUN);
    const slow = simulate(overloaded([boost({ delay: 8 })]), RUN);
    expect(S(none).Lq).toBeGreaterThan(1000);
    expect(S(slow).Lq).toBeLessThan(50);
    expect(rule(slow).fired).toBeGreaterThan(10);
  });
});

describe('🔴 ревью 6aef862 (H2): снятые люди дорабатывают ЗА ДЕНЬГИ и в мощности', () => {
  it('add = 3: загрузка ≤ 1, мощность = 1 + добавленное ÷ окно (хвост оплачен)', () => {
    for (const cvExp of [false, true]) for (const delay of [undefined, 2]) {
      const r = simulate(overloaded([{ ...boost(delay === undefined ? {} : { delay }), then: { kind: 'staff', station: 'S', add: 3 } }], { cvExp }), RUN);
      expect(S(r).rho).toBeLessThanOrEqual(1 + 1e-9);
      expect(S(r).serversMean).toBeCloseTo(1 + rule(r).addedTime! / WINDOW, 9);
      // there is a tail: more is paid than "engaged × 3"
      expect(rule(r).addedTime!).toBeGreaterThan(3 * rule(r).activeShare * WINDOW);
    }
  });
});

describe('ревью 6aef862 (H2): повторное включение во время доработки не плодит людей', () => {
  it('мощность ни в один момент не выше «база + add» (недоработавшие возвращаются, а не зовутся новые)', () => {
    const r = simulate(overloaded([{ ...boost(), then: { kind: 'staff', station: 'S', add: 3 } }]), { ...RUN, telemetry: { bucket: 0.25 } });
    const caps = r.series!.filter((p) => p.node === 'S').map((p) => p.servers!);
    expect(caps.length).toBeGreaterThan(1000);
    expect(Math.max(...caps)).toBeLessThanOrEqual(4 + 1e-9);
    expect(Math.max(...caps)).toBeGreaterThan(3.5);
  });
});
