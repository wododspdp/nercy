/**
 * Б-374: замок «деньги стыков ≤ ожидание в очередях».
 *
 * Деньги стыков отделов (`departments.ts`: ожидание на входе ДОЖДАВШИХСЯ передач × цена часа) и «деньги ожидания»
 * роли в «Мотивации» (`roleEntryLoss`) — РАЗРЕЗ той же очереди, что и стоимость ожидания экрана денег/потерь
 * (`losses.ts`: ∫Lq dt × цена часа, Б-272). Разрез не может быть больше целого: визит, поступивший и законченный в
 * окне, прождал целиком внутри окна, а ∫Lq по окну содержит ожидание ВСЕХ (и не дождавшихся к горизонту, и ушедших,
 * и первых визитов, которые не стыки). Сверка была задана словами в методе — теперь замок на реальных прогонах.
 *
 * Цена — одна общая «*» (при ценах по классам `losses.ts` делит Lq долями λ·Wq — это оценка, неравенство
 * поклассово не гарантировано, поэтому замок на общей цене).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { departmentsFromReps } from './departments.js';
import { roleEntryLoss } from './motivation.js';
import { lossMoneyOfRun } from './losses.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';

/** продажи ↔ склад с возвратом в продажи; пул из двух людей */
const POOL_NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  departments: [{ id: 'sales', title: 'Продажи' }, { id: 'ops', title: 'Склад' }],
  stations: [
    { id: 'S1', label: 'Приём', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'sales', out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', label: 'Сборка', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'ops', out: [{ to: 'S3', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
    { id: 'S3', label: 'Звонок', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', department: 'sales', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'ann', label: 'Анна', skills: { S1: 1, S2: 2, S3: 1 }, department: 'sales' },
    { id: 'bob', label: 'Боб', skills: { S2: 1 }, department: 'ops' },
  ],
  costs: { unitsPerWeek: 168, waitPerHour: { '*': 3 } },
};

/** цепочка трёх отделов на своих серверах, загрузка высокая — очереди длинные */
const CHAIN_NET: SandboxNet = {
  source: { lambda: 0.85, cv: 1, route: 'A' },
  departments: [{ id: 'a', title: 'Приём' }, { id: 'b', title: 'Склад' }, { id: 'c', title: 'Доставка' }],
  stations: [
    { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, department: 'a', out: [{ to: 'B', prob: 1 }] },
    { id: 'B', serviceMean: 1.1, serviceCv: 1.5, servers: 1, department: 'b', out: [{ to: 'C', prob: 1 }] },
    { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, department: 'c', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  costs: { unitsPerWeek: 168, waitPerHour: { '*': 2 } },
};

const RUN = { seed: 7, replications: 3, warmup: 50, horizon: 600 };

function repsOf(net: SandboxNet): RunResult[] {
  const cfg = toNetworkCfg(net);
  const out: RunResult[] = [];
  for (let r = 0; r < RUN.replications; r++) {
    out.push(simulate(cfg, { seed: RUN.seed, replication: r, warmup: RUN.warmup, horizon: RUN.horizon, telemetry: { bucket: RUN.horizon - RUN.warmup, eventLog: true } }));
  }
  return out;
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('Б-374: деньги стыков и мотивации ≤ стоимость ожидания в очередях (та же очередь, разрез)', () => {
  for (const [name, net] of [['пул продажи/склад', POOL_NET], ['цепочка трёх отделов', CHAIN_NET], ['как в прокате (старший по расписанию)', RENTAL_LIKE]] as const) {
    it(`${name}: Σ денег стыков ≤ ожидание в очередях, по каждому повтору и в среднем; роли — тоже`, () => {
      const reps = repsOf(net);
      const W = RUN.horizon - RUN.warmup;
      const prices = { waitPerHour: net.costs!.waitPerHour! };
      const queue = reps.map((r) => lossMoneyOfRun(r, W, prices).wait);
      const upw = net.costs!.unitsPerWeek!;
      // по каждому повтору отдельно (один повтор — один журнал)
      reps.forEach((r, i) => {
        const d1 = departmentsFromReps(net, [r], RUN);
        const hand = d1.handoffs.reduce((a, h) => a + h.money!.perUnit, 0);
        expect(hand, `повтор ${i}`).toBeGreaterThan(0);
        expect(hand, `повтор ${i}`).toBeLessThanOrEqual(queue[i]! + 1e-9);
      });
      // среднее по повторам — как в отчёте
      const dep = departmentsFromReps(net, reps, RUN);
      const handMean = dep.handoffs.reduce((a, h) => a + h.money!.perUnit, 0);
      const queueMean = mean(queue);
      expect(handMean).toBeLessThanOrEqual(queueMean + 1e-9);
      // «деньги ожидания» ролей (Мотивация) — Σ по ролям ≤ той же очереди в неделю
      const roles = (net.departments ?? []).map((d) => roleEntryLoss(net, dep, d.id).waitMoneyPerWeek ?? 0);
      const rolesSum = roles.reduce((a, b) => a + b, 0);
      expect(rolesSum).toBeGreaterThan(0);
      expect(rolesSum).toBeLessThanOrEqual(queueMean * upw + 1e-6);
      // и сами деньги ролей — тот же разрез, что деньги стыков в неделю (одна формула при общей цене)
      expect(rolesSum).toBeCloseTo(handMean * upw, 6);
    });
  }
});
