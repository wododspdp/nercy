/**
 * ФОРМУЛЫ ПЕРЕМЕННЫХ: безопасный разборщик и вычислитель (контракт — ./types.ts).
 *
 * НИКАКОГО eval / new Function / import(): свой токенизатор + Pratt-разборщик,
 * вычисление обходом дерева. Функции — только из белого списка builtins.ts,
 * имена ищутся по СОБСТВЕННЫМ ключам; идентификаторы `__proto__`, `constructor`,
 * `prototype` запрещены на уровне разбора.
 *
 * Грамматика (приоритет по возрастанию):
 *   тернарник  a ? b : c                 (правоассоц.)
 *   or / ||
 *   and / &&
 *   not / !    (префикс)
 *   < <= > >= == !=                      (НЕ цепляются: «a < b < c» — ошибка)
 *   + −
 *   * × · / ÷
 *   унарный минус/плюс                   (−a^2 = −(a^2))
 *   ^                                    (правоассоц.: 2^3^2 = 2^9)
 *   атомы: число (1, 1.5, .5, 1e-3), путь a.b.c, вызов f(x, y), (скобки)
 *
 * Пути: `performer.rate`, `edge.to.step_time` — сегменты кроме последнего —
 * имена связей, последний — id переменной. Разрешает путь вызывающий (unitOf/env).
 */
import type { Dims, VarError } from './types.js';
import { BUILTINS, arityOk, arityText, lookupBuiltin, type BuiltinDef } from './builtins.js';
import { decAdd, decMul, decSub } from './decimal.js';
import { dimensionName, divDims, isDimensionless, mulDims, parseUnit, powDims, sameDims, toGrid, unitTextOf } from './units.js';

export { unitTextOf };
import type { Unit } from './types.js';

export const MAX_FORMULA_LENGTH = 2000;
/** Глубина рекурсии разборщика (вложенность скобок/вызовов/префиксов). */
export const MAX_PARSE_DEPTH = 64;
/** Глубина дерева (длинные цепочки «a+b+…» тоже растят дерево) — защита обходов. */
export const MAX_AST_DEPTH = 256;
/** Предел показателя степени у размерного основания (ч^2 — да, ч^1e300 — нет). */
export const MAX_DIM_POWER = 12;

const FORBIDDEN_IDENTS = new Set(['__proto__', 'constructor', 'prototype']);

export type BinOp = '+' | '-' | '*' | '/' | '^' | '<' | '<=' | '>' | '>=' | '==' | '!=' | 'and' | 'or';

export type Ast =
  | { t: 'num'; v: number; /** явная единица числа: «5[мин]» */ unit?: string; /** записано как «5%» (v = 0.05) */ pct?: true; /** точность записи: «449.06» → 0.01 */ step?: number }
  | { t: 'ref'; path: string[] }
  | {
      t: 'call'; name: string; args: Ast[];
      /** выведенная точность аргумента округления (канон), ставит проверка единиц: к ней приводим хвост */
      argStep?: number;
    }
  | { t: 'neg'; a: Ast }
  | { t: 'not'; a: Ast }
  | { t: 'bin'; op: BinOp; a: Ast; b: Ast; /** в исходнике стояло в скобках — граница группы для чисел и ключа дублей */ paren?: true }
  | { t: 'tern'; c: Ast; a: Ast; b: Ast };

export type ParseResult =
  | { ok: true; ast: Ast; refs: Array<{ path: string[] }> }
  | { ok: false; error: VarError };

function verr(code: VarError['code'], message: string): VarError {
  return { code, message };
}

function isErr(x: unknown): x is VarError {
  return typeof x === 'object' && x !== null && 'code' in x && 'message' in x;
}

/* ── токенизатор ───────────────────────────────────────────────────────── */

type Tok =
  | { k: 'num'; v: number; pos: number; len: number; unit?: string; pct?: true; step: number }
  | { k: 'id'; v: string; pos: number; len: number }
  | { k: 'op'; v: string; pos: number; len: number }
  | { k: 'eof'; pos: number; len: number };

class ParseFail {
  constructor(readonly error: VarError) {}
}

function fail(msg: string, pos: number): never {
  throw new ParseFail(verr('parse', `${msg} (позиция ${pos + 1})`));
}

/** Синонимы операторов → каноническое написание. */
const OP_ALIASES: Record<string, string> = {
  '×': '*',
  '·': '*',
  '÷': '/',
  '−': '-',
  '&&': 'and',
  '||': 'or',
  '!': 'not',
};

const TWO_CHAR_OPS = ['<=', '>=', '==', '!=', '&&', '||'];
const ONE_CHAR_OPS = '+-*/^()<>,.?:×·÷−!';

/** Значащие цифры записи числа: «0.00123» → 3, «1200» → 2, «1200.0» → 5, «1.5e3» → 2. */
function significantDigits(text: string): number {
  const m = /^([0-9]*)(?:\.([0-9]*))?/.exec(text)!;
  const [int, frac] = [m[1] ?? '', m[2]];
  // хвостовые нули не значащие ни у целого, ни у дроби: «1.000000000000000» хранится точно
  return (int + (frac ?? '')).replace(/^0+/, '').replace(/0+$/, '').length;
}

/**
 * Точность записи литерала: «449.06» → 0.01, «7» → 1, «1.5e3» → 100, «2e-3» → 0.001. Мутация
 * «без экспоненты» живёт (эквивалентна): более мелкий шаг хвост всё равно снимает, а более
 * грубый честное число не подменит — приводится только шум слагаемых (evaluate).
 */
