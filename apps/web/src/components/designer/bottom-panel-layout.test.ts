/**
 * Нижняя панель Проектировщика на десктопе — СТРОКА сетки, а не оверлей (06.11):
 * раньше панель 520 px (position:absolute, z-index 20) накрывала связи и обе колонки — кликнуть связь,
 * пока панель открыта, было нельзя. Живой пруф — CDP 1920: elementFromPoint по связи = зона нажатия связи
 * (без класса — панель). Здесь замок от тихого отката правила.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const css = noComments(readFileSync(join(here, '..', '..', 'styles.css'), 'utf-8'));
const panel = noComments(readFileSync(join(here, 'DesignerPanel.tsx'), 'utf-8'));

/** тело последнего блока @media (min-width: 1021px) */
function desktopBlock(): string {
  const i = css.lastIndexOf('@media (min-width: 1021px)');
  expect(i).toBeGreaterThan(-1);
  let depth = 0; let start = -1;
  for (let k = i; k < css.length; k++) {
    if (css[k] === '{') { depth++; if (start < 0) start = k; }
    else if (css[k] === '}') { depth--; if (depth === 0) return css.slice(start + 1, k); }
  }
  throw new Error('блок не закрыт');
}

describe('нижняя панель — строка сетки на десктопе', () => {
  it('класс designer--bottom-open ставится ровно когда панель открыта', () => {
    expect(panel).toMatch(/\$\{bottom !== null \? ' designer--bottom-open' : ''\}/);
  });
  it('на десктопе панель статична в области bottom, сетка даёт ей третью строку, холст не меньше 240 px', () => {
    const b = desktopBlock();
    const grid = /\.designer\.designer--bottom-open\s*\{([^}]*)\}/.exec(b)?.[1] ?? '';
    expect(grid).toMatch(/grid-template-areas:\s*'bar bar bar'\s*'layers canvas insp'\s*'bottom bottom bottom'/);
    // ревью: строка панели берёт только оставшееся место — на 1280×720 раньше вылезала прокрутка страницы
    expect(grid).toMatch(/grid-template-rows:\s*auto minmax\(240px, 1fr\) minmax\(0, auto\)/);
    const dr = /\.designer--bottom-open \.drawer--bottom\s*\{([^}]*)\}/.exec(b)?.[1] ?? '';
    expect(dr).toMatch(/position:\s*static/);
    expect(dr).toMatch(/grid-area:\s*bottom/);
    expect(dr).toMatch(/max-height:\s*46vh/);
    expect(dr).toMatch(/min-height:\s*0/);
    // ревью: лоток внутри панели без своей прокрутки (было две одна в другой)
    expect(b).toMatch(/\.designer--bottom-open \.drawer--bottom \.designer-tray\s*\{[^}]*max-height:\s*none/);
  });
});

describe('холст держит центр при смене размера (ревью: граф уезжал под край)', () => {
  it('сдвиг на половину разницы, масштаб тот же; без изменения размера — без сдвига', async () => {
    const { centerShift } = await import('../NetworkCanvas.js');
    expect(centerShift({ x: 10, y: 250, zoom: 0.7 }, { w: 1300, h: 691 }, { w: 1300, h: 283 })).toEqual({ x: 10, y: 46, zoom: 0.7 });
    expect(centerShift({ x: 10, y: 46, zoom: 0.7 }, { w: 1300, h: 283 }, { w: 1300, h: 691 })).toEqual({ x: 10, y: 250, zoom: 0.7 });
    expect(centerShift({ x: 5, y: 5, zoom: 2 }, { w: 800, h: 600 }, { w: 600, h: 600 })).toEqual({ x: -95, y: 5, zoom: 2 });
    expect(centerShift({ x: 5, y: 5, zoom: 2 }, { w: 800, h: 600 }, { w: 800, h: 600 })).toEqual({ x: 5, y: 5, zoom: 2 });
  });
  it('компонент удержания центра стоит внутри холста', () => {
    const src = noComments(readFileSync(join(here, '..', 'NetworkCanvas.tsx'), 'utf-8'));
    expect(src).toMatch(/<KeepCenterOnResize \/>\s*\{fitKey !== undefined && <ReadableFit focusId=\{focusId\} fitKey=\{fitKey\} \/>\}\s*<\/ReactFlow>/);
    // UX-аудит 06.11: встроенный fitView сжимал цепочку до 0,6 — вместо него читаемое вписывание
    // ревью С4: старый Конструктор (без fitKey) — прежний fitView; Проектировщик — читаемое вписывание
    expect(src).toMatch(/fitView=\{fitKey === undefined\}/);
    expect(src).toMatch(/new ResizeObserver/);
  });
});
