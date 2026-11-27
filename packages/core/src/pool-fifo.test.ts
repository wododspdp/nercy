/**
 * Design decision ("as in real life, even if the results are worse") — regression tests for two fixes:
 *
 *  1) One shared pool queue ordered by waiting time. A finished item waiting at its source step to enter a pool
 *    step (blocked) is the same kind of work waiting for a person as an item in a queue: a freed person takes
 *    the OLDEST one, by the moment blocking began (previously — "after all queues": with a shift the agent starved,
 *    bot.served 400 versus 5176 without a shift).
 *  2) The step buffer is always respected. The pool handoff ("the person continues with the item") did not look
 *    at the target's room: with the room busy the item went into the queue beyond `inputCap` (up to 18 waiting at
 *    buffer 0). Now the item stays in the hands of whoever did it until the room frees up — and then it is let in
 *    (no deadlock).
 *  Along the way (the same path): an item sitting finished in the source step's room when a person frees up at
 *    the pooled target goes to that step in its own room — previously this was checked only at the instant of
 *    completion, and the item got stuck forever, taking a server away from the step (measured: 2272 departures
 *    out of ~4800 versus 4352 now).
 *
 * The properties are measured from the visit log (`telemetry.eventLog`). Every test except determinism failed before the fixes.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const E = (mean: number) => ({ kind: 'exponential' as const, mean });
const DAY = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };
const SEEDS = [1, 2, 3, 7];
const LOG = { bucket: 100, eventLog: true };

/** maximum number simultaneously WAITING at a node per the log: +1 at arrival, −1 at start */
function maxWaiting(r: RunResult, node: string): number {
  const ev: Array<[number, number]> = [];
  for (const v of r.eventLog!) {
    if (v.node === node && v.start > v.arrival) {
      ev.push([v.arrival, +1]);
      ev.push([v.start, -1]);
    }
  }
  // tie in time: start first, then arrival — an instant handoff does not inflate the queue
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let q = 0;
  let mx = 0;
  for (const [, d] of ev) {
    q += d;
    if (q > mx) mx = q;
  }
  return mx;
}

/**
 * Buffer scene: A (pool) → B (pool, room, buffer cap); W shares the room — its own server (`wOwn`) or a pool
 * step with its own person q. Person p handles A and B; `shift` — p works a day shift.
 */
const b166 = (cap: number, wOwn: boolean, shift = false): NetworkCfg => ({
  nodes: [
    { id: 'S1', kind: 'source', interarrival: E(1.5), route: 'A' },
    { id: 'S2', kind: 'source', interarrival: E(2), route: 'W' },
    { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], inputCap: cap, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    wOwn
      ? { id: 'W', kind: 'station', servers: 1, needs: ['room'], service: E(0.4), out: [{ to: 'K', prob: 1 }] }
      : { id: 'W', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [
    { id: 'p', skills: { A: 1, B: 1 }, ...(shift ? { staffing: DAY } : {}) },
    ...(wOwn ? [] : [{ id: 'q', skills: { W: 1 } }]),
  ],
  assets: [{ id: 'room', capacity: 1 }],
} as NetworkCfg);

/** Shared-queue scene: A (pool) → K; B (pool, buffer 0) — only h can do it; the bot handles A and escalates a quarter to B */
const b161 = (shift: boolean): NetworkCfg => ({
  nodes: [
    { id: 'S', kind: 'source', interarrival: E(0.8), route: 'A' },
    { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), out: [{ to: 'K', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.5), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [
    { id: 'bot', skills: { A: 2 }, agent: { escalateShare: 0.25, escalateTo: 'B' } },
    { id: 'h', skills: { A: 1, B: 1 }, ...(shift ? { staffing: DAY } : {}) },
  ],
} as NetworkCfg);

/** A (2 own servers, room) → B (pool, room, buffer 1); two rooms for both steps (the network from buffers.test.ts) */
const handoff: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: E(1 / 1.6), route: 'A' },
    { id: 'A', kind: 'station', servers: 2, service: E(1), needs: ['room'], out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), needs: ['room'], inputCap: 1, out: [{ to: 'OUT', prob: 1 }] },
    { id: 'OUT', kind: 'sink' },
  ],
  assets: [{ id: 'room', capacity: 2 }],
  resources: [{ id: 'p', skills: { B: 1 } }],
} as NetworkCfg;

const resOf = (r: RunResult, id: string) => r.resources!.find((x) => x.id === id)!;

