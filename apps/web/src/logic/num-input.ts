/**
 * Parsing of a numeric input field.
 *
 * It used to be `parseFloat`: "1,5" silently gave 1, "12abc" gave 12. A silent error is worse than
 * an extra keystroke: a field that cannot be read unambiguously commits nothing
 * and says why. A comma is a loud error (as in formulas):
 * "1,5" is 1.5, but "1,500" could just as well be 1500.
 */
export type NumParse = { ok: true; value: number } | { ok: false; reason: string };

/** float64 does not hold more than 15 significant digits — the tail would be silently distorted. */
export const MAX_SIGNIFICANT = 15;

export function significantDigits(t: string): number {
  const mant = t.replace(/^[+-]/, '').split(/[eE]/)[0]!.replace('.', '');
  return mant.replace(/^0+/, '').replace(/0+$/, '').length || 1;
}

export function parseNumInput(raw: string, int = false): NumParse {
  const t = raw.trim();
  if (t.includes(',')) {
    return { ok: false, reason: `запятая: дробь пиши через точку (${t.replace(',', '.')}), тысячи — без разделителя` };
  }
  const re = int ? /^[+-]?\d+$/ : /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  if (!re.test(t)) return { ok: false, reason: int ? 'нужно целое число' : 'это не число' };
  if (significantDigits(t) > MAX_SIGNIFICANT) {
    return { ok: false, reason: `больше ${MAX_SIGNIFICANT} значащих цифр — число не сохранится точно` };
  }
  const n = Number(t);
  if (!Number.isFinite(n)) return { ok: false, reason: 'число вне диапазона' };
  return { ok: true, value: n };
}

/**
 * A step of the input field: the field commits a number on every keystroke,
 * so the "1" of "1,5" managed to reach the model. Invalid text RESTORES
 * the value that was there before the edit started (`atFocus`) and names the reason — silently
 * staying with the prefix is not allowed.
 */
export function numInputStep(raw: string, int: boolean, atFocus: number | undefined): { commit: number | undefined; bad: string | null } {
  if (raw.trim() === '') return { commit: undefined, bad: null };
  const p = parseNumInput(raw, int);
  return p.ok
    ? { commit: p.value, bad: null }
    : { commit: atFocus, bad: `⚠ ${p.reason} — не принято, осталось ${atFocus === undefined ? 'пусто' : String(atFocus)}` };
}
