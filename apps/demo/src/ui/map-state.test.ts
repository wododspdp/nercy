/**
 * ЗАМКИ НА СОСТОЯНИЯ КАРТЫ — то, что ревью нашло глазами, а тестов не имело.
 *
 * Все три дефекта ниже были видимыми и молчаливыми одновременно: разметка
 * валидна, ошибок нет, а на экране не то. Проверяется РАЗМЕТКА реального
 * компонента (SSR), потому что каждое из этих свойств выражается в ней.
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
   * 🔴 `role="img"` объявляет всех детей презентационными: соты остаются в
   * табуляции, но их имена и состояние до вспомогательных технологий не
   * доходят. Замер ревью: 18 табстопов, каждый озвучен как одна картинка.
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
    // подпись карты плюс по одной на соту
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
   * 🔴 ЗАМЕР РЕВЬЮ: в «как может быть» с выбранным узлом одиннадцать участков
   * из восемнадцати гасли до четверти яркости — ровно в том кадре, который
   * показывает связную систему. Снять выбор там почти негде: чипы заменены
   * текстом.
   */
  it('в «как может быть» фокуса НЕТ: кадр связной системы не разбирается', () => {
    const html = map('healthy', 'traffic');
    expect(html).not.toContain('class="focused"');
    expect(html).not.toContain('edge on');
    // и подпись карты говорит про связное состояние, а не про счётчик
    expect(html).toContain('Карта процессов в связном состоянии');
  });

  it('без выбора фокуса нет ни в одном режиме', () => {
    for (const mode of ['sick', 'healthy'] as const) {
      expect(map(mode, null)).not.toContain('class="focused"');
    }
  });
});

/**
 * 🔴 ЗАМКИ ЗАВЕДЕНЫ ПО ЗАМЕЧАНИЮ ВЛАДЕЛЬЦА НА ЖИВОЙ СТРАНИЦЕ: «как может быть
 * вообще непонятно, как будто убирает всё». Кадр показывал ОТСУТСТВИЕ проблем —
 * восемнадцать одинаковых сот, обнулённые счётчики зон, вместо перечня участков
 * одна фраза. Отсутствие нечитаемо: сравнивать не с чем.
 *
 * Свойство, которое здесь заперто: во втором кадре ВИДНО РОВНО ТО, ЧТО
 * МЕНЯЕТСЯ, и это то же самое множество участков, что в первом.
 */
