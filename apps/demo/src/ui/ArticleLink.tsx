/**
 * "READ ABOUT THE MAIN ISSUE" — a single link to the article for the top symptom.
 *
 * Deliberately hook-free: the repo has no DOM for tests, so the regression test
 * calls the component as a function / via static render and checks WHERE the
 * link points, not just that a class is present. Article selection lives in
 * `logic/articles.ts`.
 *
 * If no computed symptom has an article, the block is not rendered at all: an
 * empty "Read" heading without a link looks unfinished.
 */
import type { Article } from '../config/articles.js';
import { COPY } from '../config/copy.js';
import { symptomById } from '../config/symptoms.js';
import { pickArticle } from '../logic/articles.js';
import type { Estimate } from '../logic/estimate.js';

export interface ArticleLinkProps {
  est: Estimate;
  /** test seam; defaults to the production `ARTICLES` */
  articles?: Readonly<Record<string, Article>>;
  /** test seam; defaults to the production `ARTICLE_HOSTS` */
  hosts?: readonly string[];
  /** opened via a forwarded link: "in this estimate", not "in yours" */
  received?: boolean;
}

export function ArticleLink({ est, articles, hosts, received = false }: ArticleLinkProps): JSX.Element | null {
  const picked = pickArticle(est, articles, hosts);
  if (picked === null) return null;
  const симптом = symptomById(picked.symptomId)?.title ?? '';
  return (
    <section className="block article" aria-labelledby="article-title" data-symptom={picked.symptomId}>
      <h2 className="btitle" id="article-title">{COPY.article.title}</h2>
      <p className="note">
        {received
          ? picked.isMain
            ? COPY.received.articleLeadMain(симптом)
            : COPY.received.articleLeadNext(симптом)
          : picked.isMain
            ? COPY.article.leadMain(симптом)
            : COPY.article.leadNext(симптом)}
      </p>
      {/* new tab: the estimate lives in page memory and must not be lost;
          noreferrer — the diagnostic URL carries the answers (`?pain=`) */}
      <a className="article-link" href={picked.href} target="_blank" rel="noopener noreferrer">
        {picked.title}
      </a>
    </section>
  );
}
