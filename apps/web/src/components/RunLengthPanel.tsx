/**
 * The "warm-up and run length" panel.
 *
 * Before it `warmup` and the number of replications were numbers nobody checked:
 * warm-up was a hard-coded constant 1000, and R was set by eye. The model was
 * silent about two things — whether it reached steady state and whether the
 * precision was enough — so garbage could be measured with no way to find out.
 *
 * The panel answers both questions in WORDS and with a NUMBER:
 *
 *  1. "Warm-up is not enough — ≈2 850 needed, 1 000 set, 2.9 times more"
 *     (measured on a tandem at ρ=0.95, `run-length.test.ts`), or "enough, 8×
 *     margin" on a light network — the diagnostic does not always shout.
 *  2. "Precision reached at R=8" or an HONEST REFUSAL "not reached within R=25,
 *     ≈245 285 replications needed" — instead of a silent mean.
 *
 * The "apply warm-up" button EXISTS: earlier it did not, because the designer
 * store had no window setter, and the diagnosis "2 850 needed" could only be
 * read. A diagnosis that cannot be acted on is half the job, so the
 * `setRunWindow` setter was added, and the button STATES ITS PRICE on itself:
 * warm-up eats the observation window, and the horizon moves along with it.
 *
 * The panel stays self-sufficient: it still runs its own estimates with the
 * RECOMMENDED warm-up without waiting for the person to apply it.
 */
import { useState } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import { toNetworkCfg } from '../logic/sandbox.js';
import {
  diagnoseWarmupSandbox, sequentialRunLength, batchMeansRunLength,
  METRIC_DENOMINATOR,
  type WarmupDiagnosis, type SequentialRunReport, type BatchMeansRunReport, type RunLengthMetric,
} from '../logic/run-length.js';
import { planWarmupApply, warmupApplyLabel, type WarmupApplyPlan } from '../logic/warmup-apply.js';
import { Panel } from './Panel.js';
import { Estimate } from './Interval.js';

const METRICS: ReadonlyArray<{ id: RunLengthMetric; label: string }> = [
  { id: 'leadMean', label: 'среднее время прохода' },
  { id: 'leadP95', label: 'p95 времени прохода' },
  { id: 'throughput', label: 'пропускная способность' },
  { id: 'Lsystem', label: 'среднее число в системе' },
];

/** Verdict as a word + icon. Never by colour ALONE: WCAG 1.4.1. */
const VERDICT_VIEW: Record<WarmupDiagnosis['verdict'], { icon: string; label: string; cls: string }> = {
  'steady-from-start': { icon: '✅', label: 'разгона не видно', cls: 't-good' },
  'warmup-found': { icon: '🌡', label: 'разгон найден', cls: 't-warn' },
  'not-reached': { icon: '⛔', label: 'НА РЕЖИМ НЕ ВЫШЛА', cls: 't-crit' },
  'too-short': { icon: '❓', label: 'мало данных для диагноза', cls: 'muted' },
};

const fmt = (x: number, d = 0): string => (Number.isFinite(x) ? x.toFixed(d) : '—');

function NumField({
  label, value, onChange, width = 90, title,
}: {
  label: string; value: number; onChange: (n: number) => void; width?: number; title?: string;
}): JSX.Element {
  return (
    <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }} title={title}>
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

/**
 * THE MARKUP IS EXTRACTED SO THAT IT CAN BE LOCKED by a test.
 *
 * A `throw` inserted into the bodies of three panels went unnoticed by the whole
 * test suite: nothing executed the components. The button decision already
 * lived in the pure `warmup-apply.ts` and was locked by mutations, but the
 * WIRING (that the panel calls this module and prints its numbers) was not
 * checked. The same technique as `BalanceView` and `DistributionView`: a pure
 * component that receives everything as parameters — the lock renders it
 * (`renderToStaticMarkup`, `node` environment).
 */
