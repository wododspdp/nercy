/**
 * Б-46: выжившие мутанты П3 (переворот вердикта и вложенный Монте-Карло), для которых сцены на движке не нашлось.
 * Здесь движок для сравнения подменён: `scenarioReport` отдаёт вердикт как функцию числа на краю — края и бисекция
 * становятся детерминированными, и каждая ветка логики `verdictFlips` проверяется прямо. Для `inputSpread` числа,
 * которые ставятся в модель, записываются (`withParam` — настоящий, только с журналом), и форма розыгрыша видна на
 * сотнях наборов, а не на 8–16.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import type { PairVerdict, ScenarioReport, ScenarioSpec } from './scenarios.js';

const h = vi.hoisted(() => ({
  path: '' as string,
  verdictAt: (_v: number): string => 'indistinguishable',
  calls: [] as number[],
  set: [] as Array<{ path: string; v: number }>,
}));

vi.mock('./scenarios.js', async (orig) => {
  const real = await orig<typeof import('./scenarios.js')>();
  const marks = await import('./param-marks.js');
  return {
    ...real,
    scenarioReport: (ss: readonly ScenarioSpec[]): ScenarioReport => {
      const v = marks.paramValue(ss[0]!.net, h.path)!;
      h.calls.push(v);
      return { rows: ss.map((s, k) => ({ id: s.id, label: s.label, mean: 0, diff: k === 0 ? NaN : 0, ciLo: 0, ciHi: 0, verdict: (k === 0 ? 'not-run' : h.verdictAt(v)) as PairVerdict, lossShare: 0, replicationsNeeded: null })) } as unknown as ScenarioReport;
    },
  };
});

vi.mock('./param-marks.js', async (orig) => {
  const real = await orig<typeof import('./param-marks.js')>();
  return {
    ...real,
    withParam: (net: SandboxNet, path: string, v: number): SandboxNet => { h.set.push({ path, v }); return real.withParam(net, path, v); },
  };
});

const { verdictFlips, inputSpread } = await import('./robustness.js');

const net = (servers: number, tau: number, params: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params,
});
const CFG = { seed: 1, R: 2, warmup: 0, horizon: 10, metric: 'leadMean' as const };
const specs = (n: SandboxNet): ScenarioSpec[] => [
  { id: 'base', label: 'база', net: n, baseline: true },
  { id: 'v', label: 'вариант', net: n },
];

beforeEach(() => { h.calls = []; h.set = []; });

describe('Б-46: переворот вердикта — ветки, которые на движке не воспроизвелись', () => {
  const TAU = { 'S1.serviceMean': { tag: 'assumed' as const, lo: 0.5, hi: 2 } };

  it('край «не посчитано» — не переворот (первый конъюнкт `counted`)', () => {
    h.path = 'S1.serviceMean';
    h.verdictAt = (v) => (v > 1.5 ? 'not-run' : 'worse');
    const c = verdictFlips(specs(net(1, 1, TAU)), CFG).checks[0]!;
    expect(c.nominal.verdict).toBe('worse');
    expect(c.edges.map((e) => [e.side, e.verdict, e.flips])).toEqual([['lo', 'worse', false], ['hi', 'not-run', false]]);
    expect([c.flips, c.threshold, c.fragility]).toEqual([false, null, null]);
  });

  it('номинал «не посчитан» — края не переворот (второй конъюнкт `counted`)', () => {
    h.path = 'S1.serviceMean';
    h.verdictAt = (v) => (v === 1 ? 'not-run' : 'better');
    const c = verdictFlips(specs(net(1, 1, TAU)), CFG).checks[0]!;
    expect(c.nominal.verdict).toBe('not-run');
    expect(c.edges.every((e) => e.verdict === 'better' && !e.flips)).toBe(true);
    expect(c.flips).toBe(false);
  });

  it('бисекция у людей — только целые: порог 6 → 7, а не 6,5', () => {
    h.path = 'S1.servers';
    h.verdictAt = (v) => (v >= 7 ? 'better' : 'worse');
    const c = verdictFlips(specs(net(2, 1, { 'S1.servers': { tag: 'assumed', lo: 2, hi: 10 } })), CFG).checks[0]!;
    expect(c.threshold).toEqual({ side: 'hi', holdsUpTo: 6, flipsAt: 7, verdictBeyond: 'better' });
    expect(h.calls.every((v) => Number.isInteger(v))).toBe(true);
  });

  // переворот на ОБОИХ краях: хрупкость — у ближнего (в долях пути до края); оба порядка, чтобы «первый»/«последний» не прошли
  for (const [label, lo, hi, side] of [['нижний хрупче', 0.95, 1.2, 'lo'], ['верхний хрупче', 0.6, 1.05, 'hi']] as const) {
    it(`переворот на обоих краях, ${label} — порог и хрупкость от него`, () => {
      h.path = 'S1.serviceMean';
      h.verdictAt = (v) => (v < lo || v > hi ? 'better' : 'worse');
      const c = verdictFlips(specs(net(1, 1, TAU)), CFG).checks[0]!;
      expect(c.edges.map((e) => e.flips)).toEqual([true, true]);
      expect(c.threshold!.side).toBe(side);
      const fLo = (1 - c.threshold!.holdsUpTo) / 0.5;
      const fHi = (c.threshold!.holdsUpTo - 1) / 1;
      expect(c.fragility).toBeCloseTo(side === 'lo' ? fLo : fHi, 12);
      expect(c.fragility!).toBeLessThan(0.25);
    });
  }
});

describe('Б-46: вход разыгрывается ТРЕУГОЛЬНЫМ (мин / вероятное / макс), а не равномерным', () => {
  it('вероятное у нижнего края: ¾ наборов ниже середины вилки, среднее — (мин+вероятное+макс)/3', () => {
    const P = { 'S1.serviceMean': { tag: 'assumed' as const, lo: 0.5, hi: 1.5 } };
    const r = inputSpread(net(1, 0.6, P), { seed: 3, R: 1, warmup: 0, horizon: 5, metric: 'leadMean', samples: 400 });
    expect(r.spread).not.toBeNull();
    const vs = h.set.filter((x) => x.path === 'S1.serviceMean').map((x) => x.v);
    expect(vs.length).toBe(400);
    expect(vs.every((v) => v >= 0.5 && v <= 1.5)).toBe(true);
    // треугольное (0,5; 0,6; 1,5): P(v < 1) = 1 − 0,25/0,9 ≈ 0,72; равномерное — 0,5
    const below = vs.filter((v) => v < 1).length / vs.length;
    expect(below).toBeGreaterThan(0.64);
    const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
    expect(Math.abs(mean - (0.5 + 0.6 + 1.5) / 3)).toBeLessThan(0.04); // равномерное дало бы 1,0
  }, 60_000);
});
