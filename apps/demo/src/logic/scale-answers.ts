/**
 * Сборка ответов масштаба из выбранных пресетов. Чистая функция — её замок
 * держит стык «что человек нажал» → «с чем считает оценка».
 */
import { COPY } from '../config/copy.js';
import { CURRENCIES, DEFAULT_CURRENCY, type Currency } from '../config/estimates.js';
import { SCALE_DEFAULTS, SCALE_QUESTIONS, type Preset, type ScaleQuestion } from '../config/scale.js';
import { consistencyOf, type ScaleAnswers } from './estimate.js';
import { formatMoney, roundSignificant } from './format.js';

/**
 * Ключи выводятся ИЗ КОНФИГА вопросов, а не перечисляются здесь руками: при
 * добавлении четвёртого вопроса (маржа) руками пришлось бы синхронизировать
 * четыре места, и любое забытое молча превратилось бы в «ответ не доехал до
 * расчёта». Теперь компилятор ловит это за нас.
 */
export type PresetChoice = Record<ScaleQuestion['id'], string>;

export const INITIAL_CHOICE: PresetChoice = { ...SCALE_DEFAULTS };

export function currencyByCode(code: string): Currency {
  // неизвестный код не роняет экран и не подставляет тишину: падаем на базовую
  return CURRENCIES.find((c) => c.code === code) ?? CURRENCIES.find((c) => c.code === DEFAULT_CURRENCY) ?? CURRENCIES[0]!;
}

/** Чек хранится в базовой валюте: переводим и снимаем ложную точность. */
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
 * КАКОЙ ОТВЕТ ВЕРОЯТНЕЕ ВСЕГО ЗАНИЖЕН, когда ответы расходятся.
 *
 * Не догадка, а перебор: вопрос годится, если ОДНА его смена на другой пресет
 * (при прочих ответах как есть) делает ответы согласованными. Штат идёт
 * последним: людей человек знает точнее, чем поток и маржу.
 *
 * 🔴 НАЗЫВАЕТСЯ ОДИН ВОПРОС, А НЕ СПИСОК (UX-аудит 24.09). «Проверьте число
 * заявок, средний чек, маржу или число людей» — это «проверьте всё», то есть не
 * подсказка. Берётся первый годный по `CULPRIT_ORDER`; если одна смена не чинит
 * ничего — `null`, и текст говорит «ответы о масштабе».
 *
 * 🔴 ТОЛЬКО СОСЕДНИЙ ПРЕСЕТ (аудит стыков). Прежде годился ЛЮБОЙ пресет, и
 * «проверьте средний чек» стояло там, где разрыв чинил лишь крайний «≈$20k»
 * при выбранном «≈$60» — то есть подсказка просила человека ошибиться в
 * триста раз. Примерный ответ ошибается на шаг, не на всю шкалу: вопрос
 * называется, только если его чинит пресет на шаг выше или ниже выбранного.
 * Ответ вне пресетов (не бывает из интерфейса) не обвиняется.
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
 * ОТВЕТЫ МАСШТАБА СЛОВАМИ — одна строка для печатной шапки и плашки
 * получателя (аудит стыков: на одном листе стояли два разных описания).
 *
 * Подписи — те, что человек видел на кнопках: «больше 40», «до 20», «≈$60»,
 * «до 15%». Пресет узнаётся по значению: расчёт и ссылка несут значения, а
 * пресеты различимы по ним во всех трёх валютах. Значение вне пресетов (не
 * бывает из интерфейса) показывается как есть — числом.
 */
export function answersText(scale: ScaleAnswers): string {
  const label = (id: 'employees' | 'leads' | 'margin', raw: string): string =>
    SCALE_QUESTIONS.find((q) => q.id === id)!.presets.find((p) => p.value === scale[id])?.label ?? raw;
  return COPY.answers.line(
    label('employees', String(scale.employees)),
    label('leads', String(scale.leads)),
    // чек на экране вопросов подписан переведённым значением — им же и здесь
    formatMoney(scale.check, scale.currency),
    label('margin', `${Math.round(scale.margin * 100)}%`),
  );
}

/** Тот же вопрос словами для подсказки (винительный падеж) — один маршрут на оба экрана. */
export function gapCulpritText(scale: ScaleAnswers): string | null {
  const id = gapCulprit(scale);
  return id === null ? null : COPY.scale.culprit[id];
}

/**
 * ОДИНОЧКА — пресет штата «1–2». Сравнение по значению пресета, а не по id:
 * расчёт видит только `ScaleAnswers`, и ссылка тоже восстанавливает значение.
 */
const SOLO_EMPLOYEES = SCALE_QUESTIONS.find((q) => q.id === 'employees')!.presets[0]!.value;

/**
 * ПОКАЗЫВАТЬ ЛИ РАЗРЫВ «ЗАЯВКИ ↔ КОМАНДА» — на результате, на экране масштаба
 * и в сообщении команде. Одно решение на все три места.
 *
 * 🔴 ОДИНОЧКЕ — НЕ ПОКАЗЫВАЕМ (UX-аудит 24.09). Для «1–2 человек» «команда» —
 * это сам человек, а «минимальный фонд оплаты» — наша оценка цены ЕГО часа, а не
 * расходы, которые он кому-то платит. Разрыв там значит «вы платите себе меньше
 * рынка» — это не противоречие в ответах и не наше дело; зато фраза «заявки
 * дают до $22 валовой прибыли, а команда стоит $3,4k» читается как издёвка над
 * маленьким делом. Расчёт потерь от этого не меняется: срез держит `moneyBase`.
 */
export function showsGap(scale: ScaleAnswers): boolean {
  return !consistencyOf(scale).ok && scale.employees > SOLO_EMPLOYEES;
}
