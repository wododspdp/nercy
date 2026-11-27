/**
 * UNITS AND DIMENSIONS of variables (contract: ./types.ts).
 *
 * Canonical units: time is the HOUR, money is «деньги» (currency is not a unit, the rate is a variable),
 * pieces are «шт», people are «чел». Value in a unit × scale = value in the canonical unit.
 *
 * Unit grammar (whitespace is ignored):
 *   unit   := term (('/' | '·' | '*') term)*      — left to right, as in arithmetic:
 *                                                   "a/b·c" = (a/b)·c; for "a/(b·c)" use parentheses
 *   term   := atom ('^' int)?
 *   atom   := a name from ATOMS | '1' | '(' unit ')'
 *
 * Month = year / 12 = 730 h, year = 365 days. Working time is not a unit
 * conversion but a system variable (working hours per month by the schedule).
 * Year = 8760 h = 365·24. Week = 168 h. Day = 24 h.
 */
import type { BaseDim, Dims, Unit, VarError } from './types.js';

const EPS = 1e-9;
const BASES: readonly BaseDim[] = ['T', 'M', 'N', 'P', 'W'];

interface Atom {
  dims: Dims;
  scale: number;
}

/** Atom dictionary. Prototype-less, so "constructor"/"__proto__" are not atoms. */
const ATOMS: Record<string, Atom> = Object.assign(Object.create(null) as Record<string, Atom>, {
  // time, canonical unit is the hour
  ч: { dims: { T: 1 }, scale: 1 },
  час: { dims: { T: 1 }, scale: 1 },
  мин: { dims: { T: 1 }, scale: 1 / 60 },
  с: { dims: { T: 1 }, scale: 1 / 3600 },
  сек: { dims: { T: 1 }, scale: 1 / 3600 },
  день: { dims: { T: 1 }, scale: 24 },
  дн: { dims: { T: 1 }, scale: 24 },
  нед: { dims: { T: 1 }, scale: 168 },
  /** month = year / 12 ≈ 30.42 days = 730 h; year = 365 days: 100 ₾/month = 1200 ₾/year */
  мес: { dims: { T: 1 }, scale: (365 * 24) / 12 },
  год: { dims: { T: 1 }, scale: 365 * 24 },
  // money, canonical unit is «деньги»
  деньги: { dims: { M: 1 }, scale: 1 },
  // pieces / events
  шт: { dims: { N: 1 }, scale: 1 },
  /** an event ("once per hour"): the same dimension as pieces */
  раз: { dims: { N: 1 }, scale: 1 },
  // people
  /** performers: people or service places */
  чел: { dims: { P: 1 }, scale: 1 },
  исп: { dims: { P: 1 }, scale: 1 },
  исполнитель: { dims: { P: 1 }, scale: 1 },
  место: { dims: { P: 1 }, scale: 1 },
  // mass, canonical unit is kg: «кг/шт», «₾/т» are legitimate compound units.
  // «г» is NOT an atom: many people write «г» for year («год»), and «деньги/г» would silently become
  // ×1000 per gram; «г» is a loud error offering the choice between year («год») and gram («грамм»)
  кг: { dims: { W: 1 }, scale: 1 },
  грамм: { dims: { W: 1 }, scale: 0.001 },
  т: { dims: { W: 1 }, scale: 1000 },
  // dimensionless
  доля: { dims: {}, scale: 1 },
  /** percent is a DISPLAY FORMAT of a share: stored as 0.2, shown as "20 %" */
  '%': { dims: {}, scale: 1 },
});

function err(code: VarError['code'], message: string): VarError {
  return { code, message };
}

export function isVarError(x: unknown): x is VarError {
  return typeof x === 'object' && x !== null && 'code' in x && 'message' in x && !('dims' in x);
}

/* ── operations on dimensions ─────────────────────────────────────────── */

/** Removes zeros and floating-point jitter (0.5+0.5 = 1, not 0.9999999). */
function norm(d: Dims): Dims {
  const out: Dims = {};
  for (const b of BASES) {
    const v = d[b] ?? 0;
    if (Math.abs(v) < EPS) continue;
    const r = Math.round(v);
    out[b] = Math.abs(v - r) < EPS ? r : v;
  }
  return out;
}

export function sameDims(a: Dims, b: Dims): boolean {
  for (const k of BASES) if (Math.abs((a[k] ?? 0) - (b[k] ?? 0)) > EPS) return false;
  return true;
}