function literalStep(text: string): number {
  const m = /^[0-9]*(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  const frac = m?.[1]?.length ?? 0;
  const exp = m?.[2] !== undefined ? Number(m[2]) : 0;
  return 10 ** (exp - frac);
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    // пробелы любого рода, включая неразрывные (JS \s)
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // число: 12, 1.5, .5, 1e-3
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
      const v = Number(m[0]);
      if (!Number.isFinite(v)) fail(`число «${m[0]}» вне диапазона`, i);
      // «0.1e-400» молча стало бы 0, хотя «1e400» — ошибка: исчезающе малое — тоже громко
      if (v === 0 && /[1-9]/.test(m[0].split(/[eE]/)[0]!)) fail(`число «${m[0]}» слишком мало — хранится как 0`, i);
      // «1.5.3» или «12abc» — ошибка, а не склейка
      const next = src[i + m[0].length] ?? '';
      if (/[a-zA-Z_0-9.]/.test(next)) fail(`после числа «${m[0]}» неожиданный символ «${next}»`, i + m[0].length);
      // больше 15 значащих цифр double не хранит — число молча исказится (решение владельца 30.09)
      if (significantDigits(m[0]) > 15) {
        fail(`число «${m[0]}» длиннее 15 значащих цифр — оно хранится неточно; сократи запись или вынеси величину в переменную в более крупной единице`, i);
      }
      const step = literalStep(m[0]);
      // «0,5» внутри вызова молча стало бы двумя аргументами «0» и «5» (ревью 30.09: max(t, 0,5) = 5)
      if (next === ',' && /[0-9]/.test(src[i + m[0].length + 1] ?? '')) {
        const d = /^[0-9]+/.exec(src.slice(i + m[0].length + 1))![0];
        // дробь через точку предлагаем только целому «0,5»: у «0.5,5» и «1e3,5» такой записи нет
        const asDecimal = /^[0-9]+$/.test(m[0]) ? `если это дробь — через точку: «${m[0]}.${d}»; ` : '';
        fail(`«${m[0]},${d}» — запятая без пробела: ${asDecimal}если это два аргумента — пробел после запятой: «${m[0]}, ${d}»`, i + m[0].length);
      }
      // «5 [мин]» — единица отдельно от числа не разбирается
      if (/\s/.test(next) && /^\s+\[/.test(src.slice(i + m[0].length))) {
        fail(`единицу пиши вплотную к числу: «${m[0]}[…]», без пробела`, i + m[0].length);
      }
      // «20%» — просто число 0.2: процент — формат показа ДОЛИ, не единица и не калькуляторная
      // логика («100 + 3%» = 100.03, а не 103, как в mathjs); остаток — только mod(a, b)
      if (next === '%') {
        out.push({ k: 'num', v: v / 100, pos: i, len: m[0].length + 1, pct: true, step: step / 100 });
        i += m[0].length + 1;
        continue;
      }
      // явная единица числа: «5[мин]», «1[деньги/ч]»
      if (next === '[') {
        const close = src.indexOf(']', i + m[0].length);
        if (close < 0) fail(`у единицы числа «${m[0]}[» нет закрывающей «]»`, i + m[0].length);
        const unitText = src.slice(i + m[0].length + 1, close).trim();
        // «5[%]» тихо давало бы 5 (500 %) — процент пишется «5%» (= 0.05), ревью 30.09
        if (unitText.replace(/\s+/g, '') === '%') fail(`«${m[0]}[%]» — процент пиши «${m[0]}%» (это ${v / 100})`, i + m[0].length);
        const u = parseUnit(unitText);
        if (isErr(u)) fail(`единица числа «${m[0]}[${unitText}]»: ${u.message}`, i + m[0].length);
        out.push({ k: 'num', v, pos: i, len: close + 1 - i, unit: unitText, step });
        i = close + 1;
        continue;
      }
      out.push({ k: 'num', v, pos: i, len: m[0].length, step });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      const m = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(src.slice(i))!;
      const w = m[0];
      if (w === 'and' || w === 'or' || w === 'not') out.push({ k: 'op', v: w, pos: i, len: w.length });
      else out.push({ k: 'id', v: w, pos: i, len: w.length });
      i += w.length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(two)) {
      out.push({ k: 'op', v: OP_ALIASES[two] ?? two, pos: i, len: 2 });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.includes(c)) {
      out.push({ k: 'op', v: OP_ALIASES[c] ?? c, pos: i, len: 1 });
      i++;
      continue;
    }
    if (c === '%') fail('«%» — только сразу после числа («20%» = 0.2); остаток от деления — mod(a, b)', i);
    const code = c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    fail(`недопустимый символ «${c}» (U+${code})`, i);
  }
  out.push({ k: 'eof', pos: src.length, len: 0 });
  return out;
}

/* ── разборщик (Pratt) ─────────────────────────────────────────────────── */

const INFIX_BP: Record<string, [number, number]> = {
  // [левая сила, правая сила]; правоассоц. — правая < левой
  or: [3, 4],
  and: [5, 6],
  '<': [9, 10],
  '<=': [9, 10],
  '>': [9, 10],
  '>=': [9, 10],
  '==': [9, 10],
  '!=': [9, 10],
  '+': [11, 12],
  '-': [11, 12],
  '*': [13, 14],
  '/': [13, 14],
  '^': [18, 17],
};
const TERNARY_BP = 1;
const NOT_BP = 7;
const NEG_BP = 15;
const COMPARISON = new Set(['<', '<=', '>', '>=', '==', '!=']);

function astDepth(n: Ast): number {
  switch (n.t) {
    case 'num':
    case 'ref':
      return 1;
    case 'neg':
    case 'not':
      return 1 + astDepth(n.a);
    case 'bin':
      return 1 + Math.max(astDepth(n.a), astDepth(n.b));
    case 'tern':
      return 1 + Math.max(astDepth(n.c), astDepth(n.a), astDepth(n.b));
    case 'call':
      return 1 + n.args.reduce((m, a) => Math.max(m, astDepth(a)), 0);
  }
}

class Parser {
  private i = 0;
  private depth = 0;
  constructor(
    private readonly toks: Tok[],
    private readonly fns: Record<string, BuiltinDef>,
  ) {}

  private peek(): Tok {
    return this.toks[this.i]!;
  }
  private next(): Tok {
    return this.toks[this.i++]!;
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.k === 'op' && t.v === v;
  }
  private expect(v: string, what: string): void {
    const t = this.peek();
    if (t.k === 'op' && t.v === v) {
      this.i++;
      return;
    }
    fail(`ожидалось «${v}» ${what}, а встретилось ${describe(t)}`, t.pos);
  }

  parseAll(): Ast {
    const ast = this.expr(0);
    const t = this.peek();
    if (t.k !== 'eof') fail(`лишнее ${describe(t)}`, t.pos);
    return ast;
  }

  private enter(pos: number): void {
    if (++this.depth > MAX_PARSE_DEPTH) fail(`формула слишком глубокая (больше ${MAX_PARSE_DEPTH} уровней вложенности)`, pos);
  }

  private expr(minBp: number): Ast {
    this.enter(this.peek().pos);
    let lhs = this.prefix();
    for (;;) {
      const t = this.peek();
      if (t.k !== 'op') {
        if (t.k === 'eof') break;
        fail(`пропущен оператор перед ${describe(t)}`, t.pos);
      }
      if (t.v === '?') {
        if (TERNARY_BP < minBp) break;
        this.i++;
        const a = this.expr(0);
        this.expect(':', 'в тернарнике «условие ? да : нет»');
        const b = this.expr(TERNARY_BP); // правоассоц.
        lhs = { t: 'tern', c: lhs, a, b };
        continue;
      }
      const bp = INFIX_BP[t.v];
      if (!bp) break;
      const [l, r] = bp;
      if (l < minBp) break;
      this.i++;
      const rhs = this.expr(r);
      if (COMPARISON.has(t.v)) {
        const n = this.peek();
        if (n.k === 'op' && COMPARISON.has(n.v)) {
          fail('сравнения нельзя цеплять («a < b < c»); пиши «a < b and b < c»', n.pos);
        }
      }
      lhs = { t: 'bin', op: t.v as BinOp, a: lhs, b: rhs };
    }
    this.depth--;
    return lhs;
  }

