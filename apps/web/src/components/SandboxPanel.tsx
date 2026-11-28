/**
 * The sandbox ("constructor"): free network building — adding/removing nodes,
 * micromanagement of every field of every node, a DES run + an analytic overlay.
 * Reuses the GraphCanvas/StationNode patterns (React Flow, layered layout).
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { backEdgeKeys } from '../logic/loops.js';
import { ReactFlowProvider, Handle, Position, type Node, type Edge, type NodeProps } from '@xyflow/react';
import { useSandboxStore, STATION_TAIL_MIN, sameLeverRun, type LeverRun, type SandboxStationResult, type SandboxRunResult } from '../sandbox-store.js';
import type { LeverCard } from '../logic/lever-card.js';
import { reportLeversSection, REPORT_NO_LEVERS } from '../logic/report-levers.js';
import { useStore } from '../store.js';
import { coldLoadAllowed } from '../logic/cold-entry.js';
import {
  sourceRoute, fmtMetric, sandboxLayoutPositions, toNetworkCfg, SANDBOX_SINK, SANDBOX_SRC, SANDBOX_DLQ, SANDBOX_PRESETS,
  poolFrame, shiftShare, classFrame, classConservationOfMeasured, overlayCaveats, conservationVerdict,
  analyticReferences, rhoVerdict,
  zeroServedReason,
  type SandboxNet, type SandboxEdge, type SandboxRetry, type SandboxStation, type SandboxClass, type XY,
  type BusinessInfo,
  type DistShape,
  MAX_SERVERS, QUEUE_UNTIL_SHIFT_MAX,
} from '../logic/sandbox.js';
import {
  BUSINESS_TEXT_FIELDS, BUSINESS_FIELD_LABEL, nodeReadiness,
  type BusinessTextField, type BusinessPatch, type NodeReadiness,
} from '../logic/business-info.js';
import {
  buildGpiPatch, gpiExportWarnings, mergeGpiBuilds, mergeSummary, readGpiBuilds, readGpiDomainsReport, branchesFor,
  tenantHasNoMap, GPI_BRANCHES, type GpiPatch, type GpiDomain,
} from '../logic/export-gpi.js';
import { redactSecrets } from '../logic/secrets.js';
import {
  buildGpiMetrics, metricsBlockReason, parseCalibrationField, provenanceLine, GPI_METRIC_UNITS, GPI_SLOT_LABEL, GPI_HOURS_PER_MONTH_HINT,
  type GpiCalibration, type GpiMetricsPayload, type GpiMetricsSlot,
} from '../logic/gpi-metrics.js';
import { CHALLENGES, CHALLENGE_TH_MIN, type SandboxChallenge } from '../logic/sandbox-challenges.js';
import { challengeGate, type ChallengeGate } from '../logic/challenge-gate.js';
import { runExportFiles, EXPORT_ROWS_HARD_LIMIT, tooHeavyForExport } from '../logic/export-run.js';
import { triggerDownload } from '../logic/download.js';
import { SANDBOX_P95_NOTE, sloVerdict } from '../logic/dist-view.js';
import { hottestOfFrame, playbackDisclaimer, HEAT_LEGEND } from '../logic/heatmap.js';
import { buildCvReport, cvVerdict, type CvReport } from '../logic/cv-compare.js';
import { staleWindowNote, type RunWindow } from '../logic/window-freshness.js';
import { evaluateEconomics, costBreakdown, specWarnings, degradationWarning, trainingPricesNote, lossesText, moneyIn, currencyOf } from '../logic/economics.js';
import { rhoColor } from './StationNode.js';
import { NetworkCanvas, IONode } from './NetworkCanvas.js';
import { DecisionPanel } from './DecisionPanel.js';
import { DistributionPanel } from './DistributionPanel.js';
import { ExperimentPanel } from './ExperimentPanel.js';
import { Why } from './Why.js';
import { Panel } from './Panel.js';
import { ScenarioCompare } from './ScenarioCompare.js';
import { RunLengthPanel } from './RunLengthPanel.js';
import { SensitivityPanel } from './SensitivityPanel.js';
import { SourceProfile } from './SourceProfile.js';
import { TaskBoundsBar } from './TaskBoundsBar.js';
import { AssemblyPanel } from './AssemblyPanel.js';
import { BalancePanel } from './BalancePanel.js';
import { TaskDock, TaskVerdictPanel } from './TaskDock.js';
import { nodeHeat, HeatMark, QueueBar, NodeMetrics } from './NodeVisuals.js';
import { TransientTool } from './TransientPanel.js';
import { NodesPanel } from './sandbox-tools.js';
import { useNetEditLocked, lockAttrs, NET_EDIT_LOCK_TITLE } from './sandbox-tools.js';
import { HIDDEN } from '../logic/profiles.js';
import { numInputStep } from '../logic/num-input.js';
import { HistoryView } from './designer/HistoryPanel.js';
import { SourceMarksEditor } from './designer/source-marks-ui.js';
import { nodeTitle, type ApprovalSummary } from '../logic/approval.js';
import type { MeetingSummary } from '../logic/meeting.js';
import { anonymizer, netAnonymizer, onePagerHtml, onePagerMarkdown, onePagerSections, type OnePagerInput, type OnePagerSection } from '../logic/onepager.js';
import { onePagerFromRun } from '../logic/onepager-run.js';
import { departmentSections, departmentsAndMotivation, isHypothesisLine, labelsSection, modelRobustnessOf, reportLabelsFor, reportWho, robustBasis, ROBUST_METRIC, ROBUST_SHIFT_PCT } from '../logic/report-sections.js';
import { robustnessLines } from '../logic/robustness.js';
import { MotivationEditor } from './MotivationEditor.js';
import { OrgPanel, OrgStationBadge } from './OrgPanel.js';
import { useOrgStore, orgKey } from '../org-store.js';
import { useReportStore, ensureReportSaved, reportCalcFor, reportKey, type ReportExtras } from '../report-store.js';
import { BUSINESS_TEMPLATES, templateHint } from '../logic/business-templates.js';

/* ── numeric input that keeps fractional typing (value is a string while editing) ── */

export function NumInput({ value, onCommit, width = 72, int = false, placeholder, disabled = false }: {
  value: number | undefined;
  onCommit: (v: number | undefined) => void;
  width?: number;
  int?: boolean;
  placeholder?: string;
  disabled?: boolean;
}): JSX.Element {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  const [focused, setFocused] = useState(false);
  // disabled in the STOP phase — the reason is on the field itself (as on buttons, `lockAttrs`), not only in a line above the panel
  const netLocked = useNetEditLocked();
  // invalid text restores the value from before the edit and says why
  const [bad, setBad] = useState<string | null>(null);
  const atFocus = useRef<number | undefined>(value);
  // what has already gone to the model during this edit: a revert is sent only if a prefix managed to go
  const sent = useRef<number | undefined>(value);
  useEffect(() => {
    if (!focused) { setText(value === undefined ? '' : String(value)); setBad(null); }
  }, [value, focused]);
  const input = (
    <input
      /* a phone used to open QWERTY: the field is numeric, so the keyboard is numeric too */
      inputMode={int ? 'numeric' : 'decimal'}
      style={{ width, font: 'inherit', padding: '2px 6px', border: `1px solid ${bad === null ? 'var(--line-strong)' : 'var(--warn-line)'}`, borderRadius: 6 }}
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      aria-invalid={bad !== null}
      title={bad ?? (disabled && netLocked ? NET_EDIT_LOCK_TITLE : undefined)}
      onFocus={() => { atFocus.current = value; sent.current = value; setFocused(true); }}
      onBlur={() => setFocused(false)}
      onChange={(ev) => {
        const t = ev.target.value;
        setText(t);
        const step = numInputStep(t, int, atFocus.current);
        setBad(step.bad);
        // valid input — on every keystroke; a refusal — only a rollback of the prefix already sent
        if (step.bad === null || !Object.is(sent.current, step.commit)) {
          sent.current = step.commit;
          onCommit(step.commit);
        }
      }}
    />
  );
  if (bad === null) return input;
  return <span className="num-input--bad">{input}<span className="t-warn" role="alert" style={{ fontSize: 'var(--t-note)', marginLeft: 4 }}>{bad}</span></span>;
}

/* ── retry policy on an edge (attempts + pause + dead-letter queue) ── */

function RetryEditor({ stationId, index, edge, setEdge, locked = false }: {
  stationId: string;
  index: number;
  edge: SandboxEdge;
  setEdge: (id: string, index: number, patch: Partial<SandboxEdge>) => void;
  /** STOP phase — `setEdge` rejects the edit, the fields are disabled */
  locked?: boolean;
}): JSX.Element {
  const retry = edge.retry!;
  const b = retry.backoff;
  const patch = (r: SandboxRetry): void => setEdge(stationId, index, { retry: r });
  return (
    <div style={{ margin: '4px 0 6px', padding: '6px 8px', background: 'var(--accent-wash)', border: '1px solid var(--line)', borderRadius: 6, fontSize: 'var(--t-note)' }}>
      <div className="row" style={{ gap: 6 }}>
        <span style={{ width: 96 }}>🔁 → {edge.to}</span>
        <span className="muted">попыток</span>
        <NumInput int width={46} disabled={locked} value={retry.maxAttempts} onCommit={(v) => v !== undefined && patch({ ...retry, maxAttempts: v })} />
        <span className="muted">пауза</span>
        <select
          {...lockAttrs(locked)}
          style={{ font: 'inherit' }}
          value={b?.kind ?? 'none'}
          onChange={(ev) => {
            const k = ev.target.value;
            if (k === 'none') patch({ maxAttempts: retry.maxAttempts });
            else if (k === 'const') patch({ maxAttempts: retry.maxAttempts, backoff: { kind: 'const', delay: 1 } });
            else patch({ maxAttempts: retry.maxAttempts, backoff: { kind: 'expo', base: 1, factor: 2, cap: 16, jitter: 'full' } });
          }}
        >
          <option value="none">нет</option>
          <option value="const">фикс.</option>
          <option value="expo">экспон.</option>
        </select>
        {b?.kind === 'const' && (
          <NumInput width={56} disabled={locked} value={b.delay} onCommit={(v) => v !== undefined && patch({ ...retry, backoff: { kind: 'const', delay: v } })} />
        )}
        {b?.kind === 'expo' && (
          <>
            <span className="muted">база</span>
            <NumInput width={48} disabled={locked} value={b.base} onCommit={(v) => v !== undefined && patch({ ...retry, backoff: { ...b, base: v } })} />
            <span className="muted">потолок</span>
            <NumInput width={48} disabled={locked} value={b.cap} placeholder="∞" onCommit={(v) => patch({ ...retry, backoff: { ...b, ...(v === undefined ? {} : { cap: v }) } })} />
            <label className="muted" style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
              <input
                type="checkbox"
                {...lockAttrs(locked)}
                checked={b.jitter === 'full'}
                onChange={(ev) => patch({ ...retry, backoff: { ...b, jitter: ev.target.checked ? 'full' : 'none' } })}
              />
              джиттер
            </label>
          </>
        )}
      </div>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 3 }}>
        {b === undefined
          ? '⚠ без паузы все попытки сгорают в один момент — при отказе «занято» повтор бесполезен'
          : b.kind === 'expo' && b.jitter !== 'full'
            ? '⚠ без джиттера клиенты возвращаются синхронными волнами (Brooker, AWS)'
            : 'исчерпал попытки → в DLQ: заявка видна, а не потеряна молча'}
      </div>
    </div>
  );
}

/* ── unit economics — the SLO as money, not as a gate ── */

export function EconomicsPanel(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const spec = useSandboxStore((s) => s.economics);
  // one currency — that of the network's price tables
  const cur = currencyOf(net);
  const setEconomics = useSandboxStore((s) => s.setEconomics);
  const curve = useSandboxStore((s) => s.curve);
  const curveRunning = useSandboxStore((s) => s.curveRunning);
  const buildCurve = useSandboxStore((s) => s.buildCurve);
  const selectedId = useSandboxStore((s) => s.selectedId);
  // in the STOP phase the store does not accept prices (they live in `net.costs`) — the fields are disabled and labelled, not silently dead
  const locked = useNetEditLocked();

  if (!result) return null;
  // payroll by shifts — over this run's window [warm-up, warm-up + window]
  const warmup = useSandboxStore.getState().warmup;
  const e = evaluateEconomics(net, result.reps, spec, warmup);
  const parts = costBreakdown(e);
  const target = selectedId !== null && selectedId !== SANDBOX_SRC ? selectedId : net.stations[0]?.id;
  // prices may by themselves reward refusals — that must be said, not hidden
  /*
   * THE ECONOMICS USED TO JUDGE BY ANOTHER p95 THAN THE DISTRIBUTION PANEL.
   * It used `result.leadP95` — the mean of quantiles over replications — while the
   * SLO verdict on screen uses the QUANTILE OF THE POOLED SAMPLE. Measured gap on
   * a bimodal scene: 7.7701 versus 7.4493 (4.31 %), and at a threshold of 7.6097
   * the two numbers gave OPPOSITE verdicts. Now the pooled one is used — the
   * reasoning is in `SANDBOX_P95_NOTE` (the bound and the share must come from
   * one sample).
   */
  const p95Pool = result.leadDist.p95;
  const warnings = specWarnings(spec, {
    meanLeadTime: result.leadP50,
    tailLeadTime: p95Pool, // the system pays with the tail, not the median
    anyMeetsSlo: curve === null ? p95Pool <= spec.sloLeadTime : curve.points.some((p) => p.meetsSlo),
  });
  const degradation = curve ? degradationWarning(curve) : null;
  return (
    <div className="panel">
      <h3>💰 Экономика прогона</h3>
      {/* training prices — stated right here (the panel lives both in the money tab and in the network prices) */}
      {trainingPricesNote(spec) !== null && <div className="callout callout--warn" role="note">⚠ {trainingPricesNote(spec)}</div>}
      {locked && <div className="note t-warn" data-net-edit-lock="" style={{ marginTop: 4 }}>🔒 Цены: {NET_EDIT_LOCK_TITLE}</div>}
      <div className="row" style={{ flexWrap: 'wrap', gap: 6, fontSize: 'var(--t-note)' }}>
        <span className="muted">{cur}/сервер·вр.</span>
        <NumInput width={54} disabled={curveRunning || locked} value={spec.costPerServer} onCommit={(v) => v !== undefined && setEconomics({ costPerServer: v })} />
        <span className="muted">{cur}/заявка·вр.</span>
        <NumInput width={54} disabled={curveRunning || locked} value={spec.costOfDelayPerUnitTime} onCommit={(v) => v !== undefined && setEconomics({ costOfDelayPerUnitTime: v })} />
        <span className="muted">{cur} выручка/шт</span>
        <NumInput width={54} disabled={curveRunning || locked} value={spec.revenuePerUnit} onCommit={(v) => v !== undefined && setEconomics({ revenuePerUnit: v })} />
        <span className="muted">{cur} штраф SLA</span>
        <NumInput width={54} disabled={curveRunning || locked} value={spec.slaBreachPenalty} onCommit={(v) => v !== undefined && setEconomics({ slaBreachPenalty: v })} />
        <span className="muted">обещание ≤</span>
        <NumInput width={48} disabled={curveRunning || locked} value={spec.sloLeadTime} onCommit={(v) => v !== undefined && setEconomics({ sloLeadTime: v })} />
        {/* these two prices used to be charged invisibly — they were not in the panel at all */}
        <span className="muted">{cur}/слот·вр.</span>
        <NumInput width={48} disabled={curveRunning || locked} value={spec.costPerBufferSlot} onCommit={(v) => v !== undefined && setEconomics({ costPerBufferSlot: v })} />
        <span className="muted">{cur} визит</span>
        <NumInput width={48} disabled={curveRunning || locked} value={spec.costPerVisit} onCommit={(v) => v !== undefined && setEconomics({ costPerVisit: v })} />
        <span className="muted">{cur} потеря</span>
        <NumInput width={48} disabled={curveRunning || locked} value={spec.lostPenalty} onCommit={(v) => v !== undefined && setEconomics({ lostPenalty: v })} />
      </div>

      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 6 }}>
        <tbody>
          {parts.map((p) => (
            <tr key={p.label}>
              <td className="muted">{p.label}</td>
              <td style={{ textAlign: 'right' }}>{moneyIn(p.value, cur)}</td>
              <td style={{ width: '45%' }}>
                <div style={{ height: 8, background: 'var(--surface-sunken)', borderRadius: 3 }}>
                  <div style={{ width: `${Math.round(p.share * 100)}%`, height: '100%', background: 'var(--accent-line)', borderRadius: 3 }} />
                </div>
              </td>
              <td className="muted" style={{ width: 40, textAlign: 'right' }}>{(p.share * 100).toFixed(0)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
        затраты <b>{moneyIn(e.totalCost, cur)}</b> · выручка <b>{moneyIn(e.revenue, cur)}</b> ·{' '}
        прибыль <b style={{ color: e.profit >= 0 ? 'var(--good-text)' : 'var(--crit-text)' }}>{moneyIn(e.profit, cur)}</b>
      </div>
      {/* one losses line — the same as in the report (losses.ts → lossesText) */}
      {(e.losses.total > 0 || e.lost > 0) && (
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>{lossesText(e.losses, e.lost)}</div>
      )}
      {spec.slaBreachPenalty > 0 && (
        <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
          нарушили обещание {(e.breachShare * 100).toFixed(1)}% заявок (опоздали или потеряны); штраф платят только опоздавшие — {moneyIn(e.penaltyCost, cur)}
        </div>
      )}

      <div className="row" style={{ marginTop: 8, gap: 6 }}>
        <button disabled={curveRunning || target === undefined} onClick={() => target !== undefined && void buildCurve(target)}>
          {curveRunning ? 'считаю…' : `📉 U-кривая по ${target ?? '—'}`}
        </button>
      </div>
      {curve && <CostCurveTable />}
      {degradation !== null && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', background: 'var(--crit-wash)', border: '1px solid var(--crit-line)', borderRadius: 6 }}>
          {degradation}
        </div>
      )}
      {warnings.map((w) => (
        <div key={w} style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '4px 6px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          ⚠ {w}
        </div>
      ))}
      <Why label="кто за что платит в этой сумме">
        Время в системе оплачивают ВСЕ заявки, включая застрявших; выручку приносят только доехавшие,
        а потерянные штрафуются — поэтому «никого не обслуживаем» не может оказаться выгодным.
      </Why>
    </div>
  );
}

function CostCurveTable(): JSX.Element | null {
  const curve = useSandboxStore((s) => s.curve);
  const cur = currencyOf(useSandboxStore((s) => s.net));
  if (!curve) return null;
  const maxCost = Math.max(...curve.points.map((p) => p.economics.totalCost));
  return (
    <div style={{ marginTop: 6 }}>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <tbody>
          <tr className="muted"><td>c</td><td>ρ</td><td>p95</td><td>затраты</td><td>прибыль</td><td style={{ width: '30%' }} /></tr>
          {curve.points.map((p) => {
            const isProfit = p.servers === curve.mostProfitable?.servers;
            const isMinSlo = p.servers === curve.minServersMeetingSlo?.servers;
            return (
              <tr key={p.servers} style={isProfit ? { background: 'var(--good-wash)' } : undefined}>
                <td><b>{p.servers}</b>{isProfit ? ' 💰' : ''}{isMinSlo ? ' 🎯' : ''}</td>
                <td style={{ color: rhoColor(p.rho) }}>{fmtMetric(p.rho)}</td>
                <td>{fmtMetric(p.leadP95, 1)}{p.meetsSlo ? '' : ' ⚠'}</td>
                <td>{moneyIn(p.economics.totalCost, cur)}</td>
                <td>{moneyIn(p.economics.profit, cur)}</td>
                <td>
                  <div style={{ height: 8, background: 'var(--surface-sunken)', borderRadius: 3 }}>
                    <div style={{
                      width: `${Math.round((p.economics.totalCost / maxCost) * 100)}%`,
                      height: '100%', background: isProfit ? 'var(--good-text)' : 'var(--line-strong)', borderRadius: 3,
                    }} />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
        Станция <b>{curve.stationId}</b>: 💰 выгоднее всего <b>c={curve.mostProfitable?.servers}</b> ·
        🎯 минимум под обещание <b>c={curve.minServersMeetingSlo?.servers ?? '—'}</b>
        {curve.moneyChangesAnswer ? (
          <div style={{ marginTop: 3, padding: '4px 6px', background: 'var(--good-wash)', border: '1px solid var(--good-line)', borderRadius: 6 }}>
            Ответы РАЗНЫЕ: «минимум, лишь бы прошло» дешевле по железу, но дороже по деньгам —
            ожидание платится каждой заявкой, а не только нарушителями.
          </div>
        ) : (
          <div className="muted" style={{ marginTop: 3 }}>
            Здесь деньги совпали с гейтом — на этой конфигурации экономика ничего не меняет.
          </div>
        )}
      </div>
    </div>
  );
}

/* ── run charts: time series as lines, no external libraries ── */

/** Series slots — from tokens, in a fixed order (see `RunTools.tsx`). */
const SERIES_COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];

type SeriesMetric = 'qLen' | 'utilization' | 'arrivals' | 'departures';

const METRIC_LABEL: Record<SeriesMetric, string> = {
  qLen: 'очередь (Lq)',
  utilization: 'занятость',
  arrivals: 'пришло за бакет',
  departures: 'ушло за бакет',
};

function RunCharts(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const frame = useSandboxStore((s) => s.frame);
  const setFrame = useSandboxStore((s) => s.setFrame);
  const [metric, setMetric] = useState<SeriesMetric>('qLen');

  if (!result || result.timeline.length === 0) return null;
  const timeline = result.timeline;
  const nodes = timeline[0]!.nodes.map((n) => n.id);

  /**
   * The chart is drawn 1:1, not in a 520px `viewBox` stretched onto a 300px column.
   * The stretch also squeezed the axis labels: nominal 9px showed as about five —
   * the chart scale was unreadable, although in code the size looked "just small".
   */
  const W = 302;
  const H = 150;
  const PAD = { l: 42, r: 10, t: 12, b: 24 };
  const t0 = timeline[0]!.t;
  const t1 = timeline[timeline.length - 1]!.t + timeline[timeline.length - 1]!.dt;
  let maxY = 0;
  for (const f of timeline) for (const n of f.nodes) if (n[metric] > maxY) maxY = n[metric];
  if (maxY <= 0) maxY = 1;

  const x = (t: number): number => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (v: number): number => H - PAD.b - (v / maxY) * (H - PAD.t - PAD.b);

  const pathFor = (id: string): string =>
    timeline
      .map((f, i) => {
        const n = f.nodes.find((z) => z.id === id);
        const v = n ? n[metric] : 0;
        return `${i === 0 ? 'M' : 'L'}${x(f.t + f.dt / 2).toFixed(1)},${y(v).toFixed(1)}`;
      })
      .join(' ');

  // a click on the chart = jump to the frame: the chart and the player show ONE state
  const onClick = (ev: ReactMouseEvent<SVGSVGElement>): void => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const px = ((ev.clientX - rect.left) / rect.width) * W;
    const t = t0 + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (t1 - t0);
    const idx = timeline.findIndex((f) => t < f.t + f.dt);
    setFrame(idx < 0 ? timeline.length - 1 : Math.max(0, idx));
  };

  return (
    <Panel title="📈 Графики прогона" collapsible>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap', fontSize: 'var(--t-note)' }}>
        {(Object.keys(METRIC_LABEL) as SeriesMetric[]).map((m) => (
          <button
            key={m}
            style={m === metric ? { background: 'var(--accent-wash)', borderColor: 'var(--accent-line)' } : undefined}
            onClick={() => setMetric(m)}
          >
            {METRIC_LABEL[m]}
          </button>
        ))}
      </div>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: '100%', cursor: 'crosshair' }} onClick={onClick}>
        {/* horizontal grid: without it the level is readable only at the edges */}
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={PAD.l} y1={y(maxY * f)} x2={W - PAD.r} y2={y(maxY * f)} stroke="var(--line)" strokeWidth={1} />
        ))}
        <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--line-strong)" />
        <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} stroke="var(--line-strong)" />
        <text x={2} y={PAD.t + 5} fontSize={13} fill="var(--ink-3)">{fmtMetric(maxY, 1)}</text>
        <text x={2} y={H - PAD.b} fontSize={13} fill="var(--ink-3)">0</text>
        <text x={PAD.l} y={H - 6} fontSize={13} fill="var(--ink-3)">t={fmtMetric(t0, 0)}</text>
        <text x={W - PAD.r} y={H - 6} fontSize={13} fill="var(--ink-3)" textAnchor="end">{fmtMetric(t1, 0)}</text>
        {nodes.map((id, i) => (
          <path key={id} d={pathFor(id)} fill="none" stroke={SERIES_COLORS[i % SERIES_COLORS.length]} strokeWidth={2} strokeLinejoin="round" />
        ))}
        {frame !== null && timeline[frame] && (
          <line
            x1={x(timeline[frame]!.t + timeline[frame]!.dt / 2)}
            y1={PAD.t}
            x2={x(timeline[frame]!.t + timeline[frame]!.dt / 2)}
            y2={H - PAD.b}
            stroke="var(--ink)"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        )}
      </svg>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', fontSize: 'var(--t-note)' }}>
        {nodes.map((id, i) => (
          <span key={id} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <span style={{ width: 10, height: 3, background: SERIES_COLORS[i % SERIES_COLORS.length], display: 'inline-block' }} />
            {id}
          </span>
        ))}
        <span className="muted">· клик по графику — перейти на этот момент в записи</span>
      </div>
    </Panel>
  );
}

