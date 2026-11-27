/**
 * Marks on transition shares — audit findings and their locks. Each block is one finding:
 * calibration, the tornado with per-class shares, a range silently dropped from the tornado,
 * an ambiguous share mark, flow marks with a profile, and minor ones.
 */
import { describe, it, expect } from 'vitest';
import type { RunResult } from '@ops/core';
import {
  setMark, sweepPlan, withParam, edgeMarkProblems, shareMoveProblem, stampLogMarks, assumedCount, gapCount, markStale,
} from './param-marks.js';
import { tagOf, originOf } from './origin.js';
import {
  listSensitivityParams, paramRanges, shiftParam, planTornado, runTornado, splitUncertainty, uncertaintyVerdict, tornadoRowText,
} from './sensitivity.js';
import { calibrate, freeParams } from './calibration.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const mk = (out: SandboxNet['stations'][number]['out'], extra: Partial<SandboxNet> = {}): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out },
    // S3 is reachable without S1 as well (the validator does not reject the tornado base)
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
    { id: 'S3', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  ...extra,
});

/** A fake run: p95 = 10·τ(S2) (fitting τ converges), 6 replications with tiny noise. */
const fakeRun = async (n: SandboxNet): Promise<RunResult[]> => {
  const tau = n.stations.find((s) => s.id === 'S2')!.serviceMean;
  return Array.from({ length: 6 }, (_, i) => ({ leadP95: 10 * tau + i * 1e-4, leadP50: 1, throughput: 1, stations: [] }) as unknown as RunResult);
};

const T = { seed: 3, R: 3, warmup: 50, horizon: 600, metric: 'leadMean' as const, useRanges: true, maxParams: 16 };

describe('HIGH-1: калибровка не падает на доле, которую нельзя сдвинуть', () => {
  it('единственный выход шага (доля 1 по построению) — «не подгоняется», калибровка остальных идёт', async () => {
    const n = setMark(setMark(mk([{ to: 'S2', prob: 1 }]), 'S1.to.S2', { tag: 'assumed', lo: 0.5, hi: 1 }), 'S2.serviceMean', { tag: 'assumed', lo: 0.3, hi: 0.9 });
    const notes: string[] = [];
    expect(freeParams(n, notes).map((p) => p.path)).toEqual(['S2.serviceMean']);
    expect(notes.join('\n')).toMatch(/S1\.to\.S2: .*отдать 0\.5 некому.* — не подгоняется/);
    const r = await calibrate({ ...n, calibration: [{ metric: 'leadP95', target: 5, tol: 0.3 }] }, fakeRun);
    expect(r.status).toBe('matched');
    expect(r.params.map((p) => p.path)).toEqual(['S2.serviceMean']);
    expect(r.warnings!.join('\n')).toMatch(/S1\.to\.S2: .* — не подгоняется/);
  });

  it('соседи с долей 0 — то же; единственное свободное число такое — честный отказ, а не исключение', async () => {
    const n = setMark(mk([{ to: 'S2', prob: 1 }, { to: 'S3', prob: 0 }]), 'S1.to.S2', { tag: 'assumed', lo: 0.5, hi: 1 });
    const r = await calibrate({ ...n, calibration: [{ metric: 'leadP95', target: 5, tol: 0.05 }] }, fakeRun);
    expect(r.status).toBe('refused');
    expect(r.reason).toMatch(/подгонять нечего/);
    expect(r.warnings!.join('\n')).toMatch(/S1\.to\.S2: .*некому.* — не подгоняется/);
  });

  it('несдвигаемая доля не занимает место «одной доли на шаг» — сдвигаемая соседняя подгоняется', () => {
    const n = setMark(setMark(mk([{ to: 'S2', prob: 1 }, { to: 'S3', prob: 0 }]), 'S1.to.S2', { tag: 'assumed', lo: 0.5, hi: 1 }), 'S1.to.S3', { tag: 'assumed', lo: 0, hi: 0.3 });
    expect(freeParams(n).map((p) => p.path)).toEqual(['S1.to.S3']);
  });
});

