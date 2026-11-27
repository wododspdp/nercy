/**
 * ЗАМОК: ОБЕЩАНИЕ ПЕРВОГО ЭКРАНА СООТВЕТСТВУЕТ РЕЖИМУ МЕТРИК.
 *
 * Метрики выключены — экран говорит «ничего не отправляется», и это правда:
 * `track` — no-op, тега скрипта нет. Метрики включены — уходят события, и
 * прежняя фраза становится ложью; экран обязан сказать, что именно уходит.
 *
 * Проверяется РАЗМЕТКА экрана (`renderToStaticMarkup`), а не только тексты в
 * `copy.ts`: выбор ветки живёт в `SymptomsScreen`, и замок на копию его бы не
 * увидел.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalyticsConfig } from '../config/analytics.js';
import { COPY } from '../config/copy.js';
import { FUNNEL_EVENTS, type FunnelEvent } from '../logic/track.js';

const ENABLED: AnalyticsConfig = {
  domain: 'diagnost.example.org',
  scriptSrc: 'https://plausible.example.org/js/script.manual.js',
};

async function firstScreen(enabled: boolean): Promise<string> {
  vi.resetModules();
  if (enabled) {
    vi.doMock('../config/analytics.js', async (importOriginal) => {
      const orig = await importOriginal<typeof import('../config/analytics.js')>();
      return {
        ...orig,
        ANALYTICS: ENABLED,
        analyticsEnabled: (cfg: AnalyticsConfig = ENABLED) => orig.analyticsEnabled(cfg),
      };
    });
  }
  const { SymptomsScreen } = await import('./SymptomsScreen.js');
  return renderToStaticMarkup(createElement(SymptomsScreen, { selected: [], onToggle: () => {}, onNext: () => {} }));
}

afterEach(() => {
  vi.doUnmock('../config/analytics.js');
  vi.resetModules();
});

describe('обещание первого экрана по режиму метрик', () => {
  it('метрики выключены — прежнее «ничего не отправляется»', async () => {
    const html = await firstScreen(false);
    expect(html).toContain(COPY.symptoms.hint);
    expect(html).not.toContain(COPY.symptoms.hintCounted);
  });

  it('метрики включены — говорим, какие шаги считаем, без ответов и без cookie', async () => {
    const html = await firstScreen(true);
    expect(html).toContain(COPY.symptoms.hintCounted);
    expect(html, 'при включённых метриках «ничего не отправляется» — ложь').not.toContain('ничего не отправляется');
  });

  it('тексты обещаний говорят то, что есть', () => {
    expect(COPY.symptoms.hint).toContain('ничего не отправляется');
    expect(COPY.symptoms.hintCounted).not.toContain('ничего не отправляется');
    expect(COPY.symptoms.hintCounted).toContain('ответы не отправляются');
    expect(COPY.symptoms.hintCounted).toContain('без cookie');
    expect(COPY.symptoms.hintCounted).toContain('без ответов');
  });

  /**
   * 🔴 КАЖДОЕ, ЧТО УХОДИТ, НАЗВАНО. Прежний текст «видим только, сколько
   * людей дошли до конца» молчал о просмотре и о кликах contact/pdf/share/offer,
   * хотя они уходят. Таблица идёт ОТ списка событий `track.ts`: новое событие
   * без фразы здесь краснеет, а не уезжает молча мимо обещания.
   */
  const ФРАЗА_СОБЫТИЯ: Record<FunnelEvent | 'pageview', string> = {
    pageview: 'открыли страницу',
    received: 'смотрели пересланный расчёт',
    start: 'начали',
    finish: 'дошли до расчёта',
    contact: 'нажали кнопки',
    pdf: 'нажали кнопки',
    share: 'нажали кнопки',
    offer: 'нажали кнопки',
  };

  it('обещание называет каждое событие, которое уходит', () => {
    for (const event of ['pageview', ...FUNNEL_EVENTS] as const) {
      const фраза = ФРАЗА_СОБЫТИЯ[event];
      expect(фраза, `событие «${event}» не описано в обещании`).toBeTruthy();
      expect(COPY.symptoms.hintCounted, `событие «${event}»`).toContain(фраза);
    }
    // «до конца» — ровно та неточность, которую заменили
    expect(COPY.symptoms.hintCounted).not.toMatch(/только, сколько людей дошли до конца/);
  });
});