/* ── transient statistics — what the means hide ── */

function TransientSection(): JSX.Element | null {
  const ctx = useSandboxStore((s) => s.result?.ctx ?? null);
  return ctx ? <TransientTool ctx={ctx} /> : null;
}

/* ── recording player — how a jam is born and where it moves ── */

function PlaybackPanel(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const frame = useSandboxStore((s) => s.frame);
  const setFrame = useSandboxStore((s) => s.setFrame);
  const [playing, setPlaying] = useState(false);

  const total = result?.timeline.length ?? 0;
  useEffect(() => {
    if (total === 0) {
      setPlaying(false); // the recording is gone (network edit) — the player must not "continue" on the next one
      return;
    }
    if (!playing) return;
    const id = setInterval(() => {
      const cur = useSandboxStore.getState().frame;
      const next = cur === null ? 0 : cur + 1;
      if (next >= total) {
        setPlaying(false);
        return;
      }
      useSandboxStore.getState().setFrame(next);
    }, 120);
    return () => clearInterval(id);
  }, [playing, total]);

  if (!result || total === 0) return null;
  const cur = frame === null ? null : result.timeline[frame]!;
  const bucket = result.meta.telemetryBucket ?? 0;
  return (
    // collapsing stops playback: otherwise nodes on the canvas keep
    // recolouring while the pause button is no longer on screen
    <Panel title="🎞 Запись прогона" collapsible onToggle={(o) => { if (!o) setPlaying(false); }}>
      <div className="row" style={{ gap: 6 }}>
        <button onClick={() => { setPlaying(!playing); if (frame === null) setFrame(0); }}>
          {playing ? '⏸ пауза' : '▶ играть'}
        </button>
        <input
          type="range"
          min={0}
          max={total - 1}
          value={frame ?? 0}
          style={{ flex: 1 }}
          onChange={(ev) => { setPlaying(false); setFrame(Number(ev.target.value)); }}
        />
        <button disabled={frame === null} onClick={() => { setPlaying(false); setFrame(null); }}>
          ⏹ к итогу
        </button>
      </div>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
        {cur === null ? (
          <>Показаны ИТОГИ прогона. Нажми ▶ — узлы будут краситься по ходу времени.</>
        ) : (
          <>
            кадр {frame! + 1}/{total} · t = {fmtMetric(cur.t, 0)}…{fmtMetric(cur.t + cur.dt, 0)} ·
            затор здесь: <b>{hottestOfFrame(cur) ?? '—'}</b>
          </>
        )}
      </div>
      <div style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
        Узкое место записи: <b>{result.agreement.bySeries !== null && result.agreement.bySeries !== undefined ? nodeTitle(result.agreement.bySeries, net) : '—'}</b> · переездов затора:{' '}
        <b>{result.migrations}</b>
        {result.migrations > 0 && <span className="muted"> — горлышко не стоит на месте</span>}
      </div>
      {!result.agreement.agree && (
        // a gap between the recording and the summary is not a bug but a lesson: the summary
        // counts only those who were served, the recording also sees the stuck ones
        <div style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          ⚠ Запись и итоги указывают на РАЗНЫЕ узлы: запись — <b>{result.agreement.bySeries ?? '—'}</b>,
          итоговая таблица — <b>{result.agreement.byAggregate ?? '—'}</b>.
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>{result.agreement.reason}</div>
        </div>
      )}
      <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        {HEAT_LEGEND.map((h) => (
          <span key={h.level} style={{ fontSize: 'var(--t-note)', display: 'flex', alignItems: 'center', gap: 3 }}>
            <span style={{ color: h.color, fontWeight: 700 }}>{h.mark}</span>
            <span className="muted">{h.label}</span>
          </span>
        ))}
        <span className="muted" style={{ fontSize: 'var(--t-note)' }}>· толщина полосы = длина очереди</span>
      </div>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>{playbackDisclaimer(bucket, result.replications)}</div>
    </Panel>
  );
}

/* ── React Flow: layout by topological depth (as GraphCanvas.layout) ── */


export function sandboxLayout(net: SandboxNet, selectedId: string | null, positions: Record<string, XY>, step?: Readonly<XY>): { nodes: Node[]; edges: Edge[] } {
  const route = sourceRoute(net);
  /*
   * The flow entry may be more than a station: a network may start with a road
   * (first transport, then process), a splitter or a barrier. While the set held
   * only stations, the arrow from the source to such an entry was not drawn at
   * all — the node hung without an input on a valid network.
   */
  const ids = new Set([
    ...net.stations.map((s) => s.id),
    ...(net.transits ?? []).map((t) => t.id),
    ...(net.forks ?? []).map((f) => f.id),
    ...(net.joins ?? []).map((j) => j.id),
  ]);
  // auto layout by topological depth + saved (dragged) positions —
  // pure logic in logic/sandbox.sandboxLayoutPositions (testable without a DOM)
  const pos = sandboxLayoutPositions(net, positions, step);
  // a return is a back edge of the traversal (as in the summary), not "target to the left" (manual dragging confused that)
  const back = backEdgeKeys(net);

  const nodes: Node[] = [];
  nodes.push({
    id: SANDBOX_SRC,
    type: 'io',
    position: pos[SANDBOX_SRC]!,
    data: {
      label: `◍ SRC (λ=${net.source.lambda}, cv=${net.source.cv})`,
      selectable: true,
      selected: selectedId === SANDBOX_SRC,
      // the select callback travels in data — so the sink node stays SHARED with the trainer
      onSelect: () => useSandboxStore.getState().select(SANDBOX_SRC),
    },
  });
  for (const st of net.stations) {
    nodes.push({ id: st.id, type: 'sand', position: pos[st.id]!, data: { stationId: st.id } });
  }
  // barriers must be on the diagram. An invisible splitter means the person looks
  // at two stations and does not see WHAT links them — and the link is the join
  // wait, which is the whole point.
  for (const f of net.forks ?? []) {
    nodes.push({
      id: f.id,
      type: 'io',
      position: pos[f.id]!,
      data: { label: `⑂ ${f.id} (во все ветви)`, selectable: false, selected: false },
    });
  }
  for (const j of net.joins ?? []) {
    nodes.push({
      id: j.id,
      type: 'io',
      position: pos[j.id]!,
      data: {
        label: `⑃ ${j.id} (ждёт ${j.require ?? 'все'})`,
        selectable: false,
        selected: false,
      },
    });
  }
  /*
   * A road must be on the diagram. It used to be not drawn at all — and a task
   * where most of the cycle time is spent in transit looked like "station → sink":
   * the person searched for the bottleneck among servers while the road made them
   * wait. The label carries the travel time: a delay node differs from a station
   * in that it has no queue but does have time.
   */
  for (const tr of net.transits ?? []) {
    nodes.push({
      id: tr.id,
      type: 'io',
      position: pos[tr.id]!,
      data: {
        label: `🛣 ${tr.label ?? tr.id} (в пути ${fmtMetric(tr.meanTime)}${tr.cv !== 1 ? `, cv=${fmtMetric(tr.cv)}` : ''})`,
        selectable: false,
        selected: false,
      },
    });
  }
  nodes.push({ id: SANDBOX_SINK, type: 'io', position: pos[SANDBOX_SINK]!, data: { label: '▣ SINK', selectable: false, selected: false } });

  // the dead-letter queue is visible on the graph as soon as an edge has a retry policy —
  // there must be no "silent loss" on the diagram
  const retryEdges = net.stations.flatMap((st) => st.out.map((e, i) => ({ st, e, i })).filter((x) => x.e.retry));
  if (retryEdges.length > 0) {
    const sinkPos = pos[SANDBOX_SINK]!;
    nodes.push({
      id: SANDBOX_DLQ,
      type: 'io',
      // a position dragged by the player is respected: the graph is draggable, and a node
      // that silently returns under the sink looks like a broken canvas
      position: pos[SANDBOX_DLQ] ?? { x: sinkPos.x, y: sinkPos.y + 120 },
      // "losses" in a word, not only a glyph: the dead-letter queue must not be confused
      // with a successful exit — a lost request did not meet the SLO
      data: { label: '💀 DLQ — потери', selectable: false, selected: false },
    });
  }

  const edges: Edge[] = [];
  for (const { st, e, i } of retryEdges) {
    edges.push({
      id: `${st.id}-dlq${i}`,
      source: st.id,
      target: SANDBOX_DLQ,
      // the number of attempts is in the label: "exhausted attempts" does not say how many,
      // and that is the parameter the person tunes while watching the loss share
      label: `исчерпал ${e.retry!.maxAttempts} попытки`,
      style: { strokeDasharray: '5 4', stroke: 'var(--crit-text)' },
      labelStyle: { fill: 'var(--crit-text)', fontSize: 'var(--t-note)' },
    });
  }
  if (ids.has(route)) {
    edges.push({ id: `src-${route}`, source: SANDBOX_SRC, target: route, animated: true });
  }
  for (const f of net.forks ?? []) {
    f.branches.forEach((b, i) => {
      edges.push({
        id: `${f.id}-br${i}`,
        source: f.id,
        target: b,
        label: `ветвь ${i + 1}`,
        animated: true,
        labelStyle: { fontSize: 'var(--t-note)' },
      });
    });
  }
  for (const j of net.joins ?? []) {
    j.out.forEach((e, i) => {
      edges.push({ id: e.key ?? `${j.id}-out${i}`, source: j.id, target: e.to, animated: true, ...(back.has(`${j.id}->${e.to}`) ? { type: 'backLoop' } : {}) });
    });
  }
  for (const tr of net.transits ?? []) {
    tr.out.forEach((e, i) => {
      edges.push({
        id: e.key ?? `${tr.id}-out${i}`,
        source: tr.id,
        target: e.to,
        label: tr.out.length > 1 || e.prob !== 1 ? `${(e.prob * 100).toFixed(0)}%` : undefined,
        animated: true,
        ...(back.has(`${tr.id}->${e.to}`) ? { type: 'backLoop' } : {}),
      });
    });
  }
  for (const st of net.stations) {
    st.out.forEach((e, i) => {
      edges.push({
        id: e.key ?? `${st.id}-out${i}`,
        source: st.id,
        target: e.to,
        label: st.out.length > 1 || e.prob !== 1 ? `${(e.prob * 100).toFixed(0)}%` : undefined,
        animated: e.to !== st.id,
        // a self-loop is an arc above the node, otherwise the edge and the label hide under it;
        // a return to a step on the left is an arc below the nodes (it used to lie over the forward link)
        ...(e.to === st.id ? { type: 'selfLoop' } : back.has(`${st.id}->${e.to}`) ? { type: 'backLoop' } : {}),
      });
    });
  }
  return { nodes, edges };
}

/**
 * A 220-node network: τ=0.50113636363636 made a node wider than the layout step — fractions are cut to 4 significant
 * digits; the integer part of large values is not distorted (τ=12345.678 → 12346, not 12350).
 */
export const short = (x: number): string => {
  if (!Number.isFinite(x)) return String(x);
  return Math.abs(x) >= 1000 ? String(Math.round(x)) : String(Number(x.toPrecision(4)));
};

