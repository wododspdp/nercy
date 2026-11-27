/**
 * REGRESSION TEST: THE FIRST-SCREEN PROMISE MATCHES THE ANALYTICS MODE.
 *
 * Analytics off — the screen says "nothing is sent", and that is true: `track`
 * is a no-op and there is no script tag. Analytics on — events are sent and
 * the old phrase becomes a lie; the screen must say what exactly is sent.
 *
 * The screen MARKUP is checked (`renderToStaticMarkup`), not just the texts in
 * `copy.ts`: the branch is chosen in `SymptomsScreen`, and a test on the copy
 * alone would not see it.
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
   * 🔴 EVERYTHING THAT IS SENT IS NAMED. The earlier text ("we only see how
   * many people reached the end") said nothing about the page view or the
   * contact/pdf/share/offer clicks, although they are sent. The table is driven
   * BY the event list in `track.ts`: a new event without a phrase fails here
   * instead of silently slipping past the promise.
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
    // "to the end" is exactly the inaccuracy that was replaced
    expect(COPY.symptoms.hintCounted).not.toMatch(/только, сколько людей дошли до конца/);
  });
});
