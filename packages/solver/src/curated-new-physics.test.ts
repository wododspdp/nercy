/**
 * TASKS TEACH WHAT THEY PROMISE.
 *
 * `curated.test.ts` checks that a task is solvable, non-trivial and has a
 * frontier. That is not enough: a task may be solvable and still NOT contain
 * the trap it was posed for. Then a person passes it without learning anything,
 * and the bank looks complete.
 *
 * Here THE TRAP ITSELF is checked — by measurement, not by the task text.
 */
import { describe, it, expect } from 'vitest';
import { replicate } from '@ops/core';
import { CURATED, type Task } from '@ops/tasks';
import { buildNetwork, configCost } from './build-network.js';
import { solveTraffic } from './traffic.js';

const RUN = { seed: 101, R: 5, warmup: 1000, horizon: 12000 };
const task = (id: string): Task => CURATED.find((t) => t.id === id)!;
const run = (t: Task, servers: Record<string, number>) =>
  replicate(buildNetwork(t, { servers, buffer: {} }), RUN);
const meanP95 = (rs: ReturnType<typeof replicate>): number =>
  rs.reduce((a, r) => a + r.leadP95, 0) / rs.length;

describe('t1-retry-capacity: повторы ЗАНИМАЮТ мощность, а не создают её', () => {
  const t = task('t1-retry-capacity');

  it('поток через узел БОЛЬШЕ входного λ — наивный расчёт занижает загрузку', () => {
    /*
     * The trap of the task: a person computes ρ = λ/(c·μ) from the input flow 0.8
     * and concludes "there is headroom". In fact every failed attempt occupies a
     * server again, and the flow through the node is higher than the input.
     */
    const λ = solveTraffic(t)['ОБРАБОТКА']!;
    expect(λ).toBeGreaterThan(t.demand.lambda * 1.2);
  });

  it('потери ВИДНЫ числом и укладываются в названный допуск', () => {
    const rs = run(t, { ОБРАБОТКА: 2 });
    const доля = rs[0]!.dlqCount / (rs[0]!.departures + rs[0]!.dlqCount);
    expect(доля).toBeGreaterThan(0); // the loss exists, it is not "zero on paper"
    expect(доля).toBeLessThanOrEqual(t.slo.maxLossRate);
  });

  it('допуск потерь НАЗВАН автором, а не подразумевается', () => {
    // a task with a dead-letter queue and maxLossRate = 0 would be unsolvable by construction
    expect(t.slo.maxLossRate).toBeGreaterThan(0);
  });
});

describe('t1-transit-leadtime: плечо доминирует, приборы почти не помогают', () => {
  const t = task('t1-transit-leadtime');

  it('🔴 удвоение мощности сверх достаточной даёт МЕНЬШЕ 10 % выигрыша', () => {
    /*
     * This is the promise of the task statement, checked by measurement: c=2 → 14.9,
     * c=4 → 14.3. If someone ever replaces the transit with a station with many
     * servers, the gain becomes noticeable — and this lock turns red.
     */
    const p2 = meanP95(run(t, { ПРИЁМ: 2, ВЫДАЧА: 2 }));
    const p4 = meanP95(run(t, { ПРИЁМ: 4, ВЫДАЧА: 4 }));
    expect(p2 - p4).toBeLessThan(p2 * 0.1);
    // the scene is not degenerate: with few servers everything is bad, i.e. the lever works at all
    expect(meanP95(run(t, { ПРИЁМ: 1, ВЫДАЧА: 1 }))).toBeGreaterThan(p2 * 2);
  });

  it('время цикла БОЛЬШЕ плеча — путь реально проезжается', () => {
    expect(meanP95(run(t, { ПРИЁМ: 2, ВЫДАЧА: 2 }))).toBeGreaterThan(t.transits![0]!.meanTime);
  });

  it('дороже — не значит лучше: лишние приборы стоят и почти ничего не дают', () => {
    const дёшево = configCost(t, { servers: { ПРИЁМ: 2, ВЫДАЧА: 2 }, buffer: {} });
    const дорого = configCost(t, { servers: { ПРИЁМ: 4, ВЫДАЧА: 4 }, buffer: {} });
    expect(дорого).toBeGreaterThan(дёшево * 1.8);
  });
});

describe('t2-forkjoin-slowest: ждут медленную ветвь', () => {
  const t = task('t2-forkjoin-slowest');

  it('🔴 усиление БЫСТРОЙ ветви почти не двигает результат', () => {
    const base = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 1, МЕДЛЕННАЯ: 3 }));
    const быстрееБыстрой = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 4, МЕДЛЕННАЯ: 3 }));
    expect(base - быстрееБыстрой).toBeLessThan(base * 0.1);
  });

  it('🔴 усиление МЕДЛЕННОЙ ветви двигает результат заметно', () => {
    /*
     * The other side of the same lock. Without it "nothing helps" would pass as
     * "the trap is there": a scene where NO lever works teaches nothing.
     */
    const base = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 1, МЕДЛЕННАЯ: 2 }));
    const быстрееМедленной = meanP95(run(t, { ПРИЁМ: 2, БЫСТРАЯ: 1, МЕДЛЕННАЯ: 6 }));
    expect(base - быстрееМедленной).toBeGreaterThan(base * 0.15);
  });
});
