/**
 * "Model consistency": three queueing laws plus a structural self-check of
 * WIP placement — on screen, with a verdict in words.
 *
 * WHY THE PANEL EXISTS. The engine has the `Lsystem` field "for checking
 * Little's law", but a human never saw that check. Balances were never
 * reconciled on screen, so the model could contradict itself silently: the
 * numbers looked plausible because there was nothing to check them against.
 * The panel makes the self-check VISIBLE.
 *
 * ⚠ ALL LOGIC AND ALL TEXT live in `logic/balance.ts`; here is markup only.
 * The project has no component tests (`environment: 'node'`), so a lock on JSX
 * would be decoration: any removed block would go unnoticed. Hence the panel
 * must print `text`/`basis` VERBATIM and recompute nothing.
 *
 * The panel does not collapse. A warning that takes a click to reach is not a
 * warning; and "the model contradicts itself" is exactly what a person must see
 * before trusting the run numbers.
 */
import { useMemo } from 'react';
import { useSandboxStore } from '../sandbox-store.js';
import {
  balanceReport, type BalanceReport, type LawCheck, type LawStatus,
} from '../logic/balance.js';
import { Why } from './Why.js';

const TONE: Record<LawStatus, { cls: string; text: string; mark: string }> = {
  ok: { cls: 'callout callout--good', text: 't-good', mark: '✅' },
  warn: { cls: 'callout callout--warn', text: 't-warn', mark: '🟡' },
  fail: { cls: 'callout callout--crit', text: 't-crit', mark: '🔴' },
  // "no data" is deliberately NEITHER green nor red: the law did not apply, and that
  // is a separate state. A green tick here would confirm something that was never
  // checked — the worst kind of lie.
  'n/a': { cls: 'callout', text: 'muted', mark: '∅' },
};

function LawRow({ c }: { c: LawCheck }): JSX.Element {
  const tone = TONE[c.status];
  const gap = Number.isFinite(c.gap) ? `${(c.gap * 100).toFixed(2)}%` : 'нет числа';
  const thr = Number.isFinite(c.threshold) ? ` · порог ${(c.threshold * 100).toFixed(2)}%` : '';
  return (
    <div className={tone.cls} style={{ marginBottom: 8 }}>
      <div className="row" style={{ justifyContent: 'space-between', margin: 0, gap: 8 }}>
        <b className={tone.text}>{tone.mark} {c.title}</b>
        {/*
          THE NUMBER'S LABEL COMES FROM THE VERDICT, not from the markup. The word
          for "residual" used to be a constant here — and the one-sided form under
          losses, where `gap` is a MARGIN (more = better, no upper threshold), was
          printed as a residual, and without a "threshold" too: `threshold` is NaN
          there. Two opposite pieces of news looked the same.
        */}
        <span className="num muted" style={{ fontSize: 'var(--t-note)', whiteSpace: 'nowrap' }}>
          {c.gapKind} {gap}{thr}
        </span>
      </div>
      {/*
        COMPACTION (measured: the panel took 1459 px — more than one and a half
        screens). ONLY a green law is collapsed: its explanation is rarely read,
        yet it takes as much room as a failed one. Yellow/red/not-applicable stay
        expanded — hiding the breakdown of a mismatch behind a click means hiding
        the mismatch itself.

        THE DENOMINATOR IS ON SCREEN, not in the reader's head. "A metric over
        survivors" recurred in this project FOUR times: Wq is computed over those
        who got served, W — over those who reached the exit, a class Wq — over the
        served. A number is never printed without its denominator — and in the
        collapsed form it travels with the explanation instead of vanishing.
      */}
      {/*
        THE DENOMINATOR ONCE WENT UNDER THE CLICK TOGETHER WITH THE EXPLANATION —
        against the comment two paragraphs above. The mismatch number stayed in
        the row header while what it was computed over was one click away. ONLY
        the breakdown is collapsed.
      */}
      {c.status === 'ok' ? (
        <>
          <div className="note muted" style={{ marginTop: 2 }}>знаменатель: {c.basis}</div>
          <Why label="как это посчитано">{c.text}</Why>
        </>
      ) : (
        <>
          <div className="note" style={{ marginTop: 4 }}>{c.text}</div>
          <div className="note muted" style={{ marginTop: 2 }}>знаменатель: {c.basis}</div>
        </>
      )}
    </div>
  );
}

/**
 * THE MARKUP IS SEPARATED FROM THE STORE ON PURPOSE — so that it can be LOCKED by a test.
 *
 * An earlier lock "the row reaches the screen" counted occurrences of a substring
 * in the SOURCE file and was blind: a row disabled with `false &&` or a
 * commented-out line still gave a count of 1 and a green test. The real check is
 * to render and look at the output, but `BalancePanel` reads zustand, which on a
 * server render (`renderToStaticMarkup`, test environment `node`) returns the
 * INITIAL state: the panel draws "no run" and the lock again checks nothing.
 * So all markup lives in the pure `BalanceView`, which receives the report as a
 * parameter — and that is what the lock renders.
 */
export function BalanceView({ rep }: { rep: BalanceReport }): JSX.Element {
  return (
    <div className="panel">
      <h3>⚖ Сходимость модели: сходится ли она сама с собой</h3>
      <div className="note" style={{ marginBottom: 8 }}>{rep.headline}</div>
      <LawRow c={rep.flow} />
      <LawRow c={rep.little} />
      <LawRow c={rep.wip} />
      {rep.stations.map((c) => <LawRow key={c.id} c={c} />)}
      <LawRow c={rep.conservation} />
      {/*
        WHAT THE SHOWCASE DOES NOT CHECK — on the same screen. A mechanism that has
        no law at all produces no row: silence reads as "checked".
      */}
      {rep.andon.map((t) => (
        <div key={t} className="note muted" style={{ marginTop: 4 }}>⚠ покрытие: {t}</div>
      ))}
      <Why label="что вообще проверяет эта панель">
        Законы проверяют модель, а не вашу сеть: расхождение здесь означает, что числам прогона
        верить нельзя, пока причина не названа. «Неприменим» — это НЕ «всё хорошо»: закон на такой
        сцене не работает, и подтверждать им нечего.
      </Why>
    </div>
  );
}

export function BalancePanel(): JSX.Element {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  /**
   * The report used to be computed on EVERY render. With R=50 on a network with
   * classes that is a full pass over all replications × stations × classes on each
   * keystroke in the designer. The dependencies are exact: the network and the
   * result are what the report is made of (the store replaces both, never mutates).
   */
  const reps = result?.reps;
  const rep = useMemo(() => balanceReport(net, reps ?? []), [net, reps]);
  return <BalanceView rep={rep} />;
}
