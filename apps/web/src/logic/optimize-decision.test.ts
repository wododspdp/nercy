/**
 * "Decision": the SLO "share on time ≥ p", re-checking the best on a new seed, KN selection.
 * The judges are properties known in advance: a fake run with given lead times (the on-time share is computed by hand),
 * and a leader of the first runs that is worse on a new seed — rigged explicitly in the fake run.
 */
import { describe, it, expect } from 'vitest';
import { hashSeed, mulberry32, type RunResult } from '@ops/core';
import { checkRecheck, checkSlo, knH2, optimize, recheckTop, sloBandOf, sloSharesOf, type Lever, type OptRow, type RunReps } from './optimize.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const W = 1000;
const L = (id: string, cost: number, mean: number): Lever => ({ id, cost, ops: [{ set: 'S.serviceMean', value: mean }] });
const net = (levers: Lever[], extra: Partial<NonNullable<SandboxNet['optimize']>> = {}): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers,
  optimize: { objective: 'leadP95', ...extra },
});
/** a replication: p95 and lead times are given directly */
const rep = (p95: number, leads: number[]): RunResult => ({ leadP95: p95, leadP50: 1, leadTimes: leads, throughput: 0, stations: [] }) as unknown as RunResult;
const leadsWithShare = (share: number, n = 20): number[] => Array.from({ length: n }, (_, i) => (i < Math.round(share * n) ? 5 : 50));

