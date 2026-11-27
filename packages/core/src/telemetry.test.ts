import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult, type SeriesPoint } from './sim.js';
import { tandemNet, mm1Net } from './builders.js';

/**
 * Engine telemetry.
 *
 * The main invariant: series are OBSERVATION. For the same seed a run with telemetry and one
 * without must give bitwise-equal aggregates; otherwise the determinism that the project's
 * whole test suite rests on is broken.
 */

const net20 = (): NetworkCfg =>
  tandemNet(
    { kind: 'exponential', mean: 1 },
    Array.from({ length: 4 }, () => ({ kind: 'lognormal' as const, mean: 0.8, cv: 0.5 })),
  );

/** Everything except the series itself: what must match bitwise. */
function withoutSeries(r: RunResult): Omit<RunResult, 'series'> {
  const { series: _series, ...rest } = r;
  return rest;
}

describe('Ф21: телеметрия не меняет физику (БЛОКИРУЮЩИЙ)', () => {
  it('один seed: агрегаты с телеметрией и без — побитово равны', () => {
    const cfg = { seed: 20260728, warmup: 500, horizon: 20_000 };
    const plain = simulate(net20(), cfg);
    const tele = simulate(net20(), { ...cfg, telemetry: { bucket: 100 } });
    expect(JSON.stringify(withoutSeries(tele))).toBe(JSON.stringify(withoutSeries(plain)));
  });

  it('разрешение бакета на физику тоже не влияет', () => {
    const cfg = { seed: 4242, warmup: 500, horizon: 10_000 };
    const a = simulate(mm1Net({ kind: 'exponential', mean: 1.25 }, { kind: 'exponential', mean: 1 }), { ...cfg, telemetry: { bucket: 7 } });
    const b = simulate(mm1Net({ kind: 'exponential', mean: 1.25 }, { kind: 'exponential', mean: 1 }), { ...cfg, telemetry: { bucket: 1000 } });
    expect(JSON.stringify(withoutSeries(a))).toBe(JSON.stringify(withoutSeries(b)));
    expect(a.series!.length).toBeGreaterThan(b.series!.length);
  });

  it('без опции рядов нет вовсе (старые вызовы не платят ни байта)', () => {
    const r = simulate(net20(), { seed: 1, warmup: 100, horizon: 5_000 });
    expect(r.series).toBeUndefined();
  });
});

describe('Ф21 (ревью): вырожденный bucket отбивается, а не вешает прогон', () => {
  it('bucket меньше разрешения времени — ошибка, а не вечный цикл', () => {
    // bucket=1e-14 on the window [1000,1010] spun a synchronous loop forever —
    // 208 s of CPU and growing; testTimeout does not interrupt such a loop
    expect(() =>
      simulate(net20(), { seed: 1, warmup: 1_000, horizon: 1_010, telemetry: { bucket: 1e-14 } }),
    ).toThrow(/разрешения времени/);
  });

  it('нулевой, отрицательный и NaN bucket отбиваются явно', () => {
    for (const bucket of [0, -50, NaN]) {
      expect(() => simulate(net20(), { seed: 1, warmup: 0, horizon: 1_000, telemetry: { bucket } })).toThrow(/bucket/);
    }
  });

  it('слишком мелкий bucket отбивается по потолку точек, а не съедает память', () => {
    // 8 000 000 points on a typical window — ~880 MB of JSON in a second
    expect(() =>
      simulate(net20(), { seed: 1, warmup: 0, horizon: 8_000, telemetry: { bucket: 0.001 } }),
    ).toThrow(/потолок/);
  });
});

