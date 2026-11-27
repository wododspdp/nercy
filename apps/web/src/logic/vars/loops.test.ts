/** Loops — modelling: stocks by steps, iteration, the loop object, sign with a condition, type. */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';
import { layerKey, type LayerValues } from '../layers/types.js';
import type { InputRecord, VarDef } from './types.js';
import { buildModel, computeAll, inputsOf, encodeInput } from './engine.js';
import { isVarError } from './graph.js';
import { mulberry32 } from '@ops/core';
import { simulateDynamics } from './dynamics.js';
import { findLoops, classifyLoop, probeSign, loopRecord, putLoopRecord, loopRecordsFromValues, causalEdges } from './loops.js';

const net: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};
const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'kind'>): VarDef => ({ name: d.id, meaning: '', scope: 'system', ...d });
const num = (x: number): InputRecord => ({ value: { kind: 'number', value: x }, sources: [{ kind: 'interview' }] });
function ins(xs: Record<string, number>) {
  const vals: LayerValues = { [layerKey('sys', 'vars', '@system')]: Object.fromEntries(Object.entries(xs).map(([k, x]) => [k, encodeInput(num(x))])) };
  return inputsOf(vals, 'sys');
}
const K = (id: string) => `${id}@@system`;

/* queue B: inflow a, outflow done = B / tau → balancing, steady state B* = a · tau */
const backlog = (): VarDef[] => [
  v({ id: 'B', unit: 'шт', kind: 'input', role: 'stock', flow: 'a - done' }),
  v({ id: 'a', unit: 'шт/мес', kind: 'input' }),
  v({ id: 'tau', unit: 'мес', kind: 'input' }),
  v({ id: 'done', unit: 'шт/мес', kind: 'formula', expr: 'B / tau' }),
];

/* Brooks's law: people n = B / w; output out = n·p − k·n(n−1)/2; B' = a − out */
const brooks = (): VarDef[] => [
  v({ id: 'B', unit: 'шт', kind: 'input', role: 'stock', flow: 'a - out' }),
  v({ id: 'a', unit: 'шт/мес', kind: 'input' }),
  v({ id: 'w', unit: 'шт', kind: 'input' }),
  v({ id: 'p', unit: 'шт/мес', kind: 'input' }),
  v({ id: 'k', unit: 'шт/мес', kind: 'input' }),
  v({ id: 'n', unit: 'доля', kind: 'formula', expr: 'B / w' }),
  v({ id: 'out', unit: 'шт/мес', kind: 'formula', expr: 'n * p - k * n * (n - 1) / 2' }),
];