describe('П4.1 SLO «доля в сроке ≥ p»', () => {
  // the variant's serviceMean → (p95, share on time ≤ 10)
  const table: Record<number, { p95: number; share: number }> = { 1: { p95: 30, share: 0.6 }, 0.5: { p95: 10, share: 0.5 }, 0.7: { p95: 12, share: 0.95 } };
  const fake: RunReps = async (n) => {
    const t = table[n.stations[0]!.serviceMean]!;
    return [rep(t.p95, leadsWithShare(t.share)), rep(t.p95, leadsWithShare(t.share))];
  };
  const LEV = [L('дешёвый', 10, 0.5), L('надёжный', 20, 0.7)];

  it('без SLO лучший — «дешёвый»; с SLO он отсечён с причиной числами, лучший — «надёжный»', async () => {
    const free = await optimize(net(LEV, { budget: 25 }), fake, W);
    expect(free.best!.levers).toEqual(['дешёвый']);
    expect(free.cut).toBeUndefined();
    expect(free.rows[0]!.slo).toBeUndefined();
    expect('slo' in free || 'cut' in free).toBe(false);

    const rep1 = await optimize(net(LEV, { budget: 25, slo: { within: 10, share: 0.9 } }), fake, W);
    expect(rep1.best!.levers).toEqual(['надёжный']);
    expect(rep1.notes.join(' ')).not.toMatch(/ни один/);
    expect(rep1.slo).toEqual({ within: 10, share: 0.9 });
    expect(rep1.cut).toEqual([
      { levers: [], reason: 'доля в сроке ≤ 10,00: 60,0% < 90,0% (ДИ 60,0%–60,0%)' },
      { levers: ['дешёвый'], reason: 'доля в сроке ≤ 10,00: 50,0% < 90,0% (ДИ 50,0%–50,0%)' },
    ]);
    const ok = rep1.rows.find((r) => r.levers.join() === 'надёжный')!;
    expect(ok.slo).toEqual({ share: 0.95, lo: 0.95, hi: 0.95, ok: true });
  });

  it('флаг поверх файла (ctx.slo) действует так же, как net.optimize.slo', async () => {
    const r = await optimize(net(LEV, { budget: 25 }), fake, W, { slo: { within: 10, share: 0.9 } });
    expect(r.best!.levers).toEqual(['надёжный']);
  });

  it('ровно p — годен (≥), чуть меньше — отсечён', async () => {
    const r = await optimize(net(LEV, { budget: 25, slo: { within: 10, share: 0.95 } }), fake, W);
    expect(r.best!.levers).toEqual(['надёжный']);
    const r2 = await optimize(net(LEV, { budget: 25, slo: { within: 10, share: 0.951 } }), fake, W);
    expect(r2.best).toBeUndefined();
    expect(r2.notes.join(' ')).toMatch(/ни один вариант в бюджете не держит SLO/);
  });

  it('вне бюджета не выбирается и при годном SLO', async () => {
    const r = await optimize(net(LEV, { budget: 15, slo: { within: 10, share: 0.9 } }), fake, W);
    expect(r.best).toBeUndefined();
  });

  it('доля — среди завершённых; срок включительно; нет времён прохода — громкий отказ', () => {
    expect(sloSharesOf([rep(1, [10, 10.0001, 3, 20])], { within: 10, share: 0.5 })).toEqual([0.5]);
    expect(sloSharesOf([rep(1, [])], { within: 10, share: 0.5 })).toEqual([0]);
    expect(() => sloSharesOf([{ leadP95: 1 } as unknown as RunResult], { within: 10, share: 0.5 })).toThrow(/leadTimes/);
    const b = sloBandOf([0.8, 0.9, 1], { within: 1, share: 0.9 });
    expect(b.share).toBeCloseTo(0.9, 12);
    expect(b.hi).toBe(1); // the CI does not exceed 100%
    expect(b.lo).toBeGreaterThan(0.6);
  });

  it('Б-83 (решение владельца 22.11.2026): «на грани» — порог внутри ДИ; ключ только при true; выбор по среднему прежний', async () => {
    const slo = { within: 1, share: 0.9 };
    const edge = sloBandOf([0.8, 0.9, 1], slo);
    expect(edge.edge).toBe(true);
    expect(edge.ok).toBe(true); // feasibility is by the mean, as before
    const under = sloBandOf([0.85, 0.88, 0.91], slo);
    expect(under.edge).toBe(true);
    expect(under.ok).toBe(false);
    expect('edge' in sloBandOf([0.97, 0.98, 0.99], slo)).toBe(false); // the CI is entirely above the threshold
    expect('edge' in sloBandOf([0.5, 0.52, 0.51], slo)).toBe(false); // entirely below
    expect('edge' in sloBandOf([0.9], slo)).toBe(false); // a single replication — no CI
    expect('edge' in sloBandOf([0.89, 0.9, 0.91], { within: 1, share: 0.95 })).toBe(false); // hi < threshold
    // the note in words covers only variants WITHIN BUDGET that are on the edge; without noise there is no note
    const noisy: RunReps = async (n) => {
      const m = n.stations[0]!.serviceMean;
      const sh = m === 1 ? [0.5, 0.5] : [0.85, 0.95]; // the baseline misses, both levers are on the 90% edge
      return sh.map((x) => rep(10, leadsWithShare(x)));
    };
    const LEV3 = [L('надёжный', 20, 0.7), L('дорогой', 100, 0.6)];
    const r = await optimize(net(LEV3, { budget: 25, slo: { within: 10, share: 0.9 } }), noisy, W);
    expect(r.rows.find((x) => x.levers.join() === 'дорогой')!.slo!.edge).toBe(true);
    const note = r.notes.filter((n) => n.startsWith('на грани SLO'));
    expect(note).toHaveLength(1);
    expect(note[0]).toMatch(/надёжный/);
    expect(note[0]).not.toMatch(/дорогой/);
    const calm = await optimize(net(LEV, { budget: 25, slo: { within: 10, share: 0.9 } }), fake, W);
    expect(calm.notes.some((n) => n.startsWith('на грани SLO'))).toBe(false);
  });

  it('SLO без перепроверки: полей recheck/final нет', async () => {
    const r = await optimize(net(LEV, { budget: 25, slo: { within: 10, share: 0.9 } }), fake, W);
    expect(r.recheck).toBeUndefined();
    expect(r.final).toBeUndefined();
  });

  it('разбор: битое SLO и перепроверка названы и отброшены', () => {
    const w: string[] = [];
    expect(checkSlo({ within: 0, share: 0.9 }, 's', w)).toBeUndefined();
    expect(checkSlo({ within: 5, share: 1.2 }, 's', w)).toBeUndefined();
    expect(checkSlo({ within: 5, share: 0 }, 's', w)).toBeUndefined();
    expect(checkSlo('x', 's', w)).toBeUndefined();
    expect(checkSlo({ within: 5, share: 1 }, 's', w)).toEqual({ within: 5, share: 1 });
    expect(w).toHaveLength(4);
    const w2: string[] = [];
    expect(checkRecheck({ top: 0 }, 'r', w2)).toBeUndefined();
    expect(checkRecheck({ top: 2, R: 1 }, 'r', w2)).toBeUndefined();
    expect(checkRecheck({ top: 2, R: 10, maxR: 5 }, 'r', w2)).toBeUndefined();
    expect(checkRecheck({ top: 2, confidence: 1 }, 'r', w2)).toBeUndefined();
    expect(checkRecheck({ top: 2, indifference: 0 }, 'r', w2)).toBeUndefined();
    expect(checkRecheck({ top: 2, R: 4, maxR: 16, confidence: 0.9, indifference: 0.5 }, 'r', w2)).toEqual({ top: 2, R: 4, maxR: 16, confidence: 0.9, indifference: 0.5 });
    expect(w2).toHaveLength(5);
  });
});

