/**
 * DOWNLOADING AN EXPORT AS A FILE.
 *
 * Why a separate module. The export used to be available ONLY through a text
 * field and the clipboard (`navigator.clipboard`), and that ran into the
 * project's own measurement: a breakdown file for 20 stations × 8 classes at
 * R=50 is 3.2 million lines and 126 MB. Putting that into a textarea hangs the
 * tab, and the `catch` around the clipboard then reports a FALSE cause
 * "clipboard unavailable". A file solves both: the content does not go through the DOM.
 *
 * It is also the foundation of the exchange with GPI: its import accepts a
 * file (`<input type="file" accept=".json">`), not pasted text.
 *
 * This is the PURE part (name and type), which can be locked by a test. The
 * saving itself is three lines of browser API in `triggerDownload`.
 */

/** Content type by the file name extension. */
export function mimeOf(name: string): string {
  /*
   * The LAST dot, not the first: the file "модель.v2.json" has the extension
   * `json`, and with `indexOf` it would go out as `text/plain` — GPI would not
   * accept such a file. The mutation `lastIndexOf → indexOf` survived the first
   * version of the test: all names in the scene had ONE dot.
   */
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (ext === 'json') return 'application/json;charset=utf-8';
  if (ext === 'csv') return 'text/csv;charset=utf-8';
  if (ext === 'md') return 'text/markdown;charset=utf-8';
  return 'text/plain;charset=utf-8';
}

/**
 * A safe file name.
 *
 * Names come from data (network ids, breakdown names), which may contain
 * slashes, colons and Cyrillic. A slash in a name is not "ugly" but a PATH: the
 * browser would silently put the file elsewhere or reject the save. Cyrillic is
 * left alone: users' node names are often Russian, and transliteration would
 * make the file unreadable.
 */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return cleaned === '' ? 'export.txt' : cleaned;
}

/**
 * The saving environment. It exists for the sake of the TEST: handing out the
 * file is the only place in the module that a pure function cannot check, and
 * it used to be uncovered. The three replaceable operations are exactly those
 * whose order decides whether the file arrives.
 */
export interface DownloadEnv {
  createUrl: (blob: Blob) => string;
  revokeUrl: (url: string) => void;
  createLink: () => HTMLAnchorElement;
  attach: (a: HTMLAnchorElement) => void;
  /** defer revoking the URL; in the browser — a macrotask, in a test — immediately */
  defer: (fn: () => void) => void;
}

/**
 * How long to wait before revoking the URL.
 *
 * 🔴 NOT "THE NEXT TICK". The first version revoked via `setTimeout(fn, 0)`,
 * but that was measured in Chromium, and Chromium forgives even a synchronous
 * revoke — so the measurement could not tell fixed code from broken code. The
 * engines the fix was made for start downloading later, and the ecosystem
 * reference (FileSaver.js) keeps the URL for 40 seconds for exactly this
 * reason. The price: the blob lives just as long, and the project knows
 * exports of 126 MB — keeping it longer is not acceptable, revoking earlier is risky.
 */
export const REVOKE_DELAY_MS = 40_000;

/**
 * The default environment — what runs for a real user. It is EXPORTED for the
 * sake of the test: while it was private, all tests passed their own `env`, and
 * the mutation "revoke synchronously" — exactly the defect the fix addressed —
 * slipped past a green suite.
 */
export function browserEnv(): DownloadEnv {
  return {
    createUrl: (blob) => URL.createObjectURL(blob),
    revokeUrl: (url) => URL.revokeObjectURL(url),
    createLink: () => document.createElement('a'),
    attach: (a) => document.body.appendChild(a),
    defer: (fn) => setTimeout(fn, REVOKE_DELAY_MS),
  };
}

/**
 * Save text as a file. Returns the name it was saved under, so that the
 * caller can show it to the user instead of guessing.
 *
 * 🔴 REVOKE THE URL AFTER THE CLICK AND NOT IN THE SAME TICK. The spec nowhere
 * allows revoking an objectURL right after `click()`: at that moment the
 * download is only queued. Chromium forgives it (measured: the file arrives
 * anyway), other engines do not, and the symptom would be "the button clicks,
 * no file", without a single console error. Revoking is mandatory: without it
 * the Blob lives until the tab is reloaded, and files can be as large as 126 MB.
 */
export function triggerDownload(name: string, content: string, env: DownloadEnv = browserEnv()): string {
  const fileName = safeFileName(name);
  const blob = new Blob([content], { type: mimeOf(fileName) });
  const url = env.createUrl(blob);
  try {
    const a = env.createLink();
    a.href = url;
    a.download = fileName;
    env.attach(a);
    a.click();
    a.remove();
  } finally {
    // the revoke is scheduled even if something threw along the way: otherwise a
    // 126 MB blob stays in the tab's memory until reload, and the comment above
    // promises the opposite
    env.defer(() => env.revokeUrl(url));
  }
  return fileName;
}
