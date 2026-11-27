/**
 * B2B funnel: every formula is a test; engine against formula (won flow λ·Π p, cycle time = Σ of stage
 * times with unlimited sellers, Little's law, Erlang C per stage — a Jackson network, wins by lead type).
 */
import { describe, it, expect } from 'vitest';
import { mmc } from '@ops/analytic';
import { validateFunnel, funnelFormula, funnelNetwork, funnelSimulate, funnelDefaultRun, wonTag, FUNNEL_KIND, type FunnelSpec } from './b2b-funnel.js';

const base = (over: Partial<FunnelSpec> = {}): FunnelSpec => ({
  kind: FUNNEL_KIND, leads: { rate: 2 }, dealValue: 100,
  stages: [
    { id: 'Q', work: { mean: 0.2 }, conversion: 0.5, sellers: 1 },
    { id: 'P', work: { mean: 0.5 }, delay: { mean: 3 }, conversion: 0.4, sellers: 2 },
    { id: 'C', work: { mean: 1 }, conversion: 0.6, sellers: 1 },
  ],
  ...over,
});
const unlimited = (s: FunnelSpec): FunnelSpec => ({ ...s, stages: s.stages.map((x) => ({ ...x, sellers: 'unlimited' as const })) });
const withClasses = (s: FunnelSpec): FunnelSpec => ({ ...s, classes: [{ id: 'hot', share: 0.3, conversion: [0.8, 0.6, 0.8], dealValue: 200 }, { id: 'cold', share: 0.7 }] });
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);

describe('П7 воронка: формула', () => {
  it('поток выигранных = λ·Π конверсий; вероятность выигрыша = Π; выручка = поток × цена', () => {
    const f = funnelFormula(base());
    expect(f.winProb).toBeCloseTo(0.5 * 0.4 * 0.6, 14);
    expect(f.wonRate).toBeCloseTo(2 * 0.12, 14);
    expect(f.revenueRate).toBeCloseTo(24, 12);
  });

  it('дошедшие, приход, нагрузка и загрузка по этапам', () => {
    const f = funnelFormula(base());
    expect(f.stages.map((s) => s.reach)).toEqual([1, 0.5, 0.2]);
    expect(f.stages.map((s) => s.arrivalRate)).toEqual([2, 1, 0.4]);
    expect(f.stages.map((s) => s.load)).toEqual([0.4, 0.5, 0.4]);
    expect(f.stages.map((s) => s.rho)).toEqual([0.4, 0.25, 0.4]);
    expect(f.maxRho).toBe(0.4);
    expect(f.poolRho).toBeNull();
  });

  it('время цикла без очередей = Σ (работа + ожидание клиента); время лида = Σ дошедшие × время; Литтл', () => {
    const f = funnelFormula(base());
    expect(f.cycleNoQueue).toBeCloseTo(0.2 + 3.5 + 1, 14);
    expect(f.leadTimeNoQueue).toBeCloseTo(0.2 + 0.5 * 3.5 + 0.2 * 1, 14);
    expect(f.wipNoQueue).toBeCloseTo(2 * f.leadTimeNoQueue, 14);
  });

  it('ожидание продавцов — Эрланг C этапа (M/M/n) при пуассоновском потоке и экспоненте; цикл = + Σ Wq', () => {
    const f = funnelFormula(base());
    const wq = [mmc(2, 5, 1).Wq, mmc(1, 2, 2).Wq, mmc(0.4, 1, 1).Wq];
    expect(f.stages.map((s) => s.wq)).toEqual(wq);
    expect(f.cycle).toBeCloseTo(f.cycleNoQueue + wq[0]! + wq[1]! + wq[2]!, 12);
    expect(f.leadTime).toBeCloseTo(1 * (0.2 + wq[0]!) + 0.5 * (3.5 + wq[1]!) + 0.2 * (1 + wq[2]!), 12);
    expect(f.wip).toBeCloseTo(2 * f.leadTime!, 12);
    expect(f.wqWhyNot).toBeNull();
  });

  it('неограниченные продавцы — ожидание 0, загрузки нет', () => {
    const f = funnelFormula(unlimited(base()));
    expect(f.stages.every((s) => s.wq === 0 && s.rho === null)).toBe(true);
    expect(f.cycle).toBe(f.cycleNoQueue);
  });

  it('формулы ожидания нет — когда не точна: cv лидов ≠ 1, cv работы ≠ 1, общий пул', () => {
    expect(funnelFormula(base({ leads: { rate: 2, cv: 0.5 } })).wqWhyNot).toMatch(/поток лидов/);
    const b = base(); b.stages[2]!.work.cv = 0.5;
    const f = funnelFormula(b);
    expect(f.stages[2]!.wq).toBeNull();
    expect(f.stages[0]!.wq).not.toBeNull();
    expect(f.cycle).toBeNull();
    expect(f.wqWhyNot).toMatch(/время работы/);
    const pool = base({ sellers: { count: 2 }, stages: base().stages.map(({ sellers: _s, ...x }) => x) });
    const fp = funnelFormula(pool);
    expect(fp.wqWhyNot).toMatch(/общий пул/);
    expect(fp.poolRho).toBeCloseTo((0.4 + 0.5 + 0.4) / 2, 14);
    expect(fp.maxRho).toBeCloseTo(0.65, 14);
    expect(fp.stages.every((s) => s.sellers === 'pool' && s.rho === null)).toBe(true);
  });

  it('типы лидов: у класса своя конверсия и цена; без своей — как у этапов', () => {
    const f = funnelFormula(withClasses(base()));
    const hot = f.classes.find((c) => c.id === 'hot')!;
    const cold = f.classes.find((c) => c.id === 'cold')!;
    expect(hot.winProb).toBeCloseTo(0.384, 14);
    expect(hot.wonRate).toBeCloseTo(2 * 0.3 * 0.384, 14);
    expect(hot.revenueRate).toBeCloseTo(2 * 0.3 * 0.384 * 200, 12);
    expect(cold.winProb).toBeCloseTo(0.12, 14);
    expect(cold.revenueRate).toBeCloseTo(2 * 0.7 * 0.12 * 100, 12);
    expect(f.wonRate).toBeCloseTo(hot.wonRate + cold.wonRate, 14);
    expect(f.stages[1]!.reach).toBeCloseTo(0.3 * 0.8 + 0.7 * 0.5, 14);
    expect(f.stages[2]!.reach).toBeCloseTo(0.3 * 0.8 * 0.6 + 0.7 * 0.5 * 0.4, 14);
  });

  it('длина прогона по умолчанию — от времени цикла', () => {
    expect(funnelDefaultRun(base())).toEqual({ warmup: 20 * 4.7, horizon: 420 * 4.7 });
    expect(funnelDefaultRun(base({ leads: { rate: 0.01 } }))).toEqual({ warmup: 2000, horizon: 42000 });
  });
});

