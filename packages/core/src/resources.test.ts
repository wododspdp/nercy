/**
 * Regression tests for the resource pool.
 *
 * Three levels:
 *  1. configuration (a pure check, readable on paper);
 *  2. EQUIVALENCE — dedicated people must reproduce plain `servers` bit for
 *     bit, otherwise all earlier calibration of the project is worthless;
 *  3. pool physics — the pooling effect and the skill effect, stated as a NUMBER.
 *
 * ⚠ The main principle of the tests in this file: a value is compared with a
 * number obtained by a DIFFERENT route (a conservation law, a second
 * configuration, a hand calculation), not with itself.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunCfg } from './sim.js';
import {
  validateResources, validatePooledStations, rankResourcesForStation,
  hasExclusiveCapacity, skilledCount, usesPool, ResourceError,
} from './resources.js';
import { singleStationNet } from './builders.js';
import { poolingBounds } from '@ops/analytic';

const RUN: RunCfg = { seed: 12345, warmup: 200, horizon: 4200 };

/** One station with its own servers — the "as it was" reference. */
function classic(servers: number): NetworkCfg {
  return singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, servers);
}

/** The same station, but the servers are moved into a pool of dedicated performers. */
function pooled(people: number, speed = 1): NetworkCfg {
  const net = classic(people);
  const st = net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' };
  st.staffedBy = 'pool';
  net.resources = Array.from({ length: people }, (_, i) => ({
    id: `R${i + 1}`,
    skills: { A: speed },
  }));
  return net;
}

describe('Ф50-Б3 конфигурация пула: отказ ГРОМКИЙ, а не тихий ноль', () => {
  it('станция из пула без единого человека — падает на старте', () => {
    const net = pooled(1);
    net.resources = [{ id: 'R1', skills: { A: 1 } }];
    // the skill moved to another station — nobody is left for A
    net.resources[0]!.skills = { B: 1 };
    net.nodes.push({ id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] });
    expect(() => simulate(net, RUN)).toThrow(/не обслужит ни одной заявки/);
  });

  it('пулевая станция без пула вообще — падает', () => {
    const net = pooled(1);
    delete net.resources;
    expect(() => simulate(net, RUN)).toThrow(/пул ресурсов не задан/);
  });

  it('навык на станцию, которая НЕ из пула, — падает (иначе молча игнорируется)', () => {
    const net = pooled(1);
    (net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = undefined;
    expect(() => validateResources(net)).toThrow(/НЕ берёт людей из пула/);
  });

  it('расписание смен у станции + пул одновременно — падает: смены принадлежат человеку', () => {
    const net = pooled(1);
    (net.nodes.find((n) => n.id === 'A') as { staffing?: unknown }).staffing = {
      steps: [{ until: 8, servers: 1 }], period: 24,
    };
    expect(() => validatePooledStations(net)).toThrow(/смены принадлежат ЧЕЛОВЕКУ/);
  });

  it('скорость навыка обязана быть конечным числом > 0', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const net = pooled(1);
      net.resources![0]!.skills.A = bad;
      expect(() => validateResources(net)).toThrow(ResourceError);
    }
  });

  it('повтор id и совпадение id с узлом сети — падают', () => {
    const dup = pooled(2);
    dup.resources![1]!.id = 'R1';
    expect(() => validateResources(dup)).toThrow(/id повторяется/);

    const clash = pooled(1);
    clash.resources![0]!.id = 'A';
    expect(() => validateResources(clash)).toThrow(/человек это не станция/);
  });

  it('ресурс без единого навыка — падает', () => {
    const net = pooled(1);
    net.resources!.push({ id: 'R9', skills: {} });
    expect(() => validateResources(net)).toThrow(/ни одного навыка/);
  });

  it('сеть без пула проверку проходит молча (поле условное)', () => {
    expect(() => validateResources(classic(2))).not.toThrow();
    expect(() => validatePooledStations(classic(2))).not.toThrow();
    expect(usesPool(classic(2))).toBe(false);
    expect(usesPool(pooled(1))).toBe(true);
  });
});

