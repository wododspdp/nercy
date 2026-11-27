/**
 * U2-П4 / повторное ревью u2p4 (B3): журнал ушедших по нетерпению (`eventLogLeft`) — те же правила, что у журнала
 * визитов: номер заявки (ветвь расщепителя — номер родителя), предел EVENT_LOG_MAX; только учёт.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';

describe('журнал ушедших (eventLogLeft)', () => {
  it('детерминированно: приход раз в 1, работа 5, терпение 0,5 — каждый, кроме первого, уходит через 0,5', () => {
    const imp = { nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'A', patience: { kind: 'deterministic', mean: 0.5 } },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 5 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ] } as NetworkCfg;
    const r = simulate(imp, { seed: 1, warmup: 0, horizon: 10, telemetry: { bucket: 10, eventLog: true } });
    const left = r.eventLogLeft!;
    expect(left.length).toBe(r.abandoned);
    expect(left.length).toBeGreaterThan(3);
    for (const l of left) { expect(l.node).toBe('A'); expect(l.left - l.arrival).toBeCloseTo(0.5, 12); }
    // без терпения поля нет; без eventLog — тоже
    const plain = { nodes: [imp.nodes[0]!, imp.nodes[1]!, imp.nodes[2]!].map((n) => (n.kind === 'source' ? { ...n, patience: undefined } : n)) } as NetworkCfg;
    expect(simulate(plain, { seed: 1, warmup: 0, horizon: 10, telemetry: { bucket: 10, eventLog: true } }).eventLogLeft).toBeUndefined();
    expect(simulate(imp, { seed: 1, warmup: 0, horizon: 10 }).eventLogLeft).toBeUndefined();
  });
  it('ветви расщепителя уходят под номером РОДИТЕЛЯ — у B0 и B1 общие номера заявок', () => {
    const fj = { nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'F', patience: { kind: 'exponential', mean: 1 } },
      { id: 'F', kind: 'fork', branches: ['B0', 'B1'] },
      { id: 'B0', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.9 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'B1', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.9 }, out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ] } as NetworkCfg;
    const r = simulate(fj, { seed: 2, warmup: 0, horizon: 500, telemetry: { bucket: 100, eventLog: true } });
    const left = r.eventLogLeft!;
    expect(left.length).toBeGreaterThan(100);
    const b0 = new Set(left.filter((l) => l.node === 'B0').map((l) => l.id));
    const both = left.filter((l) => l.node === 'B1' && b0.has(l.id)).length;
    expect(both).toBeGreaterThan(10);
    // номера ушедших — из тех же номеров, что у журнала визитов (родители), а не новые номера ветвей
    const logIds = new Set((r.eventLog ?? []).map((e) => e.id));
    expect(left.filter((l) => logIds.has(l.id)).length).toBeGreaterThan(left.length / 3);
  });
});
