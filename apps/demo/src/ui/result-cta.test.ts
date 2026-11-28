/**
 * REGRESSION TEST FOR THE MARKUP OF THE BUTTON BELOW THE ESTIMATE.
 *
 * 🔴 ADDED AFTER A CHANGE BROKE THE SCREEN WITHOUT FAILING A SINGLE TEST. The
 * channel selection logic was locked in `contact.ts`, but nobody checked the
 * markup: replacing the label with `COPY.cta.button` brought back a "Write in
 * Telegram" button that opens a form on a page — the very defect the change
 * was meant to fix — and all tests stayed green. The same went for `href`.
 *
 * 🔴 THE TEST BRANCHES BY CHANNEL, NOT BY TODAY'S CONFIG. A first version
 * treated as a property of the SCREEN what holds only for the "page" branch —
 * and on the day a handle is configured (which the comment in `copy.ts`
 * explicitly asks for) the suite would fail on correct code, with a message
 * that is also false: "the button promises a messenger but opens a page". The
 * estimate goes into the messenger DELIBERATELY — the text sits in the input
 * field and the person sees it; nothing goes into the address bar.
 *
 * The screen is rendered statically (`renderToStaticMarkup`): effects are not
 * needed — the button is in the very first frame, and that is what the person
 * sees.
 *
 * The file is deliberately `.test.ts`, not `.tsx`: the root
 * `vitest.config.ts` only collects files ending in `.test.ts`, and a test in
 * `.tsx` would not run at all — silently, which is worse than having no test.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { buildCtaTarget } from '../logic/contact.js';
import { estimate, type ScaleAnswers } from '../logic/estimate.js';
import { ResultScreen } from './ResultScreen.js';

const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };
const symptomIds = ['chat-leads', 'owner-decides-all', 'manual-report'];

function markup(): string {
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds,
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

/**
 * Parses the link-button. Attribute order and nested tags inside the label
 * are harmless markup changes: a rigid pattern failed every check with a
 * false "the button is not in the markup at all". The attribute name is
 * matched at a boundary, otherwise `data-href` would be caught instead of
 * `href`.
 */
function cta(html: string): { href: string; label: string; target: string; rel: string } {
  const anchor = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].find((m) =>
    /(?:^|\s)class="[^"]*\bcta\b[^"]*"/.test(m[1]!),
  );
  expect(anchor, 'кнопки под расчётом нет в разметке вовсе').toBeDefined();
  const attrs = anchor![1]!;
  const at = (name: string): string =>
    new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1] ?? '';
  return {
    href: at('href'),
    label: anchor![2]!.replace(/<[^>]*>/g, '').trim(),
    target: at('target'),
    rel: at('rel'),
  };
}

describe('кнопка под расчётом в разметке', () => {
  const est = estimate(symptomIds, scale);
  const цель = buildCtaTarget(est, scale)!;

  it('сцена осмысленна: расчёт непуст и кнопке есть куда вести', () => {
    expect(est.lines.length, 'пустой расчёт — проверять было бы нечего').toBeGreaterThan(0);
    expect(цель, 'ни один адрес не задан — замок смотрел бы в пустоту').not.toBeNull();
  });

  it('в разметку уходит именно тот адрес, что собрала логика', () => {
    expect(cta(markup()).href).toBe(цель.href);
  });

  it('подпись в разметке — та, что назвала цель, а не зашитая', () => {
    const { label } = cta(markup());
    expect(label).toBe(цель.label);
    if (цель.kind === 'site') {
      expect(label, 'кнопка обещает мессенджер, а открывает страницу').not.toBe(COPY.cta.button);
    } else {
      expect(label, 'кнопка ведёт в мессенджер — так и должна называться').toBe(COPY.cta.button);
    }
  });

  /**
   * Navigating in the same window erases the estimate: the state lives in
   * memory and the person has no way back to their numbers. `noreferrer` is
   * checked separately and as a whole token: it is what keeps the diagnostic
   * URL out of the receiving side's logs, and a substring check also accepted
   * a junk value such as `xnoopener-nope`.
   */
  it('открывается в новой вкладке, без доступа к открывшей странице и без Referer', () => {
    const { target, rel } = cta(markup());
    expect(target).toBe('_blank');
    const токены = rel.split(/\s+/);
    expect(токены, 'без noopener открытая вкладка получает доступ к этой').toContain('noopener');
    expect(токены, 'без noreferrer адрес диагноста уходит принимающей стороне').toContain('noreferrer');
  });

  /**
   * The first-screen promise ("nothing is sent — your browser does the
   * computing") must hold at the DOM output, not only in logic. For the
   * messenger it is the opposite: the estimate text is sent DELIBERATELY and
   * must be in place — otherwise the conversation starts with "tell us about
   * yourself".
   */
  it('в адресе из разметки расчёт есть ровно там, где задуман', () => {
    const открытым = decodeURIComponent(cta(markup()).href);
    if (цель.kind === 'site') {
      expect(открытым, 'сумма ушла в адресную строку').not.toContain('Вышло');
      expect(открытым, 'штат ушёл в адресную строку').not.toContain('В компании');
      for (const l of est.lines) {
        expect(открытым, `название проблемы «${l.title}» ушло в адресную строку`).not.toContain(l.title);
      }
    } else {
      expect(открытым, 'первое сообщение без цифр — разговор начнётся с нуля').toContain('Вышло');
    }
  });
});