describe('П7 воронка: сеть ядра', () => {
  it('этап — шаг с продавцами, ожидание клиента — дорога, отказ — выход; выигрыш помечен только на последнем', () => {
    const n = funnelNetwork(base());
    const ids = n.nodes.map((x) => `${x.id}:${x.kind}`);
    expect(ids).toEqual(['SRC:source', 'Q:station', 'P:station', 'P_wait:transit', 'C:station', 'SINK:sink']);
    const q = n.nodes[1] as { servers: number; out: Array<{ to: string; prob: number; tag?: string }> };
    expect(q.servers).toBe(1);
    expect(q.out).toEqual([{ to: 'P', prob: 0.5 }, { to: 'SINK', prob: 0.5 }]);
    expect((n.nodes[2] as { out: unknown }).out).toEqual([{ to: 'P_wait', prob: 1 }]);
    expect((n.nodes[3] as { out: unknown }).out).toEqual([{ to: 'C', prob: 0.4 }, { to: 'SINK', prob: 0.6 }]);
    expect((n.nodes[4] as { out: unknown }).out).toEqual([{ to: 'SINK', prob: 0.6, tag: wonTag('all') }, { to: 'SINK', prob: 0.4 }]);
    expect(n.resources).toBeUndefined();
  });

  it('конверсия 1 — без ребра отказа, 0 — без ребра дальше', () => {
    const b = base(); b.stages[0]!.conversion = 1; b.stages[1]!.conversion = 0;
    const n = funnelNetwork(b);
    expect((n.nodes[1] as { out: unknown }).out).toEqual([{ to: 'P', prob: 1 }]);
    expect((n.nodes[3] as { out: unknown }).out).toEqual([{ to: 'SINK', prob: 1 }]);
  });

  it('неограниченные продавцы — дорога; общий пул — шаги пула и N продавцов со всеми навыками', () => {
    expect(funnelNetwork(unlimited(base())).nodes[1]!.kind).toBe('transit');
    const pool = funnelNetwork(base({ sellers: { count: 3 }, stages: base().stages.map(({ sellers: _s, ...x }) => x) }));
    expect(pool.resources).toEqual([1, 2, 3].map((k) => ({ id: `SELLER${k}`, skills: { Q: 1, P: 1, C: 1 } })));
    expect((pool.nodes[1] as { staffedBy?: string }).staffedBy).toBe('pool');
  });

  it('типы лидов — классы с одним приоритетом и рёбра каждого класса со своей долей', () => {
    const n = funnelNetwork(withClasses(base()));
    expect((n.nodes[0] as { classes: unknown }).classes).toEqual([{ id: 'hot', share: 0.3, priority: 1 }, { id: 'cold', share: 0.7, priority: 1 }]);
    expect((n.nodes[1] as { out: unknown }).out).toEqual([
      { to: 'P', prob: 0.8, classes: ['hot'] }, { to: 'SINK', prob: 1 - 0.8, classes: ['hot'] },
      { to: 'P', prob: 0.5, classes: ['cold'] }, { to: 'SINK', prob: 0.5, classes: ['cold'] },
    ]);
    const last = (n.nodes[4] as { out: Array<{ tag?: string; classes?: string[]; prob: number }> }).out;
    expect(last.filter((e) => e.tag !== undefined).map((e) => [e.tag, e.classes, e.prob])).toEqual([['won:hot', ['hot'], 0.8], ['won:cold', ['cold'], 0.6]]);
  });

  it('распределения: cv 1 — экспонента, 0 — ровно, иначе гамма; приход с cv — гамма', () => {
    const b = base({ leads: { rate: 2, cv: 0.5 } }); b.stages[0]!.work.cv = 0; b.stages[2]!.work.cv = 2;
    const n = funnelNetwork(b);
    expect((n.nodes[0] as { interarrival: unknown }).interarrival).toEqual({ kind: 'gamma', mean: 0.5, cv: 0.5 });
    expect((n.nodes[1] as { service: unknown }).service).toEqual({ kind: 'deterministic', mean: 0.2 });
    expect((n.nodes[2] as { service: unknown }).service).toEqual({ kind: 'exponential', mean: 0.5 });
    expect((n.nodes[4] as { service: unknown }).service).toEqual({ kind: 'gamma', mean: 1, cv: 2 });
    expect((funnelNetwork(base()).nodes[0] as { interarrival: unknown }).interarrival).toEqual({ kind: 'exponential', mean: 0.5 });
  });
});

