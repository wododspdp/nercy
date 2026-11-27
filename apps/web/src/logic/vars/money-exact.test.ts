/**
 * MONEY IS COMPUTED EXACTLY.
 *
 * Every class of ±1 errors found by independent reviews is a lock: the repro
 * + a population whose exact result lies EXACTLY on the rounding edge (where ceil/floor
 * err by one). The exact answer is in integer minor units (BigInt), not through float.
 */
import { describe, it, expect } from 'vitest';
import type { SandboxNet } from '../sandbox.js';
import { SANDBOX_SINK } from '../sandbox.js';
import { layerKey, type LayerValues } from '../layers/types.js';
import type { InputRecord, VarDef } from './types.js';
import { buildModel, computeAll, displayOf, inputsOf, encodeInput, evalMonteCarloChunk } from './engine.js';

const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'>): VarDef => ({ name: d.id, meaning: '', ...d });
const num = (x: number): InputRecord => ({ value: { kind: 'number', value: x }, sources: [{ kind: 'interview' }] });

function netOf(n: number): SandboxNet {
  const ids = Array.from({ length: n }, (_, i) => `S${i + 1}`);
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: ids.map((id, i) => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }] })),
  };
}

function values(inputs: Record<string, number>): LayerValues {
  const out: LayerValues = {};
  for (const [k, x] of Object.entries(inputs)) {
    const at = k.indexOf('@');
    const key = layerKey('sys', 'vars', k.slice(at + 1));
    out[key] = { ...(out[key] ?? {}), [k.slice(0, at)]: encodeInput(num(x)) };
  }
  return out;
}

/** The value of the formula `f@@system` (in the passport unit). */
function calc(vars: VarDef[], inputs: Record<string, number>, stations = 2): number | string {
  const m = buildModel(vars, netOf(stations));
  const e = m.defErrors.get('f');
  if (e !== undefined) return `${e.code}: ${e.message}`;
  const r = displayOf(m, 'f@@system', computeAll(m, inputsOf(values(inputs), 'sys')));
  return r.ok ? r.value : `${r.error.code}: ${r.error.message}`;
}

/* a deterministic generator; money is integer minor units → a number from the decimal notation */
function prng(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}
const kop = (r: () => number, max: number): bigint => BigInt(Math.floor(r() * max * 100));
const rub = (c: bigint): number => Number(`${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`);

const money = (id: string, extra: Partial<VarDef> = {}): VarDef => v({ id, unit: 'деньги', scope: 'system', kind: 'input', ...extra });
const A = money('a');
const B = money('b');
const C = money('c');
const E = money('e');
const Q = v({ id: 'q', unit: 'шт', scope: 'system', kind: 'input' });
const N = v({ id: 'n', unit: 'шт', scope: 'system', kind: 'input' });
const FL = v({ id: 'fl', unit: 'доля', scope: 'system', kind: 'input' });
const f = (expr: string): VarDef => v({ id: 'f', unit: 'доля', scope: 'system', kind: 'formula', expr });
const net1 = v({ id: 'net', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'a + b - c' });

/** a + b − c = target exactly (in minor units): c is chosen to hit the edge. */
function edgeTriple(r: () => number, scale: number, target: bigint): { a: number; b: number; c: number } {
  const a = kop(r, scale);
  const b = kop(r, scale);
  return { a: rub(a), b: rub(b), c: rub(a + b - target * 100n) };
}

const POP = 300;

