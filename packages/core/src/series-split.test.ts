/**
 * Tests for SERIES BREAKDOWNS (by class, by performer) and for the point budget.
 *
 * Three levels:
 *  1. NON-INTERFERENCE: without the option the result must be the same TO THE BYTE —
 *     no new key, no different sha256 (determinism fingerprints);
 *  2. CONSISTENCY: the sum of the breakdowns = the overall series, which in turn = the aggregates;
 *  3. INDEPENDENT ROUTE: a breakdown value is checked against an EXTERNAL theorem
 *     (the utilization law ρ_k = λ_k·τ_k, Little's law per class, performer
 *     utilization from `resources`), not against itself.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunResult, type SeriesPoint } from './sim.js';
import { tandemNet, mm1Net, singleStationNet } from './builders.js';

const sha = (o: unknown): string => createHash('sha256').update(JSON.stringify(o)).digest('hex');

const tandem = (): NetworkCfg =>
  tandemNet(
    { kind: 'exponential', mean: 1 },
    Array.from({ length: 4 }, () => ({ kind: 'lognormal' as const, mean: 0.8, cv: 0.5 })),
  );

/** τ_VIP = 0.6, τ_MASS = 1.2 — DIFFERENT, otherwise the breakdown cannot be told from the total. */
const TAU = { VIP: 0.6, MASS: 1.2 };
const SHARE = { VIP: 0.3, MASS: 0.7 };

function classesNet(): NetworkCfg {
  const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
  const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
  src.classes = [
    { id: 'VIP', share: SHARE.VIP, priority: 0, service: { kind: 'exponential', mean: TAU.VIP } },
    { id: 'MASS', share: SHARE.MASS, priority: 1, service: { kind: 'exponential', mean: TAU.MASS } },
  ];
  return net;
}

function poolNet(): NetworkCfg {
  const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
  const st = net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' };
  st.staffedBy = 'pool';
  net.resources = [
    { id: 'R1', skills: { A: 1 } },
    { id: 'R2', skills: { A: 1.4 } },
  ];
  return net;
}

/* ─────────────────── 1. Fingerprints: without the option nothing changed ─────────────────── */

