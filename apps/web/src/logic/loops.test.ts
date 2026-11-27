/**
 * Loops: returns for rework — which edges, how many times visits grow, when the formula is not honest.
 * The first criterion (BFS "the target is not farther from the entry") was refuted by counterexamples — they are locks here.
 */
import { describe, it, expect } from 'vitest';
import { loopEdges, loopMultiplier, loopMultiplierInto, loopFormulaRefusal, backEdgeKeys, reworkTargets } from './loops.js';
import { systemHeadline } from './system-headline.js';
import { backLoopPath } from '../components/NetworkCanvas.js';
import { SANDBOX_SINK, type SandboxNet, type SandboxStation } from './sandbox.js';

const st = (id: string, out: SandboxStation['out'], extra: Partial<SandboxStation> = {}): SandboxStation => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, out, ...extra });
const net = (stations: SandboxStation[], extra: Partial<SandboxNet> = {}): SandboxNet => ({ source: { lambda: 0.8, cv: 1 }, stations, ...extra });
const rework = (p: number) => net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: SANDBOX_SINK, prob: 1 - p }, { to: 'S1', prob: p }])]);
const pairs = (n: SandboxNet) => loopEdges(n).map((e) => `${e.from}->${e.to}`);

describe('loopEdges — обратные рёбра обхода', () => {
  it('настоящий возврат S2 → S1', () => { expect(pairs(rework(0.2))).toEqual(['S2->S1']); });
  it('ревью: ранний выход в SINK не делает поздний выход «возвратом»', () => {
    const n = net([st('S1', [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'S2', prob: 0.3 }]), st('S2', [{ to: 'S3', prob: 1 }]), st('S3', [{ to: 'S2', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }])]);
    expect(pairs(n)).toEqual(['S3->S2']);
  });
  it('ревью: пропуск шага (S1 → S3 мимо S2) — не возврат', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 0.7 }, { to: 'S3', prob: 0.3 }]), st('S2', [{ to: 'S3', prob: 1 }]), st('S3', [{ to: SANDBOX_SINK, prob: 1 }])]);
    expect(pairs(n)).toEqual([]);
  });
  it('ревью: связь между параллельными ветками на одной глубине — не возврат', () => {
    const n = net([st('S1', [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5 }]), st('A', [{ to: 'B', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }]), st('B', [{ to: SANDBOX_SINK, prob: 1 }])]);
    expect(pairs(n)).toEqual([]);
  });
  it('ревью: ребро с долей 0 — не путь и не возврат', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: 'S1', prob: 0 }, { to: SANDBOX_SINK, prob: 1 }])]);
    expect(pairs(n)).toEqual([]);
  });
  it('ревью: петля через дорогу видна (холст — дуга)', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: 'T1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }])], { transits: [{ id: 'T1', out: [{ to: 'S1', prob: 1 }] } as never] });
    expect(pairs(n)).toEqual(['T1->S1']);
    expect(backEdgeKeys(n).has('T1->S1')).toBe(true);
  });
  it('самопетля — возврат; с политикой повторов — помечена как повтор, не доработка', () => {
    const self = net([st('S1', [{ to: 'S1', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.7 }])]);
    expect(loopEdges(self)).toEqual([{ from: 'S1', to: 'S1', prob: 0.3, self: true, retry: false }]);
    const retry = net([st('S1', [{ to: 'S1', prob: 0.5, retry: { maxAttempts: 3 } }, { to: SANDBOX_SINK, prob: 0.5 }])]);
    expect(loopEdges(retry)[0]!.retry).toBe(true);
  });
});

