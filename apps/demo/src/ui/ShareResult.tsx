/**
 * "FORWARD THE RESULT" BUTTON.
 *
 * 🔴 WE SEND NOTHING. The button either opens the system "Share" sheet
 * (`navigator.share`) — and the person then chooses whom to send it to and
 * how — or puts the link on the clipboard. The button never touches the
 * network.
 *
 * Built in three layers so that tests can see each decision without a DOM:
 *  - `pickShareChannel` — a pure function: which channel is available;
 *  - `shareLink` — runs the chosen channel and reports the outcome;
 *  - `ShareResultView` — HOOK-FREE markup (modelled on `GapFinding`); the test
 *    calls it as a function and checks that the button is wired to `onShare`.
 * `ShareResult` is a thin wrapper holding the status.
 */
import { useState } from 'react';
import { COPY } from '../config/copy.js';
import { track } from '../logic/track.js';

export type ShareChannel = 'share' | 'clipboard' | 'manual';
export type ShareStatus = 'idle' | 'shared' | 'copied' | 'manual';

/** What we need from `navigator` — in a shape a test can replace entirely. */
export interface ShareNavigator {
  share?: (data: { title?: string; text?: string; url?: string }) => Promise<void>;
  clipboard?: { writeText?: (text: string) => Promise<void> };
}

export function pickShareChannel(nav: ShareNavigator | undefined): ShareChannel {
  if (nav && typeof nav.share === 'function') return 'share';
  if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') return 'clipboard';
  return 'manual';
}

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

async function copy(url: string, nav: ShareNavigator | undefined): Promise<ShareStatus> {
  const write = nav?.clipboard?.writeText;
  if (typeof write !== 'function') return 'manual';
  try {
    await write.call(nav!.clipboard, url);
    return 'copied';
  } catch {
    // clipboard unavailable (not https, browser denial) — show the link for manual copying
    return 'manual';
  }
}

/**
 * Runs the channel. The person dismissing the "Share" sheet (AbortError) is
 * their decision, not a failure: we copy nothing and show nothing. Any other
 * `share` rejection (no user gesture, policy denial) falls back to the
 * clipboard.
 */
export async function shareLink(url: string, nav: ShareNavigator | undefined): Promise<ShareStatus> {
  const channel = pickShareChannel(nav);
  if (channel === 'share') {
    try {
      await nav!.share!.call(nav, { title: COPY.share.shareTitle, text: COPY.share.shareText, url });
      return 'shared';
    } catch (err) {
      if (isAbort(err)) return 'idle';
      return copy(url, nav);
    }
  }
  if (channel === 'clipboard') return copy(url, nav);
  return 'manual';
}

export interface ShareResultViewProps {
  status: ShareStatus;
  /** the link to show for manual copying in the `manual` status */
  url: string;
  onShare: () => void;
}

export function ShareResultView({ status, url, onShare }: ShareResultViewProps): JSX.Element {
  return (
    /* 🔴 NO VISIBLE HEADING: "Forward the result" above a "Forward the result"
       button says the same thing twice. The block name still reaches screen
       readers via aria-label. Sits in the same row as PDF and is removed
       entirely in print (`no-print`). */
    <section className="share no-print" aria-label={COPY.share.title}>
      <button type="button" className="opt" onClick={onShare}>
        {COPY.share.button}
      </button>
      <p className="note muted">{COPY.share.hint}</p>
      {/* the confirmation must be seen and heard: without it the button "does nothing" */}
      <p className="note share-status" role="status" aria-live="polite">
        {status === 'copied' && COPY.share.copied}
        {status === 'manual' && (
          <>
            {COPY.share.manual}{' '}
            <input
              className="share-url"
              readOnly
              value={url} aria-label={COPY.share.title} onFocus={(e) => e.currentTarget.select()} />
          </>
        )}
      </p>
    </section>
  );
}

export function ShareResult(): JSX.Element {
  const [status, setStatus] = useState<ShareStatus>('idle');
  const [url, setUrl] = useState('');
  const onShare = (): void => {
    if (typeof window === 'undefined') return;
    track('share');
    // the URL is read AT CLICK TIME: `Diagnostic` keeps it up to date.
    // 🔴 IN FULL, INCLUDING `#`: the fragment holds the whole estimate — checkboxes,
    // scale, currency, refinements. `origin + pathname + search` would forward an
    // empty page (locked by `share-wiring.test.ts`).
    const href = window.location.href;
    setUrl(href);
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as unknown as ShareNavigator);
    void shareLink(href, nav).then(setStatus);
  };
  return <ShareResultView status={status} url={url} onShare={onShare} />;
}
