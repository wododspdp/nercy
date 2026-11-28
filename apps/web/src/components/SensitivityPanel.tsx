/**
 * "Where the uncertainty comes from": a screen for three DIFFERENT questions that
 * used to merge into one.
 *
 * WHY THE PANEL EXISTS. `logic/sensitivity.ts` (tornado elasticities, variance
 * decomposition, the split "run noise ↔ parameter uncertainty") lay in the
 * repository with a single consumer — its own test. Code without an entry for a
 * human does not exist: there was nothing to compute WHAT moves the result with.
 *
 * The panel answers three questions and DOES NOT LET THEM BE CONFUSED:
 *
 *  1. WHERE IT IS SLOW — the node with the maximum `delayContribution` (a question about the LEVEL).
 *  2. WHO IS THE SOURCE OF SPREAD — the node with the largest share of the result
 *     variance (a question about the SECOND MOMENT).
 *  3. WHAT MOVES THE RESULT — the top of the tornado (a question about the DERIVATIVE).
 *
 * The maximum of the derivative need not be where the maximum of the level is; on
 * the reference scene these are three DIFFERENT nodes on 12 seeds of 12.
 *
 * ⚠ ALL NUMBERS AND ALL TEXT live in `logic/sensitivity.ts`. Here is markup only.
 *
 * THE WIRING IS LOCKED. An earlier note said: "the project has no component
 * tests, so a lock on JSX would be decoration; hence the panel must print texts
 * VERBATIM". It must — and nothing checked that: a `throw` in the body of this
 * panel survived THE WHOLE suite, because no test executed the component. The
 * "what to show, with which number" decisions are in the pure
 * `logic/sensitivity-view.ts`, the markup — in the pure `SensitivityView`, which
 * receives everything as parameters; both are rendered by
 * `sensitivity-panel.test.ts` (`renderToStaticMarkup`, `node` environment) — the
 * same technique as `WarmupDiagnosisView` and `BalanceView`.
 *
 * ⚠ The panel is COLLAPSED by default and computes ONLY on a button. A tornado is
 * R·(2P+1) engine runs (270 on the reference scene), and opening a tab must not
 * cost ten seconds. The price is stated as a NUMBER before the launch, not after.
 */