describe('loopMultiplier', () => {
  it('одиночный возврат p — ровно 1/(1 − p)', () => {
    expect(loopMultiplier(rework(0.2), { from: 'S2', to: 'S1' })).toBeCloseTo(1.25, 9);
    expect(loopMultiplier(rework(0.15), { from: 'S2', to: 'S1' })).toBeCloseTo(1 / 0.85, 9);
  });
  it('ревью: петля на 30%-ветке — множитель участка тот же 1,25 (а не «проходы на пришедшую» 0,375)', () => {
    const n = net([st('S1', [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'S2', prob: 0.3 }]), st('S2', [{ to: 'S3', prob: 1 }]), st('S3', [{ to: 'S2', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }])]);
    expect(loopMultiplier(n, { from: 'S3', to: 'S2' })).toBeCloseTo(1.25, 9);
  });
  it('ревью: отказы (места ожидания) и уходы (терпение) — формула не честна, null с причиной', () => {
    const cap = rework(0.2); cap.stations[0]!.inputCap = 1;
    expect(loopMultiplier(cap, { from: 'S2', to: 'S1' })).toBeNull();
    expect(loopFormulaRefusal(cap)).toMatch(/отказы/);
    const pat = rework(0.2); pat.source.patienceMean = 2;
    expect(loopFormulaRefusal(pat)).toMatch(/уходы/);
    const win = rework(0.2); win.stations[1]!.out[1]!.when = { period: 24, windows: [[9, 18]] } as never;
    expect(loopFormulaRefusal(win)).toMatch(/окна/);
  });
  it('петля без выхода — null (уравнения не решаются), не уверенное число', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: 'S1', prob: 1 }])]);
    expect(loopMultiplier(n, { from: 'S2', to: 'S1' })).toBeNull();
  });
});

describe('сводка: строка возвратов', () => {
  const r = { perStation: [{ id: 'S1', rho: 0.98, wq: 42 }], leadDist: { p50: 80, p95: 250 }, throughput: 0.79, dropped: 0, abandonedShare: 0, dlqShare: 0, scarce: null };
  const info = (n: SandboxNet) => {
    const edges = loopEdges(n);
    const rw = edges.filter((e) => !e.retry);
    const times = new Map([...new Set(rw.map((e) => e.to))].map((to) => [to, loopMultiplierInto(n, to, rw.filter((e) => e.to === to))] as const));
    return { edges, times, refusal: loopFormulaRefusal(n) };
  };
  it('возврат и его множитель; прямой связи и выходов в строке нет', () => {
    const l = systemHeadline(r, rework(0.2), 'S1', info(rework(0.2))).lines.find((x) => x.key === 'loops')!;
    expect(l.value).toBe('S2 → S1 20%: S1 проходится ×1,25');
    expect(l.value).not.toContain('SINK');
    // the note shown next to a computed multiplier used to go unchecked (a mutation survived)
    expect(l.note).toContain('проходит его в среднем столько раз');
    expect(l.note).not.toContain('не посчитать');
  });
  it('ревью: «не посчитать формулой» — только когда формула действительно отказала, с причиной', () => {
    const cap = rework(0.2); cap.stations[0]!.inputCap = 1;
    const l = systemHeadline(r, cap, 'S1', info(cap)).lines.find((x) => x.key === 'loops')!;
    expect(l.value).toBe('S2 → S1 20%');
    expect(l.note).toContain('отказы режут поток');
  });
  it('повтор попытки — не «возврат на доработку»; без возвратов строки нет', () => {
    const retry = net([st('S1', [{ to: 'S1', prob: 0.5, retry: { maxAttempts: 3 } }, { to: SANDBOX_SINK, prob: 0.5 }])]);
    expect(systemHeadline(r, retry, 'S1', info(retry)).lines.some((x) => x.key === 'loops')).toBe(false);
    expect(systemHeadline(r, rework(0), 'S1', info(rework(0))).lines.some((x) => x.key === 'loops')).toBe(false);
  });
});

describe('холст: дуга возврата', () => {
  it('дуга ниже обоих портов, подпись внизу', () => {
    const p = backLoopPath(600, 100, 0, 100);
    expect(p.labelY).toBeGreaterThan(200);
    expect(p.path.startsWith('M 600 100 C')).toBe(true);
  });
});

