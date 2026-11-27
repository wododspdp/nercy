/**
 * BUILT-IN formula FUNCTIONS: a WHITELIST. Anything not listed here cannot be
 * called from a formula (the parser answers 'unknown-fn').
 *
 * Every function has a unit signature (`unit`) and an evaluation (`call`).
 * Values arrive in CANONICAL units (hour, money, piece, person).
 *
 * Queues: λ and μ are frequencies (pieces/time or 1/time); "pieces" in a frequency is a count
 * of events, so the wait Wq is pure TIME, not "time/piece".
 * The number of servers c is dimensionless or in people.
 *
 * Source (`source`):
 *   'math'           — Math.*;
 *   '@ops/analytic'  — a wrapper around a packages/analytic function (the project's reference formulas);
 *   'local'          — analytic has no suitable function (the reason is in doc).
 */
import { erlangC, estimateCv, kingmanWq, kingmanWqMultiServer, little, mmc } from '@ops/analytic';
import type { Dims, VarError } from './types.js';
import { decAdd } from './decimal.js';
import { dimensionName, divDims, edgeSnap as snap, isDimensionless, isFrequency, mulDims, powDims, roundHalfAway, sameDims } from './units.js';

export type Arity = number | [number, number] | 'var';

export interface BuiltinDef {
  arity: Arity;
  /** dimension of the result from the argument dimensions; consts are the values of constant arguments (for powers) */
  unit: (args: Dims[], consts?: (number | undefined)[]) => Dims | VarError;
  /** an aggregate receives an array of values over a set relation; the others receive numbers */
  call: (args: (number | number[])[]) => number | VarError;
  doc: string;
  source: 'math' | '@ops/analytic' | 'local';
  /** aggregate: the only argument is a PATH; values over all targets of the relation */
  aggregate?: boolean;
  /** all arguments share one dimension (a literal 0 adapts to the others) */
  sameArgs?: boolean;
  /** rounding: a dimensional argument is an error with a hint in the argument's unit (built by expr.ts) */
  rounder?: boolean;
  /**
   * a discontinuous operation on a DIMENSIONAL argument (mod): the tail of the first argument is
   * snapped to its inferred precision, as for floor/ceil, but a dimension is not forbidden
   */
  snapsArg?: boolean;
}

const D0: Dims = {};
const TIME: Dims = { T: 1 };

function uerr(message: string): VarError {
  return { code: 'unit-mismatch', message };
}
function derr(message: string): VarError {
  return { code: 'domain', message };
}

function num(a: number | number[] | undefined): number {
  return typeof a === 'number' ? a : NaN;
}
function arr(a: number | number[] | undefined): number[] {
  return Array.isArray(a) ? a : typeof a === 'number' ? [a] : [];
}