describe('деньги точно: репро ±1 из ревью', () => {
  it('пример владельца и прямые суммы', () => {
    expect(calc([f('ceil(449.06 + 5901.39 - 6314.45)')], {})).toBe(36);
    expect(calc([A, B, C, f('ceil((a + b - c) / 1[деньги])')], { 'a@@system': 40878152.84, 'b@@system': 54425287.24, 'c@@system': 95303404.08 })).toBe(36);
  });

  it('цепочка через формулу (17f4c8e): net = a + b − c → ceil(net) = 48', () => {
    expect(calc([A, B, C, net1, f('ceil(net / 1[деньги])')], { 'a@@system': 48333927.09, 'b@@system': 19676702.62, 'c@@system': 68010581.71 })).toBe(48);
  });

  it('× количество (17f4c8e): (1452.94 + 1484.70 − 2940.64) · 68074 → ceil = −204222', () => {
    expect(calc([A, B, C, Q, f('ceil((a + b - c) * q / 1[деньги] / 1[шт])')], { 'a@@system': 1452.94, 'b@@system': 1484.7, 'c@@system': 2940.64, 'q@@system': 68074 })).toBe(-204222);
  });

  it('₾/год с точностью 0.01 (17f4c8e): floor = 23', () => {
    const k = (id: string) => v({ id, unit: 'деньги/год', scope: 'system', kind: 'input', precision: 0.01 });
    expect(calc([k('k1'), k('k2'), k('k3'), f('floor((k1 + k2 - k3) / 1[деньги/год])')], { 'k1@@system': 59107985.93, 'k2@@system': 71550016.13, 'k3@@system': 130657979.06 })).toBe(23);
  });

  it('деление на переменную и тернарник с веткой без точности (17f4c8e)', () => {
    expect(calc([A, B, C, N, f('ceil((a + b - c) / (n / 1[шт]) / 1[деньги])')], { 'a@@system': 6503.4, 'b@@system': 6256.63, 'c@@system': 12870.03, 'n@@system': 5 })).toBe(-22);
    const R = v({ id: 'r', unit: 'доля', scope: 'system', kind: 'input' });
    expect(calc([A, B, C, FL, R, f('ceil((fl > 0 ? a + b - c : a * r) / 1[деньги])')], { 'a@@system': 5558.64, 'b@@system': 9650.67, 'c@@system': 14624.31, 'fl@@system': 1, 'r@@system': 0.5 })).toBe(585);
  });

  it('× 1000 после сокращения (ff6ab64): (16.17 − 16.89) · 1000 → ceil = −720', () => {
    expect(calc([A, B, f('ceil((a - b) * 1000 / 1[деньги])')], { 'a@@system': 16.17, 'b@@system': 16.89 })).toBe(-720);
  });

  it('цена за штуку 0.0045 ₾ не обнуляется (вопрос 28): 0.0045 · 100000 = 450', () => {
    const P = v({ id: 'p', unit: 'деньги/шт', scope: 'system', kind: 'input' });
    expect(calc([P, Q, f('ceil(p * q / 1[деньги])')], { 'p@@system': 0.0045, 'q@@system': 100000 })).toBe(450);
  });
});

/**
 * Locks one per mechanism: every scene is such that
 * exactly ONE mechanism holds it — without floor/ceil (their tolerance covered
 * the alignment) and without the formula's money precision (it covered + − ×).
 */
