/**
 * Marks and ranges of numbers: not physics, survive import/export, feed the sweep.
 */
import { describe, it, expect } from 'vitest';
import { setMark, parseParams, withParam, paramValue, sweepPlan, assumedCount } from './param-marks.js';
import { SANDBOX_PRESETS, exportSandbox, importSandbox, toNetworkCfg, hashableNet, type SandboxNet } from './sandbox.js';

const tandem = (): SandboxNet => SANDBOX_PRESETS.find((p) => p.id === 'preset-tandem3')!.make();

describe('У2: метки чисел', () => {
  it('запись, снятие, отказ на чужом пути и перевёрнутой вилке', () => {
    let n = setMark(tandem(), 'S1.serviceMean', { tag: 'assumed', source: 'интервью', lo: 0.5, hi: 2 });
    expect(n.params).toEqual({ 'S1.serviceMean': { tag: 'assumed', source: 'интервью', lo: 0.5, hi: 2 } });
    n = setMark(n, 'S1.serviceMean', undefined);
    expect(n.params).toBeUndefined();
    expect(() => setMark(tandem(), 'S1.label', { tag: 'measured' })).toThrow(/пометить можно/);
    expect(() => setMark(tandem(), 'S1.servers', { tag: 'measured', lo: 3, hi: 1 })).toThrow(/мин 3 больше макс 1/);
  });

  it('метки — не физика: сеть движка и хэш сценария те же', () => {
    const base = tandem();
    const marked = setMark(base, 'S2.servers', { tag: 'interview', lo: 1, hi: 3 });
    expect(JSON.stringify(toNetworkCfg(marked))).toBe(JSON.stringify(toNetworkCfg(base)));
    expect(JSON.stringify(hashableNet(marked, { descriptive: true }))).toBe(JSON.stringify(hashableNet(base, { descriptive: true })));
  });

  it('экспорт → импорт без потерь; битые записи отброшены и названы', () => {
    const marked = setMark(setMark(tandem(), 'S1.serviceMean', { tag: 'measured', lo: 0.9, hi: 1.1 }), 'source.lambda', { tag: 'assumed' });
    const back = importSandbox(exportSandbox(marked));
    expect(back.net.params).toEqual(marked.params);
    expect(back.warnings).toEqual([]);
    const w: string[] = [];
    const p = parseParams({ 'S1.serviceMean': { tag: 'measured' }, 'S1.label': { tag: 'measured' }, 'S2.servers': { tag: 'догадка' }, 'S3.serviceCv': { tag: 'assumed', lo: 2, hi: 1 } }, w);
    expect(Object.keys(p!)).toEqual(['S1.serviceMean']);
    expect(w).toHaveLength(3);
  });

  it('поля файла, которых импорт не знает (meta private reference case), — названы, а не потеряны молча', () => {
    const text = JSON.stringify({ ...JSON.parse(exportSandbox(tandem())), meta: { marks: 'замер' } });
    expect(importSandbox(text).warnings.join(' ')).toMatch(/поля файла не загружены: meta/);
  });

  it('withParam: станция; приборы — целые ≥ 1', () => {
    expect(paramValue(withParam(tandem(), 'S2.serviceMean', 3), 'S2.serviceMean')).toBe(3);
    expect(paramValue(withParam(tandem(), 'S2.servers', 2.6), 'S2.servers')).toBe(3);
    expect(paramValue(withParam(tandem(), 'S2.servers', 0.2), 'S2.servers')).toBe(1);
    expect(paramValue(tandem(), 'S9.serviceMean')).toBeUndefined();
  });

  it('λ при профиле λ(t) — масштаб всего профиля (замер private reference case: иначе перебор λ давал 0)', () => {
    const pw: SandboxNet = { ...tandem(), source: { lambda: 0.5, cv: 1, profile: { kind: 'piecewise', steps: [{ until: 10, rate: 0.2 }, { until: 20, rate: 0.8 }], after: 'repeat' } } };
    const up = withParam(pw, 'source.lambda', 0.55);
    expect(up.source.lambda).toBe(0.55);
    const steps = (up.source.profile as { steps: Array<{ rate: number }> }).steps.map((s) => s.rate);
    expect(steps[0]).toBeCloseTo(0.22, 12);
    expect(steps[1]).toBeCloseTo(0.88, 12);
    const sin: SandboxNet = { ...tandem(), source: { lambda: 1, cv: 1, profile: { kind: 'sinusoid', base: 1, amp: 0.4, period: 24 } } };
    const s2 = withParam(sin, 'source.lambda', 2).source.profile as { base: number; amp: number };
    expect([s2.base, s2.amp]).toEqual([2, 0.8]);
  });

  it('план перебора — только параметры с полной вилкой; «условно» на узле считается', () => {
    let n = setMark(tandem(), 'S1.serviceMean', { tag: 'assumed', lo: 0.5, hi: 1.5 });
    n = setMark(n, 'S2.serviceMean', { tag: 'assumed', lo: 0.5 });
    n = setMark(n, 'S1.serviceCv', { tag: 'assumed' });
    const plan = sweepPlan(n);
    expect(plan.map((p) => p.path)).toEqual(['S1.serviceMean']);
    expect(paramValue(plan[0]!.lo.net, 'S1.serviceMean')).toBe(0.5);
    expect(paramValue(plan[0]!.hi.net, 'S1.serviceMean')).toBe(1.5);
    expect(assumedCount(n, 'S1')).toBe(2);
    expect(assumedCount(n, 'S2')).toBe(1);
  });
});

describe('У2: находки ревью', () => {
  it('метка не меняет planId (хэш плана) — журнал эксперимента не рвётся', () => {
    const base = tandem();
    const marked = setMark(base, 'S1.serviceMean', { tag: 'assumed', lo: 0.5, hi: 2 });
    expect(JSON.stringify(hashableNet(marked))).toBe(JSON.stringify(hashableNet(base)));
  });

  it('границы вилки: λ/τ/приборы > 0, cv ≥ 0, NaN — отказ', () => {
    expect(() => setMark(tandem(), 'source.lambda', { tag: 'measured', lo: -5, hi: 0 })).toThrow(/> 0/);
    expect(() => setMark(tandem(), 'S1.serviceMean', { tag: 'measured', lo: NaN })).toThrow(/нужно число/);
    expect(() => setMark(tandem(), 'S1.serviceCv', { tag: 'measured', lo: 0, hi: 2 })).not.toThrow();
  });

  it('«source.servers» — не путь; источник-секрет и слишком длинный — отказ', () => {
    expect(() => setMark(tandem(), 'source.servers', { tag: 'measured' })).toThrow(/пометить можно/);
    expect(() => setMark(tandem(), 'S1.serviceMean', { tag: 'measured', source: 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8' })).toThrow(/секрет/);
    expect(() => setMark(tandem(), 'S1.serviceMean', { tag: 'measured', source: 'x'.repeat(201) })).toThrow(/200/);
  });

  it('импорт: битая граница названа, а не молча «нет границы»', () => {
    const w: string[] = [];
    const p = parseParams({ 'S1.serviceMean': { tag: 'assumed', lo: 'abc', hi: 2 } }, w);
    expect(p!['S1.serviceMean']).toEqual({ tag: 'assumed', hi: 2 });
    expect(w.join(' ')).toMatch(/lo: "abc" — не годная граница/);
  });
});
