/**
 * Shared network canvas: one React Flow wrapper for the trainer and the designer.
 *
 * The canvas and the source/sink nodes are shared, while the node EDITORS stay
 * different — a task has steppers within bounds, the sandbox has full
 * micromanagement. This is deliberate: if a station could be drawn in a task,
 * the task would stop being a task.
 *
 * Dragging is enabled by a flag: sandbox nodes can be dragged, a task layout is fixed.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ReactFlow, Background, Controls as RFControls, Handle, Position, applyNodeChanges, BaseEdge, useStore, useReactFlow,
  type Node, type Edge, type NodeTypes, type NodeChange, type EdgeProps, type EdgeTypes,
} from '@xyflow/react';
import { readableViewport, keepInView, boundsOf, shouldRefit, noneInView, NODE_FALLBACK } from '../logic/canvas-fit.js';

/** How far the loop arc rises above the node ports (canvas px). */
export const SELF_LOOP_RISE = 90;

/**
 * Geometry of a "node → itself" loop: from the right port up and back into the left one.
 * The label is above the top of the arc, i.e. ABOVE the node.
 */
export function selfLoopPath(sx: number, sy: number, tx: number, ty: number): { path: string; labelX: number; labelY: number } {
  const top = Math.min(sy, ty) - SELF_LOOP_RISE;
  const path = `M ${sx} ${sy} C ${sx + 60} ${top}, ${tx - 60} ${top}, ${tx} ${ty}`;
  // the apex of a cubic Bézier with symmetric control points is at 3/4 of the rise
  return { path, labelX: (sx + tx) / 2, labelY: Math.min(sy, ty) - SELF_LOOP_RISE * 0.75 - 10 };
}

/**
 * The "30%" label on a retry loop was in the markup but not visible on the
 * canvas. A standard edge from the right port to the left port of the same node
 * runs THROUGH the node, and the label lands in its middle — under the node
 * (edges are drawn below nodes). The loop is now an arc above the node.
 */
export function SelfLoopEdge({ id, sourceX, sourceY, targetX, targetY, label, labelStyle, style, markerEnd }: EdgeProps): JSX.Element {
  const { path, labelX, labelY } = selfLoopPath(sourceX, sourceY, targetX, targetY);
  return (
    <BaseEdge
      id={id}
      path={path}
      labelX={labelX}
      labelY={labelY}
      label={label}
      {...(labelStyle !== undefined ? { labelStyle } : {})}
      {...(style !== undefined ? { style } : {})}
      {...(markerEnd !== undefined ? { markerEnd } : {})}
      labelShowBg
    />
  );
}

/**
 * Rework loops. A return for rework (an edge to a step to the LEFT of the source) used to be a straight line over the
 * forward link — its "20%" label overlapped it and the loop could not be seen. Now it is an arc BELOW the nodes from
 * the right port of the source to the left port of the target; the depth grows with distance so that far returns do
 * not merge with near ones. The label is at the bottom of the arc, with a "↩" arrow.
 */
export const BACK_LOOP_DEPTH = 115;
export function backLoopPath(sx: number, sy: number, tx: number, ty: number): { path: string; labelX: number; labelY: number } {
  const depth = BACK_LOOP_DEPTH + 0.12 * Math.abs(sx - tx);
  const bottom = Math.max(sy, ty) + depth;
  const path = `M ${sx} ${sy} C ${sx + 80} ${bottom}, ${tx - 80} ${bottom}, ${tx} ${ty}`;
  return { path, labelX: (sx + tx) / 2, labelY: Math.max(sy, ty) + depth * 0.75 + 10 };
}

export function BackLoopEdge({ id, sourceX, sourceY, targetX, targetY, label, labelStyle, style, markerEnd }: EdgeProps): JSX.Element {
  const { path, labelX, labelY } = backLoopPath(sourceX, sourceY, targetX, targetY);
  const text = typeof label === 'string' && label !== '' ? `↩ ${label}` : '↩ возврат';
  return (
    <BaseEdge
      id={id}
      path={path}
      labelX={labelX}
      labelY={labelY}
      label={text}
      {...(labelStyle !== undefined ? { labelStyle } : {})}
      style={{ strokeDasharray: '6 4', ...(style ?? {}) }}
      {...(markerEnd !== undefined ? { markerEnd } : {})}
      labelShowBg
    />
  );
}

