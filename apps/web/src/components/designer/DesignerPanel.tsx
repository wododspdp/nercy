/**
 * THE DESIGNER SECTION — layout.
 *
 *   left   — vertical tabs: the summary and the layers (flow, money, systems, people, rules,
 *            fact from data), each with 2–3 figures; a click makes the tab active;
 *   centre — the same `NetworkCanvas`, nodes in the same places; in a layer tab — ONLY that layer
 *            (layers do not stack), the cross-layer view is only in the summary;
 *   top    — the toolbar: shared groups with icons and labels + the tab's tools;
 *   right  — only a compact inspector: sections collapse, the active layer's section is expanded;
 *            with nothing selected — a short summary;
 *   bottom — a pull-out panel for long content (nodes, versions, import/export, variables, indicators,
 *            layer tools) — the right column does not stretch.
 * Learning (the knowledge base) is a separate navigation section and is removed from the designer.
 *
 * The live system instance is `useSandboxStore` (the same as the sandbox's).
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { useSandboxStore } from '../../sandbox-store.js';
import { NetworkCanvas } from '../NetworkCanvas.js';
import {
  sandboxLayout, Inspector, ResultsTabs, RunSummaryBar, IssueLine, PresetsPanel, SavedNetsPanel, ExportImportPanel, RulesEditor,
} from '../SandboxPanel.js';
import { ImportPanel } from '../ImportPanel.js';
import { VariantsCompare } from './rollout-ui.js';
import { useVariantsStore } from '../../variants-store.js';
import { diffVariant } from '../../logic/variants.js';
import { VariantBar } from './variants-ui.js';
import { Drawer } from './Drawer.js';
import { RunControls, NetTray } from './DesignerToolbar.js';
import { ClaimsEditor, ClaimsFeed } from './claims-ui.js';
import { Assumptions } from './assumptions-ui.js';
import { PayrollPanel } from './payroll-ui.js';
import { designerNodeTypes, useLayerInput, LayerSections, LayerTools, LAYER_TOOL_LABEL, NodeLayersEditor, SideNodeEditor, ParamMarksEditor } from './layers-ui.js';
import { canvasLayerData, decorateNodes } from '../../logic/layers/view.js';
import { lensView, lensStack, lensSetVisibility } from '../../logic/layers/lens.js';
import { sideNodes, sideLayers, sideVisible, isSideId, moveSide, putSide, nextSideId } from '../../logic/layers/side.js';
import { LAYERS } from '../../logic/layers/registry.js';
import { edgeLooks, type EdgeLook } from '../../logic/layers/edges.js';
import { MarkerType } from '@xyflow/react';
import { SANDBOX_SINK, SANDBOX_SRC, type XY } from '../../logic/sandbox.js';

/** Auto-layout step of the designer — a 250 px lens node plus a gap for arrows. */
export const DESIGNER_LAYOUT_STEP: Readonly<XY> = { x: 300, y: 170 };
/**
 * Node height increment per each additional lens. An unselected node is a compact row
 * per lens (measured: ≈ +23 px); full blocks (≈ +105 px) only for the selected one — it lies
 * over its neighbours like an expanded card.
 */
export const LENS_BLOCK_H = 28;
export function designerStep(lenses: number): XY {
  return { x: DESIGNER_LAYOUT_STEP.x, y: DESIGNER_LAYOUT_STEP.y + Math.max(0, lenses - 1) * LENS_BLOCK_H };
}
import { TargetVars, DesignerErrorBoundary, VarsTray } from './vars-ui.js';
import { EdgeMechanisms, StationPeople, NetMechanisms, ReworkEditor, RetryEditor } from './mechanisms-ui.js';
import { StationPeopleFamily } from './people-ui.js';
import { spaceLayoutNodes, lensLineCount } from '../../logic/canvas-spacing.js';
import { useStore } from '../../store.js';
import { SystemSummary } from './SystemSummary.js';
import { sourceLabel, SINK_LABEL, transitLabel } from '../../logic/plain-words.js';
import { saveDesignerUi, designerUiOnEnter } from './ui-memo.js';
import { DESIGNER_TABS, canvasArgsFor, tabFigures, type DesignerTab } from './designer-tabs.js';
import type { LayerFigure, LayerId } from '../../logic/layers/types.js';

/** What is open in the bottom panel. */
export type BottomPanel = 'net' | 'versions' | 'io' | 'vars' | 'results' | 'tab' | 'variants' | 'mech';