describe('Ф51-Б5 (БЛОКИРУЮЩИЙ): без разрезов — тот же байт и тот же sha256', () => {
  /**
   * The references were taken on the code BEFORE breakdowns were added, with the same script. This is
   * not "a function checked against itself": the left side is a hash computed by ANOTHER engine version.
   */
  const BASELINE: Record<string, string> = {
    'tandem-plain': 'd8faef51c8127aaf02504b7f4f8a9151a354f772a5f1a1d180dd4ac40e6789b6',
    'tandem-tele': '2d1b3c1644b0a67f7f772afd903a168e49a689601af35cc81ca1b254d7aed754',
    'mm1-tele': '31bcc7f593aef3756a1e47e15bcf40c16f4550a4d201e762dc44e2939e652694',
    'classes-tele': '1ee4786a0f750eb48e4c6f859a4c728c5a0f4f2d94b7fb895d5b137cdace21b3',
    'pool-tele': '5172e77526dfce436e972e67fc31cb25fad9462b58edda9ce49bfb5da2243adb',
    'classes-plain': 'e451d515fdd29a8979db800df2626be4dc5ef3d6ec97f834ebb7746ffae92ef1',
    'pool-plain': '36a23852f1d3c6d6300e9b3a002ee0be91bfeb7d987d3676bbdf53ca9f81a7ff',
  };
  const cfg = { seed: 20260728, warmup: 500, horizon: 20_000 };
  const clsCfg = { seed: 777, warmup: 500, horizon: 20_000 };

  it('семь сцен: sha256 совпал с эталоном ДО-Ф51 (в т.ч. классы и пул)', () => {
    const got: Record<string, string> = {
      'tandem-plain': sha(simulate(tandem(), cfg)),
      'tandem-tele': sha(simulate(tandem(), { ...cfg, telemetry: { bucket: 100 } })),
      'mm1-tele': sha(simulate(
        mm1Net({ kind: 'exponential', mean: 1.25 }, { kind: 'exponential', mean: 1 }),
        { seed: 4242, warmup: 500, horizon: 10_000, telemetry: { bucket: 7 } },
      )),
      'classes-tele': sha(simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50 } })),
      'pool-tele': sha(simulate(poolNet(), { ...clsCfg, telemetry: { bucket: 50 } })),
      'classes-plain': sha(simulate(classesNet(), clsCfg)),
      'pool-plain': sha(simulate(poolNet(), clsCfg)),
    };
    expect(got).toEqual(BASELINE);
  });

  it('без опции в точке ряда НЕТ ни одного нового ключа', () => {
    const old = ['t', 'dt', 'node', 'qLen', 'busy', 'blocked', 'arrivals', 'departures'];
    for (const net of [classesNet(), poolNet()]) {
      const r = simulate(net, { ...clsCfg, telemetry: { bucket: 50 } });
      for (const p of r.series!) expect(Object.keys(p).sort()).toEqual([...old].sort());
    }
  });

  it('явное `byClass:false` — тоже ни одного нового ключа (флаг не «истина по наличию»)', () => {
    const r = simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50, byClass: false } });
    expect(r.series![0]!.qLenByClass).toBeUndefined();
    expect(sha(r)).toBe(BASELINE['classes-tele']);
  });

  it('РАЗРЕЗ НЕ МЕНЯЕТ ФИЗИКУ: агрегаты с разрезом и без — побитово равны', () => {
    const strip = (r: RunResult): Omit<RunResult, 'series'> => {
      const { series: _s, ...rest } = r;
      return rest;
    };
    const plain = simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50 } });
    const cut = simulate(classesNet(), { ...clsCfg, telemetry: { bucket: 50, byClass: true } });
    expect(JSON.stringify(strip(cut))).toBe(JSON.stringify(strip(plain)));
    // and the series itself in the shared fields too
    for (let i = 0; i < plain.series!.length; i++) {
      const a = plain.series![i]!;
      const b = cut.series![i]!;
      expect([b.t, b.dt, b.node, b.qLen, b.busy, b.blocked, b.arrivals, b.departures])
        .toEqual([a.t, a.dt, a.node, a.qLen, a.busy, a.blocked, a.arrivals, a.departures]);
    }
  });

  it('разрез по людям тоже не трогает физику', () => {
    const strip = (r: RunResult): string => {
      const { series: _s, ...rest } = r;
      return JSON.stringify(rest);
    };
    const plain = simulate(poolNet(), { ...clsCfg, telemetry: { bucket: 50 } });
    const cut = simulate(poolNet(), { ...clsCfg, telemetry: { bucket: 50, byResource: true } });
    expect(strip(cut)).toBe(strip(plain));
  });
});

/* ─────────────────── 2. Consistency of the breakdowns ─────────────────── */

