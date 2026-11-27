/**
 * An AI agent as a performer in the SHARED pool next to people: the outcome of a pass depends on who served it.
 *
 * The tests compare against ANOTHER configuration (a known scene — a routing edge of the step), not against itself:
 *  - a sole agent with escalation share p ≡ a step with an edge p to the people's step — bit-for-bit (the same `routeRng` stream);
 *  - rework q ≡ a loop edge q; together — edges [p, q, remainder];
 *  - an agent of speed k ≡ a `servers: 1` step with time ÷ k;
 *  - in a mixed pool ONLY the agent's passes escalate: flow to people = escalated ≈ p · (served by the agent).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg, type ResourceCfg } from './sim.js';
import { validateResources, ResourceError } from './resources.js';

const RUN: RunCfg = { seed: 777, warmup: 0, horizon: 3000 };

/** Entry → A (pool) → SINK; H — the people's step (own servers) → SINK. */
function scene(resources: ResourceCfg[], outA: Array<{ to: string; prob: number }> = [{ to: 'SINK', prob: 1 }], meanA = 0.5): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: meanA }, out: outA },
      { id: 'H', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources,
  };
}

/** The result without resource fields (the known scene has none) — for a bit-for-bit comparison of the physics. */
const physics = (net: NetworkCfg, run: RunCfg = RUN) => {
  const r = simulate(net, run);
  return JSON.stringify({ st: r.stations, d: r.departures, w: r.leadMean, lt: r.leadTimes, l: r.Lsystem, served: r.resources?.map((x) => x.served) });
};

describe('П3б агент в пуле: эквивалентность известным сценам', () => {
  it('эскалация p у агента-единственного ≡ ребро p на шаг людей — бит-в-бит', () => {
    const agent = scene([{ id: 'bot', skills: { A: 1 }, agent: { escalateShare: 0.3, escalateTo: 'H' } }]);
    const known = scene([{ id: 'bot', skills: { A: 1 } }], [{ to: 'H', prob: 0.3 }, { to: 'SINK', prob: 0.7 }]);
    expect(physics(agent)).toBe(physics(known));
  });

  it('переделка q ≡ ребро-петля q — бит-в-бит', () => {
    const agent = scene([{ id: 'bot', skills: { A: 1 }, agent: { reworkShare: 0.25 } }]);
    const known = scene([{ id: 'bot', skills: { A: 1 } }], [{ to: 'A', prob: 0.25 }, { to: 'SINK', prob: 0.75 }]);
    expect(physics(agent)).toBe(physics(known));
  });

  it('эскалация p + переделка q ≡ рёбра [p на людей, q петля, остаток] — бит-в-бит', () => {
    const agent = scene([{ id: 'bot', skills: { A: 2 }, agent: { escalateShare: 0.2, reworkShare: 0.1, escalateTo: 'H' } }]);
    const known = scene([{ id: 'bot', skills: { A: 2 } }], [{ to: 'H', prob: 0.2 }, { to: 'A', prob: 0.1 }, { to: 'SINK', prob: 0.7 }]);
    expect(physics(agent)).toBe(physics(known));
  });

  it('исход поверх развилки шага: остаток делят прежние выходы в прежней пропорции (среднее)', () => {
    // A → X 0.5 / SINK 0.5; escalation 0.2 → flow to X ≈ 0.8·0.5·λ
    const net = scene([{ id: 'bot', skills: { A: 1 }, agent: { escalateShare: 0.2, escalateTo: 'H' } }], [{ to: 'X', prob: 0.5 }, { to: 'SINK', prob: 0.5 }]);
    net.nodes.splice(3, 0, { id: 'X', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] });
    const r = simulate(net, { seed: 5, warmup: 0, horizon: 40_000 });
    const a = r.stations.find((s) => s.id === 'A')!.served;
    const x = r.stations.find((s) => s.id === 'X')!.served;
    expect(x / a).toBeGreaterThan(0.4 * 0.97);
    expect(x / a).toBeLessThan(0.4 * 1.03);
  });

  it('агент скорости k ≡ шаг servers:1 со временем ÷ k (в допуске 1e-9)', () => {
    const k = 4;
    const agent = scene([{ id: 'bot', skills: { A: k } }], undefined, 2);
    const known: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 2 / k }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'H', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const ra = simulate(agent, RUN);
    const rk = simulate(known, RUN);
    expect(ra.departures).toBe(rk.departures);
    expect(Math.abs(ra.leadMean - rk.leadMean) / rk.leadMean).toBeLessThan(1e-9);
    expect(ra.stations[0]!.served).toBe(rk.stations[0]!.served);
  });

  it('исход с нулевыми долями (agent: {}) — тот же прогон, что без поля, и без счётчиков', () => {
    const plain = scene([{ id: 'h1', skills: { A: 1 } }, { id: 'h2', skills: { A: 0.5 } }]);
    const zero = scene([{ id: 'h1', skills: { A: 1 }, agent: {} }, { id: 'h2', skills: { A: 0.5 }, agent: { escalateShare: 0, reworkShare: 0 } }]);
    expect(JSON.stringify(simulate(zero, RUN))).toBe(JSON.stringify(simulate(plain, RUN)));
    expect(simulate(zero, RUN).resources![0]).not.toHaveProperty('escalated');
  });
});

