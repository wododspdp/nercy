/**
 * Calibration of the customer shift: an arrival by appointment has two calibrated numbers — `lateShift` (hours, any sign,
 * default 0) and `lateScale` (> 0, default 1): L' = lateShift + lateScale · L. Marks on them
 * (`source.lateShift`, `class.<id>.lateScale`, …) are read/written, swept and fitted by calibration.
 * The references in the tests are independent: the shift points are recomputed by hand, the calibration targets are taken on OTHER random numbers.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import {
  defaultSandboxNet, exportSandbox, importSandbox, toNetworkCfg, validateSandbox, type SandboxNet,
} from './sandbox.js';
import {
  markStale, paramValue, parseParams, pruneMarks, rangeProblem, sameMarkedNumber, setMark, sweepPlan, withParam, marksNote,
} from './param-marks.js';
import { originOf } from './origin.js';
import { calibrate, freeParams, type RunReps } from './calibration.js';
import { unusedRanges } from './sensitivity.js';

const PTS: Array<[number, number]> = [[0, -2], [0.02, -1], [0.5, 1.2], [0.78, 3], [0.96, 12], [1, 30]];

function net0(): SandboxNet {
  const net = defaultSandboxNet();
  net.source = {
    ...net.source,
    lambda: 6,
    appointment: { lateness: { kind: 'empirical', points: PTS.map(([q, x]) => [q, x] as [number, number]) } },
    classes: [
      { id: 'выдача', share: 0.8, priority: 1, appointment: { lateness: { kind: 'empirical', points: PTS.map(([q, x]) => [q, x] as [number, number]) }, measureAt: { station: 'S1', at: 'start' } } },
      { id: 'приёмка', share: 0.2, priority: 2 },
    ],
  };
  net.stations[0]!.servers = 8;
  net.stations[0]!.serviceMean = 0.1;
  return net;
}
const errs = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
type Src = { appointment?: { lateness: { kind: string; points?: Array<[number, number]>; mean?: number; cv?: number } } & Record<string, unknown>; classes?: Array<{ id: string; appointment?: { lateness: { kind: string; points?: Array<[number, number]>; mean?: number } } & Record<string, unknown> }> };
const srcOf = (net: SandboxNet): Src => toNetworkCfg(net).nodes.find((n) => n.kind === 'source') as unknown as Src;

describe('сдвиг клиента: пути меток', () => {
  it('paramValue: по умолчанию 0/1 при appointment; без appointment — пути нет', () => {
    const net = net0();
    expect(paramValue(net, 'source.lateShift')).toBe(0);
    expect(paramValue(net, 'source.lateScale')).toBe(1);
    expect(paramValue(net, 'class.выдача.lateShift')).toBe(0);
    expect(paramValue(net, 'class.выдача.lateScale')).toBe(1);
    // the acceptance class has no appointment of its own — the path is invalid
    expect(paramValue(net, 'class.приёмка.lateShift')).toBeUndefined();
    expect(paramValue(net, 'class.нет.lateShift')).toBeUndefined();
    const bare = defaultSandboxNet();
    expect(paramValue(bare, 'source.lateShift')).toBeUndefined();
    expect(paramValue(bare, 'source.lateScale')).toBeUndefined();
    // set ones are read
    net.source.appointment!.lateShift = -0.7;
    net.source.classes![0]!.appointment!.lateScale = 2.5;
    expect(paramValue(net, 'source.lateShift')).toBe(-0.7);
    expect(paramValue(net, 'class.выдача.lateScale')).toBe(2.5);
  });

  it('withParam пишет поле в appointment (у источника и у класса), исходная сеть не меняется', () => {
    const net = net0();
    const a = withParam(net, 'source.lateShift', 1.5);
    expect(a.source.appointment!.lateShift).toBe(1.5);
    expect(net.source.appointment!.lateShift).toBeUndefined();
    const b = withParam(net, 'class.выдача.lateScale', 0.4);
    expect(b.source.classes![0]!.appointment!.lateScale).toBe(0.4);
    expect(b.source.classes![0]!.appointment!.lateness).toEqual(net.source.classes![0]!.appointment!.lateness);
    expect(b.source.classes![1]).toEqual(net.source.classes![1]);
    expect(net.source.classes![0]!.appointment!.lateScale).toBeUndefined();
    expect(() => withParam(net, 'class.приёмка.lateShift', 1)).toThrow(/приёмка.*по записи/);
    expect(() => withParam(defaultSandboxNet(), 'source.lateScale', 2)).toThrow(/по записи/);
    expect(() => withParam(net, 'source.lateScale', 0)).toThrow(/> 0/);
  });

  it('setMark: путь принят; вилка scale ≤ 0 — отказ; shift любого знака — можно; без appointment — отказ', () => {
    const net = net0();
    const m = setMark(net, 'source.lateShift', { tag: 'assumed', lo: -2, hi: 3 });
    expect(m.params!['source.lateShift']).toEqual({ tag: 'assumed', lo: -2, hi: 3 });
    expect(() => setMark(net, 'class.выдача.lateScale', { tag: 'assumed', lo: 0, hi: 2 })).toThrow(/> 0/);
    expect(() => setMark(net, 'class.выдача.lateScale', { tag: 'assumed', lo: -1, hi: 2 })).toThrow(/> 0/);
    expect(setMark(net, 'class.выдача.lateScale', { tag: 'interview', lo: 0.3, hi: 3 }).params!['class.выдача.lateScale']!.lo).toBe(0.3);
    expect(() => setMark(net, 'class.приёмка.lateShift', { tag: 'assumed' })).toThrow(/по записи/);
    expect(() => setMark(net, 'class.a.b.lateShift', { tag: 'assumed' })).toThrow(/id класса точка/);
    expect(() => setMark(net, 'source.lateBogus', { tag: 'assumed' })).toThrow(/сдвиг клиента/);
  });

  it('parseParams: путь сдвига принимается, scale ≤ 0 — граница отброшена с причиной', () => {
    const w: string[] = [];
    const p = parseParams({ 'class.выдача.lateShift': { tag: 'assumed', lo: -2, hi: 3 }, 'source.lateScale': { tag: 'assumed', lo: 0, hi: 2 } }, w);
    expect(p!['class.выдача.lateShift']).toEqual({ tag: 'assumed', lo: -2, hi: 3 });
    expect(p!['source.lateScale']).toEqual({ tag: 'assumed', hi: 2 });
    expect(w.join(' ')).toMatch(/source\.lateScale.*lo.*0/);
  });

  it('sameMarkedNumber / markStale: сдвиг около нуля — абсолютный допуск 1e-3 ч; растяжка — относительный', () => {
    expect(sameMarkedNumber('source.lateShift', 0, 0.0004)).toBe(true);
    expect(sameMarkedNumber('source.lateShift', 0, 0.01)).toBe(false);
    expect(sameMarkedNumber('class.x.lateScale', 1, 1.0005)).toBe(true);
    expect(sameMarkedNumber('class.x.lateScale', 1, 1.01)).toBe(false);
    const net = setMark(net0(), 'source.lateShift', { tag: 'measured' });
    expect(net.params!['source.lateShift']!.at).toBe(0);
    expect(markStale(net, 'source.lateShift')).toBe(false);
    expect(markStale(withParam(net, 'source.lateShift', 0.5), 'source.lateShift')).toBe(true);
  });

  it('origin: число читается, журнал его не оценивает (journalNote)', () => {
    const net = setMark(withParam(net0(), 'class.выдача.lateShift', 0.8), 'class.выдача.lateShift', { tag: 'interview', lo: -1, hi: 2 });
    const o = originOf(net, 'class.выдача.lateShift');
    expect(o.value).toBe(0.8);
    expect(o.journal).toBeUndefined();
    expect(o.journalNote).toMatch(/сдвиг клиента.*журнал не оценивает/);
    expect(originOf(net0(), 'source.lateScale').value).toBe(1);
  });

  it('pruneMarks: метка класса, которого нет, или без appointment — снимается; живая — остаётся', () => {
    let net = net0();
    net = setMark(net, 'class.выдача.lateShift', { tag: 'assumed', lo: -2, hi: 3 });
    net = setMark(net, 'source.lateScale', { tag: 'assumed', lo: 0.5, hi: 2 });
    expect(pruneMarks(net)).toBe(net);
    // the class was removed
    const noCls: SandboxNet = { ...net, source: { ...net.source, classes: net.source.classes!.filter((c) => c.id !== 'выдача') } };
    expect(Object.keys(pruneMarks(noCls).params!)).toEqual(['source.lateScale']);
    // the appointment was removed from the class
    const noAppt: SandboxNet = { ...net, source: { ...net.source, classes: net.source.classes!.map((c) => ({ id: c.id, share: c.share, priority: c.priority })) } };
    expect(Object.keys(pruneMarks(noAppt).params!)).toEqual(['source.lateScale']);
    // the appointment was removed from the source
    const { appointment: _a, ...src } = net.source;
    expect(Object.keys(pruneMarks({ ...net, source: src }).params!)).toEqual(['class.выдача.lateShift']);
  });

  it('marksNote называет сдвиг клиента словами', () => {
    const net = setMark(setMark(net0(), 'class.выдача.lateShift', { tag: 'assumed' }), 'source.lateScale', { tag: 'interview' });
    const s = marksNote(net)!;
    expect(s).toMatch(/класс «выдача» \(сдвиг клиента\)/);
    expect(s).toMatch(/вход \(растяжка опоздания\)/);
  });

  it('sweepPlan: вилка сдвига — две сети с полем на краях', () => {
    const net = setMark(net0(), 'class.выдача.lateShift', { tag: 'assumed', lo: -2, hi: 3 });
    const plan = sweepPlan(net);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.base).toBe(0);
    expect(plan[0]!.lo.net.source.classes![0]!.appointment!.lateShift).toBe(-2);
    expect(plan[0]!.hi.net.source.classes![0]!.appointment!.lateShift).toBe(3);
  });

  it('rangeProblem: сдвиг у exponential/lognormal не выразить — отказ с причиной; растяжка — можно', () => {
    const net = net0();
    net.source.appointment = { lateness: { kind: 'exponential', mean: 2 } };
    expect(rangeProblem(net, 'source.lateShift', { tag: 'assumed', lo: -1, hi: 1 })).toMatch(/exponential.*empirical/);
    expect(rangeProblem(net, 'source.lateScale', { tag: 'assumed', lo: 0.5, hi: 2 })).toBeNull();
    const refused: string[] = [];
    expect(sweepPlan(setMark(net, 'source.lateShift', { tag: 'assumed', lo: -1, hi: 1 }), refused)).toHaveLength(0);
    expect(refused.join(' ')).toMatch(/exponential/);
  });

  it('края: вилка сдвига 0…1 у exponential — тоже отказ; у класса без записи — отказ; freeParams говорит почему', () => {
    const net = net0();
    net.source.appointment = { lateness: { kind: 'exponential', mean: 2 } };
    expect(rangeProblem(net, 'source.lateShift', { tag: 'assumed', lo: 0, hi: 1 })).toMatch(/exponential/);
    expect(rangeProblem(net, 'source.lateShift', { tag: 'assumed', lo: -1, hi: 0 })).toMatch(/exponential/);
    expect(rangeProblem(net, 'source.lateShift', { tag: 'assumed', lo: 0, hi: 0 })).toBeNull();
    const ln = net0(); ln.source.appointment = { lateness: { kind: 'lognormal', mean: 2, cv: 1 } };
    expect(rangeProblem(ln, 'source.lateShift', { tag: 'assumed', lo: -1, hi: 1 })).toMatch(/lognormal/);
    expect(rangeProblem(net0(), 'class.приёмка.lateScale', { tag: 'assumed', lo: 0.5, hi: 2 })).toMatch(/приёмка.*нет прихода по записи/);
    const notes: string[] = [];
    const marked = { ...net, params: { 'source.lateShift': { tag: 'assumed' as const, lo: -1, hi: 1 }, 'source.lateScale': { tag: 'assumed' as const, lo: 0.5, hi: 2 } } };
    expect(freeParams(marked, notes).map((p) => p.path)).toEqual(['source.lateScale']);
    expect(notes.join(' ')).toMatch(/source\.lateShift.*exponential.*не подгоняется/);
  });

  it('класс с id «to»: путь class.to.lateShift — сдвиг класса, а не доля перехода', () => {
    const net = net0();
    net.source.classes![0]!.id = 'to';
    expect(paramValue(net, 'class.to.lateShift')).toBe(0);
    expect(withParam(net, 'class.to.lateShift', 2).source.classes![0]!.appointment!.lateShift).toBe(2);
  });

  it('метки на холсте: метка класса не считается числом шага с id «class»; ↶ возвращает метку сдвига', async () => {
    const { assumedCount, restoreMarks } = await import('./param-marks.js');
    const net = net0();
    net.stations[0]!.id = 'class';
    net.source.route = 'class';
    net.source.classes![0]!.appointment!.measureAt = { station: 'class', at: 'start' };
    const m = setMark(net, 'class.выдача.lateShift', { tag: 'assumed' });
    expect(assumedCount(m, 'class')).toBe(0);
    // undo: it was 0 without a mark → edited to 1 with the "assumed" mark → reverting to 0 restores "unmarked"
    const before = net0();
    const cur = setMark(withParam(before, 'source.lateShift', 1), 'source.lateShift', { tag: 'assumed' });
    expect(restoreMarks(before, before.params, cur).params?.['source.lateShift']).toBeUndefined();
    // the number did not change — the mark stays
    expect(restoreMarks(withParam(before, 'source.lateShift', 1), before.params, cur).params?.['source.lateShift']).toEqual({ tag: 'assumed' });
  });

  it('торнадо: рычага нет — вилка в unusedRanges с причиной', () => {
    const net = setMark(net0(), 'class.выдача.lateScale', { tag: 'assumed', lo: 0.3, hi: 3 });
    const u = unusedRanges(net, true);
    expect(u).toHaveLength(1);
    expect(u[0]!.path).toBe('class.выдача.lateScale');
    expect(u[0]!.why).toMatch(/сдвиг клиента: рычаг торнадо не заведён — вилка идёт в перебор и калибровку/);
  });
});

describe('сдвиг клиента: в движок (toNetworkCfg)', () => {
  it('empirical: x\' = shift + scale·x; q не трогается; служебных полей в движке нет', () => {
    const net = net0();
    net.source.classes![0]!.appointment!.lateShift = 0.5;
    net.source.classes![0]!.appointment!.lateScale = 2;
    const cls = srcOf(net).classes![0]!.appointment!;
    // the reference by hand: (0,-2)→-3.5; (0.02,-1)→-1.5; (0.5,1.2)→2.9; (0.78,3)→6.5; (0.96,12)→24.5; (1,30)→60.5
    expect(cls.lateness.points).toEqual([[0, -3.5], [0.02, -1.5], [0.5, 2.9], [0.78, 6.5], [0.96, 24.5], [1, 60.5]]);
    expect(cls).not.toHaveProperty('lateShift');
    expect(cls).not.toHaveProperty('lateScale');
    // the source has no such fields — passed through as is
    expect(srcOf(net).appointment!.lateness.points).toEqual(PTS);
    // the Designer's network is untouched
    expect((net.source.classes![0]!.appointment!.lateness as { points: Array<[number, number]> }).points).toEqual(PTS);
  });

  it('deterministic: mean\' = shift + scale·mean; exponential/lognormal — только растяжка (mean·scale)', () => {
    const net = net0();
    net.source.appointment = { lateness: { kind: 'deterministic', mean: 2 }, lateShift: -3, lateScale: 0.5 };
    expect(srcOf(net).appointment!.lateness).toEqual({ kind: 'deterministic', mean: -2 });
    net.source.appointment = { lateness: { kind: 'lognormal', mean: 2, cv: 0.7 }, lateScale: 1.5 };
    expect(srcOf(net).appointment!.lateness).toEqual({ kind: 'lognormal', mean: 3, cv: 0.7 });
    net.source.appointment = { lateness: { kind: 'exponential', mean: 2 }, lateShift: 0, lateScale: 3 };
    expect(srcOf(net).appointment!.lateness).toEqual({ kind: 'exponential', mean: 6 });
  });

  it('класс со своим профилем (SRC_<id>) получает преобразованные точки', () => {
    const net = net0();
    net.source.classes![0]!.profile = { kind: 'piecewise', steps: [{ until: 24, rate: 0.3 }], after: 'repeat' };
    net.source.classes![0]!.appointment!.lateShift = 1;
    const own = toNetworkCfg(net).nodes.find((n) => n.id.endsWith('_выдача')) as unknown as Src;
    expect(own.classes![0]!.appointment!.lateness.points![0]).toEqual([0, -1]);
    expect(own.classes![0]!.appointment).not.toHaveProperty('lateShift');
  });

  it('без полей — объект appointment в движке тот же, что раньше (ключей нет)', () => {
    const cfg = JSON.stringify(toNetworkCfg(net0()));
    expect(cfg).not.toMatch(/lateShift|lateScale/);
  });

  it('валидатор: scale ≤ 0 / не число, shift не число — ошибка; shift ≠ 0 у exponential — ошибка с причиной', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const n = net0(); n.source.appointment!.lateScale = bad;
      expect(errs(n).join(' ')).toMatch(/lateScale/);
    }
    const s = net0(); s.source.classes![0]!.appointment!.lateShift = Number.NaN;
    expect(errs(s).join(' ')).toMatch(/выдача.*lateShift/);
    const e = net0(); e.source.appointment = { lateness: { kind: 'exponential', mean: 1 }, lateShift: 1 };
    expect(errs(e).join(' ')).toMatch(/lateShift.*exponential.*empirical/);
    const ok = net0(); ok.source.appointment!.lateShift = -5; ok.source.appointment!.lateScale = 0.2;
    expect(errs(ok)).toEqual([]);
  });

  it('импорт/экспорт: поля переживают круг JSON; битое — отказ импорта с причиной', () => {
    const net = net0();
    net.source.appointment!.lateShift = -0.25;
    net.source.classes![0]!.appointment!.lateScale = 1.75;
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.source.appointment).toEqual(net.source.appointment);
    expect(back.source.classes![0]!.appointment).toEqual(net.source.classes![0]!.appointment);
    const raw = JSON.parse(exportSandbox(net)) as { net: { source: { appointment: Record<string, unknown> } } };
    raw.net.source.appointment['lateShift'] = 'чуть';
    // a PARSE refusal (structural, with the field location), not only a late validator refusal
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/source\.appointment\.lateShift: ожидалось конечное число/);
    raw.net.source.appointment['lateShift'] = 0;
    raw.net.source.appointment['lateScale'] = -2;
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/lateScale/);
  });

  it('прогон: опоздание к плану сдвигается ровно на shift (deterministic, без очереди)', () => {
    const net = net0();
    net.source.classes![0]!.appointment = { lateness: { kind: 'deterministic', mean: 1 }, measureAt: { station: 'S1', at: 'start' }, lateShift: 0.75, lateScale: 2 };
    const r = simulate(toNetworkCfg(net), { seed: 3, warmup: 50, horizon: 500 }).appointment!;
    const g = r.find((x) => x.id === 'выдача')!;
    expect(g.n).toBeGreaterThan(50);
    expect(g.min).toBeCloseTo(2.75, 9);
    expect(g.max).toBeCloseTo(2.75, 9);
  });
});

describe('сдвиг клиента: живая калибровка', () => {
  const R = 5;
  const W = { warmup: 50, horizon: 2000 };
  const runWith = (seed: number): RunReps => async (net) => {
    const cfg = toNetworkCfg(net);
    const out: RunResult[] = [];
    for (let r = 0; r < R; r++) out.push(simulate(cfg, { seed, replication: r, ...W }));
    return out;
  };

  // a second seed combination — on it the mutation "phase 2 zeroes the error of matched targets" fails
  it.each([[4242, 20261109], [1, 12]])('цели lag.выдача.p50 и lag.выдача.over:3 (истина shift=0.5, scale=1.5; сид истины %i, сид прогона %i) → подгонка находит shift и scale', async (truthSeed, runSeed) => {
    const run = runWith(runSeed);
    const TRUE = { shift: 0.5, scale: 1.5 };
    const truthNet = withParam(withParam(net0(), 'class.выдача.lateShift', TRUE.shift), 'class.выдача.lateScale', TRUE.scale);
    const cfg = toNetworkCfg(truthNet);
    const truth: RunResult[] = [];
    for (let i = 0; i < R; i++) truth.push(simulate(cfg, { seed: truthSeed, replication: i, ...W }));
    const g = (x: RunResult) => x.appointment!.find((a) => a.id === 'выдача')!;
    const p50 = truth.reduce((a, x) => a + g(x).p50, 0) / R;
    const over3 = truth.reduce((a, x) => a + g(x).shares.find((s) => s.threshold === 3)!.share, 0) / R;
    // an independent check of the reference: the quantile of the points by hand — median L = 1.2 → 0.5 + 1.5·1.2 = 2.3;
    // P(0.5 + 1.5 L > 3) = P(L > 5/3) = 1 − (0.5 + 0.28·(5/3 − 1.2)/1.8) ≈ 0.4274
    // the sample (5 replications) is noisy around the theory — on the second seed combination p50 = 2.357
    expect(Math.abs(p50 - 2.3)).toBeLessThan(0.1);
    expect(Math.abs(over3 - 0.4274)).toBeLessThan(0.05);

    let net = net0();
    net = setMark(net, 'class.выдача.lateShift', { tag: 'assumed', lo: -2, hi: 3, source: 'со слов старшего' });
    net = setMark(net, 'class.выдача.lateScale', { tag: 'interview', lo: 0.3, hi: 3 });
    net = { ...net, calibration: [{ metric: 'lag.выдача.p50', target: p50, tol: 0.02 }, { metric: 'lag.выдача.over:3', target: over3, tol: 0.004 }] };
    expect(freeParams(net).map((p) => p.path).sort()).toEqual(['class.выдача.lateScale', 'class.выдача.lateShift']);
    const rep = await calibrate(net, run, { budget: 120 });
    expect(rep.status).toBe('matched');
    const shift = rep.params.find((p) => p.path === 'class.выдача.lateShift')!.fitted;
    const scale = rep.params.find((p) => p.path === 'class.выдача.lateScale')!.fitted;
    // the base was shift 0, scale 1 — the fit moved towards the truth (instead of staying at the base)
    expect(Math.abs(shift - TRUE.shift)).toBeLessThan(0.35);
    expect(Math.abs(scale - TRUE.scale)).toBeLessThan(0.25);
    expect(Math.abs(scale - 1)).toBeGreaterThan(0.2);
    // an independent oracle (without the engine): the quantile function of the points computed by hand from the fitted numbers.
    // p50 = shift + scale·1.2; the threshold (3 − shift)/scale on the segment [1.2; 3] ↔ q = 0.5 + 0.28·(x − 1.2)/1.8
    const qOf = (x: number): number => 0.5 + 0.28 * (x - 1.2) / 1.8;
    // the fitted numbers yield the TARGETS (taken on a sample), not the theory: target and theory differ by sampling noise
    expect(Math.abs(shift + scale * 1.2 - p50)).toBeLessThan(0.08);
    expect(Math.abs((1 - qOf((3 - shift) / scale)) - over3)).toBeLessThan(0.02);
    // the field is written into the network; the mark stays an assumption, the source is appended
    expect(rep.net!.source.classes![0]!.appointment!.lateShift).toBe(shift);
    expect(rep.net!.params!['class.выдача.lateShift']!.source).toMatch(/со слов старшего; подогнано калибровкой/);
  });

  it('замер сдвига не подгоняется', () => {
    let net = net0();
    net = setMark(net, 'class.выдача.lateShift', { tag: 'measured', lo: -2, hi: 3 });
    expect(freeParams(net)).toEqual([]);
  });
});

describe('ревью e276393: переполнение и мёртвая метка сдвига', () => {
  it('lateScale, уводящий точки в бесконечность, — ошибка валидатора до прогона', async () => {
    const { validateSandbox } = await import('./sandbox.js');
    const n = withParam(net0(), 'class.выдача.lateScale', 1e307);
    expect(validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text).join(' ')).toMatch(/после lateShift\/lateScale сдвиг негоден/);
  });
  it('метка сдвига класса без прихода по записи — в «вилках без рычага» не числится (не «не менее»)', async () => {
    const { unusedRanges } = await import('./sensitivity.js');
    let n = setMark(net0(), 'class.выдача.lateScale', { tag: 'interview', lo: 0.5, hi: 2 });
    expect(unusedRanges(n, true).some((x) => x.path === 'class.выдача.lateScale' && x.acts)).toBe(true);
    // remove the appointment from the class — the mark is dead
    n = { ...n, source: { ...n.source, classes: n.source.classes!.map((c) => { const { appointment: _a, ...rest } = c; return rest; }) } };
    expect(unusedRanges(n, true).some((x) => x.path === 'class.выдача.lateScale')).toBe(false);
  });
});

describe('ревью e276393 L1: фаза 2 не жжёт бюджет, когда фаза 1 упёрлась в углы вилок', () => {
  it('недостижимая цель, оба числа на краях — прогонов как без фазы 2 (меньше бюджета)', async () => {
    const run: RunReps = async (net) => {
      const cfg = toNetworkCfg(net);
      const out: RunResult[] = [];
      for (let r = 0; r < 3; r++) out.push(simulate(cfg, { seed: 5, replication: r, warmup: 20, horizon: 400 }));
      return out;
    };
    let n = net0();
    // a single performer: both numbers increase waiting — phase 1 drives both to the upper edges (a cube corner)
    n = { ...n, stations: n.stations.map((x, i) => (i === 0 ? { ...x, servers: 1 } : x)) };
    n = setMark(n, 'S1.serviceMean', { tag: 'assumed', lo: 0.05, hi: 0.15 });
    n = setMark(n, 'source.lambda', { tag: 'assumed', lo: 1, hi: 5 });
    n = { ...n, calibration: [{ metric: 'S1.wqP95', target: 500, tol: 1 }] };
    const rep = await calibrate(n, run, { budget: 40 });
    expect(rep.status).toBe('partial');
    expect(rep.params.every((p) => p.atBound !== null)).toBe(true);
    // phase 1 ≈ 17 runs; with phase 2 in the corner — the whole budget of 40
    expect(rep.evals).toBeLessThan(30);
  });
});