describe('Ф51-Б5: сумма разрезов = общий ряд (до 9 знаков)', () => {
  const r = simulate(classesNet(), { seed: 777, warmup: 500, horizon: 40_000, telemetry: { bucket: 50, byClass: true } });
  const pts = r.series!;
  const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

  it('поля появились и имеют длину числа классов', () => {
    expect(pts.length).toBeGreaterThan(500);
    for (const p of pts) {
      expect(p.qLenByClass).toHaveLength(2);
      expect(p.busyByClass).toHaveLength(2);
      expect(p.arrivalsByClass).toHaveLength(2);
      expect(p.departuresByClass).toHaveLength(2);
    }
  });

  it('Σ qLenByClass = qLen и Σ busyByClass = busy в КАЖДОЙ точке', () => {
    let worstQ = 0;
    let worstB = 0;
    for (const p of pts) {
      worstQ = Math.max(worstQ, Math.abs(sum(p.qLenByClass!) - p.qLen));
      worstB = Math.max(worstB, Math.abs(sum(p.busyByClass!) - p.busy));
    }
    // NUMBERS: the worst discrepancy over the whole series
    expect(worstQ).toBeLessThan(1e-9);
    expect(worstB).toBeLessThan(1e-9);
  });

  it('Σ приходов/уходов по классам = общим ТОЧНО (целые числа)', () => {
    for (const p of pts) {
      expect(sum(p.arrivalsByClass!)).toBe(p.arrivals);
      expect(sum(p.departuresByClass!)).toBe(p.departures);
    }
  });

  it('НИ ОДНОЙ отрицательной очереди в разрезе (мёртвые сняты со своей полки)', () => {
    for (const p of pts) for (const v of p.qLenByClass!) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('разрез сходится с АГРЕГАТАМИ: Σ_k приходов класса = общему числу приходов', () => {
    const arr = [0, 0];
    for (const p of pts) for (let k = 0; k < 2; k++) arr[k]! += p.arrivalsByClass![k]!;
    // at a single station everything that arrived into the network within the window went through it
    expect(arr[0]! + arr[1]!).toBe(r.arrivals);
    // class shares match the declared 0.3/0.7 (an external parameter, not our computation)
    const total = arr[0]! + arr[1]!;
    expect(arr[0]! / total).toBeCloseTo(SHARE.VIP, 2);
  });
});

/* ── 2b. Scenes without which the breakdown only LOOKED verified (found by mutation testing) ── */

describe('Ф51-Б5: УХОДЫ по классу — поток каждого класса сходится сам с собой', () => {
  /**
   * 🔴 The mutation "record all departures into class 0" PASSED the first version of the test:
   * the sum `Σ departuresByClass === departures` is blind to shuffling between classes.
   * A per-class balance is needed, not a total one.
   */
  const r = simulate(classesNet(), { seed: 31337, warmup: 2_000, horizon: 80_000, telemetry: { bucket: 100, byClass: true } });
  const pts = r.series!;
  const per = (field: 'arrivalsByClass' | 'departuresByClass', k: number): number =>
    pts.reduce((a, p) => a + p[field]![k]!, 0);

  it('уходы класса = приходам класса (расходятся только на границы окна)', () => {
    /**
     * There is NO strict `dep ≤ arr` here, and that is not carelessness: an item that arrived BEFORE
     * warmup departs within the window and is counted in departures but not in arrivals. Measured:
     * VIP 28 123 departures versus 28 122 arrivals — exactly one such item. Requiring the
     * inequality would write a false theorem into the test.
     */
    for (let k = 0; k < 2; k++) {
      const arr = per('arrivalsByClass', k);
      const dep = per('departuresByClass', k);
      expect(arr).toBeGreaterThan(1_000);
      expect(Math.abs(dep - arr) / arr).toBeLessThan(0.01);
    }
  });

  it('доли уходов повторяют доли классов 0.3/0.7, а не сваливаются в один', () => {
    const d0 = per('departuresByClass', 0);
    const d1 = per('departuresByClass', 1);
    expect(d0 / (d0 + d1)).toBeCloseTo(SHARE.VIP, 2);
    expect(d1).toBeGreaterThan(0);
  });
});

describe('Ф51-Б5: ТЕРПЕНИЕ — ушедший класс перестаёт стоять в ряду', () => {
  /**
   * 🔴 The mutation "do not decrement qDeadCls" PASSED all earlier tests: in scenes without
   * patience there are no dead entries at all, and the whole per-class accounting of abandoned
   * items was never executed. Here the queue really melts from impatience.
   */
  function patienceNet(pooled: boolean): NetworkCfg {
    const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.7 }, { kind: 'exponential', mean: 1 }, 2);
    const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown; patience?: unknown };
    src.classes = [
      { id: 'VIP', share: SHARE.VIP, priority: 0, service: { kind: 'exponential', mean: TAU.VIP } },
      { id: 'MASS', share: SHARE.MASS, priority: 1, service: { kind: 'exponential', mean: TAU.MASS } },
    ];
    src.patience = { kind: 'exponential', mean: 2 };
    if (pooled) {
      (net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = 'pool';
      net.resources = [{ id: 'R1', skills: { A: 1 } }, { id: 'R2', skills: { A: 1 } }];
    }
    return net;
  }

  for (const pooled of [false, true]) {
    const label = pooled ? 'пулевая станция (путь headLive)' : 'свои приборы (путь shiftByPriority)';
    const r = simulate(patienceNet(pooled), { seed: 20260805, warmup: 1_000, horizon: 40_000, telemetry: { bucket: 100, byClass: true } });

    it(`${label}: уходы по нетерпению реально есть`, () => {
      expect(r.abandoned!).toBeGreaterThan(500);
      const cls = r.stations[0]!.byClass!;
      expect(cls[1]!.abandonedCls!).toBeGreaterThan(cls[0]!.abandonedCls!); // the lower class suffers
    });

    it(`${label}: Σ qLenByClass = qLen (мёртвые сняты со СВОЕЙ полки)`, () => {
      let worst = 0;
      for (const p of r.series!) {
        const s = p.qLenByClass!.reduce((a, b) => a + b, 0);
        worst = Math.max(worst, Math.abs(s - p.qLen));
        for (const v of p.qLenByClass!) expect(v).toBeGreaterThanOrEqual(0);
      }
      expect(worst).toBeLessThan(1e-9);
    });

    it(`${label}: очередь в ряду НЕ распухает — она сходится с Lq агрегата`, () => {
      const lq = r.series!.reduce((a, p) => a + p.qLen * p.dt, 0) / r.windowLen;
      expect(lq).toBeCloseTo(r.stations[0]!.Lq, 9);
      // and the per-class sum is the same quantity
      const lqCls = r.series!.reduce(
        (a, p) => a + p.qLenByClass!.reduce((x, v) => x + v, 0) * p.dt, 0,
      ) / r.windowLen;
      expect(lqCls).toBeCloseTo(r.stations[0]!.Lq, 9);
    });
  }
});

