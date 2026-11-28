/**
 * By owner decision, the canvas shows business words by default (e.g. "0.8 arrive per hour", "1 h per job ·
 * 1 performer"), while λ / τ / cv / c / ρ / Wq / Lq appear in "Expert" mode. Presentation only: the numbers are the same as in the network.
 */
import { timeUnit } from './system-headline.js';

// small values (λ = 0.004) must not round to zero — up to 3 significant digits
const n = (x: number): string => {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a > 0 && a < 0.1) return x.toLocaleString('ru-RU', { maximumSignificantDigits: 3 });
  return x.toLocaleString('ru-RU', { maximumFractionDigits: a >= 100 ? 0 : 2 });
};

/** Russian plural of "job" («заявка / заявки / заявок») for integers; a fraction takes «заявки» (0,8 заявки). */
export function requestsWord(x: number): string {
  if (!Number.isInteger(x)) return 'заявки';
  const m10 = Math.abs(x) % 10; const m100 = Math.abs(x) % 100;
  if (m10 === 1 && m100 !== 11) return 'заявка';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'заявки';
  return 'заявок';
}

/** Step time variability in words (cv — coefficient of variation). */
export function cvWord(cv: number): string {
  if (!Number.isFinite(cv) || cv < 0) return 'разброс не задан';
  if (cv === 0) return 'без разброса';
  if (cv < 0.5) return 'малый разброс';
  if (cv <= 1.2) return 'обычный разброс';
  return 'большой разброс';
}

export function unitShort(unitsPerWeek: number | undefined): string {
  const u = timeUnit(unitsPerWeek);
  // one label everywhere (node, source, summary) — "time unit" until the unit is set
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
 * Confidence of the node's marked numbers in one line; empty — no marks. In words by default,
 * as icons in "Expert" mode (✓ confirmed, ◆ decided, ◐ draft).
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
  // with a profile λ(t) the engine does not use lambda — the number would be untrue
  if (profiled) return '◍ Вход: поток меняется по часам (профиль)';
  return `◍ Вход: ${n(lambda)} ${requestsWord(lambda)} в ${unitShort(unitsPerWeek)}`;
}

export const SINK_LABEL = '▣ Выход';

/** Labels of lens lines on the canvas — in words (values do not change). */
export const PLAIN_LINE_LABEL: Readonly<Record<string, string>> = {
  'загрузка ρ': 'загрузка',
  // Wq is waiting TIME (not a number of people); Lq is the number of jobs in the queue
  'ожидание Wq': 'время в очереди',
  'очередь Lq': 'в очереди, заявок',
  'ожидание': 'время в очереди',
};

/**
 * "Per time unit" suffix for a number. "/unit" used to read as "per unit of goods". Unit known —
 * «/ч», «/дн»; not set — « в ед. времени».
 */
export function perUnit(unitsPerWeek: number | undefined): string {
  const u = timeUnit(unitsPerWeek);
  return u.known ? `/${u.short}` : ` в ${u.short}`;
}

/** A transit node in words — «🛣 Доставка · в пути 2 ч · обычный разброс» (was «в пути 2, cv=0,5»). */
export function transitLabel(tr: { id: string; label?: string; meanTime: number; cv: number; batch?: { size?: number; timeout?: number; period?: number } }, unitsPerWeek: number | undefined): string {
  // an empty name (or spaces) — use the id rather than leave a hole in the label
  // a batch leaves on the FIRST condition that fires (engine): N have accumulated, or T has passed since the first one, or a trip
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