describe('динамика: накопители шагами по времени', () => {
  it('постоянный поток — линейный рост ровно: 10 + 5·12 = 70', () => {
    const m = buildModel([v({ id: 'S', unit: 'шт', kind: 'input', role: 'stock', flow: '5[шт/мес]' })], net);
    const r = simulateDynamics(m, ins({ S: 10 }), { dt: 1, dtUnit: 'мес', steps: 12 });
    if (isVarError(r)) throw new Error(r.message);
    expect(r.error).toBeUndefined();
    expect(r.series[K('S')]![12]).toBeCloseTo(70, 9);
    expect(r.t).toEqual(Array.from({ length: 13 }, (_, i) => i));
  });

  it('балансирующая петля выходит на a·tau (200), от любого начала', () => {
    const m = buildModel(backlog(), net);
    for (const b0 of [0, 500]) {
      const r = simulateDynamics(m, ins({ B: b0, a: 100, tau: 2 }), { dt: 0.05, dtUnit: 'мес', steps: 800, watch: [K('done')] });
      if (isVarError(r)) throw new Error(r.message);
      const last = r.series[K('B')]!.at(-1)!;
      expect(Math.abs(last - 200) / 200).toBeLessThan(0.01);
      expect(r.series[K('done')]!.at(-1)!).toBeCloseTo(100, 0);
    }
  });

  it('громко: поток не у накопителя; единица потока не «накопитель/время»; шаг не во времени; накопитель-формула', () => {
    expect(buildModel([v({ id: 'x', unit: 'шт', kind: 'input', flow: '1[шт/ч]' })], net).defErrors.get('x')?.message).toMatch(/только у накопителя/);
    expect(buildModel([v({ id: 'x', unit: 'шт', kind: 'input', role: 'stock', flow: '1[шт]' })], net).defErrors.get('x')?.message).toMatch(/поток/);
    const m = buildModel(backlog(), net);
    const bad = simulateDynamics(m, ins({ B: 0, a: 1, tau: 1 }), { dt: 1, dtUnit: 'шт', steps: 3 });
    expect(isVarError(bad) && bad.message).toMatch(/не время/);
    // a formula stock with a flow — loud already in the model (otherwise loops are duplicated)
    const f = buildModel([v({ id: 'S', unit: 'шт', kind: 'formula', expr: '1[шт]', role: 'stock', flow: '1[шт/мес]' })], net);
    expect(f.defErrors.get('S')?.message).toMatch(/это ввод/);
    expect(findLoops(f).loops).toEqual([]);
  });

  it('накопители сдвигаются ОДНОВРЕМЕННО (все потоки — по состоянию начала шага), не по очереди', () => {
    // A' = B, B' = −A: simultaneously — (1,0) → (1,−1) → (0,−2); sequentially it would be (0,−1)
    const vars = [
      v({ id: 'A', unit: 'шт', kind: 'input', role: 'stock', flow: 'B / 1[мес]' }),
      v({ id: 'B', unit: 'шт', kind: 'input', role: 'stock', flow: '0[шт/мес] - A / 1[мес]' }),
    ];
    const r = simulateDynamics(buildModel(vars, net), ins({ A: 1, B: 0 }), { dt: 1, dtUnit: 'мес', steps: 2 });
    if (isVarError(r)) throw new Error(r.message);
    expect(r.series[K('A')]!.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([1, 1, 0]);
    expect(r.series[K('B')]!.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0, -1, -2]);
  });

  it('ревью: накопитель, введённый в другой единице («т» при паспорте «кг»), не искажается', () => {
    const m = buildModel([v({ id: 'S', unit: 'кг', kind: 'input', role: 'stock', flow: '0[кг/мес]' })], net);
    const vals: LayerValues = { [layerKey('sys', 'vars', '@system')]: { S: encodeInput({ ...num(1), unit: 'т' }) } };
    const r = simulateDynamics(m, inputsOf(vals, 'sys'), { dt: 1, dtUnit: 'мес', steps: 2 });
    if (isVarError(r)) throw new Error(r.message);
    expect(r.series[K('S')]).toEqual([1000, 1000, 1000]);
  });

  it('ревью: минус и раскачка — предупреждения, а не молчание', () => {
    const m = buildModel(backlog(), net);
    const swing = simulateDynamics(m, ins({ B: 0, a: 100, tau: 2 }), { dt: 5, dtUnit: 'мес', steps: 10 });
    if (isVarError(swing)) throw new Error(swing.message);
    expect(swing.warnings.join(' ')).toMatch(/ушёл в минус/);
    expect(swing.warnings.join(' ')).toMatch(/скачет пилой/);
    const calm = simulateDynamics(m, ins({ B: 0, a: 100, tau: 2 }), { dt: 0.05, dtUnit: 'мес', steps: 200 });
    expect(!isVarError(calm) && calm.warnings).toEqual([]);
  });

  it('повторное ревью: пила Эйлера ловится и затухающая; монотонный подход к равновесию — без ложной тревоги', () => {
    const m = buildModel(backlog(), net);
    const damped = simulateDynamics(m, ins({ B: 0, a: 100, tau: 2 }), { dt: 3, dtUnit: 'мес', steps: 30 }); // 0, 300, 150, 225…
    expect(!isVarError(damped) && damped.warnings.join(' ')).toMatch(/скачет пилой/);
    // jitter of the last bits at equilibrium is not a sawtooth (scenario: τ = 2.75, step 2.46)
    // found by brute force: without a noise threshold these cases gave a false "sawtooth" at equilibrium
    for (const [tau, dt, a] of [[2.40702083655633, 2.3260750345542998, 307.44663935527205], [1.0887657335959375, 0.807840170133109, 261.33037155866623], [3.899861543625593, 3.0923578666643907, 287.9598176330328]] as const) {
      const r = simulateDynamics(m, ins({ B: 0, a, tau }), { dt, dtUnit: 'мес', steps: 300 });
      if (isVarError(r)) throw new Error(r.message);
      expect(r.warnings).toEqual([]);
    }
    const rng = mulberry32(3);
    for (let i = 0; i < 60; i++) {
      const tau = 0.5 + rng() * 3; const dt = tau * (0.05 + rng() * 0.9); // dt/tau < 1 — no oscillation
      const r = simulateDynamics(m, ins({ B: 0, a: 100, tau }), { dt, dtUnit: 'мес', steps: 80 });
      if (isVarError(r)) throw new Error(r.message);
      expect(r.warnings).toEqual([]);
    }
  });

  it('повторное ревью: минус — тревога только у «вещей»; денежный баланс законно отрицателен; шаг 0 — ввод', () => {
    const bal = buildModel([v({ id: 'D', unit: 'деньги', kind: 'input', role: 'stock', flow: '50[деньги/мес] - 80[деньги/мес]' })], net);
    const r1 = simulateDynamics(bal, ins({ D: 100 }), { dt: 1, dtUnit: 'мес', steps: 10 });
    expect(!isVarError(r1) && r1.warnings).toEqual([]);
    const things = buildModel([v({ id: 'S', unit: 'шт', kind: 'input', role: 'stock', flow: '0[шт/мес] - 30[шт/мес]' })], net);
    const r2 = simulateDynamics(things, ins({ S: 50 }), { dt: 1, dtUnit: 'мес', steps: 3 });
    expect(!isVarError(r2) && r2.warnings.join(' ')).toMatch(/ушёл в минус на шаге 2/);
    const r3 = simulateDynamics(things, ins({ S: -5 }), { dt: 1, dtUnit: 'мес', steps: 1 });
    expect(!isVarError(r3) && r3.warnings.join(' ')).toMatch(/на шаге 1/);
  });

  it('третье ревью: копеечное округление потока на равновесии — не пила; рост амплитуды колебаний — предупреждение', () => {
    const vars = [
      v({ id: 'C', unit: 'деньги', kind: 'input', role: 'stock', flow: 'inc - out' }),
      v({ id: 'inc', unit: 'деньги/мес', kind: 'input' }),
      v({ id: 'tau', unit: 'мес', kind: 'input' }),
      v({ id: 'out', unit: 'деньги/мес', kind: 'formula', expr: 'C / tau' }), // до копеек по умолчанию (У2)
    ];
    const m = buildModel(vars, net);
    const rng = mulberry32(8);
    for (let i = 0; i < 40; i++) {
      const tau = 0.5 + rng() * 3; const dt = tau * (0.05 + rng() * 0.9);
      const r = simulateDynamics(m, ins({ C: 0, inc: 10 + rng() * 500, tau }), { dt, dtUnit: 'мес', steps: 200 });
      if (isVarError(r)) throw new Error(r.message);
      expect(r.warnings).toEqual([]);
    }
    // two stocks exchanging through their difference: explicit Euler oscillates at any step
    const osc = buildModel([
      v({ id: 'A', unit: 'шт', kind: 'input', role: 'stock', flow: '(B - c) / tau' }),
      v({ id: 'B', unit: 'шт', kind: 'input', role: 'stock', flow: '(c - A) / tau' }),
      v({ id: 'c', unit: 'шт', kind: 'input' }), v({ id: 'tau', unit: 'мес', kind: 'input' }),
    ], net);
    const r = simulateDynamics(osc, ins({ A: 110, B: 100, c: 100, tau: 1 }), { dt: 0.5, dtUnit: 'мес', steps: 60 });
    expect(!isVarError(r) && r.warnings.join(' ')).toMatch(/амплитуда колебаний растёт/);
  });

  it('третье ревью: минус у цены и составных — тревога; у ровно «деньги» и безразмерных — законен', () => {
    const price = buildModel([v({ id: 'P', unit: 'деньги/шт', kind: 'input', role: 'stock', flow: '0[деньги/шт/мес] - 5[деньги/шт/мес]' })], net);
    const r = simulateDynamics(price, ins({ P: 7 }), { dt: 1, dtUnit: 'мес', steps: 3 });
    expect(!isVarError(r) && r.warnings.join(' ')).toMatch(/ушёл в минус на шаге 2/);
    const dev = buildModel([v({ id: 'X', unit: 'доля', kind: 'input', role: 'stock', flow: '0[1/мес] - 0.5[1/мес]' })], net);
    const r2 = simulateDynamics(dev, ins({ X: 0.2 }), { dt: 1, dtUnit: 'мес', steps: 3 });
    expect(!isVarError(r2) && r2.warnings).toEqual([]);
  });

  it('ошибка посреди ряда — громко, с номером шага; ряд обрывается, а не идёт с NaN', () => {
    // done = a / B: as soon as B reaches 0 — division by zero
    const vars = [
      v({ id: 'B', unit: 'шт', kind: 'input', role: 'stock', flow: '0[шт/мес] - 1[шт/мес]' }),
      v({ id: 'a', unit: 'шт', kind: 'input' }),
      v({ id: 'q', unit: 'доля', kind: 'formula', expr: 'a / B' }),
    ];
    const r = simulateDynamics(buildModel(vars, net), ins({ B: 3, a: 1 }), { dt: 1, dtUnit: 'мес', steps: 10, watch: [K('q')] });
    if (isVarError(r)) throw new Error(r.message);
    expect(r.error?.message).toMatch(/^шаг 3 /);
    expect(r.series[K('B')]).toEqual([3, 2, 1]);
    expect(r.t).toEqual([0, 1, 2]);
  });

  it('алгебраический круг без накопителя: сходится — число; расходится — громкая ошибка', () => {
    const ok = buildModel([v({ id: 'x', unit: 'доля', kind: 'formula', expr: '0.5 * y + 1' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: 'x' })], net);
    expect(computeAll(ok, ins({})).get(K('x'))).toBeCloseTo(2, 6);
    const bad = buildModel([v({ id: 'x', unit: 'доля', kind: 'formula', expr: '2 * y + 1' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: 'x' })], net);
    const e = computeAll(bad, ins({})).get(K('x'));
    expect(isVarError(e) && e.code).toBe('cycle-no-converge');
  });
});

