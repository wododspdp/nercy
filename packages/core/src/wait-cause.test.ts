/**
 * CAUSES OF WAITING. The judges are scenes where the cause is known by construction:
 *  - a 16/8 shift with arrivals around the clock — part of the waiting is "off shift", and the share
 *    of those arriving off shift ≈ the share of off-shift hours (arrivals are Poisson);
 *  - without a schedule "off shift" is exactly 0;
 *  - a short line with buffer 1 — the first station has "blocked";
 * and the main invariant: the accounting does not touch the physics (without the flag and with it — the same numbers).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type StaffingSchedule, type RunResult } from './sim.js';

const SHIFT: StaffingSchedule = { period: 24, steps: [{ until: 16, servers: 1 }, { until: 24, servers: 0 }] };

function oneStation(staffing?: StaffingSchedule): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }], ...(staffing ? { staffing } : {}) },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const RUN = { seed: 20261106, warmup: 240, horizon: 24 * 400 };
const on = (net: NetworkCfg): RunResult => simulate(net, { ...RUN, telemetry: { bucket: 24, waitCause: true } });
const off = (net: NetworkCfg): RunResult => simulate(net, { ...RUN, telemetry: { bucket: 24 } });
const st = (r: RunResult, id = 'S') => r.stations.find((s) => s.id === id)!;

describe('У3: причины ожидания', () => {
  it('смена 16/8: ожидание в основном «нет в смене»; доля прибывших вне смены ≈ 8/24', () => {
    const m = st(on(oneStation(SHIFT)));
    const c = m.waitCause!;
    expect(c.offShift + c.busy + c.blocked + c.other).toBeCloseTo(1, 12);
    // at night the queue builds up ("off shift"), in the morning it is cleared — that is already "busy"; so not "> half",
    // but: a noticeable share (measured: 0.42), and in contrast to the same station 24/7 where "off shift" is exactly 0
    expect(c.offShift).toBeGreaterThan(0.25);
    expect(c.offShift).toBeGreaterThan(c.other);
    expect(c.blocked).toBe(0);
    // Poisson arrivals: the share arriving at "night" = the share of the night (8/24) within sampling error (~4800 arrivals → σ≈0.007)
    expect(Math.abs(m.arrivedOffShift! - 8 / 24)).toBeLessThan(0.03);
  });

  it('без расписания: «нет в смене» ровно 0, прибывших вне смены 0; ожидание — «заняты»', () => {
    const m = st(on(oneStation()));
    expect(m.waitCause!.offShift).toBe(0);
    expect(m.arrivedOffShift).toBe(0);
    expect(m.waitCause!.busy).toBeCloseTo(1, 12);
  });

  it('линия с буфером 1: у первой станции появляется «заблокировано»', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'B', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }], inputCap: 1 },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const a = st(on(net), 'A').waitCause!;
    expect(a.blocked).toBeGreaterThan(0.05);
    expect(a.offShift + a.busy + a.blocked + a.other).toBeCloseTo(1, 12);
  });

  it('станция пула: человек с навыком вне смены — «нет в смене»; в смене и занят — «заняты»', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'S' },
        { id: 'S', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
      resources: [{ id: 'R1', skills: { S: 1 }, staffing: SHIFT }],
    };
    const m = st(on(net));
    expect(m.waitCause!.offShift).toBeGreaterThan(0.25);
    expect(m.waitCause!.busy).toBeGreaterThan(0.1);
    expect(Math.abs(m.arrivedOffShift! - 8 / 24)).toBeLessThan(0.03);
    const allDay = st(on({ ...net, resources: [{ id: 'R1', skills: { S: 1 } }] }));
    expect(allDay.waitCause!.offShift).toBe(0);
  });

  it('учёт не трогает физику: без флага и с флагом — те же числа до бита', () => {
    for (const net of [oneStation(SHIFT), oneStation()]) {
      const a = off(net);
      const b = on(net);
      const strip = (r: RunResult): unknown => ({ ...r, stations: r.stations.map(({ waitCause: _w, arrivedOffShift: _a, ...rest }) => rest) });
      expect(JSON.stringify(strip(b))).toBe(JSON.stringify(strip(a)));
      expect(st(a).waitCause).toBeUndefined();
    }
  });
});