/**
 * The "lucky leader" scene: on the seed of the first runs "удача" (lucky) = 9 against "надёжный" (reliable) = 10 (lucky leads); on the new re-check
 * seed lucky ≈ 11, reliable ≈ 10. The re-check noise is a deterministic sawtooth over the replication number.
 */
describe('П4.2 перепроверка лучших', () => {
  const calls: Array<{ mean: number; seed?: number; R?: number }> = [];
  const fake: RunReps = async (n, opts) => {
    const m = n.stations[0]!.serviceMean;
    calls.push({ mean: m, ...(opts !== undefined ? { seed: opts.seed, R: opts.replications } : {}) });
    const R = opts?.replications ?? 3;
    // first runs: baseline 20, lucky 9, reliable 10, both (the last edit is reliable) 10
    const screen: Record<number, number> = { 1: 20, 0.5: 9, 0.7: 10 };
    const truth: Record<number, number> = { 1: 20, 0.5: 11, 0.7: 10 };
    return Array.from({ length: R }, (_, r) => {
      const noise = opts === undefined ? 0 : ((r % 5) - 2) * 0.1; // −0.2…+0.2, common to all variants (CRN)
      const v = (opts === undefined ? screen[m]! : truth[m]!) + noise;
      // share on time: baseline 50%; lucky 95% on the first runs and 80% on the new seed; reliable 95%
      return rep(v, leadsWithShare(m === 1 ? 0.5 : m === 0.5 ? (opts === undefined ? 0.95 : 0.8) : 0.95));
    });
  };
  const LEV = [L('удача', 10, 0.5), L('надёжный', 20, 0.7)];

  it('лидер первых прогонов хуже на перепроверке — итог меняется и это названо', async () => {
    calls.length = 0;
    const r = await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7 });
    expect(r.best!.levers).toEqual(['удача']); // the existing field — the leader of the first runs, untouched
    expect(r.final!.levers).toEqual(['надёжный']);
    expect(r.recheck!.changed).toBe(true);
    expect(r.recheck!.verdict).toBe('по первым прогонам (R=3) лучшим был «удача» (9,00), после перепроверки на новом сиде — «надёжный» (10,00 против 11,00 у «удача», R=10)');
    // candidates — the 2 best feasible ones, on ONE new seed, R = max(10, 2·3)
    const re = calls.filter((c) => c.seed !== undefined);
    expect(new Set(re.map((c) => c.seed)).size).toBe(1);
    expect(re[0]!.seed).not.toBe(7);
    expect(re.every((c) => c.R === 10)).toBe(true);
    expect(r.recheck!.candidates.map((c) => c.levers)).toEqual([['удача'], ['надёжный']]);
    expect(r.recheck!.candidates[0]!.screening.mean).toBe(9);
  });

  it('лидер подтверждён — changed=false, фраза «подтвердила»', async () => {
    const r = await optimize(net([L('надёжный', 20, 0.7), L('дорогой', 30, 1)], { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7 });
    expect(r.final!.levers).toEqual(['надёжный']);
    expect(r.recheck!.changed).toBe(false);
    expect(r.recheck!.verdict).toMatch(/^перепроверка на новом сиде \(R=10\) подтвердила «надёжный»/);
  });

  it('top=1: перепроверяется только лидер; R перепроверки из настроек', async () => {
    calls.length = 0;
    const r = await optimize(net(LEV, { budget: 25, recheck: { top: 1, R: 4, maxR: 4 } }), fake, W, { seed: 7 });
    expect(r.recheck!.candidates).toHaveLength(1);
    expect(calls.filter((c) => c.seed !== undefined).map((c) => c.R)).toEqual([4]);
    expect(r.final!.levers).toEqual(['удача']);
  });

  it('SLO на перепроверке: кандидат, не держащий срок на новом сиде, выбывает с причиной', async () => {
    // top=1: only the leader "lucky" is re-checked; on the new seed 80% < 90% — eliminated, no result
    const r = await optimize(net(LEV, { budget: 25, recheck: { top: 1 } }), fake, W, { seed: 7, slo: { within: 10, share: 0.9 } });
    expect(r.best!.levers).toEqual(['удача']); // it held the SLO on the first runs (95%)
    expect(r.cut!.map((c) => c.levers)).toEqual([[]]); // the baseline at 50% was cut already on the first runs
    expect(r.recheck!.candidates[0]!.out).toBe('SLO на перепроверке: доля в сроке ≤ 10,00: 80,0% < 90,0% (ДИ 80,0%–80,0%)');
    expect(r.recheck!.rounds[0]!.out).toEqual([{ levers: ['удача'], reason: r.recheck!.candidates[0]!.out }]);
    expect(r.final).toBeUndefined();
    expect(r.recheck!.guaranteed).toBe(false);
    expect(r.recheck!.guarantee).toBe('итога нет');
    expect(r.recheck!.verdict).toBe('после перепроверки ни один кандидат не годен — итога нет');
    // top=2: "lucky" is eliminated by the SLO, the result is "reliable"
    const r2 = await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7, slo: { within: 10, share: 0.9 } });
    expect(r2.final!.levers).toEqual(['надёжный']);
    expect(r2.final!.slo!.ok).toBe(true);
    // threshold 0.79: "lucky" holds on the new seed as well — the result is decided by the objective
    const r3 = await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7, slo: { within: 10, share: 0.79 } });
    expect(r3.recheck!.candidates[0]!.out).toMatch(/^KN: хуже «надёжный»/); // by the objective, not the SLO
    expect(r3.final!.levers).toEqual(['надёжный']);
  });

  it('годных нет — перепроверять нечего, итога нет', async () => {
    const r = await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7, slo: { within: 10, share: 0.99 } });
    expect(r.recheck!.candidates).toHaveLength(0);
    expect(r.final).toBeUndefined();
    expect(r.recheck!.verdict).toBe('перепроверять нечего: годных вариантов нет');
  });

  it('CRN: шум общий у всех — разность без дисперсии, KN разделяет на первой пачке с гарантией', async () => {
    const r = await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7 });
    expect(r.recheck!.rounds).toHaveLength(1);
    expect(r.recheck!.guaranteed).toBe(true);
    expect(r.recheck!.rounds[0]!.out).toEqual([{ levers: ['удача'], reason: 'KN: хуже «надёжный» — 11,00 > 10,00 + допуск 0,00 (R=10)' }]);
    expect(r.recheck!.guarantee).toMatch(/^отбор KN: лучший с уверенностью 95,0%, если он лучше остальных хотя бы на δ = 0,20/); // δ = 1% of the baseline 20
  });

  it('тот же сид — тот же отчёт бит-в-бит; другой сид — другой сид перепроверки', async () => {
    const a = JSON.stringify(await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7 }));
    const b = JSON.stringify(await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 7 }));
    expect(a).toBe(b);
    const c = await optimize(net(LEV, { budget: 25, recheck: { top: 2 } }), fake, W, { seed: 8 });
    expect(c.recheck!.seed).not.toBe(JSON.parse(a).recheck.seed);
  });
});

