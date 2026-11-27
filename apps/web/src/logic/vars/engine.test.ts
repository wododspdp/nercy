/**
 * The variable evaluator — end-to-end scenes on a real `SandboxNet`:
 * links, units, recomputation along the graph, cycles, three points, "what it depends on".
 */
import { describe, it, expect } from 'vitest';
import type { SandboxNet } from '../sandbox.js';
import { SANDBOX_SINK } from '../sandbox.js';
import { layerKey, type LayerValues } from '../layers/types.js';
import { keepNetTargets } from '../layers/system.js';
import type { InputRecord, VarDef } from './types.js';
import { edgeTargetId, parseEdgeTargetId } from '../layers/system.js';
import {
  recordInUnit, withValue, isInherited,
  buildModel, computeAll, displayOf, inputsOf, encodeInput, decodeInput, changedInputs, monteCarloFor,
  varDependencies, varDependents, varLayers, modelDuplicates, modelStrictList,
} from './engine.js';
import { instKey } from './graph.js';
import { inferUnit } from './expr.js';
import { triangularQuantile } from './montecarlo.js';

/** Two stations in a row; pool: R1 has the skill for S1, R2 for S1 and S2. */
function net(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [
      { id: 'R1', skills: { S1: 1 } },
      { id: 'R2', skills: { S1: 1, S2: 1 } },
    ],
  };
}

const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'>): VarDef => ({ name: d.id, meaning: '', ...d });

