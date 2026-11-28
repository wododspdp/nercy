/**
 * LOSSES AND TRANSITS AS THE SOLVER SEES THEM.
 *
 * All three locks below catch one class of defect: the numbers add up, the
 * suite is green, and the decision is made for a system that does not exist.
 *
 *  1. the traffic equations' λ did not know about the retry cutoff → load was
 *     overstated several times over and a solvable task was declared unsolvable;
 *  2. p95 was computed OVER SURVIVORS → dropping a third of demand "paid off";
 *  3. transit time was not part of the cycle-time reference → predict mode gave
 *     a yellow verdict for the CORRECT answer.
 */
import { describe, it, expect } from 'vitest';
import { simulate, replicate } from '@ops/core';
import { TaskDSL, type Task } from '@ops/tasks';
import { buildNetwork, fullConfig } from './build-network.js';
import { solveTraffic } from './traffic.js';
import { estimateConfig } from './estimate.js';
import { passRateWithLoss } from './pass-rate.js';
import { solveTask, DEFAULT_SOLVE_OPTS } from './solve.js';

const RUN = { seed: 5150, warmup: 2000, horizon: 42000 };

/** A retry loop with a high failure share — where the λ overstatement is largest. */
function loopTask(pFail: number, maxAttempts: number, maxLossRate = 1): Task {
  return TaskDSL.parse({
    id: 't-loop',
    tier: 1,
    title: 'Повторы',
    domain: 'classic',
    narrative: 'Часть попыток не удаётся.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        out: [
          { to: 'SINK', prob: 1 - pFail },
          { to: 'ПРИЁМ', prob: pFail, retry: { maxAttempts, backoffMean: 0, dlq: 'ОТКАЗ' } },
        ],
        servers: { min: 3, max: 6, costPerServer: 10 },
      },
    ],
    demand: { lambda: 0.8, cv: 1 },
    slo: { p95LeadTime: 30, maxLossRate },
    budget: 200,
    principleTags: ['little'],
  }) as Task;
}

describe('🔴 λ уравнений знает про отсечку повторов', () => {
  it('поток по узлу с петлёй сходится с замером, а не завышается в разы', () => {
    /*
     * Measured BEFORE the fix (p=0.9, maxAttempts=1): the equations gave λ = 8.0
     * against an actual 1.52 — overstated 5.25 times. The consequence was not
     * "imprecision": solveTask cut ALL configurations by ρ≥1 and declared the task
     * unsolvable, although the starting configuration met the SLO four times over.
     */
    const t = loopTask(0.9, 1);
    const λ = solveTraffic(t)['ПРИЁМ']!;
    const r = simulate(buildNetwork(t, fullConfig(t)), RUN);
    const факт = (r.stations.find((s) => s.id === 'ПРИЁМ')!.served) / (RUN.horizon - RUN.warmup);
    expect(λ).toBeGreaterThan(факт * 0.8);
    expect(λ).toBeLessThan(факт * 1.25);
    // and it does NOT equal the naive λ/(1−p): otherwise the lock would not tell the two formulas apart
    expect(λ).toBeLessThan(0.8 / (1 - 0.9) * 0.5);
  });

  it('без повторов формула прежняя (бит-в-бит для существующих задач)', () => {
    // guard against "fixed it everywhere": for an edge without retry the share is taken as is
    const t = loopTask(0.9, 1);
    const noRetry = JSON.parse(JSON.stringify(t)) as Task;
    delete (noRetry.stations[0]!.out[1] as { retry?: unknown }).retry;
    expect(solveTraffic(noRetry)['ПРИЁМ']).toBeCloseTo(0.8 / (1 - 0.9), 6);
  });
});

