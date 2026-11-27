/**
 * The decision artefact and its presentation.
 *
 * The block order is the same as in the Markdown export, and it is deliberate:
 * verdict → what to change → what it costs → what we risk → reproducibility.
 * The risks section does NOT collapse: a warning you have to scroll to is not a
 * warning (the rule of the data tab).
 *
 * The artefact was moved out of a 340px column, where the line "$57 247 ±$10 384"
 * wrapped onto two lines and was unreadable, and laid out as a full-width sheet —
 * it is a document shown to a manager, not the sixth inspector panel. The column
 * keeps a button and a one-line verdict.
 *
 * The main presentation requirement: **uncertainty is visible to the eye.** Two
 * sources of spread — run noise (cured by replications) and parameter uncertainty
 * (cured only by new data) — are drawn with DIFFERENT shapes; see `Interval.tsx`.
 */
import { useEffect, useMemo, useState } from 'react';
import { useSandboxStore, sameLeverRun, type LeverRun } from '../sandbox-store.js';
import { money } from '../logic/economics.js';
import type { LeverCard } from '../logic/lever-card.js';
import type { SandboxNet } from '../logic/sandbox.js';
import { renderDecisionMarkdown, DECISION_MD_ROBUST_BASIS, type EvaluatedIntervention, type DecisionArtifact } from '../logic/decision.js';
import { LEVER_PAYS_IN_MODEL, type LeverKind } from '../logic/interventions.js';
import { spreadDisclaimer } from '../logic/uncertainty.js';
import { signedDomain } from '../logic/interval-view.js';
import { GainInterval, SpreadLegend } from './Interval.js';
import { decisionRobustness } from '../logic/robustness.js';
import { RobustnessBlock } from './RobustnessView.js';

/**
 * Which input the card's "holds" refers to — in words under the block (Sensitivity and Report use another input).
 * One string for the screen and Markdown — it lives in `logic/decision.ts`, only imported here.
 */
const DECISION_ROBUST_BASIS = DECISION_MD_ROBUST_BASIS;

/**
 * All levers of the dictionary, not a selection: without `remove-server` and
 * `shed-demand` a price could not be entered at all for two of the four PAID
 * levers, and their payback period was never computed — although those two are
 * most often the recommendation for an underloaded system.
 */
const CAPEX_TITLES: Array<{ kind: LeverKind; title: string }> = [
  { kind: 'add-server', title: '+1 прибор' },
  { kind: 'remove-server', title: '−1 прибор' },
  { kind: 'buffer', title: 'расширить буфер' },
  { kind: 'shed-demand', title: 'срезать спрос' },
  { kind: 'faster', title: 'ускорить обработку' },
  { kind: 'less-variable', title: 'снизить разброс' },
  { kind: 'retry-backoff', title: 'пауза перед повтором' },
];

/** card money in the model currency (`costs.currency`; label only, the numbers are the same), none — "$" */
function useMoney(): (x: number) => string {
  const cur = useSandboxStore((s) => s.net.costs?.currency);
  return (x: number): string => money(x, cur);
}

