/**
 * Root of the demo. State lives IN MEMORY ONLY: no storage, no cookies, no
 * server requests. A page reload is a clean slate — a requirement, not a
 * simplification: a public page stores nothing about the visitor.
 *
 * It also follows that the demo has no backend at all — the built static files
 * work from any hosting.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import './tokens.css';
import './app.css';
import './print.css';
import { DEFAULT_CURRENCY } from './config/estimates.js';
import { locationFor, startFromLocation } from './logic/result-link.js';
import { SCALE_QUESTIONS } from './config/scale.js';
import { buildScale, currencyByCode, gapCulpritText, INITIAL_CHOICE, showsGap, type PresetChoice } from './logic/scale-answers.js';
import type { Refinements } from './logic/estimate.js';
import { track, trackPageview } from './logic/track.js';
import { ResultScreen } from './ui/ResultScreen.js';
import { ScaleScreen } from './ui/ScaleScreen.js';
import { SymptomsScreen } from './ui/SymptomsScreen.js';

type Step = 'symptoms' | 'scale' | 'result';
const STEPS: readonly Step[] = ['symptoms', 'scale', 'result'];

/**
 * Brand mark: a red circle and inertial trail arcs (motion from left to right).
 * The circle is always red, the arcs take the ink colour — so the mark works on
 * both dark and light backgrounds, should the demo ever be mounted as a route
 * in a light landing page.
 */
function Mark(): JSX.Element {
  return (
    <span className="mark">
      {/*
        🔴 viewBox WITH A MARGIN. The arcs are drawn with a 1.6-wide stroke and
        rounded caps, so they extend ~0.8 beyond the path geometry on each side.
        With a tight viewBox the left arc was clipped by the edge and the mark
        looked broken. The height is increased too: the arc rises above the centre.
      */}
      <svg width="38" height="16" viewBox="-1 -2 38 16" aria-hidden="true">
        <path d="M2 8a5 5 0 0 1 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.4" />
        <path d="M10 8a5 5 0 0 1 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
        <path d="M18 8a5 5 0 0 1 5-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="31" cy="7" r="4.2" fill="var(--accent)" />
      </svg>
      {/* the page must be signed: an anonymous calculator that asks about
          revenue reads like a low-trust lead magnet */}
      <b>NERCY</b> · Диагност
    </span>
  );
}