export const EDGE_TYPES: EdgeTypes = { selfLoop: SelfLoopEdge, backLoop: BackLoopEdge };

/**
 * Which canvas changes we apply. The canvas has NO RIGHT to change the network
 * structure: in a task it is set by the statement, in the sandbox deletion goes
 * through the delete button with the `removeStationBlockReason` check (orphaned
 * branches, the source entry). The Backspace key would bypass both protections.
 *
 * A regression that happened once: `GraphCanvas` did not pass `onNodesChange`
 * at all and React Flow ignored everything; the shared canvas started applying
 * changes — and Backspace began to erase a station from a TASK canvas, together
 * with its only servers/buffer steppers. Yet the player must be able to click a
 * node: that is how a node is selected for a diagnosis.
 */
export function filterNodeChanges(changes: NodeChange[]): NodeChange[] {
  return changes.filter((c) => c.type !== 'remove' && c.type !== 'add' && c.type !== 'replace');
}

/** Source/sink/DLQ — one look in both tabs. */
export function IONode({ data }: { data: { label: string; selectable?: boolean; selected?: boolean; onSelect?: () => void } }): JSX.Element {
  return (
    <div
      className="io"
      style={data.selected === true ? { outline: '3px solid var(--accent)' } : undefined}
      onClick={() => data.selectable === true && data.onSelect?.()}
    >
      <Handle type="target" position={Position.Left} />
      {data.label}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export interface NetworkCanvasProps {
  nodes: Node[];
  edges: Edge[];
  nodeTypes: NodeTypes;
  /** sandbox: nodes can be dragged; task: the layout is fixed */
  draggable?: boolean;
  /** where to save the position after a drag (only with draggable) */
  onNodeMoved?: (id: string, pos: { x: number; y: number }) => void;
  /** click on an empty canvas area (designer: clear the selection → summary) */
  onPaneClick?: () => void;
  /** click on a link (designer: the link goes to the inspector) */
  onEdgeClick?: (id: string) => void;
  /** the node that must be in frame after the node set changes (selected / just added) */
  focusId?: string | null;
  /**
   * Steps of the NETWORK (not canvas nodes of the current lens). Set — a readable fit on first show and when a new
   * step appears (designer); not set — the plain fitView (old sandbox).
   */
  fitKey?: readonly string[];
}

export function NetworkCanvas({ nodes, edges, nodeTypes, draggable = false, onNodeMoved, onPaneClick, onEdgeClick, focusId = null, fitKey }: NetworkCanvasProps): JSX.Element {
  /**
   * Controlled nodes: a local copy + applyNodeChanges. Without it a drag does not
   * move the node — React Flow expects the owner to drive the state.
   */
  const [rfNodes, setRfNodes] = useState<Node[]>(nodes);
  useEffect(() => {
    setRfNodes(nodes);
  }, [nodes]);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    // structural changes from the canvas are not accepted — see filterNodeChanges
    setRfNodes((nds) => applyNodeChanges(filterNodeChanges(changes), nds));
  }, []);

  return (
    <ReactFlow
      nodes={rfNodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={EDGE_TYPES}
      nodesDraggable={draggable}
      onNodesChange={onNodesChange}
      {...(draggable && onNodeMoved
        ? { onNodeDragStop: (_ev: unknown, node: Node) => onNodeMoved(node.id, { x: node.position.x, y: node.position.y }) }
        : {})}
      {...(onPaneClick ? { onPaneClick: () => onPaneClick() } : {})}
      {...(onEdgeClick ? { onEdgeClick: (_ev: unknown, e: Edge) => onEdgeClick(e.id) } : {})}
      // in the designer (fitKey) a readable fit replaces fitView; "everything" is a separate button
      fitView={fitKey === undefined}
      // a 220-node network: "fit" hit the minimum zoom 0.5 and showed a part of the network
      minZoom={0.05}
      proOptions={{ hideAttribution: true }}
    >
      <Background />
      <RFControls showInteractive={false} />
      <KeepCenterOnResize />
      {fitKey !== undefined && <ReadableFit focusId={focusId} fitKey={fitKey} />}
    </ReactFlow>
  );
}

/**
 * View shift that keeps the canvas CENTRE looking at the same graph point after a resize.
 * The designer's bottom panel shrinks the canvas from below: without the shift a fitted graph slid under the edge
 * (a variables panel taking the canvas from 691 to 283 px left all nodes below the edge). Zoom is untouched.
 */
export function centerShift(vp: { x: number; y: number; zoom: number }, from: { w: number; h: number }, to: { w: number; h: number }): { x: number; y: number; zoom: number } {
  return { x: vp.x + (to.w - from.w) / 2, y: vp.y + (to.h - from.h) / 2, zoom: vp.zoom };
}

/**
 * Fit readably on first show and when the SET of nodes changes (a step added/removed);
 * parameter edits and dragging do not touch the view — the person moved the canvas themselves.
 */
function ReadableFit({ focusId, fitKey }: { focusId: string | null; fitKey: readonly string[] }): null {
  const ids = fitKey.join('|');
  // the key changes before the canvas gets the new node (the local node copy updates on the next render); a fit over
  // the old nodes "consumed" the set and the new step stayed beyond the edge. Wait until all steps of the key are
  // among the canvas nodes.
  const rfIds = useStore((s) => s.nodes.map((n) => n.id).join('|'));
  const dom = useStore((s) => s.domNode);
  const { getNodes, getInternalNode, getViewport, setViewport } = useReactFlow();
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (dom === null || ids === done) return;
    const onCanvas = new Set(rfIds.split('|'));
    if (!fitKey.every((id) => onCanvas.has(id))) return;
    const r = dom.getBoundingClientRect();
    const size = { w: r.width, h: r.height };
    // React Flow does not measure an off-screen node — waiting for "all measured" meant skipping every other set;
    // an unmeasured node gets the lens-node size from CSS
    const box = (id: string) => {
      const n = getInternalNode(id);
      if (n === undefined) return null;
      const p = n.internals.positionAbsolute;
      return { x: p.x, y: p.y, width: n.measured.width, height: n.measured.height };
    };
    const all = getNodes().map((n) => box(n.id)).filter((b): b is NonNullable<typeof b> => b !== null);
    // fit only on first show and on a new step; deletion / lens change leave the view alone.
    // But if no network step is in frame (reset / network load) — fit
    const steps = fitKey.map(box).filter((b): b is NonNullable<typeof b> => b !== null)
      .map((b) => ({ x: b.x, y: b.y, width: b.width ?? NODE_FALLBACK.width, height: b.height ?? NODE_FALLBACK.height }));
    if (!shouldRefit(done === null ? null : done.split('|'), fitKey) && !noneInView(getViewport(), steps, size)) { setDone(ids); return; }
    const b = boundsOf(all);
    let v = b === null ? null : readableViewport(b, size);
    if (v === null) return;
    const f = focusId !== null ? box(focusId) : null;
    if (f !== null) v = keepInView(v, { x: f.x, y: f.y, width: f.width ?? NODE_FALLBACK.width, height: f.height ?? NODE_FALLBACK.height }, size);
    void setViewport(v);
    setDone(ids);
  }, [ids, rfIds, fitKey, dom, done, focusId, getNodes, getInternalNode, getViewport, setViewport]);
  return null;
}

function KeepCenterOnResize(): null {
  // own ResizeObserver on the canvas root: the size in the React Flow store arrived ≈1 s later — the graph visibly "jumped"
  const dom = useStore((s) => s.domNode);
  const { getViewport, setViewport } = useReactFlow();
  useEffect(() => {
    if (dom === null || typeof ResizeObserver === 'undefined') return;
    let prev: { w: number; h: number } | null = null;
    const ro = new ResizeObserver(([e]) => {
      if (e === undefined) return;
      const next = { w: e.contentRect.width, h: e.contentRect.height };
      if (!(next.w > 0 && next.h > 0)) return;
      if (prev !== null && (prev.w !== next.w || prev.h !== next.h)) void setViewport(centerShift(getViewport(), prev, next));
      prev = next;
    });
    ro.observe(dom);
    return () => ro.disconnect();
  }, [dom, getViewport, setViewport]);
  return null;
}
