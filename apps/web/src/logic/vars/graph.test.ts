import { describe, expect, it } from 'vitest';
import {
  dependencies,
  dependents,
  instKey,
  isVarError,
  parseInstKey,
  plan,
  recompute,
  sccs,
  type PlanStep,
  type Val,
} from './graph';
import type { VarError } from './types';

const g = (o: Record<string, string[]>) => new Map(Object.entries(o));

/** formulas are given as a dictionary: key → f(get) */
type F = (get: (k: string) => Val) => Val;
function runner(fs: Record<string, F>) {
  const calls: string[] = [];
  const compute = (key: string, get: (k: string) => Val): Val => {
    calls.push(key);
    const f = fs[key];
    if (!f) throw new Error(`нет формулы ${key}`);
    return f(get);
  };
  return { calls, compute };
}
const num = (v: Val): number => {
  if (isVarError(v)) throw new Error(`ожидалось число, пришла ошибка ${v.code}: ${v.message}`);
  return v;
};

describe('instKey', () => {
  it('ключ и разбор: target с @ разбирается по первому @', () => {
    expect(instKey({ varId: 'rate', target: 'S1' })).toBe('rate@S1');
    const k = instKey({ varId: 'rate', target: '@system' });
    expect(k).toBe('rate@@system');
    expect(parseInstKey(k)).toEqual({ varId: 'rate', target: '@system' });
    expect(parseInstKey('x@a@b')).toEqual({ varId: 'x', target: 'a@b' });
  });
  it('varId с @ или пустой — отказ', () => {
    expect(() => instKey({ varId: 'a@b', target: 'S' })).toThrow();
    expect(() => instKey({ varId: '', target: 'S' })).toThrow();
  });
});

describe('sccs', () => {
  it('петля, самопетля и одиночки; зависимости раньше зависимых', () => {
    // a ← b ← c ↔ d ; e is a self-loop ← a
    const deps = g({ b: ['a'], c: ['b', 'd'], d: ['c'], e: ['e', 'a'], a: [] });
    const comps = sccs(deps);
    expect(comps.map((c) => c.join(','))).toEqual(
      expect.arrayContaining(['a', 'b', 'c,d', 'e']),
    );
    expect(comps).toHaveLength(4);
    const pos = (k: string) => comps.findIndex((c) => c.includes(k));
    expect(pos('a')).toBeLessThan(pos('b'));
    expect(pos('b')).toBeLessThan(pos('c'));
    expect(pos('a')).toBeLessThan(pos('e'));
  });
  it('узлы, которые есть только в списках зависимостей, тоже компоненты', () => {
    expect(sccs(g({ x: ['ext'] }))).toEqual([['ext'], ['x']]);
  });
});

describe('dependents / dependencies', () => {
  const deps = g({ b: ['a'], c: ['b'], d: ['a'], e: ['x'] });
  it('транзитивно вниз и вверх', () => {
    expect([...dependents(deps, 'a')].sort()).toEqual(['b', 'c', 'd']);
    expect([...dependencies(deps, 'c')].sort()).toEqual(['a', 'b']);
    expect(dependents(deps, 'c').size).toBe(0);
  });
  it('в круге ключ зависит сам от себя', () => {
    const d2 = g({ x: ['y'], y: ['x'] });
    expect([...dependents(d2, 'x')].sort()).toEqual(['x', 'y']);
  });
});

describe('plan', () => {
  it('топологический порядок: каждая зависимость раньше', () => {
    const deps = g({ total: ['cost', 'qty'], cost: ['rate', 'hours'], qty: [], rate: [], hours: [] });
    const steps = plan(deps, new Set());
    const order = steps.map((s) => (s.kind === 'single' ? s.key : '?'));
    expect(order).not.toContain('?');
    for (const [k, ds] of deps) for (const d of ds) expect(order.indexOf(d)).toBeLessThan(order.indexOf(k));
  });
  it('самопетля — loop, круг без накопителя — viaStock:false', () => {
    const steps = plan(g({ s: ['s'], x: ['y'], y: ['x'] }), new Set());
    const loops = steps.filter((s): s is Extract<PlanStep, { kind: 'loop' }> => s.kind === 'loop');
    expect(loops.map((l) => [l.keys.join(','), l.viaStock])).toEqual(
      expect.arrayContaining([['s', false], ['x,y', false]]),
    );
  });
  it('круг через накопитель — viaStock:true, рёбра накопителя внутри круга разорваны', () => {
    // q (a queue, a stock) depends on inflow and out; out depends on q
    const steps = plan(g({ q: ['out', 'inflow'], out: ['q'], inflow: [] }), new Set(['q']));
    const loop = steps.find((s) => s.kind === 'loop') as Extract<PlanStep, { kind: 'loop' }>;
    expect(loop.viaStock).toBe(true);
    expect(loop.keys).toEqual(['out', 'q']);
    // inside: the stock is a stored singleton, then out; no iteration
    expect(loop.inner).toEqual([
      { kind: 'single', key: 'q', deps: ['out', 'inflow'], stored: true },
      { kind: 'single', key: 'out', deps: ['q'] },
    ]);
  });
});

