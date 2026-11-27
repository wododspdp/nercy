/**
 * FUNNEL EVENTS — THE ONLY CHANNEL TO THE OUTSIDE.
 *
 * Product decision: we count how many people reached which step, and NOTHING
 * about what they answered. The whole shape of the module follows from that:
 *
 *  - `FunnelEvent` is a CLOSED list of names. `track` has exactly one
 *    parameter and no event properties: there is no way to pass a user's answer
 *    (a tick, turnover, headcount) even by mistake — the compiler rejects a
 *    second argument;
 *  - the event URL is `origin + pathname`. Without `location.search`: it holds
 *    `?pain=…`, the list of ticked troubles. Without `hash` — for the same
 *    reason, pre-emptively;
 *  - the referrer is trimmed to `origin + pathname` (see `scrubReferrer`);
 *  - a disabled config (`config/analytics.ts`, empty by default) is a full
 *    no-op: no call, no request, even if a host page embedding the diagnostic
 *    runs Plausible itself;
 *  - the script failed to load (blocker, network) — no-op, the page works.
 *
 * Each event is sent AT MOST ONCE per page lifetime. The metric is "how many
 * PEOPLE got there", not "how many times a screen was shown": a user who went
 * back to fix a tick and saw the estimate again reached the end once. A repeat
 * view would inflate conversion exactly for the most engaged users.
 */
import { ANALYTICS, analyticsEnabled } from '../config/analytics.js';

/**
 * Event names. 'pdf', 'share', 'offer' are for neighbouring features and are
 * wired up there. The order is the funnel order; names go to Plausible as is.
 *
 * 'received' — the result was opened via a forwarded link. It is an entry, not
 * the end of the path: the recipient did not go through anything, and counting
 * them in 'finish' would yield more finishers than starters.
 */
export const FUNNEL_EVENTS = ['received', 'start', 'finish', 'contact', 'pdf', 'share', 'offer'] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

/** Everything we ever pass to Plausible: the name and a clean URL. No `props`, no `meta`. */
interface PlausibleOptions {
  readonly u: string;
}
type PlausibleFn = (name: string, options: PlausibleOptions) => void;

/** What has already been sent during the page lifetime. */
const sent = new Set<string>();

/** Tests only: a new "page lifetime". */
export function resetTrackForTests(): void {
  sent.clear();
}

/** URL without parameters and anchor. */
export function cleanUrl(loc: Pick<Location, 'origin' | 'pathname'>): string {
  return `${loc.origin}${loc.pathname}`;
}

/**
 * Plausible reads `document.referrer` itself, and it cannot be overridden by a
 * call option. A cross-domain visit arrives already trimmed (Referrer-Policy
 * `strict-origin-when-cross-origin` on neighbours), but when mounted under a
 * path of the same domain (`DEMO_BASE=/diagnost/`) the referrer is the full
 * landing page URL together with ITS `?pain=`. So the referrer is replaced
 * with `origin + pathname`.
 *
 * Returns whether the referrer is clean in the end. If the replacement failed,
 * the event is NOT sent: better to lose one mark in the statistics than to
 * send the user's choice.
 */
export function scrubReferrer(doc: { referrer: string }): boolean {
  const raw = doc.referrer;
  if (!raw || (!raw.includes('?') && !raw.includes('#'))) return true;
  let clean = '';
  try {
    const r = new URL(raw);
    clean = `${r.origin}${r.pathname}`;
  } catch {
    clean = '';
  }
  try {
    Object.defineProperty(doc, 'referrer', { configurable: true, get: () => clean });
  } catch {
    return false;
  }
  return doc.referrer === clean;
}

function send(name: string): void {
  if (!analyticsEnabled(ANALYTICS)) return;
  if (sent.has(name)) return;
  if (typeof window === 'undefined') return;
  const plausible = (window as unknown as { plausible?: unknown }).plausible;
  if (typeof plausible !== 'function') return;
  if (typeof document !== 'undefined' && !scrubReferrer(document)) return;
  sent.add(name);
  try {
    (plausible as PlausibleFn)(name, { u: cleanUrl(window.location) });
  } catch {
    // a failure in a third-party script must not crash the screen with the estimate
  }
}

/**
 * Marks a funnel step. One argument — and that is the lock: an event has no
 * properties. The name is also checked at runtime: a type cast
 * (`as FunnelEvent`) must not turn `track` into a channel for arbitrary strings.
 */
export function track(event: FunnelEvent): void {
  if (!(FUNNEL_EVENTS as readonly string[]).includes(event)) return;
  send(event);
}

/**
 * Pageview. The manual Plausible script does not send it itself (otherwise
 * `location.href` with `?pain=` would go out), so we send it — with the same
 * clean URL.
 */
export function trackPageview(): void {
  send('pageview');
}
