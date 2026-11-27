/**
 * SKIPPING A STEP WITH A DELAYED CONSEQUENCE (path memory). A private reference scene: at hand-over the
 * inspection report is skipped in 20% of cases (the "no report" tag); at return a dispute
 * arises for 5% of regular items and 40% of tagged ones. The judge is arithmetic: the dispute share =
 * 0.8·0.05 + 0.2·0.4 = 0.12; without path memory — 0.05.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type Edge } from './sim.js';

const RUN = { seed: 20261106, warmup: 100, horizon: 40100 };
const st = (id: string, out: Edge[]) => ({ id, kind: 'station' as const, servers: 5, service: { kind: 'exponential' as const, mean: 0.1 }, out });

function rentalNet(retOut?: Edge[]): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'GIVE' },
      st('GIVE', [{ to: 'ACT', prob: 0.8 }, { to: 'SKIP', prob: 0.2, tag: 'без акта' }]),
      st('ACT', [{ to: 'RET', prob: 1 }]),
      st('SKIP', [{ to: 'RET', prob: 1 }]),
      st('RET', retOut ?? [{ to: 'SINK', prob: 0.95, probByTag: { 'без акта': 0.6 } }, { to: 'DISPUTE', prob: 0.05, probByTag: { 'без акта': 0.4 } }]),
      { ...st('DISPUTE', [{ to: 'SINK', prob: 1 }]), service: { kind: 'exponential' as const, mean: 3 } },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}
const served = (r: ReturnType<typeof simulate>, id: string) => r.stations.find((s) => s.id === id)!.served;

describe('У9: пропуск шага аукается позже', () => {
  it('доля разборов = 0.8·0.05 + 0.2·0.4 = 0.12 (без памяти пути было бы 0.05)', () => {
    const r = simulate(rentalNet(), RUN);
    expect(Math.abs(served(r, 'DISPUTE') / served(r, 'RET') - 0.12)).toBeLessThan(0.008);
  });

  it('метрика: помеченных ≈ 20% ушедших, и их время прохода больше (разбор дорогой)', () => {
    const r = simulate(rentalNet(), RUN);
    const t = r.tagged!.find((x) => x.tag === 'без акта')!;
    expect(Math.abs(t.departed / r.departures - 0.2)).toBeLessThan(0.01);
    const meanAll = r.leadTimes.reduce((a, b) => a + b, 0) / r.leadTimes.length;
    expect(t.leadMean).toBeGreaterThan(meanAll * 2);
  });

  it('без меток — поля tagged нет; вес по метке, равный prob, — те же числа до бита', () => {
    const plainOut: Edge[] = [{ to: 'SINK', prob: 0.95 }, { to: 'DISPUTE', prob: 0.05 }];
    const plain = simulate(rentalNet(plainOut), RUN);
    const same = simulate(rentalNet([{ to: 'SINK', prob: 0.95, probByTag: { 'без акта': 0.95 } }, { to: 'DISPUTE', prob: 0.05, probByTag: { 'без акта': 0.05 } }]), RUN);
    expect(same.leadTimes).toEqual(plain.leadTimes);
    const noTags = rentalNet(plainOut);
    (noTags.nodes[1] as { out: Edge[] }).out[1]!.tag = undefined;
    expect(simulate(noTags, RUN).tagged).toBeUndefined();
  });

  it('ветви расщепителя наследуют метку; метка ветви переходит к родителю на сборке', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'P0' },
        st('P0', [{ to: 'F', prob: 1, tag: 'до развилки' }]),
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        // branch A carrying the parent's tag goes to X; without it — straight to the join
        st('A', [{ to: 'X', prob: 0, probByTag: { 'до развилки': 1 } }, { to: 'J', prob: 1, probByTag: { 'до развилки': 0 } }]),
        st('X', [{ to: 'J', prob: 1 }]),
        st('B', [{ to: 'J', prob: 1, tag: 'в ветви' }]),
        { id: 'J', kind: 'join', out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, RUN);
    expect(served(r, 'X')).toBe(served(r, 'A'));
    const inBranch = r.tagged!.find((x) => x.tag === 'в ветви')!;
    expect(inBranch.departed).toBe(r.departures);
  });
});

describe('У9: метка сильнее доли класса', () => {
  it('класс P обычно не попадает в разбор (доля 0), но помеченный P — попадает в 40%', () => {
    const n = rentalNet([
      { to: 'SINK', prob: 0.95, probByClass: { P: 1 }, probByTag: { 'без акта': 0.6 } },
      { to: 'DISPUTE', prob: 0.05, probByClass: { P: 0 }, probByTag: { 'без акта': 0.4 } },
    ]);
    (n.nodes[0] as { classes?: unknown }).classes = [{ id: 'P', share: 1, priority: 1 }];
    const r = simulate(n, RUN);
    // only tagged items (20%), and 40% of those → 0.08
    expect(Math.abs(served(r, 'DISPUTE') / served(r, 'RET') - 0.08)).toBeLessThan(0.007);
  });
});

describe('У9: находки ревью — проверка застревания по арифметике движка', () => {
  const base = (out: Edge[], classes = false): NetworkCfg => {
    const n = rentalNet(out);
    if (classes) (n.nodes[0] as { classes?: unknown }).classes = [{ id: 'u', share: 0.5, priority: 1 }, { id: 'v', share: 0.5, priority: 1 }];
    return n;
  };
  const go = (n: NetworkCfg) => () => simulate(n, { seed: 1, warmup: 0, horizon: 50 });
  it('MED: открытое помеченным ребро закрыто списком для класса v — отказ до прогона с классом', () => {
    expect(go(base([{ to: 'DISPUTE', prob: 0.5, classes: ['u'], probByTag: { 'без акта': 1 } }, { to: 'SINK', prob: 0.5, probByTag: { 'без акта': 0 } }], true)))
      .toThrow(/с меткой «без акта» класса «v» все открытые выходы с долей 0/);
  });
  it('MED: днём ночное ребро закрыто — отказ до прогона с моментом', () => {
    expect(go(base([{ to: 'DISPUTE', prob: 0.5, when: { period: 24, windows: [[22, 6]] }, probByTag: { 'без акта': 1 } }, { to: 'SINK', prob: 0.5, probByTag: { 'без акта': 0 } }])))
      .toThrow(/с меткой «без акта» в момент ≈\d/);
  });
  it('MED: ребро без доли метки весит prob, а не 1 — помеченные не уходят молча по prob 0', () => {
    expect(go(base([{ to: 'SINK', prob: 1, probByTag: { 'без акта': 0 } }, { to: 'DISPUTE', prob: 0 }])))
      .toThrow(/с меткой «без акта» все открытые выходы с долей 0/);
  });
});

describe('У9: проверки — отказ до прогона', () => {
  const run = (retOut: Edge[]) => () => simulate(rentalNet(retOut), { seed: 1, warmup: 0, horizon: 50 });
  it('опечатка в метке последствия — отказ (последствие не сработало бы)', () => {
    expect(run([{ to: 'SINK', prob: 0.95 }, { to: 'DISPUTE', prob: 0.05, probByTag: { 'без акт': 0.4 } }])).toThrow(/метки «без акт», но её не ставит ни одно ребро/);
  });
  it('доля < 0 и не число', () => {
    expect(run([{ to: 'SINK', prob: 0.95 }, { to: 'DISPUTE', prob: 0.05, probByTag: { 'без акта': -1 } }])).toThrow(/доля для метки «без акта» = -1/);
  });
  it('все выходы помеченных с долей 0 — застряли бы', () => {
    expect(run([{ to: 'SINK', prob: 0.95, probByTag: { 'без акта': 0 } }, { to: 'DISPUTE', prob: 0.05, probByTag: { 'без акта': 0 } }])).toThrow(/с меткой «без акта» все открытые выходы с долей 0/);
  });
  it('пустая метка', () => {
    const n = rentalNet();
    (n.nodes[1] as { out: Edge[] }).out[1]!.tag = ' ';
    expect(() => simulate(n, { seed: 1, warmup: 0, horizon: 50 })).toThrow(/метка пути пустая/);
  });
});