describe('Ф50-Б3 порядок разбора: быстрый раньше, ничья — по объявлению', () => {
  const net: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 3, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [
      { id: 'медленный', skills: { A: 0.5 } },
      { id: 'быстрый', skills: { A: 2 } },
      { id: 'средний-1', skills: { A: 1 } },
      { id: 'средний-2', skills: { A: 1 } },
    ],
  };

  it('ранг: 2 → 1 → 1 → 0.5, а внутри равной скорости — порядок объявления', () => {
    expect(rankResourcesForStation(net, 'A')).toEqual([1, 2, 3, 0]);
  });

  it('навыка нет — станции в ранге нет вовсе', () => {
    expect(rankResourcesForStation(net, 'B')).toEqual([]);
    expect(skilledCount(net, 'A')).toBe(4);
    expect(skilledCount(net, 'B')).toBe(0);
  });

  it('эксклюзивность: все четверо работают только на A — мощность принадлежит A', () => {
    expect(hasExclusiveCapacity(net, 'A')).toBe(true);
    const shared: NetworkCfg = { ...net, resources: [{ id: 'общий', skills: { A: 1, B: 1 } }] };
    expect(hasExclusiveCapacity(shared, 'A')).toBe(false);
  });
});

/**
 * THE CORE. If this block goes red, all calibration of the project (determinism
 * fingerprints, earlier measurements) stops meaning anything: the pool must be
 * a LAYER ON TOP, not different physics.
 */
describe('Ф50-Б3 эквивалентность: выделенные люди ≡ сегодняшний servers БИТ-В-БИТ', () => {
  for (const c of [1, 3]) {
    it(`c=${c}: все метрики совпадают ТОЧНО (не «близко»)`, () => {
      const a = simulate(classic(c), RUN);
      const b = simulate(pooled(c), RUN);
      expect(b.throughput).toBe(a.throughput);
      expect(b.leadMean).toBe(a.leadMean);
      expect(b.leadP95).toBe(a.leadP95);
      expect(b.Lsystem).toBe(a.Lsystem);
      expect(b.departures).toBe(a.departures);
      expect(b.stations[0]!.rho).toBe(a.stations[0]!.rho);
      expect(b.stations[0]!.Wq).toBe(a.stations[0]!.Wq);
      expect(b.stations[0]!.Lq).toBe(a.stations[0]!.Lq);
      expect(b.stations[0]!.served).toBe(a.stations[0]!.served);
      // and the whole series of times — bit for bit
      expect(b.leadTimes).toEqual(a.leadTimes);
    });
  }

  it('на сети с блокировкой и терпением — тоже бит-в-бит (пути ухода и разблокировки)', () => {
    const build = (asPool: boolean): NetworkCfg => {
      const net: NetworkCfg = {
        nodes: [
          { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.5 }, route: 'S0', patience: { kind: 'exponential', mean: 4 } },
          { id: 'S0', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'S1', prob: 1 }] },
          { id: 'S1', kind: 'station', servers: 1, inputCap: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
          { id: 'SINK', kind: 'sink' },
        ],
      };
      if (asPool) {
        for (const id of ['S0', 'S1']) {
          (net.nodes.find((n) => n.id === id) as { staffedBy?: 'pool' }).staffedBy = 'pool';
        }
        net.resources = [
          { id: 'A1', skills: { S0: 1 } },
          { id: 'A2', skills: { S0: 1 } },
          { id: 'B1', skills: { S1: 1 } },
        ];
      }
      return net;
    };
    const a = simulate(build(false), RUN);
    const b = simulate(build(true), RUN);
    expect(b.throughput).toBe(a.throughput);
    expect(b.abandoned).toBe(a.abandoned);
    expect(b.leadTimes).toEqual(a.leadTimes);
    for (const [i, s] of a.stations.entries()) {
      expect(b.stations[i]!.rho).toBe(s.rho);
      expect(b.stations[i]!.Wq).toBe(s.Wq);
      expect(b.stations[i]!.blockedShare).toBe(s.blockedShare);
      expect(b.stations[i]!.abandoned).toBe(s.abandoned);
    }
    // the scenario must be meaningful: without blocking and without abandonments
    // this test would check nothing (a positive control)
    expect(a.stations[0]!.blockedShare).toBeGreaterThan(0.01);
    expect(a.abandoned!).toBeGreaterThan(50);
  });

  it('поля пула НЕ появляются у сети без пула (условность — залог отпечатков)', () => {
    const r = simulate(classic(2), RUN);
    expect(r.resources).toBeUndefined();
    expect(r.stations[0]!.poolLoad).toBeUndefined();
    expect(r.stations[0]!.rhoUndefined).toBeUndefined();
    expect(Object.keys(r.stations[0]!)).toEqual(Object.keys(simulate(classic(2), RUN).stations[0]!));
  });
});

