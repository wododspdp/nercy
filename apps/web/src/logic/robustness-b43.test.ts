/**
 * People of a step (`servers`) without a range — the tornado moves them by ±1 person (±10 % rounded to the neighbouring integer:
 * 2 → 1 is −50 %). In "what to measure" such a span is incomparable with ±10 % of fractional numbers and used to come first
 * (workshop: MAKE.servers 2 → 1 — a span of 558 h). Now it is a separate "±1 person" row after the rest.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { runTornado, type TornadoEntry, type TornadoReport } from './sensitivity.js';
import { modelRobustness, numWord, robustnessLines } from './robustness.js';

// S1: 2 craftsmen, utilization 0.8 — with one craftsman the flow exceeds capacity (a huge span); S2 — a time with a range
const net = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 2, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  params: { 'S2.serviceMean': { tag: 'assumed', lo: 0.5, hi: 0.9 } },
});
const CFG = { seed: 3, R: 6, warmup: 100, horizon: 1500, metric: 'leadMean' as const, useRanges: true, markPriority: true };

describe('Б-43: люди без вилки — «±1 человек» отдельно', () => {
  it('строка людей названа ±1 человек, идёт после остальных, в «измерить первым» не попадает', () => {
    const t = runTornado(net(), CFG);
    const r = modelRobustness(net(), t, null);
    const s1 = r.measureFirst.find((m) => m.path === 'S1.servers');
    expect(s1).toBeDefined();
    // the span of people is larger than that of any "±10 %" / range row — it used to come first
    expect(s1!.score).toBeGreaterThan(Math.max(...r.measureFirst.filter((m) => m.path !== 'S1.servers').map((m) => m.score)));
    expect(s1!.personStep).toBe(true);
    expect(s1!.why).toMatch(/^вилки нет: ±1 человек \(1 \/ 2 \/ 3\) двигает итог на [\d.e+]+ × вес источника 1 — это не ±10 %, с остальными не сравнивается$/);
    // people go at the tail of the list, ordered among themselves by span (S1: 2 → 1 drowns; S2: 1 → 2 — smaller)
    const people = r.measureFirst.filter((m) => m.personStep === true).map((m) => m.path);
    expect(people).toEqual(['S1.servers', 'S2.servers']);
    expect(r.measureFirst.slice(-2).map((m) => m.path)).toEqual(people);
    expect(r.measureFirst.length).toBeGreaterThan(2);
    expect(r.text).toMatch(/; измерить первым: [^;]+; отдельно — люди ±1 человек: S1\.servers, S2\.servers$/);
    expect(r.text.split('; отдельно')[0]).not.toContain('.servers');
    const lines = robustnessLines(r).measure;
    expect(lines.slice(0, -1).every((l) => /^\d+\. /.test(l) && !l.includes('.servers'))).toBe(true);
    expect(lines.at(-1)).toMatch(/^Отдельно — люди без вилки, ±1 человек \(с числами выше не сравнивается\): S1\.servers \(условно\) — итог сдвигается на [\d.e+]+; S2\.servers \(условно\) — итог сдвигается на [\d.e+]+\.$/);
    expect(lines.at(-1)).toContain(`S1.servers (условно) — итог сдвигается на ${numWord(s1!.score)}`);
    // fractional numbers without a range — the previous wording
    expect(r.measureFirst.filter((m) => m.lo === null && m.personStep !== true).every((m) => /^вилки нет: чувствительность ±10 %/.test(m.why))).toBe(true);
  }, 120_000);

  it('мало строк: люди не попадают в «измерить первым» и в нумерованный список; размах — без веса источника', () => {
    // the tornado is assembled by hand: one fractional number with a range and two "people" (S1 has the "from interview" mark, weight 0.75)
    const n: SandboxNet = { ...net(), params: { ...net().params, 'S1.servers': { tag: 'interview' } } };
    const entry = (kind: 'tau' | 'servers', nodeId: string, value: number, swing: number, extra: Partial<TornadoEntry> = {}): TornadoEntry => ({
      param: { id: `${nodeId}.${kind}`, label: nodeId, kind, nodeId, value }, relDown: -0.5, relUp: 0.5, yDown: 10, yUp: 10 + swing,
      elasticity: 1, elasticitySe: 0.1, significant: true, oneSided: false, rounded: kind === 'servers', crnGain: 1, swing, ...extra,
    });
    const t = {
      metric: 'leadMean', metricLabel: 'среднее время', shift: 0.1, baseMean: 10, baseReps: [], unusedRanges: [],
      entries: [entry('tau', 'S2', 0.6, 1, { range: { lo: 0.5, hi: 0.9 } as never }), entry('servers', 'S1', 2, 400), entry('servers', 'S2', 1, 8)],
    } as unknown as TornadoReport;
    const r = modelRobustness(n, t, null);
    expect(r.measureFirst.map((m) => m.path)).toEqual(['S2.serviceMean', 'S1.servers', 'S2.servers']);
    expect(r.text).toMatch(/; измерить первым: S2\.serviceMean; отдельно — люди ±1 человек: S1\.servers, S2\.servers$/);
    const lines = robustnessLines(r).measure;
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^1\. S2\.serviceMean /);
    expect(lines[1]).toBe('Отдельно — люди без вилки, ±1 человек (с числами выше не сравнивается): S1.servers (интервью) — итог сдвигается на 400; S2.servers (условно) — итог сдвигается на 8.');
    expect(r.measureFirst[1]!.why).toBe('вилки нет: ±1 человек (1 / 2 / 3) двигает итог на 400 × вес источника 0.75 — это не ±10 %, с остальными не сравнивается');
  });
});
