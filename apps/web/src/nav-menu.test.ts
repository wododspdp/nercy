/**
 * One work window in the navigation row, the rest — in the
 * "📖 Reference ▾" menu on the right. Locks: every screen is reachable by EXACTLY one path,
 * the navigation row holds only the Designer, the default window is the Designer.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SCREEN_META, menuGroups, DEFAULT_VIEW } from './screens-meta.js';
import { sanitizeView, type View } from './store.js';
import { App, AppNavView, NavMenu, netTitle, netMark } from './App.js';
import { TASK_VIEWS } from './components/designer/KnowledgeDrawer.js';

const views = (gs: ReturnType<typeof menuGroups>): View[] => gs.flatMap((g) => g.items.map((i) => i.view));

describe('И1: строка навигации и меню справочника', () => {
  it('И1б: рабочего окна нет ни вкладкой, ни пунктом меню', () => {
    expect(SCREEN_META.designer.nav).toBeNull();
    expect(views(menuGroups())).not.toContain('designer');
  });

  it('каждый экран с местом в меню достижим ровно одним путём; учебные — из «Обучения»', () => {
    const all = views(menuGroups());
    const placed = (Object.keys(SCREEN_META) as View[]).filter((v) => SCREEN_META[v].nav !== null);
    expect(all.slice().sort()).toEqual(placed.slice().sort());
    expect(new Set(all).size).toBe(all.length);
    // the menu holds the Reference and Learning; training screens are links from Learning
    // the Constructor is a menu item (and still the entry into tasks from Learning)
    expect(all).toEqual(['gloss', 'learn', 'sandbox']);
    for (const v of TASK_VIEWS.filter((x) => x !== 'sandbox')) expect(all, `${v} не в меню — открывается из «Обучения»`).not.toContain(v);
  });

  it('владелец 07.11 (1а): меню — «Справочник» и «Обучение»; «До слияния» убрано', () => {
    expect(menuGroups().map((g) => [g.label, g.items.map((i) => i.view)])).toEqual([['', ['gloss', 'learn', 'sandbox']]]);
    expect(SCREEN_META.sandbox.nav).toBe('');
    expect(SCREEN_META.import.nav).toBeNull();
    // the obsolete "trainer" leads to the Constructor (sanitizeView) — it is not duplicated as a second menu item
    expect(SCREEN_META.trainer.nav).toBeNull();
  });

  it('Б-361: в меню есть «🛠 Конструктор»; открыт Конструктор — подсвечен он, а не «Обучение»', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { view: 'designer', onGo: () => {} }));
    expect(html).toMatch(/<button class="navmenu__item">🛠 Конструктор<\/button>/);
    const on = renderToStaticMarkup(createElement(NavMenu, { view: 'sandbox', onGo: () => {} }));
    expect(on).toMatch(/aria-current="page"[^>]*>🛠 Конструктор</);
    expect(on).not.toMatch(/aria-current="page"[^>]*>📚 Обучение</);
    expect(on).toMatch(/<span class="navmenu__cur">🛠 Конструктор<\/span>/);
    // the item leads to the Constructor (onClick → onGo(it.view))
    const items = menuGroups().flatMap((g) => g.items);
    expect(items.find((i) => i.title === '🛠 Конструктор')?.view).toBe('sandbox');
  });

  it('окно по умолчанию — Проектировщик: мусор и пустота открывают его', () => {
    expect(DEFAULT_VIEW).toBe('designer');
    expect(sanitizeView('nope')).toBe('designer');
    expect(sanitizeView(null)).toBe('designer');
    expect(sanitizeView('pool')).toBe('pool');
  });

  it('меню показывает все пункты; открытый из меню экран виден на кнопке', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { view: 'learn', onGo: () => {} }));
    for (const g of menuGroups()) for (const it of g.items) expect(html).toContain(it.title);
    expect(html).toContain('navmenu__btn--active');
    expect(html).toMatch(/<span class="navmenu__cur">📚 Обучение<\/span>/);
    expect(html).toMatch(/aria-current="page"[^>]*>📚 Обучение</);
  });

  it('открыт сам Справочник: кнопка подсвечена, имя не задваивается', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { view: 'gloss', onGo: () => {} }));
    expect(html).toContain('navmenu__btn--active');
    expect(html).not.toContain('navmenu__cur');
  });

  it('устаревший «trainer» из прошлой сессии — сам Конструктор, видимый в меню', () => {
    expect(sanitizeView('trainer')).toBe('sandbox');
  });

  it('группы меню — role="group" с подписью; не role="menu" (стрелок нет)', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { view: 'designer', onGo: () => {} }));
    expect(html).not.toMatch(/role="menu/);
    expect(html).toContain('role="group" aria-label="Справочник"');
    for (const l of ['Занятие', 'Блоки', 'До слияния']) expect(html).not.toContain(`aria-label="${l}"`);
  });

  it('из рабочего окна кнопка меню не подсвечена', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { view: 'designer', onGo: () => {} }));
    expect(html).not.toContain('navmenu__btn--active');
    expect(html).not.toContain('navmenu__cur');
  });

  const navOf = (view: View = 'designer', mark = ''): string => renderToStaticMarkup(createElement(AppNavView,
    { view, hints: true, net: 'Касса', mark, onGo: () => {}, onToggleHints: () => {} }));

  it('И1б: на схеме слева — имя продукта и сети, без вкладки и без «← К схеме»', () => {
    const nav = navOf();
    const left = nav.slice(0, nav.indexOf('topbar__right'));
    expect(left).toMatch(/class="brand"[^>]*aria-current="page"/);
    expect(left).toContain('Операционный архитектор');
    expect(left).toContain('class="brand__net"');
    expect(left).not.toContain('back-to-schema');
    expect(left).not.toContain('class="navtab"');
    for (const t of ['🧭', '📅 Сегодня', '🎓 Gates', '🛠 Конструктор', '📥 Данные']) expect(left).not.toContain(t);
  });

  it('И1б: на экране из меню — «← К схеме»; имя продукта не отмечено текущим', () => {
    const nav = navOf('pool');
    const left = nav.slice(0, nav.indexOf('topbar__right'));
    expect(left).toContain('← К схеме');
    expect(left).not.toMatch(/class="brand"[^>]*aria-current/);
  });

  it('имя сети: черновик, сохранённая сеть, задача; метка — только «сеть задачи правлена»', () => {
    expect(netTitle('draft', null)).toBe('черновик');
    expect(netTitle('net:Тбилиси-пик', null)).toBe('Тбилиси-пик');
    const o = { taskId: 't1', title: 'Касса', sloP95: 1, budget: 1, modified: true };
    expect(netTitle('task:t1', o)).toBe('Касса');
    // a task network was saved under its own name — the header shows the SAVED name, no task label
    expect(netTitle('net:моя', o)).toBe('моя');
    expect(netMark('net:моя', o)).toBe('');
    expect(netMark('draft', null)).toBe('');
    expect(netMark('task:t1', o)).toBe(' · правлена после загрузки задачи');
    expect(netMark('task:t1', { ...o, modified: false })).toBe('');
    expect(navOf('designer', ' · правлена после загрузки задачи')).toMatch(/brand__net[^>]*>Касса · правлена после загрузки задачи</);
    expect(navOf('designer')).toMatch(/brand__net[^>]*>Касса</);
    // wiring: the app header takes the name from the storage (at start — a draft)
    expect(renderToStaticMarkup(createElement(App))).toMatch(/brand__net[^>]*>черновик</);
  });

  it('шапка: справа подсказки и меню', () => {
    const nav = navOf();
    const right = nav.slice(nav.indexOf('topbar__right'));
    expect(right.indexOf('Подсказки')).toBeGreaterThan(-1);
    expect(right.indexOf('navmenu')).toBeGreaterThan(right.indexOf('Подсказки'));
  });

  it('телефон (≤640px): длинные подписи шапки скрыты — кнопка меню не уезжает за край (CDP 390px: 378 из 390)', () => {
    // with core.autocrlf=true the working copy of styles.css has CRLF (LF in the index); the test is about CSS rules, not
    // line endings — normalise to LF. The block start is looked up explicitly (indexOf −1 gave slice(-1) of length 1 — "found").
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf-8').replace(/\r\n/g, '\n');
    const start = css.indexOf('@media (max-width: 640px) {\n  .topbar {');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = css.slice(start);
    const end = block.indexOf('\n}\n');
    expect(end).toBeGreaterThan(0);
    expect(block.slice(0, end)).toMatch(/\.topbar__wide \{ display: none; \}/);
    // on a phone the header scrolls by itself (overflow-x) and would clip an absolute menu
    expect(block.slice(0, end)).toMatch(/\.navmenu__body \{ position: fixed;/);
    const html = renderToStaticMarkup(createElement(App));
    expect(html).toMatch(/hints-toggle[^>]*>💡<span class="topbar__wide">/);
  });
});

describe('ревью 07.11: учебные экраны и задачи Конструктора', () => {
  it('открыт учебный экран (Пул) — подсвечено «Обучение»: видно, где ты', () => {
    const html = renderToStaticMarkup(createElement(NavMenu, { view: 'pool', onGo: () => {} }));
    expect(html).toContain('navmenu__btn--active');
    expect(html).toMatch(/aria-current="page"[^>]*>📚 Обучение</);
  });
  it('задачи Конструктора (T1/T2) достижимы из «Обучения»', () => {
    expect(TASK_VIEWS).toContain('sandbox');
  });
});
