/**
 * BUFFERS AND BLOCKING. Verified against known answers.
 *
 * Engine semantics (which these tests guard): a step's `inputCap` is the number of queue places BEFORE the step
 * (no field — ∞). A step accepts an item if it has a free performer OR a place in the queue. A source that runs
 * into a full step loses the item (`dropped`). An internal step that runs into a full next step is BLOCKED AFTER
 * SERVICE: the work is done, the performer stands holding the finished item and takes no new one until the next
 * step accepts (a server became free → the earliest blocked item is taken first).
 *
 * The known answers are Markov chains (all times are exponential), solved numerically right here in the test:
 *
 *  1. Tandem M → [S0, buffer K] → [S1, buffer 0]. State (n, b, m): n — items at S0 (queued + in service +
 *     the blocked one), m ∈ {0,1} — whether S1 is busy, b ∈ {0,1} — S0 holds a finished item (only when m = 1).
 *     Transitions:
 *       arrival λ:       n < K+1 → n+1 (otherwise a loss);
 *       S0 ends μ1:      b = 0, n ≥ 1: m = 0 → (n−1, 0, 1); m = 1 → (n, 1, 1);
 *       S1 ends μ2:      b = 1 → (n−1, 0, 1) (the blocked item moves into S1); b = 0 → m = 0.
 *     Throughput TH = μ2·P(m = 1); losses λ·P(n = K+1) (PASTA); blocking share of S0 = P(b = 1).
 *     The saturation limit (λ → ∞, S0 always has work) has a closed form: three states
 *     "S0 working, S1 empty" / "both working" / "S0 blocked", balance π₁ = r·π₀, π₂ = r²·π₀, r = μ1/μ2:
 *         TH_sat = μ2 · (r + r²) / (1 + r + r²)     (for μ1 = μ2 = μ — the classic 2/3·μ).
 *  2. Blocking holds what is SHARED: A (buffer 0) → B (buffer 0, own server); C (buffer 0) — a separate flow. A and
 *     C share one place — either a room (`needs`) or the only person of the pool. State of the place:
 *     free / A working / A holding a finished item / C working; × whether B is busy. If the place were RELEASED
 *     during blocking, the chain would be different (C would work while A waits for B) — the test tells them apart
 *     by the number.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/* ───────────── Markov chain solver: π·Q = 0, Σπ = 1 (Gaussian elimination with pivoting) ───────────── */

type Tr = [from: number, to: number, rate: number];
function stationary(n: number, trs: Tr[]): number[] {
  // A = Qᵀ, the last equation is replaced by the normalization
  const A = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (const [i, j, q] of trs) {
    if (i === j || q === 0) continue;
    A[j]![i]! += q;
    A[i]![i]! -= q;
  }
  for (let k = 0; k <= n; k++) A[n - 1]![k] = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      if (f !== 0) for (let k = c; k <= n; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return A.map((row, i) => row[n]! / row[i]!);
}

/** tandem with buffer K before S0 and a zero buffer before S1 — see item 1 of the header */
function tandemChain(lam: number, mu1: number, mu2: number, K: number): { th: number; loss: number; blocked: number; rho1: number } {
  const idx = new Map<string, number>();
  const key = (n: number, b: number, m: number) => `${n},${b},${m}`;
  for (let n = 0; n <= K + 1; n++) {
    for (const m of [0, 1]) {
      idx.set(key(n, 0, m), idx.size);
      if (m === 1 && n >= 1) idx.set(key(n, 1, 1), idx.size);
    }
  }
  const trs: Tr[] = [];
  const at = (n: number, b: number, m: number) => idx.get(key(n, b, m))!;
  for (const k of idx.keys()) {
    const [n, b, m] = k.split(',').map(Number) as [number, number, number];
    const s = at(n, b, m);
    if (n < K + 1) trs.push([s, at(n + 1, b, m), lam]);
    if (b === 0 && n >= 1) trs.push([s, m === 0 ? at(n - 1, 0, 1) : at(n, 1, 1), mu1]);
    if (m === 1) trs.push([s, b === 1 ? at(n - 1, 0, 1) : at(n, 0, 0), mu2]);
  }
  const pi = stationary(idx.size, trs);
  let pm = 0;
  let pFull = 0;
  let pb = 0;
  for (const [k, i] of idx) {
    const [n, b, m] = k.split(',').map(Number) as [number, number, number];
    if (m === 1) pm += pi[i]!;
    if (n === K + 1) pFull += pi[i]!;
    if (b === 1) pb += pi[i]!;
  }
  return { th: mu2 * pm, loss: pFull, blocked: pb, rho1: pm };
}

/** closed form for a saturated line of two M-servers with no buffer between them */
const saturatedTh = (mu1: number, mu2: number): number => {
  const r = mu1 / mu2;
  return (mu2 * (r + r * r)) / (1 + r + r * r);
};

const tandemNet = (lam: number, mu1: number, mu2: number, K: number): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / lam), route: 'S0' },
    { id: 'S0', kind: 'station', servers: 1, inputCap: K, service: EXP(1 / mu1), out: [{ to: 'S1', prob: 1 }] },
    { id: 'S1', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / mu2), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
});