describe('MED-2: торнадо не двигает долю, которую движок не читает', () => {
  const cls = (): SandboxNet => setMark(
    mk([{ to: 'S2', prob: 0.6, probByClass: { R: 0.6 } }, { to: 'S3', prob: 0.4, probByClass: { R: 0.4 } }], { source: { lambda: 0.5, cv: 1, route: 'S1', classes: [{ id: 'R', share: 1, priority: 0 }] } }),
    'S1.to.S2', { tag: 'interview', lo: 0.2, hi: 0.9 },
  );
  it('доли по классам — рычаг заблокирован тем же текстом, что отказ перебора', () => {
    const n = cls();
    const levers = listSensitivityParams(n).filter((p) => p.kind === 'route' && p.nodeId === 'S1');
    expect(levers.map((p) => p.id)).toEqual(['S1>S2.route', 'S1>S3.route']);
    for (const p of levers) expect(p.blocked).toBe(shareMoveProblem(n, `S1.to.${p.id.slice(3, -6)}`));
    expect(shiftParam(n, 'S1>S2.route', 0.1).ok).toBe(false);
  });
  it('окна времени и метки пути — тоже', () => {
    const w = mk([{ to: 'S2', prob: 0.6, when: { period: 24, windows: [[8, 20]] } }, { to: 'S3', prob: 0.4 }]);
    expect(listSensitivityParams(w).find((p) => p.id === 'S1>S3.route')!.blocked).toMatch(/окна времени/);
    const t = mk([{ to: 'S2', prob: 0.6 }, { to: 'S3', prob: 0.4, probByTag: { x: 1 } }]);
    expect(listSensitivityParams(t).find((p) => p.id === 'S1>S2.route')!.blocked).toMatch(/метки пути/);
  });
  it('Ф54-cls не сломан: ребро, закрытое классу, где класс выбирает из двух, — рычаг жив', () => {
    const n = mk([{ to: 'S2', prob: 0.6 }, { to: 'S3', prob: 0.4, classes: ['A'] }], { source: { lambda: 0.5, cv: 1, route: 'S1', classes: [{ id: 'A', share: 1, priority: 0 }] } });
    expect(listSensitivityParams(n).find((p) => p.id === 'S1>S2.route')!.blocked).toBeUndefined();
    // but a mark range that the sweep rejects is not taken by the tornado as an absolute share
    const m = { ...n, params: { 'S1.to.S2': { tag: 'assumed' as const, lo: 0.3, hi: 0.9 } } };
    expect(paramRanges(m).has('S1>S2.route')).toBe(false);
  });
  it('торнадо по вилкам: рычаг с нулевым вкладом не выдаёт «неопределённость посчитана»; вилка названа', () => {
    const rep = runTornado(cls(), T);
    expect(rep.entries.some((e) => e.param.id === 'S1>S2.route')).toBe(false);
    expect(rep.unusedRanges!.map((u) => u.path)).toEqual(['S1.to.S2']);
    expect(rep.unusedRanges![0]!.why).toMatch(/доли по типам заявок/);
    const u = splitUncertainty(cls(), rep);
    expect(u.terms.some((t) => t.paramId === 'S1>S2.route')).toBe(false);
    expect(u.unusedRanges!.map((x) => x.path)).toEqual(['S1.to.S2']);
    expect(uncertaintyVerdict(u)).toMatch(/S1\.to\.S2/);
  });
});

describe('MED-3: вилка доли не пропадает из торнадо молча', () => {
  it('единственный выход (рычага нет) — вилка названа в торнадо и в неточности; сумма — «не менее»', () => {
    const n = setMark(mk([{ to: 'S2', prob: 1 }]), 'S1.to.S2', { tag: 'assumed', lo: 0.5, hi: 1 });
    const rep = runTornado(n, T);
    expect(rep.unusedRanges!.map((u) => [u.path, u.acts])).toEqual([['S1.to.S2', true]]);
    expect(rep.unusedRanges![0]!.why).toMatch(/некому/);
    const u = splitUncertainty(n, rep);
    expect(u.paramSdIsLowerBound).toBe(true);
    expect(uncertaintyVerdict(u)).toMatch(/S1\.to\.S2.*некому/);
  });
  it('доля 0 с вилкой 0…0.4: плечо абсолютное до края, размах посчитан, вилка — сдвиг', () => {
    // S1 → S2 = 0; S2 is reachable through S3. S2 is slow — the more goes to S2 directly, the longer
    const n = setMark({
      source: { lambda: 0.5, cv: 1, route: 'S1' },
      stations: [
        { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0 }, { to: 'S3', prob: 1 }] },
        { id: 'S2', serviceMean: 1.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'S3', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
      ],
    }, 'S1.to.S2', { tag: 'assumed', lo: 0, hi: 0.4 });
    expect(planTornado(n, T).params.some((p) => p.id === 'S1>S2.route')).toBe(true);
    const rep = runTornado(n, { ...T, R: 4, horizon: 2000 });
    const e = rep.entries.find((x) => x.param.id === 'S1>S2.route')!;
    expect(e.range).toEqual({ lo: 0, hi: 0.4, tag: 'assumed' });
    expect(e.yUp).toBeGreaterThan(rep.baseMean);
    expect(e.swing).toBeCloseTo(e.yUp - rep.baseMean, 12);
    expect(Number.isFinite(e.elasticity)).toBe(false);
    expect(tornadoRowText(e)).toMatch(/доля 0.*0…0\.4.*размах итога/);
    expect(rep.unusedRanges).toEqual([]);
    // a zero-width range 0…0 on a share of 0 — nowhere to move, no absolute lever
    expect(planTornado(setMark(n, 'S1.to.S2', { tag: 'assumed', lo: 0, hi: 0 }), T).params.some((p) => p.id === 'S1>S2.route')).toBe(false);
    // an absolute lever exists only for a share: λ = 0 with a range stays blocked
    const z = setMark({ ...n, source: { ...n.source, lambda: 0 } }, 'source.lambda', { tag: 'assumed', lo: 0.2, hi: 0.6 });
    expect(planTornado(z, T).params.some((p) => p.id === 'SRC.lambda')).toBe(false);
    // a dead mark (there is no step S9) is not a number of the network: not "a range without a lever"
    expect(runTornado({ ...n, params: { ...n.params, 'S9.serviceMean': { tag: 'assumed', lo: 1, hi: 2 } } }, T).unusedRanges).toEqual([]);
    const u = splitUncertainty(n, rep);
    expect(u.shifted.map((s) => [s.paramId, s.inTornado])).toEqual([['S1>S2.route', true]]);
    expect(u.paramSdIsLowerBound).toBe(true);
    // without "by ranges" the tornado does not move a share of 0 — the range is named
    const plain = runTornado(n, { ...T, useRanges: false });
    expect(splitUncertainty(n, plain).unusedRanges!.map((x) => x.path)).toEqual(['S1.to.S2']);
  });
});