/** Bottom panel content (extracted so that the "button → content" mapping can be guarded behaviourally). */
export function BottomContent({ bottom, tab }: { bottom: BottomPanel; tab: DesignerTab }): JSX.Element | null {
  const tabLayer = DESIGNER_TABS.find((t) => t.id === tab)?.layer ?? null;
  switch (bottom) {
    case 'net': return <NetTray />;
    case 'versions': return <div className="designer-tray__cols"><SavedNetsPanel /><PresetsPanel /></div>;
    case 'io': return <div className="designer-tray__cols"><ExportImportPanel /><ImportPanel /></div>;
    case 'vars': return <DesignerErrorBoundary><VarsTray /></DesignerErrorBoundary>;
    case 'results': return <ResultsTabs />;
    // calibration targets, finding prices, levers and run totals (money, time by type)
    case 'mech': return <DesignerErrorBoundary><NetMechanisms /></DesignerErrorBoundary>;
    // variant comparison — the existing ScenarioCompare filled with variants ("as is" is the base);
    // the variants already exist — compare at once, the "how it is computed" paragraph is collapsed
    case 'variants': return <VariantsCompare />;
    case 'tab': return tab === 'rules' ? <RulesEditor /> : tab === 'fact' ? <ImportPanel /> : tabLayer !== null ? <LayerTools layer={tabLayer} /> : null;
  }
}

/* ── left: tabs ────────────────────────────────────────────────────── */

export function DesignerTabsView({ active, figures, onSelect, extra, onToggleExtra }: {
  active: DesignerTab;
  figures: Partial<Record<DesignerTab, LayerFigure[]>>;
  onSelect: (t: DesignerTab) => void;
  /** lenses added to the current one with the "+" button */
  extra?: readonly LayerId[];
  onToggleExtra?: (l: LayerId) => void;
}): JSX.Element {
  return (
    <nav className="dtabs" aria-label="Слои">
      <div role="tablist" aria-orientation="vertical" className="dtabs__list">
        {DESIGNER_TABS.map((t) => (
          <div key={t.id} role="presentation" className={`dtab-wrap${t.layer !== undefined && (extra ?? []).includes(t.layer) ? ' dtab-wrap--extra' : ''}`}>
          {t.layer !== undefined && onToggleExtra !== undefined && active !== t.id && (
            <button className="dtab__plus" aria-pressed={(extra ?? []).includes(t.layer)} data-plus={t.layer}
              title={(extra ?? []).includes(t.layer) ? `убрать линзу «${t.name}»` : `добавить линзу «${t.name}» к текущей — узлы покажут оба слоя`}
              onClick={() => onToggleExtra(t.layer!)}>{(extra ?? []).includes(t.layer) ? '✓' : '+'}</button>
          )}
          <button role="tab" aria-selected={active === t.id} data-tab={t.id}
            className={`dtab${active === t.id ? ' dtab--active' : ''}`} style={{ borderLeftColor: t.color }}
            onClick={() => onSelect(t.id)}>
            <span className="dtab__name">{t.name}</span>
            {(figures[t.id] ?? []).length > 0 && (
              <dl className="dtab__figs" title={(figures[t.id] ?? []).map((f) => `${f.label}: ${f.value}`).join('\n')}>
                {(figures[t.id] ?? []).slice(0, 1).map((f) => (
                  <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>
                ))}
              </dl>
            )}
          </button>
          </div>
        ))}
      </div>
      {/* "coming soon" stubs are removed from the working column — the layers stay in the plan */}
    </nav>
  );
}

/* ── top: tools ───────────────────────────────────────────────── */

const TAB_TOOL_LABEL: Partial<Record<DesignerTab, string>> = {
  ...(LAYER_TOOL_LABEL as Partial<Record<DesignerTab, string>>),
  rules: '📏 Правила сети',
  fact: '📥 Импорт лога',
};