describe('Б-166: буфер шага пула соблюдается и при занятом кабинете цели', () => {
  for (const wOwn of [true, false]) {
    for (const cap of [0, 1]) {
      it(`W ${wOwn ? 'свой прибор' : 'из пула'}, inputCap ${cap}: на сидах 1/2/3/7 не больше ${cap} ждущих, сеть течёт`, () => {
        for (const seed of SEEDS) {
          const r = simulate(b166(cap, wOwn), { seed, warmup: 0, horizon: 3000, telemetry: LOG });
          // before the fix: 7–9 waiting at buffer 0 and 1
          expect(maxWaiting(r, 'B'), `seed ${seed}`).toBeLessThanOrEqual(cap);
          // no deadlock: the item in the hands of whoever did it is let in once the room is free
          expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * r.arrivals);
        }
      });
    }
  }

  it('у человека смена 9–18 (доработка после смены с готовым в руках): буфер 0 и 1 держится', () => {
    for (const cap of [0, 1]) {
      for (const seed of SEEDS) {
        const r = simulate(b166(cap, true, true), { seed, warmup: 0, horizon: 3000, telemetry: LOG });
        // before the fix: up to 17 waiting; the network is overloaded by the shift (9 h a day on A and B), so the flow is not the yardstick
        expect(maxWaiting(r, 'B'), `cap ${cap} seed ${seed}`).toBeLessThanOrEqual(cap);
        expect(r.departures, `cap ${cap} seed ${seed}`).toBeGreaterThan(0.7 * r.arrivals);
      }
    }
  });
});

describe('Б-161: одна общая очередь пула по времени ожидания', () => {
  it('освободившийся человек берёт заблокированную заявку раньше более молодой в очереди (журнал визитов)', () => {
    const r = simulate(b161(true), { seed: 5, warmup: 0, horizon: 5000, telemetry: { bucket: 24, eventLog: true } });
    const log = r.eventLog!;
    const aEnd = new Map<number, number>();
    for (const v of log) if (v.node === 'A') aEnd.set(v.id, v.end);
    const A = log.filter((v) => v.node === 'A');
    // items that waited at the source step to enter B: ready (end of A) earlier than they entered B
    const held = log.filter((v) => v.node === 'B' && v.arrival > aEnd.get(v.id)! + 1e-9);
    expect(held.length).toBeGreaterThan(200); // the scene really happens (measured: hundreds of times)
    let jumped = 0;
    for (const b of held) {
      const ready = aEnd.get(b.id)!;
      /*
       * While the bot stands with a finished item, only h can start A. An A item started by h that arrived AFTER the
       * waiting one became ready is an overtake: the person took younger work. Before the fix this always happened ("queues first").
       */
      jumped += A.filter((a) => a.start >= ready && a.start < b.arrival && a.arrival > ready).length;
    }
    expect(jumped).toBe(0);
  });

  it('со сменой агент не голодает: bot.served — тот же порядок, что без смены, с поправкой на смену', () => {
    const RUN = { seed: 5, warmup: 0, horizon: 5000 };
    const withShift = simulate(b161(true), RUN);
    const noShift = simulate(b161(false), RUN);
    // measured: 2578 with a shift (400 before the fix) versus 5403 without a shift; h is on shift 9 h out of 24
    expect(resOf(withShift, 'bot').served).toBeGreaterThan(2000);
    expect(resOf(noShift, 'bot').served).toBeGreaterThan(4500);
    expect(withShift.departures).toBeGreaterThan(0.95 * withShift.arrivals);
    expect(simulate(b161(true), RUN).departures).toBe(withShift.departures); // same seed — same result
  });
});

describe('Б-161: доехавшая по дороге заявка, ждущая входа в шаг пула, — в той же общей очереди', () => {
  /** S1 → P (own, fast) → T (transit, exactly 0.5 h) → B (pool, buffer 0); S2 → A (pool); h handles A and B */
  const D = 0.5;
  const net: NetworkCfg = {
    nodes: [
      { id: 'S1', kind: 'source', interarrival: E(2), route: 'P' },
      { id: 'S2', kind: 'source', interarrival: E(1.2), route: 'A' },
      { id: 'P', kind: 'station', servers: 4, service: E(0.05), out: [{ to: 'T', prob: 1 }] },
      { id: 'T', kind: 'transit', time: { kind: 'deterministic', mean: D }, out: [{ to: 'B', prob: 1 }] },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'K', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
      { id: 'K', kind: 'sink' },
    ],
    resources: [{ id: 'h', skills: { A: 1, B: 1 } }],
  } as NetworkCfg;

  it('освободившийся человек берёт доехавшую раньше, чем более молодую заявку очереди A', () => {
    const r = simulate(net, { seed: 3, warmup: 0, horizon: 3000, telemetry: LOG });
    const log = r.eventLog!;
    const pEnd = new Map<number, number>();
    for (const v of log) if (v.node === 'P') pEnd.set(v.id, v.end);
    const A = log.filter((v) => v.node === 'A');
    const held = log.filter((v) => v.node === 'B' && v.arrival > pEnd.get(v.id)! + D + 1e-9);
    expect(held.length).toBeGreaterThan(100); // arrived items really do wait at the transit
    let jumped = 0;
    for (const b of held) {
      const ready = pEnd.get(b.id)! + D;
      jumped += A.filter((a) => a.start >= ready && a.start < b.arrival && a.arrival > ready).length;
    }
    expect(jumped).toBe(0);
    expect(r.departures).toBeGreaterThan(0.85 * r.arrivals);
  });
});

