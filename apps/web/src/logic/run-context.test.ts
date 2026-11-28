import { describe, it, expect } from 'vitest';
import { replicate, simulate } from '@ops/core';
import { CURATED } from '@ops/tasks';
import { buildRunContext, contextFromTask } from './run-context.js';
import { simulateTask } from './simulate-task.js';
import { toNetworkCfg, taskToSandboxNet, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { evaluateEconomics, DEFAULT_ECONOMICS } from './economics.js';

const task = CURATED[0]!;
const config = {
  servers: Object.fromEntries(task.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(task.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
};
const OPTS = { seed: 42, R: 3, warmup: 500, horizon: 6_000, telemetry: { bucket: 55 } };

describe('Слияние: инструменты разбора работают и в задаче, и в песочнице', () => {
  it('задача даёт полноценный контекст: запись, вердикт, деньги', () => {
    const reps = simulateTask(task, config, OPTS);
    const ctx = contextFromTask(task, config, reps, {
      seed: OPTS.seed, warmup: OPTS.warmup, horizon: OPTS.horizon, telemetryBucket: 55, kind: 'visible',
    });
    expect(ctx.source).toBe('task');
    expect(ctx.timeline.length).toBeGreaterThan(50); // there is a recording — the Trainer used to have none
    expect(ctx.agreement.bySeries).not.toBeNull();
    expect(ctx.replications).toBe(3);
    // money is computed by the same function as in the Builder
    const e = evaluateEconomics(ctx.net, ctx.reps, DEFAULT_ECONOMICS);
    expect(e.totalCost).toBeGreaterThan(0);
    expect(e.revenue).toBeGreaterThan(0);
  });

  it('шапка выгрузки из задачи несёт seed, окно и бакет — прогон повторим', () => {
    const reps = simulateTask(task, config, OPTS);
    const ctx = contextFromTask(task, config, reps, {
      seed: OPTS.seed, warmup: OPTS.warmup, horizon: OPTS.horizon, telemetryBucket: 55, kind: 'hidden',
    });
    expect(ctx.meta.seed).toBe(42);
    expect(ctx.meta.telemetryBucket).toBe(55);
    expect(ctx.meta.source).toBe(task.id);
    expect(ctx.title).toContain('сдача');
    const again = simulateTask(task, config, OPTS);
    expect(JSON.stringify(again)).toBe(JSON.stringify(reps)); // bit for bit
  });

  it('запись строится по ПЕРВОЙ репликации, и это проверяемо', () => {
    /**
     * The mutation "take the last replication" went unnoticed. The index matters:
     * the player caption promises "REPLICATION 1 of N", and the recording's verdict is compared
     * with the totals — if the frames come from another replication, the explanation diverges from the numbers.
     */
    const reps = simulateTask(task, config, { ...OPTS, R: 4 });
    const ctx = contextFromTask(task, config, reps, {
      seed: OPTS.seed, warmup: OPTS.warmup, horizon: OPTS.horizon, telemetryBucket: 55, kind: 'visible',
    });
    const first = reps[0]!.series!;
    const nodeId = ctx.timeline[0]!.nodes[0]!.id;
    const fromCtx = ctx.timeline.map((f) => f.nodes.find((n) => n.id === nodeId)!.qLen);
    const fromFirst = first.filter((p) => p.node === nodeId).map((p) => p.qLen);
    expect(fromCtx).toEqual(fromFirst);
    // and the replications really differ — otherwise the test checks nothing
    const fromLast = reps[3]!.series!.filter((p) => p.node === nodeId).map((p) => p.qLen);
    expect(fromLast).not.toEqual(fromFirst);
  });

  it('число серверов берётся из сети, а не подставляется единицей', () => {
    // the mutation "servers = 1" survived: the occupancy of a multi-server node was overstated
    const multi = { ...config, servers: Object.fromEntries(task.stations.map((s) => [s.id, s.servers.max])) };
    const reps = simulateTask(task, multi, OPTS);
    const ctx = contextFromTask(task, multi, reps, {
      seed: OPTS.seed, warmup: OPTS.warmup, horizon: OPTS.horizon, telemetryBucket: 55, kind: 'visible',
    });
    for (const st of ctx.net.stations) {
      const pts = ctx.timeline.flatMap((f) => f.nodes.filter((n) => n.id === st.id));
      // occupancy is a share, not the number of busy servers
      expect(Math.max(...pts.map((p) => p.utilization))).toBeLessThanOrEqual(1.000000001);
      if (st.servers > 1) expect(Math.max(...pts.map((p) => p.busy))).toBeGreaterThan(1);
    }
  });

  it('сеть задачи и сеть песочницы — один язык (мост Ф19)', () => {
    const net = taskToSandboxNet(task, config);
    const reps = simulateTask(task, config, OPTS);
    const ctx = contextFromTask(task, config, reps, {
      seed: OPTS.seed, warmup: OPTS.warmup, horizon: OPTS.horizon, kind: 'visible',
    });
    expect(ctx.net.stations.map((s) => s.id)).toEqual(net.stations.map((s) => s.id));
    expect(ctx.net.source.lambda).toBe(task.demand.lambda);
  });

  it('контекст песочницы строится тем же конструктором', () => {
    const net: SandboxNet = {
      source: { lambda: 1.2, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 0.7, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = replicate(toNetworkCfg(net), { seed: 7, R: 2, warmup: 500, horizon: 6_000 });
    const ctx = buildRunContext({
      source: 'sandbox', title: 'песочница', net, reps,
      meta: { seed: 7, replications: 2, warmup: 500, horizon: 6_000 },
    });
    expect(ctx.source).toBe('sandbox');
    expect(ctx.timeline).toEqual([]); // a run without telemetry — the recording is empty but the context is intact
    expect(ctx.maxQueue).toBe(0);
  });

  it('телеметрия задачи не меняет её физику (инвариант Ф21 держится и здесь)', () => {
    const plain = simulateTask(task, config, { ...OPTS, telemetry: undefined as never });
    const tele = simulateTask(task, config, OPTS);
    const strip = (r: ReturnType<typeof simulate>): string => {
      const { series: _s, ...rest } = r;
      return JSON.stringify(rest);
    };
    expect(tele.map(strip)).toEqual(plain.map(strip));
  });
});