describe('Ф50-Б3 квалификация: скорость ДЕЛИТ длительность', () => {
  it('вдвое быстрый человек даёт вдвое меньшую занятость — ρ 0.60 против 0.30', () => {
    // deterministic service: utilization can be computed on paper
    const build = (speed: number): NetworkCfg => {
      const net = pooled(1, speed);
      (net.nodes.find((n) => n.id === 'A') as { service: unknown }).service = { kind: 'deterministic', mean: 0.5 };
      return net;
    };
    const slow = simulate(build(1), RUN).stations[0]!;
    const fast = simulate(build(2), RUN).stations[0]!;
    // λ≈1.2, τ=0.5 → ρ≈0.6; at speed 2 the service takes 0.25 → ρ≈0.3
    expect(slow.rho).toBeGreaterThan(0.55);
    expect(slow.rho).toBeLessThan(0.65);
    expect(fast.rho / slow.rho).toBeCloseTo(0.5, 2);
    // and it is not "a shorter queue because of fewer items": the flow is the same
    expect(fast.served).toBe(slow.served);
  });

  it('скорость 1 — тождество: та же сеть, что и без множителя, до бита', () => {
    expect(simulate(pooled(2, 1), RUN).leadTimes).toEqual(simulate(classic(2), RUN).leadTimes);
  });

  /**
   * A test of the selection ORDER inside the physics (not in the pure ranking
   * function): when both the expert and the novice are free, the expert takes
   * the work. Without this test the mutation "take the last one by rank" would
   * pass bit for bit — a hole found while preparing the mutation proof.
   */
  it('работу берёт мастер, а не новичок: 2.4 заявки из трёх — быстрому', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [
        { id: 'новичок', skills: { A: 0.5 } },
        { id: 'мастер', skills: { A: 2 } },
      ],
    };
    const r = simulate(net, RUN);
    const novice = r.resources!.find((p) => p.id === 'новичок')!;
    const master = r.resources!.find((p) => p.id === 'мастер')!;
    expect(master.served).toBeGreaterThan(novice.served * 1.8);
    // but the novice is NOT entirely idle — otherwise the test would check a degenerate case
    expect(novice.served).toBeGreaterThan(20);
    // the expert is busy for LESS time though: they also do the work four times faster
    expect(master.utilization).toBeLessThan(novice.utilization);
  });
});

