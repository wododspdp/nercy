/**
 * RESULT SCREEN — the core of the product.
 *
 * The verdict opens the screen as a SENTENCE with the number inside, not as a
 * metric card: "Your chaos costs $3.3–12k every month" reads as a statement,
 * a tile with a caption reads as a widget. The order after that follows how a
 * person checks what they just heard: what it adds up from → where exactly it
 * hurts → what it drags along → what a connected system looks like → where to
 * start.
 *
 * The cut-off is deliberate: zones, first-order links and the direction of the
 * first steps. No methodology, no full tree, no implementation plan.
 */
import { useEffect, useMemo, useState } from 'react';
import { COPY } from '../config/copy.js';
import { MOTION } from '../config/motion.js';
import { diagnose } from '../logic/diagnose.js';
import { CAPACITY } from '../config/estimates.js';
import { buildCtaTarget, ctaAddress } from '../logic/contact.js';
import { track } from '../logic/track.js';
import {
  consistencyOf,
  type Consistency,
  estimate,
  pickSteps,
  type Refinements,
  type ScaleAnswers,
} from '../logic/estimate.js';
import { formatMoney } from '../logic/format.js';
import { answersText, gapCulpritText, showsGap, type PresetChoice } from '../logic/scale-answers.js';
import { moneyRangeText, verdictHours, verdictMoney, yearRange } from '../logic/verdict-money.js';
import { ReceivedNote } from './ReceivedNote.js';
import { ArticleLink } from './ArticleLink.js';
import { Breakdown } from './Breakdown.js';
import { HoneycombTree, NodeLegend, type MapMode } from './HoneycombTree.js';
import { NodeSheet } from './NodeSheet.js';
import { OfferLine, PdfButton, PrintSource } from './OfferBlock.js';
import { ShareResult } from './ShareResult.js';

export interface ResultScreenProps {
  symptomIds: readonly string[];
  scale: ScaleAnswers;
  onRestart: () => void;
  /** back to the scale questions — the "fix the answers" exit from the discrepancy block */
  onBackToScale: () => void;
  /** back to the checkboxes without losing the scale answers */
  onBackToSymptoms?: () => void;
  /**
   * Refined coefficients. THEY LIVE OUTSIDE: this screen unmounts on every
   * return to the questions and would take its own state with it — along with
   * the number the person has just made their own.
   */
  refinements: Refinements;
  onRefinements: (next: Refinements) => void;
  /**
   * The sender's answers, if the result was opened via a forwarded link and the
   * person has not changed anything yet (`Diagnostic` decides). Non-`null` — the
   * recipient note is shown above the verdict, and the verdict says "by these
   * answers", not "by yours".
   */
  received?: PresetChoice | null;
  /** "Do it yourself" from the recipient note */
  onStartOwn?: () => void;
}

/**
 * DISCREPANCY BLOCK — below the number, not instead of it. The person has
 * already seen their diagnosis; the gap "leads do not pay for the team" is
 * presented as a question with a "fix" exit, not as a wall.
 *
 * 🔴 COMPACT, LIKE A FOOTNOTE. The earlier block took 568 px — two thirds of
 * a phone screen — and pushed the growth frame away: it read as the main
 * finding of the page, i.e. as a verdict on the answers. Now it is three lines
 * in a small font size and a link-button; the amounts stay so the question
 * remains checkable.
 *
 * Deliberately a separate HOOK-FREE component: the repo has no DOM for tests,
 * so the regression test calls it as a function and checks where the button
 * leads and which amount sits where — not just that a class is in the markup.
 */
export interface GapFindingProps {
  consistency: Consistency;
  scale: ScaleAnswers;
  onFix: () => void;
  /** opened via a forwarded link: "by these answers", not "by yours" */
  received?: boolean;
}

