/**
 * LOCK ON THE CLASSES PANEL.
 *
 * Below it there are already locks on physics: the flow composition — in
 * `packages/core/src/class-routes.test.ts`, routing by class on screen — in
 * `class-route-view.test.ts`. Uncovered was what a person READS when deciding
 * whom to let ahead — and exactly here the project once printed a false
 * theorem: the empty state said that the sum of waiting does not change,
 * although it is the load-weighted sum Σ ρ_k·Wq_k that is conserved, while the
 * mean wait itself changes one and a half times when priorities are rearranged
 * (measured).
 *
 * Visibility is checked with `visibleText`: text in `title` does not exist for a
 * reader of the screen, and a lock on the markup does not tell the difference.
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
     * Exactly this phrase once stood here and was wrong. The lock holds its absence:
     * "the sum of waiting does not change" without the word "weighted" is a false
     * theorem by which a person would decide on priorities.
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
    // 0.8, not 1.00: the panel must show the FACT, not a normalised value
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
   * A BUTTON, NOT AN ATTRIBUTE. A mutation: replace the delete button with an empty
   * cell carrying the same `title` — the earlier lock counted occurrences of the
   * string in the MARKUP, so an empty cell with that `title` satisfied it. And a second one:
   * `onClick={() => undefined}` — the handler removed, the class is not deleted.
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
   * A LOCK ON THE WIRING. The view is locked, but the wrapper that takes classes
   * from the store is unreachable for the whole suite: a server render returns the
   * initial state, where the source is not selected. So an empty class list
   * hard-coded in the wrapper would erase the table on screen with green tests.
   * The project already treats this with a lock on the source — see
   * `gpi-view.test.ts` about `BusinessEditor`.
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
    // an empty list right in the wrapper = the class table vanishes from the screen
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
