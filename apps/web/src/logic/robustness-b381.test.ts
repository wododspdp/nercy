/**
 * The verdict flip computes range edges (and "as is" for them) on a smaller number of replications
 * (`FLIP_EDGE_R`, or `edgeR`), not on the R of the main comparison. Numbers at the edges are exactly `scenarioReport` on those replications
 * (the first replications of the main run: seeds by index); the output states how many replications the edges used.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { scenarioReport } from './scenarios.js';
import { withParam } from './param-marks.js';
import { compareRobustness, FLIP_EDGE_R, verdictFlips } from './robustness.js';

const mm = (servers: number, tau: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  params: { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.9 } },
});
const specs = [
  { id: 'v0', label: 'как есть', net: mm(1, 1), baseline: true },
  { id: 'v1', label: 'два медленных', net: mm(2, 1.7) },
];
const CFG = { seed: 5, warmup: 100, horizon: 1200, metric: 'leadMean' as const };
const at = (lam: number, R: number) => scenarioReport(specs.map((s) => ({ ...s, net: withParam(s.net, 'source.lambda', lam) })), { ...CFG, R });

describe('Б-381: края вилок — на меньшем числе повторов', () => {
  it('edgeR: края и «как есть» — scenarioReport ровно на edgeR повторах; R отчёта = edgeR, fullR = R', () => {
    const rep = verdictFlips(specs, { ...CFG, R: 12, edgeR: 4 });
    expect(rep.R).toBe(4);
    expect(rep.fullR).toBe(12);
    const c = rep.checks[0]!;
    const nom = scenarioReport(specs, { ...CFG, R: 4 }).rows[1]!;
    expect(c.nominal).toEqual({ verdict: nom.verdict, diff: nom.diff });
    expect(c.edges.map((e) => e.diff)).toEqual([at(0.2, 4).rows[1]!.diff, at(0.9, 4).rows[1]!.diff]);
    // on the full R the difference is another — the edges are not on 12 replications
    expect(at(0.9, 12).rows[1]!.diff).not.toBe(c.edges[1]!.diff);
    const r = compareRobustness(specs[0]!.net, rep);
    expect(r.headline).toMatch(/ \(края вилок — по 4 повторов из 12 основного сравнения: проверка грубее, «как есть» для краёв — на тех же 4\)$/);
    expect(r.text.startsWith(r.headline + '; ')).toBe(true);
  }, 120_000);
  it('по умолчанию — FLIP_EDGE_R (30); R меньше — края на R, оговорки нет', () => {
    expect(FLIP_EDGE_R).toBe(30);
    const big = verdictFlips(specs, { ...CFG, horizon: 300, R: 31, maxParams: 1 });
    expect([big.R, big.fullR]).toEqual([30, 31]);
    expect(big.checks[0]!.nominal.diff).toBe(scenarioReport(specs, { ...CFG, horizon: 300, R: 30 }).rows[1]!.diff);
    const small = verdictFlips(specs, { ...CFG, R: 5, edgeR: 9 });
    expect([small.R, small.fullR]).toEqual([5, 5]);
    expect(compareRobustness(specs[0]!.net, small).headline).not.toContain('края вилок — по');
  }, 120_000);
  it('нечего проверять (вилок нет) — оговорки о повторах нет', () => {
    const plain = specs.map((s) => ({ ...s, net: { ...s.net, params: {} } }));
    const rep = verdictFlips(plain, { ...CFG, R: 12, edgeR: 4 });
    expect(compareRobustness(plain[0]!.net, rep).headline).not.toContain('края вилок — по');
  }, 120_000);
  it('ревью волны 2: «как есть» на edgeR дал другой вердикт, чем на R, — края на полном R, одна строка об этом', () => {
    // the real producer: scenarioReport on 3 and on 12 replications (two with τ = 1.2 against one with τ = 1)
    const close = [specs[0]!, { id: 'v1', label: 'два чуть медленнее', net: mm(2, 1.2) }];
    expect(scenarioReport(close, { ...CFG, R: 3 }).rows[1]!.verdict).toBe('indistinguishable');
    const main = scenarioReport(close, { ...CFG, R: 12 });
    expect(main.rows[1]!.verdict).toBe('better');
    for (const rep of [verdictFlips(close, { ...CFG, R: 12, edgeR: 3 }), verdictFlips(close, { ...CFG, R: 12, edgeR: 3, main })]) {
      expect([rep.R, rep.fullR, rep.edgeMismatchR]).toEqual([12, 12, 3]);
      const c = rep.checks[0]!;
      expect(c.nominal).toEqual({ verdict: 'better', diff: main.rows[1]!.diff });
      const atC = (lam: number) => scenarioReport(close.map((s) => ({ ...s, net: withParam(s.net, 'source.lambda', lam) })), { ...CFG, R: 12 }).rows[1]!.diff;
      expect(c.edges.map((e) => e.diff)).toEqual([atC(0.2), atC(0.9)]);
      const r = compareRobustness(close[0]!.net, rep);
      expect(r.headline).toMatch(/ \(края проверены на всех 12 повторах: на 3 повторах вывод «как есть» другой\)$/);
      expect(r.headline).not.toContain('края вилок — по');
    }
  }, 300_000);
  it('ревью волны 2: вердикт «как есть» совпал — края на edgeR, поля о несовпадении нет; main не меняет чисел', () => {
    const main = scenarioReport(specs, { ...CFG, R: 12 });
    const a = verdictFlips(specs, { ...CFG, R: 12, edgeR: 4 });
    const b = verdictFlips(specs, { ...CFG, R: 12, edgeR: 4, main });
    expect(a.edgeMismatchR).toBeUndefined();
    expect(b).toEqual(a);
    expect(compareRobustness(specs[0]!.net, a).headline).not.toContain('края проверены на всех');
  }, 300_000);
});