function CapexInputs(): JSX.Element {
  const cur = useSandboxStore((s) => s.net.costs?.currency);
  const capex = useSandboxStore((s) => s.capex);
  const setCapex = useSandboxStore((s) => s.setCapex);
  const running = useSandboxStore((s) => s.decisionRunning);
  return (
    <div style={{ marginTop: 8 }}>
      <div className="note muted">
        Разовая цена внедрения, {cur ?? '$'}. Пустое поле означает <b>«неизвестно»</b>, а не «бесплатно», и
        срок окупаемости тогда не считается.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 8, marginTop: 8 }}>
        {CAPEX_TITLES.map(({ kind, title }) => (
          <label key={kind} style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
            <span>{title}</span>
            <input
              type="number"
              min={0}
              disabled={running}
              value={capex[kind] ?? ''}
              placeholder="—"
              style={{ width: 84 }}
              onChange={(e) => {
                const v = e.target.value.trim();
                setCapex(kind, v === '' ? undefined : Number(v));
              }}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * Everything that must be visible without a single click. One source for the
 * column and the sheet: computed in two places they would diverge — and, having
 * diverged, silently lose a warning.
 */
function stopDiagnoses(d: DecisionArtifact): DecisionArtifact['diagnoses'] {
  return d.diagnoses.filter((x) => x.level === 'stop');
}

function allWarnings(d: DecisionArtifact): string[] {
  return [...d.scenarios.notes, ...d.warnings];
}

function paybackText(ev: EvaluatedIntervention): string {
  const pay = ev.payback;
  if (pay === undefined) return '—';
  if (pay.kind === 'never') return 'не окупается';
  if (pay.kind === 'immediate') return 'сразу';
  if (pay.kind === 'uncertain') return `≈${pay.periods.toFixed(0)} · может НЕ окупиться`;
  return `≈${pay.periods.toFixed(0)}`;
}

/** One row of the variant comparison: number, spread picture, payback. */
function GainRow({ ev, domain }: { ev: EvaluatedIntervention; domain: { min: number; max: number } }): JSX.Element {
  const money = useMoney();
  const significant = ev.gain > 2 * ev.se;
  const negative = ev.gain < -2 * ev.se;
  return (
    <tr>
      <td>{ev.intervention.label}</td>
      <td className={`n ${significant ? 't-good' : negative ? 't-crit' : 'muted'}`} style={{ fontWeight: 700 }}>
        {money(ev.gain)}
      </td>
      <td style={{ textAlign: 'left' }}>
        <GainInterval
          value={ev.gain}
          se={ev.se}
          scenarioLo={ev.range?.lo}
          scenarioHi={ev.range?.hi}
          domain={domain}
          fmt={money}
        />
      </td>
      <td className="n muted">±{money(2 * ev.se)}</td>
      <td className="n">
        {ev.range ? `${money(ev.range.lo)} … ${money(ev.range.hi)}` : <span className="muted">не считался</span>}
      </td>
      <td className="n">{paybackText(ev)}</td>
    </tr>
  );
}

function GainTable({ rows, domain }: { rows: EvaluatedIntervention[]; domain: { min: number; max: number } }): JSX.Element {
  return (
    <table className="data" style={{ marginTop: 8 }}>
      {/*
        Column widths are fixed because the bar domain is shared: without that
        the zero line stood at a different offset in the table of paid levers and
        in the table of upper bounds, and the two pictures stopped being
        comparable — while the numbers under them are exactly what must be compared.
      */}
      <colgroup>
        <col style={{ width: '32%' }} />
        <col style={{ width: 104 }} />
        <col style={{ width: 226 }} />
        <col style={{ width: 116 }} />
        <col style={{ width: 156 }} />
        <col style={{ width: 116 }} />
      </colgroup>
      <thead>
        <tr>
          <th>вариант</th>
          <th className="n">Δприбыли</th>
          <th>разброс</th>
          <th className="n">шум прогона</th>
          <th className="n">по сценариям</th>
          <th className="n">окупаемость</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((ev) => <GainRow key={ev.intervention.id} ev={ev} domain={domain} />)}
      </tbody>
    </table>
  );
}

/** The artefact sheet: what is shown to a manager. */
export function DecisionSheet({ decision, onClose }: { decision: DecisionArtifact; onClose: () => void }): JSX.Element {
  const money = useMoney();
  const [md, setMd] = useState('');
  const paid = decision.ranked.filter((e) => LEVER_PAYS_IN_MODEL[e.intervention.kind]);
  const free = decision.ranked.filter((e) => !LEVER_PAYS_IN_MODEL[e.intervention.kind]);
  const stops = stopDiagnoses(decision);
  const rec = decision.recommended;
  const hasScenarios = decision.ranked.some((e) => e.range !== undefined);
  const robust = useMemo(() => decisionRobustness(decision), [decision]);

  // a shared domain for all bars: otherwise bar length means different things in different rows
  const domain = signedDomain(
    decision.ranked.flatMap((e) => [
      { lo: e.gain - 2 * e.se, hi: e.gain + 2 * e.se },
      { lo: e.range?.lo ?? e.gain, hi: e.range?.hi ?? e.gain },
    ]),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const verdictClass = decision.verdict.kind === 'act'
    ? 'callout--good'
    : decision.verdict.kind === 'act-but-unstable' ? 'callout--warn' : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Артефакт решения"
      style={{
        position: 'fixed', inset: 0, zIndex: 60,
        background: 'rgba(19,19,19,0.34)',
        display: 'flex', justifyContent: 'center',
        padding: 'var(--sp-4)', overflow: 'auto',
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="sheet" style={{ width: 'min(1180px, 100%)', height: 'fit-content', minWidth: 0 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'start', marginBottom: 12 }}>
          <div>
            <h2 style={{ marginBottom: 2 }}>📄 Артефакт решения</h2>
            <div className="note muted">
              что менять · сколько стоит · чем рискуем — с проверкой на границах интервалов замера,
              а не только в точке
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button onClick={() => setMd(md === '' ? renderDecisionMarkdown(decision) : '')}>⤓ Markdown</button>
            <button onClick={onClose}>Закрыть ✕</button>
          </div>
        </div>

        {/* training prices — before the verdict (otherwise the sums below read as the business's money) */}
        {decision.pricesNote && (
          <div className="callout callout--warn" role="note" style={{ marginBottom: 8 }}>
            <b>⚠ {decision.pricesNote}</b>
          </div>
        )}
        {/* numbers not based on measurement — before the verdict */}
        {decision.marksNote && (
          <div className="callout callout--warn" role="note" data-note="marks" style={{ marginBottom: 8 }}>⚑ {decision.marksNote}</div>
        )}
        {/* confidence of the numbers — next to "not measured", before the verdict */}
        {decision.confidenceNote && (
          <div className="callout" role="note" data-note="confidence" style={{ marginBottom: 8 }}>◐ {decision.confidenceNote}</div>
        )}

        {/* ── 1. Verdict: first, large, readable in three seconds ── */}
        <div className={`callout ${verdictClass}`} style={{ padding: 'var(--sp-4)' }}>
          <div className="note" style={{ fontWeight: 650, marginBottom: 4 }}>
            {decision.verdict.kind === 'act' ? '✅ Вердикт'
              : decision.verdict.kind === 'act-but-unstable' ? '⚠ Вердикт — неустойчив'
                : 'ℹ Вердикт'}
          </div>
          <div style={{ fontSize: 'var(--t-lead)', lineHeight: 1.45 }}>{decision.verdict.text}</div>
          {rec && (
            <div className="row" style={{ marginTop: 12, gap: 16, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <span className="big num">{money(rec.gain)}</span>
              <span className="note muted">за окно · шум прогона ±{money(2 * rec.se)}</span>
              {rec.range && (
                <span className="note">
                  по сценариям <b className="num">{money(rec.range.lo)} … {money(rec.range.hi)}</b>
                </span>
              )}
            </div>
          )}
        </div>

        {stops.map((d, i) => (
          <div key={i} className="callout callout--crit" style={{ marginTop: 8 }}>
            <b className="t-crit">⛔ {d.message}</b>
          </div>
        ))}

        {/* ── 2. What to change ── */}
        <h3 style={{ marginTop: 24 }}>Что менять</h3>
        <div className="note muted">{decision.economicContext.text}</div>
        {decision.economicContext.waitNote !== undefined && <div className="note muted">{decision.economicContext.waitNote}</div>}
        <div style={{ marginTop: 8 }}><SpreadLegend hasScenarios={hasScenarios} /></div>
        {paid.length > 0
          ? <GainTable rows={paid} domain={domain} />
          : <div className="note muted" style={{ marginTop: 8 }}>Оплаченных моделью рычагов в этой сети нет.</div>}

        {free.length > 0 && (
          <>
            <h3 style={{ marginTop: 24 }}>Верхние границы — цену этих рычагов модель не несёт</h3>
            <div className="callout callout--warn">
              За приборы и буфер модель платит каждый шаг, за «быстрее» и «меньше разброса» —
              не платит ничего. Числа ниже — <b>МАКСИМУМ</b> выгоды, из которого ещё вычитается
              цена того, чтобы этого добиться.
            </div>
            <GainTable rows={free} domain={domain} />
          </>
        )}

        {/* ── 3. What we risk ── never collapsed ── */}
        <h3 style={{ marginTop: 24 }}>Чем рискуем</h3>
        <div className="note">{spreadDisclaimer(decision.scenarios)}</div>

        {rec && rec.perScenario.length > 1 && (
          <table className="data" style={{ marginTop: 8, maxWidth: 640 }}>
            <thead>
              <tr><th>сценарий</th><th className="n">Δприбыли</th><th>что меняется</th></tr>
            </thead>
            <tbody>
              {rec.perScenario.map((p) => (
                <tr key={p.scenarioId}>
                  <td className="muted">{p.label}</td>
                  <td className="n">{money(p.gain)}</td>
                  <td>
                    {rec.flips.includes(p.scenarioId)
                      ? <span className="t-crit">⛔ выгода исчезает</span>
                      : rec.leaderChanges.includes(p.scenarioId)
                        ? <span className="t-warn">⚠ выигрывает другой вариант</span>
                        : <span className="muted">—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {/* "holds / what to measure" — the same view and lines as the report and ops compare, from already computed scenarios */}
        {robust !== null && <RobustnessBlock robust={robust} basis={DECISION_ROBUST_BASIS} testid="decision" />}

        <div className="stack" style={{ marginTop: 12 }}>
          {allWarnings(decision).map((w, i) => (
            <div key={`w${i}`} className="note t-warn">⚠ {w}</div>
          ))}
        </div>

        {decision.assumptions.length > 0 && (
          <>
            <h3 style={{ marginTop: 24 }}>Допущения, а не измерения</h3>
            <ul className="note muted">
              {decision.assumptions.map((s, i) => <li key={i}>{s}</li>)}
            </ul>
          </>
        )}

        {/* ── 4. Reproducibility ── */}
        <h3 style={{ marginTop: 24 }}>Воспроизводимость</h3>
        <div className="note muted num">
          seed {decision.meta.seed} · R={decision.meta.replications} · горизонт {decision.meta.horizon} ·
          прогонов DES: {decision.runsUsed}
        </div>

        {md !== '' && (
          <textarea
            readOnly
            value={md}
            style={{ width: '100%', height: 220, marginTop: 16, font: '13px/1.45 ui-monospace, monospace' }}
          />
        )}
      </div>
    </div>
  );
}

/** The "what to change" card from model levers — the rows are shared with `ops optimize` (`leverCard`). */
export function LeverCardView({ card }: { card: LeverCard }): JSX.Element {
  return (
    <div data-testid="lever-card" style={{ marginTop: 8 }}>
      <div className={`callout ${card.verdict.startsWith('Сделать') ? 'callout--good' : ''}`}><b>{card.verdict}</b></div>
      <ul className="note" style={{ marginTop: 6 }}>
        {card.lines.map((l, i) => <li key={i} className={l.startsWith('⚠') ? 't-warn' : undefined}>{l}</li>)}
      </ul>
    </div>
  );
}

/** Levers defined in the model (`net.levers`): a list with prices in the model currency and a search on a button. */
export function ModelLeversView({ net, run, leverCard, running, onBuild }: {
  net: SandboxNet;
  /** current seed/replications/window — a card built on others is stale (required: the container cannot forget to pass it) */
  run: LeverRun;
  leverCard: { net: SandboxNet; run: LeverRun; card: LeverCard } | null;
  running: boolean;
  onBuild: () => void;
}): JSX.Element | null {
  const levers = net.levers ?? [];
  if (levers.length === 0) return null;
  const runOk = leverCard === null || sameLeverRun(leverCard.run, run);
  const cur = net.costs?.currency;
  return (
    <div style={{ marginBottom: 16 }} data-testid="model-levers">
      <h3>Что изменить — рычаги модели</h3>
      <ul className="note">
        {levers.map((l) => <li key={l.id}>{`«${l.label ?? l.id}» — ${l.cost.toLocaleString('ru-RU')}${cur !== undefined ? ` ${cur}` : ''}/нед`}</li>)}
      </ul>
      <button className="primary" disabled={running} onClick={onBuild}>
        {running ? 'считаю…' : '⚖ Перебрать рычаги модели'}
      </button>
      {leverCard !== null && leverCard.net === net && runOk && <LeverCardView card={leverCard.card} />}
      {leverCard !== null && leverCard.net !== net && <div className="note muted" style={{ marginTop: 6 }}>Модель изменилась после перебора — переберите заново.</div>}
      {leverCard !== null && leverCard.net === net && !runOk && <div className="note muted" style={{ marginTop: 6 }}>Сид, повторы или окно прогона изменились после перебора — переберите заново.</div>}
    </div>
  );
}

function ModelLevers(): JSX.Element | null {
  const net = useSandboxStore((s) => s.net);
  const lc = useSandboxStore((s) => s.leverCard);
  const running = useSandboxStore((s) => s.decisionRunning);
  const build = useSandboxStore((s) => s.buildLeverCard);
  const seed = useSandboxStore((s) => s.seed);
  const replications = useSandboxStore((s) => s.replications);
  const warmup = useSandboxStore((s) => s.warmup);
  const horizon = useSandboxStore((s) => s.horizon);
  return <ModelLeversView net={net} run={{ seed, replications, warmup, horizon }} leverCard={lc} running={running} onBuild={() => { void build(); }} />;
}

export function DecisionPanel(): JSX.Element {
  const decision = useSandboxStore((s) => s.decision);
  const running = useSandboxStore((s) => s.decisionRunning);
  const build = useSandboxStore((s) => s.buildDecisionArtifact);
  const hasRun = useSandboxStore((s) => s.result !== null);
  const hasLevers = useSandboxStore((s) => (s.net.levers ?? []).length > 0);
  const [open, setOpen] = useState(false);

  return (
    <div className="panel">
      <ModelLevers />
      <h3>📄 Артефакт решения{hasLevers ? ' — общие рычаги' : ''}</h3>
      <div className="note muted">
        Что менять, сколько это стоит и чем рискуем — с проверкой рекомендации на границах
        интервалов замера, а не только в точке.
      </div>
      <CapexInputs />
      <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: 'wrap' }}>
        <button
          className="primary"
          disabled={running || !hasRun}
          onClick={() => { void build().then(() => setOpen(true)); }}
        >
          {running ? 'считаю…' : '📄 Собрать артефакт'}
        </button>
        {decision && !running && (
          <button onClick={() => setOpen(true)}>Открыть лист →</button>
        )}
      </div>
      {!hasRun && (
        <div className="note muted" style={{ marginTop: 6 }}>
          Сначала ▶ Прогон: кандидаты берутся из СЛЕДА затора, а не из общих соображений.
        </div>
      )}
      {decision && (
        <>
          <div
            className={`callout ${decision.verdict.kind === 'act' ? 'callout--good' : decision.verdict.kind === 'act-but-unstable' ? 'callout--warn' : ''}`}
            style={{ marginTop: 10 }}
          >
            <b>
              {decision.verdict.kind === 'act' ? '✅' : decision.verdict.kind === 'act-but-unstable' ? '⚠' : 'ℹ'}
              {' '}{decision.verdict.text}
            </b>
          </div>
          {/* the short card also carries the training-prices mark (not only the sheet) */}
          {decision.pricesNote && <div className="callout callout--warn" role="note" style={{ marginTop: 6 }}>⚠ {decision.pricesNote}</div>}
          {decision.marksNote && <div className="callout callout--warn" role="note" data-note="marks" style={{ marginTop: 6 }}>⚑ {decision.marksNote}</div>}
          {decision.confidenceNote && <div className="callout" role="note" data-note="confidence" style={{ marginTop: 6 }}>◐ {decision.confidenceNote}</div>}
          {/*
            When the artifact moved to the sheet, the warnings went with it —
            close the sheet and "the promise is unreachable" is visible nowhere.
            The rule in this file's header forbids hiding a warning under a
            scroll; hiding it under a click is no better. So the blocking and
            warning lines ALWAYS stay in the column, and the sheet only repeats them.
          */}
          <div className="stack" style={{ marginTop: 8, gap: 6 }}>
            {stopDiagnoses(decision).map((d, i) => (
              <div key={`d${i}`} className="note t-crit">⛔ {d.message}</div>
            ))}
            {allWarnings(decision).map((w, i) => (
              <div key={`w${i}`} className="note t-warn">⚠ {w}</div>
            ))}
          </div>
        </>
      )}
      {open && decision && <DecisionSheet decision={decision} onClose={() => setOpen(false)} />}
    </div>
  );
}
