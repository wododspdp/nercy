/**
 * HOW WORK IS SHARED BETWEEN PEOPLE. The judges are external queueing-theory formulas:
 *  - "wait for one's own performer" with 50/50 shares = two INDEPENDENT M/M/1 with λ/2: Wq = ρ/(μ−λ/2) = 1.8;
 *  - "any free performer" on the same network = M/M/2 (Erlang C): Wq = 0.675.
 * The difference 1.8 versus 0.675 is the price of tying a customer to a person, and it shows as a number.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './sim.js';

const LONG = { seed: 20261106, warmup: 2000, horizon: 202000 };

function net(dispatch?: Record<string, unknown>, speedB = 1, gap = 1): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: gap }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1.2 }, out: [{ to: 'SINK', prob: 1 }], ...(dispatch ? { dispatch } : {}) } as NetworkCfg['nodes'][number],
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: speedB } }],
  };
}
const served = (r: RunResult, id: string) => r.resources!.find((x) => x.id === id)!.served;

describe('У7: раздача работы', () => {
  it('«ждать своего» 50/50 = две независимые M/M/1: Wq ≈ 1.8', () => {
    const r = simulate(net({ mode: 'owner', shares: { A: 1, B: 1 } }), LONG);
    expect(Math.abs(r.stations[0]!.Wq - 1.8)).toBeLessThan(0.12);
  });

  it('«любой свободный» (без поля и явное any) = M/M/2: Wq ≈ 0.675, и это те же числа до бита', () => {
    const none = simulate(net(), LONG);
    const any = simulate(net({ mode: 'any' }), LONG);
    expect(Math.abs(none.stations[0]!.Wq - 0.675)).toBeLessThan(0.05);
    expect(any.leadTimes).toEqual(none.leadTimes);
  });

  it('«ждать своего» 70/30: каждый обслуживает свою долю', () => {
    const r = simulate(net({ mode: 'owner', shares: { A: 0.7, B: 0.3 } }, 1), { ...LONG, horizon: 52000 });
    // with λ·0.7·1.2 = 0.84 < 1 the queue of A is stable; A's share among the served ≈ 0.7
    const a = served(r, 'A'); const b = served(r, 'B');
    expect(Math.abs(a / (a + b) - 0.7)).toBeLessThan(0.02);
  });

  it('по списку приоритета: первый в списке берёт больше, хотя второй быстрее', () => {
    // light load (an arrival every 5): an item is almost always taken by the FIRST free performer in the order
    const def = simulate(net(undefined, 2, 5), LONG);
    const pri = simulate(net({ mode: 'priority', order: ['A', 'B'] }, 2, 5), LONG);
    // by default the fast B comes first; the list puts A first
    expect(served(def, 'B')).toBeGreaterThan(served(def, 'A'));
    expect(served(pri, 'A')).toBeGreaterThan(served(pri, 'B'));
  });

  it('список, совпадающий с прежним рангом, — те же числа до бита', () => {
    const def = simulate(net(undefined, 2), LONG);
    const same = simulate(net({ mode: 'priority', order: ['B', 'A'] }, 2), LONG);
    expect(same.leadTimes).toEqual(def.leadTimes);
  });
});

describe('У7: проверки — отказ до прогона', () => {
  const run = (d: Record<string, unknown>) => () => simulate(net(d), { seed: 1, warmup: 0, horizon: 100 });
  it('опечатка в человеке, повтор, пустой список, неизвестный режим', () => {
    expect(run({ mode: 'priority', order: ['X'] })).toThrow(/«X» нет среди людей с навыком/);
    expect(run({ mode: 'priority', order: ['A', 'A'] })).toThrow(/дважды/);
    expect(run({ mode: 'priority', order: [] })).toThrow(/порядок пуст/);
    expect(run({ mode: 'round' })).toThrow(/неизвестный режим «round»/);
  });
  it('доли: чужой человек, минус, сумма 0', () => {
    expect(run({ mode: 'owner', shares: { X: 1 } })).toThrow(/ждали бы вечно/);
    expect(run({ mode: 'owner', shares: { A: -1, B: 2 } })).toThrow(/доля «A» = -1/);
    expect(run({ mode: 'owner', shares: { A: 0, B: 0 } })).toThrow(/сумма долей 0/);
  });
  it('границы «ждать своего»: конечный буфер, классы — отказ', () => {
    const capped = net({ mode: 'owner', shares: { A: 1, B: 1 } });
    (capped.nodes[1] as { inputCap?: number }).inputCap = 5;
    expect(() => simulate(capped, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/конечном буфере/);
    const cls = net({ mode: 'owner', shares: { A: 1, B: 1 } });
    (cls.nodes[0] as { classes?: unknown }).classes = [{ id: 'x', share: 1, priority: 1 }];
    expect(() => simulate(cls, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/с классами заявок/);
  });
  it('режим на станции со своими приборами — отказ', () => {
    const own = net({ mode: 'any' });
    delete (own.nodes[1] as { staffedBy?: string }).staffedBy;
    delete (own as { resources?: unknown }).resources;
    expect(() => simulate(own, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/только у станции из пула/);
  });
});

describe('У7: находки ревью', () => {
  it('MED: «ждать своего» — причина ожидания по хозяину заявки: хозяин вне смены = «нет в смене»', () => {
    const n = net({ mode: 'owner', shares: { A: 1, B: 1 } }, 1, 2);
    n.resources![1]!.staffing = { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] };
    const m = simulate(n, { seed: 3, warmup: 240, horizon: 24 * 300, telemetry: { bucket: 24, waitCause: true } }).stations[0]!;
    const c = m.waitCause!;
    expect(c.offShift + c.busy + c.blocked + c.other).toBeCloseTo(1, 9);
    // B's items wait at night specifically for B — a noticeable "off shift" share, "other" is almost zero
    expect(c.offShift).toBeGreaterThan(0.3);
    expect(c.other).toBeLessThan(0.02);
    // on arrival: half of the items are assigned to B, who is off shift half of the day → ≈ 0.25
    expect(Math.abs(m.arrivedOffShift! - 0.25)).toBeLessThan(0.03);
  });

  it('LOW: ушедшие по нетерпению не ломают раздачу и не держат хозяина', () => {
    const n = net({ mode: 'owner', shares: { A: 1, B: 1 } });
    n.nodes[0] = { ...(n.nodes[0] as object), patience: { kind: 'exponential', mean: 2 } } as NetworkCfg['nodes'][number];
    const r = simulate(n, { seed: 5, warmup: 100, horizon: 20100 });
    expect(r.abandoned).toBeGreaterThan(100);
    expect(r.departures).toBeGreaterThan(10000);
  });
});
