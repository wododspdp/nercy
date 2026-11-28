/**
 * Sensitivity: mark priority in the tornado, verdict flip over ranges,
 * input uncertainty, "holds" and "what to measure". Numbers come only from the engine; same seed — same bytes.
 */
import { describe, it, expect } from 'vitest';
import { replicate } from '@ops/core';
import { planTornado, runTornado, isWeakMark, type TornadoReport, type TornadoEntry, type SensParam } from './sensitivity.js';
import { scenarioReport } from './scenarios.js';
import { SANDBOX_SINK, toNetworkCfg, type SandboxNet } from './sandbox.js';
import { withParam } from './param-marks.js';
import {
  verdictFlips, inputSpread, applyEdge, compareRobustness, modelRobustness, triangular, quantile, numWord,
  SOURCE_WEIGHT, HOLD_REL, UNMARKED_WHY, VERDICT_SAMPLES, robustnessLines, type FlipReport, type FlipCheck,
} from './robustness.js';

const ROLE = [{ kind: 'observation' as const, role: 'мастер' }];
const two = (params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.8, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  ...(params ? { params } : {}),
});
const allMeasured = (): NonNullable<SandboxNet['params']> => ({
  'source.lambda': { tag: 'measured', sources: ROLE }, 'source.cv': { tag: 'measured', sources: ROLE },
  'S1.serviceMean': { tag: 'measured', sources: ROLE }, 'S1.serviceCv': { tag: 'measured', sources: ROLE }, 'S1.servers': { tag: 'measured', sources: ROLE },
  'S2.serviceMean': { tag: 'measured', sources: ROLE }, 'S2.serviceCv': { tag: 'measured', sources: ROLE }, 'S2.servers': { tag: 'measured', sources: ROLE },
});
const plan1 = (net: SandboxNet, markPriority: boolean): string[] =>
  planTornado(net, { seed: 1, R: 2, warmup: 10, horizon: 100, metric: 'leadMean', maxParams: 1, markPriority }).params.map((p) => p.id);

describe('П3 шаг 3.1: торнадо — приоритет меток «условно» / «эксперт»', () => {
  it('под лимит 1 остаётся «условное» число, а не первое по списку «замер»; без флага — прежний порядок', () => {
    const n = two({ ...allMeasured(), 'S2.serviceCv': { tag: 'assumed' } });
    expect(plan1(n, false)).toEqual(['SRC.lambda']);
    expect(plan1(n, true)).toEqual(['S2.cv']);
  });
  it('«не задано» и число без метки — тоже слабые; «замер» с источником «аналитика» (эксперт) — слабый', () => {
    expect(plan1(two({ ...allMeasured(), 'S2.serviceCv': { tag: 'gap' } }), true)).toEqual(['S2.cv']);
    const { 'S2.serviceCv': _drop, ...rest } = allMeasured();
    expect(plan1(two(rest), true)).toEqual(['S2.cv']);
    expect(plan1(two({ ...allMeasured(), 'S2.serviceCv': { tag: 'measured', sources: [{ kind: 'analytics', role: 'эксперт' }] } }), true)).toEqual(['S2.cv']);
  });
  it('все «замер» — порядок как без флага', () => {
    expect(plan1(two(allMeasured()), true)).toEqual(plan1(two(allMeasured()), false));
  });
});

/*
 * The flip scene: the baseline is one fast worker (τ = 1), the variant is two slow ones (τ = 1.7). At low flow the variant
 * is WORSE (the work itself takes longer), at high flow it is BETTER (the baseline drowns in the queue). The flow is an assumption with the range 0.2…0.9.
 */
const mm = (servers: number, tau: number, params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.3, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: tau, serviceCv: 1, servers, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(params ? { params } : {}),
});
const LAMBDA = { 'source.lambda': { tag: 'assumed' as const, lo: 0.2, hi: 0.9 } };
const FCFG = { seed: 5, R: 8, warmup: 300, horizon: 4000, metric: 'leadMean' as const };
const specsOf = (params?: SandboxNet['params']) => [
  { id: 'v0', label: 'как есть', net: mm(1, 1, params), baseline: true },
  { id: 'v1', label: 'два медленных', net: mm(2, 1.7, params) },
];

