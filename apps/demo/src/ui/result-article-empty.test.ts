/**
 * ЭКРАН РЕЗУЛЬТАТА С ПУСТЫМ КОНФИГОМ СТАТЕЙ — блока «Почитать про главное» нет.
 *
 * Конфиг подменяется модулем на ЗАВЕДОМО пустой, а не читается боевой: когда
 * владелец впишет статьи, этот замок не должен покраснеть на исправном коде.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { SYMPTOMS } from '../config/symptoms.js';
import type { ScaleAnswers } from '../logic/estimate.js';
import { ResultScreen } from './ResultScreen.js';

vi.mock('../config/articles.js', async (orig) => ({
  ...(await orig<typeof import('../config/articles.js')>()),
  ARTICLES: {},
}));

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };

describe('экран результата без статей', () => {
  it('блока нет вовсе — ни заголовка, ни ссылки', () => {
    const html = renderToStaticMarkup(
      createElement(ResultScreen, {
        symptomIds: SYMPTOMS.map((s) => s.id),
        scale,
        onRestart: () => {},
        onBackToScale: () => {},
        refinements: {},
        onRefinements: () => {},
      }),
    );
    expect(html.length, 'экран вообще отрисовался').toBeGreaterThan(1000);
    expect(html).not.toContain(COPY.article.title);
    expect(html).not.toContain('article-link');
  });
});
