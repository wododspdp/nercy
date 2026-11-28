/**
 * Projects: Monte Carlo against CPM (exactly), PERT (mean and variance of a chain), formulas for U(0,1) and the distributions.
 */
import { describe, it, expect } from 'vitest';
import { mulberry32 } from '@ops/core';
import { parseProject, simulateProjects, cpm, nearestRank, sampleDur, durMean, durVar, classicPertVar, topoOrder, PROJECT_KIND, type ProjectInput, type Dur } from './project-sim.js';

const base = (over: Record<string, unknown>): Record<string, unknown> => ({ kind: PROJECT_KIND, version: 1, ...over });
const inp = (over: Record<string, unknown>): ProjectInput => {
  const p = parseProject(base(over));
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  return p.input;
};
const c = (value: number): Dur => ({ kind: 'const', value });
const U01: Dur = { kind: 'uniform', a: 0, b: 1 };

/** a textbook graph: A3; B2←A; C4←A; D2←B,C; E3←B */
const TEXTBOOK = [
  { id: 'A', duration: c(3) },
  { id: 'B', duration: c(2), deps: ['A'] },
  { id: 'C', duration: c(4), deps: ['A'] },
  { id: 'D', duration: c(2), deps: ['B', 'C'] },
  { id: 'E', duration: c(3), deps: ['B'] },
];

describe('П7 проекты: CPM — точно', () => {
  it('учебный граф: ES/EF/LS/LF/резерв и критический путь A→C→D, финиш 9', () => {
    const i = inp({ projects: [{ id: 'P', tasks: TEXTBOOK }], replications: 5 });
    const r = cpm(i.projects[0]!, [3, 2, 4, 2, 3]);
    expect(r.finish).toBe(9);
    expect(r.tasks.map((t) => [t.id, t.es, t.ef, t.ls, t.lf, t.slack])).toEqual([
      ['A', 0, 3, 0, 3, 0], ['B', 3, 5, 4, 6, 1], ['C', 3, 7, 3, 7, 0], ['D', 7, 9, 7, 9, 0], ['E', 5, 8, 6, 9, 1],
    ]);
    expect(r.tasks.filter((t) => t.critical).map((t) => t.id)).toEqual(['A', 'C', 'D']);
    expect(r.criticalPath).toEqual(['A', 'C', 'D']);
  });
  it('постоянные длительности: МК = CPM в каждом повторе (σ 0, все квантили 9, P(≤9)=1, P(≤8.99)=0)', () => {
    const r = simulateProjects(inp({ projects: [{ id: 'P', deadline: 9, tasks: TEXTBOOK }], replications: 50 }));
    const p = r.projects[0]!;
    expect([p.mc.mean, p.mc.sd, p.mc.min, p.mc.max]).toEqual([9, 0, 9, 9]);
    expect(p.mc.quantiles.map((q) => q.finish)).toEqual([9, 9, 9]);
    expect(p.mc.probByDeadline).toBe(1);
    expect(p.pert).toEqual({ mean: 9, sd: 0, probByDeadline: 1 });
    expect(p.mc.criticality).toEqual([{ id: 'A', share: 1 }, { id: 'B', share: 0 }, { id: 'C', share: 1 }, { id: 'D', share: 1 }, { id: 'E', share: 0 }]);
    const r2 = simulateProjects(inp({ projects: [{ id: 'P', deadline: 8.99, tasks: TEXTBOOK }], replications: 50 }));
    expect(r2.projects[0]!.mc.probByDeadline).toBe(0);
    expect(r2.projects[0]!.pert.probByDeadline).toBe(0);
  });
  it('старт проекта сдвигает PERT-оценку и CPM по средним (цепочка pert, start 5 → 5 + Σμ)', () => {
    const r = simulateProjects(inp({ replications: 200, projects: [{ id: 'P', start: 5, tasks: [{ id: 'A', duration: { kind: 'pert', a: 2, m: 4, b: 9 } }, { id: 'B', duration: { kind: 'pert', a: 1, m: 3, b: 5 }, deps: ['A'] }] }] }));
    expect(r.projects[0]!.pert.mean).toBeCloseTo(12.5, 12);
    expect(r.projects[0]!.cpm.finish).toBeCloseTo(12.5, 12);
    expect(r.projects[0]!.mc.min).toBeGreaterThanOrEqual(8);
  });
  it('старт проекта сдвигает всё расписание на start', () => {
    const r = simulateProjects(inp({ projects: [{ id: 'P', start: 10, tasks: TEXTBOOK }], replications: 3 }));
    expect(r.projects[0]!.mc.mean).toBe(19);
    expect(r.projects[0]!.cpm.tasks[3]!.es).toBe(17);
  });
});

