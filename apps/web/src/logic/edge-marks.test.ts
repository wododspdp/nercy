/**
 * Marks and ranges on TRANSITION SHARES — the path `S1.to.S2`. A share is read and written, editing a share
 * renormalizes the other outputs of the step (Σ = 1, the previous proportions), the range of a share goes into the tornado arms and the enumeration,
 * a "measured" share is not calibrated, a deleted edge removes the mark, editing a share after a measurement makes it "assumed".
 */
import { describe, it, expect } from 'vitest';
import { edgeMarkProblems,
  setMark, parseParams, withParam, paramValue, sweepPlan, pruneMarks, marksNote, sameMarkedNumber, restoreMarks, edgeOf,
} from './param-marks.js';
import { originOf, tagOf } from './origin.js';
import { listSensitivityParams, paramRanges, paramRelSe, runTornado, splitUncertainty } from './sensitivity.js';
import { freeParams } from './calibration.js';
import { exportSandbox, importSandbox, removeStation, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { opsRunScene } from '../cli/ops-run.js';

// S1: forward 0.7, rework in place 0.2, refusal (exit) 0.1 — the shares are asymmetric, the proportions are visible
const net = (params?: SandboxNet['params']): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.7 }, { to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  ...(params ? { params } : {}),
});
const outOf = (n: SandboxNet, id = 'S1') => n.stations.find((s) => s.id === id)!.out;
const sum = (n: SandboxNet, id = 'S1') => outOf(n, id).reduce((a, e) => a + e.prob, 0);

describe('Б2: путь доли перехода', () => {
  it('читается: доля ребра; SINK — цель; нет ребра / чужой синтаксис — undefined', () => {
    expect(paramValue(net(), 'S1.to.S2')).toBe(0.7);
    expect(paramValue(net(), 'S1.to.SINK')).toBe(0.1);
    expect(paramValue(net(), 'S1.to.S1')).toBe(0.2);
    expect(paramValue(net(), 'S1.to.S9')).toBeUndefined();
    expect(paramValue(net(), 'S9.to.S2')).toBeUndefined();
    expect(paramValue(net(), 'source.to.S1')).toBeUndefined();
    expect(paramValue(net(), 'S1.go.S2')).toBeUndefined();
    // the step's numbers are still readable
    expect(paramValue(net(), 'S1.serviceMean')).toBe(0.5);
  });

  it('пишется с перенормировкой: Σ = 1, остальные выходы — в прежней пропорции', () => {
    const n = withParam(net(), 'S1.to.S1', 0.3);
    const [fwd, self, sink] = outOf(n).map((e) => e.prob);
    expect(self).toBe(0.3);
    expect(sum(n)).toBeCloseTo(1, 12);
    expect(fwd! / sink!).toBeCloseTo(7, 12);
    expect(fwd).toBeCloseTo(0.7 * 0.7 / 0.8, 12);
    // foreign steps and the original network are untouched
    expect(outOf(n, 'S2')).toEqual(outOf(net(), 'S2'));
    expect(outOf(net()).map((e) => e.prob)).toEqual([0.7, 0.2, 0.1]);
    // share 1 — the rest go to zero; 0 — its share went to the rest
    expect(outOf(withParam(net(), 'S1.to.S2', 1)).map((e) => e.prob)).toEqual([1, 0, 0]);
    const z = withParam(net(), 'S1.to.S2', 0);
    expect(outOf(z).map((e) => e.prob)[1]).toBeCloseTo(2 / 3, 12);
    expect(sum(z)).toBeCloseTo(1, 12);
  });

  it('пишется с отказом и причиной: доля вне 0…1, нечего перераспределять, доли по классам', () => {
    expect(() => withParam(net(), 'S1.to.S2', 1.2)).toThrow(/от 0 до 1/);
    expect(() => withParam(net(), 'S1.to.S2', -0.1)).toThrow(/от 0 до 1/);
    expect(() => withParam(net(), 'S2.to.SINK', 0.5)).toThrow(/остальные выходы S2 нулевые/);
    const cls: SandboxNet = { ...net(), stations: net().stations.map((s) => (s.id === 'S1' ? { ...s, out: s.out.map((e, i) => (i === 0 ? { ...e, probByClass: { R: 1 } } : e)) } : s)) };
    expect(() => withParam(cls, 'S1.to.S2', 0.5)).toThrow(/доли по типам заявок/);
    expect(() => withParam(net(), 'S1.to.S9', 0.5)).toThrow(/перехода S1 → S9 нет/);
    // every kind of "special" share is a refusal (a path mark, an edge closed to a class)
    const patch = (p: Record<string, unknown>): SandboxNet => ({ ...net(), stations: net().stations.map((s) => (s.id === 'S1' ? { ...s, out: s.out.map((e, i) => (i === 2 ? { ...e, ...p } : e)) } : s)) });
    expect(() => withParam(patch({ probByTag: { x: 0.5 } }), 'S1.to.S2', 0.5)).toThrow(/доли по типам заявок/);
    expect(() => withParam(patch({ classes: ['A'] }), 'S1.to.S2', 0.5)).toThrow(/доли по типам заявок/);
    // share 1 with zero neighbours — allowed (the neighbours stay 0, not NaN)
    const zero: SandboxNet = { ...net(), stations: net().stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'S2', prob: 1 }, { to: SANDBOX_SINK, prob: 0 }] } : s)) };
    expect(outOf(withParam(zero, 'S1.to.S2', 1)).map((e) => e.prob)).toEqual([1, 0]);
  });
});

