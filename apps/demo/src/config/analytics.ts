/**
 * МЕТРИКИ ВОРОНКИ. Правится владельцем.
 *
 * Решение владельца 24.09: «метрики воронки через Plausible или аналог без
 * cookie; только события, без ответов». Считаем, СКОЛЬКО людей открыло
 * страницу, начало, дошло до расчёта и нажало кнопку, — и ничего о том, ЧТО
 * они отметили.
 *
 * 🔴 ПО УМОЛЧАНИЮ ВЫКЛЮЧЕНО. Пока оба поля пустые:
 *   - в index.html не попадает ни одного тега скрипта (плагин в vite.config.ts);
 *   - `track()` ничего не делает — ноль сетевых запросов;
 *   - первый экран говорит прежнее «ничего не отправляется».
 * Адрес Plausible (облако или свой сервер) выбирает владелец.
 *
 * КАК ВКЛЮЧИТЬ: вписать оба поля и пересобрать.
 *   domain    — имя сайта, как оно заведено в Plausible, например `diagnost.example.com`;
 *   scriptSrc — https-адрес скрипта ВАРИАНТА `manual`, например
 *               `https://plausible.io/js/script.manual.js` или
 *               `https://<свой-plausible>/js/script.manual.js`.
 *
 * 🔴 ТОЛЬКО ВАРИАНТ `manual` — ЭТО НЕ ВКУС, А ОБЕЩАНИЕ. Обычный скрипт сам
 * шлёт просмотр с `location.href`, а в адресе диагноста лежит `?pain=…` —
 * список отмеченных бед человека. Ручной вариант молчит, пока его не позовут,
 * и зовём его только мы, с адресом без параметров (`logic/track.ts`). Сборка
 * с другим файлом — в том числе `script.manual.<расширение>.js` — падает
 * (`analyticsScriptTag`), а не выкатывается.
 *
 * ПОЧЕМУ ФАЙЛ, А НЕ ПЕРЕМЕННАЯ ОКРУЖЕНИЯ VITE_*. Из этого конфига читают ДВЕ
 * стороны: плагин сборки (ставит тег) и страница (текст обещания и `track`).
 * Плагин живёт в node, где `import.meta.env` нет; две разные точки чтения —
 * это день, когда тег стоит, а экран обещает «ничего не отправляется». Один
 * файл, один источник — разойтись нечему.
 */
export interface AnalyticsConfig {
  readonly domain: string;
  readonly scriptSrc: string;
}

export const ANALYTICS: AnalyticsConfig = {
  domain: '',
  scriptSrc: '',
};

/**
 * Включена ли аналитика. Половина конфига — это НЕ «включено»: сборка на ней
 * падает (`analyticsScriptTag`), а страница ведёт себя как выключенная.
 */
export function analyticsEnabled(cfg: AnalyticsConfig = ANALYTICS): boolean {
  return cfg.domain.trim() !== '' && cfg.scriptSrc.trim() !== '';
}

/** Имя сайта в Plausible: хосты через запятую (так Plausible шлёт в несколько сайтов). */
const DOMAIN_RE = /^[a-z0-9.-]+(,[a-z0-9.-]+)*$/;

/**
 * Единственное разрешённое имя файла скрипта — ЦЕЛИКОМ, последним сегментом пути.
 *
 * 🔴 НЕ РЕГУЛЯРКА «содержит `.manual`». Прежняя проверка принимала
 * `script.manual.outbound-links.js`, `script.outbound-links.manual.js`,
 * `.file-downloads`, `.tagged-events`, `.pageview-props`, `.hash`. Каждое
 * расширение Plausible — это свой сбор МИМО `track()`: outbound-links сам шлёт
 * `Outbound Link: Click` с `props.url = href`, а кнопка связи ведёт на
 * `t.me/…?text=<сумма, симптомы, штат>` — весь расчёт человека уехал бы в
 * Plausible, хотя код страницы не звал ничего. Разрешённый список расширений
 * пришлось бы сверять с каждым новым релизом Plausible; ровно одно имя
 * сверять не с чем.
 *
 * Новый формат Plausible (`pa-<id>.js`, настройки в кабинете) тоже не
 * проходит: какие расширения в нём включены, решает кабинет, а не этот файл.
 */
const MANUAL_SCRIPT_FILE = 'script.manual.js';

/**
 * Тег скрипта для index.html. Пустая строка — аналитика выключена.
 *
 * Бросает на любом конфиге, который выкатил бы не то, что обещано: половина
 * полей, http, чужой вариант скрипта, кавычки в значениях. Падение сборки
 * дешевле тихой утечки выборов человека в чужой лог.
 */
export function analyticsScriptTag(cfg: AnalyticsConfig = ANALYTICS): string {
  const domain = cfg.domain.trim();
  const src = cfg.scriptSrc.trim();
  if (domain === '' && src === '') return '';
  if (domain === '' || src === '') {
    throw new Error('analytics: заполнено одно поле из двух — нужны и domain, и scriptSrc (или оба пустые)');
  }
  if (!DOMAIN_RE.test(domain)) {
    throw new Error(`analytics: domain «${domain}» — ожидается имя хоста, например diagnost.example.com`);
  }
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    throw new Error(`analytics: scriptSrc «${src}» — не адрес`);
  }
  if (url.protocol !== 'https:') {
    throw new Error('analytics: scriptSrc только https');
  }
  if (url.search !== '' || url.hash !== '' || /["'<>\s]/.test(src)) {
    throw new Error('analytics: scriptSrc без параметров, якоря и кавычек');
  }
  /**
   * Сверяется ИСХОДНАЯ строка, а не только разобранный `URL`: разбор
   * нормализует путь (`/x.js/../script.manual.js`, `\`, `%2e`), и замок,
   * глядящий на нормализованное, пропустил бы то, чего в конфиге глазами не
   * видно. Адрес обязан быть уже в каноническом виде.
   */
  if (url.href !== src || url.username !== '' || url.password !== '') {
    throw new Error(`analytics: scriptSrc «${src}» — нужен канонический адрес без логина, «..» и обратных слэшей`);
  }
  const file = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
  if (file !== MANUAL_SCRIPT_FILE) {
    throw new Error(
      `analytics: файл скрипта «${file}» — разрешён ровно ${MANUAL_SCRIPT_FILE}. Обычный шлёт location.href вместе с ?pain=, расширения (outbound-links и др.) — адреса кнопок с расчётом`,
    );
  }
  return `<script defer data-domain="${domain}" src="${src}"></script>`;
}
