/**
 * REGRESSION TESTS FOR MAP STATES — things found by eye that had no tests.
 *
 * All three defects below were visible and silent at once: the markup is
 * valid, there are no errors, yet the screen is wrong. The MARKUP of the real
 * component (SSR) is checked, because each of these properties shows in it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { TREE_NODES } from '../config/template-tree.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { COPY } from '../config/copy.js';
import { diagnose } from '../logic/diagnose.js';
import { HoneycombTree, MEND_MARK, NodeLegend, type MapMode } from './HoneycombTree.js';

const diag = diagnose(['chat-leads', 'slow-reply']);
const here = dirname(fileURLToPath(import.meta.url));

function map(mode: MapMode, selected: string | null): string {
  return renderToStaticMarkup(
    createElement(HoneycombTree, { diagnosis: diag, mode, selected, onSelect: () => {}, runKey: 0 }),
  );
}

describe('карта: роли и доступность', () => {
  /**
   * 🔴 `role="img"` makes all children presentational: the cells stay in the
   * tab order, but their names and state do not reach assistive technology.
   * Measured: 18 tab stops, each announced as a single picture.
   */
  it('карта — группа, а не картинка: имена сот доходят до вспомогательных технологий', () => {
    const html = map('sick', null);
    expect(html).toContain('role="group"');
    expect(html).not.toContain('role="img"');
    expect((html.match(/role="button"/g) ?? []).length).toBe(18);
    expect((html.match(/aria-pressed=/g) ?? []).length).toBe(18);
  });

  it('у каждой соты есть доступное имя со ступенью состояния', () => {
    const html = map('sick', null);
    const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]!);
    // the map label plus one per cell
    expect(labels.length).toBeGreaterThanOrEqual(19);
    expect(labels.some((l) => l.includes('теряет больше всего'))).toBe(true);
    expect(labels.some((l) => l.includes('спокойно'))).toBe(true);
  });
});

describe('карта: фокус ветки', () => {
  it('в «как есть» выбранный узел гасит остальную карту', () => {
    const html = map('sick', 'traffic');
    expect(html).toContain('class="focused"');
    expect(html).toContain(' on');
  });

  /**
   * 🔴 MEASURED: in "as it could be" with a node selected, eleven of eighteen
   * nodes were dimmed to a quarter brightness — in the very frame that shows
   * the connected system. There is almost nowhere to clear the selection there:
   * the chips are replaced by text.
   */
  it('в «как может быть» фокуса НЕТ: кадр связной системы не разбирается', () => {
    const html = map('healthy', 'traffic');
    expect(html).not.toContain('class="focused"');
    expect(html).not.toContain('edge on');
    // and the map label speaks about the connected state, not about a counter
    expect(html).toContain('Карта процессов в связном состоянии');
  });

  it('без выбора фокуса нет ни в одном режиме', () => {
    for (const mode of ['sick', 'healthy'] as const) {
      expect(map(mode, null)).not.toContain('class="focused"');
    }
  });
});

/**
 * 🔴 Added after feedback on the live page: "as it could be is unclear, as
 * if it removes everything". The frame showed the ABSENCE of problems —
 * eighteen identical cells, zeroed zone counters, a single phrase instead of
 * the node list. Absence is unreadable: there is nothing to compare with.
 *
 * The property locked here: the second frame shows EXACTLY WHAT CHANGES, and
 * it is the same set of nodes as in the first.
 */
describe('карта: «как может быть» показывает разницу, а не пустоту', () => {
  const html = map('healthy', null);

  it('меняющиеся участки выделены — их ровно столько же, сколько задето в «как есть»', () => {
    const mend = (html.match(/class="hx healthy mend"/g) ?? []).length;
    expect(mend).toBe(diag.affected);
    // and it is fewer than the whole map: otherwise the highlight separates nothing
    expect(mend).toBeLessThan(diag.total);
    expect(html).toContain('mending');
  });

  it('ступень названа «станет спокойно», а не «спокойно» — и не ступенью боли', () => {
    const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]!);
    expect(labels.filter((l) => l.includes(COPY.result.nodeMendLabel))).toHaveLength(diag.affected);
    expect(labels.some((l) => l.includes('теряет больше всего'))).toBe(false);
  });

  it('значок собранного участка отличается от значка «и так спокойно»', () => {
    expect((html.match(new RegExp(MEND_MARK, 'g')) ?? []).length).toBe(diag.affected);
    // the remaining nodes keep their usual "calm" glyph
    expect((html.match(/>·</g) ?? []).length).toBe(diag.total - diag.affected);
  });

  /**
   * The zone counter in this frame means "this many change here". Zeroing the
   * counters was half of the "map switched off" effect: zones stopped differing
   * from one another.
   */
  it('счётчики зон не обнуляются во втором кадре', () => {
    expect(html).toContain('zone touched');
    const legend = html.slice(html.indexOf('zone-legend'));
    expect(legend).toMatch(/· \d+\/\d+/);
  });

  it('первый кадр НЕ красится собранным тоном — иначе разница исчезает', () => {
    const sick = map('sick', null);
    expect(sick).not.toContain('mend');
    expect(sick).not.toContain('mending');
  });

  it('без единого симптома второго кадра нет: выделять нечего', () => {
    const empty = renderToStaticMarkup(
      createElement(HoneycombTree, {
        diagnosis: diagnose([]),
        mode: 'healthy' as MapMode,
        selected: null,
        onSelect: () => {},
        runKey: 0,
      }),
    );
    expect(empty).not.toContain('mending');
    expect(empty).not.toContain(MEND_MARK);
  });
});