describe('Б2: метка доли', () => {
  it('ставится, снимается, переживает экспорт/импорт', () => {
    const n = setMark(net(), 'S1.to.S1', { tag: 'interview', lo: 0.1, hi: 0.4, source: 'мастер смены' });
    expect(n.params).toEqual({ 'S1.to.S1': { tag: 'interview', lo: 0.1, hi: 0.4, source: 'мастер смены' } });
    const back = importSandbox(exportSandbox(n));
    expect(back.net.params).toEqual(n.params);
    expect(setMark(n, 'S1.to.S1', undefined).params).toBeUndefined();
  });

  it('битая доля и битый путь отклоняются с причиной', () => {
    expect(() => setMark(net(), 'S1.to.S1', { tag: 'assumed', lo: 0.1, hi: 1.5 })).toThrow(/1\.5 — нужно число от 0 до 1/);
    expect(() => setMark(net(), 'S1.to.S1', { tag: 'assumed', lo: -0.1, hi: 0.5 })).toThrow(/-0\.1 — нужно число от 0 до 1/);
    // the bounds 0 and 1 are valid (for τ, 0 is not)
    expect(setMark(net(), 'S1.to.S1', { tag: 'assumed', lo: 0, hi: 1 }).params!['S1.to.S1']).toMatchObject({ lo: 0, hi: 1 });
    expect(() => setMark(net(), 'S1.serviceMean', { tag: 'assumed', lo: 0, hi: 1 })).toThrow(/> 0/);
    expect(() => setMark(net(), 'S1.go.S2', { tag: 'assumed' })).toThrow(/долю перехода/);
    expect(() => setMark(net(), 'source.to.S1', { tag: 'assumed' })).toThrow(/пометить можно/);
    expect(() => setMark(net(), 'S1.to.S9', { tag: 'assumed' })).toThrow(/перехода S1 → S9 нет — не сохраняю/);
    // two edges into one target (different classes) — the path does not name one of them
    const dup: SandboxNet = { ...net(), stations: net().stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'S2', prob: 0.4, classes: ['A'] }, { to: 'S2', prob: 0.3, classes: ['B'] }, ...s.out.slice(1)] } : s)) };
    expect(() => setMark(dup, 'S1.to.S2', { tag: 'assumed' })).toThrow(/ведут 2 ребра/);
    expect(paramValue(dup, 'S1.to.S2')).toBeUndefined();
    expect('why' in edgeOf(dup, 'S1.to.S2')).toBe(true);
  });

  it('импорт файла: доля > 1 отброшена и названа, годная — сохранена', () => {
    const w: string[] = [];
    const p = parseParams({ 'S1.to.S2': { tag: 'assumed', lo: 0.5, hi: 1.5 }, 'S1.to.SINK': { tag: 'measured' }, 'S1.via.S2': { tag: 'assumed' } }, w);
    expect(p).toEqual({ 'S1.to.S2': { tag: 'assumed', lo: 0.5 }, 'S1.to.SINK': { tag: 'measured' } });
    expect(w.join('\n')).toMatch(/S1\.to\.S2"\]\.hi: 1\.5 — не годная граница/);
    expect(w.join('\n')).toMatch(/S1\.via\.S2.*доли перехода/);
  });

  it('удалённое ребро снимает метку; удалённый шаг — и метки его рёбер, и ведущих в него', () => {
    const n = setMark(setMark(net(), 'S1.to.SINK', { tag: 'assumed' }), 'S1.to.S2', { tag: 'assumed' });
    const noSink: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'S2', prob: 0.8 }, { to: 'S1', prob: 0.2 }] } : s)) };
    expect(Object.keys(pruneMarks(noSink).params!)).toEqual(['S1.to.S2']);
    // the real step-removal reducer: S1 → S2 is merged into S1 → SINK — the edge S1 → S2 no longer exists
    const m = setMark(setMark(net(), 'S1.to.S2', { tag: 'assumed' }), 'S2.to.SINK', { tag: 'assumed' });
    const gone = removeStation(m, 'S2');
    expect(gone.stations.map((s) => s.id)).toEqual(['S1']);
    expect(gone.params).toBeUndefined();
    // a second edge into the same target (temporarily) — the transition is alive, the mark stays; the ambiguity is named by
    // edgeMarkProblems (import), the mark's owner is decided by the store
    const dup: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: [...s.out, { to: SANDBOX_SINK, prob: 0, classes: ['A'] }] } : s)) };
    expect(Object.keys(pruneMarks(dup).params!).sort()).toEqual(['S1.to.S2', 'S1.to.SINK']);
    expect(edgeMarkProblems(dup).map((x) => x.path)).toContain('S1.to.SINK');
  });

  it('at-привязка: «замер» доли помнит число; правка доли (и соседней доли) после замера → «условно»', () => {
    const n = setMark(net(), 'S1.to.S2', { tag: 'measured', source: 'выгрузка CRM' });
    expect(n.params!['S1.to.S2']!.at).toBe(0.7);
    expect(tagOf(n, 'S1.to.S2')).toBe('measured');
    // the same share rewritten with the same number (renormalization noise) — still measured
    expect(tagOf(withParam(n, 'S1.to.S2', 0.7), 'S1.to.S2')).toBe('measured');
    const edited = withParam(n, 'S1.to.S2', 0.6);
    expect(tagOf(edited, 'S1.to.S2')).toBe('assumed');
    expect(originOf(edited, 'S1.to.S2').staleNote).toMatch(/было 0\.7, стало 0\.6/);
    // editing a NEIGHBOURING share renormalizes this one — the number is no longer what was measured
    expect(tagOf(withParam(n, 'S1.to.S1', 0.4), 'S1.to.S2')).toBe('assumed');
  });

  it('сравнение долей: шум ≤ 1e-6 — то же число (у разброса cv 0 → 5e-7 — уже правка)', () => {
    expect(sameMarkedNumber('S1.to.S2', 0, 5e-7)).toBe(true);
    expect(sameMarkedNumber('S1.to.S2', 0, 5e-6)).toBe(false);
    expect(sameMarkedNumber('S1.serviceCv', 0, 5e-7)).toBe(false);
    expect(sameMarkedNumber('S1.to.S2', 0.3, 0.30001)).toBe(true);
    expect(sameMarkedNumber('S1.to.S2', 0.3, 0.31)).toBe(false);
    // an edge into a step with the id "servers" is a share, not people (integers are compared exactly)
    expect(sameMarkedNumber('S1.to.servers', 0.3, 0.30001)).toBe(true);
  });

  it('откуда число: журнал долю не оценивает — так и сказано; отчёт называет долю', () => {
    const n = setMark(net(), 'S1.to.S1', { tag: 'assumed', lo: 0.1, hi: 0.4 });
    const o = originOf(n, 'S1.to.S1');
    expect(o.value).toBe(0.2);
    expect(o.tag).toBe('assumed');
    expect(o.journalNote).toMatch(/долю перехода журнал не оценивает/);
    expect(marksNote(n)).toMatch(/условно — S1 \(доля → S1\)/);
    expect(marksNote(setMark(net(), 'S1.to.SINK', { tag: 'gap' }))).toMatch(/S1 \(доля → выход\)/);
  });

  it('↶: откат доли возвращает её прежнюю метку', () => {
    const before = setMark(net(), 'S1.to.S2', { tag: 'measured', source: 'CRM' });
    const cur = setMark(withParam(before, 'S1.to.S2', 0.5), 'S1.to.S2', { tag: 'assumed' });
    const restored = restoreMarks(net(), before.params, cur);
    expect(restored.params!['S1.to.S2']).toEqual(before.params!['S1.to.S2']);
  });
});

