/**
 * REGRESSION TEST FOR THE PAID-TIER LINE INSERTED INTO THE RESULT SCREEN.
 *
 * With an empty `config/offer.ts` the "price is set" branch is unreachable on
 * the screen. The config is therefore mocked at module level — the production
 * file is not touched — and the test looks at the markup a person sees when a
 * price is configured: the line sits INSIDE the free-review block and AFTER
 * its button, not instead of it.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import type { ScaleAnswers } from '../logic/estimate.js';

vi.mock('../config/offer.js', () => ({ OFFER: { price: '$900', url: 'https://example.com/map' } }));

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };

describe('строка платной ступени на экране', () => {
  it('с заданной ценой стоит в блоке разбора, под его кнопкой', async () => {
    const { ResultScreen } = await import('./ResultScreen.js');
    const html = renderToStaticMarkup(
      createElement(ResultScreen, {
        symptomIds: ['chat-leads', 'owner-decides-all'],
        scale,
        onRestart: () => {},
        onBackToScale: () => {},
        refinements: {},
        onRefinements: () => {},
      }),
    );
    const close = /<section class="close">([\s\S]*?)<\/section>/.exec(html);
    expect(close, 'блока бесплатного разбора нет').not.toBeNull();
    const блок = close![1]!;
    const строка = блок.indexOf('class="offer"');
    expect(строка, 'строки платной ступени нет в блоке разбора').toBeGreaterThanOrEqual(0);
    expect(блок).toContain(COPY.offer.line('$900'));
    expect(блок).toMatch(/href="https:\/\/example.com\/map"/);
    const кнопка = блок.search(/class="cta"|class="note muted"/);
    expect(кнопка, 'у блока разбора пропал выход').toBeGreaterThanOrEqual(0);
    expect(строка, 'платная строка встала над бесплатным предложением').toBeGreaterThan(кнопка);
  });
});
