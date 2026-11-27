/**
 * Общий холст сети: одна обёртка React Flow для Тренажёра и Конструктора.
 *
 * Этап 2 слияния, вариант «а» (docs/plans/merge-canvas.md): холст и узлы-стоки
 * общие, а РЕДАКТОРЫ узлов остаются разными — в задаче степперы в границах,
 * в песочнице полный микроменеджмент. Это сознательно: если в задаче можно будет
 * дорисовать станцию, задача перестанет быть задачей.
 *
 * Драг включается флагом: в песочнице ноды таскают, в задаче раскладка фиксированная.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ReactFlow, Background, Controls as RFControls, Handle, Position, applyNodeChanges, BaseEdge, useStore, useReactFlow,
  type Node, type Edge, type NodeTypes, type NodeChange, type EdgeProps, type EdgeTypes,
} from '@xyflow/react';
import { readableViewport, keepInView, boundsOf, shouldRefit, noneInView, NODE_FALLBACK } from '../logic/canvas-fit.js';

/** Насколько дуга петли поднимается над портами узла (px холста). */
export const SELF_LOOP_RISE = 90;

/**
 * Геометрия петли «узел → сам в себя»: из правого порта вверх и назад в левый.
 * Подпись — над вершиной дуги, то есть ВЫШЕ узла.
 */
export function selfLoopPath(sx: number, sy: number, tx: number, ty: number): { path: string; labelX: number; labelY: number } {
  const top = Math.min(sy, ty) - SELF_LOOP_RISE;
  const path = `M ${sx} ${sy} C ${sx + 60} ${top}, ${tx - 60} ${top}, ${tx} ${ty}`;
  // вершина кубической Безье при симметричных контрольных точках — на 3/4 подъёма
  return { path, labelX: (sx + tx) / 2, labelY: Math.min(sy, ty) - SELF_LOOP_RISE * 0.75 - 10 };
}

/**
 * 🔴 Проверка 17.09 (живой Chrome): подпись «30%» на петле повтора была в
 * разметке, но на холсте не видна. Стандартное ребро из правого порта в левый
 * того же узла идёт СКВОЗЬ узел, и подпись ложится в его середину — под узел
 * (рёбра рисуются ниже узлов). Петля теперь — дуга над узлом.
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
 * Циклы 07.11 (владелец: «продумать циклы — функционала будто нет»). Возврат на доработку (ребро на шаг ЛЕВЕЕ источника)
 * рисовался прямой поверх связи вперёд — подпись «20%» налезала на неё, и петлю было не увидеть. Теперь — дуга ПОД
 * узлами от правого порта источника к левому порту цели; глубина растёт с расстоянием, чтобы дальние возвраты не
 * сливались с ближними. Подпись — внизу дуги, со стрелкой «↩».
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
 * Какие изменения холста применяем. Структуру сети холст менять НЕ ВПРАВЕ:
 * в задаче она задана условием, в песочнице удаление идёт через кнопку
 * «− удалить» с проверкой `removeStationBlockReason` (осиротевшие ветки, вход
 * источника). Клавиша Backspace обходила бы обе защиты.
 *
 * Регресс, найденный ревью: до рефактора `GraphCanvas` вообще не передавал
 * `onNodesChange`, и React Flow игнорировал всё; общий холст стал применять
 * изменения — и Backspace начал стирать станцию с холста ЗАДАЧИ, вместе с
 * единственными степперами servers/buffer. А кликать по узлу игрок обязан:
 * так выбирается узел для диагноза.
 */
export function filterNodeChanges(changes: NodeChange[]): NodeChange[] {
  return changes.filter((c) => c.type !== 'remove' && c.type !== 'add' && c.type !== 'replace');
}