describe('Ф50-Б3 эффект пула: общий человек против выделенных', () => {
  /** Two stations, two independent flows. The people are either dedicated or shared. */
  const twoLines = (shared: boolean): NetworkCfg => ({
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: shared
      ? [{ id: 'U1', skills: { L1: 1, L2: 1 } }, { id: 'U2', skills: { L1: 1, L2: 1 } }]
      : [{ id: 'U1', skills: { L1: 1 } }, { id: 'U2', skills: { L2: 1 } }],
  });

  it('объединение режет ожидание — эффект назван ЧИСЛОМ', () => {
    const sep = simulate(twoLines(false), RUN);
    const pool = simulate(twoLines(true), RUN);
    const wqSep = (sep.stations[0]!.Wq + sep.stations[1]!.Wq) / 2;
    const wqPool = (pool.stations[0]!.Wq + pool.stations[1]!.Wq) / 2;
    expect(wqPool).toBeLessThan(wqSep);
    // theoretical reference: M/M/1 (ρ=0.8) Wq=4.00 versus M/M/2 (λ=1.6) Wq=1.78, ×0.444
    expect(wqPool / wqSep).toBeLessThan(0.6);
    expect(wqPool / wqSep).toBeGreaterThan(0.2);
    // capacity did NOT grow: the same two people and the same flow
    expect(pool.throughput).toBeCloseTo(sep.throughput, 1);
  });

  it('общий человек не может работать в двух местах: занятость ≤ 1 и Σ poolLoad ≤ 2', () => {
    const r = simulate(twoLines(true), RUN);
    for (const p of r.resources!) {
      expect(p.utilization).toBeGreaterThan(0.5);
      expect(p.utilization).toBeLessThanOrEqual(1);
    }
    const sum = r.stations.reduce((a, s) => a + (s.poolLoad ?? 0), 0);
    expect(sum).toBeLessThanOrEqual(2 + 1e-9);
    // and it is not "both were idle": the total load is close to the people's utilization
    const busy = r.resources!.reduce((a, p) => a + p.utilization, 0);
    expect(sum).toBeGreaterThan(busy * 0.9);
  });

  /**
   * A person's FIRST item is not a switch: there was nothing to switch from.
   *
   * The test needs `warmup: 0`, otherwise it is vacuous: with a warm-up the
   * station of the previous item is set long before the window, and the
   * condition "there was no previous station" never holds. The mutation proof
   * showed exactly this — removing the conjunct broke nothing until the
   * scenario started from zero.
   */
  it('первая заявка — не переключение (сцена с warmup 0, иначе конъюнкт мёртв)', () => {
    const r = simulate(twoLines(false), { seed: 7, warmup: 0, horizon: 60 });
    for (const p of r.resources!) {
      expect(p.served).toBeGreaterThan(5);
      expect(p.switches).toBe(0); // a dedicated person NEVER changes line
    }
    // while a shared one does, over the same run time (the only difference is the skills)
    const shared = simulate(twoLines(true), { seed: 7, warmup: 0, horizon: 60 });
    expect(shared.resources!.reduce((a, p) => a + p.switches, 0)).toBeGreaterThan(3);
  });

  it('разделяемый пул: ρ станции — NaN С ПОДПИСЬЮ, а не правдоподобное число', () => {
    const r = simulate(twoLines(true), RUN);
    for (const s of r.stations) {
      expect(Number.isNaN(s.rho)).toBe(true);
      expect(s.rhoUndefined).toBe('shared-pool');
      expect(s.poolLoad).toBeGreaterThan(0); // the quantity that does exist
    }
    // dedicated people — the denominator exists, ρ is an ordinary number
    const excl = simulate(twoLines(false), RUN);
    for (const s of excl.stations) {
      expect(Number.isFinite(s.rho)).toBe(true);
      expect(s.rhoUndefined).toBeUndefined();
    }
  });

  it('бухгалтерия людей сходится со станциями: Σ served по людям = Σ served станций', () => {
    const r = simulate(twoLines(true), RUN);
    const byPeople = r.resources!.reduce((a, p) => a + p.served, 0);
    const byStations = r.stations.reduce((a, s) => a + s.served, 0);
    expect(byPeople).toBe(byStations);
    // the per-station breakdown adds up to the personal total
    for (const p of r.resources!) {
      expect(p.servedByStation.reduce((a, x) => a + x.served, 0)).toBe(p.served);
      expect(p.servedByStation.length).toBe(2); // worked on both lines
    }
    // switches between lines really happen
    expect(r.resources!.reduce((a, p) => a + p.switches, 0)).toBeGreaterThan(100);
    // …and a dedicated person has NONE (positive control)
    const excl = simulate(twoLines(false), RUN);
    for (const p of excl.resources!) {
      expect(p.switches).toBe(0);
      expect(p.servedByStation.length).toBe(1);
    }
  });
});

/**
 * THE SEAM BETWEEN THE ENGINE AND THE ANALYTICS. The bounds are worth nothing
 * until it is verified that the measurement falls inside them — and that the
 * bounds themselves are not "from zero to infinity".
 */
