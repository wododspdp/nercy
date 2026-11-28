/**
 * ARTICLES BY SYMPTOM. Edited by the site owner.
 *
 * Requirement: the result shows a link to an article about the person's main
 * symptom. The diagnostic feeds the channel, the channel feeds the diagnostic.
 *
 * 🔴 EMPTY BY DEFAULT. There are no articles yet — and titles or addresses must
 * not be invented: a link to a non-existent post is worse than no link. While the
 * map is empty, the "read about the main issue" block on the result screen is NOT
 * RENDERED at all.
 *
 * How to add an article — one line per symptom, the key is an `id` from `symptoms.ts`:
 *
 *   'chat-leads': { title: 'Почему заявки из личных чатов теряются', url: 'https://t.me/<channel>/<number>' },
 *
 * Constraints (held by the lock `articles.test.ts`; a violation fails the build):
 *   · the key must be an existing symptom (otherwise a typo would silently show nothing);
 *   · the address must be `https://`, with the WHOLE host from `ARTICLE_HOSTS` (not a
 *     suffix: `evilexample.com` and `example.com.evil.com` do not pass), no login or port;
 *   · nothing about the person's answers goes into the address — only
 *     `utm_source=diagnost` is appended (see `logic/articles.ts`).
 */

export interface Article {
  /** article title — as written in the post itself */
  title: string;
  /** full address, `https://` and a host from `ARTICLE_HOSTS` */
  url: string;
}

/**
 * Host allow-list. The comparison is an EXACT host name match.
 * A subdomain (`blog.example.com`) must be added here as a separate entry — this
 * is deliberate: a suffix comparison lets lookalike domains through.
 */
export const ARTICLE_HOSTS: readonly string[] = ['example.com', 't.me'];

/** symptomId → article. Empty until the owner provides a list of articles. */
export const ARTICLES: Readonly<Record<string, Article>> = {};
