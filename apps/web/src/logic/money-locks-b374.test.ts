/**
 * Lock: "handoff money ≤ waiting in queues".
 *
 * Money of department handoffs (`departments.ts`: entry waiting of SERVED handoffs × hourly price) and the "waiting money"
 * of a role in "Motivation" (`roleEntryLoss`) are a SLICE of the same queue as the waiting cost of the money/losses screen
 * (`losses.ts`: ∫Lq dt × hourly price). A slice cannot exceed the whole: a visit that arrived and finished within
 * the window waited entirely inside the window, while ∫Lq over the window holds the waiting of EVERYONE (those not served by the horizon, those who left,
 * and first visits, which are not handoffs). The reconciliation was stated in words in the method — now it is a lock on real runs.
 *
 * The price is a single common "*" (with per-class prices `losses.ts` splits Lq by λ·Wq shares — an estimate; the inequality
 * is not guaranteed per class, so the lock uses the common price).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { departmentsFromReps } from './departments.js';
import { roleEntryLoss } from './motivation.js';
import { lossMoneyOfRun } from './losses.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';

/** sales ↔ warehouse with a return to sales; a pool of two people */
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

/** a chain of three departments on their own servers, high utilization — long queues */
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
      // for each replication separately (one replication — one log)
      reps.forEach((r, i) => {
        const d1 = departmentsFromReps(net, [r], RUN);
        const hand = d1.handoffs.reduce((a, h) => a + h.money!.perUnit, 0);
        expect(hand, `повтор ${i}`).toBeGreaterThan(0);
        expect(hand, `повтор ${i}`).toBeLessThanOrEqual(queue[i]! + 1e-9);
      });
      // the mean over replications — as in the report
      const dep = departmentsFromReps(net, reps, RUN);
      const handMean = dep.handoffs.reduce((a, h) => a + h.money!.perUnit, 0);
      const queueMean = mean(queue);
      expect(handMean).toBeLessThanOrEqual(queueMean + 1e-9);
      // "waiting money" of roles (Motivation) — Σ over roles ≤ the same queue per week
      const roles = (net.departments ?? []).map((d) => roleEntryLoss(net, dep, d.id).waitMoneyPerWeek ?? 0);
      const rolesSum = roles.reduce((a, b) => a + b, 0);
      expect(rolesSum).toBeGreaterThan(0);
      expect(rolesSum).toBeLessThanOrEqual(queueMean * upw + 1e-6);
      // and the role money itself is the same slice as handoff money per week (one formula at a common price)
      expect(rolesSum).toBeCloseTo(handMean * upw, 6);
    });
  }
});