describe('П3 шаг 3.2: переворот вердикта по вилкам меток', () => {
  it('вилка потока, на верхнем краю которой «хуже» становится «лучше», — переворот найден, порог внутри вилки', () => {
    const rep = verdictFlips(specsOf(LAMBDA), FCFG);
    expect(rep.checks).toHaveLength(1);
    const c = rep.checks[0]!;
    expect(c.nominal.verdict).toBe('worse');
    expect(c.edges.map((e) => [e.side, e.verdict])).toEqual([['lo', 'worse'], ['hi', 'better']]);
    expect(c.flips).toBe(true);
    expect(c.threshold!.side).toBe('hi');
    // the threshold lies between the number and the bound; "holds" is closer to the number than "flips"
    expect(c.threshold!.holdsUpTo).toBeGreaterThanOrEqual(0.3);
    expect(c.threshold!.flipsAt).toBeLessThanOrEqual(0.9);
    expect(c.threshold!.holdsUpTo).toBeLessThan(c.threshold!.flipsAt);
    expect(c.threshold!.flipsAt - c.threshold!.holdsUpTo).toBeLessThanOrEqual((0.9 - 0.3) / 16 + 1e-12);
    expect(c.fragility).toBeGreaterThan(0);
    expect(c.fragility).toBeLessThan(1);
    // the verdict at the threshold is the same engine: a direct run at "holds" and at "flips" confirms it
    const r = compareRobustness(specsOf(LAMBDA)[0]!.net, rep);
    expect(r.holds).toBe(false);
    expect(r.text).toContain('Вывод держится, если source.lambda ≤');
    expect(r.text).toContain('измерить первым: source.lambda');
    expect(r.measureFirst[0]!.flips).toBe(true);
  }, 120_000);

  it('без вилок — «вывод держится», проверять нечего; слабое число без вилки названо', () => {
    const rep = verdictFlips(specsOf({ 'source.lambda': { tag: 'assumed' } }), FCFG);
    expect(rep.checks).toEqual([]);
    const r = compareRobustness(specsOf({ 'source.lambda': { tag: 'assumed' } })[0]!.net, rep);
    expect(r.holds).toBe(true);
    expect(r.text.startsWith('Вывод держится')).toBe(true);
    // numbers with no mark at all are named too, after the marked ones
    expect(r.notChecked.map((x) => x.path)).toEqual(['source.lambda', 'S1.servers', 'S1.serviceCv', 'S1.serviceMean', 'source.cv']);
  }, 60_000);

  it('узкая вилка, которая вердикт не меняет, — держится; тот же сид — те же байты', () => {
    const P = { 'source.lambda': { tag: 'assumed' as const, lo: 0.25, hi: 0.35 } };
    const a = verdictFlips(specsOf(P), FCFG);
    expect(a.checks[0]!.flips).toBe(false);
    expect(a.checks[0]!.threshold).toBeNull();
    expect(compareRobustness(specsOf(P)[0]!.net, a).holds).toBe(true);
    expect(JSON.stringify(verdictFlips(specsOf(P), FCFG))).toBe(JSON.stringify(a));
  }, 120_000);

  it('ревью п.9: переворот — по вердикту С ПОРОГОМ (тем, что печатает compare): «не существенно» ↔ «хуже» на краю вилки', () => {
    // the variant is worse by +43 % (λ=0.25) … +36 % (λ=0.3, the number) … +28 % (λ=0.35); statistically "worse" everywhere — holds without a threshold
    const P = { 'source.lambda': { tag: 'assumed' as const, lo: 0.25, hi: 0.35 } };
    const hi40 = verdictFlips(specsOf(P), { ...FCFG, minEffectPct: 40 });
    const c = hi40.checks[0]!;
    expect(c.nominal.verdict).toBe('immaterial');
    expect(c.edges.map((e) => [e.side, e.verdict])).toEqual([['lo', 'worse'], ['hi', 'immaterial']]);
    expect(c.flips).toBe(true);
    expect(c.threshold).toMatchObject({ side: 'lo', verdictBeyond: 'worse' });
    // bisection uses the same verdict with a threshold: 40 % is crossed near λ = 0.27 (run: 0.275 / 0.272)
    expect(c.threshold!.holdsUpTo).toBeGreaterThan(0.26);
    expect(c.threshold!.holdsUpTo).toBeLessThan(0.29);
    expect(Math.abs(c.threshold!.holdsUpTo - c.threshold!.flipsAt)).toBeLessThanOrEqual(0.05 / 16 + 1e-12);
    const r = compareRobustness(specsOf(P)[0]!.net, hi40);
    expect(r.holds).toBe(false);
    expect(r.holdsIf[0]).toMatch(/^«два медленных: не существенно» держится, если source\.lambda ≥ .* — «хуже»/);
    // threshold below the shift at the number: "worse" at the number, "not material" at the upper bound (+28 %)
    const c30 = verdictFlips(specsOf(P), { ...FCFG, minEffectPct: 30 }).checks[0]!;
    expect(c30.nominal.verdict).toBe('worse');
    expect(c30.edges.map((e) => [e.side, e.verdict])).toEqual([['lo', 'worse'], ['hi', 'immaterial']]);
    expect(c30.threshold).toMatchObject({ side: 'hi', verdictBeyond: 'immaterial' });
    expect(c30.threshold!.holdsUpTo).toBeGreaterThan(0.31);
    expect(c30.threshold!.holdsUpTo).toBeLessThan(0.345);
    // without a threshold — the previous statistical verdict (lock above: holds)
    expect(verdictFlips(specsOf(P), FCFG).checks[0]!.flips).toBe(false);
  }, 180_000);

  it('вариант, двинувший число сам, получает допущение относительно и это сказано', () => {
    const P = { 'S1.serviceMean': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 } };
    const rep = verdictFlips(specsOf(P), { ...FCFG, R: 3, horizon: 1500 });
    expect(rep.checks[0]!.relative).toBe(true);
  }, 60_000);

  it('лимит чисел: лишние названы, слабые проверяются первыми', () => {
    const P = {
      'source.lambda': { tag: 'measured' as const, sources: ROLE, lo: 0.28, hi: 0.32 },
      'S1.serviceCv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
    };
    const rep = verdictFlips(specsOf(P), { ...FCFG, R: 3, horizon: 1500, maxParams: 1 });
    expect(rep.checks.map((c) => c.path)).toEqual(['S1.serviceCv']);
    expect(rep.notChecked.map((x) => x.path)).toEqual(['source.lambda']);
  }, 60_000);
});

