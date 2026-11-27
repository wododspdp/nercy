import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';
import { preemptiveResumeWq, cobhamWq, conservationCheck, type PriorityClass } from '@ops/analytic';

/**
 * PREEMPTIVE-RESUME IN THE ENGINE.
 *
 * The debt this block pays off: the formula `preemptiveResumeWq` lived in
 * `@ops/analytic` WITHOUT physics behind it — code not exercised in practice
 * rots silently, and it was there that a false theorem about the conservation
 * law survived for a long time. Here the physics exists, and the formula is
 * checked against a MEASUREMENT, not a restatement.
 *
 * ── MUTATION PROOF (what exactly is verified and what is NOT) ──────────────
 * Each mutation is an edit of ONE place in the engine + a run of this file with
 * the EXIT CODE checked. Red = the test is alive.
 *
 *   RED (the test holds):
 *     • `a.cls <= cls` → `<`   — an EQUALLY important item becomes the victim: 3 tests
 *     • the remainder is not used (repeat instead of resume): 4 tests, ρ went to 1.0
 *     • the interrupted item returns to the TAIL of the queue, not the head: 3 tests
 *     • the version check `ev.qseq !== pent.sseq` removed: the run crashes with
 *       the exception about a station starting service of a vanished item
 *     • a resume creates a SECOND wait record: 4 tests
 *     • the victim is the MOST important (`a.cls > vcls` → `<`): 9 tests
 *     • among equals the one started EARLIER is interrupted (`a.at > vat` → `<`): 1 test
 *     • `preemptLower` always false (feature off): 9 tests
 *     • the remainder zeroed (`ent.rem = 0`): 5 tests
 *     • the conjunct `preemptLower(...)` removed from `deposit`: 6 tests
 *
 *   GREEN, AND THIS IS STATED, NOT HIDDEN:
 *     • the conjunct `st.preempt` in `deposit` is a PERF GUARD, not something a
 *       test can catch: without preemption the `inSvc` map is empty, and
 *       `preemptLower` returns false anyway. The conjunct exists so that those
 *       without the feature do not pay for a Map traversal.
 *     • the `pent === undefined` half of the staleness check is defensive: an
 *       item on a server cannot vanish (it is in no queue, `maxVisits` fires
 *       AFTER completion). No scenario distinguishing the behaviour has been
 *       built, so the check is marked NOT COVERED rather than passed off as
 *       proven.
 *
 * ⚠ THE SCENARIO IS DELIBERATELY NON-DEGENERATE. Tests have repeatedly rested on
 * scenarios where the claim held BY ACCIDENT: equal τ across classes, equal cv,
 * `prob=1` in a tandem. Here the classes DIFFER on every axis:
 *   λ  0.4 versus 0.3
 *   τ  0.5 versus 2      (4×)
 *   cv 2   versus 0.3    (6.7×)
 * It is exactly on such a scenario that the conservation law breaks under
 * preemption; with equal τ and cv it would hold identically and verify nothing.
 */

/** The same set the reference formula reads — the numbers are not made up but declared once. */
const CLASSES: PriorityClass[] = [
  { id: 'hi', lambda: 0.4, meanService: 0.5, cv: 2, priority: 1 },
  { id: 'lo', lambda: 0.3, meanService: 2, cv: 0.3, priority: 2 },
];

/** ρ = 0.4·0.5 + 0.3·2 = 0.8 — the load is the same for both disciplines. */
const RHO = 0.8;

