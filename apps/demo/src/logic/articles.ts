/**
 * ARTICLE FOR THE MAIN SYMPTOM. Pure functions, no React.
 *
 * The "main symptom" is the symptom of the most expensive NON-absorbed estimate line.
 *
 *  · Cost is measured by the UPPER bound of the line's money (`amount.high`),
 *    i.e. the number the user sees in the breakdown AFTER their refinements and
 *    caps. Not by `baseHigh`: that one only keeps lines from jumping under the
 *    finger, while "main" must match the money on screen.
 *  · Absorbed lines (`absorbed`) do not take part at all: their node is already
 *    counted by a more expensive symptom and they are not in the total — calling
 *    one of them "main" would contradict our own header.
 *  · TIES (a common case: two symptoms of the same severity in one channel give
 *    identical sums) are broken by ORDER IN `SYMPTOMS` — earlier in the list
 *    means higher. Not by click order or order in the URL: the same
 *    `?pain=...` link must give the same article for everyone.
 */
import { ARTICLE_HOSTS, ARTICLES, type Article } from '../config/articles.js';
import { SYMPTOMS } from '../config/symptoms.js';
import type { Estimate } from './estimate.js';

const CONFIG_ORDER = new Map(SYMPTOMS.map((s, i) => [s.id, i]));
const orderOf = (id: string): number => CONFIG_ORDER.get(id) ?? Number.MAX_SAFE_INTEGER;

/** Symptoms of the counted lines from most to least expensive, without duplicates. */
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

/** Main symptom of the estimate, or `null` if there are no counted lines. */
export function mainSymptom(est: Estimate): string | null {
  return rankSymptoms(est)[0] ?? null;
}

/**
 * Whether an article URL is allowed.
 *
 * 🔴 THE HOST IS COMPARED EXACTLY. A suffix check (`endsWith('example.com')`)
 * lets `evilexample.com` through, and a substring check lets `example.com.evil.com`
 * through. The host name is taken by parsing the URL the way a browser sees it:
 * for `https://example.com@evil.com` the host is `evil.com`, and such a URL is
 * rejected. Credentials and a non-default port are forbidden: in a link from the
 * config they can only appear by mistake or forgery.
 */
export function isAllowedArticleUrl(url: string, hosts: readonly string[] = ARTICLE_HOSTS): boolean {
  // whitespace and line breaks — including at the edges, which `new URL` would silently trim
  if (typeof url !== 'string' || /\s/.test(url)) return false;
  // the scheme is checked on the RAW string: parsing would lowercase `HTTPS:`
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
 * The source tag, and nothing else.
 *
 * 🔴 ANSWERS NEVER GO INTO THE ARTICLE URL. The first screen promises "nothing
 * is sent"; neither the sum, nor the symptoms, nor the headcount is put in the
 * URL. Exactly `utm_source=diagnost` is appended: the link opens with
 * `rel="noreferrer"` (the diagnostic's URL carries `?pain=...`, i.e. the answers,
 * and must not leak to a third-party server via Referer), so without the tag the
 * channel would never learn that the reader came from the diagnostic — and
 * "the diagnostic feeds the channel" cannot be checked without measurement.
 * The tag is the same for everyone and says nothing about the person.
 */
export const ARTICLE_UTM: Readonly<Record<string, string>> = { utm_source: 'diagnost' };

export function articleHref(url: string): string {
  const u = new URL(url);
  for (const [k, v] of Object.entries(ARTICLE_UTM)) u.searchParams.set(k, v);
  return u.toString();
}

export interface PickedArticle {
  /** the symptom the article belongs to */
  symptomId: string;
  /** true — this is the main symptom; false — fallback to the next most expensive one */
  isMain: boolean;
  title: string;
  href: string;
}

/**
 * Article for the result screen: for the main symptom, or, if it has none, for
 * the next most expensive symptom that has one. If none has one — `null`, and
 * the block is not rendered. An entry with an empty title or a disallowed URL
 * counts as missing: a broken config line must not reach the screen even past the lock.
 *
 * `articles` and `hosts` are substitution points for tests: the production
 * config is empty, so otherwise there would be nothing to test the rule with.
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