const SEEDS = [271, 828, 1828];
const RUN = (seed: number) => ({ seed, warmup: 5_000, horizon: 205_000 });

describe('П2.7: решатель и закрытая формула согласны между собой (чистая математика)', () => {
  it('предел насыщения цепи = μ2(r + r²)/(1 + r + r²); при μ1 = μ2 — 2/3·μ', () => {
    for (const [m1, m2] of [[1, 1], [1.3, 0.8], [0.6, 1.5]] as const) {
      expect(tandemChain(1e7, m1, m2, 0).th).toBeCloseTo(saturatedTh(m1, m2), 5);
    }
    expect(saturatedTh(1, 1)).toBeCloseTo(2 / 3, 15);
  });
  it('без блокировки (μ2 → ∞) цепь вырождается в M/M/1/K+1: потери по формуле Эрланга-B для K = 0', () => {
    const c = tandemChain(0.7, 1, 1e9, 0);
    expect(c.loss).toBeCloseTo(0.7 / 1.7, 6);
    expect(c.blocked).toBeLessThan(1e-6);
  });
});

describe('П2.7: тандем двух M-приборов с буфером 0 — DES против цепи Маркова (3 сида)', () => {
  const cases: Array<[lam: number, mu1: number, mu2: number, K: number]> = [
    [1, 1.3, 0.8, 0], // no buffers at all: losses at the entry and blocking of S0
    [1, 1.3, 0.8, 2], // a buffer before S0, zero between the steps
    [0.9, 1, 1, 0],
  ];
  for (const [lam, mu1, mu2, K] of cases) {
    const exact = tandemChain(lam, mu1, mu2, K);
    const runs = SEEDS.map((s) => simulate(tandemNet(lam, mu1, mu2, K), RUN(s)));
    it(`λ=${lam} μ1=${mu1} μ2=${mu2} K=${K}: TH ${exact.th.toFixed(4)}, потери ${exact.loss.toFixed(4)}, блокировка S0 ${exact.blocked.toFixed(4)}`, () => {
      expect(exact.blocked).toBeGreaterThan(0.05); // the scene is meaningful: blocking is real
      for (const r of runs) {
        const s0 = r.stations.find((s) => s.id === 'S0')!;
        const s1 = r.stations.find((s) => s.id === 'S1')!;
        expect(Math.abs(r.throughput / exact.th - 1)).toBeLessThan(0.02);
        expect(Math.abs(r.dropped / r.arrivals - exact.loss)).toBeLessThan(0.01);
        expect(Math.abs(s0.blockedShare - exact.blocked)).toBeLessThan(0.01);
        expect(Math.abs(s1.rho - exact.rho1)).toBeLessThan(0.01);
        expect(s1.blockedShare).toBe(0); // the last step has nowhere to be blocked
      }
      // and the mean over seeds is more accurate
      const m = runs.reduce((a, r) => a + r.throughput, 0) / runs.length;
      expect(Math.abs(m / exact.th - 1)).toBeLessThan(0.01);
    });
  }

  it('насыщенная линия μ1 ≠ μ2: DES против закрытой формулы (λ = 6, буфер S0 = 6 — S0 почти не голодает)', () => {
    const exactSat = saturatedTh(1.3, 0.8);
    const exactChain = tandemChain(6, 1.3, 0.8, 6).th;
    // starvation of S0 at such an input is a fraction of a percent: the chain and the limit nearly coincide
    expect(Math.abs(exactChain / exactSat - 1)).toBeLessThan(0.005);
    for (const s of SEEDS) {
      const r = simulate(tandemNet(6, 1.3, 0.8, 6), RUN(s));
      expect(Math.abs(r.throughput / exactChain - 1)).toBeLessThan(0.02);
    }
  });
});