describe('Ф21 (ревью): многосерверные узлы и события на самом горизонте', () => {
  /** c=5, deterministic times: events land exactly on the boundaries. */
  const multi: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'A' },
      // λ=1, τ=4, c=5 → ρ=0.8: the node is really loaded, and times land on integer points
      { id: 'A', kind: 'station', servers: 5, service: { kind: 'deterministic', mean: 4 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };

  it('busy/c сходится с rho при c>1 (мутант «делить на servers» больше не проходит)', () => {
    // the test used to divide by the literal 1 ("c=1 in the tandem") — any error proportional
    // to the number of servers was invisible
    const r = simulate(multi, { seed: 3, warmup: 0, horizon: 600, telemetry: { bucket: 25 } });
    const pts = r.series!.filter((p) => p.node === 'A');
    const tot = pts.reduce((a, p) => a + p.dt, 0);
    const busyAvg = pts.reduce((a, p) => a + p.busy * p.dt, 0) / tot;
    expect(busyAvg / 5).toBeCloseTo(r.stations[0]!.rho, 9);
    expect(r.stations[0]!.rho).toBeGreaterThan(0.5); // the node is indeed loaded
  });

  it('события ровно в момент горизонта не исчезают из ряда', () => {
    // with c=5, 5 completions used to be lost — exactly one per server
    const r = simulate(multi, { seed: 3, warmup: 0, horizon: 505, telemetry: { bucket: 5 } });
    const pts = r.series!.filter((p) => p.node === 'A');
    const sumDep = pts.reduce((a, p) => a + p.departures, 0);
    const sumArr = pts.reduce((a, p) => a + p.arrivals, 0);
    expect(sumDep).toBe(r.departures); // everything that went to SINK is in the series
    expect(sumArr).toBe(r.arrivals);
  });

  it('departures ряда = уходам, а не завершениям обслуживания при блокировке', () => {
    // a blocked entity has not left the node yet
    const blocked: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.9 }, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(blocked, { seed: 11, warmup: 500, horizon: 20_000, telemetry: { bucket: 100 } });
    const sum = (node: string, pick: (p: SeriesPoint) => number): number =>
      r.series!.filter((p) => p.node === node).reduce((a, p) => a + pick(p), 0);
    expect(r.stations.find((s) => s.id === 'A')!.blockedShare).toBeGreaterThan(0.1); // blocking really occurs
    // departures of A == arrivals of B: the flow between nodes does not differ by a single entity
    expect(sum('A', (p) => p.departures)).toBe(sum('B', (p) => p.arrivals));
  });
});

describe('Ф21: ряд сходится с агрегатами — Литтл на собственных данных', () => {
  const cfg = { seed: 777, warmup: 1_000, horizon: 60_000, telemetry: { bucket: 250 } };
  const r = simulate(net20(), cfg);

  const forNode = (id: string): SeriesPoint[] => r.series!.filter((p) => p.node === id);
  /** Average weighted by bucket duration — the exact window mean. */
  const timeAvg = (pts: SeriesPoint[], pick: (p: SeriesPoint) => number): number => {
    const tot = pts.reduce((a, p) => a + p.dt, 0);
    return pts.reduce((a, p) => a + pick(p) * p.dt, 0) / tot;
  };

  it('среднее qLen по ряду = агрегатное Lq (это одна и та же величина)', () => {
    for (const st of r.stations) {
      const pts = forNode(st.id);
      expect(pts.length).toBeGreaterThan(100);
      expect(timeAvg(pts, (p) => p.qLen)).toBeCloseTo(st.Lq, 9);
    }
  });

  it('среднее busy / c = агрегатное rho', () => {
    for (const st of r.stations) {
      expect(timeAvg(forNode(st.id), (p) => p.busy) / 1).toBeCloseTo(st.rho, 9); // c=1 in the tandem
    }
  });

  it('сумма departures по ряду = числу обслуживаний узла за окно', () => {
    for (const st of r.stations) {
      const sum = forNode(st.id).reduce((a, p) => a + p.departures, 0);
      // served counts STARTED services, the series' departures count completed ones: they differ
      // by exactly those in progress at the horizon (one per server)
      expect(sum).toBeGreaterThan(0);
      expect(st.served - sum).toBeGreaterThanOrEqual(0);
      expect(st.served - sum).toBeLessThanOrEqual(1);
    }
  });

  it('окно покрыто бакетами без дыр и без нахлёста', () => {
    const pts = forNode(r.stations[0]!.id);
    expect(pts[0]!.t).toBe(1_000); // the series starts at warmup, not at zero
    expect(pts.reduce((a, p) => a + p.dt, 0)).toBeCloseTo(r.windowLen, 9);
    for (let i = 1; i < pts.length; i++) {
      expect(pts[i]!.t).toBeCloseTo(pts[i - 1]!.t + pts[i - 1]!.dt, 9);
    }
  });

  it('хвост окна короче бакета не теряется', () => {
    // 60000 − 1000 = 59000 is not a multiple of 900: the last bucket must be shorter
    const rr = simulate(net20(), { seed: 5, warmup: 1_000, horizon: 60_000, telemetry: { bucket: 900 } });
    const pts = rr.series!.filter((p) => p.node === rr.stations[0]!.id);
    const last = pts[pts.length - 1]!;
    expect(last.dt).toBeLessThan(900);
    expect(last.dt).toBeGreaterThan(0);
    expect(pts.reduce((a, p) => a + p.dt, 0)).toBeCloseTo(rr.windowLen, 9);
  });

  it('ряд видит затор там же, где его называют агрегаты', () => {
    // the bottleneck is the station with the highest load; in the series it also has the maximum mean queue
    const worstByAggregate = [...r.stations].sort((a, b) => b.Lq - a.Lq)[0]!.id;
    const bySeries = r.stations
      .map((st) => ({ id: st.id, q: timeAvg(forNode(st.id), (p) => p.qLen) }))
      .sort((a, b) => b.q - a.q)[0]!.id;
    expect(bySeries).toBe(worstByAggregate);
  });
});
