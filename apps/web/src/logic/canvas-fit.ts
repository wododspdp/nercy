/**
 * "Fit all" used to shrink a five-step chain to zoom 0.6 — 12.5 px node text became ≈ 7 px; at 1920 the
 * graph was an island in the centre, at 1280 it ran off the left edge, and after adding a step the new
 * nodes stayed off-screen. This module implements a READABLE fit: zoom never drops below
 * READABLE_MIN_ZOOM; if the graph does not fit, it is aligned to the left edge (the process reads from
 * its start), and "show everything" remains available via the ⛶ button.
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
  // fits — centre it; does not fit — the start of the process goes to the left edge (and the top to the top edge)
  const x = w <= size.w - 2 * pad ? (size.w - w) / 2 - b.x * zoom : pad - b.x * zoom;
  const y = h <= size.h - 2 * pad ? (size.h - h) / 2 - b.y * zoom : pad - b.y * zoom;
  return { x, y, zoom };
}

/**
 * A newly added step is selected, but the readable fit may leave it off-screen.
 * Shifts the view so that the node's rectangle (in canvas coordinates) is fully in frame; the zoom is unchanged.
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

/** Lens node size per CSS — for nodes React Flow has not measured yet (off-screen nodes are not measured). */
export const NODE_FALLBACK = { width: 250, height: 80 } as const;

/**
 * Bounds of a set of nodes. Waiting for "all nodes measured" blocked the fit every other time — a new
 * off-screen node is never measured, so the set was skipped. An unmeasured node gets its CSS size.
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
 * Re-fitting used to discard the user's manual pan on every change of the node set on the canvas — switching
 * the lens (hidden / side nodes), deleting a step, undo. We fit only on first display and when a new step
 * appears in the NETWORK (it has to be shown); deletion and lens changes leave the view alone.
 */
export function shouldRefit(prev: readonly string[] | null, next: readonly string[]): boolean {
  if (next.length === 0) return false;
  if (prev === null) return true;
  const had = new Set(prev);
  return next.some((id) => !had.has(id));
}

/**
 * After "Reset" / loading a network the view stayed where the previous long chain had been — no step in frame,
 * while the new steps' ids (S2, S3) coincided with the old ones and did not count as "new". If no step is in
 * frame, fit again.
 */
export function noneInView(v: Viewport, boxes: readonly Bounds[], size: Size): boolean {
  if (boxes.length === 0) return false;
  return boxes.every((b) => {
    const l = b.x * v.zoom + v.x; const r = (b.x + b.width) * v.zoom + v.x;
    const t = b.y * v.zoom + v.y; const btm = (b.y + b.height) * v.zoom + v.y;
    return r <= 0 || l >= size.w || btm <= 0 || t >= size.h;
  });
}
