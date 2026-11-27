/** Cards of an agent-built scene used to stick together on the canvas — the rule for spacing between nodes. */
import { describe, it, expect } from 'vitest';
import { separateNodes, spaceLayoutNodes, lensLineCount, lensCardHeight, CANVAS_GAP, LENS_CARD_W, type NodeBox } from './canvas-spacing.js';

const card = (h: number): (() => NodeBox) => () => ({ w: LENS_CARD_W, h });
/** any two boxes are separated by at least the gap along at least one axis */
function apart(pos: Record<string, { x: number; y: number }>, box: (id: string) => NodeBox): boolean {
  const ids = Object.keys(pos);
  for (const a of ids) for (const b of ids) {
    if (a >= b) continue;
    const [p, q] = [pos[a]!, pos[b]!];
    const [bp, bq] = [box(a), box(b)];
    const okX = p.x <= q.x ? q.x - p.x >= bp.w + CANVAS_GAP.x : p.x - q.x >= bq.w + CANVAS_GAP.x;
    const okY = p.y <= q.y ? q.y - p.y >= bp.h + CANVAS_GAP.y : p.y - q.y >= bq.h + CANVAS_GAP.y;
    if (!okX && !okY) return false;
  }
  return true;
}

describe('разведение узлов холста', () => {
  it('налезающая карточка опускается под соседку с зазором; x не меняется', () => {
    const out = separateNodes({ A: { x: 0, y: 0 }, B: { x: 100, y: 50 } }, card(150));
    expect(out['A']).toEqual({ x: 0, y: 0 });
    expect(out['B']).toEqual({ x: 100, y: 150 + CANVAS_GAP.y });
  });

  it('разведённые узлы не трогаются — и по горизонтали (соседние колонки), и по вертикали', () => {
    const pos = { A: { x: 0, y: 0 }, B: { x: LENS_CARD_W + CANVAS_GAP.x, y: 10 }, C: { x: 0, y: 150 + CANVAS_GAP.y } };
    expect(separateNodes(pos, card(150))).toEqual(pos);
  });

  it('каскад: три карточки в одной точке встают столбиком; порядок сверху вниз сохраняется', () => {
    const out = separateNodes({ C: { x: 0, y: 0 }, A: { x: 0, y: 0 }, B: { x: 0, y: 0 } }, card(100));
    // at equal coordinates — by id
    expect([out['A']!.y, out['B']!.y, out['C']!.y]).toEqual([0, 140, 280]);
    const order = separateNodes({ A: { x: 0, y: 0 }, B: { x: 0, y: 30 }, C: { x: 0, y: 20 } }, card(100));
    expect(order['A']!.y < order['C']!.y && order['C']!.y < order['B']!.y).toBe(true);
  });

  it('высота у каждого своя: высокая карточка отодвигает соседку дальше', () => {
    const box = (id: string): NodeBox => ({ w: LENS_CARD_W, h: id === 'A' ? 200 : 80 });
    const out = separateNodes({ A: { x: 0, y: 0 }, B: { x: 0, y: 10 } }, box);
    expect(out['B']!.y).toBe(200 + CANVAS_GAP.y);
  });

  it('сцена private reference case (позиции из файла): после разведения пересечений нет; без разведения — были', () => {
    const pos = {
      SRC: { x: 0, y: 270 }, RP: { x: 0, y: 260 },
      P_ACT: { x: 320, y: 0 }, P_ACT_S: { x: 320, y: 110 }, P_SKIP: { x: 320, y: 220 },
      R_ACT: { x: 320, y: 400 }, R_ACT_S: { x: 320, y: 510 }, R_SKIP: { x: 320, y: 620 },
      R_DAMAGE: { x: 640, y: 330 }, R_HAGGLE: { x: 940, y: 330 }, R_SENIOR: { x: 640, y: 470 },
    };
    const box = (id: string): NodeBox => (id === 'SRC' ? { w: 300, h: 60 } : { w: LENS_CARD_W, h: lensCardHeight(5) });
    expect(apart(pos, box)).toBe(false);
    expect(apart(separateNodes(pos, box), box)).toBe(true);
  });

  it('случайные раскладки: всегда без пересечений, x никогда не меняется, y только растёт', () => {
    let seed = 7;
    const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let t = 0; t < 50; t++) {
      const pos: Record<string, { x: number; y: number }> = {};
      for (let i = 0; i < 12; i++) pos[`N${i}`] = { x: Math.round(rnd() * 900), y: Math.round(rnd() * 600) };
      const box = (id: string): NodeBox => ({ w: id.endsWith('1') ? 200 : LENS_CARD_W, h: 80 + (Number(id.slice(1)) % 5) * 25 });
      const out = separateNodes(pos, box);
      expect(apart(out, box)).toBe(true);
      for (const id of Object.keys(pos)) { expect(out[id]!.x).toBe(pos[id]!.x); expect(out[id]!.y).toBeGreaterThanOrEqual(pos[id]!.y); }
    }
  });

  it('узлы React Flow: двигать нечего — тот же массив; есть что — новые объекты только у сдвинутых', () => {
    const nodes = [{ id: 'A', type: 'sand', position: { x: 0, y: 0 } }, { id: 'B', type: 'sand', position: { x: 0, y: 500 } }];
    expect(spaceLayoutNodes(nodes, () => 3)).toBe(nodes);
    const close = [{ id: 'A', type: 'sand', position: { x: 0, y: 0 } }, { id: 'B', type: 'sand', position: { x: 0, y: 20 } }];
    const out = spaceLayoutNodes(close, () => 3);
    expect(out[0]).toBe(close[0]);
    expect(out[1]!.position.y).toBe(lensCardHeight(3) + CANVAS_GAP.y);
    // a non-lens node (entry/exit) is a compact box
    const io = spaceLayoutNodes([{ id: 'SRC', position: { x: 0, y: 0 } }, { id: 'X', position: { x: 0, y: 10 } }], () => undefined);
    expect(io[1]!.position.y).toBe(60 + CANVAS_GAP.y);
    // the entry is wider than a card (the flow caption): a neighbouring column 300 px from it is already close
    const wide = spaceLayoutNodes([{ id: 'SRC', position: { x: 40, y: 400 } }, { id: 'P', type: 'sand', position: { x: 320, y: 314 } }], (id) => (id === 'P' ? 2 : undefined));
    expect(wide[1]!.position.y === 314 && wide[0]!.position.y === 400).toBe(false);
  });

  it('строки линзы: одна линза — строки; несколько — заголовок блока + строки; высота растёт со строками', () => {
    expect(lensLineCount(undefined)).toBeUndefined();
    expect(lensLineCount({ lines: [1, 2, 3] })).toBe(3);
    expect(lensLineCount({ lines: [], sections: [{ lines: [1, 2] }, { lines: [1] }] })).toBe(5);
    expect(lensCardHeight(5)).toBeGreaterThan(lensCardHeight(2));
    // measured in the browser: 5 lines — up to 191 px; the rule's margin is not less than the measurement
    expect(lensCardHeight(5)).toBeGreaterThanOrEqual(191);
    expect(lensCardHeight(2)).toBeGreaterThanOrEqual(134);
  });
});

