/**
 * Pool analytics sees the people's own spread (`skillCv`). Known answers:
 *   • all people of a step have the same own cv c (one speed) ≡ a pool step with step cv c — Kingman is bit for bit the same;
 *   • own cv differs — no Kingman number (a refusal in words), as with different speeds;
 *   • the pool frame (M/M/c) at own cv ≠ 1 — a refusal (it used to print the "exact" exponential number);
 *   • without skillCv — the previous numbers (panel and case locks).
 * Plus DES: the measured wait with own cv 0.3 is closer to Kingman with 0.3 than to Kingman with step cv 1.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { analyticOverlay, poolFrame, toNetworkCfg, SANDBOX_SINK, type SandboxNet, type SandboxResource } from './sandbox.js';

const net = (people: Array<Partial<SandboxResource>>, cv = 1, lambda = 1.6): SandboxNet => ({
  source: { lambda, cv: 1 },
  stations: [{ id: 'L', serviceMean: 1, serviceCv: cv, servers: 1, staffedBy: 'pool', shape: 'gamma', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  resources: people.map((p, i) => ({ id: `P${i + 1}`, skills: { L: 1 }, ...p })),
});

describe('U3-П13 (Б-720): аналитика пула и свой разброс людей', () => {
  it('одинаковый свой cv 0,3 ≡ cv шага 0,3 (Кингман тот же); без skillCv — по cv шага', () => {
    const own = analyticOverlay(net([{ skillCv: { L: 0.3 } }, { skillCv: { L: 0.3 } }]));
    const st = analyticOverlay(net([{}, {}], 0.3));
    const plain = analyticOverlay(net([{}, {}]));
    expect(own.unavailable).toBeUndefined();
    expect(own.stations['L']).toEqual(st.stations['L']);
    expect(own.stations['L']!.wq).toBeLessThan(plain.stations['L']!.wq);
  });

  it('у одного свой cv, у другого — cv шага: «разный свой разброс», числа нет', () => {
    const o = analyticOverlay(net([{ skillCv: { L: 0.3 } }, {}]));
    expect(o.unavailable).toMatch(/РАЗНЫЙ свой разброс времени \(skillCv: 0\.3 \/ 1\)/);
  });

  it('рамка пула: свой cv ≠ 1 — отказ (M/M/c неприменима); свой cv = 1 и без skillCv — рамка как была', () => {
    const f = poolFrame(net([{ skillCv: { L: 0.3 } }, { skillCv: { L: 0.3 } }]))!;
    expect(f.applicable).toBe(false);
    expect(f.reason).toMatch(/свой разброс людей пула \(skillCv\) на L \(0\.3\/0\.3\)/);
    expect(poolFrame(net([{ skillCv: { L: 1 } }, { skillCv: { L: 1 } }]))).toEqual(poolFrame(net([{}, {}])));
  });

  it('форма по квантилям — свой cv движок не берёт, аналитика тоже (прежняя)', () => {
    const q = net([{ skillCv: { L: 0.3 } }, { skillCv: { L: 0.3 } }]);
    q.stations[0] = { ...q.stations[0]!, shape: 'quantiles', serviceQuantiles: [[0, 0.5], [0.5, 1], [1, 1.5]], serviceCv: 0.41 };
    const base = net([{}, {}]);
    base.stations[0] = { ...q.stations[0]! };
    expect(analyticOverlay(q).stations['L']).toEqual(analyticOverlay(base).stations['L']);
  });

  it('DES: ожидание при своём cv 0,3 — у Кингмана с 0,3, а не с cv шага 1', () => {
    const n = net([{ skillCv: { L: 0.3 } }, { skillCv: { L: 0.3 } }]);
    const r = simulate(toNetworkCfg(n), { seed: 3, warmup: 500, horizon: 40_000 });
    const wq = r.stations.find((s) => s.id === 'L')!.Wq;
    const k03 = analyticOverlay(n).stations['L']!.wq;
    const k1 = analyticOverlay(net([{}, {}])).stations['L']!.wq;
    expect(Math.abs(wq - k03)).toBeLessThan(Math.abs(wq - k1));
  }, 60_000);
});