  private prefix(): Ast {
    const t = this.next();
    if (t.k === 'num') return t.unit !== undefined ? { t: 'num', v: t.v, unit: t.unit, step: t.step } : t.pct ? { t: 'num', v: t.v, pct: true, step: t.step } : { t: 'num', v: t.v, step: t.step };
    if (t.k === 'id') return this.identOrCall(t);
    if (t.k === 'op') {
      if (t.v === '(') {
        const e = this.expr(0);
        this.expect(')', 'закрывающая скобка');
        // скобки человека — граница группы: «t + (x + 5)» — 5 рядом с x (ревью №6)
        return e.t === 'bin' ? { ...e, paren: true } : e;
      }
      if (t.v === '-') return { t: 'neg', a: this.expr(NEG_BP) };
      if (t.v === '+') return this.expr(NEG_BP);
      if (t.v === 'not') return { t: 'not', a: this.expr(NOT_BP) };
    }
    if (t.k === 'eof') fail('формула оборвалась', t.pos);
    fail(`неожиданное ${describe(t)}`, t.pos);
  }

  private identOrCall(first: Extract<Tok, { k: 'id' }>): Ast {
    const path: string[] = [first.v];
    checkIdent(first);
    while (this.isOp('.')) {
      this.i++;
      const t = this.next();
      if (t.k !== 'id') fail(`после «.» нужно имя, а встретилось ${describe(t)}`, t.pos);
      checkIdent(t);
      path.push(t.v);
    }
    if (this.isOp('(')) {
      const open = this.peek();
      if (path.length > 1) fail(`«${path.join('.')}» — путь, его нельзя вызвать как функцию`, open.pos);
      const name = path[0]!;
      const def = lookupBuiltin(name, this.fns);
      if (!def) {
        throw new ParseFail(
          verr('unknown-fn', `неизвестная функция «${name}» (позиция ${first.pos + 1}); разрешены: ${Object.keys(this.fns).join(', ')}`),
        );
      }
      this.i++;
      this.enter(open.pos);
      const args: Ast[] = [];
      if (!this.isOp(')')) {
        for (;;) {
          args.push(this.expr(0));
          if (this.isOp(',')) {
            this.i++;
            continue;
          }
          break;
        }
      }
      this.expect(')', `в конце вызова ${name}(…)`);
      this.depth--;
      if (!arityOk(def.arity, args.length)) {
        fail(`${name}: аргументов ${args.length}, а нужно ${arityText(def.arity)}`, first.pos);
      }
      if (def.aggregate && args.some((a) => a.t !== 'ref')) {
        fail(`${name}: агрегат принимает только путь «связь.переменная», без действий внутри; связи этой области перечислены в справке редактора`, first.pos);
      }
      return { t: 'call', name, args };
    }
    return { t: 'ref', path };
  }
}

function checkIdent(t: Extract<Tok, { k: 'id' }>): void {
  if (FORBIDDEN_IDENTS.has(t.v)) fail(`имя «${t.v}» запрещено`, t.pos);
}

function describe(t: Tok): string {
  if (t.k === 'eof') return 'конец формулы';
  if (t.k === 'num') return `число ${t.v}`;
  if (t.k === 'id') return `имя «${t.v}»`;
  return `«${t.v}»`;
}

function collectRefs(n: Ast, out: Map<string, string[]>): void {
  switch (n.t) {
    case 'num':
      return;
    case 'ref':
      out.set(n.path.join('.'), n.path);
      return;
    case 'neg':
    case 'not':
      collectRefs(n.a, out);
      return;
    case 'bin':
      collectRefs(n.a, out);
      collectRefs(n.b, out);
      return;
    case 'tern':
      collectRefs(n.c, out);
      collectRefs(n.a, out);
      collectRefs(n.b, out);
      return;
    case 'call':
      for (const a of n.args) collectRefs(a, out);
  }
}

/** Разбор формулы. Ошибка — с позицией (с 1) в message. */
export function parseFormula(src: string, fns: Record<string, BuiltinDef> = BUILTINS): ParseResult {
  if (typeof src !== 'string') return { ok: false, error: verr('parse', 'формула должна быть строкой') };
  if (src.length > MAX_FORMULA_LENGTH) {
    return { ok: false, error: verr('parse', `формула длиннее ${MAX_FORMULA_LENGTH} символов (${src.length})`) };
  }
  try {
    const toks = tokenize(src);
    if (toks.length === 1) return { ok: false, error: verr('parse', 'пустая формула') };
    const ast = new Parser(toks, fns).parseAll();
    if (astDepth(ast) > MAX_AST_DEPTH) {
      return { ok: false, error: verr('parse', `формула слишком длинная цепочкой (глубина дерева больше ${MAX_AST_DEPTH})`) };
    }
    const m = new Map<string, string[]>();
    collectRefs(ast, m);
    return { ok: true, ast, refs: [...m.values()].map((path) => ({ path })) };
  } catch (e) {
    if (e instanceof ParseFail) return { ok: false, error: e.error };
    throw e;
  }
}

/* ── печать и нормализованный ключ ─────────────────────────────────────── */

const SHOW_PREC: Record<string, number> = {
  or: 1, and: 2, '<': 4, '<=': 4, '>': 4, '>=': 4, '==': 4, '!=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '^': 8,
};

/** Человеческая запись поддерева (для сообщений об ошибках). */
export function showAst(n: Ast, parentPrec = 0): string {
  if (n.t === 'bin' && n.paren === true) return `(${showAst({ ...n, paren: undefined } as Ast, 0)})`;
  let s: string;
  let prec: number;
  switch (n.t) {
    case 'num':
      if (n.pct === true) return `${Number((n.v * 100).toPrecision(12))}%`;
      return n.unit !== undefined ? `${n.v}[${n.unit}]` : String(n.v);
    case 'ref':
      return n.path.join('.');
    case 'call':
      return `${n.name}(${n.args.map((a) => showAst(a)).join(', ')})`;
    case 'neg':
      s = `-${showAst(n.a, 7)}`;
      prec = 7;
      break;
    case 'not':
      s = `not ${showAst(n.a, 3)}`;
      prec = 3;
      break;
    case 'tern':
      s = `${showAst(n.c, 1)} ? ${showAst(n.a)} : ${showAst(n.b)}`;
      prec = 0;
      break;
    case 'bin': {
      prec = SHOW_PREC[n.op]!;
      const right = n.op === '^';
      s = `${showAst(n.a, right ? prec + 1 : prec)} ${n.op} ${showAst(n.b, right ? prec : prec + 1)}`;
      break;
    }
  }
  return prec < parentPrec ? `(${s})` : s;
}

/** Собрать операнды ассоциативно-коммутативной цепочки (+ с учётом −, или *). */
function flatten(n: Ast, op: '+' | '*', out: string[], negate: boolean): void {
  if (n.t === 'bin' && op === '+' && (n.op === '+' || n.op === '-')) {
    flatten(n.a, op, out, negate);
    flatten(n.b, op, out, n.op === '-' ? !negate : negate);
    return;
  }
  if (op === '+' && n.t === 'neg') {
    flatten(n.a, op, out, !negate);
    return;
  }
  if (n.t === 'bin' && op === '*' && n.op === '*') {
    flatten(n.a, op, out, false);
    flatten(n.b, op, out, false);
    return;
  }
  const k = formulaKey(n);
  out.push(negate ? `neg(${k})` : k);
}

