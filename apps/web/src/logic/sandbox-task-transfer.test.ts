/**
 * A LOCK ON THE EQUIVALENCE OF TWO PATHS.
 *
 * TWO independent paths turn the same task into an engine network:
 *   - `buildNetwork` (@ops/solver) — the SUBMISSION is scored on it;
 *   - `taskToSandboxNet` + `toNetworkCfg` — the player SEES and explores the task through it.
 *
 * While they had no common check, the second path read only `task.stations`:
 * road, split, barrier and retries disappeared, and edges into them were silently
 * rewired to the sink. A person diagnosed one system and submitted another,
 * and both paths were covered by their own green tests.
 *
 * So the lock is NOT on each path separately but on their agreement:
 * a new node kind added to one path and forgotten in the other fails this file.
 */
import { describe, it, expect } from 'vitest';
import { replicate, acrossReps, type NetworkCfg, type NodeCfg } from '@ops/core';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { buildNetwork } from '@ops/solver';
import { taskToSandboxNet, toNetworkCfg } from './sandbox.js';
import { summarize } from './summary.js';

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

/** How many nodes of each kind the engine network has. */
function kindCount(cfg: NetworkCfg): Record<string, number> {
  const acc: Record<string, number> = {};
  for (const n of cfg.nodes) acc[n.kind] = (acc[n.kind] ?? 0) + 1;
  return acc;
}

/** How many edges carry a retry policy (the DLQ name differs between the two paths — we count the fact). */
function retryEdges(cfg: NetworkCfg): number {
  let n = 0;
  for (const node of cfg.nodes) {
    const out = (node as NodeCfg & { out?: { retry?: unknown }[] }).out ?? [];
    for (const e of out) if (e.retry !== undefined) n++;
  }
  return n;
}

const bothWays = (task: Task): { solver: NetworkCfg; screen: NetworkCfg } => {
  const config = cfgOf(task);
  return { solver: buildNetwork(task, config), screen: toNetworkCfg(taskToSandboxNet(task, config)) };
};

describe('задача → экран: экран показывает ТУ ЖЕ сеть, что зачтёт сдача', () => {
  /*
   * Node kinds are compared by name, except `sink` and `dlq`: a task has named
   * sinks (possibly several), the builder has one sink and one dead-letter
   * queue per network. That is a deliberate difference of representation — whereas
   * a missing road or barrier is not a difference of representation.
   */
  for (const task of CURATED) {
    it(`${task.id}: станции, дороги, расщепления и барьеры совпадают на обоих путях`, () => {
      const { solver, screen } = bothWays(task);
      for (const kind of ['station', 'transit', 'fork', 'join'] as const) {
        expect(kindCount(screen)[kind] ?? 0, `узлов вида ${kind}`).toBe(kindCount(solver)[kind] ?? 0);
      }
      // both must have a sink (otherwise jobs have nowhere to exit)
      expect((kindCount(screen)['sink'] ?? 0) > 0).toBe(kindCount(solver)['sink']! > 0);
      // dead-letter queue: presence must match, the count need not (the builder has a single one)
      expect((kindCount(screen)['dlq'] ?? 0) > 0).toBe((kindCount(solver)['dlq'] ?? 0) > 0);
    });

    it(`${task.id}: повторы на рёбрах не теряются при переносе`, () => {
      const { solver, screen } = bothWays(task);
      expect(retryEdges(screen)).toBe(retryEdges(solver));
    });
  }
});

