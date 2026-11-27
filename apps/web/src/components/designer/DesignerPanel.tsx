/**
 * РАЗДЕЛ «ПРОЕКТИРОВЩИК» — раскладка блока 2 (ночь 30.09; план docs/plans/block2-layout.md).
 *
 *   слева  — вертикальные вкладки: «Сводка» и слои (Поток, Деньги, Системы, Люди, Правила,
 *            Факт по данным), у каждой 2–3 цифры; клик — активная вкладка;
 *   центр  — тот же `NetworkCanvas`, узлы на тех же местах; во вкладке слоя — ТОЛЬКО он
 *            (слои не наслаиваются), сквозной вид — только «Сводка»;
 *   сверху — панель инструментов: общие группы с иконками и подписями + инструменты вкладки;
 *   справа — только компактный инспектор: секции сворачиваются, раскрыта секция активного слоя;
 *            без выбора — короткая сводка;
 *   снизу  — выдвижная панель для длинного (узлы, версии, импорт/экспорт, переменные, показатели,
 *            инструменты слоя) — правая колонка не растягивается.
 * Обучение («Знания») — отдельный раздел навигации «Обучение», из Проектировщика убрано.
 *
 * Живой экземпляр системы — `useSandboxStore` (тот же, что у Конструктора).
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

/** И5: шаг авто-раскладки Проектировщика — узел-линза 250 px, зазор под стрелки. */
export const DESIGNER_LAYOUT_STEP: Readonly<XY> = { x: 300, y: 170 };
/**
 * Прирост высоты узла на каждую следующую линзу. И6: невыбранный узел — компактная строка
 * на линзу (замер CDP: ≈ +23 px); полные блоки (≈ +105 px) только у выбранного — он ложится
 * поверх соседей, как раскрытая карточка.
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

/** Что открыто в нижней панели. */
export type BottomPanel = 'net' | 'versions' | 'io' | 'vars' | 'results' | 'tab' | 'variants' | 'mech';

/** Содержимое нижней панели (ревью В2: вынесено, чтобы стеречь сопоставление «кнопка → содержимое» поведенчески). */
export function BottomContent({ bottom, tab }: { bottom: BottomPanel; tab: DesignerTab }): JSX.Element | null {
  const tabLayer = DESIGNER_TABS.find((t) => t.id === tab)?.layer ?? null;
  switch (bottom) {
    case 'net': return <NetTray />;
    case 'versions': return <div className="designer-tray__cols"><SavedNetsPanel /><PresetsPanel /></div>;
    case 'io': return <div className="designer-tray__cols"><ExportImportPanel /><ImportPanel /></div>;
    case 'vars': return <DesignerErrorBoundary><VarsTray /></DesignerErrorBoundary>;
    case 'results': return <ResultsTabs />;
    // П3: цели калибровки, цены находок, рычаги и итоги прогона (деньги, время по типам)
    case 'mech': return <DesignerErrorBoundary><NetMechanisms /></DesignerErrorBoundary>;
    // И7: сравнение вариантов — существующий ScenarioCompare, заполненный вариантами («Как есть» — база)
    // UX-аудит 07.11: варианты уже есть — сравнение сразу, абзац «как считается» свёрнут
    case 'variants': return <VariantsCompare />;
    case 'tab': return tab === 'rules' ? <RulesEditor /> : tab === 'fact' ? <ImportPanel /> : tabLayer !== null ? <LayerTools layer={tabLayer} /> : null;
  }
}

/* ── слева: вкладки ────────────────────────────────────────────────────── */

export function DesignerTabsView({ active, figures, onSelect, extra, onToggleExtra }: {
  active: DesignerTab;
  figures: Partial<Record<DesignerTab, LayerFigure[]>>;
  onSelect: (t: DesignerTab) => void;
  /** И5: линзы, добавленные к текущей кнопкой «+» */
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
      {/* владелец 07.11 (3а): заглушки «скоро» из рабочей колонки убраны — слои остаются в плане */}
    </nav>
  );
}

