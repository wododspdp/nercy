/**
 * The designer skeleton: the screen registry, the shared Tabs, four zones,
 * networks/presets moved into the tools, the node — into the inspector.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SCREENS } from '../../screens.js';
import { SCREEN_META, navGroups } from '../../screens-meta.js';
import { sanitizeView, type View } from '../../store.js';
import { useSandboxStore } from '../../sandbox-store.js';
import { SandboxPanel, PresetsPanel, SavedNetsPanel } from '../SandboxPanel.js';
import { Tabs } from '../Tabs.js';
import { Drawer } from './Drawer.js';
import { TaskLinks, TASK_VIEWS } from './KnowledgeDrawer.js';
import { DesignerInspectorView, DesignerPanel } from './DesignerPanel.js';
import { NetTray } from './DesignerToolbar.js';
import { visibleText } from '../Why.js';

const here = dirname(fileURLToPath(import.meta.url));
const flat = (el: ReturnType<typeof createElement>): string => visibleText(renderToStaticMarkup(el)).replace(/\s+/g, ' ');
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('реестр экранов вместо тернарника', () => {
  it('у каждого вида есть экран и заголовок', () => {
    const views = Object.keys(SCREEN_META) as View[];
    for (const v of views) {
      expect(SCREENS[v], `нет экрана для ${v}`).toBeTypeOf('function');
      expect(SCREEN_META[v].title.length).toBeGreaterThan(0);
    }
    expect(Object.keys(SCREENS).sort()).toEqual(views.slice().sort());
  });

  it('И1б: рабочее окно — без вкладки и пункта меню; Данные в меню не показаны; Б-361 (владелец 24.11): Конструктор — показан', () => {
    expect(navGroups().flatMap((g) => g.items.map((i) => i.view))).not.toContain('designer');
    expect(navGroups().flatMap((g) => g.items.map((i) => i.view))).not.toContain('import');
    expect(navGroups().flatMap((g) => g.items.map((i) => i.view))).toContain('sandbox');
    expect(SCREENS.designer).toBe(DesignerPanel);
    expect(SCREENS.sandbox).toBe(SandboxPanel);
  });

  it('устаревший «trainer» открывает Конструктор, но в меню его нет', () => {
    expect(SCREENS.trainer).toBe(SandboxPanel);
    expect(navGroups().flatMap((g) => g.items.map((i) => i.view))).not.toContain('trainer');
  });

  it('вид «designer» переживает перезагрузку, мусор — нет', () => {
    expect(sanitizeView('designer')).toBe('designer');
    expect(sanitizeView('nope')).toBe('designer');
  });

  it('App.tsx больше не выбирает экран тернарником', () => {
    const app = stripComments(readFileSync(join(here, '..', '..', 'App.tsx'), 'utf-8'));
    expect(app).not.toMatch(/view === '[a-z0-9]+' \?/);
    expect(app).toMatch(/SCREENS\[view\]/);
  });
});

describe('общий компонент вкладок', () => {
  it('ровно одна выбранная вкладка, разметка как у Конструктора', () => {
    const html = renderToStaticMarkup(createElement(Tabs<'a' | 'b'>, {
      items: [{ id: 'a', label: 'Первая' }, { id: 'b', label: 'Вторая' }],
      value: 'b', onChange: () => {}, ariaLabel: 'проба',
    }));
    expect(html).toContain('role="tablist"');
    expect([...html.matchAll(/aria-selected="true"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['Вторая']);
    expect(html).toContain('class="tab tab--on"');
  });
});

describe('инспектор: узел или сводка', () => {
  beforeEach(() => useSandboxStore.getState().reset());

  it('блок 2: ничего не выбрано → КОРОТКАЯ сводка; полные показатели — кнопкой в нижнюю панель, не в правую колонку', () => {
    const html = renderToStaticMarkup(createElement(DesignerInspectorView, { selectedId: null, onClear: () => {}, summary: 'КЛЮЧЕВЫЕ-ЧИСЛА' }));
    expect(html).toContain('Сводка по системе');
    expect(html).toContain('КЛЮЧЕВЫЕ-ЧИСЛА');
    expect(html).toContain('📊 Все показатели');
    expect(html).not.toContain('aria-label="Показатели прогона схемы"');
  });

  it('блок 2: выбран узел — секции сворачиваются; параметры узла и переменные свёрнуты', () => {
    const id = useSandboxStore.getState().net.stations[0]!.id;
    const html = renderToStaticMarkup(createElement(DesignerInspectorView, { selectedId: id, onClear: () => {}, nodeVars: 'ПЕРЕМЕННЫЕ' }));
    expect(html).toContain('<details class="panel dsec" data-sec="node">');
    expect(html).toContain('<details class="panel dsec" data-sec="vars">');
    expect(html).not.toMatch(/data-sec="(node|vars)" open/);
  });

  it('выбран узел → его параметры (бывшая вкладка «Узел») и выход к сводке', () => {
    const id = useSandboxStore.getState().net.stations[0]!.id;
    const t = flat(createElement(DesignerInspectorView, { selectedId: id, onClear: () => {} }));
    expect(t).toContain(`Узел ${id}`);
    expect(t).toContain('к сводке');
    expect(t).not.toContain('Сводка по системе');
  });
});

describe('инструменты: «Сеть» и «Пресеты» Конструктора — в нижней панели', () => {
  it('нижняя панель закрыта — лоток «Узлы и связи» не смонтирован', () => {
    expect(flat(createElement(DesignerPanel))).not.toContain('+ станция');
  });

  it('«Узлы и связи» — список узлов и кнопки структуры', () => {
    const t = flat(createElement(NetTray));
    for (const s of ['Ноды', '+ станция', '+ ветка', '− удалить']) expect(t).toContain(s);
  });

  it('«Версии» — пресеты и мои сети (нижняя панель)', () => {
    // the place of use is guarded by the behavioural BottomContent test below
    const t = flat(createElement('div', null, createElement(SavedNetsPanel), createElement(PresetsPanel)));
    expect(t).toContain('Пресеты');
    expect(t).toContain('Мои сети');
  });

  it('список узлов — ОДИН общий модуль: Конструктор его импортирует, а не держит копию', () => {
    const sand = readFileSync(join(here, '..', 'SandboxPanel.tsx'), 'utf-8');
    expect(sand).toContain("import { NodesPanel } from './sandbox-tools.js'");
    expect(sand).toContain('<NodesPanel />');
    expect(sand).not.toContain('<h3>Ноды</h3>');
  });
});

describe('выдвижные панели', () => {
  it('закрытая панель не монтирует содержимое', () => {
    expect(renderToStaticMarkup(createElement(Drawer, { open: false, title: 'x', onClose: () => {}, children: 'тяжёлое' }))).toBe('');
  });

  it('«Знания» ведут во все разделы с задачами', () => {
    const t = flat(createElement(TaskLinks, { onGo: () => {} }));
    for (const v of TASK_VIEWS) expect(t).toContain(SCREEN_META[v].title);
  });
});

describe('раздел целиком', () => {
  beforeEach(() => useSandboxStore.getState().reset());

  it('блок 2: зоны на месте; вкладки слоёв слева; общие инструменты сверху; обучение убрано', () => {
    const html = renderToStaticMarkup(createElement(DesignerPanel));
    expect(html).toContain('class="designer-bar"');
    expect(html).toContain('aria-label="Слои"');
    expect(html).toContain('designer-canvas');
    expect(html).toContain('aria-label="Инспектор"');
    expect(html).toContain('▶ Прогон схемы');
    for (const t of ['Сводка', 'Поток', 'Деньги', 'Системы', 'Люди', 'Правила', 'Факт по данным']) expect(html).toContain(`<span class="dtab__name">${t}</span>`);
    expect(html).toContain('aria-selected="true" data-tab="summary"');
    for (const t of ['Выбор', 'Узлы и связи', 'Версии', 'Импорт/экспорт']) expect(html).toContain(`<span class="dtool__label">${t}</span>`);
    expect(html).not.toContain('📚 Знания');
  });

  it('блок 2: «Обучение» — пункт меню (владелец 07.11: один пункт, учебные экраны — внутри)', () => {
    expect(SCREEN_META.learn).toEqual({ title: '📚 Обучение', nav: '' });
    expect(navGroups().flatMap((g) => g.items.map((i) => i.view))).toContain('learn');
    expect(flat(createElement(SCREENS.learn))).toContain('Задачи:');
  });
});

describe('ревью В2: нижняя панель — сопоставление «кнопка → содержимое» (поведенчески)', () => {
  it('каждая панель показывает своё содержимое', async () => {
    const { BottomContent } = await import('./DesignerPanel.js');
    const t = (bottom: 'net' | 'versions' | 'io' | 'vars' | 'results' | 'tab', tab: Parameters<typeof BottomContent>[0]['tab'] = 'summary') =>
      flat(createElement(BottomContent, { bottom, tab }));
    expect(t('net')).toContain('+ станция');
    expect(t('versions')).toContain('Пресеты');
    expect(t('versions')).toContain('Мои сети');
    expect(t('io')).toContain('Экспорт / импорт JSON');
    expect(t('io')).toContain('Свои данные');
    expect(t('vars')).toContain('Строгий список');
    expect(t('tab', 'fact')).toContain('Свои данные');
    expect(t('tab', 'flow')).toContain('ρ');
    expect(t('tab', 'summary')).toBe('');
    expect(t('results')).not.toBe('');
  });

  it('владелец 07.11 (3а): заглушек «скоро» в рабочей колонке нет', async () => {
    const { DesignerTabsView } = await import('./DesignerPanel.js');
    const html = renderToStaticMarkup(createElement(DesignerTabsView, { active: 'summary', figures: {}, onSelect: () => {} }));
    expect(html).not.toContain('dtabs__soon');
    for (const name of ['Операционная безопасность', 'Мониторинг']) expect(html).not.toContain(name);
    expect(html).not.toContain('скоро');
  });
});
