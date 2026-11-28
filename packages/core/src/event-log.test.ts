/**
 * Model event log (`telemetry.eventLog`). Judges:
 *  - the mean over visits of "start − arrival" = the station's Wq computed by the engine its own way;
 *  - the mean of "end − start" ≈ the configured service time;
 *  - bookkeeping only: with the flag and without it — the same numbers to the bit.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';

const net: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A', classes: [{ id: 'P', share: 0.6, priority: 1 }, { id: 'R', share: 0.4, priority: 1 }] },
    { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.7 }, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1.2 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};
const RUN = { seed: 4, warmup: 0, horizon: 20000 };

describe('журнал событий модели', () => {
  it('средняя «начало − поступление» по визитам = Wq станции; «конец − начало» ≈ τ; классы подписаны', () => {
    const r = simulate(net, { ...RUN, telemetry: { bucket: 100, eventLog: true } });
    const log = r.eventLog!;
    for (const [id, tau] of [['A', 0.7], ['B', 1.2]] as const) {
      const v = log.filter((e) => e.node === id);
      const wq = v.reduce((a, e) => a + (e.start - e.arrival), 0) / v.length;
      const svc = v.reduce((a, e) => a + (e.end - e.start), 0) / v.length;
      expect(wq).toBeCloseTo(r.stations.find((s) => s.id === id)!.Wq, 2);
      expect(Math.abs(svc / tau - 1)).toBeLessThan(0.05);
    }
    const share = log.filter((e) => e.node === 'A' && e.cls === 'P').length / log.filter((e) => e.node === 'A').length;
    expect(Math.abs(share - 0.6)).toBeLessThan(0.02);
  });

  it('только учёт: с флагом и без — те же числа до бита; без флага поля нет', () => {
    const a = simulate(net, { ...RUN, telemetry: { bucket: 100 } });
    const b = simulate(net, { ...RUN, telemetry: { bucket: 100, eventLog: true } });
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(a.eventLog).toBeUndefined();
  });
});

describe('журнал модели: ветви расщепителя (ревью П1, HIGH)', () => {
  it('визиты ветвей пишутся под номером РОДИТЕЛЯ — заявок в журнале столько же, сколько ушло', () => {
    const fj: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 2 }, route: 'F' },
        { id: 'F', kind: 'fork', branches: ['B0', 'B1'] },
        { id: 'B0', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'J', prob: 1 }] },
        { id: 'B1', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 0.7 }, out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'C', prob: 1 }] },
        { id: 'C', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 0.4 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(fj, { seed: 2, warmup: 0, horizon: 2000, telemetry: { bucket: 100, eventLog: true } });
    const log = r.eventLog!;
    const atC = new Set(log.filter((e) => e.node === 'C').map((e) => e.id));
    // every item that reached C also has its branches B0, B1 in the log under the same id
    const ids = new Set(log.map((e) => e.id));
    expect(ids.size).toBeLessThanOrEqual(atC.size + 5); // + those not yet joined by the end of the window
    const one = [...atC][10]!;
    expect(log.filter((e) => e.id === one).map((e) => e.node).sort()).toEqual(['B0', 'B1', 'C']);
  });
});

/**
 * The log knows the performer of a pool visit (`by`) and exposes visits NOT finished by the end of the window
 * (`eventLogOpen`). Bookkeeping only. The network is deterministic — the answer is computed by hand.
 */
describe('журнал модели: исполнитель и открытые визиты (Б-176, Б-177)', () => {
  // an arrival every 2, A — 3 units on one server (the queue grows), B — 1 unit by pool people "a", "b"
  const det: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 2 }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 3 }, out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', service: { kind: 'deterministic', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [{ id: 'a', skills: { B: 1 } }, { id: 'b', skills: { B: 1 } }],
  } as NetworkCfg;
  const LOGR = { seed: 1, warmup: 0, horizon: 11.5, telemetry: { bucket: 11.5, eventLog: true } };

  it('открытые к концу окна: кто в очереди (без начала) и кто в работе; законченные — в журнале с исполнителем пула', () => {
    const r = simulate(det, LOGR);
    const first = r.eventLog!.find((e) => e.node === 'A')!.arrival;
    const doneA = r.eventLog!.filter((e) => e.node === 'A');
    const doneB = r.eventLog!.filter((e) => e.node === 'B');
    // the pool performer is recorded: taken by a person (engine counter) = finished by them + open in their hands
    expect(doneB.every((e) => e.by === 'a' || e.by === 'b')).toBe(true);
    for (const who of ['a', 'b']) {
      const served = r.resources!.find((x) => x.id === who)!.servedByStation.find((x) => x.station === 'B')?.served ?? 0;
      expect(doneB.filter((e) => e.by === who).length + r.eventLogOpen!.filter((o) => o.node === 'B' && o.by === who).length, who).toBe(served);
    }
    expect(r.eventLogOpen!.filter((o) => o.node === 'B' && o.start !== undefined).every((o) => o.by !== undefined)).toBe(true);
    expect(doneA.some((e) => 'by' in e)).toBe(false); // not a pool — no performer
    const open = r.eventLogOpen!;
    // every arrived item either finished A or is open at A; one that finished A but not B is open at B
    const arrivedA = Math.floor((11.5 - first) / 2) + 1;
    expect(open.filter((o) => o.node === 'A').length).toBe(arrivedA - doneA.length);
    expect(open.filter((o) => o.node === 'A' && o.start !== undefined).length).toBe(1); // one in service, the rest waiting
    expect(open.filter((o) => o.node === 'A' && o.start === undefined).length).toBe(arrivedA - doneA.length - 1);
    expect(open.filter((o) => o.node === 'B').length).toBe(doneA.length - doneB.length);
    for (const o of open) expect(o.arrival).toBeLessThanOrEqual(11.5);
    // no open visit duplicates a finished one at the same step
    for (const o of open) expect(r.eventLog!.some((e) => e.id === o.id && e.node === o.node)).toBe(false);
  });

  it('только учёт: с журналом и без — тот же прогон до бита; без флага полей нет', () => {
    const a = simulate(det, { ...LOGR, telemetry: { bucket: 11.5 } });
    const b = simulate(det, LOGR);
    expect(a.eventLog).toBeUndefined();
    expect(a.eventLogOpen).toBeUndefined();
    const { eventLog: _l, eventLogOpen: _o, ...rest } = b;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(a));
  });

  it('уход по терпению из очереди — визит не открыт (заявки больше нет)', () => {
    const imp: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'A', patience: { kind: 'deterministic', mean: 0.5 } },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg;
    const r = simulate(imp, { seed: 1, warmup: 0, horizon: 3.7, telemetry: { bucket: 3.7, eventLog: true } });
    expect(r.abandoned).toBeGreaterThan(0);
    // one in service, and in the queue only the one that arrived less than 0.5 ago (the others ran out of patience)
    const open = r.eventLogOpen!;
    expect(open.filter((o) => o.start !== undefined).length).toBe(1);
    for (const o of open.filter((x) => x.start === undefined)) expect(3.7 - o.arrival).toBeLessThan(0.5 + 1e-9);
  });
});