/* ───────────── blocking on a POOL of people: the person is held until the item is accepted ───────────── */

const strip = (r: RunResult): unknown => {
  // a pool has its own `resources` section — dedicated servers do not have it by definition —
  // and `poolLoad` on a pooled station ("how many people the step consumed") — it is checked separately below
  const { resources: _r, ...rest } = r;
  return { ...rest, stations: rest.stations.map(({ poolLoad: _p, ...st }) => st) };
};

describe('П2.7: шаг из пула → шаг со своим прибором и inputCap — те же правила, что у своего прибора', () => {
  const net = (pool: boolean, people: number, cap: number): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.55), route: 'A' },
      {
        id: 'A', kind: 'station', servers: people, service: EXP(1 / 1.3), out: [{ to: 'B', prob: 1 }],
        ...(pool ? { staffedBy: 'pool' as const } : {}),
      },
      { id: 'B', kind: 'station', servers: 1, inputCap: cap, service: EXP(1 / 0.8), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    ...(pool ? { resources: Array.from({ length: people }, (_, i) => ({ id: `p${i}`, skills: { A: 1 } })) } : {}),
  });
  for (const [people, cap] of [[1, 0], [2, 0], [2, 1]] as const) {
    it(`людей ${people}, буфер B ${cap}: бит-в-бит как ${people} своих прибора (вкл. долю блокировки)`, () => {
      const run = { seed: 77, warmup: 1_000, horizon: 60_000 };
      const own = simulate(net(false, people, cap), run);
      const pool = simulate(net(true, people, cap), run);
      expect(own.stations[0]!.blockedShare).toBeGreaterThan(0.02); // blocking is real
      expect(pool.stations[0]!.blockedShare).toBe(own.stations[0]!.blockedShare);
      expect(isDeepStrictEqual(strip(pool), strip(own))).toBe(true);
      // and a blocked person is BUSY: their utilization = work + standing with a finished item
      const u = pool.resources!.reduce((a, x) => a + x.utilization, 0);
      const st = own.stations[0]!;
      expect(u).toBeCloseTo((st.rho + st.blockedShare) * people, 9);
      expect(pool.stations[0]!.poolLoad).toBeCloseTo((st.rho + st.blockedShare) * people, 9);
      expect(st.rho + st.blockedShare).toBeLessThan(0.95); // the scene is stable: the queue of A is finite
    });
  }
});

/* ───────────── a shared place (a room or the only person) is held during blocking ───────────── */

const LA = 0.8;
const LC = 0.5;
const MA = 1;
const MB = 0.7;
const MC = 1.2;

/** the chain of header item 2: place ∈ {0 free, 1 A working, 2 A holding a finished item, 3 C working} × B ∈ {0,1} */
function sharedChain(): { p0: number; aw: number; ab: number; cw: number; b: number } {
  const id = (room: number, b: number) => room * 2 + b;
  const trs: Tr[] = [];
  for (const b of [0, 1]) {
    trs.push([id(0, b), id(1, b), LA]);
    trs.push([id(0, b), id(3, b), LC]);
    trs.push([id(3, b), id(0, b), MC]);
    if (b === 0) trs.push([id(1, 0), id(0, 1), MA]);
  }
  // A finished, B busy: A holds the finished item and KEEPS the place
  trs.push([id(1, 1), id(2, 1), MA]);
  trs.push([id(1, 1), id(1, 0), MB]);
  trs.push([id(2, 1), id(0, 1), MB]);
  trs.push([id(0, 1), id(0, 0), MB]);
  trs.push([id(3, 1), id(3, 0), MB]);
  // "A holding a finished item with B empty" is unreachable; an exit without an entry gives it π = 0 and removes the degeneracy
  trs.push([id(2, 0), id(0, 0), 1]);
  const pi = stationary(8, trs);
  const P = (room: number) => pi[id(room, 0)]! + pi[id(room, 1)]!;
  return { p0: P(0), aw: P(1), ab: P(2), cw: P(3), b: pi[id(0, 1)]! + pi[id(1, 1)]! + pi[id(2, 1)]! + pi[id(3, 1)]! };
}