/**
 * Нормализованная строка дерева — для поиска дублей формул.
 * Пробелы, лишние скобки, синонимы операторов не влияют; операнды + и *
 * сортируются (a·b+c ≡ c + b × a); a − b ≡ −b + a; == != and or — тоже без порядка.
 */
export function formulaKey(n: Ast): string {
  switch (n.t) {
    case 'num': {
      if (n.unit === undefined) return `#${n.v}`;
      // «5[мин]» и «300[с]» — одна величина: в ключ — каноническое значение и измерение
      const u = parseUnit(n.unit);
      return isErr(u) ? `#${n.v}[${n.unit}]` : `#${n.v * u.scale}[${formatDimsKey(u.dims)}]`;
    }
    case 'ref':
      return `$${n.path.join('.')}`;
    case 'call':
      return `${n.name}(${n.args.map(formulaKey).join(',')})`;
    case 'neg': {
      const parts: string[] = [];
      flatten(n, '+', parts, false);
      return parts.length === 1 ? parts[0]! : `+(${parts.sort().join(',')})`;
    }
    case 'not':
      return `not(${formulaKey(n.a)})`;
    case 'tern':
      return `?(${formulaKey(n.c)},${formulaKey(n.a)},${formulaKey(n.b)})`;
    case 'bin': {
      if (n.op === '+' || n.op === '-') {
        const parts: string[] = [];
        flatten(n, '+', parts, false);
        return `+(${parts.sort().join(',')})`;
      }
      if (n.op === '*') {
        const parts: string[] = [];
        flatten(n, '*', parts, false);
        return `*(${parts.sort().join(',')})`;
      }
      if (n.op === '==' || n.op === '!=' || n.op === 'and' || n.op === 'or') {
        return `${n.op}(${[formulaKey(n.a), formulaKey(n.b)].sort().join(',')})`;
      }
      // зеркальные сравнения: a > b ≡ b < a
      if (n.op === '>') return `<(${formulaKey(n.b)},${formulaKey(n.a)})`;
      if (n.op === '>=') return `<=(${formulaKey(n.b)},${formulaKey(n.a)})`;
      return `${n.op}(${formulaKey(n.a)},${formulaKey(n.b)})`;
    }
  }
}

/* ── проверка единиц ───────────────────────────────────────────────────── */

/** Вывод измерения. Голое число — всегда безразмерное (решение владельца 30.09). */
interface Inf {
  d: Dims;
  /** единица, как её написал человек (паспорт соседа или «5[мин]»): для подсказки к голому числу */
  u?: string;
  /**
   * Точность значения в КАНОНЕ (шаг сетки, на которой лежит точный результат): литерал — по
   * записи, переменная — объявленная, «+ − max min abs clamp sum ? :» — общая сетка вложенных,
   * «*» и целая степень — произведение шагов. Неизвестна — undefined: к сетке не приводим.
   */
  s?: number;
}

/**
 * Общая сетка двух шагов: мелкий, если крупный ему кратен; иначе неизвестна. Мутация «всегда
 * мелкий» — см. предохранитель evaluate: приводится только шум в 256 ulp слагаемых, поэтому
 * неверная общая сетка честное число не подменит.
 */
function nestStep(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined || b === undefined) return undefined;
  const [big, small] = a >= b ? [a, b] : [b, a];
  const r = big / small;
  return Math.abs(r - Math.round(r)) <= 1e-9 * r ? small : undefined;
}

type StepOf = (path: string[]) => number | undefined;
const NO_STEP: StepOf = () => undefined;
/** функции, результат которых лежит на общей сетке аргументов */
const GRID_KEEPING = new Set(['abs', 'max', 'min', 'clamp', 'sum']);

function formatDimsKey(d: Dims): string {
  return (['T', 'M', 'N', 'P', 'W'] as const).map((b) => `${b}${d[b] ?? 0}`).join(''); // Ф6: + масса
}

function hasRefs(n: Ast): boolean {
  const m = new Map<string, string[]>();
  collectRefs(n, m);
  return m.size > 0;
}

/** Значение выражения-константы без ссылок (для показателя степени), иначе undefined. */
function constValue(n: Ast, fns: Record<string, BuiltinDef>): number | undefined {
  if (hasRefs(n)) return undefined;
  const v = evaluate(n, { value: () => verr('unknown-var', 'константа'), fn: fns });
  return typeof v === 'number' ? v : undefined;
}

/** Голое число без единицы (и его минус). */
function bare(n: Ast): boolean {
  return (n.t === 'num' && n.unit === undefined) || (n.t === 'neg' && bare(n.a));
}

/** Число, записанное процентом: «5%», «-5%». */
function pctNum(n: Ast): boolean {
  return (n.t === 'num' && n.pct === true) || (n.t === 'neg' && pctNum(n.a));
}

/** Константа без ссылок, единиц и процентов: «5 + 2», «2 * 5» — такая же голая, как «7». */
function bareConst(n: Ast): boolean {
  switch (n.t) {
    case 'num':
      return n.unit === undefined && n.pct !== true;
    case 'neg':
      return bareConst(n.a);
    case 'bin':
      return ['+', '-', '*', '/', '^'].includes(n.op) && bareConst(n.a) && bareConst(n.b);
    default:
      return false;
  }
}

/**
 * Единица соседа для подсказки — только НАПИСАННАЯ человеком (паспорт, «5[мин]»), её
 * степень или обратная (withUnit). Канона нет: «ч» вместо «мин» тихо ошибался в 60 раз,
 * «ч^0.5» не разбирался (ревью 30.09, третий заход). Нет единицы — подсказка называет
 * измерение без готового текста. Разбор здесь не проверяется: верное число после дословной
 * подстановки стережёт таблица-замок «третий заход» в engine.test.ts.
 */
function hintUnit(nb: Inf): string | undefined {
  return nb.u?.trim();
}

/** Ставка: чистая частота «1/год», «1/мес» — к ней процент прибавляют пунктами, не долей. */
function isRate(d: Dims): boolean {
  // ревью Ф6: масса (W) тоже не ставка — «кг/ч» не частота
  return (d.T ?? 0) === -1 && (d.M ?? 0) === 0 && (d.N ?? 0) === 0 && (d.P ?? 0) === 0 && (d.W ?? 0) === 0;
}

/**
 * Подсказка к голому числу `n` рядом с величиной `nb` (иначе пусто). Единица — как у
 * соседа («мин», «деньги/мес»), а не канон: «t + 5» при t в мин → «5[мин]», не «5[ч]»
 * (ревью 30.09: иначе скопированная подсказка тихо ошибалась в 60–730 раз).
 * `op` — операция («+», «-», сравнение; undefined — аргумент функции), `right` — число справа.
 */
