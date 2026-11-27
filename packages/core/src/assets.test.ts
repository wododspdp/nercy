/**
 * SHARED ASSETS (room / machine / lift). Verified against known answers.
 *
 *  - without the field and with an empty set — the previous run bit-for-bit;
 *  - a set of one NON-limiting asset — the previous step bit-for-bit (own server and pool);
 *  - the asset is the only constraint: 10 doctors + 2 rooms ≡ 2 servers bit-for-bit in waiting and lead time;
 *  - congestion at the narrower one: 2 doctors + 1 room (and 1 doctor + 3 rooms, and two assets) — M/M/1, Wq = ρ/(μ−λ);
 *  - a room shared by two steps: never more in use than capacity at any moment, FIFO hand-out — both steps see
 *    one M/M/1 with λ = λ1 + λ2 (Wq of both ≈ 1.5), i.e. neither step starves;
 *  - "consultation → procedure in the same room" with a zero buffer does not stall (the room is handed over with the item);
 *  - asset schedule: a closed room takes no work, and opening drains the queue at once.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const RUN = { seed: 11, warmup: 2_000, horizon: 202_000 };

/** one step: λ, own servers `servers` (or a pool of `people` persons), assets `assets` and the set `needs` */
const one = (o: { lam: number; servers?: number; people?: number; needs?: string[]; assets?: Array<{ id: string; capacity: number }> }): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / o.lam), route: 'S' },
    {
      id: 'S', kind: 'station', servers: o.servers ?? 1, service: EXP(1),
      ...(o.people !== undefined ? { staffedBy: 'pool' as const } : {}),
      ...(o.needs !== undefined ? { needs: o.needs } : {}),
      out: [{ to: 'OUT', prob: 1 }],
    },
    { id: 'OUT', kind: 'sink' },
  ],
  ...(o.people !== undefined ? { resources: Array.from({ length: o.people }, (_, i) => ({ id: `p${i}`, skills: { S: 1 } })) } : {}),
  ...(o.assets !== undefined ? { assets: o.assets } : {}),
} as NetworkCfg);

const noAssets = (r: RunResult): RunResult => { const { assets: _a, ...rest } = r; return rest as RunResult; };
/** bit-for-bit without printing a diff of hundreds of thousands of numbers (vitest takes minutes to diff large arrays) */
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b);
const mm1Wq = (lam: number) => lam / (1 - lam); // μ = 1

describe('П2.5: совместные ресурсы — бит-в-бит', () => {
  it('без поля, с пустым списком ресурсов и пустым набором — тот же прогон до бита', () => {
    const base = simulate(one({ lam: 0.7 }), RUN);
    expect(same(simulate(one({ lam: 0.7, assets: [] }), RUN), base)).toBe(true);
    expect(same(simulate(one({ lam: 0.7, needs: [] }), RUN), base)).toBe(true);
    expect(base.assets).toBeUndefined();
  });

  it('набор из одного не ограничивающего ресурса = прежний шаг (свой прибор и пул)', () => {
    const own = simulate(one({ lam: 0.7, servers: 2, needs: ['room'], assets: [{ id: 'room', capacity: 2 }] }), RUN);
    expect(same(noAssets(own), simulate(one({ lam: 0.7, servers: 2 }), RUN))).toBe(true);
    expect(own.assets![0]!.usedMax).toBeLessThanOrEqual(2);
    const pool = simulate(one({ lam: 0.7, people: 2, needs: ['room'], assets: [{ id: 'room', capacity: 5 }] }), RUN);
    expect(same(noAssets(pool), simulate(one({ lam: 0.7, people: 2 }), RUN))).toBe(true);
  });

  it('ресурс — единственное ограничение: 10 приборов + 2 кабинета ≡ 2 прибора по ожиданию и времени до бита', () => {
    const a = simulate(one({ lam: 1.4, servers: 10, needs: ['room'], assets: [{ id: 'room', capacity: 2 }] }), RUN);
    const b = simulate(one({ lam: 1.4, servers: 2 }), RUN);
    expect(a.leadTimes.length).toBe(b.leadTimes.length);
    expect(same(a.leadTimes, b.leadTimes)).toBe(true);
    expect(a.stations[0]!.Wq).toBe(b.stations[0]!.Wq);
    expect(a.stations[0]!.Lq).toBe(b.stations[0]!.Lq);
    expect(a.stations[0]!.served).toBe(b.stations[0]!.served);
    // room occupancy = server occupancy of the same network
    expect(a.assets![0]!.usedMean).toBeCloseTo(b.stations[0]!.rho * 2, 12);
    expect(a.assets![0]!.usedMax).toBe(2);
  });
});

