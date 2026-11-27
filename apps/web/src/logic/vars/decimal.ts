/**
 * ДЕСЯТИЧНОЕ ВЫРАВНИВАНИЕ «+ − ×» — деньги считаются точно, а не «с известной погрешностью»
 * (решение владельца 30.09, вопрос 29, вариант 3; перенесено из фазы 16, объём S).
 *
 * Двоичное число хранит 449.06 не ровно, и 449.06 + 5901.39 − 6314.45 даёт 36.00000000000091.
 * Точный результат сложения чисел с k и m знаками после запятой имеет не больше max(k, m)
 * знаков, произведения — не больше k + m. Поэтому результат округляем до этого числа знаков —
 * это не «приближение», а восстановление точного десятичного значения, которое двоичная
 * запись исказила в последних битах.
 *
 * Границы (там выравнивание НЕ делается и число остаётся как есть):
 *   · больше 10 знаков у результата — бесконечные дроби канона (мин = 1/60 ч, мес = 730 ч);
 *     там работает приведение результата формулы к её точности (engine.ts);
 *   · |x| ≥ 1e15 — у toFixed не хватает значащих цифр;
 *   · расхождение с двоичным результатом больше допуска — значит, операнды не были «ровными»
 *     десятичными (выборка Монте-Карло, результат деления): их не трогаем.
 * Деление и функции analytic не выравниваются (у частного нет конечной десятичной записи).
 */

const MAX_DEC = 10;
const MAX_ABS = 1e15;

/** Знаков после запятой в кратчайшей записи числа: 449.06 → 2, 1e-7 → 7, 1.5e3 → 0. */
export function decimals(x: number): number | undefined {
  if (!Number.isFinite(x)) return undefined;
  const m = /^-?(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(x));
  if (m === null) return undefined;
  const frac = m[2]?.length ?? 0;
  const exp = m[3] !== undefined ? Number(m[3]) : 0;
  return Math.max(0, frac - exp);
}

function align(r: number, k: number | undefined, tol: number): number {
  if (k === undefined || k > MAX_DEC || !Number.isFinite(r) || Math.abs(r) >= MAX_ABS) return r;
  const q = Number(r.toFixed(k));
  if (Math.abs(r - q) > tol) return r;
  return q === 0 ? 0 : q;
}

/** a + b с восстановлением точного десятичного результата. */
export function decAdd(a: number, b: number): number {
  const da = decimals(a);
  const db = decimals(b);
  const k = da === undefined || db === undefined ? undefined : Math.max(da, db);
  return align(a + b, k, (Math.abs(a) + Math.abs(b)) * 1e-12);
}

/** a − b с восстановлением точного десятичного результата. */
export function decSub(a: number, b: number): number {
  return decAdd(a, -b);
}

/** a × b с восстановлением точного десятичного результата. */
export function decMul(a: number, b: number): number {
  const da = decimals(a);
  const db = decimals(b);
  const k = da === undefined || db === undefined ? undefined : da + db;
  return align(a * b, k, Math.abs(a * b) * 1e-12);
}
