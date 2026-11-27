/**
 * ЗАМКИ НА ПЛАТНУЮ СТУПЕНЬ И PDF-КАРТУ (решение владельца от 2026-09-24).
 *
 * Три инварианта, и у каждого своя цена провала:
 *  1. Пустая цена — строки НЕТ. Иначе на публичной странице появляется
 *     предложение без цены или с «—» вместо неё: обещание, которое некуда нести.
 *  2. Кнопка PDF есть и ЗОВЁТ ПЕЧАТЬ. Кнопка, которая ничего не делает, хуже
 *     отсутствия: человек нажимает и решает, что сломан весь расчёт.
 *  3. Печать прячет управление (в том числе `.dock`) и не режет карту — иначе
 *     в PDF уезжают мёртвые кнопки и половина сот на двух листах.
 *
 * Компоненты без хуков вызываются КАК ФУНКЦИИ — так замок видит не только
 * разметку, но и обработчик кнопки (как `GapFinding` в `ResultScreen.tsx`).
 *
 * Файл `.test.ts`, а не `.tsx`: корневой vitest собирает только `.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { OFFER } from '../config/offer.js';
import type { ScaleAnswers } from '../logic/estimate.js';
import { buildOffer, OfferLine, PdfButton } from './OfferBlock.js';
import { ResultScreen } from './ResultScreen.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Срез комментариев — копия приёма из `guard.test.ts`, а не импорт: импорт
 * тестового файла регистрирует ВСЕ его тесты ещё раз внутри этого файла.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };

function screen(): string {
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds: ['chat-leads', 'owner-decides-all', 'manual-report'],
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

/** Все элементы дерева, для которых `pick` истинен, — обход без DOM. */
function findAll(node: ReactNode, pick: (el: ReactElement) => boolean): ReactElement[] {
  const out: ReactElement[] = [];
  const walk = (n: ReactNode): void => {
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (!isValidElement(n)) return;
    if (pick(n)) out.push(n);
    walk((n.props as { children?: ReactNode }).children);
  };
  walk(node);
  return out;
}

