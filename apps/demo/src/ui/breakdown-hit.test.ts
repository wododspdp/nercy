/**
 * ЗАМОК ЗОНЫ НАЖАТИЯ строки разбора.
 *
 * Дефект, ради которого замок стоит: строка леджера показывала курсор-палец и
 * подсветку по наведению на всей площади, а обработчик висел на полоске
 * «название + сумма». Замер на живой странице: клик ловили 27,6% площади,
 * клик в геометрический центр строки не раскрывал ничего. Человек читал это как
 * «открывается после нескольких кликов».
 *
 * Тест держит инвариант СТРУКТУРНО (разметка) и СТИЛЕВО (в css нет правила,
 * которое вернёт курсор контейнеру): рендер даёт разметку, где сомножители
 * лежат ВНУТРИ кнопки, а не рядом с ней.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CURRENCIES } from '../config/estimates.js';
import { Breakdown } from './Breakdown.js';
import type { LossLine } from '../logic/estimate.js';

const line: LossLine = {
  symptomId: 's-test',
  nodeId: 'traffic',
  zone: 'attract',
  channel: 'leak',
  title: 'Строка разбора',
  evidence: 'откуда взялись эти доли',
  factors: [
    { value: '100', label: 'заявок', mul: { low: 100, high: 100 } },
    { value: '12%', label: 'теряется', mul: { low: 0.1, high: 0.12 } },
  ],
  amount: { low: 100, high: 200 },
  hours: null,
  shareHigh: 0.12,
  absorbed: false,
  refined: false,
  baseHigh: 200,
};

function markup(open: string | null): string {
  return renderToStaticMarkup(
    createElement(Breakdown, {
      lines: [line],
      currency: CURRENCIES[0]!,
      openId: open,
      onToggle: () => {},
      refinements: {},
      onRefine: () => {},
    }),
  );
}

describe('строка разбора нажимается целиком', () => {
  it('сомножители лежат внутри кнопки-заголовка, а не рядом с ней', () => {
    const html = markup(null);
    const open = html.indexOf('<button');
    const close = html.indexOf('</button>');
    const formula = html.indexOf('class="formula"');
    expect(open).toBeGreaterThanOrEqual(0);
    expect(formula).toBeGreaterThan(open);
    expect(formula).toBeLessThan(close);
  });

  it('состояние раскрытия названо и знаком, и aria-expanded', () => {
    expect(markup(null)).toContain('aria-expanded="false"');
    expect(markup(null)).toContain('lrow-cue');
    expect(markup('s-test')).toContain('aria-expanded="true"');
    // раскрытый блок стоит ПОСЛЕ кнопки: кнопка внутри кнопки — невалидная разметка,
    // а варианты уточнения в нём кнопки настоящие
    const html = markup('s-test');
    expect(html.indexOf('class="why"')).toBeGreaterThan(html.indexOf('</button>'));
  });

  /**
   * 🔴 ЗАМОК ЧИТАЕТ КАСКАД, А НЕ НАПИСАНИЕ СЕЛЕКТОРА. Прежняя версия смотрела
   * ровно строку `.opsdx .lrow {`, и ревью показало две мутации, проходившие
   * мимо: правило с ДРУГИМ, более длинным селектором (`.opsdx .ledger .lrow`)
   * возвращало курсор-палец на всю площадь, а позднее правило
   * `.opsdx .lrow .lrow-head { padding: 0 }` снимало поля с кнопки — мёртвый
   * край возвращался. Поэтому здесь собираются ВСЕ правила, применимые к
   * элементу, и берётся последнее объявление, как это сделал бы браузер.
   */
  it('контейнер строки не изображает нажимаемое: ни курсора, ни ховера', () => {
    const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
    // курсор на самой строке (не на кнопке) не должен появиться ни из какого правила
    for (const { selector, body } of rulesFor(css, /\.lrow(?![-\w])/)) {
      if (/\.lrow-head/.test(selector)) continue;
      expect(body, `правило «${selector}» обещает нажатие всей строкой`).not.toMatch(/cursor:\s*pointer/);
      if (/:hover/.test(selector)) {
        expect(body, `ховер на «${selector}» подсвечивает то, что не нажимается`).not.toMatch(/background/);
      }
    }
    // а поля кнопки — итог каскада, а не наличие строки где-то в файле
    const padding = lastDeclaration(rulesFor(css, /\.lrow-head(?![-\w])/), 'padding');
    expect(padding, 'поля строки не доехали до кнопки').toMatch(/var\(--sp-4\)/);
  });
});

