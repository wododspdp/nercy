/**
 * REGRESSION TESTS FOR THE END OF THE RESULT SCREEN AND THE PRINTED SHEET.
 *
 * Each test covers a defect found on the live page or in the PDF:
 *  1. There was no contact on paper: a sheet forwarded to a partner led
 *     nowhere. Print now carries the review address from the same target as
 *     the button, and article and offer links print their URL.
 *  2. On-screen prompts "Click…" and the "Forward" block stayed on paper.
 *  3. The sheet had neither a date nor the answers the estimate rests on.
 *  4. The offer line opened without `noreferrer` — a mutation survived.
 *  5. `color-scheme: dark` on a light page recoloured browser defaults.
 *
 * The file is `.test.ts`, not `.tsx`: the root vitest only collects `.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';
import { CURRENCIES } from '../config/estimates.js';
import { buildCtaTarget, ctaAddress } from '../logic/contact.js';
import { estimate, type ScaleAnswers } from '../logic/estimate.js';
import { formatMoney } from '../logic/format.js';
import { OfferLine } from './OfferBlock.js';
import { PrintHead, ResultScreen } from './ResultScreen.js';
import { ShareResultView } from './ShareResult.js';

const here = dirname(fileURLToPath(import.meta.url));
const USD = CURRENCIES[0]!;
const scale: ScaleAnswers = { employees: 4, leads: 35, check: 1200, margin: 0.4, currency: USD };
const IDS = ['chat-leads', 'owner-decides-all', 'manual-report'];

/** A copy of the technique from `guard.test.ts`: the test reads the CODE, not the comment next to it. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function screen(): string {
  return renderToStaticMarkup(
    createElement(ResultScreen, {
      symptomIds: IDS,
      scale,
      onRestart: () => {},
      onBackToScale: () => {},
      refinements: {},
      onRefinements: () => {},
    }),
  );
}

/** Rules inside `@media print` from `print.css`, without comments. */
function printRules(): Array<{ selectors: string[]; body: string }> {
  const css = stripComments(readFileSync(join(here, '..', 'print.css'), 'utf8'));
  const start = css.indexOf('@media print');
  expect(start).toBeGreaterThanOrEqual(0);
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
  return [...css.slice(open + 1, end).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body: m[2]!,
  }));
}

function ruleFor(selector: string, prop: RegExp): boolean {
  return printRules().some((r) => r.selectors.includes(selector) && prop.test(r.body));
}

/**
 * What remains on paper: the screen markup without elements with the
 * `no-print` class (and everything inside them). Tag-based parsing without a
 * DOM: for every opening tag with `no-print` the matching closing tag is
 * found, nesting-aware.
 */
function printable(html: string): string {
  let out = html;
  for (;;) {
    const m = /<(\w+)\b[^>]*class="[^"]*\bno-print\b[^"]*"[^>]*>/.exec(out);
    if (m === null) return out;
    const tag = m[1]!;
    const re = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'g');
    re.lastIndex = m.index + m[0].length;
    let depth = 1;
    let stop = out.length;
    for (let t = re.exec(out); t !== null; t = re.exec(out)) {
      depth += t[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        stop = t.index + t[0].length;
        break;
      }
    }
    out = out.slice(0, m.index) + out.slice(stop);
  }
}

describe('бумага ведёт к разговору', () => {
  it('адрес на бумаге — короткая форма той же цели, что у кнопки', () => {
    const est = estimate(IDS, scale);
    const site = buildCtaTarget(est, scale, '', 'https://example.com/#contact')!;
    expect(site.href, 'кнопка по клику по-прежнему несёт метку источника').toContain('from=diagnost');
    expect(ctaAddress(site)).toBe('example.com/#contact');

    const tg = buildCtaTarget(est, scale, '@ops_team', 'https://example.com/#contact')!;
    expect(tg.kind).toBe('telegram');
    // the message text with the estimate does not go to paper — only the chat address
    expect(ctaAddress(tg)).toBe('t.me/ops_team');

    const path = buildCtaTarget(est, scale, '', 'https://example.com/team')!;
    expect(ctaAddress(path)).toBe('example.com/team');
  });

  it('на экране результата стоит печатная строка с адресом, и она видна на бумаге', () => {
    const html = screen();
    const cta = buildCtaTarget(estimate(IDS, scale), scale)!;
    expect(cta, 'боевая цель разбора пропала — строке не из чего взять адрес').not.toBeNull();
    const line = COPY.pdf.contact(ctaAddress(cta));
    // the address comes from the PRODUCTION target, not a hard-coded string: the
    // test branches by channel, like result-cta-branches, and does not fail when
    // the contact changes; the estimate in the input field does not go to paper
    const handle = COPY.cta.telegram.trim().replace(/^@/, '');
    expect(line).toContain(handle !== '' ? `t.me/${handle}` : 'example.com/#contact');
    expect(line, 'на бумагу уехал текст сообщения с расчётом').not.toContain('text=');
    const close = /<section class="close">([\s\S]*?)<\/section>/.exec(html)![1]!;
    expect(close, 'адреса нет в блоке разбора').toMatch(
      new RegExp(`class="print-only print-contact"[^>]*>${line.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}<`),
    );
    expect(printable(html)).toContain(line);
  });

  it('у ссылок статьи и оффера на печати виден адрес', () => {
    const after = /content\s*:\s*"\s*—\s*"\s*attr\(href\)/;
    expect(ruleFor('.opsdx .offer a[href]::after', after), 'у ссылки оффера на бумаге нет адреса').toBe(true);
    expect(ruleFor('.opsdx .article-link[href]::after', after), 'у ссылки статьи на бумаге нет адреса').toBe(true);
  });
});

