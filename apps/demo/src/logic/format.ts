/**
 * Формат чисел. Одно правило: НА ЭКРАН НЕ ВЫХОДИТ ТОЧНОЕ ЧИСЛО.
 *
 * Округление вилки РАСШИРЯЮЩЕЕ: низ вниз, верх вверх. Сужать вилку округлением
 * — это тихо повышать точность, которой в оценке нет.
 */
import type { Currency, Range } from '../config/estimates.js';

/**
 * Округление вниз/вверх до шага. Шаг ≤ 0 обессмысливает вилку — не допускаем.
 *
 * 🔴 БЕЗ «ПОЛА» В ОДИН ШАГ. Прежняя версия поднимала низ до шага валюты
 * (`Math.max(s, …)`), и на мелких результатах это выдумывало деньги из воздуха:
 * замер на живом коде — расчёт $1,04–2,59 показывался как «$100–200», низ
 * завышен в 96 раз. Хуже того, в рублях тот же вход давал «₽5–10k», то есть
 * ответ зависел от выбранной валюты в 1,8 раза.
 *
 * Теперь низ округляется честно и может стать нулём — а «ноль» на экране
 * обрабатывает вызывающая сторона (см. `isBelowStep`), не выдавая его за сумму.
 */
export function roundRange(range: Range, step: number): Range {
  const s = step > 0 ? step : 1;
  const low = Math.floor(range.low / s) * s;
  const highRaw = Math.ceil(range.high / s) * s;
  // вилка обязана остаться вилкой: после округления верх строго выше низа
  return { low, high: Math.max(highRaw, low + s) };
}

/**
 * Слишком мелко, чтобы называть суммой: верх не дотягивает до одного шага
 * валюты. Показывать «$100–200» там, где посчитано $2,59, — это не округление,
 * а выдумка.
 */
export function isBelowStep(range: Range, step: number): boolean {
  return range.high < (step > 0 ? step : 1);
}

/**
 * Компактная запись: 3400 → «3,4k», 2 579 250 → «2,6M».
 *
 * 🔴 СТУПЕНЬ МИЛЛИОНОВ ЗАВЕДЕНА ПО ЗАМЕРУ НА БОЕВОМ ПУТИ. Прежняя версия знала
 * только тысячи, и всё, что крупнее, уезжало в них целиком: расчёт для 25
 * человек в рублях показывался как «₽4240–9635k», а на максимуме — как
 * «₽38385–86010k». Читается это не как «38–86 миллионов», а как «38 тысяч —
 * 86 миллионов»: суффикс один, а порядок у границ на глаз разный. Ступень
 * нужна не для красоты — без неё главная цифра экрана врёт о своём порядке.
 *
 * Числа берутся из уже посчитанной вилки, поэтому переход между ступенями
 * решается ПОСЛЕ округления: 999 500 округляется до 1000k, и это обязано стать
 * «1M», а не «1000k».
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
  // выше миллиардов эта страница не считает: показываем в миллиардах как есть
  return `${String(Math.round(value / 1e9)).replace('.', ',')}B`;
}

/**
 * «$3–6k» — символ валюты один раз, суффикс тысяч тоже один раз.
 *
 * Наивное `compact(low)–compact(high)` давало «$3k–6k»: технически верно, но в
 * кадре это лишний символ ровно посередине главной цифры экрана, и глаз
 * спотыкается. Суффикс схлопывается ТОЛЬКО когда он одинаковый у обеих границ —
 * иначе «940–3,4k» превратилось бы в ложное «940–3,4».
 */
export function formatMoneyRange(range: Range, currency: Currency): string {
  const low = compact(range.low);
  const high = compact(range.high);
  // суффикс схлопывается, только когда он ОДИН И ТОТ ЖЕ у обеих границ: у
  // «425k–1,02M» порядки разные, и убрать «k» значило бы соврать в тысячу раз
  const общийСуффикс = suffixOf(low) !== '' && suffixOf(low) === suffixOf(high);
  const shownLow = общийСуффикс ? low.slice(0, -1) : low;
  return `${currency.symbol}${shownLow}–${high}`;
}

/** Буквенный суффикс компактной записи («3,4k» → «k»), пусто — если его нет. */
function suffixOf(shown: string): string {
  const last = shown.slice(-1);
  return /[kMB]/.test(last) ? last : '';
}

export function formatMoney(value: number, currency: Currency): string {
  return `${currency.symbol}${compact(value)}`;
}

/** «6–10 ч» — часы округляем до целого, вилку опять же расширяем. */
export function formatHoursRange(range: Range): string {
  const low = Math.floor(range.low);
  const high = Math.max(Math.ceil(range.high), low + 1);
  return `${low}–${high}`;
}

/** «15–25%» — доли на экране только процентами, иначе их никто не проверит. */
export function formatPercentRange(range: Range): string {
  const low = Math.round(range.low * 100);
  const high = Math.round(range.high * 100);
  return low === high ? `${low}%` : `${low}–${high}%`;
}

/**
 * Округление до значащих цифр. Нужно пресетам чека: 300 базовых единиц в лари
 * это 810, и показывать «810» там, где человек выбирал «примерно», — ложная
 * точность. Показываем 800.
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
 * Произведение вилок: низ на низ, верх на верх. Годится потому, что все
 * сомножители неотрицательны — при отрицательных это правило неверно, и такой
 * вход в оценку не приходит (заявки, часы, доли, чек — все ≥ 0).
 */
export function mulRange(a: Range, b: Range): Range {
  return { low: a.low * b.low, high: a.high * b.high };
}
