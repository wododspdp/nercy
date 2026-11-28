/**
 * A TRANSIT IN A TRAINING TASK.
 *
 * Originally `buildNetwork` knew three node kinds out of seven, and the task
 * bank could not pose a task where MOST of the cycle time is travel rather than
 * service. Transits lived only in the constructor.
 *
 * What is guarded here, and why by measurement:
 *  · a node named in the task but not built turns into a SINK — requests vanish
 *    on entry, and cycle time comes out short and plausible;
 *  · a station BEHIND the transit gets λ = 0 in the traffic equations, and that
 *    is not "no data" but the claim "nothing arrives here": ρ = 0, the
 *    bottleneck is named wrongly, configurations are selected on a wrong estimate.
 *
 * Both defects are quiet: the suite is green and the numbers look reasonable.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { TaskDSL, validateTask, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';
import { solveTraffic } from './traffic.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/**
 * Intake → TRANSIT (leg of 5) → handout → sink.
 *
 * The raw literal and the parsed task are kept apart on purpose: `validateTask`
 * works with WHAT THE AUTHOR WROTE (it has no `solutionExists` yet — the solver
 * determines that), while the engine works with the parsed task.
 */
function rawRoadTask(): Record<string, unknown> {
  return {
    id: 't-road',
    tier: 1,
    title: 'Плечо доставки',
    domain: 'classic',
    narrative: 'Приём, путь, выдача.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'ПУТЬ', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
      {
        id: 'ВЫДАЧА',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'SINK', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
    ],
    /* a leg of 7, NOT 5: a round constant in the builder code must not coincide
       with the scene value, otherwise a hardcoded `mean: 5` is indistinguishable
       from the parameter (mutations survived the scene for exactly that reason) */
    transits: [{ id: 'ПУТЬ', meanTime: 7, cv: 0.3, out: [{ to: 'ВЫДАЧА', prob: 1 }] }],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 100,
    principleTags: ['little'],
  };
}

function roadTask(): Task {
  return TaskDSL.parse(rawRoadTask()) as Task;
}

describe('Ф54-tr: дорога строится как узел-задержка, а не как сток', () => {
  it('заявки ПРОХОДЯТ через дорогу и доходят до выдачи', () => {
    const net = buildNetwork(roadTask(), fullConfig(roadTask()));
    const kinds = Object.fromEntries(net.nodes.map((n) => [n.id, n.kind]));
    expect(kinds['ПУТЬ']).toBe('transit');
    // the key measurement: the handout station WORKS. If the transit became a sink, nobody
    // would get here, and there would not be a single error
    const r = simulate(net, RUN);
    const выдача = r.stations.find((s) => s.id === 'ВЫДАЧА')!;
    expect(выдача.served).toBeGreaterThan(25_000);
  });

  it('дорога, ведущая ПРЯМО в сток, тоже доводит заявки до конца', () => {
    /*
     * Found by the MUTATION "transit exits do not lead to a sink": it survived the
     * first suite because in every scene the transit led to a station, and the sink
     * was created from that station's exit. Here the last step is the transit
     * itself: if its target does not get into the sink list, there is no "SINK"
     * node in the network and requests run into nowhere.
     */
    const t = roadTask();
    t.stations.find((s) => s.id === 'ВЫДАЧА')!.out = [{ to: 'ПОСЛЕДНЯЯ', prob: 1 }];
    t.transits!.push({ id: 'ПОСЛЕДНЯЯ', meanTime: 2, cv: 0.5, out: [{ to: 'SINK', prob: 1 }] });
    const r = simulate(buildNetwork(t, fullConfig(t)), RUN);
    expect(r.throughput).toBeGreaterThan(0.75);
    expect(r.leadMean).toBeGreaterThan(8); // transit legs of 7 + 2 at the very least
  });

  it('время прохода включает плечо: оно не «почти как без дороги»', () => {
    /*
     * External basis computed outside the engine: a leg of 5 time units with
     * service 1 and ρ≈0.4 at both stations. Cycle time must exceed 5 — i.e. the
     * transit contributes MORE than both services together.
     * The scene deliberately does not compare "with transit" and "without transit"
     * on one parameter: a network without the transit has a different node set, so
     * two differences would diverge at once.
     */
    const t = roadTask();
    const плечо = t.transits![0]!.meanTime;
    const r = simulate(buildNetwork(t, fullConfig(t)), RUN);
    /*
     * The tolerance is NARROW and tied to the PARAMETER, not to one measured
     * number. The earlier version ("> 5 and < 12" at a measured 7.29) could be
     * fooled: that corridor admitted scaling the leg from ×0.85 to ×1.6 and even a
     * full hardcode `mean: 5`. Now the check is that cycle time is away from the
     * GIVEN leg by the service of two stations (≈2 at ρ≈0.4), i.e. ±25 % around
     * "leg + 2".
     */
    const ожидание = плечо + 2;
    expect(r.leadMean).toBeGreaterThan(ожидание * 0.75);
    expect(r.leadMean).toBeLessThan(ожидание * 1.25);

    /*
     * And separately — THE LEG ITSELF, not only the sum: the measured time in
     * transit must match the given one. Without this `meanTime` could be multiplied
     * by 1.4 or hardcoded as a constant and the suite would stay green.
     */
    const inTransit = r.transits?.[0];
    // the check is UNCONDITIONAL: "if the field exists" would silently skip the whole lock,
    // and missing transit metrics are the defect itself, not a reason not to check
    expect(inTransit, 'метрик дороги нет — проверять нечего').toBeDefined();
    expect(inTransit!.meanTime).toBeGreaterThan(плечо * 0.95);
    expect(inTransit!.meanTime).toBeLessThan(плечо * 1.05);
  });
});