export function SandStationNode({ data }: NodeProps): JSX.Element {
  const stationId = (data as { stationId: string }).stationId;
  // in designer tabs other than the flow tab the flow data (utilisation, queue, ρ/Lq/Wq) is not shown;
  // by default (sandbox) it is shown
  const flowView = (data as { flowView?: boolean }).flowView !== false;
  const st = useSandboxStore((s) => s.net.stations.find((x) => x.id === stationId));
  const selected = useSandboxStore((s) => s.selectedId) === stationId;
  const select = useSandboxStore((s) => s.select);
  const m = useSandboxStore((s) => s.result?.perStation.find((x) => x.id === stationId));
  const frame = useSandboxStore((s) => s.frame);
  const result = useSandboxStore((s) => s.result);
  if (!st) return <div className="stnode">?</div>;

  /**
   * The node look is SHARED with the trainer (`NodeVisuals`). There used to be a
   * local copy of the colouring, the bar and the label here: the layer had been
   * extracted but the sandbox was not moved onto it, so nothing held "the look is
   * the same in both tabs".
   */
  const heatState = nodeHeat(
    result?.ctx ?? null,
    frame,
    stationId,
    m ? { rho: m.rho, qLen: m.lq, blocked: m.blockedShare } : undefined,
  );

  return (
    <div
      className={`stnode${selected ? ' sel' : ''}`}
      style={{ borderColor: (flowView ? heatState.heat?.color : undefined) ?? 'var(--line-strong)', borderWidth: flowView && heatState.live ? 2 : 1 }}
      onClick={() => select(stationId)}
    >
      <Handle type="target" position={Position.Left} />
      <div className="name">
        {st.id}{st.label ? ` · ${st.label}` : ''}
        {flowView && <HeatMark heat={heatState.heat} />}
      </div>
      <div className="m muted">
        τ={short(st.serviceMean)} · cv={short(st.serviceCv)} · c={st.servers}
        {st.inputCap !== undefined ? ` · cap=${st.inputCap}` : ''}
      </div>
      {flowView && heatState.live && <QueueBar heat={heatState.heat} fill={heatState.fill} />}
      {flowView && <NodeMetrics state={heatState} extra={m ? `Wq=${m.wq.toFixed(2)}` : undefined} />}
      {/* the L041/L042 badge at a role step — when departments and motivation are computed for this model and run */}
      <OrgStationBadge stationId={stationId} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export const sandNodeTypes = { sand: SandStationNode, io: IONode };

/* ── same λ, different cv — the effect of variability in numbers ── */

/**
 * MARKUP OF THE cv COMPARISON — THE FOURTH CONSUMER OF THE RUN WINDOW.
 *
 * `CvCompare` keeps its report in local state and reads the run window live from
 * the store. Before the window setter existed they could not diverge; with it,
 * numbers computed on another window could stand under a live label. Three
 * panels (sensitivity, experiments, run length) were fixed for this earlier;
 * this one had been forgotten.
 *
 * The report's own window is ALWAYS printed, not only on a mismatch: two runs can
 * be compared only within one window, and the denominator must be visible
 * without a click (the `Panel.tsx` rule: a warning you have to scroll to is not
 * a warning).
 */
export function CvCompareView({ report, current, busy, error, onRun }: {
  /**
   * Numbers and window come as ONE object on purpose. With two props the wrapper
   * could pass a window the numbers were NOT computed on — and the warning would
   * stay silent exactly where it is needed. Here no such place exists.
   */
  report: CvReport | null;
  current: RunWindow;
  busy: boolean;
  error: string;
  onRun: () => void;
}): JSX.Element {
  const cmp = report?.cmp ?? null;
  const cmpWindow = report?.window ?? null;
  const stale = staleWindowNote(cmpWindow, current);
  return (
    <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px dashed var(--line)' }}>
      <button disabled={busy} onClick={onRun}>
        {busy ? 'считаю…' : '⚖ сравнить cv=1 и cv=3'}
      </button>
      {error !== '' && <div style={{ fontSize: 'var(--t-note)', color: 'var(--crit-text)', marginTop: 4 }}>⛔ {error}</div>}
      {cmp && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
          {stale !== null && (
            <div
              data-testid="cv-stale"
              style={{
                marginBottom: 6, padding: '5px 7px', borderRadius: 6, fontWeight: 600,
                background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', color: 'var(--warn-text)',
              }}
            >
              ⚠ {stale}
            </div>
          )}
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <tbody>
              <tr className="muted"><td>cv</td><td>p50</td><td>p95</td><td>макс. Lq</td><td>TH</td></tr>
              {cmp.rows.map((r) => (
                <tr key={r.cv}>
                  <td><b>{r.cv}</b></td>
                  <td>{fmtMetric(r.leadP50, 1)}</td>
                  <td>{fmtMetric(r.leadP95, 1)}</td>
                  <td>{fmtMetric(r.maxLq, 1)}</td>
                  <td>{fmtMetric(r.throughput, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>{cvVerdict(cmp)}</div>
          {cmpWindow !== null && (
            <div className="muted" data-testid="cv-window" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
              Оба прогона на одном окне: прогрев {cmpWindow.warmup}, горизонт {cmpWindow.horizon}.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Store wrapper: the markup lives in the pure `CvCompareView` (see above). */
function CvCompare(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  // numbers and their window are ONE state cell: separate ones could drift apart
  const [report, setReport] = useState<CvReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (): Promise<void> => {
    setBusy(true);
    setError('');
    await new Promise((r) => setTimeout(r, 0)); // let the tab paint the "computing…" state
    try {
      // the player's R, not a hard-coded five; errors are shown, not dropped into the console
      setReport(buildCvReport(net, [1, 3], { seed, replications, warmup, horizon }));
    } catch (e) {
      setReport(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <CvCompareView
      report={report}
      current={{ warmup, horizon }}
      busy={busy}
      error={error}
      onRun={() => void run()}
    />
  );
}

/* ── micromanagement panel of the selected node ── */

/**
 * Shift schedule editor.
 *
 * A stage means "until moment T, c servers work". After the last stage there are
 * NO servers (night); with a period the schedule repeats. Presets are not
 * decoration: without them a person would not guess that "7 on staff" and "3 on
 * shift" are different things at all.
 */
/**
 * The "own servers ⇄ people from the pool" switch.
 *
 * This is the TRIGGER of the resource model: without it the model exists only
 * in the core, and for the person at the screen it does not exist at all.
 */
function PoolSwitch({ st, locked = false }: { st: SandboxStation; locked?: boolean }): JSX.Element {
  const setStationPooled = useSandboxStore((s) => s.setStationPooled);
  const net = useSandboxStore((s) => s.net);
  const pooled = st.staffedBy === 'pool';
  const mine = (net.resources ?? []).filter((r) => r.skills[st.id] !== undefined);
  return (
    <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b style={{ fontSize: 'var(--t-note)' }}>👥 Кто работает</b>
        <button
          {...lockAttrs(locked, false, pooled
            ? 'вернуть шагу своих исполнителей (servers)'
            : 'станция начнёт брать людей из общего пула — тогда смены принадлежат человеку')}
          onClick={() => setStationPooled(st.id, !pooled)}
        >
          {pooled ? 'вернуть своих исполнителей' : '→ брать людей из пула'}
        </button>
      </div>
      <div className="note muted" style={{ marginTop: 2 }}>
        {pooled
          ? (mine.length > 0
            ? `Из пула: ${mine.map((r) => `${r.label ?? r.id}×${r.skills[st.id]!}`).join(', ')}. Список людей — в блоке «Пул людей».`
            : '⛔ Никто не умеет здесь работать — станция не обслужит ничего. Добавь навык в блоке «Пул людей».')
          : 'Свои исполнители — работают только на этом шаге.'}
      </div>
    </div>
  );
}

/**
 * Editor of the PEOPLE POOL.
 *
 * A person here is not "one more server" but a row with skills: at which stations
 * they can work and at what relative speed. This expresses "one employee covers
 * several lines of work, and their qualifications differ".
 */
/**
 * COMPACT EMPTY STATE.
 *
 * The empty people pool and launch rules blocks took 76 and 94 px of pure prose —
 * 170 px, a quarter of the first screen of the right column — and described what
 * the network does NOT have. Because of them the run summary slid further below the fold.
 *
 * The boundary is kept: the FACT of the state ("no pool, each station has its own
 * servers") stays in view — it answers "why is this empty", it is not an
 * explanation. Only "what happens if you add one", i.e. teaching prose, goes under ⓘ.
 *
 * The fact stands OUTSIDE `<details>`, not in the `<summary>` label. The project
 * oracle (`visibleText`) cuts `<summary>` together with the content — rightly so:
 * a label next to the triangle reads as "something is collapsed here", not as a
 * screen line. The first version carried the fact in the label and the lock rejected it.
 *
 * Extracted as a pure component so that the boundary can be LOCKED by a render:
 * `renderToStaticMarkup` + `visibleText` (the same technique as `ResultsView`).
 */
export function PoolEmptyNote(): JSX.Element {
  return (
    <div className="note muted" style={{ marginTop: 4 }}>
      Пула нет: у каждого шага свои исполнители (<code>servers</code>).
      <Why label="что даст общий пул">
        Добавь человека — и станции начнут ДЕЛИТЬ исполнителей: один сотрудник на нескольких
        направлениях, у каждого своя скорость.
      </Why>
    </div>
  );
}

/** Empty launch rules: the fact in view, "what a rule gives" — under ⓘ. */
export function RulesEmptyNote(): JSX.Element {
  return (
    <div className="note muted" style={{ marginTop: 4 }}>
      Правил нет: заявки входят, как только приходят.
      <Why label="что даст правило запуска">
        Добавь правило — и запуск будет придерживаться, пока узкое место разгребает. Это НЕ
        ускоряет систему: ожидание переезжает из очереди наружу, зато незавершёнка перестаёт расти.
      </Why>
    </div>
  );
}

export function ResourcePoolEditor(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const addResource = useSandboxStore((s) => s.addResource);
  const removeResource = useSandboxStore((s) => s.removeResource);
  const setSkill = useSandboxStore((s) => s.setSkill);
  const setResourceLabel = useSandboxStore((s) => s.setResourceLabel);
  const setResourceShift = useSandboxStore((s) => s.setResourceShift);
  const setMultitask = useSandboxStore((s) => s.setMultitask);
  const people = net.resources ?? [];
  const pooledStations = net.stations.filter((s) => s.staffedBy === 'pool');
  // in the STOP phase of a diagnosis pool membership, skills, shifts and multitasking are locked; a person's name is cosmetics
  const locked = useNetEditLocked();

  return (
    <div className="panel" style={{ marginTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>👥 Пул людей</h3>
        <button {...lockAttrs(locked, false, 'добавить исполнителя в общий пул')} onClick={addResource}>+ человек</button>
      </div>

      {people.length === 0 && <PoolEmptyNote />}

      {people.length > 0 && (
        <>
          <div className="note muted" style={{ marginTop: 4 }}>
            Скорость: 1 — как задано у станции, 2 — вдвое быстрее, 0.5 — вдвое медленнее. Пустая ячейка =
            навыка нет (человек не возьмёт оттуда заявку, даже простаивая).
          </div>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 6 }}>
            <tbody>
              <tr className="muted">
                <td style={{ width: 120 }}>человек</td>
                {pooledStations.map((s) => <td key={s.id} style={{ width: 64 }}>{s.id}</td>)}
                <td title="сколько дел ведёт одновременно; дела делят его скорость">дел сразу</td>
                <td title="цена подхвата нового дела, когда руки уже заняты">цена перекл.</td>
                <td>смена</td>
                <td />
              </tr>
              {people.map((r) => (
                <tr key={r.id}>
                  <td>
                    <input
                      style={{ width: 108, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
                      value={r.label ?? ''}
                      placeholder={r.id}
                      onChange={(ev) => setResourceLabel(r.id, ev.target.value)}
                    />
                  </td>
                  {pooledStations.map((s) => (
                    <td key={s.id}>
                      <NumInput
                        width={52}
                        value={r.skills[s.id]}
                        placeholder="—"
                        disabled={locked}
                        onCommit={(v) => setSkill(r.id, s.id, v)}
                      />
                    </td>
                  ))}
                  {/* how many items are in hand and the pick-up cost are properties of the
                      PERSON, so they stand in the person's row, not at the station */}
                  <td>
                    <NumInput
                      int
                      width={44}
                      value={r.concurrency ?? 1}
                      disabled={locked}
                      onCommit={(v) => setMultitask(r.id, { concurrency: v })}
                    />
                  </td>
                  <td>
                    <NumInput
                      width={48}
                      value={r.switchCost}
                      placeholder="0"
                      disabled={locked || (r.concurrency ?? 1) === 1}
                      onCommit={(v) => setMultitask(r.id, { switchCost: v })}
                    />
                  </td>
                  <td>
                    {r.staffing
                      ? (
                        <button
                          {...lockAttrs(locked, false, 'убрать смену — человек доступен всегда')}
                          onClick={() => setResourceShift(r.id, undefined)}
                        >
                          {`в смене ${Math.round(shiftShare(r.staffing) * 100)}% → убрать`}
                        </button>
                      )
                      : (
                        <button
                          {...lockAttrs(locked, false, 'сутки: с 8 до 18 в смене, остальное — дома')}
                          onClick={() => setResourceShift(r.id, {
                            period: 24,
                            steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }],
                          })}
                        >
                          + рабочий день
                        </button>
                      )}
                  </td>
                  <td>
                    <button {...lockAttrs(locked, false, 'убрать человека из пула')} onClick={() => removeResource(r.id)}>✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pooledStations.length === 0 && (
            <div className="note muted" style={{ marginTop: 4 }}>
              ⚠ Ни одна станция не берёт людей из пула — включи это в инспекторе станции («👥 Кто работает»),
              иначе пул не участвует в прогоне.
            </div>
          )}
          <div className="note muted" style={{ marginTop: 4 }}>
            ⚠ Это НЕ рейтинг сотрудников: скорость здесь смешана с тем, какие направления человеку
            достались и насколько они нагружены.
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Editor of request CLASSES (in the source inspector).
 *
 * Priority is the only knob here that does NOT add capacity. So a reminder of
 * the conservation law always stands next to the table: speeding up an important
 * class is paid for by slowing down the rest.
 */
function ClassesEditor(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const addClass = useSandboxStore((s) => s.addClass);
  const removeClass = useSandboxStore((s) => s.removeClass);
  const updateClass = useSandboxStore((s) => s.updateClass);
  return (
    <ClassesEditorView
      classes={net.source.classes ?? []}
      addClass={addClass}
      removeClass={removeClass}
      updateClass={updateClass}
    />
  );
}

/**
 * THE VIEW IS SEPARATED FROM THE STORE FOR THE SAKE OF THE LOCK. A component that
 * reads the store through `useSandboxStore` sees a SNAPSHOT of the initial state
 * on a server render: a test sets classes while the screen keeps the empty state —
 * and the lock silently checks the wrong thing. The same technique is applied to
 * `EdgeClassToggles`.
 */
export function ClassesEditorView({
  classes,
  addClass,
  removeClass,
  updateClass,
}: {
  classes: readonly SandboxClass[];
  addClass: () => void;
  removeClass: (id: string) => void;
  updateClass: (id: string, patch: Partial<Omit<SandboxClass, 'id'>>) => void;
}): JSX.Element {
  const total = classes.reduce((a, c) => a + c.share, 0);
  return (
    <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b style={{ fontSize: 'var(--t-note)' }}>🎫 Классы заявок (кого пропускать вперёд)</b>
        <button onClick={addClass} title="разделить поток на классы с разным приоритетом">
          {classes.length === 0 ? '+ разделить поток' : '+ класс'}
        </button>
      </div>
      {classes.length === 0 && (
        <div className="note muted" style={{ marginTop: 2 }}>
          {/*
            A statement that the SUM of waiting does not change used to stand here —
            the same false theorem that lived in a core comment, only ON SCREEN.
            The invariant is Σ ρ_k·Wq_k (load-weighted), not the mean wait. Measured
            (λ=0.4, shares 0.25/0.75, τ=0.2 and τ=2): rearranging priorities moves
            the station's mean Wq 2.61 → 4.12, i.e. changes it one and a half times.
          */}
          Все заявки одинаковы. Раздели поток — и появится вопрос «кого вперёд»: важный класс
          станет ждать меньше, остальные больше, а ВЗВЕШЕННАЯ ПО ЗАГРУЗКЕ сумма ожидания
          (Σ ρ_k·Wq_k) не изменится. Само среднее ожидание изменится: пропустить вперёд
          короткие — выгодно, пропустить длинные — дорого.
        </div>
      )}
      {classes.length > 0 && (
        <>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
            <tbody>
              <tr className="muted">
                <td style={{ width: 104 }}>класс</td><td style={{ width: 56 }}>доля</td>
                <td style={{ width: 62 }}>приоритет</td><td style={{ width: 58 }}>своё τ</td>
                <td style={{ width: 52 }} title="свой разброс обслуживания; входит во второй момент">cv</td><td />
              </tr>
              {classes.map((c) => (
                <tr key={c.id}>
                  <td><b>{c.id}</b></td>
                  <td>
                    <NumInput width={52} value={c.share} onCommit={(v) => v !== undefined && updateClass(c.id, { share: v })} />
                  </td>
                  <td>
                    <NumInput int width={56} value={c.priority} onCommit={(v) => v !== undefined && updateClass(c.id, { priority: v })} />
                  </td>
                  <td>
                    <NumInput
                      width={52}
                      value={c.serviceMean}
                      placeholder="ст."
                      onCommit={(v) => updateClass(c.id, { serviceMean: v })}
                    />
                  </td>
                  <td>
                    <NumInput
                      width={46}
                      value={c.serviceCv}
                      placeholder="ст."
                      onCommit={(v) => updateClass(c.id, { serviceCv: v })}
                    />
                  </td>
                  <td><button title="убрать класс" onClick={() => removeClass(c.id)}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="note muted" style={{ marginTop: 2 }}>
            Доли нормируются (сейчас сумма {total.toFixed(2)}). Приоритет: меньше = важнее, и они
            обязаны различаться. ⚠ Приоритет НЕ создаёт мощность — он перекладывает ожидание.
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Editor of RULES (the DBR/CONWIP "rope").
 *
 * A rule holds back the LAUNCH when the system is overloaded. Two thresholds, not
 * one: with one the rule chatters on every request. The waiting does not vanish —
 * it moves OUTSIDE the perimeter, and the results panel must show it.
 */
export function RulesEditor(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const addRule = useSandboxStore((s) => s.addRule);
  const removeRule = useSandboxStore((s) => s.removeRule);
  const updateRule = useSandboxStore((s) => s.updateRule);
  const rules = net.rules ?? [];
  // loops are run physics; locked in the STOP phase of a diagnosis
  const locked = useNetEditLocked();
  return (
    <div className="panel" style={{ marginTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>⛓ Контуры: порог → реакция → задержка</h3>
        <button {...lockAttrs(locked, false, 'придержать запуск, когда очередь выросла')} onClick={addRule}>+ правило</button>
      </div>
      {rules.length === 0 && <RulesEmptyNote />}
      {rules.length > 0 && (
        <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 6 }}>
          <tbody>
            <tr className="muted">
              <td>следим за</td><td style={{ width: 74 }}>включить при &gt;</td>
              <td style={{ width: 74 }}>отпустить при ≤</td>
              <td>реакция</td><td style={{ width: 74 }}>задержка реакции</td><td />
            </tr>
            {rules.map((r) => (
              <tr key={r.id}>
                <td>
                  <select
                    value={r.watch.kind === 'wip' ? '__wip' : r.watch.station}
                    {...lockAttrs(locked)}
                    style={{ font: 'inherit' }}
                    onChange={(ev) => updateRule(r.id, {
                      watch: ev.target.value === '__wip'
                        ? { kind: 'wip' }
                        : { kind: 'queue', station: ev.target.value },
                    })}
                  >
                    <option value="__wip">всей незавершёнкой (CONWIP)</option>
                    {net.stations.map((s) => (
                      <option key={s.id} value={s.id}>{`очередь ${s.id}`}</option>
                    ))}
                  </select>
                </td>
                <td><NumInput width={62} value={r.above} disabled={locked} onCommit={(v) => v !== undefined && updateRule(r.id, { above: v })} /></td>
                <td><NumInput width={62} value={r.below} placeholder={String(r.above)} disabled={locked} onCommit={(v) => updateRule(r.id, { below: v })} /></td>
                <td>
                  {/* reaction — hold the input or +people on a step with its own people */}
                  <select
                    data-rule-react={r.id}
                    {...lockAttrs(locked)}
                    value={r.react === undefined ? '__hold' : r.react.station}
                    style={{ font: 'inherit' }}
                    onChange={(ev) => updateRule(r.id, {
                      react: ev.target.value === '__hold'
                        ? undefined
                        : { kind: 'staff', station: ev.target.value, add: r.react?.add ?? 1 },
                    })}
                  >
                    <option value="__hold">придержать вход</option>
                    {net.stations.filter((s) => s.staffedBy !== 'pool').map((s) => (
                      <option key={s.id} value={s.id}>{`+люди на ${s.label?.trim() || s.id}`}</option>
                    ))}
                  </select>
                  {r.react !== undefined && (
                    <> × <NumInput width={44} value={r.react.add} disabled={locked} onCommit={(v) => v !== undefined
                      && updateRule(r.id, { react: { ...r.react!, add: v } })} /></>
                  )}
                </td>
                <td><NumInput width={62} value={r.delay} placeholder="0" disabled={locked} onCommit={(v) => updateRule(r.id, { delay: v })} /></td>
                <td><button {...lockAttrs(locked, false, 'убрать правило')} onClick={() => removeRule(r.id)}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function StaffingEditor({ st, locked = false }: { st: SandboxStation; locked?: boolean }): JSX.Element {
  const updateStation = useSandboxStore((s) => s.updateStation);
  const sc = st.staffing;
  const setSteps = (steps: Array<{ until: number; servers: number }>, period?: number): void => {
    updateStation(st.id, { staffing: { steps, ...(period !== undefined ? { period } : {}) } });
  };
  const meanServers = sc
    ? (() => {
        const period = sc.period ?? (sc.steps[sc.steps.length - 1]?.until ?? 0);
        let prev = 0;
        let cap = 0;
        for (const x of sc.steps) { cap += x.servers * (x.until - prev); prev = x.until; }
        return period > 0 ? cap / period : 0;
      })()
    : null;

  return (
    <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b style={{ fontSize: 'var(--t-note)' }} title="число исполнителей c во времени">🕘 Смены — сколько людей в какие часы</b>
        {sc
          ? <button {...lockAttrs(locked)} onClick={() => updateStation(st.id, { staffing: undefined })}>убрать → круглосуточно</button>
          : (
            <button
              {...lockAttrs(locked, false, 'сутки: ночь 0, день 8–18 три прибора, вечер 18–22 один')}
              onClick={() => setSteps(
                [{ until: 8, servers: 0 }, { until: 18, servers: 3 }, { until: 22, servers: 1 }, { until: 24, servers: 0 }],
                24,
              )}
            >
              + рабочий день
            </button>
          )}
      </div>

      {sc && (
        <>
          <div className="note muted" style={{ marginTop: 2 }}>
            Ступень действует ДО указанного момента. После последней — приборов нет.
          </div>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
            <tbody>
              <tr className="muted"><td style={{ width: 90 }}>до момента</td><td>приборов</td><td /></tr>
              {sc.steps.map((step, i) => (
                <tr key={i}>
                  <td>
                    <NumInput
                      width={64}
                      disabled={locked}
                      value={step.until}
                      onCommit={(v) => {
                        if (v === undefined) return;
                        const steps = sc.steps.map((x, j) => (j === i ? { ...x, until: v } : x));
                        setSteps(steps, sc.period);
                      }}
                    />
                  </td>
                  <td>
                    <NumInput
                      int
                      width={56}
                      disabled={locked}
                      value={step.servers}
                      onCommit={(v) => {
                        if (v === undefined) return;
                        const steps = sc.steps.map((x, j) => (j === i ? { ...x, servers: v } : x));
                        setSteps(steps, sc.period);
                      }}
                    />
                  </td>
                  <td>
                    <button
                      {...lockAttrs(locked, sc.steps.length <= 1, 'удалить ступень')}
                      onClick={() => setSteps(sc.steps.filter((_, j) => j !== i), sc.period)}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 4, gap: 8 }}>
            <button
              {...lockAttrs(locked)}
              onClick={() => {
                const last = sc.steps[sc.steps.length - 1]!;
                setSteps([...sc.steps, { until: last.until + 4, servers: last.servers }], sc.period);
              }}
            >
              + ступень
            </button>
            <span style={{ fontSize: 'var(--t-note)' }}>период</span>
            <NumInput
              width={64}
              disabled={locked}
              value={sc.period}
              placeholder="без"
              onCommit={(v) => setSteps(sc.steps, v)}
            />
          </div>
          <div className="note" style={{ marginTop: 4 }}>
            По расписанию в смене в среднем <b className="num">{meanServers!.toFixed(2)}</b>{' '}
            (за окно прогона число может отличаться — окно не кратно периоду).{' '}
            Поле «servers» при заданном расписании в физике НЕ участвует: мощность берётся из ступеней.{' '}
            <span className="t-warn">
              ⚠ Аналитический оверлей считает мощность ПОСТОЯННОЙ (по штату), поэтому при сменах он
              занижает очередь. И усреднять мощность нельзя: очередь копится именно в провале.
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * WHO AN EDGE IS OPEN TO: routing by request class.
 *
 * The component takes everything as PROPS, not from the store, and that is not a
 * style preference. Measured: under `renderToStaticMarkup` zustand returns the
 * INITIAL state (SSR reads `getInitialState`), so a lock that sets a network
 * through `setState` and renders a store-reading component checks the default
 * network and stays green whatever the markup says. Props make the screen testable.
 *
 * Shown only when classes are defined at all: without them the toggles would
 * promise a feature this network does not have.
 *
 * The state is written in WORDS ("everyone" / "only: urgent"), not just by button
 * highlighting: colour and `title` are no answer for a person reading the screen,
 * and a lock on such a label would pass without checking anything.
 */
export function EdgeClassToggles({ stationId, out, classes, setEdge, locked = false }: {
  stationId: string;
  out: SandboxEdge[];
  classes: SandboxClass[];
  setEdge: (id: string, index: number, patch: Partial<SandboxEdge>) => void;
  /** STOP phase — `setEdge` rejects the edit, the toggles are disabled (a prop: the window is also called as a function) */
  locked?: boolean;
}): JSX.Element | null {
  if (classes.length === 0) return null;
  const all = classes.map((x) => x.id);
  return (
    <div style={{ marginTop: 6 }}>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Кому открыто ребро (маршрут по типу заявки):</div>
      {out.map((e, i) => (
        <div key={`c${i}`} className="row" style={{ gap: 4, marginTop: 2, flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 'var(--t-note)', width: 70 }}>→ {e.to}</span>
          {classes.map((c) => {
            const on = e.classes === undefined || e.classes.includes(c.id);
            return (
              <button
                key={c.id}
                {...lockAttrs(locked)}
                style={{
                  fontSize: 'var(--t-note)',
                  ...(e.classes !== undefined && on
                    ? { background: 'var(--accent-wash)', borderColor: 'var(--accent-line)' }
                    : {}),
                  ...(!on ? { opacity: 0.45, textDecoration: 'line-through' } : {}),
                }}
                onClick={() => {
                  const cur = e.classes ?? all;
                  const next = cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id];
                  /*
                   * "Open to everyone" and "open to each one listed by name" are the
                   * same in physics but differ as edits: a list that equals the
                   * full set goes back to a "shared edge", otherwise adding a NEW
                   * class would silently leave it closed while the person saw all
                   * toggles on.
                   */
                  const isAll = next.length === all.length && all.every((x) => next.includes(x));
                  setEdge(stationId, i, { classes: isAll ? undefined : next });
                }}
              >{c.id}</button>
            );
          })}
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
            {e.classes === undefined
              ? 'всем'
              : e.classes.length === 0
                ? '🔴 никому — ребро мёртвое'
                : `только: ${e.classes.join(', ')}`}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * INPUT PANEL FOR THE BUSINESS DESCRIPTION OF A NODE (the GPI link).
 *
 * Before this panel the `BusinessInfo` fields lived in the model and survived a
 * file round trip, but no component in `apps/web/src` mentioned them — there was
 * nothing to fill them with.
 *
 * What must be visible here (and is locked by `business-panel.test.ts`):
 *  1. Every field with the QUESTION it answers: an acceptance field without the
 *     question "by what sign is the work accepted" gets filled with a wish.
 *  2. How much is filled as a NUMBER and what is missing BY NAME.
 *  3. What happens on export of an unfilled description — verbatim: GPI will put
 *     a placeholder function name, stage 0, cost 0, and the map will be empty in meaning.
 *  4. That the BUILD price and term are not edited here and why (they are
 *     maintained in GPI, the export is a merge by id).
 *
 * Texts do not change physics, so an edit does NOT reset the run.
 */
/*
 * ⚠ A PURE VIEW WITH PROPS, the wrapper is below. The reason is the one recorded in
 * `distribution-panel.test.ts`: on a server render a store-reading component
 * returns the INITIAL state, and a lock on such a panel would check the start
 * screen whatever the store holds. The split lets the content be locked.
 */
export function BusinessEditorView({ id, info, ready, onChange, branches = GPI_BRANCHES, branchesSource = null }: {
  id: string;
  info: BusinessInfo | undefined;
  ready: NodeReadiness;
  onChange: (patch: BusinessPatch) => void;
  /** domains of THIS tenant; by default — the six GPI defaults */
  branches?: ReadonlyArray<{ id: string; name: string }>;
  /** name of the source file of the domain list; null — the default list */
  branchesSource?: string | null;
}): JSX.Element {
  const total = BUSINESS_TEXT_FIELDS.length;
  const setBusiness = (_id: string, patch: BusinessPatch): void => onChange(patch);
  const st = { id };

  return (
    <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>🏷 Бизнес-описание (для карты GPI)</b>
        <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
          заполнено {ready.filled.length} из {total}
        </span>
      </div>
      {BUSINESS_TEXT_FIELDS.map((key: BusinessTextField) => (
        <div key={key} style={{ marginTop: 4 }}>
          <div className="row">
            <span style={{ width: 110 }}>{BUSINESS_FIELD_LABEL[key].label}</span>
            {key === 'branch' ? (
              /*
               * The domain is a LIST, not free text. `normalizeRoadmapBuild`
               * (`app.js:625`) accepts only these six ids and silently replaces
               * everything else with the system domain: a free string would land on
               * the map under a wrong branch, with nothing to notice it by.
               */
              <select
                style={{ font: 'inherit' }}
                value={info?.branch ?? ''}
                onChange={(ev) => setBusiness(st.id, { branch: ev.target.value })}
              >
                <option value="">— не задано —</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            ) : (
            <input
              style={{ flex: 1, minWidth: 140, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
              value={info?.[key] ?? ''}
              placeholder={BUSINESS_FIELD_LABEL[key].ask}
              onChange={(ev) => setBusiness(st.id, { [key]: ev.target.value })}
            />
            )}
          </div>
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginLeft: 110 }}>
            {BUSINESS_FIELD_LABEL[key].ask}
            {key === 'branch' && (
              branchesSource === null
                ? <> · <b>справочник ДЕФОЛТНЫЙ</b> (6 веток GPI). У тенанта со своими доменами он другой — загрузите выгрузку GPI в панели «Выгрузка в GPI»</>
                : <> · справочник тенанта из «{branchesSource}»: {branches.length} направлений</>
            )}
          </div>
        </div>
      ))}
      <div className="row" style={{ marginTop: 6 }}>
        <span style={{ width: 110 }}>Видит клиент</span>
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={info?.clientVisible === true}
            onChange={(ev) => setBusiness(st.id, { clientVisible: ev.target.checked })}
          />
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
            {ready.clientVisibleUnset
              ? 'не задано — GPI считает такой узел ВИДИМЫМ клиенту (у него умолчание true)'
              : info?.clientVisible === true
                ? 'да, шаг виден снаружи'
                : 'нет, внутренний шаг'}
          </span>
        </label>
      </div>
      {/*
        * The flag decides ONE GPI metric — manual labour, h/month. A model server
        * is both an operator and a bot; the engine does not tell them apart, and
        * the GPI aggregate "h/month freed" sums the nodes. Without the flag an
        * automatic step would bring dozens of "manual" hours onto the map, and the
        * conclusion about automation would be bought by that sum.
        */}
      <div className="row" style={{ marginTop: 6 }}>
        <span style={{ width: 110 }}>Делают люди</span>
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={info?.manual === true}
            onChange={(ev) => setBusiness(st.id, { manual: ev.target.checked })}
          />
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
            {info?.manual === true
              ? 'да — ручные часы уедут в GPI: занятость приборов × часов в месяце'
              : 'не отмечено — «Ручной труд, ч/мес» уедет ПУСТЫМ (ноль у GPI означает «ручного труда нет»)'}
          </span>
        </label>
      </div>
      {ready.missing.length > 0 && (
        <div className="note t-warn" style={{ marginTop: 6 }}>
          ⚠ Не заполнено: {ready.missing.map((k) => BUSINESS_FIELD_LABEL[k].label).join(', ')}. При выгрузке
          GPI подставит вместо них «Новая функция», stage 0, cost 0 — карта отрисуется и будет пустой по смыслу.
          {ready.missing.includes('outcome') && (
            <> <b>Кроме «Результата»: без него GPI ОТКЛОНИТ загрузку целиком</b> («нет законченного
            результата») — проверено живой загрузкой.</>
          )}
        </div>
      )}
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
        Стоимость и срок ПОСТРОЙКИ здесь не правятся: они ведутся в GPI и обязаны пережить загрузку модели,
        поэтому выгрузка — слияние по id, а не замена узла.
      </div>
    </div>
  );
}

/**
 * The step's "department" is a free name (the user defines the department list); the hint lists existing departments.
 * The edit is committed on Enter or blur: a new department is created once, not on every letter. Not physics: the run stays.
 * A pure view (like `BusinessEditorView`) — so that the render lock sees the content, not the initial store.
 */
export function DepartmentFieldView({ stationId, departments, current, onCommit, locked = false }: {
  stationId: string;
  departments: ReadonlyArray<{ id: string; title?: string }>;
  current: string | undefined;
  onCommit: (name: string) => void;
  /** STOP phase of a diagnosis — only a choice among existing departments (a new one cannot be created) */
  locked?: boolean;
}): JSX.Element {
  const shown = current === undefined ? '' : departments.find((d) => d.id === current)?.title ?? current;
  const listId = `dept-list-${stationId}`;
  const commit = (v: string): void => { if (v.trim() !== shown) onCommit(v); };
  if (locked) {
    return (
      <Field name="Отдел" unit="чей это шаг; до диагноза — только из заведённых отделов" code="department">
        <select
          data-testid="dept-select"
          style={{ width: 130, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
          value={current ?? ''}
          onChange={(ev) => onCommit(ev.target.value)}
        >
          <option value="">без отдела</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.title ?? d.id}</option>)}
        </select>
      </Field>
    );
  }
  return (
    <Field name="Отдел" unit="чей это шаг; передачи между отделами — в отчёте" code="department">
      <input
        key={`${stationId}:${shown}`}
        style={{ width: 130, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
        defaultValue={shown}
        placeholder="без отдела"
        list={listId}
        onBlur={(ev) => commit(ev.target.value)}
        onKeyDown={(ev) => { if (ev.key === 'Enter') commit((ev.target as HTMLInputElement).value); }}
      />
      <datalist id={listId}>
        {departments.map((d) => <option key={d.id} value={d.title ?? d.id} />)}
      </datalist>
    </Field>
  );
}

/**
 * The accepted assumption of a step "a queue before the shift is normal because…" (`stations[].queueUntilShift`) —
 * set, edit or clear (empty) by hand. The edit is committed on Enter or blur (like the step department). Not physics:
 * the run stays; L004 at the step does not vanish but says "accepted assumption". In the STOP phase — disabled with the lock label.
 */
export function QueueUntilShiftFieldView({ stationId, current, onCommit, locked = false }: {
  stationId: string;
  current: string | undefined;
  onCommit: (why: string) => void;
  locked?: boolean;
}): JSX.Element {
  const shown = current ?? '';
  const commit = (v: string): void => { if (v.trim() !== shown.trim()) onCommit(v); };
  return (
    <div data-queue-until-shift={stationId} style={{ marginTop: 8 }}>
      <Field name="Очередь до смены — норма, потому что…" unit={current !== undefined
        ? 'принятое допущение: находка «людей 0, а заявки приходят» остаётся, но называет его; пусто — снять'
        : 'пусто — не принято: часы без людей при живом потоке — находка проверки'} code="queueUntilShift">
        <input
          key={`${stationId}:${shown}`}
          aria-label="почему очередь до смены — норма"
          style={{ width: 180, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
          defaultValue={shown}
          maxLength={QUEUE_UNTIL_SHIFT_MAX}
          placeholder="напр.: ночью смены нет, заказы ждут утра"
          {...lockAttrs(locked)}
          onBlur={(ev) => commit(ev.target.value)}
          onKeyDown={(ev) => { if (ev.key === 'Enter') commit((ev.target as HTMLInputElement).value); }}
        />
      </Field>
    </div>
  );
}

/** Wrapper: store → the pure `BusinessEditorView`. The edit goes through `setBusiness` (bypassing run invalidation). */
function BusinessEditor({ st }: { st: SandboxStation }): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const setBusiness = useSandboxStore((s) => s.setBusiness);
  const domains = useSandboxStore((s) => s.gpiDomains);
  const domainsSource = useSandboxStore((s) => s.gpiDomainsSource);
  /*
   * Collapsed by default: measured, the GPI business description block took
   * 1193px of the 4032px left column (30%), standing between the node settings
   * and the rest. It is unrelated to training: it is an export to the GPI map.
   */
  return (
    <details className="panel" style={{ marginBottom: 'var(--sp-2)' }}>
      {/* The heading stands in the collapse HEADER itself: `visibleText` does not count
          as printed what lies inside a closed `details` (project rule), and the
          section lock honestly failed when the whole section was hidden. */}
      <summary style={{ cursor: 'pointer' }}>
        <b className="sec-title" style={{ margin: 0 }}>🏷 Бизнес-описание (для карты GPI)</b>
      </summary>
    <BusinessEditorView
      id={st.id}
      info={net.business?.[st.id]}
      ready={nodeReadiness(net, st.id)}
      onChange={(patch) => setBusiness(st.id, patch)}
      branches={branchesFor(domains)}
      branchesSource={domainsSource}
    />
    </details>
  );
}

/**
 * A settings row: WHAT we tune (in Russian), WHAT it is measured in and what the
 * field is called in the export. Unit and code are a hint layer: an expert turns them off with a switch.
 */
export function Field(
  { name, unit, code, children }: { name: string; unit?: string; code?: string; children: ReactNode },
): JSX.Element {
  return (
    <div className="field">
      <div className="field__label">
        {/* The export field name goes into the hover hint: on screen it is noise
            (a monospaced serviceMean used to hang under every field). */}
        <span className="field__name" title={code !== undefined ? `в выгрузке: ${code}` : undefined}>{name}</span>
        {/* The unit of measure is NOT a hint: without it the number is unreadable. */}
        {unit !== undefined && <span className="field__unit">{unit}</span>}
      </div>
      <div className="field__control">{children}</div>
    </div>
  );
}

/**
 * Unit label of the servers field: at a step on a shared pool the number of servers has no effect (people come from
 * the pool); the label says so in place of the unit, not in the control column.
 */
export function serversUnit(staffedBy: string | undefined): string {
  return staffedBy === 'pool' ? 'не действует: люди из пула' : 'сколько заявок в работе разом';
}

type StoreState = ReturnType<typeof useSandboxStore.getState>;
/**
 * The source window (SRC). Extracted from `Inspector` without hooks — so that a call can check that the flow marks
 * editor is in the window in any state (challenge, profile), instead of checking the source text.
 */
/**
 * Precision top-up: a checkbox next to the R field and how many replications were actually computed. Without it the
 * field showed "5" while the summary stood on 39 replications.
 */
export function AutoPrecisionField(): JSX.Element {
  const auto = useSandboxStore((s) => s.autoPrecision);
  const setAuto = useSandboxStore((s) => s.setAutoPrecision);
  const done = useSandboxStore((s) => s.result?.replications);
  return (
    <label className="pop__field" data-testid="auto-precision" title="прогон сам добавляет повторы, пока главные числа не перестанут зависеть от случая (±1%, хвост ±2%)">
      <input type="checkbox" checked={auto} onChange={(ev) => setAuto(ev.target.checked)} /> добирать точность
      {done !== undefined && <span className="muted"> · в прогоне {done}</span>}
    </label>
  );
}

/**
 * The spread shape for the same "mean + cv" pair. No choice — lognormal (the default); "as in queue calculators" —
 * gamma: at cv = 1 it is exactly exponential, and the answer matches Erlang.
 */
export function ShapeSelect({ value, onChange, disabled, testId, title }: {
  value: DistShape | undefined; onChange: (v: DistShape | undefined) => void; disabled?: boolean; testId?: string;
  /** lock label of the STOP phase (`lockAttrs`) */
  title?: string;
}): JSX.Element {
  return (
    // three states: "not chosen" (no field — listed among the assumptions as a tool rule) and two explicit choices
    <select data-testid={testId} disabled={disabled} title={title} value={value ?? ''} onChange={(ev) => {
      const v = ev.target.value;
      onChange(v === 'gamma' || v === 'lognormal' || v === 'weibull' || v === 'quantiles' ? v : undefined);
    }}>
      <option value="">не выбрана (длинный хвост)</option>
      <option value="lognormal">длинный хвост</option>
      <option value="gamma">как в калькуляторах очередей</option>
      <option value="weibull">Вейбулл</option>
      {/* a shape by quantiles comes from the journal (`ops apply-fit`) — it cannot be chosen by hand (no points), but it must be shown */}
      {value === 'quantiles' && <option value="quantiles">по квантилям журнала</option>}
    </select>
  );
}
/** Shape label: what it means at the current cv — in words, no formulas. */
export function shapeUnit(shape: DistShape | undefined, cv: number, inputErlang = true): string {
  // a match with Erlang — only if the input is exponential too; "Erlang-k" — only at cv < 1
  if (cv === 0) return 'ровно, без разброса — форма не действует';
  if (shape === 'gamma') {
    if (cv === 1) return inputErlang ? 'экспонента — ответ совпадёт с Эрлангом' : 'экспонента; с Эрлангом совпадёт, если и у входа «как в калькуляторах очередей», cv 1';
    return cv < 1 ? 'гамма: разброс меньше экспоненты (как Эрланг-k)' : 'гамма: разброс больше экспоненты';
  }
  if (shape === 'weibull') return cv === 1 ? 'Вейбулл при cv 1 — экспонента' : cv > 1 ? 'Вейбулл: много коротких и тяжёлый хвост' : 'Вейбулл: хвост легче экспоненты';
  if (shape === 'quantiles') return 'форма журнала: хвост как в данных, не длиннее максимума журнала; разброс задают точки';
  return 'логнормаль: редкие очень долгие случаи; с Эрлангом расходится';
}
/** The input is exponential (as in Erlang): own shape "gamma" at cv 1 and no hourly profile. */
export const inputIsErlang = (net: SandboxNet): boolean => net.source.profile === undefined && net.source.shape === 'gamma' && net.source.cv === 1;

/**
 * `locked` — STOP phase of a diagnosis: the store rejects a source edit (`setSource`), so the fields are disabled and
 * labelled. A prop, not a hook: the window is also called as a function (without hooks, `source-marks.test.ts`).
 */
export function SourceInspector({ net, challenge, setSource, locked = false }: { net: SandboxNet; challenge: StoreState['challenge']; setSource: StoreState['setSource']; locked?: boolean }): JSX.Element {
    return (
      <div className="panel">
        <h3>Источник SRC{(challenge || locked) && ' 🔒'}</h3>
        {locked && <div className="note t-warn" data-net-edit-lock="" style={{ marginBottom: 4 }}>🔒 λ, разброс, форма, профиль, терпение: {NET_EDIT_LOCK_TITLE}</div>}
        <div className="row"><span style={{ width: 110 }}>λ (интенсивность)</span>
          <NumInput disabled={challenge !== null || locked} value={net.source.lambda} onCommit={(v) => v !== undefined && setSource({ lambda: v })} /></div>
        <div className="row"><span style={{ width: 110 }}>CV межприхода</span>
          <NumInput disabled={challenge !== null || locked} value={net.source.cv} onCommit={(v) => v !== undefined && setSource({ cv: v })} /></div>
        <div className="row" title={shapeUnit(net.source.shape, net.source.cv)}><span style={{ width: 110 }}>Форма разброса</span>
          <ShapeSelect testId="shape-source" {...lockAttrs(locked, challenge !== null || net.source.profile !== undefined)} value={net.source.shape} onChange={(shape) => setSource({ shape })} /></div>
        {net.source.profile !== undefined && (
          <div className="muted" style={{ fontSize: 'var(--t-note)' }}>при профиле по часам приход пуассоновский — форма и cv не действуют</div>
        )}
        {challenge && (
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
            🔒 λ/cv залочены челленджем «{challenge.title}» — «✕ выйти из челленджа», чтобы разлочить.
          </div>
        )}
        {/* the mark, range and sources of λ and of the arrival spread — as for a step (earlier only in the file).
            Not disabled under a challenge: a mark describes the number, it is not physics (see SourceMarksEditor) */}
        <SourceMarksEditor />
        <SourceProfile disabled={challenge !== null || locked} />

        {/* patience. The trigger must be in the UI — otherwise the core does not exist for a person */}
        <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
          <div className="row">
            <span style={{ width: 110 }}>⏳ терпение</span>
            <NumInput
              disabled={challenge !== null || locked}
              value={net.source.patienceMean ?? 0}
              onCommit={(v) => setSource({ patienceMean: v !== undefined && v > 0 ? v : undefined })}
            />
            <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
              {net.source.patienceMean !== undefined && net.source.patienceMean > 0
                ? 'среднее время ожидания, после которого клиент уходит'
                : '0 = ждёт сколько угодно (как было)'}
            </span>
          </div>
          {net.source.patienceMean !== undefined && net.source.patienceMean > 0 && (
            <div className="note t-warn" style={{ marginTop: 4 }}>
              ⚠ Аналитический оверлей (Кингман) терпения НЕ знает: он считает, что дожидаются все,
              поэтому его Wq и очередь — <b>верхняя граница</b>, а при ρ≥1 он даёт ∞ там, где живая
              система просто теряет клиентов. Верь замеру DES и строке «ушли не дождавшись».
            </div>
          )}
        </div>

        <ClassesEditor />
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          Вход (route источника): {sourceRoute(net)}.
        </div>
        <CvCompare />
      </div>
    );
}

export function Inspector(): JSX.Element {
  const selectedId = useSandboxStore((s) => s.selectedId);
  const net = useSandboxStore((s) => s.net);
  const challenge = useSandboxStore((s) => s.challenge);
  const setSource = useSandboxStore((s) => s.setSource);
  const updateStation = useSandboxStore((s) => s.updateStation);
  const setLabel = useSandboxStore((s) => s.setLabel);
  const setDepartment = useSandboxStore((s) => s.setDepartment);
  const setEdge = useSandboxStore((s) => s.setEdge);
  const addEdge = useSandboxStore((s) => s.addEdge);
  const removeEdge = useSandboxStore((s) => s.removeEdge);
  const diagnosing = useStore((s) => s.phase === 'diagnosing');
  const netLocked = useNetEditLocked();
  const setQueueUntilShift = useSandboxStore((s) => s.setQueueUntilShift);

  if (selectedId === SANDBOX_SRC) return <SourceInspector net={net} challenge={challenge} setSource={setSource} locked={netLocked} />;

  const st = net.stations.find((s) => s.id === selectedId);
  if (!st) return <div className="panel muted">Кликни ноду на графе (или SRC) — здесь её микроменеджмент.</div>;

  const targets = [...net.stations.map((s) => s.id), SANDBOX_SINK];
  return (
    <div className="panel">
      <h3>Станция {st.id}</h3>
      {/*
        Field labels are in the language of the task, not of the data structure.
        They used to be "label", "serviceMean τ", "serviceCv", "inputCap": object
        field names that tell a person nothing and read as noise. The identifier
        stays — in the hint layer, so that it matches the export and the documentation.
      */}
      <Field name="Название" code="label">
        <input
          style={{ width: 130, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
          value={st.label ?? ''}
          onChange={(ev) => setLabel(st.id, ev.target.value)}
        />
      </Field>
      <DepartmentFieldView
        stationId={st.id}
        departments={net.departments ?? []}
        current={st.department}
        onCommit={(name) => setDepartment(st.id, name)}
        locked={diagnosing}
      />
      {/* in the STOP phase the store rejects a step edit (`updateStation`/`setEdge`/`addEdge`/`removeEdge`/
          `setStationPooled`) — the fields are disabled and labelled, not silently dead. Name and department are cosmetic and stay open */}
      {netLocked && <div className="note t-warn" data-net-edit-lock="" style={{ marginBottom: 4 }}>🔒 Время, разброс, форма, исполнители, места, связи: {NET_EDIT_LOCK_TITLE}</div>}
      <Field name="Время обслуживания" unit="τ, ед. времени" code="serviceMean">
        <NumInput disabled={netLocked} value={st.serviceMean} onCommit={(v) => v !== undefined && updateStation(st.id, { serviceMean: v })} />
      </Field>
      <Field name="Разброс времени" unit="CV: 0 — ровно; чем больше, тем сильнее разброс" code="serviceCv">
        <NumInput disabled={netLocked} value={st.serviceCv} onCommit={(v) => v !== undefined && updateStation(st.id, { serviceCv: v })} />
      </Field>
      {/* the caption "1 — like an exponential" was untrue — without a chosen shape cv 1 gives a lognormal */}
      <Field name="Форма разброса" unit={shapeUnit(st.shape, st.serviceCv, inputIsErlang(net))} code="shape">
        <ShapeSelect testId="shape-station" {...lockAttrs(netLocked)} value={st.shape} onChange={(shape) => updateStation(st.id, { shape })} />
      </Field>
      {/* the pool caption used to stand in the control column and squeezed the field name into a letter-by-letter
          column — now it is in the unit's place, under the name */}
      <Field name={`Исполнителей, 1…${MAX_SERVERS}`} unit={serversUnit(st.staffedBy)} code="servers">
        <NumInput
          int
          value={st.servers}
          disabled={st.staffedBy === 'pool' || netLocked}
          onCommit={(v) => v !== undefined && updateStation(st.id, { servers: v })}
        />
      </Field>
      <Field name="Мест ожидания" unit="пусто = очередь без ограничения" code="inputCap">
        <NumInput int disabled={netLocked} value={st.inputCap} placeholder="∞" onCommit={(v) => updateStation(st.id, { inputCap: v })} />
      </Field>

      <PoolSwitch st={st} locked={netLocked} />
      {st.staffedBy !== 'pool' && <StaffingEditor st={st} locked={netLocked} />}
      <ApprovalEditor st={st} locked={netLocked} />
      <MeetingEditor st={st} locked={netLocked} />
      {(st.staffing !== undefined || st.staffedBy === 'pool' || st.queueUntilShift !== undefined) && (
        <QueueUntilShiftFieldView stationId={st.id} current={st.queueUntilShift} locked={netLocked}
          onCommit={(why) => setQueueUntilShift(st.id, why)} />
      )}

      {/* "outgoing edges (Σprob = 1)" is graph language; the code goes into the hint */}
      <div className="muted" style={{ fontSize: 'var(--t-note)', margin: '8px 0 2px' }} title="исходящие рёбра, Σprob = 1">Куда дальше — доли в сумме 1:</div>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <tbody>
          {st.out.map((e, i) => (
            <tr key={i}>
              <td>
                <select
                  {...lockAttrs(netLocked)}
                  value={e.to}
                  style={{ font: 'inherit' }}
                  onChange={(ev) => setEdge(st.id, i, { to: ev.target.value })}
                >
                  {targets.map((t) => <option key={t} value={t}>{targetName(t, net)}</option>)}
                </select>
              </td>
              <td><NumInput width={60} disabled={netLocked} value={e.prob} onCommit={(v) => v !== undefined && setEdge(st.id, i, { prob: v })} /></td>
              <td>
                <button
                  {...lockAttrs(netLocked, false, e.retry ? 'убрать повторы при сбое' : 'повторять при сбое: несколько попыток с паузой, после последней — в потери (DLQ)')}
                  aria-label={e.retry ? 'убрать повторы при сбое' : 'добавить повторы при сбое'}
                  style={e.retry ? { background: 'var(--accent-wash)', borderColor: 'var(--accent-line)' } : undefined}
                  onClick={() =>
                    setEdge(st.id, i, {
                      retry: e.retry
                        ? undefined
                        : { maxAttempts: 4, backoff: { kind: 'expo', base: 1, factor: 2, cap: 16, jitter: 'full' } },
                    })
                  }
                >🔁</button>
              </td>
              <td><button {...lockAttrs(netLocked, st.out.length <= 1, 'убрать эту связь')} aria-label={`убрать связь на ${targetName(e.to, net)}`} onClick={() => removeEdge(st.id, i)}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <EdgeClassToggles stationId={st.id} out={st.out} classes={net.source.classes ?? []} setEdge={setEdge} locked={netLocked} />
      {st.out.map((e, i) =>
        e.retry ? <RetryEditor key={`r${i}`} stationId={st.id} index={i} edge={e} setEdge={setEdge} locked={netLocked} /> : null,
      )}
      <div className="row" style={{ marginTop: 4 }}>
        <button {...lockAttrs(netLocked, false, 'добавить исходящее ребро')} onClick={() => addEdge(st.id)}>+ куда ещё</button>
      </div>
      <BusinessEditor st={st} />
    </div>
  );
}

/** The target of a link is the step name (id in brackets), the exit is shown as an exit, not as "SINK". */
export function targetName(t: string, net: SandboxNet): string {
  if (t === SANDBOX_SINK) return 'выход';
  // roads and joins are also shown by name
  const lbl = [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])].find((s) => s.id === t)?.label?.trim();
  return lbl ? `${lbl} (${t})` : t;
}

/* ── таблица результатов: DES против аналитики ── */

/** NaN → '—' (no data), ±Infinity → '∞'; the logic is in sandbox.fmtMetric (testable). */
const fmt = fmtMetric;

/**
 * Summary by PEOPLE and a FRAME instead of a missing formula.
 *
 * Two blocks in one: (1) who worked how much and on how many lines of work —
 * quantities that exist with a shared pool, unlike a station's ρ;
 * (2) the `poolFrame` — what analytics may say when no exact number exists.
 * A blank here would read as "all is well".
 */
/**
 * Summary BY CLASS and the conservation law on a MEASUREMENT.
 *
 * The main thing is the line "shifting, not speeding up": Σ ρ_k·Wq_k from the
 * measurement versus the invariant ρR/(1−ρ) computed from residual work. If
 * priorities are rearranged, the class waits drift apart while this sum stays —
 * the only way to show that capacity was not added.
 */
function ClassResults(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  if (!result) return null;
  /**
   * The FIRST station with classes used to be taken and not named. On a tandem
   * the second station with a 205% residual was simply not shown, while the shown
   * 13.6% was printed with the same text "the right-hand side does not depend on
   * the discipline" — the screen confirmed the theory where it was being refuted.
   * Now there is a block for EVERY station with classes, with a name and a verdict.
   */
  const withClasses = result.perStation.filter((p) => p.byClass !== undefined);
  if (withClasses.length === 0) return null;
  return (
    <>
      {withClasses.map((st) => <ClassResultsAt key={st.id} st={st} net={net} />)}
    </>
  );
}

function ClassResultsAt(
  { st, net }: { st: SandboxStationResult; net: SandboxNet },
): JSX.Element {
  const frame = classFrame(net, st.id);
  const wqMeasured: Record<string, number> = {};
  for (const c of st.byClass!) wqMeasured[c.id] = c.Wq;
  const conservation = frame ? classConservationOfMeasured(net, wqMeasured, st.id) : null;
  // per-class analytics may REFUSE (fork, rules, pool, multitasking).
  // The measurement stays — the table is drawn, and the reference column is honestly empty.
  const cobham = frame?.cobham;
  /**
   * `lossyUpstream` used to be a flag of the WHOLE NETWORK, while the verdict text
   * claimed "upstream of THIS station". On a single station that is itself the
   * entry the screen sent the user to fix a non-existent upstream (measured in a
   * live browser: λ=0.9, patience 2, one station — "gap 95.5%, λ of this station is
   * overstated", although λ_S1 = λ of the source exactly).
   *
   * Now losses are split: AT this station (they distort the measured Wq — it is over
   * those who were served) and UPSTREAM (they distort λ of the reference).
   *
   * ⚠ "Upstream" here is an approximation: if the network has losses and the
   * station is not the entry, some of them are assumed to happen before it. An
   * exact reachability analysis is deliberately not built — it would not change
   * the conclusion, and erring towards "naming an extra cause" is safer than silence.
   */
  const atEntry = st.id === sourceRoute(net);
  const hasLosses = (net.source.patienceMean ?? 0) > 0
    || net.stations.some((s) => s.inputCap !== undefined || s.out.some((e) => e.retry !== undefined));
  const verdict = conservation?.applicable === true
    ? conservationVerdict(conservation.gap, {
      atEntry,
      lossesHere: (net.source.patienceMean ?? 0) > 0 && (st.byClass ?? []).some((c) => (c.abandonedCls ?? 0) > 0),
      lossesUpstream: hasLosses && !atEntry,
      staffing: net.stations.some((s) => s.staffing !== undefined),
      sourceCv: net.source.cv,
    })
    : null;

  return (
    <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
      <b className="t-warn">🎫 Классы на станции «{st.id}»: приоритет ПЕРЕКЛАДЫВАЕТ ожидание, а не создаёт мощность.</b>
      {/*
        THE "LEFT" COLUMN WAS PHYSICALLY BEYOND THE WINDOW EDGE. Measured in a
        1920 window: table scrollWidth 447 in a container of clientWidth 344,
        overflow-x: visible — no scroll, the cell took 1932–2009, i.e. entirely
        outside. And right below stood a warning to look at that column,
        "otherwise the conclusion will be the opposite of the truth" — with
        nothing to look at. Project rule: wide content scrolls INSIDE its
        container, the page does not move horizontally.
      */}
      <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, minWidth: 460 }}>
        <tbody>
          <tr className="muted">
            <td>класс</td><td>приоритет</td><td>Wq замер</td><td>Wq≈Cobham</td>
            <td>p95 ожидания</td><td>обслужено</td>
            {/*
              The "left" column is the denominator of Wq. Without it "the lowest
              class is dropped" reads as "the lowest class waits briefly".
            */}
            {st.byClass!.some((c) => c.abandonedCls !== undefined) && <td>ушли, не дождавшись</td>}
          </tr>
          {st.byClass!.map((c) => {
            const f = cobham?.classes.find((x) => x.id === c.id);
            return (
              <tr key={c.id}>
                <td>{c.id}</td>
                <td>{c.priority}</td>
                <td><b>{fmt(c.Wq, 2)}</b></td>
                {/*
                  Starvation is not a cliff at σ=1. At σ=0.97 "254.6" used to be
                  printed here without a single caveat, although two percentage
                  points of utilisation change this number one and a half times.
                */}
                <td className={f?.starved === true || f?.nearStarved === true ? 't-warn' : 'muted'}>
                  {f === undefined ? '—' : f.starved ? 'ГОЛОДАЕТ' : fmt(f.Wq, 2)}
                  {/*
                    The text here said "the multiplier 1/(1−σ) is above 20", while
                    the core wrote the criterion through 1/((1−σ_prev)(1−σ)) — two
                    different justifications under one threshold. The caption now
                    names EXACTLY the criterion by which the flag is set.
                  */}
                  {f?.nearStarved === true && (
                    <span title="добавь к загрузке два процентных пункта — и это ожидание вырастет минимум в полтора раза; такое число нельзя читать как оценку">
                      {' '}⚠ на грани голодания
                    </span>
                  )}
                </td>
                <td>{fmt(c.WqP95, 1)}</td>
                <td className="muted">
                  {fmt(c.served, 0)}
                  {/*
                    One "starved" replication used to erase the others, and the
                    row came out self-contradictory — "served 11 · Wq — · p95 —".
                    Now the mean is computed over replications WITH DATA, and
                    their number is stated right here.
                  */}
                  {c.replicationsWithData < c.replications && (
                    <span className="t-warn" title="в остальных репликациях класс не обслужился ни разу — ожидание усреднено только по тем, где данные есть">
                      {' '}(данные в {c.replicationsWithData} из {c.replications} реп.)
                    </span>
                  )}
                </td>
                {st.byClass!.some((x) => x.abandonedCls !== undefined) && (
                  <td className={(c.abandonedCls ?? 0) > 0 ? 't-warn' : 'muted'}>
                    {fmt(c.abandonedCls ?? Number.NaN, 0)}
                    {/*
                      The `c.served > 0` conjunct did not protect from division by
                      zero (the denominator is already > 0 by the first condition),
                      but it suppressed the "(100%)" label exactly for the class that
                      leaves ENTIRELY — i.e. for the most affected one.
                    */}
                    {(c.abandonedCls ?? 0) > 0 && (
                      <span className="muted">
                        {' '}({((c.abandonedCls! / (c.abandonedCls! + c.served)) * 100).toFixed(0)}%)
                      </span>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      {conservation?.applicable === true && verdict !== null && (
        <div style={{ marginTop: 4 }}>
          Σ ρ<sub>k</sub>·Wq<sub>k</sub> = <b>{fmt(conservation.weighted, 2)}</b> против инварианта{' '}
          <b>{fmt(conservation.invariant, 2)}</b> — <b className={verdict.ok ? undefined : 't-warn'}>{verdict.text}</b>
          <div className="muted" style={{ marginTop: 2 }}>
            {verdict.ok
              ? 'Правая часть НЕ зависит от дисциплины. Переставь приоритеты и прогони снова: ожидание '
                + 'каждого класса изменится, а эта сумма — нет. Вот и вся цена «пропустить вперёд».'
              : 'Пока невязка такая, читать эту строку как подтверждение закона НЕЛЬЗЯ — сначала разберись, '
                + 'почему сцена вышла за предпосылки.'}
          </div>
        </div>
      )}
      {conservation !== null && !conservation.applicable && (
        <div className="muted" style={{ marginTop: 4 }}>{conservation.reason}</div>
      )}
      {st.byClass!.some((c) => (c.abandonedCls ?? 0) > 0) && (
        <div className="muted" style={{ marginTop: 4 }}>
          ⚠ Wq в этой таблице считается по ДОЖДАВШИМСЯ. Класс, который уходит не дождавшись,
          выглядит «быстрым» именно потому, что его роняют — смотри колонку «ушли» рядом с
          ожиданием, иначе вывод будет обратным правде.
        </div>
      )}
      {/*
        This text used to be printed TWICE in a row — both as the reason for the
        refusal of the conservation law and here. The same paragraph twice reads
        as a tool failure, not as an explanation.
      */}
      {frame?.unavailable !== undefined && conservation?.reason !== frame.unavailable && (
        <div className="muted" style={{ marginTop: 4 }}>
          📐 Эталон по классам недоступен: {frame.unavailable}
        </div>
      )}
      {/*
        Starvation MEASURED by the engine used to be announced only through the
        analytics. The banner hung on `cobham.starved`, and on a network without
        a reference (fork, pool, shifts, servers>1) a class with `served = 0`
        passed SILENTLY — the same fact was named or hushed depending on whether
        a formula exists. A measured fact must not depend on a formula.
      */}
      {/*
        Zero served used to be explained by ONE reason — "capacity does not reach
        them" — and sent people to fix servers where they had themselves closed
        an edge by request type. The reason is now computed
        (`zeroServedReason`), not assumed.
      */}
      {st.byClass!.some((c) => c.served === 0) && (() => {
        const zero = st.byClass!.filter((c) => c.served === 0);
        const noRoute = zero.filter((c) => zeroServedReason(net, st.id, c.id) === 'no-route');
        const starved = zero.filter((c) => zeroServedReason(net, st.id, c.id) === 'starved');
        const list = (cs: typeof zero): string => cs.map((c) => `«${c.id}»`).join(', ');
        return (
          <div className="t-warn" style={{ marginTop: 4 }}>
            {noRoute.length > 0 && (
              <div>
                ⚠ ЗАМЕР: класс{noRoute.length > 1 ? 'ы' : ''} {list(noRoute)} сюда НЕ МАРШРУТИЗИРУЮТСЯ —
                рёбра на этот узел для них закрыты. Ноль здесь не про мощность и не про ожидание:
                это следствие маршрута, который задали вы. Прочерк означает «нет данных», а не ноль.
              </div>
            )}
            {starved.length > 0 && (
              <div>
                ⚠ ЗАМЕР: класс{starved.length > 1 ? 'ы' : ''} {list(starved)}{' '}
                не обслужил{starved.length > 1 ? 'ись' : 'ся'} НИ РАЗУ за окно, хотя маршрут сюда открыт.
                Это не «долгое ожидание» — до них не доходит мощность. Прочерк в колонках означает
                «нет данных», а не ноль.
              </div>
            )}
          </div>
        );
      })()}
      {cobham?.classes.some((c) => c.starved) && (
        <div className="t-warn" style={{ marginTop: 4 }}>
          ⚠ Низший класс ГОЛОДАЕТ: мощности до него не доходит. Это не «большое ожидание», а
          отсутствие обслуживания — числом такое показывать нельзя.
        </div>
      )}
    </div>
  );
}

/** Approval after a step — share of requests, who approves, how long it takes. */
function ApprovalEditor({ st, locked = false }: { st: SandboxStation; locked?: boolean }): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const updateStation = useSandboxStore((s) => s.updateStation);
  return <ApprovalEditorView st={st} people={(net.resources ?? []).map((r) => ({ id: r.id, label: r.label?.trim() || r.id }))}
    onChange={(approval) => updateStation(st.id, { approval })} locked={locked} />;
}

export function ApprovalEditorView({ st, people, onChange, locked = false }: {
  st: SandboxStation;
  people: ReadonlyArray<{ id: string; label: string }>;
  onChange: (a: SandboxStation['approval']) => void;
  /** STOP phase — `updateStation` rejects the edit, the fields are disabled */
  locked?: boolean;
}): JSX.Element {
  const a = st.approval;
  return (
    <div className="approval-editor" data-approval-editor={st.id} style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>✍ Согласование после шага</b>
        {a === undefined
          ? <button {...lockAttrs(locked, people.length === 0, people.length === 0 ? 'согласует человек пула — сначала добавь людей' : 'части заявок после шага нужно согласование')}
            onClick={() => onChange({ share: 0.5, by: people[0]!.id, mean: 0.25 })}>+ согласование</button>
          : <button {...lockAttrs(locked, false, 'убрать согласование')} onClick={() => onChange(undefined)}>✕</button>}
      </div>
      {a === undefined && people.length === 0 && <div className="note muted">Согласует человек пула — добавь людей в «Люди».</div>}
      {a !== undefined && (
        <div className="note" style={{ display: 'grid', gridTemplateColumns: 'auto auto', gap: '4px 8px', alignItems: 'center', marginTop: 4 }}>
          <span>доля заявок, 0…1</span>
          <NumInput width={62} disabled={locked} value={a.share} onCommit={(v) => v !== undefined && onChange({ ...a, share: v })} />
          <span>кто согласует</span>
          <select {...lockAttrs(locked)} value={a.by} style={{ font: 'inherit' }} onChange={(e) => onChange({ ...a, by: e.target.value })}>
            {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <span>время согласования</span>
          <NumInput width={62} disabled={locked} value={a.mean} onCommit={(v) => v !== undefined && onChange({ ...a, mean: v })} />
          <span>разброс (cv)</span>
          <NumInput width={62} disabled={locked} value={a.cv} placeholder="1" onCommit={(v) => onChange(v === undefined ? (({ cv: _c, ...rest }) => rest)(a) : { ...a, cv: v })} />
        </div>
      )}
    </div>
  );
}

/** One-page report — anonymised by default; printed to PDF by the browser, Markdown — as a file. */
function OnePagerPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const result = useSandboxStore((s) => s.result);
  const economics = useSandboxStore((s) => s.economics);
  const decision = useSandboxStore((s) => s.decision);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const [anonymize, setAnonymize] = useState(true);
  const [busy, setBusy] = useState(false);
  // "what to change — model levers" — on a button; the search and the card are the same as in the decision tab
  // (`buildLeverCard`, one store), the section is built by the code shared with `ops report --levers` (`reportLeversSection`)
  const leverCardSt = useSandboxStore((s) => s.leverCard);
  const leverBusy = useSandboxStore((s) => s.decisionRunning);
  const buildLeverCard = useSandboxStore((s) => s.buildLeverCard);
  // what was computed on a button is stored with a binding to the model and the run, and survives a reload
  const live = useReportStore((s) => s.live);
  const saved = useReportStore((s) => s.saved);
  useEffect(ensureReportSaved, []);
  const run = { seed, warmup, horizon, replications };
  const got = reportCalcFor({ live, saved }, net, run, result);
  const input0 = onePagerFromRun({
    // replications — those actually computed (top-up), not the field value
    net, result, economics, decision, run: { seed, replications: result?.replications ?? replications, warmup, horizon },
    title: 'Отчёт по процессу', date: new Date().toLocaleDateString('ru-RU'), anonymize,
  });
  // the same sections as in `ops report` (the shared report-sections module) — on a button: the tornado is heavy
  const usable = got.state === 'fresh' || got.state === 'saved';
  const leverErr = useSandboxStore((s) => s.leverCardError);
  const levers = reportLeversState(net, { seed, replications, warmup, horizon }, leverCardSt, leverBusy, leverErr);
  const input = reportPanelInput(input0, net, usable ? got.data : null, levers.section);
  const compute = async (): Promise<void> => {
    if (result === null) return;
    setBusy(true);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    try {
      const x = computeReportExtras(net, result, run);
      useReportStore.getState().put(net, reportKey(net, run, result.replications), x);
      // departments and motivation from the report — the same as in the departments tab (and the canvas badges)
      useOrgStore.getState().put(net, orgKey(net, run, result.replications), x.dm);
    } finally {
      setBusy(false);
    }
  };
  return (
    <OnePagerView input={input} onToggle={setAnonymize}
      extrasState={busy ? 'busy' : got.state}
      robustBasis={got.data?.robust == null ? undefined : robustBasis({ metric: ROBUST_METRIC, shiftPct: ROBUST_SHIFT_PCT, R: Math.max(2, Math.round(replications)), inputSamples: got.data.robust.input?.samples ?? null })}
      onCompute={() => void compute()}
      levers={{ state: levers.state, onBuild: () => { void buildLeverCard(); } }}
      onPrint={() => {
        const w = window.open('', '_blank');
        if (w === null) return;
        w.document.write(onePagerHtml(input));
        w.document.close();
      }}
      onMarkdown={() => triggerDownload('otchet.md', onePagerMarkdown(input))} />
  );
}

/** Computed on a button; which model and run it belongs to — the key in `report-store`. */
export type { ReportExtras } from '../report-store.js';

/** The same calculations as `ops report`: tornado over ranges + input spread (R — the replications field, as in the CLI), departments and motivation. */
export function computeReportExtras(net: SandboxNet, result: { replications: number }, w: { seed: number; warmup: number; horizon: number; replications: number }): ReportExtras {
  const { rep, robustness } = modelRobustnessOf(net, w, w.replications);
  return {
    robust: robustness,
    robustness: robustness === null ? null : robustnessLines(robustness),
    robustnessRefusal: rep.refusal ?? null,
    dm: departmentsAndMotivation(net, { seed: w.seed, warmup: w.warmup, horizon: w.horizon, replications: result.replications }),
  };
}

/** State of the levers section in the report panel — what to show and whether a search is possible. */
export type ReportLeversState = 'no-levers' | 'none' | 'busy' | 'fresh' | 'stale' | 'refused';

/**
 * The panel's levers section — only from a card of THE SAME model and THE SAME run (seed, replications, window; as the
 * decision tab); otherwise — stale, no section. The card is shared with the decision tab (one store).
 */
export function reportLeversState(
  net: SandboxNet, run: LeverRun, lc: { net: SandboxNet; run: LeverRun; card: LeverCard } | null, busy: boolean,
  /** search refusal from the store (`leverCardError`) — a "no data: lever search refused: …" section (wording — `reportLeversSection`) */
  err: { net: SandboxNet; run: LeverRun; error: string } | null = null,
): { state: ReportLeversState; section: OnePagerSection | null } {
  if ((net.levers ?? []).length === 0) return { state: 'no-levers', section: null };
  if (busy) return { state: 'busy', section: null };
  if (lc === null) {
    if (err === null) return { state: 'none', section: null };
    // the refusal is about the same model and run, otherwise it is about something else: stale, like the card
    if (err.net !== net || !sameLeverRun(err.run, run)) return { state: 'stale', section: null };
    const r = reportLeversSection(net, { error: err.error });
    return { state: 'refused', section: { title: r.title, lines: r.lines } };
  }
  if (lc.net !== net || !sameLeverRun(lc.run, run)) return { state: 'stale', section: null };
  const r = reportLeversSection(net, { card: lc.card });
  return { state: 'fresh', section: { title: r.title, lines: r.lines } };
}

/**
 * Panel input: robustness (if computed), departments and motivation (if computed), model levers (if searched —
 * before "where the numbers come from", as in `ops report --levers`) and "where the numbers come from" (always — cheap).
 */
export function reportPanelInput(input0: OnePagerInput, net: SandboxNet, x: ReportExtras | null, levers: OnePagerSection | null = null): OnePagerInput {
  const who = reportWho(net, input0);
  const ds = x?.dm == null ? null : departmentSections(net, x.dm.dep, x.dm.mot, who);
  // anonymised mode — the same path as `ops report` (`netAnonymizer`): both labels and people ids
  const D = input0.anonymize ? netAnonymizer(net) : <T,>(v: T): T => v;
  return {
    ...input0,
    ...(x?.robustness != null ? { robustness: D(x.robustness) } : {}),
    extra: D([
      ...(x?.robustnessRefusal != null ? [{ title: 'На чём держится вывод', lines: [`Не посчитано: ${x.robustnessRefusal}`] }] : []),
      ...(ds !== null ? [ds.dep, ...(ds.mot !== null ? [ds.mot] : [])] : []),
      // lever labels with people names — through the same anonymisation as the other sections
      ...(levers !== null ? [levers] : []),
      labelsSection(reportLabelsFor(net, input0)),
    ]),
  };
}

const FOLDED = new Set(['Откуда числа (метки)']);

export function OnePagerView({ input, onToggle, onPrint, onMarkdown, extrasState = 'none', onCompute, robustBasis, levers }: {
  input: OnePagerInput;
  onToggle: (anonymize: boolean) => void;
  onPrint: () => void;
  onMarkdown: () => void;
  /** the "holds / measure", departments and role motivation sections — whether they are computed for the current model */
  extrasState?: 'no-run' | 'none' | 'busy' | 'fresh' | 'saved' | 'stale';
  onCompute?: () => void;
  /** which input "holds" was computed on (the same wording as the label in the sensitivity tab) */
  robustBasis?: string;
  /** "what to change — model levers" on a button (the search is the same as in the decision tab) */
  levers?: { state: ReportLeversState; onBuild: () => void };
}): JSX.Element {
  const A = input.anonymize ? anonymizer(input.people, input.steps) : (t: string): string => t;
  const item = (sec: { title: string }, l: string, k: number): JSX.Element => {
    const hyp = sec.title === 'Мотивация ролей' && isHypothesisLine(l);
    const nested = l.startsWith('  ');
    return (
      <li key={k} className={hyp || l.startsWith('⚠') ? 't-warn' : undefined} data-hypothesis={hyp ? '' : undefined}
        style={nested ? { listStyle: 'circle', marginLeft: 14 } : undefined}>
        {hyp && <span className="badge" title="дохода в модели нет — вывод по симптомам, а не посчитан" style={{ border: '1px solid var(--warn-line)', borderRadius: 6, padding: '0 4px', marginRight: 4, fontSize: 'var(--t-note)' }}>гипотеза, не расчёт</span>}
        {A(nested ? l.trim() : l)}
      </li>
    );
  };
  return (
    <div className="panel" data-testid="onepager" style={{ marginTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <b>📄 Отчёт на одну страницу</b>
        <label className="note"><input type="checkbox" checked={input.anonymize} onChange={(e) => onToggle(e.target.checked)} /> без имён людей</label>
        <span className="row" style={{ gap: 6 }}>
          <button onClick={onPrint} title="страница A4 в новом окне — «Печать → Сохранить как PDF»">🖨 Печать / PDF</button>
          <button onClick={onMarkdown}>⤓ Markdown</button>
        </span>
      </div>
      {onCompute !== undefined && (
        <div className="row note" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }} data-report-extras={extrasState}>
          <button disabled={extrasState === 'no-run' || extrasState === 'saved' || extrasState === 'busy'} onClick={onCompute}
            title="торнадо по вилкам и разброс входа, прогон с журналом визитов — как `ops report`">
            {extrasState === 'busy' ? '⏳ считаю…' : extrasState === 'fresh' || extrasState === 'saved' ? '↻ Пересчитать' : '∑ Посчитать: на чём держится вывод, отделы, мотивация'}
          </button>
          <span className="muted">
            {extrasState === 'no-run' ? 'сначала прогон'
              : extrasState === 'saved' ? '💾 сохранено: разделы ниже посчитаны для этой модели и прогона до перезагрузки; ▶ прогон схемы сверит повторы (другие — «устарело»)'
              : extrasState === 'stale' ? '⚠ модель или прогон изменились — разделы ниже устарели, пересчитай'
                : extrasState === 'fresh' ? 'посчитано для текущей модели и прогона'
                  : 'тяжёлый расчёт (несколько десятков прогонов) — по кнопке'}
          </span>
          {robustBasis !== undefined && (extrasState === 'fresh' || extrasState === 'saved') && (
            <span className="muted" data-report-robust-basis="">«На чём держится вывод»: {robustBasis.replace(/^Вход: /, 'вход — ')}</span>
          )}
        </div>
      )}
      {levers !== undefined && (
        <div className="row note" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }} data-report-levers={levers.state}>
          <button disabled={levers.state === 'no-levers' || levers.state === 'busy'} onClick={levers.onBuild}
            title={levers.state === 'no-levers' ? REPORT_NO_LEVERS : 'перебор рычагов модели (net.levers) — тот же, что `ops report --levers` и вкладка «Решение»'}>
            {levers.state === 'busy' ? '⏳ считаю…' : levers.state === 'fresh' ? '↻ Перебрать рычаги заново' : '⚖ Что изменить — рычаги модели'}
          </button>
          <span className="muted">
            {levers.state === 'no-levers' ? `раздела не будет: ${REPORT_NO_LEVERS}`
              : levers.state === 'busy' ? 'идёт перебор (или артефакт решения) — дождитесь конца'
                : levers.state === 'stale' ? '⚠ модель или прогон изменились после перебора — раздел «Что изменить» устарел, переберите заново'
                  : levers.state === 'fresh' ? 'раздел «Что изменить» ниже — перебран для этой модели и прогона'
                    // the refusal reason is in the section below (the same words as in `ops report --levers`)
                    : levers.state === 'refused' ? '⛔ перебор отказан — причина в разделе «Что изменить» ниже; поправьте рычаги и переберите'
                    : 'перебор каждого набора рычагов (несколько прогонов на набор) — по кнопке'}
          </span>
        </div>
      )}
      {onePagerSections(input).map((sec) => {
        const list = <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{sec.lines.map((l, k) => item(sec, l, k))}</ul>;
        return FOLDED.has(sec.title)
          ? (
            <details key={sec.title} className="note" style={{ marginTop: 6 }} data-section={sec.title}>
              <summary><b>{sec.title}</b> <span className="muted">— {sec.lines.filter((l) => !l.startsWith('  ')).length} чисел</span></summary>
              {list}
            </details>
          )
          : (
            <div key={sec.title} className={sec.title.startsWith('⚠') ? 'note t-warn' : 'note'} style={{ marginTop: 6 }} data-section={sec.title}>
              <b>{sec.title}</b>
              {list}
            </div>
          );
      })}
    </div>
  );
}

/** Meeting after a step — share of requests, rhythm (how often, when the first one is), time to a decision. */
function MeetingEditor({ st, locked = false }: { st: SandboxStation; locked?: boolean }): JSX.Element {
  const updateStation = useSandboxStore((s) => s.updateStation);
  return <MeetingEditorView st={st} onChange={(meeting) => updateStation(st.id, { meeting })} locked={locked} />;
}

export function MeetingEditorView({ st, onChange, locked = false }: {
  st: SandboxStation;
  onChange: (m: SandboxStation['meeting']) => void;
  /** STOP phase — `updateStation` rejects the edit, the fields are disabled */
  locked?: boolean;
}): JSX.Element {
  const m = st.meeting;
  return (
    <div className="meeting-editor" data-meeting-editor={st.id} style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>🗓 Решение на планёрке</b>
        {m === undefined
          ? <button {...lockAttrs(locked, false, 'части заявок после шага нужно решение, которое принимают только на планёрке')}
            onClick={() => onChange({ share: 0.3, period: 24, at: 10, mean: 0.5 })}>+ планёрка</button>
          : <button {...lockAttrs(locked, false, 'убрать планёрку')} onClick={() => onChange(undefined)}>✕</button>}
      </div>
      {m !== undefined && (
        <div className="note" style={{ display: 'grid', gridTemplateColumns: 'auto auto', gap: '4px 8px', alignItems: 'center', marginTop: 4 }}>
          <span className="muted" style={{ gridColumn: '1 / -1' }}>время модели от начала прогона: при часах «первая 10» — 10:00 первого дня</span>
          <span>доля заявок, 0…1</span>
          <NumInput width={62} disabled={locked} value={m.share} onCommit={(v) => v !== undefined && onChange({ ...m, share: v })} />
          <span>как часто (период)</span>
          <NumInput width={62} disabled={locked} value={m.period} onCommit={(v) => v !== undefined && onChange({ ...m, period: v })} />
          <span>когда первая</span>
          <NumInput width={62} disabled={locked} value={m.at} onCommit={(v) => v !== undefined && onChange({ ...m, at: v })} />
          <span>решение через</span>
          <NumInput width={62} disabled={locked} value={m.mean} onCommit={(v) => v !== undefined && onChange({ ...m, mean: v })} />
        </div>
      )}
    </div>
  );
}

/** Meeting summary — how many wait for a decision, decisions per meeting, share of the lead time. */
function MeetingResults(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  if (result === null) return null;
  return <MeetingResultsView rows={result.perMeeting ?? []} />;
}

export function MeetingResultsView({ rows }: { rows: ReadonlyArray<MeetingSummary> }): JSX.Element | null {
  if (rows.length === 0) return null;
  const pct = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : 'не измерено');
  return (
    <div className="panel" data-testid="meeting-results" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
      <b>🗓 Планёрки: сколько стоит ритм решений</b>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
        <tbody>
          <tr className="muted">
            <td>после шага</td><td>ритм</td><td>решений за окно</td><td>планёрок</td>
            <td>решений на планёрке</td><td>ждут решения</td><td>доля пути</td>
          </tr>
          {rows.map((r) => (
            <tr key={r.station} data-meeting-row={r.station}>
              <td>{r.label}</td>
              <td>{`раз в ${r.period.toLocaleString('ru-RU')}, первая в ${r.at.toLocaleString('ru-RU')}`}</td>
              <td>{fmt(r.decided, 0)}</td>
              <td>{fmt(r.meetings, 0)}</td>
              <td>{fmt(r.perMeeting)}</td>
              <td>{fmt(r.waitMean)}</td>
              <td>{pct(r.leadShare)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="note muted">Ожидание планёрки видно только здесь: теплокарта, «узкое место» и запись прогона показывают шаги.</div>
    </div>
  );
}

/** Approval summary — how much a request loses, what share of the lead time, the approver's utilisation. */
function ApprovalResults(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  if (result === null) return null;
  return <ApprovalResultsView rows={result.perApproval ?? []} />;
}

export function ApprovalResultsView({ rows }: { rows: ReadonlyArray<ApprovalSummary> }): JSX.Element | null {
  if (rows.length === 0) return null;
  const pct = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : 'не измерено');
  return (
    <div className="panel" data-testid="approval-results" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
      <b>✍ Согласования: где застревает</b>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
        <tbody>
          <tr className="muted">
            <td>после шага</td><td>согласует</td><td>взято на согласование</td><td>ждут согласующего</td>
            <td>на согласовании всего</td><td>доля пути</td><td>загрузка согласующего</td>
          </tr>
          {rows.map((r) => (
            <tr key={r.station} data-approval-row={r.station}>
              <td>{r.label}</td>
              <td>{r.byLabel}</td>
              <td>{fmt(r.approved, 0)}</td>
              <td>{fmt(r.waitMean)}</td>
              <td>{fmt(r.timeMean)}</td>
              <td>{pct(r.leadShare)}</td>
              <td className={Number.isFinite(r.approverUtil) && r.approverUtil > 0.85 ? 't-warn' : undefined}>
                {pct(r.approverUtil)}{Number.isFinite(r.approverUtil) && r.approverUtil > 0.85 ? ' — узкое место' : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PoolResults(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  if (!result || result.perResource.length === 0) return null;
  const frame = poolFrame(net);
  const withShifts = result.perResource.some((p) => p.availableShare !== undefined);
  return (
    <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px dashed var(--line)' }}>
      <b style={{ fontSize: 'var(--t-note)' }}>👥 Люди</b>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
        <thead>
          <tr className="muted">
            <td>человек</td>
            <td>занят{withShifts ? ' (в смене)' : ''}</td>
            {withShifts && <td>в смене</td>}
            <td>взял заявок</td>
            {result.perResource.some((p) => p.concurrentMean !== undefined) && (
              <>
                <td title="среднее число дел в руках, пока человек занят">дел сразу</td>
                <td title="доля времени, когда дел было больше одного">многозадачность</td>
                <td title="сколько времени съели подхваты новых дел">на переключения</td>
              </>
            )}
            {result.perResource.some((p) => p.calls !== undefined) && (
              <td title="вызовов вне смены за окно и суммарное время отклика (дорога / подключение)">по звонку</td>
            )}
            <td>переключений</td>
            <td>по направлениям</td>
          </tr>
        </thead>
        <tbody>
          {result.perResource.map((p) => {
            const cfg = (net.resources ?? []).find((r) => r.id === p.id);
            return (
              <tr key={p.id}>
                <td>{cfg?.label && cfg.label !== '' ? `${cfg.label} (${p.id})` : p.id}</td>
                {/* rhoColor(NaN) returns GREEN — all comparisons with NaN are false.
                    A person who never came on shift gets NaN, and the dash was
                    painted "all good". The colour is turned off. */}
                <td style={Number.isFinite(p.utilization) ? { color: rhoColor(p.utilization) } : undefined}>
                  {fmt(p.utilization)}
                </td>
                {withShifts && <td className="muted">{p.availableShare === undefined ? '—' : fmt(p.availableShare)}</td>}
                <td>{fmt(p.served, 0)}</td>
                {result.perResource.some((x) => x.concurrentMean !== undefined) && (
                  <>
                    <td>{p.concurrentMean === undefined ? '—' : fmt(p.concurrentMean, 2)}</td>
                    <td className="muted">{p.multiShare === undefined ? '—' : fmt(p.multiShare)}</td>
                    <td className={p.switchLost && p.switchLost > 0 ? 't-warn' : 'muted'}>
                      {p.switchLost === undefined ? '—' : fmt(p.switchLost, 1)}
                    </td>
                  </>
                )}
                {result.perResource.some((x) => x.calls !== undefined) && (
                  <td className="muted">{p.calls === undefined ? '—' : `${fmt(p.calls, 0)} выз. · ${fmt(p.callTime ?? NaN, 1)} ч отклика`}</td>
                )}
                <td className="muted">{fmt(p.switches, 0)}</td>
                <td className="muted">
                  {p.byStation.filter((x) => x.served > 0).map((x) => `${x.station}: ${fmt(x.served, 0)}`).join(' · ') || '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
        Занятость — доля {withShifts ? 'СМЕННОГО' : 'всего'} времени в работе. ⚠ Это не рейтинг: числа смешаны
        с тем, какие направления человеку достались и как они нагружены.
      </div>
      {result.perResource.some((p) => p.concurrentMean !== undefined) && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          Многозадачность НЕ создаёт мощности: дела делят одну и ту же скорость. Она убирает ожидание
          В ОЧЕРЕДИ и превращает его в замедление КАЖДОГО дела — сравнивай не Wq, а время прохода.
        </div>
      )}

      {frame && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">📐 Аналитика пула: {frame.exactWq !== null ? 'точное значение' : (frame.applicable ? 'рамка вместо числа' : 'числа НЕТ')}</b>
          {frame.applicable && (
            <div style={{ marginTop: 2 }}>
              {frame.exactWq !== null
                ? <>Wq = <b>{fmt(frame.exactWq, 2)}</b> (M/M/c)</>
                : <>Wq лежит между <b>{fmt(frame.lowerWq, 2)}</b> и <b>{fmt(frame.upperWq, 2)}</b> — замер DES обязан быть внутри</>}
            </div>
          )}
          <div className="muted" style={{ marginTop: 2 }}>{frame.reason}</div>
        </div>
      )}
    </div>
  );
}

/* ───── overtime ≠ overload + exact references (Erlang A / PSA) ───── */

const TONE_COLOR: Record<string, string | undefined> = {
  crit: 'var(--crit-text)',
  warn: 'var(--warn-text)',
  caution: 'var(--caution-text)',
  good: 'var(--good-text)',
  none: undefined,
};

/** ρ cell: the word and the tone come from `rhoVerdict` — legitimate overtime ≠ a failure. */
function RhoCell({ s }: { s: SandboxStationResult }): JSX.Element {
  const v = rhoVerdict(s.rho, {
    scheduled: s.serversMean !== undefined,
    sharedPool: s.rhoUndefined !== undefined,
  });
  return (
    <td style={{ color: TONE_COLOR[v.tone] }} title={v.title}>
      {v.tone === 'none' ? <span className="muted">{v.text}</span> : v.text}
    </td>
  );
}

/** Cards of exact references: either numbers or a refusal WITH A REASON (never silently empty). */
function ReferenceCards(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  // erlangA sums up to 100 000 states — no need to compute that on every re-render
  const cards = useMemo(() => analyticReferences(net), [net]);
  if (cards.length === 0) return null;
  return (
    <>
      {cards.map((c) => (
        <div key={c.id} style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          {/* "exact" and "approximation" are DIFFERENT words: a pure function supplies them */}
          <b className="t-warn">{c.title} — {c.headline}</b>
          {c.applicable && (
            <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
              <tbody>
                {c.lines.map((l) => (
                  <tr key={l.label}>
                    <td className="muted">{l.label}</td>
                    <td style={{ textAlign: 'right' }}><b>{l.value}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {c.reason !== undefined && <div className="muted" style={{ marginTop: 2 }}>{c.reason}</div>}
          <div className="muted" style={{ marginTop: 2 }}>{c.note}</div>
        </div>
      ))}
    </>
  );
}

/**
 * THE RESULTS TABLE IS EXTRACTED SO THAT IT CAN BE LOCKED by a test.
 *
 * Eight mutations of the visible markup ALL survived: a `throw` in the body of
 * `ResultsTable`, "the served column is empty", "the low-count ⚠ mark is never
 * drawn", "the scarce flag is not printed". Defects that were ON-SCREEN by
 * wording kept being fixed while the lock was each time put on the layer below
 * the screen.
 *
 * The markup is now in the pure `ResultsView`, which receives everything as
 * parameters — the same technique as `BalanceView`, `WarmupDiagnosisView`, `ExportButtons`.
 */
export function ResultsView({ result, origin }: {
  result: SandboxRunResult;
  origin: { sloP95: number } | null;
}): JSX.Element {
  const anyCap = result.perStation.some((s) => result.overlay.stations[s.id]?.capApprox);
  return (
    <div className="panel">
      <h3>Результат (DES | аналитика)</h3>
      <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
        <thead>
          <tr className="muted">
            {/* The columns for CHECKING against analytics (analytic ρ, Wq≈King) are a hint
                layer: an approximation for checking, not a measured quantity. In a
                392px column eight columns did not fit, and "blocked" went beyond
                the edge. With hints off the DES measurements remain. */}
            <td>узел</td><td>ρ DES</td><td className="hint">ρ ан.</td><td>Wq DES</td><td className="hint">Wq≈King</td><td>Lq</td><td>blocked</td><td>обслужено</td>
            {result.perStation.some((p) => p.abandoned !== undefined) && <td>ушли</td>}
            {result.perStation.some((p) => p.serversMean !== undefined) && <td>в смене</td>}
            {result.perStation.some((p) => p.poolLoad !== undefined) && <td>людей занято</td>}
          </tr>
        </thead>
        <tbody>
          {result.perStation.map((s) => (
            <tr key={s.id}>
              <td>{s.id}</td>
              {/* For a station with shared people the share of busy servers DOES NOT
                  EXIST — the denominator belongs to several nodes at once.
                  And with shifts ρ>1 is LEGITIMATE (overtime) and must not be
                  painted with the same alarm as real saturation. The word, tone
                  and hint come from the pure function `rhoVerdict`. */}
              <RhoCell s={s} />
              <td className="muted hint">{fmt(s.rhoAn)}</td>
              <td>{fmt(s.wq)}</td>
              <td className="muted hint">
                {fmt(s.wqAn)}
                {result.overlay.stations[s.id]?.capApprox ? ' ≈cap' : ''}
              </td>
              <td>{fmt(s.lq, 1)}</td>
              <td>{fmt(s.blockedShare)}</td>
              {/*
                THE STATION DENOMINATOR IS ON SCREEN. Wq and Lq are computed over
                those served by this node, and without their count "Wq = 0" on a
                rare route (17 requests of 19 383) reads as "nobody waits here".
                The global "nothing to measure on" flag does not see such a
                station: it looks at the run as a whole.
              */}
              <td className={s.served < STATION_TAIL_MIN ? 't-warn' : 'muted'}>
                {fmt(s.served, 0)}
                {s.served < STATION_TAIL_MIN && ' ⚠ мало'}
              </td>
              {/* the Wq denominator and the actual capacity stand IN THE SAME row, not in
                  a footer: Wq is computed over THOSE WHO GOT SERVED, and without
                  the neighbouring "left" column a node with reneging looks fast */}
              {result.perStation.some((p) => p.abandoned !== undefined) && (
                <td className={s.abandoned ? 't-warn' : 'muted'}>{s.abandoned === undefined ? '—' : fmt(s.abandoned, 1)}</td>
              )}
              {result.perStation.some((p) => p.serversMean !== undefined) && (
                <td className="muted">{s.serversMean === undefined ? '—' : fmt(s.serversMean, 2)}</td>
              )}
              {result.perStation.some((p) => p.poolLoad !== undefined) && (
                <td className="muted">{s.poolLoad === undefined ? '—' : fmt(s.poolLoad, 2)}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {/**
        * The three overlay fields by which it declares its own invalidity were
        * rendered NOWHERE — a bare dash without a reason stayed in the table.
        * The "analytics stays silent out loud" mechanism existed in code and
        * was silent on screen, i.e. the exact opposite of the intent.
        */}
      {result.overlay.unavailable !== undefined && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">📐 Аналитического эталона НЕТ — колонки «ан.» пусты не случайно.</b>
          <div className="muted" style={{ marginTop: 2 }}>{result.overlay.unavailable}</div>
        </div>
      )}
      {/*
        The banner text used to live here, in JSX, and the `aggregatesClasses`
        field was read NOWHERE — it said nothing about classes. The text is moved
        to `overlayCaveats` so that the lock stands on a VISIBLE line, not on
        the fact that the flag was set.
      */}
      {overlayCaveats(result.overlay).length > 0 && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">📐 Оверлей знает НЕ ВСЁ про эту сеть.</b>
          <div className="muted" style={{ marginTop: 2 }}>
            {overlayCaveats(result.overlay).map((t) => <div key={t}>{t}</div>)}
          </div>
        </div>
      )}
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
        {/* NO pass/fail icons — mean(p95, R=5) is not the submission criterion (a real
            submission: passRate≥0.9 on the HIDDEN profile with a λ jitter + budget); only neutral numbers */}
        {/*
          TWO DIFFERENT p95 UNDER ONE NAME ON ONE SCREEN.
          Just "p95" used to be printed here, and it was the MEAN OVER
          REPLICATIONS, while right below `DistributionPanel` also printed "p95" —
          but the QUANTILE OF THE POOLED SAMPLE. Measured (bimodal scene, seed
          42): 7.7701 versus 7.4493 — a 4.31 % gap, and the ranking of scenes is
          the OPPOSITE (by the replication mean the bimodal one is worse, by the
          pool — the twin). The headline number refuted the paradox that the
          panel below it proves. Now each has its own NAME and a caption on how
          they differ; see `SANDBOX_P95_NOTE`.
        */}
        {/*
          "Nothing to measure on" used to live in the status line and was erased
          by the first click on a neighbouring button. The flag travels with the
          RESULT and is printed ABOVE the numbers: otherwise the metrics read as
          computed on a normal sample. The denominator is named — the decision is made by it.
        */}
        {result.scarce !== null && (
          <div
            data-testid="sandbox-scarce"
            style={{
              marginBottom: 6, padding: '5px 7px', borderRadius: 6, fontWeight: 600,
              background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', color: 'var(--warn-text)',
            }}
          >
            ⚠ Наблюдений мало: дошло {result.scarce.observed} заявок на {result.replications} реплик
            {' '}({result.scarce.perReplication.toFixed(1)} на реплику при пороге {result.scarce.threshold}).
            {result.scarce.affects === 'both' ? (
              <> Мерить не на чем: и средние по репликам, и объединённая выборка —
                {' '}одна горстка. Увеличь окно наблюдения или интенсивность.</>
            ) : (
              // the denominators DIFFER: means over replications use replications, the shape uses
              //   the pooled sample; one verdict for the whole screen would be a lie
              <> Это про средние ПО РЕПЛИКАМ (p95 ср. по репликациям, TH) — они шумны.
                {' '}Форма и доли за SLO считаются по ОБЪЕДИНЁННОЙ выборке,
                {' '}а в ней {result.scarce.observed} наблюдений.</>
            )}
          </div>
        )}
        Система: lead p50={fmt(result.leadP50, 1)} ·{' '}
        <span data-testid="sandbox-p95-reps">p95 ср.по репликациям={fmt(result.leadP95, 1)}</span>
        {' '}· <span data-testid="sandbox-p95-pool">p95 объединённой выборки={fmt(result.leadDist.p95, 1)}</span>
        {origin && (
          <span>
            {' '}при SLO ≤ {origin.sloP95} · реплик с p95≤SLO: {result.sloRepsOk ?? 0}/{result.replications}
          </span>
        )}
        {' '}· TH={fmt(result.throughput, 3)} · dropped/реп={fmt(result.dropped, 1)}
        {result.overlay.approx && <span> · оверлей ≈ (петли)</span>}
        {/*
          COMPACTION (measured live): this caption was 390 characters and 176 px,
          the largest piece of prose in the whole right column, and it stood
          RIGHT between the run numbers and everything else. Project rule: an
          explanation may be hidden, a fact may not. So what decides stays IN
          VIEW — "the two p95 differ, the SLO verdict is by the pooled sample" —
          and the breakdown of HOW they differ and by how much goes under ⓘ.
          Both numbers with their NAMES are printed a line above and are never collapsed.
        */}
        <div data-testid="sandbox-p95-note" style={{ marginTop: 2 }}>
          Два p95 — РАЗНЫЕ величины; вердикт SLO и доля за порогом считаются по ОБЪЕДИНЁННОЙ выборке.
          <Why label="чем именно отличаются и насколько расходятся">{SANDBOX_P95_NOTE}</Why>
        </div>
      </div>
      {result.perStation.some((p) => p.serversMean !== undefined) && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">🕘 Смены: в штате ≠ в смене.</b>{' '}
          {result.perStation
            .filter((p) => p.serversMean !== undefined)
            .map((p) => `${p.id}: в смене в среднем ${fmt(p.serversMean!, 2)} ЗА ОКНО ПРОГОНА`)
            .join(' · ')}
          <div className="muted" style={{ marginTop: 2 }}>
            Загрузка ρ считается от РЕАЛЬНО отработанного серверо-времени, поэтому ρ &gt; 1 здесь
            законна и означает переработку: заявка, взятая до конца смены, доигрывается после неё.
            Аналитический оверлей мощность во времени не знает — он ориентир при полной смене.
          </div>
        </div>
      )}
      {/*
        THE ROAD IS A SEPARATE BLOCK, NOT A ROW IN THE QUEUE TABLE.
        It has no ρ, Lq or Wq: servers are infinite, there is nothing to wait
        for. A row in the shared table would force zeros into those columns —
        and a zero reads as "free", though the quantity simply does not exist.
        The same defect as "utilisation with a shared pool", caught in advance.
      */}
      {result.perTransit.length > 0 && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--surface-sunken)', border: '1px solid var(--line)', borderRadius: 6 }}>
          <b>🚚 В пути (узлы-задержки).</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
            <tbody>
              <tr className="muted">
                <td>узел</td><td>в среднем в пути</td><td>время на участке</td>
                <td>вошло/реп</td><td>доехало/реп</td><td>ждут разгрузки</td>
                <td>ждут рейса</td><td>отказов</td>
              </tr>
              {result.perTransit.map((t) => (
                <tr key={t.id}>
                  <td>{t.label !== undefined ? `${t.id} · ${t.label}` : t.id}</td>
                  <td><b>{fmt(t.inTransitMean, 2)}</b></td>
                  <td>{fmt(t.meanTime, 2)}</td>
                  <td className="muted">{fmt(t.entered, 0)}</td>
                  <td className="muted">{fmt(t.exited, 0)}</td>
                  <td className={t.blockedMean > 0.05 ? 't-warn' : 'muted'}>{fmt(t.blockedMean, 2)}</td>
                  {/* a batch's "travel time" includes waiting for the trip — it is visible here */}
                  <td className="muted">{t.heldMean !== undefined ? `${fmt(t.heldMean, 2)} (рейсов ${fmt(t.batches ?? NaN, 0)}, по ${fmt(t.meanBatch ?? NaN, 1)})` : '—'}</td>
                  <td className={(t.refusedIn ?? 0) > 0 ? 't-warn' : 'muted'}>{t.refusedIn !== undefined ? fmt(t.refusedIn, 0) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ marginTop: 2 }}>
            Без рейса и без вместимости места очереди и загрузки здесь нет: приборов бесконечно много,
            сто машин едут одновременно. Эталон — M/G/∞: в пути ≈ λ·E[S], и от РАЗБРОСА
            времени это число не зависит вовсе (в отличие от станции, где разброс — первый
            множитель ожидания). «Ждут разгрузки» — уже не дорога: это доехавшие, которых
            не принял следующий узел.
          </div>
          <div className="muted" style={{ marginTop: 2 }} data-transit-note="batch">
            С рейсом заявки ЖДУТ отправления: «ждут рейса» — среднее число ждущих, а «время на участке»
            включает это ожидание (по размеру партии N в среднем (N − 1)/(2λ) сверх пути). С вместимостью
            полное место отказывает входу и блокирует станцию перед собой — «отказов»: такая дорога
            может стать узким местом.
          </div>
          <div className="muted" style={{ marginTop: 2 }}>
            ⚠ Разрезы по классу заявки и по исполнителю к дороге НЕ применяются: людей у
            неё нет, а класс её физику не меняет — делить тут нечего.
          </div>
        </div>
      )}
      <ReferenceCards />
      <ClassResults />
      <PoolResults />
      <ApprovalResults />
      <MeetingResults />
      {result.perRule.length > 0 && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">⛓ Верёвка: ожидание НЕ исчезло, оно переехало наружу.</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
            <tbody>
              <tr className="muted">
                <td>правило</td><td>срабатываний (пожаров)</td><td>доля времени</td>
                <td>снято до реакции</td><td>добавлено чел.-времени</td>
              </tr>
              {result.perRule.map((r) => (
                <tr key={r.id} data-rule-result={r.id}>
                  <td>{r.id}</td>
                  <td>{fmt(r.fired, 0)}</td>
                  <td>{fmt(r.activeShare)}</td>
                  {/* "—" means the rule has no delay / it is not "+people" — not a zero */}
                  <td>{r.cancelled !== undefined ? fmt(r.cancelled, 0) : '—'}</td>
                  <td>{r.addedTime !== undefined ? fmt(r.addedTime, 0) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* retention is by SOURCE, the queue is shared by the rules;
              and the denominator "how much demand arrived at all" is named explicitly */}
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
            <tbody>
              <tr className="muted">
                <td>запуск придержан у</td><td>пришло</td><td>задержано</td>
                <td>ждут входа</td><td>не вошли</td>
              </tr>
              {result.perHold.map((h) => (
                <tr key={h.source}>
                  <td>{h.source}</td>
                  <td>{fmt(h.offered, 0)}</td>
                  <td>{fmt(h.held, 0)} ({h.offered > 0 ? (h.held / h.offered * 100).toFixed(0) : '—'}%)</td>
                  <td><b>{fmt(h.heldMean, 2)}</b></td>
                  <td className={h.heldAtEnd > 0 ? 't-warn' : 'muted'}>{fmt(h.heldAtEnd, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ marginTop: 2 }}>
            «Ждут входа» — очередь ЗА периметром: её нет ни в Lq станций, ни в загрузке.
            Время прохода считается от ПРИХОДА, поэтому спрятать это ожидание нельзя —
            сравнивай lead с прогоном без правила, а не только очереди внутри.
          </div>
          {result.perHold.some((h) => h.patienceIgnored) && (
            <div className="t-warn" style={{ marginTop: 4 }}>
              ⚠ У заявок задано ТЕРПЕНИЕ, и пока они придержаны, оно НЕ тратится: модель управляет
              запуском работы, а не удержанием клиента. Поэтому верёвка здесь «поднимает» поток и
              «спасает» сгоревшие лиды — это допущение, а не операционный эффект. Сравнивать отвал
              с прогоном без правила НЕЛЬЗЯ.
            </div>
          )}
        </div>
      )}
      {result.abandoned > 0 && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">⏳ Ушли, не дождавшись (сгоревшие лиды).</b>{' '}
          {fmt(result.abandoned, 1)}/реп — <b>{(result.abandonedShare * 100).toFixed(1)}%</b> вошедших.
          <div className="muted" style={{ marginTop: 2 }}>
            Это НЕ «dropped» (отказ на входе, «мест нет»): там помогает буфер, здесь — только
            скорость ответа или люди. И помни: p95 считается по ДОШЕДШИМ, поэтому система,
            из которой клиенты уходят, на вид быстрее — читай эти два числа вместе.
          </div>
        </div>
      )}
      {(result.dlq > 0 || result.retryAttemptsPerEntity > 0) && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--crit-wash)', border: '1px solid var(--crit-line)', borderRadius: 6 }}>
          <b>💀 Мёртвая очередь и повторы.</b>{' '}
          в DLQ/реп={fmt(result.dlq, 1)} ({(result.dlqShare * 100).toFixed(1)}% вошедших) ·
          попыток на заявку={fmt(result.retryAttemptsPerEntity, 2)}
          {result.successByAttempt.length > 0 && (
            <span> · успех с попытки: {result.successByAttempt.map((v, i) => `${i + 1}-й ${v}`).join(' · ')}</span>
          )}
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
            p95 и TH считаются по ДОШЕДШИМ: конфигурация, теряющая заявки в DLQ, может выглядеть
            быстрее — сравнивай вместе с этой строкой, а не по одному p95.
          </div>
        </div>
      )}
      {origin && (
        <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
          НЕ критерий сдачи (сдача: passRate≥0.9, R={HIDDEN.R}, джиттер λ, бюджет — жми «🏁 Сдать» в Тренажёре).
        </div>
      )}
      <div className="muted hint" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
        DES = истина (@ops/core, R={result.replications}); Кингман — грубое приближение для сверки.
        {anyCap && <span> ≈cap: конечный буфер — оверлей не учитывает потери/блокировку, верь DES.</span>}
      </div>
    </div>
  );
}

/** Store wrapper: the markup itself lives in the pure `ResultsView` (see above). */
export function ResultsTable(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const origin = useSandboxStore((s) => s.origin);
  if (!result) return null;
  return <ResultsView result={result} origin={origin ?? null} />;
}

/* ── run summary strip next to the button ─────────────────────────────────── */

/**
 * THE RUN SUMMARY DID NOT FIT ON THE FIRST SCREEN.
 *
 * MEASURED LIVE (window 1536×914, default network, after a run): the right column
 * is a scroller 693 px high, the results panel starts 744 px from its top and
 * ends at 1026 px. So the first run number is 744 px of scrolling away, and the
 * full summary — 334 px beyond the fold. The prose of the panel had already
 * been moved under ⓘ (6413 → 6193 px); nothing more to cut.
 *
 * The decision: do NOT rebuild the layout or hide panels, but put the KEY numbers
 * where the person already looks — in the line next to the run button.
 *
 * BOUNDARY (`Why.tsx`, `Panel.tsx`): NUMBERS, VERDICTS, WARNINGS and DENOMINATORS
 * must be in view. So there is not a single `<details>` here: nothing to
 * collapse in this strip — it has no explanations at all, they stayed in the
 * results panel.
 *
 * A SECOND DEFECT IS FIXED HERE TOO: the button line printed `lead p95=15.5` —
 * UNNAMED and NOT THE ONE the verdict is based on (the pooled sample of the same
 * run gives 15.8). Both p95 stand side by side, each with its name, and it is
 * said plainly which one decides.
 *
 * A pure component with all data in parameters — so that the markup can be
 * locked with `renderToStaticMarkup`, like `ResultsView`.
 */
export function RunSummaryView({ result, origin, threshold }: {
  result: SandboxRunResult;
  origin: { sloP95: number } | null;
  /** SLO threshold from the distribution panel; `null` — not set */
  threshold: number | null;
}): JSX.Element {
  const v = threshold === null ? null : sloVerdict(result.leadDist, threshold);
  return (
    <div
      data-testid="run-summary"
      style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 14px',
        marginTop: 4, paddingTop: 4, borderTop: '1px solid var(--line)',
        fontSize: 'var(--t-note)',
      }}
    >
      {/*
        The scarcity flag comes FIRST and in view. If there is nothing to measure
        on, all numbers to the right are computed on a handful, and one must
        learn that BEFORE them, not after scrolling to the result panel. The
        denominators are named right here: otherwise "few" is an opinion, not a measurement.
      */}
      {result.scarce !== null && (
        <span
          data-testid="bar-scarce"
          style={{
            fontWeight: 700, padding: '1px 6px', borderRadius: 6,
            background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', color: 'var(--warn-text)',
          }}
        >
          ⚠ Мерить не на чем: {result.scarce.observed} заявок на {result.replications} реплик
          {' '}= {result.scarce.perReplication.toFixed(1)} на реплику (порог {result.scarce.threshold})
          {result.scarce.affects === 'both' ? ' — и по репликам, и по объединённой выборке' : ' — про средние ПО РЕПЛИКАМ'}
        </span>
      )}
      <span>
        <span className="muted">поток TH=</span>
        <b className="num" data-testid="bar-th">{fmt(result.throughput, 3)}</b>
      </span>
      {/* the two p95 are DIFFERENT quantities; an unnamed "p95" for both was the defect */}
      <span>
        <span className="muted">p95 ср.по репликациям=</span>
        <b className="num" data-testid="bar-p95-reps">{fmt(result.leadP95, 1)}</b>
      </span>
      <span>
        <span className="muted">p95 объединённой выборки=</span>
        <b className="num" data-testid="bar-p95-pool">{fmt(result.leadDist.p95, 1)}</b>
        <span className="muted"> ← вердикт SLO по нему</span>
      </span>
      <span>
        <span className="muted">потери=</span>
        <b className="num" data-testid="bar-dropped">{fmt(result.dropped, 1)}</b>
        <span className="muted"> на реплику</span>
      </span>
      {/*
        The SLO verdict comes with both denominators. A missing threshold is NOT
        silent: "no share beyond the threshold" is a fact, not a zero (the same
        rule as in `DistributionPanel`: until the promise is stated as a number,
        it is impossible in principle to say how many customers did not get it).
      */}
      {v !== null ? (
        <span data-testid="bar-slo">
          <b className={v.p95Ok ? '' : 't-warn'}>
            {/* "ABOVE" as a word, not the greater-than sign: the sign turns into an entity and
                in a lock on visible text reads as markup, not as a caption */}
            {v.p95Ok ? '✅ p95 ≤ SLO' : '⚠ p95 ВЫШЕ SLO'} {fmt(v.threshold, 3)}
          </b>
          <span className="muted">
            {' '}· за порогом <b className="num">{(v.overShare * 100).toFixed(2)}%</b> ({v.over} из {v.completed} дошедших)
          </span>
          {v.disagree && <b className="t-warn" data-testid="bar-disagree"> · 🔴 ВЫВОДЫ РАЗНЫЕ</b>}
        </span>
      ) : (
        <span className="muted" data-testid="bar-slo-none">порог SLO не задан → доли за порогом НЕТ (это не ноль)</span>
      )}
      {origin && (
        <span data-testid="bar-origin">
          <span className="muted">задача: SLO ≤ {origin.sloP95} · реплик с p95≤SLO: </span>
          <b className="num">{result.sloRepsOk ?? 0}/{result.replications}</b>
        </span>
      )}
      {result.overlay.approx && <span className="muted">оверлей ≈ (петли)</span>}
    </div>
  );
}

/** Store wrapper: the markup is in the pure `RunSummaryView` (see above). */
export function RunSummaryBar(): JSX.Element | null {
  /* ⚠ ALL subscriptions come BEFORE any early `return`: the hook order must not
     depend on whether there was a run (see `hook-order.test.ts` — exactly this
     mistake gave a white screen on the run button). */
  const result = useSandboxStore((s) => s.result);
  const origin = useSandboxStore((s) => s.origin);
  const threshold = useSandboxStore((s) => s.sloThreshold);
  if (!result) return null;
  return <RunSummaryView result={result} origin={origin ?? null} threshold={threshold} />;
}

/* ── challenge: legend+SLO+budget+prices are VISIBLE, live cost, submission ── */

export function ChallengeSection(): JSX.Element {
  const challenge = useSandboxStore((s) => s.challenge);
  const challengeResult = useSandboxStore((s) => s.challengeResult);
  const net = useSandboxStore((s) => s.net);
  /* `issues` is deliberately NO LONGER READ here: it is validation for the
     SANDBOX window, and it was what wrongly disabled the submit button. The gate
     computes its own window — see `challengeGate`. */
  const running = useSandboxStore((s) => s.running);
  const startChallenge = useSandboxStore((s) => s.startChallenge);
  const exitChallenge = useSandboxStore((s) => s.exitChallenge);
  const submitChallenge = useSandboxStore((s) => s.submitChallenge);
  const [selId, setSelId] = useState(CHALLENGES[0]?.id ?? '');

  if (!challenge) {
    return (
      /*
        Until the challenge is started this is an ENTRY, not work: at 390px the expanded
        strip took a whole screen before the task statement (measured). A collapsed
        `details` keeps the entry visible and gives the screen back to the task.
       */
      <details className="panel challenge-bar" style={{ gridColumn: '1 / 4', marginBottom: 0 }}>
        <summary style={{ cursor: 'pointer' }}><b>🎯 Челлендж</b> <span className="muted" style={{ fontSize: 'var(--t-note)' }}>— фиксированные условия и скрытая сдача</span></summary>
        <div className="row" style={{ flexWrap: 'wrap', marginTop: 'var(--sp-2)' }}>
          <b>🎯 Челлендж:</b>
          <select value={selId} style={{ font: 'inherit' }} onChange={(ev) => setSelId(ev.target.value)}>
            {CHALLENGES.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
          <button className="go" onClick={() => startChallenge(selId)}>▶ Начать</button>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
            Фиксированный спрос + цены + SLO + бюджет; вердикт — скрытые репликации с λ-джиттером (свои сиды, не подогнать).
          </span>
        </div>
      </details>
    );
  }

  return (
    <ChallengeActiveView
      challenge={challenge}
      gate={challengeGate(net, challenge, { running })}
      result={challengeResult}
      onSubmit={() => void submitChallenge()}
      onExit={() => exitChallenge()}
    />
  );
}

/**
 * Markup of an active challenge. The "may submit" decision arrives ready from
 * `challengeGate` — here it is only printed. The condition in `disabled={...}`
 * used to live in JSX and was fixed twice: what lives in markup is checked by nothing.
 */
export function ChallengeActiveView({ challenge, gate, result, onSubmit, onExit }: {
  challenge: SandboxChallenge;
  gate: ChallengeGate;
  result: { passed: boolean; passRate: number; repsOk: number; R: number; cost: number; withinBudget: boolean } | null;
  onSubmit: () => void;
  onExit: () => void;
}): JSX.Element {
  return (
    <div className="panel challenge-bar" style={{ gridColumn: '1 / 4', marginBottom: 0 }}>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <b>🎯 {challenge.title}</b>
        <button
          className="go"
          disabled={!gate.canSubmit}
          title={gate.canSubmit ? undefined
            : gate.blockers.length > 0 ? `нельзя сдать: ${gate.blockers.join('; ')}`
              : 'идёт расчёт'}
          onClick={onSubmit}
        >🏁 Сдать сборку</button>
        <button onClick={onExit}>✕ выйти из челленджа</button>
        <span style={{ color: gate.overBudget ? 'var(--crit-text)' : 'var(--good-text)', fontWeight: 600 }}>
          стоимость сети: {gate.cost} / бюджет {challenge.budget}
        </span>
        {gate.overBudget && (
          <span className="muted" data-testid="ch-over-budget" style={{ fontSize: 'var(--t-note)' }}>
            — сдать всё равно можно: вердикт скажет, на сколько мимо
          </span>
        )}
      </div>
      <div style={{ fontSize: 'var(--t-note)', whiteSpace: 'pre-line', margin: '4px 0' }}>{challenge.narrative}</div>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        Спрос (залочен): λ={challenge.demand.lambda}, cv={challenge.demand.cv}
        {' '}· Роли станций: {challenge.roles.map((r) => `«${r.label}» τ=${r.mean}/cv=${r.cv}`).join(', ')}
        {challenge.reworkP !== undefined && ` · Возвраты: ${challenge.reworkP * 100}% с каждого выхода в SINK — обратно в ту же станцию (движок добавит сам)`}
      </div>
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        Сдача: lead p95 ≤ {challenge.sloP95} в ≥{challenge.passRate * 100}% из {challenge.hiddenSeeds} скрытых реплик
        (λ-джиттер ±{challenge.lambdaJitter * 100}%) И стоимость ≤ {challenge.budget}.
        Реплика засчитывается только БЕЗ потерь заявок (dropped=0) и с выпуском ≥{Math.round(CHALLENGE_TH_MIN * 100)}% спроса —
        обрезать поток тесным буфером нельзя.
        Цены: станция {challenge.costs.perStation} · сервер {challenge.costs.perServer} · буфер-слот {challenge.costs.perBufferSlot} (∞ буфер бесплатен).
      </div>
      {challenge.hint && <div className="muted" style={{ fontSize: 'var(--t-note)' }}>💡 {challenge.hint}</div>}
      {/* the reason for the ban is on screen, not only in the button hint: a disabled
          button without an explanation is silent exactly where the person is stuck */}
      {/* The key used to be `key={t}` — with two stations having the same
          complaint the texts coincide, and React got DUPLICATE keys among
          siblings. An index in the key removes that, and the node in the text (see `where` in
          `challengeGate`) makes the lines distinguishable for a person. */}
      {gate.blockers.map((t, i) => (
        <div key={`${i}:${t}`} style={{ color: 'var(--crit-text)', fontSize: 'var(--t-note)' }}>⛔ {t}</div>
      ))}
      {gate.busy && (
        <div className="muted" data-testid="ch-busy" style={{ fontSize: 'var(--t-note)' }}>
          ⏳ идёт расчёт — сдача станет доступна, когда он закончится
        </div>
      )}
      {result && (
        <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, color: result.passed ? 'var(--good-text)' : 'var(--crit-text)' }}>
          {result.passed ? '✅ СДАНО' : '❌ НЕ СДАНО'}:
          {' '}passRate={result.passRate.toFixed(2)} ({result.repsOk}/{result.R}, нужно ≥ {challenge.passRate})
          {' '}· cost={result.cost} {result.withinBudget ? '≤' : '>'} {challenge.budget}
        </div>
      )}
    </div>
  );
}

/* ── presets, saved networks, JSON export/import ── */

/**
 * Panels collapsed by default. What the column exists for stays open — the
 * inspector, the run summary and the decision artefact. A conclusion must not be
 * collapsed: hiding a warning behind a click is no better than hiding it under a scroll.
 */
export function PresetsPanel(): JSX.Element {
  const applyPreset = useSandboxStore((s) => s.applyPreset);
  return (
    <Panel title="⚙ Пресеты" collapsible defaultOpen={false}>
      {/* start from a similar business — templates that passed the matrix (the founder path and the laws) */}
      <div className="note" style={{ fontWeight: 600, marginBottom: 4 }}>🏭 Начать с похожего бизнеса</div>
      <div className="row" data-testid="biz-templates" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
        {BUSINESS_TEMPLATES.map((t) => (
          <button key={t.id} title={templateHint(t)} onClick={() => applyPreset(t.id)}>{t.label}</button>
        ))}
      </div>
      <div className="note muted" style={{ marginBottom: 4 }}>Учебные схемы</div>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {SANDBOX_PRESETS.map((p) => (
          <button key={p.id} onClick={() => applyPreset(p.id)}>{p.label}</button>
        ))}
      </div>
    </Panel>
  );
}

export function SavedNetsPanel(): JSX.Element {
  const savedNets = useSandboxStore((s) => s.savedNets);
  const saveNet = useSandboxStore((s) => s.saveNet);
  const loadNet = useSandboxStore((s) => s.loadNet);
  const deleteNet = useSandboxStore((s) => s.deleteNet);
  const refreshNets = useSandboxStore((s) => s.refreshNets);
  const [name, setName] = useState('');
  const [why, setWhy] = useState('');
  useEffect(() => {
    void refreshNets();
  }, [refreshNets]);
  return (
    <Panel title="💾 Мои сети" collapsible defaultOpen={false}>
      <div className="row">
        <input
          style={{ width: 110, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
          placeholder="имя сети"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
        />
        <input
          style={{ flex: 1, minWidth: 90, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
          placeholder="зачем (в историю)"
          value={why}
          onChange={(ev) => setWhy(ev.target.value)}
        />
        <button onClick={() => { void saveNet(name, why).then((ok) => { if (ok) setWhy(''); }); }}>💾</button>
      </div>
      <details style={{ margin: '4px 0' }}>
        <summary style={{ fontSize: 'var(--t-note)' }}>🕘 История версий</summary>
        <HistoryView />
      </details>
      {savedNets.length === 0 && <div className="muted" style={{ fontSize: 'var(--t-note)' }}>Пока пусто.</div>}
      {savedNets.map((r) => (
        <div className="row" key={r.name} style={{ fontSize: 'var(--t-note)' }}>
          <button style={{ flex: 1, textAlign: 'left' }} title="загрузить" onClick={() => void loadNet(r.name)}>📂 {r.name}</button>
          <button title="удалить" onClick={() => void deleteNet(r.name)}>🗑</button>
        </div>
      ))}
    </Panel>
  );
}

/* ── export of the RUN (not the network) — JSON and CSV with a reproducibility header ── */

export function RunExportPanel(): JSX.Element {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState('');
  // name of the chosen file: the download must deliver EXACTLY it, not what
  // stayed in the text field from the previous choice
  const [picked, setPicked] = useState('');

  // the content is built LAZILY and only for the pressed button
  /* Estimating the weight of `run.json` serialises the body of every replication:
     measured 6.3 ms on the default network and 69.7 ms on a tandem×3 at R=50 —
     versus 0.003 ms for the earlier arithmetic. The call stood in the body of a
     component subscribed to `net`, so the price was paid on EVERY network edit,
     even with the panel collapsed. The result changes only with a new run — it is
memoised on that.

     BLOCKER (measured live): this `useMemo` used to stand BELOW the early `return`
     on `!result`. Before a run the component called 10 hooks, after a run — 11,
     and React crashed the whole tree with "Rendered more hooks than during the
     previous render". In practice: a click on the run button — the main action of
     the tool — gave a WHITE SCREEN (`document.body.innerText.length === 0`).
     Hooks are unconditional and stand BEFORE any exit; the "nothing to export"
     branch is checked after them. */
  const files = useMemo(
    () => (result ? runExportFiles(toNetworkCfg(net), result.reps, result.meta) : []),
    [net, result],
  );

  if (!result) {
    return (
      <Panel title="⬇ Выгрузка прогона" collapsible defaultOpen={false}>
        <div className="note muted">Сначала ▶ Прогон — выгружать пока нечего.</div>
      </Panel>
    );
  }
  const put = (name: string): void => {
    const f = files.find((x) => x.name === name)!;
    setText(f.content());
    setPicked(name);
    setCopied('');
  };
  /*
   * The download takes the content FROM THE FILE, not from the text field: on large
   * slices (measured: 126 MB) the field cannot hold it, and copying through the
   * clipboard there reports a false "clipboard unavailable" reason. The exchange
   * with GPI needs a file — its import takes <input type="file">.
   */
  const save = (): void => {
    const f = files.find((x) => x.name === picked);
    if (!f) { setCopied('сначала выбери файл кнопкой выше'); return; }
    setCopied(`сохранено: ${triggerDownload(f.name, f.content())}`);
  };
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('скопировано в буфер');
    } catch {
      setCopied('буфер недоступен — выдели текст и скопируй руками');
    }
  };
  return (
    <Panel title="⬇ Выгрузка прогона" collapsible defaultOpen={false}>
      {/*
        THE PRICE WAS NOT STATED. With 20 stations × 8 classes at R=50 the slices
        file is 3.2 million rows and 126 MB (measured), and it is delivered not
        as a download but through a text field and the clipboard: the tab hangs,
        and the `catch` around the clipboard reports a FALSE reason ("clipboard
        unavailable"). So the row count stands ON THE BUTTON, beyond the Excel
        sheet limit there is a direct warning, and beyond the delivery limit the
        button returns a refusal with a reason.
      */}
      <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
        <ExportButtons files={files} onPick={put} />
        <button disabled={text === ''} onClick={() => void copy()}>⧉ копировать</button>
        <button disabled={picked === ''} onClick={save}>💾 скачать файлом</button>
      </div>
      <textarea
        style={{ width: '100%', height: 90, font: '13px/1.45 ui-monospace, monospace', border: '1px solid var(--line-strong)', borderRadius: 6 }}
        placeholder="выбери файл — содержимое ляжет сюда (CSV: запятая, точка, UTF-8 с BOM)"
        value={text}
        readOnly
      />
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        В шапке — seed, окно, версия движка и хэш сети: без них цифры невозможно повторить.
        {copied !== '' && <span> · {copied}</span>}
      </div>
    </Panel>
  );
}

/**
 * EXPORT BUTTONS AS A PURE COMPONENT, so that they can be locked by a test.
 *
 * A `throw` inserted into the body of `RunExportPanel` went unnoticed by the
 * suite. The row count and the limit warning live HERE, so they must be checked
 * by a render, not only by eye: otherwise the promise "the person learns the
 * price BEFORE the click" rests on trust.
 */
export function ExportButtons({ files, onPick }: {
  files: Array<{ name: string; rows?: number; bytes?: number }>;
  onPick: (name: string) => void;
}): JSX.Element {
  return (
    <>
      {files.map((f) => (
          <button
            key={f.name}
            onClick={() => onPick(f.name)}
            title={f.rows === undefined ? undefined
              : f.rows > EXPORT_ROWS_HARD_LIMIT
                ? `${f.rows.toLocaleString('ru-RU')} строк — выгрузить нельзя, будет отказ с причиной`
                : `${f.rows.toLocaleString('ru-RU')} строк`}
          >
            {f.name}
            {/*
              THE PRICE USED TO LIVE IN A HINT. The visible banner lit up at the
              Excel sheet limit (1 048 576), while the delivery refusal comes
              EARLIER — at 800 000. In the band between them the button looked
              ordinary, and the price was visible only on mouse hover.

              It also turned out that the Excel branch is UNREACHABLE in
              principle: a file above its limit is not delivered at all. So there
              is no Excel warning, and the row count is printed ALWAYS — that is
              the promise "a person learns the price before the click", without
              thresholds and blind bands.
            */}
            {f.rows !== undefined && (
              f.rows > EXPORT_ROWS_HARD_LIMIT
                ? <span style={{ color: 'var(--crit-text)' }}> ⛔ {f.rows.toLocaleString('ru-RU')} строк — не выгрузится</span>
                : <span className="muted"> · {f.rows.toLocaleString('ru-RU')} строк</span>
            )}
            {/*
              JSON HAS NO ROWS. The button used to print "1010 rows" for 21 957
              physical lines in the file — a number not about this file at all,
              and the gate in the same units refused only at ~450 MB. Weight is
              what such a file really costs, and the price is stated in it.
            */}
            {f.bytes !== undefined && (
              tooHeavyForExport(f.bytes)
                ? <span style={{ color: 'var(--crit-text)' }}> ⛔ ~{(f.bytes / 1048576).toFixed(1)} МБ — не выгрузится</span>
                : <span className="muted"> · ~{(f.bytes / 1048576).toFixed(1)} МБ</span>
            )}
          </button>
        ))}
    </>
  );
}

export function ExportImportPanel(): JSX.Element {
  const exportJson = useSandboxStore((s) => s.exportJson);
  const importJson = useSandboxStore((s) => s.importJson);
  const [text, setText] = useState('');
  return (
    <Panel title="⧉ Экспорт / импорт JSON" collapsible defaultOpen={false}>
      <div className="row">
        <button onClick={() => setText(exportJson())}>⬇ Экспорт в поле</button>
        <button disabled={text.trim() === ''} onClick={() => importJson(text)}>⬆ Импорт из поля</button>
      </div>
      <textarea
        style={{ width: '100%', height: 90, font: '13px/1.45 ui-monospace, monospace', border: '1px solid var(--line-strong)', borderRadius: 6 }}
        placeholder="сюда ляжет экспорт; сюда же можно вставить чужой JSON для импорта"
        value={text}
        onChange={(ev) => setText(ev.target.value)}
      />
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        Импорт всегда проходит валидацию (битый/чужой JSON отклоняется с причиной в статус-строке).
      </div>
    </Panel>
  );
}

/**
 * EXPORT TO GPI.
 *
 * Two paths: (1) a patch by id as a file — GPI loads it and merges on its side;
 * (2) a merge HERE, given a GPI export — a fallback until the import change on
 * its side is released.
 *
 * The panel MUST print not "done" but the list of what the file lacks and what
 * the receiving side will fill in itself: unfilled descriptions, returns removed
 * for the DAG, missing metrics. A button without this list is a "plausible
 * screen" of exactly the kind the whole tool is built against.
 */
export function GpiExportView({ patch, warnings, merged, mergeError, onDownload, onFile, calibration, onCalibration, slot, onSlot, metricsBlocked, domains = null, domainsSource = null, emptyMapWarning = null }: {
  patch: GpiPatch;
  warnings: string[];
  merged: string | null;
  mergeError: string | null;
  onDownload: () => void;
  onFile: (file: File | undefined) => void;
  /** conversion of model time to calendar; an empty string = not set */
  calibration: { minutesPerUnit: string; hoursPerMonth: string };
  onCalibration: (patch: Partial<{ minutesPerUnit: string; hoursPerMonth: string }>) => void;
  slot: GpiMetricsSlot;
  onSlot: (slot: GpiMetricsSlot) => void;
  /** why the file has NO numbers; `null` — the numbers are there */
  metricsBlocked: string | null;
  /** tenant domains from its export; null — the GPI default applies */
  domains?: GpiDomain[] | null;
  domainsSource?: string | null;
  /** ⛔ the tenant's map is empty: the import would pull the default GPI tree into it */
  emptyMapWarning?: string | null;
}): JSX.Element {
  const metrics = typeof patch.metrics === 'string' ? null : patch.metrics;
  // a dash, not "0": in GPI a zero reads as "no losses" / "no manual work".
  // THE SAME number that goes into the file: the screen used to round to 0.1, and "30.27" showed as "30.3"
  const num = (v: number | null): string => (v === null ? '—' : String(v));
  return (
    <Panel title="🗺 Выгрузка в GPI">
      {/*
        * CALIBRATION. There is deliberately no default here — model time is
        * dimensionless, and "1 unit = 1 minute" would put a plausible number
        * about nothing on a manager's map (the same run under another
        * calibration gives other "minutes"). While the fields are empty the file
        * honestly says "not-exported".
        */}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>1 ед. модели =</span>
          <input
            type="number" min="0" step="any" style={{ width: 70, font: 'inherit' }}
            value={calibration.minutesPerUnit}
            onChange={(ev) => onCalibration({ minutesPerUnit: ev.target.value })}
          />
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>мин</span>
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>часов в месяце:</span>
          <input
            type="number" min="0" step="any" style={{ width: 70, font: 'inherit' }}
            placeholder={String(GPI_HOURS_PER_MONTH_HINT)}
            value={calibration.hoursPerMonth}
            onChange={(ev) => onCalibration({ hoursPerMonth: ev.target.value })}
          />
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>числа в слот:</span>
          <select style={{ font: 'inherit' }} value={slot} onChange={(ev) => onSlot(ev.target.value as GpiMetricsSlot)}>
            <option value="baseline">Было (baseline)</option>
            <option value="current">Стало (current)</option>
          </select>
        </label>
      </div>
      {metricsBlocked !== null && (
        <div className="note t-warn" style={{ marginTop: 6 }}>⚠ Чисел в файле не будет: {metricsBlocked}</div>
      )}
      {metrics !== null && (
        <div style={{ marginTop: 6 }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 'var(--t-note)' }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', paddingRight: 10 }}>узел</th>
                <th style={{ textAlign: 'right', paddingRight: 10 }}>время, {GPI_METRIC_UNITS.time}</th>
                <th style={{ textAlign: 'right', paddingRight: 10 }}>объём, {GPI_METRIC_UNITS.volume}</th>
                <th style={{ textAlign: 'right', paddingRight: 10 }}>потери, {GPI_METRIC_UNITS.lossPct}</th>
                <th style={{ textAlign: 'right' }}>ручной труд, {GPI_METRIC_UNITS.manualHours}</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(metrics.byNode).map(([id, m]) => (
                <tr key={id}>
                  <td style={{ paddingRight: 10 }}>{id}</td>
                  <td style={{ textAlign: 'right', paddingRight: 10 }}>{num(m.time)}</td>
                  <td style={{ textAlign: 'right', paddingRight: 10 }}>{num(m.volume)}</td>
                  <td style={{ textAlign: 'right', paddingRight: 10 }}>{num(m.lossPct)}</td>
                  <td style={{ textAlign: 'right' }}>{num(m.manualHours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
            Провенанс замера (уезжает в файл и показывается в GPI): {provenanceLine(metrics.provenance, metrics.calibration)}.
            Деньги (₾/мес) не выгружаются — они ведутся в GPI.
          </div>
        </div>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        <button onClick={onDownload}>
          ⬇ Патч для GPI ({patch.builds.length} узл.{metrics !== null ? ` + числа «${GPI_SLOT_LABEL[metrics.slot]}»` : ', без чисел'})
        </button>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span className="muted" style={{ fontSize: 'var(--t-note)' }}>или слить с выгрузкой GPI:</span>
          <input type="file" accept=".json,application/json" style={{ font: 'inherit', maxWidth: 190 }}
            onChange={(ev) => onFile(ev.target.files?.[0])} />
        </label>
      </div>
      {emptyMapWarning !== null && <div className="note t-warn" style={{ marginTop: 6 }}>{emptyMapWarning}</div>}
      {merged !== null && <div className="note" style={{ marginTop: 6 }}>✅ {merged}</div>}
      {mergeError !== null && <div className="note t-warn" style={{ marginTop: 6 }}>⛔ {mergeError}</div>}
      <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 'var(--t-note)' }}>
        {warnings.map((w, i) => <li key={i}>{w}</li>)}
      </ul>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 6 }}>
        {domains === null
          ? <><b>Справочник направлений — ДЕФОЛТНЫЙ</b> (6 веток GPI). У тенанта со своими доменами он другой:
            загрузите его выгрузку файлом (поле выше), и направления в инспекторе станут его.<br /></>
          : <>Справочник направлений — из «{domainsSource}»: {domains.map((d) => d.name).join(', ')}.<br /></>}
        Патч несёт ТОЛЬКО поля конструктора (название, направление, результат, что сдаётся, приёмка,
        видимость клиенту, зависимости). Стоимость, сроки, этап, этаж, иконку и код ведёт GPI — слияние идёт
        по id, и они переживают загрузку. Узлы GPI, которых нет в модели, не удаляются: модель описывает
        часть бизнеса, а не весь.
      </div>
    </Panel>
  );
}

export function GpiExportPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const result = useSandboxStore((s) => s.result);
  const [merged, setMerged] = useState<string | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const setGpiDomains = useSandboxStore((s) => s.setGpiDomains);
  const domains = useSandboxStore((s) => s.gpiDomains);
  const domainsSource = useSandboxStore((s) => s.gpiDomainsSource);
  const [emptyMapWarning, setEmptyMapWarning] = useState<string | null>(null);
  const [cal, setCal] = useState<{ minutesPerUnit: string; hoursPerMonth: string }>({ minutesPerUnit: '', hoursPerMonth: '' });
  const [slot, setSlot] = useState<GpiMetricsSlot>('current');

  /*
   * Whether there is anything to export is decided by the PURE `metricsBlockReason` —
   * here the store is only plugged in. A condition inside JSX would be checked by nothing.
   */
  let metricsBlocked = metricsBlockReason({ hasResult: result !== null, scarce: result?.scarce ?? null, raw: cal });
  let metrics: GpiMetricsPayload | undefined;
  if (metricsBlocked === null && result !== null) {
    const parsed: GpiCalibration = {
      minutesPerUnit: parseCalibrationField(cal.minutesPerUnit),
      hoursPerMonth: parseCalibrationField(cal.hoursPerMonth),
    };
    try {
      /*
       * The measurement timestamp comes from OUTSIDE (the module stays deterministic) but
       * it must come: without it a week-old patch is indistinguishable in GPI from
       * today's one (the `measuredAt` branch used to run only in tests).
       */
      metrics = buildGpiMetrics({ net, reps: result.reps, meta: result.meta, cal: parsed, slot, measuredAt: result.meta.exportedAt ?? new Date().toISOString() });
    } catch (e) {
      metricsBlocked = e instanceof Error ? e.message : String(e);
    }
  }

  const patch = buildGpiPatch(net, metrics);
  const warnings = gpiExportWarnings(net, metrics, domains);

  const onFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setMerged(null);
    setMergeError(null);
    try {
      const raw = JSON.parse(await file.text()) as unknown;
      /*
       * The tenant's domain list is taken from THE SAME export. We used to know only
       * the six GPI defaults, and in a tenant with its own domains our branches
       * silently became "system" — and if it has no such domain, the node was
       * orphaned and the domain editor started answering 409.
       */
      // local instead of all-or-nothing: a broken domain is dropped and named, rather than silently falling back to the whole default list
      const dr = readGpiDomainsReport(raw);
      setGpiDomains(dr.domains, file.name);
      const domainNote = dr.dropped.length > 0 ? redactSecrets(`⚠ справочник направлений: отброшено ${dr.dropped.length} — ${dr.dropped.slice(0, 3).join('; ')}`) : null;
      if (tenantHasNoMap(raw)) {
        setEmptyMapWarning(
          '⛔ у этого тенанта карта ПУСТА. Импорт патча в GPI сохранит ему не только ваши узлы: вкладка держит в памяти ДЕФОЛТНОЕ дерево (83 узла), и они уедут на сервер вместе с патчем — у тенанта со своими доменами все они станут сиротами и запрут редактор доменов. Сначала заведите ему карту в GPI (или импортируйте в тенанта, где карта уже есть).'
          + (domainNote === null ? '' : ` ${domainNote}`),
        );
      } else {
        setEmptyMapWarning(domainNote);
      }
      const builds = readGpiBuilds(raw);
      const report = mergeGpiBuilds(builds, patch);
      const name = triggerDownload(
        `gpi-roadmap-merged-${report.builds.length}.json`,
        JSON.stringify({ roadmap: { builds: report.builds } }, null, 2),
      );
      setMerged(mergeSummary(report, builds.length, name));
    } catch (e) {
      setMergeError(`Слияние не выполнено: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <GpiExportView
      patch={patch}
      warnings={warnings}
      merged={merged}
      mergeError={mergeError}
      calibration={cal}
      onCalibration={(p) => setCal((prev) => ({ ...prev, ...p }))}
      slot={slot}
      onSlot={setSlot}
      metricsBlocked={metricsBlocked}
      domains={domains}
      domainsSource={domainsSource}
      emptyMapWarning={emptyMapWarning}
      onDownload={() => triggerDownload(
        `gpi-patch-${patch.builds.length}-nodes${metrics !== undefined ? `-${metrics.slot}` : ''}.json`,
        JSON.stringify(patch, null, 2),
      )}
      onFile={(f) => { void onFile(f); }}
    />
  );
}

/* ── the sandbox itself ── */

/**
 * Validation issue line: the first one as text, "N more" expands in place.
 * Collapsing ALL of them (like "⛔ 2 · ⚠ 1") would please the eye and be dishonest:
 * an issue that has to be opened first is not printed on screen.
 */
export function IssueLine(
  { items, kind }: { items: ReadonlyArray<{ where?: string; text: string }>; kind: 'error' | 'warn' },
): JSX.Element | null {
  if (items.length === 0) return null;
  const mark = kind === 'error' ? '⛔' : '⚠';
  const cls = kind === 'error' ? 't-crit' : 't-warn';
  const line = (i: { where?: string; text: string }): string => `${mark} ${i.where ? `[${i.where}] ` : ''}${i.text}`;
  const [first, ...rest] = items;
  return (
    <div className={`note ${cls} appbar__issues`}>
      <span>{line(first!)}</span>
      {rest.length > 0 && (
        <details style={{ display: 'inline' }}>
          <summary className="appbar__more">ещё {rest.length}</summary>
          <div style={{ marginTop: 2 }}>
            {rest.map((i, n) => <div key={n}>{line(i)}</div>)}
          </div>
        </details>
      )}
    </div>
  );
}

function SandboxInner(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const selectedId = useSandboxStore((s) => s.selectedId);
  const issues = useSandboxStore((s) => s.issues);
  const seed = useSandboxStore((s) => s.seed);
  const setSeed = useSandboxStore((s) => s.setSeed);
  const replications = useSandboxStore((s) => s.replications);
  const setReplications = useSandboxStore((s) => s.setReplications);
  const running = useSandboxStore((s) => s.running);
  const run = useSandboxStore((s) => s.run);
  const reset = useSandboxStore((s) => s.reset);
  const message = useSandboxStore((s) => s.message);
  const positions = useSandboxStore((s) => s.positions);
  const setPosition = useSandboxStore((s) => s.setPosition);
  const origin = useSandboxStore((s) => s.origin);
  const challengeOn = useSandboxStore((s) => s.challenge);
  const [leftTab, setLeftTab] = useState<'node' | 'net' | 'store'>('node');
  // a click on a node in the diagram = "I want to set it up": the tab follows the selection
  useEffect(() => { if (selectedId !== null) setLeftTab('node'); }, [selectedId]);

  /*
   * COLD ENTRY. A task survives a reload, the sandbox network does not: the person
   * came back to the chosen task and SOMEONE ELSE'S network on the canvas, while
   * the "open the task diagram" button lay at y=946 on a 900 screen — below the
   * fold. Nothing to lose: the network is not saved, and an empty edit stack means
   * nobody touched it in this session. Then we open the task diagram ourselves.
   */
  const taskNow = useStore((st) => st.task);
  const configNow = useStore((st) => st.config);
  const loadFromTask = useSandboxStore((st) => st.loadFromTask);
  useEffect(() => {
    // only if there is nothing to lose (run, challenge, verdict, layer values, edits — see cold-entry.ts);
    // otherwise entering the sandbox silently erased the result
    if (taskNow !== null && coldLoadAllowed(true, useSandboxStore.getState())) loadFromTask(taskNow, configNow);
    // deliberately only on task change: edits within the session do not touch this effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskNow?.id]);
  const undoDepth = useSandboxStore((s) => s.undoStack.length);
  const undo = useSandboxStore((s) => s.undo);

  const computed = useMemo(() => sandboxLayout(net, selectedId, positions), [net, selectedId, positions]);
  // controlled nodes and applyNodeChanges moved to NetworkCanvas — the shared canvas

  const errors = issues.filter((i) => i.severity === 'error');
  const warns = issues.filter((i) => i.severity === 'warn');

  return (
    <div className="sandbox-grid">
      {/*
        CONTROL HEADER. There used to be four tiers in a row: task bounds, the
        row of run controls, the numbers strip and the problem list — 295px of
        the first screen before any content (measured at 1512×900). Now one row:
        the main action, undo, reset, run parameters under the gear, the state —
        and the run numbers next to them, not a line below. Nothing is hidden:
        the parameters open with one click, the problems stand right here as
        chips and expand in place.
      */}
      <div className="panel work-bar appbar" style={{ gridColumn: '1 / 4', marginBottom: 0 }}>
        {origin && <TaskBoundsBar />}
        <div className="appbar__row">
          <details className="pop">
            <summary className="pop__btn" title="сид и число репликаций прогона схемы">⚙ Параметры</summary>
            <div className="pop__body">
              <label className="pop__field">сид
                <NumInput int width={90} value={seed} onCommit={(v) => v !== undefined && setSeed(v)} />
              </label>
              <label className="pop__field">репликаций
                <NumInput int width={60} value={replications} onCommit={(v) => v !== undefined && setReplications(v)} />
              </label>
              <AutoPrecisionField />
            </div>
          </details>
          {/* run became async (chunks per replication) — the button is disabled while running */}
          {/*
            The button says it runs the DIAGRAM, not just "run": there is a second
            run on screen — the task run in the left panel, and it computes the
            verdict by the task statement. Measured: after a task run the
            indicators column stayed empty, because it shows the diagram run —
            and the two could not be told apart by the button names.
          */}
          <button className="go" disabled={running || errors.length > 0} onClick={() => void run()}>▶ Прогон схемы</button>
          <button className="icon" title="откат последней правки сети" disabled={undoDepth === 0} onClick={() => undo()}>↶ ({undoDepth})</button>
          <button className="icon" title="вернуть стартовую сеть" onClick={() => reset()}>↺ Сброс</button>
          <span className="status appbar__status">{message}</span>
          {/* The challenge entry is in the header: as a separate strip it took 41px of
              the first screen while being an entry, not work. A started challenge is
              already work, and it expands into its own row (below). */}
          {challengeOn === null && <ChallengeSection />}
        </div>
        {/* The run numbers are on their OWN full-width row: in the shared row they got
            337px of 1470 and fell apart over 159px of height (measured). */}
        <div className="appbar__numbers">
          <span className="muted" style={{ fontSize: 'var(--t-note)', marginRight: 'var(--sp-2)' }}>прогон схемы:</span>
          <RunSummaryBar />
        </div>
        {/*
          The key run numbers are HERE, not only in the result panel 744 px below
          the fold (see `RunSummaryView`). The strip is drawn only when there is
          a result: any network edit resets `result` (`withNet`), so it cannot
          show stale numbers.
        */}
        {/* Problems: the FIRST is always text (a warning one has to click to see is
            not a warning), the rest expand in place. */}
        <IssueLine items={errors} kind="error" />
        <IssueLine items={warns} kind="warn" />
      </div>

      {/* what the parallelisation was paid with — visible only here */}
      <AssemblyPanel />

      {/* the challenge section (everything needed to succeed is rendered here) */}
      {challengeOn !== null && <ChallengeSection />}

      {/* left: the task (the separate trainer tab is gone) + the node list */}
      {/*
        The task is a SEPARATE grid block, not the first panel of the settings
        column. Measured at 390px: as a single column one had to scroll 2749px
        to the diagram, because the inspector, pools, rules and presets lay
        between the statement and the canvas. The split gives a phone the order
        "task → diagram → settings", and the desktop the same left column (two rows of one column).
      */}
      <div className="sandbox-left">
        <div className="sandbox-side sandbox-side--task">
          <TaskDock />
        </div>

        {/*
          THE LEFT COLUMN IS TABBED. Measured at 1512×900: 2261px of content with
          761 visible — three screens of scrolling, of which 889px is the task and
          694px the node inspector. They are rarely needed at once: first the
          statement is read, then the node is tuned. A click on a node in the
          diagram opens the node tab itself, so no extra move appeared.
        */}
        <div className="sandbox-side sandbox-side--settings">
        <div className="tabs" role="tablist" aria-label="Настройки">
          {([['node', '🔧 Узел'], ['net', '🕸 Сеть'], ['store', '💾 Пресеты']] as const).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={leftTab === id}
              className={`tab${leftTab === id ? ' tab--on' : ''}`}
              onClick={() => setLeftTab(id)}
            >{label}</button>
          ))}
        </div>
        {/* the node list and structure editing are a shared module, the designer uses it too */}
        {leftTab === 'net' && <NodesPanel />}
        {/*
          Node settings stand NEXT to the node list and the diagram: pick a node
          and tune its parameters right here. Earlier the inspector lived in the
          right column, above eighteen report panels, and "configure" and "see
          what came out" competed for one column.
        */}
          {leftTab === 'node' && <Inspector />}
          {leftTab === 'net' && (
            <>
              <ResourcePoolEditor />
              <MotivationEditor />
              <RulesEditor />
            </>
          )}
          {leftTab === 'store' && (
            <>
              <PresetsPanel />
              <SavedNetsPanel />
            </>
          )}
        </div>
      </div>

      {/* centre: the graph — the canvas is shared with the trainer, dragging is enabled only here */}
      <div className="center" style={{ minHeight: 0 }}>
        {/*
          After a task change the hand-out node and SINK used to stay beyond the
          canvas edge until a manual "Fit View". React Flow's `fitView` fires only
          on MOUNT, and the canvas was not remounted on a task change. The task
          key remounts it: the view is fitted anew, and the local copy of nodes
          starts from the new ones at once (fitting in an effect would fit the
          old ones). A network edit does not change the key — the view does not jump.
        */}
        <NetworkCanvas
          key={`canvas-${origin?.taskId ?? 'free'}`}
          nodes={computed.nodes}
          edges={computed.edges}
          nodeTypes={sandNodeTypes}
          draggable
          onNodeMoved={(id, pos) => setPosition(id, pos)}
        />
      </div>

      {/*
        The right side is ordered by reading priority, not by order of appearance
        in code: what I configure (inspector) → what came out (summary) → what
        conclusion follows (artifact) → what explains it (economics, charts,
        recording) → how to take it out (exports). Earlier the order was the
        reverse in meaning: the decision artifact — the main output of the tool — came sixth.
      */}
      <div className="sandbox-side sandbox-side--results" style={{ overflow: 'auto', minHeight: 0 }}>
        <ResultsTabs />
      </div>
    </div>
  );
}

/**
 * INDICATORS AND CHARTS — AS TABS, NOT A FEED.
 *
 * Before: 18 panels in a row in a 372px column. A feed of identical panels gives
 * no landmark: to find a chart you have to read everything. The tab order follows
 * the question a person asks: "what came out" → "what shape" → "where is it
 * slow" → "what do we decide" → "what does it cost" → "how did it go" → "take it away".
 *
 * A panel outside the active tab is not mounted: heavy charts are not computed
 * for a column nobody looks at.
 */
const RESULT_TABS = [
  { id: 'summary', label: 'Итоги' },
  { id: 'shape', label: 'Форма' },
  { id: 'where', label: 'Где долго' },
  { id: 'decide', label: 'Решение' },
  { id: 'money', label: 'Деньги' },
  // "who fixes it" — departments, handoffs, role income (on a button, like the report section)
  { id: 'org', label: 'Отделы' },
  { id: 'record', label: 'Запись' },
  { id: 'export', label: 'Выгрузка' },
] as const;
type ResultTab = (typeof RESULT_TABS)[number]['id'];

export function ResultsTabs(): JSX.Element {
  const [tab, setTab] = useState<ResultTab>('summary');
  const hasRun = useSandboxStore((s) => s.result) !== null;
  return (
    <>
      {/* The TASK verdict stands ABOVE the tabs and is not hidden in any of them:
          after a task run the indicators column used to stay silent, because the
          tabs show the run of the DIAGRAM. That is why this panel is mounted here,
          outside the tab switch, and is always visible once a task run exists. */}
      <TaskVerdictPanel />
      {/* A caption saying WHOSE run this is: the diagram numbers (here) and the task
          numbers (the panel above) stand on screen at once and could not be told
          apart: "pooled-sample p95=15.8" next to "task result
          PASS · p95 3.1". */}
      <div className="sec-title" style={{ marginTop: 'var(--sp-2)' }}>Показатели прогона СХЕМЫ</div>
      <div className="tabs" role="tablist" aria-label="Показатели прогона схемы">
        {RESULT_TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`tab${tab === t.id ? ' tab--on' : ''}`}
            onClick={() => setTab(t.id)}
          >{t.label}</button>
        ))}
      </div>
      {/*
        An empty state instead of silence: before the first run the indicators
        column was an empty 392px field — a person cannot tell whether it is broken or meant to be.
        An empty state teaches the interface instead of saying "nothing here".
      */}
      {!hasRun && (
        <div className="panel empty">
          <b>Показателей пока нет</b>
          <div className="note" style={{ marginTop: 4 }}>
            Нажми <b>▶ Прогон схемы</b> (полоса инструментов) — появятся ρ и очереди по
            узлам, форма распределения времени прохода, чувствительность к рычагам и запись прогона.
            <br />
            <b>▶ Прогон задачи</b> (панель задачи слева) — другое: он считает вердикт по
            условию задачи, и его числа печатаются ВЫШЕ, в блоке «Результат задачи».
          </div>
        </div>
      )}
      {tab === 'summary' && (
        <>
          <ResultsTable />
        {/*
          Right under the run summary — deliberately. The numbers in
          `ResultsTable` are computed with a warm-up nobody checked; the question
          "did it reach steady state at all" must stand next to the answer, not
          at the end of the scroll (the rule "a warning one has to scroll to is
          not a warning"). It also stands BEFORE the shape analysis: arguing
          about the distribution tail before reaching steady state is premature.
        */}
          <RunLengthPanel />
        </>
      )}
      {/* the distribution shape answers "what shape", not "how much" */}
      {tab === 'shape' && <DistributionPanel />}
      {tab === 'where' && (
        <>
          <BalancePanel />
          {/* "where it is slow" from the summary is only one of three answers; the other two are here */}
          <SensitivityPanel />
          <TransientSection />
        </>
      )}
      {tab === 'decide' && (
        <>
          <DecisionPanel />
          <ScenarioCompare />
        {/*
          Right after "compare two scenarios" — what was missing there. A
          comparison answers "is A better than B?", a plan answers "how the
          response depends on the levers" and stores the answers in a journal
          from which they can be retrieved.
        */}
          <ExperimentPanel />
        </>
      )}
      {tab === 'money' && <EconomicsPanel />}
      {tab === 'org' && <OrgPanel />}
      {tab === 'record' && (
        <>
          <RunCharts />
          <PlaybackPanel />
        </>
      )}
      {tab === 'export' && (
        <>
          <OnePagerPanel />
          <RunExportPanel />
          <GpiExportPanel />
          <ExportImportPanel />
        </>
      )}
    </>
  );
}

export function SandboxPanel(): JSX.Element {
  return (
    <ReactFlowProvider>
      <SandboxInner />
    </ReactFlowProvider>
  );
}
