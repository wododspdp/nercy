/**
 * The designer header used to jump — the parameters popup expanded inside it (height ×2, the run button
 * turned into a circle), labels wrapped, Esc did not close. Measured after the fix: height 60 px at 1280/1440/1920
 * with the parameters open, Esc and a click on the canvas close it. Here are locks on the source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', '..', 'styles.css'), 'utf-8');
const bar = readFileSync(join(here, 'DesignerToolbar.tsx'), 'utf-8');
const panel = readFileSync(join(here, 'DesignerPanel.tsx'), 'utf-8');
const app = readFileSync(join(here, '..', '..', 'App.tsx'), 'utf-8');

describe('шапка Проектировщика не прыгает', () => {
  it('«Параметры» — поповер поверх (absolute), раскрытие не растягивает ряд', () => {
    expect(css).toMatch(/\.designer--v2 \.dbar \.pop__body \{[^}]*position: absolute;/);
    expect(css).toMatch(/\.designer--v2 \.dbar \.pop\[open\] \{ flex: none; \}/);
  });
  it('органы шапки не сжимаются и не переносят подписи', () => {
    expect(css).toMatch(/\.designer--v2 \.dbar \.dtool, \.designer--v2 \.dbar \.pop, \.designer--v2 \.dbar button\.go, \.designer--v2 \.dbar button\.icon \{ flex: none; \}/);
    expect(css).toMatch(/\.designer--v2 \.dbar button\.go, [^{]*\{ white-space: nowrap; \}/);
  });
  it('Esc / клик мимо закрывают «Параметры» — общий хук, тот же, что у меню', () => {
    expect(bar).toMatch(/<details className="pop" ref=\{popRef\}>/);
    expect(bar).toMatch(/useDismissDetails\(popRef\)/);
    expect(app).toMatch(/useDismissDetails\(ref\)/);
  });
  it('обрезанный статус — полный текст в подсказке', () => {
    expect(panel).toMatch(/className="status appbar__status" title=\{typeof message === 'string' \? message : undefined\}/);
  });
});
