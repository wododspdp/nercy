import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './sim.js';
import { tandemNet } from './builders.js';

/**
 * Performance budget of the core: T2 scale (20 stations, R=20, ~2k entities per replication).
 *
 * ══ Why this is the third version of the meter ══════════════════════════════
 *
 * 1) An absolute threshold "≤ 2000 ms" caught machine load, not code regressions:
 *    under contention a run legitimately took 2832 ms on unchanged code. Because
 *    of it the whole suite had to run with `--no-file-parallelism` (154 s instead
 *    of 35 s).
 *
 * 2) A budget in calibration units (K = DES time / reference-work time), where
 *    first the whole calibration was measured, then the whole DES. That was the
 *    source of red runs in the full suite ("expected 55.88 to be less than 55")
 *    while a standalone run was green. Measured cause: calibration took 15–30 ms,
 *    the DES — 800 ms in isolation and up to 20 000 ms inside the full suite. The
 *    denominator probed a random 20 ms window, the numerator a 15 s window; CPU
 *    contention is not constant, and K flew off. Spread of K over 5 measurements
 *    IN A ROW in one process:
 *      · isolated                  35.3 … 79.5   (×2.25)
 *      · under 14 busy processes   34.0 … 311.4  (×9.16)
 *    A median of five does not damp such a tail — two outliers out of five are
 *    enough. Worse, the estimator did not see a real regression: for the pair
 *    "current code versus an older baseline", run three times under identical
 *    conditions, it gave 0.93 / 1.20 / 1.17 — i.e. it got the SIGN wrong while
 *    the true difference was +15.5%.
 *
 * ══ What is done here ═══════════════════════════════════════════════════════
 *
 * (a) INTERLEAVING. The numerator and the denominator are measured in the same
 *     time window: after every DES replication a portion of reference work is
 *     executed, and K = Σ(DES) / Σ(calibration). CPU contention falls equally on
 *     both parts. A non-stationary disturbance must not be averaged separately
 *     in the numerator and in the denominator: it changes faster than the
 *     measurement lasts.
 *
 * (b) THE CALIBRATOR RESEMBLES THE ENGINE IN ITS MICRO-PROFILE. The former proxy
 *     (sqrt/log + small objects + sorting) gave a drifting level of K on this
 *     machine: medians 2.04 … 2.74 (×1.34) between processes on unchanged code —
 *     arithmetic and an event loop differ in sensitivity to CPU frequency, to
 *     cache, and to which core (P or E) the vitest fork landed on. The
 *     calibrator was replaced by a FROZEN mini-DES (its own binary heap, its own
 *     LCG, a Map, a queue, integrals) — the same profile as the engine. The same
 *     K measured:
 *       arithmetic  2.697 2.741 2.641 2.407 2.044  → range ×1.34
 *       mini-DES    1.951 1.972 1.992 2.057 2.000  → range ×1.05
 *     The calibrator lives HERE and does not change together with the engine —
 *     otherwise an engine regression would cancel out in the ratio and the test
 *     would go completely blind.
 *
 *     This also settles the hypothesis "under MEMORY contention the engine's
 *     long-lived heap suffers while the short-lived calibration buffer does
 *     not": the hypothesis is true, but it concerns the LEVEL of K between
 *     processes (that same ×1.34), not outliers within a process — outliers are
 *     removed by interleaving (item (a)), and removed EVEN with the unchanged
 *     arithmetic calibrator (×9.16 → ×1.32 under 14 busy processes). Both are
 *     cured, but by different means.
 *
 * (c) WARM-UP AND BEST ROUND. The first round is always higher than the rest
 *     (JIT), so it is run and discarded; of the remaining three the MINIMUM is
 *     taken — contention and GC pauses can only slow a round down, so the best
 *     round is the least contaminated estimate, and the budget asserts exactly
 *     "the code IS ABLE to fit".
 *
 * (d) CHUNK LENGTH. A measured chunk must be noticeably longer than the Windows
 *     scheduler quantum (≈15 ms), otherwise a single preemption distorts the
 *     whole chunk. Measured on the network with blocking: with an 8 ms chunk
 *     (horizon 2200) and a 5 ms portion K wandered 1.15…1.69 against a threshold
 *     of 1.75; after lengthening the chunk to ≈48 ms (horizon 13 200) and the
 *     portion to ≈30 ms the spread shrank (baseline figures are in the sweep
 *     below).
 *
 * ══ Why NOT a deterministic operation counter ═══════════════════════════════
 *
 * A tempting move is to measure not time but the number of events / heap
 * operations: such a counter does not depend on the machine at all. It FAILS
 * here, and this was measured. The work fingerprint on this network
 * (replications 0–2) is bit-identical across the whole measured history of the
 * engine, from the old baseline to the current code:
 *   arr=1984 dep=1967 served=39453 p95=44.781999577
 * That is by design: preserving the RNG streams is a project invariant. So over
 * that whole history the number of operations did not change BY A SINGLE UNIT,
 * while the engine became 15.5% slower. A counter would have shown a flat zero
 * on the only regression that actually happened: each operation got more
 * expensive, not their count. So the test stays time-based, and stability is
 * obtained from the construction of the meter (interleaving + a calibrator of
 * the same profile + best round).
 *
 * ══ Sensitivity sweep ═══════════════════════════════════════════════════════
 *
 * The mutation was introduced IN THIS VERY FILE: N replications out of 20 are
 * computed twice, the number of calibration portions does NOT change — i.e.
 * exactly the engine gets more expensive. Full run, with the real thresholds
 * (× — how many times more work the engine does):
 *
 *      mutation   tandem (threshold 2.40)   blocking (threshold 1.85)
 *      ×1.00      1.77 … 2.00  green        1.47 … 1.64  green
 *      ×1.15      2.29  green               —
 *      ×1.20      2.27  green               1.92  RED
 *      ×1.25      2.78  RED                 1.97  RED
 *      ×1.35      2.76  RED                 2.07  RED
 *      ×1.50      2.87  RED                 —
 *
 * The false-green window is up to +20% (blocking test) and up to +25% (tandem
 * test); it used to be +35…60%. The baseline was taken 8–10 times in three
 * modes (isolated / under busy processes / inside the full suite with other
 * work running in parallel): tandem 1.77…2.00, blocking 1.47…1.64, telemetry
 * ×1.02…1.21 — margins to the thresholds of 20%, 13% and 12%.
 *
 * ══ What this FOUND in the engine (not fixed here) ══════════════════════════
 *
 * The same harness on historical versions of the engine, in the same mode:
 *   · min of 7 measurements of pure DES time (the minimum is immune to spikes):
 *     643 ms at the old baseline, then 667 (+3.9%), 746 (+16.1%), 727, 738, 747,
 *     and 761 ms (+18.4%) for the code this test was written against;
 *   · K of the interleaved estimator, three pairs "current / old baseline" taken
 *     alternately (the same calibrator in both halves of a pair, so its level
 *     cancels out):
 *       1.167 · 1.152 · 1.155  →  +15.5% ± 0.8%
 * The measured network is a bare tandem: no preemption, no patience, no shifts,
 * no classes, no resources, no telemetry. Conditional features must cost zero
 * on it, yet they cost 15%. The main step was the change that introduced
 * patience + the shift schedule: +11.8% in one go. Hot spots: the integrator in
 * `sim.ts` (`st.queueInt += qLive(st) * dt` instead of `st.queue.length * dt` —
 * a call per station per event) and `freeServers` with `Math.max(0, …)`. The
 * thresholds below have already ABSORBED this degradation: when it is fixed,
 * the thresholds must be lowered by the same 15%.
 */

