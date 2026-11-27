/**
 * «ПОЧИТАТЬ ПРО ГЛАВНОЕ» — одна ссылка на статью по главному симптому.
 *
 * Без хуков намеренно: в репо нет DOM для тестов, а так замок вызывает
 * компонент как функцию / статическим рендером и проверяет, КУДА ведёт ссылка,
 * а не только наличие класса. Выбор статьи живёт в `logic/articles.ts`.
 *
 * Нет статьи ни по одному посчитанному симптому — блока нет вовсе: пустой
 * заголовок «Почитать» без ссылки читается как недоделка.
 */
import type { Article } from '../config/articles.js';
import { COPY } from '../config/copy.js';
import { symptomById } from '../config/symptoms.js';
import { pickArticle } from '../logic/articles.js';
import type { Estimate } from '../logic/estimate.js';

export interface ArticleLinkProps {
  est: Estimate;
  /** точка подмены для тестов; по умолчанию — боевой `ARTICLES` */
  articles?: Readonly<Record<string, Article>>;
  /** точка подмены для тестов; по умолчанию — боевой `ARTICLE_HOSTS` */
  hosts?: readonly string[];
  /** открыт по пересланной ссылке: «в этом расчёте», а не «в вашем» */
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
      {/* новая вкладка: расчёт живёт в памяти страницы и не должен теряться;
          noreferrer — адрес диагноста несёт ответы (`?pain=`) */}
      <a className="article-link" href={picked.href} target="_blank" rel="noopener noreferrer">
        {picked.title}
      </a>
    </section>
  );
}
