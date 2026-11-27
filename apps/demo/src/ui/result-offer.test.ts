/**
 * ЗАМОК НА ВСТАВКУ СТРОКИ ПЛАТНОЙ СТУПЕНИ В ЭКРАН РЕЗУЛЬТАТА.
 *
 * Боевой `config/offer.ts` пуст, и на нём ветка «цена задана» на экране
 * недостижима. Конфиг подменяется на уровне модуля — боевой файл не трогается
 * — и замок смотрит ту разметку, которую человек увидит в день, когда владелец
 * впишет цену: строка стоит ВНУТРИ блока бесплатного разбора и ПОСЛЕ его
 * кнопки, а не вместо неё.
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
