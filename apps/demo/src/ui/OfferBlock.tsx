/**
 * PAID TIER AND PDF MAP: "a free review, and below it the full map for X; the
 * PDF with the map is built right in the browser".
 *
 * Both components are deliberately HOOK-FREE — like `GapFinding` in
 * `ResultScreen.tsx`: tests in this repo have no DOM, so the regression test
 * calls the component as a function to check not only the markup but also
 * WHERE the link points and WHAT the button calls.
 *
 * 🔴 PDF WITHOUT A SERVER OR LIBRARIES. The page promises "nothing is sent or
 * stored", the demo has no backend, and the only dependency is react. So the
 * PDF is produced by the browser print dialog (`window.print()` +
 * `print.css`): zero network requests, zero new packages, and the file holds
 * exactly what the person sees on screen — including their own refined
 * coefficients.
 */
import { COPY } from '../config/copy.js';
import { OFFER, type OfferConfig } from '../config/offer.js';
import { track } from '../logic/track.js';

/** What to render in the paid-tier line. `null` — render nothing. */
export interface Offer {
  text: string;
  href: string | null;
}

/**
 * "SHOULD THE LINE BE RENDERED" IS A FUNCTION, NOT A CONDITION IN MARKUP.
 *
 * `config` is a test seam, like `rawHandle` in `buildContactHref`: the
 * production config is empty, and without the parameter the "price is set"
 * branch could not be tested without mutating the production file.
 *
 * Empty price → `null`: an offer without a price is worse than no offer. The
 * URL is optional (the way to a conversation is already above, in the review
 * button), but a broken or non-http(s) URL is NOT rendered as a link:
 * `javascript:` in an `href` on a public page is a hole, and a string without
 * a scheme is a link to nowhere.
 */
export function buildOffer(config: OfferConfig = OFFER): Offer | null {
  const price = config.price.trim();
  if (price === '') return null;

  let href: string | null = null;
  const raw = config.url.trim();
  if (raw !== '') {
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') href = url.toString();
    } catch {
      href = null;
    }
  }
  return { text: COPY.offer.line(price), href };
}

export interface OfferLineProps {
  /** test seam; on screen — the production `OFFER` */
  config?: OfferConfig;
}

/**
 * A single line below the free offer. Not a button and not a second red block:
 * there is one red element on the page — the review button (see `COPY.offer.line`).
 */
export function OfferLine({ config = OFFER }: OfferLineProps): JSX.Element | null {
  const offer = buildOffer(config);
  if (offer === null) return null;
  return (
    <p className="offer">
      {offer.text}
      {offer.href !== null && (
        <>
          {' '}
          <a href={offer.href} target="_blank" rel="noopener noreferrer" onClick={() => track('offer')}>
            {COPY.offer.link}
          </a>
        </>
      )}
    </p>
  );
}

export interface PdfButtonProps {
  /** test seam; defaults to the browser print dialog */
  onPrint?: () => void;
}

/** Print dialog. Without `window` (server render, tests) — silently does nothing. */
export function printPage(): void {
  // funnel event without properties: only the fact "opened print" (see `logic/track.ts`)
  track('pdf');
  if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
}

/**
 * PDF button with a hint. Hidden entirely in print (`print.css`, the
 * `no-print` class on the action row in `ResultScreen`). Sits in the same row
 * as "Forward" — the two secondary buttons at the end of the screen.
 */
export function PdfButton({ onPrint = printPage }: PdfButtonProps): JSX.Element {
  return (
    <div className="pdf no-print">
      <button type="button" className="pdf-go" onClick={() => onPrint()}>
        {COPY.pdf.button}
      </button>
      <p className="note muted">{COPY.pdf.hint}</p>
    </div>
  );
}

/**
 * PRINT SOURCE LINE — visible only on paper (`print-only`): a PDF forwarded
 * to a partner must show where the numbers come from. Kept separate from the
 * button: the button leaves print with its whole row, the source line, on the
 * contrary, appears.
 */
export function PrintSource(): JSX.Element {
  return <p className="print-only print-source">{COPY.pdf.source(COPY.og.siteUrl)}</p>;
}