export function GapFinding({ consistency, scale, onFix, received = false }: GapFindingProps): JSX.Element {
  const body = received ? COPY.received.gapBody : COPY.result.gapBody;
  return (
    <section className="gap" aria-labelledby="gap-title">
      <h2 className="gap-title" id="gap-title">{COPY.result.gapTitle}</h2>
      <p>
        {body(
          formatMoney(consistency.profitHigh, scale.currency),
          formatMoney(consistency.payroll, scale.currency),
          scale.employees,
        )}
      </p>
      <p>
        {COPY.result.gapHint(gapCulpritText(scale))}{' '}
        <button type="button" className="gap-fix" onClick={onFix}>
          {COPY.result.gapBack}
        </button>
      </p>
    </section>
  );
}

/**
 * PRINT HEADER — the date and the answers the estimate rests on (paper only).
 *
 * Hook-free, like `GapFinding`: the regression test calls it as a function.
 * The date is passed in — the header does not read the clock itself, so the
 * test does not depend on today's date.
 */
export interface PrintHeadProps {
  scale: ScaleAnswers;
  date: Date;
}

export function PrintHead({ scale, date }: PrintHeadProps): JSX.Element {
  const day = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  // the answers use the same line as the recipient note (`answersText`): one
  // sheet cannot carry two different descriptions of the same answers
  return <p className="print-only print-head">{COPY.pdf.head(day, answersText(scale))}</p>;
}

/**
 * Date for the print header: the render moment, refreshed before printing —
 * the page may have stayed open overnight. Browser clock only: no network,
 * no storage.
 */
function usePrintDate(): Date {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const refresh = (): void => setDate(new Date());
    window.addEventListener('beforeprint', refresh);
    return () => window.removeEventListener('beforeprint', refresh);
  }, []);
  return date;
}