describe('деньги точно: каждый механизм решения 29 — своим замком', () => {
  const fu = (unit: string, expr: string, extra: Partial<VarDef> = {}): VarDef => v({ id: 'f', unit, scope: 'system', kind: 'formula', expr, ...extra });
  const H = (id: string) => v({ id, unit: 'ч', scope: 'system', kind: 'input' });

  it('− выравнивается по знакам: 0.3 − 0.1 = 0.2 ровно (часы, без точности и округления)', () => {
    expect(calc([H('a'), H('b'), fu('ч', 'a - b')], { 'a@@system': 0.3, 'b@@system': 0.1 })).toBe(0.2);
  });

  it('+ выравнивается по знакам: 0.1 + 0.2 = 0.3 ровно', () => {
    expect(calc([H('a'), H('b'), fu('ч', 'a + b')], { 'a@@system': 0.1, 'b@@system': 0.2 })).toBe(0.3);
  });

  it('× выравнивается по СУММЕ знаков: 1.1 · 3 = 3.3; 0.1 · 0.1 = 0.01 (не по большему)', () => {
    expect(calc([H('a'), fu('ч', 'a * 3')], { 'a@@system': 1.1 })).toBe(3.3);
    expect(calc([H('a'), H('b'), fu('ч', 'a * b / 1[ч]')], { 'a@@system': 0.1, 'b@@system': 0.1 })).toBe(0.01);
  });

  it('sum по связи выравнивается: 0.1 + 0.2 = 0.3 ровно', () => {
    const X = v({ id: 'x', unit: 'ч', scope: 'node', kind: 'input' });
    expect(calc([X, fu('ч', 'sum(nodes.x)')], { 'x@S1': 0.1, 'x@S2': 0.2 })).toBe(0.3);
  });

  it('формула в деньгах: ÷ приводится к копейкам (10 ₾ / 3 = 3.33)', () => {
    expect(calc([A, fu('деньги', 'a / 3')], { 'a@@system': 10 })).toBe(3.33);
  });

  it('формула с точностью 0.01: пересчёт ₾/мес → ₾/год ложится на сетку копеек', () => {
    const K = v({ id: 'k', unit: 'деньги/мес', scope: 'system', kind: 'input' });
    const miss: string[] = [];
    for (let c = 1; c <= 3000; c++) {
      const x = c * 1.01 + 0.07;
      const k = Number(x.toFixed(2));
      const got = calc([K, fu('деньги/год', 'k', { precision: 0.01 })], { 'k@@system': k });
      const want = Number((k * 12).toFixed(2));
      if (got !== want) miss.push(`${k} → ${got}, надо ${want}`);
    }
    expect(miss.slice(0, 5)).toEqual([]);
  });

  it('операнд вне 10 знаков (результат деления) не выравнивается: складывается как есть', () => {
    // 42424.77672440665 — 11 digits: the "decimal notation" of such a number is division noise, not minor units
    const b = -42424.77672440665;
    expect(calc([H('a'), H('b'), fu('ч', 'a + b')], { 'a@@system': 42402, 'b@@system': b })).toBe(42402 + b);
  });

  it('показ: хвост пересчёта снимается, честное число — нет (ставки и вводы без точности не квантуются)', () => {
    // a price per unit: 0.010000000001 is not "a minor unit with a tail" but an honest rate
    const K = v({ id: 'k', unit: 'деньги/шт', scope: 'system', kind: 'input' });
    expect(calc([K, fu('деньги/шт', 'k')], { 'k@@system': 0.010000000001 })).toBe(0.010000000001);
    // a money input without a declared precision is shown as entered
    const m = buildModel([A], netOf(2));
    const r = displayOf(m, 'a@@system', computeAll(m, inputsOf(values({ 'a@@system': 0.010000000001 }), 'sys')));
    expect(r.ok && r.value).toBe(0.010000000001);
  });

  it('показ: ввод в прежней единице (₾/мес при паспорте «₾/год, 0.01») на миллионах не округляется', () => {
    const K = v({ id: 'k', unit: 'деньги/год', scope: 'system', kind: 'input', precision: 0.01 });
    const m = buildModel([K], netOf(2));
    const vals: LayerValues = { [layerKey('sys', 'vars', '@system')]: { k: encodeInput({ ...num(10000000.001), unit: 'деньги/мес' }) } };
    const r = displayOf(m, 'k@@system', computeAll(m, inputsOf(vals, 'sys')));
    expect(r.ok).toBe(true);
    expect(Math.abs((r.ok ? r.value : 0) - 120000000.012)).toBeLessThan(1e-6);
  });

  it('сравнения в каноне (ревью утра, HIGH): равное на экране — равно; на копейку — нет', () => {
    const K = (id: string) => v({ id, unit: 'деньги/мес', scope: 'system', kind: 'input', precision: 0.01 });
    const r = prng(29);
    const miss: string[] = [];
    for (let i = 0; i < 500; i++) {
      const a = kop(r, 1e6); const b = kop(r, 1e6);
      const ka = rub(a); const kb = rub(b); const s = rub(a + b); const s1 = rub(a + b + 1n);
      const y = rub(a * 12n);
      const ins = { 'k@@system': ka, 'k2@@system': kb };
      const got = [
        calc([K('k'), K('k2'), f(`k + k2 == ${s}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 != ${s}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 < ${s}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 <= ${s}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 > ${s}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 >= ${s}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k >= ${y}[деньги/год] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 == ${s1}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k2'), f(`k + k2 < ${s1}[деньги/мес] ? 1 : 0`)], ins),
      ];
      const want = [1, 0, 0, 1, 0, 1, 1, 0, 1];
      if (JSON.stringify(got) !== JSON.stringify(want)) miss.push(`${ka} + ${kb}: ${JSON.stringify(got)}`);
    }
    expect(miss.slice(0, 5)).toEqual([]);
  });

  it('второе ревью (HIGH): допуск сравнения не раздувается — «≈ 0 + 5» не равно 1000 и не ≥ 10', () => {
    const KM = (id: string) => v({ id, unit: 'деньги/мес', scope: 'system', kind: 'input', precision: 0.01 });
    const KY = v({ id: 'g', unit: 'деньги/год', scope: 'system', kind: 'input', precision: 0.01 });
    const miss: string[] = [];
    for (let c = 1n; c <= 1500n; c++) {
      const ins = { 'k@@system': rub(c), 'g@@system': rub(c * 12n), 'fm@@system': 5 };
      const vars = [KM('k'), KY, KM('fm')];
      const got = [
        calc([...vars, f('k - g + fm == 1000[деньги/мес] ? 1 : 0')], ins),
        calc([...vars, f('k - g + fm > 0[деньги/мес] ? 1 : 0')], ins),
        calc([...vars, f('k - g + fm >= 10[деньги/мес] ? 1 : 0')], ins),
        calc([...vars, f('k - g + fm == 5[деньги/мес] ? 1 : 0')], ins),
        calc([...vars, f('k - g + fm >= 5.01[деньги/мес] ? 1 : 0')], ins),
      ];
      if (JSON.stringify(got) !== '[0,1,0,1,0]') miss.push(`k=${rub(c)}: ${JSON.stringify(got)}`);
    }
    expect(miss.slice(0, 5)).toEqual([]);
    // cancellation in the NON-selected argument of max does not make 49.99 equal to 50
    expect(calc([A, B, money('fee'), f('max(a - b, fee) >= 50[деньги] ? 1 : 0')], { 'a@@system': 1e8, 'b@@system': 99999999.99, 'fee@@system': 49.99 })).toBe(0);
    // counters: without cancellation the tolerance is 16 ulp (n and n+1 are distinguishable up to ~2.8e14)
    expect(calc([N, f('n == 1000000000000100[шт] ? 1 : 0')], { 'n@@system': 1e15 })).toBe(0);
    expect(calc([N, f('n < 10000000000001[шт] ? 1 : 0')], { 'n@@system': 1e13 })).toBe(1);
    // at 256 ulp n == n + 1 was "yes" already from 1.8e13
    const cnt = prng(5);
    const merged: number[] = [];
    for (let i = 0; i < 200; i++) {
      const n = Math.floor(1e12 + cnt() * 1e14);
      if (calc([N, f(`n == ${n + 1}[шт] ? 1 : 0`)], { 'n@@system': n }) !== 0) merged.push(n);
    }
    expect(merged.slice(0, 3)).toEqual([]);
  });

  it('шум сравнения — каждый механизм своей сценой: +, sum, ×, ÷, округление, пересчёт единиц', () => {
    const K = (id: string, unit = 'деньги/мес') => v({ id, unit, scope: 'system', kind: 'input', precision: 0.01 });
    const X = v({ id: 'x', unit: 'деньги/год', scope: 'node', kind: 'input', precision: 0.01 });
    const r = prng(37);
    const miss: string[] = [];
    for (let i = 0; i < 300; i++) {
      const big = kop(r, 1e9); const t = BigInt(Math.floor(r() * 2000) - 1000) * 4n;
      const ins = { 'k@@system': rub(big + t), 'k2@@system': rub(-big), 'k3@@system': rub(big) };
      const got = [
        // cancellation through "+" (the second term is negative)
        calc([K('k'), K('k2'), f(`k + k2 == ${rub(t)}[деньги/мес] ? 1 : 0`)], ins),
        // the error of a difference is carried through × and ÷
        calc([K('k'), K('k3'), f(`(k - k3) * 3 == ${rub(t * 3n)}[деньги/мес] ? 1 : 0`)], ins),
        calc([K('k'), K('k3'), f(`(k - k3) / 4 == ${rub(t / 4n)}[деньги/мес] ? 1 : 0`)], ins),
        // cancellation inside a sum over a link
        calc([X, f(`sum(nodes.x) == ${rub(t)}[деньги/год] ? 1 : 0`)], { 'x@S1': rub(big + t), 'x@S2': rub(-big) }, 2),
      ];
      if (JSON.stringify(got) !== '[1,1,1,1]') miss.push(`big=${rub(big)} t=${rub(t)}: ${JSON.stringify(got)}`);
    }
    // unit conversion without arithmetic: k per month and 12·k per year are the same (the base tolerance, not 1 ulp)
    for (let c = 1n; c <= 3000n; c += 1n) {
      const got = calc([K('k'), K('g', 'деньги/год'), f('k == g ? 1 : 0')], { 'k@@system': rub(c * 997n), 'g@@system': rub(c * 997n * 12n) });
      if (got !== 1) { miss.push(`${rub(c * 997n)} ₾/мес vs ×12 ₾/год: ${got}`); break; }
    }
    // noise inside floor does not go outside: a rounded 0 + 49.99 is not 50
    expect(calc([A, B, money('fee'), f('floor((a - b) / 1[деньги]) * 1[деньги] + fee >= 50[деньги] ? 1 : 0')], { 'a@@system': 1e14, 'b@@system': 1e14, 'fee@@system': 49.99 })).toBe(0);
    expect(miss.slice(0, 5)).toEqual([]);
  });

  it('сравнение после сокращения крупных сумм (₾/мес, 1e9): разность == копейкам', () => {
    const K = (id: string) => v({ id, unit: 'деньги/мес', scope: 'system', kind: 'input', precision: 0.01 });
    const r = prng(31);
    const miss: string[] = [];
    for (let i = 0; i < 400; i++) {
      const big = kop(r, 1e9); const t = BigInt(Math.floor(r() * 20000) - 10000);
      const ins = { 'k@@system': rub(big + t), 'k2@@system': rub(big) };
      const eq = calc([K('k'), K('k2'), f(`k - k2 == ${rub(t)}[деньги/мес] ? 1 : 0`)], ins);
      const lt = calc([K('k'), K('k2'), f(`k - k2 < ${rub(t + 1n)}[деньги/мес] ? 1 : 0`)], ins);
      if (eq !== 1 || lt !== 1) miss.push(`${rub(big + t)} − ${rub(big)} vs ${rub(t)}: ${eq}, ${lt}`);
    }
    expect(miss.slice(0, 5)).toEqual([]);
  });

  it('Монте-Карло — выборки по тому же правилу, что показ: формула «₾/год, 0.01» — на сетке копеек', () => {
    // the quantile then interpolates between samples (the midpoint of two minor units is honest statistics);
    // what is guarded here is the conversion tail of EVERY sample (it was 30.960000000000004 while 30.96 was shown)
    const K = v({ id: 'k', unit: 'деньги/мес', scope: 'system', kind: 'input' });
    const G = fu('деньги/год', 'k', { precision: 0.01 });
    const rec: InputRecord = { value: { kind: 'range', range: { best: 1, typical: 20.37, worst: 90.91 } }, sources: [{ kind: 'interview' }] };
    const r = prng(8);
    const xs = Array.from({ length: 3000 }, () => ({ 'k@@system': (1 + r() * 90) * 730 }));
    const out = evalMonteCarloChunk({ defs: [K, G], net: netOf(2), inputs: [['k@@system', rec]], key: 'f@@system', xs });
    const off = out.filter((x) => typeof x !== 'number' || Number(x.toFixed(2)) !== x);
    expect(off.slice(0, 5)).toEqual([]);
  });

  it('У2 (владелец 29.09): формула «деньги за период» — до копеек по умолчанию; цена за штуку — нет', () => {
    const K = v({ id: 'k', unit: 'деньги/мес', scope: 'system', kind: 'input' });
    expect(calc([K, fu('деньги/мес', 'k / 3')], { 'k@@system': 100 })).toBe(33.33);
    expect(calc([K, fu('деньги/год', 'k')], { 'k@@system': 6721.85 })).toBe(80662.2);
    expect(calc([K, fu('деньги/день', 'k / 7')], { 'k@@system': 100 })).toBe(0.47);
    // a precision declared on the variable overrides the default: "to integers" — 10 / 3 = 3, not 3.33
    expect(calc([A, fu('деньги', 'a / 3', { precision: 1 })], { 'a@@system': 10 })).toBe(3);
    expect(calc([K, fu('деньги/год', 'k / 7', { precision: 1 })], { 'k@@system': 100 })).toBe(171); // 1200 / 7 = 171.43
    // an input in the middle of a chain is not rounded: 0.004 per month × 1000 = 4, not 0 × 1000
    expect(calc([K, fu('деньги/мес', 'k * 1000')], { 'k@@system': 0.004 })).toBe(4);
    // a price per unit is a rate, not a sum per period: it is not quantized
    const P = v({ id: 'p', unit: 'деньги/шт', scope: 'system', kind: 'input' });
    const got = calc([P, fu('деньги/шт', 'p / 3')], { 'p@@system': 100 });
    expect(Math.abs((got as number) - 100 / 3)).toBeLessThan(1e-9);
  });

  it('У1 (владелец 29.09): полкопейки — от нуля, симметрично: f(−x) = −f(x)', () => {
    const miss: string[] = [];
    for (let c = 1n; c <= 400n; c += 2n) {
      const pos = calc([A, fu('деньги', 'a / 2')], { 'a@@system': rub(c) });
      const neg = calc([A, fu('деньги', 'a / 2')], { 'a@@system': rub(-c) });
      const want = rub((c + 1n) / 2n); // x.5 of a minor unit → away from zero
      if (pos !== want || neg !== -want) miss.push(`${rub(c)} / 2 → ${pos}, ${neg}; надо ±${want}`);
    }
    expect(miss.slice(0, 5)).toEqual([]);
    expect([2.5, -2.5, 0.5, -0.5, 1.5, -1.5].map((x) => calc([f(`round(${x})`)], {}))).toEqual([3, -3, 1, -1, 2, -2]);
    expect(calc([f('round(-1.005, 2)')], {})).toBe(-1.01);
  });

  it('У9 (владелец 29.09): mod снимает хвост частного, как floor; честный остаток не обнуляется', () => {
    const K = (id: string) => v({ id, unit: 'деньги/мес', scope: 'system', kind: 'input', precision: 0.01 });
    const r = prng(9);
    const miss: string[] = [];
    for (let i = 0; i < 300; i++) {
      const big = kop(r, 1e6); const d = BigInt(Math.floor(r() * 200) - 100) * 100n; // an integer difference in major units
      const ins = { 'k@@system': rub(big + d), 'k3@@system': rub(big) };
      const zero = calc([K('k'), K('k3'), f('mod(k - k3, 1[деньги/мес]) == 0[деньги/мес] ? 1 : 0')], ins);
      const off = calc([K('k'), K('k3'), f('mod(k - k3 + 0.37[деньги/мес], 1[деньги/мес]) >= 0.37[деньги/мес] ? 1 : 0')], ins);
      if (zero !== 1 || off !== 1) miss.push(`${rub(big + d)} − ${rub(big)}: ${zero}, ${off}`);
    }
    expect(miss.slice(0, 5)).toEqual([]);
    expect(calc([f('mod(7, 3)')], {})).toBe(1);
    expect(calc([f('mod(-7, 3)')], {})).toBe(2);
    expect(calc([f('mod(0.3, 0.1)')], {})).toBe(0);
    expect(calc([f('mod(0.35, 0.1)')], {})).toBeCloseTo(0.05, 12);
    // an honest small remainder is not zeroed as "noise"
    expect(calc([f('mod(1000.0005, 1)')], {})).toBeCloseTo(0.0005, 9);
    expect(calc([f('mod(1000.0005, 1)')], {})).not.toBe(0);
    // the result is in [0, y); large quotients are not zeroed; a small x at a large y is x itself
    expect(calc([f('mod(0.9999999999999, 1)')], {})).toBeCloseTo(0.9999999999999, 15);
    expect(calc([N, f('mod(n, 7[шт]) / 1[шт]')], { 'n@@system': 1e15 + 3 })).toBe(2);
    expect(calc([f('mod(0.001, 1000000000000)')], {})).toBe(0.001);
    expect(calc([f('mod(0.5, 100000000000000)')], {})).toBe(0.5);
    // the noise of the remainder comes from |x|, not from |y|: a small x at a huge y is x itself
    expect(calc([f('mod(0.0001, 1000000000000)')], {})).toBe(0.0001);
    // the tail of the quotient honestly took the remainder below zero (x slightly below 4, but not at the noise level) — repaired into [0, 1)
    const r4 = calc([FL, f('mod(fl, 1)')], { 'fl@@system': 4 * (1 - 6 * Number.EPSILON) }) as number;
    expect(r4).toBeGreaterThan(0.99);
    expect(r4).toBeLessThan(1);
    expect(calc([f('mod(7, -3)')], {})).toBe(-2);
    expect(calc([f('mod(-0.3, 0.1)')], {})).toBe(0);
    const rr = prng(21);
    for (let i = 0; i < 2000; i++) {
      const x = Number(((rr() - 0.5) * 10 ** Math.floor(rr() * 12)).toPrecision(12)); const y = Number(((rr() < 0.5 ? -1 : 1) * (0.001 + rr() * 10 ** Math.floor(rr() * 6))).toPrecision(12));
      const got = calc([f(`mod(${x}, ${y})`)], {}) as number;
      if (!(y > 0 ? got >= 0 && got < y : got <= 0 && got > y)) throw new Error(`mod(${x}, ${y}) = ${got} вне [0, y)`);
    }
  });

  it('третье ревью (HIGH): ссылка на формулу ₾/период без точности — сравнение не теряет равенство', () => {
    const r = prng(11);
    const miss: string[] = [];
    for (const u of ['деньги/мес', 'деньги/год', 'деньги/день']) {
      const K = (id: string) => v({ id, unit: u, scope: 'system', kind: 'input' });
      const NET = v({ id: 'net', unit: u, scope: 'system', kind: 'formula', expr: 'k + k2' });
      const NET3 = v({ id: 'n3', unit: u, scope: 'system', kind: 'formula', expr: '(k + k2) * 3 / 4' });
      for (let i = 0; i < 200; i++) {
        const big = kop(r, 1e9); const t = BigInt(Math.floor(r() * 2000) - 1000) * 4n;
        const ins = { 'k@@system': rub(big + t), 'k2@@system': rub(-big) };
        const got = [
          calc([K('k'), K('k2'), NET, f(`net == ${rub(t)}[${u}] ? 1 : 0`)], ins),
          calc([K('k'), K('k2'), NET, f(`net >= ${rub(t)}[${u}] ? 1 : 0`)], ins),
          calc([K('k'), K('k2'), NET, f(`net <= ${rub(t)}[${u}] ? 1 : 0`)], ins),
          calc([K('k'), K('k2'), NET3, f(`n3 == ${rub(t * 3n / 4n)}[${u}] ? 1 : 0`)], ins),
        ];
        if (JSON.stringify(got) !== '[1,1,1,1]') miss.push(`${u} big=${rub(big)} t=${rub(t)}: ${JSON.stringify(got)}`);
      }
    }
    expect(miss.slice(0, 5)).toEqual([]);
  });
});

describe('деньги точно: популяции на краю округления (точный ответ — целые копейки)', () => {
  const cls: Array<[string, (r: () => number, i: number) => { vars: VarDef[]; ins: Record<string, number>; want: number; stations?: number }]> = [
    ['прямая сумма 1e2–1e9', (r, i) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, 10 ** (2 + (i % 8)), t);
      return { vars: [A, B, C, f('ceil((a + b - c) / 1[деньги])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c }, want: Number(t) };
    }],
    ['цепочка через 1 формулу, 5e7–1e9', (r, i) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, [5e7, 1e8, 1e9][i % 3]!, t);
      return { vars: [A, B, C, net1, f('ceil(net / 1[деньги])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c }, want: Number(t) };
    }],
    ['цепочка через 6 формул, 1e8', (r) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, 1e8, t);
      const e = rub(kop(r, 1e8));
      const chain = [
        v({ id: 'n1', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'a + b' }),
        v({ id: 'n2', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'n1 - c' }),
        v({ id: 'n3', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'n2 + e' }),
        v({ id: 'n4', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'n3 - e' }),
        v({ id: 'n5', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'n4 + e' }),
        v({ id: 'n6', unit: 'деньги', scope: 'system', kind: 'formula', expr: 'n5 - e' }),
      ];
      return { vars: [A, B, C, E, ...chain, f('floor(n6 / 1[деньги])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c, 'e@@system': e }, want: Number(t) };
    }],
    ['формула, затем × 12', (r) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, 1e8, t);
      return { vars: [A, B, C, net1, f('ceil(net * 12 / 1[деньги])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c }, want: Number(t) * 12 };
    }],
    ['× количество до 1e5', (r) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, 1e4, t);
      const q = 1 + Math.floor(r() * 1e5);
      return { vars: [A, B, C, Q, f('ceil((a + b - c) * q / 1[деньги] / 1[шт])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c, 'q@@system': q }, want: Number(t) * q };
    }],
    ['× 1000, 1e5–1e9', (r, i) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, 10 ** (5 + (i % 5)), t);
      return { vars: [A, B, C, f('floor((a + b - c) * 1000 / 1[деньги])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c }, want: Number(t) * 1000 };
    }],
    ['sum по связи, 12 узлов, 1e8', (r) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const xs = Array.from({ length: 11 }, () => kop(r, 1e8) * (r() < 0.5 ? -1n : 1n));
      const last = t * 100n - xs.reduce((acc, x) => acc + x, 0n);
      const X = v({ id: 'x', unit: 'деньги', scope: 'node', kind: 'input' });
      const ins: Record<string, number> = {};
      [...xs, last].forEach((c, k) => { ins[`x@S${k + 1}`] = rub(c); });
      return { vars: [X, f('ceil(sum(nodes.x) / 1[деньги])')], ins, want: Number(t), stations: 12 };
    }],
    ['sum по связи от формулы, 12 узлов, 1e8', (r) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const xs = Array.from({ length: 11 }, () => kop(r, 1e8) * (r() < 0.5 ? -1n : 1n));
      const last = t * 100n - xs.reduce((acc, x) => acc + x, 0n);
      const X = v({ id: 'x', unit: 'деньги', scope: 'node', kind: 'input' });
      const Y = v({ id: 'y', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'x * 1' });
      const ins: Record<string, number> = {};
      [...xs, last].forEach((c, k) => { ins[`x@S${k + 1}`] = rub(c); });
      return { vars: [X, Y, f('floor(sum(nodes.y) / 1[деньги])')], ins, want: Number(t), stations: 12 };
    }],
    ['₾/мес и ₾/год с точностью, 1e8', (r, i) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const { a, b, c } = edgeTriple(r, 1e8, t);
      const u = i % 2 === 0 ? 'деньги/мес' : 'деньги/год';
      const k = (id: string) => v({ id, unit: u, scope: 'system', kind: 'input', precision: 0.01 });
      return { vars: [k('k1'), k('k2'), k('k3'), f(`ceil((k1 + k2 - k3) / 1[${u}])`)], ins: { 'k1@@system': a, 'k2@@system': b, 'k3@@system': c }, want: Number(t) };
    }],
    ['sum по связи в ₾/год с точностью (канон не круглый → держит relErr суммы), 1e9', (r) => {
      const t = BigInt(Math.floor(r() * 2000) - 1000);
      const xs = Array.from({ length: 5 }, () => kop(r, 1e9) * (r() < 0.5 ? -1n : 1n));
      const last = t * 100n - xs.reduce((acc, x) => acc + x, 0n);
      const X = v({ id: 'x', unit: 'деньги/год', scope: 'node', kind: 'input', precision: 0.01 });
      const ins: Record<string, number> = {};
      [...xs, last].forEach((c, k) => { ins[`x@S${k + 1}`] = rub(c); });
      return { vars: [X, f('ceil(sum(nodes.x) / 1[деньги/год])')], ins, want: Number(t), stations: 6 };
    }],
    ['деление на количество (сумма кратна)', (r) => {
      const n = 1 + Math.floor(r() * 20);
      const t = BigInt((Math.floor(r() * 200) - 100) * n);
      const { a, b, c } = edgeTriple(r, 1e5, t);
      return { vars: [A, B, C, N, f('ceil((a + b - c) / (n / 1[шт]) / 1[деньги])')], ins: { 'a@@system': a, 'b@@system': b, 'c@@system': c, 'n@@system': n }, want: Number(t) / n };
    }],
    ['avg по связи, 12 узлов (сумма кратна 12)', (r) => {
      const t = BigInt((Math.floor(r() * 200) - 100) * 12);
      const xs = Array.from({ length: 11 }, () => kop(r, 1e6) * (r() < 0.5 ? -1n : 1n));
      const last = t * 100n - xs.reduce((acc, x) => acc + x, 0n);
      const X = v({ id: 'x', unit: 'деньги', scope: 'node', kind: 'input' });
      const ins: Record<string, number> = {};
      [...xs, last].forEach((c, k) => { ins[`x@S${k + 1}`] = rub(c); });
      return { vars: [X, f('ceil(avg(nodes.x) / 1[деньги])')], ins, want: Number(t) / 12, stations: 12 };
    }],
  ];

  for (const [name, gen] of cls) {
    it(`${name}: ${POP} случаев, ни одного ±1`, () => {
      const r = prng(name.length * 7919 + 17);
      const miss: string[] = [];
      for (let i = 0; i < POP; i++) {
        const c = gen(r, i);
        const got = calc(c.vars, c.ins, c.stations);
        if (got !== c.want) miss.push(`${JSON.stringify(c.ins).slice(0, 160)} → ${got}, надо ${c.want}`);
      }
      expect(miss.slice(0, 5)).toEqual([]);
    });
  }
});
