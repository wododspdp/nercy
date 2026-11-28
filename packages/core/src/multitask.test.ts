/**
 * Regression tests for multitasking (processor sharing) and the switch cost.
 *
 * The tests are ordered by strength of proof:
 *  1. EQUIVALENCE: "one task in hand" must run bit for bit as before;
 *  2. the M/G/1-PS ANCHOR: as k → ∞ with zero penalty the engine must converge
 *     to the exact formula W = τ/(1−ρ);
 *  3. INSENSITIVITY — what distinguishes PS from FCFS and cannot be faked: time
 *     in system does not depend on the SPREAD of service. If the engine
 *     computes something other than PS, this test goes red even when the mean
 *     matches;
 *  4. the PRICE of multitasking, stated as a number.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';
import { mg1ps, switchBreakEven, PsError } from '@ops/analytic';

const LONG: RunCfg = { seed: 909, warmup: 3000, horizon: 63000 };

/** One person, one station. `k` tasks in hand, pick-up cost `cost`. */
function solo(k: number, cost = 0, cv = 1, lambda = 0.7): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'lognormal', mean: 1, cv }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{
      id: 'R1',
      skills: { A: 1 },
      ...(k > 1 ? { concurrency: k } : {}),
      ...(cost > 0 ? { switchCost: cost } : {}),
    }],
  };
}

describe('Ф50-Б4 эквивалентность: «одно дело в руках» ≡ сегодняшнее поведение', () => {
  it('concurrency:1 — побитово та же сеть, что и без поля', () => {
    const a = simulate(solo(1), LONG);
    const withField = solo(1);
    withField.resources![0]!.concurrency = 1;
    const b = simulate(withField, LONG);
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.throughput).toBe(a.throughput);
    expect(b.stations[0]!.Wq).toBe(a.stations[0]!.Wq);
  });

  it('поля многозадачности НЕ появляются, когда её нет (условность = отпечатки целы)', () => {
    const r = simulate(solo(1), LONG);
    const p = r.resources![0]!;
    expect(p.concurrentMean).toBeUndefined();
    expect(p.multiShare).toBeUndefined();
    expect(p.switchLost).toBeUndefined();
  });
});

describe('Ф50-Б4 якорь M/G/1-PS: движок против точной формулы', () => {
  it('при большом k и нулевом штрафе W сходится с τ/(1−ρ) — расхождение < 5%', () => {
    // ρ = 0.7: few items in the system, k=64 is practically "as many as you like"
    const r = simulate(solo(64), LONG);
    const ps = mg1ps(0.7, 1);
    expect(ps.W).toBeCloseTo(1 / 0.3, 12);            // 3.333 — the arithmetic of the formula
    const measured = r.leadMean;
    expect(Math.abs(measured - ps.W) / ps.W).toBeLessThan(0.05);
  });

  it('и на другой загрузке тоже (ρ = 0.5 и ρ = 0.85)', () => {
    for (const lam of [0.5, 0.85]) {
      const r = simulate(solo(64, 0, 1, lam), LONG);
      const ps = mg1ps(lam, 1);
      expect(Math.abs(r.leadMean - ps.W) / ps.W).toBeLessThan(0.08);
    }
  });

  /**
   * THE MAIN test of this block. Under FCFS the spread governs the queue (with
   * equal means p95 was seen to differ 13-fold). Under PS it has NO influence
   * at all — and this property cannot be reproduced by accident if the
   * mechanics are wrong.
   */
  it('НЕЧУВСТВИТЕЛЬНОСТЬ: cv 0.5 / 1 / 3 дают одно и то же время в системе', () => {
    const leads = [0.5, 1, 3].map((cv) => simulate(solo(64, 0, cv), LONG).leadMean);
    const ps = mg1ps(0.7, 1).W;
    for (const w of leads) expect(Math.abs(w - ps) / ps).toBeLessThan(0.08);
    // and they are close to each other although the spread of work differs SIXFOLD
    const spread = Math.max(...leads) / Math.min(...leads);
    expect(spread).toBeLessThan(1.12);
  });

  it('положительный контроль: при k=1 (FCFS) тот же разброс всё меняет', () => {
    const leads = [0.5, 3].map((cv) => simulate(solo(1, 0, cv), LONG).leadMean);
    // FCFS: cv=3 versus cv=0.5 — time in system GROWS severalfold
    expect(leads[1]! / leads[0]!).toBeGreaterThan(2);
    // ⇒ the previous test is meaningful: this is a property of PS, not "the measurement is always flat"
  });
});

