/**
 * UX-аудит 06.11: «вписать всё» сжимало цепочку из пяти шагов до масштаба 0,6 — текст узла 12,5 px
 * становился ≈ 7 px, на 1920 граф был островком в центре, на 1280 уезжал за левый край, после
 * добавления шага новые узлы оставались за краем. Здесь — ЧИТАЕМОЕ вписывание: масштаб не ниже
 * READABLE_MIN_ZOOM; не помещается — граф прижат к левому краю (процесс читается с начала), а
 * «показать всё целиком» остаётся у кнопки ⛶.
 */
export const READABLE_MIN_ZOOM = 0.85;
export const READABLE_MAX_ZOOM = 1.15;
export const FIT_PAD = 32;

export interface Bounds { x: number; y: number; width: number; height: number }
export interface Size { w: number; h: number }
export interface Viewport { x: number; y: number; zoom: number }

export function readableViewport(b: Bounds, size: Size, min = READABLE_MIN_ZOOM, max = READABLE_MAX_ZOOM, pad = FIT_PAD): Viewport | null {
  if (!(size.w > 0 && size.h > 0) || !(b.width > 0 && b.height > 0)) return null;
  const fit = Math.min((size.w - 2 * pad) / b.width, (size.h - 2 * pad) / b.height);
  const zoom = Math.min(max, Math.max(min, fit));
  const w = b.width * zoom;
  const h = b.height * zoom;
  // помещается — по центру; нет — начало процесса у левого края (и верх у верхнего)
  const x = w <= size.w - 2 * pad ? (size.w - w) / 2 - b.x * zoom : pad - b.x * zoom;
  const y = h <= size.h - 2 * pad ? (size.h - h) / 2 - b.y * zoom : pad - b.y * zoom;
  return { x, y, zoom };
}

/**
 * UX-аудит 06.11 (CDP): добавили шаг — он выбран, но читаемое вписывание оставило его за краем.
 * Сдвиг вида, чтобы прямоугольник узла (в координатах холста) целиком попал в кадр; масштаб тот же.
 */
export function keepInView(v: Viewport, node: Bounds, size: Size, pad = FIT_PAD): Viewport {
  const l = node.x * v.zoom + v.x;
  const r = (node.x + node.width) * v.zoom + v.x;
  const t = node.y * v.zoom + v.y;
  const b = (node.y + node.height) * v.zoom + v.y;
  let dx = 0;
  let dy = 0;
  if (r > size.w - pad) dx = size.w - pad - r;
  if (l + dx < pad) dx = pad - l;
  if (b > size.h - pad) dy = size.h - pad - b;
  if (t + dy < pad) dy = pad - t;
  return { x: v.x + dx, y: v.y + dy, zoom: v.zoom };
}

/** Размер узла-линзы по CSS — для узлов, которые React Flow ещё не измерил (за кадром их не меряют). */
export const NODE_FALLBACK = { width: 250, height: 80 } as const;

/**
 * Границы набора узлов. CDP 06.11: ожидание «все узлы измерены» блокировало вписывание через раз —
 * новый узел за кадром не измеряется, и набор пропускался. Неизмеренный узел — размер по CSS.
 */
export function boundsOf(nodes: ReadonlyArray<{ x: number; y: number; width?: number | undefined; height?: number | undefined }>): Bounds | null {
  if (nodes.length === 0) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const n of nodes) {
    const w = n.width ?? NODE_FALLBACK.width;
    const h = n.height ?? NODE_FALLBACK.height;
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + w); y1 = Math.max(y1, n.y + h);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Ревью UX (С5): перевписывание сбивало ручной сдвиг при каждой смене набора узлов на холсте — переключение линзы
 * (скрытые / боковые узлы), удаление шага, откат. Вписываем только при первом показе и когда в СЕТИ появился новый
 * шаг (его надо показать); удаление и смена линзы вид не трогают.
 */
export function shouldRefit(prev: readonly string[] | null, next: readonly string[]): boolean {
  if (next.length === 0) return false;
  if (prev === null) return true;
  const had = new Set(prev);
  return next.some((id) => !had.has(id));
}

/**
 * CDP 07.11: после «Сброса» / загрузки сети вид оставался там, где была прежняя длинная цепочка, — ни одного шага в
 * кадре, а id новых шагов (S2, S3) совпадали с прежними, и «новым шагом» не считались. Ни одного шага в кадре —
 * вписать заново.
 */
export function noneInView(v: Viewport, boxes: readonly Bounds[], size: Size): boolean {
  if (boxes.length === 0) return false;
  return boxes.every((b) => {
    const l = b.x * v.zoom + v.x; const r = (b.x + b.width) * v.zoom + v.x;
    const t = b.y * v.zoom + v.y; const btm = (b.y + b.height) * v.zoom + v.y;
    return r <= 0 || l >= size.w || btm <= 0 || t >= size.h;
  });
}