function bareHint(n: Ast, nb: Inf, other: Ast, op: string | undefined, right: boolean): string {
  if (!(bare(n) || bareConst(n)) || isDimensionless(nb.d)) return '';
  const unit = hintUnit(nb);
  if (pctNum(n)) {
    const share = constValue(n, BUILTINS) ?? NaN;
    const shareText = Number(share.toPrecision(12));
    // ставка «1/год» ± процент: пункты («+ 2 п.п.») и доля от ставки («× 1.02») — разные числа,
    // и ни одно не «очевидно»: называем оба, выбирает человек (ревью 30.09, третий заход)
    const asValue = unit !== undefined ? `«${shareText}[${unit}]»` : undefined;
    const additive = op === '+' || (op === '-' && right);
    if (additive) {
      const eff = op === '-' ? -share : share;
      const pct = `${Number((Math.abs(eff) * 100).toPrecision(12))}%`;
      const mul = `«${showAst(other, 6)} * (1 ${eff < 0 ? '-' : '+'} ${pct})»`;
      if (isRate(nb.d) && asValue !== undefined) {
        return ` — «${showAst(n)}» — это доля ${shareText}; выбери, что имеешь в виду: ${eff < 0 ? 'минус' : 'плюс'} ${pct} от «${showAst(other)}» — ${mul}, или ${eff < 0 ? 'минус' : 'плюс'} ${pct} пунктами ставки — замени «${showAst(n)}» на ${asValue}`;
      }
      return ` — «${showAst(n)}» — это доля ${shareText}; ${eff < 0 ? 'вычесть' : 'прибавить'} процент: ${mul}`;
    }
    // сравнение, max/min/clamp, ветка «? :» — сосед здесь НЕ база процента: «max(g, g * 5%)»
    // молча терял «пол» ставки. База — отдельная величина, её называет человек
    // готовая величина «0.05[ед]» — только у ставки: у денег/мин это «пол» в 5 копеек или 3 секунды
    const val = asValue !== undefined && isRate(nb.d) ? `ставка в «${unit}» — ${asValue}; ` : '';
    return ` — «${showAst(n)}» — это доля ${shareText}, а не ${dimensionName(nb.d)}: ${val}процент от величины пиши множителем — «<база> * ${showAst(n)}», где <база> — величина, от которой процент`;
  }
  if (unit === undefined) {
    // готового текста нет намеренно: единица соседа неизвестна, а канон («ч») при минутах тих ×60
    return ` — у числа «${showAst(n)}» нет единицы: допиши к нему единицу измерения «${dimensionName(nb.d)}» в квадратных скобках (число[единица]) или вынеси его в переменную с источником`;
  }
  const lit = bare(n) ? `«${showAst(n)}[${unit}]»` : `«${showAst(n, 6)} * 1[${unit}]»`;
  return ` — у числа «${showAst(n)}» нет единицы: напиши ${lit} или вынеси его в переменную с источником`;
}

function mismatch(what: string, a: Ast, ia: Inf, b: Ast, ib: Inf, op?: string): VarError {
  const [da, db] = [ia.d, ib.d];
  // голое число рядом с размерной величиной — громкая ошибка с подсказкой, какую единицу указать
  const hint = bareHint(a, ib, b, op, false) || bareHint(b, ia, a, op, true);
  return verr(
    'unit-mismatch',
    `${what}: «${showAst(a)}» — ${dimensionName(da)}, а «${showAst(b)}» — ${dimensionName(db)}${hint}`,
  );
}

const OP_WORD: Record<string, string> = {
  '+': 'нельзя сложить',
  '-': 'нельзя вычесть',
  '<': 'нельзя сравнить',
  '<=': 'нельзя сравнить',
  '>': 'нельзя сравнить',
  '>=': 'нельзя сравнить',
  '==': 'нельзя сравнить',
  '!=': 'нельзя сравнить',
};

/*
 * Единица соседа сквозь «*», «/», «^» (ревью 30.09, третий заход: «t * 2 + 5» при t в мин
 * давал подсказку «5[ч]» — ×60). Безразмерный множитель единицу не меняет. Два размерных —
 * единицы НЕТ: составная «(деньги/ч)·(мин)» сокращается до денег с множителем 1/60, и
 * «hm * t + 5» → «5[(деньги/ч)·(мин)]» тихо давало 1/60 денег (свежая проверка 55176ae).
 * Степень одной единицы — без сокращения: «(мин)^2» честна.
 */
function withStep(x: Inf, s: number | undefined): Inf {
  return s !== undefined && Number.isFinite(s) && s > 0 ? { ...x, s } : x;
}

/**
 * «p + 5%» у доли — два разных числа: +5 п.п. (0.25) или ×1.05 (0.21). Путают так же, как ×100
 * и ×60 — громкая ошибка с обоими вариантами (решение владельца 30.09). Только когда рядом с
 * процентом величина (есть ссылки): «1 + 5%» — множитель, «100 + 3%» — просто число.
 */
/** Константа с процентом внутри: «5%», «5% + 3%», «0.5 * 5%», «5% * 2». */
function pctConst(n: Ast): boolean {
  const has = (x: Ast): boolean =>
    x.t === 'num' ? x.pct === true : x.t === 'neg' ? has(x.a) : x.t === 'bin' ? has(x.a) || has(x.b) : false;
  return !hasRefs(n) && has(n);
}

function shareAddHint(op: '+' | '-', a: Ast, b: Ast): string | undefined {
  const right = pctConst(b);
  const pct = right ? b : pctConst(a) ? a : undefined;
  const other = right ? a : b;
  if (pct === undefined || !hasRefs(other)) return undefined;
  const share = constValue(pct, BUILTINS) ?? NaN;
  const pp = `${Number((Math.abs(share) * 100).toPrecision(12))}`;
  if (!right) {
    // «5% − p»: процент слева — только пунктами, «× (1 ± p)» здесь не по смыслу
    const rest = showAst(other, op === '-' ? 7 : 0);
    return `«${showAst(a)} ${op} ${showAst(b)}» — процент рядом с безразмерной величиной неоднозначен: пунктами — «${share < 0 ? '-' : ''}${pp}[п.п.] ${op} ${rest}»`;
  }
  const eff = op === '-' ? -share : share;
  const sign = eff < 0 ? '-' : '+';
  const x = showAst(other, 6);
  return `«${showAst(a)} ${op} ${showAst(b)}» — процент к безразмерной величине неоднозначен: ${sign}${pp} процентных пунктов — «${x} ${sign} ${pp}[п.п.]», или ${sign}${pp} % от «${showAst(other)}» — «${x} * (1 ${sign} ${pp}%)»`;
}

function withUnit(d: Dims, u: string | undefined): Inf {
  return u !== undefined && !isDimensionless(d) ? { d, u } : { d };
}

function mulUnit(a: Inf, b: Inf): string | undefined {
  if (isDimensionless(a.d)) return b.u;
  if (isDimensionless(b.d)) return a.u;
  return undefined;
}

function divUnit(a: Inf, b: Inf): string | undefined {
  if (isDimensionless(b.d)) return a.u;
  if (isDimensionless(a.d) && b.u !== undefined) return `1/(${b.u})`;
  return undefined;
}

