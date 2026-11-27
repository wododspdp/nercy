/**
 * HOLDING AN ASSET ACROSS A PATH SEGMENT (a step's `keep` / `release`). Verified against known answers.
 *
 *  - Erlang B is insensitive to the shape of the holding time: the place is taken at A (buffer 0 — no place means
 *    refusal), held through a TRANSIT (lognormal, cv 1.5) and released at C. Refusal share = B(c, λ·E[holding]),
 *    occupancy = a·(1 − B). Without holding (the place released at A's exit) there are almost no refusals — the test fails.
 *  - Erlang C: holding ≈ exp(1) through the transit, waiting for a place at A is M/M/c (Wq by the formula).
 *  - leaving the system while holding (without a release step, by abandonment) releases the place: the flow does
 *    not stop, in use ≤ capacity.
 *  - pre-run checks: keep ⊄ needs, release without keep, a seize within the segment, a fork while holding,
 *    a finite-buffer step right after the release — rejected with a reason (`heldSpanProblem`).
 *  - empty `keep: []` / `release: []` — the previous run, bit-for-bit.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, heldSpanProblem, type NetworkCfg, type StationCfg } from './index.js';
import { erlangB, mmc } from '@ops/analytic';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const DET = (mean: number) => ({ kind: 'deterministic' as const, mean });

/** SRC → A (takes X, keeps it) → T (transit) → C (releases X) → OUT */
const span = (o: {
  lam: number; c: number; capA?: number; hold: { kind: 'exponential'; mean: number } | { kind: 'lognormal'; mean: number; cv: number };
  keep?: boolean; svcA?: number;
}): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / o.lam), route: 'A' },
    {
      id: 'A', kind: 'station', servers: 200, service: DET(o.svcA ?? 1e-6), needs: ['X'],
      ...(o.keep !== false ? { keep: ['X'] } : {}),
      ...(o.capA !== undefined ? { inputCap: o.capA } : {}),
      out: [{ to: 'T', prob: 1 }],
    },
    { id: 'T', kind: 'transit', time: o.hold, out: [{ to: 'C', prob: 1 }] },
    { id: 'C', kind: 'station', servers: 200, service: DET(1e-6), ...(o.keep !== false ? { release: ['X'] } : {}), out: [{ to: 'OUT', prob: 1 }] },
    { id: 'OUT', kind: 'sink' },
  ],
  assets: [{ id: 'X', capacity: o.c }],
} as NetworkCfg);

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const RUN = { warmup: 2_000, horizon: 82_000 };

describe('U2-П9 (Б-860): удержание на отрезке — эталоны', () => {
  it('Erlang B: место через дорогу (логнормаль cv 1,5) — доля отказов = B(c, λ·E[S]), занятость = a·(1−B)', () => {
    const lam = 2; const c = 5; const meanHold = 2; // a = 4
    const truth = erlangB(lam * meanHold, c);
    const loss: number[] = [];
    const used: number[] = [];
    for (const seed of [1, 2, 3, 4]) {
      const r = simulate(span({ lam, c, capA: 0, svcA: 0.1, hold: { kind: 'lognormal', mean: meanHold - 0.1, cv: 1.5 } }), { ...RUN, seed });
      loss.push(r.dropped / r.arrivals);
      used.push(r.assets![0]!.usedMean);
      expect(r.assets![0]!.usedMax).toBeLessThanOrEqual(c);
      expect(r.deadlock).toBeUndefined();
    }
    expect(Math.abs(mean(loss) - truth) / truth).toBeLessThan(0.04); // B(5,4) = 0,199
    expect(Math.abs(mean(used) - lam * meanHold * (1 - truth)) / (lam * meanHold * (1 - truth))).toBeLessThan(0.03);
  });

  it('🔴 мутация-репро: без удержания (место отдано на выходе A) та же сеть почти не отказывает', () => {
    const r = simulate(span({ lam: 2, c: 5, capA: 0, svcA: 0.1, hold: { kind: 'lognormal', mean: 1.9, cv: 1.5 }, keep: false }), { ...RUN, seed: 1 });
    expect(r.dropped / r.arrivals).toBeLessThan(0.001);
  });

  it('Erlang C: удержание ≈ exp(1) через дорогу — ожидание места на A по формуле M/M/3 (ρ = 0,8)', () => {
    const lam = 2.4; const c = 3;
    const ref = mmc(lam, 1, c).Wq; // 1,079
    const wq: number[] = [];
    for (const seed of [11, 12, 13, 14]) {
      const r = simulate(span({ lam, c, hold: EXP(1) }), { ...RUN, seed });
      wq.push(r.stations.find((s) => s.id === 'A')!.Wq);
      expect(r.assets![0]!.usedMax).toBeLessThanOrEqual(c);
    }
    expect(Math.abs(mean(wq) - ref) / ref).toBeLessThan(0.08);
  });

  it('пустые keep / release — прежний прогон до бита', () => {
    const base = span({ lam: 0.8, c: 2, hold: EXP(1), keep: false });
    const empty = structuredClone(base);
    (empty.nodes[1] as StationCfg).keep = [];
    (empty.nodes[3] as StationCfg).release = [];
    const run = { ...RUN, horizon: 22_000, seed: 5 };
    expect(isDeepStrictEqual(simulate(empty, run), simulate(base, run))).toBe(true);
  });
});