describe('строка платной ступени', () => {
  /*
   * 24.09 владелец вписал цену — сцена «пусто на экране» переехала в
   * result-offer.test.ts (там конфиг подменён через vi.mock). Здесь пустота
   * проверяется на уровне компонента, а экран — с БОЕВОЙ ценой.
   */
  it('пустая цена — строки нет в компоненте', () => {
    expect(buildOffer({ price: '', url: '' })).toBeNull();
    expect(buildOffer({ price: '   ', url: 'https://example.com/map' }), 'пробелы — не цена').toBeNull();
    expect(renderToStaticMarkup(createElement(OfferLine, { config: { price: '', url: '' } }))).toBe('');
  });

  it('боевая цена стоит на экране результата', () => {
    expect(OFFER.price.trim(), 'боевая цена пуста — строка на экране не появится').not.toBe('');
    const html = screen();
    expect(html).toMatch(/class="offer"/);
    expect(html).toContain(COPY.offer.line(OFFER.price.trim()).replace(/"/g, '&quot;'));
  });

  it('с ценой строка есть: цена, и без адреса — без ссылки', () => {
    const html = renderToStaticMarkup(createElement(OfferLine, { config: { price: '$900', url: '' } }));
    expect(html).toMatch(/class="offer"/);
    expect(html).toContain(COPY.offer.line('$900'));
    expect(html).toContain('$900');
    expect(html, 'без адреса ссылки быть не должно').not.toMatch(/<a\b/);
  });

  it('ссылка рисуется только на http(s)-адрес и ведёт ровно туда', () => {
    const ok = buildOffer({ price: '$900', url: 'https://example.com/map' });
    expect(ok?.href).toBe('https://example.com/map');
    const html = renderToStaticMarkup(createElement(OfferLine, { config: { price: '$900', url: 'https://example.com/map' } }));
    expect(html).toMatch(/<a\b[^>]*href="https:\/\/example.com\/map"/);
    expect(html).toContain(COPY.offer.link);
    // http — тот же контракт, что у кнопки разбора (`buildCtaTarget`)
    expect(buildOffer({ price: '$900', url: 'http://example.com/map' })?.href).toBe('http://example.com/map');

    for (const bad of ['javascript:alert(1)', 'example.com/map', 'ftp://example.com/map']) {
      const offer = buildOffer({ price: '$900', url: bad });
      expect(offer, `«${bad}»: цена задана — строка остаётся`).not.toBeNull();
      expect(offer!.href, `«${bad}» не должен стать ссылкой`).toBeNull();
    }
  });

  it('тон: без штампов, «всего», восклицаний и обещаний результата', () => {
    const тексты = [
      COPY.offer.line('$900'),
      COPY.offer.link,
      COPY.pdf.button,
      COPY.pdf.hint,
      COPY.pdf.source(COPY.og.siteUrl),
      COPY.pdf.contact('example.com/#contact'),
    ];
    const штампы = [/гарантир/i, /всего/i, /прямо сейчас/i, /успей/i, /скидк/i, /секрет/i, /в \d+ раз/i, /!/, /%/];
    for (const т of тексты) for (const ш of штампы) expect(т, `«${т}» звучит как реклама`).not.toMatch(ш);
  });
});

describe('кнопка PDF', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('кнопка зовёт печать, переданную снаружи', () => {
    const onPrint = vi.fn();
    const buttons = findAll(PdfButton({ onPrint }), (el) => el.type === 'button');
    expect(buttons, 'в блоке PDF ровно одна кнопка').toHaveLength(1);
    const props = buttons[0]!.props as { onClick: () => void; children: ReactNode };
    expect(props.children).toBe(COPY.pdf.button);
    props.onClick();
    expect(onPrint).toHaveBeenCalledTimes(1);
  });

  it('без подмены кнопка зовёт окно печати браузера', () => {
    const print = vi.fn();
    vi.stubGlobal('window', { print });
    const button = findAll(PdfButton({}), (el) => el.type === 'button')[0]!;
    (button.props as { onClick: () => void }).onClick();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('кнопка и печатная подпись стоят на экране результата', () => {
    const html = screen();
    expect(html).toContain(COPY.pdf.button);
    expect(html).toMatch(/class="pdf-go"/);
    expect(html).toContain(COPY.pdf.source(COPY.og.siteUrl));
  });
});

/**
 * Разбор `@media print` без комментариев: замок читает КОД правил, а не
 * объяснение рядом (комментарий «прячем .dock» не прячет ничего).
 */
function printRules(): Array<{ selectors: string[]; body: string }> {
  const css = stripComments(readFileSync(join(here, '..', 'print.css'), 'utf8'));
  const start = css.indexOf('@media print');
  expect(start, 'в print.css нет блока @media print').toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) {
      end = i;
      break;
    }
  }
  const inner = css.slice(open + 1, end);
  return [...inner.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body: m[2]!,
  }));
}

function ruleFor(selector: string, prop: RegExp): boolean {
  return printRules().some((r) => r.selectors.includes(selector) && prop.test(r.body));
}

describe('печатная версия', () => {
  it('стили печати подключены к странице', () => {
    const root = stripComments(readFileSync(join(here, '..', 'Diagnostic.tsx'), 'utf8'));
    expect(root).toMatch(/import\s+['"]\.\/print\.css['"]/);
  });

  it('на печати спрятаны нижняя панель, кнопки и сама кнопка PDF', () => {
    const hidden = /display\s*:\s*none/;
    for (const sel of ['.opsdx .dock', '.opsdx .cta', '.opsdx .edit-row', '.opsdx .switch', '.opsdx .no-print']) {
      expect(ruleFor(sel, hidden), `«${sel}» остаётся на печати`).toBe(true);
    }
    expect(ruleFor('.opsdx .print-only', /display\s*:\s*block/), 'подпись с адресом не появляется на бумаге').toBe(true);
  });

  it('карта и шаги не режутся поперёк страницы', () => {
    const whole = /break-inside\s*:\s*avoid/;
    for (const sel of ['.opsdx .map', '.opsdx .verdict', '.opsdx .steps li', '.opsdx .lrow']) {
      expect(ruleFor(sel, whole), `«${sel}» может разрезаться между листами`).toBe(true);
    }
  });

  it('недоигранный каскад не печатается бледным', () => {
    expect(ruleFor('.opsdx .hx-in.cascade', /opacity\s*:\s*1/)).toBe(true);
  });
});