function infer(
  n: Ast,
  unitOf: (path: string[]) => Unit | VarError,
  fns: Record<string, BuiltinDef>,
  stepOf: StepOf = NO_STEP,
): Inf | VarError {
  const inf = (x: Ast): Inf | VarError => infer(x, unitOf, fns, stepOf);
  switch (n.t) {
    case 'num': {
      // голое число — ВСЕГДА безразмерное: размерное пишется с единицей «5[деньги/ч]»
      // или выносится в переменную с источником (решение владельца 30.09 — ошибка громкая, не тихая)
      if (n.unit === undefined) return withStep({ d: {} }, n.step);
      const u = parseUnit(n.unit);
      if (isErr(u)) return u;
      return withStep({ d: u.dims, u: n.unit }, n.step !== undefined ? n.step * u.scale : undefined);
    }
    case 'ref': {
      const u = unitOf(n.path);
      if (isErr(u)) return u;
      return withStep({ d: u.dims, u: u.text }, stepOf(n.path));
    }
    case 'neg': {
      const a = inf(n.a);
      return a;
    }
    case 'not': {
      const a = inf(n.a);
      if (isErr(a)) return a;
      if (!isDimensionless(a.d)) {
        return verr('unit-mismatch', `not: «${showAst(n.a)}» — ${dimensionName(a.d)}, а нужно условие (безразмерное)`);
      }
      return { d: {} };
    }
    case 'tern': {
      const c = inf(n.c);
      if (isErr(c)) return c;
      const a = inf(n.a);
      if (isErr(a)) return a;
      const b = inf(n.b);
      if (isErr(b)) return b;
      if (!sameDims(a.d, b.d)) return mismatch('ветви «? :» разных измерений', n.a, a, n.b, b);
      return withStep({ d: a.d, u: a.u ?? b.u }, nestStep(a.s, b.s));
    }
    case 'call': {
      const def = lookupBuiltin(n.name, fns);
      if (!def) return verr('unknown-fn', `неизвестная функция «${n.name}»`);
      const infs: Inf[] = [];
      for (const a of n.args) {
        const r = inf(a);
        if (isErr(r)) return r;
        infs.push(r);
      }
      const dims = infs.map((x) => x.d);
      if (def.sameArgs) {
        // «max(t, 0)»: голый 0 — безразмерный; громко и с подсказкой единицы (ревью 30.09)
        const k = dims.findIndex((d) => !isDimensionless(d));
        if (k >= 0) {
          // все голые аргументы — одним сообщением: «clamp(t, 0, 8)» не должен чиниться в два захода
          const hints = n.args.map((a) => bareHint(a, infs[k]!, n.args[k]!, undefined, false)).filter((h) => h !== '');
          if (hints.length > 0) {
            return verr('unit-mismatch', `${n.name}: аргументы разных измерений — «${showAst(n.args[k]!)}» — ${dimensionName(dims[k]!)}${hints.join(';')}`);
          }
        }
      }
      if (def.rounder && n.args[0] !== undefined && !isDimensionless(dims[0]!)) {
        // округлять — в единице АРГУМЕНТА: «round(t / 1[ч])» при t в минутах давал 0 вместо 20
        // (ревью 30.09, третий заход); подставляем сам аргумент, не заглушку «x» — она совпадала
        // с настоящей переменной x и тихо бралась чужая величина
        const u = hintUnit(infs[0]!);
        const rest = n.args.slice(1).map((a) => `, ${showAst(a)}`).join('');
        const how = u !== undefined
          ? `: «${n.name}(${showAst(n.args[0], 6)} / 1[${u}]${rest}) * 1[${u}]»`
          : ` — раздели на единицу («${showAst(n.args[0], 6)} / 1[единица]»), округли и умножь обратно`;
        return verr('unit-mismatch', `${n.name}: округляется только безразмерное, а «${showAst(n.args[0])}» — ${dimensionName(dims[0]!)}${how}`);
      }
      const consts = n.args.map((a) => constValue(a, fns));
      const r = def.unit(dims, consts);
      if (isErr(r)) return r;
      // точность аргумента округления — к ней evaluate приведёт хвост перед floor/ceil/round
      // метку ставит только проверка формулы модели (stepOf задан): inferUnit без точностей
      // не стирает её с дерева модели (независимое ревью eeb4dc7)
      if (stepOf !== NO_STEP && (def.rounder === true || def.snapsArg === true)) n.argStep = infs[0]?.s;
      // точность результата: общая сетка у max/min/abs/clamp/sum; floor/ceil — целые; round(x, k) — 10^-k
      let s: number | undefined;
      if (GRID_KEEPING.has(n.name)) s = infs.reduce<number | undefined>((acc, x, i) => (i === 0 ? x.s : nestStep(acc, x.s)), undefined);
      else if (n.name === 'floor' || n.name === 'ceil') s = 1;
      else if (n.name === 'round') s = 10 ** -(consts[1] ?? 0);
      // единица результата — как у аргумента того же измерения («abs(t)», «max(t * 2, x)», «sum(…)»)
      const src = isDimensionless(r) ? undefined : infs.find((x) => x.u !== undefined && sameDims(x.d, r));
      return withStep(src !== undefined ? { d: r, u: src.u } : { d: r }, s);
    }
    case 'bin': {
      const a = inf(n.a);
      if (isErr(a)) return a;
      const b = inf(n.b);
      if (isErr(b)) return b;
      switch (n.op) {
        case '+':
        case '-': {
          if (!sameDims(a.d, b.d)) return mismatch(OP_WORD[n.op]!, n.a, a, n.b, b, n.op);
          const amb = shareAddHint(n.op, n.a, n.b);
          if (amb !== undefined) return verr('unit-mismatch', amb);
          return withStep({ d: a.d, u: a.u ?? b.u }, nestStep(a.s, b.s));
        }
        case '*':
          return withStep(withUnit(mulDims(a.d, b.d), mulUnit(a, b)), a.s !== undefined && b.s !== undefined ? a.s * b.s : undefined);
        case '/': {
          // деление на КОНСТАНТУ сетку сохраняет: x = m·s → x / c = m·(s/c); «(a + b − c) / 1[деньги]»
          // — обычный путь денег к округлению (округляется только безразмерное)
          const c = a.s !== undefined ? constValue(n.b, fns) : undefined;
          return withStep(withUnit(divDims(a.d, b.d), divUnit(a, b)), c !== undefined && c !== 0 ? a.s! / Math.abs(c) : undefined);
        }
        case '^': {
          if (!isDimensionless(b.d)) {
            return verr('unit-mismatch', `степень: показатель «${showAst(n.b)}» — ${dimensionName(b.d)}, а должен быть безразмерным`);
          }
          if (isDimensionless(a.d)) {
            const k0 = constValue(n.b, fns);
            return withStep({ d: {} }, a.s !== undefined && k0 !== undefined && Number.isInteger(k0) && k0 >= 1 ? a.s ** k0 : undefined);
          }
          const k = constValue(n.b, fns);
          if (k === undefined) {
            return verr(
              'unit-mismatch',
              `степень: основание «${showAst(n.a)}» — ${dimensionName(a.d)}, поэтому показатель «${showAst(n.b)}» должен быть числом-константой`,
            );
          }
          // огромный показатель давал ±∞/NaN в измерениях, а NaN «совпадал» с любой
          // единицей (аудит фазы 3) — показатель у размерного основания ограничен
          if (!Number.isFinite(k) || Math.abs(k) > MAX_DIM_POWER) {
            return verr('unit-mismatch', `степень: показатель «${showAst(n.b)}» у размерного основания должен быть по модулю ≤ ${MAX_DIM_POWER}`);
          }
          return withStep(
            withUnit(powDims(a.d, k), a.u !== undefined && Number.isInteger(k) ? `(${a.u})^${k}` : undefined),
            a.s !== undefined && Number.isInteger(k) && k >= 1 ? a.s ** k : undefined,
          );
        }
        case '<':
        case '<=':
        case '>':
        case '>=':
        case '==':
        case '!=': {
          if (!sameDims(a.d, b.d)) return mismatch(OP_WORD[n.op]!, n.a, a, n.b, b, n.op);
          return { d: {} };
        }
        case 'and':
        case 'or': {
          for (const [x, ax] of [
            [n.a, a],
            [n.b, b],
          ] as const) {
            if (!isDimensionless(ax.d)) {
              return verr('unit-mismatch', `${n.op}: «${showAst(x)}» — ${dimensionName(ax.d)}, а нужно условие (безразмерное)`);
            }
          }
          return { d: {} };
        }
      }
    }
  }
}

