/**
 * «🛠 Конструктор»: свободное строительство сети — добавление/удаление нод,
 * микроменеджмент каждого поля каждой ноды, прогон DES + аналитический оверлей.
 * Реюз паттернов GraphCanvas/StationNode (React Flow, послойная раскладка).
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

/* ── числовой инпут, не теряющий дробный ввод (value = строка при редактировании) ── */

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
  // Б-414: выключено в СТОП-фазе — причина у самого поля (как у кнопок, `lockAttrs`), а не только строкой над панелью
  const netLocked = useNetEditLocked();
  // Ф5 (ревью HIGH-2): невалидный текст возвращает значение до правки и говорит почему
  const [bad, setBad] = useState<string | null>(null);
  const atFocus = useRef<number | undefined>(value);
  // что уже ушло в модель за эту правку: возврат шлётся, только если префикс успел уйти
  const sent = useRef<number | undefined>(value);
  useEffect(() => {
    if (!focused) { setText(value === undefined ? '' : String(value)); setBad(null); }
  }, [value, focused]);
  const input = (
    <input
      /* на телефоне открывалась QWERTY: поле числовое, значит и клавиатура числовая */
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
        // валидное — как раньше, на каждом нажатии; отказ — только откат ушедшего префикса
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

/* ── Ф29: политика повторов на ребре (попытки + пауза + мёртвая очередь) ── */

function RetryEditor({ stationId, index, edge, setEdge, locked = false }: {
  stationId: string;
  index: number;
  edge: SandboxEdge;
  setEdge: (id: string, index: number, patch: Partial<SandboxEdge>) => void;
  /** Б-452: СТОП-фаза — `setEdge` правку отвергает, поля выключены */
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

/* ── Ф24: юнит-экономика — SLO как деньги, а не как гейт ── */

export function EconomicsPanel(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const spec = useSandboxStore((s) => s.economics);
  // ревью слияния №4: одна валюта — таблицы цен сети
  const cur = currencyOf(net);
  const setEconomics = useSandboxStore((s) => s.setEconomics);
  const curve = useSandboxStore((s) => s.curve);
  const curveRunning = useSandboxStore((s) => s.curveRunning);
  const buildCurve = useSandboxStore((s) => s.buildCurve);
  const selectedId = useSandboxStore((s) => s.selectedId);
  // Б-430: в СТОП-фазе цены (они в `net.costs`) стор не принимает — поля выключены и подписаны, а не молча глухи
  const locked = useNetEditLocked();

  if (!result) return null;
  // ревью 340b150: ФОТ по сменам — на окне этого прогона [прогрев, прогрев + окно]
  const warmup = useSandboxStore.getState().warmup;
  const e = evaluateEconomics(net, result.reps, spec, warmup);
  const parts = costBreakdown(e);
  const target = selectedId !== null && selectedId !== SANDBOX_SRC ? selectedId : net.stations[0]?.id;
  // цены могут сами по себе поощрять отказы — об этом надо сказать, а не молчать
  /*
   * 🔴 РЕВЬЮ: ЭКОНОМИКА СУДИЛА ПО ДРУГОМУ p95, ЧЕМ ПАНЕЛЬ РАСПРЕДЕЛЕНИЯ.
   * Здесь стоял `result.leadP95` — среднее квантилей по репликациям, — тогда
   * как вердикт SLO на экране считается по КВАНТИЛЮ ОБЪЕДИНЁННОЙ ВЫБОРКИ.
   * Замер расхождения на бимодальной сцене: 7.7701 против 7.4493 (4.31 %), и
   * при пороге 7.6097 два числа давали ПРОТИВОПОЛОЖНЫЕ вердикты. Приведено к
   * пулу — обоснование в `SANDBOX_P95_NOTE` (граница и доля обязаны считаться
   * по одной выборке).
   */
  const p95Pool = result.leadDist.p95;
  const warnings = specWarnings(spec, {
    meanLeadTime: result.leadP50,
    tailLeadTime: p95Pool, // платит система хвостом, а не медианой (ревью)
    anyMeetsSlo: curve === null ? p95Pool <= spec.sloLeadTime : curve.points.some((p) => p.meetsSlo),
  });
  const degradation = curve ? degradationWarning(curve) : null;
  return (
    <div className="panel">
      <h3>💰 Экономика прогона</h3>
      {/* ревью-5: учебные цены — сказано здесь же (панель живёт и во вкладке «Деньги», и в «Ценах сети») */}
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
        {/* эти две цены раньше списывались невидимо — их не было в панели вовсе */}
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
      {/* Б-2: одна строка потерь — та же, что в отчёте (losses.ts → lossesText) */}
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

/* ── Графики прогона: ряды Ф21 линиями, без внешних библиотек ── */

/** Слоты рядов — из токенов, фиксированным порядком (см. `RunTools.tsx`). */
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
   * Ф42: график рисуется 1:1, а не в `viewBox` 520px, растянутом на колонку 300px.
   * Растяжение сжимало и подписи осей: номинальные 9px показывались примерно
   * пятью — то есть шкала графика была нечитаемой в принципе, при том что в коде
   * размер выглядел «просто мелким».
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

  // клик по графику = переход на кадр: график и плеер показывают ОДНО состояние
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
        {/* сетка по горизонтали: без неё уровень читается только по краям */}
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

/* ── Ф51-Б5: транзиентная статистика — то, что средние прячут ── */

function TransientSection(): JSX.Element | null {
  const ctx = useSandboxStore((s) => s.result?.ctx ?? null);
  return ctx ? <TransientTool ctx={ctx} /> : null;
}

/* ── Ф23: плеер записи — как рождается затор и куда переползает ── */

function PlaybackPanel(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const frame = useSandboxStore((s) => s.frame);
  const setFrame = useSandboxStore((s) => s.setFrame);
  const [playing, setPlaying] = useState(false);

  const total = result?.timeline.length ?? 0;
  useEffect(() => {
    if (total === 0) {
      setPlaying(false); // запись исчезла (правка сети) — плеер не должен «продолжать» на следующей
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
    // сворачивание останавливает воспроизведение: иначе узлы на холсте
    // продолжают перекрашиваться, а кнопки паузы на экране уже нет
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
        // расхождение записи и итогов — не баг, а урок: итоги считают только
        // дождавшихся, запись видит и застрявших (ревью-1)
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

/* ── React Flow: раскладка по топологической глубине (как GraphCanvas.layout) ── */


export function sandboxLayout(net: SandboxNet, selectedId: string | null, positions: Record<string, XY>, step?: Readonly<XY>): { nodes: Node[]; edges: Edge[] } {
  const route = sourceRoute(net);
  /*
   * Входом потока может быть не только станция: сеть вправе начинаться с дороги
   * (сперва везём, потом обрабатываем), с расщепителя или с барьера. Пока набор
   * состоял из одних станций, стрелка от источника к такому входу не рисовалась
   * вовсе — узел висел без входа на валидной сети (найдено независимым ревью).
   */
  const ids = new Set([
    ...net.stations.map((s) => s.id),
    ...(net.transits ?? []).map((t) => t.id),
    ...(net.forks ?? []).map((f) => f.id),
    ...(net.joins ?? []).map((j) => j.id),
  ]);
  // авто-раскладка по топологической глубине + сохранённые (драгом) позиции —
  // чистая логика в logic/sandbox.sandboxLayoutPositions (тестируется без DOM)
  const pos = sandboxLayoutPositions(net, positions, step);
  // ревью циклов: возврат — обратное ребро обхода (как в сводке), а не «цель левее» (ручное перетаскивание путало)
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
      // колбэк выбора едет в data — так узел-сток остаётся ОБЩИМ с Тренажёром
      onSelect: () => useSandboxStore.getState().select(SANDBOX_SRC),
    },
  });
  for (const st of net.stations) {
    nodes.push({ id: st.id, type: 'sand', position: pos[st.id]!, data: { stationId: st.id } });
  }
  // Ф27: барьеры на схеме обязательны. Невидимый расщепитель означает, что
  // человек смотрит на две станции и не видит, ЧТО их связывает, — а связывает
  // именно ожидание сборки, ради которого всё и затевалось.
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
   * Ф53/аудит 15.09: дорога на схеме обязательна. Её не рисовали вовсе — и
   * задача, у которой основная доля времени цикла проходит в пути, выглядела
   * как «станция → сток»: человек искал узкое место среди приборов, хотя ждать
   * его заставляла дорога. Подпись несёт время в пути: узел-задержка отличается
   * от станции именно тем, что очереди в нём нет, а время — есть.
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

  // Ф29: мёртвая очередь видна на графе, как только у ребра есть политика повторов —
  // «тихой потери» на схеме быть не должно
  const retryEdges = net.stations.flatMap((st) => st.out.map((e, i) => ({ st, e, i })).filter((x) => x.e.retry));
  if (retryEdges.length > 0) {
    const sinkPos = pos[SANDBOX_SINK]!;
    nodes.push({
      id: SANDBOX_DLQ,
      type: 'io',
      // перетащенную игроком позицию уважаем: граф draggable, и узел, который
      // молча возвращается под сток, выглядит как сломанный холст
      position: pos[SANDBOX_DLQ] ?? { x: sinkPos.x, y: sinkPos.y + 120 },
      // «потери» словом, а не только глифом: мёртвую очередь нельзя спутать с
      // успешным выходом — потерянная заявка SLO не выполнила
      data: { label: '💀 DLQ — потери', selectable: false, selected: false },
    });
  }

  const edges: Edge[] = [];
  for (const { st, e, i } of retryEdges) {
    edges.push({
      id: `${st.id}-dlq${i}`,
      source: st.id,
      target: SANDBOX_DLQ,
      // число попыток — в подписи: «исчерпал попытки» не говорит, сколько их было,
      // а именно этот параметр человек и крутит, глядя на долю потерь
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
        // петля «в себя» — дугой над узлом, иначе ребро и подпись прячутся под ним;
        // циклы 07.11: возврат на шаг левее — дугой под узлами (раньше ложился поверх связи вперёд)
        ...(e.to === st.id ? { type: 'selfLoop' } : back.has(`${st.id}->${e.to}`) ? { type: 'backLoop' } : {}),
      });
    });
  }
  return { nodes, edges };
}

/**
 * В2 (браузерная проверка сети 220 узлов): τ=0.50113636363636 раздувал узел шире шага раскладки — дробь до 4 значащих
 * цифр; ревью: целую часть больших значений не искажаем (τ=12345.678 → 12346, а не 12350).
 */
export const short = (x: number): string => {
  if (!Number.isFinite(x)) return String(x);
  return Math.abs(x) >= 1000 ? String(Math.round(x)) : String(Number(x.toPrecision(4)));
};

export function SandStationNode({ data }: NodeProps): JSX.Element {
  const stationId = (data as { stationId: string }).stationId;
  // блок 2: во вкладке НЕ «Поток» Проектировщика данные потока (загрузка, очередь, ρ/Lq/Wq) не показываются;
  // по умолчанию (Конструктор) — показываются, как было
  const flowView = (data as { flowView?: boolean }).flowView !== false;
  const st = useSandboxStore((s) => s.net.stations.find((x) => x.id === stationId));
  const selected = useSandboxStore((s) => s.selectedId) === stationId;
  const select = useSandboxStore((s) => s.select);
  const m = useSandboxStore((s) => s.result?.perStation.find((x) => x.id === stationId));
  const frame = useSandboxStore((s) => s.frame);
  const result = useSandboxStore((s) => s.result);
  if (!st) return <div className="stnode">?</div>;

  /**
   * Вид узла — ОБЩИЙ с Тренажёром (`NodeVisuals`). Раньше здесь жила своя копия
   * покраски, полосы и подписи: слой вынесли, но Конструктор на него не перевели,
   * и «вид одинаков в обеих вкладках» ничем не удерживалось (находка ревью).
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
      {/* Б-282: бейдж L041/L042 у шага роли — когда «Отделы и мотивация» посчитаны для этой модели и прогона */}
      <OrgStationBadge stationId={stationId} />
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export const sandNodeTypes = { sand: SandStationNode, io: IONode };

/* ── Ф23 §7e: та же λ, разный cv — «дробовик» в числах ── */

/**
 * Ф52 п.2: РАЗМЕТКА СРАВНЕНИЯ cv — ЧЕТВЁРТЫЙ ПОТРЕБИТЕЛЬ ОКНА.
 *
 * `CvCompare` держит свой отчёт в локальном состоянии, а окно прогона читает из
 * стора живьём. До появления сеттера окна расхождения быть не могло; с ним —
 * под живой подписью могли стоять числа, посчитанные на другом окне. Три панели
 * (чувствительность, эксперименты, длина прогона) при починке MED-7 это
 * получили, эта — была забыта.
 *
 * Своё окно печатается ВСЕГДА, а не только при расхождении: сравнивать два
 * прогона можно лишь внутри одного окна, и знаменатель должен быть виден без
 * клика (правило `Panel.tsx`: предупреждение, до которого надо доскроллить, —
 * не предупреждение).
 */
export function CvCompareView({ report, current, busy, error, onRun }: {
  /**
   * Числа и окно приходят ОДНИМ объектом намеренно. Двумя пропсами обёртка
   * могла бы передать окно, на котором НЕ считали, — и предупреждение молчало
   * бы ровно там, где оно нужно. Здесь такого места просто нет.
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

/** Обёртка со стором: разметка живёт в чистой `CvCompareView` (см. выше). */
function CvCompare(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  // числа и их окно — ОДНА ячейка состояния: раздельные могли разъехаться
  const [report, setReport] = useState<CvReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (): Promise<void> => {
    setBusy(true);
    setError('');
    await new Promise((r) => setTimeout(r, 0)); // дать вкладке отрисовать «считаю…»
    try {
      // R игрока, а не зашитая пятёрка; ошибки показываем, а не роняем в консоль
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

/* ── панель микроменеджмента выбранной ноды ── */

/**
 * Ф50-Б2 — редактор расписания смен.
 *
 * Ступень = «до момента T работает c приборов». За последней ступенью приборов
 * НЕТ (ночь), при периоде расписание повторяется. Пресеты — не украшение: без
 * них человек не догадается, что «7 в штате» и «3 в смене» вообще различимы.
 */
/**
 * Ф50-Б3 — переключатель «свои приборы ⇄ люди из пула».
 *
 * Это и есть ТРИГГЕР блока: без него ресурсная модель существует только в ядре,
 * а для человека за экраном её нет вовсе.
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
 * Ф50-Б3 — редактор ПУЛА ЛЮДЕЙ.
 *
 * Человек здесь — не «ещё один прибор», а строка с навыками: на каких станциях
 * умеет и с какой относительной скоростью. Именно это владелец и просил
 * выразить: «один сотрудник сидит сразу на нескольких направлениях, и у них
 * разная квалификация».
 */
/**
 * 🔴 УПЛОТНЕНИЕ ПУСТОГО СОСТОЯНИЯ (замер живьём 2026-08-11).
 *
 * Пустые «Пул людей» и «Правила запуска» занимали 76 и 94 px чистой прозы —
 * 170 px, четверть первого экрана правой колонки, — и рассказывали про то, чего
 * в сети НЕТ. Из-за них итоги прогона уезжали ещё ниже сгиба.
 *
 * Граница соблюдена: ФАКТ состояния («пула нет, у каждой станции свои приборы»)
 * остаётся на виду — это ответ на вопрос «почему тут пусто», а не объяснение.
 * Под ⓘ уходит только «что будет, если добавить», то есть обучающая проза.
 *
 * 🔴 Факт стоит СНАРУЖИ `<details>`, а не в подписи `<summary>`. Оракул проекта
 * (`visibleText`) режет `<summary>` вместе с содержимым — и это правильно:
 * подпись у треугольника читается как «тут что-то свёрнуто», а не как строка
 * экрана. Первая версия этой правки несла факт в подписи, и замок её отверг.
 *
 * Вынесено чистым компонентом, чтобы границу можно было ЗАПЕРЕТЬ рендером:
 * `renderToStaticMarkup` + `visibleText` (тот же приём, что у `ResultsView`).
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

/** Пустые «Правила запуска»: факт на виду, «что даст правило» — под ⓘ. */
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
  // Б-363: в СТОП-фазе диагноза состав пула, навыки, смены и многозадачность заперты; имя человека — косметика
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
                  {/* Ф50-Б4: сколько дел в руках и цена подхвата — свойства
                      ЧЕЛОВЕКА, поэтому стоят в его строке, а не у станции */}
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
 * Ф50-Б6 — редактор КЛАССОВ заявок (в инспекторе источника).
 *
 * Приоритет здесь — единственная ручка, которая НЕ добавляет мощности. Поэтому
 * рядом с таблицей всегда стоит напоминание про закон сохранения: ускорение
 * важного класса оплачивается замедлением остальных.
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
 * 🔴 ПРЕДСТАВЛЕНИЕ ОТДЕЛЕНО ОТ СТОРА РАДИ ЗАМКА (долг «панель классов не
 * запирается экранным замком»). Компонент, читающий стор через `useSandboxStore`,
 * при серверном рендере видит СНИМОК начального состояния: тест ставит классы,
 * а на экране остаётся пустое состояние — и замок молча проверяет не то. Тот же
 * приём уже применён к `EdgeClassToggles`.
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
            🔴 Ф50-Б6: здесь стояло «а СУММА ожидания не изменится» — та же ложная
            теорема, что жила в комментарии ядра, только НА ЭКРАНЕ. Инвариант —
            это Σ ρ_k·Wq_k (взвешенная по загрузке), а не среднее ожидание. Замер
            (λ=0.4, доли 0.25/0.75, τ=0.2 и τ=2): перестановка приоритетов даёт
            средний Wq станции 2.61 → 4.12, то есть меняет его в полтора раза.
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
 * Ф50-Б5 — редактор ПРАВИЛ («верёвка» DBR/CONWIP).
 *
 * Правило придерживает ЗАПУСК, когда система перегружена. Два порога, а не один:
 * с одним правило дребезжит на каждой заявке. Ожидание при этом не исчезает — оно
 * переезжает ЗА периметр, и панель результатов обязана его показать.
 */
export function RulesEditor(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const addRule = useSandboxStore((s) => s.addRule);
  const removeRule = useSandboxStore((s) => s.removeRule);
  const updateRule = useSandboxStore((s) => s.updateRule);
  const rules = net.rules ?? [];
  // Б-363: контуры — физика прогона; в СТОП-фазе диагноза заперты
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
                  {/* В4: реакция — придержать вход или +люди на шаг со своими людьми */}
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
 * Ф54-cls — КОМУ ОТКРЫТО РЕБРО: маршрут по типу заявки.
 *
 * Компонент берёт всё ПРОПСАМИ, а не из стора, и это не стилевое предпочтение.
 * Замер: при `renderToStaticMarkup` zustand отдаёт НАЧАЛЬНОЕ состояние (SSR
 * читает `getInitialState`), поэтому замок, который ставит сеть через
 * `setState` и рендерит читающий стор компонент, проверяет дефолтную сеть и
 * зеленеет, что бы ни было написано в разметке. Пропсы делают экран
 * проверяемым.
 *
 * Показывается только когда классы вообще заданы: без них тумблеры были бы
 * обещанием фичи, которой в этой сети нет.
 *
 * Состояние написано СЛОВАМИ («всем» / «только: срочный»), а не одной лишь
 * подсветкой кнопки: цвет и `title` для человека, читающего экран, — это
 * отсутствие ответа, и замок на такую подпись прошёл бы, ничего не проверив.
 */
export function EdgeClassToggles({ stationId, out, classes, setEdge, locked = false }: {
  stationId: string;
  out: SandboxEdge[];
  classes: SandboxClass[];
  setEdge: (id: string, index: number, patch: Partial<SandboxEdge>) => void;
  /** Б-452: СТОП-фаза — `setEdge` правку отвергает, тумблеры выключены (пропом: окно вызывается и как функция) */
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
                   * «Открыто всем» и «открыто перечисленным всем поимённо» — одно
                   * и то же по физике, но разное по смыслу правки: список,
                   * совпавший с полным набором, возвращается в «общее ребро»,
                   * иначе добавление НОВОГО класса молча оставило бы его
                   * закрытым, а человек видел бы все тумблеры включёнными.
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
 * Шаг 4 связки с GPI — ПАНЕЛЬ ВВОДА БИЗНЕС-ОПИСАНИЯ УЗЛА.
 *
 * Замер перед правкой: поля `BusinessInfo` жили в модели с шага 3, круг через
 * файл их переносил, но во всём `apps/web/src` слова `business` не было ни в
 * одном компоненте — заполнить их было нечем.
 *
 * Что здесь обязано быть видно (и заперто `business-panel.test.ts`):
 *  1. Каждое поле с ВОПРОСОМ, на который оно отвечает: «Приёмка» без вопроса
 *     «по какому признаку видно, что работа принята» заполняется пожеланием.
 *  2. Сколько заполнено ЧИСЛОМ и чего не хватает ПОИМЁННО.
 *  3. Что произойдёт при выгрузке незаполненного — дословно: GPI подставит
 *     «Новая функция», stage 0, cost 0, и карта будет пустой по смыслу.
 *  4. Что цена и срок ПОСТРОЙКИ здесь не редактируются и почему (решение
 *     владельца: они ведутся в GPI, выгрузка — слияние по id).
 *
 * Тексты не меняют физику, поэтому правка НЕ сбрасывает прогон.
 */
/*
 * ⚠ ЧИСТЫЙ VIEW С ПРОПСАМИ, а обёртка ниже. Причина ровно та, что записана в
 * `distribution-panel.test.ts`: на серверном рендере компонент, читающий стор,
 * отдаёт НАЧАЛЬНОЕ состояние, и замок по такой панели проверял бы стартовый
 * экран, что бы в сторе ни лежало. Разделение позволяет запереть содержимое.
 */
export function BusinessEditorView({ id, info, ready, onChange, branches = GPI_BRANCHES, branchesSource = null }: {
  id: string;
  info: BusinessInfo | undefined;
  ready: NodeReadiness;
  onChange: (patch: BusinessPatch) => void;
  /** направления ЭТОГО тенанта; по умолчанию — дефолтная шестёрка GPI */
  branches?: ReadonlyArray<{ id: string; name: string }>;
  /** имя файла-источника справочника; null — справочник дефолтный */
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
               * Направление — СПИСОК, а не свободный текст. `normalizeRoadmapBuild`
               * (`app.js:625`) принимает только эти шесть id и всё прочее молча
               * заменяет на «Система»: свободная строка уехала бы на карту чужой
               * веткой, и заметить это было бы нечем.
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
        * Шаг 4: флаг решает ОДНУ метрику GPI — «Ручной труд, ч/мес». Прибор
        * модели это и оператор, и бот; движок их не различает, а агрегат GPI
        * «освобождено ч/мес» складывает узлы. Без флага автоматический шаг
        * принёс бы на карту десятки «ручных» часов, и вывод про автоматизацию
        * был бы куплен этим сложением.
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
 * П10: «отдел» шага — свободное название (список отделов задаёт пользователь); подсказка — уже заведённые отделы.
 * Правка — по Enter или уходу из поля: новый отдел заводится один раз, а не на каждую букву. Не физика: прогон жив.
 * Чистый view (как `BusinessEditorView`) — чтобы замок рендера видел содержимое, а не стартовый стор.
 */
export function DepartmentFieldView({ stationId, departments, current, onCommit, locked = false }: {
  stationId: string;
  departments: ReadonlyArray<{ id: string; title?: string }>;
  current: string | undefined;
  onCommit: (name: string) => void;
  /** Б-300: СТОП-фаза диагноза — только выбор из заведённых отделов (новый не завести) */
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
 * Б-412: принятое допущение шага «очередь до смены — норма, потому что…» (`stations[].queueUntilShift`, Б-354) —
 * поставить, поправить или снять (пусто) руками. Правка — по Enter или уходу из поля (как отдел шага). Не физика:
 * прогон жив; L004 у шага не исчезает, а говорит «принятое допущение». В СТОП-фазе — выключено с подписью замка.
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

/** Обёртка: стор → чистый `BusinessEditorView`. Правка идёт через `setBusiness` (мимо инвалидации прогона). */
function BusinessEditor({ st }: { st: SandboxStation }): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const setBusiness = useSandboxStore((s) => s.setBusiness);
  const domains = useSandboxStore((s) => s.gpiDomains);
  const domainsSource = useSandboxStore((s) => s.gpiDomainsSource);
  /*
   * Свёрнуто по умолчанию: замер ревью 17.09 — блок «Бизнес-описание для GPI»
   * занимал 1193px из 4032px левой колонки (30%), стоя между настройками узла и
   * остальным. К тренировке он отношения не имеет: это выгрузка на карту GPI.
   */
  return (
    <details className="panel" style={{ marginBottom: 'var(--sp-2)' }}>
      {/* Заголовок стоит в САМОЙ шапке свёртки: `visibleText` не считает
          напечатанным то, что лежит внутри закрытого `details` (правило проекта),
          и замок секции честно покраснел, когда я спрятал её целиком. */}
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
 * Строка настройки: ЧТО крутим (по-русски), ЧЕМ меряется и как это поле зовётся
 * в выгрузке. Единица и код — слой подсказок: знающий гасит их переключателем.
 */
export function Field(
  { name, unit, code, children }: { name: string; unit?: string; code?: string; children: ReactNode },
): JSX.Element {
  return (
    <div className="field">
      <div className="field__label">
        {/* Имя поля в выгрузке — в подсказке при наведении: на экране это шум
            (ревью 17.09: под каждым полем висел моноширинный serviceMean). */}
        <span className="field__name" title={code !== undefined ? `в выгрузке: ${code}` : undefined}>{name}</span>
        {/* Единица измерения — НЕ подсказка: без неё число нечитаемо. */}
        {unit !== undefined && <span className="field__unit">{unit}</span>}
      </div>
      <div className="field__control">{children}</div>
    </div>
  );
}

/**
 * Подпись-единица поля «Исполнителей»: у шага на общем пуле число исполнителей не действует (люди — из пула),
 * подпись говорит об этом на месте единицы, а не в колонке контрола (private reference case 09.11, коммит 9e39c4f).
 */
export function serversUnit(staffedBy: string | undefined): string {
  return staffedBy === 'pool' ? 'не действует: люди из пула' : 'сколько заявок в работе разом';
}

type StoreState = ReturnType<typeof useSandboxStore.getState>;
/**
 * Окно источника (SRC). Аудит da31bc0 (L5): вынесено из `Inspector` без хуков — чтобы проверить вызовом, что
 * редактор меток потока стоит в окне при любом состоянии (челлендж, профиль), а не по тексту исходника.
 */
/**
 * Калькулятор 12.11: добор точности — флажок рядом с полем R и сколько повторов реально посчитано. Без него поле
 * показывало «5», а «Сводка» стояла на 39 повторах (ревью 87ba3fb №6).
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
 * Калькулятор 11.11: форма разброса при той же паре «среднее + cv». Без выбора — логнормаль (как было);
 * «как в калькуляторах очередей» — гамма: при cv = 1 ровно экспонента, и ответ совпадает с Эрлангом.
 */
export function ShapeSelect({ value, onChange, disabled, testId, title }: {
  value: DistShape | undefined; onChange: (v: DistShape | undefined) => void; disabled?: boolean; testId?: string;
  /** Б-430: подпись замка СТОП-фазы (`lockAttrs`) */
  title?: string;
}): JSX.Element {
  return (
    // три состояния: «не выбрана» (поля нет — в списке допущений как правило инструмента) и два явных выбора
    <select data-testid={testId} disabled={disabled} title={title} value={value ?? ''} onChange={(ev) => {
      const v = ev.target.value;
      onChange(v === 'gamma' || v === 'lognormal' || v === 'weibull' || v === 'quantiles' ? v : undefined);
    }}>
      <option value="">не выбрана (длинный хвост)</option>
      <option value="lognormal">длинный хвост</option>
      <option value="gamma">как в калькуляторах очередей</option>
      <option value="weibull">Вейбулл</option>
      {/* Б-507: форму по квантилям даёт журнал (`ops apply-fit`) — руками её не выбрать (точек нет), но показать надо */}
      {value === 'quantiles' && <option value="quantiles">по квантилям журнала</option>}
    </select>
  );
}
/** Подпись формы: что она значит при текущем cv — словами, без формул. */
export function shapeUnit(shape: DistShape | undefined, cv: number, inputErlang = true): string {
  // ревью 192f5fe №4/№5: совпадение с Эрлангом — только если и вход экспоненциальный; «Эрланг-k» — только при cv < 1
  if (cv === 0) return 'ровно, без разброса — форма не действует';
  if (shape === 'gamma') {
    if (cv === 1) return inputErlang ? 'экспонента — ответ совпадёт с Эрлангом' : 'экспонента; с Эрлангом совпадёт, если и у входа «как в калькуляторах очередей», cv 1';
    return cv < 1 ? 'гамма: разброс меньше экспоненты (как Эрланг-k)' : 'гамма: разброс больше экспоненты';
  }
  // Б-51/Б-507
  if (shape === 'weibull') return cv === 1 ? 'Вейбулл при cv 1 — экспонента' : cv > 1 ? 'Вейбулл: много коротких и тяжёлый хвост' : 'Вейбулл: хвост легче экспоненты';
  if (shape === 'quantiles') return 'форма журнала: хвост как в данных, не длиннее максимума журнала; разброс задают точки';
  return 'логнормаль: редкие очень долгие случаи; с Эрлангом расходится';
}
/** Вход экспоненциальный (как у Эрланга): своя форма «гамма» при cv 1 и без профиля по часам. */
export const inputIsErlang = (net: SandboxNet): boolean => net.source.profile === undefined && net.source.shape === 'gamma' && net.source.cv === 1;

/**
 * Б-430: `locked` — СТОП-фаза диагноза: стор правку источника отвергает (`setSource`), поэтому поля выключены и
 * подписаны (как Б-363/Б-414). Пропом, а не хуком: окно вызывается и как функция (без хуков, `source-marks.test.ts`).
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
        {/* Б2/Б3 шаг 2: метка, вилка и источники λ и разброса прихода — как у шага (раньше только в файле).
            Без disabled под челленджем: метка — описание числа, не физика (см. SourceMarksEditor) */}
        <SourceMarksEditor />
        <SourceProfile disabled={challenge !== null || locked} />

        {/* Ф50-Б1: терпение. Триггер обязан быть в интерфейсе — иначе ядра для человека нет */}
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
        Подписи полей — на языке задачи, а не на языке структуры данных. Было
        «label», «serviceMean τ», «serviceCv», «inputCap»: имена полей объекта,
        которые человеку ничего не говорят, а владельцу с дислексией ещё и
        читаются как шум. Идентификатор остался — в слое подсказок, чтобы
        сходилось с выгрузкой и документацией.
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
      {/* Б-452: в СТОП-фазе стор правку шага отвергает (`updateStation`/`setEdge`/`addEdge`/`removeEdge`/
          `setStationPooled`) — поля выключены и подписаны, а не молча глухи. Название и отдел — косметика, открыты */}
      {netLocked && <div className="note t-warn" data-net-edit-lock="" style={{ marginBottom: 4 }}>🔒 Время, разброс, форма, исполнители, места, связи: {NET_EDIT_LOCK_TITLE}</div>}
      <Field name="Время обслуживания" unit="τ, ед. времени" code="serviceMean">
        <NumInput disabled={netLocked} value={st.serviceMean} onCommit={(v) => v !== undefined && updateStation(st.id, { serviceMean: v })} />
      </Field>
      <Field name="Разброс времени" unit="CV: 0 — ровно; чем больше, тем сильнее разброс" code="serviceCv">
        <NumInput disabled={netLocked} value={st.serviceCv} onCommit={(v) => v !== undefined && updateStation(st.id, { serviceCv: v })} />
      </Field>
      {/* калькулятор 11.11: подпись «1 — как экспонента» была неправдой — без выбора формы cv 1 даёт логнормаль */}
      <Field name="Форма разброса" unit={shapeUnit(st.shape, st.serviceCv, inputIsErlang(net))} code="shape">
        <ShapeSelect testId="shape-station" {...lockAttrs(netLocked)} value={st.shape} onChange={(shape) => updateStation(st.id, { shape })} />
      </Field>
      {/* private reference case 09.11: подпись про пул стояла в колонке контрола и сжимала имя поля до «Исполнителей, 1… 16» по
          буквам — теперь она на месте единицы, под именем */}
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

      {/* UX-аудит 07.11: «Исходящие рёбра (Σprob = 1)» — язык графа; код — в подсказке */}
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

/** UX-аудит 07.11: цель связи — название шага (id в скобках), выход — «выход», а не «SINK». */
export function targetName(t: string, net: SandboxNet): string {
  if (t === SANDBOX_SINK) return 'выход';
  // ревью-2: дороги и сборки тоже по имени
  const lbl = [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])].find((s) => s.id === t)?.label?.trim();
  return lbl ? `${lbl} (${t})` : t;
}

/* ── таблица результатов: DES против аналитики ── */

/** NaN → '—' (нет данных), ±Infinity → '∞'; логика в sandbox.fmtMetric (тестируема). */
const fmt = fmtMetric;

/**
 * Ф50-Б3 — итог по ЛЮДЯМ и РАМКА вместо отсутствующей формулы.
 *
 * Два блока в одном: (1) кто сколько работал и на скольких направлениях —
 * величины, которые при общем пуле существуют, в отличие от ρ станции;
 * (2) рамка `poolFrame` — то, что аналитика имеет право сказать, когда точного
 * числа не существует. Пустое место здесь читалось бы как «всё хорошо».
 */
/**
 * Ф50-Б6 — итог ПО КЛАССАМ и закон сохранения на ЗАМЕРЕ.
 *
 * Главное здесь — строка «перекладывание, а не ускорение»: Σ ρ_k·Wq_k из замера
 * против инварианта ρR/(1−ρ), посчитанного по остаточной работе. Если человек
 * переставит приоритеты, ожидания классов разъедутся, а эта сумма останется —
 * и это единственный способ показать, что мощности не прибавилось.
 */
function ClassResults(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  if (!result) return null;
  /**
   * 🔴 Ф50-Б6 (MEDIUM второго ревью): брали ПЕРВУЮ станцию с классами и её не
   * называли. На тандеме вторая станция с невязкой 205% просто не показывалась,
   * а показанная 13.6% печаталась тем же текстом «правая часть не зависит от
   * дисциплины» — то есть экран подтверждал теорию там, где её опровергали.
   * Теперь блок на КАЖДУЮ станцию с классами, с именем и вердиктом.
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
  // Ф50-Б6: аналитика по классам может ОТКАЗАТЬСЯ (форк, правила, пул, многозадачность).
  // Замер при этом остаётся — таблица рисуется, а колонка эталона честно пустая.
  const cobham = frame?.cobham;
  /**
   * 🔴 HIGH третьего ревью: `lossyUpstream` был флагом ВСЕЙ СЕТИ, а текст вердикта
   * утверждал «выше по течению ЭТОЙ станции». На единственной станции, которая
   * сама и есть вход, экран отправлял чинить несуществующий апстрим (замер в
   * живом браузере: λ=0.9, терпение 2, одна станция — «расхождение 95.5%, λ этой
   * станции завышена», хотя λ_S1 = λ источника в точности).
   *
   * Теперь потери разведены: НА этой станции (портят замеренный Wq — он по
   * дождавшимся) и ВЫШЕ по течению (портят λ эталона).
   *
   * ⚠ «Выше по течению» здесь — приближение: считается, что если потери в сети
   * есть и станция не входная, то часть из них случилась до неё. Точный анализ
   * достижимости не строится сознательно — он не изменил бы вывод, а ошибиться
   * в сторону «назвать лишнюю причину» безопаснее, чем промолчать.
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
        🔴 АУДИТ 4 (живой экран): КОЛОНКА «УШЛИ» БЫЛА ФИЗИЧЕСКИ ЗА КРАЕМ ОКНА.
        Замер аудитора при окне 1920: таблица scrollWidth 447 в контейнере
        clientWidth 344, overflow-x: visible — скролла нет, ячейка занимала
        1932–2009, то есть целиком снаружи. И тут же ниже стояло предупреждение
        «смотри колонку "ушли", иначе вывод будет обратным правде» — а смотреть
        было не на что. Правило проекта: широкое содержимое скроллится ВНУТРИ
        своего контейнера, страница по горизонтали не едет.
      */}
      <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4, minWidth: 460 }}>
        <tbody>
          <tr className="muted">
            <td>класс</td><td>приоритет</td><td>Wq замер</td><td>Wq≈Cobham</td>
            <td>p95 ожидания</td><td>обслужено</td>
            {/*
              🔴 Ф50-Б6: колонка «ушли» — знаменатель к Wq. Без неё «низший класс
              роняют» читается как «низший класс ждёт недолго».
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
                  🔴 Ф50-Б6 (LOW): голодание — не обрыв на σ=1. При σ=0.97 здесь
                  печаталось «254.6» без единой оговорки, хотя два процентных
                  пункта загрузки меняют это число в полтора раза.
                */}
                <td className={f?.starved === true || f?.nearStarved === true ? 't-warn' : 'muted'}>
                  {f === undefined ? '—' : f.starved ? 'ГОЛОДАЕТ' : fmt(f.Wq, 2)}
                  {/*
                    🔴 Третье ревью: тут стояло «множитель 1/(1−σ) больше 20», а в
                    ядре критерий был написан через 1/((1−σ_пред)(1−σ)) — два
                    разных обоснования под одним порогом. Подпись теперь называет
                    РОВНО тот критерий, по которому флаг и ставится.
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
                    🔴 Третье ревью (MEDIUM): одна «голодная» репликация стирала
                    остальные, и строка выходила самопротиворечивой — «обслужено
                    11 · Wq — · p95 —». Теперь среднее считается по репликациям С
                    ДАННЫМИ, а их число называется прямо здесь.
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
                      🔴 Третье ревью (LOW): конъюнкт `c.served > 0` от деления на
                      ноль не защищал (знаменатель уже > 0 по первому условию), зато
                      гасил подпись «(100%)» ровно у класса, который уходит ЦЕЛИКОМ —
                      то есть у самого пострадавшего.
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
        🔴 АУДИТ 4: этот текст печатался ДВАЖДЫ подряд — и как причина отказа
        закона сохранения, и здесь. Один и тот же абзац два раза читается как
        сбой инструмента, а не как объяснение.
      */}
      {frame?.unavailable !== undefined && conservation?.reason !== frame.unavailable && (
        <div className="muted" style={{ marginTop: 4 }}>
          📐 Эталон по классам недоступен: {frame.unavailable}
        </div>
      )}
      {/*
        🔴 ТРЕТЬЕ РЕВЬЮ (MEDIUM): голодание, ИЗМЕРЕННОЕ движком, объявлялось
        только устами аналитики. Плашка висела на `cobham.starved`, и на сети,
        где эталона нет (форк, пул, смены, servers>1), класс с `served = 0`
        проходил МОЛЧА — тот же факт назывался или замалчивался в зависимости от
        того, есть ли формула. Факт замера не должен зависеть от формулы.
      */}
      {/*
        🔴 Ф54-cls (MEDIUM ревью): ноль обслуженных объяснялся ОДНОЙ причиной —
        «до них не доходит мощность», — и отправлял чинить приборы там, где
        человек сам закрыл ребро по типу заявки. Причина теперь считается
        (`zeroServedReason`), а не предполагается.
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

/** В8: согласование после шага — доля заявок, кто согласует, сколько длится. */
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
  /** Б-452: СТОП-фаза — `updateStation` правку отвергает, поля выключены */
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

/** Е5: отчёт на одну страницу — без имён по умолчанию; печать в PDF браузером, Markdown — файлом. */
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
  // Б-395 (волна 2): «Что изменить — рычаги модели» — по кнопке; перебор и карточка — те же, что у вкладки «Решение»
  // (`buildLeverCard`, один стор), раздел — общей сборкой с `ops report --levers` (`reportLeversSection`)
  const leverCardSt = useSandboxStore((s) => s.leverCard);
  const leverBusy = useSandboxStore((s) => s.decisionRunning);
  const buildLeverCard = useSandboxStore((s) => s.buildLeverCard);
  // Б-303: посчитанное по кнопке — в сторе с привязкой к модели и прогону, переживает перезагрузку
  const live = useReportStore((s) => s.live);
  const saved = useReportStore((s) => s.saved);
  useEffect(ensureReportSaved, []);
  const run = { seed, warmup, horizon, replications };
  const got = reportCalcFor({ live, saved }, net, run, result);
  const input0 = onePagerFromRun({
    // ревью 87ba3fb №3: повторов — фактически посчитанных (добор), а не из поля
    net, result, economics, decision, run: { seed, replications: result?.replications ?? replications, warmup, horizon },
    title: 'Отчёт по процессу', date: new Date().toLocaleDateString('ru-RU'), anonymize,
  });
  // Б-20/Б-44/Б-205: те же разделы, что в `ops report` (общий модуль report-sections), — по кнопке: торнадо тяжёлое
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
      // Б-282: отделы и мотивация из Отчёта — те же, что во вкладке «Отделы» (и бейджи на холсте)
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

/** Б-20/Б-44/Б-205: посчитанное по кнопке; к какой модели и прогону относится — ключ в `report-store` (Б-303). */
export type { ReportExtras } from '../report-store.js';

/** Те же расчёты, что `ops report`: торнадо по вилкам + разброс входа (R — поле повторов, как у CLI), отделы и мотивация. */
export function computeReportExtras(net: SandboxNet, result: { replications: number }, w: { seed: number; warmup: number; horizon: number; replications: number }): ReportExtras {
  const { rep, robustness } = modelRobustnessOf(net, w, w.replications);
  return {
    robust: robustness,
    robustness: robustness === null ? null : robustnessLines(robustness),
    robustnessRefusal: rep.refusal ?? null,
    dm: departmentsAndMotivation(net, { seed: w.seed, warmup: w.warmup, horizon: w.horizon, replications: result.replications }),
  };
}

/** Б-395: состояние раздела рычагов в панели «Отчёт» — что показать и можно ли перебрать. */
export type ReportLeversState = 'no-levers' | 'none' | 'busy' | 'fresh' | 'stale' | 'refused';

/**
 * Б-395: раздел рычагов панели — только из карточки ТОЙ ЖЕ модели и ТОГО ЖЕ прогона (сид, повторы, окно; как вкладка
 * «Решение», Б-399); иначе — «устарело», раздела нет. Карточка общая с вкладкой «Решение» (один стор).
 */
export function reportLeversState(
  net: SandboxNet, run: LeverRun, lc: { net: SandboxNet; run: LeverRun; card: LeverCard } | null, busy: boolean,
  /** Б-451: отказ перебора из стора (`leverCardError`) — раздел «Нет данных: перебор рычагов отказан: …» (слова — `reportLeversSection`) */
  err: { net: SandboxNet; run: LeverRun; error: string } | null = null,
): { state: ReportLeversState; section: OnePagerSection | null } {
  if ((net.levers ?? []).length === 0) return { state: 'no-levers', section: null };
  if (busy) return { state: 'busy', section: null };
  if (lc === null) {
    if (err === null) return { state: 'none', section: null };
    // отказ — про ту же модель и прогон, иначе он про другое: «устарело», как у карточки
    if (err.net !== net || !sameLeverRun(err.run, run)) return { state: 'stale', section: null };
    const r = reportLeversSection(net, { error: err.error });
    return { state: 'refused', section: { title: r.title, lines: r.lines } };
  }
  if (lc.net !== net || !sameLeverRun(lc.run, run)) return { state: 'stale', section: null };
  const r = reportLeversSection(net, { card: lc.card });
  return { state: 'fresh', section: { title: r.title, lines: r.lines } };
}

/**
 * Вход панели: устойчивость (если посчитана), отделы и мотивация (если посчитаны), рычаги модели (если перебраны —
 * Б-395, перед «Откуда числа», как у `ops report --levers`) и «Откуда числа» (всегда — дёшево).
 */
export function reportPanelInput(input0: OnePagerInput, net: SandboxNet, x: ReportExtras | null, levers: OnePagerSection | null = null): OnePagerInput {
  const who = reportWho(net, input0);
  const ds = x?.dm == null ? null : departmentSections(net, x.dm.dep, x.dm.mot, who);
  // ревью слияния W1 24.11 (MEDIUM): «без имён» — тот же путь, что `ops report` (`netAnonymizer`): и подписи, и id людей
  const D = input0.anonymize ? netAnonymizer(net) : <T,>(v: T): T => v;
  return {
    ...input0,
    ...(x?.robustness != null ? { robustness: D(x.robustness) } : {}),
    extra: D([
      ...(x?.robustnessRefusal != null ? [{ title: 'На чём держится вывод', lines: [`Не посчитано: ${x.robustnessRefusal}`] }] : []),
      ...(ds !== null ? [ds.dep, ...(ds.mot !== null ? [ds.mot] : [])] : []),
      // Б-395: подписи рычагов с именами людей — тем же «без имён», что остальные разделы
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
  /** Б-20/Б-44/Б-205: разделы «держится / измерить», «Отделы», «Мотивация ролей» — посчитаны ли для текущей модели */
  extrasState?: 'no-run' | 'none' | 'busy' | 'fresh' | 'saved' | 'stale';
  onCompute?: () => void;
  /** Б-301: на каком входе посчитано «держится» (та же формула, что подпись во вкладке «Чувствительность») */
  robustBasis?: string;
  /** Б-395: «Что изменить — рычаги модели» по кнопке (перебор — тот же, что во вкладке «Решение») */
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
                    // Б-451: причина отказа — в разделе ниже (те же слова, что у `ops report --levers`)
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

/** В7: планёрка после шага — доля заявок, ритм (как часто, когда первая), через сколько решение. */
function MeetingEditor({ st, locked = false }: { st: SandboxStation; locked?: boolean }): JSX.Element {
  const updateStation = useSandboxStore((s) => s.updateStation);
  return <MeetingEditorView st={st} onChange={(meeting) => updateStation(st.id, { meeting })} locked={locked} />;
}

export function MeetingEditorView({ st, onChange, locked = false }: {
  st: SandboxStation;
  onChange: (m: SandboxStation['meeting']) => void;
  /** Б-452: СТОП-фаза — `updateStation` правку отвергает, поля выключены */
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

/** В7: итоги планёрок — сколько ждут решения, сколько решений на планёрке, доля пути. */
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

/** В8: итоги согласований — сколько заявка теряет, какая доля пути, загрузка согласующего. */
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
                {/* Ревью-Б3 (LOW): rhoColor(NaN) отдаёт ЗЕЛЁНЫЙ — все сравнения
                    с NaN ложны. Человек, ни разу не вышедший в смену, получает
                    NaN, и прочерк красился «всё хорошо». Цвет гасим. */}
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

/* ───── Ф50-Б7: переработка ≠ перегрузка + точные эталоны (Erlang A / PSA) ───── */

const TONE_COLOR: Record<string, string | undefined> = {
  crit: 'var(--crit-text)',
  warn: 'var(--warn-text)',
  caution: 'var(--caution-text)',
  good: 'var(--good-text)',
  none: undefined,
};

/** Ячейка ρ: слово и тон берутся из `rhoVerdict` — законная переработка ≠ авария. */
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

/** Карточки точных эталонов: либо числа, либо отказ С ПРИЧИНОЙ (никогда пусто-молча). */
function ReferenceCards(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  // erlangA суммирует до 100 000 состояний — считать это на каждый ререндер незачем
  const cards = useMemo(() => analyticReferences(net), [net]);
  if (cards.length === 0) return null;
  return (
    <>
      {cards.map((c) => (
        <div key={c.id} style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          {/* «точное» и «приближение» — РАЗНЫЕ слова: их даёт чистая функция */}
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
 * 🔴 РЕВЬЮ-3: ТАБЛИЦА ИТОГОВ ВЫНЕСЕНА, ЧТОБЫ ЕЁ МОЖНО БЫЛО ЗАПЕРЕТЬ.
 *
 * Ревьюер прогнал восемь мутаций по видимой разметке последних кругов — ВСЕ
 * ВОСЕМЬ выжили: `throw` в теле `ResultsTable`, «колонка обслужено пуста»,
 * «пометка ⚠ мало не рисуется никогда», «признак scarce не печатается». Три
 * круга чинили дефекты, которые по формулировке ЭКРАННЫЕ, а замок каждый раз
 * ставился на слой под экраном.
 *
 * Разметка теперь в чистой `ResultsView`, которой всё передают параметром —
 * тот же приём, что у `BalanceView`, `WarmupDiagnosisView`, `ExportButtons`.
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
            {/* Колонки СВЕРКИ с аналитикой (ρ ан., Wq≈King) — слой подсказок:
                это приближение для проверки, а не измеренная величина. В колонке
                392px восемь колонок не помещались, и «blocked» уезжал за край
                (замер CDP 17.09). Выключил подсказки — остались замеры DES. */}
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
              {/* Ф50-Б3: у станции с общими людьми доли занятых приборов НЕ
                  СУЩЕСТВУЕТ — знаменатель принадлежит нескольким узлам сразу.
                  Ф50-Б7: а при сменах ρ>1 ЗАКОННА (переработка) и не имеет права
                  краситься тем же алармом, что настоящее насыщение. Слово, тон и
                  подсказка — из чистой функции `rhoVerdict`. */}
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
                🔴 РЕВЬЮ-2: ЗНАМЕНАТЕЛЬ СТАНЦИИ НА ЭКРАНЕ. Wq и Lq считаются по
                обслуженным этим узлом, и без их числа «Wq = 0» на редком
                маршруте (17 заявок из 19 383) читается как «тут не ждут».
                Глобальный признак «мерить не на чем» такую станцию не видит:
                он смотрит на прогон целиком.
              */}
              <td className={s.served < STATION_TAIL_MIN ? 't-warn' : 'muted'}>
                {fmt(s.served, 0)}
                {s.served < STATION_TAIL_MIN && ' ⚠ мало'}
              </td>
              {/* Ф50: знаменатель Wq и фактическая мощность стоят В ТОЙ ЖЕ строке,
                  а не в подвале: Wq считается по ДОЖДАВШИМСЯ, и без соседней
                  колонки «ушли» узел с отвалом выглядит быстрым */}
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
        * 🔴 Ревью-Б3 (MEDIUM): три поля оверлея, которыми он объявляет свою
        * несостоятельность, не отрисовывались НИГДЕ — в таблице оставался голый
        * прочерк без причины. Механизм «аналитика молчит вслух» существовал в
        * коде и молчал на экране, то есть ровно наоборот замыслу.
        */}
      {result.overlay.unavailable !== undefined && (
        <div style={{ fontSize: 'var(--t-note)', marginTop: 6, padding: '6px 8px', background: 'var(--warn-wash)', border: '1px solid var(--warn-line)', borderRadius: 6 }}>
          <b className="t-warn">📐 Аналитического эталона НЕТ — колонки «ан.» пусты не случайно.</b>
          <div className="muted" style={{ marginTop: 2 }}>{result.overlay.unavailable}</div>
        </div>
      )}
      {/*
        🔴 Ф50-Б6 (HIGH второго ревью): текст плашки жил здесь, в JSX, и поле
        `aggregatesClasses` не читалось НИГДЕ — про классы она молчала. Текст
        вынесен в `overlayCaveats`, чтобы замок стоял на ВИДИМОЙ строке, а не на
        факте, что флаг выставился.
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
        {/* аудит-4: НИКАКИХ ✅/❌ — mean(p95, R=5) не критерий сдачи (реальная
            сдача: passRate≥0.9 на профиле HIDDEN с λ-джиттером + бюджет); только нейтральные числа */}
        {/*
          🔴 РЕВЬЮ: ДВА РАЗНЫХ p95 ПОД ОДНИМ ИМЕНЕМ НА ОДНОМ ЭКРАНЕ.
          Здесь печаталось просто «p95», и это было СРЕДНЕЕ ПО РЕПЛИКАЦИЯМ, а
          прямо ниже `DistributionPanel` печатала тоже «p95» — но КВАНТИЛЬ
          ОБЪЕДИНЁННОЙ ВЫБОРКИ. Замер (бимодальная сцена, seed 42): 7.7701
          против 7.4493 — расхождение 4.31 %, и ранжирование сцен
          ПРОТИВОПОЛОЖНОЕ (по среднему реплик хуже бимодальная, по пулу —
          близнец). Заголовочное число опровергало парадокс, который панель под
          ним доказывает. Теперь у каждого своё ИМЯ и подпись, чем они
          отличаются; см. `SANDBOX_P95_NOTE`.
        */}
        {/*
          🔴 РЕВЬЮ-2: «мерить не на чем» жило в статус-строке и стиралось первым
          же кликом по соседней кнопке. Признак едет с РЕЗУЛЬТАТОМ и печатается
          НАД числами: иначе метрики читаются как посчитанные по нормальной
          выборке. Знаменатель назван — по нему и принято решение.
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
              // 🔴 знаменатели РАЗНЫЕ: у средних по репликам — реплики, у формы —
              //   объединённая выборка; один приговор всему экрану был бы ложью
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
          🔴 УПЛОТНЕНИЕ (замер живьём 2026-08-11): эта подпись — 390 символов и
          176 px, самый крупный кусок прозы во всей правой колонке, и он стоял
          РОВНО между числами прогона и всем остальным. Правило проекта: прятать
          можно объяснение, но не факт. Поэтому НА ВИДУ остаётся то, что решает —
          «два p95 разные, вердикт SLO по объединённой выборке», — а под ⓘ уходит
          разбор, ЧЕМ они отличаются и насколько расходятся. Оба числа со своими
          ИМЕНАМИ печатаются строкой выше и не сворачиваются ничем.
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
        🔴 Ф53: ДОРОГА — ОТДЕЛЬНЫМ БЛОКОМ, А НЕ СТРОКОЙ В ТАБЛИЦЕ ОЧЕРЕДЕЙ.
        У неё нет ни ρ, ни Lq, ни Wq: приборов бесконечно, ждать нечего. Строка
        в общей таблице заставила бы печатать в этих колонках нули — а ноль
        читается как «свободно», хотя величины просто не существует. Это тот же
        дефект, что «загрузка при общем пуле», только заранее.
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
                  {/* Фаза 8 (ревью): «время в пути» у партии включает ожидание рейса — его видно здесь */}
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
                  {/* В4: «—» — у правила нет задержки / это не «+люди», а не ноль */}
                  <td>{r.cancelled !== undefined ? fmt(r.cancelled, 0) : '—'}</td>
                  <td>{r.addedTime !== undefined ? fmt(r.addedTime, 0) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {/* Ф50-Б5 (ревью): удержание — по ИСТОЧНИКУ, очередь общая для правил;
              и знаменатель «сколько спроса вообще пришло» назван явно */}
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

/** Обёртка со стором: сама разметка живёт в чистой `ResultsView` (см. выше). */
export function ResultsTable(): JSX.Element | null {
  const result = useSandboxStore((s) => s.result);
  const origin = useSandboxStore((s) => s.origin);
  if (!result) return null;
  return <ResultsView result={result} origin={origin ?? null} />;
}

/* ── полоса итогов прогона у кнопки ──────────────────────────────────────── */

/**
 * 🔴 ИТОГИ ПРОГОНА НЕ ВЛЕЗАЛИ НА ПЕРВЫЙ ЭКРАН.
 *
 * ЗАМЕР ЖИВЬЁМ (CDP, окно 1536×914, дефолтная сеть, после «▶ Прогон»):
 * правая колонка — скроллер высотой 693 px, панель «Результат» начинается на
 * 744 px от его верха и заканчивается на 1026 px. То есть до первого числа
 * прогона надо прокрутить 744 px, а до полного показа итогов — 334 px сверх
 * сгиба. Проза из панели уже вынесена под ⓘ прошлым кругом (6413 → 6193 px),
 * резать больше нечего.
 *
 * Решение владельца: НЕ перестраивать компоновку и не прятать панели, а вынести
 * КЛЮЧЕВЫЕ числа туда, где человек уже смотрит, — в строку у кнопки прогона.
 *
 * 🔴 ГРАНИЦА (`Why.tsx`, `Panel.tsx`): на виду обязаны быть ЧИСЛА, ВЕРДИКТЫ,
 * ПРЕДУПРЕЖДЕНИЯ и ЗНАМЕНАТЕЛИ. Поэтому здесь нет ни одного `<details>`:
 * сворачивать в этой полосе нечего — объяснений в ней нет вовсе, они остались
 * в панели «Результат».
 *
 * 🔴 И ЗДЕСЬ ЖЕ ЧИНИТСЯ ВТОРОЙ ДЕФЕКТ: у кнопки печаталось `lead p95=15.5` —
 * БЕЗ ИМЕНИ и НЕ ТО, по которому выносится вердикт (объединённая выборка в том
 * же прогоне даёт 15.8). Оба p95 стоят рядом, каждое со своим именем, и прямо
 * сказано, какое решает.
 *
 * Чистый компонент со всеми данными в параметрах — чтобы разметку можно было
 * запереть `renderToStaticMarkup`, как `ResultsView`.
 */
export function RunSummaryView({ result, origin, threshold }: {
  result: SandboxRunResult;
  origin: { sloP95: number } | null;
  /** порог SLO из панели «Распределение»; `null` — не задан */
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
        🔴 Признак скудости — ПЕРВЫМ и на виду. Если мерить не на чем, все числа
        правее посчитаны по горстке, и узнать об этом надо ДО них, а не после
        прокрутки в панель «Результат». Знаменатели названы здесь же: иначе
        «мало» — это оценка, а не замер.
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
      {/* два p95 — РАЗНЫЕ величины; безымянное «p95» на двоих и было дефектом */}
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
        Вердикт SLO — с обоими знаменателями. Отсутствие порога НЕ молчит:
        «доли за порогом нет» — это факт, а не ноль (то же правило, что в
        `DistributionPanel`: пока обещание не названо числом, сказать, сколько
        клиентов его не получили, нельзя в принципе).
      */}
      {v !== null ? (
        <span data-testid="bar-slo">
          <b className={v.p95Ok ? '' : 't-warn'}>
            {/* «ВЫШЕ» словом, а не знаком `>`: знак уезжает в `&gt;` и в замке
                на видимый текст читается как разметка, а не как надпись */}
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

/** Обёртка со стором: разметка — в чистой `RunSummaryView` (см. выше). */
export function RunSummaryBar(): JSX.Element | null {
  /* ⚠ ВСЕ подписки ВЫШЕ любого раннего `return`: порядок хуков не имеет права
     зависеть от того, был прогон или нет (см. `hook-order.test.ts` — ровно эта
     ошибка давала белый экран на «▶ Прогон»). */
  const result = useSandboxStore((s) => s.result);
  const origin = useSandboxStore((s) => s.origin);
  const threshold = useSandboxStore((s) => s.sloThreshold);
  if (!result) return null;
  return <RunSummaryView result={result} origin={origin ?? null} threshold={threshold} />;
}

/* ── 🎯 Челлендж (Ф20): легенда+SLO+бюджет+цены ВИДИМЫ, live-стоимость, сдача ── */

export function ChallengeSection(): JSX.Element {
  const challenge = useSandboxStore((s) => s.challenge);
  const challengeResult = useSandboxStore((s) => s.challengeResult);
  const net = useSandboxStore((s) => s.net);
  /* `issues` здесь БОЛЬШЕ НЕ ЧИТАЕТСЯ намеренно: это валидация по окну
     КОНСТРУКТОРА, и именно она гасила кнопку сдачи не по делу. Гейт считает
     своё окно сам — см. `challengeGate`. */
  const running = useSandboxStore((s) => s.running);
  const startChallenge = useSandboxStore((s) => s.startChallenge);
  const exitChallenge = useSandboxStore((s) => s.exitChallenge);
  const submitChallenge = useSandboxStore((s) => s.submitChallenge);
  const [selId, setSelId] = useState(CHALLENGES[0]?.id ?? '');

  if (!challenge) {
    return (
      /*
        Пока челлендж не запущен, это ВХОД, а не работа: на 390px развёрнутая
        полоса занимала целый экран до условия задачи (замер CDP). Свёрнутый
        `details` оставляет вход видимым и возвращает экран задаче.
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
 * Разметка активного челленджа. Решение «можно ли сдавать» приходит готовым из
 * `challengeGate` — здесь его только печатают. Условие в `disabled={...}` жило
 * в JSX и Ф51 чинила его дважды: то, что живёт в разметке, не проверяется ничем.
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
      {/* причина запрета — на экране, а не только в подсказке кнопки: гаснущая
          кнопка без объяснения молчит ровно там, где человек застрял */}
      {/* 🔴 Ревью Ф52: ключ был `key={t}` — при двух станциях с одинаковой
          претензией тексты совпадают, и React получал ДУБЛИРУЮЩИЕСЯ ключи среди
          соседей. Индекс в ключе снимает это, а узел в тексте (см. `where` в
          `challengeGate`) делает строки различимыми для человека. */}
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

/* ── Ф20-полировка: пресеты, 💾 мои сети, экспорт/импорт JSON ── */

/**
 * Ф42: свёрнутые по умолчанию панели. Раскрытым остаётся то, ради чего колонка
 * существует, — инспектор, итоги прогона и артефакт решения. Сворачивать вывод
 * нельзя: прятать предупреждение за клик ничем не лучше, чем прятать его под
 * скролл.
 */
export function PresetsPanel(): JSX.Element {
  const applyPreset = useSandboxStore((s) => s.applyPreset);
  return (
    <Panel title="⚙ Пресеты" collapsible defaultOpen={false}>
      {/* Ж1: начать с похожего бизнеса — заготовки, прошедшие матрицу (путь фаундера и законы) */}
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

/* ── Ф22: выгрузка ПРОГОНА (не сети) — JSON и CSV с шапкой воспроизводимости ── */

export function RunExportPanel(): JSX.Element {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState('');
  // имя выбранного файла: скачивание обязано отдать ИМЕННО его, а не то, что
  // осталось в текстовом поле от прошлого выбора
  const [picked, setPicked] = useState('');

  // содержимое собирается ЛЕНИВО и только для нажатой кнопки (ревью-10)
  /* 🔴 Ревью Ф52: оценка веса `run.json` сериализует тело каждой репликации, и
     замер дал 6.3 мс на дефолтной сети и 69.7 мс на тандеме×3 при R=50 — против
     0.003 мс у прежней арифметики. Вызов стоял в теле компонента, подписанного
     на `net`, то есть цена платилась на КАЖДУЮ правку сети и даже когда панель
     свёрнута. Результат меняется только с новым прогоном — по нему и помним.

     🔴 БЛОКЕР (замер живьём, CDP): этот `useMemo` стоял НИЖЕ раннего `return`
     по `!result`. До прогона компонент звал 10 хуков, после прогона — 11, и
     React валил всё дерево с «Rendered more hooks than during the previous
     render». Практически: клик «▶ Прогон» — главное действие инструмента —
     давал БЕЛЫЙ ЭКРАН (замер: `document.body.innerText.length === 0`).
     Хуки безусловны и стоят ДО любого выхода; ветка «нечего выгружать»
     проверяется после них. */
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
   * Скачивание берёт содержимое ИЗ ФАЙЛА, а не из текстового поля: на больших
   * разрезах (замер проекта: 126 МБ) поле его и не удержит, а копирование через
   * буфер там же сообщает ложную причину «буфер недоступен». Для обмена с GPI
   * нужен именно файл — его импорт принимает <input type="file">.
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
        🔴 РЕВЬЮ (BLOCKER-1): ЦЕНА НЕ БЫЛА НАЗВАНА. На 20 станциях × 8 классов
        при R=50 файл разрезов — 3.2 млн строк и 126 МБ (свой замер), а выдаётся
        он не скачиванием, а текстовым полем и буфером обмена: вкладка встаёт, и
        `catch` вокруг клипборда сообщает ЛОЖНУЮ причину «буфер недоступен».
        Поэтому число строк стоит НА КНОПКЕ, за пределом листа Excel — прямое
        предупреждение, а за пределом выдачи кнопка отдаёт отказ с причиной.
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
 * 🔴 РЕВЬЮ-2 (LOW-12): КНОПКИ ВЫГРУЗКИ — ЧИСТЫМ КОМПОНЕНТОМ, чтобы их запереть.
 *
 * Ревьюер вставил `throw` в тело `RunExportPanel` — набор не заметил. Число
 * строк и предупреждение о пределе живут ЗДЕСЬ, а значит должны проверяться
 * рендером, а не только глазами: обещание «человек узнаёт цену ДО клика» иначе
 * держится на честном слове.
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
              🔴 РЕВЬЮ-3 (MED): ЦЕНА ЖИЛА В ПОДСКАЗКЕ. Видимая плашка зажигалась
              по лимиту листа Excel (1 048 576), а отказ выдачи наступает РАНЬШЕ —
              на 800 000. В полосе между ними кнопка выглядела обычной, и цена
              была видна только при наведении мышью.

              Заодно вскрылось, что ветка про Excel НЕДОСТИЖИМА в принципе: файл
              выше его лимита уже не выдаётся вовсе. Поэтому предупреждения про
              Excel нет, а число строк печатается ВСЕГДА — это и есть обещание
              «человек узнаёт цену до клика», без порогов и слепых полос.
            */}
            {f.rows !== undefined && (
              f.rows > EXPORT_ROWS_HARD_LIMIT
                ? <span style={{ color: 'var(--crit-text)' }}> ⛔ {f.rows.toLocaleString('ru-RU')} строк — не выгрузится</span>
                : <span className="muted"> · {f.rows.toLocaleString('ru-RU')} строк</span>
            )}
            {/*
              🔴 Ф52 п.4: У JSON СТРОК НЕТ. Кнопка печатала «1010 строк» при
              21 957 физических строках в файле — число не про этот файл вовсе,
              а гейт в тех же единицах давал отказ только на ~450 МБ. Вес — это
              то, чем такой файл действительно стоит, и цена названа в нём.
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
 * Шаг 5 связки — ВЫГРУЗКА В GPI.
 *
 * Два пути, оба по решению владельца: (1) патч по id файлом — его загружает
 * GPI и сливает у себя; (2) слияние ЗДЕСЬ, если дать выгрузку GPI — запасной
 * путь, пока правка импорта у него не доехала.
 *
 * Панель ОБЯЗАНА печатать не «готово», а список того, чего в файле нет и что
 * принимающая сторона подставит сама: незаполненные описания, снятые ради DAG
 * возвраты, отсутствие метрик. Кнопка без этого списка — это «правдоподобный
 * экран» ровно того класса, против которого сделан весь инструмент.
 */
export function GpiExportView({ patch, warnings, merged, mergeError, onDownload, onFile, calibration, onCalibration, slot, onSlot, metricsBlocked, domains = null, domainsSource = null, emptyMapWarning = null }: {
  patch: GpiPatch;
  warnings: string[];
  merged: string | null;
  mergeError: string | null;
  onDownload: () => void;
  onFile: (file: File | undefined) => void;
  /** шаг 4: перевод модельного времени в календарь; пустая строка = не задано */
  calibration: { minutesPerUnit: string; hoursPerMonth: string };
  onCalibration: (patch: Partial<{ minutesPerUnit: string; hoursPerMonth: string }>) => void;
  slot: GpiMetricsSlot;
  onSlot: (slot: GpiMetricsSlot) => void;
  /** почему чисел в файле НЕТ; `null` — числа есть */
  metricsBlocked: string | null;
  /** направления тенанта из его выгрузки; null — действует дефолт GPI */
  domains?: GpiDomain[] | null;
  domainsSource?: string | null;
  /** ⛔ у тенанта пустая карта: импорт затащит ему дефолтное дерево GPI */
  emptyMapWarning?: string | null;
}): JSX.Element {
  const metrics = typeof patch.metrics === 'string' ? null : patch.metrics;
  // прочерк, а не «0»: у GPI ноль читается как «потерь нет»/«ручного труда нет»
  // ТО ЖЕ число, что уедет в файл: раньше экран округлял до 0.1, и «30.27» показывалось как «30.3»
  const num = (v: number | null): string => (v === null ? '—' : String(v));
  return (
    <Panel title="🗺 Выгрузка в GPI">
      {/*
        * ШАГ 4: КАЛИБРОВКА. Умолчания здесь нет намеренно — время модели
        * безразмерно, и «1 единица = 1 минута» дало бы на карте руководителя
        * правдоподобное число ни о чём (тот же прогон при другой калибровке —
        * другие «минуты»). Пока поля пусты, файл честно говорит «not-exported».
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
   * Решение «есть ли что везти» принимает ЧИСТАЯ `metricsBlockReason` — здесь
   * только подстановка стора. Условие внутри JSX не проверялось бы ничем.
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
       * Метка времени замера идёт СНАРУЖИ (модуль остаётся детерминированным), но идти
       * обязана: без неё патч недельной давности неотличим в GPI от сегодняшнего —
       * находка ревью, ветка `measuredAt` исполнялась только в тестах.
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
       * Из ТОЙ ЖЕ выгрузки берём справочник направлений тенанта. Раньше мы знали
       * только дефолтную шестёрку GPI, и в тенанте со своими доменами наши ветки
       * молча превращались в «system» — а если такого домена у него нет, узел
       * повисал сиротой и редактор доменов начинал отвечать 409.
       */
      // «всё или ничего» → локально (01.10): битый домен отброшен и назван, а не молча весь справочник — дефолтный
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

/* ── сам конструктор ── */

/**
 * Строка проблем валидации: первая — текстом, «ещё N» раскрывается тут же.
 * Свернуть ВСЕ (как «⛔ 2 · ⚠ 1») было бы удобно глазу и нечестно: проблема,
 * которую надо сначала открыть, на экране не напечатана.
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
  // клик по узлу на схеме = «хочу его настроить»: вкладка идёт следом за выбором
  useEffect(() => { if (selectedId !== null) setLeftTab('node'); }, [selectedId]);

  /*
   * 🔴 ХОЛОДНЫЙ ВХОД (ревью 18.09). Задача переживает перезагрузку, а сеть
   * конструктора — нет: человек возвращался к выбранной задаче и ЧУЖОЙ сети на
   * холсте, а кнопка «Открыть схему задачи» лежала на y=946 при экране 900 —
   * за сгибом. Терять нечего: сеть не сохраняется, и пустой стек правок значит,
   * что в этой сессии её никто не трогал. Тогда схему задачи открываем сами.
   */
  const taskNow = useStore((st) => st.task);
  const configNow = useStore((st) => st.config);
  const loadFromTask = useSandboxStore((st) => st.loadFromTask);
  useEffect(() => {
    // В3: только если терять нечего (прогон, челлендж, вердикт, значения слоёв, правки — см. cold-entry.ts);
    // иначе вход в Конструктор молча стирал результат
    if (taskNow !== null && coldLoadAllowed(true, useSandboxStore.getState())) loadFromTask(taskNow, configNow);
    // намеренно только по смене задачи: правки в сессии этот эффект не трогает
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskNow?.id]);
  const undoDepth = useSandboxStore((s) => s.undoStack.length);
  const undo = useSandboxStore((s) => s.undo);

  const computed = useMemo(() => sandboxLayout(net, selectedId, positions), [net, selectedId, positions]);
  // controlled-nodes и applyNodeChanges переехали в NetworkCanvas — общий холст

  const errors = issues.filter((i) => i.severity === 'error');
  const warns = issues.filter((i) => i.severity === 'warn');

  return (
    <div className="sandbox-grid">
      {/*
        ШАПКА УПРАВЛЕНИЯ. Было четыре яруса подряд: границы задачи, ряд органов
        прогона, полоса чисел и список проблем — до содержимого 295px первого
        экрана (замер CDP 1512×900). Теперь один ряд: главное действие, откат,
        сброс, параметры прогона под «⚙», состояние — и числа прогона рядом,
        а не строкой ниже. Ничего не спрятано: параметры открываются одним
        кликом, проблемы стоят тут же чипами и раскрываются на месте.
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
          {/* run стал async (чанки по репликации) — во время running кнопка disabled */}
          {/*
            «Прогон СХЕМЫ», а не просто «Прогон»: на экране есть второй прогон —
            «▶ Прогон задачи» в панели слева, и он считает вердикт по условию
            задачи. Замер CDP 17.09: после «Прогона задачи» колонка показателей
            оставалась пустой, потому что она показывает прогон схемы, — и по
            названиям кнопок отличить их было нельзя.
          */}
          <button className="go" disabled={running || errors.length > 0} onClick={() => void run()}>▶ Прогон схемы</button>
          <button className="icon" title="откат последней правки сети" disabled={undoDepth === 0} onClick={() => undo()}>↶ ({undoDepth})</button>
          <button className="icon" title="вернуть стартовую сеть" onClick={() => reset()}>↺ Сброс</button>
          <span className="status appbar__status">{message}</span>
          {/* Вход в челлендж — в шапке: отдельной полосой он занимал 41px первого
              экрана, будучи входом, а не работой. Запущенный челлендж — это уже
              работа, и он разворачивается своей строкой (ниже). */}
          {challengeOn === null && <ChallengeSection />}
        </div>
        {/* Числа прогона — СВОЕЙ строкой во всю ширину: в ряду им доставалось
            337px из 1470, и они рассыпались на 159px высоты (замер CDP). */}
        <div className="appbar__numbers">
          <span className="muted" style={{ fontSize: 'var(--t-note)', marginRight: 'var(--sp-2)' }}>прогон схемы:</span>
          <RunSummaryBar />
        </div>
        {/*
          Ключевые числа прогона — ЗДЕСЬ, а не только в панели «Результат» на
          744 px ниже сгиба (замер CDP, см. `RunSummaryView`). Полоса рисуется
          только когда результат есть: любая правка сети обнуляет `result`
          (`withNet`), поэтому показать протухшие числа она не может.
        */}
        {/* Проблемы: ПЕРВАЯ всегда текстом (предупреждение, до которого надо
            кликнуть, — не предупреждение), остальные раскрываются на месте. */}
        <IssueLine items={errors} kind="error" />
        <IssueLine items={warns} kind="warn" />
      </div>

      {/* Ф27: чем оплачено распараллеливание — видно только здесь */}
      <AssemblyPanel />

      {/* Ф20: секция челленджа (вся инфа для успеха рендерится здесь) */}
      {challengeOn !== null && <ChallengeSection />}

      {/* слева: задача (Ф49 — вкладка «Тренажёр» упразднена) + список нод */}
      {/*
        Задача — ОТДЕЛЬНЫЙ блок сетки, а не первая панель колонки настроек.
        Замер CDP 17.09 (390px): единой колонкой до схемы приходилось листать
        2749px, потому что между условием и холстом лежали инспектор, пулы,
        правила и пресеты. Разделение даёт телефону порядок «задача → схема →
        настройки», а десктопу — ту же левую колонку (две строки одной колонки).
      */}
      <div className="sandbox-left">
        <div className="sandbox-side sandbox-side--task">
          <TaskDock />
        </div>

        {/*
          ЛЕВАЯ КОЛОНКА ВКЛАДКАМИ. Замер CDP 1512×900: 2261px содержимого при
          761 видимых — три экрана прокрутки, из них 889px задача и 694px
          инспектор узла. Одновременно они нужны редко: сначала читают условие,
          потом крутят узел. Клик по узлу на схеме сам открывает «Узел», поэтому
          лишнего хода не появилось.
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
        {/* список узлов и правка структуры — общий модуль, его же берёт Проектировщик */}
        {leftTab === 'net' && <NodesPanel />}
        {/*
          Настройки узла стоят РЯДОМ со списком узлов и схемой: выбрал узел —
          крутишь его параметры здесь же. Раньше инспектор жил в правой колонке,
          над восемнадцатью панелями отчётов, и «настроить» и «посмотреть, что
          вышло» боролись за одну колонку.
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

      {/* центр: граф — холст общий с Тренажёром, драг включён только здесь */}
      <div className="center" style={{ minHeight: 0 }}>
        {/*
          🔴 Проверка 17.09 (живой Chrome): после смены задачи ВЫДАЧА и SINK
          оставались за краем холста до ручного «Fit View». `fitView` у React Flow
          срабатывает только при МОНТИРОВАНИИ, а холст при смене задачи не
          перемонтировался. Ключ задачи перемонтирует его: вид вписывается заново,
          а локальная копия узлов стартует сразу с новых (подгонка по эффекту
          успевала бы вписать старые). Правка сети ключ не меняет — вид не дёргается.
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
        Справа — по приоритету чтения, а не по порядку появления в коде: что я
        настраиваю (инспектор) → что получилось (итоги) → какой из этого вывод
        (артефакт) → чем это объясняется (экономика, графики, запись) → как
        вынести наружу (выгрузки). До Ф42 порядок был обратным по смыслу:
        артефакт решения — главный выход инструмента — лежал шестым.
      */}
      <div className="sandbox-side sandbox-side--results" style={{ overflow: 'auto', minHeight: 0 }}>
        <ResultsTabs />
      </div>
    </div>
  );
}

/**
 * ПОКАЗАТЕЛИ И ГРАФИКИ — ВКЛАДКАМИ, А НЕ ЛЕНТОЙ.
 *
 * Было: 18 панелей подряд в колонке 372px. Владелец: «интерфейс вообще убитый».
 * Лента из одинаковых панелей не даёт ни одного ориентира: чтобы найти график,
 * надо прочитать всё. Порядок вкладок — по вопросу, который человек задаёт:
 * «что получилось» → «какой формы» → «где долго» → «что решаем» → «сколько
 * стоит» → «как это шло» → «унести наружу».
 *
 * Панель вне активной вкладки не смонтирована: тяжёлые графики не считаются
 * ради колонки, в которую никто не смотрит.
 */
const RESULT_TABS = [
  { id: 'summary', label: 'Итоги' },
  { id: 'shape', label: 'Форма' },
  { id: 'where', label: 'Где долго' },
  { id: 'decide', label: 'Решение' },
  { id: 'money', label: 'Деньги' },
  // Б-282: «кто чинит» — отделы, передачи, доход ролей (по кнопке, как раздел Отчёта)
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
      {/* Вердикт ЗАДАЧИ стоит НАД вкладками и не прячется ни в одну из них:
          ревью 17.09 — после «▶ Прогон задачи» колонка показателей молчала,
          потому что вкладки показывают прогон СХЕМЫ. */}
      <TaskVerdictPanel />
      {/* Подпись, ЧЕЙ это прогон: на экране одновременно стоят числа схемы
          (здесь) и числа задачи (панель выше) — ревью 18.09 не смогло их
          развести: «p95 объединённой выборки=15.8» рядом с «Результат задачи
          PASS · p95 3.1». */}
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
        Пустое состояние вместо молчания: до первого прогона колонка показателей
        была пустым полем в 392px — человек не знает, сломано это или так надо.
        Пустое состояние учит интерфейсу, а не сообщает «ничего нет».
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
          Ф51-Б2: сразу под итогами прогона — и это осознанно. Числа в
          `ResultsTable` посчитаны с прогревом, который никто не проверял;
          вопрос «а он вообще вышел на режим» обязан стоять рядом с ответом,
          а не в конце скролла (правило «предупреждение, до которого надо
          доскроллить, — не предупреждение»). Он же стоит ПЕРЕД разбором
          формы: спорить о хвосте распределения, не выйдя на режим, — рано.
        */}
          <RunLengthPanel />
        </>
      )}
      {/* Ф51-Б1: форма распределения — вопрос «какой формы», а не «сколько» */}
      {tab === 'shape' && <DistributionPanel />}
      {tab === 'where' && (
        <>
          <BalancePanel />
          {/* Ф51-Б3: «где долго» из итогов — только один из трёх ответов; два других здесь */}
          <SensitivityPanel />
          <TransientSection />
        </>
      )}
      {tab === 'decide' && (
        <>
          <DecisionPanel />
          <ScenarioCompare />
        {/*
          Ф51-Б6: сразу после «сравнить два сценария» — то, чего там не хватало.
          Сравнение отвечает «А лучше Б?», план отвечает «как отклик зависит от
          рычагов» и складывает ответы в журнал, из которого их можно достать.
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
