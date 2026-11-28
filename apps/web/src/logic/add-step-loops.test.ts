/**
 * "＋ step after" button: inserting a step after a node must not move the node's loops (in-place rework and
 * return to an earlier step) onto the new step. Forward flow goes to the new step; shares are preserved.
 */
import { describe, it, expect } from 'vitest';
import { addStation as addRaw, addStationRetryNote, validateSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { loopEdges } from './loops.js';

/** same as the store: a node's loops are the ones the canvas draws */
const loopTo = (n: SandboxNet, id: string) => new Set(loopEdges(n).filter((l) => l.from === id).map((l) => l.to));
const addStation = (n: SandboxNet, id: string) => addRaw(n, id, loopTo(n, id));

const errs = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'error');
const st = (n: SandboxNet, id: string) => n.stations.find((s) => s.id === id)!;
const added = (before: SandboxNet, after: SandboxNet) => after.stations.find((s) => !before.stations.some((b) => b.id === s.id))!;
const base = (s1Out: SandboxNet['stations'][number]['out'], s2Out: SandboxNet['stations'][number]['out'] = [{ to: SANDBOX_SINK, prob: 1 }]): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: s1Out },
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: s2Out },
  ],
});

describe('«＋ шаг после» и петли', () => {
  it('переделка на месте (ребро в себя) остаётся у узла; вперёд — через новый шаг', () => {
    const net = base([{ to: 'S1', prob: 0.2 }, { to: 'S2', prob: 0.8 }]);
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(errs(next)).toEqual([]);
    expect(st(next, 'S1').out).toEqual([{ to: 'S1', prob: 0.2 }, { to: nova.id, prob: 0.8 }]);
    expect(nova.out).toEqual([{ to: 'S2', prob: 1 }]);
  });

  it('возврат назад остаётся решением узла; вперёд — через новый шаг', () => {
    const net = base([{ to: 'S2', prob: 1 }], [{ to: 'S1', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.7 }]);
    const next = addStation(net, 'S2');
    const nova = added(net, next);
    expect(errs(next)).toEqual([]);
    expect(st(next, 'S2').out).toEqual([{ to: 'S1', prob: 0.3 }, { to: nova.id, prob: 0.7 }]);
    expect(nova.out).toEqual([{ to: SANDBOX_SINK, prob: 1 }]);
  });

  it('несколько выходов вперёд — доли нормируются внутри нового шага', () => {
    const net: SandboxNet = { ...base([{ to: 'S1', prob: 0.2 }, { to: 'S2', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.2 }]) };
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(errs(next)).toEqual([]);
    expect(st(next, 'S1').out[1]!.prob).toBeCloseTo(0.8, 12);
    expect(nova.out.map((e) => [e.to, Number(e.prob.toFixed(12))])).toEqual([['S2', 0.75], [SANDBOX_SINK, 0.25]]);
  });

  it('без петель — как раньше: весь выход переезжает в новый шаг', () => {
    const net = base([{ to: 'S2', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.4 }]);
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(st(next, 'S1').out).toEqual([{ to: nova.id, prob: 1 }]);
    expect(nova.out).toEqual([{ to: 'S2', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.4 }]);
  });

  it('маршрут по классам — как раньше (доли по классам не складываются в одно ребро)', () => {
    const net = base([{ to: 'S1', prob: 0.2, classes: ['A'] }, { to: 'S2', prob: 0.8 }]);
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(st(next, 'S1').out).toEqual([{ to: nova.id, prob: 1 }]);
  });

  it('ревью-2, репро A: следующий шаг сам возвращает в узел — поток вперёд всё равно идёт через новый шаг', () => {
    const net = base([{ to: 'S1', prob: 0.2 }, { to: 'S2', prob: 0.8 }], [{ to: 'S1', prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.9 }]);
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(st(next, 'S1').out).toEqual([{ to: 'S1', prob: 0.2 }, { to: nova.id, prob: 0.8 }]);
    expect(nova.out).toEqual([{ to: 'S2', prob: 1 }]);
  });

  it('ревью-2, репро B: две ветки вперёд, одна возвращает — обе идут через новый шаг', () => {
    const net: SandboxNet = { source: { lambda: 0.5, cv: 1 }, stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.1 }, { to: 'S2', prob: 0.45 }, { to: 'S3', prob: 0.45 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ] };
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(errs(next)).toEqual([]);
    expect(st(next, 'S1').out.map((e) => e.to)).toEqual(['S1', nova.id]);
    expect(nova.out.map((e) => e.to)).toEqual(['S2', 'S3']);
  });

  it('ревью-2, репро C: подсказка о повторах не считает возврат «выходом новой станции»', () => {
    const net: SandboxNet = { source: { lambda: 0.5, cv: 1 }, stations: [
      { id: 'S0', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 1 }] },
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: 'S0', prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.7, retry: { maxAttempts: 3 } }] },
    ] };
    expect(addStationRetryNote(net, 'S1', loopTo(net, 'S1'))).toBeNull();
    const next = addStation(net, 'S1');
    const nova = added(net, next);
    expect(st(next, 'S1').out.find((e) => e.to === nova.id)!.retry).toEqual({ maxAttempts: 3 });
    expect(nova.out).toEqual([{ to: SANDBOX_SINK, prob: 1 }]);
  });

  it('ревью-3: шаг, до которого доходит только доля класса, — его переделка на месте остаётся у него', () => {
    const net: SandboxNet = { source: { lambda: 0.5, cv: 1, classes: [{ id: 'VIP', share: 0.3 }, { id: 'B', share: 0.7 }] } as never, stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0, probByClass: { VIP: 1, B: 0 } }, { to: SANDBOX_SINK, prob: 1, probByClass: { VIP: 0, B: 1 } }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
    ] };
    const next = addStation(net, 'S2');
    const nova = added(net, next);
    expect(st(next, 'S2').out).toEqual([{ to: 'S2', prob: 0.2 }, { to: nova.id, prob: 0.8 }]);
  });

  it('без списка петель (старый вызов) — прежнее поведение', () => {
    const net = base([{ to: 'S1', prob: 0.2 }, { to: 'S2', prob: 0.8 }]);
    const next = addRaw(net, 'S1');
    expect(st(next, 'S1').out.length).toBe(1);
  });
});