describe('на бумаге нет экранного', () => {
  it('ни одного призыва «Нажмите…» на листе, хотя на экране они есть', () => {
    const html = screen();
    expect(html, 'на экране пропали подсказки — сцена ничего не проверяет').toContain(COPY.result.breakdownTap);
    expect(html).toContain(COPY.result.mapTap);
    expect(html).toContain(COPY.result.precisionTap);
    const paper = printable(html);
    expect(paper).not.toMatch(/Нажмите|нажати/);
    // the meaningful part of the hints stays on paper too
    expect(paper).toContain(COPY.result.breakdownHint);
    expect(paper).toContain(COPY.result.mapHint);
  });

  it('подписи, которые печатаются, не обращаются к нажатию', () => {
    for (const t of [
      COPY.result.breakdownHint,
      COPY.result.mapHint,
      COPY.result.precision(0, 3, '×2,3'),
      COPY.result.healthyNote(3, 18, '$1k в месяц'),
      COPY.result.healthyNote(3, 18, null),
    ]) {
      expect(t).not.toMatch(/Нажмите|нажати/);
    }
  });

  it('кнопки PDF и «Переслать» с подсказками на лист не попадают', () => {
    const paper = printable(screen());
    expect(paper).not.toContain(COPY.pdf.button);
    expect(paper).not.toContain(COPY.share.button);
    expect(paper).not.toContain(COPY.share.hint);
    expect(paper).not.toContain(COPY.pdf.hint);
    expect(paper, 'подпись источника пропала с листа').toContain(COPY.pdf.source(COPY.og.siteUrl));
    for (const sel of ['.opsdx .share', '.opsdx .tail', '.opsdx .refine']) {
      expect(ruleFor(sel, /display\s*:\s*none/), `«${sel}» остаётся на печати`).toBe(true);
    }
  });

  /**
   * 🔴 THE AUTHOR'S CHANNEL LINE is a "Read the channel" link-button that was
   * once added without a print rule. On a sheet it cannot be clicked and
   * carries no address. The test is twofold: the class is really present on the
   * result screen (otherwise the print rule would target nothing), and print
   * hides it.
   */
  it('строка канала автора с кнопкой на лист не попадает', () => {
    const html = screen();
    expect(html, 'строки канала нет на экране — замок целится в пустоту').toMatch(/<p class="channel">/);
    expect(html).toContain(COPY.channel.button);
    expect(ruleFor('.opsdx .channel', /display\s*:\s*none/), '«.opsdx .channel» остаётся на печати').toBe(true);
  });

  /**
   * Measured on a PDF in Chromium: `break-after: avoid` on the heading and the
   * intro lines SEPARATELY did not keep them with the table — the browser broke
   * an intro line in the middle. Only the `bhead` wrapper holds: one piece and
   * no break after it.
   */
  it('заголовок блока и вводные строки не остаются внизу листа без таблицы', () => {
    expect(ruleFor('.opsdx .bhead', /(^|[^-])break-inside\s*:\s*avoid/), 'заголовок с вводными режется').toBe(true);
    expect(ruleFor('.opsdx .bhead', /(^|[^-])break-after\s*:\s*avoid/), 'после вводных разрешён разрыв листа').toBe(true);
    const html = screen();
    const heads = [...html.matchAll(/<div class="bhead">([\s\S]*?)<\/div>/g)].map((m) => m[1]!);
    const breakdown = heads.find((h) => h.includes(COPY.result.breakdownTitle));
    expect(breakdown, 'заголовок разбора стоит вне обёртки').toBeDefined();
    expect(breakdown).toContain(COPY.result.breakdownHint);
    expect(breakdown).toContain('class="precision"');
    expect(breakdown, 'таблица попала внутрь обёртки — она станет неразрывной на весь лист').not.toContain('lrow');
    expect(heads.some((h) => h.includes(COPY.result.stepsTitle)), 'заголовок шагов вне обёртки').toBe(true);
  });

  it('подпись источника не обещает оснований, которых на листе нет', () => {
    expect(COPY.pdf.source(COPY.og.siteUrl)).not.toMatch(/видно в разборе выше/);
  });
});