describe('П7 воронка: движок против формулы', () => {
  const RUN = { seed: 7, R: 4, warmup: 200, horizon: 20200 };

  it('без очередей: поток выигранных = λ·Π p (в допуске), время цикла = Σ времён этапов, Литтл', () => {
    const spec = unlimited(base());
    const f = funnelFormula(spec);
    const s = funnelSimulate(spec, RUN);
    expect(rel(s.wonRate.mean, f.wonRate)).toBeLessThan(0.03);
    expect(rel(s.winShare.mean, f.winProb)).toBeLessThan(0.03);
    expect(rel(s.cycle.mean, f.cycleNoQueue)).toBeLessThan(0.02);
    expect(rel(s.leadTime.mean, f.leadTimeNoQueue)).toBeLessThan(0.02);
    expect(rel(s.wip.mean, f.wipNoQueue)).toBeLessThan(0.03);
    expect(s.littleGap).toBeLessThan(0.01);
    expect(rel(s.revenueRate.mean, f.revenueRate)).toBeLessThan(0.03);
    expect(s.stages.map((x) => rel(x.arrivalRate.mean, f.stages.find((y) => y.id === x.id)!.arrivalRate)).every((g) => g < 0.03)).toBe(true);
    expect(s.stages.every((x) => x.rho === null && x.wq!.mean === 0)).toBe(true);
  });

  it('с очередями (сеть Джексона): ожидание на этапе = Эрланг C, цикл = формула; загрузка = λ_i·w_i/n_i', () => {
    const spec = base();
    const f = funnelFormula(spec);
    const s = funnelSimulate(spec, RUN);
    for (const st of s.stages) {
      const fs = f.stages.find((y) => y.id === st.id)!;
      expect(rel(st.wq!.mean, fs.wq!), st.id).toBeLessThan(0.1);
      expect(rel(st.rho!.mean, fs.rho!), st.id).toBeLessThan(0.03);
    }
    expect(rel(s.cycle.mean, f.cycle!)).toBeLessThan(0.04);
    expect(rel(s.wonRate.mean, f.wonRate)).toBeLessThan(0.03);
    expect(s.littleGap).toBeLessThan(0.01);
  });

  it('типы лидов: поток выигранных по классу = λ·s_c·Π p_c', () => {
    const spec = withClasses(unlimited(base()));
    const f = funnelFormula(spec);
    const s = funnelSimulate(spec, RUN);
    for (const c of s.classes) expect(rel(c.wonRate.mean, f.classes.find((x) => x.id === c.id)!.wonRate), c.id).toBeLessThan(0.04);
    expect(rel(s.revenueRate.mean, f.revenueRate)).toBeLessThan(0.03);
    // with unlimited sellers the cycle time does not depend on the type — the same Σ
    for (const c of s.classes) expect(rel(c.cycle.mean, f.cycleNoQueue), c.id).toBeLessThan(0.03);
  });

  it('общий пул: загрузка продавцов = Σ нагрузок / N', () => {
    const spec = base({ sellers: { count: 2 }, stages: base().stages.map(({ sellers: _s, ...x }) => x) });
    const s = funnelSimulate(spec, RUN);
    expect(rel(s.poolRho!.mean, funnelFormula(spec).poolRho!)).toBeLessThan(0.03);
    expect(s.stages.every((x) => x.rho === null && x.wq !== null)).toBe(true);
    expect(rel(s.wonRate.mean, funnelFormula(spec).wonRate)).toBeLessThan(0.03);
  });

  it('тот же сид — бит-в-бит; другой сид — другое', () => {
    const spec = withClasses(base());
    const cfg = { seed: 11, R: 2, warmup: 50, horizon: 1050 };
    expect(JSON.stringify(funnelSimulate(spec, cfg))).toBe(JSON.stringify(funnelSimulate(spec, cfg)));
    expect(JSON.stringify(funnelSimulate(spec, { ...cfg, seed: 12 }))).not.toBe(JSON.stringify(funnelSimulate(spec, cfg)));
  });
});