describe('🔴 потерянная заявка НЕ считается выполнившей SLO', () => {
  const reps = (t: Task) => replicate(buildNetwork(t, fullConfig(t)), {
    seed: RUN.seed, R: 5, warmup: RUN.warmup, horizon: RUN.horizon,
  });

  it('конфигурация с потерями НЕ проходит, пока автор не разрешил терять', () => {
    /*
     * Measured BEFORE the fix: the solver named as best a configuration that
     * dropped 34.5 % of demand — it was half the price and p95 differed by 7 %,
     * because p95 is taken OVER SURVIVORS. The same class of defect (a "metric
     * over survivors") has been caught in this project four times.
     */
    const t = loopTask(0.5, 2, 0); // losses are not allowed
    const rs = reps(t);
    const потери = rs[0]!.dlqCount / (rs[0]!.departures + rs[0]!.dlqCount);
    expect(потери).toBeGreaterThan(0.05); // the scene is not degenerate: the losses are real
    expect(rs.every((r) => r.leadP95 <= 30)).toBe(true); // over survivors the SLO is met
    // and it still does NOT pass — precisely because losses are not allowed
    expect(passRateWithLoss(rs, 30, 0)).toBe(0);
  });

  it('но с НАЗВАННЫМ допуском та же конфигурация проходит', () => {
    // the other side: the rule is not "forbid losses altogether" but "state how much"
    const rs = reps(loopTask(0.5, 2, 1));
    expect(passRateWithLoss(rs, 30, 0.5)).toBe(1);
  });

  it('задача без потерь ведёт себя как раньше', () => {
    const t = TaskDSL.parse({
      id: 't-plain', tier: 1, title: 'Без потерь', domain: 'classic', narrative: '.',
      source: { id: 'SRC', route: 'A' },
      stations: [{
        id: 'A', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }],
        servers: { min: 2, max: 4, costPerServer: 10 },
      }],
      demand: { lambda: 0.8, cv: 1 }, slo: { p95LeadTime: 30 }, budget: 100,
      principleTags: ['little'],
    }) as Task;
    expect(passRateWithLoss(reps(t), 30, 0)).toBe(1);
  });
});

describe('🔴 находки мутаций: сцены, которых не хватало', () => {
  it('отсечка применяется ТОЛЬКО к петле, а не к любому ребру с retry', () => {
    /*
     * The mutation "apply the cutoff to a non-loop too" survived: there were no
     * scenes with retry on an A→B edge. On a forward edge `prob` is the routing
     * share and must not be adjusted (the same defect was already caught in the
     * builder).
     */
    const t = TaskDSL.parse({
      id: 't-fwd', tier: 1, title: 'Повтор на прямом ребре', domain: 'classic', narrative: '.',
      source: { id: 'SRC', route: 'A' },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, out: [
          { to: 'B', prob: 0.5, retry: { maxAttempts: 3, backoffMean: 0, dlq: 'ОТКАЗ' } },
          { to: 'SINK', prob: 0.5 },
        ], servers: { min: 2, max: 2, costPerServer: 10 } },
        { id: 'B', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 2, max: 2, costPerServer: 10 } },
      ],
      demand: { lambda: 0.8, cv: 1 }, slo: { p95LeadTime: 30 }, budget: 100, principleTags: ['little'],
    }) as Task;
    /*
     * prob is DELIBERATELY < 1: at prob = 1 the cutoff formula degenerates (returns
     * the same one), and the mutation "apply the cutoff everywhere" survived the
     * first version of the lock without breaking anything. Here half the flow goes
     * to B, and a wrong adjustment would immediately understate λ.
     */
    expect(solveTraffic(t)['B']).toBeCloseTo(0.4, 6);
  });

  it('репликация с превышением p95 не проходит ДАЖЕ без потерь', () => {
    // the mutation "do not check p95" survived: there was no scene where the SLO is violated with no losses
    const t = loopTask(0.1, 5, 1);
    const rs = replicate(buildNetwork(t, fullConfig(t)), { seed: RUN.seed, R: 3, warmup: RUN.warmup, horizon: RUN.horizon });
    const p95 = rs[0]!.leadP95;
    expect(passRateWithLoss(rs, p95 / 10, 1)).toBe(0);
    expect(passRateWithLoss(rs, p95 * 2, 1)).toBe(1);
  });

  it('доля потерь считается от ПРОШЕДШИХ, а не от доставленных', () => {
    /*
     * The mutation "denominator = departures" survived: with small losses the
     * difference is invisible. Here the losses are large and the denominators
     * diverge noticeably — the tolerance is chosen between the two share values.
     */
    const t = loopTask(0.7, 1, 1);
    const rs = replicate(buildNetwork(t, fullConfig(t)), { seed: RUN.seed, R: 3, warmup: RUN.warmup, horizon: RUN.horizon });
    const r = rs[0]!;
    const верно = r.dlqCount / (r.departures + r.dlqCount);
    const неверно = r.dlqCount / r.departures;
    expect(неверно).toBeGreaterThan(верно * 1.2); // the scene tells the formulas apart
    // the tolerance is exactly between them: the correct formula passes, the wrong one does not
    const порог = (верно + неверно) / 2;
    expect(passRateWithLoss(rs, 1e9, порог)).toBe(1);
  });

  it('🔴 СОЛВЕР целиком не называет решением конфигурацию с потерями', () => {
    /*
     * The mutation "solve: the verdict ignores losses again" survived because the
     * locks called `passRateWithLoss` directly — they checked the function, not the
     * decision the solver makes. That is the very hole that let the defect live
     * under 24 green locks.
     */
    const t = loopTask(0.5, 2, 0);
    const res = solveTask(t, { ...DEFAULT_SOLVE_OPTS, R: 4, warmup: 1000, horizon: 12000, verifyLimit: 6 });
    for (const v of res.verified) {
      if (!v.passes) continue;
      const rs = replicate(buildNetwork(t, v.config), { seed: 101, R: 2, warmup: 1000, horizon: 12000 });
      for (const r of rs) {
        expect(r.dlqCount / (r.departures + r.dlqCount)).toBeLessThanOrEqual(1e-9);
      }
    }
  });
});