describe('П2.5: затор по более узкому — M/M/1', () => {
  const lam = 0.7;
  it('2 врача + 1 кабинет: Wq = ρ/(μ−λ) (±6%), ждут именно кабинет', () => {
    const r = simulate(one({ lam, servers: 2, needs: ['room'], assets: [{ id: 'room', capacity: 1 }] }),
      { ...RUN, telemetry: { bucket: 1_000, waitCause: true } });
    expect(r.stations[0]!.Wq / mm1Wq(lam)).toBeGreaterThan(0.94);
    expect(r.stations[0]!.Wq / mm1Wq(lam)).toBeLessThan(1.06);
    expect(r.assets![0]!.utilization).toBeCloseTo(lam, 1);
    expect(r.assets![0]!.usedMax).toBe(1);
    // a free doctor with an occupied room — the cause is "asset", not "busy"
    expect(r.stations[0]!.waitCause!.asset!).toBeGreaterThan(0.99);
  });

  it('1 врач + 3 кабинета: узкий — врач, M/M/1; причина — «заняты»', () => {
    const r = simulate(one({ lam, servers: 1, needs: ['room'], assets: [{ id: 'room', capacity: 3 }] }),
      { ...RUN, telemetry: { bucket: 1_000, waitCause: true } });
    expect(noAssets(r).stations[0]!.Wq).toBe(simulate(one({ lam, servers: 1 }), RUN).stations[0]!.Wq);
    expect(r.stations[0]!.waitCause!.busy).toBeGreaterThan(0.99);
    expect(r.stations[0]!.waitCause!.asset!).toBe(0);
  });

  it('два ресурса (кабинет 1, аппарат 2) и 3 врача: затор по кабинету — M/M/1', () => {
    const r = simulate(one({
      lam, servers: 3, needs: ['room', 'xray'], assets: [{ id: 'room', capacity: 1 }, { id: 'xray', capacity: 2 }],
    }), RUN);
    expect(r.stations[0]!.Wq / mm1Wq(lam)).toBeGreaterThan(0.94);
    expect(r.stations[0]!.Wq / mm1Wq(lam)).toBeLessThan(1.06);
    expect(r.assets!.map((a) => a.usedMax)).toEqual([1, 1]);
  });

  it('пул: 2 человека + 1 кабинет — M/M/1', () => {
    const r = simulate(one({ lam, people: 2, needs: ['room'], assets: [{ id: 'room', capacity: 1 }] }), RUN);
    expect(r.stations[0]!.Wq / mm1Wq(lam)).toBeGreaterThan(0.94);
    expect(r.stations[0]!.Wq / mm1Wq(lam)).toBeLessThan(1.06);
    expect(r.assets![0]!.usedMax).toBe(1);
  });
});

/** two steps with different sources and a shared room of capacity 1 (B — own server or a person from the pool) */
const shared = (bPool: boolean): NetworkCfg => ({
  nodes: [
    { id: 'SA', kind: 'source', interarrival: EXP(1 / 0.3), route: 'A' },
    { id: 'SB', kind: 'source', interarrival: EXP(1 / 0.3), route: 'B' },
    { id: 'A', kind: 'station', servers: 1, service: EXP(1), needs: ['room'], out: [{ to: 'OUT', prob: 1 }] },
    {
      id: 'B', kind: 'station', servers: 1, service: EXP(1), needs: ['room'], out: [{ to: 'OUT', prob: 1 }],
      ...(bPool ? { staffedBy: 'pool' as const } : {}),
    },
    { id: 'OUT', kind: 'sink' },
  ],
  assets: [{ id: 'room', capacity: 1 }],
  ...(bPool ? { resources: [{ id: 'p', skills: { B: 1 } }] } : {}),
} as NetworkCfg);