/**
 * Измерение результата формулы. unitOf разрешает путь в единицу (или ошибку
 * 'unknown-var' / 'unknown-relation' — она пробрасывается как есть).
 */
export function inferUnit(
  ast: Ast,
  unitOf: (path: string[]) => Unit | VarError,
  fnSig: Record<string, BuiltinDef> = BUILTINS,
): Dims | VarError {
  const r = infer(ast, unitOf, fnSig);
  if (isErr(r)) return r;
  return r.d;
}

export type CheckResult =
  | { ok: true; ast: Ast; refs: Array<{ path: string[] }>; dims: Dims }
  | { ok: false; error: VarError };

/** Разбор + проверка единиц + сверка с объявленной единицей паспорта. */
export function checkFormula(
  src: string,
  declaredUnit: Unit | string,
  unitOf: (path: string[]) => Unit | VarError,
  fnSig: Record<string, BuiltinDef> = BUILTINS,
  /** объявленная точность переменной по пути — в КАНОНЕ (для приведения хвоста перед округлением) */
  stepOf: StepOf = NO_STEP,
): CheckResult {
  const decl = typeof declaredUnit === 'string' ? parseUnit(declaredUnit) : declaredUnit;
  if (isErr(decl)) return { ok: false, error: decl };
  const unit = decl;
  const p = parseFormula(src, fnSig);
  if (!p.ok) return p;
  const inf = infer(p.ast, unitOf, fnSig, stepOf);
  if (isErr(inf)) return { ok: false, error: inf };
  const d = inf.d;
  if (!sameDims(d, unit.dims)) {
    return {
      ok: false,
      error: verr(
        'unit-mismatch',
        `формула даёт ${dimensionName(d)}, а в паспорте объявлено «${unit.text}» (${dimensionName(unit.dims)})`,
      ),
    };
  }
  return { ok: true, ast: p.ast, refs: p.refs, dims: d };
}

/* ── вычисление ────────────────────────────────────────────────────────── */

export interface EvalEnv {
  /** значение по пути в КАНОНИЧЕСКИХ единицах */
  value(path: string[]): number | VarError;
  /** значения по связи-множеству (для агрегатов); нет — берётся [value(path)] */
  values?(path: string[]): number[] | VarError;
  fn: Record<string, BuiltinDef>;
}



function fin(v: number, what: () => string): number | VarError {
  if (!Number.isFinite(v)) return verr('domain', `${what()}: результат не число (${v})`);
  return v;
}

/**
 * ОТНОСИТЕЛЬНЫЙ шум сокращения внутри вычисляемого аргумента округления: наибольшее отношение
 * max(|a|, |b|) / |a ± b| по всем «+»/«−» (и по сумме агрегата). Сокращение 1e8 − 1e8 даёт
 * результат с относительной ошибкой ε·(слагаемое / результат); последующие «×», «÷» — пересчёт
 * единиц (/ 1[деньги/год]), × количество, × 1000 — относительную ошибку сохраняют, поэтому шум
 * аргумента = ε · отношение · |аргумент| переживает их (абсолютный масштаб слагаемых терялся в
 * 730–8760 раз на ₾/мес и ₾/год — независимое ревью 17f4c8e). Для денег в рублях «+ − ×» уже
 * точные (decimal.ts) — здесь остаётся бесконечная дробь канона (₾/мес через ₾/ч).
 */
let relErr: { r: number } | null = null;
const CMP = new Set(['<', '<=', '>', '>=', '==', '!=']);
/**
 * Абсолютная погрешность стороны сравнения (второе ревью утра 29.09, HIGH): прямое
 * распространение — «±» складывает погрешности операндов и добавляет ε·(|a|+|b|), «×» и «÷»
 * переносят их по правилу производной, sum по связи — ε·Σ|x|. Прежнее «сокращение × итог»
 * раздувалось: «k − g + 5 ≥ 10» при k = 0.01 ₾/мес и g = 0.12 ₾/год давало «да» в 1184 из 2999.
 */
let noise: { n: number } | null = null;
const EPS = Number.EPSILON;

function noteCancel(a: number, b: number, res: number): void {
  if (relErr !== null && res !== 0) relErr.r = Math.max(relErr.r, Math.max(Math.abs(a), Math.abs(b)) / Math.abs(res));
}