/** A visits started in [ready, until) that arrived AFTER ready — a waiting item overtaken by younger work */
const jumpsOver = (visits: Array<{ arrival: number; start: number }>, ready: number, until: number): number => (
  visits.filter((a) => a.start >= ready && a.start < until && a.arrival > ready).length
);

describe('Б-161: та же общая очередь и у барьера, и в буфере шага', () => {
  it('барьер (fork/join) перед шагом пула без буфера: собранная заявка не ждёт за более молодыми', () => {
    // S1 → P (own) → F → Q1/Q2 (exactly 0.3 / 0.5 h, servers to spare) → J → B (pool, buffer 0); S2 → A (pool); h — A and B
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: E(2), route: 'P' },
        { id: 'S2', kind: 'source', interarrival: E(1.2), route: 'A' },
        { id: 'P', kind: 'station', servers: 4, service: E(0.05), out: [{ to: 'F', prob: 1 }] },
        { id: 'F', kind: 'fork', branches: ['Q1', 'Q2'] },
        { id: 'Q1', kind: 'station', servers: 20, service: { kind: 'deterministic', mean: 0.3 }, out: [{ to: 'J', prob: 1 }] },
        { id: 'Q2', kind: 'station', servers: 20, service: { kind: 'deterministic', mean: 0.5 }, out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', from: 'F', out: [{ to: 'B', prob: 1 }] },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'K', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
        { id: 'K', kind: 'sink' },
      ],
      resources: [{ id: 'h', skills: { A: 1, B: 1 } }],
    } as NetworkCfg;
    const r = simulate(net, { seed: 4, warmup: 0, horizon: 3000, telemetry: LOG });
    const log = r.eventLog!;
    const pEnd = new Map<number, number>();
    for (const v of log) if (v.node === 'P') pEnd.set(v.id, v.end);
    const A = log.filter((v) => v.node === 'A');
    const held = log.filter((v) => v.node === 'B' && pEnd.has(v.id) && v.arrival > pEnd.get(v.id)! + 0.5 + 1e-9);
    expect(held.length).toBeGreaterThan(100);
    let jumped = 0;
    for (const b of held) jumped += jumpsOver(A, pEnd.get(b.id)! + 0.5, b.start);
    expect(jumped).toBe(0);
  });

  it('буфер шага пула (inputCap 2) от двух источников: единственный человек всегда берёт самую давнюю готовую', () => {
    // S1 → U1, S2 → U2 (own, fast) → B (pool, buffer 2); S3 → A (pool); h — A and B. Readiness: B — end of U, A — arrival
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: E(3), route: 'U1' },
        { id: 'S2', kind: 'source', interarrival: E(3), route: 'U2' },
        { id: 'S3', kind: 'source', interarrival: E(1.5), route: 'A' },
        { id: 'U1', kind: 'station', servers: 1, service: E(0.05), out: [{ to: 'B', prob: 1 }] },
        { id: 'U2', kind: 'station', servers: 1, service: E(0.05), out: [{ to: 'B', prob: 1 }] },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.6), out: [{ to: 'K', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 2, service: E(0.5), out: [{ to: 'K', prob: 1 }] },
        { id: 'K', kind: 'sink' },
      ],
      resources: [{ id: 'h', skills: { A: 1, B: 1 } }],
    } as NetworkCfg;
    for (const seed of [1, 2, 3]) {
      const r = simulate(net, { seed, warmup: 0, horizon: 3000, telemetry: LOG });
      const log = r.eventLog!;
      const uEnd = new Map<number, number>();
      for (const v of log) if (v.node === 'U1' || v.node === 'U2') uEnd.set(v.id, v.end);
      const work = log.filter((v) => v.node === 'A' || v.node === 'B')
        .map((v) => ({ start: v.start, ready: v.node === 'B' ? uEnd.get(v.id)! : v.arrival, blocked: v.node === 'B' && v.arrival > uEnd.get(v.id)! + 1e-9 }));
      expect(work.filter((w) => w.blocked).length, `seed ${seed}: сцена с блокировкой`).toBeGreaterThan(30);
      expect(maxWaiting(r, 'B'), `seed ${seed}`).toBeLessThanOrEqual(2);
      // overtake: i started before j although j was ready before i and already by the start of i
      work.sort((x, y) => x.start - y.start);
      let inv = 0;
      for (let i = 0; i < work.length; i++) {
        for (let j = i + 1; j < work.length; j++) {
          if (work[j]!.ready < work[i]!.ready && work[j]!.ready <= work[i]!.start - 1e-9) inv++;
        }
      }
      expect(inv, `seed ${seed}`).toBe(0);
    }
  });
});

