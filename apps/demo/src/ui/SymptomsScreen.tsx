/**
 * Screen 1: symptoms.
 *
 * Full-width rows rather than a tile grid: the person goes through them top to
 * bottom like a checklist, and the row length sets the reading rhythm. Tiles
 * would make the eye jump and would look like a product list on a phone.
 *
 * There is not a single visible line of text in this file — everything comes
 * from `symptoms.ts` and `copy.ts`.
 */
import { analyticsEnabled } from '../config/analytics.js';
import { COPY } from '../config/copy.js';
import { SYMPTOMS } from '../config/symptoms.js';

export interface SymptomsScreenProps {
  selected: readonly string[];
  onToggle: (id: string) => void;
  onNext: () => void;
  /** shortcut back to an already computed result; `null` — nothing computed yet */
  onResume?: (() => void) | null;
}

export function SymptomsScreen({ selected, onToggle, onNext, onResume = null }: SymptomsScreenProps): JSX.Element {
  const chosen = new Set(selected);
  const canGo = chosen.size > 0;

  return (
    <>
      <h1 className="display">{COPY.symptoms.title}</h1>
      {/*
        THE PROMISE GOES ABOVE THE LIST, NOT BELOW IT. Measured on a 390×844
        phone: the line promising the result rendered at y=1446px — below all
        fourteen items and the button. On the first screen the person saw a bare
        checklist and did not know what they would get for their three minutes.
      */}
      <p className="lede">{COPY.symptoms.lede}</p>
      <p className="promise">{COPY.symptoms.promise}</p>
      {/* the promise is honest per mode: with metrics enabled, "nothing is sent" would be a lie */}
      <p className="note muted">{analyticsEnabled() ? COPY.symptoms.hintCounted : COPY.symptoms.hint}</p>

      <ul className="rows">
        {SYMPTOMS.map((s) => {
          const on = chosen.has(s.id);
          return (
            <li key={s.id}>
              <button type="button" className={`row${on ? ' on' : ''}`} aria-pressed={on} onClick={() => onToggle(s.id)}>
                {/* the mark changes shape, not just colour: a ring → a filled dot */}
                <span className="dot" aria-hidden="true" />
                <span>{s.title}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="dock">
        <div className="dock-in stacked">
          <span className="counter">{canGo ? COPY.symptoms.counter(chosen.size) : COPY.symptoms.needOne}</span>
          {/* the "back" shortcut appears only after the first estimate: before that it has nowhere to lead */}
          {onResume && canGo && (
            <button type="button" className="back" onClick={onResume}>
              {COPY.symptoms.backToResult}
            </button>
          )}
          <button type="button" className="go" disabled={!canGo} onClick={onNext}>
            {COPY.symptoms.next}
          </button>
        </div>
      </div>
    </>
  );
}
