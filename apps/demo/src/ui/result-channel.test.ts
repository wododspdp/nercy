/**
 * REGRESSION TEST FOR THE "AUTHOR'S CHANNEL" LINK BELOW THE ESTIMATE.
 *
 * 🔴 THE URL IS COMPARED WITH A LITERAL, NOT WITH `COPY.channel.url`.
 * Comparing with the same constant the markup is rendered from would pass for
 * any replacement of it: the source and the judge would coincide. The literal
 * here is a second, independent place, and a URL change must go through both
 * deliberately.
 *
 * The screen is rendered statically, as in `result-cta.test.ts`: the link is
 * in the very first frame, and that is what the person sees. The file is
 * `.test.ts`, not `.tsx`: the root `vitest.config.ts` only collects `.test.ts`.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import type { ScaleAnswers } from '../logic/estimate.js';
import { ResultScreen } from './ResultScreen.js';

/** The named invite link of the @example_channel channel for the diagnostic — and only that one. */
const CHANNEL_URL = 'https://t.me/+INVITE_CODE';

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

interface Anchor {
  cls: string;
  href: string;
  label: string;
  target: string;
  rel: string;
  /** position in the markup — to check the order */
  at: number;
}

/** All links on the screen. The attribute name is matched at a boundary: `data-href` is not taken for `href`. */
function anchors(html: string): Anchor[] {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => {
    const attrs = m[1]!;
    const attr = (name: string): string =>
      new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1] ?? '';
    return {
      cls: attr('class'),
      href: attr('href').replace(/&amp;/g, '&'),
      label: m[2]!.replace(/<[^>]*>/g, '').trim(),
      target: attr('target'),
      rel: attr('rel'),
      at: m.index!,
    };
  });
}

function channel(html: string): Anchor {
  const found = anchors(html).filter((a) => a.label === COPY.channel.button);
  expect(found, 'ссылки на канал нет на экране результата').toHaveLength(1);
  return found[0]!;
}

describe('ссылка на канал автора под расчётом', () => {
  it('ссылка на канал есть на экране результата, с подписью и пояснением', () => {
    const html = markup();
    const a = channel(html);
    expect(a.label).toBe('Читать канал');
    expect(html, 'пояснение к ссылке пропало').toContain(COPY.channel.lead);
  });

  it('адрес канала — ровно именная ссылка-приглашение', () => {
    expect(COPY.channel.url).toBe(CHANNEL_URL);
    expect(channel(markup()).href).toBe(CHANNEL_URL);
  });

  /**
   * The first screen promises "nothing is sent". The source is already built
   * into the invite — an appended tag or the estimate in the URL would end up
   * in someone else's logs.
   */
  it('в адресе канала нет ни параметров, ни якоря', () => {
    const url = new URL(channel(markup()).href);
    expect(url.protocol).toBe('https:');
    expect(url.host).toBe('t.me');
    expect(url.search, 'к адресу канала дописаны параметры').toBe('');
    expect(url.hash, 'к адресу канала дописан якорь').toBe('');
  });

  it('открывается в новой вкладке и без доступа к открывшей странице', () => {
    const { target, rel } = channel(markup());
    expect(target, 'в том же окне расчёт человека стирается').toBe('_blank');
    expect(rel.split(/\s+/)).toContain('noopener');
    expect(rel.split(/\s+/), 'адрес страницы с расчётом уходит в t.me').toContain('noreferrer');
  });

  /**
   * Being secondary is a property of the markup, not only of style: the primary
   * button class paints the link red, and two equal actions split attention in
   * half.
   */
  it('ссылка вторична: не несёт класса основной кнопки и стоит после неё', () => {
    const html = markup();
    const ch = channel(html);
    expect(ch.cls.split(/\s+/), 'ссылка на канал оделась основной кнопкой').not.toContain('cta');
    const main = anchors(html).find((a) => a.cls.split(/\s+/).includes('cta'));
    if (main) expect(ch.at, 'канал стоит раньше основной кнопки').toBeGreaterThan(main.at);
  });
});