describe('П7 проекты: PERT и формулы Монте-Карло', () => {
  const chain: Dur[] = [{ kind: 'pert', a: 2, m: 4, b: 9 }, { kind: 'pert', a: 1, m: 3, b: 5 }, { kind: 'pert', a: 3, m: 6, b: 12 }];
  it('цепочка PERT: среднее МК → Σ(a+4m+b)/6 = 14, дисперсия → Σ(μ−a)(b−μ)/7', () => {
    const n = 20_000;
    const r = simulateProjects(inp({ seed: 3, replications: n, projects: [{ id: 'P', deadline: 15, tasks: chain.map((d, i) => ({ id: `T${i}`, duration: d, ...(i > 0 ? { deps: [`T${i - 1}`] } : {}) })) }] }));
    const p = r.projects[0]!;
    const mu = chain.reduce((a, d) => a + durMean(d), 0);
    const v = chain.reduce((a, d) => a + durVar(d), 0);
    expect(mu).toBeCloseTo(14, 12);
    expect(v).toBeCloseTo((2.5 * 4.5 + 2 * 2 + 3.5 * 5.5) / 7, 12);
    expect(Math.abs(p.mc.mean - mu)).toBeLessThan(4 * Math.sqrt(v / n));
    expect(Math.abs(p.mc.sd ** 2 / v - 1)).toBeLessThan(0.05);
    // the PERT estimate: the mean is exact, σ is the classic √Σ((b−a)/6)²
    expect(p.pert.mean).toBeCloseTo(14, 12);
    expect(p.pert.sd).toBeCloseTo(Math.sqrt((7 / 6) ** 2 + (4 / 6) ** 2 + (9 / 6) ** 2), 12);
    expect(p.cpm.finish).toBeCloseTo(14, 12);
    // on a chain Jensen's inequality is an equality: the MC mean = CPM over the means
    expect(Math.abs(p.mc.mean - p.cpm.finish)).toBeLessThan(4 * Math.sqrt(v / n));
  });
  it('две параллельные U(0,1): P(финиш ≤ t) = t²; цепочка двух U(0,1): P(≤ t) = t²/2', () => {
    const n = 40_000;
    const se = (p: number): number => 4 * Math.sqrt(p * (1 - p) / n);
    const par = simulateProjects(inp({ seed: 5, replications: n, projects: [{ id: 'P', deadline: 0.6, tasks: [{ id: 'X', duration: U01 }, { id: 'Y', duration: U01 }] }] }));
    expect(Math.abs(par.projects[0]!.mc.probByDeadline! - 0.36)).toBeLessThan(se(0.36));
    // quantile p: t = √p
    expect(Math.abs(par.projects[0]!.mc.quantiles[1]!.finish - Math.sqrt(0.8))).toBeLessThan(0.01);
    const ser = simulateProjects(inp({ seed: 5, replications: n, projects: [{ id: 'P', deadline: 0.8, tasks: [{ id: 'X', duration: U01 }, { id: 'Y', duration: U01, deps: ['X'] }] }] }));
    expect(Math.abs(ser.projects[0]!.mc.probByDeadline! - 0.32)).toBeLessThan(se(0.32));
  });
  it('закон Йенсена: параллельные пути — среднее МК больше CPM по средним (слияние сдвигает срок)', () => {
    const tasks = [0, 1, 2, 3].map((i) => ({ id: `T${i}`, duration: { kind: 'pert', a: 5, m: 10, b: 20 } }));
    const r = simulateProjects(inp({ seed: 2, replications: 5000, projects: [{ id: 'P', deadline: 11, tasks }] }));
    const p = r.projects[0]!;
    expect(p.mc.mean - p.cpm.finish).toBeGreaterThan(1);
    // PERT over a single path is more optimistic than MC
    expect(p.pert.probByDeadline!).toBeGreaterThan(p.mc.probByDeadline! + 0.2);
    // criticality is split among four identical paths
    for (const t of p.mc.criticality) expect(Math.abs(t.share - 0.25)).toBeLessThan(0.04);
    // a tie of CPM paths — the first in input order
    expect(p.cpm.criticalPath).toEqual(['T0']);
  });
  it('сэмплеры: средние треугольного (a+m+b)/3, PERT (a+4m+b)/6, равномерного; вырожденные — константа', () => {
    const rng = mulberry32(17);
    const avg = (d: Dur): number => { let s = 0; for (let i = 0; i < 100_000; i++) s += sampleDur(d, rng); return s / 100_000; };
    expect(avg({ kind: 'triangular', a: 1, m: 2, b: 6 })).toBeCloseTo(3, 1);
    expect(avg({ kind: 'pert', a: 1, m: 2, b: 9 })).toBeCloseTo(3, 1);
    expect(avg({ kind: 'uniform', a: 2, b: 4 })).toBeCloseTo(3, 1);
    expect(sampleDur({ kind: 'pert', a: 4, m: 4, b: 4 }, rng)).toBe(4);
    expect(sampleDur({ kind: 'triangular', a: 4, m: 4, b: 4 }, rng)).toBe(4);
    expect(durVar({ kind: 'triangular', a: 0, m: 0, b: 1 })).toBeCloseTo(1 / 18, 12);
    // all six terms (a²+m²+b²−am−ab−mb)/18: (1+4+36−2−6−12)/18
    expect(durVar({ kind: 'triangular', a: 1, m: 2, b: 6 })).toBeCloseTo(21 / 18, 12);
    expect(durVar({ kind: 'uniform', a: 0, b: 1 })).toBeCloseTo(1 / 12, 12);
    expect(classicPertVar({ kind: 'pert', a: 0, m: 1, b: 6 })).toBe(1);
    expect(classicPertVar(c(5))).toBe(0);
    // a non-pert kind gets the exact variance, not ((b−a)/6)²
    expect(classicPertVar({ kind: 'uniform', a: 0, b: 6 })).toBe(3);
    expect(classicPertVar({ kind: 'triangular', a: 1, m: 2, b: 6 })).toBeCloseTo(21 / 18, 12);
  });
  it('квантиль ближайшего ранга ⌈p·n⌉', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect([nearestRank(xs, 0.5), nearestRank(xs, 0.8), nearestRank(xs, 0.81), nearestRank(xs, 0.01), nearestRank(xs, 0.999)]).toEqual([5, 8, 9, 1, 10]);
  });
});