describe('Ф51-Б5: ВЫТЕСНЕНИЕ — прибор возвращается своему классу', () => {
  /**
   * 🔴 The mutation "do not decrement svcNCls on preemption" PASSED the earlier tests:
   * none of them had a preemption scene, and half of the per-class server accounting
   * was never executed.
   */
  function preemptNet(): NetworkCfg {
    const net = singleStationNet({ kind: 'exponential', mean: 1 / 0.8 }, { kind: 'exponential', mean: 1 }, 1);
    const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
    src.classes = [
      { id: 'СРОЧНО', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.5 } },
      { id: 'ФОН', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.4 } },
    ];
    (net.nodes.find((n) => n.id === 'A') as { preemption?: 'resume' }).preemption = 'resume';
    return net;
  }
  const r = simulate(preemptNet(), { seed: 777, warmup: 1_000, horizon: 60_000, telemetry: { bucket: 100, byClass: true } });

  it('вытеснения реально происходят (иначе замок купил бы невытесняющий прогон)', () => {
    expect(r.stations[0]!.preemptions!).toBeGreaterThan(1_000);
  });

  it('Σ busyByClass = busy в КАЖДОЙ точке и приборы не уходят в минус', () => {
    let worst = 0;
    for (const p of r.series!) {
      const s = p.busyByClass!.reduce((a, b) => a + b, 0);
      worst = Math.max(worst, Math.abs(s - p.busy));
      for (const v of p.busyByClass!) expect(v).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1 + 1e-9); // c = 1: there is nowhere to get more than one server
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('срочный класс держит прибор ровно столько, сколько его работы (λ_k·τ_k)', () => {
    const win = r.windowLen;
    const lam = r.series!.reduce((a, p) => a + p.arrivalsByClass![0]!, 0) / win;
    const busy = r.series!.reduce((a, p) => a + p.busyByClass![0]! * p.dt, 0) / win;
    expect(Math.abs(busy / (lam * 0.5) - 1)).toBeLessThan(0.05);
  });
});

/* ─────────────────── 3. Independent route: external theorems ─────────────────── */