describe('список участков живёт в обоих кадрах', () => {
  const legend = (mode: MapMode): string =>
    renderToStaticMarkup(createElement(NodeLegend, { diagnosis: diag, selected: null, onSelect: () => {}, mode }));

  /**
   * 🔴 The list used to be replaced by a single phrase in "as it could be", and
   * the only way into a node's details was tapping a 35×40 px cell. The frame
   * was both unreadable and had no entry to the details.
   */
  it('в «как может быть» перечень участков на месте и ведёт в разбор', () => {
    const html = legend('healthy');
    expect((html.match(/<button/g) ?? []).length).toBe(diag.nodes.length);
    expect(html).toContain(MEND_MARK);
  });

  it('в кадре связной системы ни один участок не назван теряющим', () => {
    const html = legend('healthy');
    for (const ложь of ['теряет больше всего', 'заметно теряет', 'задето следом']) {
      expect(html, `перечень второго кадра говорит «${ложь}»`).not.toContain(ложь);
    }
    expect(html).toContain(COPY.result.nodeMendLabel);
  });

  it('в «как есть» перечень по-прежнему называет ступени боли', () => {
    expect(legend('sick')).toContain('теряет больше всего');
  });
});

/**
 * The caption of the second frame INTRODUCES NO NUMBERS OF ITS OWN: it names
 * the same money and hours as the verdict. A separate route to the same number
 * is a second source of truth, and the first formatting mismatch reads as a
 * calculation error (in this product such an error costs the whole page).
 */
describe('подпись «как может быть» говорит числами шапки', () => {
  /**
   * 🔴 Seen on the live page: the caption printed "38–65 per month". The hours
   * range arrives without a unit (the words "working hours" in the header are a
   * separate fragment), and the bare number read as a cut-off phrase. The
   * caption appends the unit itself, so it is checked in the result here.
   */
  it('обе величины на месте — обе попадают в строку дословно и с единицей', () => {
    const worth = COPY.result.healthyWorth('$400–1,1k', '38–65');
    expect(worth).toBe('$400–1,1k и 38–65 рабочих часов в месяц');
    const note = COPY.result.healthyNote(13, 18, worth);
    expect(note).toContain('$400–1,1k');
    expect(note).toContain('38–65 рабочих часов');
    expect(note).toContain('13');
    expect(note).toContain('18');
  });

  it('часов нет — строка не выдумывает их и не ломается', () => {
    expect(COPY.result.healthyWorth('$400–1,1k', null)).toBe('$400–1,1k в месяц');
    expect(COPY.result.healthyWorth(null, '38–65')).toBe('38–65 рабочих часов в месяц');
  });

  /** No quantity reaches the screen as a bare number without a unit. */
  it('в строке нет числа без единицы измерения', () => {
    for (const worth of [
      COPY.result.healthyWorth('$400–1,1k', '38–65'),
      COPY.result.healthyWorth(null, '38–65'),
    ]) {
      expect(worth).not.toMatch(/38–65(?! рабочих часов)/);
    }
  });

  /**
   * Neither money nor hours (everything is below the currency step) — then
   * there is nothing to promise, and the line must stay without a number
   * rather than show an empty "— that is the price".
   */
  it('нечего назвать — строка молчит о деньгах, а не печатает пустоту', () => {
    expect(COPY.result.healthyWorth(null, null)).toBeNull();
    const note = COPY.result.healthyNote(3, 18, null);
    expect(note).not.toContain('цена того');
    expect(note).toContain('3');
  });
});