export function mulDims(a: Dims, b: Dims): Dims {
  const out: Dims = {};
  for (const k of BASES) out[k] = (a[k] ?? 0) + (b[k] ?? 0);
  return norm(out);
}

export function divDims(a: Dims, b: Dims): Dims {
  const out: Dims = {};
  for (const k of BASES) out[k] = (a[k] ?? 0) - (b[k] ?? 0);
  return norm(out);
}

export function powDims(a: Dims, k: number): Dims {
  const out: Dims = {};
  for (const b of BASES) out[b] = (a[b] ?? 0) * k;
  return norm(out);
}

export function isDimensionless(d: Dims): boolean {
  return sameDims(d, {});
}

const BASE_WORD: Record<BaseDim, string> = { T: 'время', M: 'деньги', N: 'штуки', P: 'люди', W: 'масса' };

function fmtPow(k: number): string {
  if (k === 1) return '';
  return '^' + (Number.isInteger(k) ? String(k) : String(Number(k.toFixed(6))));
}

/** Human-readable dimension: «время», «деньги/время», «штуки/время», «время·люди», «1/время». */
export function formatDims(d: Dims): string {
  const n = norm(d);
  const num: string[] = [];
  const den: string[] = [];
  for (const b of BASES) {
    const k = n[b];
    if (k === undefined) continue;
    if (k > 0) num.push(BASE_WORD[b] + fmtPow(k));
    else den.push(BASE_WORD[b] + fmtPow(-k));
  }
  if (num.length === 0 && den.length === 0) return 'безразмерно';
  const top = num.length ? num.join('·') : '1';
  return den.length ? `${top}/${den.join('·')}` : top;
}

/**
 * Dimension name per the spec (seven dimensions): time, money, pieces, people, share,
 * frequency (pieces/time or 1/time), rate (money/time). Otherwise the formula.
 */
export function dimensionName(d: Dims): string {
  const n = norm(d);
  if (sameDims(n, {})) return 'доля';
  if (sameDims(n, { T: 1 })) return 'время';
  if (sameDims(n, { M: 1 })) return 'деньги';
  if (sameDims(n, { N: 1 })) return 'штуки';
  if (sameDims(n, { P: 1 })) return 'исполнители';
  // two frequencies are different dimensions: "pieces/time" and "1/time" cannot be added,
  // and the error message must name them differently
  if (sameDims(n, { N: 1, T: -1 })) return 'частота (шт/время)';
  if (sameDims(n, { T: -1 })) return 'частота (1/время)';
  if (sameDims(n, { M: 1, T: -1 })) return 'ставка';
  return formatDims(n);
}

/** Frequency: pieces/time or 1/time. */
export function isFrequency(d: Dims): boolean {
  return sameDims(d, { N: 1, T: -1 }) || sameDims(d, { T: -1 });
}

/* ── unit parsing ─────────────────────────────────────────────────────── */

const MAX_UNIT_LEN = 200;
const MAX_UNIT_DEPTH = 16;

class UnitParser {
  private i = 0;
  private depth = 0;
  constructor(private readonly s: string) {}

  fail(msg: string): never {
    throw err('parse', `единица «${this.s}»: ${msg} (позиция ${this.i + 1})`);
  }

  parse(): Atom {
    const u = this.unit();
    if (this.i < this.s.length) this.fail(`лишний символ «${this.s[this.i]}»`);
    return u;
  }

  private unit(): Atom {
    let acc = this.term();
    while (this.i < this.s.length) {
      const c = this.s[this.i]!;
      if (c === '/') {
        this.i++;
        const t = this.term();
        acc = { dims: divDims(acc.dims, t.dims), scale: acc.scale / t.scale };
      } else if (c === '·' || c === '*' || c === '×') {
        this.i++;
        const t = this.term();
        acc = { dims: mulDims(acc.dims, t.dims), scale: acc.scale * t.scale };
      } else break;
    }
    return acc;
  }

  private term(): Atom {
    const a = this.atom();
    if (this.s[this.i] === '^') {
      this.i++;
      const m = /^-?\d+/.exec(this.s.slice(this.i));
      if (!m) this.fail('после «^» нужна целая степень');
      this.i += m[0].length;
      const k = Number(m[0]);
      return { dims: powDims(a.dims, k), scale: Math.pow(a.scale, k) };
    }
    return a;
  }

