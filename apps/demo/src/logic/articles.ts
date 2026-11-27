/**
 * СТАТЬЯ ПО ГЛАВНОМУ СИМПТОМУ. Чистые функции, без React.
 *
 * «Главный симптом» — симптом самой дорогой НЕ поглощённой строки расчёта.
 *
 *  · Дороговизна — по ВЕРХНЕЙ границе денег строки (`amount.high`), то есть по
 *    тому числу, которое человек видит в разбивке ПОСЛЕ своих уточнений и
 *    потолков. Не по `baseHigh`: тот нужен только чтобы строки не прыгали из-под
 *    пальца, а «главное» обязано совпадать с деньгами на экране.
 *  · Поглощённые строки (`absorbed`) не участвуют вовсе: их узел уже посчитан
 *    более дорогим симптомом, в сумму они не входят — назвать такое «главным»
 *    значило бы спорить с собственной шапкой.
 *  · РАВЕНСТВО (частый случай: два симптома одной тяжести в одном канале дают
 *    побуквенно одинаковые суммы) решается ПОРЯДКОМ В `SYMPTOMS` — раньше в
 *    списке, значит выше. Не порядком кликов и не порядком в адресе: одна и та же
 *    ссылка `?pain=...` обязана давать одну и ту же статью у всех.
 */
import { ARTICLE_HOSTS, ARTICLES, type Article } from '../config/articles.js';
import { SYMPTOMS } from '../config/symptoms.js';
import type { Estimate } from './estimate.js';

const CONFIG_ORDER = new Map(SYMPTOMS.map((s, i) => [s.id, i]));
const orderOf = (id: string): number => CONFIG_ORDER.get(id) ?? Number.MAX_SAFE_INTEGER;

/** Симптомы посчитанных строк от самого дорогого к самому дешёвому, без повторов. */
export function rankSymptoms(est: Estimate): string[] {
  const lines = est.lines
    .filter((l) => !l.absorbed)
    .slice()
    .sort((a, b) => b.amount.high - a.amount.high || orderOf(a.symptomId) - orderOf(b.symptomId));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    if (seen.has(l.symptomId)) continue;
    seen.add(l.symptomId);
    out.push(l.symptomId);
  }
  return out;
}

/** Главный симптом расчёта или `null`, если посчитанных строк нет. */
export function mainSymptom(est: Estimate): string | null {
  return rankSymptoms(est)[0] ?? null;
}

/**
 * Допустим ли адрес статьи.
 *
 * 🔴 ХОСТ СРАВНИВАЕТСЯ ЦЕЛИКОМ. Суффиксная проверка (`endsWith('example.com')`)
 * пропускает `evilexample.com`, а проверка вхождением — `example.com.evil.com`.
 * Имя хоста берётся разбором адреса, как его увидит браузер: у
 * `https://example.com@evil.com` хост — `evil.com`, и такой адрес не проходит.
 * Логин/пароль и нестандартный порт запрещены: в ссылке из конфига им
 * взяться неоткуда, кроме как по ошибке или подлогу.
 */
export function isAllowedArticleUrl(url: string, hosts: readonly string[] = ARTICLE_HOSTS): boolean {
  // пробелы и переводы строк — в том числе по краям, которые `new URL` молча срезал бы
  if (typeof url !== 'string' || /\s/.test(url)) return false;
  // схема проверяется по СЫРОЙ строке: разбор привёл бы `HTTPS:` к нижнему регистру
  if (!url.startsWith('https://')) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.username === '' &&
    u.password === '' &&
    u.port === '' &&
    hosts.includes(u.hostname)
  );
}

/**
 * Метка источника, и ничего больше.
 *
 * 🔴 ОТВЕТЫ В АДРЕС СТАТЬИ НЕ ИДУТ НИКОГДА. Первый экран обещает «ничего не
 * отправляется»; ни сумма, ни симптомы, ни штат в адрес не кладутся. Дописывается
 * ровно `utm_source=diagnost`: ссылка открывается с `rel="noreferrer"` (адрес
 * диагноста несёт `?pain=...`, то есть ответы, и отдавать его чужому серверу в
 * Referer нельзя), поэтому без метки канал вообще не узнал бы, что читатель
 * пришёл из диагноста, — а «диагност кормит канал» без замера не проверить.
 * Метка одинакова для всех и о человеке не говорит ничего.
 */
export const ARTICLE_UTM: Readonly<Record<string, string>> = { utm_source: 'diagnost' };

export function articleHref(url: string): string {
  const u = new URL(url);
  for (const [k, v] of Object.entries(ARTICLE_UTM)) u.searchParams.set(k, v);
  return u.toString();
}

export interface PickedArticle {
  /** симптом, к которому относится статья */
  symptomId: string;
  /** true — это главный симптом; false — фолбэк на следующий по дороговизне */
  isMain: boolean;
  title: string;
  href: string;
}

/**
 * Статья для экрана результата: главного симптома, а если у него статьи нет —
 * следующего по дороговизне, у которого есть. Ни у одного нет — `null`, и блок
 * не рисуется. Запись с пустым заголовком или недопустимым адресом считается
 * отсутствующей: битая строка конфига не должна выйти на экран даже мимо замка.
 *
 * `articles` и `hosts` — точки подмены для тестов: боевой конфиг пуст, и иначе
 * правило выбора было бы нечем проверить.
 */
export function pickArticle(
  est: Estimate,
  articles: Readonly<Record<string, Article>> = ARTICLES,
  hosts: readonly string[] = ARTICLE_HOSTS,
): PickedArticle | null {
  const ranked = rankSymptoms(est);
  for (const id of ranked) {
    if (!Object.prototype.hasOwnProperty.call(articles, id)) continue;
    const a = articles[id]!;
    if (typeof a.title !== 'string' || a.title.trim() === '') continue;
    if (!isAllowedArticleUrl(a.url, hosts)) continue;
    return { symptomId: id, isMain: id === ranked[0], title: a.title.trim(), href: articleHref(a.url) };
  }
  return null;
}