describe('печатная шапка', () => {
  /*
   * 🔴 PRESET LABELS, NOT VALUES. The header used to say "4 people · 35 leads
   * · margin 40%" — preset midpoints the person never picked; the recipient
   * note on the same sheet said "headcount 3–5, leads 20–50".
   */
  it('дата и все четыре ответа, на которых стоит расчёт — подписями, как на кнопках', () => {
    const html = renderToStaticMarkup(PrintHead({ scale, date: new Date(2026, 8, 24, 12) }));
    expect(html).toMatch(/class="print-only print-head"/);
    expect(html).toContain('Расчёт от 24 сентября 2026');
    expect(html).toContain('штат 3–5');
    expect(html).toContain('заявок 20–50 в месяц');
    expect(html).toContain(`чек ≈${formatMoney(1200, USD)}`);
    expect(html).toContain('маржа 30–50%');
  });

  it('берёт ответы из расчёта, а не из примера', () => {
    const other: ScaleAnswers = { ...scale, employees: 60, leads: 12, check: 300, margin: 0.8 };
    const html = renderToStaticMarkup(PrintHead({ scale: other, date: new Date(2027, 0, 5, 12) }));
    expect(html).toContain('5 января 2027');
    expect(html).toContain('штат больше 40,');
    expect(html).toContain('заявок до 20 в месяц');
    expect(html).toContain(`чек ≈${formatMoney(300, USD)}`);
    expect(html).toContain('маржа больше 70%');
    // a value outside the presets (cannot come from the UI) — shown as a number, not as a blank
    const off = renderToStaticMarkup(PrintHead({ scale: { ...scale, employees: 21, margin: 0.25 }, date: new Date(2027, 0, 5, 12) }));
    expect(off).toContain('штат 21,');
    expect(off).toContain('маржа 25%');
  });

  it('стоит на экране результата первой строкой и видна только на бумаге', () => {
    const html = screen();
    const head = html.indexOf('print-head');
    expect(head, 'шапки нет на экране результата').toBeGreaterThanOrEqual(0);
    expect(head, 'шапка стоит не над приговором').toBeLessThan(html.indexOf('class="verdict"'));
    expect(ruleFor('.opsdx .print-only', /display\s*:\s*block/)).toBe(true);
  });
});

describe('строка оффера', () => {
  function link(): ReactElement {
    const tree = OfferLine({ config: { price: '$900', url: 'https://example.com/map' } });
    const found: ReactElement[] = [];
    const walk = (n: ReactNode): void => {
      if (Array.isArray(n)) n.forEach(walk);
      else if (isValidElement(n)) {
        if (n.type === 'a') found.push(n);
        walk((n.props as { children?: ReactNode }).children);
      }
    };
    walk(tree);
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  /**
   * 🔴 A SURVIVING MUTATION: `noopener noreferrer` → `noopener` was not caught.
   * Without `noreferrer` the receiving side gets the diagnostic URL — and it
   * (`?pain=…`) contains the person's answers. Tokens are checked as whole
   * words, not by substring.
   */
  it('открывается в новой вкладке, без доступа к странице и без Referer', () => {
    const props = link().props as { target?: string; rel?: string };
    expect(props.target).toBe('_blank');
    const токены = (props.rel ?? '').split(/\s+/);
    expect(токены).toContain('noopener');
    expect(токены, 'без noreferrer адрес диагноста с ответами уходит принимающей стороне').toContain('noreferrer');
  });

  it('одна строка без отдельной фразы «что входит»', () => {
    const html = renderToStaticMarkup(createElement(OfferLine, { config: { price: '$900', url: '' } }));
    expect(html).toBe(`<p class="offer">${COPY.offer.line('$900')}</p>`);
  });
});

describe('хвост экрана', () => {
  it('PDF и «Переслать» стоят в одном ряду', () => {
    const html = screen();
    const tail = /<div class="tail no-print">([\s\S]*?)<\/section><\/div>/.exec(html);
    expect(tail, 'ряда действий нет').not.toBeNull();
    expect(tail![1]).toContain('class="pdf-go"');
    expect(tail![1]).toContain(COPY.share.button);
    expect(COPY.pdf.button).toBe('Сохранить в PDF');
  });

  it('у «Переслать» нет видимого заголовка, повторяющего кнопку', () => {
    const html = renderToStaticMarkup(ShareResultView({ status: 'idle', url: '', onShare: () => {} }));
    expect(html).not.toMatch(/<h\d/);
    // visible text sits between tags; the aria-label attribute is not visible to the eye
    expect(html.split(`>${COPY.share.button}<`).length - 1, 'текст кнопки повторён на экране').toBe(1);
    expect(html).toContain(`aria-label="${COPY.share.title}"`);
  });
});

describe('светлая схема', () => {
  it('корень страницы объявляет светлую схему, а не тёмную', () => {
    const css = stripComments(readFileSync(join(here, '..', 'tokens.css'), 'utf8'));
    const schemes = [...css.matchAll(/color-scheme\s*:\s*([a-z ]+)/g)].map((m) => m[1]!.trim());
    expect(schemes.length).toBeGreaterThan(0);
    for (const s of schemes) expect(s, 'остаток тёмной схемы красит браузерные умолчания').toBe('light');
  });

  it('у ссылки статьи свой цвет — не браузерный', () => {
    const css = stripComments(readFileSync(join(here, '..', 'print.css'), 'utf8'));
    expect(css).toMatch(/\.opsdx \.article-link\s*\{[^}]*color\s*:\s*var\(--ink\)/);
  });
});