  private atom(): Atom {
    const c = this.s[this.i];
    if (c === undefined) this.fail('единица оборвалась');
    if (c === '(') {
      if (++this.depth > MAX_UNIT_DEPTH) this.fail('слишком глубокие скобки');
      this.i++;
      const u = this.unit();
      if (this.s[this.i] !== ')') this.fail('нет закрывающей скобки');
      this.i++;
      this.depth--;
      return u;
    }
    if (c === '1') {
      this.i++;
      return { dims: {}, scale: 1 };
    }
    const m = /^[a-zA-Zа-яА-ЯёЁ_]+/.exec(this.s.slice(this.i));
    if (!m) this.fail(`неожиданный символ «${c}»`);
    const name = m[0].toLowerCase();
    const a = Object.prototype.hasOwnProperty.call(ATOMS, name) ? ATOMS[name] : undefined;
    // «г» is never guessed: a loud error with a choice
    if (name === 'г') {
      throw err('parse', `единица «${this.s}»: «г» — год или грамм? Напиши «год» или «грамм»`);
    }
    if (!a) {
      throw err(
        'parse',
        `единица «${this.s}»: неизвестно «${m[0]}» (позиция ${this.i + 1}); ` +
          `известны: ${Object.keys(ATOMS).join(', ')}`,
      );
    }
    this.i += m[0].length;
    return a;
  }
}

/** Parses a unit: «шт/ч», «деньги/мес», «ч·чел», «1/ч», «%», «доля». */
export function parseUnit(text: string): Unit | VarError {
  if (typeof text !== 'string') return err('parse', 'единица должна быть строкой');
  if (text.length > MAX_UNIT_LEN) return err('parse', `единица длиннее ${MAX_UNIT_LEN} символов`);
  // whitespace of any kind (including non-breaking) is ignored
  const s = text.replace(/\s+/g, '');
  if (s === '') return err('parse', 'пустая единица (для безразмерной пиши «1» или «доля»)');
  // "%" only on its own: a share that the screen shows ×100
  if (s === '%') return { text, dims: {}, scale: ATOMS['%']!.scale };
  // «п.п.» is a percentage point: 5[п.п.] = 0.05 of a share (adding to a share in points)
  if (s === 'п.п.' || s === 'пп') return { text, dims: {}, scale: 0.01 };
  // «%/мес» is a rate: the hint stays in the SAME period. A generic "1/год" hint for "5 %/мес" would lead
  // to 0.05[1/год], 12 times less
  if (s.includes('%')) {
    const rate = /^%\/(.+)$/.exec(s);
    const per = rate !== null ? rate[1]! : undefined;
    const perUnit = per !== undefined && !per.includes('%') ? parseUnit(`1/${per}`) : undefined;
    // a rate is only "% per time" («%/мес»); «%/шт» is not a rate, a "1/шт" hint would make no sense
    if (per !== undefined && perUnit !== undefined && !isVarError(perUnit) && sameDims(perUnit.dims, { T: -1 })) {
      return err('parse', `единица «${text}»: «%» — только вся единица целиком; ставку храни в долях за тот же период — единица «1/${per}», 5 % → 0.05`);
    }
    return err('parse', `единица «${text}»: «%» — только вся единица целиком (формат показа доли); долю вынеси в отдельную переменную с единицей «%»`);
  }
  try {
    const a = new UnitParser(s).parse();
    if (!Number.isFinite(a.scale) || a.scale <= 0) return err('parse', `единица «${text}»: вырожденный множитель`);
    return { text, dims: norm(a.dims), scale: a.scale };
  } catch (e) {
    if (isVarError(e)) return e;
    throw e;
  }
}