describe('П3 шаг 3.3: неопределённость входа — вложенный Монте-Карло', () => {
  const ICFG = { seed: 7, R: 4, warmup: 300, horizon: 4000, metric: 'leadMean' as const, samples: 12 };
  it('без вилок — null и причина', () => {
    const r = inputSpread(mm(1, 1, { 'source.lambda': { tag: 'assumed' } }), ICFG);
    expect(r.spread).toBeNull();
    expect(r.why).toContain('нет вилок');
  });
  it('вилка потока у насыщения: вход несимметричен (вверх дальше), внутри итогов краёв; случайность — отдельно', () => {
    const n = mm(1, 1, { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.8 } });
    const { spread: s } = inputSpread({ ...n, source: { ...n.source, lambda: 0.5 } }, ICFG);
    expect(s).not.toBeNull();
    expect(s!.params).toEqual(['source.lambda']);
    expect(s!.perSample).toHaveLength(12);
    expect(s!.fromInput.hi).toBeGreaterThan(s!.fromInput.lo);
    expect(s!.fromInput.hi - s!.base).toBeGreaterThan(s!.base - s!.fromInput.lo);
    const edge = (lam: number): number => {
      const reps = replicate(toNetworkCfg(withParam({ ...n, source: { ...n.source, lambda: 0.5 } }, 'source.lambda', lam)), { seed: 7, R: 4, warmup: 300, horizon: 4000 });
      return reps.reduce((a, r) => a + r.leadMean, 0) / reps.length;
    };
    expect(s!.fromInput.lo).toBeGreaterThanOrEqual(edge(0.2) * 0.98);
    expect(s!.fromInput.hi).toBeLessThanOrEqual(edge(0.8) * 1.02);
    expect(s!.fromNoise.sd).toBeGreaterThan(0);
    expect(s!.fromNoise.hi - s!.fromNoise.lo).toBeCloseTo(2 * 1.6448536269514722 * s!.fromNoise.sd, 9);
    expect(s!.inputShare).toBeGreaterThan(0);
    expect(s!.inputShare).toBeLessThan(1);
    expect(JSON.stringify(inputSpread({ ...n, source: { ...n.source, lambda: 0.5 } }, ICFG).spread)).toBe(JSON.stringify(s));
  }, 120_000);
  it('треугольное и квантиль — по формуле', () => {
    expect(triangular(0, 1, 2, 4)).toBe(1);
    expect(triangular(1 / 3, 1, 2, 4)).toBeCloseTo(2, 12);
    expect(triangular(0.999999999, 1, 2, 4)).toBeCloseTo(4, 3);
    // a mode outside the range is clamped to the bound (4): all mass on the left, F(c) = 1
    expect(triangular(0.5, 1, 9, 4)).toBeCloseTo(1 + Math.sqrt(0.5 * 3 * 3), 12);
    expect(triangular(0.5, 2, 2, 2)).toBe(2);
    expect(quantile([3, 1, 2, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.05)).toBeCloseTo(1.2, 12);
    expect(numWord(0.1 + 0.2)).toBe('0.3');
  });
});