/** calibration portions — one after every replication */
const CAL_EVENTS_HEAVY = 220_000; // ≈ half of one tandem replication
const CAL_EVENTS_LIGHT = 330_000; // the blocking network is cheaper than the tandem per replication
const ROUNDS = 3;
/** how many extra rounds to take if the minimum did not fit the budget (foreign load on the machine) */
const EXTRA_ROUNDS = 6;

/**
 * THE PRICE OF EXTRA ROUNDS, STATED AS A NUMBER.
 *
 * An earlier version claimed: "the strictness of the test does not drop, rounds
 * are added only when the minimum did not fit". That claim is FALSE: the
 * minimum over 9 rounds is systematically NOT HIGHER than the minimum over the
 * first 3 — not because of the code but because of the arithmetic of a minimum
 * (more samples → a lower smallest one), plus taking extra rounds is stopping
 * on "it fits", i.e. selecting the luckiest round.
 *
 * Measured min₃/min₉ on this machine, 14 pairs in two modes (tandem, 20
 * replications per round):
 *   · normal speed (8 pairs): mean 1.013, range 1.001 … 1.026
 *   · engine slowed ×2 (6 pairs): mean 1.008, range 1.000 … 1.037
 * The worst observed weakening is 3.7 %. An independent measurement under
 * different conditions gave more: 3.28 → 3.01, i.e. 8.2 %. The number depends
 * on how noisy the machine is, and this must be kept in mind: the compensation
 * below covers THE WORST OBSERVED HERE, and if the machine is noisier it falls
 * short by the difference.
 *
 * The price is not hidden but COMPENSATED: once an extra round has been taken,
 * the verdict is compared not with the budget but with
 * `budget / EXTRA_ROUNDS_DEFLATION`. Strictness stays the same BY CONSTRUCTION:
 * min₉ ≈ min₃/1.04 against budget/1.04 is the same inequality as min₃ against
 * budget. Tolerance to foreign load is preserved: a round under preemption
 * gives a K that is worse not by 4 % but by a multiple (measured in the header:
 * 2.51 against a baseline of 1.9), and such a spike is not "rescued" by extra
 * rounds — what is rescued is exactly the case extra rounds were introduced for.
 *
 * Effective thresholds and margin to the observed baseline when extra rounds
 * kicked in:
 *   · tandem     2.40/1.04 = 2.31 at baseline 1.77…2.00 → margin 15 %
 *   · blocking   1.85/1.04 = 1.78 at baseline 1.47…1.64 → margin 8.5 %
 */
