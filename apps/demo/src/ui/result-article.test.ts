/**
 * ЗАМОК НА ВСТАВКУ СТАТЬИ В ЭКРАН РЕЗУЛЬТАТА.
 *
 * Конфиг статей подменяется МОДУЛЕМ (`vi.mock`) только в этом файле — боевой
 * `articles.ts` остаётся пустым. Без этого замка удаление `<ArticleLink>` из
 * `ResultScreen` не уронило бы ни одного теста: при пустом конфиге блока нет
 * и так. Сцена «пустой конфиг → блока нет» на самом экране — в
 * `result-article-empty.test.ts`.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { SYMPTOMS } from '../config/symptoms.js';
import { mainSymptom } from '../logic/articles.js';
import { estimate, type ScaleAnswers } from '../logic/estimate.js';
import { ResultScreen } from './ResultScreen.js';

vi.mock('../config/articles.js', async (orig) => {
  const real = await orig<typeof import('../config/articles.js')>();
  const { SYMPTOMS: all } = await import('../config/symptoms.js');
  return {
    ...real,
    ARTICLES: Object.fromEntries(all.map((s, i) => [s.id, { title: `Статья-${s.id}`, url: `https://example.com/a/${i}` }])),
  };
});

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };
const symptomIds = ['chat-leads', 'owner-decides-all', 'manual-report'];

describe('экран результата со статьями в конфиге', () => {
  it('рисует блок со ссылкой на статью главного симптома', () => {
    const html = renderToStaticMarkup(
      createElement(ResultScreen, {
        symptomIds,
        scale,
        onRestart: () => {},
        onBackToScale: () => {},
        refinements: {},
        onRefinements: () => {},
      }),
    );
    const main = mainSymptom(estimate(symptomIds, scale))!;
    const i = SYMPTOMS.findIndex((s) => s.id === main);
    expect(html).toContain(COPY.article.title);
    expect(html).toContain(`href="https://example.com/a/${i}?utm_source=diagnost"`);
    expect(html).toContain(`Статья-${main}`);
  });
});