export function DesignerTopBarView({ tab, bottom, onBottom, onSelectTool, message, numbers, issues, onAddSide }: {
  tab: DesignerTab;
  bottom: BottomPanel | null;
  onBottom: (p: BottomPanel) => void;
  onSelectTool: () => void;
  message: ReactNode;
  numbers: ReactNode;
  issues: ReactNode;
  /** "add side node" — only in a layer tab where side nodes exist (not the flow tab) */
  onAddSide?: () => void;
}): JSX.Element {
  const tabTool = TAB_TOOL_LABEL[tab] ?? null;
  const tabName = DESIGNER_TABS.find((t) => t.id === tab)?.name ?? '';
  const btn = (p: BottomPanel, icon: string, label: string, title: string): JSX.Element => (
    <button className={`dtool${bottom === p ? ' sel' : ''}`} aria-pressed={bottom === p} title={title} onClick={() => onBottom(p)}>
      <span className="dtool__icon" aria-hidden="true">{icon}</span><span className="dtool__label">{label}</span>
    </button>
  );
  return (
    <div className="designer-bar">
      <div className="panel appbar designer-bar__main">
        <div className="appbar__row dbar">
          <div className="dbar__group" role="group" aria-label="Общие инструменты">
            <button className="dtool" title="снять выбор — показать сводку" onClick={onSelectTool}>
              <span className="dtool__icon" aria-hidden="true">↖</span><span className="dtool__label">Выбор</span>
            </button>
            {btn('net', '＋', 'Узлы и связи', 'добавить и связать узлы, пулы людей')}
            <RunControls />
            {btn('versions', '🕘', 'Версии', 'сохранить, история версий, пресеты')}
            {btn('io', '⇅', 'Импорт/экспорт', 'JSON сети, импорт лога')}
          </div>
          <div className="dbar__group" role="group" aria-label={`Инструменты вкладки «${tabName}»`}>
            <span className="dbar__label">{tabName}:</span>
            {tabTool !== null && (() => {
              // the icon is already in the name — it becomes the icon, without a second one
              const m = /^(\S+)\s+(.+)$/u.exec(tabTool);
              return m !== null && !/[\p{L}\p{N}]/u.test(m[1]!) ? btn('tab', m[1]!, m[2]!, `инструменты вкладки «${tabName}»`) : btn('tab', '🛠', tabTool, `инструменты вкладки «${tabName}»`);
            })()}
            {onAddSide !== undefined && (
              <button className="dtool" data-tool="add-side" title={`узел только для линзы «${tabName}»: в физику (прогон) не входит`} onClick={onAddSide}>
                <span className="dtool__icon" aria-hidden="true">◇</span><span className="dtool__label">Боковой узел</span>
              </button>
            )}
            {btn('vars', '🧮', 'Переменные', 'паспорта переменных и формулы')}
            {btn('results', '📊', 'Показатели', 'полные показатели прогона схемы')}
            {btn('mech', '🎯', 'Цели и цены', 'цели калибровки, цены находок, рычаги оптимизации и деньги по находкам')}
          </div>
          {/* the status is truncated with an ellipsis — the full text is in the tooltip */}
          <span className="status appbar__status" title={typeof message === 'string' ? message : undefined}>{message}</span>
        </div>
        {/* run numbers are in the inspector (the system summary); here they were a three-storey duplicate */}
        {numbers !== null && <div className="appbar__numbers dbar__numbers-hidden" hidden>{numbers}</div>}
        {issues}
      </div>
    </div>
  );
}

/* ── right: inspector ─────────────────────────────────────────────────── */

/**
 * The inspector is a pure view with props. A node is selected: sections collapse, only the
 * active layer's section is expanded (node parameters and variables are collapsed). Nothing selected — a short summary.
 */
export function DesignerInspectorView({ selectedId, onClear, layerSections = null, nodeVars = null, summary = null, onFull = () => {}, nodeOpen = false }: {
  selectedId: string | null;
  onClear: () => void;
  layerSections?: ReactNode;
  nodeVars?: ReactNode;
  /** short summary with nothing selected (key numbers) */
  summary?: ReactNode;
  onFull?: () => void;
  /** in a tab without a layer (summary, rules, fact) node parameters are expanded — otherwise the inspector was a column of empty headings */
  nodeOpen?: boolean;
}): JSX.Element {
  if (selectedId === null) {
    return (
      <div className="dinsp">
        <div className="sec-title">Сводка по системе</div>
        <div className="muted hint" style={{ fontSize: 'var(--t-note)' }}>Выберите узел на холсте — здесь откроются его параметры.</div>
        {summary}
        <DesignerErrorBoundary><Assumptions /></DesignerErrorBoundary>
        <DesignerErrorBoundary><PayrollPanel /></DesignerErrorBoundary>
        <DesignerErrorBoundary><ClaimsFeed /></DesignerErrorBoundary>
        <button className="icon" onClick={onFull} title="полные показатели — в нижней панели">📊 Все показатели</button>
      </div>
    );
  }
  return (
    <div className="dinsp">
      <div className="designer-insp__head">
        <span className="sec-title">Узел {selectedId}</span>
        <button className="icon" title="снять выбор — показать сводку по системе" onClick={onClear}>✕ к сводке</button>
      </div>
      <details key={nodeOpen ? 'open' : 'closed'} className="panel dsec" data-sec="node" open={nodeOpen}>
        <summary><b>Параметры узла</b></summary>
        <Inspector />
      </details>
      {layerSections}
      {nodeVars !== null && (
        <details className="panel dsec" data-sec="vars">
          <summary><b>Переменные узла</b></summary>
          {nodeVars}
        </details>
      )}
    </div>
  );
}