export function WarmupDiagnosisView({ diag, warmup, plan, planLabel, running, onApply }: {
  diag: WarmupDiagnosis;
  warmup: number;
  plan: WarmupApplyPlan;
  planLabel: string;
  running: boolean;
  onApply: () => void;
}): JSX.Element | null {
  const v = VERDICT_VIEW[diag.verdict];
  return (<div style={{ marginTop: 8 }}>
          <div className={`note ${v.cls}`} style={{ fontWeight: 700 }}>
            {v.icon} {v.label}
            {diag.refusal === undefined && Number.isFinite(diag.recommendedWarmup) && (
              <>
                {/*
                  THE SCREEN USED TO CONTRADICT ITSELF. The "set" value came from a
                  diagnostics snapshot taken BEFORE applying, and after the click
                  the panel claimed both "set 1000" and "180 is already in place".
                  The number is taken from the store — live; the ratio is recomputed
                  from it too, otherwise "0.2×" would survive the apply.
                */}
                {' · нужно ≈'}<span className="num">{fmt(diag.recommendedWarmup)}</span>
                {', задано '}<span className="num">{fmt(warmup)}</span>
                {' — '}
                <span className="num">
                  {warmup > 0 && Number.isFinite(diag.recommendedWarmup)
                    ? `${(diag.recommendedWarmup / warmup).toFixed(1)}×`
                    : '∞'}
                </span>
              </>
            )}
          </div>
          <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse', marginTop: 6 }}>
            <tbody>
              <tr>
                <td className="muted">MSER-5 (минимум дисперсии среднего)</td>
                <td className="num" style={{ textAlign: 'right' }}>{fmt(diag.mserTime)}</td>
                <td className="muted" style={{ paddingLeft: 8 }}>{diag.mser.verdict}</td>
              </tr>
              <tr>
                <td className="muted">Уэлч (вход в шумовую полосу)</td>
                <td className="num" style={{ textAlign: 'right' }}>{fmt(diag.welchTime)}</td>
                <td className="muted" style={{ paddingLeft: 8 }}>{diag.welch.verdict}</td>
              </tr>
            </tbody>
          </table>
          <div className={`note ${diag.agree ? 'muted' : 't-warn'}`} style={{ marginTop: 4 }}>
            {diag.agree
              ? 'два независимых метода согласны — ответу можно верить'
              : '⚠ методы расходятся: берём БОЛЬШИЙ. Недорезанный разгон даёт смещение, '
                + 'а перерезанный — только потерю данных; цена ошибок несимметрична'}
          </div>
          <ul className="note" style={{ marginTop: 6, paddingLeft: 18 }}>
            {diag.lines.map((l, i) => <li key={i} style={{ marginBottom: 3 }}>{l}</li>)}
          </ul>
          {/*
            APPLY THE RECOMMENDATION.
            The button STATES THE PRICE on itself: warm-up eats the observation
            window, and applying silently would trade an honest start for a loss
            of precision without the person knowing. So the horizon moves together
            with the warm-up, and both numbers are written before the click.
          */}
          {plan.offered ? (
            <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <button
                // without `running` the button fired in the middle of a chunked run, and
                // the result of another window came back under a green tick. The store
                // now rejects such a call — the button must not look active when it
                // will not work.
                disabled={plan.already || running}
                title="прогрев и горизонт прогона Конструктора; посчитанный результат сбрасывается"
                onClick={onApply}
              >
                ⤴ Применить прогрев {plan.warmup}
              </button>
              <span className="note muted">{planLabel}</span>
            </div>
          ) : plan.refusal !== undefined && (
            // a refusal NAMES the reason: a missing button without an explanation reads as a failure
            <div className="note t-warn" style={{ marginTop: 8 }}>⚠ {plan.refusal}</div>
          )}
        </div>);
}