describe('карта: подпись активной зоны', () => {
  it('в фокус-режиме подпись показывает зону ВЫБРАННОГО узла', () => {
    const html = map('sick', 'traffic');
    const caps = [...html.matchAll(/class="zone-cap"[^>]*>([^<]*)</g)].map((m) => m[1]!.trim());
    expect(caps).toHaveLength(1);
    expect(caps[0]).toContain('Привлечение');
  });

  it('без выбора и наведения подписи зон на карте нет — их место под картой', () => {
    const html = map('sick', null);
    expect(html).not.toContain('zone-cap');
    // but the zone list as plain text is always present
    expect(html).toContain('zone-legend');
  });
});

/**
 * FINDINGS FROM SCREENSHOTS (iPhone, in-app browser, 375 px).
 * Each was visible on screen and invisible to tests: the markup is valid, yet
 * something foreign lies on top of the map. The browser measurement is
 * `tools/demo-map-check.mjs` in the repo root; here is what shows in markup
 * and styles and is therefore caught on every run.
 */
describe('карта: фокус, имя узла и подпись зоны не закрывают соты', () => {
  const css = readFileSync(join(here, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');

  /** Bodies of rules whose selector list contains exactly this selector. */
  function bodiesFor(selector: string): string[] {
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).includes(selector))
      .map((m) => m[2]!);
  }

  /**
   * 🔴 Tapping a cell gave it focus and the browser drew `outline: auto` — a
   * black rounded rectangle on top of neighbouring cells. It is removed for any
   * focus, including `:focus-visible`: the page's generic rule draws the same
   * rectangle for the keyboard.
   */
  it('у соты нет прямоугольной рамки фокуса — ни от тапа, ни с клавиатуры', () => {
    for (const sel of ['.opsdx .hx:focus', '.opsdx .hx:focus-visible']) {
      expect(
        bodiesFor(sel).some((b) => /outline\s*:\s*none/.test(b)),
        `«${sel}» оставляет браузерную рамку`,
      ).toBe(true);
    }
  });

  it('фокус с клавиатуры виден контуром по форме соты, и только на :focus-visible', () => {
    const html = map('sick', null);
    // every one of the 18 cells has an outline, and it is a hexagon (6 vertices), not a rectangle
    const rings = [...html.matchAll(/<polygon class="hx-focus" points="([^"]+)"/g)].map((m) => m[1]!);
    expect(rings).toHaveLength(18);
    for (const pts of rings) expect(pts.trim().split(/\s+/)).toHaveLength(6);
    // at rest the outline is not drawn — otherwise a tap would leave it behind just like the frame
    expect(bodiesFor('.opsdx .hx-focus').some((b) => /(^|;)\s*stroke\s*:\s*none/.test(b))).toBe(true);
    const lit = bodiesFor('.opsdx .hx:focus-visible .hx-focus');
    expect(lit.some((b) => /(^|;)\s*stroke\s*:\s*var\(--ink\)/.test(b)), 'с клавиатуры контур не зажигается').toBe(true);
    // and it does NOT light up on plain :focus — a tap produces that
    expect(bodiesFor('.opsdx .hx:focus .hx-focus')).toHaveLength(0);
  });

  /**
   * 🔴 The selected node's name used to be a line under the cell — on top of
   * neighbouring cells and the zone label. Measured in Chromium: 15 of 18
   * nodes. It is removed from the map: the panel heading with the same name
   * sits right below the map.
   */
  it('имя выбранного участка не рисуется на карте ни в одном режиме', () => {
    for (const mode of ['sick', 'healthy'] as const) {
      for (const id of ['cash', 'rules', 'traffic']) {
        const html = map(mode, id);
        const title = TREE_NODES.find((n) => n.id === id)!.title;
        // the name lives only in the <title> tooltip and in aria-label
        const texts = [...html.matchAll(/<text\b[^>]*>([^<]*)</g)].map((m) => m[1]!);
        expect(texts.some((t) => t.includes(title)), `«${title}» строкой на карте (${mode})`).toBe(false);
        expect(html).not.toContain('hx-name');
      }
    }
  });

  it('подпись активной зоны прижата к краю со стороны своей зоны', () => {
    const anchor = (id: string): string | undefined =>
      /class="zone-cap"[^>]*text-anchor="(\w+)"/.exec(map('sick', id))?.[1];
    // "roles" is the bottom-left zone, "deal" the top-right, "money" the bottom centre
    expect(anchor('roles')).toBe('start');
    expect(anchor('deal')).toBe('end');
    expect(anchor('cash')).toBe('middle');
  });
});
