/**
 * REGRESSION TESTS FOR THE CLICK AREA of a breakdown row.
 *
 * The defect behind these tests: a ledger row showed a pointer cursor and a
 * hover highlight over its full area, while the handler sat on the "name +
 * amount" strip. Measured on the live page: 27.6% of the area caught the
 * click, and a click in the geometric centre of the row expanded nothing.
 * People read it as "opens after several clicks".
 *
 * The invariant is held STRUCTURALLY (markup) and in STYLE (the css has no
 * rule that gives the cursor back to the container): the render produces
 * markup where the factors sit INSIDE the button, not next to it.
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
    // the expanded block comes AFTER the button: a button inside a button is invalid markup,
    // and the refinement options in it are real buttons
    const html = markup('s-test');
    expect(html.indexOf('class="why"')).toBeGreaterThan(html.indexOf('</button>'));
  });

  /**
   * 🔴 THE TEST READS THE CASCADE, NOT THE SPELLING OF A SELECTOR. An earlier
   * version looked at exactly the line `.opsdx .lrow {`, and two mutations
   * slipped past it: a rule with a DIFFERENT, longer selector
   * (`.opsdx .ledger .lrow`) put the pointer cursor back on the whole area, and
   * a later rule `.opsdx .lrow .lrow-head { padding: 0 }` removed the button's
   * padding — the dead edge returned. So ALL rules that apply to the element
   * are collected and the last declaration wins, as it would in a browser.
   */
  it('контейнер строки не изображает нажимаемое: ни курсора, ни ховера', () => {
    const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
    // a cursor on the row itself (not on the button) must not come from any rule
    for (const { selector, body } of rulesFor(css, /\.lrow(?![-\w])/)) {
      if (/\.lrow-head/.test(selector)) continue;
      expect(body, `правило «${selector}» обещает нажатие всей строкой`).not.toMatch(/cursor:\s*pointer/);
      if (/:hover/.test(selector)) {
        expect(body, `ховер на «${selector}» подсвечивает то, что не нажимается`).not.toMatch(/background/);
      }
    }
    // and the button padding is the result of the cascade, not the presence of a line somewhere in the file
    const padding = lastDeclaration(rulesFor(css, /\.lrow-head(?![-\w])/), 'padding');
    expect(padding, 'поля строки не доехали до кнопки').toMatch(/var\(--sp-4\)/);
  });
});

/**
 * 🔴 The earlier suite covered ONLY the markup, and three mutations survived
 * it: removing `onClick` from the button (the row did not open at all),
 * moving the name and the amount OUTSIDE the button (the strip people aim at
 * went dead) and deleting the `+`/`−` sign. The 27.6% defect was found by a
 * live measurement and had no test.
 *
 * Here the handler is actually CALLED: in a node environment React renders to
 * a string, but the element itself is a plain object and its `props.onClick`
 * is reachable. This is cheaper than a browser and catches exactly what
 * survived the markup test.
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

/** The expand sign as VISIBLE text: `title`/`aria` do not count here. */
function visibleSigns(html: string): string {
  const m = /<span class="lrow-cue"[^>]*>([^<]*)<\/span>/.exec(html);
  return (m?.[1] ?? '').trim();
}


/**
 * Stylesheet rules whose selector matches the pattern.
 *
 * Comments are stripped FIRST: this file has many, they are multi-line and
 * contain both class names and colons — without stripping, the test matched a
 * comment instead of a rule and lost the declaration that followed it.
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

/** The last declaration of a property — what the browser will see. */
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
