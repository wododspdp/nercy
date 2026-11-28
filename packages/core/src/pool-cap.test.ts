/**
 * At a POOL step with a finite `inputCap` the live queue NEVER exceeds the buffer.
 *
 * The hole: the "will accept after release" branches — `wouldAcceptAfterAssetRelease` (a room is released) and
 * `wouldAcceptAfterRelease` (a person becomes free) — put the item into the target's queue beyond the buffer,
 * assuming the released capacity would go to it. The pool's global FIFO gave it to an older item of the neighbour W,
 * and the newcomer was left waiting at `inputCap: 0` (measured: up to 11 waiting, B.Lq ≈ 0.55).
 *
 * The property is measured from the visit log (`telemetry.eventLog`): waiting = arrived but not yet started. The
 * networks: (1) with a room, the source step has its own server; (2) no assets, everything from the pool; plus buffer 1.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const E = (mean: number) => ({ kind: 'exponential' as const, mean });

/** A (own server, room) → B (pool, room, buffer cap); W (pool, room) — its own flow; one person, one room */
const withRoom = (cap: number): NetworkCfg => ({
  nodes: [
    { id: 'S1', kind: 'source', interarrival: E(1.5), route: 'A' },
    { id: 'S2', kind: 'source', interarrival: E(2), route: 'W' },
    { id: 'A', kind: 'station', servers: 1, needs: ['room'], service: E(0.4), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], inputCap: cap, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'W', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [{ id: 'p', skills: { B: 1, W: 1 } }],
  assets: [{ id: 'room', capacity: 1 }],
} as NetworkCfg);

/** A (pool) → B (pool, buffer cap); W (pool) — its own flow; one person for everything, no assets (the pool handoff path) */
const poolOnly = (cap: number): NetworkCfg => ({
  nodes: [
    { id: 'S1', kind: 'source', interarrival: E(1.5), route: 'A' },
    { id: 'S2', kind: 'source', interarrival: E(2), route: 'W' },
    { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: cap, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'W', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [{ id: 'p', skills: { A: 1, B: 1, W: 1 } }],
} as NetworkCfg);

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

const run = (net: NetworkCfg, seed: number): RunResult => simulate(net, {
  seed, warmup: 0, horizon: 3000, telemetry: { bucket: 100, eventLog: true },
});

describe('Б-165: живая очередь шага из пула ≤ inputCap', () => {
  for (const [name, make] of [['с кабинетом (П2.7)', withRoom], ['без ресурсов (Ф50-Б3)', poolOnly]] as const) {
    for (const cap of [0, 1]) {
      it(`${name}, inputCap ${cap}: на сидах 1/2/3/7 не больше ${cap} ждущих, сеть течёт`, () => {
        for (const seed of [1, 2, 3, 7]) {
          const r = run(make(cap), seed);
          expect(maxWaiting(r, 'B'), `seed ${seed}`).toBeLessThanOrEqual(cap);
          const B = r.stations.find((s) => s.id === 'B')!;
          if (cap === 0) expect(B.Lq, `seed ${seed}: B.Lq при буфере 0`).toBe(0);
          // the deadlock fixed earlier has not returned (there were 0 departures then): flow through the system ≈ arrivals
          const arrivals = 3000 / 1.5 + 3000 / 2;
          expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * arrivals);
          expect(B.served, `seed ${seed}`).toBeGreaterThan(0.85 * (3000 / 1.5));
        }
      });
    }
  }
});