/**
 * A binary-arithmetic tail is not a value: "lm / 1[шт/мес]" with lm = 1000 goes through the canonical
 * unit (÷730) and comes out as 999.9999999999999, and floor silently gave 999;
 * "0.7 + 0.2 + 0.1" = 0.9999999999999999; "round(1.005, 2)": 1.005·100 = 100.49999999999999.
 * The tail is removed ONLY at a rounding edge: a number closer than the tolerance to a multiple of
 * `step` (1 = an integer for floor/ceil, 0.5 = ".5" for round) is treated as that multiple.
 *   tolerance = max(min(64·ε·|x|, ½ unit of the 15th significant digit of x), 1024·ε)
 * The relative part is a few ulp of the number but no coarser than the 15th digit: an honest value of
 * up to 15 significant digits is not snapped (floor(599999999.999999), ceil(9000000000000.125)). An
 * earlier "fraction of the step" bound became smaller than one ulp for |x| > ~2e9 and brought back tails
 * and ".5" (round(711792.43335, 4)); with no bound the tolerance grew with the number. The absolute floor
 * ~2e-13 covers the cancellation tail of "999.9999999999999 − 1000" (result near zero, error from a thousand).
 * The formula was checked on 109,500 cases with the exact answer known from the decimal representation.
 * Intermediate "*", "/" are left alone: 15 digits at every step broke floor in 175 of 2200 cases.
 * COST (stated honestly): for |x| < ~100 a number closer than ~2e-13 to a multiple is treated as the
 * multiple: floor(99.9999999999999) = 100, floor(-2.0000000000001) = −2, ceil(1e-13) = 0; for money and
 * hours this is noise. Input longer than 15 significant digits is outside the contract
 * (round(1.0000000000000002, 15) = 1.000000000000001). The cancellation tail of large terms is NOT removed
 * ("ceil(449.06 + 5901.39 − 6314.45)" = 37): the error is set by the terms while the tolerance sees only
 * the result; the cure is carrying an error estimate along with the value.
 */
const EDGE_REL = 64 * Number.EPSILON;
const EDGE_ABS = 1024 * Number.EPSILON;
export function edgeSnap(x: number, step: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const n = Math.round(x / step) * step;
  const digit15 = 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(x))) - 14);
  const tol = Math.max(Math.min(EDGE_REL * Math.abs(x), digit15), EDGE_ABS);
  return Math.abs(x - n) <= tol ? n : x;
}

/**
 * Default precision in the declared unit, ONLY for inferring the step before rounding (input is not
 * touched: 0.0045 ₾ per piece would silently become 0): a money amount is rounded to
 * hundredths, pieces are integers, "%" is hundredths of a percent. A wrong default
 * will not replace the number: only noise within 256 ulp of the terms is snapped (evaluate).
 */
export function defaultPrecision(u: Unit): number | undefined {
  if (u.text.replace(/\s+/g, '') === '%') return 0.0001;
  if (sameDims(u.dims, { M: 1 })) return 0.01;
  if (sameDims(u.dims, { N: 1 })) return 1;
  return undefined;
}

/**
 * Snap x to the grid of `step`: the nearest multiple. When 1/step is an integer, divide by it instead
 * of multiplying by step: 3600 / 100 = 36 exactly, 3600 · 0.01 not always.
 */
/**
 * Half rounds AWAY FROM ZERO (commercial practice): 0.005 → 0.01 and
 * −0.005 → −0.01. `Math.round` sent the half toward +∞ (−0.01 / 2 gave 0), so f(−x) ≠ −f(x).
 */
export function roundHalfAway(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

export function toGrid(x: number, step: number): number {
  // "2.05 / 0.1" = 20.499999999999996: without removing the ".5" tail, 2.05 at precision 0.1 became 2.0
  const n = roundHalfAway(edgeSnap(x / step, 0.5));
  const inv = 1 / step;
  const ri = Math.round(inv);
  const q = ri >= 1 && Math.abs(inv - ri) <= 1e-9 * inv ? n / ri : n * step;
  return q === 0 ? 0 : q;
}

/** Converts a value between units of the same dimension. */
export function convert(value: number, from: Unit, to: Unit): number | VarError {
  if (!sameDims(from.dims, to.dims)) {
    return err(
      'unit-mismatch',
      `нельзя перевести «${from.text}» (${dimensionName(from.dims)}) в «${to.text}» (${dimensionName(to.dims)})`,
    );
  }
  return (value * from.scale) / to.scale;
}

/** Unit text for a hint: canonical atoms of the dimension («деньги/ч», «шт/ч/исп»). */
export function unitTextOf(d: Dims): string {
  const names: Record<string, string> = { T: 'ч', M: 'деньги', N: 'шт', P: 'исп', W: 'кг' };
  const num: string[] = [];
  const den: string[] = [];
  for (const b of ['M', 'N', 'W', 'P', 'T'] as const) {
    const k = d[b] ?? 0;
    if (k === 0) continue;
    const t = Math.abs(k) === 1 ? names[b]! : `${names[b]}^${Math.abs(k)}`;
    (k > 0 ? num : den).push(t);
  }
  if (num.length === 0 && den.length === 0) return 'доля';
  return `${num.length > 0 ? num.join('·') : '1'}${den.length > 0 ? `/${den.join('/')}` : ''}`;
}