const VARS: VarDef[] = [
  v({ id: 'step_time', unit: 'мин', scope: 'node', kind: 'input', layers: ['flow'] }),
  v({ id: 'rate', unit: 'деньги/ч', scope: 'person', kind: 'input', layers: ['people'] }),
  v({ id: 'overhead', unit: 'деньги', scope: 'system', kind: 'input' }),
  v({ id: 'step_cost', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time × avg(performer.rate) + overhead', layers: ['money'] }),
  v({ id: 'hand_cost', unit: 'деньги', scope: 'edge', kind: 'formula', expr: 'from.step_cost + to.step_cost' }),
];

const num = (x: number): InputRecord => ({ value: { kind: 'number', value: x }, sources: [{ kind: 'interview' }] });

function values(inputs: Record<string, InputRecord>): LayerValues {
  const out: LayerValues = {};
  for (const [k, rec] of Object.entries(inputs)) {
    const at = k.indexOf('@');
    const varId = k.slice(0, at);
    const target = k.slice(at + 1);
    const key = layerKey('sys', 'vars', target);
    out[key] = { ...(out[key] ?? {}), [varId]: encodeInput(rec) };
  }
  return out;
}

const BASE = {
  'step_time@S1': num(30), // 30 min = 0.5 h
  'step_time@S2': num(60),
  'rate@R1': num(100),
  'rate@R2': num(300),
  'overhead@@system': num(5),
};

function run(vars: VarDef[], inputs: Record<string, InputRecord>) {
  const m = buildModel(vars, net());
  const ins = inputsOf(values(inputs), 'sys');
  const vals = computeAll(m, ins);
  const get = (varId: string, target: string) => displayOf(m, instKey({ varId, target }), vals);
  return { m, ins, vals, get };
}

describe('формулы ходят по связям модели', () => {
  it('«время шага × исполнитель.ставка»: минуты в часы, среднее по исполнителям, системная переменная без префикса', () => {
    const { get } = run(VARS, BASE);
    // S1: 0.5 h × avg(100, 300) + 5 = 105; S2: 1 h × 300 + 5 = 305
    expect(get('step_cost', 'S1')).toEqual({ ok: true, value: 105 });
    expect(get('step_cost', 'S2')).toEqual({ ok: true, value: 305 });
  });

  it('ребро «откуда>куда» читает свои концы', () => {
    const { get } = run(VARS, BASE);
    expect(get('hand_cost', 'S1>S2')).toEqual({ ok: true, value: 410 });
  });

  it('связь к нескольким целям без агрегата — ошибка «неоднозначно», а не случайная цель', () => {
    const vars = [...VARS.slice(0, 3), v({ id: 'step_cost', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time * performer.rate' })];
    const { get } = run(vars, BASE);
    const s1 = get('step_cost', 'S1');
    expect(s1.ok).toBe(false);
    if (!s1.ok) expect(s1.error.code).toBe('ambiguous-relation');
    // the hint names existing aggregates (it used to say "max", which is not an aggregate: a loop)
    if (!s1.ok) expect(s1.error.message).toContain('sum(performer.rate)');
    if (!s1.ok) expect(s1.error.message).not.toMatch(/max/);
    expect(get('step_cost', 'S2')).toEqual({ ok: true, value: 300 }); // a single performer — unambiguous
  });

  it('нет значения на входе — ошибка течёт вниз, а не ноль', () => {
    const { get } = run(VARS, { ...BASE, 'rate@R2': undefined as never });
    const s2 = get('step_cost', 'S2');
    expect(s2.ok).toBe(false);
    if (!s2.ok) expect(s2.error.code).toBe('missing-input');
  });
});

describe('единицы — проверка при вводе формулы', () => {
  it('«часы + деньги» — ошибка паспорта сразу, до любых значений', () => {
    const m = buildModel([...VARS.slice(0, 3), v({ id: 'bad', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time + overhead' })], net());
    expect(m.defErrors.get('bad')?.code).toBe('unit-mismatch');
  });

  it('результат обязан совпасть с единицей паспорта', () => {
    const m = buildModel([...VARS.slice(0, 3), v({ id: 'bad', unit: 'ч', scope: 'node', kind: 'formula', expr: 'step_time * avg(performer.rate)' })], net());
    expect(m.defErrors.get('bad')?.code).toBe('unit-mismatch');
  });

  it('неизвестная связь и чужая область названы', () => {
    const m = buildModel([...VARS.slice(0, 3),
      v({ id: 'a', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'boss.rate' }),
      v({ id: 'b', unit: 'деньги/ч', scope: 'node', kind: 'formula', expr: 'rate' })], net());
    expect(m.defErrors.get('a')?.code).toBe('unknown-relation');
    expect(m.defErrors.get('b')?.message).toContain('укажи связь');
  });
});

describe('пересчёт по графу', () => {
  it('изменил вход — зависимое пересчитано; «только зависимые» дают тот же ответ, что полный пересчёт', () => {
    const a = run(VARS, BASE);
    const nextInputs = inputsOf(values({ ...BASE, 'rate@R1': num(500) }), 'sys');
    const changed = changedInputs(a.ins, nextInputs);
    expect(changed).toEqual(['rate@R1']);
    const partial = computeAll(a.m, nextInputs, { prev: a.vals, changed });
    const full = computeAll(a.m, nextInputs);
    expect([...partial.entries()]).toEqual([...full.entries()]);
    expect(displayOf(a.m, 'step_cost@S1', partial)).toEqual({ ok: true, value: 0.5 * 400 + 5 });
  });

  it('круг без накопителя сходится итерацией', () => {
    const vars = [
      v({ id: 'x', unit: 'деньги', scope: 'system', kind: 'formula', expr: '0.5 * y + k' }),
      v({ id: 'y', unit: 'деньги', scope: 'system', kind: 'formula', expr: '0.5 * x + k' }),
      v({ id: 'k', unit: 'деньги', scope: 'system', kind: 'input' }),
    ];
    const { get } = run(vars, { 'k@@system': num(1) });
    const x = get('x', '@system');
    expect(x.ok && Math.abs(x.value - 2) < 1e-6).toBe(true);
  });

  it('круг без накопителя, который не сходится, — ошибка с участниками петли', () => {
    const vars = [
      v({ id: 'x', unit: 'деньги', scope: 'system', kind: 'formula', expr: '2 * y + k' }),
      v({ id: 'y', unit: 'деньги', scope: 'system', kind: 'formula', expr: '2 * x + k' }),
      v({ id: 'k', unit: 'деньги', scope: 'system', kind: 'input' }),
    ];
    const { get } = run(vars, { 'k@@system': num(1) });
    const x = get('x', '@system');
    expect(x.ok).toBe(false);
    if (!x.ok) {
      expect(x.error.code).toBe('cycle-no-converge');
      expect(x.error.refs?.map((r) => r.varId).sort()).toEqual(['x', 'y']);
    }
  });
});

describe('три точки → Монте-Карло', () => {
  it('P50/P90 стоимости шага совпадают с аналитикой треугольного распределения', () => {
    const range: InputRecord = { value: { kind: 'range', range: { best: 30, typical: 60, worst: 120 } }, sources: [] };
    const { m, ins } = run(VARS, { ...BASE, 'step_time@S2': range });
    const r = monteCarloFor(m, ins, 'step_cost@S2', { n: 20000, seed: 7 });
    if ('code' in r) throw new Error(r.message);
    const q = (p: number) => (triangularQuantile({ best: 30, typical: 60, worst: 120 }, p) / 60) * 300 + 5;
    expect(Math.abs(r.p50 - q(0.5)) / q(0.5)).toBeLessThan(0.02);
    expect(Math.abs(r.p90 - q(0.9)) / q(0.9)).toBeLessThan(0.02);
  });
});

describe('от чего зависит, что меняется, в каких слоях', () => {
  it('граф переменных и слои по зависимым', () => {
    const { m } = run(VARS, BASE);
    expect(varDependencies(m, 'step_cost')).toEqual(['overhead', 'rate', 'step_time']);
    expect(varDependents(m, 'rate')).toEqual(['hand_cost', 'step_cost']);
    expect(varLayers(m, 'rate')).toEqual(['money', 'people']);
  });
});

describe('дубли и строгий список', () => {
  it('та же формула, единица и область — предупреждение; порядок сомножителей не важен', () => {
    const m = buildModel([...VARS, v({ id: 'cost2', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'overhead + avg(performer.rate) * step_time' })], net());
    const g = modelDuplicates(m);
    expect(g.map((x) => x.ids)).toEqual([['cost2', 'step_cost']]);
  });

  it('строгий список сгруппирован по измерению и области', () => {
    const groups = modelStrictList(buildModel(VARS, net()));
    const money = groups.find((x) => x.scope === 'node' && x.dimsKey === 'деньги');
    expect(money?.vars.map((i) => i.id)).toEqual(['step_cost']);
  });
});

describe('вводы в общем хранилище значений', () => {
  it('битая запись — как отсутствие значения, а не падение', () => {
    expect(decodeInput('{')).toBeNull();
    expect(decodeInput(JSON.stringify({ value: { kind: 'number', value: 'x' }, sources: [] }))).toBeNull();
    expect(decodeInput(encodeInput(num(3)))).toEqual(num(3));
  });

  it('значения человека, ребра и системы не отсекаются как «пропавшие узлы»; пропавший человек — отсекается', () => {
    const vals = values(BASE);
    expect(keepNetTargets(vals, 'sys', net())).toBe(vals);
    const without = { ...net(), resources: [{ id: 'R1', skills: { S1: 1 } }] };
    const kept = keepNetTargets(vals, 'sys', without);
    expect(Object.keys(kept).some((k) => k.endsWith('|R2'))).toBe(false);
    expect(Object.keys(kept).some((k) => k.endsWith('|R1'))).toBe(true);
  });
});

describe('аудит фазы 3: найденное и закреплённое', () => {
  it('«toString» и другие имена прототипа как связь — ошибка, а не падение', () => {
    for (const expr of ['toString.next.step_time', 'valueOf.step_time', 'hasOwnProperty.x', 'constructor.x']) {
      const m = buildModel([...VARS.slice(0, 3), v({ id: 'z', unit: 'мин', scope: 'node', kind: 'formula', expr })], net());
      const e = m.defErrors.get('z');
      expect(e, expr).toBeDefined();
      expect(e!.message).not.toContain('native code');
    }
  });

  it('ввод помнит свою единицу: смена «мин» → «ч» в паспорте не умножает число на 60', () => {
    const rec = { value: { kind: 'number' as const, value: 30 }, sources: [], unit: 'мин' };
    const before = run([...VARS.slice(0, 3), VARS[3]!], { ...BASE, 'step_time@S2': rec });
    const inHours = [v({ id: 'step_time', unit: 'ч', scope: 'node', kind: 'input' }), ...VARS.slice(1, 4)];
    const after = run(inHours, { ...BASE, 'step_time@S2': rec });
    expect(after.get('step_cost', 'S2')).toEqual(before.get('step_cost', 'S2'));
    // a different dimension is an honest error, not a number
    const wrong = run([v({ id: 'step_time', unit: 'деньги', scope: 'node', kind: 'input' }), ...VARS.slice(1, 3)], { 'step_time@S2': rec });
    const w = wrong.get('step_time', 'S2');
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error.code).toBe('unit-mismatch');
  });

  it('значение формулы показывается в единице паспорта, а не в канонической (мин, не ч)', () => {
    const vars = [...VARS.slice(0, 3), v({ id: 'double_time', unit: 'мин', scope: 'node', kind: 'formula', expr: 'step_time * 2' })];
    const { get } = run(vars, BASE);
    expect(get('double_time', 'S1')).toEqual({ ok: true, value: 60 }); // 30 min × 2
  });

  it('удалённый ввод — изменение: «только зависимые» не оставляют старое число', () => {
    const a = run(VARS, BASE);
    const { 'rate@R1': _, ...rest } = BASE;
    const next = inputsOf(values(rest), 'sys');
    const ch = changedInputs(a.ins, next);
    expect(ch).toEqual(['rate@R1']);
    const partial = computeAll(a.m, next, { prev: a.vals, changed: ch });
    expect(displayOf(a.m, 'step_cost@S1', partial).ok).toBe(false);
  });

  it('поля чужого слоя вводами переменных не считаются; «решено» переживает разбор', () => {
    // a foreign layer holds a VALID input string — it is the filter by namespace that must drop it
    const vals = { ...values(BASE), [layerKey('sys', 'finance', 'S1')]: { step_time: encodeInput(num(999)) } };
    expect(inputsOf(vals, 'sys').get('step_time@S1')?.value).toEqual({ kind: 'number', value: 30 });
    expect(decodeInput(encodeInput({ ...num(1), decided: true }))?.decided).toBe(true);
  });

  it('огромная степень не обходит проверку единиц', () => {
    const m = buildModel([...VARS.slice(0, 3), v({ id: 'z', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time^1e300 / step_time^1e300 * overhead' })], net());
    expect(m.defErrors.get('z')?.code).toBe('unit-mismatch');
  });

  it('предохранители: длинная цепочка связей и огромный веер — ошибка, а не зависание', () => {
    const long = 'next.'.repeat(10) + 'step_time';
    const m = buildModel([...VARS.slice(0, 3), v({ id: 'z', unit: 'мин', scope: 'node', kind: 'formula', expr: `sum(${long})` })], net());
    expect(m.defErrors.get('z')?.message).toContain('переходов');
  });

  it('«>» в id узла не ломает ребро; система видит все узлы', () => {
    const n: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [
        { id: 'A>B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'C', prob: 1 }] },
        { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const vars = [
      v({ id: 'w', unit: 'ч', scope: 'node', kind: 'input' }),
      v({ id: 'e', unit: 'ч', scope: 'edge', kind: 'formula', expr: 'from.w' }),
      v({ id: 'total', unit: 'ч', scope: 'system', kind: 'formula', expr: 'sum(nodes.w)' }),
    ];
    const m = buildModel(vars, n);
    const ins = inputsOf(values({ 'w@A>B': num(2), 'w@C': num(3) }), 'sys');
    const vals = computeAll(m, ins);
    const edge = m.instances.find((k) => k.startsWith('e@'))!;
    expect(displayOf(m, edge, vals)).toEqual({ ok: true, value: 2 });
    expect(displayOf(m, 'total@@system', vals)).toEqual({ ok: true, value: 5 });
  });
});

describe('повторный аудит фазы 3: пределы, связи, единицы ввода', () => {
  it('ровно 6 переходов — можно, 7 — нельзя', () => {
    const six = 'next.'.repeat(6) + 'step_time';
    const seven = 'next.'.repeat(7) + 'step_time';
    const m = buildModel([...VARS.slice(0, 3),
      v({ id: 'a', unit: 'мин', scope: 'node', kind: 'formula', expr: `sum(${six})` }),
      v({ id: 'b', unit: 'мин', scope: 'node', kind: 'formula', expr: `sum(${seven})` })], net());
    expect(m.defErrors.has('a')).toBe(false);
    expect(m.defErrors.get('b')?.message).toContain('переходов');
  });

  it('веер больше предела — ошибка «сузь связь», в пределе — считается', () => {
    const big: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: Array.from({ length: 2001 }, (_, i) => ({ id: `S${i}`, serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] })),
    };
    const vars = [v({ id: 'x', unit: 'ч', scope: 'node', kind: 'input' }), v({ id: 't', unit: 'ч', scope: 'system', kind: 'formula', expr: 'sum(nodes.x)' })];
    const m = buildModel(vars, big);
    const r = computeAll(m, new Map());
    const t = displayOf(m, 'x@S0', r);
    expect(t.ok).toBe(false);
    const total = displayOf(m, 't@@system', r);
    expect(total.ok).toBe(false);
    if (!total.ok) expect(total.error.message).toMatch(/2000|целей/);
  });

  it('система → рёбра и люди', () => {
    const vars = [...VARS.slice(0, 3),
      v({ id: 'rates', unit: 'деньги/ч', scope: 'system', kind: 'formula', expr: 'sum(people.rate)' }),
      v({ id: 'hand', unit: 'деньги', scope: 'edge', kind: 'input' }),
      v({ id: 'hands', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'sum(edges.hand)' })];
    const { get } = run(vars, { ...BASE, 'hand@S1>S2': num(4), 'hand@S2>SINK': num(6) });
    expect(get('rates', '@system')).toEqual({ ok: true, value: 400 });
    expect(get('hands', '@system')).toEqual({ ok: true, value: 10 });
  });

  it('«>» в id узла на КОНЦЕ ребра тоже разбирается; кириллица в id ребра — как была', () => {
    expect(parseEdgeTargetId(edgeTargetId('A', 'B>C'))).toEqual({ from: 'A', to: 'B>C' });
    expect(edgeTargetId('ДОРОГА1', 'ВЫДАЧА')).toBe('ДОРОГА1>ВЫДАЧА');
    expect(edgeTargetId('a b', 'c')).toBe('a b>c');
  });

  it('огромная ОТРИЦАТЕЛЬНАЯ степень тоже не обходит единицы', () => {
    const m = buildModel([...VARS.slice(0, 3), v({ id: 'z', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'step_time^-1e300 / step_time^-1e300 * overhead' })], net());
    expect(m.defErrors.get('z')?.code).toBe('unit-mismatch');
  });

  it('Монте-Карло по трём точкам, введённым в «мин» при паспорте «ч», — в правильном масштабе', () => {
    const hours = [v({ id: 'step_time', unit: 'ч', scope: 'node', kind: 'input' }), ...VARS.slice(1, 4)];
    const range: InputRecord = { value: { kind: 'range', range: { best: 30, typical: 60, worst: 120 } }, sources: [], unit: 'мин' };
    const { m, ins } = run(hours, { ...BASE, 'step_time@S2': range });
    const r = monteCarloFor(m, ins, 'step_cost@S2', { n: 5000, seed: 3 });
    if ('code' in r) throw new Error(r.message);
    const expected = (triangularQuantile({ best: 30, typical: 60, worst: 120 }, 0.5) / 60) * 300 + 5;
    expect(Math.abs(r.p50 - expected) / expected).toBeLessThan(0.03);
  });

  it('перевод записи в единицу паспорта: три точки и снимки целиком; чужое измерение — null', () => {
    const rec: InputRecord = { value: { kind: 'series', points: [{ date: '2026-01-01', value: 60 }] }, sources: [], unit: 'мин' };
    expect(recordInUnit(rec, 'ч')?.value).toEqual({ kind: 'series', points: [{ date: '2026-01-01', value: 1 }] });
    expect(recordInUnit(rec, 'деньги')).toBeNull();
    expect(withValue(undefined, 'ч', { kind: 'number', value: 2 }).unit).toBe('ч');
  });
});

describe('умолчания и жизненный цикл вводов (29.09, проверено ревью)', () => {
  it('значение у системы действует для всех узлов без своего; своё — главнее; менять умолчание — пересчитать всех', () => {
    const base = { ...BASE };
    delete (base as Record<string, unknown>)['step_time@S1'];
    delete (base as Record<string, unknown>)['step_time@S2'];
    const withDefault = { ...base, 'step_time@@system': num(60), 'step_time@S2': num(30) };
    const a = run(VARS, withDefault);
    expect(a.get('step_time', 'S1')).toEqual({ ok: true, value: 60 }); // the default
    expect(a.get('step_time', 'S2')).toEqual({ ok: true, value: 30 }); // its own
    expect(isInherited(a.m, a.ins, 'step_time@S1')).toBe(true);
    expect(isInherited(a.m, a.ins, 'step_time@S2')).toBe(false);
    // the default changed — "dependents only" gives the same answer as a full recomputation
    const next = inputsOf(values({ ...withDefault, 'step_time@@system': num(120) }), 'sys');
    const ch = changedInputs(a.ins, next);
    const partial = computeAll(a.m, next, { prev: a.vals, changed: ch });
    expect([...partial.entries()]).toEqual([...computeAll(a.m, next).entries()]);
    expect(displayOf(a.m, 'step_time@S1', partial)).toEqual({ ok: true, value: 120 });
    expect(displayOf(a.m, 'step_cost@S1', partial)).toEqual({ ok: true, value: 2 * 200 + 5 });
  });

  it('нет ни своего, ни умолчания — ошибка с понятной причиной', () => {
    const base = { ...BASE };
    delete (base as Record<string, unknown>)['step_time@S1'];
    const r = run(VARS, base).get('step_time', 'S1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('ни своего, ни по умолчанию');
  });

  it('три точки у умолчания разыгрываются для узла без своего значения', () => {
    const base = { ...BASE };
    delete (base as Record<string, unknown>)['step_time@S2'];
    const range: InputRecord = { value: { kind: 'range', range: { best: 30, typical: 60, worst: 120 } }, sources: [] };
    const { m, ins } = run(VARS, { ...base, 'step_time@@system': range });
    const r = monteCarloFor(m, ins, 'step_cost@S2', { n: 5000, seed: 5 });
    if ('code' in r) throw new Error(r.message);
    expect(r.n).toBeGreaterThan(1);
    expect(r.p90).toBeGreaterThan(r.p50);
  });

  it('С3: битая своя запись — ошибка, а не подмена умолчанием', () => {
    const vals = values({ ...BASE, 'step_time@@system': num(60) });
    const k = layerKey('sys', 'vars', 'S1');
    vals[k] = { ...vals[k], step_time: '{битое' };
    const m = buildModel(VARS, net());
    const ins = inputsOf(vals, 'sys');
    const r = displayOf(m, 'step_time@S1', computeAll(m, ins));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('повреждена');
    expect(isInherited(m, ins, 'step_time@S1')).toBe(false);
  });

  it('К2: сток не берёт умолчание; частичный пересчёт = полный при правке умолчания', () => {
    const vars = [
      v({ id: 'st', unit: 'ч', scope: 'node', kind: 'input' }),
      v({ id: 'tot', unit: 'ч', scope: 'edge', kind: 'formula', expr: 'from.st + to.st' }),
    ];
    const a = run(vars, { 'st@@system': num(1) });
    const sinkEdge = a.m.instances.find((k) => k.startsWith('tot@') && k.endsWith('>SINK'))!;
    const sink = displayOf(a.m, sinkEdge, a.vals);
    expect(sink.ok).toBe(false); // the sink has no node variable
    for (const d of [2, 0.5, 7]) {
      const next = inputsOf(values({ 'st@@system': num(d), 'st@S1': num(3) }), 'sys');
      const partial = computeAll(a.m, next, { prev: a.vals, changed: changedInputs(a.ins, next) });
      expect([...partial.entries()]).toEqual([...computeAll(a.m, next).entries()]);
    }
  });

  it('умолчание — только узел, ребро, человек (не период)', () => {
    const vars = [v({ id: 'pv', unit: 'ч', scope: 'period', kind: 'input' })];
    const r = run(vars, { 'pv@@system': num(7) }).get('pv', '@period');
    expect(r.ok).toBe(false);
  });

  it('одно умолчание — одна неопределённость: узлы, взявшие его, разыгрываются согласованно', () => {
    const vars = [v({ id: 'x', unit: 'ч', scope: 'node', kind: 'input' }), v({ id: 'pair', unit: 'ч', scope: 'edge', kind: 'formula', expr: 'from.x - to.x' })];
    const range: InputRecord = { value: { kind: 'range', range: { best: 1, typical: 2, worst: 5 } }, sources: [] };
    const { m, ins } = run(vars, { 'x@@system': range });
    const r = monteCarloFor(m, ins, 'pair@S1>S2', { n: 2000, seed: 9 });
    if ('code' in r) throw new Error(r.message);
    expect(r.p50).toBeCloseTo(0, 12); // the same value at both ends — the difference is always 0
    expect(r.p90).toBeCloseTo(0, 12);
  });

  it('повреждённость записи — изменение для частичного пересчёта', () => {
    const a = inputsOf(values({ 't@@system': num(30) }), 'sys');
    const b = new Map(a);
    b.set('t@@system', { ...a.get('t@@system')!, broken: true });
    expect(changedInputs(a, b)).toEqual(['t@@system']);
  });
});

describe('решения владельца 30.09: голое число безразмерное, % — формат доли, исполнители, месяц = год/12', () => {
  const T = v({ id: 't', unit: 'мин', scope: 'system', kind: 'input' });
  const X = v({ id: 'x', unit: 'ч', scope: 'system', kind: 'input' });
  const P = v({ id: 'p', unit: '%', scope: 'system', kind: 'input' });
  const RATE = v({ id: 'rate', unit: 'деньги/ч', scope: 'system', kind: 'input' });
  const BONUS = v({ id: 'bonus', unit: 'деньги/ч', scope: 'system', kind: 'input' });
  const LAM = v({ id: 'lam', unit: 'шт/ч', scope: 'system', kind: 'input' });
  const MU = v({ id: 'mu', unit: 'шт/ч/исп', scope: 'system', kind: 'input' });
  const C = v({ id: 'c', unit: 'исп', scope: 'system', kind: 'input' });
  const TERM = v({ id: 'term', unit: 'мес', scope: 'system', kind: 'input' });
  const PER = v({ id: 'period', unit: 'мес', scope: 'system', kind: 'input' });
  const ALL = [T, X, P, RATE, BONUS, LAM, MU, C, TERM, PER];
  const ins = {
    't@@system': num(30), 'x@@system': num(2), 'p@@system': num(0.2), 'rate@@system': num(100), 'bonus@@system': num(5),
    'lam@@system': num(3), 'mu@@system': num(2), 'c@@system': num(2), 'term@@system': num(12), 'period@@system': num(1),
  };
  const res = (expr: string, unit: string): number | { code: string; message: string } => {
    const m = buildModel([...ALL, v({ id: 'f', unit, scope: 'system', kind: 'formula', expr })], net());
    const e = m.defErrors.get('f');
    if (e !== undefined) return { code: e.code, message: e.message };
    const r = displayOf(m, 'f@@system', computeAll(m, inputsOf(values(ins), 'sys')));
    return r.ok ? Math.round(r.value * 1e9) / 1e9 : { code: r.error.code, message: r.error.message };
  };

  it('1) рост с процентами: x × (1 + p) при p = 20 % — это x × 1.2, без исключений', () => {
    expect(res('x * (1 + p)', 'ч')).toBeCloseTo(2.4, 9);
    expect(res('rate * x * (1 + p)', 'деньги')).toBeCloseTo(240, 9);
    expect(res('1 - p', '%')).toBeCloseTo(0.8, 9); // a fraction is stored; showing "80 %" is the screen's job
  });

  it('1) «20%» в формуле — просто число 0.2; «100 + 3%» = 100.03, не калькуляторные 103; остаток — только mod()', () => {
    expect(res('x * (1 + 20%)', 'ч')).toBeCloseTo(2.4, 9);
    expect(res('100 + 3%', 'доля')).toBeCloseTo(100.03, 9);
    const bad = res('7 % 3', 'доля');
    expect(typeof bad).toBe('object');
    if (typeof bad === 'object') expect(bad.message).toContain('mod(');
    expect(res('mod(7, 3)', 'доля')).toBeCloseTo(1, 9);
    expect(res('mod(-7, 3)', 'доля')).toBeCloseTo(2, 9); // the mathematical remainder, not "-1" as with % in JS
  });

  it('2) очереди: c — в исполнителях, μ — шт/ч на исполнителя, λ/(c·μ) безразмерно само', () => {
    expect(res('lam / (c * mu)', 'доля')).toBeCloseTo(0.75, 9);
    expect(res('utilization(lam, mu, c)', 'доля')).toBeCloseTo(0.75, 9);
    // servers as "just pieces" — the check catches it: the ratio is not dimensionless
    const wrongMu = [...ALL.filter((x) => x.id !== 'mu'), v({ id: 'mu', unit: 'шт/ч', scope: 'system', kind: 'input' })];
    const m = buildModel([...wrongMu, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'lam / (c * mu)' })], net());
    expect(m.defErrors.get('f')?.code).toBe('unit-mismatch');
  });

  it('2) показатель степени — безразмерный: n = срок / длина периода', () => {
    expect(res('(1 + p) ^ (term / period)', 'доля')).toBeCloseTo(1.2 ** 12, 6);
    const bad = res('(1 + p) ^ term', 'доля');
    expect(typeof bad).toBe('object');
  });

  it('3) месяц = год / 12: 100 ₾/мес = 1200 ₾/год; год — 365 дней', () => {
    const vars = [v({ id: 'm', unit: 'деньги/мес', scope: 'system', kind: 'input' }), v({ id: 'y', unit: 'деньги/год', scope: 'system', kind: 'formula', expr: 'm' })];
    const r = run(vars, { 'm@@system': num(100) }).get('y', '@system');
    expect(r.ok && Math.abs(r.value - 1200) < 1e-9).toBe(true);
    const days = run([v({ id: 'd', unit: 'год', scope: 'system', kind: 'input' }), v({ id: 'dd', unit: 'день', scope: 'system', kind: 'formula', expr: 'd' })], { 'd@@system': num(1) }).get('dd', '@system');
    expect(days.ok && Math.abs(days.value - 365) < 1e-9).toBe(true);
  });

  it('4) «ставка × 2 + 5» — громкая ошибка с подсказкой единицы; с единицей или переменной — считается', () => {
    const bad = res('rate * 2 + 5', 'деньги/ч');
    expect(typeof bad).toBe('object');
    if (typeof bad === 'object') {
      expect(bad.code).toBe('unit-mismatch');
      expect(bad.message).toContain('«5[деньги/ч]»');
      expect(bad.message).toContain('переменную');
    }
    // a number on the left — the hint is there too
    const left = res('5 + rate * 2', 'деньги/ч');
    expect(typeof left === 'object' && left.message).toContain('«5[деньги/ч]»');
    expect(res('rate * 2 + 5[деньги/ч]', 'деньги/ч')).toBeCloseTo(205, 9);
    expect(res('rate * 2 + bonus', 'деньги/ч')).toBeCloseTo(205, 9); // preferred: the bonus is a variable with a source
  });

  it('голое число всегда безразмерное — везде, где рядом размерная величина, ошибка громкая', () => {
    for (const f of ['t + 5', 'max(t, 5)', 't > 50 ? t : 50', '5 + t', 't - 5']) {
      const r = res(f, 'мин');
      expect(typeof r, f).toBe('object');
    }
    // whereas in multiplication/division/power and among dimensionless values it is just a number
    expect(res('t * 2', 'мин')).toBeCloseTo(60, 9);
    expect(res('2 * 3', 'доля')).toBeCloseTo(6, 9);
    expect(res('t + 5[мин]', 'мин')).toBeCloseTo(35, 9);
  });

  it('формула из одних чисел у размерного паспорта — ошибка: число без единицы', () => {
    expect(typeof res('300', 'деньги/мес')).toBe('object');
    expect(res('300[деньги/мес]', 'деньги/мес')).toBeCloseTo(300, 9);
  });

  it('округляется только безразмерное: round(t) — ошибка с подсказкой; round(t / 1[мин]) * 1[мин] — считает', () => {
    const bad = res('round(t)', 'мин');
    expect(typeof bad).toBe('object');
    if (typeof bad === 'object') expect(bad.message).toContain('«round(t / 1[мин]) * 1[мин]»');
    const vars = [T, v({ id: 'r', unit: 'мин', scope: 'system', kind: 'formula', expr: 'round(t / 1[мин]) * 1[мин]' })];
    const r = run(vars, { 't@@system': num(25.4) }).get('r', '@system');
    expect(r.ok && Math.abs(r.value - 25) < 1e-9).toBe(true);
  });

  it('ревью 30.09 п.1: «5[%]» в формуле — громкая ошибка (иначе тихо 500 %), подсказка «5%»', () => {
    const bad = res('x * (1 + 5[%])', 'ч');
    expect(typeof bad).toBe('object');
    if (typeof bad === 'object') {
      expect(bad.code).toBe('parse');
      expect(bad.message).toContain('«5%»');
    }
    expect(res('x * (1 + 5%)', 'ч')).toBeCloseTo(2.1, 9);
  });

  it('ревью 30.09 п.2: «%» внутри составной единицы — ошибка паспорта; «%» целиком — формат доли', () => {
    for (const u of ['%/год', 'деньги*%', '1/%']) {
      const m = buildModel([v({ id: 'r', unit: u, scope: 'system', kind: 'input' })], net());
      expect(m.defErrors.get('r')?.code, u).toBe('parse');
      // a rate — the advice is in THE SAME period; other compound units — a separate fraction variable
      expect(m.defErrors.get('r')?.message, u).toContain(u === '%/год' ? '«1/год»' : 'отдельную переменную');
    }
    const ok = buildModel([P], net());
    expect(ok.defErrors.get('p')).toBeUndefined();
  });

  it('ревью 30.09 п.3: erlang_c(λ/μ, c) при μ в шт/ч/исп — нагрузка в исполнителях, законно; вид a и c обязан совпасть', () => {
    const r = res('erlang_c(lam / mu, c)', 'доля');
    expect(typeof r).toBe('number');
    const LAM1 = v({ id: 'mu1', unit: 'шт/ч', scope: 'system', kind: 'input' });
    const m = buildModel([...ALL, LAM1, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'erlang_c(lam / mu1, c)' })], net());
    expect(m.defErrors.get('f')?.code).toBe('unit-mismatch');
    const m2 = buildModel([...ALL, LAM1, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'erlang_c(lam / mu1, 2)' })], net());
    expect(m2.defErrors.get('f')).toBeUndefined();
    const bad = res('erlang_c(lam / mu, 2)', 'доля');
    expect(typeof bad === 'object' && bad.code).toBe('unit-mismatch');
    // c in time units is not performers, even if a/c is dimensionless
    const time = res('erlang_c(t, t)', 'доля');
    expect(typeof time === 'object' && time.message).toContain('аргумент 2');
  });

  it('ревью 30.09 п.4: подсказка округления — в единице измерения аргумента', () => {
    const bad = res('ceil(c)', 'исп');
    expect(typeof bad === 'object' && bad.message).toContain('«ceil(c / 1[исп]) * 1[исп]»');
    expect(res('ceil(c / 1[исп]) * 1[исп]', 'исп')).toBeCloseTo(2, 9);
  });

  it('ревью 30.09 п.5: голый 0 в max/min/clamp/mod — ошибка с подсказкой «0[единица]»', () => {
    for (const f of ['max(t, 0)', 'min(0, t)', 'clamp(t, 0, 60[мин])', 'mod(t, 7)']) {
      const bad = res(f, 'мин');
      expect(typeof bad, f).toBe('object');
      if (typeof bad === 'object') {
        expect(bad.code, f).toBe('unit-mismatch');
        expect(bad.message, f).toMatch(/«(0|7)\[мин\]»/); // the neighbour's unit, not the canonical hours
        expect(bad.message, f).toContain('» — время — у числа');
      }
    }
    expect(res('max(t, 0[мин])', 'мин')).toBeCloseTo(30, 9);
  });

  it('ревью 30.09 п.6: «x + 5%» подсказывает множитель «x * (1 + 5%)», а не «0.05[ч]»', () => {
    const bad = res('x + 5%', 'ч');
    expect(typeof bad).toBe('object');
    if (typeof bad === 'object') {
      expect(bad.message).toContain('«x * (1 + 5%)»');
      expect(bad.message).not.toContain('[ч]');
    }
    const sum = res('x + t + 5%', 'ч');
    expect(typeof sum === 'object' && sum.message).toContain('«(x + t) * (1 + 5%)»');
  });

  it('повторное ревью 30.09: знак у «x − 5%», единица соседа, процент вне сложения', () => {
    const msg = (f: string, u: string): string => {
      const r = res(f, u);
      expect(typeof r, f).toBe('object');
      return typeof r === 'object' ? r.message : '';
    };
    // subtraction — "(1 - 5%)", a double minus — "(1 + 5%)"
    expect(msg('x - 5%', 'ч')).toContain('«x * (1 - 5%)»');
    expect(msg('x - -5%', 'ч')).toContain('«x * (1 + 5%)»');
    expect(msg('x + -5%', 'ч')).toContain('«x * (1 - 5%)»');
    // the hint's unit matches the neighbour's: money per month, minutes (the canonical unit was silently off by ×730 and ×60)
    const M = v({ id: 'm', unit: 'деньги/мес', scope: 'system', kind: 'input' });
    const mm = buildModel([M, v({ id: 'f', unit: 'деньги/мес', scope: 'system', kind: 'formula', expr: 'm + 100' })], net());
    expect(mm.defErrors.get('f')?.message).toContain('«100[деньги/мес]»');
    expect(msg('t + 5', 'мин')).toContain('«5[мин]»');
    // the neighbour is a sum, a ternary, a number with an explicit unit: the unit reaches the hint
    expect(msg('t + t + 5', 'мин')).toContain('«5[мин]»');
    expect(msg('(x > 0[ч] ? t : t) + 5', 'мин')).toContain('«5[мин]»');
    expect(msg('5[мин] + 3', 'мин')).toContain('«3[мин]»');
    // "5% − x": a percent to the left of the minus is not "add/subtract" but "as a multiplier"
    const left = msg('5% - x', 'ч');
    expect(left).toContain('множителем');
    expect(left).not.toContain('(1 ');
    // a percent outside addition: no "add", no invalid percent-with-unit literal
    for (const f of ['max(t, 5%)', 't > 5% ? 1 : 0', 'x == 5%', 'x > 0[ч] ? x : 5%']) {
      const m2 = msg(f, f.startsWith('max') || f.startsWith('x >') ? 'ч' : 'доля');
      expect(m2, f).toContain('множителем');
      expect(m2, f).not.toContain('(1 +');
      expect(m2, f).not.toMatch(/%\[/);
    }
  });

  it('смена единицы паспорта формулы меняет только показ (чисел без единиц нет — угадывать нечего)', () => {
    const a = res('t * 2 + 5[мин]', 'мин');
    const b = res('t * 2 + 5[мин]', 'ч');
    expect(typeof a === 'number' && typeof b === 'number' && Math.abs(a - b * 60) < 1e-6).toBe(true);
  });

  it('ключ дублей: скобки и порядок не влияют; «5[мин]» и «300[с]» — одна величина', () => {
    const m = buildModel([T, X,
      v({ id: 'a', unit: 'мин', scope: 'system', kind: 'formula', expr: 't + (x + 5[мин])' }),
      v({ id: 'b', unit: 'мин', scope: 'system', kind: 'formula', expr: 'x + 300[с] + t' })], net());
    expect(modelDuplicates(m).map((g) => g.ids)).toEqual([['a', 'b']]);
  });

  it('смена единицы ввода при том же числе — изменение для частичного пересчёта; число с единицей конечно', () => {
    const vars = [T, v({ id: 'f', unit: 'мин', scope: 'system', kind: 'formula', expr: 't * 2' })];
    const a = run(vars, { 't@@system': { value: { kind: 'number', value: 90 }, sources: [], unit: 'мин' } });
    const next = inputsOf(values({ 't@@system': { value: { kind: 'number', value: 90 }, sources: [], unit: 'ч' } }), 'sys');
    const ch = changedInputs(a.ins, next);
    expect(ch).toEqual(['t@@system']);
    expect([...computeAll(a.m, next, { prev: a.vals, changed: ch }).entries()]).toEqual([...computeAll(a.m, next).entries()]);
    const inf = res('1e308[год]', 'год');
    expect(typeof inf === 'object' && inf.code).toBe('domain');
  });
});

/*
 * A behavioural lock on the class "the hint leads to a silent error".
 * Each row: a formula with an error → the hint (the exact text in «…») → the same formula
 * rewritten VERBATIM per the hint → evaluate → compare with a number computed by hand.
 * A "text contains …" check without substitution let ×60 / ×730 / ×12 through — so here
 * the judge is the value after substitution.
 */
describe('ревью 30.09, третий заход: подсказка, подставленная дословно, даёт верное число', () => {
  const T = v({ id: 't', unit: 'мин', scope: 'system', kind: 'input' });
  const X = v({ id: 'x', unit: 'ч', scope: 'system', kind: 'input' });
  const M = v({ id: 'm', unit: 'деньги/мес', scope: 'system', kind: 'input' });
  const LM = v({ id: 'lm', unit: 'шт/мес', scope: 'system', kind: 'input' });
  const G = v({ id: 'g', unit: '1/год', scope: 'system', kind: 'input' });
  const C = v({ id: 'c', unit: 'исп', scope: 'system', kind: 'input' });
  const OK = v({ id: 'ok', unit: 'доля', scope: 'system', kind: 'input' });
  const HM = v({ id: 'hm', unit: 'деньги/ч', scope: 'system', kind: 'input' });
  const BIG = v({ id: 'big', unit: 'доля', scope: 'system', kind: 'input' });
  const ALL = [T, X, M, LM, G, C, OK, HM, BIG];
  const base = { 'hm@@system': num(50), 'x@@system': num(2), 'm@@system': num(1000), 'lm@@system': num(1000), 'g@@system': num(0.03), 'c@@system': num(2), 'ok@@system': num(1) };
  const res = (expr: string, unit: string, t = 30): number | { code: string; message: string } => {
    const m = buildModel([...ALL, v({ id: 'f', unit, scope: 'system', kind: 'formula', expr })], net());
    const e = m.defErrors.get('f');
    if (e !== undefined) return { code: e.code, message: e.message };
    const r = displayOf(m, 'f@@system', computeAll(m, inputsOf(values({ ...base, 't@@system': num(t) }), 'sys')));
    return r.ok ? Math.round(r.value * 1e9) / 1e9 : { code: r.error.code, message: r.error.message };
  };
  const msg = (f: string, u: string): string => {
    const r = res(f, u);
    expect(typeof r, f).toBe('object');
    return typeof r === 'object' ? r.message : '';
  };

  // [formula, formula unit, text in the hint, formula after the hint, expected number, t]
  const CASES: [string, string, string, string, number, number?][] = [
    // the neighbour's unit through "*", "/" and a call (an hours literal used to be suggested → 360 instead of 65)
    ['t * 2 + 5', 'мин', '«5[мин]»', 't * 2 + 5[мин]', 65],
    ['2 * t + 5', 'мин', '«5[мин]»', '2 * t + 5[мин]', 65],
    ['t / 2 + 5', 'мин', '«5[мин]»', 't / 2 + 5[мин]', 20],
    ['abs(t) + 5', 'мин', '«5[мин]»', 'abs(t) + 5[мин]', 35],
    ['-t + 5', 'мин', '«5[мин]»', '-t + 5[мин]', -25],
    ['max(t * 2, 5)', 'мин', '«5[мин]»', 'max(t * 2, 5[мин])', 60],
    ['ok > 0 ? t * 2 : 5', 'мин', '«5[мин]»', 'ok > 0 ? t * 2 : 5[мин]', 60],
    ['m * 1.2 + 100', 'деньги/мес', '«100[деньги/мес]»', 'm * 1.2 + 100[деньги/мес]', 1300],
    ['t ^ 2 + 5', 'мин^2', '«5[(мин)^2]»', 't ^ 2 + 5[(мин)^2]', 905],
    // a constant expression without a unit gets a hint too
    ['t + 2 * 5', 'мин', '«2 * 5 * 1[мин]»', 't + 2 * 5 * 1[мин]', 40],
    ['t - (5 + 2)', 'мин', '«(5 + 2) * 1[мин]»', 't - (5 + 2) * 1[мин]', 23],
    // rounding — in the ARGUMENT's unit, with the argument itself and the number of digits (it used to give 0 instead of 20)
    ['round(t)', 'мин', '«round(t / 1[мин]) * 1[мин]»', 'round(t / 1[мин]) * 1[мин]', 20, 20],
    ['round(m)', 'деньги/мес', '«round(m / 1[деньги/мес]) * 1[деньги/мес]»', 'round(m / 1[деньги/мес]) * 1[деньги/мес]', 1000],
    ['ceil(m)', 'деньги/мес', '«ceil(m / 1[деньги/мес]) * 1[деньги/мес]»', 'ceil(m / 1[деньги/мес]) * 1[деньги/мес]', 1000],
    ['floor(lm)', 'шт/мес', '«floor(lm / 1[шт/мес]) * 1[шт/мес]»', 'floor(lm / 1[шт/мес]) * 1[шт/мес]', 1000],
    ['round(t, 1)', 'мин', '«round(t / 1[мин], 1) * 1[мин]»', 'round(t / 1[мин], 1) * 1[мин]', 20.3, 20.25],
    ['round(x)', 'ч', '«round(x / 1[ч]) * 1[ч]»', 'round(x / 1[ч]) * 1[ч]', 2],
    // conversion error through the canonical unit must not decide the edge: 15.5 min → 15.499999999999998, 31 min → 30.999999999999996
    ['round(t)', 'мин', '«round(t / 1[мин]) * 1[мин]»', 'round(t / 1[мин]) * 1[мин]', 16, 15.5],
    ['floor(t)', 'мин', '«floor(t / 1[мин]) * 1[мин]»', 'floor(t / 1[мин]) * 1[мин]', 31, 31],
    ['ceil(t)', 'мин', '«ceil(t / 1[мин]) * 1[мин]»', 'ceil(t / 1[мин]) * 1[мин]', 125, 125], // 125.00000000000001
    // a percent next to a rate in a comparison/max is not "a multiplier of the neighbour" but a rate value
    ['max(g, 5%)', '1/год', '«0.05[1/год]»', 'max(g, 0.05[1/год])', 0.05],
    ['g > 5% ? 1 : 0', 'доля', '«0.05[1/год]»', 'g > 0.05[1/год] ? 1 : 0', 0],
    // rate ± percent: both meanings are named, "points" give points
    ['g + 2%', '1/год', '«0.02[1/год]»', 'g + 0.02[1/год]', 0.05],
    ['g + 2%', '1/год', '«g * (1 + 2%)»', 'g * (1 + 2%)', 0.0306],
  ];

  for (const [f, u, hint, fixed, want, t] of CASES) {
    it(`«${f}» → ${hint} → «${fixed}» = ${want}`, () => {
      expect(msg(f, u)).toContain(hint);
      expect(res(fixed, u, t ?? 30)).toBeCloseTo(want, 9);
    });
  }

  it('max(g, 5%): старая подсказка «g * 5%» больше не выдаётся (она молча теряла «пол» ставки)', () => {
    const m2 = msg('max(g, 5%)', '1/год');
    expect(m2).not.toContain('«g * 5%»');
    expect(m2).toContain('«<база> * 5%»'); // the base placeholder does not parse — it cannot be copied blindly
    expect(typeof res('max(g, <база> * 5%)', '1/год')).toBe('object');
  });

  it('не ставка (деньги/мес, шт/мес) ± процент — одна подсказка «× (1 + p)», без «пунктов»', () => {
    for (const [f, u] of [['m + 5%', 'деньги/мес'], ['lm + 5%', 'шт/мес'], ['1[исп/ч] + 5%', 'исп/ч']]) {
      const m2 = msg(f, u);
      expect(m2, f).toContain('* (1 + 5%)»');
      expect(m2, f).not.toContain('пункты');
      expect(m2, f).not.toContain(`0.05[${u}]`);
    }
  });

  it('процент внутри константы («2 * 5%») — не голое число: подсказки «× 1[мин]» нет', () => {
    expect(msg('t + 2 * 5%', 'мин')).not.toContain('1[мин]');
  });

  it('свежая проверка 55176ae: сокращающаяся составная единица — без готового текста (было «5[(деньги/ч)·(мин)]» = 1/60 денег)', () => {
    for (const [f, u] of [['hm * t + 5', 'деньги'], ['t * lm + 5', 'шт'], ['m * x + 5', 'деньги'], ['max(hm * t, 10)', 'деньги'], ['t * t + 5', 'мин^2'], ['m / x + 5', 'деньги/мес/ч']]) {
      const m2 = msg(f, u);
      expect(m2, f).not.toMatch(/\)[·/]\(/);
      expect(m2, f).toContain('квадратных скобках');
    }
    const r = msg('round(hm * t)', 'деньги');
    expect(r).not.toMatch(/\)·\(/);
    expect(r).toContain('раздели на единицу');
    expect(res('hm * t + 5[деньги]', 'деньги')).toBeCloseTo(30, 9); // the person writes their own unit — the number is correct
  });

  it('свежая проверка 55176ae: процент в max/сравнении у НЕ ставки — без «0.05[ед]» (пол в 5 копеек / 3 секунды)', () => {
    expect(msg('max(m, 5%)', 'деньги/мес')).not.toContain('0.05[деньги/мес]');
    expect(msg('t > 5% ? 1 : 0', 'доля')).not.toContain('0.05[мин]');
    expect(msg('5% - m', 'деньги/мес')).not.toContain('0.05[деньги/мес]');
    expect(msg('max(m, 5%)', 'деньги/мес')).toContain('«<база> * 5%»');
  });

  it('свежая проверка 55176ae: погрешность пересчёта снята, честные большие числа целы', () => {
    const b = (f: string, x: number): number | { code: string; message: string } => {
      const m = buildModel([...ALL, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: f })], net());
      const r = displayOf(m, 'f@@system', computeAll(m, inputsOf(values({ ...base, 't@@system': num(31), 'big@@system': num(x) }), 'sys')));
      return r.ok ? r.value : { code: r.error.code, message: r.error.message };
    };
    expect(b('round(big)', 1234567890123.4)).toBe(1234567890123);
    expect(b('floor(big)', 123456789012.9)).toBe(123456789012);
    expect(b('round(big, 2)', 12345678901.235)).toBeCloseTo(12345678901.24, 6);
    // the conversion tail does not survive until the subtraction: 999.9999999999999 − 1000 does not give −1 under floor
    expect(b('floor(lm / 1[шт/мес] - 1000)', 0)).toBe(0);
    expect(b('floor(t / 1[мин] - 31)', 0)).toBe(0);
    // a tail also arises in multiplication: 123 / 60 × 60 = 122.99999999999999
    expect(b('floor(big / 60 * 60)', 123)).toBe(123);
    // and inside round: 1.005 × 100 = 100.49999999999999
    expect(b('round(big, 2)', 1.005)).toBe(1.01);
    // tails of "+" and "−"
    expect(b('floor(big + 0.2 + 0.1)', 0.7)).toBe(1);
    expect(b('floor(big - 0.35)', 4.35)).toBe(4);
    expect(b('ceil(big - 0.35)', 4.35)).toBe(4);
  });

  it('свежая проверка df413ee: floor/ceil(k / d * d) = k на популяции — 1820 случаев, ни одного промаха', () => {
    const miss: string[] = [];
    for (const d of [3, 7, 12, 13, 60, 365, 730]) {
      const mf = buildModel([...ALL, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: `floor(big / ${d} * ${d})` })], net());
      const mc = buildModel([...ALL, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: `ceil(big / ${d} * ${d})` })], net());
      // small k — the tail of small numbers (absolute part of the tolerance), 1e6+ — of large ones (relative part)
      for (const k of [...Array.from({ length: 100 }, (_, i) => i + 1), ...Array.from({ length: 30 }, (_, i) => 1000000 + i)]) {
        const ins = inputsOf(values({ ...base, 't@@system': num(31), 'big@@system': num(k) }), 'sys');
        for (const [name, m] of [['floor', mf], ['ceil', mc]] as const) {
          const r = displayOf(m, 'f@@system', computeAll(m, ins));
          if (!(r.ok && r.value === k)) miss.push(`${name}(${k}/${d}*${d}) = ${r.ok ? r.value : r.error.code}`);
        }
      }
    }
    expect(miss).toEqual([]);
  });

  it('свежая проверка 55176ae: подсказка лексера не предлагает неразбираемое «0.5.5» и «1e3.5»', () => {
    for (const [f, bad] of [['max(t, 0.5,5)', '0.5.5'], ['max(t, 1e3,5)', '1e3.5']]) {
      const r = res(f, 'мин');
      expect(typeof r === 'object' && r.code, f).toBe('parse');
      expect(typeof r === 'object' && r.message, f).not.toContain(`«${bad}»`);
      expect(typeof r === 'object' && r.message, f).toContain('пробел после запятой');
    }
  });

  it('свежая проверка 55176ae: «%/шт» — не ставка, совета «1/шт» нет; «g - -5%» — «замени … на …»', () => {
    for (const u of ['%/шт', '%/1', '%/доля']) {
      const e = buildModel([v({ id: 'r', unit: u, scope: 'system', kind: 'input' })], net()).defErrors.get('r');
      expect(e?.message, u).not.toContain('«1/');
      expect(e?.message, u).toContain('отдельную переменную');
    }
    expect(msg('g - -5%', '1/год')).toContain('замени «-5%» на «-0.05[1/год]»');
  });

  it('clamp(t, 0, 8): все голые аргументы — в одной подсказке; подставили обе — считается', () => {
    const m2 = msg('clamp(t, 0, 8)', 'мин');
    expect(m2).toContain('«0[мин]»');
    expect(m2).toContain('«8[мин]»');
    expect(res('clamp(t, 0[мин], 8[мин])', 'мин')).toBeCloseTo(8, 9);
  });

  it('п.4: «%/мес» — ставку советует в «1/мес», не в «1/год» (иначе ×12)', () => {
    const e = buildModel([v({ id: 'r', unit: '%/мес', scope: 'system', kind: 'input' })], net()).defErrors.get('r');
    expect(e?.message).toContain('«1/мес»');
    expect(e?.message).not.toContain('1/год');
    // 5 % per month → 0.05 in 1/month = 0.6 in 1/year
    const r = run([v({ id: 'r', unit: '1/мес', scope: 'system', kind: 'input' }), v({ id: 'y', unit: '1/год', scope: 'system', kind: 'formula', expr: 'r' })], { 'r@@system': num(0.05) }).get('y', '@system');
    expect(r.ok && Math.abs(r.value - 0.6) < 1e-9).toBe(true);
  });

  it('п.5: запятая в числе — громкая ошибка разбора, а не второй аргумент (max(t, 0,5) было 5)', () => {
    for (const f of ['max(t, 0,5)', 'round(ok * 1,5)', 'x + 0,5']) {
      const r = res(f, f.startsWith('x') ? 'ч' : f.startsWith('max') ? 'мин' : 'доля');
      expect(typeof r === 'object' && r.code, f).toBe('parse');
      expect(typeof r === 'object' && r.message, f).toContain('через точку');
    }
    expect(res('max(ok, 1, 5)', 'доля')).toBeCloseTo(5, 9); // a comma with a space separates arguments, as before
  });

  it('п.6–8: подсказки не ведут в новую ошибку — агрегаты названы верно, пример связи существует', () => {
    expect(msg('sum(t * 2)', 'мин')).not.toContain('worker');
    expect(msg('sum(t * 2)', 'мин')).not.toContain('performer.rate'); // there is no such link in the system scope
    expect(msg('sum(t * 2)', 'мин')).toContain('связь.переменная');
  });

  it('п.7: «sqrt(t) + 5» — нет неразбираемого «5[ч^0.5]»; подсказка называет измерение без готового текста', () => {
    const m2 = msg('sqrt(t) + 5', 'мин');
    expect(m2).not.toMatch(/\^0\.5\]/);
    expect(m2).toContain('квадратных скобках');
  });

  it('п.10: «5 [мин]» с пробелом — ошибка с советом писать вплотную', () => {
    const r = res('t + 5 [мин]', 'мин');
    expect(typeof r === 'object' && r.message).toContain('вплотную');
  });

  it('M2: сосед у суммы разных единиц — единица ЛЕВОГО слагаемого (выбор зафиксирован)', () => {
    expect(msg('t + x + 5', 'мин')).toContain('«5[мин]»');
    expect(msg('x + t + 5', 'ч')).toContain('«5[ч]»');
  });
});

/*
 * Declared precision, "fraction ± %", 15 digits, the decimal comma ("1,5").
 * The judge is the number after evaluation, not the text.
 */
describe('решения 30.09: точность, «доля ± %», 15 цифр, «1,5»', () => {
  const A = v({ id: 'a', unit: 'деньги', scope: 'system', kind: 'input' });
  const B = v({ id: 'b', unit: 'деньги', scope: 'system', kind: 'input' });
  const C = v({ id: 'c', unit: 'деньги', scope: 'system', kind: 'input' });
  const W = v({ id: 'w', unit: 'доля', scope: 'system', kind: 'input', precision: 0.1 }); // "weight to 0.1"
  const P = v({ id: 'p', unit: '%', scope: 'system', kind: 'input' });
  const T = v({ id: 't', unit: 'мин', scope: 'system', kind: 'input' });
  const D = v({ id: 'd', unit: 'деньги', scope: 'system', kind: 'input', precision: 0.01 }); // declared explicitly
  const Q = v({ id: 'q', unit: 'шт', scope: 'system', kind: 'input' });
  const ALL = [A, B, C, W, P, T, D, Q];
  const base = { 'd@@system': num(1), 'q@@system': num(3), 'a@@system': num(449.06), 'b@@system': num(5901.39), 'c@@system': num(6314.45), 'w@@system': num(2.3), 'p@@system': num(0.2), 't@@system': num(30) };
  const res = (expr: string, unit: string, over: Record<string, InputRecord> = {}): number | { code: string; message: string } => {
    const m = buildModel([...ALL, v({ id: 'f', unit, scope: 'system', kind: 'formula', expr })], net());
    const e = m.defErrors.get('f');
    if (e !== undefined) return { code: e.code, message: e.message };
    const r = displayOf(m, 'f@@system', computeAll(m, inputsOf(values({ ...base, ...over }), 'sys')));
    return r.ok ? r.value : { code: r.error.code, message: r.error.message };
  };
  const msg = (f: string, u: string): string => {
    const r = res(f, u);
    expect(typeof r, f).toBe('object');
    return typeof r === 'object' ? r.message : '';
  };

  it('пример владельца: ceil(449.06 + 5901.39 − 6314.45) = 36 (в памяти 36.00000000000091)', () => {
    expect(449.06 + 5901.39 - 6314.45).not.toBe(36); // the tail really is there
    expect(res('ceil(449.06 + 5901.39 - 6314.45)', 'доля')).toBe(36);
    expect(res('floor(449.06 + 5901.39 - 6314.45)', 'доля')).toBe(36);
    expect(res('round(449.06 + 5901.39 - 6314.45)', 'доля')).toBe(36);
  });

  it('то же на переменных-деньгах (умолчание — до сотых) через «/ 1[деньги]»', () => {
    expect(res('ceil((a + b - c) / 1[деньги])', 'доля')).toBe(36);
    expect(res('ceil((a + b - c) / 1[деньги]) * 1[деньги]', 'деньги')).toBe(36);
  });

  it('округление итога до 50 и вес вверх до целого — на объявленной точности', () => {
    // 36.00000000000091 / 50 → exactly 0.72 → ceil 1 → 50; without the tail it would be the same, we check "exactly 50"
    expect(res('ceil((a + b - c) / 50[деньги]) * 50[деньги]', 'деньги')).toBe(50);
    // weight 2.3 (precision 0.1): 2.3 / 0.1 = 22.999999999999996 → ceil 23, not 24
    expect(2.3 / 0.1).not.toBe(23);
    expect(res('ceil(w / 0.1)', 'доля')).toBe(23);
  });

  it('ввод приводится к ОБЪЯВЛЕННОЙ точности: 36.004 ₾ → 36; вес 2.36 → 2.4; умолчание единицы ввод не трогает', () => {
    expect(res('d', 'деньги', { 'd@@system': num(36.004) })).toBe(36);
    // the default "money to hundredths" does not touch INPUT: a price of 0.0045 per piece is not zeroed
    const mIn = buildModel(ALL, net());
    const inVal = displayOf(mIn, 'a@@system', computeAll(mIn, inputsOf(values({ ...base, 'a@@system': num(0.0045) }), 'sys')));
    expect(inVal.ok && inVal.value).toBe(0.0045);
    expect(res('a * q / 1[шт]', 'деньги', { 'a@@system': num(0.0045), 'q@@system': num(100000) })).toBeCloseTo(450, 9);
    expect(res('w', 'доля', { 'w@@system': num(2.36) })).toBeCloseTo(2.4, 12);
    expect(res('t', 'мин', { 't@@system': num(30.123456) })).toBeCloseTo(30.123456, 9); // minutes have no precision — left untouched
  });

  it('ввод на сетке ровно: 0.35004 ₾ → 0.35 (не 0.35000000000000003); −0.001 ₾ → 0, не −0', () => {
    expect(res('d', 'деньги', { 'd@@system': num(0.35004) })).toBe(0.35);
    expect(Object.is(res('d', 'деньги', { 'd@@system': num(-0.001) }), 0)).toBe(true);
  });

  it('точность объявлена в единице ПАСПОРТА: 0.01 ₾/мес — это сотые рубля в месяц, не 7.3 ₾/мес', () => {
    const Mo = v({ id: 'mo', unit: 'деньги/мес', scope: 'system', kind: 'input', precision: 0.01 });
    const m = buildModel([...ALL, Mo], net());
    const r = displayOf(m, 'mo@@system', computeAll(m, inputsOf(values({ ...base, 'mo@@system': num(1000.004) }), 'sys')));
    expect(r.ok && r.value).toBeCloseTo(1000, 9);
  });

  it('независимое ревью eeb4dc7: приведение ввода — половина вверх без двоичного хвоста', () => {
    expect(res('w', 'доля', { 'w@@system': num(2.05) })).toBeCloseTo(2.1, 12); // 2.05 / 0.1 = 20.499999999999996
    expect(res('ceil(w)', 'доля', { 'w@@system': num(2.05) })).toBe(3);
    expect(res('d', 'деньги', { 'd@@system': num(1.005) })).toBe(1.01);
    expect(res('d', 'деньги', { 'd@@system': num(0.145) })).toBe(0.15);
  });

  it('независимое ревью eeb4dc7: смена паспорта не переинтерпретирует старый ввод; три точки не приводятся', () => {
    const X = v({ id: 'x', unit: 'ч', scope: 'system', kind: 'input', precision: 0.1 });
    const m = buildModel([...ALL, X], net());
    const old: InputRecord = { value: { kind: 'number', value: 3 }, sources: [{ kind: 'interview' }], unit: 'мин' };
    const r = displayOf(m, 'x@@system', computeAll(m, inputsOf(values({ ...base, 'x@@system': old }), 'sys')));
    expect(r.ok && r.value * 60).toBeCloseTo(3, 9); // 3 min, not 6 (0.05 h → 0.1 h)
    const rng: InputRecord = { value: { kind: 'range', range: { best: 1.996, typical: 2.004, worst: 2.004 } }, sources: [{ kind: 'interview' }] };
    const mR = buildModel(ALL, net());
    const rv = displayOf(mR, 'd@@system', computeAll(mR, inputsOf(values({ ...base, 'd@@system': rng }), 'sys')));
    expect(rv.ok && rv.value).toBe(2.004); // the point = what Monte Carlo draws
  });

  it('независимое ревью eeb4dc7: крупные суммы с сокращением, цепочка через количество, деление не подменяет', () => {
    // 1e7–1e8: 15525975.82 + 14626556.63 − 30152496.45 = exactly 36.00, in memory 36.00000000372529
    const big = { 'a@@system': num(15525975.82), 'b@@system': num(14626556.63), 'c@@system': num(30152496.45) };
    expect(15525975.82 + 14626556.63 - 30152496.45).not.toBe(36);
    expect(res('ceil((a + b - c) / 1[деньги])', 'доля', big)).toBe(36);
    expect(res('floor((c - a - b) / 1[деньги])', 'доля', big)).toBe(-36);
    // 1e8: the tail 1.49e-8 exceeds a millionth of a cent — only the noise of the terms bounds it
    const bigger = { 'a@@system': num(40878152.84), 'b@@system': num(54425287.24), 'c@@system': num(95303404.08) };
    expect(40878152.84 + 54425287.24 - 95303404.08 - 36).toBeGreaterThan(1e-8);
    expect(res('ceil((a + b - c) / 1[деньги])', 'доля', bigger)).toBe(36);
    // "+" only: 40878152.84 + 54425287.24 + (−95303404.08); "−" only: 90349268.91 − 20397543.9 − 69951689.01
    expect(res('ceil((a + b + c) / 1[деньги])', 'доля', { ...bigger, 'c@@system': num(-95303404.08) })).toBe(36);
    expect(res('floor((a - b - c) / 1[деньги])', 'доля', { 'a@@system': num(90349268.91), 'b@@system': num(20397543.9), 'c@@system': num(69951689.01) })).toBe(36);
    // cancellation through "+": 16412.83 + (−16376.83) = 36.00000000000182
    expect(res('ceil((a + b) / 1[деньги])', 'доля', { 'a@@system': num(16412.83), 'b@@system': num(-16376.83) })).toBe(36);
    // minutes with declared precision (canonical unit is hours): 80041 + 77762 − 157798 = 5 min, in memory 5.000000000009095
    const M1 = v({ id: 'm1', unit: 'мин', scope: 'system', kind: 'input', precision: 1 });
    const M2 = v({ id: 'm2', unit: 'мин', scope: 'system', kind: 'input', precision: 1 });
    const M3 = v({ id: 'm3', unit: 'мин', scope: 'system', kind: 'input', precision: 1 });
    const mm = buildModel([...ALL, M1, M2, M3, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil((m1 + m2 - m3) / 1[мин])' })], net());
    const rr = displayOf(mm, 'f@@system', computeAll(mm, inputsOf(values({ ...base, 'm1@@system': num(80041), 'm2@@system': num(77762), 'm3@@system': num(157798) }), 'sys')));
    expect(rr.ok && rr.value).toBe(5);
    // (1224.81 + 2888.46 − 3954.27) · 3 = exactly 477; the quantity is a variable without declared precision
    expect(res('ceil((a + b - c) * q / 1[деньги] / 1[шт])', 'доля', { 'a@@system': num(1224.81), 'b@@system': num(2888.46), 'c@@system': num(3954.27) })).toBe(477);
    // division by a large number: for money 1e-9 is below a millionth of the precision — that is 0.00 at the declared
    // precision; with a finer declared precision it is an honest number
    expect(res('ceil(a * 1.00000001 / 1[деньги])', 'доля', { 'a@@system': num(5) })).toBe(6);
  });

  it('ревью ff6ab64: цепочка через формулу, sum по связи, секунды, ₾/мес, множитель 1000 и 766', () => {
    // a formula total, then rounding: 5558.64 + 9650.67 − 14624.31 = 585.00
    const NET = v({ id: 'net', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'a + b - c' });
    const m1 = buildModel([...ALL, NET, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil(net / 1[деньги])' })], net());
    const r1 = displayOf(m1, 'f@@system', computeAll(m1, inputsOf(values({ ...base, 'a@@system': num(5558.64), 'b@@system': num(9650.67), 'c@@system': num(14624.31) }), 'sys')));
    expect(r1.ok && r1.value).toBe(585);
    // sum over a link: 16412.83 + (−16376.83) on two nodes = 36.00
    const X = v({ id: 'x', unit: 'деньги', scope: 'node', kind: 'input' });
    const m2 = buildModel([...ALL, X, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil(sum(nodes.x) / 1[деньги])' })], net());
    const r2 = displayOf(m2, 'f@@system', computeAll(m2, inputsOf(values({ ...base, 'x@S1': num(16412.83), 'x@S2': num(-16376.83) }), 'sys')));
    expect(r2.ok && r2.value).toBe(36);
    // seconds with precision 1: 35589 + 43708 − 79285 = 12 s
    const secs = ['s1', 's2', 's3'].map((id) => v({ id, unit: 'с', scope: 'system', kind: 'input', precision: 1 }));
    const m3 = buildModel([...ALL, ...secs, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil((s1 + s2 - s3) / 1[с])' })], net());
    const r3 = displayOf(m3, 'f@@system', computeAll(m3, inputsOf(values({ ...base, 's1@@system': num(35589), 's2@@system': num(43708), 's3@@system': num(79285) }), 'sys')));
    expect(r3.ok && r3.value).toBe(12);
    // money per month with precision 0.01: 1389.45 + 2354.03 − 3869.48 = −126.00
    const mons = ['k1', 'k2', 'k3'].map((id) => v({ id, unit: 'деньги/мес', scope: 'system', kind: 'input', precision: 0.01 }));
    const m4 = buildModel([...ALL, ...mons, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil((k1 + k2 - k3) / 1[деньги/мес])' })], net());
    const r4 = displayOf(m4, 'f@@system', computeAll(m4, inputsOf(values({ ...base, 'k1@@system': num(1389.45), 'k2@@system': num(2354.03), 'k3@@system': num(3869.48) }), 'sys')));
    expect(r4.ok && r4.value).toBe(-126);
    // a multiplier after cancellation: (16.17 − 16.89) · 1000 = −720; (9447.59 + 5323.88 − 14538.47) · 766 = 178478
    expect(res('ceil((a - b) * 1000 / 1[деньги])', 'доля', { 'a@@system': num(16.17), 'b@@system': num(16.89) })).toBe(-720);
    expect(res('ceil((a + b - c) * q / 1[деньги] / 1[шт])', 'доля', { 'a@@system': num(9447.59), 'b@@system': num(5323.88), 'c@@system': num(14538.47), 'q@@system': num(766) })).toBe(178478);
  });

  it('точность — только положительное число, иначе громкая ошибка паспорта', () => {
    for (const bad of [0, -0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      const m = buildModel([v({ id: 'q', unit: 'деньги', scope: 'system', kind: 'input', precision: bad })], net());
      expect(m.defErrors.get('q')?.message, String(bad)).toContain('точность');
    }
  });

  it('хвост дальше миллионной доли шага не притягивается: неверно выведенная точность не подменяет число', () => {
    // 36.004 is a literal with precision 0.001: ceil gives 37, not 36
    expect(res('ceil(36.004)', 'доля')).toBe(37);
    expect(res('ceil(a / 1[деньги] + 0.004)', 'доля')).toBe(450);
  });

  it('точность проходит сквозь abs/max/«? :»/«*»/целую степень и запись литерала с экспонентой', () => {
    // c − a − b = −36.00000000000091: floor would give −37
    expect(res('floor((c - a - b) / 1[деньги])', 'доля')).toBe(-36);
    expect(res('ceil(abs(c - a - b) / 1[деньги])', 'доля')).toBe(36);
    expect(res('floor(max(c - a - b, -100[деньги]) / 1[деньги])', 'доля')).toBe(-36);
    expect(res('ceil(a > 0[деньги] ? (a + b - c) / 1[деньги] : 0)', 'доля')).toBe(36);
    expect(res('ceil((a + b - c) * 2 / 1[деньги])', 'доля')).toBe(72);
    expect(res('ceil(((a + b - c) / 1[деньги]) ^ 2)', 'доля')).toBe(1296);
    expect(res('ceil(4.4906e2 + 5901.39 - 6314.45)', 'доля')).toBe(36);
    expect(res('p + 5[пп]', '%')).toBeCloseTo(0.25, 12);
  });

  it('выборка Монте-Карло к точности не приводится — и хвостом не считается: 449.0634 ₾ не становится 449.06', () => {
    const m = buildModel([...ALL, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil((a + b - c) / 1[деньги])' })], net());
    const vals = computeAll(m, inputsOf(values(base), 'sys'), { overrides: new Map([['a@@system', 449.0634]]) });
    const r = displayOf(m, 'f@@system', vals);
    expect(r.ok && r.value).toBe(37); // 36.0034 → ceil 37; "snapping" to hundredths would give 36
    // and close to the grid but not a tail: 36.0005 (half a hundredth step) is not snapped either
    const near = displayOf(m, 'f@@system', computeAll(m, inputsOf(values(base), 'sys'), { overrides: new Map([['a@@system', 449.0605]]) }));
    expect(near.ok && near.value).toBe(37);
    // a ten-thousandth of a cent is still an honest sample value, not the noise of the terms (~4e-10)
    const nearer = displayOf(m, 'f@@system', computeAll(m, inputsOf(values(base), 'sys'), { overrides: new Map([['a@@system', 449.0601]]) }));
    expect(nearer.ok && nearer.value).toBe(37);
  });

  it('точность литерала по записи: мелкая величина у края — не хвост (ceil(3 + 2e-7) = 4, ceil(1 / 10000000) = 1)', () => {
    expect(res('ceil(3 + 2e-7)', 'доля')).toBe(4);
    expect(res('ceil(1 / 10000000)', 'доля')).toBe(1);
  });

  it('«p + 5%» у доли — громкая ошибка с двумя вариантами; оба варианта считаются', () => {
    const m1 = msg('p + 5%', '%');
    expect(m1).toContain('«p + 5[п.п.]»');
    expect(m1).toContain('«p * (1 + 5%)»');
    expect(res('p + 5[п.п.]', '%')).toBeCloseTo(0.25, 12);
    expect(res('p * (1 + 5%)', '%')).toBeCloseTo(0.21, 12);
    const m2 = msg('p - 5%', '%');
    expect(m2).toContain('«p - 5[п.п.]»');
    expect(m2).toContain('«p * (1 - 5%)»');
    expect(msg('p + -5%', '%')).toContain('«p - 5[п.п.]»');
    expect(msg('5% - p', '%')).toContain('«5[п.п.] - p»');
    // a percent constant of any form: a sum of percents, a percent with a multiplier
    for (const f of ['5% + 3% + p', 'p + 0.5 * 5%', 'p + 5% * 2']) expect(typeof res(f, '%'), f).toBe('object');
    // a multiplier and numbers — legitimate, as before
    expect(res('1 + 5%', 'доля')).toBeCloseTo(1.05, 12);
    expect(res('100 + 3%', 'доля')).toBeCloseTo(100.03, 12);
    expect(res('t * (1 + 5%)', 'мин')).toBeCloseTo(31.5, 12);
  });

  it('больше 15 значащих цифр в формуле — громкая ошибка; 15 и меньше — законно', () => {
    const bad = res('1234567890.1234567 * 1', 'доля');
    expect(typeof bad === 'object' && bad.message).toContain('15 значащих цифр');
    expect(res('12345678901.2345', 'доля')).toBe(12345678901.2345); // 15 digits
    expect(typeof res('1234567890.123456', 'доля')).toBe('object'); // 16 digits — already an error
    expect(res('0.000000000000000123', 'доля')).toBe(1.23e-16); // leading zeros are not significant
    expect(res('1000000000000000000', 'доля')).toBe(1e18); // trailing zeros of an integer are not significant
    expect(res('1.000000000000000', 'доля')).toBe(1); // and zeros of the fraction: stored exactly
    expect(typeof res('0.1e-400', 'доля')).toBe('object'); // vanishingly small — loud, like 1e400
  });

  it('«max(1,5)» — громкая ошибка, в подсказке оба прочтения', () => {
    const m1 = msg('max(1,5)', 'доля');
    expect(m1).toContain('«1.5»');
    expect(m1).toContain('«1, 5»');
    expect(res('max(1, 5)', 'доля')).toBe(5);
  });
});

describe('независимое ревью eeb4dc7: inferUnit не стирает метку точности с дерева модели', () => {
  it('после inferUnit по дереву модели ceil(449.06 + 5901.39 − 6314.45) по-прежнему 36', () => {
    const vars = ['a', 'b', 'c'].map((id) => v({ id, unit: 'деньги', scope: 'system', kind: 'input' }));
    const m = buildModel([...vars, v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr: 'ceil((a + b - c) / 1[деньги])' })], net());
    inferUnit(m.asts.get('f')!, (p) => ({ text: 'деньги', dims: p[0] === undefined ? {} : { M: 1 }, scale: 1 }));
    const ins = inputsOf(values({ 'a@@system': num(449.06), 'b@@system': num(5901.39), 'c@@system': num(6314.45) }), 'sys');
    const r = displayOf(m, 'f@@system', computeAll(m, ins));
    expect(r.ok && r.value).toBe(36);
  });
});
