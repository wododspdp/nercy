import type { NetworkCfg, NodeCfg } from '@ops/core';
import type { Task, Config } from '@ops/tasks';

/** Full config from the decision variables: fixed stations are set to min. */
export function fullConfig(task: Task, partial?: Partial<Config>): Config {
  const servers: Record<string, number> = {};
  const buffer: Record<string, number> = {};
  for (const st of task.stations) {
    servers[st.id] = partial?.servers?.[st.id] ?? st.servers.min;
    if (st.buffer) buffer[st.id] = partial?.buffer?.[st.id] ?? st.buffer.min;
  }
  return { servers, buffer };
}

/** Configuration cost: servers + buffers. */
export function configCost(task: Task, config: Config): number {
  let cost = 0;
  for (const st of task.stations) {
    cost += (config.servers[st.id] ?? st.servers.min) * st.servers.costPerServer;
    if (st.buffer) cost += (config.buffer[st.id] ?? st.buffer.min) * st.buffer.costPerUnit;
  }
  return cost;
}

/**
 * Task edge → engine edge. The retry policy is carried over EXPLICITLY:
 * assembling it piecemeal in two places (stations and transits) is an invitation
 * to forget one of them, and a forgotten retry looks like "reliability works"
 * until you count the DLQ.
 */
function edgeOf(e: { to: string; prob: number; retry?: { maxAttempts: number; backoffMean: number; dlq: string } }):
{ to: string; prob: number; retry?: { maxAttempts: number; dlq: string; backoff?: { kind: 'const'; delay: number } } } {
  if (!e.retry) return { to: e.to, prob: e.prob };
  const policy: { maxAttempts: number; dlq: string; backoff?: { kind: 'const'; delay: number } } = {
    maxAttempts: e.retry.maxAttempts,
    dlq: e.retry.dlq,
  };
  if (e.retry.backoffMean > 0) policy.backoff = { kind: 'const', delay: e.retry.backoffMean };
  return { to: e.to, prob: e.prob, retry: policy };
}

/** TaskDSL + Config → an executable DES network. */
export function buildNetwork(task: Task, config: Config): NetworkCfg {
  const stationIds = new Set(task.stations.map((s) => s.id));
  const nodes: NodeCfg[] = [
    {
      id: task.source.id,
      kind: 'source',
      interarrival: { kind: 'lognormal', mean: 1 / task.demand.lambda, cv: task.demand.cv },
      route: task.source.route,
    },
  ];

  /**
   * Delay nodes are a full part of the task network. Without this set a transit
   * named in the task statement would not appear in the run at all, and its
   * target would count as a SINK: requests would vanish on entry and cycle time
   * would look short.
   */
  const transitIds = new Set((task.transits ?? []).map((t) => t.id));
  /*
   * The fork and the join barrier are network nodes too. Leaving them out of the
   * "known" set would declare them SINKS: a request sent to a fork would leave
   * the system, cycle time would come out short, and there would be no branches
   * at all.
   */
  const forkIds = new Set((task.forks ?? []).map((f) => f.id));
  const joinIds = new Set((task.joins ?? []).map((j) => j.id));
  const known = new Set([...stationIds, ...transitIds, ...forkIds, ...joinIds]);

  /**
   * Dead-letter queues. A node named in `retry.dlq` must appear in the network as
   * `kind:'dlq'`, not as an ordinary sink: otherwise requests that exhausted
   * their attempts would go to the common exit and count as SUCCESSFULLY SERVED —
   * a loss indistinguishable from success, exactly the kind of lie a DLQ exists
   * to prevent.
   */
  const dlqIds = new Set<string>();
  for (const st of task.stations) {
    for (const e of st.out) if (e.retry) dlqIds.add(e.retry.dlq);
  }
  /*
   * DLQs are not collected from TRANSIT edges: `validateTask` rejects such tasks
   * (the engine does not execute retries on a transit exit), so that branch would
   * be unreachable. Mutation testing showed it: removing it survived the ENTIRE
   * test suite. Code that nothing can break holds nothing.
   */
  /*
   * An "add dlq to the known set" line is NOT needed here and so is absent: a
   * dead-letter queue is never the target of an ordinary edge (`validateTask`
   * forbids it), so it never enters sink detection. A mutation removing such a
   * line survived — a sure sign of code that holds nothing.
   */

  const sinks = new Set<string>();
  for (const st of task.stations) {
    const c = config.servers[st.id] ?? st.servers.min;
    const node: NodeCfg = {
      id: st.id,
      kind: 'station',
      servers: c,
      service: { kind: 'lognormal', mean: st.serviceMean, cv: st.serviceCv },
      out: st.out.map((e) => edgeOf(e)),
    };
    if (st.buffer) (node as { inputCap?: number }).inputCap = config.buffer[st.id] ?? st.buffer.min;
    nodes.push(node);
    for (const e of st.out) if (!known.has(e.to)) sinks.add(e.to);
  }
  for (const tr of task.transits ?? []) {
    /* The time shape uses the same family as a station (log-normal by mean and
       cv), so that `cv` means the same thing across the whole model. */
    nodes.push({
      id: tr.id,
      kind: 'transit',
      time: { kind: 'lognormal', mean: tr.meanTime, cv: tr.cv },
      out: tr.out.map((e) => edgeOf(e)),
    });
    for (const e of tr.out) if (!known.has(e.to)) sinks.add(e.to);
  }
  for (const f of task.forks ?? []) {
    nodes.push({ id: f.id, kind: 'fork', branches: [...f.branches] });
  }
  for (const j of task.joins ?? []) {
    const node: NodeCfg = { id: j.id, kind: 'join', out: j.out.map((e) => edgeOf(e)) };
    if (j.require !== undefined) (node as { require?: number }).require = j.require;
    nodes.push(node);
    for (const e of j.out) if (!known.has(e.to)) sinks.add(e.to);
  }
  for (const sinkId of sinks) nodes.push({ id: sinkId, kind: 'sink' });
  for (const id of dlqIds) nodes.push({ id, kind: 'dlq' });

  return { nodes };
}