describe('П7 воронка: проверка входа', () => {
  const codes = (x: unknown) => { const v = validateFunnel(x); return v.ok ? [] : v.issues.map((i) => `${i.code} ${i.path}`); };
  it('годный вход проходит', () => {
    expect(validateFunnel(base()).ok).toBe(true);
    expect(validateFunnel(withClasses(base())).ok).toBe(true);
    expect(validateFunnel(base({ sellers: { count: 2 }, stages: base().stages.map(({ sellers: _s, ...x }) => x) })).ok).toBe(true);
  });
  it('каждое нарушение — свой код и путь', () => {
    expect(codes(null)).toEqual(['E_FUNNEL_SHAPE /']);
    expect(codes({ ...base(), kind: 'x' })).toEqual(['E_FUNNEL_SHAPE /kind']);
    expect(codes({ ...base(), leads: undefined })).toEqual(['E_FUNNEL_SHAPE /leads']);
    expect(codes(base({ leads: { rate: 0 } }))).toEqual(['E_FUNNEL_RANGE /leads/rate']);
    expect(codes(base({ leads: { rate: 1, cv: 0 } }))).toEqual(['E_FUNNEL_RANGE /leads/cv']);
    expect(codes(base({ stages: [] }))).toEqual(['E_FUNNEL_SHAPE /stages']);
    const s = (f: (x: FunnelSpec) => void) => { const b = base(); f(b); return codes(b); };
    expect(s((b) => { b.stages[1]!.id = 'Q'; })).toEqual(['E_FUNNEL_ID /stages/1/id']);
    expect(s((b) => { b.stages[1]!.id = 'SINK'; })).toEqual(['E_FUNNEL_ID /stages/1/id']);
    expect(s((b) => { b.stages[1]!.id = '1x'; })).toEqual(['E_FUNNEL_SHAPE /stages/1/id']);
    expect(s((b) => { b.stages[0]!.work.mean = 0; })).toEqual(['E_FUNNEL_RANGE /stages/0/work/mean']);
    expect(s((b) => { b.stages[0]!.work.cv = -1; })).toEqual(['E_FUNNEL_RANGE /stages/0/work/cv']);
    expect(s((b) => { b.stages[1]!.delay = { mean: 0 }; })).toEqual(['E_FUNNEL_RANGE /stages/1/delay/mean']);
    expect(s((b) => { (b.stages[0] as { work: unknown }).work = 3; })).toEqual(['E_FUNNEL_SHAPE /stages/0/work']);
    expect(s((b) => { b.stages[0]!.conversion = 1.1; })).toEqual(['E_FUNNEL_RANGE /stages/0/conversion']);
    expect(s((b) => { b.stages[0]!.conversion = -0.1; })).toEqual(['E_FUNNEL_RANGE /stages/0/conversion']);
    expect(s((b) => { delete b.stages[0]!.sellers; })).toEqual(['E_FUNNEL_SELLERS /stages/0/sellers']);
    expect(s((b) => { b.stages[0]!.sellers = 1.5; })).toEqual(['E_FUNNEL_RANGE /stages/0/sellers']);
    expect(s((b) => { b.stages[0]!.sellers = 0; })).toEqual(['E_FUNNEL_RANGE /stages/0/sellers']);
    expect(s((b) => { b.sellers = { count: 2 }; })).toEqual(['E_FUNNEL_SELLERS /stages/0/sellers', 'E_FUNNEL_SELLERS /stages/1/sellers', 'E_FUNNEL_SELLERS /stages/2/sellers']);
    expect(s((b) => { b.sellers = { count: 0 }; b.stages.forEach((x) => delete x.sellers); })).toEqual(['E_FUNNEL_RANGE /sellers/count']);
    expect(s((b) => { b.classes = []; })).toEqual(['E_FUNNEL_SHAPE /classes']);
    expect(s((b) => { b.classes = [{ id: 'a', share: 0.5 }, { id: 'b', share: 0.4 }]; })).toEqual(['E_FUNNEL_SHARES /classes']);
    expect(s((b) => { b.classes = [{ id: 'a', share: 0.5 }, { id: 'a', share: 0.5 }]; })).toEqual(['E_FUNNEL_ID /classes/1/id']);
    expect(s((b) => { b.classes = [{ id: 'a', share: 1, conversion: [0.5] }]; })).toEqual(['E_FUNNEL_CLASS_CONV /classes/0/conversion']);
    expect(s((b) => { b.classes = [{ id: 'a', share: 1, conversion: [0.5, 2, 0.5] }]; })).toEqual(['E_FUNNEL_RANGE /classes/0/conversion/1']);
    expect(s((b) => { b.classes = [{ id: 'a', share: 0 }]; })).toEqual(['E_FUNNEL_RANGE /classes/0/share']);
    expect(s((b) => { b.classes = [{ id: 'a', share: 1, dealValue: -1 }]; })).toEqual(['E_FUNNEL_RANGE /classes/0/dealValue']);
    expect(s((b) => { b.dealValue = -5; })).toEqual(['E_FUNNEL_RANGE /dealValue']);
    expect(s((b) => { (b as { marks: unknown }).marks = 3; })).toEqual(['E_FUNNEL_SHAPE /marks']);
    expect(s((b) => { (b as { marks: unknown }).marks = { '/leads/rate': { status: 5 } }; })).toEqual(['E_FUNNEL_SHAPE /marks/~1leads~1rate']);
    expect(s((b) => { (b as { marks: unknown }).marks = { '/a': { status: 'замер', source: 2 } }; })).toEqual(['E_FUNNEL_SHAPE /marks/~1a']);
    expect(s((b) => { (b as { marks: unknown }).marks = { '/a': 'замер' }; })).toEqual(['E_FUNNEL_SHAPE /marks/~1a']);
    expect(s((b) => { b.marks = { '/a~b': { status: 'замер', source: 'CRM' } }; })).toEqual([]);
  });
  it('у находки — подсказка, где она есть', () => {
    const b = base(); delete b.stages[0]!.sellers;
    const v = validateFunnel(b);
    expect(v.ok ? null : v.issues[0]!.hint).toMatch(/unlimited/);
  });
});
