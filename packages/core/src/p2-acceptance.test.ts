/**
 * PACKAGE ACCEPTANCE: a clinic with ALL the mechanics of the package switched on at once.
 *
 * Each mechanic has its own test against a known answer (pace mix; holiday and lunch break bit-for-bit;
 * the preemption formula; a set of one asset; ρ/A for failures). This file checks something else: that they
 * COEXIST in one network, and that the run obeys laws that do not depend on the mechanics:
 *   • usedMax ≤ capacity for every shared asset;
 *   • item balance: arrivals = departures + in system at the end (+ dropped/dlq/abandoned) — the run
 *     counter against the sum of the per-node series (two independent bookkeeping routes);
 *   • determinism by seed: the same seed — the same result to the bit, another seed — another result;
 *   • every mechanic actually FIRED (otherwise "the run does not crash" is an empty promise).
 *
 * Combinations the engine does not support must fail LOUDLY at start — the second block.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, type NetworkCfg, type RunCfg } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const LOGN = (mean: number, cv: number) => ({ kind: 'lognormal' as const, mean, cv });

/** working day 8–18, lunch 13–14, a day is 24 hours */
const DAY_SHIFT = (servers: number) => ({
  period: 24,
  steps: [{ until: 8, servers: 0 }, { until: 18, servers }],
  breaks: [{ from: 13, to: 14 }],
});

/**
 * Clinic: reception (people from the pool) → triage (urgent items preempt planned ones, with a setup penalty on
 * return) → doctor's appointment (room + ultrasound scanner, slower pace towards the evening, lunch, the queue is
 * finished after the shift) → procedure in THE SAME room (one room for two steps). The scanner fails and goes into
 * planned maintenance. The holiday is the fourth day (day 3 from the start).
 */
function clinic(): NetworkCfg {
  return {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: EXP(1.2), route: 'REG',
        classes: [
          { id: 'urgent', share: 0.25, priority: 1 },
          { id: 'routine', share: 0.75, priority: 2 },
        ],
      },
      { id: 'REG', kind: 'station', servers: 1, staffedBy: 'pool', service: EXP(0.1), out: [{ to: 'TRIAGE', prob: 1 }] },
      {
        id: 'TRIAGE', kind: 'station', servers: 1, service: EXP(0.15), staffing: DAY_SHIFT(1),
        preemption: 'resume', preemptionSetup: 0.02, out: [{ to: 'EXAM', prob: 1 }],
      },
      {
        id: 'EXAM', kind: 'station', servers: 2, service: LOGN(0.4, 0.8), staffing: DAY_SHIFT(2), finishQueue: true,
        servicePace: { period: 24, steps: [{ until: 16, factor: 1 }, { until: 24, factor: 1.3 }] },
        needs: ['cabinet', 'scanner'], out: [{ to: 'PROC', prob: 0.6 }, { to: 'SINK', prob: 0.4 }],
      },
      { id: 'PROC', kind: 'station', servers: 1, service: EXP(0.3), staffing: DAY_SHIFT(1), needs: ['cabinet'], out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    resources: [
      { id: 'anna', skills: { REG: 1 }, staffing: { period: 24, steps: [{ until: 7, servers: 0 }, { until: 19, servers: 1 }] } },
      { id: 'boris', skills: { REG: 1 }, staffing: { period: 24, steps: [{ until: 9, servers: 0 }, { until: 20, servers: 1 }] } },
    ],
    assets: [
      { id: 'cabinet', capacity: 2 },
      { id: 'scanner', capacity: 1, failure: { up: EXP(30), down: EXP(1.5) }, maintenance: { period: 24, windows: [[18, 20]] } },
    ],
    calendar: { closedDays: [3] },
  } as NetworkCfg;
}

const RUN: RunCfg = { seed: 7, warmup: 0, horizon: 24 * 14, telemetry: { bucket: 24 } };