describe('Б2: доля в торнадо, переборе и калибровке', () => {
  it('вилка доли → рычаг доли; два плеча до краёв вилки меняют результат', () => {
    const n = net({ 'S1.to.S1': { tag: 'interview', lo: 0.05, hi: 0.5 } });
    expect(paramRanges(n).get('S1>S1.route')).toEqual({ lo: 0.05, hi: 0.5, tag: 'interview' });
    const rep = runTornado(n, { seed: 11, R: 6, warmup: 200, horizon: 3000, metric: 'leadMean', useRanges: true, maxParams: 3 });
    const e = rep.entries.find((x) => x.param.id === 'S1>S1.route')!;
    expect(e.range).toEqual({ lo: 0.05, hi: 0.5, tag: 'interview' });
    expect(e.relDown).toBeCloseTo(0.05 / 0.2 - 1, 9);
    expect(e.relUp).toBeCloseTo(0.5 / 0.2 - 1, 9);
    // more rework — longer in the system
    expect(e.yUp).toBeGreaterThan(e.yDown * 1.2);
  });

  it('неточность: доля журналом не меряется (подпись прежняя); «замер» доли без вилки — «точность неизвестна»', () => {
    const n = net({ 'S1.to.S1': { tag: 'measured', at: 0.2, source: 'CRM' } });
    const route = listSensitivityParams(n).find((p) => p.id === 'S1>S1.route')!;
    expect(paramRelSe(n, route).note).toMatch(/структурный параметр/);
    const rep = runTornado(n, { seed: 11, R: 3, warmup: 100, horizon: 1100, metric: 'leadMean', maxParams: 16 });
    expect(splitUncertainty(n, rep).unsized.map((u) => u.paramId)).toContain('S1>S1.route');
  });

  it('перебор: строка доли — две сети с Σ = 1; несдвигаемая доля названа в отказах', () => {
    const n = net({ 'S1.to.S1': { tag: 'assumed', lo: 0.1, hi: 0.4 } });
    const plan = sweepPlan(n);
    expect(plan.map((p) => p.path)).toEqual(['S1.to.S1']);
    expect(paramValue(plan[0]!.lo.net, 'S1.to.S1')).toBe(0.1);
    expect(paramValue(plan[0]!.hi.net, 'S1.to.S1')).toBe(0.4);
    expect(sum(plan[0]!.lo.net)).toBeCloseTo(1, 12);
    expect(sum(plan[0]!.hi.net)).toBeCloseTo(1, 12);
    const cls = setMark({ ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: s.out.map((e, i) => (i === 0 ? { ...e, when: { period: 24, windows: [[8, 20]] } } : e)) } : s)) } as SandboxNet, 'S1.to.S1', { tag: 'assumed', lo: 0.1, hi: 0.4 });
    const refused: string[] = [];
    expect(sweepPlan(cls, refused)).toEqual([]);
    expect(refused.join('\n')).toMatch(/S1\.to\.S1.*окна времени/);
  });

  it('калибровка: «замер» доли не подгоняется; допущение — подгоняется; сосед-замер и вторая доля шага — нет, с причиной', () => {
    expect(freeParams(net({ 'S1.to.S1': { tag: 'measured', lo: 0.1, hi: 0.4, at: 0.2 } }))).toEqual([]);
    expect(freeParams(net({ 'S1.to.S1': { tag: 'assumed', lo: 0.1, hi: 0.4 } })).map((p) => [p.path, p.base, p.lo, p.hi])).toEqual([['S1.to.S1', 0.2, 0.1, 0.4]]);
    const notes: string[] = [];
    const sib = net({ 'S1.to.S1': { tag: 'assumed', lo: 0.1, hi: 0.4 }, 'S1.to.S2': { tag: 'measured', at: 0.7 } });
    expect(freeParams(sib, notes)).toEqual([]);
    expect(notes.join('\n')).toMatch(/соседнего выхода S1\.to\.S2 «замер»/);
    const two: string[] = [];
    const both = net({ 'S1.to.S1': { tag: 'assumed', lo: 0.1, hi: 0.4 }, 'S1.to.SINK': { tag: 'interview', lo: 0.05, hi: 0.2 } });
    expect(freeParams(both, two).map((p) => p.path)).toEqual(['S1.to.S1']);
    expect(two.join('\n')).toMatch(/S1\.to\.SINK: у шага S1 уже подгоняется другая доля/);
    // a share into a step with the id "servers" is not people: the range 0.1…0.4 is not squeezed to integers
    const srv: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'S1' },
      stations: [
        { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'servers', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.7 }] },
        { id: 'servers', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      params: { 'S1.to.servers': { tag: 'assumed', lo: 0.1, hi: 0.4 } },
    };
    expect(freeParams(srv).map((p) => [p.path, p.lo, p.hi])).toEqual([['S1.to.servers', 0.1, 0.4]]);
    // a share with path marks on the outputs cannot be fitted — this is said
    const tagged: string[] = [];
    const t = net({ 'S1.to.S1': { tag: 'assumed', lo: 0.1, hi: 0.4 } });
    t.stations[0]!.out[0] = { ...t.stations[0]!.out[0]!, probByTag: { x: 1 } };
    expect(freeParams(t, tagged)).toEqual([]);
    expect(tagged.join('\n')).toMatch(/S1\.to\.S1: .*метки пути.* — не подгоняется/);
  });

  it('ops run --sweep: доля — строка с тегом и двумя прогонами', async () => {
    const n = setMark(net(), 'S1.to.S1', { tag: 'interview', lo: 0.05, hi: 0.5 });
    const { code, doc } = await opsRunScene(exportSandbox(n), 't', { net: 'n.json', out: 'x.json', full: false, seed: 7, replications: 3, warmup: 200, horizon: 2200, sweep: true });
    expect(code).toBe(0);
    const row = doc.sweep!.find((r) => r.path === 'S1.to.S1')!;
    expect(row.tag).toBe('interview');
    expect([row.lo.value, row.hi.value]).toEqual([0.05, 0.5]);
    expect(row.hi.leadP95).toBeGreaterThan(row.lo.leadP95);
  });

  it('ops run --sweep: долю, которую не сдвинуть (окна времени у выхода), — в sweepErrors, а не молча', async () => {
    const base = net();
    base.stations[0]!.out[0] = { ...base.stations[0]!.out[0]!, when: { period: 24, windows: [[8, 20]] } };
    const n = setMark(base, 'S1.to.S1', { tag: 'interview', lo: 0.05, hi: 0.5 });
    const { code, doc } = await opsRunScene(exportSandbox(n), 't', { net: 'n.json', out: 'x.json', full: false, seed: 7, replications: 3, warmup: 200, horizon: 2200, sweep: true });
    expect(code).toBe(0);
    expect(doc.sweep).toEqual([]);
    expect(String(doc.meta['sweepErrors'])).toMatch(/S1\.to\.S1.*окна времени/);
  });
});
