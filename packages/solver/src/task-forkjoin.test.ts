/**
 * FORK AND JOIN IN A TRAINING TASK.
 *
 * The last of the four node kinds the task bank did not know. The physics was
 * already in the engine.
 *
 * The teaching point this exists for: the join time is the MAXIMUM over the
 * branches, not the sum and not the mean. Hence a non-obvious consequence:
 * speeding up one branch often gives nothing, because the other one is being
 * waited for. Only a measurement can check this — intuition is systematically
 * wrong here.
 *
 * Topology errors are especially quiet here: a branch that bypasses the barrier
 * does not crash the run — the parent just waits for it forever, and in the
 * metrics that looks like overload, not like a mistake in the task.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { TaskDSL, validateTask, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/** Intake → ⑂ (A ‖ B) → join → sink. `slowB` slows down the second branch. */
function forkRaw(slowB = 1): Record<string, unknown> {
  return {
    id: 't-fork',
    tier: 1,
    title: 'Две параллельные проверки',
    domain: 'classic',
    narrative: 'Заявку проверяют две службы одновременно; готово — когда готовы обе.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 0.5,
        serviceCv: 1,
        out: [{ to: 'F1', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      },
      {
        id: 'A',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'J1', prob: 1 }],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
      {
        id: 'B',
        serviceMean: slowB,
        serviceCv: 1,
        out: [{ to: 'J1', prob: 1 }],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
    ],
    forks: [{ id: 'F1', branches: ['A', 'B'] }],
    joins: [{ id: 'J1', out: [{ to: 'SINK', prob: 1 }] }],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30 },
    budget: 200,
    principleTags: ['little'],
  };
}

const task = (slowB?: number): Task => TaskDSL.parse(forkRaw(slowB)) as Task;

describe('Ф54-fj: расщепитель и барьер строятся как узлы, а не как стоки', () => {
  it('в сети есть fork и join, и заявки доходят до стока', () => {
    const net = buildNetwork(task(), fullConfig(task()));
    const kinds = Object.fromEntries(net.nodes.map((n) => [n.id, n.kind]));
    expect(kinds['F1']).toBe('fork');
    expect(kinds['J1']).toBe('join');
    const r = simulate(net, RUN);
    // if F1 became a sink, requests would leave the system at the fork:
    // throughput would stay the same while the branches were empty — so we look at both
    expect(r.throughput).toBeGreaterThan(0.75);
    expect(r.stations.find((s) => s.id === 'A')!.served).toBeGreaterThan(25_000);
    expect(r.stations.find((s) => s.id === 'B')!.served).toBeGreaterThan(25_000);
  });

  it('🔴 ждут САМУЮ МЕДЛЕННУЮ ветвь: время цикла растёт от медленной, а не усредняется', () => {
    /*
     * The main teaching lock. The scenes differ in EXACTLY one parameter — the
     * service time of branch B (1 versus 3).
     *
     * If the join averaged (or took whichever is ready), cycle time would grow
     * moderately. Since the maximum is awaited, it must grow NOTICEABLY, and that
     * is what distinguishes barrier physics from "two stations in a row".
     */
    const быстро = simulate(buildNetwork(task(1), fullConfig(task(1))), RUN);
    const медленно = simulate(buildNetwork(task(3), fullConfig(task(3))), RUN);
    expect(медленно.leadMean).toBeGreaterThan(быстро.leadMean * 1.5);
  });

  it('🔴 «хватит 1 из 2» СНИМАЕТ ожидание медленной ветви', () => {
    /*
     * Found by the MUTATION "require is not carried over": there were no scenes
     * with `require` at all, and the field could be dropped unnoticed — "one check
     * is enough" on screen, "wait for both" in the physics.
     *
     * The scenes differ in EXACTLY one field: `require`. The slow branch (3) is the
     * same in both, so a difference in cycle time can only come from the join rule.
     */
    const ждёмОбе = forkRaw(3);
    const хватитОдной = forkRaw(3);
    (хватитОдной['joins'] as Array<any>)[0]!.require = 1;
    const t0 = TaskDSL.parse(ждёмОбе) as Task;
    const t1 = TaskDSL.parse(хватитОдной) as Task;
    const r0 = simulate(buildNetwork(t0, fullConfig(t0)), RUN);
    const r1 = simulate(buildNetwork(t1, fullConfig(t1)), RUN);
    expect(r1.leadMean).toBeLessThan(r0.leadMean * 0.7);
  });

  it('ускорение БЫСТРОЙ ветви почти ничего не даёт — это и есть ловушка сборки', () => {
    /*
     * The naive misconception: "speed up any branch and it gets better". When the
     * maximum is awaited, only the slow one pays off. The lock compares two scenes
     * where the slow branch is the same and the fast one is twice as fast.
     */
    const base = forkRaw(3);
    const faster = forkRaw(3);
    (faster['stations'] as Array<any>)[1]!.serviceMean = 0.5; // A is twice as fast
    const t0 = TaskDSL.parse(base) as Task;
    const t1 = TaskDSL.parse(faster) as Task;
    const r0 = simulate(buildNetwork(t0, fullConfig(t0)), RUN);
    const r1 = simulate(buildNetwork(t1, fullConfig(t1)), RUN);
    // the gain is under 15 % — even though the capacity of one branch doubled
    expect(r1.leadMean).toBeGreaterThan(r0.leadMean * 0.85);
  });
});

describe('Ф54-fj: ошибки сборки называются ДО прогона', () => {
  const issues = (patch: (t: Record<string, any>) => void): string[] => {
    const raw = forkRaw();
    patch(raw);
    return validateTask(raw).issues.map((i) => `${i.path}: ${i.message}`);
  };

  it('исправная задача со сборкой ошибок НЕ даёт', () => {
    expect(validateTask(forkRaw()).issues).toEqual([]);
  });

  it('🔴 ветвь, уходящая МИМО барьера, названа (иначе родитель ждёт вечно)', () => {
    const msgs = issues((t) => {
      (t['stations'] as Array<any>).find((s: any) => s.id === 'B')!.out = [{ to: 'SINK', prob: 1 }];
    });
    expect(msgs.join(' ')).toContain('уходит мимо барьера');
  });

  it('ветвь, которой нет в сети, названа', () => {
    const msgs = issues((t) => { (t['forks'] as Array<any>)[0]!.branches = ['A', 'НЕТУ']; });
    expect(msgs.join(' ')).toContain('не узел сети');
  });

  it('одна ветвь дважды — ошибка (обе копии пошли бы в один узел)', () => {
    const msgs = issues((t) => { (t['forks'] as Array<any>)[0]!.branches = ['A', 'A']; });
    expect(msgs.join(' ')).toContain('указана дважды');
  });

  it('require больше числа ветвей — сборка не состоится никогда', () => {
    const msgs = issues((t) => { (t['joins'] as Array<any>)[0]!.require = 5; });
    expect(msgs.join(' ')).toContain('не состоится никогда');
  });

  it('Σprob барьера ≠ 1 названо вместе с его id', () => {
    const msgs = issues((t) => { (t['joins'] as Array<any>)[0]!.out = [{ to: 'SINK', prob: 0.5 }]; });
    expect(msgs.join(' ')).toContain('joins.J1.out');
  });
});
