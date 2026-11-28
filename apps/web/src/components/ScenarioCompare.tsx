/**
 * Side-by-side scenario comparison.
 *
 * A tool that cannot compare two decisions is not a tool: before this panel a
 * network could be viewed only one at a time, and to compare a variant one had
 * to rework the network and lose the previous one.
 *
 * Presentation rules, each following from a measurement:
 *
 * 1. **The metric is chosen BEFORE the run, not switched after.** The multiplicity
 *    correction is by the number of SCENARIOS; letting the metric be switched on a
 *    finished report brings peeking back — look at all five metrics and you will
 *    find a "significant" one. So changing the metric resets the report.
 * 2. **The verdict carries the SIZE of the difference, not only a label.** With
 *    strong synchronisation significance is almost free: a measurement showed the
 *    effect growing 7.9 times while t moved only from 11.5 to 16.2.
 * 3. **"Cannot be told apart" is an answer, not a refusal.** Means always differ
 *    and a naive order exists; instead we show how many replications are needed
 *    for an order to appear.
 * 4. **All metrics at once — only together with a correction over all metrics.**
 *    Rule 1 forbids switching the axis on a finished report because that is
 *    peeking. But a person needs to know not "did p95 change" but "did it get
 *    better", which is at least five axes. Exactly one thing is allowed: show ALL
 *    five at once with the threshold raised for the whole family
 *    `(variants)×(metrics)`. Then "significant somewhere" stops being free:
 *    measured on 80 A/A sets, 17.5% of sets have a false finding without the
 *    correction versus 3.8% with it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WIRING. The panel is split into the PURE `ScenarioCompareView` (data in, markup
 * out, not a single store access) and the store→View wiring. The reason is a
 * measurement: a `throw` in the body of this component survived the whole test
 * suite — what lives in JSX was checked by nothing. Screen decisions are in
 * `logic/scenario-screen.ts` and locked by a render.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { useSandboxStore, currentRepExecutor } from '../sandbox-store.js';
import { autoCompare, compareTarget, type ComparePrecision } from '../logic/compare-auto.js';
import { stableNum, displayHw } from '../logic/precision.js';
import {
  scenarioMetric, metricInCurrency, COMPARE_METRICS,
  type CompareMetricId, type ScenarioReport, type ScenarioSpec,
  type MultiMetricReport,
} from '../logic/scenarios.js';
import {
  ownWindowLine, driftNotes, reportScenarioIds, multiScenarioIds,
  VERDICT_LABEL, METRIC_VERDICT_LABEL, verdictClass, fmt, fmtBudget, neededLabel,
  reportIsOrphan, moneyNotes,
} from '../logic/scenario-screen.js';
import type { RunWindow } from '../logic/window-freshness.js';
import type { SandboxNet } from '../logic/sandbox.js';
import { Why } from './Why.js';
import { compareHeadline } from '../logic/compare-headline.js';
import { Panel } from './Panel.js';
import { paybackCell, type Range } from '../logic/rollout.js';

interface Slot {
  id: string;
  label: string;
  net: SandboxNet;
}

/**
 * "Live label versus snapshot" mismatches always come BEFORE the numbers, not after.
 *
 * There is deliberately NO `notes.length === 0` check here: an empty list gives no
 * markup anyway, and a dead line is a line no mutation can kill.
 */
/**
 * The half-width by which the summary prints this quantity — only if the summary was computed on the same window,
 * seed and replications as the comparison's value column. For metrics the summary does not have — undefined.
 */
export function summaryHwFor(
  result: { replications: number; meta: { seed: number; warmup: number; horizon: number }; precision?: { met: boolean; byKey: Record<string, import('../logic/precision.js').MetricPrecision> } } | null,
  run: { seed: number; warmup: number; horizon: number },
  metric: CompareMetricId,
  precision: ComparePrecision | null,
): number | undefined {
  const key = metric === 'leadP95' ? 'leadP95' : metric === 'throughput' ? 'throughput' : null;
  if (key === null || result === null || result.precision === undefined || precision === null) return undefined;
  if (result.meta.seed !== run.seed || result.meta.warmup !== run.warmup || result.meta.horizon !== run.horizon) return undefined;
  if (result.replications !== precision.display.R) return undefined;
  return displayHw(result.precision.byKey[key], result.precision.met, key);
}

/** pause before the auto comparison: the "computing…" frame gets painted before the synchronous computation */
export const AUTO_RUN_DELAY_MS = 30;