describe('Ф51-Б5: разрез по классам проверен ВНЕШНЕЙ теоремой', () => {
  const cfg = { seed: 20260805, warmup: 2_000, horizon: 200_000, telemetry: { bucket: 100, byClass: true } };
  const r = simulate(classesNet(), cfg);
  const pts = r.series!;
  const win = r.windowLen;
  const tot = (pick: (p: SeriesPoint) => number): number => pts.reduce((a, p) => a + pick(p), 0);

  /** ∫(value of class k)dt / window */
  const avgCls = (field: 'qLenByClass' | 'busyByClass', k: number): number =>
    pts.reduce((a, p) => a + p[field]![k]! * p.dt, 0) / win;

  it('ЗАКОН ЗАГРУЗКИ: среднее число приборов под классом = λ_k·τ_k', () => {
    const lamVip = tot((p) => p.arrivalsByClass![0]!) / win;
    const lamMass = tot((p) => p.arrivalsByClass![1]!) / win;
    const busyVip = avgCls('busyByClass', 0);
    const busyMass = avgCls('busyByClass', 1);
    // theory: busy servers of a class = λ_k · E[S_k] (E[S] is set by the config, not measured)
    expect(busyVip).toBeCloseTo(lamVip * TAU.VIP, 1);
    expect(busyMass).toBeCloseTo(lamMass * TAU.MASS, 1);
    expect(Math.abs(busyVip / (lamVip * TAU.VIP) - 1)).toBeLessThan(0.03);
    expect(Math.abs(busyMass / (lamMass * TAU.MASS) - 1)).toBeLessThan(0.03);
    // and the breakdown DISTINGUISHES the classes: the mass class occupies servers several times longer
    expect(busyMass / busyVip).toBeGreaterThan(3);
  });

  it('ЗАКОН ЛИТТЛА ПО КЛАССУ: Lq_k из ряда = λ_k·Wq_k из агрегатов', () => {
    const byCls = r.stations[0]!.byClass!;
    for (let k = 0; k < 2; k++) {
      const lam = tot((p) => p.arrivalsByClass![k]!) / win;
      const lqSeries = avgCls('qLenByClass', k);
      const lqLittle = lam * byCls[k]!.Wq;
      // the aggregate Wq is over those WHO GOT SERVED, the series counts everyone standing in the queue;
      // on a stable scene (ρ≈0.72) the discrepancy must be percent, not multiples
      expect(Math.abs(lqSeries / lqLittle - 1)).toBeLessThan(0.05);
    }
  });

  it('приоритет ВИДЕН во времени: очередь VIP кратно короче очереди MASS', () => {
    const qVip = avgCls('qLenByClass', 0);
    const qMass = avgCls('qLenByClass', 1);
    expect(qMass).toBeGreaterThan(qVip * 3);
    // and the overall series does not show this: it is one for both
    const qAll = pts.reduce((a, p) => a + p.qLen * p.dt, 0) / win;
    expect(qAll).toBeCloseTo(qVip + qMass, 9);
  });
});