describe('П2.5: общий кабинет на два шага', () => {
  for (const bPool of [false, true]) {
    it(`ёмкость не превышена ни в какой момент; FIFO между шагами — оба видят M/M/1 с λ = 0,6 (B ${bPool ? 'из пула' : 'свой прибор'})`, () => {
      const r = simulate(shared(bPool), RUN);
      const [a, b] = [r.stations.find((s) => s.id === 'A')!, r.stations.find((s) => s.id === 'B')!];
      expect(r.assets![0]!.usedMax).toBe(1);
      // the room is occupied exactly when one of the steps is busy: Σρ = room utilization
      expect(r.assets![0]!.usedMean).toBeCloseTo(a.rho + b.rho, 10);
      expect(r.assets![0]!.utilization).toBeCloseTo(0.6, 1);
      for (const s of [a, b]) {
        expect(s.Wq / mm1Wq(0.6)).toBeGreaterThan(0.93);
        expect(s.Wq / mm1Wq(0.6)).toBeLessThan(1.07);
      }
    });
  }

  it('«консультация → процедура в том же кабинете» с нулевым буфером: кабинет уходит вместе с заявкой', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.3), route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: EXP(1), needs: ['room'], out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: EXP(1), needs: ['room'], inputCap: 0, out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    const r = simulate(net, RUN);
    expect(r.throughput).toBeCloseTo(0.3, 1);
    expect(r.assets![0]!.usedMax).toBe(1);
    // the room is held per item: two jobs of 1 each → utilization 0.6
    expect(r.assets![0]!.utilization).toBeCloseTo(0.6, 1);
  });
});

describe('П2.5: расписание ресурса', () => {
  it('закрытый кабинет работу не берёт; открытие сразу разбирает очередь', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 5 },
        { id: 'S', kind: 'station', servers: 5, service: { kind: 'deterministic', mean: 2 }, needs: ['room'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      // the room is closed until 10, then open with 2 places
      assets: [{ id: 'room', capacity: 2, schedule: { steps: [{ until: 10, servers: 0 }, { until: 1_000, servers: 2 }] } }],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 100, telemetry: { bucket: 10, eventLog: true } });
    const starts = r.eventLog!.map((e) => e.start).sort((x, y) => x - y);
    expect(starts).toEqual([10, 10, 12, 12, 14]);
    expect(r.departures).toBe(5);
    expect(r.assets![0]!.usedMax).toBe(2);
    expect(r.assets![0]!.availableMean).toBeCloseTo((2 * 90) / 100, 12);
  });
});

describe('П2.5: проверка конфигурации — громко', () => {
  const bad = (patch: (n: NetworkCfg) => void): (() => RunResult) => () => {
    const n = one({ lam: 0.5, needs: ['room'], assets: [{ id: 'room', capacity: 1 }] });
    patch(n);
    return simulate(n, { seed: 1, warmup: 0, horizon: 10 });
  };
  it('несуществующий ресурс, ёмкость 0, неиспользуемый ресурс, вытеснение', () => {
    expect(bad((n) => { (n.nodes[1] as { needs: string[] }).needs = ['nope']; })).toThrow(/несуществующий ресурс/);
    // a set with no assets in the network at all is an error too, not "the field silently has no effect"
    expect(bad((n) => { delete n.assets; })).toThrow(/несуществующий ресурс/);
    expect(bad((n) => { n.assets![0]!.capacity = 0; })).toThrow(/ёмкость/);
    expect(bad((n) => { n.assets!.push({ id: 'spare', capacity: 1 }); })).toThrow(/ни одна станция/);
    expect(bad((n) => { (n.nodes[1] as { needs: string[] }).needs = ['room', 'room']; })).toThrow(/дважды/);
    expect(bad((n) => { n.assets![0]!.id = 'S'; (n.nodes[1] as { needs: string[] }).needs = ['S']; })).toThrow(/id узла/);
    expect(bad((n) => {
      n.assets![0]!.schedule = { steps: [{ until: 5, servers: 2 }] };
    })).toThrow(/больше ёмкости/);
  });
});