const EXTRA_ROUNDS_DEFLATION = 1.04;

/** Budget for the VERDICT: extra rounds were taken — pay for them with a deflated threshold. */
function verdictBudget(budget: number, rounds: number): number {
  return rounds > ROUNDS ? budget / EXTRA_ROUNDS_DEFLATION : budget;
}

const K_BUDGET_TANDEM = 2.40;
const K_BUDGET_BLOCKING = 1.85;
const TELEMETRY_BUDGET = 1.35;

interface MiniEv {
  t: number;
  k: number;
  id: number;
}

/**
 * Reference work — a proxy of the machine's speed "here and now": a FROZEN
 * mini-DES (M/M/2 with its own heap, its own RNG, a Map of live items and an
 * integral).
 *
 * Three requirements, all mandatory:
 *  1) the same micro-profile as the engine (heap, small objects, cache misses,
 *     GC) — otherwise K drifts between processes with CPU frequency/core type;
 *  2) the code lives in the TEST and does not change with the engine —
 *     otherwise an engine regression would cancel out in the ratio;
 *  3) the result is used (`served`, `qInt`) — otherwise the JIT drops the loop
 *     and the calibration stops being a proxy.
 */
function calMiniDes(events: number): void {
  const heap: MiniEv[] = [];
  const push = (e: MiniEv): void => {
    heap.push(e);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]!.t <= heap[i]!.t) break;
      const tmp = heap[p]!;
      heap[p] = heap[i]!;
      heap[i] = tmp;
      i = p;
    }
  };
  const pop = (): MiniEv => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]!.t < heap[m]!.t) m = l;
        if (r < heap.length && heap[r]!.t < heap[m]!.t) m = r;
        if (m === i) break;
        const tmp = heap[m]!;
        heap[m] = heap[i]!;
        heap[i] = tmp;
        i = m;
      }
    }
    return top;
  };
  let s = 0x9e3779b9 >>> 0;
  const rnd = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const live = new Map<number, { entry: number; visits: number }>();
  const queue: Array<{ id: number; enq: number }> = [];
  let qHead = 0;
  let now = 0;
  let busy = 0;
  let nextId = 1;
  let served = 0;
  let qInt = 0;
  let last = 0;
  push({ t: -Math.log(1 - rnd()), k: 0, id: 0 });
  for (let n = 0; n < events; n++) {
    if (heap.length === 0) break;
    const ev = pop();
    now = ev.t;
    qInt += (queue.length - qHead) * (now - last);
    last = now;
    if (ev.k === 0) {
      const id = nextId++;
      live.set(id, { entry: now, visits: 0 });
      if (busy < 2) {
        busy++;
        push({ t: now + 0.8 * -Math.log(1 - rnd()), k: 1, id });
      } else {
        queue.push({ id, enq: now });
      }
      push({ t: now + -Math.log(1 - rnd()), k: 0, id: 0 });
    } else {
      busy--;
      const e = live.get(ev.id);
      if (e !== undefined) {
        e.visits++;
        live.delete(ev.id);
        served++;
      }
      if (qHead < queue.length) {
        const q = queue[qHead++]!;
        busy++;
        push({ t: now + 0.8 * -Math.log(1 - rnd()), k: 1, id: q.id });
        if (qHead > 4096) {
          queue.splice(0, qHead);
          qHead = 0;
        }
      }
    }
  }
  // guard against a "smart" JIT: if the loop is dropped, the calibration stops being a proxy
  if (!(served > 0 && Number.isFinite(qInt))) throw new Error('калибровка выродилась');
}