/**
 * KN directly (`recheckTop`): a candidate has a true mean μ and its own noise σ (uniform, deterministic in
 * seed, variant and replication number — different variants are noisy independently, without common random numbers).
 */
describe('П4.3 отбор KN', () => {
  const row = (id: string, cost: number, mean: number): OptRow => ({ levers: [id], cost, mean, lo: mean, hi: mean, deltaPct: 0, pareto: true, inBudget: true });
  const noisy = (truth: Record<string, number>, sigma: number, calls: Array<{ id: string; R: number }>) => async (ids: string[], R: number, seed: number) => {
    calls.push({ id: ids[0]!, R });
    return { xs: Array.from({ length: R }, (_, r) => truth[ids[0]!]! + sigma * Math.sqrt(12) * (mulberry32(hashSeed(seed, ids[0]!, r))() - 0.5)) };
  };
  const env = (values: Parameters<typeof recheckTop>[3]['values']) => ({ seed: 11, screenR: 3, baseMean: 20, slo: undefined, values });

  it('h² по формуле KN: α = 0,05, k = 2, n0 = 10 → 6,013', () => {
    expect(knH2(0.05, 2, 10)).toBeCloseTo(6.0129, 3);
    expect(knH2(0.05, 3, 10)).toBeGreaterThan(knH2(0.05, 2, 10)); // more systems — a wider allowance
    expect(knH2(0.01, 2, 10)).toBeGreaterThan(knH2(0.05, 2, 10)); // higher confidence — a wider allowance
  });

  it('далеко (3σ): худший выбывает на первой пачке, гарантия есть', async () => {
    const calls: Array<{ id: string; R: number }> = [];
    const { recheck, final } = await recheckTop([row('a', 1, 9), row('b', 1, 10)], row('a', 1, 9), { top: 2, R: 10, indifference: 0.5 }, env(noisy({ a: 13, b: 10 }, 1, calls)));
    expect(final!.levers).toEqual(['b']);
    expect(recheck.changed).toBe(true);
    expect(recheck.guaranteed).toBe(true);
    expect(recheck.rounds.map((r) => r.R)).toEqual([10]);
    expect(recheck.rounds[0]!.out[0]!.reason).toMatch(/^KN: хуже «b» — 1\d,\d\d > \d+,\d\d \+ допуск \d,\d\d \(R=10\)$/);
    expect(calls).toEqual([{ id: 'a', R: 10 }, { id: 'b', R: 10 }]);
  });

  it('близко (0,6σ): первая пачка не разделяет — добор, выбывший больше не прогоняется', async () => {
    const calls: Array<{ id: string; R: number }> = [];
    const { recheck, final } = await recheckTop([row('a', 1, 9), row('b', 1, 10), row('c', 1, 11)], undefined, { top: 3, R: 10, maxR: 80, indifference: 0.5 }, env(noisy({ a: 10.6, b: 10, c: 14 }, 1, calls)));
    expect(final!.levers).toEqual(['b']);
    expect(recheck.guaranteed).toBe(true);
    expect(recheck.rounds[0]!.out.map((o) => o.levers)).toEqual([['c']]); // the distant one — eliminated at once
    expect(recheck.rounds.length).toBeGreaterThan(1);
    expect(recheck.rounds.at(-1)!.out.map((o) => o.levers)).toEqual([['a']]);
    expect(calls.filter((c) => c.id === 'c')).toEqual([{ id: 'c', R: 10 }]);
    expect(calls.filter((c) => c.id === 'b').map((c) => c.R)).toEqual(recheck.rounds.map((r) => r.R));
    expect(recheck.rounds.map((r) => r.R)).toEqual([10, 20, 40, 80].slice(0, recheck.rounds.length));
  });

  it('неразличимы (равные μ, δ мала): добор до потолка, гарантии нет — сказано; итог по среднему', async () => {
    const calls: Array<{ id: string; R: number }> = [];
    const { recheck, final } = await recheckTop([row('a', 1, 9), row('b', 1, 10)], row('a', 1, 9), { top: 2, R: 10, maxR: 40, indifference: 0.01 }, env(noisy({ a: 10, b: 10 }, 1, calls)));
    expect(recheck.rounds.map((r) => r.R)).toEqual([10, 20, 40]);
    expect(recheck.guaranteed).toBe(false);
    expect(recheck.guarantee).toBe('уверенность 95,0% не достигнута к R=40: 2 кандидатов не разделились — итог по среднему; нужно больше повторов (maxR) или шире δ');
    const a = recheck.candidates[0]!, b = recheck.candidates[1]!;
    expect(final!.levers).toEqual(a.mean <= b.mean ? ['a'] : ['b']);
    expect(recheck.replications).toBe(2 * 40); // top-up runs only the new replications (not 2·(10 + 20 + 40))
    // the cap is not a multiple of the doubling — the last batch is exactly maxR
    const capped = await recheckTop([row('a', 1, 9), row('b', 1, 10)], undefined, { top: 2, R: 10, maxR: 30, indifference: 0.01 }, env(noisy({ a: 10, b: 10 }, 1, [])));
    expect(capped.recheck.rounds.map((r) => r.R)).toEqual([10, 20, 30]);
  });

  it('Б-82: добор KN гоняет только новые повторы (с номера from), числа те же, что у пачки с нуля', async () => {
    const truth: Record<string, number> = { a: 10, b: 10 };
    const val = (seed: number, id: string, r: number) => truth[id]! + Math.sqrt(12) * (mulberry32(hashSeed(seed, id, r))() - 0.5);
    const asked: Array<{ id: string; R: number; from: number }> = [];
    // a run that understands from: only replications from…R−1
    const incremental = async (ids: string[], R: number, seed: number, from: number) => {
      asked.push({ id: ids[0]!, R, from });
      return { xs: Array.from({ length: R - from }, (_, k) => val(seed, ids[0]!, from + k)) };
    };
    // a run without from support: a batch from scratch
    const full = async (ids: string[], R: number, seed: number) => ({ xs: Array.from({ length: R }, (_, r) => val(seed, ids[0]!, r)) });
    const args = [[row('a', 1, 9), row('b', 1, 10)], row('a', 1, 9), { top: 2, R: 10, maxR: 40, indifference: 0.01 }] as const;
    const inc = await recheckTop(args[0], args[1], args[2], env(incremental));
    const ful = await recheckTop(args[0], args[1], args[2], env(full));
    expect(inc.recheck.rounds.map((r) => r.R)).toEqual([10, 20, 40]);
    expect(asked.filter((c) => c.id === 'a')).toEqual([{ id: 'a', R: 10, from: 0 }, { id: 'a', R: 20, from: 10 }, { id: 'a', R: 40, from: 20 }]);
    expect(inc.recheck.replications).toBe(80); // not 2·(10 + 20 + 40) = 140
    expect(JSON.stringify(inc)).toBe(JSON.stringify(ful)); // bit-for-bit: means, CIs, elimination, result
    // the run returned a different number of new replications than requested for the top-up — a loud refusal
    const shortAfter = async (ids: string[], R: number, seed: number, from: number) => ({ xs: Array.from({ length: from === 0 ? R : R - from - 1 }, (_, k) => val(seed, ids[0]!, from + k)) });
    // SLO shares accumulate the same way: a candidate's share is over all 40 replications, not the last batch
    const shareOf = (seed: number, id: string, r: number) => (r < 20 ? 0.9 : 0.5) + 0 * val(seed, id, r);
    const withShares = async (ids: string[], R: number, seed: number, from: number) => ({
      xs: Array.from({ length: R - from }, (_, k) => val(seed, ids[0]!, from + k)),
      shares: Array.from({ length: R - from }, (_, k) => shareOf(seed, ids[0]!, from + k)),
    });
    const sl = await recheckTop(args[0], args[1], args[2], { ...env(withShares), slo: { within: 1, share: 0.6 } });
    expect(sl.recheck.rounds.map((r) => r.R)).toEqual([10, 20, 40]);
    expect(sl.recheck.candidates.map((c) => c.slo!.share)).toEqual([0.7, 0.7]); // (20·0,9 + 20·0,5) / 40
    await expect(recheckTop(args[0], args[1], args[2], env(shortAfter))).rejects.toThrow(/просили 10 повторов, получено 9 \(добор повторов 10…19\)/);
  });

  it('прогон вернул не столько повторов, сколько просили — громкий отказ', async () => {
    const short = async (_ids: string[], R: number) => ({ xs: Array.from({ length: R - 1 }, () => 1) });
    await expect(recheckTop([row('a', 1, 9)], undefined, { top: 1, R: 5 }, env(short))).rejects.toThrow(/просили 5 повторов, получено 4/);
  });

  it('точное равенство: треугольник закрыт, гарантия есть (в пределах δ), итог — дешевле', async () => {
    const same = async (_ids: string[], R: number) => ({ xs: Array.from({ length: R }, (_, r) => 10 + (r % 3)) });
    const { recheck, final } = await recheckTop([row('дорогой', 50, 9), row('дешёвый', 10, 9)], undefined, { top: 2, R: 10 }, env(same));
    expect(recheck.rounds).toHaveLength(1);
    expect(recheck.guaranteed).toBe(true);
    expect(final!.levers).toEqual(['дешёвый']);
  });

  it('по умолчанию: R0 = max(10, 2·R первых прогонов), maxR = 4·R0, уверенность 0,95, δ = 1% |базы|', async () => {
    const { recheck } = await recheckTop([row('a', 1, 9)], undefined, { top: 1 }, { ...env(noisy({ a: 1 }, 1, [])), screenR: 7, baseMean: -50 });
    expect([recheck.R0, recheck.maxR, recheck.confidence, recheck.indifference]).toEqual([14, 56, 0.95, 0.5]);
    expect(recheck.guarantee).toBe('кандидат один — отбирать не из чего; перепроверены только его числа');
    const z = await recheckTop([row('a', 1, 9)], undefined, { top: 1 }, { ...env(noisy({ a: 1 }, 1, [])), screenR: 2, baseMean: 0 });
    expect([z.recheck.R0, z.recheck.indifference]).toEqual([10, 1e-9]);
  });
});
