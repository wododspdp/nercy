/**
 * ЗАМОК НА ПАНЕЛЬ КЛАССОВ (долг, названный в коммитах: «панель классов не
 * запирается экранным замком»).
 *
 * Ниже неё уже стоят замки на физику: состав потока — в
 * `packages/core/src/class-routes.test.ts`, маршрут по классу на экране — в
 * `class-route-view.test.ts`. Непокрытым оставалось то, что человек ЧИТАЕТ,
 * решая, кого пропускать вперёд, — а именно здесь проект уже один раз напечатал
 * ложную теорему: в пустом состоянии стояло «сумма ожидания не изменится», хотя
 * сохраняется взвешенная по загрузке сумма Σ ρ_k·Wq_k, а само среднее ожидание
 * от перестановки приоритетов меняется в полтора раза (замер Ф50-Б6).
 *
 * Видимость проверяется `visibleText`: текст в `title` для читателя экрана не
 * существует, а замок по разметке этого не различает.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClassesEditorView } from './SandboxPanel.js';
import type { SandboxClass } from '../logic/sandbox.js';
import { visibleText } from './Why.js';

let classes: SandboxClass[] = [];
const noop = (): void => {};

function markup(): string {
  return renderToStaticMarkup(
    createElement(ClassesEditorView, { classes, addClass: noop, removeClass: noop, updateClass: noop }),
  );
}
function screen(): string {
  return visibleText(markup());
}
function setClasses(next: SandboxClass[] | undefined): void {
  classes = next ?? [];
}

describe('панель классов на экране', () => {
  beforeEach(() => setClasses(undefined));

  it('пустое состояние объясняет, что сохраняется ВЗВЕШЕННАЯ сумма, а не среднее', () => {
    const text = screen();
    expect(text).toContain('Σ ρ_k·Wq_k');
    /*
     * 🔴 Ровно эта фраза здесь уже стояла и была неверной. Замок держит её
     * отсутствие: «сумма ожидания не изменится» без слова «взвешенная» — ложная
     * теорема, по которой человек примет решение о приоритетах.
     */
    expect(text).not.toMatch(/сумма ожидания не изменится/i);
    expect(text).toMatch(/среднее ожидание изменится/i);
  });

  it('кнопка называет своё действие по состоянию: разделить поток или добавить класс', () => {
    expect(screen()).toContain('+ разделить поток');
    setClasses([
      { id: 'срочные', share: 0.3, priority: 1 },
      { id: 'обычные', share: 0.7, priority: 2 },
    ]);
    const text = screen();
    expect(text).toContain('+ класс');
    expect(text).not.toContain('+ разделить поток');
  });

  it('сумма долей показана числом — иначе нормировку замечают уже по результату', () => {
    setClasses([
      { id: 'a', share: 0.3, priority: 1 },
      { id: 'b', share: 0.5, priority: 2 },
    ]);
    // 0.8, а не 1.00: панель обязана показывать ФАКТ, а не отнормированное
    expect(screen()).toContain('сумма 0.80');
  });

  it('приоритет не выдаётся за мощность: предупреждение стоит рядом с таблицей', () => {
    setClasses([{ id: 'a', share: 1, priority: 1 }]);
    const text = screen();
    expect(text).toMatch(/НЕ создаёт мощность/);
    expect(text).toMatch(/меньше = важнее/);
    expect(text).toMatch(/обязаны различаться/);
  });

  /**
   * 🔴 КНОПКА, А НЕ АТРИБУТ. Ревью показало мутацию: заменить кнопку удаления на
   * `<td title="убрать класс" />` — прежний замок считал вхождения строки в
   * РАЗМЕТКЕ, поэтому пустая ячейка с тем же `title` его устраивала. И вторую:
   * `onClick={() => undefined}` — обработчик снят, класс не убирается.
   */
  it('у каждого класса есть НАЖИМАЕМАЯ кнопка удаления, зовущая removeClass', () => {
    setClasses([
      { id: 'срочные', share: 0.3, priority: 1 },
      { id: 'обычные', share: 0.7, priority: 2 },
    ]);
    const removed: string[] = [];
    const tree = ClassesEditorView({
      classes,
      addClass: noop,
      removeClass: (id) => removed.push(id),
      updateClass: noop,
    }) as unknown;

    const buttons: Array<{ onClick?: () => void; title?: string }> = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(walk);
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if (el.type === 'button' && el.props?.['title'] === 'убрать класс') {
        buttons.push({ onClick: el.props['onClick'] as () => void, title: 'убрать класс' });
      }
      if (el.props?.['children']) walk(el.props['children']);
    };
    walk(tree);

    expect(buttons, 'кнопок удаления не по одной на класс').toHaveLength(2);
    for (const b of buttons) expect(typeof b.onClick).toBe('function');
    buttons[0]!.onClick!();
    buttons[1]!.onClick!();
    expect(removed).toEqual(['срочные', 'обычные']);
  });

  /**
   * 🔴 ЗАМОК НА ПРОВОДКУ (ревью, MED-1). Представление заперто, а обёртка,
   * которая берёт классы из стора, недостижима для всего набора: серверный
   * рендер отдаёт начальное состояние, а в нём выбран не источник. Значит
   * `classes={[]}` в обёртке стёр бы таблицу на экране при зелёных тестах.
   * Проект уже лечит это замком по исходнику — см. `gpi-view.test.ts` про
   * `BusinessEditor`.
   */
  it('обёртка берёт классы ИЗ СТОРА и передаёт действия стора', () => {
    const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/SandboxPanel.tsx'), 'utf8');
    const wrapper = src.slice(src.indexOf('function ClassesEditor()'), src.indexOf('export function ClassesEditorView'));
    expect(wrapper).toMatch(/useSandboxStore\(\(s\) => s\.net\)/);
    expect(wrapper).toMatch(/classes=\{net\.source\.classes \?\? \[\]\}/);
    for (const action of ['addClass', 'removeClass', 'updateClass']) {
      expect(wrapper).toContain(`useSandboxStore((s) => s.${action})`);
      expect(wrapper).toContain(`${action}={${action}}`);
    }
    // пустой список напрямую в обёртке = таблица классов исчезает с экрана
    expect(wrapper).not.toMatch(/classes=\{\[\]\}/);
  });

  it('каждый класс назван на экране', () => {
    setClasses([
      { id: 'срочные', share: 0.3, priority: 1 },
      { id: 'обычные', share: 0.7, priority: 2 },
    ]);
    const text = visibleText(markup());
    expect(text).toContain('срочные');
    expect(text).toContain('обычные');
  });
});