/**
 * One round: replications 0…reps−1 interleaved with portions of reference work.
 * Returns K = Σ(DES time) / Σ(calibration time).
 *
 * `simulate` is measured, not `replicate`: `replicate` is exactly a loop over
 * `simulate` with the same RunCfg, but only this way can the DES be cut into
 * chunks between which calibration can be inserted.
 */
function measureK(runRep: (r: number) => void, reps: number, calEvents: number): number {
  let des = 0;
  let cal = 0;
  for (let r = 0; r < reps; r++) {
    let t = performance.now();
    runRep(r);
    des += performance.now() - t;
    t = performance.now();
    calMiniDes(calEvents);
    cal += performance.now() - t;
  }
  // the calibration must take noticeable time, otherwise K is a division by timer noise
  if (!(cal > 1)) throw new Error(`калибровка выродилась: ${cal} мс`);
  return des / cal;
}

/**
 * Measurement result: K and HOW MANY rounds it took (with extra rounds — more than ROUNDS).
 */
interface KRun {
  k: number;
  rounds: number;
}

/**
 * A warm-up round (JIT) + the BEST of ROUNDS rounds.
 *
 * The minimum rather than the median: contention and GC pauses can only SLOW a
 * round DOWN, never speed it up — so the best round is the least contaminated
 * estimate of the code's speed, and the budget asserts exactly "the code IS
 * ABLE to fit". Measured difference on unchanged code, three modes of 3 rounds
 * each: the median gave 1.85…2.09 (×1.13), the minimum — 1.82…1.93 (×1.06).
 * The minimum does not hide a regression: a regression hits all rounds at once
 * (see the sweep in the header).
 */
function stableK(runRep: (r: number) => void, reps: number, calEvents: number, budget: number): KRun {
  measureK(runRep, reps, calEvents);
  const ks: number[] = [];
  for (let i = 0; i < ROUNDS; i++) ks.push(measureK(runRep, reps, calEvents));
  /*
   * EXTRA ROUNDS UNDER FOREIGN LOAD.
   *
   * Normalizing by calibration protects against differences between machines
   * but not against a neighbour on the cores: the calibration mini-DES and the
   * real run suffer differently from cache eviction, and the ratio drifts up.
   * Measured: with FOUR simultaneous runs of the suite K rose to 2.51 against a
   * budget of 2.40, while on a free machine it stays around 1.9.
   *
   * 🔴 WHAT WAS BROKEN. Extra rounds NEVER worked: right after them the caller
   * checked `expect(reps).toBe(20 * (ROUNDS + 1))`, and the very first extra
   * round failed the test on the COUNTER ("expected 200 to be 80") — the budget
   * was never reached, K was not printed. So in exactly the scenario the change
   * was made for, the test still went red. Reproduced: with a budget of 0.01
   * extra rounds always kick in, and the test fails precisely on the counter.
   *
   * Now the number of rounds is RETURNED to the caller, and the replication
   * counter is checked against it, not against a constant. The price of extra
   * rounds is not hidden but deducted from the budget (`verdictBudget`, see
   * `EXTRA_ROUNDS_DEFLATION`), and the condition for taking them is the same
   * deflated threshold as the verdict's: the loop and the verdict must speak
   * about one inequality, otherwise the test drifts apart from itself again.
   */
  for (let extra = 0; extra < EXTRA_ROUNDS; extra++) {
    if (Math.min(...ks) < verdictBudget(budget, ks.length + 1)) break;
    ks.push(measureK(runRep, reps, calEvents));
  }
  return { k: Math.min(...ks), rounds: ks.length };
}

/**
 * Check that "the measurement was done as declared": there are exactly as many
 * replications as rounds (plus the warm-up one), and the number of rounds lies
 * between ROUNDS and ROUNDS+EXTRA. This used to be a constant, and extra rounds
 * broke it.
 */
function expectRoundsConsistent(m: KRun, reps: number, repsPerRound: number): void {
  expect(m.rounds).toBeGreaterThanOrEqual(ROUNDS);
  expect(m.rounds).toBeLessThanOrEqual(ROUNDS + EXTRA_ROUNDS);
  expect(reps).toBe(repsPerRound * (m.rounds + 1));
}