describe('U2-П9 (Б-860): уход с удержанным отдаёт место', () => {
  it('путь без шага отдачи (часть уходит из дороги прямо на выход) — место отдаётся на выходе, поток не встаёт', () => {
    const net = span({ lam: 1, c: 2, hold: EXP(1) });
    (net.nodes[2] as { out: Array<{ to: string; prob: number }> }).out = [{ to: 'C', prob: 0.5 }, { to: 'OUT', prob: 0.5 }];
    const r = simulate(net, { ...RUN, seed: 3 });
    expect(r.throughput / (r.arrivals / r.windowLen)).toBeGreaterThan(0.97);
    expect(r.assets![0]!.usedMax).toBeLessThanOrEqual(2);
    // occupancy = λ·E[holding] (both branches hold for the same transit time) — as if all released at C
    expect(Math.abs(r.assets![0]!.usedMean - 1 * 1) / 1).toBeLessThan(0.1);
  });

  it('ушёл по своему терпению из очереди шага на отрезке — место отдано (держали бы — встали бы навсегда)', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.9), route: 'A' },
        { id: 'A', kind: 'station', servers: 50, service: DET(1e-6), needs: ['X'], keep: ['X'], out: [{ to: 'B', prob: 1 }] },
        // B is slower than the flow: without abandonment the queue would grow without bound; those abandoning must release X
        { id: 'B', kind: 'station', servers: 1, service: EXP(1.5), patience: EXP(2), out: [{ to: 'C', prob: 1 }] },
        { id: 'C', kind: 'station', servers: 50, service: DET(1e-6), release: ['X'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'X', capacity: 6 }],
    } as NetworkCfg;
    const r = simulate(net, { ...RUN, horizon: 42_000, seed: 9 });
    const B = r.stations.find((s) => s.id === 'B')!;
    expect(B.abandoned).toBeGreaterThan(1000);
    // no more places in use than exist, and arrivals do not pile up endlessly: abandoned + served ≈ arrived
    expect(r.assets![0]!.usedMax).toBeLessThanOrEqual(6);
    expect(Math.abs(r.departures + (r.abandoned ?? 0) - r.arrivals) / r.arrivals).toBeLessThan(0.01);
  });
});

describe('U2-П9 (Б-860): шаг отдачи отдаёт место, хотя путь продолжается', () => {
  it('после C (release) — долгая оплата PAY без места: занято = λ·E[удержания], а не до конца пути (Литтл)', () => {
    // λ=1, holding exp(2) through the transit, 50 places (no waiting); after C there is also PAY exp(5) — the place is already free
    const n = span({ lam: 1, c: 50, hold: EXP(2) });
    const c = n.nodes.find((x) => x.id === 'C') as StationCfg;
    c.out = [{ to: 'PAY', prob: 1 }];
    n.nodes.push({ id: 'PAY', kind: 'station', servers: 200, service: EXP(5), out: [{ to: 'OUT', prob: 1 }] } as StationCfg);
    const r = simulate(n, { seed: 9, warmup: 500, horizon: 40_500 });
    expect(Math.abs(r.assets![0]!.usedMean - 2) / 2).toBeLessThan(0.04); // holding until the exit would give ≈ 7
  });
});

