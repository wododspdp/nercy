/**
 * ДЕНЬГИ ПРИГОВОРА — ОДНА ФУНКЦИЯ НА ЭКРАН И НА СООБЩЕНИЕ КОМАНДЕ.
 *
 * Раньше шапка экрана и первое сообщение собирали сумму каждый у себя, одной и
 * той же формулой. Правка «$0–…» → «до $200» в одном месте и не в другом дала
 * бы собеседнику другое число, чем видел человек, — поэтому маршрут один.
 */
import { COPY } from '../config/copy.js';
import type { Currency, Range } from '../config/estimates.js';
import type { Estimate } from './estimate.js';
import { formatHoursRange, formatMoney, formatMoneyRange, roundRange, scaleRange } from './format.js';

/**
 * Округлённая вилка словами. Низ, округлившийся в ноль, не показывается: вместо
 * «$0–200» — «до $200» (`COPY.result.upTo`). Пустой расчёт (верх 0) остаётся как
 * был — его обрабатывает вызывающая сторона.
 */
export function moneyRangeText(range: Range, currency: Currency): string {
  if (range.low <= 0 && range.high > 0) return COPY.result.upTo(formatMoney(range.high, currency));
  return formatMoneyRange(range, currency);
}

/** Сумма приговора: «меньше шага», «до X» или «X–Y». */
export function verdictMoney(est: Estimate): string {
  return est.belowStep
    ? COPY.result.belowStep(formatMoney(est.currency.step, est.currency))
    : moneyRangeText(est.moneyRounded, est.currency);
}

/**
 * Часы приговора: голый диапазон или `null`, когда меньше часа, — тогда
 * приговор часов не называет, и сообщение команде тоже молчит о них (аудит
 * стыков: в сообщение уходило «0–1 часов», которых на экране не было).
 */
export function verdictHours(est: Estimate): string | null {
  return est.hours.high >= 1 ? formatHoursRange(est.hours) : null;
}

/**
 * ГОДОВАЯ СУММА РАМКИ РОСТА — тем же правилом «до», что приговор месяца.
 *
 * 🔴 АУДИТ СТЫКОВ (905 раскладов из 21 860): приговор «до ₽15k» в месяц стоял
 * над годом «₽50–150k». «До» говорит «низ может быть около нуля», а годовой низ
 * ₽50k — «не меньше ₽4k в месяц»: два утверждения об одном расчёте спорили.
 * Причина — год округляется своим, в десять раз более крупным шагом, и низ,
 * который в месяце ушёл в ноль, в году остаётся.
 *
 * Почему год берёт «до» у месяца, а не месяц поднимает низ до шага. Округление
 * здесь везде РАСШИРЯЮЩЕЕ (`logic/format.ts`): поднять месячный низ ₽4,6k до
 * ₽5k — значит заявить деньги, которых расчёт не гарантирует, ровно та выдумка,
 * против которой снят «пол в один шаг». Опустить годовой низ до нуля — честно:
 * вилка только шире, а верх, который человек и запоминает, тот же. Обратное
 * держится само: месячный низ ≥ шага даёт годовой ≥ 12 шагов > 10 шагов, то
 * есть «до» в году без «до» в месяце не бывает (сторожит замок по сетке).
 */
export function yearRange(est: Estimate): Range {
  const year = roundRange(scaleRange(est.money, 12), est.currency.step * 10);
  return est.moneyRounded.low <= 0 ? { low: 0, high: year.high } : year;
}

/**
 * СУММА СТРОКИ РАЗБОРА словами.
 *
 * 🔴 АУДИТ СТЫКОВ: строки показывали «$0–1» и «$0–0» (160 раскладов из 1875)
 * под приговором «$200–700» — нулевая граница читалась как сбой расчёта. Та же
 * болезнь, что была у приговора, и то же лечение: низ, ушедший в ноль, не
 * показывается («до $5», `moneyRangeText`), а строка мельче одной единицы
 * валюты называется «меньше $1» — округлять её вверх до суммы значит выдумать.
 * Границы округляются расширяюще, до целой единицы: вилка не сужается.
 */
export function lineMoneyText(range: Range, currency: Currency): string {
  if (range.high < 1) return COPY.result.belowStep(formatMoney(1, currency));
  const low = Math.floor(range.low);
  return moneyRangeText({ low, high: Math.max(Math.ceil(range.high), low + 1) }, currency);
}