describe('Ф54-tr: уравнения потока знают про дорогу', () => {
  it('станция ЗА дорогой получает λ источника, а не ноль', () => {
    const lam = solveTraffic(roadTask());
    expect(lam['ПРИЁМ']).toBeCloseTo(0.8, 6);
    expect(lam['ПУТЬ']).toBeCloseTo(0.8, 6);
    // this is the lock: without transit support this would be 0, and the "bottleneck" would be named wrongly
    expect(lam['ВЫДАЧА']).toBeCloseTo(0.8, 6);
  });

  it('замер сходится с уравнениями: λ выдачи ≈ пропускная способность', () => {
    // independent check of the same number by ANOTHER route — the engine, not the formula
    const r = simulate(buildNetwork(roadTask(), fullConfig(roadTask())), RUN);
    expect(r.throughput).toBeGreaterThan(0.75);
    expect(r.throughput).toBeLessThan(0.85);
  });
});

describe('Ф54-tr: ошибки в дороге называются ДО прогона', () => {
  const schemaErrors = (patch: (t: Record<string, unknown>) => void): number => {
    const raw = rawRoadTask();
    patch(raw);
    const res = TaskDSL.safeParse(raw);
    return res.success ? 0 : res.error.issues.length;
  };
  const semanticIssues = (patch: (t: Record<string, any>) => void): string[] => {
    const t = rawRoadTask();
    patch(t);
    return validateTask(t).issues.map((i) => `${i.path}: ${i.message}`);
  };

  it('дорога без выходов не проходит схему', () => {
    expect(schemaErrors((t) => { (t['transits'] as Array<{ out: unknown[] }>)[0]!.out = []; })).toBeGreaterThan(0);
  });

  it('нулевое время в пути не проходит схему', () => {
    expect(schemaErrors((t) => { (t['transits'] as Array<{ meanTime: number }>)[0]!.meanTime = 0; })).toBeGreaterThan(0);
  });

  it('исправная задача с дорогой ошибок НЕ даёт', () => {
    // the other side: a check that always complains means nothing
    expect(validateTask(rawRoadTask()).issues).toEqual([]);
  });

  it('Σprob дороги ≠ 1 названо вместе с её id', () => {
    const msgs = semanticIssues((t) => { t.transits![0]!.out = [{ to: 'ВЫДАЧА', prob: 0.5 }]; });
    expect(msgs.join(' ')).toContain('transits.ПУТЬ.out');
  });

  it('тупиковая ДОРОГА названа своим путём (transits.X), а не только станцией', () => {
    /*
     * Found by the MUTATION "a dead-end transit is not named": the former lock
     * caught the "does not reach a sink" message, but it came
     * from the STATION — the transit itself could go unmentioned and the suite
     * stayed green. A person would fix the wrong node.
     */
    const msgs = semanticIssues((t) => {
      (t['transits'] as Array<Record<string, unknown>>).push({
        id: 'ТУПИК', meanTime: 1, cv: 0.5, out: [{ to: 'ТУПИК2', prob: 1 }],
      });
      (t['transits'] as Array<Record<string, unknown>>).push({
        id: 'ТУПИК2', meanTime: 1, cv: 0.5, out: [{ to: 'ТУПИК', prob: 1 }],
      });
    });
    expect(msgs.join(' ')).toContain('transits.ТУПИК: дорога не достигает стока');
  });

  it('замкнутый цикл через дорогу назван, а не оставлен предохранителю', () => {
    const msgs = semanticIssues((t) => {
      (t['transits'] as Array<Record<string, unknown>>)[0]!['out'] = [{ to: 'ПРИЁМ', prob: 1 }];
      (t['stations'] as Array<Record<string, unknown>>).find((s) => s['id'] === 'ВЫДАЧА')!['out'] = [{ to: 'ПУТЬ', prob: 1 }];
    });
    expect(msgs.join(' ')).toContain('не достигает стока');
  });

  it('id, занятый станцией, не может быть у дороги', () => {
    const msgs = semanticIssues((t) => { t.transits![0]!.id = 'ПРИЁМ'; });
    expect(msgs.join(' ')).toContain('занят станцией');
  });

  it('🔴 станция, отдающая поток в дорогу, НЕ считается тупиковой', () => {
    /*
     * A false error on EVERY correct task with a transit: the path to the sink goes
     * through the transit, and a traversal unaware of it would declare that the
     * intake station does not reach a sink. The same defect was once caught in the
     * constructor.
     */
    expect(validateTask(rawRoadTask()).issues.map((i) => i.message).join(' ')).not.toContain('не достигает стока');
  });
});