export function Diagnostic(): JSX.Element {
  /*
    🔴 THE LINK RESTORES THE RESULT, NOT JUST THE CHECKBOXES. The estimate gets
    forwarded to a partner or a director, and the recipient must see the same
    number. Checkboxes, scale choices, currency and refinements live in the
    `#...` fragment, which the browser does not send to the server (details in
    `logic/result-link`); `?pain=` from the landing page is only read and
    immediately moved into the fragment. A complete valid set opens the result
    screen right away; anything broken silently becomes the default preset.

    Read ONCE, on mount: after that the address is only written.
  */
  const [start] = useState(() =>
    startFromLocation(
      typeof window === 'undefined' ? '' : window.location.search,
      typeof window === 'undefined' ? '' : window.location.hash,
      DEFAULT_CURRENCY,
    ),
  );
  const [step, setStep] = useState<Step>(start.openResult ? 'result' : 'symptoms');
  /*
    🔴 A PAIN FROM THE LINK IS CHECKED RIGHT AWAY. A visitor arrives from the
    landing page or straight from a video via an address like
    `?pain=chat-leads` — and must see that pain already checked, otherwise the
    first screen looks as if the link did nothing. Parsing is shared with the
    landing page (`logic/deep-link`), and the slug is the same for both products:
    nothing to translate, hence nothing to drift apart.

    A foreign or outdated slug is silently dropped — the page opens in its
    normal, empty state.
  */
  const [selected, setSelected] = useState<string[]>(start.pains);
  const [choice, setChoice] = useState<PresetChoice>(start.choice);
  /**
   * which scale questions the visitor answered personally — the starting presets
   * are not their answers; those that came in the link are the sender's answers,
   * i.e. answered
   */
  const [touched, setTouched] = useState<ReadonlySet<string>>(start.touched);
  const [currencyCode, setCurrencyCode] = useState<string>(start.currency);

  /*
    🔴 RECIPIENT MODE. People opened a forwarded link, read "Based on YOUR
    answers…" and took someone else's number for their own. While the result is
    open from a link, a banner above the verdict says "this is an estimate that
    was forwarded to you" and the verdict reads "based on these answers".

    The mode is cleared by the FIRST OWN EDIT of an answer — a checkbox, a scale
    preset, the currency, a refinement (`ownEdit` below, in each of the four
    handlers). Not by moving between screens: going back to look at the questions
    without changing anything still leaves the sender's numbers. And not by
    "comparing with what came in": once the visitor changes anything, the
    estimate is theirs, and a "forwarded to you" banner above their own edit
    would be untrue.
  */
  const [fromLink, setFromLink] = useState(start.openResult);
  /*
    An own edit is itself the "started" moment (the 'start' event): for a link
    recipient it can be the very first action, bypassing the first-screen
    checkboxes. Without this, a recipient who changed a preset and opened the
    estimate produced 'finish' without 'start' — more finishers than starters.
  */
  const ownEdit = useCallback(() => {
    track('start');
    setFromLink(false);
  }, []);

  const scale = useMemo(() => buildScale(choice, currencyCode), [choice, currencyCode]);

  // a screen change scrolls back to the top: otherwise on a phone the visitor
  // lands in the middle of the new screen and does not understand what happened
  useEffect(() => {
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'auto' });
  }, [step]);

  /*
    FUNNEL METRICS (`logic/track.ts`): step names only, no answers; with an
    empty `config/analytics.ts` all of this is a no-op. Each event is sent at
    most once per page lifetime — deduplication is inside `track`.

    🔴 THE RECIPIENT GETS ITS OWN EVENT, NOT 'finish'. Previously 'finish' was
    sent on any display of the estimate, including opening a forwarded link: the
    recipient showed up as "opened → reached the end" without "started", there
    were more finishers than starters, and their OWN pass after "Take it
    yourself" was swallowed by deduplication. Now opening from a link is
    'received', and 'finish' is only the transition "scale questions → estimate"
    on one's own answers.
  */
  useEffect(() => {
    trackPageview();
    if (start.openResult) track('received');
  }, [start]);

  // 'start' is the visitor's first action: a checkbox (via `ownEdit`) or "Next"
  // (when the pain arrived pre-checked from a link, the checkbox may stay untouched)
  const toggle = useCallback((id: string) => {
    ownEdit();
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }, [ownEdit]);

  /*
    🔴 THE SELECTION IS WRITTEN TO THE ADDRESS — OTHERWISE IT IS ONE-OFF. The
    diagnostic used to read `?pain=` but not write it; an unchecked box came back
    on F5, and one's own set could be neither copied nor sent — an asymmetry with
    the landing page, where the loop is two-way. Written via `replaceState`:
    "back" must leave the page, not rewind someone's checkboxes.

    Everything else in the address (source tags, language) stays untouched,
    except `?pain=`: it moves into the fragment so that F5 does not send the
    pains to the server. The write itself is below, next to the refinements: the
    address depends on them too.
  */

  /**
   * Whether the estimate has been shown. Only one thing depends on it: the short
   * way back. A visitor who saw the number and went back to fix a checkbox must
   * not have to go through the scale questions again — the answers have not gone
   * anywhere, they stay here in the page memory all along.
   */
  // opened from a link straight on the result — the estimate is already shown
  const [seenResult, setSeenResult] = useState(start.openResult);
  useEffect(() => {
    if (step === 'result') setSeenResult(true);
  }, [step]);

  /*
    'finish' is exactly the transition "scale questions → estimate", and only on
    one's OWN answers. Returning to an already computed result ("To the estimate"
    from the first screen) is not a new pass; the sender's answers, scrolled
    through without edits, are not one's own.
  */
  const showResult = useCallback(() => {
    if (!fromLink) track('finish');
    setStep('result');
  }, [fromLink]);

  /**
   * 🔴 REFINEMENTS LIVE HERE, NOT IN THE RESULT SCREEN. The text next to the
   * back buttons said "answers live in the page memory, so going back loses
   * nothing", while `refinements` were kept in the state of `ResultScreen`,
   * which unmounts on a step change. Measured: an estimate with two custom
   * coefficients, $900–2.1k ("2 of 3 refined"), turned into $300–1k, "0 of 3
   * refined", after going back to the checkboxes and returning — the number
   * silently dropped threefold. Scale presets and currency survived because
   * they lived here; now the refinements live here too.
   */
  const [refinements, setRefinements] = useState<Refinements>(start.refinements);

  /*
    Writing the address: checkboxes — always; result choices — only once the
    estimate has been shown (`seenResult`). Otherwise a link from the first
    screen would open a result for the recipient on presets nobody chose.
  */
  useEffect(() => {
    if (typeof window === 'undefined' || !window.history?.replaceState) return;
    const next = locationFor(window.location, {
      pains: selected,
      choice,
      currency: currencyCode,
      refinements,
      withResult: seenResult,
    });
    try {
      window.history.replaceState(null, '', next);
    } catch {
      /*
        A second line of defence after `safePathname`: an address the browser
        refused to write is no reason to crash the estimate screen into a blank
        page. The address stays as it was, the page keeps working.
      */
    }
  }, [selected, choice, currencyCode, refinements, seenResult]);

  const restart = useCallback(() => {
    setFromLink(false);
    setSelected([]);
    setChoice(INITIAL_CHOICE);
    setCurrencyCode(DEFAULT_CURRENCY);
    setRefinements({});
    setSeenResult(false);
    setTouched(new Set());
    setStep('symptoms');
  }, []);

  const stepIndex = STEPS.indexOf(step);

  return (
    <div className="opsdx">
      <div className="grain" aria-hidden="true" />

      <header className="topbar">
        <Mark />
        {/*
          role="progressbar" instead of a bare span with aria-label: the spec forbids
          aria-label on an element without a role, and the accessibility check rightly
          complained. The role also tells assistive technology not only the label but
          the position in the flow.
        */}
        <span
          className="progress"
          role="progressbar"
          aria-label={`Шаг ${stepIndex + 1} из ${STEPS.length}`}
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={stepIndex + 1}
        >
          {STEPS.map((s, i) => (
            <i key={s} className={i <= stepIndex ? 'done' : ''} />
          ))}
        </span>
      </header>

      <main className="stage">
        {step === 'symptoms' && (
          <SymptomsScreen
            selected={selected}
            onToggle={toggle}
            onNext={() => {
              track('start');
              setStep('scale');
            }}
            onResume={seenResult ? () => setStep('result') : null}
          />
        )}

        {step === 'scale' && (
          <ScaleScreen
            choice={choice}
            currency={currencyByCode(currencyCode)}
            gap={showsGap(scale)}
            culprit={gapCulpritText(scale)}
            notePlacement={seenResult ? 'top' : touched.size === SCALE_QUESTIONS.length ? 'bottom' : null}
            onChoose={(q, presetId) => {
              ownEdit();
              setChoice((cur) => ({ ...cur, [q]: presetId }));
              setTouched((cur) => new Set(cur).add(q));
            }}
            onCurrency={(code) => {
              ownEdit();
              setCurrencyCode(code);
            }}
            onBack={() => setStep('symptoms')}
            onNext={showResult}
          />
        )}

        {step === 'result' && (
          <ResultScreen
            symptomIds={selected}
            scale={scale}
            onRestart={restart}
            onBackToScale={() => setStep('scale')}
            onBackToSymptoms={() => setStep('symptoms')}
            refinements={refinements}
            onRefinements={(next) => {
              ownEdit();
              setRefinements(next);
            }}
            received={fromLink ? choice : null}
            onStartOwn={restart}
          />
        )}
      </main>

      {/*
        🔴 THE DUPLICATE PROMISE IS REMOVED. The "what you will get" line used to
        live ONLY here, in the footer of the first screen — on a phone that is
        y=1446px with a screen height of 844. It now sits above the list
        (`SymptomsScreen`), and repeating it at the bottom would take space from the
        last checklist items.
      */}
    </div>
  );
}
