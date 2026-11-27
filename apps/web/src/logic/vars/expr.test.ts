import { describe, it, expect } from 'vitest';
import type { Dims, Unit, VarError } from './types.js';
import {
  MAX_FORMULA_LENGTH,
  MAX_PARSE_DEPTH,
  checkFormula,
  evaluate,
  formulaKey,
  inferUnit,
  parseFormula,
  showAst,
  type Ast,
  type EvalEnv,
} from './expr.js';
import { BUILTINS } from './builtins.js';
import { convert, parseUnit, sameDims } from './units.js';

/* ── helpers ─────────────────────────────────────────────────────────── */

function ast(src: string): Ast {
  const r = parseFormula(src);
  if (!r.ok) throw new Error(`не разобралось «${src}»: ${r.error.message}`);
  return r.ast;
}
function perr(src: string): VarError {
  const r = parseFormula(src);
  if (r.ok) throw new Error(`«${src}» должно было упасть`);
  return r.error;
}
function unit(text: string): Unit {
  const r = parseUnit(text);
  if ('code' in r) throw new Error(r.message);
  return r;
}

/** A world for units: path "a.b.c" → unit. */
function unitsOf(map: Record<string, string>): (p: string[]) => Unit | VarError {
  return (p) => {
    const k = p.join('.');
    if (!Object.prototype.hasOwnProperty.call(map, k)) return { code: 'unknown-var', message: `нет «${k}»` };
    return unit(map[k]!);
  };
}

/** A world for values (canonical units). */
function envOf(vals: Record<string, number | number[]>): EvalEnv {
  const get = (p: string[]) => {
    const k = p.join('.');
    return Object.prototype.hasOwnProperty.call(vals, k) ? vals[k] : undefined;
  };
  return {
    value: (p) => {
      const v = get(p);
      if (v === undefined) return { code: 'unknown-var', message: `нет «${p.join('.')}»` };
      if (Array.isArray(v)) return { code: 'ambiguous-relation', message: 'много целей' };
      return v;
    },
    values: (p) => {
      const v = get(p);
      if (v === undefined) return { code: 'unknown-var', message: `нет «${p.join('.')}»` };
      return Array.isArray(v) ? v : [v];
    },
    fn: BUILTINS,
  };
}

function calc(src: string, vals: Record<string, number | number[]> = {}): number | VarError {
  return evaluate(ast(src), envOf(vals));
}
function num(src: string, vals: Record<string, number | number[]> = {}): number {
  const r = calc(src, vals);
  if (typeof r !== 'number') throw new Error(`«${src}»: ${r.code} ${r.message}`);
  return r;
}
function dims(src: string, map: Record<string, string>): Dims | VarError {
  return inferUnit(ast(src), unitsOf(map));
}
function isErr(x: unknown): x is VarError {
  return typeof x === 'object' && x !== null && 'code' in x;
}

/* ── parsing ────────────────────────────────────────────────────────────── */

describe('разбор: приоритеты и ассоциативность', () => {
  it('* сильнее +', () => {
    expect(num('1 + 2 * 3')).toBe(7);
    expect(num('(1 + 2) * 3')).toBe(9);
  });
  it('− и / — левоассоциативны', () => {
    expect(num('10 - 4 - 3')).toBe(3);
    expect(num('64 / 4 / 2')).toBe(8);
  });
  it('^ — правоассоциативна: 2^3^2 = 2^9 = 512, а не 64', () => {
    expect(num('2^3^2')).toBe(512);
    expect(num('(2^3)^2')).toBe(64);
  });
  it('унарный минус слабее ^: -2^2 = -4; 2^-1 = 0.5; --3 = 3', () => {
    expect(num('-2^2')).toBe(-4);
    expect(num('(-2)^2')).toBe(4);
    expect(num('2^-1')).toBe(0.5);
    expect(num('--3')).toBe(3);
    expect(num('-3 * 2')).toBe(-6);
    expect(num('+3')).toBe(3);
  });
  it('«×», «·», «÷», «−» — синонимы', () => {
    expect(num('2 × 3 · 4')).toBe(24);
    expect(num('8 ÷ 2 − 1')).toBe(3);
  });
  it('числа: 1.5, .5, 1e3, 2E-2', () => {
    expect(num('1.5 + .5')).toBe(2);
    expect(num('1e3')).toBe(1000);
    expect(num('2E-2')).toBe(0.02);
  });
  it('сравнения, логика, тернарник', () => {
    expect(num('3 > 2')).toBe(1);
    expect(num('3 <= 2')).toBe(0);
    expect(num('2 == 2 and 1 != 2')).toBe(1);
    expect(num('0 or 0')).toBe(0);
    expect(num('not 0')).toBe(1);
    expect(num('!1 || 1 && 1')).toBe(1);
    expect(num('1 > 2 ? 10 : 20')).toBe(20);
    expect(num('0 ? 1 : 0 ? 2 : 3')).toBe(3); // right-associative
    expect(num('1 + 1 > 1 ? 5 : 6')).toBe(5);
    expect(num('not 1 > 2')).toBe(1); // not (1 > 2)
  });
  it('пути и ссылки собираются без повторов', () => {
    const r = parseFormula('performer.rate * edge.to.step_time + performer.rate');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.refs).toEqual([{ path: ['performer', 'rate'] }, { path: ['edge', 'to', 'step_time'] }]);
    expect(r.ast).toMatchObject({ t: 'bin', op: '+' });
  });
  it('вызов функции', () => {
    expect(num('max(1, 5, 3)')).toBe(5);
    expect(num('min(4, 2) + abs(-3)')).toBe(5);
  });
});

