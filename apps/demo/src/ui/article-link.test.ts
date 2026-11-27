/**
 * REGRESSION TESTS FOR THE MARKUP OF THE "READ ABOUT THE MAIN ISSUE" BLOCK.
 *
 * The selection logic is covered by `logic/articles.test.ts`; here we check
 * that EXACTLY the picked link reaches the markup, in a new tab and without a
 * Referer, and that an empty config renders no block at all. The config is
 * replaced via the `articles` prop.
 *
 * The insertion into `ResultScreen` itself is covered by
 * `result-article.test.ts` (there the config is replaced as a module — the
 * screen has no prop for articles, and adding one for a test would change the
 * screen's contract).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Article } from '../config/articles.js';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { symptomById } from '../config/symptoms.js';
import { mainSymptom, rankSymptoms } from '../logic/articles.js';
import { estimate, type ScaleAnswers } from '../logic/estimate.js';
import { ArticleLink } from './ArticleLink.js';

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };
const est = estimate(['chat-leads', 'owner-decides-all', 'manual-report', 'late-payments'], scale);
const ranked = rankSymptoms(est);

const render = (articles: Readonly<Record<string, Article>>): string =>
  renderToStaticMarkup(createElement(ArticleLink, { est, articles }));

function link(html: string): { href: string; target: string; rel: string; text: string } {
  const m = /<a\b([^>]*)>([\s\S]*?)<\/a>/.exec(html);
  expect(m, 'ссылки на статью нет в разметке').not.toBeNull();
  const at = (name: string): string => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(m![1]!)?.[1] ?? '';
  return { href: at('href').replace(/&amp;/g, '&'), target: at('target'), rel: at('rel'), text: m![2]!.trim() };
}

describe('блок «Почитать про главное»', () => {
  it('сцена: в расчёте не меньше трёх посчитанных симптомов', () => {
    expect(ranked.length).toBeGreaterThanOrEqual(3);
    expect(ranked[0]).toBe(mainSymptom(est));
  });

  it('пустой конфиг — блока нет вовсе', () => {
    expect(render({})).toBe('');
  });

  it('ссылка — на статью ГЛАВНОГО симптома, в новой вкладке, без Referer', () => {
    const all = Object.fromEntries(ranked.map((id, i) => [id, { title: `Статья ${i}`, url: `https://t.me/example_channel/${i}` }]));
    const html = render(all);
    const a = link(html);
    expect(a.href).toBe('https://t.me/example_channel/0?utm_source=diagnost');
    expect(a.text).toBe('Статья 0');
    expect(a.target).toBe('_blank');
    const rel = a.rel.split(/\s+/);
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
    expect(html).toContain(COPY.article.title);
    expect(html).toContain(COPY.article.leadMain(symptomById(ranked[0]!)!.title));
    expect((html.match(/<a\b/g) ?? []).length, 'ссылка ровно одна').toBe(1);
  });

  it('у главного статьи нет — ссылка на следующий по дороговизне, текст это говорит', () => {
    const cfg = {
      [ranked[1]!]: { title: 'Вторая', url: 'https://example.com/b' },
      [ranked[2]!]: { title: 'Третья', url: 'https://example.com/c' },
    };
    const html = render(cfg);
    expect(link(html).href).toBe('https://example.com/b?utm_source=diagnost');
    expect(html).toContain(COPY.article.leadNext(symptomById(ranked[1]!)!.title));
    expect(html).not.toContain(COPY.article.leadMain(symptomById(ranked[1]!)!.title));
  });
});