describe('ревью шага 2', () => {
  it('канонический обход: возврат не зависит от порядка выходов (прямая связь не подписывается «↩»)', () => {
    const a = net([st('S1', [{ to: 'S2', prob: 0.5 }, { to: 'S3', prob: 0.5 }]), st('S2', [{ to: 'S3', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }]), st('S3', [{ to: 'S2', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.7 }])]);
    const b = net([st('S1', [{ to: 'S3', prob: 0.5 }, { to: 'S2', prob: 0.5 }]), st('S2', [{ to: SANDBOX_SINK, prob: 0.5 }, { to: 'S3', prob: 0.5 }]), st('S3', [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'S2', prob: 0.3 }])]);
    expect(pairs(a)).toEqual(pairs(b));
  });
  it('цели возврата — шаги, из которых этот достижим: соседняя ветка не предлагается, шаг за пропуском — да', () => {
    const branches = net([st('S1', [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5 }]), st('A', [{ to: SANDBOX_SINK, prob: 1 }]), st('B', [{ to: SANDBOX_SINK, prob: 1 }])]);
    expect(reworkTargets(branches, 'A')).toEqual(['S1']);
    const skip = net([st('S1', [{ to: 'S2', prob: 0.7 }, { to: 'S4', prob: 0.3 }]), st('S2', [{ to: 'S3', prob: 1 }]), st('S3', [{ to: 'S4', prob: 1 }]), st('S4', [{ to: SANDBOX_SINK, prob: 1 }])]);
    expect(reworkTargets(skip, 'S4')).toEqual(['S3', 'S2', 'S1']);
  });
  it('два возврата на один шаг — множитель цели разом (фактические проходы), а не «по одному»', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: 'S3', prob: 0.8 }, { to: 'S1', prob: 0.2 }]), st('S3', [{ to: SANDBOX_SINK, prob: 0.7 }, { to: 'S1', prob: 0.3 }])]);
    const m = loopMultiplierInto(n, 'S1', [{ from: 'S2', to: 'S1' }, { from: 'S3', to: 'S1' }])!;
    // visits of S1 per job v solve v = 1 + 0.2v + 0.8·0.3v → v = 1/(1 − 0.44)
    expect(m).toBeCloseTo(1 / 0.56, 9);
  });
  it('отказы формулы по каждой причине названы (мутанты веток выживали)', () => {
    const cls = rework(0.2); cls.stations[1]!.out[1]!.probByClass = { R: 0.5 } as never;
    expect(loopFormulaRefusal(cls)).toMatch(/типам заявок/);
    const tr = net([st('S1', [{ to: 'T1', prob: 1 }])], { transits: [{ id: 'T1', out: [{ to: SANDBOX_SINK, prob: 1 }] } as never] });
    expect(loopFormulaRefusal(tr)).toMatch(/дороги/);
    const rt = rework(0.2); rt.stations[0]!.out[0]!.retry = { maxAttempts: 2 };
    expect(loopFormulaRefusal(rt)).toMatch(/повторы/);
  });
});

describe('доля возврата в сводке — как введена', () => {
  it('0,5% — не «1%»', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: SANDBOX_SINK, prob: 0.995 }, { to: 'S1', prob: 0.005 }])]);
    const edges = loopEdges(n);
    const r = { perStation: [{ id: 'S1', rho: 0.5, wq: 1 }], leadDist: { p50: 1, p95: 2 }, throughput: 0.8, dropped: 0, abandonedShare: 0, dlqShare: 0, scarce: null };
    const l = systemHeadline(r, n, 'S1', { edges, times: new Map([['S1', loopMultiplierInto(n, 'S1', edges)]]), refusal: null }).lines.find((x) => x.key === 'loops')!;
    expect(l.value.startsWith('S2 → S1 0,5%')).toBe(true);
  });
});

describe('повторное ревью 39dca26', () => {
  it('при уже существующей петле цели не включают шаги ниже по потоку (основная связь не переписывается)', () => {
    const n = net([st('S1', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: 'S3', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }]), st('S3', [{ to: SANDBOX_SINK, prob: 0.8 }, { to: 'S1', prob: 0.2 }])]);
    expect(reworkTargets(n, 'S2')).toEqual(['S1']);
  });
  it('равное расстояние — основная связь (большая доля) обходится первой и не получает «↩»', () => {
    const n = net([st('S1', [{ to: 'S3', prob: 0.7 }, { to: 'S2', prob: 0.3 }]), st('S3', [{ to: 'S2', prob: 1 }]), st('S2', [{ to: SANDBOX_SINK, prob: 0.8 }, { to: 'S3', prob: 0.2 }])]);
    expect(pairs(n)).toEqual(['S2->S3']);
  });
});