describe('разбор: ошибки с позицией', () => {
  it('обрыв', () => {
    const x = perr('1 +');
    expect(x.code).toBe('parse');
    expect(x.message).toMatch(/позиция 4/);
  });
  it('лишняя скобка / нет скобки', () => {
    expect(perr('(1 + 2').message).toMatch(/\)/);
    expect(perr('1 + 2)').message).toMatch(/позиция 6/);
  });
  it('пропущен оператор: «a b»', () => {
    expect(perr('a b').message).toMatch(/позиция 3/);
  });
  it('недопустимый символ — с кодом (невидимка U+200B)', () => {
    const x = perr('a' + String.fromCharCode(0x200b) + '+ b');
    expect(x.message).toContain('U+200B');
    expect(x.message).toMatch(/позиция 2/);
  });
  it('число, склеенное с именем: «2x», «1.2.3»', () => {
    expect(perr('2x').code).toBe('parse');
    expect(perr('1.2.3').code).toBe('parse');
  });
  it('цепочка сравнений запрещена', () => {
    expect(perr('1 < 2 < 3').message).toMatch(/цеплять/);
  });
  it('путь нельзя вызвать; точка без имени', () => {
    expect(perr('a.b(1)').code).toBe('parse');
    expect(perr('a.').code).toBe('parse');
  });
  it('неверная арность', () => {
    expect(perr('sqrt(1, 2)').message).toMatch(/sqrt/);
    expect(perr('clamp(1)').code).toBe('parse');
    expect(perr('max()').code).toBe('parse');
  });
  it('агрегат принимает только путь', () => {
    expect(perr('sum(1 + 2)').message).toMatch(/путь/);
  });
  it('пустая формула', () => {
    expect(perr('   ').code).toBe('parse');
  });
});