describe('🔴 время в пути входит в эталон времени цикла', () => {
  const roadTask = (): Task => TaskDSL.parse({
    id: 't-road2', tier: 1, title: 'Плечо', domain: 'classic', narrative: '.',
    source: { id: 'SRC', route: 'ПРИЁМ' },
    stations: [
      { id: 'ПРИЁМ', serviceMean: 1, serviceCv: 1, out: [{ to: 'ПУТЬ', prob: 1 }], servers: { min: 2, max: 2, costPerServer: 10 } },
      { id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, out: [{ to: 'SINK', prob: 1 }], servers: { min: 2, max: 2, costPerServer: 10 } },
    ],
    transits: [{ id: 'ПУТЬ', meanTime: 5, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1 }] }],
    demand: { lambda: 0.8, cv: 1 }, slo: { p95LeadTime: 30 }, budget: 100,
    principleTags: ['little'],
  }) as Task;

  it('эталон CT сходится с замером DES, а не отстаёт втрое', () => {
    /*
     * Measured BEFORE the fix: reference 2.4416 against DES 7.2947 (×2.99).
     * A person who answered CORRECTLY got "198 % discrepancy" and a yellow verdict —
     * the trainer was teaching the wrong number.
     */
    const t = roadTask();
    const est = estimateConfig(t, fullConfig(t), solveTraffic(t));
    const des = simulate(buildNetwork(t, fullConfig(t)), RUN).leadMean;
    expect(est.meanLead).toBeGreaterThan(des * 0.8);
    expect(est.meanLead).toBeLessThan(des * 1.2);
    // and it does NOT equal the former "stations only" value (≈2.44)
    expect(est.meanLead).toBeGreaterThan(5);
  });

  it('без дороги эталон прежний', () => {
    const t = roadTask();
    const plain = JSON.parse(JSON.stringify(t)) as Task;
    plain.stations[0]!.out = [{ to: 'ВЫДАЧА', prob: 1 }];
    delete (plain as { transits?: unknown }).transits;
    const est = estimateConfig(plain, fullConfig(plain), solveTraffic(plain));
    expect(est.meanLead).toBeLessThan(3);
  });
});