describe('Б-166 × FIFO и защита Б-165', () => {
  it('освободившийся кабинет — самой давней: свой прибор W не обгоняет заявку в руках у человека', () => {
    for (const seed of SEEDS) {
      const r = simulate(b166(0, true), { seed, warmup: 0, horizon: 3000, telemetry: LOG });
      const log = r.eventLog!;
      const aEnd = new Map<number, number>();
      for (const v of log) if (v.node === 'A') aEnd.set(v.id, v.end);
      const W = log.filter((v) => v.node === 'W');
      const held = log.filter((v) => v.node === 'B' && v.arrival > aEnd.get(v.id)! + 1e-9);
      expect(held.length, `seed ${seed}`).toBeGreaterThan(50);
      let jumped = 0;
      for (const b of held) jumped += jumpsOver(W, aEnd.get(b.id)!, b.start);
      expect(jumped, `seed ${seed}`).toBe(0);
    }
  });

  it('свой прибор → шаг пула с кабинетом: человек свободен, кабинет занят — заявку не впускают сверх буфера 0', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: E(1.5), route: 'A' },
        { id: 'S2', kind: 'source', interarrival: E(2), route: 'W' },
        { id: 'A', kind: 'station', servers: 1, service: E(0.3), out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], inputCap: 0, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
        { id: 'W', kind: 'station', servers: 1, needs: ['room'], service: E(0.4), out: [{ to: 'K', prob: 1 }] },
        { id: 'K', kind: 'sink' },
      ],
      resources: [{ id: 'p', skills: { B: 1 } }],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    for (const seed of SEEDS) {
      const r = simulate(net, { seed, warmup: 0, horizon: 3000, telemetry: LOG });
      expect(maxWaiting(r, 'B'), `seed ${seed}`).toBe(0);
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * r.arrivals);
    }
  });

  it('впуск самой давней не отнимает человека у шага, принятого передачей сверх буфера (capGuard)', () => {
    // S1 → A (pool) → B (pool, buffer 0); S2 → U (own) → P (pool, buffer 0); a single h for A, B, P
    const net: NetworkCfg = {
      nodes: [
        { id: 'S1', kind: 'source', interarrival: E(2), route: 'A' },
        { id: 'S2', kind: 'source', interarrival: E(2), route: 'U' },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.3), out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.3), out: [{ to: 'K', prob: 1 }] },
        { id: 'U', kind: 'station', servers: 1, service: E(0.05), out: [{ to: 'P', prob: 1 }] },
        { id: 'P', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: E(0.3), out: [{ to: 'K', prob: 1 }] },
        { id: 'K', kind: 'sink' },
      ],
      resources: [{ id: 'h', skills: { A: 1, B: 1, P: 1 } }],
    } as NetworkCfg;
    for (const seed of SEEDS) {
      const r = simulate(net, { seed, warmup: 0, horizon: 3000, telemetry: LOG });
      expect(maxWaiting(r, 'B'), `seed ${seed}`).toBe(0);
      expect(maxWaiting(r, 'P'), `seed ${seed}`).toBe(0);
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * r.arrivals);
    }
  });
});

describe('П2.7 × Б-161: заявка с готовым в кабинете источника идёт на шаг пула, когда у него освободился человек', () => {
  it('ни одна заявка не застревает у A навсегда; FIFO на B и буфер держатся', () => {
    for (const seed of [2, ...SEEDS]) {
      const r = simulate(handoff, { seed, warmup: 0, horizon: 3000, telemetry: LOG });
      // before the fix: 2272 departures out of ~4800 (seed 2) — items stuck at A occupied a server and a room forever
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * r.arrivals);
      expect(maxWaiting(r, 'B'), `seed ${seed}`).toBeLessThanOrEqual(1);
      const b = r.eventLog!.filter((v) => v.node === 'B').sort((x, y) => x.arrival - y.arrival);
      let inv = 0;
      for (let i = 1; i < b.length; i++) if (b[i]!.start < b[i - 1]!.start) inv++;
      expect(inv, `seed ${seed}`).toBe(0);
    }
  });
});

describe('детерминизм', () => {
  it('одна сеть и сид — один результат бит-в-бит (Б-161, Б-166, П2.7)', () => {
    for (const net of [b161(true), b166(0, true), b166(1, false, true), handoff]) {
      const run = { seed: 11, warmup: 0, horizon: 2000, telemetry: LOG };
      expect(simulate(structuredClone(net), run)).toEqual(simulate(structuredClone(net), run));
    }
  });
});
