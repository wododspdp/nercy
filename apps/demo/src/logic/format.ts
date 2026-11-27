/**
 * Number formatting. One rule: NO EXACT NUMBER REACHES THE SCREEN.
 *
 * Range rounding is WIDENING: bottom down, top up. Narrowing a range by
 * rounding silently raises a precision the estimate does not have.
 */
import type { Currency, Range } from '../config/estimates.js';

/**
 * Rounds down/up to the step. A step ≤ 0 makes the range meaningless — not allowed.
 *
 * 🔴 NO ONE-STEP "FLOOR". The earlier version lifted the bottom to the
 * currency step (`Math.max(s, …)`), which on small results invented money out
 * of thin air: measured on live code — an estimate of $1.04–2.59 was shown as
 * "$100–200", the bottom overstated 96 times. Worse, in roubles the same input
 * gave "₽5–10k", i.e. the answer depended on the chosen currency by 1.8×.
 *
 * Now the bottom is rounded honestly and may become zero — and a "zero" on
 * screen is handled by the caller (see `isBelowStep`), not passed off as a sum.
 */
export function roundRange(range: Range, step: number): Range {
  const s = step > 0 ? step : 1;
  const low = Math.floor(range.low / s) * s;
  const highRaw = Math.ceil(range.high / s) * s;
  // a range must stay a range: after rounding the top is strictly above the bottom
  return { low, high: Math.max(highRaw, low + s) };
}

/**
 * Too small to be called a sum: the top does not reach one currency step.
 * Showing "$100–200" where $2.59 was computed is not rounding but invention.
 */
export function isBelowStep(range: Range, step: number): boolean {
  return range.high < (step > 0 ? step : 1);
}

/**
 * Compact notation: 3400 → "3,4k", 2,579,250 → "2,6M".
 *
 * 🔴 THE MILLIONS TIER WAS ADDED AFTER MEASURING THE PRODUCTION PATH. The
 * earlier version knew only thousands, and everything larger went there
 * whole: an estimate for 25 people in roubles was shown as "₽4240–9635k", and
 * the maximum as "₽38385–86010k". That reads not as "38–86 million" but as
 * "38 thousand — 86 million": one suffix, yet the bounds look like different
 * magnitudes. The tier is not cosmetic — without it the main figure on screen
 * lies about its magnitude.
 *
 * Numbers come from an already computed range, so the tier switch is decided
 * AFTER rounding: 999,500 rounds to 1000k, and that must become "1M", not "1000k".
 */
export function compact(value: number): string {
  if (value < 1000) return String(Math.round(value));
  for (const [делитель, суффикс] of [
    [1e3, 'k'],
    [1e6, 'M'],
    [1e9, 'B'],
  ] as const) {
    const х = value / делитель;
    const показ = х >= 10 ? Math.round(х) : Math.round(х * 10) / 10;
    if (показ < 1000) return `${String(показ).replace('.', ',')}${суффикс}`;
  }
  // this page does not compute above billions: show in billions as is
  return `${String(Math.round(value / 1e9)).replace('.', ',')}B`;
}

/**
 * "$3–6k" — the currency symbol once, the thousands suffix once too.
 *
 * A naive `compact(low)–compact(high)` gave "$3k–6k": technically correct, but
 * on screen it is an extra character right in the middle of the main figure,
 * and the eye stumbles. The suffix is collapsed ONLY when it is the same on
 * both bounds — otherwise "940–3,4k" would turn into a false "940–3,4".
 */
export function formatMoneyRange(range: Range, currency: Currency): string {
  const low = compact(range.low);
  const high = compact(range.high);
  // the suffix is collapsed only when it is THE SAME on both bounds: in
  // "425k–1,02M" the magnitudes differ, and dropping the "k" would lie by a thousand times
  const общийСуффикс = suffixOf(low) !== '' && suffixOf(low) === suffixOf(high);
  const shownLow = общийСуффикс ? low.slice(0, -1) : low;
  return `${currency.symbol}${shownLow}–${high}`;
}

/** Letter suffix of the compact notation ("3,4k" → "k"), empty if there is none. */
function suffixOf(shown: string): string {
  const last = shown.slice(-1);
  return /[kMB]/.test(last) ? last : '';
}

export function formatMoney(value: number, currency: Currency): string {
  return `${currency.symbol}${compact(value)}`;
}

/** "6–10 h" (with the Russian hour unit) — hours are rounded to an integer, the range is again widened. */
export function formatHoursRange(range: Range): string {
  const low = Math.floor(range.low);
  const high = Math.max(Math.ceil(range.high), low + 1);
  return `${low}–${high}`;
}

/** "15–25%" — shares are shown only as percentages, otherwise nobody will check them. */
export function formatPercentRange(range: Range): string {
  const low = Math.round(range.low * 100);
  const high = Math.round(range.high * 100);
  return low === high ? `${low}%` : `${low}–${high}%`;
}

/**
 * Rounds to significant digits. Needed for check presets: 300 base units in
 * lari is 810, and showing "810" where the user picked "approximately" is
 * false precision. We show 800.
 */
export function roundSignificant(value: number, digits: number): number {
  if (value === 0) return 0;
  const magnitude = Math.floor(Math.log10(Math.abs(value))) - (digits - 1);
  const factor = Math.pow(10, magnitude);
  return Math.round(value / factor) * factor;
}

export function addRange(a: Range, b: Range): Range {
  return { low: a.low + b.low, high: a.high + b.high };
}

export function scaleRange(r: Range, k: number): Range {
  return { low: r.low * k, high: r.high * k };
}

/**
 * Product of ranges: bottom by bottom, top by top. Valid because all factors
 * are non-negative — with negative ones this rule is wrong, and such input
 * never reaches the estimate (leads, hours, shares, check are all ≥ 0).
 */
export function mulRange(a: Range, b: Range): Range {
  return { low: a.low * b.low, high: a.high * b.high };
}