/**
 * 🔴 ЗАМКИ ПО РЕВЬЮ. Прежний набор держал ТОЛЬКО разметку: три мутации
 * переживали прогон — снять `onClick` с кнопки (строка не открывалась вообще),
 * вынести название и сумму ЗА кнопку (мёртвой становилась полоска, куда человек
 * и целится) и стереть знак `+`/`−`. Дефект 27,6 % площади был найден живым
 * замером, но замером и остался.
 *
 * Здесь обработчик ВЫЗЫВАЕТСЯ: React в node-окружении рендерится строкой, зато
 * сам элемент — обычный объект, и его `props.onClick` доступен. Это дешевле
 * браузера и ловит ровно то, что переживало разметочный замок.
 */
describe('строка разбора действительно нажимается', () => {
  it('нажатие зовёт onToggle именно с этой строкой', () => {
    const seen: string[] = [];
    const tree = Breakdown({
      lines: [line],
      currency: CURRENCIES[0]!,
      openId: null,
      onToggle: (id) => seen.push(id),
      refinements: {},
      onRefine: () => {},
    }) as unknown;
    let clicked = false;
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(walk);
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if (el.type === 'button' && String(el.props?.['className'] ?? '').includes('lrow-head')) {
        const onClick = el.props?.['onClick'];
        expect(typeof onClick, 'у строки разбора нет обработчика нажатия').toBe('function');
        (onClick as () => void)();
        clicked = true;
      }
      if (el.props?.['children']) walk(el.props['children']);
    };
    walk(tree);
    expect(clicked).toBe(true);
    expect(seen).toEqual(['s-test']);
  });

  it('название, сумма и сомножители лежат ВНУТРИ нажимаемой кнопки', () => {
    const html = markup(null);
    const open = html.indexOf('<button');
    const close = html.indexOf('</button>');
    for (const marker of ['lrow-t', 'lrow-sum', 'class="formula"', 'lrow-cue']) {
      const at = html.indexOf(marker);
      expect(at, `${marker} вне кнопки`).toBeGreaterThan(open);
      expect(at, `${marker} вне кнопки`).toBeLessThan(close);
    }
  });

  it('знак раскрытия ПОКАЗАН и меняется — не пустой и не одинаковый', () => {
    const closed = visibleSigns(markup(null));
    const opened = visibleSigns(markup('s-test'));
    expect(closed).not.toBe('');
    expect(opened).not.toBe('');
    expect(closed).not.toBe(opened);
  });
});

/** Знак раскрытия как ВИДИМЫЙ текст: `title`/`aria` тут не считаются. */
function visibleSigns(html: string): string {
  const m = /<span class="lrow-cue"[^>]*>([^<]*)<\/span>/.exec(html);
  return (m?.[1] ?? '').trim();
}


/**
 * Правила таблицы стилей, чей селектор подходит под образец.
 *
 * Комментарии срезаются ПЕРВЫМ делом: в этом файле их много, они многострочные
 * и внутри них встречаются и имена классов, и двоеточия — без вырезания замок
 * ловил комментарий вместо правила и терял объявление, стоящее за ним.
 */
function rulesFor(css: string, needle: RegExp): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = (m[1] ?? '').trim();
    if (!needle.test(selector)) continue;
    out.push({ selector, body: m[2] ?? '' });
  }
  return out;
}

/** Последнее объявление свойства — то, что и увидит браузер. */
function lastDeclaration(rules: Array<{ selector: string; body: string }>, prop: string): string {
  let value = '';
  for (const r of rules) {
    for (const d of r.body.split(';')) {
      const [name, ...rest] = d.split(':');
      if ((name ?? '').trim() === prop) value = rest.join(':').trim();
    }
  }
  return value;
}