function scene(preempt: boolean): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        // total flow λ = 0.7; the shares 0.4 and 0.3 are normalized by the engine
        interarrival: { kind: 'exponential', mean: 1 / 0.7 },
        route: 'S',
        classes: [
          { id: 'hi', share: 0.4, priority: 1, service: { kind: 'lognormal', mean: 0.5, cv: 2 } },
          { id: 'lo', share: 0.3, priority: 2, service: { kind: 'lognormal', mean: 2, cv: 0.3 } },
        ],
      },
      {
        id: 'S',
        kind: 'station',
        servers: 1,
        // the station's distribution is not used here: both classes have their own
        service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        ...(preempt ? { preemption: 'resume' as const } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const SEEDS = [1, 2, 3, 4, 5];
const HORIZON = 400_000;

interface Measured {
  hi: number;
  lo: number;
  rho: number;
  preemptions: number;
  servedTotal: number;
  servedByClass: number;
}

function measure(preempt: boolean): Measured {
  const acc: Measured = { hi: 0, lo: 0, rho: 0, preemptions: 0, servedTotal: 0, servedByClass: 0 };
  for (const seed of SEEDS) {
    const cfg: RunCfg = { seed, warmup: HORIZON * 0.1, horizon: HORIZON };
    const st = simulate(scene(preempt), cfg).stations[0]!;
    const bc = st.byClass!;
    acc.hi += bc[0]!.Wq;
    acc.lo += bc[1]!.Wq;
    acc.rho += st.rho;
    acc.preemptions += st.preemptions ?? 0;
    acc.servedTotal += st.served;
    acc.servedByClass += bc[0]!.served + bc[1]!.served;
  }
  const n = SEEDS.length;
  return {
    hi: acc.hi / n, lo: acc.lo / n, rho: acc.rho / n,
    preemptions: acc.preemptions / n, servedTotal: acc.servedTotal, servedByClass: acc.servedByClass,
  };
}

const PRE = measure(true);
const COB = measure(false);
const fPre = preemptiveResumeWq(CLASSES);
const fCob = cobhamWq(CLASSES);
const wqOf = (r: typeof fPre, id: string): number => r.classes.find((c) => c.id === id)!.Wq;

describe('Ф50-Б7 вытеснение: дисциплина ДЕЙСТВИТЕЛЬНО срабатывает', () => {
  it(`прерываний за прогон: ${PRE.preemptions.toFixed(0)} (у невытесняющей — ${COB.preemptions})`, () => {
    // zero here would mean "preemption is declared but does not work", and any
    // conclusion "the important class got faster" would be bought by a non-preemptive run
    expect(PRE.preemptions).toBeGreaterThan(1_000);
    expect(COB.preemptions).toBe(0);
  });

  it('поле `preemptions` УСЛОВНОЕ: у сети без вытеснения его нет вовсе', () => {
    const withP = simulate(scene(true), { seed: 7, warmup: 100, horizon: 2_000 }).stations[0]!;
    const noP = simulate(scene(false), { seed: 7, warmup: 100, horizon: 2_000 }).stations[0]!;
    expect(Object.prototype.hasOwnProperty.call(withP, 'preemptions')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(noP, 'preemptions')).toBe(false);
  });

  it('возобновление НЕ удваивает счётчик: Σ по классам = served станции', () => {
    // if a resumed item created a second wait record, it would enter `served`
    // twice — and "Wq dropped" would be arithmetic, not physics
    expect(PRE.servedByClass).toBe(PRE.servedTotal);
    expect(COB.servedByClass).toBe(COB.servedTotal);
  });
});

describe('Ф50-Б7 RESUME, а не REPEAT: работа не переделывается', () => {
  it(`загрузка станции ${PRE.rho.toFixed(4)} (вытеснение) против ${COB.rho.toFixed(4)} (Кобхэм), теория ${RHO}`, () => {
    /**
     * THE MAIN discriminator between the disciplines. Under `preemptive-repeat`
     * an interrupted item would start OVER and the work done would be thrown
     * away: with ~86k interruptions per run the load would go far above 0.8.
     * Equal ρ for both disciplines is direct proof that the remainder is NOT
     * resampled.
     */
    expect(PRE.rho).toBeGreaterThan(RHO - 0.01);
    expect(PRE.rho).toBeLessThan(RHO + 0.01);
    expect(Math.abs(PRE.rho - COB.rho)).toBeLessThan(0.01);
  });
});

describe('Ф50-Б7 приоритет ПЕРЕКЛАДЫВАЕТ ожидание, а не создаёт мощность', () => {
  it(`важный класс: Кобхэм ${COB.hi.toFixed(4)} → вытеснение ${PRE.hi.toFixed(4)} (в ${(COB.hi / PRE.hi).toFixed(2)} раза быстрее)`, () => {
    // under preemption the highest class does NOT SEE the lower ones at all: its wait
    // contains only the residual work of its own kind — hence the threefold gap
    expect(PRE.hi).toBeLessThan(COB.hi / 2.5);
  });

  it(`ЦЕНА названа: низший класс ${COB.lo.toFixed(4)} → ${PRE.lo.toFixed(4)} (+${((PRE.lo / COB.lo - 1) * 100).toFixed(1)} %)`, () => {
    // both halves, not only the favourable one: the important class's speed-up is paid for by the lowest
    expect(PRE.lo).toBeGreaterThan(COB.lo);
  });
});

describe('Ф50-Б7 движок против эталонных формул @ops/analytic', () => {
  const relErr = (a: number, b: number): number => Math.abs(a - b) / b;

  it(`preemptive-resume: hi DES ${PRE.hi.toFixed(4)} vs формула ${wqOf(fPre, 'hi').toFixed(4)}; lo DES ${PRE.lo.toFixed(4)} vs ${wqOf(fPre, 'lo').toFixed(4)}`, () => {
    expect(relErr(PRE.hi, wqOf(fPre, 'hi'))).toBeLessThan(0.03);
    expect(relErr(PRE.lo, wqOf(fPre, 'lo'))).toBeLessThan(0.03);
  });

  it(`ФОРМУЛА НЕ ПОДХОДИТ ЧУЖОЙ ДИСЦИПЛИНЕ: hi по Кобхэму ${wqOf(fCob, 'hi').toFixed(4)} — это ${(wqOf(fCob, 'hi') / PRE.hi).toFixed(2)}× от замера`, () => {
    /**
     * A "verified" test must BE ABLE TO GO RED. If the scenario were degenerate,
     * both formulas would give the same value, and agreement with either would
     * mean nothing. Here the wrong discipline's formula misses by a factor of three.
     */
    expect(relErr(PRE.hi, wqOf(fCob, 'hi'))).toBeGreaterThan(0.5);
    expect(relErr(COB.hi, wqOf(fPre, 'hi'))).toBeGreaterThan(0.5);
  });

  it(`non-preemptive (Cobham): hi DES ${COB.hi.toFixed(4)} vs ${wqOf(fCob, 'hi').toFixed(4)}; lo DES ${COB.lo.toFixed(4)} vs ${wqOf(fCob, 'lo').toFixed(4)}`, () => {
    expect(relErr(COB.hi, wqOf(fCob, 'hi'))).toBeLessThan(0.03);
    expect(relErr(COB.lo, wqOf(fCob, 'lo'))).toBeLessThan(0.03);
  });
});

describe('Ф50-Б7 закон сохранения Клейнрока ПО ЗАМЕРУ, а не по формуле', () => {
  /**
   * 🔴 A FALSE THEOREM LIVED HERE. The docstring of `priority.ts` used to promise
   * that `Σ ρ_k·Wq_k = ρ·R/(1−ρ)` holds "for any work-conserving discipline,
   * including preemptive-resume". Wrong: an interrupted item's residual work is
   * LESS than the full S_k, and the decomposition breaks.
   *
   * Before this block the claim had only been checked by the formula against
   * itself. Now the left-hand side takes the waits MEASURED by the engine — an
   * independent check, and the gap must be NON-ZERO.
   */
  const consPre = conservationCheck(CLASSES, { hi: PRE.hi, lo: PRE.lo });
  const consCob = conservationCheck(CLASSES, { hi: COB.hi, lo: COB.lo });

  it(`вытеснение: Σρ·Wq = ${consPre.weighted.toFixed(4)} против инварианта ${consPre.invariant.toFixed(4)} — невязка ${(consPre.gap * 100).toFixed(2)} %`, () => {
    // the expected gap is "about 3.8 %"; zero would mean there is no preemption
    expect(consPre.gap).toBeGreaterThan(0.02);
    expect(consPre.gap).toBeLessThan(0.06);
  });

  it(`невытесняющая на ТОЙ ЖЕ сцене: невязка ${(consCob.gap * 100).toFixed(2)} % — закон держится`, () => {
    /**
     * A control without which the previous test is vacuous: the 3.8 % gap must
     * be a PROPERTY OF THE DISCIPLINE, not the general measurement error. On the
     * same scenario, with the same engine and the same seeds, a non-preemptive
     * run gives a gap more than an order of magnitude smaller.
     */
    expect(consCob.gap).toBeLessThan(0.01);
    expect(consPre.gap / consCob.gap).toBeGreaterThan(5);
  });
});

describe('Ф50-Б7 выбор жертвы: прерывают САМОГО НЕВАЖНОГО из работающих', () => {
  /**
   * ⚠ WHY A SEPARATE SCENARIO. On a station with ONE server the victim-selection
   * rule cannot be tested: only one item is in service, there is nothing to
   * choose from. A test on such a scenario would be green under ANY rule —
   * exactly the degeneracy dead tests have rested on before. Here there are TWO
   * servers and THREE classes, and all three axes differ: τ 0.5 / 1.5 / 2.5,
   * cv 0.8 / 1.2 / 1.8.
   */
  const multi = (preempt: boolean): NetworkCfg => ({
    nodes: [
      {
        // λ = 1.0, equal shares ⇒ work (0.5+1.5+2.5)/3 = 1.5 on 2 servers: ρ = 0.75.
        // Higher (ρ = 0.9) the lowest class nearly starves, and "it pays" drowns in noise
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S',
        classes: [
          { id: 'p1', share: 1, priority: 1, service: { kind: 'lognormal', mean: 0.5, cv: 0.8 } },
          { id: 'p2', share: 1, priority: 2, service: { kind: 'lognormal', mean: 1.5, cv: 1.2 } },
          { id: 'p3', share: 1, priority: 3, service: { kind: 'lognormal', mean: 2.5, cv: 1.8 } },
        ],
      },
      {
        id: 'S', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        ...(preempt ? { preemption: 'resume' as const } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  const wq = (preempt: boolean): { w: number[]; pre: number } => {
    const acc = [0, 0, 0];
    let pre = 0;
    for (const seed of SEEDS) {
      const st = simulate(multi(preempt), { seed, warmup: 20_000, horizon: 200_000 }).stations[0]!;
      for (let k = 0; k < 3; k++) acc[k]! += st.byClass![k]!.Wq;
      pre += st.preemptions ?? 0;
    }
    return { w: acc.map((x) => x / SEEDS.length), pre: pre / SEEDS.length };
  };
  const mp = wq(true);
  const mc = wq(false);

  it(`Wq по классам при вытеснении: ${mp.w.map((x) => x.toFixed(3)).join(' / ')} (прерываний ${mp.pre.toFixed(0)})`, () => {
    expect(mp.pre).toBeGreaterThan(100);
    // the order is strict and with a MARGIN: if the victim is not the least important,
    // the middle class pays for the lowest and the order breaks
    expect(mp.w[0]!).toBeLessThan(mp.w[1]! / 2);
    expect(mp.w[1]!).toBeLessThan(mp.w[2]! / 2);
  });

  it(`и вытеснение сдвигает ожидание СИЛЬНЕЕ, чем невытесняющая: Кобхэм ${mc.w.map((x) => x.toFixed(3)).join(' / ')}`, () => {
    // the highest class gains, the lowest pays — on two servers as well
    expect(mp.w[0]!).toBeLessThan(mc.w[0]!);
    expect(mp.w[2]!).toBeGreaterThan(mc.w[2]!);
  });
});

describe('Ф50-Б7 конфигурация падает ГРОМКО, а не работает молча', () => {
  it('вытеснение без классов — прерывать некого', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, preemption: 'resume', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(() => simulate(net, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/без классов/);
  });

  it('вытеснение на станции из пула — не поддержано', () => {
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S',
          classes: [{ id: 'a', share: 1, priority: 1 }, { id: 'b', share: 1, priority: 2 }],
        },
        { id: 'S', kind: 'station', staffedBy: 'pool', servers: 1, preemption: 'resume', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R', skills: { S: 1 } }],
    };
    expect(() => simulate(net, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/пулом исполнителей/);
  });

  it('неизвестный вид вытеснения — не «примерно resume»', () => {
    const net = scene(false);
    // 'repeat' is a known kind now (preemption-repeat.test.ts) — so a different unknown one is used
    (net.nodes[1] as { preemption?: string }).preemption = 'restart';
    expect(() => simulate(net as NetworkCfg, { seed: 1, warmup: 0, horizon: 100 })).toThrow(/не поддержана/);
  });
});

describe('Ф50-Б7 сеть БЕЗ вытеснения идёт бит-в-бит как прежде', () => {
  /**
   * The fingerprint was taken FROM THE ENGINE BEFORE PREEMPTION WAS ADDED (by
   * direct comparison with the earlier version of the module) and is PINNED
   * here. Any edit touching the hot path of networks without preemption will
   * turn this test red.
   */
  const RUN: RunCfg = { seed: 4242, warmup: 500, horizon: 20_000 };
  const fp = (r: unknown): string => createHash('sha256').update(JSON.stringify(r)).digest('hex');

  it('классы + приоритеты БЕЗ preemption — тот же sha256, что у движка до Б7', () => {
    expect(fp(simulate(scene(false), RUN)))
      .toBe('b4ce88c257febd1d46dc65b12622a9eae213abf3ed57b4cc182d2dc4fc3a8a42');
  });

  it('обычная сеть без единой фичи — тот же sha256', () => {
    const plain: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.9, cv: 1.3 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    expect(fp(simulate(plain, RUN)))
      .toBe('f7585222bd0aea6f7c3d8508f9fcb9647001aa114b9dadfb61b68462323e784a');
  });
});

/**
 * 🔴 PREEMPTION AND PATIENCE DID NOT MEET IN A SINGLE TEST.
 *
 * `grep preemption` over the tests gave one file, and the word `patience`
 * occurred in it ZERO times. Because of that the mutation "drop `armPatience`
 * for an interrupted item" survived the FULL suite — and it produces exactly
 * the deception the engine's docstring promises to prevent: the item was thrown
 * out of service back into the queue, but its abandonment timer was never
 * re-armed.
 *
 * Measured (λ=0.7, classes hi{τ=0.5,cv=2} / lo{τ=2,cv=0.3}, patience exp(8),
 * window 200 000): **13 685 abandoned versus 11 782 for the mutant (−13.9%)**,
 * Lq 0.608 versus 0.651 (+7.1%). So without the test, a system where important
 * items constantly interrupt unimportant ones would show abandonment BETTER
 * than it really is.
 *
 * Two more surviving mutants are closed on the same scenario: the window of the
 * preemption counter, and the agreement of `delayContribution` with its own
 * second copy.
 */
describe('Ф50-Б7 × Б1: вытеснение ВМЕСТЕ с терпением', () => {
  const scene = (preempt: boolean, patience: boolean): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.7 },
        route: 'A',
        ...(patience ? { patience: { kind: 'exponential' as const, mean: 8 } } : {}),
        classes: [
          { id: 'hi', share: 0.4, priority: 1, service: { kind: 'lognormal', mean: 0.5, cv: 2 } },
          { id: 'lo', share: 0.6, priority: 2, service: { kind: 'lognormal', mean: 2, cv: 0.3 } },
        ],
      },
      {
        id: 'A',
        kind: 'station',
        servers: 1,
        service: { kind: 'exponential', mean: 1 },
        ...(preempt ? { preemption: 'resume' as const } : {}),
        out: [{ to: 'SINK', prob: 1 }],
      },
      { id: 'SINK', kind: 'sink' },
    ],
  });
  const LONGRUN: RunCfg = { seed: 4242, warmup: 20_000, horizon: 220_000 };

  it('прерванная заявка СНОВА ждёт — и отвал ПЕРЕКЛАДЫВАЕТСЯ на низший класс', () => {
    const c = simulate(scene(true, true), LONGRUN);
    const без = simulate(scene(false, true), LONGRUN);
    const st = c.stations[0]!;
    expect(st.preemptions!, 'сцена вырождена, если никого не прерывали').toBeGreaterThan(1000);

    const доля = (r: ReturnType<typeof simulate>, id: string): number => {
      const x = r.stations[0]!.byClass!.find((k) => k.id === id)!;
      return (x.abandonedCls ?? 0) / ((x.abandonedCls ?? 0) + x.served);
    };

    /*
     * THE LESSON, MEASURED (seed 4242, window 220 000): preemption redistributes
     * not only waiting but also ABANDONMENT.
     *   highest: abandoned 10.5% -> 1.7%   (protected)
     *   lowest:  abandoned 22.7% -> 24.6%  (paid)
     * Total abandonment FALLS meanwhile (25 015 -> 22 214), so a one-sided test
     * "more items abandoned" would simply be wrong.
     *
     * The mutant ("do not arm the abandonment timer for an interrupted item") is
     * killed by the bottom row: the lowest class is the one interrupted, and
     * without the timer its abandonment FALLS instead of rising. The mutant was
     * measured at -13.9% abandoned.
     */
    expect(доля(c, 'hi')).toBeLessThan(доля(без, 'hi') / 3);

    /*
     * ⚠ THE THRESHOLD SITS AT THE BOUNDARY, not "somewhere near" — the first
     * version of this test only required "the lowest class's share grew", and
     * THE MUTANT SURVIVED IT: it also gives growth, just half as much. Measured
     * (seed 4242, window 220 000):
     *   correct engine: 24.56% versus 22.70% without preemption → gap 1.86 pp
     *   mutant without the timer: 23.34% → gap 0.64 pp
     * Hence the threshold of 1.2 pp — between the two.
     */
    const разрыв = доля(c, 'lo') - доля(без, 'lo');
    expect(разрыв, 'прерванные обязаны уходить ЗАМЕТНО чаще').toBeGreaterThan(0.012);

    // and the lowest class's wait grew too — the discipline really presses on it
    const lo = st.byClass!.find((k) => k.id === 'lo')!;
    const loБез = без.stations[0]!.byClass!.find((k) => k.id === 'lo')!;
    expect(lo.Wq).toBeGreaterThan(loБез.Wq);
  });

  it('`delayContribution` согласуется со СВОЕЙ ЖЕ второй копией (Σ Wq_k·served_k)', () => {
    const st = simulate(scene(true, true), LONGRUN).stations[0]!;
    const поКлассам = st.byClass!.reduce((a, c) => a + (Number.isFinite(c.Wq) ? c.Wq * c.served : 0), 0);
    expect(поКлассам).toBeGreaterThan(0);
    /*
     * A mutation exists under which these two values diverged by 7.6%
     * (655 969 versus 709 913) while the station's `Wq` stayed CORRECT — i.e.
     * only the bottleneck ranking, which this field serves in the UI, would
     * have been wrong on screen.
     */
    expect(Math.abs(st.delayContribution - поКлассам) / поКлассам).toBeLessThan(0.02);
  });

  it('счётчик прерываний уважает ПРОГРЕВ, как и все соседние накопители', () => {
    const сПрогревом = simulate(scene(true, false), { seed: 4242, warmup: 20_000, horizon: 220_000 });
    const безПрогрева = simulate(scene(true, false), { seed: 4242, warmup: 0, horizon: 220_000 });
    const a = сПрогревом.stations[0]!.preemptions!;
    const b = безПрогрева.stations[0]!.preemptions!;
    expect(a).toBeGreaterThan(1000);
    // the window is half the full one ⇒ noticeably fewer preemptions; without the window gate they would coincide
    expect(a).toBeLessThan(b * 0.98);
  });
});
