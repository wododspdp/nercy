/**
 * Rollout and payback as a range. The rollout price is a property of the TRANSITION from "As is" to a variant, so it lives
 * with the variant (not in the network): items "name · from · to", the total is a range. Payback comes from the profit difference with the base
 * (the comparison interval, already corrected for multiplicity) and the price range:
 *   best case = min price ÷ max gain; worst = max price ÷ min gain.
 * If the gain interval covers zero, the worst case is "does not pay back", not a number. Numbers come only from deterministic code.
 */

import { timeUnit } from './system-headline.js';

export interface RolloutLine {
  label: string;
  lo: number;
  hi: number;
}

export interface Range { lo: number; hi: number }

/** Parse an input row. An empty "to" is a point (= "from"). A refusal is in words, with no silent substitution. */
export function parseRolloutLine(label: string, loText: string, hiText: string): { line: RolloutLine } | { error: string } {
  const name = label.trim();
  if (name === '') return { error: 'назови статью (обучение, доработка CRM, найм…)' };
  // only ordinary notation of an amount — "0x10", "1e9", "-0" do not silently become numbers
  const clean = (t: string): string => t.trim().replace(/\s/g, '').replace(',', '.');
  const num = (t: string): number => (/^\d+(\.\d+)?$/.test(clean(t)) ? Number(clean(t)) : NaN);
  if (loText.trim() === '') return { error: 'укажи сумму «от»' };
  if (clean(loText).startsWith('-') || clean(hiText).startsWith('-')) return { error: 'сумма ≥ 0' };
  const lo = num(loText);
  const hi = hiText.trim() === '' ? lo : num(hiText);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { error: 'сумма — число' };
  if (lo > hi) return { error: '«от» больше «до» — поменяй местами' };
  return { line: { label: name, lo, hi } };
}

/** Sum of the items as a range; no items — null ("price not set", not zero). */
export function rolloutTotal(lines: readonly RolloutLine[] | undefined): Range | null {
  if (lines === undefined || lines.length === 0) return null;
  return lines.reduce((a, l) => ({ lo: a.lo + l.lo, hi: a.hi + l.hi }), { lo: 0, hi: 0 });
}

export type Payback =
  | { kind: 'no-cost' }
  | { kind: 'unmeasured' }
  | { kind: 'never' }
  | { kind: 'uncertain'; best: number }
  | { kind: 'range'; best: number; worst: number };

/**
 * Payback in model time units.
 * @param gain profit difference of the variant vs the base OVER THE WINDOW: an interval (a point for an exact difference)
 * @param window length of the window the difference was computed over
 */
export function paybackRange(cost: Range | null, gain: { lo: number; hi: number }, window: number): Payback {
  if (cost === null) return { kind: 'no-cost' };
  // the gain is not measured (the scenario was not run) — that is "not measured", not "does not pay back"
  if (!(window > 0) || !Number.isFinite(gain.lo) || !Number.isFinite(gain.hi)) return { kind: 'unmeasured' };
  const gHi = gain.hi / window;
  const gLo = gain.lo / window;
  if (!(gHi > 0)) return { kind: 'never' };
  const best = cost.lo / gHi;
  if (!(gLo > 0)) return { kind: 'uncertain', best };
  return { kind: 'range', best, worst: cost.hi / gLo };
}

// small values are not rounded to "0" — 0.03 weeks stays 0.03
const n = (x: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: x >= 10 ? 0 : x >= 1 ? 1 : 2 });

/** A duration in words: weeks if the unit is set; otherwise model units — and that is stated. */
// "weeks" («нед.») only with a unit the whole product knows (timeUnit), otherwise "time units", as everywhere
const weeks = (u: number | undefined): u is number => u !== undefined && u > 0 && timeUnit(u).known;
const unitWord = (u: number | undefined): string => (weeks(u) ? 'нед.' : 'ед. времени');
const amount = (t: number, u: number | undefined): string => n(weeks(u) ? t / u : t);

export function durationText(t: number, unitsPerWeek: number | undefined): string {
  if (t === 0) return 'сразу';
  return `${amount(t, unitsPerWeek)} ${unitWord(unitsPerWeek)}`;
}

export function paybackText(p: Payback, unitsPerWeek: number | undefined, window: number): string {
  switch (p.kind) {
    case 'no-cost': return 'цена внедрения не задана';
    case 'unmeasured': return 'выгода не измерена';
    case 'never': return 'не окупается: вариант не прибыльнее «Как есть»';
    case 'uncertain':
      return `от ${durationText(p.best, unitsPerWeek)} — или не окупится: выгода может быть нулевой`;
    case 'range': {
      // the unit appears once at the end: «0,5 … 1 нед.»
      const span = p.best === p.worst
        ? durationText(p.best, unitsPerWeek)
        : `${p.best === 0 ? 'сразу' : amount(p.best, unitsPerWeek)} … ${durationText(p.worst, unitsPerWeek)}`;
      // longer than the observation window — an extrapolation of the observed gain, not an observation
      const beyond = p.worst > window ? ' (дольше окна прогона — допущение, что выгода держится)' : '';
      return `${span}${beyond}`;
    }
  }
}

/**
 * The "payback" cell of a comparison row. Two cases are refused:
 *  • the report base is not "As is" (it was not run, the first valid scenario became the base) — the difference is NOT from "As is", while the price is
 *    for the transition from it: one cannot be divided by the other, the reason is given in words;
 *  • the spread of the difference is exactly zero but the difference is not exact — "noise not measured", a point interval would be false: not measured.
 */
export function paybackCell(
  row: { id: string; ciLo: number; ciHi: number },
  ctx: { baselineId: string; intendedBaseId: string | undefined; pair: { se: number; exact: boolean } | undefined },
  cost: Range | null,
  unitsPerWeek: number | undefined,
  window: number,
): string {
  if (row.id === ctx.baselineId) return '—';
  if (ctx.intendedBaseId !== undefined && ctx.baselineId !== ctx.intendedBaseId) {
    return 'не считается: «Как есть» не прогнан — разница не от него';
  }
  const noisyZero = ctx.pair !== undefined && ctx.pair.se === 0 && !ctx.pair.exact;
  const gain = noisyZero ? { lo: NaN, hi: NaN } : { lo: row.ciLo, hi: row.ciHi };
  return paybackText(paybackRange(cost, gain, window), unitsPerWeek, window);
}