describe('Ф50-Б3 замер против рамки: DES обязан лечь ВНУТРЬ', () => {
  const twoLines = (skills: Array<Record<string, number>>): NetworkCfg => ({
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: skills.map((s, i) => ({ id: `U${i + 1}`, skills: s })),
  });
  const LONG: RunCfg = { seed: 2026, warmup: 2000, horizon: 42000 };
  const lines = [{ id: 'L1', lambda: 0.8, meanService: 1 }, { id: 'L2', lambda: 0.8, meanService: 1 }];

  it('однородный полный пул: замер сходится с ТОЧНЫМ M/M/2 (расхождение < 5%)', () => {
    const r = simulate(twoLines([{ L1: 1, L2: 1 }, { L1: 1, L2: 1 }]), LONG);
    const v = poolingBounds(lines, [{ id: 'U1', skills: { L1: 1, L2: 1 } }, { id: 'U2', skills: { L1: 1, L2: 1 } }]);
    expect(v.exactWq).not.toBeNull();
    const wq = (r.stations[0]!.Wq * r.stations[0]!.served + r.stations[1]!.Wq * r.stations[1]!.served)
      / (r.stations[0]!.served + r.stations[1]!.served);
    expect(Math.abs(wq - v.exactWq!) / v.exactWq!).toBeLessThan(0.05);
  });

  it('разные скорости: точки нет, и замер лежит СТРОГО между границами', () => {
    const skills = [{ L1: 2, L2: 2 }, { L1: 1, L2: 1 }];
    const r = simulate(twoLines(skills), LONG);
    const v = poolingBounds(lines, skills.map((s, i) => ({ id: `U${i + 1}`, skills: s })));
    expect(v.exactWq).toBeNull();
    const wq = (r.stations[0]!.Wq * r.stations[0]!.served + r.stations[1]!.Wq * r.stations[1]!.served)
      / (r.stations[0]!.served + r.stations[1]!.served);
    expect(wq).toBeGreaterThan(v.lowerWq);
    expect(wq).toBeLessThan(v.upperWq);
    /**
     * The width of the bounds is STATED as a number, not hidden behind a
     * threshold: with a twofold speed difference the edges are about 24 times
     * apart (0.095 versus 2.33). That is the price of having no closed form — a
     * finding, not a defect. The bounds are good for a plausibility check; the
     * decision is made on the measurement.
     */
    expect(v.lowerWq).toBeCloseTo(0.095, 2);
    expect(v.upperWq).toBeCloseTo(2.167, 2);
    expect(v.upperWq / v.lowerWq).toBeGreaterThan(20);
  });

  it('частичное перекрытие: аналитика молчит вслух, а замер всё равно есть', () => {
    const skills: Array<Record<string, number>> = [{ L1: 1 }, { L1: 1, L2: 1 }];
    const r = simulate(twoLines(skills), LONG);
    const v = poolingBounds(lines, skills.map((s, i) => ({ id: `U${i + 1}`, skills: s })));
    expect(v.applicable).toBe(false);          // there will be no number
    expect(v.reason).toMatch(/перекрываются частично/);
    expect(r.stations[0]!.Wq).toBeGreaterThan(0); // but there is a measurement, and that is what to decide on
    expect(r.stations[1]!.Wq).toBeGreaterThan(0);
  });
});

