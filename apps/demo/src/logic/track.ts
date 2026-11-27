/**
 * СОБЫТИЯ ВОРОНКИ — ЕДИНСТВЕННЫЙ КАНАЛ НАРУЖУ.
 *
 * Решение владельца 24.09: считаем, сколько людей дошло до какого шага, и
 * НИЧЕГО о том, что они ответили. Отсюда вся форма модуля:
 *
 *  - `FunnelEvent` — ЗАКРЫТЫЙ список имён. У `track` ровно один параметр и
 *    нет свойств события: ответ человека (галочку, оборот, штат) передать
 *    нечем даже по ошибке — компилятор не примет второй аргумент;
 *  - адрес события — `origin + pathname`. Без `location.search`: там лежит
 *    `?pain=…`, список отмеченных бед. Без `hash` — по той же причине впрок;
 *  - реферер обрезается до `origin + pathname` (см. `scrubReferrer`);
 *  - выключенный конфиг (`config/analytics.ts`, пустой по умолчанию) — полный
 *    no-op: ни вызова, ни запроса, даже если чужая страница, куда встроен
 *    диагност, сама держит Plausible;
 *  - скрипт не загрузился (блокировщик, сеть) — no-op, страница работает.
 *
 * Каждое событие уходит НЕ ЧАЩЕ ОДНОГО РАЗА за жизнь страницы. Метрика —
 * «сколько ЛЮДЕЙ дошло», а не «сколько раз показан экран»: человек, который
 * вернулся поправить галочку и снова увидел расчёт, дошёл до конца один раз.
 * Повторный показ раздувал бы конверсию ровно у самых вовлечённых.
 */
import { ANALYTICS, analyticsEnabled } from '../config/analytics.js';

/**
 * Имена событий. 'pdf', 'share', 'offer' — для соседних фич, подключаются там.
 * Порядок — порядок воронки; имена уходят в Plausible как есть.
 *
 * 'received' — результат открыт по пересланной ссылке. Это вход, а не конец
 * пути: получатель ничего не проходил, и считать его в 'finish' значило бы
 * получить дошедших больше, чем начавших (аудит стыков).
 */
export const FUNNEL_EVENTS = ['received', 'start', 'finish', 'contact', 'pdf', 'share', 'offer'] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

/** Всё, что мы вообще передаём Plausible: имя и чистый адрес. Ни `props`, ни `meta`. */
interface PlausibleOptions {
  readonly u: string;
}
type PlausibleFn = (name: string, options: PlausibleOptions) => void;

/** Что уже ушло за жизнь страницы. */
const sent = new Set<string>();

/** Только для тестов: новая «жизнь страницы». */
export function resetTrackForTests(): void {
  sent.clear();
}

/** Адрес без параметров и якоря. */
export function cleanUrl(loc: Pick<Location, 'origin' | 'pathname'>): string {
  return `${loc.origin}${loc.pathname}`;
}

/**
 * Plausible берёт `document.referrer` сам, и переопределить его опцией вызова
 * нельзя. Кросс-доменный заход приходит уже обрезанным (Referrer-Policy
 * `strict-origin-when-cross-origin` у соседей), но при монтировании под путём
 * того же домена (`DEMO_BASE=/diagnost/`) реферер — полный адрес лендинга
 * вместе с ЕГО `?pain=`. Поэтому реферер подменяется на `origin + pathname`.
 *
 * Возвращает, чистый ли реферер в итоге. Не удалось подменить — событие НЕ
 * уходит: лучше потерять одну отметку в статистике, чем отправить выбор.
 */
export function scrubReferrer(doc: { referrer: string }): boolean {
  const raw = doc.referrer;
  if (!raw || (!raw.includes('?') && !raw.includes('#'))) return true;
  let clean = '';
  try {
    const r = new URL(raw);
    clean = `${r.origin}${r.pathname}`;
  } catch {
    clean = '';
  }
  try {
    Object.defineProperty(doc, 'referrer', { configurable: true, get: () => clean });
  } catch {
    return false;
  }
  return doc.referrer === clean;
}

function send(name: string): void {
  if (!analyticsEnabled(ANALYTICS)) return;
  if (sent.has(name)) return;
  if (typeof window === 'undefined') return;
  const plausible = (window as unknown as { plausible?: unknown }).plausible;
  if (typeof plausible !== 'function') return;
  if (typeof document !== 'undefined' && !scrubReferrer(document)) return;
  sent.add(name);
  try {
    (plausible as PlausibleFn)(name, { u: cleanUrl(window.location) });
  } catch {
    // сбой чужого скрипта не должен ронять экран с расчётом
  }
}

/**
 * Отметить шаг воронки. Один аргумент — и это замок: свойств у события нет.
 * Имя проверяется и во время выполнения: приведение типа (`as FunnelEvent`)
 * не должно превращать `track` в канал произвольных строк.
 */
export function track(event: FunnelEvent): void {
  if (!(FUNNEL_EVENTS as readonly string[]).includes(event)) return;
  send(event);
}

/**
 * Просмотр страницы. Ручной скрипт Plausible сам его не шлёт (иначе ушёл бы
 * `location.href` с `?pain=`), поэтому шлём мы — с тем же чистым адресом.
 */
export function trackPageview(): void {
  send('pageview');
}
