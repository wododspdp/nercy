/**
 * Builds scale answers from the selected presets. A pure function — its lock
 * holds the joint "what the user pressed" → "what the estimate computes with".
 */
import { COPY } from '../config/copy.js';
import { CURRENCIES, DEFAULT_CURRENCY, type Currency } from '../config/estimates.js';
import { SCALE_DEFAULTS, SCALE_QUESTIONS, type Preset, type ScaleQuestion } from '../config/scale.js';
import { consistencyOf, type ScaleAnswers } from './estimate.js';
import { formatMoney, roundSignificant } from './format.js';

/**
 * The keys are DERIVED FROM the question config, not listed here by hand: when
 * a fourth question (margin) was added, four places would have had to be
 * synchronised manually, and any forgotten one would silently turn into "the
 * answer did not reach the estimate". Now the compiler catches it for us.
 */
export type PresetChoice = Record<ScaleQuestion['id'], string>;

export const INITIAL_CHOICE: PresetChoice = { ...SCALE_DEFAULTS };

export function currencyByCode(code: string): Currency {
  // an unknown code neither crashes the screen nor yields nothing: fall back to the base currency
  return CURRENCIES.find((c) => c.code === code) ?? CURRENCIES.find((c) => c.code === DEFAULT_CURRENCY) ?? CURRENCIES[0]!;
}

/** The check is stored in the base currency: convert it and remove false precision. */
export function checkInCurrency(baseValue: number, currency: Currency): number {
  return roundSignificant(baseValue * currency.perBase, 2);
}

export function buildScale(choice: PresetChoice, currencyCode: string): ScaleAnswers {
  const currency = currencyByCode(currencyCode);
  const valueOf = (id: keyof PresetChoice): number => {
    const question = SCALE_QUESTIONS.find((q) => q.id === id);
    const preset = question?.presets.find((p) => p.id === choice[id]) ?? question?.presets.find((p) => p.id === SCALE_DEFAULTS[id]);
    return preset?.value ?? 0;
  };

  return {
    employees: valueOf('employees'),
    leads: valueOf('leads'),
    check: checkInCurrency(valueOf('check'), currency),
    margin: valueOf('margin'),
    currency,
  };
}

/**
 * WHICH ANSWER IS MOST LIKELY UNDERSTATED when the answers disagree.
 *
 * Not a guess but an enumeration: a question qualifies if ONE change of it to
 * another preset (other answers as they are) makes the answers consistent.
 * Headcount goes last: people know their headcount better than flow and margin.
 *
 * 🔴 ONE QUESTION IS NAMED, NOT A LIST. "Check the number of leads, the
 * average check, the margin or the headcount" means "check everything", i.e.
 * it is not a hint. The first qualifying one per `CULPRIT_ORDER` is taken; if
 * no single change fixes anything — `null`, and the text says "the scale answers".
 *
 * 🔴 ADJACENT PRESET ONLY. ANY preset used to qualify, and "check the average
 * check" appeared where the gap was fixed only by the extreme "≈$20k" with
 * "≈$60" selected — i.e. the hint asked the user to be wrong by a factor of
 * three hundred. An approximate answer is off by one step, not by the whole
 * scale: a question is named only if a preset one step above or below the
 * selected one fixes it. An answer outside the presets (impossible from the
 * UI) is not blamed.
 */
const CULPRIT_ORDER: readonly ScaleQuestion['id'][] = ['leads', 'check', 'margin', 'employees'];

export function gapCulprit(scale: ScaleAnswers): ScaleQuestion['id'] | null {
  if (consistencyOf(scale).ok) return null;
  const fixes = (id: ScaleQuestion['id']): boolean => {
    const presets = SCALE_QUESTIONS.find((q) => q.id === id)!.presets;
    const valueOf = (p: Preset): number => (id === 'check' ? checkInCurrency(p.value, scale.currency) : p.value);
    const at = presets.findIndex((p) => valueOf(p) === scale[id]);
    const neighbours = at < 0 ? [] : [presets[at - 1], presets[at + 1]];
    return neighbours.some((p) => p !== undefined && consistencyOf({ ...scale, [id]: valueOf(p) }).ok);
  };
  return CULPRIT_ORDER.find(fixes) ?? null;
}

/**
 * SCALE ANSWERS IN WORDS — one line for the print header and the recipient
 * note (one sheet used to carry two different descriptions).
 *
 * The labels are those the user saw on the buttons: "more than 40", "up to
 * 20", "≈$60", "up to 15%". A preset is recognised by value: the estimate and
 * the link carry values, and presets are distinguishable by them in all three
 * currencies. A value outside the presets (impossible from the UI) is shown as
 * is — as a number.
 */
export function answersText(scale: ScaleAnswers): string {
  const label = (id: 'employees' | 'leads' | 'margin', raw: string): string =>
    SCALE_QUESTIONS.find((q) => q.id === id)!.presets.find((p) => p.value === scale[id])?.label ?? raw;
  return COPY.answers.line(
    label('employees', String(scale.employees)),
    label('leads', String(scale.leads)),
    // the check on the questions screen is labelled with the converted value — same here
    formatMoney(scale.check, scale.currency),
    label('margin', `${Math.round(scale.margin * 100)}%`),
  );
}

/** The same question in words for the hint (Russian accusative case) — one route for both screens. */
export function gapCulpritText(scale: ScaleAnswers): string | null {
  const id = gapCulprit(scale);
  return id === null ? null : COPY.scale.culprit[id];
}

/**
 * SOLO — the "1–2" headcount preset. Compared by preset value, not by id: the
 * estimate sees only `ScaleAnswers`, and the link restores the value too.
 */
const SOLO_EMPLOYEES = SCALE_QUESTIONS.find((q) => q.id === 'employees')!.presets[0]!.value;

/**
 * WHETHER TO SHOW THE "LEADS ↔ TEAM" GAP — on the result, on the scale screen
 * and in the message to the team. One decision for all three places.
 *
 * 🔴 NOT SHOWN TO A SOLO OWNER. For "1–2 people" the "team" is the person
 * themselves, and the "minimum payroll" is our estimate of the price of THEIR
 * hour, not an expense they pay to someone. A gap there means "you pay
 * yourself below market" — that is not a contradiction in the answers and none
 * of our business; meanwhile the phrase "leads give up to $22 of gross profit,
 * and the team costs $3.4k" reads as mockery of a small business. The loss
 * estimate does not change because of this: the cap is held by `moneyBase`.
 */
export function showsGap(scale: ScaleAnswers): boolean {
  return !consistencyOf(scale).ok && scale.employees > SOLO_EMPLOYEES;
}