describe('Ф50-Б3 смены ЧЕЛОВЕКА: расписание принадлежит человеку, а не станции', () => {
  /** A 24-hour day: on shift from 8 to 18, at home the rest of the time. */
  const DAY = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };

  const net = (withShift: boolean): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.3 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'человек', skills: { A: 1 }, ...(withShift ? { staffing: DAY } : {}) }],
  });

  const RUN_DAYS: RunCfg = { seed: 4242, warmup: 240, horizon: 240 + 24 * 120 };

  it('«в смене 10 часов из 24» — не то же, что круглосуточно: p95 вырос в разы', () => {
    const always = simulate(net(false), RUN_DAYS);
    const shift = simulate(net(true), RUN_DAYS);
    expect(shift.leadP95).toBeGreaterThan(always.leadP95 * 3);
    // throughput is the same: the work did not vanish, it shifted in time
    expect(shift.throughput).toBeCloseTo(always.throughput, 1);
  });

  it('знаменатель личной загрузки — СМЕННОЕ время, а не календарь', () => {
    const r = simulate(net(true), RUN_DAYS).resources![0]!;
    // on shift 10 hours out of 24
    expect(r.availableShare).toBeCloseTo(10 / 24, 2);
    // at λ=0.3 and τ=1, 0.3 of work arrives per hour while the shift is 41.7% of the time:
    // utilization within the shift must be about 0.3/0.4167 = 0.72
    expect(r.utilization).toBeGreaterThan(0.6);
    expect(r.utilization).toBeLessThan(0.85);
    // and this is HIGHER than dividing by calendar time: swapping the denominator would
    // understate the load to ~0.3 and show "the person is free" where they are swamped
    expect(r.utilization).toBeGreaterThan(0.45);
  });

  it('ρ станции считается от сменного времени: без этого «запас есть» там, где его нет', () => {
    const s = simulate(net(true), RUN_DAYS).stations[0]!;
    expect(s.rho).toBeGreaterThan(0.6);   // actual load of shift time
    expect(s.serversMean).toBeCloseTo(10 / 24, 2);
    expect(s.serversMax).toBe(1);
    // the naive denominator "1 person × window" would give ~0.3 — twice as optimistic
    expect(s.poolLoad!).toBeLessThan(0.45);
  });

  it('начатая работа ДОРАБАТЫВАЕТСЯ после конца смены (труд не телепортируется)', () => {
    // a long service guarantees crossing the shift boundary
    const slow = net(true);
    (slow.nodes.find((n) => n.id === 'A') as { service: unknown }).service = { kind: 'deterministic', mean: 3 };
    const r = simulate(slow, RUN_DAYS);
    // no item "vanished": nothing dropped, the flow balances
    expect(r.dropped).toBe(0);
    // the person's busy time exceeds their shift time — that is overtime
    const p = r.resources![0]!;
    expect(p.utilization).toBeGreaterThan(0.95);
  });

  it('человек вне смены НЕ берёт новую работу (иначе смены — фикция)', () => {
    // scenario: the shift is only 2 hours a day, the flow is small — the queue must wait for the shift
    const rare = net(true);
    rare.resources![0]!.staffing = { period: 24, steps: [{ until: 22, servers: 0 }, { until: 24, servers: 1 }] };
    const r = simulate(rare, { seed: 11, warmup: 240, horizon: 240 + 24 * 60 });
    const p = r.resources![0]!;
    expect(p.availableShare).toBeCloseTo(2 / 24, 2);
    // with 2 shift hours a day a flow of 0.3/hour physically cannot be handled:
    // the wait must be HOURS, not minutes
    expect(r.stations[0]!.Wq).toBeGreaterThan(5);
  });

  it('расписание человека: только 0 или 1 в смене', () => {
    const bad = net(true);
    bad.resources![0]!.staffing = { period: 24, steps: [{ until: 24, servers: 3 }] };
    expect(() => simulate(bad, RUN_DAYS)).toThrow(/только 0 \(не в смене\) или 1 \(в смене\)/);
  });

  it('без расписаний людей поля смен НЕ появляются (условность)', () => {
    const r = simulate(net(false), RUN_DAYS);
    expect(r.resources![0]!.availableShare).toBeUndefined();
    expect(r.stations[0]!.serversMean).toBeUndefined();
  });
});

/**
 * Findings of an INDEPENDENT REVIEW of the pool core. Both are about the code
 * declaring one thing while another happens; both were reproduced with numbers.
 */