export function RunLengthPanel(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const seed = useSandboxStore((s) => s.seed);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  const setRunWindow = useSandboxStore((s) => s.setRunWindow);
  const running = useSandboxStore((s) => s.running);

  const [pilotR, setPilotR] = useState(16);
  const [pilotH, setPilotH] = useState(Math.max(20_000, horizon * 3));
  const [diag, setDiag] = useState<WarmupDiagnosis | null>(null);

  const [metric, setMetric] = useState<RunLengthMetric>('leadMean');
  const [targetPct, setTargetPct] = useState(5);
  const [maxR, setMaxR] = useState(60);
  const [seq, setSeq] = useState<SequentialRunReport | null>(null);

  const [batch, setBatch] = useState<BatchMeansRunReport | null>(null);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /** The warm-up to compute the summary with: the recommended one if there is one. */
  const effectiveWarmup = diag !== null && Number.isFinite(diag.recommendedWarmup)
    ? Math.round(diag.recommendedWarmup)
    : warmup;
  /**
   * The button decision is computed by a pure module: there is nothing to check
   * it with in JSX — four markup mutations survived the whole suite.
   */
  const plan = planWarmupApply(diag, { warmup, horizon });

  const guard = (fn: () => void): void => {
    setErr(null);
    setBusy(true);
    try {
      fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runDiag = (): void => guard(() => {
    setSeq(null);
    setBatch(null);
    setDiag(diagnoseWarmupSandbox(net, {
      seed, R: Math.max(2, Math.round(pilotR)), horizon: pilotH, configuredWarmup: warmup,
    }));
  });

  const runSeq = (): void => guard(() => {
    setSeq(sequentialRunLength(toNetworkCfg(net), {
      seed,
      warmup: effectiveWarmup,
      horizon: Math.max(effectiveWarmup + 1, horizon + effectiveWarmup),
      metric,
      targetRelative: Math.max(0.001, targetPct / 100),
      maxR: Math.max(5, Math.round(maxR)),
    }));
  });

  const runBatch = (): void => guard(() => {
    setBatch(batchMeansRunLength(toNetworkCfg(net), {
      seed,
      warmup: effectiveWarmup,
      // a fine bucket is NEEDED: on a coarse one neighbours are almost independent, and
      // the batch-means correction honestly comes out ≈1 — then the panel shows a blank
      // instead of the answer "the naive formula does not lie here"
      horizon: Math.max(effectiveWarmup + 1, horizon * 4 + effectiveWarmup),
      points: 2_000,
    }));
  });


  return (
    <Panel title="🌡 Выход на режим и длина прогона" collapsible defaultOpen={false}>
      <div className="note muted">
        Прогрев и число репликаций сейчас задаются на глаз. Здесь модель сама говорит,
        <b> вышла ли она на режим</b> и <b>хватило ли точности</b>. Диагностика идёт по
        ВРЕМЕННО́МУ СРЕДНЕМУ числа в системе — она считает и тех, кто ещё стоит, а не только
        дошедших: метрика «по дождавшимся» делает теряющую заявки сеть «быстрее».
      </div>

      {/* ── 1. warm-up ─────────────────────────────────────────────────── */}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <NumField
          label="горизонт пилота"
          value={pilotH}
          onChange={setPilotH}
          width={110}
          title="пилот всегда идёт БЕЗ прогрева: разгон и есть то, что меряется"
        />
        <NumField label="R пилота" value={pilotR} onChange={setPilotR} width={70} />
        <button className="primary" disabled={busy} onClick={runDiag}>
          {busy ? 'считаю…' : '🌡 Диагностировать прогрев'}
        </button>
      </div>

      {err !== null && <div className="note t-crit" style={{ marginTop: 6 }}>⛔ {err}</div>}

      {diag !== null && (
        <WarmupDiagnosisView
          diag={diag}
          warmup={warmup}
          plan={plan}
          planLabel={warmupApplyLabel(plan, { horizon })}
          running={running}
          onApply={() => setRunWindow(plan.warmup, plan.horizon)}
        />
      )}

      {/* ── 2. sequential stopping ───────────────────────────────────────── */}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <label className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          метрика
          <select value={metric} onChange={(e) => setMetric(e.target.value as RunLengthMetric)}>
            {METRICS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <NumField label="точность, % от среднего" value={targetPct} onChange={setTargetPct} width={70} />
        <NumField label="потолок R" value={maxR} onChange={setMaxR} width={70} />
        <button disabled={busy} onClick={runSeq}>
          {busy ? 'считаю…' : '🎯 Гнать до точности'}
        </button>
      </div>
      <div className="note muted">
        прогрев для итога: <span className="num">{effectiveWarmup}</span>
        {diag !== null ? ' (рекомендованный диагностикой)' : ' (заданный в прогоне — диагностика не запускалась)'}
        {' · знаменатель метрики: '}{METRIC_DENOMINATOR[metric]}
      </div>

      {seq !== null && (
        <div style={{ marginTop: 6 }}>
          {seq.achieved ? (
            <>
              <div className="note t-good" style={{ fontWeight: 700 }}>
                ✅ точность достигнута на R={seq.R} из {seq.runs} прогонов
              </div>
              <Estimate value={seq.mean} lo={seq.ci.lo} hi={seq.ci.hi} n={seq.R} digits={3} />
            </>
          ) : (
            <>
              <div className="note t-crit" style={{ fontWeight: 700 }}>⛔ {seq.refusal}</div>
              {/* MEASURED LIVE: the refusal promises in words that the mean is shown but no
                  decision may rest on it, while there was NO number on screen — only
                  text was drawn. The promise and the screen must agree: we print the estimate
                  with its interval (here it is wider than the target, and `Estimate` hatches that). */}
              {Number.isFinite(seq.mean) && (
                <Estimate value={seq.mean} lo={seq.ci.lo} hi={seq.ci.hi} n={seq.R} digits={3} />
              )}
            </>
          )}
          <ul className="note" style={{ marginTop: 4, paddingLeft: 18 }}>
            {seq.lines.map((l, i) => <li key={i} style={{ marginBottom: 3 }}>{l}</li>)}
          </ul>
        </div>
      )}

      {/* ── 3. batch means ─────────────────────────────────────────────── */}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <button disabled={busy} onClick={runBatch}>
          {busy ? 'считаю…' : '📏 Батч-средние на ОДНОМ длинном прогоне'}
        </button>
        <span className="note muted">
          R коротких репликаций платят за разгон R раз, один длинный — один раз
        </span>
      </div>

      {batch !== null && (
        <div style={{ marginTop: 6 }}>
          {batch.batch.batches === 0 ? (
            <div className="note t-crit">⛔ {batch.batch.warning ?? batch.refusal}</div>
          ) : (
            <>
              <Estimate
                value={batch.batch.mean}
                lo={batch.batch.ci.lo}
                hi={batch.batch.ci.hi}
                n={batch.batch.batches}
                digits={3}
              />
              <div className={`note ${batch.batch.independent ? 'muted' : 't-warn'}`}>
                наивная формула s/√n дала бы ±{fmt(batch.batch.naiveHalfWidth, 3)} — в{' '}
                <span className="num">{fmt(batch.batch.inflation, 2)}</span> раза у́же настоящего
              </div>
            </>
          )}
          <ul className="note" style={{ marginTop: 4, paddingLeft: 18 }}>
            {batch.lines.map((l, i) => <li key={i} style={{ marginBottom: 3 }}>{l}</li>)}
          </ul>
        </div>
      )}
    </Panel>
  );
}