/* ── сверху: инструменты ───────────────────────────────────────────────── */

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
  /** И5: «＋ Боковой узел» — только во вкладке слоя, где боковые узлы бывают (не «Поток») */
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
              // значок уже в названии («🌊 Пороги потока») — он и становится иконкой, без второго «🛠»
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
          {/* UX-аудит 06.11: статус обрезается многоточием — полный текст во всплывающей подсказке */}
          <span className="status appbar__status" title={typeof message === 'string' ? message : undefined}>{message}</span>
        </div>
        {/* И6 (вёрстка 06.11): числа прогона — в инспекторе («Сводка по системе»); здесь были дублем в три этажа */}
        {numbers !== null && <div className="appbar__numbers dbar__numbers-hidden" hidden>{numbers}</div>}
        {issues}
      </div>
    </div>
  );
}

/* ── справа: инспектор ─────────────────────────────────────────────────── */

/**
 * Инспектор — чистый вид с пропсами. Узел выбран: секции сворачиваются, раскрыта только секция
 * активного слоя (параметры узла и переменные — свёрнуты). Ничего не выбрано — короткая сводка.
 */
export function DesignerInspectorView({ selectedId, onClear, layerSections = null, nodeVars = null, summary = null, onFull = () => {}, nodeOpen = false }: {
  selectedId: string | null;
  onClear: () => void;
  layerSections?: ReactNode;
  nodeVars?: ReactNode;
  /** короткая сводка без выбора (ключевые числа) */
  summary?: ReactNode;
  onFull?: () => void;
  /** И5: во вкладке без слоя («Сводка», «Правила», «Факт») параметры узла раскрыты — иначе инспектор был столбиком пустых заголовков */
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

/* ── И6: раскладка концов ───────────────────────────────────────────────── */

/**
 * Сток и источник — по вертикальному центру соседей (входов стока, выходов источника), если
 * человек не ставил их сам (`positions`). Авто-раскладка кладёт их в верхнюю строку столбца —
 * отсюда длинные диагонали через всю схему (скриншот владельца 06.11).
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

/* ── И6: связь в инспекторе ───────────────────────────────────────────── */

/** Цвет связи по зоне получателя: норма — спокойный графит, внимание — янтарь, красная — красный. */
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
      {/* П3: своя доля у типа заявки, окна времени, метка пути и её последствие */}
      <EdgeMechanisms from={edge.source} to={edge.target} />
    </div>
  );
}

/* ── целиком ───────────────────────────────────────────────────────────── */