describe('П7 проекты: портфель и загрузка людей', () => {
  it('одна задача: загрузка = units в каждом окне; перегруз — строго больше численности', () => {
    const mk = (count: number) => simulateProjects(inp({ replications: 3, people: [{ role: 'dev', count }], projects: [{ id: 'P', tasks: [{ id: 'X', duration: c(4), needs: [{ role: 'dev', units: 2 }] }] }] }));
    const r1 = mk(1); const r2 = mk(2);
    expect(r1.buckets).toBe(4);
    expect(r1.load[0]!.meanLoad).toEqual([2, 2, 2, 2]);
    expect(r1.load[0]!.overloadProb).toEqual([1, 1, 1, 1]);
    expect(r1.load[0]!.overloadAnyShare).toBe(1);
    expect(r2.load[0]!.overloadProb).toEqual([0, 0, 0, 0]);
    expect(r2.load[0]!.overloadAnyShare).toBe(0);
    expect(r2.load[0]!.peakMeanLoad).toBe(2);
  });
  it('дробное перекрытие с окном: задача [0.5, 2.5) даёт 0.5, 1, 0.5', () => {
    const r = simulateProjects(inp({ replications: 2, people: [{ role: 'dev', count: 3 }], projects: [{ id: 'P', tasks: [{ id: 'W', duration: c(0.5) }, { id: 'X', duration: c(2), deps: ['W'], needs: [{ role: 'dev', units: 1 }] }] }] }));
    expect(r.load[0]!.meanLoad).toEqual([0.5, 1, 0.5]);
  });
  it('два проекта на общих людях: перегруз только там, где они идут одновременно', () => {
    const r = simulateProjects(inp({
      replications: 2, bucket: 2, people: [{ role: 'qa', count: 1 }],
      projects: [
        { id: 'P1', tasks: [{ id: 'X', duration: c(4), needs: [{ role: 'qa', units: 1 }] }] },
        { id: 'P2', start: 2, tasks: [{ id: 'Y', duration: c(4), needs: [{ role: 'qa', units: 1 }] }] },
      ],
    }));
    expect(r.buckets).toBe(3);
    expect(r.load[0]!.meanLoad).toEqual([1, 2, 1]);
    expect(r.load[0]!.overloadProb).toEqual([0, 1, 0]);
    expect(r.portfolio.mean).toBe(6);
    expect(r.projects.map((p) => p.mc.mean)).toEqual([4, 6]);
  });
  it('тот же вход и сид → бит-в-бит; другой сид → другое', () => {
    const a = { seed: 4, replications: 500, people: [{ role: 'dev', count: 2 }], projects: [{ id: 'P', deadline: 20, tasks: [
      { id: 'A', duration: { kind: 'pert', a: 2, m: 3, b: 8 }, needs: [{ role: 'dev', units: 1 }] },
      { id: 'B', duration: { kind: 'triangular', a: 1, m: 5, b: 6 }, deps: ['A'], needs: [{ role: 'dev', units: 2 }] },
      { id: 'C', duration: { kind: 'uniform', a: 3, b: 9 }, deps: ['A'], needs: [{ role: 'dev', units: 1 }] },
    ] }] };
    expect(JSON.stringify(simulateProjects(inp(a)))).toBe(JSON.stringify(simulateProjects(inp(a))));
    expect(JSON.stringify(simulateProjects(inp({ ...a, seed: 5 })).projects)).not.toBe(JSON.stringify(simulateProjects(inp(a)).projects));
  });
});