function DesignerInspector({ activeLayer, onFull }: { activeLayer: LayerId | null; onFull: () => void }): JSX.Element {
  const selectedId = useSandboxStore((s) => s.selectedId);
  const select = useSandboxStore((s) => s.select);
  const isStation = useSandboxStore((s) => selectedId !== null && s.net.stations.some((st) => st.id === selectedId));
  const isNode = useSandboxStore((s) => selectedId !== null && (isStation || (s.net.transits ?? []).some((t) => t.id === selectedId)));
  if (selectedId !== null && isSideId(selectedId)) {
    return (
      <div className="dinsp">
        <div className="designer-insp__head">
          <span className="sec-title">Боковой узел</span>
          <button className="icon" title="снять выбор — показать сводку по системе" onClick={() => select(null)}>✕ к сводке</button>
        </div>
        <SideNodeEditor id={selectedId} />
      </div>
    );
  }
  return (
    <DesignerInspectorView
      selectedId={selectedId}
      onClear={() => select(null)}
      layerSections={selectedId !== null && isStation ? <><NodeLayersEditor nodeId={selectedId} /><DesignerErrorBoundary><StationPeople nodeId={selectedId} /></DesignerErrorBoundary><DesignerErrorBoundary><StationPeopleFamily nodeId={selectedId} /></DesignerErrorBoundary><DesignerErrorBoundary><ReworkEditor nodeId={selectedId} /></DesignerErrorBoundary><DesignerErrorBoundary><RetryEditor nodeId={selectedId} /></DesignerErrorBoundary><ParamMarksEditor nodeId={selectedId} /><DesignerErrorBoundary><ClaimsEditor about={selectedId} /></DesignerErrorBoundary><LayerSections nodeId={selectedId} active={activeLayer} hideSoon /></> : null}
      nodeVars={selectedId !== null && isNode ? <TargetVars scope="node" target={selectedId} /> : null}
      summary={<SystemSummary detail={<RunSummaryBar />} />}
      onFull={onFull}
      nodeOpen={activeLayer === null}
    />
  );
}

/* ── layout of the ends ───────────────────────────────────────────────── */

/**
 * The sink and the source go to the vertical centre of their neighbours (the sink's inputs, the
 * source's outputs) unless the person placed them (`positions`). Auto-layout puts them in the top
 * row of the column — hence long diagonals across the whole diagram.
 */
export function centerEnds<L extends { nodes: Array<{ id: string; position: { x: number; y: number } }>; edges: Array<{ source: string; target: string }> }>(
  layout: L, saved: Record<string, XY>,
): L {
  const pos = new Map(layout.nodes.map((n) => [n.id, n.position]));
  const center = (id: string, peers: string[]): { x: number; y: number } | null => {
    if (Object.hasOwn(saved, id)) return null;
    const ys = peers.map((p) => pos.get(p)?.y).filter((y): y is number => y !== undefined);
    if (ys.length === 0) return null;
    return { x: pos.get(id)!.x, y: Math.round(ys.reduce((a, b) => a + b, 0) / ys.length) };
  };
  const fix = new Map<string, { x: number; y: number }>();
  for (const [id, dir] of [[SANDBOX_SINK, 'in'], [SANDBOX_SRC, 'out']] as const) {
    if (!pos.has(id)) continue;
    const peers = layout.edges.filter((e) => (dir === 'in' ? e.target === id : e.source === id)).map((e) => (dir === 'in' ? e.source : e.target));
    const c = center(id, peers);
    if (c !== null) fix.set(id, c);
  }
  if (fix.size === 0) return layout;
  return { ...layout, nodes: layout.nodes.map((n) => (fix.has(n.id) ? { ...n, position: fix.get(n.id)! } : n)) };
}

/* ── edge in the inspector ───────────────────────────────────────────── */