describe('U2-П9 (Б-860): проверки до прогона (heldSpanProblem) — отказ с причиной', () => {
  const RUN1 = { seed: 1, warmup: 0, horizon: 10 };
  const throwsWith = (net: NetworkCfg, re: RegExp): void => {
    expect(() => simulate(net, RUN1)).toThrow(re);
    expect(heldSpanProblem(net) ?? '').toMatch(re);
  };
  it('держать можно только взятое на шаге', () => {
    const net = span({ lam: 1, c: 2, hold: EXP(1) });
    (net.nodes[1] as StationCfg).needs = undefined;
    (net.nodes[3] as StationCfg).needs = ['X']; // at least someone needs the asset
    expect(() => simulate(net, RUN1)).toThrow(/держать \(keep\) «X» можно только то, что шаг берёт/);
  });
  it('отдать то, чего никто не держит', () => {
    const net = span({ lam: 1, c: 2, hold: EXP(1) });
    (net.nodes[1] as StationCfg).keep = undefined;
    throwsWith(net, /отдать \(release\) «X» — ни один шаг его не держит/);
  });
  it('шаг на отрезке захватывает ресурс — «держу одно, жду другое»', () => {
    const net = span({ lam: 1, c: 2, hold: EXP(1) });
    (net.nodes[3] as StationCfg).needs = ['Y'];
    net.assets!.push({ id: 'Y', capacity: 1 });
    throwsWith(net, /станция «C» берёт «Y», а заявка уже может держать «X» \(взят на «A»\)/);
  });
  it('петля обратно на шаг захвата с удержанным — тот же отказ (второй раз не взять)', () => {
    const net = span({ lam: 1, c: 2, hold: EXP(1) });
    (net.nodes[2] as { out: Array<{ to: string; prob: number }> }).out = [{ to: 'C', prob: 0.9 }, { to: 'A', prob: 0.1 }];
    throwsWith(net, /станция «A» берёт «X», а заявка уже может держать «X»/);
  });
  it('расщепление, держа ресурс', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'A' },
        { id: 'A', kind: 'station', servers: 2, service: EXP(0.1), needs: ['X'], keep: ['X'], out: [{ to: 'F', prob: 1 }] },
        { id: 'F', kind: 'fork', branches: ['P', 'Q'] },
        { id: 'P', kind: 'station', servers: 2, service: EXP(0.1), out: [{ to: 'J', prob: 1 }] },
        { id: 'Q', kind: 'station', servers: 2, service: EXP(0.1), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'C', prob: 1 }] },
        { id: 'C', kind: 'station', servers: 2, service: EXP(0.1), release: ['X'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'X', capacity: 2 }],
    } as NetworkCfg;
    throwsWith(net, /расщепление «F»: заявка может держать «X»/);
  });
  it('после отдачи — шаг с конечным буфером снова требует отданное', () => {
    const net = span({ lam: 1, c: 2, hold: EXP(1) });
    net.nodes.splice(4, 0, { id: 'D', kind: 'station', servers: 1, service: EXP(0.1), needs: ['X'], inputCap: 0, out: [{ to: 'OUT', prob: 1 }] } as StationCfg);
    (net.nodes[3] as StationCfg).out = [{ to: 'D', prob: 1 }];
    throwsWith(net, /станция «D» \(буфер 0\) сразу после отдачи «X» на «C» снова требует «X»/);
    // with an infinite buffer — legitimate (the item releases and joins the queue)
    delete (net.nodes[4] as StationCfg).inputCap;
    expect(heldSpanProblem(net)).toBeNull();
    expect(simulate(net, { ...RUN, horizon: 12_000, seed: 2 }).deadlock).toBeUndefined();
  });
});

