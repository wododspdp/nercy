/**
 * Screen 2: scale. Three preset questions plus the currency.
 *
 * Presets rather than input fields: the answers are approximate by nature, and
 * the interface must say so through its form, not only in a caption under the
 * question.
 */
import { useEffect, useRef, useState } from 'react';
import { COPY } from '../config/copy.js';
import { CURRENCIES, type Currency } from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { formatMoney } from '../logic/format.js';
// the average-bill conversion lives in one place with the estimate
// (`scale-answers.ts`): if the screen showed one number while the estimate used
// another, the whole point of a "derivable number" would be lost — hence an
// import, not a copy
import { checkInCurrency, type PresetChoice } from '../logic/scale-answers.js';

export type { PresetChoice };

export interface ScaleScreenProps {
  choice: PresetChoice;
  currency: Currency;
  /**
   * Whether to show the gap (`showsGap`: the answers disagree and this is not a
   * solo operator) — a hint, NOT a block: the next button is always enabled.
   */
  gap: boolean;
  /** which ONE question is worth checking (`gapCulprit`) — already in human wording */
  culprit: string | null;
  /**
   * Where the discrepancy hint sits, and whether it is shown at all. `null` —
   * until the person has answered all four questions: we cannot say "the
   * answers disagree" about answers they have not given. `top` — after
   * returning from the result via the "fix" button: the screen opens at the
   * top, and a hint near the buttons would be off-screen. `bottom` — near the
   * buttons, where the eye is after the last answer.
   */
  notePlacement: 'top' | 'bottom' | null;
  onChoose: (question: keyof PresetChoice, presetId: string) => void;
  onCurrency: (code: string) => void;
  onBack: () => void;
  onNext: () => void;
}

/**
 * WHAT STANDS IN THE HINT SLOT. A pure function — the regression test checks
 * it directly: the "hint has already been shown" state lives in a hook, and
 * the repo has no DOM for tests.
 *  - `gap` — the answers disagree;
 *  - `fixed` — they disagreed during this visit to the screen and now agree: a
 *    single line "Now it adds up", so that the fix is visibly acknowledged;
 *  - `null` — nothing to say.
 */
export function noteKind(gap: boolean, hadGap: boolean): 'gap' | 'fixed' | null {
  if (gap) return 'gap';
  return hadGap ? 'fixed' : null;
}

/**
 * How far to scroll so that the bottom of the hint sits above the bottom
 * panel. 0 — already visible. A pure function: the test supplies the browser
 * geometry itself.
 */
/**
 * FEEDBACK NEAR THE BUTTONS: whether to repeat "Now it adds up" as a line
 * above the bottom panel.
 *
 * 🔴 After "Fix the answers" the hint sits at the TOP of the screen, while
 * the usual fix is the average bill or the margin — at the bottom. The hint
 * did switch to "Now it adds up", but above the top edge: the person tapped a
 * preset and saw nothing. The `revealOffset` scroll only works for the
 * "bottom" placement. So with the "top" placement the feedback is repeated in
 * the bottom panel — where the finger and the eye are. With the "bottom"
 * placement the hint is already near the buttons: no second line is needed.
 */
export function dockEcho(kind: 'gap' | 'fixed' | null, notePlacement: 'top' | 'bottom' | null): boolean {
  return kind === 'fixed' && notePlacement === 'top';
}

export function revealOffset(noteBottom: number, viewportHeight: number, dockHeight: number, gap = 12): number {
  const limit = viewportHeight - dockHeight - gap;
  return noteBottom > limit ? noteBottom - limit : 0;
}

export function ScaleScreen({ choice, currency, gap, culprit, notePlacement, onChoose, onCurrency, onBack, onNext }: ScaleScreenProps): JSX.Element {
  /*
    Was the hint shown during this visit to the screen? Derived state is
    updated right in render (a standard React technique): an effect would
    produce a frame without the line and then show it — a visible flicker.
  */
  const [hadGap, setHadGap] = useState(gap && notePlacement !== null);
  if (gap && notePlacement !== null && !hadGap) setHadGap(true);
  const kind = notePlacement === null ? null : noteKind(gap, hadGap);

  /*
    🔴 THE HINT MUST BE VISIBLE. At the bottom, after the last click, only
    54 px of it showed — the rest was covered by the fixed bottom panel. When
    it appears (and when it switches to "Now it adds up") the bottom of the
    hint is brought to the top of the panel; the panel height is measured,
    not guessed.

    🔴 THE SHIFT IS INSTANT, NOT `smooth`. Measured in a browser (390×844): a
    smooth 41 px scroll had not arrived even after 2.5 s — the hint stayed
    under the panel (54 px visible, exactly the defect above); an instant one
    puts it fully above the panel. The shift is tens of pixels, so there is no
    jerk under the finger, and no motion that would need suppressing under
    prefers-reduced-motion.
  */
  const noteRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    const el = noteRef.current;
    if (!el || typeof window === 'undefined' || kind === null || notePlacement !== 'bottom') return;
    const dock = document.querySelector<HTMLElement>('.opsdx .dock');
    const offset = revealOffset(el.getBoundingClientRect().bottom, window.innerHeight, dock?.offsetHeight ?? 0);
    if (offset <= 0) return;
    window.scrollBy({ top: offset, behavior: 'auto' });
  }, [kind, notePlacement]);

  /*
    Deliberately no aria-live: the hint changes on every click, and a screen
    reader would re-read it in full. It sits in reading order before the
    button — the screen reader reaches it on its own.
  */
  const note =
    kind === 'gap' ? (
      <p className="gap-note" ref={noteRef}>
        {COPY.scale.gapNote(culprit)}
      </p>
    ) : kind === 'fixed' ? (
      <p className="gap-note gap-ok" ref={noteRef}>
        {COPY.scale.gapFixed}
      </p>
    ) : null;

  return (
    <>
      <h1 className="display">{COPY.scale.title}</h1>
      <p className="lede">{COPY.scale.hint}</p>
      {notePlacement === 'top' && note}

      <div className="field">
        <div className="field-q">{COPY.scale.currency}</div>
        <div className="seg">
          {CURRENCIES.map((c) => (
            <button
              key={c.code}
              type="button"
              className={`opt${c.code === currency.code ? ' on' : ''}`}
              aria-pressed={c.code === currency.code}
              onClick={() => onCurrency(c.code)}
            >
              {c.symbol} {c.code}
            </button>
          ))}
        </div>
      </div>

      {SCALE_QUESTIONS.map((q) => (
        <div className="field" key={q.id}>
          <div className="field-q">{q.title}</div>
          <div className="field-h">{q.hint}</div>
          <div className="seg">
            {q.presets.map((p) => {
              const on = choice[q.id] === p.id;
              const label = q.inBaseCurrency === true ? `≈${formatMoney(checkInCurrency(p.value, currency), currency)}` : p.label;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`opt${on ? ' on' : ''}`}
                  aria-pressed={on}
                  onClick={() => onChoose(q.id, p.id)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {notePlacement === 'bottom' && note}

      <div className="dock">
        {/* role="status": the line appears once, on a fix — a screen reader
            must announce it, just as the eye sees it */}
        {dockEcho(kind, notePlacement) && (
          <p className="dock-note" role="status">
            {COPY.scale.gapFixed}
          </p>
        )}
        <div className="dock-in">
          <button type="button" className="back" onClick={onBack}>
            {COPY.scale.back}
          </button>
          <button type="button" className="go" onClick={onNext}>
            {COPY.scale.next}
          </button>
        </div>
      </div>
    </>
  );
}