describe('карта: «как может быть» показывает разницу, а не пустоту', () => {
  const html = map('healthy', null);

  it('меняющиеся участки выделены — их ровно столько же, сколько задето в «как есть»', () => {
    const mend = (html.match(/class="hx healthy mend"/g) ?? []).length;
    expect(mend).toBe(diag.affected);
    // и это меньше, чем вся карта: иначе выделение ничего не отделяет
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
    // остальные участки остаются с прежним знаком покоя
    expect((html.match(/>·</g) ?? []).length).toBe(diag.total - diag.affected);
  });

  /**
   * Счётчик зоны в этом кадре означает «столько здесь меняется». Обнуление
   * счётчиков и было половиной эффекта «карту выключили»: зоны переставали
   * отличаться друг от друга.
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
   * 🔴 Раньше в «как может быть» перечень заменялся одной фразой, и попасть в
   * разбор участка можно было только тапом по соте 35×40 px. Кадр оказывался и
   * нечитаемым, и без входа в подробности.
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
 * Подпись второго кадра НЕ ЗАВОДИТ СВОИХ ЧИСЕЛ: она называет те же деньги и
 * часы, что стоят в приговоре. Отдельный маршрут к тому же числу — это второй
 * источник истины, и первое же расхождение форматирования читается как ошибка
 * расчёта (в этом продукте цена такой ошибки — вся страница).
 */
describe('подпись «как может быть» говорит числами шапки', () => {
  /**
   * 🔴 ЗАМОК ПО ЗАМЕРУ НА ЖИВОЙ СТРАНИЦЕ: подпись напечатала «38–65 в месяц».
   * Диапазон часов приходит без единицы (слово «рабочих часов» в шапке —
   * отдельный фрагмент), и голое число читалось как оборванная фраза. Единицу
   * дописывает сама подпись, поэтому здесь она проверяется в результате.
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

  /** Ни одна величина не выходит на экран голым числом без единицы. */
  it('в строке нет числа без единицы измерения', () => {
    for (const worth of [
      COPY.result.healthyWorth('$400–1,1k', '38–65'),
      COPY.result.healthyWorth(null, '38–65'),
    ]) {
      expect(worth).not.toMatch(/38–65(?! рабочих часов)/);
    }
  });

  /**
   * Ни денег, ни часов (всё мельче шага валюты) — тогда обещать нечего, и
   * строка обязана остаться без числа, а не показать пустое «— это и есть цена».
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
    // зато список зон обычным текстом присутствует всегда
    expect(html).toContain('zone-legend');
  });
});

/**
 * НАХОДКИ ВЛАДЕЛЬЦА СО СКРИНШОТОВ (iPhone, Threads, 375 px, 24.09).
 * Каждая была видна на экране и не видна тестам: разметка валидна, а поверх
 * карты лежит чужое. Браузерный замер — `tools/demo-map-check.mjs` в корне репо; здесь
 * то, что выражается в разметке и стилях и потому ловится на каждом прогоне.
 */
describe('карта: фокус, имя узла и подпись зоны не закрывают соты', () => {
  const css = readFileSync(join(here, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');

  /** Тела правил, в списке селекторов которых стоит ровно этот селектор. */
  function bodiesFor(selector: string): string[] {
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).includes(selector))
      .map((m) => m[2]!);
  }

  /**
   * 🔴 Тап по соте давал фокус, и браузер рисовал `outline: auto` — чёрный
   * прямоугольник со скруглёнными углами поверх соседних сот. Снят для любого
   * фокуса, включая `:focus-visible`: общее правило страницы рисует такой же
   * прямоугольник с клавиатуры.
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
    // контур у каждой из 18 сот, и это шестиугольник (6 вершин), а не прямоугольник
    const rings = [...html.matchAll(/<polygon class="hx-focus" points="([^"]+)"/g)].map((m) => m[1]!);
    expect(rings).toHaveLength(18);
    for (const pts of rings) expect(pts.trim().split(/\s+/)).toHaveLength(6);
    // в покое контур не рисуется — иначе тап оставлял бы его так же, как рамку
    expect(bodiesFor('.opsdx .hx-focus').some((b) => /(^|;)\s*stroke\s*:\s*none/.test(b))).toBe(true);
    const lit = bodiesFor('.opsdx .hx:focus-visible .hx-focus');
    expect(lit.some((b) => /(^|;)\s*stroke\s*:\s*var\(--ink\)/.test(b)), 'с клавиатуры контур не зажигается').toBe(true);
    // и зажигается он НЕ на простом :focus — его даёт тап
    expect(bodiesFor('.opsdx .hx:focus .hx-focus')).toHaveLength(0);
  });

  /**
   * 🔴 Имя выбранного участка лежало строкой под сотой — на соседних сотах и
   * на подписи зоны («Деньги и платежи» поверх «ФИНАНСЫ · 3/3»). Замер в
   * Chromium: 15 из 18 участков. С карты оно снято: заголовок разбора с тем же
   * именем стоит сразу под картой.
   */
  it('имя выбранного участка не рисуется на карте ни в одном режиме', () => {
    for (const mode of ['sick', 'healthy'] as const) {
      for (const id of ['cash', 'rules', 'traffic']) {
        const html = map(mode, id);
        const title = TREE_NODES.find((n) => n.id === id)!.title;
        // имя живёт только во всплывающей подсказке <title> и в aria-label
        const texts = [...html.matchAll(/<text\b[^>]*>([^<]*)</g)].map((m) => m[1]!);
        expect(texts.some((t) => t.includes(title)), `«${title}» строкой на карте (${mode})`).toBe(false);
        expect(html).not.toContain('hx-name');
      }
    }
  });

  it('подпись активной зоны прижата к краю со стороны своей зоны', () => {
    const anchor = (id: string): string | undefined =>
      /class="zone-cap"[^>]*text-anchor="(\w+)"/.exec(map('sick', id))?.[1];
    // «Роли» — левая нижняя зона, «Сделка» — правая верхняя, «Деньги» — по центру снизу
    expect(anchor('roles')).toBe('start');
    expect(anchor('deal')).toBe('end');
    expect(anchor('cash')).toBe('middle');
  });
});