describe('поведенческий замок: дорога на экране реально задерживает', () => {
  /*
   * Structural agreement is not enough: a node could arrive but with zero time.
   * Here we look AT THE NUMBERS — the lead time in the screen network cannot be less than
   * the time a job must spend on the road. This is exactly how
   * `t1-transit-leadtime` broke: without the road the lead time looked short and "correct".
   */
  const withTransit = CURATED.filter((t) => (t.transits?.length ?? 0) > 0);

  it('в банке есть задача с дорогой (иначе замок ничего не стережёт)', () => {
    expect(withTransit.length).toBeGreaterThan(0);
  });

  for (const task of withTransit) {
    it(`${task.id}: время цикла на экране покрывает плечо дороги`, () => {
      const net = taskToSandboxNet(task, cfgOf(task));
      const reps = replicate(toNetworkCfg(net), { seed: 7, R: 3, warmup: 500, horizon: 6_000 });
      const lead = acrossReps(reps, (r) => r.leadMean).mean;
      const roadTime = (task.transits ?? []).reduce((a, t) => Math.max(a, t.meanTime), 0);
      expect(lead).toBeGreaterThan(roadTime);
    });
  }
});

/**
 * THE DIAGNOSIS REMAINS REACHABLE.
 *
 * After a failed task the store enters the `diagnosing` phase: "Run" and "Submit"
 * are locked until the player names a node and a cause. The road is now visible on the diagram
 * but cannot be chosen as the diagnosis node — it is an `io` node, like the splitter and the barrier.
 * So the engine's truth (`summary.bottleneck`) must remain a STATION:
 * otherwise the player would be required to name a node they cannot select, and
 * the task would lock for good.
 *
 * The check looks redundant right up to the day someone includes
 * roads in the bottleneck search "for completeness".
 */
describe('после провала игрок не заперт: горлышко — всегда станция', () => {
  for (const task of CURATED.filter((t) => (t.transits?.length ?? 0) > 0)) {
    it(`${task.id}: bottleneck назван и он не дорога`, () => {
      const config = cfgOf(task);
      const reps = replicate(buildNetwork(task, config), { seed: 11, R: 3, warmup: 500, horizon: 6_000 });
      const s = summarize(task, config, reps, 'visible');
      expect(s.bottleneck, 'горлышко названо').not.toBeNull();
      const transitIds = new Set((task.transits ?? []).map((t) => t.id));
      expect(transitIds.has(s.bottleneck!), `${s.bottleneck} — дорога`).toBe(false);
      expect(task.stations.some((st) => st.id === s.bottleneck)).toBe(true);
      // meanwhile the road's contribution is shown to the PERSON separately — otherwise they will not understand
      // why "green" stations give a long lead time
      expect(s.transits?.length ?? 0).toBeGreaterThan(0);
    });
  }
});

/**
 * A LOCK ON NUMBERS, NOT ON A NODE CENSUS.
 *
 * A census of nodes by kind matches under ANY substitution of a node PARAMETER — the kinds
 * are still there. Measured: the mutation `serviceCv: st.serviceCv` →
 * `serviceCv: 1` survived the WHOLE suite, while on
 * `t1-variability-manual` (the only bank task with cv = 2.0) it drove the paths apart
 * by 56 %: the submission gave p95 = 14.901, the screen 6.492. The player diagnosed
 * a system that meets the SLO and submitted one that fails it.
 *
 * So the run NUMBERS are compared here, and compared EXACTLY (`toBe`, not
 * "close"): with one seed two IDENTICAL networks must give a bitwise
 * identical answer. Relaxing to "within a percent" would bring back exactly the
 * hole the cv substitution went through — a physics difference hides in the tolerance.
 *
 * Exactness holds because CURATED has no tasks with a reserved id:
 * renaming a node shifts the random number stream (see the known-limitation
 * describe block in `sandbox-task-transfer-synth.test.ts`). If such a
 * task appears in the bank, the lock goes red — and that is the right signal: it
 * will have to be split into "this task separately", not relaxed for all.
 */
const NUMBERS_OPTS = { seed: 4242, R: 3, warmup: 400, horizon: 5_000 } as const;

function numbersOf(cfg: NetworkCfg): { lead: number; p95: number; thr: number } {
  const reps = replicate(cfg, NUMBERS_OPTS);
  return {
    lead: acrossReps(reps, (r) => r.leadMean).mean,
    p95: acrossReps(reps, (r) => r.leadP95).mean,
    thr: acrossReps(reps, (r) => r.throughput).mean,
  };
}

