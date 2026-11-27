/**
 * A class's own share on an edge (`Edge.probByClass`).
 *
 * Scene: one flow, two classes split evenly; a branch point GATE → SENIOR / LINE. Pickups (P) go
 * to the senior in 20% of cases, returns (R) — in 70%. The shared `prob` is 50/50: if the engine
 * ignores the field, both classes split evenly, and the test sees that from the COMPOSITION
 * (how many items of each class SENIOR served), not from "the numbers diverged".
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

const RUN: RunCfg = { seed: 777, warmup: 1000, horizon: 41000 };

function net(pbcSenior?: Record<string, number>, pbcLine?: Record<string, number>): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'GATE',
        classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 2 }],
      },
      {
        id: 'GATE', kind: 'station', servers: 5, service: { kind: 'exponential', mean: 0.1 },
        out: [
          { to: 'SENIOR', prob: 0.5, ...(pbcSenior ? { probByClass: pbcSenior } : {}) },
          { to: 'LINE', prob: 0.5, ...(pbcLine ? { probByClass: pbcLine } : {}) },
        ],
      },
      { id: 'SENIOR', kind: 'station', servers: 5, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'LINE', kind: 'station', servers: 5, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const servedAt = (cfg: NetworkCfg, st: string): Record<string, number> => {
  const m = simulate(cfg, RUN).stations.find((s) => s.id === st)!;
  return Object.fromEntries(m.byClass!.map((c) => [c.id, c.served]));
};

describe('У5: своя доля ребра у класса', () => {
  it('выдачи к старшему 20%, возвраты 70% — состав SENIOR по классам отвечает долям', () => {
    const atSenior = servedAt(net({ P: 0.2, R: 0.7 }, { P: 0.8, R: 0.3 }), 'SENIOR');
    const atLine = servedAt(net({ P: 0.2, R: 0.7 }, { P: 0.8, R: 0.3 }), 'LINE');
    // 20 000 items of each class over a window of 40 000 at λ=1 and shares 0.5
    const shareP = atSenior['P']! / (atSenior['P']! + atLine['P']!);
    const shareR = atSenior['R']! / (atSenior['R']! + atLine['R']!);
    expect(shareP).toBeGreaterThan(0.18); expect(shareP).toBeLessThan(0.22);
    expect(shareR).toBeGreaterThan(0.68); expect(shareR).toBeLessThan(0.72);
  });

  it('класс без ключа идёт по общей prob', () => {
    const atSenior = servedAt(net({ R: 0.9 }, { R: 0.1 }), 'SENIOR');
    const atLine = servedAt(net({ R: 0.9 }, { R: 0.1 }), 'LINE');
    const shareP = atSenior['P']! / (atSenior['P']! + atLine['P']!);
    expect(shareP).toBeGreaterThan(0.48); expect(shareP).toBeLessThan(0.52);
  });

  it('явный ноль — ребро классу закрыто: ни одной заявки', () => {
    const atSenior = servedAt(net({ P: 0, R: 0.5 }, { P: 1, R: 0.5 }), 'SENIOR');
    expect(atSenior['P']).toBe(0);
    expect(atSenior['R']!).toBeGreaterThan(9000);
  });

  it('без поля — тот же прогон бит-в-бит, что с полем, повторяющим prob', () => {
    // a field equal to prob turns on the normalizing path — the numbers must match the path without the field
    const a = simulate(net(), RUN);
    const b = simulate(net({ P: 0.5, R: 0.5 }, { P: 0.5, R: 0.5 }), RUN);
    expect(b.stations.map((s) => s.served)).toEqual(a.stations.map((s) => s.served));
  });
});

describe('У5: проверка своей доли — отказ до прогона', () => {
  it('опечатка в id класса', () => {
    expect(() => simulate(net({ X: 0.2 }), RUN)).toThrow(/класса «X», а его в сети нет/);
  });
  it('отрицательная доля / не число', () => {
    expect(() => simulate(net({ P: -0.1 }), RUN)).toThrow(/доля класса «P» = -0.1/);
    expect(() => simulate(net({ P: Number.NaN }), RUN)).toThrow(/доля класса «P» = NaN/);
  });
  it('доля для класса, которому ребро закрыто списком', () => {
    const cfg = net({ R: 0.5 });
    const gate = cfg.nodes[1] as { out: Array<{ classes?: string[] }> };
    gate.out[0]!.classes = ['P'];
    expect(() => simulate(cfg, RUN)).toThrow(/ребро ему закрыто списком классов/);
  });
  it('поле в сети без классов', () => {
    const cfg = net({ P: 0.5 });
    delete (cfg.nodes[0] as { classes?: unknown }).classes;
    expect(() => simulate(cfg, RUN)).toThrow(/классов в сети нет/);
  });
  it('нули на всех выходах класса — застрял бы: отказ, а не тихая потеря', () => {
    expect(() => simulate(net({ P: 0 }, { P: 0 }), RUN)).toThrow(/для класса «P» не открыто ни одно исходящее ребро/);
  });
});