describe('безопасность: опасное не исполняется', () => {
  it('eval(…), import(…), Function(…), require(…) — неизвестные функции', () => {
    for (const s of ['eval("1")', 'import(x)', 'Function(x)', 'require(x)', 'eval(1)', 'toString(1)', 'hasOwnProperty(x)']) {
      const r = parseFormula(s);
      expect(r.ok, s).toBe(false);
      if (!r.ok) expect(['unknown-fn', 'parse']).toContain(r.error.code);
    }
    expect(perr('eval(1)').code).toBe('unknown-fn');
    expect(perr('toString(1)').code).toBe('unknown-fn'); // the Object prototype is not a whitelist
  });
  it('constructor / __proto__ / prototype — запрещённые имена в любом сегменте', () => {
    for (const s of ['constructor', '__proto__', 'a.constructor', 'x.__proto__.y', 'prototype', 'constructor(1)', 'a.constructor.constructor("x")']) {
      expect(perr(s).code, s).toBe('parse');
    }
  });
  it('кавычки/скобки-блоки/точка с запятой — ошибка разбора', () => {
    for (const s of ['"x"', "'x'", '`x`', 'a; b', '{a}', 'a[0]', 'a = 1', 'a => 1']) {
      expect(perr(s).code, s).toBe('parse');
    }
  });
  it('прототипные ключи не читаются из env: вызов идёт только по собственным ключам', () => {
    // "fn" with a prototype that has an evil function: it must not be called
    let called = false;
    const proto = { evil: { ...BUILTINS.abs!, call: () => ((called = true), 666) } };
    const fns = Object.assign(Object.create(proto), BUILTINS);
    expect(parseFormula('evil(1)', fns).ok).toBe(false);
    // even if the tree is assembled bypassing the parser — the evaluator does not go into the prototype either
    const r = evaluate({ t: 'call', name: 'evil', args: [{ t: 'num', v: 1 }] }, { value: () => 0, fn: fns });
    expect(isErr(r) && r.code).toBe('unknown-fn');
    expect(called).toBe(false);
  });
  it('в модуле нет eval / new Function / import()', async () => {
    const fs = await import('node:fs');
    const url = await import('node:url');
    for (const f of ['expr.ts', 'builtins.ts', 'units.ts']) {
      const src = fs.readFileSync(url.fileURLToPath(new URL(`./${f}`, import.meta.url)), 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/\beval\s*\(/);
      expect(code, f).not.toMatch(/new\s+Function\b/);
      expect(code, f).not.toMatch(/\bFunction\s*\(/);
      expect(code, f).not.toMatch(/\bimport\s*\(/);
    }
  });
});

describe('лимиты длины и глубины', () => {
  it('длиннее лимита — parse', () => {
    const s = '1+'.repeat(MAX_FORMULA_LENGTH) + '1';
    expect(perr(s).message).toMatch(/длиннее/);
  });
  it('ровно на лимите длины — разбирается', () => {
    expect(parseFormula('1' + ' '.repeat(MAX_FORMULA_LENGTH - 1)).ok).toBe(true);
    expect(parseFormula('1' + ' '.repeat(MAX_FORMULA_LENGTH)).ok).toBe(false);
  });
  it('вложенность скобок сверх лимита — parse, без переполнения стека', () => {
    const deep = '('.repeat(MAX_PARSE_DEPTH + 5) + '1' + ')'.repeat(MAX_PARSE_DEPTH + 5);
    expect(perr(deep).message).toMatch(/глубок/);
    const ok = '('.repeat(20) + '1' + ')'.repeat(20);
    expect(num(ok)).toBe(1);
  });
  it('глубина: унарные минусы и ^ тоже считаются', () => {
    expect(perr('-'.repeat(MAX_PARSE_DEPTH + 5) + '1').message).toMatch(/глубок/);
    expect(perr(Array(MAX_PARSE_DEPTH + 5).fill('2').join('^')).message).toMatch(/глубок/);
  });
  it('длинная цепочка сложений упирается в лимит глубины дерева', () => {
    expect(perr(Array(400).fill('a').join('+')).message).toMatch(/глубина дерева/);
    expect(parseFormula(Array(100).fill('a').join('+')).ok).toBe(true);
  });
});

/* ── the formula key ──────────────────────────────────────────────────────── */

describe('formulaKey — поиск дублей', () => {
  const key = (s: string) => formulaKey(ast(s));
  it('«a*b+c» ≡ «c + b × a»', () => {
    expect(key('a*b+c')).toBe(key('c + b × a'));
  });
  it('скобки и пробелы не влияют', () => {
    expect(key('((a))+(b)')).toBe(key('a + b'));
    expect(key('a*(b*c)')).toBe(key('(a*b)*c'));
  });
  it('a − b ≡ −b + a; a > b ≡ b < a', () => {
    expect(key('a - b')).toBe(key('-b + a'));
    expect(key('a > b')).toBe(key('b < a'));
  });
  it('различает то, что различно', () => {
    expect(key('a - b')).not.toBe(key('b - a'));
    expect(key('a / b')).not.toBe(key('b / a'));
    expect(key('a ^ b')).not.toBe(key('b ^ a'));
    expect(key('a * b + c')).not.toBe(key('a * (b + c)'));
    expect(key('a.b')).not.toBe(key('a_b'));
  });
});

/* ── units ───────────────────────────────────────────────────────────── */

describe('проверка единиц', () => {
  const W = {
    hours: 'ч',
    minutes: 'мин',
    cost: 'деньги',
    rate: 'деньги/ч',
    out: 'шт/ч',
    cap: 'шт/ч',
    share: 'доля',
    area: 'ч^2',
    'performer.rate': 'деньги/ч',
    'worker.load': 'доля',
  };
  it('«ч + деньги» → unit-mismatch сразу, с измерениями в тексте', () => {
    const r = dims('hours + cost', W);
    expect(isErr(r) && r.code).toBe('unit-mismatch');
    expect((r as VarError).message).toMatch(/сложить/);
    expect((r as VarError).message).toMatch(/hours.*время/);
    expect((r as VarError).message).toMatch(/cost.*деньги/);
  });
  it('и в вычитании, и в сравнении, и в ветвях тернарника', () => {
    expect((dims('hours - cost', W) as VarError).code).toBe('unit-mismatch');
    expect((dims('hours > cost', W) as VarError).code).toBe('unit-mismatch');
    expect((dims('share > 0.5 ? hours : cost', W) as VarError).code).toBe('unit-mismatch');
  });
  it('мин и ч — одно измерение: складываются', () => {
    expect(dims('hours + minutes', W)).toEqual({ T: 1 });
  });
  it('деньги/ч × ч = деньги', () => {
    expect(dims('rate × hours', W)).toEqual({ M: 1 });
    expect(dims('performer.rate * hours', W)).toEqual({ M: 1 });
  });
  it('шт/ч ÷ шт/ч = доля', () => {
    expect(dims('out / cap', W)).toEqual({});
  });
  it('^ — показатель-константа; дробная тоже', () => {
    expect(dims('hours ^ 2', W)).toEqual({ T: 2 });
    expect(dims('area ^ 0.5', W)).toEqual({ T: 1 });
    expect(dims('hours ^ (1 + 1)', W)).toEqual({ T: 2 });
    expect((dims('hours ^ share', W) as VarError).code).toBe('unit-mismatch'); // a variable exponent on a dimensional quantity
    expect(dims('(1 + share) ^ share', W)).toEqual({}); // a dimensionless base — allowed
    expect((dims('share ^ hours', W) as VarError).code).toBe('unit-mismatch');
  });
  it('сравнение даёт безразмерное; and/or только над условиями', () => {
    expect(dims('hours > minutes', W)).toEqual({});
    expect((dims('hours and share', W) as VarError).code).toBe('unit-mismatch');
  });
  it('голое число — всегда безразмерное, и ноль тоже (решение владельца 30.09): рядом с размерным — ошибка', () => {
    for (const f of ['max(0, hours)', 'hours + 0', 'hours + 1', 'hours > 0 ? cost : 0']) {
      expect((dims(f, W) as VarError).code, f).toBe('unit-mismatch');
    }
    expect(dims('max(0[ч], hours)', W)).toEqual({ T: 1 });
    expect(dims('hours * 2', W)).toEqual({ T: 1 });
  });
  it('неизвестная переменная пробрасывается от unitOf', () => {
    expect((dims('nope + 1', W) as VarError).code).toBe('unknown-var');
  });
  it('checkFormula: результат сверяется с паспортом', () => {
    const ok = checkFormula('rate * hours', 'деньги', unitsOf(W));
    expect(ok.ok).toBe(true);
    const bad = checkFormula('rate * hours', 'деньги/мес', unitsOf(W));
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.code).toBe('unit-mismatch');
      expect(bad.error.message).toMatch(/деньги/);
      expect(bad.error.message).toMatch(/ставка/);
    }
    expect(checkFormula('out / cap', '%', unitsOf(W)).ok).toBe(true);
    const pe = checkFormula('rate *', 'деньги', unitsOf(W));
    expect(!pe.ok && pe.error.code).toBe('parse');
    const ue = checkFormula('rate', 'попугаи', unitsOf(W));
    expect(!ue.ok && ue.error.code).toBe('parse');
  });
});

describe('сигнатуры builtins', () => {
  const W = { area: 'ч^2', hours: 'ч', cost: 'деньги', share: 'доля', lam: 'шт/ч', mu: 'шт/ч', lamr: '1/ч', staff: 'чел', xs: 'ч' };
  it('sqrt(ч^2) = ч', () => {
    expect(dims('sqrt(area)', W)).toEqual({ T: 1 });
  });
  it('ln/exp/log10 размерного → ошибка', () => {
    expect((dims('ln(hours)', W) as VarError).code).toBe('unit-mismatch');
    expect((dims('exp(cost)', W) as VarError).code).toBe('unit-mismatch');
    expect(dims('log10(share)', W)).toEqual({});
  });
  it('min/max/clamp — одного измерения', () => {
    expect(dims('min(hours, hours)', W)).toEqual({ T: 1 });
    expect((dims('max(hours, cost)', W) as VarError).code).toBe('unit-mismatch');
    expect((dims('clamp(hours, 0, cost)', W) as VarError).code).toBe('unit-mismatch');
  });
  it('pow как ^', () => {
    expect(dims('pow(hours, 3)', W)).toEqual({ T: 3 });
    expect((dims('pow(hours, share)', W) as VarError).code).toBe('unit-mismatch');
  });
  it('очереди: частоты λ, μ; время ожидания — время', () => {
    expect(dims('mmc_wq(lam, mu, 2)', W)).toEqual({ T: 1 });
    // c in performers requires μ "per performer" — otherwise λ/(c·μ) is not dimensionless
    expect((dims('mmc_wq(lam, mu, staff)', W) as VarError).code).toBe('unit-mismatch');
    expect((dims('mmc_wq(lamr, mu, 2)', W) as VarError).code).toBe('unit-mismatch'); // rates of different kinds
    expect((dims('mmc_wq(hours, mu, 2)', W) as VarError).code).toBe('unit-mismatch');
    expect(dims('utilization(lam, mu, 2)', W)).toEqual({});
    expect(dims('kingman_wq(share, 1, 1, hours)', W)).toEqual({ T: 1 });
    expect((dims('kingman_wq(share, 1, 1, cost)', W) as VarError).code).toBe('unit-mismatch');
    expect(dims('little(lam, hours)', W)).toEqual({ N: 1 });
    expect(dims('backlog_clear_time(lam, hours, 1, mu)', W)).toEqual({ T: 1 });
    expect(dims('erlang_c(2, 3)', W)).toEqual({});
    expect(dims('flow_efficiency(hours, hours)', W)).toEqual({});
    expect(dims('cv(hours, hours)', W)).toEqual({});
  });
  it('агрегаты: sum/avg в измерении аргумента, count/cv_of безразмерны', () => {
    expect(dims('sum(xs)', W)).toEqual({ T: 1 });
    expect(dims('avg(xs)', W)).toEqual({ T: 1 });
    expect(dims('count(xs)', W)).toEqual({});
    expect(dims('cv_of(xs)', W)).toEqual({});
  });
  it('у каждой функции белого списка есть doc и источник', () => {
    for (const [name, d] of Object.entries(BUILTINS)) {
      expect(d.doc.length, name).toBeGreaterThan(5);
      expect(['math', '@ops/analytic', 'local'], name).toContain(d.source);
    }
  });
});

/* ── evaluation ────────────────────────────────────────────────────────── */

describe('вычисление в канонических единицах', () => {
  it('ставка × время: 3000 деньги/мес на 90 мин → канон', () => {
    // the caller converts to canonical: money/month → money/h, min → h
    const rate = convert(3000, unit('деньги/мес'), unit('деньги/ч')) as number;
    const t = convert(90, unit('мин'), unit('ч')) as number;
    const r = num('rate * t', { rate, t });
    expect(r).toBeCloseTo((3000 / 730) * 1.5, 10);
  });
  it('пути читаются через env', () => {
    expect(num('performer.rate * 2', { 'performer.rate': 5 })).toBe(10);
  });
  it('деление на ноль → domain', () => {
    const r = calc('a / b', { a: 1, b: 0 });
    expect(isErr(r) && r.code).toBe('domain');
    expect((r as VarError).message).toMatch(/ноль/);
  });
  it('NaN / ∞ → domain: sqrt(-1), ln(0), 10^400', () => {
    for (const s of ['sqrt(-1)', 'ln(0)', '10^400', '(-8)^0.5']) {
      const r = calc(s);
      expect(isErr(r) && r.code, s).toBe('domain');
    }
  });
  it('тернарник ленив: защищённое деление не падает', () => {
    expect(num('b != 0 ? a / b : 0', { a: 1, b: 0 })).toBe(0);
    expect(num('b == 0 or a / b > 1', { a: 1, b: 0 })).toBe(1);
  });
  it('ошибка значения пробрасывается', () => {
    expect((calc('missing + 1') as VarError).code).toBe('unknown-var');
  });
  it('агрегаты получают массив по связи', () => {
    const vals = { 'workers.rate': [10, 20, 30] };
    expect(num('sum(workers.rate)', vals)).toBe(60);
    expect(num('avg(workers.rate)', vals)).toBe(20);
    expect(num('count(workers.rate)', vals)).toBe(3);
    expect(num('cv_of(workers.rate)', vals)).toBeCloseTo(10 / 20, 12);
    expect(num('sum(workers.rate)', { 'workers.rate': [] })).toBe(0);
    expect((calc('avg(workers.rate)', { 'workers.rate': [] }) as VarError).code).toBe('domain');
  });
  it('обёртки analytic: little, erlang_c, mmc_wq, kingman', () => {
    expect(num('little(2, 3)')).toBe(6);
    // M/M/1 through mmc_wq(λ=0.5, μ=1, c=1): Wq = ρ/(μ−λ) = 1
    expect(num('mmc_wq(0.5, 1, 1)')).toBeCloseTo(1, 12);
    // Kingman at Ca²=Cs²=1 = M/M/1: ρ/(1−ρ)·τ = 1
    expect(num('kingman_wq(0.5, 1, 1, 1)')).toBeCloseTo(1, 12);
    // Erlang C at c=1 = ρ
    expect(num('erlang_c(0.5, 1)')).toBeCloseTo(0.5, 12);
  });
  it('analytic бросает → domain, а не исключение', () => {
    expect((calc('erlang_c(2, 1.5)') as VarError).code).toBe('domain'); // fractional servers
    expect((calc('mmc_wq(2, 1, 1)') as VarError).code).toBe('domain'); // ρ ≥ 1
  });
  it('локальные: utilization, flow_efficiency, cv, backlog_clear_time', () => {
    expect(num('utilization(6, 2, 4)')).toBeCloseTo(0.75, 12);
    expect(num('utilization(10, 2, 4)')).toBeCloseTo(1.25, 12); // overload IS SHOWN
    expect(num('flow_efficiency(2, 8)')).toBe(0.25);
    expect(num('cv(3, 12)')).toBe(0.25);
    // λ=10 units/h, downtime 2 h, c=3, μ=5 units/h: 10·2/(15−10) = 4 h
    expect(num('backlog_clear_time(10, 2, 3, 5)')).toBe(4);
    expect((calc('backlog_clear_time(15, 2, 3, 5)') as VarError).code).toBe('domain');
  });
  it('round/floor/ceil/clamp', () => {
    expect(num('round(2.345, 2)')).toBeCloseTo(2.35, 12);
    expect(num('floor(2.7) + ceil(2.1)')).toBe(5);
    expect(num('clamp(5, 0, 3)')).toBe(3);
    expect((calc('clamp(1, 3, 0)') as VarError).code).toBe('domain');
  });
});

describe('самосогласованность: единицы vs вычисление', () => {
  it('inferUnit и convert согласны для «rate * t»', () => {
    const d = dims('rate * t', { rate: 'деньги/мес', t: 'мин' });
    expect(isErr(d)).toBe(false);
    expect(sameDims(d as Dims, { M: 1 })).toBe(true);
  });
});

describe('скобки: показ обратим', () => {
  it('showAst → parseFormula: показ обратим, ключ дублей устойчив', () => {
    for (const src of ['t + (x + 5)', '(t + x) + 5', 't - (x + 5)', '-(x + 5) + t', '(t + 5) * 2', 'a - (b - (c + 1))']) {
      const a = parseFormula(src);
      if (!a.ok) throw new Error(src);
      const b = parseFormula(showAst(a.ast));
      if (!b.ok) throw new Error(showAst(a.ast));
      expect(formulaKey(b.ast), src).toBe(formulaKey(a.ast));
    }
    const g = parseFormula('t + (x + 5)');
    const f = parseFormula('t + x + 5');
    if (!g.ok || !f.ok) throw new Error('разбор');
    // the meaning no longer depends on parentheses (there are no unitless numbers) — the duplicate key does not distinguish them
    expect(formulaKey(g.ast)).toBe(formulaKey(f.ast));
    // a minus before a group: "t + -(x + 5)" is "t − (x + 5)", not "t − x − 5"
    const k = (src: string): string => { const r = parseFormula(src); if (!r.ok) throw new Error(src); return formulaKey(r.ast); };
    expect(k('t + -(x + 5)')).toBe(k('t - (x + 5)'));
    expect(k('t + -(x + 5)')).toBe(k('t - x - 5'));
  });
});


/*
 * The rounding edge: the tolerance for the arithmetic tail must not grow with the number.
 * The exact answer is in integers from the decimal notation the person entered.
 */
describe('floor/ceil/round: хвост снимается, честные дроби больших чисел целы', () => {
  const call = (name: string, ...a: number[]): number => BUILTINS[name]!.call(a) as number;

  it('большие числа: дробь не притягивается к целому/половине', () => {
    expect(call('ceil', 9000000000000.125)).toBe(9000000000001);
    expect(call('floor', 9000000000000.875)).toBe(9000000000000);
    expect(call('floor', 99999999.999999)).toBe(99999999);
    expect(call('ceil', 100000000.000001)).toBe(100000001);
    expect(call('round', 123456789.123449, 4)).toBe(123456789.1234);
    expect(call('round', 782661151.344313, 5)).toBe(782661151.34431);
    // 15-digit values at the edge of an integer and ".5"/tails at large values
    expect(call('floor', 599999999.999999)).toBe(599999999);
    expect(call('ceil', 536870913.000001)).toBe(536870914);
    expect(call('floor', 12345.9999999999)).toBe(12345);
    expect(call('floor', 9876543.99999999)).toBe(9876543);
    expect(call('round', 711792.43335, 4)).toBe(711792.4334);
    expect(call('round', 73270.948855, 5)).toBe(73270.94886);
    expect(call('round', 81179647.222585, 5)).toBe(81179647.22259);
    expect(call('floor', 97732267379 / 8760 * 8760)).toBe(97732267379);
    expect(call('ceil', 9410568475 / 8760 * 8760)).toBe(9410568475);
    expect(call('floor', 10969163583.3 + 55021260.3 + 197488942.4)).toBe(11221673786);
  });

  it('−0 не выходит ни из одного округления', () => {
    for (const [f, a] of [['ceil', [-0.3]], ['round', [-0.3]], ['round', [-0.004, 2]], ['floor', [-0]]] as const) {
      expect(Object.is(call(f, ...a), -0), `${f}(${a.join(', ')})`).toBe(false);
    }
  });

  it('популяция: 6-знаковый ввод до 1e9, round(x, k) для k = 0..5 и floor/ceil — ответ по десятичной записи', () => {
    let seed = 20260929;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const miss: string[] = [];
    for (let i = 0; i < 4000; i++) {
      const mag = 10 ** (1 + Math.floor(rnd() * 9)); // 10 … 1e9 (15 significant digits at 1e9)
      const micro = BigInt(Math.floor(rnd() * mag)) * 1000000n + BigInt(Math.floor(rnd() * 1000000)); // x · 1e6
      const x = Number(micro) / 1e6;
      const fl = micro / 1000000n;
      if (call('floor', x) !== Number(fl)) miss.push(`floor(${x})`);
      if (call('ceil', x) !== Number(micro % 1000000n === 0n ? fl : fl + 1n)) miss.push(`ceil(${x})`);
      for (let k = 0; k <= 5; k++) {
        const unit = 10n ** BigInt(6 - k);
        const rest = micro % unit;
        if (rest * 2n === unit) continue; // exactly ".5" — depends on the binary representation, not judged
        const q = micro / unit + (rest * 2n > unit ? 1n : 0n);
        const want = Number(q) / 10 ** k;
        if (call('round', x, k) !== want) miss.push(`round(${x}, ${k}) = ${call('round', x, k)} ≠ ${want}`);
      }
    }
    expect(miss.slice(0, 10)).toEqual([]);
  });
});

describe('ревью Ф6: масса — не ставка', () => {
  it('«x + 5%» при x в кг/ч — нет совета «пунктами ставки» (как у шт/ч); при x в 1/год — есть', async () => {
    const { parseUnit, isVarError } = await import('./units.js');
    const u = (t: string) => { const p = parseUnit(t); if (isVarError(p)) throw new Error(t); return p; };
    const msg = (unit: string): string => {
      const r = checkFormula('x + 5%', unit, () => u(unit));
      return r.ok ? '' : r.error.message;
    };
    expect(msg('кг/ч')).not.toMatch(/пунктами ставки/);
    expect(msg('шт/ч')).not.toMatch(/пунктами ставки/);
    expect(msg('1/год')).toMatch(/пунктами ставки/);
  });
});