/** Wrapper: analytic throws Error on invalid inputs → 'domain'. */
function guard(name: string, f: () => number): number | VarError {
  try {
    const v = f();
    if (!Number.isFinite(v)) return derr(`${name}: результат не число (${v})`);
    return v;
  } catch (e) {
    return derr(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/* ── unit rules ───────────────────────────────────────────────────────── */

function allSame(name: string) {
  return (args: Dims[]): Dims | VarError => {
    const first = args[0] ?? D0;
    for (let i = 1; i < args.length; i++) {
      if (!sameDims(first, args[i]!)) {
        return uerr(
          `${name}: аргументы разных измерений — 1-й «${dimensionName(first)}», ${i + 1}-й «${dimensionName(args[i]!)}»`,
        );
      }
    }
    return first;
  };
}

function dimless(name: string) {
  return (args: Dims[]): Dims | VarError => {
    for (let i = 0; i < args.length; i++) {
      if (!isDimensionless(args[i]!)) {
        return uerr(`${name}: аргумент ${i + 1} должен быть безразмерным, а он «${dimensionName(args[i]!)}»`);
      }
    }
    return D0;
  };
}

type Kind = 'dimless' | 'time' | 'freq' | 'servers';
const KIND_WORD: Record<Kind, string> = {
  dimless: 'безразмерное',
  time: 'время',
  freq: 'частота (шт/время или 1/время)',
  servers: 'число исполнителей (исп — люди или места обслуживания; или безразмерное)',
};
function fits(k: Kind, d: Dims): boolean {
  switch (k) {
    case 'dimless':
      return isDimensionless(d);
    case 'time':
      return sameDims(d, TIME);
    case 'freq':
      return isFrequency(d);
    case 'servers':
      return isDimensionless(d) || sameDims(d, { P: 1 });
  }
}

/** Fixed signature: argument kinds → result. `sameFreq`: all frequencies share one dimension. */
function fixed(name: string, kinds: Kind[], result: Dims | ((a: Dims[]) => Dims)) {
  return (args: Dims[]): Dims | VarError => {
    let freq: Dims | undefined;
    for (let i = 0; i < kinds.length; i++) {
      const k = kinds[i]!;
      const d = args[i] ?? D0;
      if (!fits(k, d)) {
        return uerr(`${name}: аргумент ${i + 1} — ожидается ${KIND_WORD[k]}, а он «${dimensionName(d)}»`);
      }
      if (k === 'freq') {
        if (freq && !sameDims(freq, d)) {
          return uerr(`${name}: частоты разных измерений — «${dimensionName(freq)}» и «${dimensionName(d)}»`);
        }
        freq = d;
      }
    }
    return typeof result === 'function' ? result(args) : result;
  };
}

/* The tail at a rounding edge is removed by `edgeSnap` (units.ts); the rationale and the cost are there. */

/** −0 → 0: "ceil(-0.3)" and "round(-0.004, 2)" gave −0 (shown as "-0" under another format). */
function noNegZero(x: number): number {
  return x === 0 ? 0 : x;
}

/**
 * Only dimensionless values can be rounded: "round(t)" on time would silently round hours
 * where the user thinks in minutes. This way it is loud.
 */
function rounderUnit(name: string, d: Dims): Dims | VarError {
  if (!isDimensionless(d)) {
    // The exact hint in the argument's unit is built by expr.ts (the rounder flag). This is a fallback
    // text without a ready formula: a placeholder "x" collided with a real variable x, and the canonical
    // hour gave 0 instead of 20 for minutes
    return uerr(`${name}: округляется только безразмерное, а аргумент — ${dimensionName(d)}; раздели на единицу («… / 1[единица]»), округли и умножь обратно`);
  }
  return d;
}

/**
 * erlang_c(a, c): the load a = λ/μ and the number of performers c have the same kind.
 * With μ in pieces/h/performer the load comes out in performers ("erlang_c(lam/mu, c)" with c in
 * performers is legitimate); with μ in pieces/h both are dimensionless. The ratio a/c is checked.
 */
function erlangUnit(args: Dims[]): Dims | VarError {
  const [a, c] = [args[0] ?? D0, args[1] ?? D0];
  if (!fits('servers', c)) return uerr(`erlang_c: аргумент 2 — ожидается ${KIND_WORD.servers}, а он «${dimensionName(c)}»`);
  if (!isDimensionless(divDims(a, c))) {
    return uerr(`erlang_c: нагрузка a = λ/μ («${dimensionName(a)}») и c («${dimensionName(c)}») должны быть одного вида — оба в исполнителях или оба безразмерные`);
  }
  return D0;
}

/**
 * The utilization ρ = λ/(c·μ) must come out dimensionless: c is in
 * performers (people or service places), μ in pieces/h per performer, λ in
 * pieces/h. Or c is dimensionless and μ is a plain frequency. The ratio itself is checked.
 */
function loadCheck(name: string, lam: Dims, c: Dims, mu: Dims): VarError | null {
  if (!isFrequency(lam)) return uerr(`${name}: λ — ожидается частота (шт/время), а она «${dimensionName(lam)}»`);
  const rho = divDims(lam, mulDims(c, mu));
  if (!isDimensionless(rho)) {
    return uerr(`${name}: λ/(c·μ) должно быть безразмерным, а выходит «${dimensionName(rho)}» — c в исполнителях, μ в шт/ч на исполнителя`);
  }
  return null;
}

/* ── whitelist ────────────────────────────────────────────────────────── */

const math1 = (name: string, f: (x: number) => number, doc: string): BuiltinDef => ({
  arity: 1,
  unit: dimless(name),
  call: (a) => f(num(a[0])),
  doc,
  source: 'math',
});

/**
 * The whitelist. A prototype-less object: `BUILTINS['constructor']` is undefined,
 * but the name check still goes through hasOwn (see lookupBuiltin).
 */
export const BUILTINS: Record<string, BuiltinDef> = Object.assign(Object.create(null) as Record<string, BuiltinDef>, {
  /* math */
  min: {
    arity: 'var',
    sameArgs: true,
    unit: allSame('min'),
    call: (a) => Math.min(...a.map(num)),
    doc: 'min(a, b, …) — наименьшее; аргументы одного измерения',
    source: 'math',
  },
  max: {
    arity: 'var',
    sameArgs: true,
    unit: allSame('max'),
    call: (a) => Math.max(...a.map(num)),
    doc: 'max(a, b, …) — наибольшее; аргументы одного измерения',
    source: 'math',
  },
  abs: { arity: 1, unit: (a) => a[0] ?? D0, call: (a) => Math.abs(num(a[0])), doc: 'abs(x) — модуль', source: 'math' },
  sqrt: {
    arity: 1,
    unit: (a) => powDims(a[0] ?? D0, 0.5),
    call: (a) => Math.sqrt(num(a[0])),
    doc: 'sqrt(x) — корень; степени измерения делятся пополам (sqrt(ч^2) = ч)',
    source: 'math',
  },
  exp: math1('exp', Math.exp, 'exp(x) — экспонента; только безразмерное'),
  ln: math1('ln', Math.log, 'ln(x) — натуральный логарифм; только безразмерное'),
  log10: math1('log10', Math.log10, 'log10(x) — десятичный логарифм; только безразмерное'),
  pow: {
    arity: 2,
    unit: (a, consts) => {
      const base = a[0] ?? D0;
      const ex = a[1] ?? D0;
      if (!isDimensionless(ex)) return uerr(`pow: показатель должен быть безразмерным, а он «${dimensionName(ex)}»`);
      if (isDimensionless(base)) return D0;
      const k = consts?.[1];
      if (k === undefined) return uerr('pow: у размерного основания показатель должен быть числом-константой');
      return powDims(base, k);
    },
    call: (a) => Math.pow(num(a[0]), num(a[1])),
    doc: 'pow(x, k) — степень; как x^k',
    source: 'math',
  },
  round: {
    arity: [1, 2],
    rounder: true,
    unit: (a) => {
      if (a[1] && !isDimensionless(a[1])) return uerr('round: число знаков должно быть безразмерным');
      return rounderUnit('round', a[0] ?? D0);
    },
    call: (a) => {
      const x = num(a[0]);
      const k = a.length > 1 ? num(a[1]) : 0;
      if (!Number.isInteger(k) || k < -15 || k > 15) return derr(`round: число знаков — целое от −15 до 15, а не ${k}`);
      const f = Math.pow(10, k);
      // half rounds away from zero: round(-2.5) = -3, just as round(2.5) = 3
      return noNegZero(roundHalfAway(snap(x * f, 0.5)) / f);
    },
    doc: 'round(x[, знаков]) — округление БЕЗРАЗМЕРНОГО: время — round(t / 1[мин]) * 1[мин]',
    source: 'math',
  },
  floor: { arity: 1, rounder: true, unit: (a) => rounderUnit('floor', a[0] ?? D0), call: (a) => noNegZero(Math.floor(snap(num(a[0]), 1))), doc: 'floor(x) — вниз, безразмерное', source: 'math' },
  ceil: { arity: 1, rounder: true, unit: (a) => rounderUnit('ceil', a[0] ?? D0), call: (a) => noNegZero(Math.ceil(snap(num(a[0]), 1))), doc: 'ceil(x) — вверх, безразмерное', source: 'math' },
  mod: {
    arity: 2,
    sameArgs: true,
    snapsArg: true,
    unit: allSame('mod'),
    call: (a) => {
      const [x, y] = [num(a[0]), num(a[1])];
      if (y === 0) return derr('mod: деление на ноль');
      // mod is a discontinuous operation, like floor: the tail of the quotient is removed at an integer
      // edge, otherwise mod(k − k3, 1[₾/мес]) for an integer difference gave ≈1 instead of 0 in 153 of 300 cases.
      // The edge is STRICT (≤ 8 ulp of the quotient: the noise of a few operations), not the "15th significant
      // digit" of edgeSnap: that one, like 64 ulp, zeroed
      // mod(1e15 + 3, 7). The remainder noise scales with |x| (mod(0.001, 1e12) = 0.001, not 0); the result is in [0, y)
      const q = x / y;
      const n = Math.round(q);
      const fq = Math.abs(q - n) <= 8 * Number.EPSILON * Math.abs(q) ? n : Math.floor(q);
      let r = x - y * fq;
      if (Math.abs(r) <= 4 * Number.EPSILON * Math.abs(x)) r = 0; // a few ulp(x): 64 zeroed the remainder 2 at x = 1e15
      if (y > 0 ? r < 0 || r >= y : r > 0 || r <= y) r = x - y * Math.floor(q); // the tail pushed it outside [0, y)
      if (y > 0 ? r < 0 || r >= y : r > 0 || r <= y) r = 0;
      return noNegZero(r);
    },
    doc: 'mod(a, b) — остаток от деления (единственный способ: «%» в формуле — это процент)',
    source: 'math',
  },
  clamp: {
    arity: 3,
    sameArgs: true,
    unit: allSame('clamp'),
    call: (a) => {
      const [x, lo, hi] = [num(a[0]), num(a[1]), num(a[2])];
      if (lo > hi) return derr(`clamp: нижняя граница ${lo} больше верхней ${hi}`);
      return Math.min(hi, Math.max(lo, x));
    },
    doc: 'clamp(x, lo, hi) — зажать в [lo, hi]; одно измерение',
    source: 'math',
  },

  /* aggregates over a set relation: the argument is a path, values over all targets */
  sum: {
    arity: 1,
    aggregate: true,
    unit: (a) => a[0] ?? D0,
    // a sum over a relation uses decimal alignment, like "+" in a formula (decimal.ts)
    call: (a) => arr(a[0]).reduce((s, x) => decAdd(s, x), 0),
    doc: 'sum(связь.переменная) — сумма по всем целям связи (пусто → 0)',
    source: 'local',
  },
  avg: {
    arity: 1,
    aggregate: true,
    unit: (a) => a[0] ?? D0,
    call: (a) => {
      const xs = arr(a[0]);
      if (xs.length === 0) return derr('avg: у связи нет целей — среднее не определено');
      // the sum is exact (as in sum), the division is left as is: a quotient has no finite decimal form
      return xs.reduce((s, x) => decAdd(s, x), 0) / xs.length;
    },
    doc: 'avg(связь.переменная) — среднее по целям связи (сумма — точно, как sum)',
    source: 'local',
  },
  count: {
    arity: 1,
    aggregate: true,
    unit: () => D0,
    call: (a) => arr(a[0]).length,
    doc: 'count(связь.переменная) — число целей связи',
    source: 'local',
  },
  cv_of: {
    arity: 1,
    aggregate: true,
    unit: () => D0,
    call: (a) => {
      const xs = arr(a[0]);
      if (xs.length < 2) return derr('cv_of: для CV нужно минимум 2 значения');
      return guard('cv_of', () => estimateCv(xs));
    },
    doc: 'cv_of(связь.переменная) — выборочный CV = s/x̄ по целям связи (stats.estimateCv)',
    source: '@ops/analytic',
  },

  /* queueing theory and flow */
  little: {
    arity: 2,
    unit: fixed('little', ['freq', 'time'], (a) => mulDims(a[0]!, a[1]!)),
    call: (a) => guard('little', () => little(num(a[0]), num(a[1]))),
    doc: 'little(λ, W) — закон Литтла L = λ·W (queues.little)',
    source: '@ops/analytic',
  },
  utilization: {
    arity: [2, 3],
    unit: (a) => loadCheck('utilization', a[0] ?? D0, a[2] ?? D0, a[1] ?? D0) ?? D0,
    call: (a) => {
      const [lambda, mu] = [num(a[0]), num(a[1])];
      const c = a.length > 2 ? num(a[2]) : 1;
      if (!(mu > 0) || !(c > 0)) return derr(`utilization: μ и c должны быть > 0 (μ=${mu}, c=${c})`);
      if (lambda < 0) return derr(`utilization: λ не может быть отрицательной (${lambda})`);
      return lambda / (c * mu);
    },
    doc:
      'utilization(λ, μ[, c]) — загрузка ρ = λ/(c·μ). Локально: analytic.processUtilization БРОСАЕТ при ρ ≥ 1, ' +
      'а перегрузка — ровно то, что модель должна показать красной зоной',
    source: 'local',
  },
  kingman_wq: {
    arity: 4,
    unit: fixed('kingman_wq', ['dimless', 'dimless', 'dimless', 'time'], TIME),
    call: (a) => guard('kingman_wq', () => kingmanWq(num(a[0]), num(a[1]), num(a[2]), num(a[3]))),
    doc: 'kingman_wq(ρ, Ca², Cs², τ) — ожидание G/G/1 по Кингману (queues.kingmanWq)',
    source: '@ops/analytic',
  },
  kingman_wq_c: {
    arity: 5,
    unit: fixed('kingman_wq_c', ['dimless', 'dimless', 'dimless', 'time', 'servers'], TIME),
    call: (a) =>
      guard('kingman_wq_c', () => kingmanWqMultiServer(num(a[0]), num(a[1]), num(a[2]), num(a[3]), num(a[4]))),
    doc: 'kingman_wq_c(ρ, Ca², Cs², τ, c) — G/G/c, Sakasegawa (queues.kingmanWqMultiServer)',
    source: '@ops/analytic',
  },
  erlang_c: {
    arity: 2,
    unit: erlangUnit,
    call: (a) => guard('erlang_c', () => erlangC(num(a[0]), num(a[1]))),
    doc: 'erlang_c(a, c) — вероятность ожидания M/M/c, a = λ/μ в эрлангах, c целое (queues.erlangC)',
    source: '@ops/analytic',
  },
  mmc_wq: {
    arity: 3,
    unit: (a) => loadCheck('mmc_wq', a[0] ?? D0, a[2] ?? D0, a[1] ?? D0) ?? TIME,
    call: (a) => guard('mmc_wq', () => mmc(num(a[0]), num(a[1]), num(a[2])).Wq),
    doc: 'mmc_wq(λ, μ, c) — среднее ожидание в очереди M/M/c (queues.mmc(...).Wq)',
    source: '@ops/analytic',
  },
  flow_efficiency: {
    arity: 2,
    unit: fixed('flow_efficiency', ['time', 'time'], D0),
    call: (a) => {
      const [work, lead] = [num(a[0]), num(a[1])];
      if (!(lead > 0)) return derr(`flow_efficiency: время прохождения должно быть > 0 (${lead})`);
      return work / lead;
    },
    doc: 'flow_efficiency(время_работы, время_прохождения) — эффективность потока. Нет в analytic',
    source: 'local',
  },
  cv: {
    arity: 2,
    unit: (a) => {
      const r = allSame('cv')(a);
      return 'code' in r ? r : D0;
    },
    call: (a) => {
      const [sd, m] = [num(a[0]), num(a[1])];
      if (m === 0) return derr('cv: среднее равно нулю');
      return sd / m;
    },
    doc: 'cv(σ, среднее) — коэффициент вариации σ/среднее. Нет в analytic (там estimateCv по выборке → cv_of)',
    source: 'local',
  },
  backlog_clear_time: {
    arity: 4,
    unit: (a) => {
      if (!sameDims(a[1] ?? D0, TIME)) return uerr(`backlog_clear_time: простой — ожидается время, а он «${dimensionName(a[1] ?? D0)}»`);
      return loadCheck('backlog_clear_time', a[0] ?? D0, a[2] ?? D0, a[3] ?? D0) ?? TIME;
    },
    call: (a) => {
      const [lambda, down, c, mu] = [num(a[0]), num(a[1]), num(a[2]), num(a[3])];
      const spare = c * mu - lambda;
      if (!(spare > 0)) return derr(`backlog_clear_time: запаса мощности нет (c·μ − λ = ${spare}) — завал не разгребётся`);
      return (lambda * down) / spare;
    },
    doc: 'backlog_clear_time(λ, простой, c, μ) = λ·простой/(c·μ − λ) — время разгребания завала. Нет в analytic',
    source: 'local',
  },
} satisfies Record<string, BuiltinDef>);

/** Looks up the whitelist by OWN keys only (not the prototype). */
export function lookupBuiltin(name: string, fns: Record<string, BuiltinDef> = BUILTINS): BuiltinDef | undefined {
  return Object.prototype.hasOwnProperty.call(fns, name) ? fns[name] : undefined;
}

export function arityOk(arity: Arity, n: number): boolean {
  if (arity === 'var') return n >= 1;
  if (typeof arity === 'number') return n === arity;
  return n >= arity[0] && n <= arity[1];
}

export function arityText(arity: Arity): string {
  if (arity === 'var') return '1 и больше';
  if (typeof arity === 'number') return String(arity);
  return `от ${arity[0]} до ${arity[1]}`;
}