export function ResultScreen({
  symptomIds,
  scale,
  onRestart,
  onBackToScale,
  onBackToSymptoms,
  refinements,
  onRefinements,
  received = null,
  onStartOwn,
}: ResultScreenProps): JSX.Element {
  const est = useMemo(() => estimate(symptomIds, scale, refinements), [symptomIds, scale, refinements]);
  const diag = useMemo(() => diagnose(symptomIds), [symptomIds]);

  const [mode, setMode] = useState<MapMode>('sick');
  const [selected, setSelected] = useState<string | null>(null);
  const [openLine, setOpenLine] = useState<string | null>(null);
  /**
   * Cascade restart key. Without it, returning to "as is" would show the map
   * already lit: a CSS animation does not replay until the node is recreated.
   */
  const [runKey, setRunKey] = useState(0);

  // step selection lives in logic and is locked by a test — it cannot be checked in the component
  const steps = useMemo(() => pickSteps(est), [est]);

  /**
   * 🔴 ALL ROWS ARE SHOWN. Small ones used to be hidden by a threshold but
   * still counted in the total — so the column did not add up to the number in
   * the header. There were cases where ALL rows were hidden, leaving an empty
   * table under "Where this number comes from" next to a non-empty number. For
   * a page that promises "recompute it yourself" this is the worst possible
   * defect.
   */
  const shownLines = est.lines;

  /**
   * Whether the answers agree with each other. 🔴 A FINDING, NOT A GATE: there
   * used to be an early exit to a "refuse to compute" screen here — half of the
   * preset grid (310 of 625) got it, and the person left without seeing a
   * diagnosis. Now the number is always shown, and the discrepancy is a
   * separate block below it.
   */
  const consistency = useMemo(() => consistencyOf(scale), [scale]);

  /**
   * GROWTH FRAME. The doubling number is not asserted but computed by the same
   * estimate with a doubled lead flow — the reader can go back, pick the next
   * leads preset and get roughly the same. Being checkable matters more than
   * looking good here: this paragraph is where a founder either recognises the
   * problem or does not.
   */
  const growth = useMemo(() => {
    const doubled = estimate(symptomIds, { ...scale, leads: scale.leads * 2 }, refinements);
    return {
      /* the year uses the same "up to" as the month: see `yearRange` */
      year: yearRange(est),
      doubled: doubled.moneyRounded,
      /** manual hours expressed as full-time people */
      fte: est.hours.high / CAPACITY.hoursPerEmployeeMonth,
    };
  }, [symptomIds, scale, refinements, est]);

  /**
   * 🔴 HEADER NUMBERS — ONE SOURCE FOR THE WHOLE SCREEN. The caption under the
   * map in "as it could be" mode names exactly the same money and hours as the
   * verdict. Building them again there would create a second route to the same
   * number — and the first formatting mismatch would read as a calculation
   * error.
   */
  /* "up to $200", not "$0–200" — the same route as in the message to the team */
  const heroMoney = verdictMoney(est);
  const heroHours = verdictHours(est);
  /**
   * 🔴 A DOUBLING THAT CHANGES NOTHING IS NOT SHOWN (20 combinations out of
   * 1875). When the total has hit the company-size cap, a doubled flow gives
   * the same rounded number, and a line "losses will become $X" next to a
   * verdict of $X refuted its own claim that "growth multiplies the mess".
   */
  const doubledMoney = moneyRangeText(growth.doubled, est.currency);
  const doublingShown = doubledMoney !== heroMoney;
  /** opened via a forwarded link and not yet touched: the verdict's neighbours say "this estimate" */
  const isReceived = received !== null;
  /* hours are passed as a bare range: the caption itself appends the unit —
     otherwise the screen shows "38–65 per month" (seen on the live page) */
  const healthyWorth = COPY.result.healthyWorth(est.money.high > 0 ? heroMoney : null, heroHours);

  /**
   * Where the button leads and what it says is decided by `buildCtaTarget`, not
   * by markup: the messenger if a handle is set, otherwise the team page. The
   * messenger gets a first message with the numbers (the person sees it before
   * sending); the estimate is NOT put into the page URL. `null` — no address is
   * configured, so there is no button at all (see `copy.ts`).
   */
  const cta = useMemo(
    () => buildCtaTarget(est, scale, undefined, undefined, isReceived),
    [est, scale, isReceived],
  );
  const printDate = usePrintDate();

  /**
   * Node selection. An empty string comes from the map and the legend as
   * "clear selection" — tapping the same node again must release focus mode,
   * otherwise there is no way out of the map.
   */
  function pick(nodeId: string): void {
    setSelected(nodeId === '' ? null : nodeId);
  }

  function switchMode(next: MapMode): void {
    if (next === mode) return;
    setMode(next);
    if (next === 'sick') setRunKey((k) => k + 1);
  }

  return (
    <>
      <PrintHead scale={scale} date={printDate} />
      {/* someone else's estimate is labelled as such — before the number, not after (see `ReceivedNote`) */}
      {isReceived && <ReceivedNote scale={scale} onStartOwn={onStartOwn ?? onRestart} />}
      <section className="verdict">
        <p className="verdict-line">
          {isReceived ? COPY.received.verdictLead : COPY.result.verdictLead}
          <span className="amount" style={{ ['--rise' as string]: `${MOTION.heroReveal}ms` }}>
            {/* smaller than the currency step — we say "less than X" instead of inventing an amount */}
            {heroMoney}
          </span>
          {COPY.result.verdictTail}
          {heroHours !== null && (
            <>
              {' '}
              <span className="hours">
                {COPY.result.hoursLead} <span className="nb">{heroHours}</span> {COPY.result.hoursTail(heroHours)}
              </span>
            </>
          )}
        </p>
        <p className="fineprint">
          {COPY.result.disclaimer(est.symptomsUsed, est.answersUsed - est.symptomsUsed)}
          {(est.capped.time || est.capped.money) && (
            <>
              {' '}
              {isReceived ? COPY.received.cappedNote : COPY.result.cappedNote}
            </>
          )}
        </p>
      </section>

      {/* a discrepancy in the answers goes below the number, not instead of it (see `GapFinding`);
          not shown to a solo operator — the decision and the reason are in `showsGap` */}
      {showsGap(scale) && <GapFinding consistency={consistency} scale={scale} onFix={onBackToScale} received={isReceived} />}

      {/*
        GROWTH FRAME. Sits right below the verdict and before the breakdown: a
        founder needs not "how much you lose" but "what this does to growth" —
        otherwise they read the page as an offer to save money, and saving does
        not interest them.
      */}
      {/*
        🔴 THE GROWTH FRAME IS SHOWN EVEN WITH A DISCREPANCY. It used to be hidden
        because it argued with a since-removed paragraph ("the main question is
        bigger than the losses above"). The current block says the opposite —
        "then everything is fine and the estimate above holds" — and the growth
        frame does not contradict that estimate but continues it.
      */}
      {!est.belowStep && est.money.high > 0 && (
        <section className="growth">
          <h2 className="btitle">{isReceived ? COPY.received.growthTitle : COPY.result.growthTitle}</h2>
          <p>{COPY.result.growthYear(moneyRangeText(growth.year, est.currency))}</p>
          {doublingShown && <p>{COPY.result.growthDouble(doubledMoney)}</p>}
          {est.hours.high >= 40 && (
            <p>
              {(isReceived ? COPY.received.growthHire : COPY.result.growthHire)(
                `${growth.fte.toFixed(1).replace('.', ',')} человека`,
              )}
            </p>
          )}
        </section>
      )}

      {/* on desktop the breakdown and the map sit side by side: the number and the
          diagram it describes must be in view at the same time */}
      <div className="result-grid">
      <section className="block">
        {/* `bhead` — the heading and its intro lines as one piece: in print it
            does not stay at the bottom of a sheet while the table moves to the
            next one (seen in the PDF: "Where this number comes from" was the
            last line of page 1) */}
        <div className="bhead">
        <h2 className="btitle">{COPY.result.breakdownTitle}</h2>
        {/* the "Click…" prompts are separate lines with `no-print`: there is nothing
            to click on paper, while the meaningful part of the hint stays (see `copy.ts`) */}
        <p className="note">
          {COPY.result.breakdownHint} <span className="no-print">{COPY.result.breakdownTap}</span>
        </p>
        <p className="precision">
          {(isReceived ? COPY.received.precision : COPY.result.precision)(
            est.precision.refined,
            est.precision.total,
            `×${est.precision.spread.toFixed(1).replace('.', ',')}`,
          )}
          {est.precision.refined === 0 && (
            <>
              {' '}
              <span className="no-print">{COPY.result.precisionTap}</span>
            </>
          )}
        </p>
        </div>
        <Breakdown
          lines={shownLines}
          currency={est.currency}
          received={isReceived}
          openId={openLine}
          onToggle={(id) => setOpenLine((cur) => (cur === id ? null : id))}
          refinements={refinements}
          onRefine={(id, value) => {
            const next = { ...refinements };
            if (value === null) delete next[id];
            else next[id] = value;
            onRefinements(next);
          }}
        />
      </section>

      <section className="block map-col">
        <h2 className="btitle">{COPY.result.mapTitle}</h2>
        <p className="note">
          {COPY.result.mapHint} <span className="no-print">{COPY.result.mapTap}</span>
        </p>

        <div className="switch" role="group" aria-label={`${COPY.result.compareSick} / ${COPY.result.compareHealthy}`}>
          <button type="button" className={mode === 'sick' ? 'on' : ''} aria-pressed={mode === 'sick'} onClick={() => switchMode('sick')}>
            {COPY.result.compareSick}
          </button>
          <button
            type="button"
            className={mode === 'healthy' ? 'on' : ''}
            aria-pressed={mode === 'healthy'}
            onClick={() => switchMode('healthy')}
          >
            {COPY.result.compareHealthy}
          </button>
        </div>

        <HoneycombTree diagnosis={diag} mode={mode} selected={selected} onSelect={pick} runKey={runKey} />

        {/*
          🔴 THE NODE PANEL SITS RIGHT BELOW THE MAP, not below the legend. Measured:
          on a phone the panel slid below the chip list, tapping a cell gave no
          visible response in the viewport — and it read as "the map does not respond".
        */}
        {selected !== null && <NodeSheet nodeId={selected} diagnosis={diag} mode={mode} />}

        {mode === 'healthy' && (
          <p className="note muted" style={{ marginTop: 'var(--sp-3)' }}>
            {COPY.result.healthyNote(diag.affected, diag.total, healthyWorth)}{' '}
            <span className="no-print">{COPY.result.healthyTap}</span>
          </p>
        )}
        <NodeLegend diagnosis={diag} selected={selected} onSelect={pick} mode={mode} />
      </section>
      </div>

      <section className="block">
        <div className="bhead">
          <h2 className="btitle">{COPY.result.stepsTitle}</h2>
          <p className="note">{isReceived ? COPY.received.stepsHint : COPY.result.stepsHint}</p>
        </div>
        <ol className="steps">
          {steps.map((s, i) => (
            <li key={s.zone}>
              <span className="sn" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span>
                <b>{s.title}</b>
                <span>{s.outcome}</span>
                {/*
                  THE FIRST ACTION IS GIVEN AWAY. "Bring all requests into one
                  inbox" tells an owner with fifteen years in the business
                  nothing — they know that; what they do not know is HOW. Giving
                  nothing creates no obligation. One measurable action is safe:
                  it still contains no tools and no architecture.
                */}
                <span className="smove">{s.firstMove}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="close">
        <h2 className="btitle">{COPY.cta.title}</h2>
        <p>{COPY.cta.text}</p>
        {/*
          🔴 NO CONTACT — NO BUTTON. A link to nowhere is worse than no link: an
          earlier address led to an unrelated English-language SaaS, and a person
          who had read the whole estimate was guaranteed to get lost. The
          placeholder is shown only when NEITHER a messenger NOR a team page is set.

          The label comes from the target and is not hard-coded: a "Write in
          Telegram" button that opens a form on a page deceives just like an
          address to nowhere — the person clicks expecting a messenger.
        */}
        {cta === null ? (
          <p className="note muted">{COPY.cta.noContact}</p>
        ) : (
          <>
            <a className="cta" href={cta.href} target="_blank" rel="noopener noreferrer" onClick={() => track('contact')}>
              {cta.label}
            </a>
            {/* 🔴 ON PAPER THERE IS NO BUTTON — THERE IS AN ADDRESS. Without this line
                a sheet forwarded to a partner led nowhere.
                The address comes from the same target as the button. */}
            <p className="print-only print-contact">{COPY.pdf.contact(ctaAddress(cta))}</p>
          </>
        )}
        {/* paid tier — a single line below the free one; empty `config/offer.ts` = no line */}
        <OfferLine />
      </section>

      {/* the article for the top symptom goes AFTER the conversation button so it does
          not draw people away from it; no article — no block (see `ArticleLink`, `logic/articles.ts`) */}
      <ArticleLink est={est} received={isReceived} />

      {/*
        END OF SCREEN — TWO SECONDARY BUTTONS IN ONE ROW: "Save as PDF" (browser
        print dialog, see `OfferBlock.tsx`) and "Forward" (the link restores this
        same estimate, `logic/result-link`). PDF used to be centred and "Forward"
        left-aligned under its own heading, which looked inconsistent.
        In print the whole row is removed.
      */}
      <div className="tail no-print">
        <PdfButton />
        <ShareResult />
      </div>
      <PrintSource />

      {/*
        AUTHOR'S CHANNEL — A SECONDARY ACTION. Sits outside the final block and
        below it: inside the block, desktop uses a "text | button" grid, and a third
        element would stand next to the primary button as an equal. Always rendered,
        even without a contact — the channel address is set in code, not configured
        later by the owner.
      */}
      <p className="channel">
        <span>{COPY.channel.lead}</span>
        <a className="channel-link" href={COPY.channel.url} target="_blank" rel="noopener noreferrer">
          {COPY.channel.button}
        </a>
      </p>

      {/*
        EDIT THE ANSWERS, NOT JUST "START OVER". The estimate rests on four scale
        answers and fourteen checkboxes; "does not add up — start again" would
        mean redoing everything for the sake of one preset. The answers live in
        page memory, so going back loses nothing and the recomputation is instant.
      */}
      <div className="edit-row">
        {onBackToSymptoms && (
          <button type="button" className="restart" onClick={onBackToSymptoms}>
            {COPY.result.editSymptoms}
          </button>
        )}
        <button type="button" className="restart" onClick={onBackToScale}>
          {COPY.result.editScale}
        </button>
        <button type="button" className="restart" onClick={onRestart}>
          {COPY.result.restart}
        </button>
      </div>
    </>
  );
}