function DesignerInner(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  // ревью UX (С5): ключ вписывания — шаги СЕТИ, а не узлы текущей линзы (смена линзы вид не сбивает)
  // ревью шага 2: метка системы в ключе сбивала вид при СОХРАНЕНИИ сети (draft → net:X); загрузку другой сети
  // ловит правило «ни одного шага в кадре» (noneInView)
  const fitKey = useMemo(() => [...net.stations.map((x) => x.id), ...(net.transits ?? []).map((x) => x.id)], [net.stations, net.transits]);
  const selectedId = useSandboxStore((s) => s.selectedId);
  const positions = useSandboxStore((s) => s.positions);
  const setPosition = useSandboxStore((s) => s.setPosition);
  const select = useSandboxStore((s) => s.select);
  const origin = useSandboxStore((s) => s.origin);
  const setActiveLayer = useSandboxStore((s) => s.setActiveLayer);
  const message = useSandboxStore((s) => s.message);
  const issues = useSandboxStore((s) => s.issues);
  // С4, ревью: при возврате «← назад» из Справочника — тот же экран (вкладка, линзы, панели, связь)
  const [back0] = useState(() => designerUiOnEnter<DesignerTab, LayerId, BottomPanel>(useStore.getState().refBack));
  const [tab, setTab] = useState<DesignerTab>(back0?.tab ?? 'summary');
  /** И5: линзы, добавленные к текущей («+» на вкладке); клик по вкладке — снова одна линза */
  const [extra, setExtra] = useState<LayerId[]>(back0?.extra ?? []);
  const [bottom, setBottom] = useState<BottomPanel | null>(back0?.bottom ?? null);
  /** узкий экран: боковые зоны свёрнуты, открываются кнопками (как было до блока 2) */
  const [side, setSide] = useState<'layers' | 'inspector' | null>(back0?.side ?? null);
  const closeBottom = useCallback(() => setBottom(null), []);
  const toggleBottom = useCallback((p: BottomPanel) => setBottom((b) => (b === p ? null : p)), []);
  const layerInput = useLayerInput();
  const tabLayer = DESIGNER_TABS.find((t) => t.id === tab)?.layer ?? null;

  const selectTab = useCallback((t: DesignerTab) => {
    setTab(t);
    setExtra([]);
    setSide((cur) => (cur === 'layers' ? null : cur)); // узкий экран: выбрал вкладку — панель закрылась
    const l = DESIGNER_TABS.find((d) => d.id === t)?.layer;
    if (l !== undefined) setActiveLayer(l);
  }, [setActiveLayer]);

  const toggleExtra = useCallback((l: LayerId) => {
    // из «Сводки»/«Правил»/«Факта» «+» просто открывает линзу
    if (tabLayer === null) { selectTab(DESIGNER_TABS.find((t) => t.layer === l)!.id); return; }
    setExtra((xs) => (xs.includes(l) ? xs.filter((x) => x !== l) : [...xs, l]));
  }, [tabLayer, selectTab]);

  // И5 (владелец 06.11): несколько линз сразу — текущая + добавленные «+», в порядке реестра
  const activeLenses = useMemo<LayerId[]>(() => (tabLayer === null ? [] : DESIGNER_TABS
    .map((t) => t.layer).filter((l): l is LayerId => l !== undefined && (l === tabLayer || extra.includes(l)))), [tabLayer, extra]);
  // узел стоит на том же месте в любой вкладке: раскладка общая, слой — только кольцо в data
  // И5: несколько линз — узлы выше, шаг по вертикали растёт (сохранённые драгом позиции не трогаются)
  const step = useMemo(() => designerStep(activeLenses.length), [activeLenses.length]);
  // И6 (владелец 06.11: «запутанные направления читаются тяжело»): сток и источник — по центру соседей
  const layout = useMemo(() => centerEnds(sandboxLayout(net, selectedId, positions, step), positions), [net, selectedId, positions, step]);
  const args = canvasArgsFor(tab);
  const layerData = useMemo(() => canvasLayerData(layerInput, args.on, args.allLayers), [layerInput, args.on, args.allLayers]);
  // содержимое линз — раз на кадр для всех узлов (не в каждом узле: peopleView кэшируется по входу)
  const lensViews = useMemo(() => Object.fromEntries(net.stations.map((st) => [st.id,
    activeLenses.length > 0 ? lensStack(layerInput, st.id, activeLenses) : lensView(layerInput, st.id, tab)])), [layerInput, net, tab, activeLenses]);
  // владелец 09.11: карточки из файла сцены слипались — разводим по реальной высоте линзы (только отрисовка)
  const spacedNodes = useMemo(() => {
    const labels = new Map(net.stations.map((s) => [s.id, s.label]));
    return spaceLayoutNodes(layout.nodes, (id) => lensLineCount(lensViews[id]), (id) => labels.get(id));
  }, [layout.nodes, lensViews, net]);
  const nodes = useMemo(() => decorateNodes(spacedNodes, layerData, args.active, args.flowView)
    .map((n) => (n.type === 'sand' ? { ...n, data: { ...n.data, lens: lensViews[n.id] } } : n)), [spacedNodes, layerData, args.active, args.flowView, lensViews]);
  // И5 (владелец 06.11): в линзе слоя — только узлы слоя и связи между ними; путь через скрытые — перемычка «через N»
  const vis = useMemo(() => lensSetVisibility(net.stations.map((s) => s.id), layout.edges, layerInput.values, layerInput.systemId,
    activeLenses.length > 0 ? activeLenses : [tab]), [net, layout.edges, layerInput.values, layerInput.systemId, tab, activeLenses]);
  // И5: боковые узлы включённых линз — не физика, только на своей линзе
  const stationIds = useMemo(() => new Set(net.stations.map((s) => s.id)), [net]);
  // И6: в линзах — свой слой и слои влияния; в «Сводке» и прочих без линз — связанные с процессом
  const sides = useMemo(() => sideNodes(layerInput.values, layerInput.systemId).filter((n) => sideVisible(n, activeLenses, stationIds)),
    [layerInput.values, layerInput.systemId, activeLenses, stationIds]);
  // И7: что в показанном варианте отличается от «Как есть» — метка «Δ» на узле
  const variants = useVariantsStore((s) => s.variants);
  const activeVariant = useVariantsStore((s) => s.active);
  const vdiff = useMemo(() => (variants.length > 0 && activeVariant !== null && activeVariant !== 'v0'
    ? diffVariant(variants[0]!.net, net).nodes : {}), [variants, activeVariant, net]);
  const expert = useStore((s) => s.expert);
  const shownNodes = useMemo(() => [
    ...nodes.filter((n) => !vis.hidden.has(n.id)).map((n) => {
      const loop = vis.loops.find((l) => l.node === n.id);
      const d = vdiff[n.id];
      // решение владельца 07.11 (2а): вход и выход словами («Вход: 0,8 заявки в ч», «Выход»), обозначения — в «Эксперте»
      const tr = expert ? undefined : (net.transits ?? []).find((t) => t.id === n.id);
      const io = expert ? null : n.id === SANDBOX_SRC ? sourceLabel(net.source.lambda, net.costs?.unitsPerWeek, net.source.profile !== undefined) : n.id === SANDBOX_SINK ? SINK_LABEL
        : tr !== undefined ? transitLabel(tr, net.costs?.unitsPerWeek) : null;
      const n2 = io === null ? n : { ...n, data: { ...n.data, label: io } };
      return loop === undefined && d === undefined ? n2
        : { ...n2, data: { ...n2.data, ...(loop !== undefined ? { loopVia: loop.via } : {}), ...(d !== undefined ? { diff: d } : {}) } };
    }),
    // связь с удалённым шагом на холсте не показывается (в редакторе — «шаг удалён», снимается)
    ...sides.map((n) => ({ id: n.id, type: 'side', position: { x: n.x, y: n.y }, data: { side: { ...n, links: n.links.filter((t) => stationIds.has(t)) }, selected: n.id === selectedId } })),
  ], [nodes, vis, sides, selectedId, stationIds, vdiff, expert, net.source.lambda, net.source.profile, net.costs?.unitsPerWeek, net.transits]);
  // И6: связи — толщина по потоку, цвет по ожиданию получателя, подпись «доля · поток»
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
      if (lk === undefined || (e.style as { stroke?: string } | undefined)?.stroke !== undefined) return e; // DLQ и пр. — свой вид
      const color = EDGE_COLOR[lk.zone];
      // подпись тише: обычно — только доля; «доля · поток» — у красной и выбранной связи
      const loud = lk.zone === 'red' || selEdge === e.id;
      const label = loud ? lk.label : lk.share !== null && lk.share < 1 ? `${Math.round(lk.share * 100)}%` : undefined;
      return {
        ...e,
        // ортогональные линии со скруглением: меньше «спагетти» из пересекающихся дуг
        // циклы 07.11: петля «в себя» и возврат назад — свои дуги (smoothstep клал их поверх связи вперёд)
        ...(e.type === 'selfLoop' || e.type === 'backLoop' ? { type: e.type } : { type: 'smoothstep', pathOptions: { borderRadius: 14, offset: 22 } }),
        className: `edge-flow edge-flow--${lk.zone}${selEdge === e.id ? ' edge-flow--sel' : ''}`,
        animated: lk.zone === 'red',
        style: { stroke: color, strokeWidth: selEdge === e.id ? lk.width + 2 : lk.width },
        // наконечник — фиксированного размера (по умолчанию он растёт с толщиной линии и на толстых связях раздувался)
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
   * И5: «＋ Боковой узел» — в текущей линзе слоя; рядом с выбранным шагом и связан с ним,
   * без выбора — под схемой. В сеть (физику) не входит.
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

  // сквозной вид — один раз на вход слоёв (ревью L1: раньше считался на каждом рендере)
  const summaryData = useMemo(() => { const s = canvasArgsFor('summary'); return canvasLayerData(layerInput, s.on, s.allLayers); }, [layerInput]);
  const figures = useMemo(() => Object.fromEntries(DESIGNER_TABS.map((t) => [t.id, tabFigures(t.id, layerInput, net, Object.keys(summaryData.key).length, summaryData.threshold)])), [layerInput, net, summaryData]);

  // ревью M3: вход в раздел — без выбранного узла, чтобы была видна короткая сводка;
  // С4: кроме возврата «← назад» из карточки Справочника — там человек продолжает с того же узла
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
