/**
 * THE PAID TIER BELOW THE FREE REVIEW — product decision: a free review with
 * the full map for a stated price below it.
 *
 * 🔴 AN EMPTY FIELD IS NOT AN UNFINISHED ONE. An empty price means there is NO
 * line about the paid map on screen AT ALL. The same contract as
 * `COPY.cta.telegram`: an offer without a price or with a placeholder price
 * ("on request") is worse than no offer — a person who has read the estimate
 * sees a promise with nowhere to take it. Nobody but the owner makes up the
 * price: a number on a public page is a commitment.
 *
 * ⚠ FILLED IN BY THE OWNER:
 *  - `price` — a ready string exactly as it should read: «$900», «₾2 500».
 *    A string, not a number: the currency and the notation of the amount are a
 *    positioning decision, not formatting, and a function must not guess it.
 *  - `url` — where the line leads (a page describing the map, or a form).
 *    Empty — the line is rendered as text without a link: the way to a
 *    conversation is already above, in the free review button. An address
 *    without an `http(s)` scheme is not rendered as a link at all (see
 *    `buildOffer`).
 *
 * 🔴 NOTHING FROM THE ESTIMATE GOES INTO THE ADDRESS — for the same reason as
 * with the review button (`logic/contact.ts`): the first screen promises
 * "nothing is sent", and a GET string silently lands in other people's logs.
 */
export interface OfferConfig {
  price: string;
  url: string;
}

export const OFFER: OfferConfig = {
  /** Owner's pricing: business analysis + map building start at $300. «от» ("from") is not a placeholder here but the truth: the scope depends on the business */
  price: 'от $300',
  url: '',
};
