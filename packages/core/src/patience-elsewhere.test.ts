import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';

/**
 * PATIENCE IS SPENT WHEREVER AN ITEM WAITS INVOLUNTARILY.
 *
 * The defect: the abandonment timer was armed EXACTLY on entering a queue, so
 * two states were free for the customer:
 *   • BLOCKING at a node's exit — the next node does not accept (`inputCap`);
 *   • the BACKOFF PAUSE before a retry.
 * Abandonment was underestimated in both cases — and precisely where the system
 * is at its worst: at the bottleneck and on retries.
 *
 * The numbers below were obtained BY COMPARISON WITH THE ENGINE BEFORE THE FIX
 * (the pre-fix module was run on the same networks and seeds):
 *
 *   BLOCKING (5 seeds, window 78 000): abandoned 10 594.6 → 12 745.4, +20.3 %
 *       per seed: +20.2 / +21.3 / +21.6 / +19.5 / +19.0 % — the same sign for all
 *       throughput 0.5145 → 0.4869 (hidden losses became visible)
 *   BACKOFF  (5 seeds, window 78 000): abandoned 24 530.2 → 34 917.8, +42.3 %
 *       per seed: +43.3 / +42.9 / +42.2 / +41.1 / +42.3 %
 *       throughput 0.7921 → 0.7300
 *
 * ── MUTATION PROOF (each edit is a run with the EXIT CODE checked) ────
 *   RED (the tests hold):
 *     • `beginHold` on blocking removed — 3 tests (the growth became exactly 1.00×)
 *     • `endHold` on unblocking removed — 3 tests
 *     • `beginHold` for the backoff pause removed — 3 tests
 *     • `endHold` after the backoff pause removed — 3 tests
 *     • `endHold` deducts ZERO instead of the time waited — 6 tests
 *     • the abandonment timer is again armed BEFORE `pumpPool` — a test in ANOTHER
 *       file turns red: `resources.test.ts`, the pool ≡ servers test on a network
 *       with blocking and patience
 *
 *   GREEN, AND STATED AS SUCH:
 *     • the conjuncts `ent.patience === undefined` and `ent.holdSince === undefined`
 *       in `endHold` are defensive: both call sites guarantee that the paired
 *       `beginHold` has already run, and an item without a budget arms no timer
 *       either. No scenario that distinguishes the behaviour has been built.
 *     • comparing the queue entry by identity (`qref.get(id) === entry`) instead
 *       of `qref.has(id)` — differs only on RE-ENTRY into the same queue WITHIN
 *       one `pumpPool`, i.e. with zero service time; there is no such scene. Kept
 *       as a safeguard; coverage is deliberately NOT claimed.
 *
 * ⚠ THE SCENES ARE DELIBERATELY NON-DEGENERATE: the stations have DIFFERENT τ
 * (0.25 versus 1.4), DIFFERENT cv (0.5 versus 1.1), a different number of servers
 * (2 versus 1), and patience has its own cv (1.2). On a scene with identical
 * parameters the measured effect would be indistinguishable from noise — which
 * has already happened several times.
 *
 * ⚠ AND THE BOUNDARY IS STATED AS A NUMBER: with a LARGE buffer (`inputCap: 3`
 * instead of 1) there is almost no blocking (blockedShare 0.007 versus 0.142),
 * and the same fix gives +1.6 % instead of +20 %. The effect belongs to
 * blocking, not to "patience in general" — the tests check this separately,
 * otherwise they would catch anything.
 */

const SEEDS = [11, 22, 33, 44, 55];
const CFG = (seed: number): RunCfg => ({ seed, warmup: 2_000, horizon: 80_000 });