import { useEffect, useMemo, useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import {
  planTornado, runTornado, decomposeVariance, splitUncertainty,
  tornadoCaption, divergenceVerdict,
  SENS_METRICS, TORNADO_DEFAULT_SHIFT,
  type SensMetricId, type SensRunCfg, type TornadoPlan, type TornadoReport,
  type VarianceDecomposition, type UncertaintySplit,
} from '../logic/sensitivity.js';
import {
  costLine, runWindowLine, reportStaleNote, blockedNote, droppedNote,
  tornadoBars, varianceView, uncertaintyView, metricFooter,
  type TornadoBar, type VarianceView, type UncertaintyView,
} from '../logic/sensitivity-view.js';
import { type RunWindow } from '../logic/window-freshness.js';
import { Panel } from './Panel.js';
import { robustTornadoCfg, sensRobustness, tornadoRobustness } from '../logic/report-sections.js';
import { useReportStore, ensureReportSaved, reportCalcFor } from '../report-store.js';
import type { Robustness } from '../logic/robustness.js';
import { RobustnessBlock } from './RobustnessView.js';

function NumField({
  label, value, onChange, width = 74, title,
}: {
  label: string; value: number; onChange: (n: number) => void; width?: number; title?: string;
}): JSX.Element {
  return (
    <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 5 }} title={title}>
      {label}
      <input
        type="number"
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
        style={{ width, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
      />
    </label>
  );
}

/* ── tornado ── */

/**
 * The classic chart: bars on both sides of zero, sorted by magnitude. The sign is
 * a DIRECTION (to the right: "parameter up — result up"), and it must be readable
 * from geometry, not only from a digit in the label.
 *
 * ⚠ Significance is printed in WORDS in the line under the bar (`tornadoRowText`),
 * not only by fill: colour alone carries no information (WCAG 1.4.1).
 */
function TornadoChart({ bars }: { bars: TornadoBar[] }): JSX.Element | null {
  if (bars.length === 0) return null;

  return (
    <div data-testid="sens-tornado" style={{ display: 'grid', gap: 3, marginTop: 6 }}>
      {bars.map((b, i) => (
        <div key={b.paramId} data-testid={`sens-row-${i}`} data-param={b.paramId}>
          <div className="row" style={{ margin: 0, gap: 6, alignItems: 'center' }}>
            <span
              className="muted"
              style={{ fontSize: 'var(--t-note)', width: 132, flex: '0 0 132px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={b.label}
            >{b.label}</span>
            {/* the zero axis in the middle: "result falls" on the left, "result grows" on the right */}
            <span style={{ position: 'relative', flex: 1, height: 13, background: 'var(--surface-sunken)', borderRadius: 3 }}>
              <span style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, background: 'var(--line-strong)' }} />
              <span
                data-testid={`sens-bar-${i}`}
                style={{
                  position: 'absolute', top: 2, bottom: 2,
                  ...(b.negative ? { right: '50%' } : { left: '50%' }),
                  width: b.widthPct,
                  background: b.significant ? 'var(--s1)' : 'var(--line-strong)',
                  borderRadius: 2,
                }}
              />
            </span>
            <span className="num" style={{ fontSize: 'var(--t-note)', width: 62, textAlign: 'right' }}>
              {b.value}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 'var(--t-note)', paddingLeft: 138 }}>
            {b.rowText}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ── variance decomposition ── */

function VarianceTable({ view }: { view: VarianceView }): JSX.Element {
  if (view.note !== null) {
    return <div className="note t-warn" data-testid="sens-var-note">⚠ {view.note}</div>;
  }
  return (
    <>
      <table data-testid="sens-var-table" style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
        <thead>
          <tr className="muted">
            <th style={{ textAlign: 'left' }}>узел</th>
            <th style={{ textAlign: 'right' }}>доля дисперсии</th>
            <th style={{ textAlign: 'right' }}>Σ ожидания</th>
            <th style={{ textAlign: 'right' }}>на заявку</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.nodeId} data-testid={`sens-var-${r.nodeId}`} className={r.residual ? 'muted' : undefined}>
              <td>
                {r.nodeId}
                {r.marks.map((m) => <b key={m.text} className={m.warn ? 't-warn' : undefined}> {m.text}</b>)}
              </td>
              <td className="num" style={{ textAlign: 'right' }}>{r.share}</td>
              <td className="num" style={{ textAlign: 'right' }}>{r.delay}</td>
              <td className="num" style={{ textAlign: 'right' }}>{r.level}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="muted" style={{ fontSize: 'var(--t-note)', marginTop: 2 }}>
        Доли складываются в 1 РОВНО — это тождество Var(y) = Σ Cov(y, xₖ) + Cov(y, остаток), а не эвристика.
        Отрицательная доля — узел, который итог СТАБИЛИЗИРУЕТ, и она не обрезается: обрезка сломала бы сумму.
        {' '}{view.footer}
      </div>
    </>
  );
}

/* ── two sources of uncertainty ── */

function UncertaintyBlock({ view }: { view: UncertaintyView }): JSX.Element {
  return (
    <div style={{ marginTop: 8 }}>
      <div className="note" data-testid="sens-uncertainty" style={{ fontWeight: 600 }}>{view.verdict}</div>

      {view.terms.length > 0 && (
        <table data-testid="sens-terms" style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 4 }}>
          <thead>
            <tr className="muted">
              <th style={{ textAlign: 'left' }}>рычаг (замер или вилка)</th>
              <th style={{ textAlign: 'right' }}>E</th>
              <th style={{ textAlign: 'right' }}>неточность</th>
              <th style={{ textAlign: 'right' }}>вклад |E·SE/θ|</th>
            </tr>
          </thead>
          <tbody>
            {view.terms.map((t) => (
              <tr key={t.paramId} data-testid={`sens-term-${t.paramId}`}>
                <td>{t.label}</td>
                <td className="num" style={{ textAlign: 'right' }}>{t.elasticity}</td>
                <td className="num" style={{ textAlign: 'right' }}>{t.relSe}</td>
                <td className="num" style={{ textAlign: 'right' }}>{t.contribution}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/*
        WHAT WAS CUT OFF GOES ON SCREEN, not into silence. A lever whose precision
        the log knows but which has no elasticity makes ±X a LOWER BOUND. Without
        this list "parameters account for 92 %" reads as the full answer.
      */}
      {view.omitted !== null && (
        <div
          data-testid="sens-omitted"
          style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', borderRadius: 6, background: 'var(--warn-wash)', border: '1px solid var(--warn-line)' }}
        >
          <b>{view.omitted.header}</b>
          <ul style={{ margin: '3px 0 0', paddingLeft: 18 }}>
            {view.omitted.items.map((o) => (
              <li key={o.paramId} data-testid={`sens-omit-${o.paramId}`}>{o.text}</li>
            ))}
          </ul>
        </div>
      )}
      {view.gaps !== null && (
        <div
          data-testid="sens-gaps"
          style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', borderRadius: 6, background: 'var(--warn-wash)', border: '1px solid var(--warn-line)' }}
        >
          <b>{view.gaps.header}</b>
          <ul style={{ margin: '3px 0 0', paddingLeft: 18 }}>
            {view.gaps.items.map((o) => (
              <li key={o.paramId} data-testid={`sens-gap-${o.paramId}`}>{o.text}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ── what the conclusion rests on / what to measure — from this same tornado (the block is shared, `RobustnessView`) ── */

/** The tab's input for "holds" — in words under the block. */
export const SENS_ROBUST_BASIS = 'По этому торнадо (метрика и сдвиг — выше). Разброс итога при всех вилках сразу — в «Отчёте» (Выгрузка → ∑ Посчитать).';

/* ── panel markup: PURE, everything comes as parameters ── */

/**
 * THE MARKUP IS EXTRACTED SO THAT IT CAN BE LOCKED by a test.
 *
 * The store is not read here: on a server render it returns the initial state,
 * and a lock through the panel would check an empty screen (the same probe as in
 * `distribution-panel.test.ts`). Everything the panel states in numbers comes as
 * a parameter — and is therefore checkable.
 */
export function SensitivityView({
  plan, staleNote, seed, warmup, horizon, metric, shiftPct, R, busy, msg, rep, vd, split, robust = null, robustBasis = SENS_ROBUST_BASIS,
  onMetric, onShiftPct, onR, onRun,
}: {
  plan: TornadoPlan;
  /** the "report computed on ANOTHER window" banner; null — no mismatch */
  staleNote: string | null;
  seed: number; warmup: number; horizon: number;
  metric: SensMetricId; shiftPct: number; R: number;
  busy: boolean; msg: string;
  rep: TornadoReport | null;
  vd: VarianceDecomposition | null;
  split: UncertaintySplit | null;
  /** "holds / measure" from this tornado (`tornadoRobustness`); null — not computed or the tornado was refused */
  robust?: Robustness | null;
  /** which input "holds" was computed on (and whether it matches the report's) */
  robustBasis?: string;
  onMetric: (m: SensMetricId) => void;
  onShiftPct: (v: number) => void;
  onR: (v: number) => void;
  onRun: () => void;
}): JSX.Element {
  const cost = costLine(plan);
  const blocked = blockedNote(plan);
  const dropped = droppedNote(plan);

  return (
    <>
      <div className="note muted" data-testid="sens-intro">
        Таблица итогов отвечает только на вопрос <b>ГДЕ ДОЛГО</b>. Здесь ещё два, и ответы у них
        РАЗНЫЕ: <b>ЧТО ДВИГАЕТ РЕЗУЛЬТАТ</b> (производная — торнадо) и <b>КТО ИСТОЧНИК РАЗБРОСА</b>
        {' '}(второй момент — разложение дисперсии). Чинить узкое место и гасить разброс — разные
        работы на разных узлах, и путать их дорого.
      </div>

      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          метрика
          <select data-testid="sens-metric" value={metric} onChange={(e) => onMetric(e.target.value as SensMetricId)}>
            {SENS_METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <NumField
          label="сдвиг ±%"
          value={shiftPct}
          onChange={onShiftPct}
          title="один и тот же ОТНОСИТЕЛЬНЫЙ сдвиг у всех рычагов — только так сравнимы параметры разной размерности"
        />
        <NumField label="R" value={R} onChange={onR} width={62} />
        <span className="note muted" data-testid="sens-window">{runWindowLine(seed, warmup, horizon)}</span>
      </div>

      {/*
        The header above is LIVE, while the report below may have been computed
        on another window. This must not be kept silent: numbers under a live
        label read as computed for it.
      */}
      {staleNote !== null && (
        <div className="note t-warn" data-testid="sens-stale" style={{ marginTop: 6, fontWeight: 600 }}>⚠ {staleNote}</div>
      )}

      <div
        data-testid="sens-cost"
        data-state={cost.refused ? 'refused' : 'ok'}
        style={{
          fontSize: 'var(--t-note)', marginTop: 6, padding: '5px 7px', borderRadius: 6,
          background: cost.refused ? 'var(--crit-wash)' : 'var(--surface-sunken)',
          border: `1px solid ${cost.refused ? 'var(--warn-line)' : 'var(--line)'}`,
        }}
      >
        <b>{cost.head}</b> {cost.text}
        {cost.secondsText !== '' && <> <b>{cost.secondsText}</b>.</>}
      </div>

      <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
        <button
          className="primary"
          data-testid="sens-run"
          disabled={busy || cost.refused}
          onClick={onRun}
        >{busy ? '…считаю' : '🌪 Построить торнадо'}</button>
        {msg !== '' && <span className="muted" data-testid="sens-msg" style={{ fontSize: 'var(--t-note)' }}>{msg}</span>}
      </div>

      {/*
        Blocked levers are shown ALWAYS, even before a launch. An empty place in
        the tornado reads as "the parameter does not matter", while it may simply
        be immovable — a different answer.
      */}
      {blocked !== null && (
        <div className="muted" data-testid="sens-blocked" style={{ fontSize: 'var(--t-note)', marginTop: 4 }}>
          <b>{blocked.header}</b> {blocked.text}
        </div>
      )}
      {dropped !== null && (
        <div
          data-testid="sens-dropped"
          style={{ fontSize: 'var(--t-note)', marginTop: 4, padding: '5px 7px', borderRadius: 6, background: 'var(--warn-wash)', border: '1px solid var(--warn-line)' }}
        >
          <b>{dropped.header}</b> {dropped.text}. Их в торнадо НЕТ — и в параметрической
          неопределённости ниже тоже.
        </div>
      )}

      {rep !== null && rep.refusal === undefined && (
        <div style={{ marginTop: 10 }}>
          <div className="note muted" data-testid="sens-caption">{tornadoCaption(rep)}</div>
          <TornadoChart bars={tornadoBars(rep)} />

          {vd !== null && (
            <>
              <div className="note" data-testid="sens-divergence" style={{ marginTop: 10, fontWeight: 600 }}>
                {divergenceVerdict(vd, rep)}
              </div>
              <VarianceTable view={varianceView(vd)} />
            </>
          )}

          {split !== null && <UncertaintyBlock view={uncertaintyView(split)} />}

          {robust !== null && <RobustnessBlock robust={robust} basis={robustBasis} />}
        </div>
      )}

      {rep !== null && rep.refusal !== undefined && (
        <div className="note t-crit" data-testid="sens-refusal" style={{ marginTop: 8 }}>{tornadoCaption(rep)}</div>
      )}

      <div className="note muted" data-testid="sens-metric-footer" style={{ marginTop: 8 }}>
        {metricFooter(rep)} Ранг рычагов зависит от РАЗМЕРА сдвига —
        при другом ±% порядок может измениться, поэтому он всегда напечатан в подписи.
      </div>
    </>
  );
}

/* ── panel: store → View wiring ── */

export function SensitivityPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const replications = useSandboxStore((s) => s.replications);

  const [metric, setMetric] = useState<SensMetricId>('leadMean');
  const [shiftPct, setShiftPct] = useState(TORNADO_DEFAULT_SHIFT * 100);
  const [R, setR] = useState(Math.max(2, replications));
  const [rep, setRep] = useState<TornadoReport | null>(null);
  /**
   * THE REPORT USED TO SURVIVE A WINDOW CHANGE. The panel header prints warm-up and
   * horizon LIVE from the store, while the tornado, the variance decomposition and
   * the uncertainty split stay computed on the previous window — possible since
   * the window became editable. A window snapshot is kept next to the report, and
   * a mismatch is stated openly.
   */
  const [repWindow, setRepWindow] = useState<RunWindow | null>(null);
  const staleNote = reportStaleNote(rep, repWindow, { warmup, horizon });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  // ranges from number marks — the arms reach the range edges; `ops explain` uses the same settings.
  // The same tornado input as the report's "holds" (`robustTornadoCfg`: mark ranges, weak marks first)
  const cfg: SensRunCfg = robustTornadoCfg({ seed, R, warmup, horizon }, metric, shiftPct);

  /*
   * The plan would otherwise be computed on EVERY render — a full pass over the
   * network levers and an event estimate on each keystroke in the R field. The
   * dependencies are exact: the network and exactly the run fields the plan is
   * made of.
   */
  const plan = useMemo(
    () => planTornado(net, cfg),
    [net, seed, warmup, horizon, metric, cfg.R],
  );

  /*
   * The decomposition and the split derive from an ALREADY computed report: they
   * cost no extra runs, but they do cost a pass over replications × nodes per
   * render. The key is the report itself: it is replaced, never mutated.
   */
  const vd = useMemo(() => (rep === null ? null : decomposeVariance(rep.baseReps)), [rep]);
  const split = useMemo(() => (rep === null ? null : splitUncertainty(net, rep)), [net, rep]);
  // the same modelRobustness as in the report — from this tornado (no second computation)
  const own = useMemo(() => (rep === null ? null : tornadoRobustness(net, rep)), [net, rep]);
  // the input matches the report's and it is computed (for this model and run) — its conclusion verbatim; otherwise our own with the input label
  const result = useSandboxStore((s) => s.result);
  const repLive = useReportStore((s) => s.live);
  const repSaved = useReportStore((s) => s.saved);
  useEffect(ensureReportSaved, []);
  const reportGot = reportCalcFor({ live: repLive, saved: repSaved }, net, { seed, warmup, horizon, replications }, result);
  const reportFor = reportGot.data !== null && (reportGot.state === 'fresh' || reportGot.state === 'saved') ? { robust: reportGot.data.robust, R: Math.max(2, Math.round(replications)) } : null;
  const shown = rep === null ? null : sensRobustness(own, { metric, shiftPct, R: cfg.R }, reportFor);

  const go = async (): Promise<void> => {
    if (plan.refusal !== undefined) return;
    const netAtStart = net;
    setBusy(true);
    setRep(null);
    setMsg(`${plan.runs} прогонов движка — считаю, вкладка замрёт…`);
    // a macrotask so that "computing" gets painted: the tornado itself is synchronous,
    // and there will be no live progress bar here — promising one would be a lie
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    try {
      const r = runTornado(netAtStart, cfg);
      if (useSandboxStore.getState().net !== netAtStart) {
        setMsg('⚠ Сеть изменилась во время счёта — результат отброшен, запусти заново.');
        return;
      }
      setRep(r);
      // the window the report was computed on is kept next to it: the header prints the
      // live one, and without a snapshot a mismatch would be undetectable
      setRepWindow({ warmup: cfg.warmup, horizon: cfg.horizon });
      setMsg(r.refusal !== undefined ? '' : `Готово: ${r.runs} прогонов.`);
    } catch (e) {
      setMsg(`Ошибка: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="🌪 Откуда неопределённость: что двигает результат и чем это лечится" collapsible defaultOpen={false}>
      <SensitivityView
        plan={plan}
        staleNote={staleNote}
        seed={seed}
        warmup={warmup}
        horizon={horizon}
        metric={metric}
        shiftPct={shiftPct}
        R={R}
        busy={busy}
        msg={msg}
        rep={rep}
        vd={vd}
        split={split}
        robust={shown?.robust ?? null}
        robustBasis={shown?.basis ?? SENS_ROBUST_BASIS}
        onMetric={(m) => { setMetric(m); setRep(null); }}
        onShiftPct={(v) => { setShiftPct(v); setRep(null); }}
        onR={(v) => { setR(v); setRep(null); }}
        onRun={() => { void go(); }}
      />
    </Panel>
  );
}