describe('Ф50-Б3 ревью ядра: BLOCKER и HIGH', () => {
  /** A → B, B has no buffer. The people are shared: both can work at either. */
  const chain = (asPool: boolean): NetworkCfg => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, inputCap: 0, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    if (asPool) {
      for (const id of ['A', 'B']) (net.nodes.find((n) => n.id === id) as { staffedBy?: 'pool' }).staffedBy = 'pool';
      net.resources = [{ id: 'U1', skills: { A: 1, B: 1 } }, { id: 'U2', skills: { A: 1, B: 1 } }];
    }
    return net;
  };

  it('B1: пул + НУЛЕВОЙ буфер не встаёт намертво (было TH = 0.0000)', () => {
    const own = simulate(chain(false), { seed: 3, warmup: 200, horizon: 10200 });
    const pool = simulate(chain(true), { seed: 3, warmup: 200, horizon: 10200 });
    expect(own.throughput).toBeGreaterThan(0.5);
    // the main point: the pool works AT ALL — this used to be exactly zero for 6970 arrivals
    expect(pool.throughput).toBeGreaterThan(0.5);
    expect(pool.departures).toBeGreaterThan(1000);
    // and items do not pile up without bound: the queue is finite
    expect(pool.stations[0]!.Lq).toBeLessThan(50);
    // positive control of the scenario: blocking is real here for dedicated servers
    expect(own.stations[0]!.blockedShare).toBeGreaterThan(0);
  });

  it('B1: настоящая блокировка ОСТАЁТСЯ, когда навыка на цель нет', () => {
    const net = chain(true);
    // U1 can only do A, U2 only B — there is nobody to hand over to oneself
    net.resources = [{ id: 'U1', skills: { A: 1 } }, { id: 'U2', skills: { B: 1 } }];
    const r = simulate(net, { seed: 3, warmup: 200, horizon: 10200 });
    expect(r.stations[0]!.blockedShare).toBeGreaterThan(0);
  });

  /**
   * H1: the discipline was declared as global FIFO, yet an item coming from
   * upstream started service bypassing the queue — the measurement gave
   * Wq = 0.0000 at the second stage with 8020 served and a queue of 2.63 at the
   * first.
   */
  /**
   * M3: `pumpPool` wakes blocked upstream stations of the stations it took an
   * item from. The line was live but not covered by a test — removing it
   * changes blockedShare (0.0468 → 0.0659) and lead time (2.939 → 3.027).
   */
  it('M3: разбор очереди пулом ОТПУСКАЕТ заблокированный апстрим', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.9 }, route: 'X' },
        { id: 'X', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'Y', prob: 1 }] },
        { id: 'Y', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 1, service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'Z', prob: 1 }] },
        { id: 'Z', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 0.6 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'U1', skills: { Y: 1, Z: 1 } }, { id: 'U2', skills: { Y: 1, Z: 1 } }],
    };
    const r = simulate(net, { seed: 11, warmup: 500, horizon: 20500 });
    // the scenario is meaningful: the upstream really gets blocked
    expect(r.stations[0]!.blockedShare).toBeGreaterThan(0.02);
    // but it does not stall: the system keeps the flow close to the input
    expect(r.throughput).toBeGreaterThan(0.85);
    // and the exact blocking value is pinned by a number — otherwise the test cannot tell
    // "released in time" from "released at some point"
    expect(r.stations[0]!.blockedShare).toBeLessThan(0.06);
  });

  it('H1: заявка с апстрима встаёт В ОЧЕРЕДЬ, а не обгоняет ждущих', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.4 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'U1', skills: { A: 1, B: 1 } }],
    };
    const r = simulate(net, { seed: 5, warmup: 200, horizon: 20200 });
    expect(r.stations[0]!.Lq).toBeGreaterThan(0.5);   // there is a queue at the first stage
    // the second stage is NO LONGER served out of queue: the wait there is not zero
    expect(r.stations[1]!.Wq).toBeGreaterThan(0);
    expect(r.stations[1]!.served).toBeGreaterThan(1000);
  });
});