/** Источник/сток/DLQ — единый вид в обеих вкладках. */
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
  /** песочница: ноды можно таскать; задача: раскладка фиксирована */
  draggable?: boolean;
  /** куда сохранять позицию после драга (только при draggable) */
  onNodeMoved?: (id: string, pos: { x: number; y: number }) => void;
  /** клик по пустому месту холста (Проектировщик: снять выбор → сводка) */
  onPaneClick?: () => void;
  /** И6: клик по связи (Проектировщик: связь — в инспектор) */
  onEdgeClick?: (id: string) => void;
  /** UX-аудит 06.11: узел, который обязан быть в кадре после изменения набора узлов (выбранный / только что добавленный) */
  focusId?: string | null;
  /**
   * Ревью UX (С4, С5): шаги СЕТИ (не узлы холста текущей линзы). Задан — читаемое вписывание при первом показе и
   * при появлении нового шага (Проектировщик); не задан — прежний fitView (старый Конструктор).
   */
  fitKey?: readonly string[];
}

export function NetworkCanvas({ nodes, edges, nodeTypes, draggable = false, onNodeMoved, onPaneClick, onEdgeClick, focusId = null, fitKey }: NetworkCanvasProps): JSX.Element {
  /**
   * Controlled-nodes: локальная копия + applyNodeChanges. Без неё драг не двигает
   * ноду — React Flow ждёт, что состояние ведёт владелец (грабли Ф19).
   */
  const [rfNodes, setRfNodes] = useState<Node[]>(nodes);
  useEffect(() => {
    setRfNodes(nodes);
  }, [nodes]);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    // структурные изменения с холста не принимаем — см. filterNodeChanges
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
      // UX-аудит 06.11: в Проектировщике (fitKey) вместо fitView — читаемое вписывание; «всё целиком» — кнопка ⛶
      fitView={fitKey === undefined}
      // В2 (сеть 220 узлов): «вписать» упиралось в минимальный масштаб 0.5 и показывало кусок сети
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
 * Сдвиг вида, при котором ЦЕНТР холста смотрит в ту же точку графа после смены размера.
 * Нижняя панель Проектировщика ужимает холст снизу: без сдвига вписанный граф уезжал под край
 * (ревью 466f195: «Переменные» 691 → 283 px — все узлы ниже края). Масштаб не трогаем.
 */
export function centerShift(vp: { x: number; y: number; zoom: number }, from: { w: number; h: number }, to: { w: number; h: number }): { x: number; y: number; zoom: number } {
  return { x: vp.x + (to.w - from.w) / 2, y: vp.y + (to.h - from.h) / 2, zoom: vp.zoom };
}

/**
 * UX-аудит 06.11: вписать читаемо при первом показе и когда меняется НАБОР узлов (добавили/убрали шаг);
 * правки параметров и перетаскивание вид не трогают — человек сам двигал холст.
 */
function ReadableFit({ focusId, fitKey }: { focusId: string | null; fitKey: readonly string[] }): null {
  const ids = fitKey.join('|');
  // CDP (после ревью С5): ключ меняется раньше, чем холст получает новый узел (локальная копия узлов — следующий
  // рендер); вписывание по старым узлам «отрабатывало» набор, и новый шаг оставался за краем. Ждём, пока все шаги
  // ключа есть в узлах холста.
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
    // CDP: узел за кадром React Flow не измеряет — ждать «все измерены» значило пропускать набор через раз;
    // неизмеренному — размер узла-линзы по CSS
    const box = (id: string) => {
      const n = getInternalNode(id);
      if (n === undefined) return null;
      const p = n.internals.positionAbsolute;
      return { x: p.x, y: p.y, width: n.measured.width, height: n.measured.height };
    };
    const all = getNodes().map((n) => box(n.id)).filter((b): b is NonNullable<typeof b> => b !== null);
    // ревью С5: вписываем только при первом показе и новом шаге; удаление / смена линзы — вид не трогаем.
    // CDP 07.11: но если ни одного шага сети нет в кадре (сброс / загрузка сети) — вписать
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
  // свой ResizeObserver на корне холста: размер в сторе React Flow доезжал ≈1 с спустя — граф заметно «прыгал»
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