describe('U2-П9 ревью: дыры проверки удержания — отказ до прогона', () => {
  const RUN1 = { seed: 1, warmup: 0, horizon: 10 };
  /** SRC → K (pool, takes and keeps chair) → M → R (releases) → OUT; H — the people's step with a chair (escalation) */
  const pooled = (agent: { reworkShare?: number; escalateShare?: number; escalateTo?: string }, hNeeds = false): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'K' },
      { id: 'K', kind: 'station', servers: 1, staffedBy: 'pool', service: EXP(0.2), needs: ['chair'], keep: ['chair'], out: [{ to: 'M', prob: 1 }] },
      { id: 'M', kind: 'station', servers: 5, service: EXP(0.2), out: [{ to: 'R', prob: 1 }] },
      { id: 'R', kind: 'station', servers: 5, service: EXP(0.2), release: ['chair'], out: [{ to: 'OUT', prob: 1 }] },
      { id: 'H', kind: 'station', servers: 2, service: EXP(0.5), ...(hNeeds ? { needs: ['chair'] } : {}), out: [{ to: 'R', prob: 1 }] },
      { id: 'OUT', kind: 'sink' },
    ],
    resources: [{ id: 'bot', skills: { K: 1 }, agent }],
    assets: [{ id: 'chair', capacity: 2 }],
  } as NetworkCfg);

  it('HIGH-1: переделка агента пула возвращает на шаг захвата — повторный захват держимого', () => {
    const n = pooled({ reworkShare: 0.3 });
    expect(heldSpanProblem(n) ?? '').toMatch(/станция «K» берёт «chair», а заявка уже может держать «chair» \(взят на «K»\)/);
    expect(() => simulate(n, RUN1)).toThrow(/станция «K» берёт «chair»/);
  });
  it('HIGH-1: эскалация агента на шаг с креслом — «держу одно, жду другое»', () => {
    expect(heldSpanProblem(pooled({ escalateShare: 0.2, escalateTo: 'H' }, true)) ?? '').toMatch(/станция «H» берёт «chair»/);
    expect(heldSpanProblem(pooled({ escalateShare: 0.2, escalateTo: 'H' }, false))).toBeNull(); // without a chair at H — legitimate
  });
  it('HIGH-2: дорога-партия без таймаута на отрезке — отказ; с таймаутом — законно', () => {
    const n = span({ lam: 1, c: 2, hold: EXP(1) });
    const t = n.nodes.find((x) => x.id === 'T') as { batch?: { size: number; timeout?: number } };
    t.batch = { size: 3 };
    expect(heldSpanProblem(n) ?? '').toMatch(/дорога «T» собирает партию \(batch\) без таймаута/);
    t.batch = { size: 3, timeout: 0.5 };
    expect(heldSpanProblem(n)).toBeNull();
  });
  it('MED-1: keep и release одного ресурса на одном шаге — отказ', () => {
    const n = span({ lam: 1, c: 2, hold: EXP(1) });
    (n.nodes[1] as StationCfg).release = ['X'];
    expect(heldSpanProblem(n) ?? '').toMatch(/«X» и держится \(keep\), и отдаётся \(release\) на одном шаге/);
  });
  it('MED-2: ловушка после отдачи — и через расщепление', () => {
    const n = span({ lam: 1, c: 2, hold: EXP(1) });
    const c = n.nodes.find((x) => x.id === 'C') as StationCfg;
    c.out = [{ to: 'F', prob: 1 }];
    n.nodes.push(
      { id: 'F', kind: 'fork', branches: ['D', 'E'] },
      { id: 'D', kind: 'station', servers: 1, service: EXP(0.1), needs: ['X'], inputCap: 0, out: [{ to: 'J', prob: 1 }] } as StationCfg,
      { id: 'E', kind: 'station', servers: 1, service: EXP(0.1), out: [{ to: 'J', prob: 1 }] } as StationCfg,
      { id: 'J', kind: 'join', out: [{ to: 'OUT', prob: 1 }] },
    );
    expect(heldSpanProblem(n) ?? '').toMatch(/станция «D» \(буфер 0\) сразу после отдачи «X» на «C»/);
  });
  it('MED-3: одна дорога — начало двух ветвей вложенных fork — отказ движка', () => {
    const n: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: EXP(1), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['T', 'F2'] },
        { id: 'F2', kind: 'fork', branches: ['T', 'S'] },
        { id: 'T', kind: 'transit', time: EXP(1), capacity: 1, out: [{ to: 'J', prob: 1 }] },
        { id: 'S', kind: 'station', servers: 1, service: EXP(0.5), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
    } as NetworkCfg;
    expect(() => simulate(n, RUN1)).toThrow(/дорога «T» — начало двух ветвей \(fork «F» и «F2»\)/);
  });
});
