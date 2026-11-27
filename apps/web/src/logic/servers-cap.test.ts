/**
 * The ceiling of 16 performers is removed (up to MAX_SERVERS = 1000).
 *
 * A known-answer check: M/M/c at c = 200 against Erlang C. The tolerance is ABSOLUTE-relative
 * on the mean of three seeds: at large c a queue is a rare event, the spread between seeds is ~15% (measured:
 * ρ=0.9 → 0.0041/0.0043/0.0048 against 0.0047; ρ=0.95 → 0.0345/0.0336/0.0380 against 0.0365). The exponential is `shape:
 * 'gamma'` (cv = 1 by default is not the exponential: without the shape the bias is −15%, and that is not the fault of c).
 * A pool of 200 people (a linear pass over people) gives the same answer as a station with 200 servers (the time budget of this
 * run is in `servers-cap.slow.test.ts`).
 * Tasks (challenges) keep 16 as a task rule — their point is "even 16 do not save".
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { mmc } from '@ops/analytic';
import { toNetworkCfg, validateSandbox, MAX_SERVERS, MANY_SERVERS, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { DRAFT_TEMPLATES } from './business-templates.js';
import { CHALLENGES, challengeIssues, challengeStartNet } from './sandbox-challenges.js';
import { lintPackage } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { exportSandbox } from './sandbox.js';

const SEEDS = [11, 29, 47];
const mm = (c: number, lambda: number, pool = false): SandboxNet => (pool
  ? {
    source: { lambda, cv: 1, shape: 'gamma' },
    stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, shape: 'gamma', servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    resources: Array.from({ length: c }, (_, i) => ({ id: `p${i}`, skills: { S: 1 } })),
  } as SandboxNet
  : { source: { lambda, cv: 1, shape: 'gamma' }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, shape: 'gamma', servers: c, out: [{ to: SANDBOX_SINK, prob: 1 }] }] });
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const meanWq = (n: SandboxNet, horizon: number): number => {
  const w = SEEDS.map((seed) => simulate(toNetworkCfg(n), { seed, warmup: 1000, horizon }).stations[0]!);
  for (const s of w) expect(s.WqP50, 'P(ждать) < 0,5 → медиана ожидания 0').toBe(0);
  return w.reduce((a, s) => a + s.Wq, 0) / w.length;
};

describe('П2.1: потолок исполнителей', () => {
  it('проверка: 1…1000 годится, 0 и 1001 — нет; смены — тот же потолок', () => {
    expect(MAX_SERVERS).toBe(1000);
    expect(errors(mm(200, 180))).toEqual([]);
    expect(errors(mm(1000, 900))).toEqual([]);
    expect(errors(mm(1001, 900)).join()).toMatch(/целое от 1 до 1000/);
    const shift = mm(10, 5);
    shift.stations[0]!.staffing = { period: 24, steps: [{ until: 12, servers: 1001 }, { until: 24, servers: 10 }] };
    expect(errors(shift).join()).toMatch(/максимум 1000/);
    shift.stations[0]!.staffing.steps[0]!.servers = 1000;
    expect(errors(shift)).toEqual([]);
  });

  it('M/M/200 против Эрланга C: ρ = 0,9 и 0,95 — среднее трёх сидов в пределах 10%', () => {
    for (const rho of [0.9, 0.95]) {
      const th = mmc(200 * rho, 1, 200).Wq;
      const des = meanWq(mm(200, 200 * rho), 8000);
      expect(Math.abs(des - th) / th, `ρ=${rho}: DES ${des.toFixed(4)} против ${th.toFixed(4)}`).toBeLessThan(0.1);
    }
  }, 300_000);

  // the TIME budget of this run is in the slow set (`servers-cap.slow.test.ts`, `pnpm test:slow`): under
  // the load of the common run 60 s jittered at 55–71 s on one commit. Here — only correctness (Erlang C).
  it('пул из 200 людей = станция на 200 приборов (Эрланг C)', () => {
    const th = mmc(190, 1, 200).Wq;
    const des = meanWq(mm(200, 190, true), 8000);
    expect(errors(mm(200, 190, true))).toEqual([]);
    expect(Math.abs(des - th) / th, `пул: ${des.toFixed(4)} против ${th.toFixed(4)}`).toBeLessThan(0.1);
  }, 300_000);

  it('черновик «колл-центр» (IVR на 50 линий) проходит проверку (бэклог Б-5)', () => {
    const cc = DRAFT_TEMPLATES.find((t) => t.id === 'biz-callcenter')!.make();
    expect(cc.stations.find((s) => s.id === 'IVR')!.servers).toBe(50);
    expect(errors(cc)).toEqual([]);
  });

  it('линтер предупреждает выше 200 (L021), не ошибкой', () => {
    const pkg = (c: number) => migrate(JSON.parse(exportSandbox(mm(c, c * 0.5))), { packageId: 'cap', createdAt: '2026-11-21T00:00:00Z' });
    const at = (c: number) => lintPackage(pkg(c)).issues.filter((i) => i.code === 'L021_MANY_SERVERS');
    expect(at(MANY_SERVERS)).toEqual([]);
    expect(at(MANY_SERVERS + 1).map((i) => i.level)).toEqual(['warn']);
    expect(lintPackage(pkg(MANY_SERVERS + 1)).issues.some((i) => i.level === 'error')).toBe(false);
  });

  it('задачи держат 16 своим правилом: «одна линия не тянет» одной станцией на 28 не решается', () => {
    const c2 = CHALLENGES.find((c) => c.id === 'c2-split-heavy')!;
    const net = challengeStartNet(c2);
    expect(challengeIssues(net, c2)).toEqual([]);
    const big = { ...net, stations: net.stations.map((s) => (s.id === 'S2' ? { ...s, servers: 28 } : s)) };
    expect(challengeIssues(big, c2).join()).toMatch(/28 исполнителей — в этой задаче не больше 16/);
    const sixteen = { ...net, stations: net.stations.map((s) => (s.id === 'S2' ? { ...s, servers: 16 } : s)) };
    expect(challengeIssues(sixteen, c2)).toEqual([]);
  });
});