describe('Ф50-Б4 что многозадачность делает и чего НЕ делает', () => {
  it('не создаёт мощности: TH и загрузка человека те же, меняется РАСПРЕДЕЛЕНИЕ ожидания', () => {
    const one = simulate(solo(1), LONG);
    const many = simulate(solo(8), LONG);
    expect(many.throughput).toBeCloseTo(one.throughput, 2);
    // the person's utilization — the same work in the same hands
    expect(many.resources![0]!.utilization).toBeCloseTo(one.resources![0]!.utilization, 2);
    /*
     * Waiting IN THE QUEUE almost disappears: an item is taken at once, it just
     * progresses more slowly. "Almost" — because k=8 is not infinity: now and
     * then all eight hands are busy and the ninth item waits. Measured:
     * 1.16 → 0.18, i.e. 6.5 times.
     */
    expect(one.stations[0]!.Wq).toBeGreaterThan(1);
    expect(many.stations[0]!.Wq).toBeLessThan(one.stations[0]!.Wq / 4);
    // and with "as many hands as you like" the queue vanishes completely
    expect(simulate(solo(64), LONG).stations[0]!.Wq).toBeLessThan(0.01);
    // the mean time in system did NOT improve meanwhile — the work has not gone anywhere
    expect(many.leadMean).toBeGreaterThan(one.leadMean * 0.8);
  });

  /**
   * CONSERVATION OF WORK — the most sensitive test of the PS mechanics.
   *
   * However many tasks a person shares between, they work at unit speed while
   * their hands are not empty. So their utilization must equal ρ = λ·τ EXACTLY,
   * just as when working one at a time. Any error in the sharing (deducting n
   * instead of 1/n, removing a task before the recalculation, shifting the
   * completion moment) immediately moves this number — unlike the mean time,
   * which tolerates a few percent.
   */
  it('занятость человека = ρ независимо от числа дел в руках (закон сохранения)', () => {
    for (const k of [1, 2, 8, 64]) {
      const u = simulate(solo(k), LONG).resources![0]!.utilization;
      expect(Math.abs(u - 0.7), `k=${k}: занятость ${u}`).toBeLessThan(0.015);
    }
  });

  /**
   * 🔴 Found in a LIVE measurement: the screen showed "ρ = 2.54" and "people
   * busy 2.54" for a station with ONE performer who was 0.79 busy. The cause:
   * under PS the `busy` counter counts TASKS, not people. Station load must be
   * measured in person-time — otherwise multitasking looks like a fourfold
   * overload.
   */
  it('загрузка станции меряется ЧЕЛОВЕКО-временем, а не числом дел', () => {
    const r = simulate(solo(5, 0, 1, 0.8), LONG);
    const p = r.resources![0]!;
    const s = r.stations[0]!;
    expect(p.concurrentMean!).toBeGreaterThan(2);      // far more than one task in hand
    // …but the station "consumed" exactly one person for 0.8 of their time
    expect(s.rho).toBeCloseTo(p.utilization, 6);
    expect(s.rho).toBeLessThan(1);
    expect(s.poolLoad!).toBeCloseTo(p.utilization, 6);
  });

  it('«сколько дел в руках» и «доля времени с ≥2 делами» — измеримы (стык с Б0)', () => {
    const r = simulate(solo(8), LONG);
    const p = r.resources![0]!;
    // the numbers are PINNED, not checked by an eyeballed range: the measurement gives 2.11 tasks
    // in hand at utilization 0.70 and multitasking for 0.42 of the window
    expect(p.concurrentMean!).toBeGreaterThan(2.9);
    expect(p.concurrentMean!).toBeLessThan(3.5);
    /*
     * Multitasking is a share of the WINDOW, not of busy time: it must be
     * NOTICEABLY below utilization (a person often works on a single task too).
     * Without this comparison the mutation "count any busy time as multitasking"
     * would pass: 0.70 also falls into "from 0.2 to 1".
     */
    expect(p.multiShare!).toBeGreaterThan(0.3);
    expect(p.multiShare!).toBeLessThan(p.utilization - 0.15);
    // a single-tasking person has none of these values at all — there is nothing to compare with
    expect(simulate(solo(1), LONG).resources![0]!.concurrentMean).toBeUndefined();
  });

  /**
   * Checking the cap by the MEAN is not enough — a rare overshoot hardly moves
   * the mean. The MAXIMUM is pinned: it is also the quantity measured from a
   * live log ("the maximum number of open items a person has").
   */
  it('потолок k ограничивает руки: при k=2 больше двух дел не бывает НИКОГДА', () => {
    for (const k of [2, 5]) {
      const p = simulate(solo(k), LONG).resources![0]!;
      expect(p.concurrentMax, `k=${k}`).toBe(k);   // the cap is reached and never exceeded
    }
    // when working one at a time there is no multitasking at all — and no fields either
    expect(simulate(solo(1), LONG).resources![0]!.concurrentMax).toBeUndefined();
    // and at k=2 a queue remains: this is not "take everyone"
    expect(simulate(solo(2), LONG).stations[0]!.Wq).toBeGreaterThan(0);
  });
});

