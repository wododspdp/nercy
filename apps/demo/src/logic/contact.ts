/**
 * WHERE THE BUTTON UNDER THE ESTIMATE LEADS.
 *
 * There are two channels and they carry DIFFERENT things. The messenger gets a
 * first message with the numbers — the user sees it in the input field and can
 * erase it. The page URL gets nothing from the estimate: a GET string lands in
 * someone else's logs silently, while the first screen promises "nothing is
 * sent". Details are at `buildCtaTarget`.
 *
 * 🔴 The earlier button was the worst defect of the page: it led to an
 * unrelated English-language SaaS site with no mention of "process", no form
 * and no input fields. A user who had read the estimate to the end was
 * guaranteed to get lost, and that single URL devalued all the other work.
 *
 * The logic is kept out of the component ON PURPOSE: living in markup, nobody
 * would test it — just as the choice of first steps used to go untested. Here
 * it is covered by a lock (`contact.test.ts`), including the mutations "stop
 * encoding the text" and "show the button with an empty contact".
 */
import { COPY } from '../config/copy.js';
import { consistencyOf, type Estimate, type ScaleAnswers } from './estimate.js';
import { formatMoney } from './format.js';
import { showsGap } from './scale-answers.js';
import { verdictHours, verdictMoney } from './verdict-money.js';

/** How many symptoms go into the first message: a list, not a wall of text. */
export const CONTACT_SYMPTOMS_LIMIT = 5;

/**
 * `null` — the contact is not configured. Then there is no button at all: a
 * link to nowhere is worse than no link, because it looks functional.
 */
/**
 * `rawHandle` is a substitution point for tests, like `lookup` in `estimate()`.
 * The production contact is empty for now, and without the parameter the lock
 * on text encoding would have nothing to check: it would always take the
 * "no button" branch.
 */
export function buildContactHref(
  est: Estimate,
  scale: ScaleAnswers,
  rawHandle: string = COPY.cta.telegram,
  received = false,
): string | null {
  const handle = rawHandle.trim().replace(/^@/, '');
  if (handle === '') return null;

  const text = buildContactMessage(est, scale, received);
  return `https://t.me/${encodeURIComponent(handle)}?text=${encodeURIComponent(text)}`;
}

/**
 * THE FIRST MESSAGE IS BUILT BY ONE FUNCTION, NOT REWRITTEN IN EVERY CHANNEL:
 * two renderings of one estimate are two different conversations, and the
 * second is always poorer.
 *
 * ⚠ Today there is exactly one channel — the messenger — and while
 * `COPY.cta.telegram` is empty this text is built for no one. It stays not
 * "for the future" but because the handle is filled in via config, and the
 * text comes alive the same day.
 */
export function buildContactMessage(est: Estimate, scale: ScaleAnswers, received = false): string {
  // same route as the screen header: "up to $200", not "$0–200" — both there and here
  const сумма = verdictMoney(est);

  // only COUNTED lines go into the message, in the same order as on screen
  const симптомы = est.lines
    .filter((l) => !l.absorbed)
    .slice(0, CONTACT_SYMPTOMS_LIMIT)
    .map((l) => l.title);

  // the gap "leads do not pay for the team" travels with the estimate: otherwise
  // the team gets odd numbers without the explanation the user saw on screen.
  // The "show or not" decision is the same as on screen (`showsGap`): not for a solo owner
  const c = consistencyOf(scale);
  const разрыв = !showsGap(scale) ? '' : COPY.result.gapContact(formatMoney(c.profitHigh, scale.currency), formatMoney(c.payroll, scale.currency));
  // hours take the same route as in the verdict: not on screen — not in the message;
  // the link recipient writes "looked at it" on their own behalf, not "completed it"
  return COPY.cta.telegramText(сумма, verdictHours(est), симптомы, scale.employees, received) + разрыв;
}

/** Where the button under the estimate leads and what it says. */
export interface CtaTarget {
  kind: 'telegram' | 'site';
  href: string;
  label: string;
}

/**
 * WHERE TO SEND A USER WHO HAS READ THE ESTIMATE.
 *
 * Channel order is a product decision: the messenger comes first when set (the
 * conversation is shorter there), otherwise the team page with a form. `null`
 * remains only when NO address is set at all: a fake button is worse than no
 * button — that is the very defect the earlier URL was removed for.
 *
 * 🔴 THE ESTIMATE IS NOT PUT INTO THE URL. It was tempting: the user spent
 * twenty minutes on their numbers, and landing them on an empty form makes them
 * retell everything. But the first screen promises "nothing is sent or stored —
 * your browser does the math", while a GET URL with the loss sum, the problem
 * list and the headcount lands in Cloudflare and origin logs the moment it is
 * opened — silently, with no chance to notice. In the messenger the user at
 * least reads the same text in the input field and can erase it.
 *
 * On top of that, the page does not read the parameter anyway: the cost was
 * real and the benefit zero. This may come back if and only if the page learns
 * to prefill the text AND the first-screen promise is rewritten.
 *
 * The `#contact` tail must survive adding parameters: `?a=b` after the anchor
 * is read as part of the anchor, and the form is not found. So the URL is
 * built with `URL`, not by string concatenation.
 *
 * A broken URL does not crash the screen: `new URL` throws on a string without
 * a scheme, and this call lives inside the result screen's `useMemo` with no
 * error boundary — the user would see a blank page instead of the estimate.
 * Same contract as its neighbour: if the URL cannot be built, there is no button.
 */
export function buildCtaTarget(
  est: Estimate,
  scale: ScaleAnswers,
  rawHandle: string = COPY.cta.telegram,
  rawSite: string = COPY.cta.siteUrl,
  received = false,
): CtaTarget | null {
  const telegram = buildContactHref(est, scale, rawHandle, received);
  if (telegram !== null) return { kind: 'telegram', href: telegram, label: COPY.cta.button };

  const site = rawSite.trim();
  if (site === '') return null;

  let url: URL;
  try {
    url = new URL(site);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.searchParams.set('from', 'diagnost');
  return { kind: 'site', href: url.toString(), label: COPY.cta.siteButton };
}

/**
 * ADDRESS FOR PAPER — from the same target as the button, not from a second config.
 *
 * There is no button in print (print hides everything clickable), and a sheet
 * forwarded to a partner must itself say where to go. The address is read by
 * eye and retyped by hand, so it is short:
 *  - messenger — `t.me/handle`, WITHOUT the message text: the loss sum and the
 *    problem list in an address line on paper is the estimate printed twice
 *    and an unreadable `%D0%9F…` wall;
 *  - page — host, path and anchor, without `?from=diagnost`: the source tag is
 *    for a click-through, not for someone typing the address by hand.
 */
export function ctaAddress(target: CtaTarget): string {
  const url = new URL(target.href);
  return `${url.host}${url.pathname}${url.hash}`;
}
