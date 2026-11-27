/**
 * VARIABLE FORMULAS: a safe parser and evaluator (contract: ./types.ts).
 *
 * NO eval / new Function / import(): a custom tokenizer + Pratt parser,
 * evaluation by walking the tree. Functions come only from the builtins.ts whitelist,
 * names are looked up by OWN keys; the identifiers `__proto__`, `constructor`,
 * `prototype` are rejected at parse time.
 *
 * Grammar (precedence, lowest first):
 *   ternary    a ? b : c                 (right-assoc.)
 *   or / ||
 *   and / &&
 *   not / !    (prefix)
 *   < <= > >= == !=                      (do NOT chain: "a < b < c" is an error)
 *   + −
 *   * × · / ÷
 *   unary minus/plus                     (−a^2 = −(a^2))
 *   ^                                    (right-assoc.: 2^3^2 = 2^9)
 *   atoms: number (1, 1.5, .5, 1e-3), path a.b.c, call f(x, y), (parentheses)
 *
 * Paths: `performer.rate`, `edge.to.step_time`: all segments except the last are
 * relation names, the last one is a variable id. The caller resolves the path (unitOf/env).
 */
import type { Dims, VarError } from './types.js';
import { BUILTINS, arityOk, arityText, lookupBuiltin, type BuiltinDef } from './builtins.js';
import { decAdd, decMul, decSub } from './decimal.js';
import { dimensionName, divDims, isDimensionless, mulDims, parseUnit, powDims, sameDims, toGrid, unitTextOf } from './units.js';

export { unitTextOf };
import type { Unit } from './types.js';

export const MAX_FORMULA_LENGTH = 2000;
/** Parser recursion depth (nesting of parentheses/calls/prefixes). */
export const MAX_PARSE_DEPTH = 64;
/** Tree depth (long "a+b+…" chains grow the tree too): protects the tree walks. */
export const MAX_AST_DEPTH = 256;
/** Exponent limit for a dimensional base (h^2 is fine, h^1e300 is not). */
export const MAX_DIM_POWER = 12;

const FORBIDDEN_IDENTS = new Set(['__proto__', 'constructor', 'prototype']);

export type BinOp = '+' | '-' | '*' | '/' | '^' | '<' | '<=' | '>' | '>=' | '==' | '!=' | 'and' | 'or';

export type Ast =
  | { t: 'num'; v: number; /** explicit unit of the number: «5[мин]» */ unit?: string; /** written as "5%" (v = 0.05) */ pct?: true; /** precision as written: "449.06" → 0.01 */ step?: number }
  | { t: 'ref'; path: string[] }
  | {
      t: 'call'; name: string; args: Ast[];
      /** inferred precision of the rounding argument (canonical), set by the unit check: the tail is snapped to it */
      argStep?: number;
    }
  | { t: 'neg'; a: Ast }
  | { t: 'not'; a: Ast }
  | { t: 'bin'; op: BinOp; a: Ast; b: Ast; /** was parenthesized in the source: a group boundary for numbers and for the duplicate key */ paren?: true }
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

/* ── tokenizer ─────────────────────────────────────────────────────────── */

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

/** Operator synonyms → canonical spelling. */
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

/** Significant digits of a number as written: "0.00123" → 3, "1200" → 2, "1200.0" → 5, "1.5e3" → 2. */
function significantDigits(text: string): number {
  const m = /^([0-9]*)(?:\.([0-9]*))?/.exec(text)!;
  const [int, frac] = [m[1] ?? '', m[2]];
  // trailing zeros are not significant for an integer or a fraction: "1.000000000000000" is stored exactly
  return (int + (frac ?? '')).replace(/^0+/, '').replace(/0+$/, '').length;
}

