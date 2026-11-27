/**
 * UX-аудит 06.11 (CDP): шапка Проектировщика прыгала — «Параметры» раскрывались внутри неё (высота ×2, «Прогон»
 * превращался в круг), подписи переносились, Esc не закрывал. CDP после правки: высота 60 px на 1280/1440/1920
 * с открытыми «Параметрами», Esc и клик по холсту закрывают. Здесь — замки исходника.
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