/**
 * Multitasking PLUS blocking at the exit. Exactly this scenario is needed: on
 * a single station the recalculation of remainders on release is a no-op (the
 * work was already deducted by the completion handler at the same instant),
 * and an error in the order "deduct → remove" DOES NOT SHOW there. It shows
 * only when time passes between the end of work and the task leaving — i.e.
 * while finished work is being held.
 */
describe('Ф50-Б4 многозадачность + удержание готовой работы', () => {
  const held: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 4 }],
  };

  /**
   * 🔴 Historical bug: while a finished-but-not-handed-over task remained "in
   * progress", it (a) received a share of the speed, robbing the real tasks,
   * and (b) was forever the nearest to completion — the event was scheduled for
   * it again and again, and the item moved on REPEATEDLY. Measured: 10 334
   * false completions per 42 051 services, and the next node accepted 46 058
   * items against 42 051 sent.
   *
   * CONSERVATION OF ITEMS: as many as the station sent — that many the next one
   * accepted. No duplicates.
   */
  it('заявки НЕ ДВОЯТСЯ при удержании готовой работы (закон сохранения)', () => {
    const r = simulate(held, LONG);
    const a = r.stations[0]!;
    const b = r.stations[1]!;
    // B cannot serve more than A handed over to it (give or take the transient tail)
    expect(b.served).toBeLessThanOrEqual(a.served);
    expect(b.served).toBeGreaterThan(a.served * 0.9);
    // and the bottleneck load agrees with Little's law: λ·τ = 0.7008·0.6
    expect(b.rho).toBeGreaterThan(0.39);
    expect(b.rho).toBeLessThan(0.44);
  });

  it('готовое дело занимает РУКИ, но не скорость', () => {
    const r = simulate(held, LONG);
    const p = r.resources![0]!;
    const a = r.stations[0]!;
    // person-time: work plus holding — and both are measured in PEOPLE, not tasks
    expect(a.poolLoad!).toBeLessThanOrEqual(1 + 1e-9);
    expect(a.blockedShare).toBeLessThanOrEqual(1 + 1e-9);
    expect(a.poolLoad!).toBeGreaterThan(p.utilization * 0.95);
    // meanwhile the hands hold no more than the cap k
    expect(p.concurrentMax!).toBeLessThanOrEqual(4);
  });

  it('удержание НЕ крадёт работу у остальных дел в руках', () => {
    const r = simulate(held, LONG);
    // the scenario is meaningful: blocking really occurs
    expect(r.stations[0]!.blockedShare).toBeGreaterThan(0.05);
    // and the system still works
    expect(r.throughput).toBeGreaterThan(0.6);
    /*
     * The key number: while a person HOLDS a finished task, it no longer
     * consumes their speed — otherwise the remaining tasks would "pay extra" for
     * it. Checked by pinning the mean number of tasks in hand and the lead
     * time: an error in the deduction order moves both.
     *
     * ⚠ The former numbers of this pin (2.87 tasks, lead 5.42) recorded BROKEN
     * behaviour — finished tasks then stayed "in progress" and robbed the others
     * (see the bug described above). After the fix: 2.25 and 4.37. A pin taken from
     * unverified code cements a defect instead of protecting against it.
     */
    expect(r.resources![0]!.concurrentMean!).toBeGreaterThan(2.1);
    expect(r.resources![0]!.concurrentMean!).toBeLessThan(2.4);
    expect(r.leadMean).toBeGreaterThan(4.1);
    expect(r.leadMean).toBeLessThan(4.7);
  });
});