/** Edge colour by the receiver's zone: normal — calm graphite, attention — amber, red — red. */
export const EDGE_COLOR: Record<EdgeLook['zone'], string> = {
  none: 'var(--edge-calm, #8a94a6)', ok: 'var(--edge-ok, #5b6b82)', warn: 'var(--warn-text, #b45309)', red: 'var(--crit-text, #b91c1c)',
};
const ZONE_WORD: Record<EdgeLook['zone'], string> = { none: 'нет данных', ok: 'ожидание в норме', warn: 'ожидание растёт', red: 'упирается: долгое ожидание' };

export function EdgeInspectorView({ edge, look, onClose }: {
  edge: { id: string; source: string; target: string };
  look: EdgeLook;
  onClose: () => void;
}): JSX.Element {
  return (
    <div className="dinsp">
      <div className="designer-insp__head">
        <span className="sec-title">Связь {edge.source} → {edge.target}</span>
        <button className="icon" title="закрыть" onClick={onClose}>✕ к сводке</button>
      </div>
      <dl className="edge-card">
        <div><dt>доля потока из {edge.source}</dt><dd>{look.share === null ? '—' : `${Math.round(look.share * 100)}%`}</dd></div>
        <div><dt>поток по связи</dt><dd>{look.rate === null ? 'нет прогона' : `${Number(look.rate.toPrecision(3))} в ед. времени`}</dd></div>
        <div data-zone={look.zone}><dt>у получателя {edge.target}</dt><dd style={{ color: EDGE_COLOR[look.zone] }}>{ZONE_WORD[look.zone]}</dd></div>
      </dl>
      <div className="muted hint" style={{ fontSize: 'var(--t-note)' }}>Толщина линии — поток, цвет — ожидание на входе получателя. Долю меняют в параметрах узла {edge.source}.</div>
      {/* a request type's own share, time windows, the path mark and its consequence */}
      <EdgeMechanisms from={edge.source} to={edge.target} />
    </div>
  );
}

/* ── whole ───────────────────────────────────────────────────────────── */