/**
 * Precision of a literal as written: "449.06" → 0.01, "7" → 1, "1.5e3" → 100, "2e-3" → 0.001. The
 * "ignore the exponent" mutant survives (it is equivalent): a finer step removes the tail anyway, and
 * a coarser one cannot replace an honest number, since only the noise of the terms is snapped (evaluate).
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
    // whitespace of any kind, including non-breaking (JS \s)
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    // number: 12, 1.5, .5, 1e-3
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
      const v = Number(m[0]);
      if (!Number.isFinite(v)) fail(`число «${m[0]}» вне диапазона`, i);
      // "0.1e-400" would silently become 0 although "1e400" is an error: a vanishingly small number is loud too
      if (v === 0 && /[1-9]/.test(m[0].split(/[eE]/)[0]!)) fail(`число «${m[0]}» слишком мало — хранится как 0`, i);
      // "1.5.3" or "12abc" is an error, not a concatenation
      const next = src[i + m[0].length] ?? '';
      if (/[a-zA-Z_0-9.]/.test(next)) fail(`после числа «${m[0]}» неожиданный символ «${next}»`, i + m[0].length);
      // a double cannot hold more than 15 significant digits: the number would be silently distorted
      if (significantDigits(m[0]) > 15) {
        fail(`число «${m[0]}» длиннее 15 значащих цифр — оно хранится неточно; сократи запись или вынеси величину в переменную в более крупной единице`, i);
      }
      const step = literalStep(m[0]);
      // "0,5" inside a call would silently become two arguments "0" and "5" (max(t, 0,5) = 5)
      if (next === ',' && /[0-9]/.test(src[i + m[0].length + 1] ?? '')) {
        const d = /^[0-9]+/.exec(src.slice(i + m[0].length + 1))![0];
        // the decimal-point spelling is suggested only for an integer "0,5": "0.5,5" and "1e3,5" have no such form
        const asDecimal = /^[0-9]+$/.test(m[0]) ? `если это дробь — через точку: «${m[0]}.${d}»; ` : '';
        fail(`«${m[0]},${d}» — запятая без пробела: ${asDecimal}если это два аргумента — пробел после запятой: «${m[0]}, ${d}»`, i + m[0].length);
      }
      // "5 [мин]": a unit separated from the number is not parsed
      if (/\s/.test(next) && /^\s+\[/.test(src.slice(i + m[0].length))) {
        fail(`единицу пиши вплотную к числу: «${m[0]}[…]», без пробела`, i + m[0].length);
      }
      // "20%" is just the number 0.2: percent is a display format of a SHARE, not a unit and not calculator
      // logic ("100 + 3%" = 100.03, not 103 as in mathjs); the remainder is only mod(a, b)
      if (next === '%') {
        out.push({ k: 'num', v: v / 100, pos: i, len: m[0].length + 1, pct: true, step: step / 100 });
        i += m[0].length + 1;
        continue;
      }
      // explicit unit of a number: «5[мин]», «1[деньги/ч]»
      if (next === '[') {
        const close = src.indexOf(']', i + m[0].length);
        if (close < 0) fail(`у единицы числа «${m[0]}[» нет закрывающей «]»`, i + m[0].length);
        const unitText = src.slice(i + m[0].length + 1, close).trim();
        // "5[%]" would silently give 5 (500 %): percent is written "5%" (= 0.05)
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

/* ── parser (Pratt) ────────────────────────────────────────────────────── */