describe('Ф50-Б3 ревью ядра: MEDIUM', () => {
  const twoShared = (extra: Partial<NetworkCfg> = {}): NetworkCfg => ({
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'U1', skills: { L1: 1, L2: 1 } }, { id: 'U2', skills: { L1: 1, L2: 1 } }],
    ...extra,
  });

  it('H2: служебное имя прототипа в id станции НЕ проходит за навык', () => {
    const net = twoShared();
    // a station named after an Object method: `skills['toString']` is an inherited function
    (net.nodes.find((n) => n.id === 'L2') as { id: string }).id = 'toString';
    (net.nodes.find((n) => n.id === 'SRC2') as { route: string }).route = 'toString';
    net.resources = [{ id: 'U1', skills: { L1: 1 } }];   // there is NO skill for "toString"
    expect(() => simulate(net, RUN)).toThrow(/не обслужит ни одной заявки/);
  });

  it('H3: «сменного времени не было» — это ПОДПИСЬ, а не молчаливые нули', () => {
    const net = twoShared();
    net.resources = [
      // a one-off schedule: after 100 the person is NEVER on shift
      { id: 'U1', skills: { L1: 1 }, staffing: { steps: [{ until: 100, servers: 1 }] } },
      { id: 'U2', skills: { L2: 1 } },
    ];
    const r = simulate(net, { seed: 4, warmup: 200, horizon: 1200 });
    const dead = r.stations.find((s) => s.id === 'L1')!;
    expect(Number.isNaN(dead.rho)).toBe(true);
    expect(dead.rhoUndefined).toBe('no-shift-time');          // the reason is named
    const who = r.resources!.find((p) => p.id === 'U1')!;
    expect(Number.isNaN(who.utilization)).toBe(true);
    expect(who.utilizationUndefined).toBe('no-shift-time');
    // while the working neighbour has no note — otherwise it would mean nothing
    expect(r.resources!.find((p) => p.id === 'U2')!.utilizationUndefined).toBeUndefined();
  });

  it('M1: «в смене» НЕ приписывается станции, которая людей с кем-то делит', () => {
    const shifted = twoShared();
    const day = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };
    shifted.resources = [
      { id: 'U1', skills: { L1: 1, L2: 1 }, staffing: day },
      { id: 'U2', skills: { L1: 1, L2: 1 }, staffing: day },
    ];
    const r = simulate(shifted, { seed: 9, warmup: 240, horizon: 240 + 24 * 60 });
    // previously each station published 0.833 (Σ=1.667) with a real capacity of 0.833
    for (const s of r.stations) expect(s.serversMean).toBeUndefined();
    // while for DEDICATED people the field stays: there the capacity really is the station's
    const excl = twoShared();
    excl.resources = [
      { id: 'U1', skills: { L1: 1 }, staffing: day },
      { id: 'U2', skills: { L2: 1 }, staffing: day },
    ];
    const r2 = simulate(excl, { seed: 9, warmup: 240, horizon: 240 + 24 * 60 });
    expect(r2.stations[0]!.serversMean).toBeCloseTo(10 / 24, 2);
  });

  it('M2: «людей занято» включает удержание готовой работы (иначе Σ не сходится)', () => {
    // a scenario with blocking: L1 → L2 with a zero buffer, shared people
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.7 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 2, staffedBy: 'pool', inputCap: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'U1', skills: { A: 1, B: 1 } }, { id: 'U2', skills: { A: 1 } }],
    };
    const r = simulate(net, { seed: 6, warmup: 200, horizon: 10200 });
    const byPeople = r.resources!.reduce((a, p) => a + p.utilization, 0);
    const byStations = r.stations.reduce((a, s) => a + (s.poolLoad ?? 0), 0);
    // conservation law: people's busy time = the sum of what they did per station
    expect(byStations).toBeCloseTo(byPeople, 6);
    /*
     * The scenario is meaningful: holding REALLY occurs in it — U2 can only do
     * A, so an item they finished waits for room in B while they stay occupied.
     * There is nothing to check this with from outside (blockedShare of a shared
     * pool is itself NaN), so meaningfulness is proven by mutation: "poolLoad
     * without blockedInt" breaks exactly this test and breaks nothing on a
     * scenario without blocking.
     */
    expect(byPeople).toBeGreaterThan(0.5);
  });
});

describe('Ф50-Б3 справедливость: работу берёт САМАЯ СТАРАЯ заявка, а не «своя» станция', () => {
  /**
   * A scenario that tells the disciplines apart. L2 is loaded twice as heavily
   * as L1 and comes SECOND in the configuration. With "own station first" the
   * L2 queue would build up at L1's expense; with global FIFO the waits even
   * out.
   */
  const net: NetworkCfg = {
    nodes: [
      { id: 'SRC1', kind: 'source', interarrival: { kind: 'exponential', mean: 2.5 }, route: 'L1' },
      { id: 'SRC2', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.2 }, route: 'L2' },
      { id: 'L1', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [
      { id: 'U1', skills: { L1: 1, L2: 1 } },
      { id: 'U2', skills: { L1: 1, L2: 1 } },
    ],
  };

  it('ожидание на обоих направлениях сопоставимо — голодания нет', () => {
    const r = simulate(net, RUN);
    const w1 = r.stations[0]!.Wq;
    const w2 = r.stations[1]!.Wq;
    expect(w1).toBeGreaterThan(0);
    expect(w2).toBeGreaterThan(0);
    // with a shared FCFS queue the wait does not depend on the line: a severalfold difference
    // would mean the discipline looks at the node, not at the enqueue time
    expect(Math.max(w1, w2) / Math.min(w1, w2)).toBeLessThan(1.35);
  });

  it('нагрузка распределилась по потоку, а не поровну: L2 получила втрое больше работы', () => {
    const r = simulate(net, RUN);
    const ratio = r.stations[1]!.served / r.stations[0]!.served;
    expect(ratio).toBeGreaterThan(2.5);
    expect(ratio).toBeLessThan(3.5);
  });
});