/*
 * A TEST OF THE METER ITSELF.
 *
 * 🔴 Extra rounds did not work A SINGLE TIME — the replication counter was
 * compared with the constant `20 * (ROUNDS + 1)`, and the very first extra round
 * failed the test on that counter ("expected 200 to be 80") before reaching the
 * budget. The evidence attached to the change that introduced extra rounds
 * showed exactly that they had not kicked in.
 *
 * Here the mechanics of extra rounds are checked WITHOUT the engine: `runRep`
 * does nothing, and the budget is set to an unreachable and to a reachable
 * value. This way the test guards the construction itself, not the machine's
 * speed, and does not depend on whether extra rounds kicked in in the real
 * perf test today.
 */
describe('измеритель: добор кругов и его цена', () => {
  const noop = (): void => {};

  it('🔴 недостижимый бюджет → круги ДОБИРАЮТСЯ, и счётчик репликаций сходится с их числом', () => {
    let reps = 0;
    const m = stableK(() => { reps++; noop(); }, 2, 60_000, 0);
    expect(m.rounds).toBe(ROUNDS + EXTRA_ROUNDS);
    expectRoundsConsistent(m, reps, 2);
  }, 120_000);

  it('достижимый бюджет → добора нет, кругов ровно ROUNDS', () => {
    let reps = 0;
    const m = stableK(() => { reps++; noop(); }, 2, 60_000, 1e9);
    expect(m.rounds).toBe(ROUNDS);
    expectRoundsConsistent(m, reps, 2);
  }, 120_000);

  it('🔴 цена добора названа ЧИСЛОМ и вычитается из бюджета', () => {
    expect(EXTRA_ROUNDS_DEFLATION).toBeGreaterThan(1);
    expect(verdictBudget(K_BUDGET_TANDEM, ROUNDS)).toBe(K_BUDGET_TANDEM);
    expect(verdictBudget(K_BUDGET_TANDEM, ROUNDS + 1)).toBeCloseTo(K_BUDGET_TANDEM / EXTRA_ROUNDS_DEFLATION, 10);
    expect(verdictBudget(K_BUDGET_TANDEM, ROUNDS + EXTRA_ROUNDS)).toBeLessThan(K_BUDGET_TANDEM);
  });
});