const INFIX_BP: Record<string, [number, number]> = {
  // [left binding power, right binding power]; right-assoc.: right < left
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
        const b = this.expr(TERNARY_BP); // right-assoc.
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
        // parentheses written by the user are a group boundary: "t + (x + 5)" keeps 5 next to x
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

/** Parses a formula. An error carries the position (1-based) in message. */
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

/* ── printing and the normalized key ───────────────────────────────────── */

const SHOW_PREC: Record<string, number> = {
  or: 1, and: 2, '<': 4, '<=': 4, '>': 4, '>=': 4, '==': 4, '!=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '^': 8,
};

/** Human-readable form of a subtree (for error messages). */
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

/** Collects the operands of an associative-commutative chain (+ with − taken into account, or *). */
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
 * Normalized string of a tree, for finding duplicate formulas.
 * Whitespace, redundant parentheses and operator synonyms do not matter; the operands of + and *
 * are sorted (a·b+c ≡ c + b × a); a − b ≡ −b + a; == != and or are order-independent too.
 */
export function formulaKey(n: Ast): string {
  switch (n.t) {
    case 'num': {
      if (n.unit === undefined) return `#${n.v}`;
      // «5[мин]» and «300[с]» are the same quantity: the key holds the canonical value and the dimension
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
      // mirrored comparisons: a > b ≡ b < a
      if (n.op === '>') return `<(${formulaKey(n.b)},${formulaKey(n.a)})`;
      if (n.op === '>=') return `<=(${formulaKey(n.b)},${formulaKey(n.a)})`;
      return `${n.op}(${formulaKey(n.a)},${formulaKey(n.b)})`;
    }
  }
}

/* ── unit checking ─────────────────────────────────────────────────────── */

/** Dimension inference. A bare number is always dimensionless. */
interface Inf {
  d: Dims;
  /** the unit as the user wrote it (a neighbor's declared unit or «5[мин]»): for the hint on a bare number */
  u?: string;
  /**
   * Precision of the value in CANONICAL units (the step of the grid the exact result lies on): a literal
   * by its spelling, a variable by its declared precision, "+ − max min abs clamp sum ? :" the common grid of
   * the nested ones, "*" and an integer power the product of steps. Unknown → undefined: no snapping to a grid.
   */
  s?: number;
}

/**
 * Common grid of two steps: the finer one if the coarser is a multiple of it; otherwise unknown. For the
 * "always the finer" mutant see the safeguard in evaluate: only noise within 256 ulp of the terms is
 * snapped, so a wrong common grid cannot replace an honest number.
 */
function nestStep(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined || b === undefined) return undefined;
  const [big, small] = a >= b ? [a, b] : [b, a];
  const r = big / small;
  return Math.abs(r - Math.round(r)) <= 1e-9 * r ? small : undefined;
}

type StepOf = (path: string[]) => number | undefined;
const NO_STEP: StepOf = () => undefined;
/** functions whose result lies on the common grid of the arguments */
const GRID_KEEPING = new Set(['abs', 'max', 'min', 'clamp', 'sum']);

function formatDimsKey(d: Dims): string {
  return (['T', 'M', 'N', 'P', 'W'] as const).map((b) => `${b}${d[b] ?? 0}`).join(''); // including mass
}

function hasRefs(n: Ast): boolean {
  const m = new Map<string, string[]>();
  collectRefs(n, m);
  return m.size > 0;
}

/** Value of a constant expression without references (for an exponent), otherwise undefined. */
function constValue(n: Ast, fns: Record<string, BuiltinDef>): number | undefined {
  if (hasRefs(n)) return undefined;
  const v = evaluate(n, { value: () => verr('unknown-var', 'константа'), fn: fns });
  return typeof v === 'number' ? v : undefined;
}

/** A bare number without a unit (and its negation). */
function bare(n: Ast): boolean {
  return (n.t === 'num' && n.unit === undefined) || (n.t === 'neg' && bare(n.a));
}

/** A number written as a percent: "5%", "-5%". */
function pctNum(n: Ast): boolean {
  return (n.t === 'num' && n.pct === true) || (n.t === 'neg' && pctNum(n.a));
}

/** A constant without references, units or percents: "5 + 2", "2 * 5" are as bare as "7". */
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
 * The neighbor's unit for a hint: only one WRITTEN by the user (declared unit, «5[мин]»), its
 * power or its inverse (withUnit). Never the canonical one: «ч» instead of «мин» was silently wrong by 60×,
 * and «ч^0.5» did not parse. Without a unit the hint names the
 * dimension without a ready-made text. Parsing is not checked here: the correct number after a verbatim
 * substitution is guarded by the lock table in engine.test.ts.
 */
function hintUnit(nb: Inf): string | undefined {
  return nb.u?.trim();
}

