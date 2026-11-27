/**
 * Ф5 (долг интерфейса, §14 п.20): разбор числового поля ввода.
 *
 * Было `parseFloat`: «1,5» молча давало 1, «12abc» — 12. Тихая ошибка хуже
 * лишнего нажатия: поле, которое нельзя прочесть однозначно, ничего не
 * фиксирует и говорит почему. Запятая — громко (как в формулах, решение 17):
 * «1,5» — это 1.5, а «1,500» — может быть и 1500.
 */
export type NumParse = { ok: true; value: number } | { ok: false; reason: string };

/** Больше 15 значащих цифр float64 не держит — хвост молча исказится. */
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
 * Шаг поля ввода (ревью Ф5, HIGH-2): поле фиксирует число на каждом нажатии,
 * поэтому «1» из «1,5» успевало уйти в модель. Невалидный текст ВОЗВРАЩАЕТ
 * значение, бывшее до начала правки (`atFocus`), и называет причину — молча
 * остаться с префиксом нельзя.
 */
export function numInputStep(raw: string, int: boolean, atFocus: number | undefined): { commit: number | undefined; bad: string | null } {
  if (raw.trim() === '') return { commit: undefined, bad: null };
  const p = parseNumInput(raw, int);
  return p.ok
    ? { commit: p.value, bad: null }
    : { commit: atFocus, bad: `⚠ ${p.reason} — не принято, осталось ${atFocus === undefined ? 'пусто' : String(atFocus)}` };
}