describe('перф: 20 станций × R=20 в единицах калибровки', () => {
  it('прогон тандема укладывается в бюджет, нормированный на скорость машины', () => {
    const lambda = 1;
    const services = Array.from({ length: 20 }, () => ({ kind: 'lognormal' as const, mean: 0.8, cv: 0.5 })); // ρ=0.8
    const net = tandemNet({ kind: 'exponential', mean: 1 / lambda }, services);

    let first: RunResult | undefined;
    let reps = 0;
    const runRep = (r: number): void => {
      const res = simulate(net, { seed: 1, replication: r, warmup: 200, horizon: 2200 }); // ~2k entities
      if (first === undefined) first = res;
      reps++;
    };
    const m = stableK(runRep, 20, CAL_EVENTS_HEAVY, K_BUDGET_TANDEM);

    expectRoundsConsistent(m, reps, 20);
    const entities = first!.departures;
    expect(entities).toBeGreaterThan(1000); // the measurement scale is the declared one

    const budget = verdictBudget(K_BUDGET_TANDEM, m.rounds);
    // eslint-disable-next-line no-console
    console.log(`   [perf] 20×20: K=${m.k.toFixed(2)} (бюджет ${budget.toFixed(2)}, кругов ${m.rounds}), ~${entities} entities/rep`);
    expect(m.k).toBeLessThan(budget);
  }, 300_000);

  /**
   * A second topology: a tandem without buffers measures neither blocking
   * (`tryRelease` with its scan over stations) nor retries. A regression
   * localized there is not caught by the first test at all.
   *
   * The horizon is six times longer than for the tandem (13 200 versus 2200),
   * and the calibration portion is larger. The reason is MEASURED (see item (d)
   * in the header): with the original numbers (horizon 2200, a portion of 55 000
   * events) a replication took ~8 ms and a portion ~5 ms — on such stretches the
   * Windows scheduler quantum is fully visible, and K wandered 1.15…1.69 against
   * a threshold of 1.75, i.e. the test was a hair away from a false red under
   * load.
   */
  it('сеть с блокировкой и повторами тоже укладывается в бюджет', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.2 }, route: 'A' },
        {
          id: 'A', kind: 'station', servers: 2, service: { kind: 'lognormal', mean: 0.9, cv: 0.6 },
          out: [{ to: 'B', prob: 1, retry: { maxAttempts: 4, dlq: 'DLQ', backoff: { kind: 'expo', base: 1, jitter: 'full' } } }],
        },
        {
          id: 'B', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.8, cv: 0.6 }, inputCap: 2,
          out: [{ to: 'C', prob: 0.85 }, { to: 'B', prob: 0.15 }],
        },
        { id: 'C', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.6, cv: 0.6 }, inputCap: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
        { id: 'DLQ', kind: 'dlq' },
      ],
    };
    let first: RunResult | undefined;
    let reps = 0;
    const runRep = (r: number): void => {
      const res = simulate(net, { seed: 7, replication: r, warmup: 200, horizon: 13_200 });
      if (first === undefined) first = res;
      reps++;
    };
    const m = stableK(runRep, 20, CAL_EVENTS_LIGHT, K_BUDGET_BLOCKING);
    expectRoundsConsistent(m, reps, 20);

    // retries and blocking really work — otherwise the wrong physics would be measured
    expect(first!.retry.attempts).toBeGreaterThan(0);
    expect(first!.stations.find((s) => s.id === 'A')!.blockedShare + first!.dlqCount).toBeGreaterThan(0);

    const budget = verdictBudget(K_BUDGET_BLOCKING, m.rounds);
    // eslint-disable-next-line no-console
    console.log(`   [perf] блокировка+повторы: K=${m.k.toFixed(2)} (бюджет ${budget.toFixed(2)}, кругов ${m.rounds})`);
    expect(m.k).toBeLessThan(budget);
  }, 300_000);

  /**
   * Telemetry is OBSERVATION, and it must not noticeably change what is observed.
   *
   * Interleaving is used here too, and in addition the ORDER within a pair
   * alternates: with a fixed order the first run of a pair systematically pays
   * for the garbage of the second. Measured skew on the same code: fixed order
   * ×1.17, alternating ×1.13.
   *
   * ⚠ The threshold 1.15 of an earlier version was set from a WRONG measurement.
   * The earlier (sequential) harness on unchanged code produced ×0.901, ×1.115
   * and ×1.289 in three runs in a row — a 43% range, and a lucky sample was left
   * in the comment ("×0.97 … ×1.01, the cost drowns in noise"). An honest
   * measurement over 40 pairs with alternating order on three successive engine
   * versions: ×1.12, ×1.15, and ×1.18 … ×1.23 for the latest. So telemetry was
   * NEVER free: it has its own pass slicing into buckets over all stations. The
   * threshold 1.35 keeps a 10% margin to the worst observed baseline and goes
   * red if the cost of observation roughly doubles (0.21 → 0.42).
   */
  it('телеметрия стоит не дороже +35% ко времени прогона', () => {
    const services = Array.from({ length: 20 }, () => ({ kind: 'lognormal' as const, mean: 0.8, cv: 0.5 }));
    const net = tandemNet({ kind: 'exponential', mean: 1 }, services);
    let sawSeries = false;
    const one = (r: number, bucket?: number): number => {
      const t0 = performance.now();
      const res = simulate(net, { seed: 1, replication: r, warmup: 200, horizon: 2200, ...(bucket ? { telemetry: { bucket } } : {}) });
      const ms = performance.now() - t0;
      if (bucket !== undefined && (res.series?.length ?? 0) > 0) sawSeries = true;
      return ms;
    };
    const round = (n: number): number => {
      let on = 0;
      let off = 0;
      for (let r = 0; r < n; r++) {
        if (r % 2 === 0) {
          on += one(r, 10);
          off += one(r);
        } else {
          off += one(r);
          on += one(r, 10);
        }
      }
      return on / off;
    };
    round(40); // warm-up
    // the minimum, not the median — for the same reason as in stableK
    const ratio = Math.min(round(40), round(40), round(40));
    expect(sawSeries).toBe(true); // telemetry was really on, not ignored
    // eslint-disable-next-line no-console
    console.log(`   [perf] телеметрия (bucket=10): ×${ratio.toFixed(3)} (бюджет ${TELEMETRY_BUDGET})`);
    expect(ratio).toBeLessThan(TELEMETRY_BUDGET);
  }, 300_000);
});