/** Rate: a pure frequency «1/год», «1/мес»; a percent is added to it in points, not as a share. */
function isRate(d: Dims): boolean {
  // mass (W) is not a rate either: «кг/ч» is not a frequency
  return (d.T ?? 0) === -1 && (d.M ?? 0) === 0 && (d.N ?? 0) === 0 && (d.P ?? 0) === 0 && (d.W ?? 0) === 0;
}

/**
 * Hint for a bare number `n` next to a quantity `nb` (otherwise empty). The unit is the neighbor's
 * («мин», «деньги/мес»), not the canonical one: "t + 5" with t in minutes → «5[мин]», not «5[ч]»
 * (otherwise a copied hint would be silently wrong by 60–730×).
 * `op` is the operation ("+", "-", a comparison; undefined for a function argument), `right`: the number is on the right.
 */
function bareHint(n: Ast, nb: Inf, other: Ast, op: string | undefined, right: boolean): string {
  if (!(bare(n) || bareConst(n)) || isDimensionless(nb.d)) return '';
  const unit = hintUnit(nb);
  if (pctNum(n)) {
    const share = constValue(n, BUILTINS) ?? NaN;
    const shareText = Number(share.toPrecision(12));
    // a rate «1/год» ± a percent: points ("+ 2 п.п.") and a share of the rate ("× 1.02") are different
    // numbers and neither is "obvious": both are named and the user chooses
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
    // a comparison, max/min/clamp, a "? :" branch: here the neighbor is NOT the base of the percent:
    // "max(g, g * 5%)" silently lost the rate "floor". The base is a separate quantity named by the user.
    // A ready value «0.05[unit]» is offered only for a rate: for money/minutes it would be a "floor" of 5 kopecks or 3 seconds
    const val = asValue !== undefined && isRate(nb.d) ? `ставка в «${unit}» — ${asValue}; ` : '';
    return ` — «${showAst(n)}» — это доля ${shareText}, а не ${dimensionName(nb.d)}: ${val}процент от величины пиши множителем — «<база> * ${showAst(n)}», где <база> — величина, от которой процент`;
  }
  if (unit === undefined) {
    // no ready-made text on purpose: the neighbor's unit is unknown, and the canonical «ч» is silently ×60 off for minutes
    return ` — у числа «${showAst(n)}» нет единицы: допиши к нему единицу измерения «${dimensionName(nb.d)}» в квадратных скобках (число[единица]) или вынеси его в переменную с источником`;
  }
  const lit = bare(n) ? `«${showAst(n)}[${unit}]»` : `«${showAst(n, 6)} * 1[${unit}]»`;
  return ` — у числа «${showAst(n)}» нет единицы: напиши ${lit} или вынеси его в переменную с источником`;
}

function mismatch(what: string, a: Ast, ia: Inf, b: Ast, ib: Inf, op?: string): VarError {
  const [da, db] = [ia.d, ib.d];
  // a bare number next to a dimensional quantity is a loud error with a hint about which unit to specify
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
 * The neighbor's unit through "*", "/", "^" ("t * 2 + 5" with t in minutes
 * used to hint «5[ч]», ×60 off). A dimensionless factor does not change the unit. Two dimensional
 * ones: NO unit. A compound «(деньги/ч)·(мин)» reduces to money with a factor of 1/60, and
 * "hm * t + 5" → «5[(деньги/ч)·(мин)]» silently gave 1/60 of the money.
 * A power of a single unit needs no reduction: «(мин)^2» is honest.
 */
function withStep(x: Inf, s: number | undefined): Inf {
  return s !== undefined && Number.isFinite(s) && s > 0 ? { ...x, s } : x;
}

/**
 * "p + 5%" on a share means two different numbers: +5 points (0.25) or ×1.05 (0.21). They get confused
 * just like ×100 and ×60, so it is a loud error listing both options. Only when a quantity
 * (with references) stands next to the percent: "1 + 5%" is a multiplier, "100 + 3%" is just a number.
 */