function IntroWrap({ compact, children }: { compact: boolean; children: JSX.Element }): JSX.Element {
  return compact ? <details className="sc-intro"><summary className="note muted">Как считается сравнение</summary>{children}</details> : children;
}

function DriftNotes({ notes }: { notes: string[] }): JSX.Element {
  return (
    <>
      {notes.map((n) => (
        <div key={n} className="note t-warn" data-testid="sc-drift" style={{ marginTop: 6, fontWeight: 600 }}>
          ⚠ {n}
        </div>
      ))}
    </>
  );
}

export function ScenarioCompareView({
  own, current, currentSeed, slots, metric, busy, err, report, multi,
  onAdd, onClear, onMetric, onRun, onRunAll, compactIntro = false, money = [], rollout, unitsPerWeek, precision = null, progress = '', summaryHw, currency,
}: {
  /** how many replications were needed and whether everything is decided; null — no top-up */
  precision?: ComparePrecision | null;
  /**
   * The half-width by which the summary chose the digits of this quantity (if the summary run has the same window,
   * seed and replications). Then "as is" is printed with THE SAME digits as in the summary.
   */
  summaryHw?: number;
  /** what is being computed now (the top-up runs in the background) */
  progress?: string;
  /** rollout price per variant (a range; null — not set). No prop — no payback column (sandbox) */
  rollout?: Readonly<Record<string, Range | null>>;
  /** time unit of the scene — the term in weeks; without it — in model units */
  unitsPerWeek?: number;
  /** what is conditional in the money (training prices, rates not set) — shown before the numbers */
  money?: string[];
  /** model currency (`costs.currency`) — the label of comparison money; none — "$", the numbers are the same */
  currency?: string;
  /** designer: the "how it is computed" paragraph is collapsed — nobody reads it above the result */
  compactIntro?: boolean;
  /** the window the panel computes on (its own, wider than the default) */
  own: RunWindow;
  /** the run window in the sandbox — live */
  current: RunWindow;
  /** the run seed — live */
  currentSeed: number;
  slots: ReadonlyArray<{ id: string; label: string }>;
  metric: CompareMetricId;
  busy: boolean;
  err: string | null;
  report: ScenarioReport | null;
  multi: MultiMetricReport | null;
  onAdd: () => void;
  onClear: () => void;
  onMetric: (id: CompareMetricId) => void;
  onRun: () => void;
  onRunAll: () => void;
}): JSX.Element {
  const slotIds = slots.map((s) => s.id);
  /**
   * The report label is taken FROM THE REPORT: metric, seed, window and R are those the
   * numbers were computed on, not those currently in the store.
   */
  const def = report === null ? null : metricInCurrency(scenarioMetric(report.run.metric), currency);
  /** money is shown as money; "not measured" stays a label */
  const show = (x: number): string => (def?.format && Number.isFinite(x) ? def.format(x) : fmt(x));
  /**
   * A variant's value uses the same stable digits as the summary (base = the same number on both screens); the
   * difference and its interval are exact (a significant difference can be 0.01). A metric's own format (%, money) is kept.
   */
  const baseId = report?.comparison.baselineId;
  const baseShown = baseId !== undefined ? precision?.display.value[baseId] : undefined;
  // the value uses the summary's estimate and replications; the digits follow the summary (its half-width), otherwise — the target
  const showRow = (id: string, x: number): string => {
    const v = precision?.display.value[id];
    if (v === undefined || def?.format !== undefined || !Number.isFinite(v)) return show(x);
    const hw = summaryHw ?? (precision?.met && baseShown !== undefined ? compareTarget(metric) * Math.abs(baseShown) : undefined);
    return hw !== undefined ? stableNum(v, hw) : show(v);
  };
  /** payback — only for money and only where variants can have a rollout price */
  const showPayback = def?.id === 'profit' && rollout !== undefined;
  const window = report === null ? 0 : report.run.horizon - report.run.warmup;
  const showDiff = (x: number, d: number): string => (def?.format && Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${def.format(x)}` : x.toFixed(d));
  /**
   * A report on snapshots that are no longer on screen shows no numbers: there is
   * nothing to read them against. Only the reason in words remains.
   */
  const reportOrphan = report !== null && reportIsOrphan(reportScenarioIds(report), slotIds);
  const multiOrphan = multi !== null && reportIsOrphan(multiScenarioIds(multi), slotIds);

  return (
    <Panel title="⚖ Сравнение сценариев" collapsible>
      <IntroWrap compact={compactIntro}>
      <div className="note muted">
        Снимите текущую сеть как сценарий, измените её, снимите ещё — и сравните.
        Разница считается парными разностями на общих случайных числах, поэтому
        она не тонет в шуме прогона.
        {' '}
        {/* the window here is its OWN — so both windows must be stated as NUMBERS */}
        <span data-testid="sc-window">{ownWindowLine(own, current)}</span>
        {/* conditions of the NEXT comparison: the seed also comes from the run, not its own */}
        <span data-testid="sc-seed"> Сид прогона: {currentSeed}.</span>
        <Why label="почему числа совпадают со «Сводкой»">
          Окно и сид — как у прогона схемы, поэтому «как есть» здесь — то же число, что в «Сводке». Различить два
          сценария труднее, чем померить один: повторы добираются, пока каждая разница не решится — «лучше», «хуже»
          или «практически равны» (интервал уже ±1% от базы, у хвоста ±2%).
        </Why>
      </div>
      </IntroWrap>

      <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
        <button onClick={onAdd}>＋ снять текущую сеть</button>
        <button disabled={slots.length === 0} onClick={onClear}>
          очистить
        </button>
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          метрика
          <select
            value={metric}
            onChange={(e) => { onMetric(e.target.value as CompareMetricId); }}
          >
            {COMPARE_METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <button
          className="primary"
          disabled={slots.length < 2 || busy}
          onClick={onRun}
        >
          {busy ? 'считаю…' : `▶ сравнить (${slots.length})`}
        </button>
        <button
          disabled={slots.length < 2 || busy}
          onClick={onRunAll}
          title="вердикт по каждой из пяти метрик потока сразу, с поправкой на всю семью сравнений (прибыль — только одиночным сравнением)"
        >
          {busy ? 'считаю…' : '⚖ вердикт по ВСЕМ метрикам'}
        </button>
      </div>
      {/* what is being computed now and how the top-up ended */}
      {busy && progress !== '' && <div className="note muted" data-testid="sc-progress">{progress}</div>}
      {!busy && precision !== null && (report !== null || multi !== null) && (
        <div className={precision.met ? 'note muted' : 'note warn'} data-testid="sc-precision">
          {precision.met
            ? `точность: каждая разница решена, база — с точностью «Сводки» (${precision.reps} повторов на вариант)`
            : `⚠ ${precision.note} (${precision.reps} повторов на вариант)`}
        </div>
      )}

      {slots.length > 0 && (
        <div className="note muted" style={{ marginTop: 6 }}>
          снято: {slots.map((s) => s.label).join(' · ')}
          {slots.length < 2 && ' — нужно хотя бы два'}
        </div>
      )}

      {err !== null && (
        <div className="callout callout--crit" style={{ marginTop: 8 }}>
          <b className="t-crit">⛔ {err}</b>
        </div>
      )}

      {report && def && (
        <>
          <DriftNotes notes={driftNotes(
            { window: report.run, seed: report.run.seed, ids: reportScenarioIds(report) },
            { own, seed: currentSeed, slotIds },
          )} />

          {!reportOrphan && (
          <>
          <div className="note muted" style={{ marginTop: 10 }} data-testid="sc-head">
            метрика: <b>{def.label}</b> ({def.lowerIsBetter ? 'меньше — лучше' : 'больше — лучше'}),
            R={report.run.R}, сид {report.run.seed}, окно: прогрев {report.run.warmup},
            горизонт {report.run.horizon}
            {/* the metric denominator is in view: without it "a metric over survivors" reads as over all */}
            <div data-testid="sc-denominator">знаменатель: {def.denominator}</div>
          </div>

          {money.map((t) => (
            <div key={t} className="note t-warn" data-testid="sc-money-note" style={{ marginTop: 6 }}>⚠ {t}</div>
          ))}
          {/* a one-phrase conclusion per variant — before the table and the statistics */}
          <div className="sc-headline" data-testid="sc-headline">
            {compareHeadline(report.rows, report.comparison.baselineId, def).map((h) => (
              <div key={h.id} className={`sc-headline__row sc-headline__row--${h.tone}`}>{h.tone === 'good' ? '✅ ' : h.tone === 'bad' ? '⚠ ' : '≈ '}{h.text}</div>
            ))}
          </div>

          <table className="data" style={{ marginTop: 8 }}>
            <thead>
              <tr>
                <th>сценарий</th>
                <th className="n">{def.label}</th>
                <th className="n">разница с базой</th>
                <th className="n">интервал разницы</th>
                <th>вердикт</th>
                <th className="n">потери</th>
                {showPayback && <th>окупаемость</th>}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.label}</td>
                  <td className="n">{showRow(r.id, r.mean)}</td>
                  <td className="n">
                    {r.id === report.comparison.baselineId ? '—'
                      : Number.isFinite(r.diff) ? showDiff(r.diff, 4) : '—'}
                  </td>
                  <td className="n">
                    {r.id === report.comparison.baselineId ? '—'
                      : Number.isFinite(r.ciLo) ? `${showDiff(r.ciLo, 3)} … ${showDiff(r.ciHi, 3)}` : '—'}
                  </td>
                  {/*
                    The base is compared with itself, so its difference is identically
                    zero and the verdict came out "cannot be told apart" — formally
                    correct and meaningless for the reader. The base is marked as the base.
                  */}
                  {r.id === report.comparison.baselineId ? (
                    <td className="muted">база отсчёта</td>
                  ) : (
                    <td className={verdictClass(r.verdict)}>
                      {VERDICT_LABEL[r.verdict] ?? r.verdict}
                      {r.verdict === 'indistinguishable' && neededLabel(r.replicationsNeeded)}
                    </td>
                  )}
                  <td className={`n ${r.lossShare > 0.001 ? 't-warn' : 'muted'}`}>
                    {(r.lossShare * 100).toFixed(1)}%
                  </td>
                  {showPayback && (
                    <td data-testid="sc-payback">
                      {paybackCell(r, {
                        baselineId: report.comparison.baselineId,
                        intendedBaseId: slots[0]?.id,
                        pair: report.comparison.pairwise.find((p) => p.bId === r.id),
                      }, rollout?.[r.id] ?? null, unitsPerWeek, window)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          <div className={`callout ${report.ranking.strictOrder ? 'callout--good' : 'callout--warn'}`} style={{ marginTop: 8 }}>
            <b>{report.ranking.strictOrder ? '✅' : '⚠'} {report.ranking.verdict}</b>
          </div>

          {report.comparison.multiplicity && (
            <div className="note muted" style={{ marginTop: 6 }}>
              сравнений: {report.comparison.multiplicity.comparisons} · порог{' '}
              {report.comparison.multiplicity.criticalPlain.toFixed(3)} →{' '}
              <b>{report.comparison.multiplicity.criticalAdjusted.toFixed(3)}</b>·SE
              (×{report.comparison.multiplicity.thresholdFactor.toFixed(3)}) · без поправки хотя бы одна
              ложная находка случалась бы в{' '}
              {(report.comparison.multiplicity.fwerUncorrected * 100).toFixed(1)}% наборов —
              «лучший из нескольких» смещён вверх сам по себе
            </div>
          )}

          {report.crnSync.length > 0 && (
            <div className="note muted" style={{ marginTop: 6 }}>
              синхронность прогонов:{' '}
              {report.crnSync.map((c) => `${c.bId.slice(0, 6)} — ${c.strength}`).join(' · ')}
              {report.crnSync.some((c) => c.strength === 'weak')
                && ' · «weak» значит «выигрыш не обещаем», а не «его нет»'}
            </div>
          )}

          {report.warnings.length > 0 && (
            <div className="stack" style={{ marginTop: 8, gap: 6 }}>
              {report.warnings.map((w, i) => (
                <div key={i} className="note t-warn">⚠ {w.text}</div>
              ))}
            </div>
          )}
          </>
          )}
        </>
      )}

      {multi && (
        <>
          <DriftNotes notes={driftNotes(
            { window: multi.run, seed: multi.run.seed, ids: multiScenarioIds(multi) },
            { own, seed: currentSeed, slotIds },
          )} />

          {!multiOrphan && (
          <>
          <div
            className={`callout ${multi.multiplicity.findings > 0 ? 'callout--good' : 'callout--warn'}`}
            style={{ marginTop: 10 }}
          >
            <b>{multi.multiplicity.findings > 0 ? '✅' : '⚠'} {multi.headline}</b>
          </div>

          <div className="note muted" style={{ marginTop: 6 }} data-testid="sc-multi-head">
            база: <b>{multi.baselineLabel}</b> · R={multi.R} · сид {multi.run.seed} · окно: прогрев{' '}
            {multi.run.warmup}, горизонт {multi.run.horizon} ·
            {' '}полуширина интервала = {multi.multiplicity.criticalAdjusted.toFixed(3)}·SE парных разностей
            {' '}(при одном сравнении и большом R это ровно 2·SE)
          </div>

          {[...new Set(multi.verdicts.map((v) => v.bId))].map((bId) => {
            const rows = multi.verdicts.filter((v) => v.bId === bId);
            return (
              <div key={bId} style={{ marginTop: 10 }}>
                <div className="note"><b>{rows[0]!.label}</b> против базы</div>
                <table className="data" style={{ marginTop: 4 }}>
                  <thead>
                    <tr>
                      <th>метрика</th>
                      <th className="n">Δ ± полуширина</th>
                      <th>вердикт</th>
                      <th className="n">репликаций</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((v) => (
                      <Fragment key={v.metric}>
                        <tr>
                          <td>{v.metricLabel}<span className="muted">, {v.unit}</span></td>
                          <td className="n">
                            {Number.isFinite(v.diff) ? `${v.diff >= 0 ? '+' : '−'}${Math.abs(v.diff).toFixed(4)}` : 'не измерено'}
                            {' ± '}
                            {fmt(v.half)}
                          </td>
                          <td className={verdictClass(v.verdict)}>
                            {METRIC_VERDICT_LABEL[v.verdict] ?? v.verdict}
                          </td>
                          <td className="n">{fmtBudget(v)}</td>
                        </tr>
                        <tr>
                          {/* the conclusion IN WORDS: size, interval, budget and the metric denominator */}
                          <td colSpan={4} className="note muted" style={{ paddingTop: 0 }}>{v.text}</td>
                        </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}

          <div className="note muted" style={{ marginTop: 8 }}>{multi.multiplicity.note}</div>
          <div className="note muted" style={{ marginTop: 4 }}>{multi.budget.text}</div>
          <div
            className={`note ${multi.agreement.conflicts.length > 0 ? 't-warn' : 'muted'}`}
            style={{ marginTop: 4 }}
          >
            {multi.agreement.text}
          </div>

          {multi.skipped.length > 0 && (
            <div className="note t-warn" style={{ marginTop: 4 }}>
              не прогнаны: {multi.skipped.map((s) => `${s.id} (${s.issues.join('; ')})`).join(' · ')}
            </div>
          )}

          {multi.warnings.length > 0 && (
            <div className="stack" style={{ marginTop: 8, gap: 6 }}>
              {multi.warnings.map((w, i) => (
                <div key={i} className="note t-warn">⚠ {w.text}</div>
              ))}
            </div>
          )}
          </>
          )}
        </>
      )}
    </Panel>
  );
}

/** WIRING: store → pure View. No decisions here — only state and calls. */
/** `preset` — designer variants ("as is" first = the comparison base); without it slots are added by hand. */
export function ScenarioCompare({ preset, autoRun = false, compactIntro = false, defaultMetric = 'leadP95', rollout, unitsPerWeek }: {
  rollout?: Readonly<Record<string, Range | null>>;
  unitsPerWeek?: number;
  preset?: ReadonlyArray<{ id: string; label: string; net: SandboxNet }>;
  /** the designer compares variants in money — it opens on profit */
  defaultMetric?: CompareMetricId;
  /** designer: the variants already exist — compare at once, without a second click */
  autoRun?: boolean;
  compactIntro?: boolean;
}): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const economics = useSandboxStore((s) => s.economics);
  const summaryResult = useSandboxStore((s) => s.result);
  const [slots, setSlots] = useState<Slot[]>(() => (preset ?? []).map((p) => ({ id: p.id, label: p.label, net: structuredClone(p.net) })));
  const [metric, setMetric] = useState<CompareMetricId>(defaultMetric);
  const [report, setReport] = useState<ScenarioReport | null>(null);
  const [multi, setMulti] = useState<MultiMetricReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [precision, setPrecision] = useState<ComparePrecision | null>(null);
  const [progress, setProgress] = useState('');

  const addCurrent = (): void => {
    const n = slots.length + 1;
    setSlots((prev) => [...prev, {
      id: `s${n}-${Date.now().toString(36)}`,
      label: n === 1 ? 'база (текущая сеть)' : `вариант ${n - 1}`,
      // a snapshot: later edits of the network on the canvas must not change the saved scenario
      net: JSON.parse(JSON.stringify(net)) as SandboxNet,
    }]);
    setReport(null);
    setMulti(null);
  };

  const specsOf = (): ScenarioSpec[] => slots.map((s, i) => ({
    id: s.id, label: s.label, net: s.net, ...(i === 0 ? { baseline: true } : {}),
  }));

  /**
   * Window and seed are as in the summary; replications run in the background through the run executor, with a top-up
   * until decided. The start is the number of replications the summary needed (the base is then the same number at
   * once); an explicitly set R field means exactly that many.
   */
  // each launch has its own number — the result of a stale one (metric changed, clicked again, cleared) is
  // discarded, and only the latest one clears "busy"
  const runSeq = useRef(0);
  const runAuto = async (all: boolean): Promise<void> => {
    const my = ++runSeq.current;
    const live = (): boolean => my === runSeq.current;
    setErr(null);
    setBusy(true);
    setPrecision(null);
    const st = useSandboxStore.getState();
    try {
      if (all) setReport(null); else setMulti(null);
      const out = await autoCompare(specsOf(), {
        seed, warmup, horizon, metric, economics,
        startR: st.autoPrecision ? (st.result?.replications ?? replications) : replications,
        auto: st.autoPrecision,
      }, currentRepExecutor(), (t) => { if (live()) setProgress(t); }, all);
      if (!live()) return;
      if (all) setMulti(out.multi); else setReport(out.report);
      setPrecision(out.precision);
    } catch (e) {
      if (!live()) return;
      setReport(null);
      setMulti(null);
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (live()) { setProgress(''); setBusy(false); }
    }
  };
  const run = (): void => { void runAuto(false); };

  /**
   * All metrics in one run. This does NOT bypass rule 1: that rule forbids
   * switching the axis on a finished report (the correction would stay for one
   * metric), while here all axes are computed together and the threshold is raised for the whole family.
   */
  const runAllMetrics = (): void => {
    void runAuto(true);
  };

  // once on opening if there are enough variants; after that — on the button
  const [autoDone, setAutoDone] = useState(false);
  // the launch is a timer with cancellation. StrictMode calls the effect twice with one closure (autoDone still
  // false) — the first timer is cleared by the cleanup, the computation runs once; "computing…" gets painted.
  useEffect(() => {
    if (!autoRun || autoDone || slots.length < 2) return;
    setBusy(true);
    // the computation is asynchronous — a cleanup after the start must not clear "computing…"
    let fired = false;
    const t = setTimeout(() => { fired = true; setAutoDone(true); run(); }, AUTO_RUN_DELAY_MS);
    return () => { clearTimeout(t); if (!fired) setBusy(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, autoDone, slots.length]);

  return (
    <ScenarioCompareView
      compactIntro={compactIntro}
      own={{ warmup, horizon }}
      precision={precision}
      {...(summaryHwFor(summaryResult, { seed, warmup, horizon }, metric, precision) !== undefined
        ? { summaryHw: summaryHwFor(summaryResult, { seed, warmup, horizon }, metric, precision)! } : {})}
      progress={progress}
      current={{ warmup, horizon }}
      currentSeed={seed}
      slots={slots}
      metric={metric}
      busy={busy}
      err={err}
      report={report}
      multi={multi}
      money={moneyNotes(report, slots, { warmup, horizon })}
      {...(net.costs?.currency !== undefined ? { currency: net.costs.currency } : {})}
      {...(rollout !== undefined ? { rollout } : {})}
      {...(unitsPerWeek !== undefined ? { unitsPerWeek } : {})}
      onAdd={addCurrent}
      // ⚠ BOTH reports are dropped: earlier "clear" left the all-metrics report
      // on screen, comparing snapshots that no longer exist
      onClear={() => { runSeq.current++; setBusy(false); setProgress(''); setPrecision(null); setSlots([]); setReport(null); setMulti(null); }}
      onMetric={(id) => {
        // the run in progress is about the previous metric; its result is discarded
        runSeq.current++; setBusy(false); setProgress(''); setPrecision(null);
        setMetric(id);
        // the reports are reset on purpose: see rule 1 in the file header
        setReport(null);
        setMulti(null);
      }}
      onRun={run}
      onRunAll={runAllMetrics}
    />
  );
}