describe('П3 шаг 3.4: «что измерить» — по ценности информации', () => {
  const chk = (path: string, source: FlipCheck['source'], flips: boolean, fragility: number | null, edgeDiff: number): FlipCheck => ({
    path, variantId: 'v1', variantLabel: 'B', source, base: 1, lo: 0.5, hi: 2,
    nominal: { verdict: 'better', diff: -1 },
    edges: [{ side: 'hi', value: 2, verdict: flips ? 'worse' : 'better', diff: edgeDiff, flips }],
    flips, threshold: flips ? { side: 'hi', holdsUpTo: 1.4, flipsAt: 1.5, verdictBeyond: 'worse' } : null, fragility,
  });
  it('сравнение: переворот первым (хрупче — раньше), дальше размах × вес источника, путь — на равных', () => {
    const rep: FlipReport = {
      metric: 'leadMean', R: 3, seed: 1, notChecked: [],
      checks: [
        chk('D', 'assumed', false, null, 0), // Δ 1 × 1
        chk('C', 'measurement', false, null, 2), // Δ 3 × 0,25
        chk('B', 'assumed', false, null, 2), // Δ 3 × 1
        chk('A2', 'assumed', true, 0.8, 1),
        chk('A1', 'measurement', true, 0.3, 1),
        chk('E', 'interview', false, null, 0), // Δ 1 × 0,75
        chk('F', 'expert', false, null, 0), // Δ 1 × 1 — на равных с D, путь раньше
      ],
    };
    const r = compareRobustness(two(), rep);
    expect(r.measureFirst.map((x) => x.path)).toEqual(['A1', 'A2', 'B', 'D', 'F', 'C', 'E']);
    expect(r.holds).toBe(false);
    expect(r.holdsIf).toHaveLength(2);
    expect(SOURCE_WEIGHT.measurement).toBeLessThan(SOURCE_WEIGHT.interview);
    expect(SOURCE_WEIGHT.interview).toBeLessThan(SOURCE_WEIGHT.assumed);
  });

  const entry = (id: string, kind: SensParam['kind'], nodeId: string, swing: number, significant: boolean, range?: { lo: number; hi: number }, y?: [number, number]): TornadoEntry => ({
    param: { id, label: id, kind, nodeId, value: 1 }, relDown: -0.1, relUp: 0.1, yDown: y?.[0] ?? 10 - swing / 2, yUp: y?.[1] ?? 10 + swing / 2,
    elasticity: 1, elasticitySe: 0.1, significant, oneSided: false, rounded: false, crnGain: 1, swing,
    ...(range !== undefined ? { range: { ...range, tag: 'assumed' as const } } : {}),
  });
  const tor = (entries: TornadoEntry[]): TornadoReport => ({
    metric: 'leadMean', metricLabel: 'среднее время в системе', shift: 0.1, seed: 1, R: 2, warmup: 0, horizon: 1, baseMean: 10, baseSe: 0.1,
    basePerRep: [], baseReps: [], entries, blocked: [], dropped: [], runs: 0, events: 0,
  });
  it('модель: вилки — проверены, размах сверх 10 % — «не держится»; список — размах × вес; незначимое без вилки не идёт', () => {
    const net = two({ ...allMeasured(), 'S1.serviceMean': { tag: 'assumed', lo: 0.3, hi: 0.7 } });
    const r = modelRobustness(net, tor([
      entry('S1.tau', 'tau', 'S1', 4, true, { lo: 0.3, hi: 0.7 }, [8, 12]),
      entry('S2.tau', 'tau', 'S2', 6, true),
      entry('S2.cv', 'cv', 'S2', 5, false),
    ]), null);
    expect(r.checked).toEqual(['S1.serviceMean']);
    expect(r.holds).toBe(false); // 20 % > 10 %
    expect(r.measureFirst.map((x) => x.path)).toEqual(['S1.serviceMean', 'S2.serviceMean']); // 4×1 > 6×0,25
    expect(r.text).toContain('Вывод не держится');
    const ok = modelRobustness(net, tor([entry('S1.tau', 'tau', 'S1', 1, true, { lo: 0.3, hi: 0.7 }, [9.5, 10.5])]), null);
    expect(ok.holds).toBe(true);
    expect(HOLD_REL).toBe(0.1);
    expect(ok.text.startsWith('Вывод держится')).toBe(true);
  });
  it('модель без вилок — «вывод держится», слабые без вилки названы', () => {
    const r = modelRobustness(two(), tor([entry('S2.tau', 'tau', 'S2', 6, true)]), null);
    expect(r.holds).toBe(true);
    expect(r.text.startsWith('Вывод держится')).toBe(true);
    expect(r.checked).toEqual([]);
  });
  it('Б-45: число вовсе без метки попадает в «Не проверено» — по размаху торнадо; подтверждённое замером — нет', () => {
    const { 'S2.serviceCv': _a, 'S1.servers': _b, ...rest } = allMeasured();
    const net = two(rest);
    // unmarked: S2.serviceCv (span 9) and S1.servers (span 2) — the one that moves the result more comes first
    const r = modelRobustness(net, tor([entry('S1.c', 'servers', 'S1', 2, true), entry('S2.cv', 'cv', 'S2', 9, true)]), null);
    // first the marked numbers (as before), then the unmarked
    expect(r.notChecked.slice(-2)).toEqual([{ path: 'S2.serviceCv', why: UNMARKED_WHY, unmarked: true }, { path: 'S1.servers', why: UNMARKED_WHY, unmarked: true }]);
    expect(r.notChecked.slice(0, -2).every((x) => x.why !== UNMARKED_WHY && x.unmarked === undefined)).toBe(true);
    // in the report lines — a separate line, not inside the "also not checked: N" line (that one counts only marked numbers)
    const lines = robustnessLines(r).holds;
    expect(lines).toContain('Не проверено — 2 числа без метки (откуда — не сказано, вилки нет): S2.serviceCv, S1.servers (сильнее двигают итог — первыми).');
    expect(lines).toContain(`И ещё не проверено: ${r.notChecked.length - 2 - 3}.`);
    // every number has a mark — no "unmarked" lines
    expect(modelRobustness(two(allMeasured()), tor([]), null).notChecked.filter((x) => x.why === UNMARKED_WHY)).toEqual([]);
    // comparison — the same list (without a tornado the order is by path)
    const c = compareRobustness(net, { metric: 'leadMean', R: 3, seed: 1, notChecked: [], checks: [] });
    expect(c.notChecked.filter((x) => x.why === UNMARKED_WHY).map((x) => x.path)).toEqual(['S1.servers', 'S2.serviceCv']);
    // a number from the log (measured, `provenance`) without a mark is confirmed and not named; one not from the log is named
    const est = (value: number, lo: number, hi: number) => ({ value, ci: { lo, hi }, n: 120 });
    const logged: SandboxNet = {
      source: { lambda: 2.4, cv: 1, route: 'S1' },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1.2, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      provenance: {
        kind: 'log-import', records: 240, window: { from: 0, to: 100 }, assumptions: [], diagnoses: [],
        stations: [{ id: 'S1', logNode: 'S1', records: 240, lambda: { ...est(2.4, 2.1, 2.75), window: 100, windowGiven: false }, serviceMean: est(1, 0.9, 1.1), serviceCv: est(1.2, 1, 1.45) }],
      },
    };
    expect(compareRobustness(logged, { metric: 'leadMean', R: 3, seed: 1, notChecked: [], checks: [] }).notChecked.map((x) => x.path)).toEqual(['S1.servers', 'source.cv']);
    // the time unit is not a process number: it is not named even without a mark
    expect(compareRobustness({ ...two(allMeasured()), costs: { unitsPerWeek: 40 } }, { metric: 'leadMean', R: 3, seed: 1, notChecked: [], checks: [] }).notChecked.map((x) => x.path)).not.toContain('costs.unitsPerWeek');
  });
  it('живое торнадо по вилкам → тот же сид, те же байты', () => {
    const net = two({ 'S2.serviceMean': { tag: 'assumed', lo: 0.4, hi: 0.7 } });
    const cfg = { seed: 3, R: 3, warmup: 100, horizon: 1500, metric: 'leadMean' as const, useRanges: true, markPriority: true };
    const a = modelRobustness(net, runTornado(net, cfg), null);
    const b = modelRobustness(net, runTornado(net, cfg), null);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.checked).toEqual(['S2.serviceMean']);
  }, 60_000);
});