const sharedNet = (via: 'asset' | 'pool'): NetworkCfg => ({
  nodes: [
    { id: 'SA', kind: 'source', interarrival: EXP(1 / LA), route: 'A' },
    { id: 'SC', kind: 'source', interarrival: EXP(1 / LC), route: 'C' },
    {
      id: 'A', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / MA), out: [{ to: 'B', prob: 1 }],
      ...(via === 'asset' ? { needs: ['room'] } : { staffedBy: 'pool' as const }),
    },
    { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / MB), out: [{ to: 'OUT', prob: 1 }] },
    {
      id: 'C', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / MC), out: [{ to: 'OUT', prob: 1 }],
      ...(via === 'asset' ? { needs: ['room'] } : { staffedBy: 'pool' as const }),
    },
    { id: 'OUT', kind: 'sink' },
  ],
  ...(via === 'asset'
    ? { assets: [{ id: 'room', capacity: 1 }] }
    : { resources: [{ id: 'p', skills: { A: 1, C: 1 } }] }),
});

describe('П2.7: блокировка держит общее место — кабинет (needs) и человека пула (3 сида)', () => {
  const ex = sharedChain();
  for (const via of ['asset', 'pool'] as const) {
    it(`${via === 'asset' ? 'кабинет' : 'человек пула'}: P(своб.) ${ex.p0.toFixed(4)}, A стоит с готовым ${ex.ab.toFixed(4)}, C работает ${ex.cw.toFixed(4)}`, () => {
      expect(ex.ab).toBeGreaterThan(0.05);
      for (const seed of SEEDS) {
        const r = simulate(sharedNet(via), { ...RUN(seed), telemetry: { bucket: 500 } });
        const pts = r.series!;
        const avg = (node: string, f: 'busy' | 'blocked') =>
          pts.filter((p) => p.node === node).reduce((a, p) => a + p[f] * p.dt, 0) / r.windowLen;
        const aw = avg('A', 'busy');
        const ab = avg('A', 'blocked');
        const cw = avg('C', 'busy');
        expect(Math.abs(aw - ex.aw)).toBeLessThan(0.01);
        expect(Math.abs(ab - ex.ab)).toBeLessThan(0.01);
        expect(Math.abs(cw - ex.cw)).toBeLessThan(0.01);
        expect(Math.abs(avg('B', 'busy') - ex.b)).toBeLessThan(0.01);
        // arrivals are lost exactly when the place is not free (both steps have no buffer)
        expect(Math.abs(r.dropped / r.arrivals - (1 - ex.p0))).toBeLessThan(0.01);
        // INVARIANT: place occupied = A working + A holding a finished item + C working (to 9 digits; ≤ 1 at every point)
        if (via === 'asset') {
          expect(r.assets![0]!.usedMax).toBe(1);
          expect(r.assets![0]!.usedMean).toBeCloseTo(aw + ab + cw, 9);
        } else {
          expect(r.resources![0]!.utilization).toBeCloseTo(aw + ab + cw, 9);
        }
        const tA = pts.filter((p) => p.node === 'A');
        const tC = pts.filter((p) => p.node === 'C');
        for (let i = 0; i < tA.length; i++) {
          expect(tA[i]!.busy + tA[i]!.blocked + tC[i]!.busy).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    });
  }
  it('кабинет и человек пула — одна и та же цепь: прогоны совпадают бит-в-бит по потоку', () => {
    const a = simulate(sharedNet('asset'), RUN(SEEDS[0]!));
    const p = simulate(sharedNet('pool'), RUN(SEEDS[0]!));
    expect(p.throughput).toBe(a.throughput);
    expect(p.dropped).toBe(a.dropped);
    expect(p.leadTimes).toEqual(a.leadTimes);
  });
});

/* ───────────── handing the asset set over with the item to a pool step and past the queue ───────────── */

describe('П2.7 ревью ядра: передача кабинета вместе с заявкой', () => {
  /** "consultation → procedure in the same room", buffer 0; A and B — own servers or a pool */
  const consult = (aPool: boolean, bPool: boolean): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(2), route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: EXP(0.5), needs: ['room'], ...(aPool ? { staffedBy: 'pool' as const } : {}), out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, service: EXP(0.5), needs: ['room'], inputCap: 0, ...(bPool ? { staffedBy: 'pool' as const } : {}), out: [{ to: 'OUT', prob: 1 }] },
      { id: 'OUT', kind: 'sink' },
    ],
    ...(aPool || bPool
      ? { resources: [{ id: 'p1', skills: aPool ? { A: 1, B: 1 } : { B: 1 } }, { id: 'p2', skills: aPool ? { A: 1, B: 1 } : { B: 1 } }] }
      : {}),
    assets: [{ id: 'room', capacity: 1 }],
  });
  const RUN5K = { seed: 1, warmup: 0, horizon: 5_000 };

  it('BLOCKER: свой прибор → шаг пула с общим кабинетом и буфером 0 не встаёт (было 0 уходов)', () => {
    const ownOwn = simulate(consult(false, false), RUN5K);
    const ownPool = simulate(consult(false, true), RUN5K);
    expect(ownOwn.departures).toBeGreaterThan(2_000);
    // there is one room and it travels with the item, B always has enough people — the flow is the same bit-for-bit
    expect(ownPool.departures).toBe(ownOwn.departures);
    expect(ownPool.leadTimes).toEqual(ownOwn.leadTimes);
    expect(ownPool.assets![0]!.usedMax).toBe(1);
  });

  it('BLOCKER, вторая сторона: пул с двумя навыками → пул, каждый с набором — поток как у «свой → свой»', () => {
    // "pool → pool" went through a different branch (the person continues the work themselves) — the fix does not touch it
    const ownOwn = simulate(consult(false, false), RUN5K);
    const poolPool = simulate(consult(true, true), RUN5K);
    expect(poolPool.departures).toBeGreaterThan(2_000);
    expect(Math.abs(poolPool.departures / ownOwn.departures - 1)).toBeLessThan(0.05);
  });

  /** A (2 servers) → B (1 server, buffer 1), two rooms for both steps */
  const handoff = (o: { bPool?: boolean; patience?: boolean; classes?: boolean } = {}): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.6), route: 'A', ...(o.patience ? { patience: EXP(3) } : {}),
        ...(o.classes ? { classes: [{ id: 'vip', share: 0.3, priority: 1 }, { id: 'mass', share: 0.7, priority: 2 }] } : {}),
      },
      { id: 'A', kind: 'station', servers: 2, service: EXP(1), needs: ['room'], out: [{ to: 'B', prob: 1 }] },
      {
        id: 'B', kind: 'station', servers: 1, service: EXP(0.3), needs: ['room'], inputCap: 1, out: [{ to: 'OUT', prob: 1 }],
        ...(o.bPool ? { staffedBy: 'pool' as const } : {}),
      },
      { id: 'OUT', kind: 'sink' },
    ],
    assets: [{ id: 'room', capacity: 2 }],
    ...(o.bPool ? { resources: [{ id: 'p', skills: { B: 1 } }] } : {}),
  });

  for (const o of [{}, { bPool: true }, { patience: true }, { classes: true }]) {
    it(`HIGH: переданный кабинет берёт старшая ждущая цели — на B ни одного обгона (было 10 на 3000 ч) ${JSON.stringify(o)}`, () => {
      for (const seed of [2, ...SEEDS]) {
        const r = simulate(handoff(o), { seed, warmup: 0, horizon: 3_000, telemetry: { bucket: 100, eventLog: true } });
        const b = r.eventLog!.filter((v) => v.node === 'B').sort((x, y) => x.arrival - y.arrival);
        expect(b.length).toBeGreaterThan(400);
        // FIFO within a class (without classes — over all; between classes priority decides)
        let inv = 0;
        for (const cls of new Set(b.map((v) => v.cls))) {
          const bc = b.filter((v) => v.cls === cls);
          for (let i = 1; i < bc.length; i++) if (bc[i]!.start < bc[i - 1]!.start) inv++;
        }
        expect(inv).toBe(0);
        // the scene is meaningful: there really was waiting at B
        const waited = b.filter((v) => v.start > v.arrival + 1e-9);
        expect(waited.length).toBeGreaterThan(10);
        // the wait is recorded for those who really waited: the station's Wq = mean (start − arrival at B) over the log
        const st = r.stations.find((s) => s.id === 'B')!;
        const wLog = b.reduce((a, v) => a + (v.start - v.arrival), 0) / b.length;
        expect(Math.abs(st.Wq / wLog - 1)).toBeLessThan(0.02);
        expect(r.assets![0]!.usedMax).toBe(2);
        // conservation: every arrival either departed, was rejected, abandoned, or is still inside
        // (A has no buffer and is overloaded — the queue of A grows, there is no upper bound)
        expect(r.arrivals - r.departures - r.dropped - (r.abandoned ?? 0)).toBeGreaterThanOrEqual(0);
        if (o.patience) expect(r.abandoned!).toBeGreaterThan(0);
      }
    });
  }
});
