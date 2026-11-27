/**
 * Ф41 — артефакт решения. Ф42 — его подача.
 *
 * Порядок блоков тот же, что в выгрузке Markdown, и он не случаен:
 * вердикт → что менять → сколько стоит → чем рискуем → воспроизводимость.
 * Раздел рисков НЕ сворачивается: предупреждение, до которого надо доскроллить,
 * — не предупреждение (правило вкладки 📥 из Ф40).
 *
 * Ф42 забрала артефакт из колонки шириной 340px, где строка «$57 247 ±$10 384»
 * физически переносилась на две и не читалась, и разложила его листом во всю
 * ширину — это документ, который показывают руководителю, а не шестая панель
 * инспектора. В колонке остались кнопка и вердикт одной строкой.
 *
 * Главное требование к подаче: **неопределённость видна глазом.** Два источника
 * разброса — шум прогона (лечится репликациями) и неопределённость параметров
 * (лечится только новыми данными) — рисуются РАЗНЫМИ формами; см. `Interval.tsx`.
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
 * Б-302: на каком входе «держится» карточки — словами под блоком (вход у «Чувствительности» и «Отчёта» — другой).
 * Б-420: одна строка на экран и Markdown — живёт в `logic/decision.ts`, здесь только импорт.
 */
const DECISION_ROBUST_BASIS = DECISION_MD_ROBUST_BASIS;

/**
 * Все рычаги словаря, а не выборка: без `remove-server` и `shed-demand` цену для
 * двух из четырёх ОПЛАЧЕННЫХ рычагов нельзя было ввести в принципе, и срок
 * окупаемости для них не считался никогда — при том что именно они чаще всего
 * оказываются рекомендацией на недогруженной системе (ревью Ф41, L-21).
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

/** W4b (М5): деньги карточки — в валюте модели (`costs.currency`; только подпись, числа те же), нет — «$» */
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
 * Всё, что обязано быть видно без единого клика. Один источник для колонки и
 * для листа: если их считать в двух местах, они разойдутся — а разойдясь,
 * тихо потеряют предупреждение (ревью Ф42, HIGH-1).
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

/** Одна строка сравнения вариантов: число, картинка разброса, окупаемость. */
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
        Ширины колонок фиксированы, потому что домен планок общий: без этого
        нулевая линия вставала на разном отступе в таблице оплаченных рычагов и
        в таблице верхних границ, и две картинки переставали быть сравнимыми —
        при том что числа под ними сравнивать как раз и требуется.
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

/** Лист артефакта: то, что показывают руководителю. */
export function DecisionSheet({ decision, onClose }: { decision: DecisionArtifact; onClose: () => void }): JSX.Element {
  const money = useMoney();
  const [md, setMd] = useState('');
  const paid = decision.ranked.filter((e) => LEVER_PAYS_IN_MODEL[e.intervention.kind]);
  const free = decision.ranked.filter((e) => !LEVER_PAYS_IN_MODEL[e.intervention.kind]);
  const stops = stopDiagnoses(decision);
  const rec = decision.recommended;
  const hasScenarios = decision.ranked.some((e) => e.range !== undefined);
  const robust = useMemo(() => decisionRobustness(decision), [decision]);

  // общий домен для всех планок: иначе длина планки в разных строках значит разное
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

        {/* аудит 07.11: учебные цены — до вердикта (суммы ниже иначе читаются как деньги бизнеса) */}
        {decision.pricesNote && (
          <div className="callout callout--warn" role="note" style={{ marginBottom: 8 }}>
            <b>⚠ {decision.pricesNote}</b>
          </div>
        )}
        {/* честность 07.11: числа не на замере — до вердикта */}
        {decision.marksNote && (
          <div className="callout callout--warn" role="note" data-note="marks" style={{ marginBottom: 8 }}>⚑ {decision.marksNote}</div>
        )}
        {/* Б4: уверенность чисел — рядом с «не на замере», до вердикта */}
        {decision.confidenceNote && (
          <div className="callout" role="note" data-note="confidence" style={{ marginBottom: 8 }}>◐ {decision.confidenceNote}</div>
        )}

        {/* ── 1. Вердикт: первое, крупно, за три секунды ── */}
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

        {/* ── 2. Что менять ── */}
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

        {/* ── 3. Чем рискуем ── не сворачивается ── */}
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

        {/* Б-302: «держится / что измерить» — тем же видом и строками, что «Отчёт» и ops compare, из уже посчитанных сценариев */}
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

        {/* ── 4. Воспроизводимость ── */}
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

/** W4b (М5): карточка «что изменить» из рычагов модели — строки общие с `ops optimize` (`leverCard`). */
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

/** W4b (М5): рычаги, заданные в модели (`net.levers`): список с ценой в валюте модели и перебор по кнопке. */
export function ModelLeversView({ net, run, leverCard, running, onBuild }: {
  net: SandboxNet;
  /** Б-399: текущие сид/повторы/окно — карточка на других не свежая (обязателен: контейнер не забудет передать) */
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
          {/* ревью-5: краткая карточка тоже несёт признак учебных цен (не только лист) */}
          {decision.pricesNote && <div className="callout callout--warn" role="note" style={{ marginTop: 6 }}>⚠ {decision.pricesNote}</div>}
          {decision.marksNote && <div className="callout callout--warn" role="note" data-note="marks" style={{ marginTop: 6 }}>⚑ {decision.marksNote}</div>}
          {decision.confidenceNote && <div className="callout" role="note" data-note="confidence" style={{ marginTop: 6 }}>◐ {decision.confidenceNote}</div>}
          {/*
            Ревью Ф42 (HIGH-1): когда артефакт переехал на лист, предупреждения
            уехали вместе с ним — закрыл лист, и «⛔ Обещание недостижимо» больше
            нигде не видно. Правило шапки этого файла запрещает прятать
            предупреждение под скролл; прятать его под клик ничем не лучше.
            Поэтому ⛔ и ⚠ остаются в колонке ВСЕГДА, и лист их лишь повторяет.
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