/*
 * Combinations of assumptions. Flow 0.25…0.5 and arrival variability 0.5…2 — each at its bound keeps the verdict "worse", but together
 * (more jobs and a burstier arrival) the baseline drowns in the queue and the variant is "better". Flow 0.25…0.6 flips already on its own.
 */
describe('Б-41: пары краёв и доля наборов входа, где вердикт держится', () => {
  const PAIR = { 'source.lambda': { tag: 'assumed' as const, lo: 0.25, hi: 0.5 }, 'source.cv': { tag: 'assumed' as const, lo: 0.5, hi: 2 } };
  it('пара краёв переворачивает, хотя каждое по одному — нет; угол подтверждён прямым прогоном', () => {
    const specs = specsOf(PAIR);
    const rep = verdictFlips(specs, FCFG);
    expect(rep.checks.map((c) => [c.path, c.flips])).toEqual([['source.cv', false], ['source.lambda', false]]);
    expect(rep.pairs!.checked).toBe(1);
    expect(rep.pairs!.flips).toHaveLength(1);
    const f = rep.pairs!.flips[0]!;
    expect(f).toMatchObject({ paths: ['source.cv', 'source.lambda'], values: [2, 0.5], nominal: 'worse', verdict: 'better', variantLabel: 'два медленных' });
    // a direct run of the corner — same engine, same replications
    const corner = specs.map((s) => ({ ...s, net: withParam(withParam(s.net, 'source.cv', 2), 'source.lambda', 0.5) }));
    const direct = scenarioReport(corner, { seed: FCFG.seed, R: rep.R, warmup: FCFG.warmup, horizon: FCFG.horizon, metric: 'leadMean' });
    expect(direct.rows[1]!.verdict).toBe('better');
    expect(direct.rows[1]!.diff).toBe(f.diff);
    const r = compareRobustness(specs[0]!.net, rep);
    // one at a time — holds (the meaning of holds is unchanged), together — does not
    expect(r.holds).toBe(true);
    expect(r.jointHolds).toBe(false);
    expect(r.headline.startsWith('Вывод держится по одному, в сочетании — нет: ')).toBe(true);
    expect(r.pairFlips).toEqual([f]);
    expect(r.headline).toContain('два края вместе переворачивают: source.cv = 2 и source.lambda = 0.5 → «два медленных: лучше»');
    expect(r.holdsIf.some((h) => h.startsWith('«два медленных: хуже» не держится, если вместе source.cv = 2 и source.lambda = 0.5'))).toBe(true);
    expect(r.measureFirst.find((m) => m.path === 'source.lambda')!.why).toContain('вместе с source.cv на краю — «лучше»');
    // without combinations — one at a time, as before: the checks are the same bytes
    const solo = verdictFlips(specs, { ...FCFG, joint: false });
    expect(solo.pairs).toBeUndefined();
    expect(solo.input).toBeUndefined();
    expect(JSON.stringify(solo.checks)).toBe(JSON.stringify(rep.checks));
    expect(compareRobustness(specs[0]!.net, solo).jointHolds).toBeUndefined();
  }, 120_000);

  it('все вилки сразу: доля наборов входа с прежним вердиктом; тот же сид — те же байты', () => {
    const P = { 'source.lambda': { tag: 'assumed' as const, lo: 0.25, hi: 0.6 }, 'source.cv': { tag: 'assumed' as const, lo: 0.5, hi: 2 } };
    const rep = verdictFlips(specsOf(P), FCFG);
    const v = rep.input!.byVariant[0]!;
    // the flow flips on its own too — it does not go into pairs (a pair needs "holds on its own" — only cv qualifies, so no pairs)
    expect(rep.checks.find((c) => c.path === 'source.lambda')!.flips).toBe(true);
    expect(rep.pairs).toEqual({ checked: 0, flips: [] });
    expect(rep.input!.samples).toBe(VERDICT_SAMPLES);
    expect(rep.input!.params).toEqual(['source.cv', 'source.lambda']);
    expect(v).toMatchObject({ variantId: 'v1', nominal: 'worse', samples: 16, valid: 16, held: 14, verdicts: { worse: 14, indistinguishable: 2 } });
    expect(v.share).toBe(14 / 16);
    const r = compareRobustness(specsOf(P)[0]!.net, rep);
    expect(r.verdictShare).toEqual(rep.input!.byVariant);
    expect(r.headline).toContain('все вилки сразу (16 наборов входа): «два медленных: хуже» держится в 14 из 16');
    expect(r.jointHolds).toBe(false);
    expect(JSON.stringify(verdictFlips(specsOf(P), FCFG))).toBe(JSON.stringify(rep));
    // as many sample sets as requested
    expect(verdictFlips(specsOf(P), { ...FCFG, samples: 4 }).input!.byVariant[0]!.valid).toBe(4);
  }, 120_000);

  it('jointHolds — каждое из трёх условий: по одному, парами, во всех наборах', () => {
    const net = specsOf(PAIR)[0]!.net;
    const ok1: FlipCheck = {
      path: 'source.cv', variantId: 'v1', variantLabel: 'B', source: 'assumed', base: 1, lo: 0.5, hi: 2, nominal: { verdict: 'worse', diff: 1 },
      edges: [{ side: 'hi', value: 2, verdict: 'worse', diff: 0.5, flips: false }], flips: false, threshold: null, fragility: null,
    };
    const flip1: FlipCheck = { ...ok1, edges: [{ side: 'hi', value: 2, verdict: 'better', diff: -0.5, flips: true }], flips: true, threshold: { side: 'hi', holdsUpTo: 1.5, flipsAt: 1.6, verdictBeyond: 'better' }, fragility: 0.5 };
    const share = (held: number) => ({ samples: 16, params: ['source.cv'], method: '', byVariant: [{ variantId: 'v1', variantLabel: 'B', nominal: 'worse' as const, samples: 16, valid: 16, held, share: held / 16, verdicts: {} }] });
    const pf = { paths: ['source.cv', 'source.lambda'] as [string, string], values: [2, 0.5] as [number, number], variantId: 'v1', variantLabel: 'B', nominal: 'worse' as const, verdict: 'better' as const, diff: -1 };
    const rep = (checks: FlipCheck[], flips: typeof pf[], held: number): FlipReport => ({ metric: 'leadMean', R: 3, seed: 1, notChecked: [], checks, pairs: { checked: 1, flips }, input: share(held) });
    expect(compareRobustness(net, rep([ok1], [], 16)).jointHolds).toBe(true);
    expect(compareRobustness(net, rep([flip1], [], 16)).jointHolds).toBe(false);
    expect(compareRobustness(net, rep([ok1], [pf], 16)).jointHolds).toBe(false);
    expect(compareRobustness(net, rep([ok1], [], 15)).jointHolds).toBe(false);
  });

  it('ревью слияния U1 (L1): holds && !jointHolds — итог первым словом «по одному держится, в сочетании — нет»', () => {
    const net = specsOf(PAIR)[0]!.net;
    const ok1: FlipCheck = {
      path: 'source.cv', variantId: 'v1', variantLabel: 'B', source: 'assumed', base: 1, lo: 0.5, hi: 2, nominal: { verdict: 'worse', diff: 1 },
      edges: [{ side: 'hi', value: 2, verdict: 'worse', diff: 0.5, flips: false }], flips: false, threshold: null, fragility: null,
    };
    const flip1: FlipCheck = { ...ok1, edges: [{ side: 'hi', value: 2, verdict: 'better', diff: -0.5, flips: true }], flips: true, threshold: { side: 'hi', holdsUpTo: 1.5, flipsAt: 1.6, verdictBeyond: 'better' }, fragility: 0.5 };
    const share = (valid: number, held: number) => ({ samples: 16, params: ['source.cv'], method: '', byVariant: [{ variantId: 'v1', variantLabel: 'B', nominal: 'worse' as const, samples: 16, valid, held, share: valid > 0 ? held / valid : 0, verdicts: {} }] });
    const pf = { paths: ['source.cv', 'source.lambda'] as [string, string], values: [2, 0.5] as [number, number], variantId: 'v1', variantLabel: 'B', nominal: 'worse' as const, verdict: 'better' as const, diff: -1 };
    const rep = (checks: FlipCheck[], flips: typeof pf[], valid: number, held: number): FlipReport => ({ metric: 'leadMean', R: 3, seed: 1, notChecked: [], checks, pairs: { checked: 1, flips }, input: share(valid, held) });
    const NO = /^Вывод держится по одному, в сочетании — нет: каждое допущение в пределах своей вилки вердикт не меняет \(source\.cv\), а вместе — меняют; /;
    // a pair of bounds flips
    expect(compareRobustness(net, rep([ok1], [pf], 16, 16)).headline).toMatch(NO);
    // in all sample sets — not always
    const r = compareRobustness(net, rep([ok1], [], 16, 15));
    expect(r.headline).toMatch(NO);
    expect(r.headline).toContain('держится в 15 из 16');
    expect(r.text.startsWith('Вывод держится по одному, в сочетании — нет')).toBe(true);
    // sample sets were not computed — not "no" but "not checked"
    expect(compareRobustness(net, rep([ok1], [], 0, 0)).headline).toMatch(/^Вывод держится по одному, в сочетании — не проверено: /);
    // holds in combination too — the previous text; does not hold one at a time — the previous "holds if"
    expect(compareRobustness(net, rep([ok1], [], 16, 16)).headline).toMatch(/^Вывод держится: каждое допущение/);
    expect(compareRobustness(net, rep([flip1], [pf], 16, 10)).headline).toMatch(/^Вывод держится, если source\.cv ≤ 1\.5/);
    // no single-number bounds were set for any number, yet input sample sets were computed and change the verdict — not "assumptions have no ranges"
    expect(compareRobustness(net, rep([], [], 16, 15)).headline).toMatch(/^Вывод держится по одному, в сочетании — нет: каждое допущение в пределах своей вилки вердикт не меняет, а вместе — меняют/);
    // without combinations (joint: false) — the previous text
    const solo: FlipReport = { metric: 'leadMean', R: 3, seed: 1, notChecked: [], checks: [ok1] };
    expect(compareRobustness(net, solo).headline).toMatch(/^Вывод держится: каждое допущение/);
  });

  it('узкие вилки: держится и по одному, и парами, и во всех наборах — jointHolds; без вилок — сочетаний нет', () => {
    const P = { 'source.lambda': { tag: 'assumed' as const, lo: 0.28, hi: 0.32 }, 'source.cv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 } };
    const rep = verdictFlips(specsOf(P), FCFG);
    const r = compareRobustness(specsOf(P)[0]!.net, rep);
    expect(r.holds).toBe(true);
    expect(r.jointHolds).toBe(true);
    expect(r.headline).toContain('пары краёв (1) вердикт не меняют');
    expect(r.headline).toContain('держится в 16 из 16');
    const none = verdictFlips(specsOf({ 'source.lambda': { tag: 'assumed' } }), FCFG);
    expect(none.pairs).toBeUndefined();
    expect(none.input).toBeUndefined();
  }, 120_000);
});

/* ── locks added for mutants that survived mutation testing ── */
describe('П3: замки по мутациям', () => {
  it('3.1: рычаг без пути метки (буфер) — не слабый', () => {
    expect(isWeakMark(two(), { id: 'S1.buffer', label: 'b', kind: 'buffer', nodeId: 'S1', value: 3 })).toBe(false);
    expect(isWeakMark(two(), { id: 'S1.tau', label: 't', kind: 'tau', nodeId: 'S1', value: 0.5 })).toBe(true);
  });

  const LIGHT = { ...FCFG, R: 3, horizon: 1500 };
  it('3.2: очередь — слабый источник раньше широкой вилки «замер»; на равных — шире раньше', () => {
    const P = {
      'source.lambda': { tag: 'measured' as const, sources: ROLE, lo: 0.1, hi: 0.5 },
      'S1.serviceCv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 },
    };
    expect(verdictFlips(specsOf(P), { ...LIGHT, maxParams: 1 }).checks.map((c) => c.path)).toEqual(['S1.serviceCv']);
    const Q = { 'source.lambda': { tag: 'assumed' as const, lo: 0.1, hi: 0.5 }, 'S1.serviceCv': { tag: 'assumed' as const, lo: 0.9, hi: 1.1 } };
    expect(verdictFlips(specsOf(Q), { ...LIGHT, maxParams: 1 }).checks.map((c) => c.path)).toEqual(['source.lambda']);
  }, 60_000);

  it('3.2: вилка-точка не проверяется; край, совпавший с числом, — не край', () => {
    expect(verdictFlips(specsOf({ 'source.lambda': { tag: 'assumed', lo: 0.5, hi: 0.5 } }), LIGHT).checks).toEqual([]);
    const c = verdictFlips(specsOf({ 'source.lambda': { tag: 'assumed', lo: 0.3, hi: 0.35 } }), LIGHT).checks[0]!;
    expect(c.edges.map((e) => e.side)).toEqual(['hi']);
  }, 60_000);

  it('3.2: порог — на «держится» вердикт прежний, на «переворот» — другой (прямой прогон)', () => {
    const c = verdictFlips(specsOf(LAMBDA), FCFG).checks[0]!;
    const at = (lam: number) => scenarioReport(specsOf(LAMBDA).map((s) => ({ ...s, net: withParam(s.net, 'source.lambda', lam) })), FCFG).rows[1]!.verdict;
    expect(at(c.threshold!.holdsUpTo)).toBe(c.nominal.verdict);
    expect(at(c.threshold!.flipsAt)).not.toBe(c.nominal.verdict);
  }, 120_000);

  it('3.2: вариант, двинувший число, — относительно: ×доля у дробных, +разность у людей', () => {
    const base = mm(1, 1);
    expect(applyEdge(mm(1, 1.7), base, 'S1.serviceMean', 1.1).stations[0]!.serviceMean).toBeCloseTo(1.87, 12);
    expect(applyEdge(mm(2, 1), base, 'S1.servers', 3).stations[0]!.servers).toBe(4);
    expect(applyEdge(mm(1, 1), base, 'S1.serviceMean', 1.1).stations[0]!.serviceMean).toBe(1.1);
  });

  const ICFG = { seed: 7, R: 3, warmup: 100, horizon: 1500, metric: 'leadMean' as const, samples: 8 };
  it('3.3: у людей без целого в вилке — не разыгрывается и назван; квантили 5–95 %', () => {
    const r = inputSpread(mm(1, 1, { 'S1.servers': { tag: 'assumed', lo: 1.2, hi: 1.8 } }), ICFG);
    expect(r.spread).toBeNull();
    expect(r.notUsed.map((x) => x.path)).toEqual(['S1.servers']);
    const s = inputSpread(mm(1, 1, { 'source.lambda': { tag: 'assumed', lo: 0.2, hi: 0.6 } }), ICFG).spread!;
    expect(s.fromInput.lo).toBe(quantile(s.perSample, 0.05));
    expect(s.fromInput.hi).toBe(quantile(s.perSample, 0.95));
  }, 60_000);

  const e0 = (id: string, swing: number, significant: boolean, range?: { lo: number; hi: number }): TornadoEntry => ({
    param: { id, label: id, kind: 'tau', nodeId: id.split('.')[0]!, value: 0.5 }, relDown: -0.1, relUp: 0.1, yDown: 10 - swing / 2, yUp: 10 + swing / 2,
    elasticity: 1, elasticitySe: 0.1, significant, oneSided: false, rounded: false, crnGain: 1, swing,
    ...(range !== undefined ? { range: { ...range, tag: 'assumed' as const } } : {}),
  });
  const t0 = (entries: TornadoEntry[]): TornadoReport => ({
    metric: 'leadMean', metricLabel: 'среднее время в системе', shift: 0.1, seed: 1, R: 2, warmup: 0, horizon: 1, baseMean: 10, baseSe: 0.1,
    basePerRep: [], baseReps: [], entries, blocked: [], dropped: [], runs: 0, events: 0,
  });
  it('3.4: незначимое число С вилкой — в списке; разброс входа сверх 10 % — «не держится», текст это говорит', () => {
    const r = modelRobustness(two(), t0([e0('S1.tau', 0.5, false, { lo: 0.45, hi: 0.55 })]), null);
    expect(r.measureFirst.map((x) => x.path)).toEqual(['S1.serviceMean']);
    const w = modelRobustness(two(), t0([]), {
      metric: 'leadMean', metricLabel: 'x', samples: 8, R: 2, seed: 1, params: ['source.lambda'], base: 10, baseSe: 0.1,
      fromInput: { lo: 9, hi: 14, sd: 1 }, fromNoise: { lo: 9.5, hi: 10.5, sd: 0.3 }, inputShare: 0.9, perSample: [], skipped: 0, method: 'm',
    });
    expect(w.holds).toBe(false);
    expect(w.text.startsWith('Вывод не держится')).toBe(true);
  });
});
