/**
 * ЗАМОК НА ВЕТКУ «АДРЕСОВ НЕ ОСТАЛОСЬ».
 *
 * 🔴 ЗАВЕДЁН ПО ВТОРОМУ РЕВЬЮ. Строку-заглушку стерегла проверка её длины в
 * `consistency.test.ts` — а сам рендер не стерёг никто: ревью удалило вывод
 * заглушки из разметки, и все 248 тестов остались зелёными. Замок на длину
 * строки, которую никто не показывает, — украшение счёта, а не защита.
 *
 * Ветка недостижима на боевой настройке (пока задан хоть один адрес), поэтому
 * канал подменяется на уровне модуля: единственный способ увидеть ту разметку,
 * которую увидит человек в день, когда оба адреса опустеют.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import type { ScaleAnswers } from '../logic/estimate.js';

vi.mock('../logic/contact.js', async (importOriginal) => {
  const настоящий = await importOriginal<typeof import('../logic/contact.js')>();
  return { ...настоящий, buildCtaTarget: () => null };
});

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };

async function markup(): Promise<string> {
  const { ResultScreen } = await import('./ResultScreen.js');
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds: ['chat-leads', 'owner-decides-all'],
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

describe('когда не задано ни одного адреса', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('кнопки-обманки на экране нет', async () => {
    const html = await markup();
    const anchor = [...html.matchAll(/<a\b([^>]*)>/g)].find((m) =>
      /(?:^|\s)class="[^"]*\bcta\b[^"]*"/.test(m[1]!),
    );
    expect(anchor, 'кнопка нарисована без адреса — ссылка в никуда').toBeUndefined();
  });

  it('вместо кнопки человек видит объяснение, а не пустое место', async () => {
    const html = await markup();
    expect(COPY.cta.noContact.trim().length, 'сцена бессмысленна: заглушка пуста').toBeGreaterThan(10);
    expect(html, 'заглушка не выведена — под расчётом просто пусто').toContain(COPY.cta.noContact);
  });
});
