/**
 * ЗАМОК НА ССЫЛКУ «КАНАЛ АВТОРА» ПОД РАСЧЁТОМ.
 *
 * 🔴 АДРЕС СВЕРЯЕТСЯ С ЛИТЕРАЛОМ, А НЕ С `COPY.channel.url`. Сверка с той же
 * константой, из которой рисуется разметка, зеленела бы при любой её подмене:
 * источник и судья совпали бы. Литерал здесь — второе, независимое место, и
 * правка адреса обязана пройти через оба осознанно.
 *
 * Экран рендерится статически, как в `result-cta.test.ts`: ссылка есть в
 * первом же кадре, и именно её видит человек. Файл — `.test.ts`, а не `.tsx`:
 * корневой `vitest.config.ts` собирает только `.test.ts`.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import type { ScaleAnswers } from '../logic/estimate.js';
import { ResultScreen } from './ResultScreen.js';

/** Именная ссылка-приглашение канала @example_channel под диагност — и только она. */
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
  /** позиция в разметке — для проверки порядка */
  at: number;
}

/** Все ссылки экрана. Имя атрибута — по границе: `data-href` не примется за `href`. */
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
   * Первый экран обещает «ничего не отправляется». Источник уже зашит в
   * приглашение — дописанная метка или расчёт в адресе ушли бы в чужие логи.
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
   * Вторичность — свойство разметки, а не только стиля: класс основной кнопки
   * красит ссылку красным, и два равных действия делят внимание пополам.
   */
  it('ссылка вторична: не несёт класса основной кнопки и стоит после неё', () => {
    const html = markup();
    const ch = channel(html);
    expect(ch.cls.split(/\s+/), 'ссылка на канал оделась основной кнопкой').not.toContain('cta');
    const main = anchors(html).find((a) => a.cls.split(/\s+/).includes('cta'));
    if (main) expect(ch.at, 'канал стоит раньше основной кнопки').toBeGreaterThan(main.at);
  });
});
