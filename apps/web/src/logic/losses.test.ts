/**
 * A single losses figure. The judges:
 *  - on a network with abandonments, economics (basis "all") and findings money give THE SAME number of lost jobs;
 *  - by default economics uses the basis "all", including those who abandoned the queue;
 *  - without patience the basis changes nothing — the economics result is bit-identical.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { lostCount, lossParts, ECONOMICS_LOSS_BASIS } from './losses.js';
import { evaluateEconomics, evaluateRunEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { moneyOfFindings } from './findings-money.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const W = 4000;
const run = (net: SandboxNet): RunResult[] => {
  const cfg = toNetworkCfg(net);
  return [0, 1, 2, 3].map((r) => simulate(cfg, { seed: 7, replication: r, warmup: 200, horizon: 200 + W }));
};

/** an overloaded checkout: both a "no room" refusal (inputCap) and abandonment (patience) */
const impatient = (): SandboxNet => ({
  source: { lambda: 1.3, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 4, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  // perLost = 1 and week = window → the findings loss line = the mean number lost per window
  costs: { perLost: 1, unitsPerWeek: W },
});

describe('П6 6.1: одна цифра потерь', () => {
  const net = impatient();
  const reps = run(net);

  it('сеть годится в судьи: есть и отброшенные, и ушедшие не дождавшись', () => {
    const p = reps.map(lossParts);
    expect(p.every((x) => x.dropped > 0)).toBe(true);
    expect(p.every((x) => x.abandoned > 0)).toBe(true);
  });

  it('обе витрины при базисе «все» дают одно число потерянных', () => {
    const econ = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 200, 'all');
    const fm = moneyOfFindings(net, reps, W)!;
    const line = fm.lines.find((l) => l.kind === 'lost')!;
    const expected = reps.reduce((a, r) => a + r.dropped + r.dlqCount + (r.abandoned ?? 0), 0) / reps.length;
    expect(econ.lost).toBe(expected);
    expect(line.perWeek).toBeCloseTo(econ.lost, 9);
    // and the same for every replication
    for (const r of reps) expect(evaluateRunEconomics(net, r, DEFAULT_ECONOMICS, 200, 'all').lost).toBe(lostCount(r, 'all'));
  });

  it('Б-60: по умолчанию экономика считает и ушедших не дождавшись (базис «все»)', () => {
    expect(ECONOMICS_LOSS_BASIS).toBe('all');
    const def = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 200);
    const full = reps.reduce((a, r) => a + r.dropped + r.dlqCount + (r.abandoned ?? 0), 0) / reps.length;
    expect(def.lost).toBe(full);
    expect(def).toEqual(evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 200, 'all'));
    // the earlier formula (without abandonments) is still available explicitly — and on such a network it is smaller
    expect(evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 200, 'dropped+dlq').lost).toBeLessThan(def.lost);
  });

  it('базис «все» дороже: ушедшие — недополученная выручка и штраф', () => {
    const def = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 200, 'dropped+dlq');
    const all = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, 200, 'all');
    expect(all.lostRevenue).toBeGreaterThan(def.lostRevenue);
    expect(all.lossCost).toBeGreaterThan(def.lossCost);
    expect(all.profit).toBeLessThan(def.profit);
  });

  it('без терпения базис ничего не меняет — экономика та же до бита', () => {
    const calm: SandboxNet = { ...impatient(), source: { lambda: 1.3, cv: 1 } };
    const rs = run(calm);
    expect(rs.every((r) => r.abandoned === undefined || r.abandoned === 0)).toBe(true);
    expect(evaluateEconomics(calm, rs, DEFAULT_ECONOMICS, 200, 'all')).toEqual(evaluateEconomics(calm, rs, DEFAULT_ECONOMICS, 200));
  });

  it('lostCount: «все» = dropped + dlq + abandoned; прежний — без ушедших; нет поля — ноль', () => {
    const r = { dropped: 3, dlqCount: 5, abandoned: 7 };
    expect(lostCount(r, 'all')).toBe(15);
    expect(lostCount(r, 'dropped+dlq')).toBe(8);
    expect(lostCount({ dropped: 3, dlqCount: 5 }, 'all')).toBe(8);
    expect(lossParts({ dropped: 3, dlqCount: 5 })).toEqual({ dropped: 3, dlq: 5, abandoned: 0 });
  });
});