describe('задача → экран: числа прогона совпадают ТОЧНО, а не «похожи»', () => {
  it('в банке есть задача с разбросом cv ≠ 1 — иначе замок слеп к подмене cv', () => {
    const odd = CURATED.filter((t) => t.stations.some((s) => s.serviceCv !== 1)).map((t) => t.id);
    expect(odd.length, `задачи с cv ≠ 1: ${odd.join(', ')}`).toBeGreaterThan(0);
  });

  for (const task of CURATED) {
    it(`${task.id}: время цикла, p95 и пропускная способность экрана равны сдаче`, () => {
      const { solver, screen } = bothWays(task);
      const a = numbersOf(solver);
      const b = numbersOf(screen);
      expect(b.lead, `время цикла: сдача ${a.lead} — экран ${b.lead}`).toBe(a.lead);
      expect(b.p95, `p95: сдача ${a.p95} — экран ${b.p95}`).toBe(a.p95);
      expect(b.thr, `пропускная способность: сдача ${a.thr} — экран ${b.thr}`).toBe(a.thr);
    });
  }
});

/**
 * A LOCK ON REACHABILITY.
 *
 * The promise in the header of this file — "a new node kind forgotten in one of the paths
 * fails this file" — was WRONG: re-injecting the ORIGINAL
 * defect (`knownIds` built from stations only, so edges into road/splitter/
 * barrier were silently rewired to the sink) left the file GREEN.
 *
 * The reason: the census counts DRAWN nodes. With this defect the road is in the network
 * but nothing leads into it — it sits as a dead island while the job leaves
 * the system at the entrance. A census does not see that; reachability does.
 */
function reachableKinds(cfg: NetworkCfg): Record<string, number> {
  const byId = new Map(cfg.nodes.map((n) => [n.id, n] as const));
  const start = cfg.nodes.find((n) => n.kind === 'source');
  const seen = new Set<string>(start === undefined ? [] : [start.id]);
  const stack: string[] = start === undefined ? [] : [start.id];
  while (stack.length > 0) {
    const node = byId.get(stack.pop()!);
    if (node === undefined) continue;
    const next: string[] = [];
    if (node.kind === 'source') next.push(node.route);
    else if (node.kind === 'fork') next.push(...node.branches);
    else if (node.kind === 'station' || node.kind === 'transit' || node.kind === 'join') {
      for (const e of node.out) {
        if (e.prob > 0) next.push(e.to); // an edge with zero probability is not a path
        if (e.retry !== undefined) next.push(e.retry.dlq);
      }
    }
    for (const id of next) if (!seen.has(id)) { seen.add(id); stack.push(id); }
  }
  const acc: Record<string, number> = {};
  for (const id of seen) {
    const n = byId.get(id);
    if (n !== undefined) acc[n.kind] = (acc[n.kind] ?? 0) + 1;
  }
  return acc;
}

describe('задача → экран: узел не просто нарисован — до него ДОХОДИТ заявка', () => {
  for (const task of CURATED) {
    it(`${task.id}: достижимых из источника станций, дорог, расщеплений и барьеров столько же, сколько у сдачи`, () => {
      const { solver, screen } = bothWays(task);
      const a = reachableKinds(solver);
      const b = reachableKinds(screen);
      for (const kind of ['station', 'transit', 'fork', 'join'] as const) {
        expect(b[kind] ?? 0, `достижимых узлов вида ${kind}`).toBe(a[kind] ?? 0);
      }
    });
  }

  it('в банке есть задача, у которой достижимость строже переписи (дорога/барьер)', () => {
    const rich = CURATED.filter((t) => (t.transits?.length ?? 0) + (t.forks?.length ?? 0) + (t.joins?.length ?? 0) > 0);
    expect(rich.map((t) => t.id).length, `задачи с дорогой/расщеплением/барьером: ${rich.map((t) => t.id).join(', ')}`)
      .toBeGreaterThan(0);
  });
});
