/** UX-аудит 06.11: читаемое вписывание холста. */
import { describe, it, expect } from 'vitest';
import { readableViewport, keepInView, boundsOf, shouldRefit, noneInView, NODE_FALLBACK, READABLE_MIN_ZOOM, READABLE_MAX_ZOOM, FIT_PAD } from './canvas-fit.js';

describe('readableViewport', () => {
  it('цепочка шире окна: масштаб не ниже порога читаемости, начало процесса у левого края', () => {
    // 5 позиций по 300 px (замер CDP: стандартный fitView давал 0,6)
    const v = readableViewport({ x: 0, y: 0, width: 1450, height: 120 }, { w: 1130, h: 760 })!;
    expect(v.zoom).toBe(READABLE_MIN_ZOOM);
    expect(v.x).toBe(FIT_PAD);
    expect(v.y).toBeCloseTo((760 - 120 * READABLE_MIN_ZOOM) / 2, 6);
  });

  it('маленький граф на большом окне: не раздувается сверх потолка и стоит по центру', () => {
    const v = readableViewport({ x: 100, y: 50, width: 600, height: 100 }, { w: 1600, h: 900 })!;
    expect(v.zoom).toBe(READABLE_MAX_ZOOM);
    expect(v.x).toBeCloseTo((1600 - 600 * READABLE_MAX_ZOOM) / 2 - 100 * READABLE_MAX_ZOOM, 6);
  });

  it('помещается между порогами — обычное вписывание по центру', () => {
    const v = readableViewport({ x: 0, y: 0, width: 1000, height: 200 }, { w: 1000 + 2 * FIT_PAD, h: 600 })!;
    expect(v.zoom).toBeCloseTo(1, 9);
    expect(v.x).toBeCloseTo(FIT_PAD, 9);
  });

  it('высокий граф, не влезающий по высоте: верх у верхнего края', () => {
    const v = readableViewport({ x: 0, y: -40, width: 300, height: 2000 }, { w: 1200, h: 700 })!;
    expect(v.zoom).toBe(READABLE_MIN_ZOOM);
    expect(v.y).toBeCloseTo(FIT_PAD + 40 * READABLE_MIN_ZOOM, 9);
  });

  it('нулевой размер окна или пустой граф — нет ответа (не ставить NaN-вид)', () => {
    expect(readableViewport({ x: 0, y: 0, width: 100, height: 100 }, { w: 0, h: 500 })).toBeNull();
    expect(readableViewport({ x: 0, y: 0, width: 0, height: 0 }, { w: 800, h: 500 })).toBeNull();
  });
});

describe('keepInView', () => {
  const size = { w: 830, h: 340 };
  it('новый шаг справа за краем — вид сдвигается, чтобы он целиком был в кадре', () => {
    const v = { x: 32, y: 50, zoom: 0.85 };
    const n = { x: 1500, y: 0, width: 250, height: 60 };
    const out = keepInView(v, n, size);
    expect((n.x + n.width) * out.zoom + out.x).toBeCloseTo(size.w - FIT_PAD, 9);
    expect(out.zoom).toBe(0.85);
  });
  it('узел уже в кадре — вид не трогается', () => {
    const v = { x: 32, y: 50, zoom: 1 };
    expect(keepInView(v, { x: 100, y: 10, width: 200, height: 60 }, size)).toEqual(v);
  });
  it('узел левее кадра — сдвиг вправо', () => {
    const out = keepInView({ x: -900, y: 0, zoom: 1 }, { x: 100, y: 10, width: 200, height: 60 }, size);
    expect(100 + out.x).toBeCloseTo(FIT_PAD, 9);
  });
});

describe('boundsOf', () => {
  it('неизмеренный узел (за кадром) — размер по CSS, а не ноль: набор не пропускается', () => {
    const b = boundsOf([{ x: 0, y: 0, width: 120, height: 40 }, { x: 1500, y: 10 }])!;
    expect(b).toEqual({ x: 0, y: 0, width: 1500 + NODE_FALLBACK.width, height: 10 + NODE_FALLBACK.height });
  });
  it('пустой набор — нет границ', () => { expect(boundsOf([])).toBeNull(); });
});

describe('shouldRefit (ревью С5)', () => {
  it('первый показ и новый шаг — вписать', () => {
    expect(shouldRefit(null, ['S1'])).toBe(true);
    expect(shouldRefit(['S1', 'S2'], ['S1', 'S2', 'S3'])).toBe(true);
  });
  it('удаление шага и тот же набор — НЕ вписывать (ручной сдвиг цел)', () => {
    expect(shouldRefit(['S1', 'S2', 'S3'], ['S1', 'S3'])).toBe(false);
    expect(shouldRefit(['S1', 'S2'], ['S2', 'S1'])).toBe(false);
  });
  it('пустая сеть — нечего вписывать', () => { expect(shouldRefit(null, [])).toBe(false); });
});

describe('noneInView (CDP 07.11: после «Сброса» сеть за кадром)', () => {
  const size = { w: 800, h: 400 };
  it('все шаги за кадром — да; хоть один частично в кадре — нет', () => {
    const v = { x: -3000, y: 0, zoom: 1 };
    expect(noneInView(v, [{ x: 0, y: 0, width: 250, height: 80 }, { x: 300, y: 0, width: 250, height: 80 }], size)).toBe(true);
    expect(noneInView(v, [{ x: 2900, y: 0, width: 250, height: 80 }], size)).toBe(false);
  });
  it('нет шагов — нечего вписывать', () => { expect(noneInView({ x: 0, y: 0, zoom: 1 }, [], size)).toBe(false); });
});

describe('noneInView — ревью циклов (мутанты every→some, вертикаль, границы проходили)', () => {
  const size = { w: 800, h: 400 };
  const v = { x: 0, y: 0, zoom: 1 };
  it('один шаг в кадре, другой за ним — НЕ «ни одного в кадре»', () => {
    expect(noneInView(v, [{ x: 10, y: 10, width: 100, height: 50 }, { x: 5000, y: 10, width: 100, height: 50 }], size)).toBe(false);
  });
  it('за кадром по вертикали (ниже и выше) — да', () => {
    expect(noneInView(v, [{ x: 10, y: 900, width: 100, height: 50 }], size)).toBe(true);
    expect(noneInView(v, [{ x: 10, y: -300, width: 100, height: 50 }], size)).toBe(true);
  });
  it('границы: правый край ровно на левой кромке кадра — за кадром; левый край ровно на правой — за кадром', () => {
    expect(noneInView(v, [{ x: -100, y: 10, width: 100, height: 50 }], size)).toBe(true);
    expect(noneInView(v, [{ x: 800, y: 10, width: 100, height: 50 }], size)).toBe(true);
    expect(noneInView(v, [{ x: -99, y: 10, width: 100, height: 50 }], size)).toBe(false);
  });
});