/** A (2 servers, fast) → B (1 server, the bottleneck, buffer `cap`) */
function blockScene(cap: number): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.65 },
        patience: { kind: 'lognormal', mean: 4, cv: 1.2 },
        route: 'A',
      },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.25, cv: 0.5 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, inputCap: cap, service: { kind: 'lognormal', mean: 1.4, cv: 1.1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

/** A --retry with exponential backoff--> B (buffer 1); exhaustion → DLQ */
const retryScene: NetworkCfg = {
  nodes: [
    {
      id: 'SRC', kind: 'source',
      interarrival: { kind: 'exponential', mean: 1 / 1.2 },
      patience: { kind: 'lognormal', mean: 2.5, cv: 1.1 },
      route: 'A',
    },
    {
      id: 'A', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.5, cv: 0.6 },
      out: [{ to: 'B', prob: 1, retry: { maxAttempts: 5, backoff: { kind: 'expo', base: 0.8, factor: 1.7, cap: 6 }, dlq: 'DEAD' } }],
    },
    { id: 'B', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'lognormal', mean: 1.1, cv: 1.3 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'DEAD', kind: 'dlq' },
    { id: 'SINK', kind: 'sink' },
  ],
};

function runAll(net: NetworkCfg): { abandoned: number; th: number; blockedA: number; backoff: number } {
  let abandoned = 0; let th = 0; let blockedA = 0; let backoff = 0;
  for (const seed of SEEDS) {
    const r = simulate(net, CFG(seed));
    abandoned += r.abandoned!;
    th += r.throughput;
    blockedA += r.stations.find((s) => s.id === 'A')!.blockedShare;
    backoff += r.retry.backoffTime;
  }
  const n = SEEDS.length;
  return { abandoned: abandoned / n, th: th / n, blockedA: blockedA / n, backoff: backoff / n };
}

/** Values BEFORE the fix — measured on the pre-fix engine with the same networks and seeds. */
const BEFORE = {
  blockCap1: { abandoned: 10_594.6, th: 0.51449, blockedA: 0.2060 },
  blockCap3: { abandoned: 12_566.6, th: 0.48922, blockedA: 0.0246 },
  retry: { abandoned: 24_530.2, th: 0.79206, blockedA: 0 },
};

const blk1 = runAll(blockScene(1));
const blk3 = runAll(blockScene(3));
const rtr = runAll(retryScene);

describe('Ф50-Б1 сцена с БЛОКИРОВКОЙ: бюджет ожидания тратится и там', () => {
  it(`сцена содержательная: доля заблокированного серверо-времени на A = ${blk1.blockedA.toFixed(3)}`, () => {
    // without blocking this block would be testing nothing — the missing
    // "positive control" that once left tests here resting on degenerate scenes
    expect(blk1.blockedA).toBeGreaterThan(0.05);
  });

  it(`отвал ${BEFORE.blockCap1.abandoned} → ${blk1.abandoned.toFixed(1)} (+${((blk1.abandoned / BEFORE.blockCap1.abandoned - 1) * 100).toFixed(1)} %)`, () => {
    // the growth is not "some growth": the measurement gave +20.3 %, and the band is set around it
    expect(blk1.abandoned / BEFORE.blockCap1.abandoned).toBeGreaterThan(1.15);
    expect(blk1.abandoned / BEFORE.blockCap1.abandoned).toBeLessThan(1.30);
  });

  it(`и пропускная способность ЧЕСТНО падает: ${BEFORE.blockCap1.th} → ${blk1.th.toFixed(4)}`, () => {
    /**
     * The flip side of the same number: customers who "made it" only because
     * their timer was paused while blocked now leave. Staying silent about it
     * made the bottleneck look cheaper than it is.
     */
    expect(blk1.th).toBeLessThan(BEFORE.blockCap1.th * 0.98);
  });

  it(`ЭФФЕКТ ПРИНАДЛЕЖИТ БЛОКИРОВКЕ: при буфере 3 (blocked ${blk3.blockedA.toFixed(3)}) рост всего +${((blk3.abandoned / BEFORE.blockCap3.abandoned - 1) * 100).toFixed(1)} %`, () => {
    /**
     * The discriminating test. If the fix changed abandonment "in general" (for
     * example, by affecting ordinary queues), it would give the same growth on a
     * scene with almost no blocking. Here blocking is an order of magnitude
     * smaller — and so is the growth.
     */
    expect(blk3.blockedA).toBeLessThan(blk1.blockedA / 5);
    // the INCREMENTS are compared, not the ratios: both ratios are close to 1, and
    // dividing one by the other does not tell +20 % from +1 % (the first version of
    // the test required "1.20 > 4.06" and failed on correct physics)
    const grow1 = blk1.abandoned / BEFORE.blockCap1.abandoned - 1;
    const grow3 = blk3.abandoned / BEFORE.blockCap3.abandoned - 1;
    expect(grow3).toBeLessThan(0.05);
    expect(grow1).toBeGreaterThan(grow3 * 5);
  });
});

