/**
 * LAYERS ON SCREEN: rings around nodes, layer cards, inspector sections,
 * tools of the active layer.
 *
 * The logic is in `logic/layers/*` (pure functions, tests without DOM). Here is
 * only the view: every piece has a pure `*View` with props — on a server render
 * zustand returns the initial store state, so branches cannot be tested through the store.
 */
import { financeFromVars } from '../../logic/layers/var-bind.js';
import { useVarEngine } from './vars-ui.js';
import { useMemo, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { useSandboxStore } from '../../sandbox-store.js';
import { SandStationNode, NumInput, EconomicsPanel, short } from '../SandboxPanel.js';
import { lensView, inLayer, WAIT_CAUSE_LABEL, type LensView } from '../../logic/layers/lens.js';
import { REF_LINK } from '../../logic/ref-links.js';
import { EnterNumberForm } from './enter-number-ui.js';
import { stationEnterFields } from '../../logic/enter-number.js';
import { confidenceText, nodeParamsText, PLAIN_LINE_LABEL } from '../../logic/plain-words.js';
import { useStore } from '../../store.js';
import { RefLink } from '../RefLink.js';
import { DESIGNER_TABS } from './designer-tabs.js';
import { STATION_FIELDS, FIELD_LABEL, TAG_LABEL, PARAM_TAGS, HAND_KINDS, SOURCE_KIND_LABEL, addSource, removeSource, assumedCount, gapCount, confidenceCounts, CONFIDENCE_LABEL, withDecided, type ParamMark, type ParamTag } from '../../logic/param-marks.js';
import type { Confidence, SourceKind } from '../../logic/vars/types.js';
import { originOf } from '../../logic/origin.js';
import type { SandboxNet } from '../../logic/sandbox.js';
import { sideNodes, sideLayers, putSide, removeSide, type SideNode } from '../../logic/layers/side.js';
import { IONode } from '../NetworkCanvas.js';
import { LAYERS, layerById } from '../../logic/layers/registry.js';
import type { LayerId, LayerInput, LayersConfig, Zone } from '../../logic/layers/types.js';
import { buildLayerInput, ZONE_COLOR, ZONE_LABEL, type RingSegment } from '../../logic/layers/view.js';
import { flowStation } from '../../logic/layers/flow.js';
import { financeFieldsFor, nodeDelayCost, nodeFailureCost, pricesSet } from '../../logic/layers/finance.js';
import { money } from '../../logic/economics.js';
import { CyberSectionView, CyberTools } from './cyber-ui.js';
import { nodeHeat } from '../NodeVisuals.js';
import { OrgStationBadge } from '../OrgPanel.js';
import type { RunContext } from '../../logic/run-context.js';


/** Layer input from the store — one per component, recomputed only when the sources change. */
export function useLayerInput(): LayerInput {
  const systemId = useSandboxStore((s) => s.systemId);
  const net = useSandboxStore((s) => s.net);
  const result = useSandboxStore((s) => s.result);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const economics = useSandboxStore((s) => s.economics);
  const layerValues = useSandboxStore((s) => s.layerValues);
  const layersConfig = useSandboxStore((s) => s.layersConfig);
  const variables = useSandboxStore((s) => s.variables);
  // layers read variables — the finance fields come from bound variables
  const eng = useVarEngine();
  const bound = useMemo(() => {
    const r = financeFromVars(variables, eng.model, eng.vals, layersConfig.modelTimeUnit ?? 'ч');
    return { finance: r.fields, errors: r.errors };
  }, [variables, eng.model, eng.vals, layersConfig.modelTimeUnit]);
  return useMemo(() => {
    const input = buildLayerInput({ systemId, net, result, warmup, horizon, economics, layerValues, layersConfig, bound });
    // the designer does not show the trainer's training prices as this business's money
    return pricesSet(input) ? input : { ...input, noPrices: true };
  }, [systemId, net, result, warmup, horizon, economics, layerValues, layersConfig, bound]);
}

/* ── ring ────────────────────────────────────────────────────────────── */

/**
 * A ring along the node outline: one segment per layer. Drawn over the node, it
 * does not intercept clicks. `pathLength=100` makes segment lengths independent
 * of node size; `non-scaling-stroke` keeps the width in pixels.
 */
export function LayerRing({ segments, active }: { segments: RingSegment[]; active: LayerId | null }): JSX.Element | null {
  const n = segments.length;
  if (n === 0) return null;
  const gap = n > 1 ? 2 : 0;
  const len = 100 / n - gap;
  return (
    <svg className="layer-ring" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="false" role="img"
      aria-label={segments.map((s) => `${s.name}: ${ZONE_LABEL[s.zone]}`).join('; ')}>
      {segments.map((s, i) => (
        <rect
          key={s.layer}
          data-layer={s.layer}
          data-zone={s.zone}
          x="1.5" y="1.5" width="97" height="97" rx="9"
          pathLength={100}
          fill="none"
          stroke={ZONE_COLOR[s.zone]}
          strokeWidth={s.layer === active ? 6 : 4}
          strokeDasharray={`${len} ${100 - len}`}
          strokeDashoffset={-(i * 100) / n}
          vectorEffect="non-scaling-stroke"
        ><title>{`${s.name}: ${ZONE_LABEL[s.zone]}`}</title></rect>
      ))}
    </svg>
  );
}

interface RingData { stationId: string; ring?: RingSegment[]; keyLayers?: LayerId[]; active?: LayerId | null }

/** The designer's station node: the same sandbox node + the layer ring. */
export function RingStationNode(props: NodeProps): JSX.Element {
  const d = props.data as unknown as RingData;
  const keyN = d.keyLayers?.length ?? 0;
  return (
    <div className={`ringnode${keyN > 0 ? ' ringnode--key' : ''}`}>
      <SandStationNode {...props} />
      {d.ring && <LayerRing segments={d.ring} active={d.active === undefined ? 'flow' : d.active} />}
      {keyN > 0 && (
        <span className="ringnode__key" title={d.keyLayers!.map((l) => layerById(l)?.name ?? l).join(', ')}>
          ⚑ ключевой · {keyN} в красной
        </span>
      )}
    </div>
  );
}

/* ── lens node ────────────────────────────────────────────────────── */

/**
 * A designer node in a lens: it shows the properties of each element under its own
 * lens instead of stacking look-alike cards.
 * Fixed width — a long label is truncated, the full one is in the tooltip: the card
 * no longer grows onto its neighbour. The accent is a bar on the left in the zone colour
 * of the active layer (not a ring frame); in the summary — layer dots.
 */
/** The layer name — as on its tab (which may differ from the registry name): one layer — one name. */
export const layerTitle = (id: LayerId, fallback: string): string => DESIGNER_TABS.find((t) => t.layer === id)?.name ?? fallback;

export function LensNodeView({ id, label, params, view, selected, keyLayers, loopVia, diff, plain = false, onAddAfter, moment }: {
  /**
   * A MOMENT of the run recording — a frame is selected in the recording: the frame is coloured by occupancy at that
   * moment (including blocking), with an "in frame" line and a queue bar. No frame — the node as it was (totals and lenses).
   */
  moment?: { t: number; utilization: number; qLen: number; blocked: number; color: string; fill: number };
  /** a step is added right on the canvas — "add step after" at the selected node (earlier only from the bottom tray) */
  onAddAfter?: () => void;
  id: string; label?: string; params: string; view: LensView | undefined; selected: boolean; keyLayers?: LayerId[];
  /** row labels in words (ρ / Wq / Lq — only in expert mode) */
  plain?: boolean;
  /** a return into this node through nodes hidden in the lens (rework) — a mark instead of the missing edge */
  loopVia?: number;
  /** the node is new or changed in the shown variant relative to "as is" */
  diff?: 'new' | 'changed';
}): JSX.Element {
  const accent = view?.accent ?? 'none';
  const keyN = keyLayers?.length ?? 0;
  const lbl = (s: string): string => (plain ? PLAIN_LINE_LABEL[s] ?? s : s);
  return (
    <div className={`lensnode${selected ? ' sel' : ''}${keyN > 0 ? ' lensnode--key' : ''}${moment !== undefined ? ' lensnode--live' : ''}`} data-zone={accent}
      style={{ ['--lens-accent' as string]: ZONE_COLOR[accent], ...(moment !== undefined ? { borderColor: moment.color, borderWidth: 2 } : {}) }}>
      {/* for a named step the name is the main thing, the code (S2) comes small after it */}
      <div className={`lensnode__head${label !== undefined && label !== '' ? ' lensnode__head--named' : ''}`}>
        {label !== undefined && label !== '' && <span className="lensnode__title" title={label}>{label}</span>}
        <span className="lensnode__id">{id}</span>
        {diff !== undefined && <span className={`lensnode__diff lensnode__diff--${diff}`} title={diff === 'new' ? 'новый шаг в этом варианте' : 'изменён относительно «Как есть»'}>{diff === 'new' ? '＋ новый' : 'Δ изменён'}</span>}
      </div>
      <div className="lensnode__params">{params}</div>
      {moment !== undefined && (
        <div className="lensnode__moment" data-moment={id} title="момент записи прогона (кадр из «🎞 Запись»)">
          {`в кадре t=${short(moment.t)}: очередь ${short(moment.qLen)}, занято ${Math.round(moment.utilization * 100)}%`}
          {moment.blocked > 0.005 ? `, стоят в блокировке ${Math.round(moment.blocked * 100)}%` : ''}
          <div className="lensnode__qbar" aria-hidden="true"><i style={{ width: `${Math.round(moment.fill * 100)}%`, background: moment.color }} /></div>
        </div>
      )}
      {selected && onAddAfter !== undefined && (
        <button type="button" className="lensnode__add nodrag" title="добавить шаг сразу после этого" aria-label={`добавить шаг после ${label ?? id}`}
          onClick={(e) => { e.stopPropagation(); onAddAfter(); }}>＋ шаг после</button>
      )}
      {view !== undefined && view.lines.length > 0 && (
        <dl className="lensnode__lines">
          {view.lines.map((l) => (
            <div key={l.label} className="lensnode__line" data-zone={l.zone ?? 'none'}>
              <dt>{l.zone !== undefined && l.zone !== 'none' && <i className="lensdot" style={{ background: ZONE_COLOR[l.zone] }} aria-hidden="true" />}{lbl(l.label)}</dt>
              <dd title={l.title}>{l.ref !== undefined ? <RefLink id={l.ref}>{l.value}</RefLink> : l.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {/*
        With lenses on, a node used to grow too much: an unselected node gets a row
        per lens (dot, name, 2 main figures); full blocks — only for the selected one.
      */}
      {view?.sections !== undefined && !selected && view.sections.map((sec) => (
        <div key={sec.layer} className="lensnode__row" data-layer={sec.layer} data-zone={sec.zone}>
          <span className="lensnode__row-name"><i className="lensdot" style={{ background: ZONE_COLOR[sec.zone] }} aria-hidden="true" />{layerTitle(sec.layer, sec.name)}</span>
          <span className="lensnode__chips">
            {sec.lines.slice(0, 2).map((l) => <span key={l.label} className="lensnode__chip" title={lbl(l.label)}>{l.value}</span>)}
          </span>
        </div>
      ))}
      {view?.sections !== undefined && selected && view.sections.map((sec) => (
        <div key={sec.layer} className="lensnode__sec" data-layer={sec.layer} data-zone={sec.zone}>
          <div className="lensnode__sec-head"><i className="lensdot" style={{ background: ZONE_COLOR[sec.zone] }} aria-hidden="true" />{layerTitle(sec.layer, sec.name)}</div>
          <dl className="lensnode__lines">
            {sec.lines.map((l) => (
              <div key={l.label} className="lensnode__line" data-zone={l.zone ?? 'none'}>
                <dt>{lbl(l.label)}</dt><dd title={l.title}>{l.ref !== undefined ? <RefLink id={l.ref}>{l.value}</RefLink> : l.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {view !== undefined && view.dots.length > 0 && (
        <div className="lensnode__dots" role="img" aria-label={view.dots.map((d) => `${layerTitle(d.layer, d.name)}: ${ZONE_LABEL[d.zone]}`).join('; ')}>
          {view.dots.map((d) => (
            <span key={d.layer} className="lensnode__dot" data-layer={d.layer} data-zone={d.zone} title={`${layerTitle(d.layer, d.name)}: ${ZONE_LABEL[d.zone]}`}>
              <i className="lensdot" style={{ background: ZONE_COLOR[d.zone] }} aria-hidden="true" />{layerTitle(d.layer, d.name)}
            </span>
          ))}
        </div>
      )}
      {loopVia !== undefined && <div className="lensnode__loop" title="возврат (переделка) идёт через скрытые в этой линзе узлы">↺ возврат через {loopVia}</div>}
      {keyN > 0 && (
        <div className="lensnode__key" title={keyLayers!.map((l) => layerById(l)?.name ?? l).join(', ')}>⚑ ключевой · {keyN} в красной</div>
      )}
    </div>
  );
}

/**
 * The node's moment in the selected recording frame. Colour and bar are the same as for a task node and the sandbox
 * (`nodeHeat`): one look on all canvases. No frame or no node in the frame — undefined (the node as it was).
 */
export function momentOf(ctx: RunContext | null, frame: number | null, stationId: string): LensNodeMoment | undefined {
  // nodeHeat without the fallback total: no recording / frame / node in the frame — no colour (heat === null)
  const h = nodeHeat(ctx, frame, stationId);
  if (h.heat === null || h.rho === undefined || h.qLen === undefined) return undefined;
  return { t: ctx!.timeline[frame!]!.t, utilization: h.rho, qLen: h.qLen, blocked: h.blocked ?? 0, color: h.heat.color, fill: h.fill };
}
export type LensNodeMoment = NonNullable<Parameters<typeof LensNodeView>[0]['moment']>;

interface LensData { stationId: string; lens?: LensView; keyLayers?: LayerId[]; loopVia?: number; diff?: 'new' | 'changed' }

/** Lens node wiring: the station and the selection come from the store, the lens content — from `data` (computed once per frame). */
export function LensStationNode(props: NodeProps): JSX.Element {
  const d = props.data as unknown as LensData;
  const st = useSandboxStore((s) => s.net.stations.find((x) => x.id === d.stationId));
  const net = useSandboxStore((s) => s.net);
  const selected = useSandboxStore((s) => s.selectedId) === d.stationId;
  const select = useSandboxStore((s) => s.select);
  const expert = useStore((s) => s.expert);
  // a frame of the run recording is selected — the node shows the moment, not the totals
  const ctx = useSandboxStore((s) => s.result?.ctx ?? null);
  const frame = useSandboxStore((s) => s.frame);
  if (st === undefined) return <div className="lensnode">?</div>;
  const moment = momentOf(ctx, frame, st.id);
  const assumed = assumedCount(net, st.id);
  const gaps = gapCount(net, st.id);
  const conf = confidenceCounts(net, st.id);
  // in words by default; notation — in expert mode
  const params = expert
    ? `τ=${short(st.serviceMean)} · cv=${short(st.serviceCv)} · c=${st.staffedBy === 'pool' ? 'пул' : st.servers}${st.inputCap !== undefined ? ` · cap=${st.inputCap}` : ''}${gaps > 0 ? ` · ○ ${gaps} не задано` : ''}${assumed > 0 ? ` · ⚑ ${assumed} условно` : ''}${confidenceText(conf, true)}`
    : nodeParamsText(st, net.costs?.unitsPerWeek, assumed, gaps, conf);
  return (
    <div onClick={() => select(d.stationId)}>
      <Handle type="target" position={Position.Left} />
      <LensNodeView id={st.id} {...(st.label !== undefined ? { label: st.label } : {})} params={params} view={d.lens} selected={selected} plain={!expert}
        onAddAfter={() => useSandboxStore.getState().addStation(st.id)}
        {...(d.keyLayers !== undefined ? { keyLayers: d.keyLayers } : {})} {...(d.loopVia !== undefined ? { loopVia: d.loopVia } : {})}
        {...(d.diff !== undefined ? { diff: d.diff } : {})} {...(moment !== undefined ? { moment } : {})} />
      {/* the L041/L042 badge at a role step — when departments and motivation are computed for this model and run */}
      <OrgStationBadge stationId={st.id} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/* ── side node ──────────────────────────────────────────────────── */

/** A side node on the canvas: a dashed frame in the layer colour — it is clear at once that this is not a physical step. */
export function SideNodeView({ node, selected }: { node: SideNode; selected: boolean }): JSX.Element {
  const color = LAYERS.find((l) => l.id === node.layer)?.color ?? 'var(--line-strong)';
  return (
    <div className={`sidenode${selected ? ' sel' : ''}`} data-layer={node.layer} style={{ borderColor: color }}>
      <div className="sidenode__kind" style={{ color }}>◇ {layerTitle(node.layer, node.layer)}{node.affects.length > 0 ? ` → ${node.affects.map((l) => layerTitle(l, l)).join(', ')}` : ''} · вне физики</div>
      <div className="sidenode__label" title={node.label}>{node.label}</div>
      {node.links.length > 0 && <div className="sidenode__links">связан: {node.links.join(', ')}</div>}
    </div>
  );
}

export function SideStationNode(props: NodeProps): JSX.Element {
  const d = props.data as unknown as { side: SideNode; selected: boolean };
  const select = useSandboxStore((s) => s.select);
  return (
    <div onClick={() => select(d.side.id)}>
      <Handle type="target" position={Position.Left} />
      <SideNodeView node={d.side} selected={d.selected} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** Side node editor: name, links to physical steps, removal. */
export function SideNodeEditorView({ node, stations, onChange, onRemove }: {
  node: SideNode;
  stations: Array<{ id: string; label?: string }>;
  onChange: (n: SideNode) => void;
  onRemove: () => void;
}): JSX.Element {
  return (
    <div className="panel dsec side-editor" data-sec="side">
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Слой: <b>{layerTitle(node.layer, node.layer)}</b> · виден только в этой линзе · в прогон не входит</div>
      <label className="side-editor__field">Название
        <input type="text" defaultValue={node.label} key={node.id}
          onBlur={(e) => { const v = e.target.value.trim(); if (v !== '' && v !== node.label) onChange({ ...node, label: v }); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </label>
      <div className="side-editor__links">
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Связан с шагами процесса:</div>
        {stations.map((st) => (
          <label key={st.id} className="node-layers__item">
            <input type="checkbox" checked={node.links.includes(st.id)}
              onChange={(e) => onChange({ ...node, links: e.target.checked ? [...node.links, st.id] : node.links.filter((x) => x !== st.id) })} />
            {st.id}{st.label ? ` · ${st.label}` : ''}
          </label>
        ))}
        {/* a link to a removed step is visible and can be cleared (otherwise it hung without a checkbox) */}
        {node.links.filter((x) => !stations.some((st) => st.id === x)).map((x) => (
          <label key={`gone:${x}`} className="node-layers__item node-layers__item--gone">
            <input type="checkbox" checked onChange={() => onChange({ ...node, links: node.links.filter((y) => y !== x) })} />
            {x} · шаг удалён
          </label>
        ))}
      </div>
      <div className="side-editor__links">
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Влияет на слои (там тоже виден):</div>
        {sideLayers().filter((l) => l !== node.layer).map((l) => (
          <label key={l} className="node-layers__item" data-affects={l}>
            <input type="checkbox" checked={node.affects.includes(l)}
              onChange={(e) => onChange({ ...node, affects: e.target.checked ? [...node.affects, l] : node.affects.filter((x) => x !== l) })} />
            {layerTitle(l, l)}
          </label>
        ))}
      </div>
      <button className="icon danger" onClick={onRemove}>🗑 Удалить боковой узел</button>
    </div>
  );
}

export function SideNodeEditor({ id }: { id: string }): JSX.Element {
  const values = useSandboxStore((s) => s.layerValues);
  const systemId = useSandboxStore((s) => s.systemId);
  const stations = useSandboxStore((s) => s.net.stations);
  const node = sideNodes(values, systemId).find((n) => n.id === id);
  if (node === undefined) return <div className="muted">Боковой узел удалён.</div>;
  const write = (f: (v: typeof values, sys: string) => typeof values): void =>
    useSandboxStore.setState((s) => ({ layerValues: f(s.layerValues, s.systemId) }));
  return <SideNodeEditorView node={node} stations={stations.map((st) => ({ id: st.id, ...(st.label !== undefined ? { label: st.label } : {}) }))}
    onChange={(n) => write((v, sys) => putSide(v, sys, n))}
    onRemove={() => { write((v, sys) => removeSide(v, sys, id)); useSandboxStore.getState().select(null); }} />;
}

/** On the designer canvas — the lens node and side nodes; the ring (`RingStationNode`) stays for the earlier locks. */
export const designerNodeTypes = { sand: LensStationNode, side: SideStationNode, io: IONode };

/* ── inspector sections ─────────────────────────────────────────────────── */

function ZoneLine({ zone }: { zone: Zone }): JSX.Element {
  return <div className="layer-sec__zone" style={{ color: ZONE_COLOR[zone] }}>● {ZONE_LABEL[zone]}</div>;
}

export function FlowSectionView({ input, nodeId }: { input: LayerInput; nodeId: string }): JSX.Element {
  const m = flowStation(input, nodeId);
  const { rhoRed, rhoWarn } = input.config.flow;
  return (
    <>
      <ZoneLine zone={layerById('flow')!.zone(input, nodeId)} />
      {m === null
        ? <div className="note muted">Нет прогона: загрузка и очередь появятся после «▶ Прогон схемы».</div>
        : (
          <table className="data layer-sec__table"><tbody>
            <tr><td>загрузка ρ</td><td className="num">{m.rho.toFixed(3)}</td></tr>
            <tr><td>очередь Lq</td><td className="num">{m.lq.toFixed(2)}</td></tr>
            <tr><td>ожидание Wq</td><td className="num">{m.wq.toFixed(2)}</td></tr>
            <tr><td>узкое место</td><td>{input.bottleneckId === nodeId ? 'да' : 'нет'}</td></tr>
            {/* the cause of waiting — the whole breakdown, each cause leads to a card */}
            {/* the line — only if there is at least one share (the queue could be entirely before the warm-up) */}
            {m.waitCause !== undefined && Object.values(m.waitCause).some((v) => v > 0) && (
              <tr data-row="wait-cause"><td>ждут, потому что</td><td>
                {(Object.entries(m.waitCause) as Array<[keyof typeof WAIT_CAUSE_LABEL, number]>)
                  .filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
                  .map(([k, v], i) => <span key={k}>{i > 0 && ' · '}<RefLink id={REF_LINK.waitCause}>{WAIT_CAUSE_LABEL[k]}</RefLink> {v < 0.005 ? '<1' : Math.round(v * 100)}%</span>)}
              </td></tr>
            )}
          </tbody></table>
        )}
      <div className="note muted">Красная зона: ρ ≥ {rhoRed} или узкое место; внимание: ρ ≥ {rhoWarn} (пороги — инструменты слоя).</div>
    </>
  );
}

const FIN_FIELDS: Array<{ id: 'unitCost' | 'delayCostRate' | 'failureCost' | 'approvalLimit'; label: string; unit: string }> = [
  { id: 'unitCost', label: 'Цена единицы', unit: 'за визит' },
  { id: 'delayCostRate', label: 'Цена задержки', unit: 'за заявку в очереди в ед. времени' },
  { id: 'failureCost', label: 'Цена сбоя', unit: 'за потерянную заявку' },
  { id: 'approvalLimit', label: 'Лимит одобрения', unit: 'деньги; пусто — не задан' },
];

export function FinanceSectionView({ input, nodeId, onField }: {
  input: LayerInput;
  nodeId: string;
  onField: (field: string, value: number | boolean | undefined) => void;
}): JSX.Element {
  const f = financeFieldsFor(input, nodeId);
  const delay = nodeDelayCost(input, nodeId);
  const fail = nodeFailureCost(input, nodeId);
  return (
    <>
      <ZoneLine zone={layerById('finance')!.zone(input, nodeId)} />
      {FIN_FIELDS.map((fd) => {
        const inherited = fd.id !== 'approvalLimit' && f.inherited[fd.id];
        // a value from a bound variable is not edited here (the edit would go into an overridden field)
        const fromVar = fd.id !== 'approvalLimit' && input.bound?.finance[nodeId]?.[fd.id] !== undefined;
        const value = fd.id === 'approvalLimit' ? f.approvalLimit ?? undefined : inherited ? undefined : f[fd.id];
        return (
          <label className="layer-sec__field" key={fd.id}>
            <span>{fd.label}<span className="field__unit">{fromVar ? 'из переменной (правится в паспорте/вводе)' : fd.unit}</span></span>
            <NumInput
              value={value}
              placeholder={inherited ? (input.noPrices === true ? 'не задана' : `${f[fd.id as 'unitCost']} (сеть)`) : undefined}
              width={110}
              disabled={fromVar}
              onCommit={(v) => onField(fd.id, v)}
            />
          </label>
        );
      })}
      <label className="layer-sec__field">
        <span>Разделение обязанностей (SoD)<span className="field__unit">исполнитель ≠ утверждающий</span></span>
        {/* three states: "no" is also an answer, and it differs from "not set" */}
        <select
          value={f.sod === null ? '' : f.sod ? 'yes' : 'no'}
          onChange={(e) => onField('sod', e.target.value === '' ? undefined : e.target.value === 'yes')}
        >
          <option value="">не задано</option>
          <option value="yes">да</option>
          <option value="no">нет</option>
        </select>
      </label>
      {input.noPrices === true ? (
        // without set prices — not the trainer's training sums but a hint where to set your own
        <div className="note muted">Цены не заданы: впиши цену этого шага выше или общие цены сети («💰 Цены сети» на вкладке «Деньги»).</div>
      ) : (
        <div className="note muted">
          Пустое поле цены — берётся цена сети (вкладка «Деньги»).
          {/* the model currency label (`costs.currency`), the numbers are the same */}
          {delay !== null && <> Цена задержки узла сейчас: <b className="num">{money(delay, input.net.costs?.currency)}</b> в ед. времени.</>}
          {fail !== null && fail > 0 && <> Потери: <b className="num">{money(fail, input.net.costs?.currency)}</b>.</>}
        </div>
      )}
    </>
  );
}

export function LayerSectionsView({ input, nodeId, active, layersOn, onField, hideSoon = false }: {
  input: LayerInput;
  nodeId: string;
  /** this layer's section is expanded; null — none (a tab without a layer) */
  active: LayerId | null;
  layersOn: Record<LayerId, boolean>;
  onField: (layer: LayerId, field: string, value: number | boolean | undefined) => void;
  /** sections of "coming soon" layers are not shown in the compact inspector */
  hideSoon?: boolean;
}): JSX.Element {
  return (
    <div className="layer-secs">
      {LAYERS.filter((def) => !(hideSoon && def.status === 'soon')).map((def) => {
        const soon = def.status === 'soon';
        return (
          <details key={`${def.id}:${active ?? '-'}`} className="panel layer-sec" open={def.id === active} data-layer={def.id}
            style={{ borderLeftColor: def.color }}>
            <summary>
              <b>{def.name}</b>
              {soon && <span className="layer-card__soon"> скоро</span>}
              {!hideSoon && !soon && !layersOn[def.id] && <span className="muted"> · выключен на холсте</span>}
              {!soon && <SectionPeek input={input} nodeId={nodeId} layer={def.id} />}
            </summary>
            {def.id === 'flow' && <FlowSectionView input={input} nodeId={nodeId} />}
            {def.id === 'finance' && <FinanceSectionView input={input} nodeId={nodeId} onField={(f, v) => onField('finance', f, v)} />}
            {def.id === 'cyber' && <CyberSectionView input={input} nodeId={nodeId} />}
            {soon && <div className="note muted">Слой появится в следующих фазах (план docs/plans/designer-layers.md).</div>}
          </details>
        );
      })}
    </div>
  );
}

/**
 * A collapsed section is not an empty heading but the zone dot and the main line of the lens
 * (the same as the node shows on the canvas in this lens).
 */
export function SectionPeek({ input, nodeId, layer }: { input: LayerInput; nodeId: string; layer: LayerId }): JSX.Element | null {
  const v = lensView(input, nodeId, layer);
  const first = v.lines[0];
  if (first === undefined) return null;
  return (
    <span className="layer-sec__peek" data-zone={v.accent}>
      <i className="lensdot" style={{ background: ZONE_COLOR[v.accent] }} aria-hidden="true" />
      {first.label}: <b>{first.value}</b>
    </span>
  );
}

/**
 * Provenance of a node's numbers — the mark "measured / conditional / from an interview", the source and the range.
 * A mark is a description: the run is not reset on edit; ranges go into the sweep (`ops run --sweep`).
 */
const STALE_PICK = '__stale';

/** A number's mark for the editor: tag, confidence and the reason "edited after measurement". */
export interface MarkOrigin { tag: ParamTag | undefined; confidence?: Confidence; staleNote?: string }

/** The mark and reason of numbers for the editor — from `originOf` (pure, checkable without the store). */
export function originsFor(net: SandboxNet, paths: readonly string[]): Record<string, MarkOrigin> {
  return Object.fromEntries(paths.map((p) => {
    const o = originOf(net, p);
    return [p, { tag: o.tag, confidence: o.confidence, ...(o.staleNote !== undefined ? { staleNote: o.staleNote } : {}) }];
  }));
}

/**
 * Sources of a number — kind (where from), role (who, not a surname), date, note.
 * Two sources of different kinds from different roles mean "confirmed" (the variable passport rule; one role — one person). A "journal" source is not set by hand — import writes it;
 * it shows as the "measured" mark. An unfit source (no role and no note, looks like a key) — the reason is under the fields,
 * the typed text stays so that it can be corrected.
 */
export function MarkSources({ path, label, mark, onMark, confidence, stale = false }: {
  path: string;
  label: string;
  mark: ParamMark;
  onMark: (path: string, mark: ParamMark | undefined) => void;
  /** confidence of the number as `originOf` sees it */
  confidence?: Confidence | undefined;
  /** the number was edited after measurement: "decided" about the earlier number no longer applies — set the mark again first */
  stale?: boolean;
}): JSX.Element {
  const [kind, setKind] = useState<SourceKind>('interview');
  const [role, setRole] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const hand = (mark.sources ?? []).map((s, i) => ({ s, i })).filter(({ s }) => s.kind !== 'log');
  const add = (): void => {
    try {
      onMark(path, addSource(mark, { kind, role, date, note }));
      setRole(''); setDate(''); setNote(''); setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  // "decided" is set by a person — it is cleared by editing the number (`originOf`, `retagMark`) and by the checkbox here
  const decide = (on: boolean): void => onMark(path, withDecided(mark, on));
  return (
    <div className="param-marks__sources" data-sources={path}>
      {confidence !== undefined && (
        <span className="param-marks__conf" data-confidence={confidence}>
          уверенность: <b>{CONFIDENCE_LABEL[confidence]}</b>{' '}
          <label title={stale ? 'число правлено после замера — сначала выбери метку заново' : 'число принято человеком как есть, хотя источников мало'}>
            <input type="checkbox" aria-label={`решено: ${label}`} checked={mark.decided === true && !stale} disabled={stale}
              onChange={(e) => decide(e.target.checked)} /> решено
          </label>
        </span>
      )}
      {hand.map(({ s, i }) => {
        const text = [SOURCE_KIND_LABEL[s.kind], s.role, s.date, s.note].filter((x) => x !== undefined && x !== '').join(' · ');
        return (
          <span key={i} className="param-marks__chip" data-source-kind={s.kind}>
            {text}
            <button type="button" aria-label={`убрать источник: ${label} — ${text}`} onClick={() => onMark(path, removeSource(mark, i))}>✕</button>
          </span>
        );
      })}
      <span className="param-marks__add">
        <select aria-label={`вид источника: ${label}`} value={kind} onChange={(e) => { setKind(e.target.value as SourceKind); setErr(null); }}>
          {HAND_KINDS.map((k) => <option key={k} value={k}>{SOURCE_KIND_LABEL[k]}</option>)}
        </select>
        <input aria-label={`роль: ${label}`} placeholder="роль (не фамилия)" maxLength={200} value={role} onChange={(e) => { setRole(e.target.value); setErr(null); }} />
        <input type="date" aria-label={`дата: ${label}`} value={date} onChange={(e) => { setDate(e.target.value); setErr(null); }} />
        <input aria-label={`заметка: ${label}`} placeholder="откуда / что именно" maxLength={200} value={note} onChange={(e) => { setNote(e.target.value); setErr(null); }} />
        <button type="button" aria-label={`добавить источник: ${label}`} onClick={add}>+ источник</button>
      </span>
      {err !== null && <div className="mech__err" role="alert">⛔ {err}</div>}
    </div>
  );
}

export function ParamMarksEditorView({ nodeId, values, marks, origins, onMark, onRetag }: {
  nodeId: string;
  values: Record<string, number>;
  marks: Record<string, ParamMark>;
  /** the mark and reason as `originOf` sees them (a corrected "measured" is "conditional", with a reason) */
  origins: Record<string, MarkOrigin>;
  onMark: (path: string, mark: ParamMark | undefined) => void;
  /** mark selection goes through `retagMark` (the old measured number and the journal do not stick to the new number) */
  onRetag: (path: string, tag: ParamTag | undefined) => void;
}): JSX.Element {
  const fin = (s: string): number | undefined => (s.trim() === '' || !Number.isFinite(Number(s.replace(',', '.'))) ? undefined : Number(s.replace(',', '.')));
  const tags = Object.keys(marks).map((p) => origins[p]?.tag ?? marks[p]!.tag);
  const gaps = tags.filter((t) => t === 'gap').length;
  return (
    <details className="panel dsec" data-sec="param-marks">
      <summary><b>Происхождение чисел</b> <span className="muted">{tags.length - gaps} из {STATION_FIELDS.length} названо{gaps > 0 ? ` · ${gaps} не задано` : ''}</span></summary>
      <div className="param-marks">
        {STATION_FIELDS.map((f) => {
          const path = `${nodeId}.${f}`;
          const m = marks[path];
          const tag = m === undefined ? undefined : origins[path]?.tag ?? m.tag;
          const stale = m === undefined ? undefined : origins[path]?.staleNote;
          return (
            <div key={f} className="param-marks__row" data-path={path} data-tag={tag ?? 'none'}>
              <span className="param-marks__name">{FIELD_LABEL[f]} <b>{values[f]}</b></span>
              {/* a corrected "measured" number is shown as "conditional", but choosing "conditional" (the same option) was
                  impossible — onChange did not fire. A hint option: any choice is a new claim about the number */}
              <select value={stale !== undefined ? STALE_PICK : tag ?? ''} aria-label={`метка: ${FIELD_LABEL[f]}`}
                onChange={(e) => onRetag(path, e.target.value === '' ? undefined : e.target.value as ParamTag)}>
                {stale !== undefined && <option value={STALE_PICK} disabled>условно — правлено после замера, выбери метку</option>}
                <option value="">— не помечено</option>
                {PARAM_TAGS.map((t) => <option key={t} value={t}>{TAG_LABEL[t]}</option>)}
              </select>
              {m !== undefined && (
                <span className="param-marks__range">
                  <input aria-label={`мин: ${FIELD_LABEL[f]}`} placeholder="мин" defaultValue={m.lo ?? ''} key={`lo${m.lo ?? ''}`}
                    onBlur={(e) => { const lo = fin(e.target.value); const { lo: _o, ...rest } = m; onMark(path, lo === undefined ? rest : { ...rest, lo }); }} />
                  –
                  <input aria-label={`макс: ${FIELD_LABEL[f]}`} placeholder="макс" defaultValue={m.hi ?? ''} key={`hi${m.hi ?? ''}`}
                    onBlur={(e) => { const hi = fin(e.target.value); const { hi: _o, ...rest } = m; onMark(path, hi === undefined ? rest : { ...rest, hi }); }} />
                  {/* an old source text without a kind is visible and editable until it is moved into the sources
                      below; new text is not written here — text has no kind and does not count towards confidence */}
                  {m.source !== undefined && (
                    <input className="param-marks__src" aria-label={`источник: ${FIELD_LABEL[f]}`} placeholder="кто / откуда, когда" maxLength={200}
                      title="текст без вида источника — перенеси в источник ниже (вид, роль, дата) и сотри здесь"
                      defaultValue={m.source} key={`src${m.source}`}
                      onBlur={(e) => { const src = e.target.value.trim(); if (src === (m.source ?? '')) return; const { source: _o, ...rest } = m; onMark(path, src === '' ? rest : { ...rest, source: src }); }} />
                  )}
                </span>
              )}
              {/* key — what was typed in the form does not move to another step; "not set" has no sources:
                  an entered number removes the placeholder together with its sources (`dropGaps`) — the mark first */}
              {m !== undefined && tag !== 'gap' && <MarkSources key={path} path={path} label={FIELD_LABEL[f]} mark={m} onMark={onMark} confidence={origins[path]?.confidence} stale={stale !== undefined} />}
              {m !== undefined && tag === 'gap' && <div className="note muted" data-note="gap-sources">источник — после выбора метки</div>}
              {stale !== undefined && <div className="note muted" data-note="stale">⚠ {stale} — выбери метку заново, если число проверено</div>}
            </div>
          );
        })}
      </div>
      <div className="note muted hint">«Не задано» — число стоит, чтобы модель считалась, но его никто не называл; снимется, когда впишешь своё (если твоё число совпало с заглушкой — выбери метку сам). Вилка «мин–макс» идёт в «Что сильнее всего влияет» — плечи до краёв вилки.</div>
    </details>
  );
}

export function ParamMarksEditor({ nodeId }: { nodeId: string }): JSX.Element | null {
  const st = useSandboxStore((s) => s.net.stations.find((x) => x.id === nodeId));
  const net = useSandboxStore((s) => s.net);
  const params = net.params;
  const setParamMark = useSandboxStore((s) => s.setParamMark);
  const retagParamMark = useSandboxStore((s) => s.retagParamMark);
  const enter = useSandboxStore((s) => s.enterParamNumber);
  if (st === undefined) return null;
  const marks = Object.fromEntries(Object.entries(params ?? {}).filter(([p]) => p.startsWith(`${nodeId}.`)));
  // entering a number in one action — above the provenance breakdown; key — the typed input does not move to another step
  return <><EnterNumberForm key={nodeId} fields={stationEnterFields(net, nodeId)} onEnter={enter} /><ParamMarksEditorView nodeId={nodeId} values={{ serviceMean: st.serviceMean, serviceCv: st.serviceCv, servers: st.servers }} marks={marks} origins={originsFor(net, Object.keys(marks))} onMark={setParamMark} onRetag={retagParamMark} /></>;
}

/**
 * One node can have a different set of layers — an option in the node settings.
 * A cleared checkbox — the node is not visible in this layer's lens (and gives no dot there); in the summary it is always visible.
 */
export function NodeLayersEditorView({ layers, onToggle }: {
  layers: Array<{ id: LayerId; name: string; color: string; on: boolean }>;
  onToggle: (layer: LayerId, on: boolean) => void;
}): JSX.Element {
  return (
    <details className="panel dsec" data-sec="node-layers" open>
      <summary><b>Слои узла</b> <span className="muted">{layers.filter((l) => l.on).length} из {layers.length}</span></summary>
      <div className="node-layers">
        {layers.map((l) => (
          <label key={l.id} className="node-layers__item" style={{ borderLeftColor: l.color }}>
            <input type="checkbox" checked={l.on} disabled={l.id === 'flow'} onChange={(e) => onToggle(l.id, e.target.checked)} />
            {l.name}{l.id === 'flow' && <span className="muted"> · мастер</span>}
          </label>
        ))}
      </div>
      <div className="note muted hint">«Поток» — мастер-слой: физический процесс, в нём все шаги. Снятый слой: в его линзе узел скрыт, связи идут перемычкой «через N». Узел только для одного слоя — «◇ Боковой узел» в линзе слоя.</div>
    </details>
  );
}

export function NodeLayersEditor({ nodeId }: { nodeId: string }): JSX.Element {
  const values = useSandboxStore((s) => s.layerValues);
  const systemId = useSandboxStore((s) => s.systemId);
  const setLayerField = useSandboxStore((s) => s.setLayerField);
  const layers = LAYERS.filter((l) => l.status === 'active')
    // the name — as on the layer tab (which may differ from the registry name): one layer — one name
    .map((l) => ({ id: l.id, name: layerTitle(l.id, l.name), color: l.color, on: inLayer(values, systemId, nodeId, l.id) }));
  // in the layer — the field is removed (the default is "in the layer"), out of the layer — false
  return <NodeLayersEditorView layers={layers} onToggle={(layer, on) => setLayerField('lenses', nodeId, layer, on ? undefined : false)} />;
}

export function LayerSections({ nodeId, active, hideSoon = false }: { nodeId: string; active?: LayerId | null; hideSoon?: boolean }): JSX.Element {
  const input = useLayerInput();
  const storeActive = useSandboxStore((s) => s.activeLayer);
  const layersOn = useSandboxStore((s) => s.layersOn);
  const setLayerField = useSandboxStore((s) => s.setLayerField);
  return <LayerSectionsView input={input} nodeId={nodeId} active={active === undefined ? storeActive : active} layersOn={layersOn} hideSoon={hideSoon} onField={(layer, f, v) => setLayerField(layer, nodeId, f, v)} />;
}

/* ── tools of the active layer ────────────────────────────────────────── */

export const LAYER_TOOL_LABEL: Partial<Record<LayerId, string>> = {
  flow: '🌊 Пороги потока',
  finance: '💰 Цены сети',
  cyber: '🛡 Карта, анкета, FAIR',
};

export function FlowToolsView({ rhoRed, rhoWarn, keyNodeMinRed, onChange }: {
  rhoRed: number; rhoWarn: number; keyNodeMinRed: number;
  onChange: (patch: { rhoRed?: number; rhoWarn?: number; keyNodeMinRed?: number }) => void;
}): JSX.Element {
  return (
    <div className="panel">
      <h3>Пороги слоя «Поток»</h3>
      <label className="layer-sec__field"><span>Красная зона: ρ ≥</span>
        <NumInput value={rhoRed} onCommit={(v) => v !== undefined && v > 0 && onChange({ rhoRed: v })} /></label>
      <label className="layer-sec__field"><span>Внимание: ρ ≥</span>
        <NumInput value={rhoWarn} onCommit={(v) => v !== undefined && v > 0 && onChange({ rhoWarn: v })} /></label>
      <label className="layer-sec__field"><span>«Все слои»: ключевой узел, если в красной ≥ N слоёв</span>
        <NumInput int value={keyNodeMinRed} onCommit={(v) => v !== undefined && v >= 1 && onChange({ keyNodeMinRed: v })} /></label>
      <div className="note muted">N не больше числа включённых слоёв — иначе ключевых узлов не бывает.</div>
    </div>
  );
}

/** Editing one threshold does not lose the other: the patch is built from the current config. */
export function flowConfigPatch(
  cfg: LayersConfig,
  p: { rhoRed?: number; rhoWarn?: number; keyNodeMinRed?: number },
): Partial<LayersConfig> {
  return {
    ...(p.keyNodeMinRed !== undefined ? { keyNodeMinRed: p.keyNodeMinRed } : {}),
    flow: { rhoRed: p.rhoRed ?? cfg.flow.rhoRed, rhoWarn: p.rhoWarn ?? cfg.flow.rhoWarn },
  };
}

export function LayerTools({ layer }: { layer: LayerId }): JSX.Element | null {
  const cfg = useSandboxStore((s) => s.layersConfig);
  const setLayersConfig = useSandboxStore((s) => s.setLayersConfig);
  if (layer === 'cyber') return <CyberTools />;
  if (layer === 'flow') {
    return (
      <FlowToolsView
        rhoRed={cfg.flow.rhoRed}
        rhoWarn={cfg.flow.rhoWarn}
        keyNodeMinRed={cfg.keyNodeMinRed}
        onChange={(p) => setLayersConfig(flowConfigPatch(cfg, p))}
      />
    );
  }
  if (layer === 'finance') {
    return (
      <div className="designer-tray__cols">
        <div>
          <EconomicsPanel />
        </div>
        <div className="panel">
          <h3>Порог слоя «Финансы»</h3>
          <label className="layer-sec__field"><span>Красная зона: верхние доли узлов по цене задержки или сбоя</span>
            <NumInput value={cfg.finance.topShare} onCommit={(v) => v !== undefined && v > 0 && v <= 1 && setLayersConfig({ finance: { topShare: v } })} /></label>
        </div>
      </div>
    );
  }
  return null;
}