describe('петли: объект карты, знак с условием, тип', () => {
  it('петля — объект: id, участники по ходу причинности, связи, «через накопитель»', () => {
    const m = buildModel(backlog(), net);
    const { loops, truncated } = findLoops(m);
    expect(truncated).toBe(false);
    expect(loops.map((l) => l.id)).toEqual([`петля:${K('B')}→${K('done')}`]);
    expect(loops[0]!.edges).toEqual([{ from: K('B'), to: K('done'), via: 'formula' }, { from: K('done'), to: K('B'), via: 'flow' }]);
    expect(loops[0]!.viaStock).toBe(true);
    // the id does not depend on the order of the passports
    expect(findLoops(buildModel([...backlog()].reverse(), net)).loops.map((l) => l.id)).toEqual(loops.map((l) => l.id));
    expect(causalEdges(m)).toContainEqual({ from: K('a'), to: K('B'), via: 'flow' });
    // above the limit — truncation is loud, not silent
    const two = buildModel([...backlog(), v({ id: 'C', unit: 'деньги', kind: 'input', role: 'stock', flow: 'C * r' }), v({ id: 'r', unit: '1/мес', kind: 'input' })], net);
    expect(findLoops(two).loops.length).toBe(2);
    expect(findLoops(two, 1)).toMatchObject({ truncated: true });
    expect(findLoops(two, 1).loops.length).toBe(1);
  });

  it('балансирующая: + (очередь → отток) и − (отток → очередь); условие замера записано', () => {
    const m = buildModel(backlog(), net);
    const r = classifyLoop(m, ins({ B: 50, a: 100, tau: 2 }), findLoops(m).loops[0]!);
    if (isVarError(r)) throw new Error(r.message);
    expect(r.signs.map((s) => s.sign)).toEqual([1, -1]);
    expect(r.type).toBe('balancing');
    expect(Object.keys(r.signs[0]!.at).sort()).toEqual([K('B'), K('tau')].sort());
  });

  it('усиливающая: капитал растёт от самого себя (петля из одной связи)', () => {
    const m = buildModel([v({ id: 'C', unit: 'деньги', kind: 'input', role: 'stock', flow: 'C * r' }), v({ id: 'r', unit: '1/мес', kind: 'input' })], net);
    const { loops } = findLoops(m);
    expect(loops.map((l) => l.id)).toEqual([`петля:${K('C')}`]);
    const r = classifyLoop(m, ins({ C: 1000, r: 0.05 }), loops[0]!);
    expect(!isVarError(r) && r.type).toBe('reinforcing');
  });

  it('закон Брукса: знак «люди → выпуск» меняется вне режима — и петля меняет тип; условие у каждого знака своё', () => {
    const m = buildModel(brooks(), net);
    const loop = findLoops(m).loops.find((l) => l.nodes.includes(K('out')))!;
    expect(loop.nodes).toEqual([K('B'), K('n'), K('out')]);
    const small = classifyLoop(m, ins({ B: 30, a: 50, w: 10, p: 10, k: 1 }), loop); // n = 3
    const large = classifyLoop(m, ins({ B: 300, a: 50, w: 10, p: 10, k: 1 }), loop); // n = 30
    if (isVarError(small) || isVarError(large)) throw new Error('замер');
    const nOut = (r: typeof small) => r.signs.find((s) => s.edge.from === K('n'))!;
    expect(nOut(small).sign).toBe(1);
    expect(nOut(large).sign).toBe(-1);
    expect(small.type).toBe('balancing');
    expect(large.type).toBe('reinforcing');
    expect(nOut(small).at[K('n')]).toBeCloseTo(3, 9);
    expect(nOut(large).at[K('n')]).toBeCloseTo(30, 9);
  });

  it('плоская связь в точке замера — тип «не определён», связь названа', () => {
    const vars = [
      v({ id: 'B', unit: 'шт', kind: 'input', role: 'stock', flow: 'a - done' }),
      v({ id: 'a', unit: 'шт/мес', kind: 'input' }),
      v({ id: 'cap', unit: 'шт/мес', kind: 'input' }),
      v({ id: 'done', unit: 'шт/мес', kind: 'formula', expr: 'min(B / 1[мес], cap)' }),
    ];
    const m = buildModel(vars, net);
    const r = classifyLoop(m, ins({ B: 500, a: 10, cap: 20 }), findLoops(m).loops[0]!); // hit the capacity
    if (isVarError(r)) throw new Error(r.message);
    expect(r.type).toBe('undetermined');
    expect(r.flat).toEqual([`${K('B')} → ${K('done')}`]);
  });

  it('ревью: знак «постоянная часть + малая переменная» не выходит ложным нулём; излом — помечен', () => {
    for (const c of [10, 1000, 1e6, 1e12]) {
      const m = buildModel([v({ id: 'x', unit: 'доля', kind: 'input' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: `x + ${c}` })], net);
      const s = probeSign(m, computeAll(m, ins({ x: 1 })), { from: K('x'), to: K('y'), via: 'formula' });
      expect(!isVarError(s) && s.sign).toBe(1);
    }
    const km = buildModel([v({ id: 'x', unit: 'доля', kind: 'input' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: 'min(x, 5)' })], net);
    const kink = probeSign(km, computeAll(km, ins({ x: 5 })), { from: K('x'), to: K('y'), via: 'formula' });
    expect(!isVarError(kink) && [kink.sign, kink.kink]).toEqual([0, true]);
    // a response on the right, none on the left: max(x, 5) at x = 5 is a kink, not "+"
    const mx = buildModel([v({ id: 'x', unit: 'доля', kind: 'input' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: 'max(x, 5)' })], net);
    const k2 = probeSign(mx, computeAll(mx, ins({ x: 5 })), { from: K('x'), to: K('y'), via: 'formula' });
    expect(!isVarError(k2) && [k2.sign, k2.kink]).toEqual([0, true]);
    // the domain edge: sqrt(x) at x = 0 — an error on the left, the sign by the right side
    const sq = buildModel([v({ id: 'x', unit: 'доля', kind: 'input' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: 'sqrt(x)' })], net);
    const e0 = probeSign(sq, computeAll(sq, ins({ x: 0 })), { from: K('x'), to: K('y'), via: 'formula' });
    expect(!isVarError(e0) && [e0.sign, e0.kink, e0.domainEdge]).toEqual([1, undefined, true]);
    // only the left side is valid: the response comes from it, not NaN
    const sl = buildModel([v({ id: 'x', unit: 'доля', kind: 'input' }), v({ id: 'y', unit: 'доля', kind: 'formula', expr: 'sqrt(0 - x)' })], net);
    const e1 = probeSign(sl, computeAll(sl, ins({ x: 0 })), { from: K('x'), to: K('y'), via: 'formula' });
    expect(!isVarError(e1) && [e1.sign, Number.isFinite(e1.response), e1.domainEdge]).toEqual([-1, true, true]);
    const flat = probeSign(km, computeAll(km, ins({ x: 9 })), { from: K('x'), to: K('y'), via: 'formula' });
    expect(!isVarError(flat) && [flat.sign, flat.kink]).toEqual([0, undefined]);
  });

  it('замер хранится только со знаком И условием; переживает запись/чтение', () => {
    const m = buildModel(backlog(), net);
    const r = classifyLoop(m, ins({ B: 50, a: 100, tau: 2 }), findLoops(m).loops[0]!);
    if (isVarError(r)) throw new Error(r.message);
    const rec = loopRecord(r, '2026-09-29T20:00:00Z');
    const vals = putLoopRecord({}, 'sys', rec);
    expect(loopRecordsFromValues(vals, 'sys')).toEqual([rec]);
    expect(() => putLoopRecord({}, 'sys', { ...rec, signs: [{ ...rec.signs[0]!, at: {} }] })).toThrow(/без условия/);
    const broken = { [layerKey('sys', 'loops', '@system')]: { [`loop:${rec.id}`]: JSON.stringify({ ...rec, signs: [{ ...rec.signs[0], at: {} }] }) } };
    expect(() => loopRecordsFromValues(broken, 'sys')).toThrow(/без условия/);
    // sign by probing: a shift without rounding to precision
    const s = probeSign(m, computeAll(m, ins({ B: 50, a: 100, tau: 2 })), { from: K('tau'), to: K('done'), via: 'formula' });
    expect(!isVarError(s) && s.sign).toBe(-1);
  });
});

describe('записи петель из значений: запись с дефектом — отказ записи (01.10)', () => {
  it('битый JSON и знак без условия — в rejected; годные читаются', async () => {
    const { loopRecordsFromValuesReport, loopRecordsFromValues } = await import('./loops.js');
    const { layerKey } = await import('../layers/types.js');
    const k = layerKey('sys', 'loops', '@system');
    const v = { [k]: { 'loop:a': JSON.stringify({ id: 'a', signs: [{ at: { x: 1 } }] }), 'loop:b': '{', 'loop:c': JSON.stringify({ id: 'c', signs: [{ at: {} }] }) } };
    const r = loopRecordsFromValuesReport(v, 'sys');
    expect(r.items.map((x) => x.id)).toEqual(['a']);
    expect(r.rejected.map((x) => x.key)).toEqual(['loop:b', 'loop:c']);
    expect(() => loopRecordsFromValues(v, 'sys')).toThrow(/битый JSON/);
  });
});