describe('владелец 09.11: название шага видно целиком', () => {
  it('строки названия считаются по словам; длинное слово режется по ширине', async () => {
    const { titleLines, TITLE_CHARS_PER_LINE } = await import('./canvas-spacing.js');
    expect(titleLines(undefined)).toBe(1);
    expect(titleLines('Выдача без акта')).toBe(1);
    // this title wraps into 4 lines by words
    expect(titleLines('Поздний штраф: оплатить, найти бронь, написать клиенту')).toBe(4);
    // measured in the browser: this title takes 4 lines in a card; the estimate is not less than the measurement
    expect(titleLines('Согласовать сумму удержания и договориться с клиентом')).toBeGreaterThanOrEqual(4);
    expect(titleLines('x'.repeat(TITLE_CHARS_PER_LINE * 2 + 1))).toBe(3);
  });
  it('карточка с длинным названием выше и отодвигает соседку дальше', async () => {
    const { titleLines } = await import('./canvas-spacing.js');
    const long = 'Новое повреждение: фото в тему машины, цена ремонта';
    expect(lensCardHeight(4, long)).toBe(lensCardHeight(4) + 18 * (titleLines(long) - 1));
    const out = spaceLayoutNodes([{ id: 'A', type: 'sand', position: { x: 0, y: 0 } }, { id: 'B', type: 'sand', position: { x: 0, y: 10 } }],
      () => 4, (id) => (id === 'A' ? long : undefined));
    expect(out[1]!.position.y).toBe(lensCardHeight(4, long) + CANVAS_GAP.y);
  });
});