describe('П3б смешанный пул: исход по тому, кто обслужил', () => {
  const mixed = (order: string[]): NetworkCfg => {
    const net = scene([
      { id: 'h1', skills: { A: 1 } },
      { id: 'bot', skills: { A: 2 }, agent: { escalateShare: 0.4, escalateTo: 'H' } },
    ], undefined, 1.2);
    (net.nodes[1] as { dispatch?: unknown }).dispatch = { mode: 'priority', order };
    return net;
  };

  it('поток к людям = escalated агента ≈ p · (обслужено агентом); проходы человека не эскалируют', () => {
    const r = simulate(mixed(['bot', 'h1']), { seed: 11, warmup: 0, horizon: 30_000 });
    const bot = r.resources!.find((x) => x.id === 'bot')!;
    const h1 = r.resources!.find((x) => x.id === 'h1')!;
    const toH = r.stations.find((s) => s.id === 'H')!.served;
    expect(h1.served).toBeGreaterThan(1000); // the person really did serve
    expect(bot.escalated! / bot.served).toBeGreaterThan(0.4 * 0.97);
    expect(bot.escalated! / bot.served).toBeLessThan(0.4 * 1.03);
    // only escalations arrive at H (no warm-up; at the horizon — at most 2 not yet started)
    expect(Math.abs(toH - bot.escalated!)).toBeLessThanOrEqual(2);
    // if all passes escalated, H would receive 0.4·(bot + h1)
    expect(toH).toBeLessThan(0.4 * (bot.served + h1.served) * 0.9);
    expect(h1).not.toHaveProperty('escalated');
    expect(bot.reworked).toBe(0);
  });

  it('правило раздачи: «сначала агенту» даёт агенту больше проходов, чем «сначала людям»', () => {
    const first = simulate(mixed(['bot', 'h1']), RUN).resources!.find((x) => x.id === 'bot')!.served;
    const last = simulate(mixed(['h1', 'bot']), RUN).resources!.find((x) => x.id === 'bot')!.served;
    expect(first).toBeGreaterThan(last * 1.2);
  });

  it('счётчики исхода — только за окно (как served): при длинном прогреве доли те же', () => {
    const net = scene([{ id: 'bot', skills: { A: 1 }, agent: { escalateShare: 0.3, reworkShare: 0.2, escalateTo: 'H' } }]);
    const r = simulate(net, { seed: 3, warmup: 20_000, horizon: 24_000 });
    const b = r.resources![0]!;
    // without the window gate the counters would also accumulate the warm-up — the share would be ×6
    expect(b.escalated! / b.served).toBeGreaterThan(0.3 * 0.9);
    expect(b.escalated! / b.served).toBeLessThan(0.3 * 1.1);
    expect(b.reworked! / b.served).toBeGreaterThan(0.2 * 0.9);
    expect(b.reworked! / b.served).toBeLessThan(0.2 * 1.1);
  });

  it('пул только из людей рядом с агентом на ДРУГОЙ станции: её прогон не трогает ГСЧ маршрута людей', () => {
    // B is a pool step served by people; the agent is on A. B's passes are done by people → no outcome is drawn: B splits its route as without the agent
    const base = scene([{ id: 'h1', skills: { A: 1, B: 1 } }, { id: 'bot', skills: { A: 1 } }]);
    base.nodes[1] = { ...(base.nodes[1] as object), out: [{ to: 'B', prob: 1 }] } as NetworkCfg['nodes'][number];
    base.nodes.splice(2, 0, { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.3 }, out: [{ to: 'SINK', prob: 0.5 }, { to: 'H', prob: 0.5 }] });
    const withAgent = structuredClone(base);
    withAgent.resources![1]!.agent = { reworkShare: 0.0001 };
    const rb = simulate(base, RUN);
    const ra = simulate(withAgent, RUN);
    // rework 1e-4 barely changes the picture, but the flow to H comes only from B (people); B's draw uses the same stream
    expect(Math.abs(ra.stations.find((s) => s.id === 'H')!.served - rb.stations.find((s) => s.id === 'H')!.served)).toBeLessThan(rb.stations.find((s) => s.id === 'H')!.served * 0.05);
  });
});

describe('П3б проверка исхода агента: отказ громкий', () => {
  const net = (agent: unknown): NetworkCfg => scene([{ id: 'bot', skills: { A: 1 }, agent: agent as ResourceCfg['agent'] }]);
  it('доля ≥ 1 / отрицательная / не число — ошибка', () => {
    expect(() => validateResources(net({ escalateShare: 1, escalateTo: 'H' }))).toThrow(/escalateShare = 1/);
    expect(() => validateResources(net({ reworkShare: -0.1 }))).toThrow(/reworkShare = -0.1/);
    expect(() => validateResources(net({ reworkShare: 'x' }))).toThrow(ResourceError);
    // a numeric string from foreign JSON is not a share (otherwise u < '0.5' would compare a string)
    expect(() => validateResources(net({ reworkShare: '0.5' }))).toThrow(/reworkShare = 0.5/);
  });
  it('сумма долей ≥ 1 — ошибка; 0.99 — проходит', () => {
    expect(() => validateResources(net({ escalateShare: 0.5, reworkShare: 0.5, escalateTo: 'H' }))).toThrow(/в сумме ≥ 1/);
    expect(() => validateResources(net({ escalateShare: 0.5, reworkShare: 0.49, escalateTo: 'H' }))).not.toThrow();
  });
  it('эскалация без шага / на сток / на несуществующий — ошибка; без доли эскалации шаг не нужен', () => {
    expect(() => validateResources(net({ escalateShare: 0.2 }))).toThrow(/эскалация «undefined»/);
    expect(() => validateResources(net({ escalateShare: 0.2, escalateTo: 'SINK' }))).toThrow(/нужна станция/);
    expect(() => validateResources(net({ escalateShare: 0.2, escalateTo: 'NOPE' }))).toThrow(/нужна станция/);
    expect(() => validateResources(net({ reworkShare: 0.2 }))).not.toThrow();
  });
  it('исход не объект — ошибка', () => {
    expect(() => validateResources(net(5))).toThrow(/исход агента — объект/);
  });
});
