/**
 * The designer's bottom panel on desktop is a grid ROW, not an overlay:
 * earlier a 520 px panel (position:absolute, z-index 20) covered the edges and both columns — an edge could not be
 * clicked while the panel was open. Live proof in a 1920 browser: elementFromPoint on an edge = the edge's hit zone
 * (without the class — the panel). Here is a lock against a silent rollback of the rule.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const css = noComments(readFileSync(join(here, '..', '..', 'styles.css'), 'utf-8'));
const panel = noComments(readFileSync(join(here, 'DesignerPanel.tsx'), 'utf-8'));

/** body of the last @media (min-width: 1021px) block */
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
    // the panel row takes only the remaining space — at 1280×720 a page scroll used to appear
    expect(grid).toMatch(/grid-template-rows:\s*auto minmax\(240px, 1fr\) minmax\(0, auto\)/);
    const dr = /\.designer--bottom-open \.drawer--bottom\s*\{([^}]*)\}/.exec(b)?.[1] ?? '';
    expect(dr).toMatch(/position:\s*static/);
    expect(dr).toMatch(/grid-area:\s*bottom/);
    expect(dr).toMatch(/max-height:\s*46vh/);
    expect(dr).toMatch(/min-height:\s*0/);
    // the tray inside the panel has no scroll of its own (there used to be two, one inside the other)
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
    // the built-in fitView squeezed the chain down to 0.6 — a readable fit is used instead;
    // the old sandbox (without fitKey) keeps the earlier fitView; the designer — the readable fit
    expect(src).toMatch(/fitView=\{fitKey === undefined\}/);
    expect(src).toMatch(/new ResizeObserver/);
  });
});
