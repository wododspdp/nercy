/**
 * Spacing out canvas nodes (motivated by the private reference case scene, where nodes overlapped and stuck together:
 * a distance rule is needed so that paths and nodes stay distinguishable).
 *
 * Auto-layout steps through layers with a margin, but positions from a scene file (written by an agent or a
 * person) are taken as is, and card height depends on the number of lens lines (measured in the browser:
 * 2 lines ≈ 119–134 px, 4 — 156–172, 5 — 175–191). Rule: two cards closer than `w + gap` horizontally and closer
 * than their height + `gap` vertically must not sit side by side — the lower one moves down. Down only, and only
 * at render time: top-to-bottom order, columns and saved positions do not change, and dragging does not fight
 * the layout.
 */
import type { XY } from './sandbox.js';

export interface NodeBox { w: number; h: number }

/** Gap between cards — room for arrows and share labels. */
export const CANVAS_GAP: Readonly<XY> = { x: 40, y: 40 };
/** Designer lens card: 250 px wide; height — header + lens lines (measured in the browser, plus a margin for title wrapping). */
export const LENS_CARD_W = 250;
export const LENS_CARD_BASE_H = 98;
export const LENS_LINE_H = 19;

/**
 * Step title line (13.5 px, bold) next to the step code. Measured in the browser: "Согласовать сумму удержания и
 * договориться с клиентом" takes 4 lines; 20 characters per line gives 4 (24 gave 3 — the card came out taller
 * than estimated). The estimate errs on the safe side.
 */
export const TITLE_CHARS_PER_LINE = 20;
export const TITLE_LINE_H = 18;

/** Number of title lines after wrapping (the title is shown in full). */
export function titleLines(title: string | undefined): number {
  if (title === undefined || title.trim() === '') return 1;
  // by words: a word is not split as long as it fits on the line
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
 * Positions without overlaps. `pos` — the top-left corner (as in React Flow), `box(id)` — node size.
 * Deterministic: traversal top to bottom (ties — left to right, then by id); a node overlapping an already
 * placed one is moved below it until it stands free. Nodes without a position are left alone.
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
    // every shift is strictly downwards and only below a placed node — the loop is finite (at most placed.length shifts in a row)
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

/** Lines in a lens card: a single lens — its lines; several — a block header + the lines of each. */
export function lensLineCount(view: { lines: readonly unknown[]; sections?: ReadonlyArray<{ lines: readonly unknown[] }> } | undefined): number | undefined {
  if (view === undefined) return undefined;
  return view.sections !== undefined ? view.sections.reduce((a, x) => a + 1 + x.lines.length, 0) : view.lines.length;
}

/**
 * Non-lens nodes (entry, exit, barriers, transits) are short, but an entry with a flow label is wide (measured in
 * the browser: entry 290 × 38, exit 78 × 38) — we take the widest with a margin.
 */
export const SMALL_NODE: Readonly<NodeBox> = { w: 300, h: 60 };

/**
 * React Flow nodes with spaced-out positions. `lines(id)` — lens lines of a step card (undefined — not a lens node).
 * Returns the same array if nothing needs to move (so the memo below is not recreated needlessly).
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