describe('MED-4: неоднозначная метка доли (два ребра в одну цель)', () => {
  const dup = (): SandboxNet => ({
    ...mk([{ to: 'S2', prob: 0.4, classes: ['A'] }, { to: 'S2', prob: 0.3, classes: ['B'] }, { to: 'S3', prob: 0.3 }], {
      source: { lambda: 0.5, cv: 1, route: 'S1', classes: [{ id: 'A', share: 0.5, priority: 0 }, { id: 'B', share: 0.5, priority: 0 }] },
    }),
    // this is how a mark arrives from a file (setMark would not set such a mark)
    params: { 'S1.to.S2': { tag: 'assumed', lo: 0.2, hi: 0.6 } },
  });
  it('перебор называет отказ, а не пропускает молча', () => {
    const refused: string[] = [];
    expect(sweepPlan(dup(), refused)).toEqual([]);
    expect(refused.join('\n')).toMatch(/S1\.to\.S2.*ведут 2 ребра/);
  });
  it('торнадо: один рычаг на цель, заблокирован; сдвиг не делает Σ = 1.4', () => {
    const levers = listSensitivityParams(dup()).filter((p) => p.kind === 'route' && p.nodeId === 'S1');
    expect(levers.map((p) => p.id)).toEqual(['S1>S2.route', 'S1>S3.route']);
    expect(levers[0]!.blocked).toMatch(/ведут 2 ребра/);
    expect(shiftParam(dup(), 'S1>S2.route', 0.5).ok).toBe(false);
    expect(paramRanges(dup()).has('S1>S2.route')).toBe(false);
  });
  it('edgeMarkProblems: чистый список меток долей, которые путь не называет или вилку которых не перебрать', () => {
    expect(edgeMarkProblems(dup())).toEqual([{ path: 'S1.to.S2', why: expect.stringMatching(/ведут 2 ребра/) }]);
    const one = setMark(mk([{ to: 'S2', prob: 1 }]), 'S1.to.S2', { tag: 'assumed', lo: 0.5, hi: 1 });
    expect(edgeMarkProblems(one)).toEqual([{ path: 'S1.to.S2', why: expect.stringMatching(/некому/) }]);
    // a valid mark and a mark without a range on a per-class share are not a problem
    expect(edgeMarkProblems(setMark(mk([{ to: 'S2', prob: 0.5 }, { to: 'S3', prob: 0.5 }]), 'S1.to.S2', { tag: 'assumed', lo: 0.2, hi: 0.8 }))).toEqual([]);
    const gone: SandboxNet = { ...mk([{ to: 'S3', prob: 1 }]), params: { 'S1.to.S2': { tag: 'assumed' } } };
    expect(edgeMarkProblems(gone)).toEqual([{ path: 'S1.to.S2', why: expect.stringMatching(/перехода S1 → S2 нет/) }]);
  });
});