describe('recompute', () => {
  it('ациклический граф считается, каждый ключ по разу', () => {
    const deps = g({ a: [], b: ['a'], c: ['a', 'b'] });
    const r = runner({ a: () => 2, b: (get) => num(get('a')) * 3, c: (get) => num(get('a')) + num(get('b')) });
    const out = recompute(plan(deps, new Set()), r.compute);
    expect(out.get('c')).toBe(8);
    expect(r.calls.sort()).toEqual(['a', 'b', 'c']);
  });

  it('changed: пересчитываются ТОЛЬКО зависимые, остальное из prev (счётчик вызовов)', () => {
    // a → b → c ; x → y (an independent branch)
    const deps = g({ a: [], b: ['a'], c: ['b'], x: [], y: ['x'] });
    let aVal = 1;
    const fs: Record<string, F> = {
      a: () => aVal,
      b: (get) => num(get('a')) + 1,
      c: (get) => num(get('b')) * 10,
      x: () => 5,
      y: (get) => num(get('x')) * 2,
    };
    const p = plan(deps, new Set());
    const first = recompute(p, runner(fs).compute);
    aVal = 4;
    const r2 = runner(fs);
    const second = recompute(p, r2.compute, { changed: ['a'], prev: first });
    expect(r2.calls.sort()).toEqual(['a', 'b', 'c']);
    expect(second.get('c')).toBe(50);
    expect(second.get('y')).toBe(10); // from prev, without a call
  });

  it('сходящаяся петля: x = 0.5·y + 1, y = 0.5·x + 1 → x = y = 2', () => {
    const deps = g({ x: ['y'], y: ['x'] });
    const r = runner({ x: (get) => 0.5 * num(get('y')) + 1, y: (get) => 0.5 * num(get('x')) + 1 });
    const out = recompute(plan(deps, new Set()), r.compute);
    expect(num(out.get('x')!)).toBeCloseTo(2, 8);
    expect(num(out.get('y')!)).toBeCloseTo(2, 8);
  });

  it('расходящаяся петля: x = 2y+1, y = 2x+1 → cycle-no-converge у обоих, refs = участники', () => {
    const deps = g({ x: ['y'], y: ['x'], z: ['x'] });
    const r = runner({ x: (get) => 2 * num(get('y')) + 1, y: (get) => 2 * num(get('x')) + 1, z: (get) => num(get('x')) });
    const out = recompute(plan(deps, new Set()), r.compute, { maxIter: 50 });
    for (const k of ['x', 'y']) {
      const e = out.get(k) as VarError;
      expect(e.code).toBe('cycle-no-converge');
      expect(e.refs).toEqual([{ varId: 'x', target: '' }, { varId: 'y', target: '' }]);
    }
    // flows downstream as missing-input with the reason
    const z = out.get('z') as VarError;
    expect(z.code).toBe('missing-input');
    expect(z.message).toContain('cycle-no-converge');
    expect(r.calls.filter((c) => c === 'z')).toHaveLength(0);
  });

  it('петля через накопитель НЕ итерируется: накопитель берёт сохранённое значение', () => {
    // out = q + 1 ; q = out * 2 (a stock). Without a break this is a diverging cycle.
    const deps = g({ q: ['out'], out: ['q'] });
    const r = runner({ q: (get) => num(get('out')) * 2, out: (get) => num(get('q')) + 1 });
    const out = recompute(plan(deps, new Set(['q'])), r.compute, { prev: new Map([['q', 5]]) });
    expect(out.get('q')).toBe(5);
    expect(out.get('out')).toBe(6);
    expect(r.calls).toEqual(['out']); // the stock was not computed, the cycle is a single pass
  });

  it('накопитель в круге без сохранённого значения → missing-input вниз', () => {
    const deps = g({ q: ['out'], out: ['q'] });
    const r = runner({ q: () => 1, out: (get) => num(get('q')) + 1 });
    const out = recompute(plan(deps, new Set(['q'])), r.compute);
    expect((out.get('q') as VarError).code).toBe('missing-input');
    expect((out.get('out') as VarError).code).toBe('missing-input');
  });

  it('ошибка входа распространяется вниз как missing-input с причиной', () => {
    const deps = g({ a: [], b: ['a'], c: ['b'] });
    const r = runner({
      a: () => ({ code: 'domain', message: 'деление на ноль' }),
      b: (get) => num(get('a')),
      c: (get) => num(get('b')),
    });
    const out = recompute(plan(deps, new Set()), r.compute);
    expect((out.get('a') as VarError).code).toBe('domain');
    const b = out.get('b') as VarError;
    const c = out.get('c') as VarError;
    expect(b.code).toBe('missing-input');
    expect(b.message).toContain('деление на ноль');
    expect(c.code).toBe('missing-input');
    expect(c.message).toContain('деление на ноль');
    expect(r.calls).toEqual(['a']);
  });

  it('большой граф: 10⁴ узлов цепочкой — без переполнения стека', () => {
    const N = 10_000;
    const deps = new Map<string, string[]>();
    deps.set('n0', []);
    for (let i = 1; i < N; i++) deps.set(`n${i}`, [`n${i - 1}`]);
    // and one large loop of the same size
    const ring = new Map<string, string[]>();
    for (let i = 0; i < N; i++) ring.set(`r${i}`, [`r${(i + 1) % N}`]);
    expect(sccs(ring)).toHaveLength(1);
    expect(dependents(deps, 'n0').size).toBe(N - 1);
    const p = plan(deps, new Set());
    expect(p).toHaveLength(N);
    const out = recompute(p, (k, get) => (k === 'n0' ? 0 : num(get(`n${Number(k.slice(1)) - 1}`)) + 1));
    expect(out.get(`n${N - 1}`)).toBe(N - 1);
  });
});