describe('Ф50-Б4 цена переключения: где «взять ещё диалог» перестаёт окупаться', () => {
  it('штраф съедает мощность — и это видно ЧИСЛОМ, а не текстом', () => {
    const free = simulate(solo(8, 0), LONG);
    const costly = simulate(solo(8, 0.2), LONG);
    // the same work, but every pick-up costs 0.2 — time in system grows
    expect(costly.leadMean).toBeGreaterThan(free.leadMean * 1.2);
    // the lost time is stated and is not zero
    expect(costly.resources![0]!.switchLost).toBeGreaterThan(0);
    expect(free.resources![0]!.switchLost).toBe(0);
    // utilization grew: the same items, but the person spends time on pick-ups
    expect(costly.resources![0]!.utilization).toBeGreaterThan(free.resources![0]!.utilization);
  });

  it('аналитика называет цену насыщения: при какой α система перестаёт тянуть', () => {
    const v = switchBreakEven(0.7, 1, 0.2);
    expect(v.effectiveService).toBeCloseTo(1.2, 12);
    expect(v.rhoWithSwitching).toBeCloseTo(0.84, 12);
    /*
     * The former line was circular: it compared the result with the same formula
     * fed with the same numbers. Pinned by a NUMBER computed on paper:
     * 1/0.7 = 1.428571…, minus τ=1 → 0.428571…
     */
    expect(v.costAtSaturation).toBeCloseTo(0.428571, 6);
    /*
     * 🔴 The function charges the penalty for EVERY take, while the engine only
     * charges a pick-up into busy hands. It is an UPPER bound and must call
     * itself one: otherwise at λ=0.7, τ=1, α=0.5 it declares ρ=1.05 "unstable"
     * where the engine is stable.
     */
    expect(switchBreakEven(0.7, 1, 0.5).rhoWithSwitching).toBeGreaterThan(1);
    expect(v.bound).toMatch(/оценка СВЕРХУ/);
    // …while a measurement of the same configuration shows a working system
    const measured = simulate(solo(8, 0.5, 1, 0.7), LONG);
    expect(measured.throughput).toBeGreaterThan(0.6);
    // checked by measurement: with α above the threshold the system becomes unstable
    const over = simulate(solo(8, 0.6), { ...LONG, horizon: 23000 });
    const under = simulate(solo(8, 0.2), { ...LONG, horizon: 23000 });
    expect(over.leadMean).toBeGreaterThan(under.leadMean * 3);
  });

  /**
   * A LOW-load scenario is mandatory: at ρ≈0.84 the hands are almost never
   * empty and a "first task" becomes rare — the measurement gives switchLost of
   * exactly 0.2 × the number of items, i.e. "pay for a pick-up" CANNOT be told
   * from "pay for every take" on such a scenario. At λ=0.2 three quarters of
   * the items arrive into free hands, and the difference becomes visible.
   */
  it('за ПЕРВОЕ дело штраф не платится — платит только подхват в занятые руки', () => {
    const r = simulate(solo(8, 0.2, 1, 0.2), LONG);
    const p = r.resources![0]!;
    const ifEveryTake = 0.2 * p.served;
    expect(p.switchLost!).toBeGreaterThan(0);          // pick-ups do happen
    expect(p.switchLost!).toBeLessThan(ifEveryTake * 0.6);
  });

  /**
   * The pick-up cost used to be accounted by an "inside the window now" flag,
   * while the other accumulators are clamped to [warmup, horizon]. The test
   * compares two windows on ONE run: half the window — about half the losses.
   */
  it('потери на подхваты считаются ПО ОКНУ, а не по всему прогону', () => {
    const net = solo(8, 0.2, 1, 0.5);
    const full = simulate(net, { seed: 31, warmup: 1000, horizon: 41000 }).resources![0]!;
    const half = simulate(net, { seed: 31, warmup: 21000, horizon: 41000 }).resources![0]!;
    expect(half.switchLost!).toBeLessThan(full.switchLost! * 0.65);
    expect(half.switchLost!).toBeGreaterThan(full.switchLost! * 0.35);
  });

  /**
   * 🔴 Historical bug: the invariant's tolerance was ABSOLUTE (1e-9), while remaining
   * work is measured in model time units. The same physics specified in seconds
   * instead of hours crashed with an exception: measured — all times ×400, a
   * remainder of 1.53e-9, a crash instead of a run.
   */
  it('та же физика в ДРУГИХ единицах времени не роняет прогон', () => {
    for (const scale of [1, 400, 100_000]) {
      const net: NetworkCfg = {
        nodes: [
          { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: scale / 0.7 }, route: 'A' },
          { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: scale }, out: [{ to: 'SINK', prob: 1 }] },
          { id: 'SINK', kind: 'sink' },
        ],
        resources: [{ id: 'R1', skills: { A: 1 }, concurrency: 8 }],
      };
      const run = { seed: 909, warmup: 3000 * scale, horizon: 63000 * scale };
      const r = simulate(net, run);
      // the physics is the same: lead time scales by exactly the same factor
      expect(r.leadMean / scale, `scale=${scale}`).toBeGreaterThan(3.0);
      expect(r.leadMean / scale, `scale=${scale}`).toBeLessThan(3.8);
    }
  });

  it('человек вне смены не берёт дело даже свободными руками (стык Б3 и Б4)', () => {
    const net = solo(8);
    net.resources![0]!.staffing = {
      period: 24,
      steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }],
    };
    const r = simulate(net, { seed: 77, warmup: 240, horizon: 240 + 24 * 120 });
    const p = r.resources![0]!;
    // on shift 10 hours out of 24 — and work is taken ONLY during them
    expect(p.availableShare!).toBeCloseTo(10 / 24, 2);
    // at λ=0.7 and a shift of 41.7% of the time the person is overloaded: the queue builds up
    expect(r.stations[0]!.Wq).toBeGreaterThan(1);
    // multitasking still works: more than one task in hand
    expect(p.concurrentMean!).toBeGreaterThan(1.5);
  });

  it('штраф платится за ПОДХВАТ, а не за каждое дело: при k=1 его быть не может', () => {
    const net = solo(1);
    net.resources![0]!.switchCost = 0.5;
    expect(() => simulate(net, LONG)).toThrow(/платить не за что/);
  });
});

describe('Ф50-Б4 конфигурация: отказ ГРОМКИЙ', () => {
  it('дробное или нулевое число дел в руках — падает', () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      const net = solo(2);
      net.resources![0]!.concurrency = bad;
      expect(() => simulate(net, LONG)).toThrow(/нужно целое ≥ 1/);
    }
  });

  it('отрицательная цена переключения — падает', () => {
    const net = solo(2);
    net.resources![0]!.switchCost = -0.1;
    expect(() => simulate(net, LONG)).toThrow(/нужно конечное число ≥ 0/);
  });

  it('якорь PS отказывается считать нестационарное и негодный вход', () => {
    expect(() => mg1ps(1.2, 1)).toThrow(PsError);
    expect(() => mg1ps(1.2, 1)).toThrow(/не создаёт мощности/);
    expect(() => mg1ps(0, 1)).toThrow(/λ=0/);
    expect(() => mg1ps(0.5, 0)).toThrow(/время обслуживания 0/);
    expect(() => switchBreakEven(0.5, 1, -1)).toThrow(/цена переключения -1/);
  });
});
