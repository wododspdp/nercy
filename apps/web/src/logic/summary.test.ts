import { describe, it, expect } from 'vitest';
import { CURATED, TaskDSL, type Task } from '@ops/tasks';
import { fullConfig } from '@ops/solver';
import { simulateTask } from './simulate-task.js';
import { summarize } from './summary.js';
import { VISIBLE } from './profiles.js';

const cafe = CURATED.find((t) => t.id === 't1-little-cafe')!;

describe('summarize', () => {
  it('старт (min) не проходит, правильная конфигурация проходит', () => {
    const start = fullConfig(cafe);
    const sStart = summarize(cafe, start, simulateTask(cafe, start, VISIBLE), 'visible');
    expect(sStart.pass).toBe(false);
    expect(sStart.bottleneck).toBe('BAR');

    const good = { servers: { BAR: 2 }, buffer: {} };
    const sGood = summarize(cafe, good, simulateTask(cafe, good, VISIBLE), 'visible');
    expect(sGood.pass).toBe(true);
    expect(sGood.cost).toBe(200);
    expect(sGood.withinBudget).toBe(true);
  });

  it('bottleneck = узел с макс. вкладом в задержку', () => {
    const toc = CURATED.find((t) => t.id === 't2-toc-bottleneck')!;
    const s = summarize(toc, fullConfig(toc), simulateTask(toc, fullConfig(toc), VISIBLE), 'visible');
    expect(s.bottleneck).toBe('S2'); // S2 is the built-in bottleneck (ρ=0.85)
  });
});

/*
 * THE LEARNER'S VERDICT DID NOT SEE LOSSES.
 *
 * The solver judged by `passRateWithLoss`, while `summarize` used the bare `passRate` from
 * the core. A task that passed `validateTask` lost 40.8 % of demand and got
 * "PASSED": p95 is computed OVER SURVIVORS, a lost job does not spoil it.
 * The scenes are assembled by hand: there is none among the curated ones, and the task generator would let it through.
 */
function lossTask(maxLossRate: number): Task {
  return TaskDSL.parse({
    id: 't-loss-verdict',
    tier: 1,
    title: 'Повторы с отсечкой',
    domain: 'classic',
    narrative: 'Девять попыток из десяти не удаются.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [
          { to: 'SINK', prob: 0.1 },
          { to: 'ПРИЁМ', prob: 0.9, retry: { maxAttempts: 1, backoffMean: 0, dlq: 'ОТКАЗ' } },
        ],
        servers: { min: 4, max: 6, costPerServer: 10 },
      },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30, maxLossRate },
    budget: 200,
    principleTags: ['little'],
  }) as Task;
}

/** A refusal at the entry: a single station with a buffer, no room — the job does not enter. */
function refuseTask(bufferMax: number): Task {
  return TaskDSL.parse({
    id: 't-refuse-verdict',
    tier: 1,
    title: 'Мест нет',
    domain: 'classic',
    narrative: 'Лишних не пускаем.',
    source: { id: 'SRC', route: 'ОКНО' },
    stations: [
      {
        id: 'ОКНО',
        serviceMean: 1,
        serviceCv: 1,
        out: [{ to: 'SINK', prob: 1 }],
        servers: { min: 1, max: 1, costPerServer: 0 },
        buffer: { min: 0, max: bufferMax, costPerUnit: 1 },
      },
    ],
    demand: { lambda: 0.9, cv: 1 },
    slo: { p95LeadTime: 1000, maxLossRate: 0.01 },
    budget: 1000,
    principleTags: ['little'],
  }) as Task;
}

describe('🔴 вердикт ученика считает потери (как солвер)', () => {
  it('потери в мёртвую очередь выше лимита → НЕ сдано, хотя p95 в SLO', () => {
    const t = lossTask(0);
    const cfg = fullConfig(t);
    const s = summarize(t, cfg, simulateTask(t, cfg, VISIBLE), 'visible');
    // the scene is not empty: p95 is really within the SLO and losses really exist
    expect(s.p95).toBeLessThan(t.slo.p95LeadTime);
    expect(s.loss?.share ?? 0).toBeGreaterThan(0.3);
    expect(s.pass).toBe(false);
    expect(s.passRate).toBe(0);
  });

  it('контроль: та же сеть при разрешённых потерях сдаётся', () => {
    const t = lossTask(1);
    const cfg = fullConfig(t);
    const s = summarize(t, cfg, simulateTask(t, cfg, VISIBLE), 'visible');
    expect(s.pass).toBe(true);
  });

  it('отказ на входе («мест нет») — тоже потеря: буфер 0 не сдаётся и назван на экране', () => {
    const t = refuseTask(60);
    const cfg = { servers: { ОКНО: 1 }, buffer: { ОКНО: 0 } };
    const s = summarize(t, cfg, simulateTask(t, cfg, VISIBLE), 'visible');
    expect(s.p95).toBeLessThan(t.slo.p95LeadTime);
    expect(s.loss?.share ?? 0).toBeGreaterThan(0.3);
    expect(s.pass).toBe(false);
  });

  it('контроль: достаточный буфер отказов почти не даёт и сдаётся', () => {
    // M/M/1/K, ρ=0.9, K=61: theory P_K ≈ 0.0002 (with a buffer of 20 it would be 1.2 % — above the limit)
    const t = refuseTask(60);
    const cfg = { servers: { ОКНО: 1 }, buffer: { ОКНО: 60 } };
    const s = summarize(t, cfg, simulateTask(t, cfg, VISIBLE), 'visible');
    expect(s.loss?.share ?? 0).toBeLessThanOrEqual(0.01);
    expect(s.pass).toBe(true);
  });
});

/*
 * The loss in the task summary is the basis of the solver's verdict (dead-letter queue + refusal at the entry), not the basis of the economics
 * (with abandonments). The numbers are bit for bit the previous formula `dlqCount + dropped`; the input is real `simulateTask` runs.
 */
describe('Б-376: потеря сводки тренажёра — определение вердикта, числа прежние', () => {
  it('базис назван явно и это базис вердикта, а не экономики', async () => {
    const { TASK_LOSS_BASIS } = await import('./summary.js');
    const { ECONOMICS_LOSS_BASIS } = await import('./losses.js');
    expect(TASK_LOSS_BASIS).toBe('dropped+dlq');
    expect(TASK_LOSS_BASIS).not.toBe(ECONOMICS_LOSS_BASIS);
  });

  it.each([
    ['мёртвая очередь', lossTask(0), undefined],
    ['отказ на входе', refuseTask(60), { servers: { ОКНО: 1 }, buffer: { ОКНО: 0 } }],
  ] as const)('%s: count и share — прежняя формула (dlq + dropped) бит-в-бит', (_n, t, c) => {
    const cfg = c ?? fullConfig(t);
    const rs = simulateTask(t, cfg, VISIBLE);
    const s = summarize(t, cfg, rs, 'visible');
    const was = rs.reduce((a, r) => a + r.dlqCount + r.dropped, 0) / Math.max(1, rs.length);
    const dep = rs.reduce((a, r) => a + r.departures, 0) / Math.max(1, rs.length);
    expect(was).toBeGreaterThan(0);
    expect(s.loss!.count).toBe(was);
    expect(s.loss!.share).toBe(was / (was + dep));
  });
});
