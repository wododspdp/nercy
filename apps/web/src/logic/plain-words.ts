/**
 * Решение владельца 07.11 (2а): на холсте по умолчанию — слова бизнеса («Приходят 0,8 в час», «1 ч на заявку ·
 * 1 исполнитель»), а λ / τ / cv / c / ρ / Wq / Lq — в режиме «Эксперт». Здесь только подача: числа те же, что в сети.
 */
import { timeUnit } from './system-headline.js';

// ревью 07.11: малые значения (λ = 0,004) не округлять до нуля — до 3 значащих цифр
const n = (x: number): string => {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a > 0 && a < 0.1) return x.toLocaleString('ru-RU', { maximumSignificantDigits: 3 });
  return x.toLocaleString('ru-RU', { maximumFractionDigits: a >= 100 ? 0 : 2 });
};

/** «заявка / заявки / заявок» — для целых; дробное — «заявки» (0,8 заявки). */
export function requestsWord(x: number): string {
  if (!Number.isInteger(x)) return 'заявки';
  const m10 = Math.abs(x) % 10; const m100 = Math.abs(x) % 100;
  if (m10 === 1 && m100 !== 11) return 'заявка';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'заявки';
  return 'заявок';
}

/** Разброс времени шага словами (cv — коэффициент вариации). */
export function cvWord(cv: number): string {
  if (!Number.isFinite(cv) || cv < 0) return 'разброс не задан';
  if (cv === 0) return 'без разброса';
  if (cv < 0.5) return 'малый разброс';
  if (cv <= 1.2) return 'обычный разброс';
  return 'большой разброс';
}

export function unitShort(unitsPerWeek: number | undefined): string {
  const u = timeUnit(unitsPerWeek);
  // ревью 07.11: одна подпись везде (узел, вход, сводка) — «ед. времени», пока единица не задана
  return u.short;
}

export function nodeParamsText(
  st: { serviceMean: number; serviceCv: number; servers: number; staffedBy?: string; inputCap?: number },
  unitsPerWeek: number | undefined,
  assumed: number,
  gaps = 0,
  conf?: { confirmed: number; decided: number; draft: number },
): string {
  const people = st.staffedBy === 'pool' ? 'люди из пула' : `${st.servers} ${st.servers === 1 ? 'исполнитель' : 'исполн.'}`;
  return `${n(st.serviceMean)} ${unitShort(unitsPerWeek)} на заявку · ${cvWord(st.serviceCv)} · ${people}`
    + (st.inputCap !== undefined ? ` · мест в очереди ${st.inputCap}` : '')
    + (gaps > 0 ? ` · ○ ${gaps} не задано` : '')
    + (assumed > 0 ? ` · ⚑ ${assumed} условно` : '')
    + confidenceText(conf, false);
}

/**
 * Б4: уверенность помеченных чисел узла одной строкой; пусто — меток нет. Словами по умолчанию,
 * значками в режиме «Эксперт» (✓ подтверждено, ◆ решено, ◐ черновик).
 */
export function confidenceText(conf: { confirmed: number; decided: number; draft: number } | undefined, expert: boolean): string {
  if (conf === undefined) return '';
  const parts = expert
    ? [conf.confirmed > 0 ? `✓${conf.confirmed}` : '', conf.decided > 0 ? `◆${conf.decided}` : '', conf.draft > 0 ? `◐${conf.draft}` : '']
    : [conf.confirmed > 0 ? `подтверждено ${conf.confirmed}` : '', conf.decided > 0 ? `решено ${conf.decided}` : '', conf.draft > 0 ? `черновик ${conf.draft}` : ''];
  const xs = parts.filter((x) => x !== '');
  if (xs.length === 0) return '';
  return expert ? ` · ${xs.join(' ')}` : ` · уверенность: ${xs.join(', ')}`;
}

export function sourceLabel(lambda: number, unitsPerWeek: number | undefined, profiled = false): string {
  // ревью 07.11: при профиле λ(t) движок lambda не использует — число было бы неправдой
  if (profiled) return '◍ Вход: поток меняется по часам (профиль)';
  return `◍ Вход: ${n(lambda)} ${requestsWord(lambda)} в ${unitShort(unitsPerWeek)}`;
}

export const SINK_LABEL = '▣ Выход';

/** Подписи строк линз на холсте — словами (значения не меняются). */
export const PLAIN_LINE_LABEL: Readonly<Record<string, string>> = {
  'загрузка ρ': 'загрузка',
  // ревью 07.11: Wq — ВРЕМЯ ожидания (не число людей); Lq — число заявок в очереди
  'ожидание Wq': 'время в очереди',
  'очередь Lq': 'в очереди, заявок',
  'ожидание': 'время в очереди',
};

/**
 * UX-аудит 07.11: «в единицу времени» к числу. «/ед.» читалось как «за единицу товара». Единица известна —
 * «/ч», «/дн»; не задана — « в ед. времени».
 */
export function perUnit(unitsPerWeek: number | undefined): string {
  const u = timeUnit(unitsPerWeek);
  return u.known ? `/${u.short}` : ` в ${u.short}`;
}

/** UX-аудит 07.11: узел-дорога словами — «🛣 Доставка · в пути 2 ч · обычный разброс» (было «в пути 2, cv=0,5»). */
export function transitLabel(tr: { id: string; label?: string; meanTime: number; cv: number; batch?: { size?: number; timeout?: number; period?: number } }, unitsPerWeek: number | undefined): string {
  // ревью-3: пустое имя (или пробелы) — id, а не дыра в подписи
  // ревью-3/4: партия уходит по ПЕРВОМУ сработавшему условию (движок): набралось N, или прошло T с первой, или рейс
  const b = tr.batch;
  const u = unitShort(unitsPerWeek);
  const when = b === undefined ? [] : [
    ...(b.size !== undefined ? [`набралось ${n(b.size)}`] : []),
    ...(b.timeout !== undefined ? [`прошло ${n(b.timeout)} ${u} с первой`] : []),
    ...(b.period !== undefined ? [`рейс (раз в ${n(b.period)} ${u})`] : []),
  ];
  const batch = b === undefined ? '' : ` · партиями${when.length > 0 ? `: уходит, когда ${when.join(' или ')}` : ''} (+ ждут отправки)`;
  return `🛣 ${tr.label?.trim() || tr.id} · в пути ${n(tr.meanTime)} ${unitShort(unitsPerWeek)} · ${cvWord(tr.cv)}${batch}`;
}
