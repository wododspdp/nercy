/**
 * RECIPIENT NOTE: "this is an estimate that was forwarded to you".
 *
 * Shown above the verdict only when the result was opened via a link and the
 * person has not changed anything yet (`Diagnostic` decides). It names the
 * sender's answers with the same line as the print header (`answersText`):
 * preset labels from the questions screen — headcount, leads, average bill,
 * margin — so the recipient immediately sees WHOSE numbers these are and how
 * they differ from their own.
 *
 * 🔴 ITS OWN CLASS, NOT `.gap`. The note used to carry the class of the
 * discrepancy block and looked like it — a grey "question about the answers"
 * backdrop; the "Do it yourself" button inherited `.restart` and sat centred
 * on its own line. Now it is `.received`: a thin accent line without a
 * backdrop, with the button as a link inline with the text.
 *
 * 🔴 ON PAPER — ONLY THE FACT. The tail "Run it with your own numbers — three
 * minutes" and the button are `no-print`: there is nothing to click on a
 * sheet, and an invitation without a button hangs in the air.
 *
 * Deliberately hook-free (modelled on `GapFinding`, `ShareResultView`): the
 * repo has no DOM, so the regression test calls the component as a function
 * and checks that the button is wired to `onStartOwn`.
 */
import { COPY } from '../config/copy.js';
import type { ScaleAnswers } from '../logic/estimate.js';
import { answersText } from '../logic/scale-answers.js';

export interface ReceivedNoteProps {
  /** the same scale the verdict is computed with: the sender's answers, average bill already in the link's currency */
  scale: ScaleAnswers;
  /** "Do it yourself": back to the first screen, with a clean URL */
  onStartOwn: () => void;
}

export function receivedText(scale: ScaleAnswers): string {
  return COPY.received.note(answersText(scale));
}

export function ReceivedNote({ scale, onStartOwn }: ReceivedNoteProps): JSX.Element {
  return (
    <section className="received" aria-label={COPY.received.label}>
      <p>
        {receivedText(scale)} <span className="no-print">{COPY.received.tail}</span>{' '}
        <button type="button" className="received-go no-print" onClick={onStartOwn}>
          {COPY.received.button}
        </button>
      </p>
    </section>
  );
}
