/**
 * Shared visual layer of a node: colouring, level icon, queue bar.
 *
 * The canvas and the node editors differ between tabs — a task has steppers
 * within bounds, the sandbox has full micromanagement — but the LOOK of a node
 * must be the same. Otherwise the same jam looks different in two tabs, and
 * the player learns to read the UI, not the system.
 *
 * Two channels: colour = occupancy `(busy+blocked)/c`, bar thickness = queue
 * length. The icon and hatching are the non-colour channel (WCAG 1.4.1).
 */
import { heatOf, heatTextColor, queueScale, type HeatStyle } from '../logic/heatmap.js';
import type { RunContext } from '../logic/run-context.js';

export interface NodeHeat {
  /** level style: colour + icon + hatching */
  heat: HeatStyle | null;
  /** true — a MOMENT of the recording is shown, not the run summary */
  live: boolean;
  /** occupancy for the label (in frame mode) or ρ of the summary */
  rho: number | undefined;
  /** queue: instantaneous in a frame, mean in the summary */
  qLen: number | undefined;
  /** share of blocked servers (0..1) */
  blocked: number;
  /** queue bar fill 0..1 */
  fill: number;
}

/**
 * Node state for drawing. `fallback` is what to show without a recording
 * (run summary); with a frame given the moment is taken.
 */
export function nodeHeat(
  ctx: RunContext | null,
  frame: number | null,
  stationId: string,
  fallback?: { rho: number; qLen: number; blocked?: number },
): NodeHeat {
  const live = frame !== null && ctx !== null ? ctx.timeline[frame]?.nodes.find((n) => n.id === stationId) : undefined;
  if (live) {
    return {
      heat: heatOf(live.utilization),
      live: true,
      rho: live.utilization,
      qLen: live.qLen,
      blocked: live.blocked,
      fill: ctx ? queueScale(live.qLen, ctx.maxQueue) : 0,
    };
  }
  if (fallback) {
    return {
      heat: heatOf(fallback.rho),
      live: false,
      rho: fallback.rho,
      qLen: fallback.qLen,
      blocked: fallback.blocked ?? 0,
      fill: 0,
    };
  }
  return { heat: null, live: false, rho: undefined, qLen: undefined, blocked: 0, fill: 0 };
}

/**
 * The level icon — the non-colour channel.
 *
 * The icon used to be painted with the level FILL, and "loaded" (#eab308) gave
 * a 1.92:1 contrast — a symbol is TEXT and needs the 4.5:1 threshold, not the
 * 3:1 of a border. The icon shape (·/▪/▲/⛔/∞) is unaffected: the channel stays non-colour.
 */
export function HeatMark({ heat }: { heat: HeatStyle | null }): JSX.Element | null {
  if (!heat) return null;
  return (
    <span style={{ color: heatTextColor(heat.level), marginLeft: 4 }} title={heat.label}>
      {heat.mark}
    </span>
  );
}

/** Queue bar: SIZE stands for queue length, colour — for utilisation. */
export function QueueBar({ heat, fill }: { heat: HeatStyle | null; fill: number }): JSX.Element {
  const pattern =
    heat?.pattern === 'solid' ? 'repeating-linear-gradient(90deg, rgba(255,255,255,.5) 0 2px, transparent 2px 4px)'
    : heat?.pattern === 'dense' ? 'repeating-linear-gradient(45deg, rgba(0,0,0,.35) 0 3px, transparent 3px 6px)'
    : heat?.pattern === 'diagonal' ? 'repeating-linear-gradient(45deg, rgba(0,0,0,.2) 0 2px, transparent 2px 8px)'
    : heat?.pattern === 'sparse' ? 'repeating-linear-gradient(45deg, rgba(0,0,0,.15) 0 1px, transparent 1px 10px)'
    : 'none';
  return (
    <div style={{ height: 6, background: 'var(--surface-sunken)', borderRadius: 3, overflow: 'hidden', margin: '2px 0' }}>
      <div
        style={{
          /* a NaN fill silently collapsed to 0 % and read as "empty":
             with undefined utilisation the bar is not drawn at all */
          height: '100%',
          width: Number.isFinite(fill) ? `${Math.round(fill * 100)}%` : 0,
          background: heat?.color ?? 'var(--ink-3)',
          backgroundImage: pattern,
        }}
      />
    </div>
  );
}

/** Node metrics line — the same in both tabs. */
export function NodeMetrics({ state, extra }: { state: NodeHeat; extra?: string }): JSX.Element | null {
  if (state.rho === undefined) return null;
  /**
   * A FALSELY GREEN NUMBER. With a shared pool the engine returns `rho = NaN`
   * (`rhoUndefined: 'shared-pool'`): the share of busy SERVERS of a station does
   * not exist as a quantity, because the servers do not belong to it — people are
   * shared between stations.
   *
   * The panel printed `NaN.toFixed(2)` and drew the fill bar, and "busy=0.18"
   * read as "free" while the person was fully loaded. Measured on the sales-team
   * case: PUSH1 had `rho=NaN` with a queue of 4739 cards and the engine verdict
   * "diverges (ρ≥1)" — the node was saturated while the panel showed calm.
   *
   * The quantity is NOT printed here at all: instead there is a direct pointer to
   * what to judge the load by (the queue), because silence is worse than a refusal.
   */
  if (!Number.isFinite(state.rho)) {
    return (
      <div className="m muted" title="приборы станции ей не принадлежат: людей делят станции. Смотри очередь и вердикт прогона">
        {/* The "what to judge by" instruction used to live ONLY in `title`, i.e. it
            opened on mouse hover. The "silence is worse than a refusal" promise
            rested on trust, and the lock certified a line that is not on
            screen. The word is in the visible text. */}
        {/* As one line the instruction grew the node from 318 to 436 px and fully
            covered its neighbour (layout step 210 px, the node has no
            max-width, the text does not wrap). As two lines the width follows the
            LONGEST one — shorter than before, and the words stay on screen. */}
        <div>загрузка не определена (общий пул)</div>
        <div>судить по очереди: {state.live ? 'q' : 'Lq'}={(state.qLen ?? 0).toFixed(1)}</div>
      </div>
    );
  }
  return (
    <div className="m" style={{ color: heatTextColor(state.heat?.level) }}>
      {state.live ? 'занят' : 'ρ'}={state.rho.toFixed(2)} · {state.live ? 'q' : 'Lq'}={(state.qLen ?? 0).toFixed(1)}
      {extra !== undefined && !state.live ? ` · ${extra}` : ''}
      {state.blocked > 0.01 && <span title="серверы заблокированы на выходе"> · 🔒{(state.blocked * 100).toFixed(0)}%</span>}
    </div>
  );
}
