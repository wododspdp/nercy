/**
 * Разведение узлов холста (владелец 09.11, сцена private reference case: «ноды друг на друга налезают и слипаются — нужно
 * правило дистанции, чтобы были различимы пути и ноды»).
 *
 * Авто-раскладка шагает по слоям с запасом, но позиции из файла сцены (их пишет агент или человек) берутся
 * как есть, а высота карточки зависит от числа строк линзы (замер CDP 09.11: 2 строки ≈ 119–134 px,
 * 4 — 156–172, 5 — 175–191). Правило: две карточки, которые по горизонтали ближе `w + gap`, а по вертикали
 * ближе своей высоты + `gap`, не стоят рядом — нижняя уезжает вниз. Только вниз и только на отрисовке:
 * порядок сверху вниз, колонки и сохранённые позиции не меняются, перетаскивание не спорит с раскладкой.
 */
import type { XY } from './sandbox.js';

export interface NodeBox { w: number; h: number }

/** Зазор между карточками — место под стрелки и подписи долей. */
export const CANVAS_GAP: Readonly<XY> = { x: 40, y: 40 };
/** Карточка-линза Проектировщика: 250 px шириной; высота — шапка + строки линзы (замер CDP 09.11 + запас на перенос заголовка). */
export const LENS_CARD_W = 250;
export const LENS_CARD_BASE_H = 98;
export const LENS_LINE_H = 19;

/**
 * Строка названия шага (13,5 px, жирный) рядом с кодом шага. Замер CDP 09.11: «Согласовать сумму удержания и
 * договориться с клиентом» — 4 строки; 20 знаков даёт 4 (24 давало 3 — карточка выше оценки). Оценка с запасом.
 */
export const TITLE_CHARS_PER_LINE = 20;
export const TITLE_LINE_H = 18;

/** Строк названия при переносе (название видно целиком — владелец 09.11). */
export function titleLines(title: string | undefined): number {
  if (title === undefined || title.trim() === '') return 1;
  // по словам: слово не делится, пока помещается в строку
  let lines = 1;
  let used = 0;
  for (const w of title.trim().split(/\s+/)) {
    const len = w.length;
    if (used === 0) { used = len; lines += Math.floor((len - 1) / TITLE_CHARS_PER_LINE); used = ((len - 1) % TITLE_CHARS_PER_LINE) + 1; continue; }
    if (used + 1 + len <= TITLE_CHARS_PER_LINE) used += 1 + len;
    else { lines += 1 + Math.floor((len - 1) / TITLE_CHARS_PER_LINE); used = ((len - 1) % TITLE_CHARS_PER_LINE) + 1; }
  }
  return lines;
}

export function lensCardHeight(lines: number, title?: string): number {
  return LENS_CARD_BASE_H + LENS_LINE_H * Math.max(0, lines) + TITLE_LINE_H * (titleLines(title) - 1);
}

/**
 * Позиции без перекрытий. `pos` — верхний левый угол (как у React Flow), `box(id)` — размер узла.
 * Детерминировано: обход сверху вниз (при равенстве — слева направо, затем по id); узел, налезающий на уже
 * поставленный, опускается под него, пока не встанет свободно. Узлы без позиции не трогаются.
 */
export function separateNodes(
  pos: Readonly<Record<string, XY>>,
  box: (id: string) => NodeBox,
  gap: Readonly<XY> = CANVAS_GAP,
): Record<string, XY> {
  const out: Record<string, XY> = Object.create(null) as Record<string, XY>;
  for (const id of Object.keys(pos)) out[id] = { x: pos[id]!.x, y: pos[id]!.y };
  const order = Object.keys(out).sort((a, b) => out[a]!.y - out[b]!.y || out[a]!.x - out[b]!.x || (a < b ? -1 : a > b ? 1 : 0));
  const placed: string[] = [];
  for (const id of order) {
    const me = box(id);
    const p = out[id]!;
    // каждый сдвиг строго вниз и только под поставленный узел — цикл конечен (не больше placed.length сдвигов подряд)
    for (let moved = true, guard = 0; moved && guard <= placed.length; guard++) {
      moved = false;
      for (const q of placed) {
        const o = out[q]!;
        const ob = box(q);
        const apartX = p.x >= o.x ? p.x - o.x >= ob.w + gap.x : o.x - p.x >= me.w + gap.x;
        const apartY = p.y >= o.y ? p.y - o.y >= ob.h + gap.y : o.y - p.y >= me.h + gap.y;
        if (!apartX && !apartY) { p.y = o.y + ob.h + gap.y; moved = true; }
      }
    }
    placed.push(id);
  }
  return out;
}

/** Строк в карточке-линзе: одна линза — её строки; несколько — заголовок блока + строки каждого. */
export function lensLineCount(view: { lines: readonly unknown[]; sections?: ReadonlyArray<{ lines: readonly unknown[] }> } | undefined): number | undefined {
  if (view === undefined) return undefined;
  return view.sections !== undefined ? view.sections.reduce((a, x) => a + 1 + x.lines.length, 0) : view.lines.length;
}

/**
 * Узлы не-линзы (вход, выход, барьеры, дороги) — низкие, но вход с подписью потока широкий (замер CDP 09.11:
 * вход 290 × 38, выход 78 × 38) — берём по самому широкому с запасом.
 */
export const SMALL_NODE: Readonly<NodeBox> = { w: 300, h: 60 };

/**
 * Узлы React Flow с разведёнными позициями. `lines(id)` — строк линзы у карточки шага (undefined — узел не линза).
 * Возвращает тот же массив, если двигать нечего (memo ниже не пересоздаётся зря).
 */
export function spaceLayoutNodes<N extends { id: string; type?: string; position: XY }>(
  nodes: readonly N[], lines: (id: string) => number | undefined, title: (id: string) => string | undefined = () => undefined,
): N[] {
  const pos: Record<string, XY> = Object.create(null) as Record<string, XY>;
  for (const n of nodes) pos[n.id] = n.position;
  const box = (id: string): NodeBox => {
    const l = lines(id);
    return l === undefined ? SMALL_NODE : { w: LENS_CARD_W, h: lensCardHeight(l, title(id)) };
  };
  const out = separateNodes(pos, box);
  if (nodes.every((n) => out[n.id]!.y === n.position.y)) return nodes as N[];
  return nodes.map((n) => (out[n.id]!.y === n.position.y ? n : { ...n, position: out[n.id]! }));
}