describe('ДОП: метки потока при профиле λ(t)', () => {
  const prof = (): SandboxNet => mk([{ to: 'S2', prob: 1 }], {
    source: { lambda: 0.5, cv: 1, route: 'S1', profile: { kind: 'piecewise', steps: [{ until: 12, rate: 1 }, { until: 24, rate: 0.2 }] } },
  });
  it('(а) вилка cv источника при профиле не перебирается — названа «не действует»', () => {
    const n = setMark(prof(), 'source.cv', { tag: 'assumed', lo: 0.5, hi: 2 });
    const refused: string[] = [];
    expect(sweepPlan(n, refused)).toEqual([]);
    expect(refused.join('\n')).toMatch(/source\.cv.*не действует/);
    expect(paramRanges(n).has('SRC.cv')).toBe(false);
    const rep = runTornado(n, T);
    expect(rep.unusedRanges!.map((u) => [u.path, u.acts])).toEqual([['source.cv', false]]);
    // a λ range with a profile: the sweep takes it (profile scale), the tornado lever is blocked — it is named, and "at least" is not set
    const l = setMark(prof(), 'source.lambda', { tag: 'assumed', lo: 0.4, hi: 0.8 });
    expect(sweepPlan(l).length).toBe(1);
    expect(runTornado(l, T).unusedRanges!.map((u) => [u.path, u.acts, /профилем/.test(u.why)])).toEqual([['source.lambda', false, true]]);
    // without a profile — swept as before
    expect(sweepPlan(setMark(mk([{ to: 'S2', prob: 1 }]), 'source.cv', { tag: 'assumed', lo: 0.5, hi: 2 })).length).toBe(1);
  });
  it('(б) «замер» λ при профиле привязан к средней профиля: ставки ×10 — уже «условно»', () => {
    const n = setMark(prof(), 'source.lambda', { tag: 'measured', source: 'CRM' });
    // the λ field 0.5 is a reference value; the profile mean is 0.6 (different — otherwise the lock cannot tell the field from the mean)
    expect(n.params!['source.lambda']!.at).toBe(0.6);
    expect(tagOf(n, 'source.lambda')).toBe('measured');
    const x10: SandboxNet = { ...n, source: { ...n.source, profile: { kind: 'piecewise', steps: [{ until: 12, rate: 10 }, { until: 24, rate: 2 }] } } };
    expect(markStale(x10, 'source.lambda')).toBe(true);
    expect(tagOf(x10, 'source.lambda')).toBe('assumed');
    expect(originOf(x10, 'source.lambda').staleNote).toMatch(/было 0\.6, стало 6\)/);
    // sweeping λ with a profile scales the profile — the measurement no longer refers to the number
    expect(tagOf(withParam(n, 'source.lambda', 1), 'source.lambda')).toBe('assumed');
    // the λ field without a profile — the previous behaviour; editing only the λ field with a profile is invisible to the engine — not an edit
    expect(markStale({ ...n, source: { ...n.source, lambda: 0.9 } }, 'source.lambda')).toBe(false);
    // the log stamp is the same profile mean
    const s = stampLogMarks({ ...prof(), params: { 'source.lambda': { tag: 'measured' } } });
    expect(s.params!['source.lambda']!.at).toBe(0.6);
    // float noise of the mean (0.8·12 + 0.2·12)/24 = 0.5000000000000001 does not get into `at`
    const f = setMark({ ...prof(), source: { ...prof().source, profile: { kind: 'piecewise', steps: [{ until: 12, rate: 0.8 }, { until: 24, rate: 0.2 }] } } }, 'source.lambda', { tag: 'measured', source: 'CRM' });
    expect(f.params!['source.lambda']!.at).toBe(0.5);
  });
});

describe('LOW', () => {
  it('точка в id шага — причина названа', () => {
    expect(() => setMark(mk([{ to: 'S2', prob: 1 }]), 'a.b.serviceMean', { tag: 'assumed' })).toThrow(/точк/);
    expect(() => setMark(mk([{ to: 'S2', prob: 1 }]), 'S1.to.a.b', { tag: 'assumed' })).toThrow(/точк/);
    expect(() => setMark(mk([{ to: 'S2', prob: 1 }]), 'a.b.to.S2', { tag: 'assumed' })).toThrow(/точк/);
    // no dot in the id — no hint about a dot
    expect(() => setMark(mk([{ to: 'S2', prob: 1 }]), 'source.a.servers', { tag: 'assumed' })).toThrow(/^(?!.*точк)/);
    expect(() => setMark(mk([{ to: 'S2', prob: 1 }]), 'S1.speed', { tag: 'assumed' })).toThrow(/^(?!.*точк)/);
  });
  it('мёртвая метка доли не считается в «условно» / «не задано» узла', () => {
    const n: SandboxNet = { ...mk([{ to: 'S3', prob: 1 }]), params: { 'S1.to.S2': { tag: 'assumed' }, 'S1.to.S9': { tag: 'gap' }, 'S1.serviceMean': { tag: 'assumed' }, 'S1.serviceCv': { tag: 'gap' } } };
    expect(assumedCount(n, 'S1')).toBe(1);
    expect(gapCount(n, 'S1')).toBe(1);
  });
});