/** A constant with a percent inside: "5%", "5% + 3%", "0.5 * 5%", "5% * 2". */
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
    // "5% − p": a percent on the left is points only; "× (1 ± p)" makes no sense here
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
      // a bare number is ALWAYS dimensionless: a dimensional one is written with a unit «5[деньги/ч]»
      // or moved into a variable with a source (a loud error, not a silent one)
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
        // "max(t, 0)": a bare 0 is dimensionless; loud, with a unit hint
        const k = dims.findIndex((d) => !isDimensionless(d));
        if (k >= 0) {
          // all bare arguments in one message: "clamp(t, 0, 8)" must not take two rounds to fix
          const hints = n.args.map((a) => bareHint(a, infs[k]!, n.args[k]!, undefined, false)).filter((h) => h !== '');
          if (hints.length > 0) {
            return verr('unit-mismatch', `${n.name}: аргументы разных измерений — «${showAst(n.args[k]!)}» — ${dimensionName(dims[k]!)}${hints.join(';')}`);
          }
        }
      }
      if (def.rounder && n.args[0] !== undefined && !isDimensionless(dims[0]!)) {
        // round in the unit of the ARGUMENT: «round(t / 1[ч])» with t in minutes gave 0 instead of 20;
        // the argument itself is substituted, not a placeholder "x", which collided
        // with a real variable x so that an unrelated quantity was silently used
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
      // precision of the rounding argument: evaluate snaps the tail to it before floor/ceil/round.
      // The mark is set only when checking a model formula (stepOf given): inferUnit without precisions
      // does not erase it from the model tree
      if (stepOf !== NO_STEP && (def.rounder === true || def.snapsArg === true)) n.argStep = infs[0]?.s;
      // precision of the result: the common grid for max/min/abs/clamp/sum; floor/ceil are integers; round(x, k) is 10^-k
      let s: number | undefined;
      if (GRID_KEEPING.has(n.name)) s = infs.reduce<number | undefined>((acc, x, i) => (i === 0 ? x.s : nestStep(acc, x.s)), undefined);
      else if (n.name === 'floor' || n.name === 'ceil') s = 1;
      else if (n.name === 'round') s = 10 ** -(consts[1] ?? 0);
      // the unit of the result is that of an argument with the same dimension ("abs(t)", "max(t * 2, x)", "sum(…)")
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
          // division by a CONSTANT keeps the grid: x = m·s → x / c = m·(s/c); «(a + b − c) / 1[деньги]»
          // is the usual way for money to reach rounding (only dimensionless values are rounded)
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
          // a huge exponent produced ±∞/NaN in the dimensions, and NaN "matched" any
          // unit, so the exponent of a dimensional base is limited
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
 * Dimension of a formula result. unitOf resolves a path to a unit (or to an error
 * 'unknown-var' / 'unknown-relation', which is passed through as is).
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

/** Parsing + unit check + comparison with the variable's declared unit. */
export function checkFormula(
  src: string,
  declaredUnit: Unit | string,
  unitOf: (path: string[]) => Unit | VarError,
  fnSig: Record<string, BuiltinDef> = BUILTINS,
  /** declared precision of the variable at the path, in CANONICAL units (to snap the tail before rounding) */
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

/* ── evaluation ────────────────────────────────────────────────────────── */

export interface EvalEnv {
  /** value at the path in CANONICAL units */
  value(path: string[]): number | VarError;
  /** values over a set relation (for aggregates); if absent, [value(path)] is used */
  values?(path: string[]): number[] | VarError;
  fn: Record<string, BuiltinDef>;
}



function fin(v: number, what: () => string): number | VarError {
  if (!Number.isFinite(v)) return verr('domain', `${what()}: результат не число (${v})`);
  return v;
}

/**
 * RELATIVE cancellation noise inside the rounding argument being evaluated: the largest ratio
 * max(|a|, |b|) / |a ± b| over all "+"/"−" (and over an aggregate sum). The cancellation 1e8 − 1e8 gives
 * a result with relative error ε·(term / result); subsequent "×", "÷" (unit conversion
 * such as / 1[деньги/год], × quantity, × 1000) preserve the relative error, so the argument noise
 * = ε · ratio · |argument| survives them (the absolute scale of the terms used to be lost by a factor of
 * 730–8760 on ₾/month and ₾/year). For money amounts "+ − ×" are already
 * exact (decimal.ts); what remains here is the non-terminating fraction of the canonical unit (₾/month via ₾/h).
 */
let relErr: { r: number } | null = null;
const CMP = new Set(['<', '<=', '>', '>=', '==', '!=']);
/**
 * Absolute error of a comparison side: forward
 * propagation: "±" adds the operand errors plus ε·(|a|+|b|), "×" and "÷"
 * carry them by the derivative rule, a sum over a relation adds ε·Σ|x|. The earlier "cancellation × total"
 * was inflated: "k − g + 5 ≥ 10" with k = 0.01 ₾/month and g = 0.12 ₾/year gave "yes" in 1184 of 2999 cases.
 */
let noise: { n: number } | null = null;
const EPS = Number.EPSILON;

function noteCancel(a: number, b: number, res: number): void {
  if (relErr !== null && res !== 0) relErr.r = Math.max(relErr.r, Math.max(Math.abs(a), Math.abs(b)) / Math.abs(res));
}

/** Evaluates the tree. Division by zero, NaN, ∞ → 'domain'. The ternary and and/or are lazy. */
export function evaluate(ast: Ast, env: EvalEnv): number | VarError {
  const ev = (n: Ast): number | VarError => evaluate(n, env);
  switch (ast.t) {
    case 'num': {
      if (ast.unit !== undefined) {
        const u = parseUnit(ast.unit);
        return isErr(u) ? u : fin(ast.v * u.scale, () => showAst(ast));
      }
      return ast.v; // a bare number is always dimensionless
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
          // cancellation inside a sum over a relation is the same noise as for "+"/"−" in a formula
          if (relErr !== null && list.length > 1) {
            const total = list.reduce((acc, x) => acc + x, 0);
            const big = list.reduce((acc, x) => Math.max(acc, Math.abs(x)), 0);
            if (total !== 0) relErr.r = Math.max(relErr.r, big / Math.abs(total));
          }
          if (noise !== null && list.length > 1) noise.n += EPS * list.reduce((acc, x) => acc + Math.abs(x), 0);
          args.push(list);
        } else if (args.length === 0 && ast.argStep !== undefined && (def.rounder === true || def.snapsArg === true)) {
          // a nested rounding has already removed its own tail: the outer one does not need its terms
          const outer = relErr;
          const outerN = noise;
          relErr = { r: 0 };
          noise = null; // a rounded result is an exact grid: the argument error does not propagate outward
          const v = ev(a);
          const inner = relErr;
          relErr = outer;
          noise = outerN;
          if (typeof v !== 'number') return v;
          // the tail is snapped to the inferred precision of the argument ("ceil(449.06 + 5901.39 − 6314.45)" = 36).
          // The tolerance is the LARGER of two: a millionth of the step and 256 ulp of the relative cancellation
          // noise (relErr), scaled to the argument itself. Cost: an honest number closer than the tolerance to the
          // grid is treated as on the grid. Chains through formulas are handled not here but by rounding the formula
          // result to its precision (engine.ts); money "+ − ×" by exact arithmetic (decimal.ts)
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
      // the call's own contribution to the error of a comparison side: a few ulp of the arguments and the result
      // (mod(x, y) = x − y·⌊x/y⌋ loses a few ulp of x; without this, 0.37 from mod was "< 0.37")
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
        // the comparison runs in canonical units (₾/month via ₾/h), and
        // «k + k2 == 16.12[деньги/мес]» with numbers equal on screen gave 0 in 172 of 500 cases:
        // the ternary silently took the other branch. Equality holds up to binary arithmetic
        // noise: 16 ulp of the larger side (unit conversion; 256 ulp merged the counters n and n+1 from 1.8e13 up) + 16 × the accumulated error of the sides (noise)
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
        // "+ − ×" restore the exact decimal result (decimal.ts)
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
          // comparisons are handled above (CMP)
          return verr('parse', `неизвестная операция «${ast.op}»`);
      }
    }
  }
}
