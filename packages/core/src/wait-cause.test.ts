/**
 * У3 — ПРИЧИНЫ ОЖИДАНИЯ. Судьи — сцены, где причина известна по построению:
 *  - смена 16/8 с приходом круглые сутки — часть ожидания «нет в смене», и доля
 *    прибывших вне смены ≈ доле часов вне смены (приход пуассоновский);
 *  - без расписания «нет в смене» ровно 0;
 *  - короткая линия с буфером 1 — у первой станции есть «заблокировано»;
 * и главный инвариант: учёт не трогает физику (без флага и с флагом — те же числа).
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
    // ночью очередь копится («нет в смене»), утром её разбирают — это уже «заняты»; поэтому не «> половины»,
    // а: заметная доля (замер 06.11: 0.42) и против той же станции 24/7, где «нет в смене» ровно 0
    expect(c.offShift).toBeGreaterThan(0.25);
    expect(c.offShift).toBeGreaterThan(c.other);
    expect(c.blocked).toBe(0);
    // пуассоновский приход: доля прибывших в «ночь» = доле ночи (8/24) в пределах выборки (~4800 приходов → σ≈0.007)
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