describe('П7 проекты: вход', () => {
  const ok = { replications: 10, people: [{ role: 'dev', count: 1 }], projects: [{ id: 'P', tasks: TEXTBOOK }] };
  const bad = (over: Record<string, unknown>): Array<[string, string]> => { const p = parseProject(base({ ...ok, ...over })); return p.ok ? [] : p.errors.map((e) => [e.code, e.path]); };
  const withTasks = (tasks: unknown[]): Record<string, unknown> => ({ projects: [{ id: 'P', tasks }] });
  it('годный вход — без ошибок; умолчания — в допущения', () => {
    expect(bad({})).toEqual([]);
    const p = parseProject(base({ projects: [{ id: 'P', tasks: TEXTBOOK }] }));
    expect(p.ok && p.assumptions).toEqual(['replications = 2000 (условно: по умолчанию)', 'seed = 1 (условно: по умолчанию)', 'probabilities = 0.5, 0.8, 0.95 (условно: по умолчанию)', 'bucket = 1 (условно: окно загрузки — одна единица времени)']);
  });
  it('цикл, петля, неизвестная зависимость, дубль, неизвестная роль, a ≤ m ≤ b', () => {
    expect(bad(withTasks([{ id: 'A', duration: c(1), deps: ['B'] }, { id: 'B', duration: c(1), deps: ['A'] }]))).toEqual([['E_CYCLE', '/projects/0/tasks']]);
    expect(bad(withTasks([{ id: 'A', duration: c(1), deps: ['A'] }]))).toEqual([['E_CYCLE', '/projects/0/tasks/0/deps/0']]);
    expect(bad(withTasks([{ id: 'A', duration: c(1), deps: ['Z'] }]))).toEqual([['E_INPUT', '/projects/0/tasks/0/deps/0']]);
    expect(bad(withTasks([{ id: 'A', duration: c(1) }, { id: 'A', duration: c(1) }]))).toEqual([['E_INPUT', '/projects/0/tasks/1/id']]);
    expect(bad(withTasks([{ id: 'A', duration: c(1), needs: [{ role: 'ops', units: 1 }] }]))).toEqual([['E_INPUT', '/projects/0/tasks/0/needs/0/role']]);
    expect(bad(withTasks([{ id: 'A', duration: { kind: 'pert', a: 3, m: 2, b: 5 } }]))).toEqual([['E_INPUT', '/projects/0/tasks/0/duration/m']]);
    expect(bad(withTasks([{ id: 'A', duration: { kind: 'pert', a: 1, m: 2, b: 1.5 } }]))).toEqual([['E_INPUT', '/projects/0/tasks/0/duration/b']]);
    expect(bad(withTasks([{ id: 'A', duration: { kind: 'normal', mean: 1 } }]))).toEqual([['E_INPUT', '/projects/0/tasks/0/duration/kind']]);
    expect(bad({ extra: 1 })).toEqual([['E_INPUT', '/extra']]);
    expect(bad({ probabilities: [0.5, 1] })).toEqual([['E_INPUT', '/probabilities']]);
    expect(bad({ projects: [] })).toEqual([['E_INPUT', '/projects']]);
  });
  it('topoOrder: при равенстве — порядок входа; цикл — список задач в цикле', () => {
    const t = (id: string, deps: string[] = []) => ({ id, duration: c(1), deps, needs: [] });
    expect(topoOrder([t('A'), t('B', ['C']), t('C')])).toEqual({ order: [0, 2, 1] });
    // ready tasks are always taken by their index in the input, not by the time they became ready
    expect(topoOrder([t('X0', ['X3']), t('X1'), t('X2', ['X1']), t('X3')])).toEqual({ order: [1, 2, 3, 0] });
    expect(topoOrder([t('A'), t('B', ['C']), t('C', ['B'])])).toEqual({ cycle: ['B', 'C'] });
  });
  it('метки источников проходят в результат без изменений', () => {
    const r = simulateProjects(inp({ ...ok, replications: 2, marks: { '/projects/0/tasks/0/duration': { source: 'эксперт' } } }));
    expect(r.marks).toEqual({ '/projects/0/tasks/0/duration': { source: 'эксперт' } });
  });
});
