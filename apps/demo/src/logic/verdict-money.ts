/**
 * VERDICT MONEY — ONE FUNCTION FOR THE SCREEN AND FOR THE MESSAGE TO THE TEAM.
 *
 * The screen header and the first message used to build the sum separately,
 * with the same formula. Changing "$0–…" → "up to $200" in one place but not
 * the other would give the other party a different number than the user saw —
 * hence a single route.
 */
import { COPY } from '../config/copy.js';
import type { Currency, Range } from '../config/estimates.js';
import type { Estimate } from './estimate.js';
import { formatHoursRange, formatMoney, formatMoneyRange, roundRange, scaleRange } from './format.js';

/**
 * Rounded range in words. A bottom rounded to zero is not shown: instead of
 * "$0–200" — "up to $200" (`COPY.result.upTo`). An empty estimate (top 0)
 * stays as it was — the caller handles it.
 */
export function moneyRangeText(range: Range, currency: Currency): string {
  if (range.low <= 0 && range.high > 0) return COPY.result.upTo(formatMoney(range.high, currency));
  return formatMoneyRange(range, currency);
}

/** Verdict sum: "less than the step", "up to X" or "X–Y". */
export function verdictMoney(est: Estimate): string {
  return est.belowStep
    ? COPY.result.belowStep(formatMoney(est.currency.step, est.currency))
    : moneyRangeText(est.moneyRounded, est.currency);
}

/**
 * Verdict hours: a bare range, or `null` when under an hour — then the verdict
 * names no hours and the message to the team is silent about them too (the
 * message used to carry "0–1 hours" that were not on screen).
 */
export function verdictHours(est: Estimate): string | null {
  return est.hours.high >= 1 ? formatHoursRange(est.hours) : null;
}

/**
 * YEARLY SUM OF THE GROWTH FRAME — by the same "up to" rule as the monthly verdict.
 *
 * 🔴 Found in 905 of 21,860 configurations: a verdict "up to ₽15k" per month
 * stood above a year of "₽50–150k". "Up to" says "the bottom may be near
 * zero", while a yearly bottom of ₽50k says "at least ₽4k a month": two
 * statements about one estimate contradicted each other. The cause — the year
 * is rounded with its own, ten times larger step, and a bottom that went to
 * zero for the month survives in the year.
 *
 * Why the year takes "up to" from the month rather than the month lifting its
 * bottom to the step. Rounding here is WIDENING everywhere (`logic/format.ts`):
 * lifting a monthly bottom of ₽4.6k to ₽5k claims money the estimate does not
 * guarantee — exactly the invention the "one-step floor" was removed for.
 * Lowering the yearly bottom to zero is honest: the range only widens, and the
 * top, which is what people remember, is the same. The converse holds by
 * itself: a monthly bottom ≥ step gives a yearly one ≥ 12 steps > 10 steps, so
 * "up to" in the year without "up to" in the month cannot happen (guarded by a
 * lock over the grid).
 */
export function yearRange(est: Estimate): Range {
  const year = roundRange(scaleRange(est.money, 12), est.currency.step * 10);
  return est.moneyRounded.low <= 0 ? { low: 0, high: year.high } : year;
}

/**
 * SUM OF A BREAKDOWN LINE in words.
 *
 * 🔴 Lines used to show "$0–1" and "$0–0" (160 of 1,875 configurations) under
 * a verdict of "$200–700" — a zero bound read as a calculation failure. The
 * same disease the verdict had, and the same cure: a bottom that went to zero
 * is not shown ("up to $5", `moneyRangeText`), and a line smaller than one
 * currency unit is called "less than $1" — rounding it up to a sum would be
 * invention. Bounds are rounded wideningly, to a whole unit: the range does
 * not narrow.
 */
export function lineMoneyText(range: Range, currency: Currency): string {
  if (range.high < 1) return COPY.result.belowStep(formatMoney(1, currency));
  const low = Math.floor(range.low);
  return moneyRangeText({ low, high: Math.max(Math.ceil(range.high), low + 1) }, currency);
}