describe('Ф51-Б5: разрез по людям проверен занятостью из `resources`', () => {
  const cfg = { seed: 4242, warmup: 1_000, horizon: 120_000, telemetry: { bucket: 100, byResource: true } };
  const r = simulate(poolNet(), cfg);
  const pts = r.series!;

  it('Σ busyByResource = busy + blocked в каждой точке', () => {
    let worst = 0;
    for (const p of pts) {
      const s = p.busyByResource!.reduce((a, b) => a + b, 0);
      worst = Math.max(worst, Math.abs(s - (p.busy + p.blocked)));
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('∫ по ряду = utilization человека из агрегатов (ДРУГОЙ маршрут учёта)', () => {
    for (let i = 0; i < r.resources!.length; i++) {
      const fromSeries = pts.reduce((a, p) => a + p.busyByResource![i]! * p.dt, 0) / r.windowLen;
      expect(fromSeries).toBeCloseTo(r.resources![i]!.utilization, 9);
    }
  });

  it('СМЕШАННАЯ сеть: разрез есть у пулевой станции и отсутствует у станции со своими приборами', () => {
    /**
     * 🔴 Found by inspection, not by a test: at first the field was emitted for ALL
     * stations, and for a node with its own servers it was an array of zeros next to
     * a non-zero `busy` — i.e. "nobody did the work". The invariant
     * `Σ busyByResource = busy + blocked` did not hold there at all.
     */
    const mixed: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.8 }, route: 'OWN' },
        { id: 'OWN', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'POOL', prob: 1 }] },
        { id: 'POOL', kind: 'station', servers: 2, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { POOL: 1 } }, { id: 'R2', skills: { POOL: 1.2 } }],
    };
    const mr = simulate(mixed, { seed: 5, warmup: 500, horizon: 20_000, telemetry: { bucket: 100, byResource: true } });
    const own = mr.series!.filter((p) => p.node === 'OWN');
    const pooled = mr.series!.filter((p) => p.node === 'POOL');
    expect(own.length).toBeGreaterThan(50);
    for (const p of own) expect(p.busyByResource).toBeUndefined();
    // and the own-server station DOES have work — i.e. the field is absent not because the node is empty
    expect(own.reduce((a, p) => a + p.busy * p.dt, 0)).toBeGreaterThan(0);
    for (const p of pooled) {
      expect(p.busyByResource).toHaveLength(2);
      expect(Math.abs(p.busyByResource!.reduce((a, b) => a + b, 0) - (p.busy + p.blocked))).toBeLessThan(1e-9);
    }
  });

  it('разрез РАЗЛИЧАЕТ людей: диспетчер грузит быстрого, и это видно', () => {
    /**
     * A MEASUREMENT, not a "common sense" expectation. The first version of the test required
     * "the fast one is busy LESS" — it turned out the opposite: `rankResourcesForStation`
     * puts the fast one first, and they get both more items and more time.
     * Measured (seed 4242, window 119 000): R1 (speed 1.0) — 0.4334,
     * R2 (speed 1.4) — 0.5512, even though R2 does each item faster.
     * The station's mean utilization of 0.492 shows neither of these numbers.
     */
    const u = r.resources!.map((x) => x.utilization);
    expect(r.resources![1]!.served).toBeGreaterThan(r.resources![0]!.served);
    expect(u[1]!).toBeGreaterThan(u[0]!);
    expect(u[1]! - u[0]!).toBeGreaterThan(0.1);
    // and the series agrees with the same skew (a breakdown, not an aggregate)
    const share = (i: number): number =>
      pts.reduce((a, p) => a + p.busyByResource![i]! * p.dt, 0) / r.windowLen;
    expect(share(1)).toBeGreaterThan(share(0));
  });
});

/* ─────────────────── 4. Jidoka and the budget ─────────────────── */

describe('Ф51-Б5: отказ ГРОМКИЙ, а не тихий ряд без разреза', () => {
  const cfg = { seed: 1, warmup: 0, horizon: 2_000 };

  it('byClass без классов — ошибка (иначе просили разбивку и не узнали)', () => {
    expect(() => simulate(tandem(), { ...cfg, telemetry: { bucket: 50, byClass: true } }))
      .toThrow(/byClass.*нет классов заявок/s);
  });

  it('byResource без пула — ошибка', () => {
    expect(() => simulate(tandem(), { ...cfg, telemetry: { bucket: 50, byResource: true } }))
      .toThrow(/byResource.*нет пула/s);
  });
});

describe('Ф51-Б5: бюджет считает ВЕС точки, а не штуки', () => {
  /** 16 classes at one station: a point weighs 1 + 4·16 = 65 numbers. */
  function manyClasses(): NetworkCfg {
    const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
    const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
    src.classes = Array.from({ length: 16 }, (_, i) => ({ id: `C${i}`, share: 1 / 16, priority: i }));
    return net;
  }

  it('бакет, который БЕЗ разреза проходит, С разрезом отбивается по потолку', () => {
    // 300 000 points: under the 500 000 limit without the breakdown, 19.5 million values with it
    const run = { seed: 1, warmup: 0, horizon: 300_000 };
    expect(() => simulate(manyClasses(), { ...run, telemetry: { bucket: 1 } })).not.toThrow();
    expect(() => simulate(manyClasses(), { ...run, telemetry: { bucket: 1, byClass: true } }))
      .toThrow(/потолок 500000/);
  });

  it('в сообщении названы и вес точки, и способ починки', () => {
    try {
      simulate(manyClasses(), { seed: 1, warmup: 0, horizon: 300_000, telemetry: { bucket: 1, byClass: true } });
      expect.unreachable('ожидался отказ по потолку');
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toMatch(/65 на точку/);
      expect(msg).toMatch(/выключи разрезы/);
    }
  });
});