describe('П2.8 приёмка: клиника со всеми механиками П2 сразу', () => {
  const r = simulate(clinic(), RUN);
  const st = (id: string) => r.stations.find((s) => s.id === id)!;

  it('прогон идёт: заявки приходят и уходят', () => {
    // measured (seed 7): 267 arrived, 260 departed, 7 in system at the end; 4 preemptions; scanner — 13 failures, A ≈ 0.93
    expect(r.arrivals).toBeGreaterThan(150);
    expect(r.departures).toBeGreaterThan(r.arrivals * 0.8);
  });

  it('инвариант: занято не больше ёмкости у каждого совместного ресурса', () => {
    expect(r.assets).toHaveLength(2);
    for (const a of r.assets!) {
      expect(a.usedMax, a.id).toBeLessThanOrEqual(a.capacity);
      expect(a.usedMax, `${a.id}: ресурс ни разу не занят — набор не работает`).toBeGreaterThan(0);
    }
  });

  it('инвариант: баланс заявок — счётчик прогона = ушло + в системе на конце (по ряду узлов)', () => {
    // warmup 0: everything accepted by a node and not yet gone from it is at the node at the end of the run
    let inSystem = 0;
    for (const p of r.series!) inSystem += p.arrivals - p.departures;
    expect(inSystem).toBeGreaterThanOrEqual(0);
    expect(r.departures + inSystem + r.dropped + r.dlqCount + (r.abandoned ?? 0)).toBe(r.arrivals);
  });

  it('инвариант: детерминизм — тот же сид бит-в-бит, другой сид — другой прогон', () => {
    expect(isDeepStrictEqual(simulate(clinic(), RUN), r)).toBe(true);
    expect(isDeepStrictEqual(simulate(clinic(), { ...RUN, seed: 8 }), r)).toBe(false);
  });

  it('каждая механика сработала, а не «прогон не упал»', () => {
    // calendar: holiday — no arrivals on day 3 (daily series: bucket 3 = [72, 96))
    const reg = r.series!.filter((p) => p.node === 'REG');
    expect(reg.find((p) => p.t === 72)!.arrivals).toBe(0);
    expect(reg.find((p) => p.t === 48)!.arrivals).toBeGreaterThan(0);
    // preemption by urgent items happened
    expect(st('TRIAGE').preemptions ?? 0).toBeGreaterThan(0);
    // failures: the scanner failed, availability is below one, maintenance took its share
    const scanner = r.assets!.find((a) => a.id === 'scanner')!;
    expect(scanner.failures ?? 0).toBeGreaterThan(0);
    expect(scanner.availability!).toBeLessThan(1);
    expect(scanner.maintenanceShare!).toBeGreaterThan(0);
    // shared assets: the room is shared by two steps — while they wait for the ultrasound, they wait for the scanner too
    expect(r.assets!.find((a) => a.id === 'cabinet')!.utilization).toBeGreaterThan(0);
  });

  it('2.2: темп к вечеру — выключенный темп даёт ДРУГОЙ (быстрее) приём врача', () => {
    const net = clinic();
    const exam = net.nodes.find((n) => n.id === 'EXAM') as { servicePace?: unknown };
    delete exam.servicePace;
    const flat = simulate(net, RUN);
    expect(isDeepStrictEqual(flat, r)).toBe(false);
  });
});

describe('П2.8 приёмка: несовместимые сочетания движок запрещает громко', () => {
  const RUN0: RunCfg = { seed: 1, warmup: 0, horizon: 100 };
  const base = clinic;
  const patch = (f: (n: NetworkCfg) => void): NetworkCfg => { const n = base(); f(n); return n; };
  const node = (n: NetworkCfg, id: string) => n.nodes.find((x) => x.id === id) as unknown as Record<string, unknown>;

  it('вытеснение + совместный ресурс (needs) — не поддержано', () => {
    const n = patch((x) => { node(x, 'EXAM')['preemption'] = 'resume'; });
    expect(() => simulate(n, RUN0)).toThrow(/совместные ресурсы вместе с вытеснением/);
  });

  it('вытеснение + шаг из пула — не поддержано', () => {
    const n = patch((x) => { node(x, 'REG')['preemption'] = 'repeat'; });
    expect(() => simulate(n, RUN0)).toThrow(/вытеснение вместе с пулом/);
  });

  it('переналадка без вытеснения — платить некому', () => {
    const n = patch((x) => { node(x, 'PROC')['preemptionSetup'] = 0.1; });
    expect(() => simulate(n, RUN0)).toThrow(/preemptionSetup без preemption/);
  });

  it('вытеснение без классов заявок — прерывать некому', () => {
    const n = patch((x) => { delete node(x, 'SRC')['classes']; });
    expect(() => simulate(n, RUN0)).toThrow(/без классов заявок/);
  });

  it('«доработать очередь» на шаге из пула — смены там у людей', () => {
    const n = patch((x) => { node(x, 'REG')['finishQueue'] = true; });
    expect(() => simulate(n, RUN0)).toThrow(/пула не поддержан/);
  });

  it('«доработать очередь» без смен и без календаря — смена не кончается; с календарём — законно', () => {
    const n = patch((x) => { const p = node(x, 'PROC'); p['finishQueue'] = true; delete p['staffing']; });
    // the calendar itself gives the step closed hours (holiday = end of shift), so the combination is allowed
    expect(() => simulate(n, RUN0)).not.toThrow();
    delete n.calendar;
    expect(() => simulate(n, RUN0)).toThrow(/без смен/);
  });

  it('поломки ресурса + многозадачность людей пула — не поддержано', () => {
    const n = patch((x) => {
      node(x, 'REG')['needs'] = ['scanner'];
      (x.resources![0] as unknown as Record<string, unknown>)['concurrency'] = 2;
    });
    expect(() => simulate(n, RUN0)).toThrow(/поломки ресурса вместе с многозадачностью/);
  });

  it('ресурс, который не требует ни один шаг, — громко, а не молча', () => {
    const n = patch((x) => { x.assets!.push({ id: 'lift', capacity: 1 }); });
    expect(() => simulate(n, RUN0)).toThrow(/ни одна станция его не требует/);
  });
});