describe('Ф50-Б1 сцена с ПАУЗОЙ ПОВТОРА: бюджет тратится и в backoff', () => {
  it(`сцена содержательная: суммарное время в backoff = ${rtr.backoff.toFixed(0)} на окно 78 000`, () => {
    expect(rtr.backoff).toBeGreaterThan(1_000);
  });

  it(`отвал ${BEFORE.retry.abandoned} → ${rtr.abandoned.toFixed(1)} (+${((rtr.abandoned / BEFORE.retry.abandoned - 1) * 100).toFixed(1)} %)`, () => {
    expect(rtr.abandoned / BEFORE.retry.abandoned).toBeGreaterThan(1.35);
    expect(rtr.abandoned / BEFORE.retry.abandoned).toBeLessThan(1.50);
  });

  it(`пропускная способность ${BEFORE.retry.th} → ${rtr.th.toFixed(4)}: «повторим позже» оплачено клиентами`, () => {
    expect(rtr.th).toBeLessThan(BEFORE.retry.th * 0.95);
  });
});

describe('Ф50-Б1 закон сохранения держится и с новым расходом бюджета', () => {
  it('никто не теряется молча: ушедшие + вышедшие + в DLQ ≤ пришедших', () => {
    for (const net of [blockScene(1), retryScene]) {
      const r = simulate(net, CFG(11));
      expect(r.departures + r.abandoned! + r.dropped + r.dlqCount).toBeLessThanOrEqual(r.arrivals);
      // and the per-node sum matches the overall abandonment counter
      const byNode = r.stations.reduce((a, s) => a + (s.abandoned ?? 0), 0);
      expect(byNode).toBe(r.abandoned);
    }
  });
});

describe('Ф50-Б1 сети БЕЗ терпения / без блокировки не сдвинулись ни на бит', () => {
  /**
   * The fingerprints were taken FROM THE ENGINE BEFORE THE FIX by direct
   * comparison and are PINNED here.
   *
   * ⚠ ABOUT THE BOUNDARY: there is ONE class of networks whose bytes changed on
   * purpose — a pooled station WITH PATIENCE. Before the fix it armed an
   * abandonment timer for EVERY item, including one that a performer picked up
   * at the same instant; the dead event stayed in the heap and cut the integrals
   * at different points than for the same network on dedicated servers. The
   * invariant "pool ≡ servers bit for bit" held by LUCK of rounding: on a window
   * of 20 000 (seed 20260731) it does not hold for the PRE-fix engine either —
   * ρ 0.5361029055611723 versus …26. Now the timer is armed only for an item that
   * REALLY stays waiting, and the equality is structural rather than lucky (the
   * pool ≡ servers test on a network with blocking and patience in
   * `resources.test.ts` checks this on its own scene).
   */
  const RUN: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };
  const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');

  it('терпение БЕЗ блокировки и БЕЗ повторов — тот же sha256', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.7 }, patience: { kind: 'lognormal', mean: 3, cv: 1.4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.9, cv: 0.7 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.55, cv: 1.9 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fp(simulate(net, RUN)))
      .toBe('5ddc2103be7e99b378cab736c6c51497d9ed2973e0dc4854e118c67eb1fbdfd5');
  });

  it('БЛОКИРОВКА без терпения — тот же sha256 (бюджета нет, тратить нечего)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 3 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.4, cv: 0.8 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, inputCap: 2, service: { kind: 'lognormal', mean: 1.5, cv: 1.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fp(simulate(net, RUN)))
      .toBe('2c7d967d62944a0f8481156d38683bca0b5433c418fac562a00432204ce8d5d0');
  });
});