function DesignerInner(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  // the fit key is the steps of the NETWORK, not the nodes of the current lens (a lens change does not reset the view).
  // The system label in the key used to reset the view on SAVING the network (draft → net:X); loading another network
  // is caught by the "no step in frame" rule (noneInView)
  const fitKey = useMemo(() => [...net.stations.map((x) => x.id), ...(net.transits ?? []).map((x) => x.id)], [net.stations, net.transits]);
  const selectedId = useSandboxStore((s) => s.selectedId);
  const positions = useSandboxStore((s) => s.positions);
  const setPosition = useSandboxStore((s) => s.setPosition);
  const select = useSandboxStore((s) => s.select);
  const origin = useSandboxStore((s) => s.origin);
  const setActiveLayer = useSandboxStore((s) => s.setActiveLayer);
  const message = useSandboxStore((s) => s.message);
  const issues = useSandboxStore((s) => s.issues);
  // on returning "back" from the reference — the same screen (tab, lenses, panels, edge)
  const [back0] = useState(() => designerUiOnEnter<DesignerTab, LayerId, BottomPanel>(useStore.getState().refBack));
  const [tab, setTab] = useState<DesignerTab>(back0?.tab ?? 'summary');
  /** lenses added to the current one ("+" on a tab); a click on a tab — one lens again */
  const [extra, setExtra] = useState<LayerId[]>(back0?.extra ?? []);
  const [bottom, setBottom] = useState<BottomPanel | null>(back0?.bottom ?? null);
  /** narrow screen: side zones are collapsed and opened by buttons */
  const [side, setSide] = useState<'layers' | 'inspector' | null>(back0?.side ?? null);
  const closeBottom = useCallback(() => setBottom(null), []);
  const toggleBottom = useCallback((p: BottomPanel) => setBottom((b) => (b === p ? null : p)), []);
  const layerInput = useLayerInput();
  const tabLayer = DESIGNER_TABS.find((t) => t.id === tab)?.layer ?? null;

  const selectTab = useCallback((t: DesignerTab) => {
    setTab(t);
    setExtra([]);
    setSide((cur) => (cur === 'layers' ? null : cur)); // narrow screen: a tab is chosen — the panel closes
    const l = DESIGNER_TABS.find((d) => d.id === t)?.layer;
    if (l !== undefined) setActiveLayer(l);
  }, [setActiveLayer]);

  const toggleExtra = useCallback((l: LayerId) => {
    // from the summary/rules/fact tabs "+" simply opens the lens
    if (tabLayer === null) { selectTab(DESIGNER_TABS.find((t) => t.layer === l)!.id); return; }
    setExtra((xs) => (xs.includes(l) ? xs.filter((x) => x !== l) : [...xs, l]));
  }, [tabLayer, selectTab]);

  // several lenses at once — the current one + those added with "+", in registry order
  const activeLenses = useMemo<LayerId[]>(() => (tabLayer === null ? [] : DESIGNER_TABS
    .map((t) => t.layer).filter((l): l is LayerId => l !== undefined && (l === tabLayer || extra.includes(l)))), [tabLayer, extra]);
  // a node stays in the same place in any tab: the layout is shared, a layer is only a ring in data.
  // Several lenses — nodes are taller, the vertical step grows (positions saved by dragging are untouched)
  const step = useMemo(() => designerStep(activeLenses.length), [activeLenses.length]);
  // tangled directions are hard to read: the sink and the source go to the centre of their neighbours
  const layout = useMemo(() => centerEnds(sandboxLayout(net, selectedId, positions, step), positions), [net, selectedId, positions, step]);
  const args = canvasArgsFor(tab);
  const layerData = useMemo(() => canvasLayerData(layerInput, args.on, args.allLayers), [layerInput, args.on, args.allLayers]);
  // lens content — once per frame for all nodes (not in each node: peopleView is cached by input)
  const lensViews = useMemo(() => Object.fromEntries(net.stations.map((st) => [st.id,
    activeLenses.length > 0 ? lensStack(layerInput, st.id, activeLenses) : lensView(layerInput, st.id, tab)])), [layerInput, net, tab, activeLenses]);
  // cards from a scene file used to stick together — spread them by the real lens height (rendering only)
  const spacedNodes = useMemo(() => {
    const labels = new Map(net.stations.map((s) => [s.id, s.label]));
    return spaceLayoutNodes(layout.nodes, (id) => lensLineCount(lensViews[id]), (id) => labels.get(id));
  }, [layout.nodes, lensViews, net]);
  const nodes = useMemo(() => decorateNodes(spacedNodes, layerData, args.active, args.flowView)
    .map((n) => (n.type === 'sand' ? { ...n, data: { ...n.data, lens: lensViews[n.id] } } : n)), [spacedNodes, layerData, args.active, args.flowView, lensViews]);
  // in a layer lens — only the layer's nodes and edges between them; a path through hidden ones is a "via N" bridge
  const vis = useMemo(() => lensSetVisibility(net.stations.map((s) => s.id), layout.edges, layerInput.values, layerInput.systemId,
    activeLenses.length > 0 ? activeLenses : [tab]), [net, layout.edges, layerInput.values, layerInput.systemId, tab, activeLenses]);
  // side nodes of the enabled lenses are not physics, they show only on their lens
  const stationIds = useMemo(() => new Set(net.stations.map((s) => s.id)), [net]);
  // in lenses — own layer and influence layers; in the summary and other tabs without lenses — those linked to the process
  const sides = useMemo(() => sideNodes(layerInput.values, layerInput.systemId).filter((n) => sideVisible(n, activeLenses, stationIds)),
    [layerInput.values, layerInput.systemId, activeLenses, stationIds]);
  // what differs from "as is" in the shown variant — the "Δ" mark on a node
  const variants = useVariantsStore((s) => s.variants);
  const activeVariant = useVariantsStore((s) => s.active);
  const vdiff = useMemo(() => (variants.length > 0 && activeVariant !== null && activeVariant !== 'v0'
    ? diffVariant(variants[0]!.net, net).nodes : {}), [variants, activeVariant, net]);
  const expert = useStore((s) => s.expert);
  const shownNodes = useMemo(() => [
    ...nodes.filter((n) => !vis.hidden.has(n.id)).map((n) => {
      const loop = vis.loops.find((l) => l.node === n.id);
      const d = vdiff[n.id];
      // input and output in words, notation — in expert mode
      const tr = expert ? undefined : (net.transits ?? []).find((t) => t.id === n.id);
      const io = expert ? null : n.id === SANDBOX_SRC ? sourceLabel(net.source.lambda, net.costs?.unitsPerWeek, net.source.profile !== undefined) : n.id === SANDBOX_SINK ? SINK_LABEL
        : tr !== undefined ? transitLabel(tr, net.costs?.unitsPerWeek) : null;
      const n2 = io === null ? n : { ...n, data: { ...n.data, label: io } };
      return loop === undefined && d === undefined ? n2
        : { ...n2, data: { ...n2.data, ...(loop !== undefined ? { loopVia: loop.via } : {}), ...(d !== undefined ? { diff: d } : {}) } };
    }),
    // an edge to a removed step is not shown on the canvas (in the editor — "step removed", can be cleared)
    ...sides.map((n) => ({ id: n.id, type: 'side', position: { x: n.x, y: n.y }, data: { side: { ...n, links: n.links.filter((t) => stationIds.has(t)) }, selected: n.id === selectedId } })),
  ], [nodes, vis, sides, selectedId, stationIds, vdiff, expert, net.source.lambda, net.source.profile, net.costs?.unitsPerWeek, net.transits]);
  // edges — width by flow, colour by the receiver's waiting, label "share · flow"
  const looks = useMemo(() => edgeLooks(layerInput, layout.edges), [layerInput, layout.edges]);
  const [selEdge, setSelEdge] = useState<string | null>(back0?.selEdge ?? null);
  useEffect(() => { saveDesignerUi({ tab, extra, bottom, side, selEdge }); }, [tab, extra, bottom, side, selEdge]);
  const shownEdges = useMemo(() => [
    ...sides.flatMap((n) => n.links.filter((t) => stationIds.has(t) && !vis.hidden.has(t)).map((t) => ({
      id: `sidelink:${n.id}->${t}`, source: t, target: n.id, className: 'edge-side',
      style: { strokeDasharray: '2 4', stroke: LAYERS.find((l) => l.id === n.layer)?.color ?? 'var(--ink-3)' },
    }))),
    ...layout.edges.filter((e) => vis.keepEdges.has(e.id)).map((e) => {
      const lk = looks[e.id];
      if (lk === undefined || (e.style as { stroke?: string } | undefined)?.stroke !== undefined) return e; // DLQ etc. have their own look
      const color = EDGE_COLOR[lk.zone];
      // a quieter label: normally the share only; "share · flow" — for a red and a selected edge
      const loud = lk.zone === 'red' || selEdge === e.id;
      const label = loud ? lk.label : lk.share !== null && lk.share < 1 ? `${Math.round(lk.share * 100)}%` : undefined;
      return {
        ...e,
        // orthogonal lines with rounding: less "spaghetti" of crossing arcs.
        // Cycles: a self-loop and a return back have their own arcs (smoothstep put them over the forward edge)
        ...(e.type === 'selfLoop' || e.type === 'backLoop' ? { type: e.type } : { type: 'smoothstep', pathOptions: { borderRadius: 14, offset: 22 } }),
        className: `edge-flow edge-flow--${lk.zone}${selEdge === e.id ? ' edge-flow--sel' : ''}`,
        animated: lk.zone === 'red',
        style: { stroke: color, strokeWidth: selEdge === e.id ? lk.width + 2 : lk.width },
        // the arrowhead has a fixed size (by default it grows with line width and bloated on thick edges)
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14, markerUnits: 'userSpaceOnUse' },
        ...(label !== undefined ? { label } : {}),
        labelStyle: { fill: 'var(--ink)', fontWeight: 600, fontSize: 11 },
        labelBgStyle: { fill: 'var(--surface)', fillOpacity: 0.95 },
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 6,
      };
    }),
    ...vis.bypass.map((b) => ({
      id: `bypass:${b.source}->${b.target}`, source: b.source, target: b.target, className: 'edge-bypass', type: 'smoothstep',
      label: `через ${b.via}`, style: { strokeDasharray: '6 4', stroke: 'var(--ink-3)' },
    })),
  ], [layout.edges, vis, sides, stationIds, looks, selEdge]);
  /**
   * "Add side node" — in the current layer lens; next to the selected step and linked to it,
   * with nothing selected — under the diagram. It is not part of the network (physics).
   */
  const addSide = useCallback(() => {
    if (tabLayer === null || !sideLayers().includes(tabLayer)) return;
    const st = useSandboxStore.getState();
    const anchor = spacedNodes.find((n) => n.id === st.selectedId && n.type === 'sand');
    const bottomY = Math.max(0, ...spacedNodes.map((n) => n.position.y));
    const count = sideNodes(st.layerValues, st.systemId).length;
    const id = nextSideId(st.layerValues, st.systemId);
    const node = {
      id, layer: tabLayer, label: 'Новый боковой узел', links: anchor !== undefined ? [anchor.id] : [], affects: [] as LayerId[],
      x: anchor !== undefined ? anchor.position.x : 40 + (count % 4) * DESIGNER_LAYOUT_STEP.x,
      y: anchor !== undefined ? anchor.position.y + DESIGNER_LAYOUT_STEP.y : bottomY + DESIGNER_LAYOUT_STEP.y,
    };
    useSandboxStore.setState({ layerValues: putSide(st.layerValues, st.systemId, node) });
    select(id);
  }, [tabLayer, spacedNodes, select]);

  // the cross-layer view — once per layer input (it used to be computed on every render)
  const summaryData = useMemo(() => { const s = canvasArgsFor('summary'); return canvasLayerData(layerInput, s.on, s.allLayers); }, [layerInput]);
  const figures = useMemo(() => Object.fromEntries(DESIGNER_TABS.map((t) => [t.id, tabFigures(t.id, layerInput, net, Object.keys(summaryData.key).length, summaryData.threshold)])), [layerInput, net, summaryData]);

  // entering the section — without a selected node, so that the short summary is visible;
  // except a return "back" from a reference card — there the person continues from the same node
  useEffect(() => { if (!useStore.getState().refBack) select(null); }, [select]);

  const bottomTitle: Record<BottomPanel, string> = {
    net: '＋ Узлы и связи', versions: '🕘 Версии', io: '⇅ Импорт/экспорт', vars: '🧮 Переменные', results: '📊 Показатели прогона',
    variants: '⇔ Сравнение вариантов', mech: '🎯 Цели, цены, рычаги и итоги',
    tab: `🛠 ${DESIGNER_TABS.find((t) => t.id === tab)?.name ?? ''}: инструменты`,
  };

  return (
    <div className={`designer designer--v2${side !== null ? ` designer--side-${side}` : ''}${bottom !== null ? ' designer--bottom-open' : ''}`}>
      <DesignerTopBarView
        tab={tab}
        bottom={bottom}
        onBottom={toggleBottom}
        onSelectTool={() => select(null)}
        {...(tabLayer !== null && sideLayers().includes(tabLayer) ? { onAddSide: addSide } : {})}
        message={message}
        numbers={<RunSummaryBar />}
        issues={<>
          <IssueLine items={issues.filter((i) => i.severity === 'error')} kind="error" />
          <IssueLine items={issues.filter((i) => i.severity === 'warn')} kind="warn" />
        </>}
      />

      <div className="designer-sidebtns">
        <button className={`icon${side === 'layers' ? ' sel' : ''}`} aria-pressed={side === 'layers'}
          onClick={() => setSide((s) => (s === 'layers' ? null : 'layers'))}>◧ Слои</button>
        <button className={`icon${side === 'inspector' ? ' sel' : ''}`} aria-pressed={side === 'inspector'}
          onClick={() => setSide((s) => (s === 'inspector' ? null : 'inspector'))}>Инспектор ◨</button>
      </div>

      <aside className="designer-layers">
        <DesignerTabsView active={tab} figures={figures} onSelect={selectTab} extra={extra} onToggleExtra={toggleExtra} />
      </aside>

      <div className="designer-canvas center">
        <VariantBar onCompare={() => setBottom('variants')} />
        <div className="designer-canvas__flow">
        <NetworkCanvas
          key={`designer-${origin?.taskId ?? 'free'}`}
          focusId={selectedId}
          fitKey={fitKey}
          nodes={shownNodes}
          edges={shownEdges}
          nodeTypes={designerNodeTypes}
          draggable
          onNodeMoved={(id, pos) => (isSideId(id)
            ? useSandboxStore.setState((s) => ({ layerValues: moveSide(s.layerValues, s.systemId, id, Math.round(pos.x), Math.round(pos.y)) }))
            : setPosition(id, pos))}
          onPaneClick={() => { select(null); setSelEdge(null); }}
          onEdgeClick={(id) => { if (looks[id] !== undefined) { select(null); setSelEdge(id); } }}
        />
        </div>
      </div>

      <aside className="designer-insp" aria-label="Инспектор">
        {selEdge !== null && selectedId === null && looks[selEdge] !== undefined
          ? <DesignerErrorBoundary><EdgeInspectorView edge={layout.edges.find((e) => e.id === selEdge)!} look={looks[selEdge]!} onClose={() => setSelEdge(null)} /></DesignerErrorBoundary>
          : <DesignerErrorBoundary><DesignerInspector activeLayer={tabLayer} onFull={() => setBottom('results')} /></DesignerErrorBoundary>}
      </aside>

      <Drawer open={bottom !== null} side="bottom" title={bottom !== null ? bottomTitle[bottom] : ''} onClose={closeBottom}>
        {bottom !== null && <BottomContent bottom={bottom} tab={tab} />}
      </Drawer>
    </div>
  );
}

export function DesignerPanel(): JSX.Element {
  return (
    <ReactFlowProvider>
      <DesignerInner />
    </ReactFlowProvider>
  );
}