/** Вычислить дерево. Деление на ноль, NaN, ∞ → 'domain'. Тернарник и and/or — ленивые. */
export function evaluate(ast: Ast, env: EvalEnv): number | VarError {
  const ev = (n: Ast): number | VarError => evaluate(n, env);
  switch (ast.t) {
    case 'num': {
      if (ast.unit !== undefined) {
        const u = parseUnit(ast.unit);
        return isErr(u) ? u : fin(ast.v * u.scale, () => showAst(ast));
      }
      return ast.v; // голое число — всегда безразмерное (решение владельца 30.09)
    }
    case 'ref': {
      const v = env.value(ast.path);
      if (typeof v !== 'number') return v;
      return fin(v, () => `значение «${ast.path.join('.')}»`);
    }
    case 'neg': {
      const a = ev(ast.a);
      return typeof a === 'number' ? -a : a;
    }
    case 'not': {
      const a = ev(ast.a);
      return typeof a === 'number' ? (a === 0 ? 1 : 0) : a;
    }
    case 'tern': {
      const c = ev(ast.c);
      if (typeof c !== 'number') return c;
      return c !== 0 ? ev(ast.a) : ev(ast.b);
    }
    case 'call': {
      const def = lookupBuiltin(ast.name, env.fn);
      if (!def) return verr('unknown-fn', `неизвестная функция «${ast.name}»`);
      const args: (number | number[])[] = [];
      for (const a of ast.args) {
        if (def.aggregate && a.t === 'ref') {
          const xs = env.values ? env.values(a.path) : env.value(a.path);
          if (typeof xs !== 'number' && !Array.isArray(xs)) return xs;
          const list = Array.isArray(xs) ? xs : [xs];
          if (list.some((x) => !Number.isFinite(x))) return verr('domain', `${ast.name}: среди значений «${a.path.join('.')}» есть не число`);
          // сокращение внутри суммы по связи — тот же шум, что у «+»/«−» в формуле
          if (relErr !== null && list.length > 1) {
            const total = list.reduce((acc, x) => acc + x, 0);
            const big = list.reduce((acc, x) => Math.max(acc, Math.abs(x)), 0);
            if (total !== 0) relErr.r = Math.max(relErr.r, big / Math.abs(total));
          }
          if (noise !== null && list.length > 1) noise.n += EPS * list.reduce((acc, x) => acc + Math.abs(x), 0);
          args.push(list);
        } else if (args.length === 0 && ast.argStep !== undefined && (def.rounder === true || def.snapsArg === true)) {
          // вложенное округление свой хвост уже сняло — внешнему его слагаемые не нужны
          const outer = relErr;
          const outerN = noise;
          relErr = { r: 0 };
          noise = null; // округлённый результат — точная сетка, погрешность аргумента наружу не идёт
          const v = ev(a);
          const inner = relErr;
          relErr = outer;
          noise = outerN;
          if (typeof v !== 'number') return v;
          // хвост — к выведенной точности аргумента («ceil(449.06 + 5901.39 − 6314.45)» = 36, решение
          // 30.09). Допуск — БОЛЬШЕЕ из двух: миллионная доля шага и 256 ulp относительного шума
          // сокращения (relErr), отнесённые к самому аргументу. Цена: честное число ближе допуска к
          // сетке считается сеткой. Цепочки через формулы закрыты не здесь, а приведением результата
          // формулы к её точности (engine.ts), рублёвые «+ − ×» — точной арифметикой (decimal.ts)
          const tol = Math.max(ast.argStep * 1e-6, 256 * Number.EPSILON * inner.r * Math.abs(v));
          const q = toGrid(v, ast.argStep);
          args.push(Math.abs(v - q) <= tol ? q : v);
        } else {
          const v = ev(a);
          if (typeof v !== 'number') return v;
          args.push(v);
        }
      }
      const r = def.call(args);
      if (typeof r !== 'number') return r;
      // вклад самого вызова в погрешность стороны сравнения: несколько ulp аргументов и результата
      // (mod(x, y) = x − y·⌊x/y⌋ теряет единицы ulp от x; без этого 0.37 из mod было «< 0.37»)
      if (noise !== null) {
        const mag = args.reduce<number>((acc, x) => acc + (Array.isArray(x) ? 0 : Math.abs(x)), Math.abs(r));
        noise.n += 4 * EPS * mag;
      }
      return fin(r, () => `${ast.name}(…)`);
    }
    case 'bin': {
      if (ast.op === 'and' || ast.op === 'or') {
        const a = ev(ast.a);
        if (typeof a !== 'number') return a;
        if (ast.op === 'and' && a === 0) return 0;
        if (ast.op === 'or' && a !== 0) return 1;
        const b = ev(ast.b);
        if (typeof b !== 'number') return b;
        return b !== 0 ? 1 : 0;
      }
      if (CMP.has(ast.op)) {
        // решение 29, ревью утра 29.09 (HIGH): сравнение идёт в каноне (₾/мес через ₾/ч), и
        // «k + k2 == 16.12[деньги/мес]» при равных на экране числах давало 0 в 172 из 500 —
        // тернарник молча шёл в другую ветку. Равенство — с точностью до шума двоичной
        // арифметики: 16 ulp большей стороны (пересчёт единиц; третье ревью: 256 ulp сливал счётчики n и n+1 от 1.8e13) + 16 × накопленная погрешность сторон (noise)
        const outer = relErr;
        const outerN = noise;
        relErr = null;
        noise = { n: 0 };
        const a = ev(ast.a);
        const na = noise.n;
        noise = { n: 0 };
        const b = typeof a === 'number' ? ev(ast.b) : a;
        const nb = noise.n;
        relErr = outer;
        noise = outerN;
        if (typeof a !== 'number') return a;
        if (typeof b !== 'number') return b;
        const tol = 16 * EPS * Math.max(Math.abs(a), Math.abs(b)) + 16 * (na + nb);
        const eq = Math.abs(a - b) <= tol;
        switch (ast.op) {
          case '<': return !eq && a < b ? 1 : 0;
          case '<=': return eq || a < b ? 1 : 0;
          case '>': return !eq && a > b ? 1 : 0;
          case '>=': return eq || a > b ? 1 : 0;
          case '==': return eq ? 1 : 0;
          default: return eq ? 0 : 1;
        }
      }
      const n0 = noise?.n ?? 0;
      const a = ev(ast.a);
      if (typeof a !== 'number') return a;
      const n1 = noise?.n ?? 0;
      const b = ev(ast.b);
      if (typeof b !== 'number') return b;
      const na = n1 - n0;
      const nb = (noise?.n ?? 0) - n1;
      switch (ast.op) {
        // «+ − ×» — с восстановлением точного десятичного результата (decimal.ts, решение 30.09)
        case '+': {
          const r = decAdd(a, b);
          noteCancel(a, b, a + b);
          if (noise !== null) noise.n = n0 + na + nb + EPS * (Math.abs(a) + Math.abs(b));
          return fin(r, () => showAst(ast));
        }
        case '-': {
          const r = decSub(a, b);
          noteCancel(a, b, a - b);
          if (noise !== null) noise.n = n0 + na + nb + EPS * (Math.abs(a) + Math.abs(b));
          return fin(r, () => showAst(ast));
        }
        case '*': {
          const r = decMul(a, b);
          if (noise !== null) noise.n = n0 + Math.abs(b) * na + Math.abs(a) * nb + 2 * EPS * Math.abs(r);
          return fin(r, () => showAst(ast));
        }
        case '/': {
          if (b === 0) return verr('domain', `деление на ноль: «${showAst(ast)}» — «${showAst(ast.b)}» равно 0`);
          const r = a / b;
          if (noise !== null) noise.n = n0 + (na + Math.abs(r) * nb) / Math.abs(b) + 2 * EPS * Math.abs(r);
          return fin(r, () => showAst(ast));
        }
        case '^':
          return fin(Math.pow(a, b), () => showAst(ast));
        default:
          // сравнения разобраны выше (CMP)
          return verr('parse', `неизвестная операция «${ast.op}»`);
      }
    }
  }
}
