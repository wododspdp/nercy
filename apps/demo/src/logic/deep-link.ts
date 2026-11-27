/**
 * THE LINK AS THE ONLY STATE OF THE MAP.
 *
 * From a video a user arrives at a URL like `?pain=chat-leads` — and the map
 * must open with that pain already set, not "here is an empty map, mark it
 * yourself". The reverse must work too: whatever is marked on the map is
 * visible in the address bar, and the link can be copied and sent.
 *
 * 🔴 NO STORAGE. State lives ONLY in the URL. Introduce `localStorage` and the
 * same link starts opening differently for people with different history —
 * while the whole design rests on the link being the same for everyone.
 *
 * 🔴 AN UNKNOWN SLUG DOES NOT CRASH THE PAGE. Links end up in videos and
 * outlive the code: a typo, a rename, an old video — all of that arrives here.
 * An unknown value is silently dropped and the page opens as a regular one.
 */
import { SYMPTOMS } from '../config/symptoms.js';
import { TREE_NODES, TREE_ZONES } from '../config/template-tree.js';

/**
 * A readable comma in the URL.
 *
 * `URLSearchParams` encodes it as `%2C` — formally correct, but people send
 * the link in a messenger and read it by eye, and
 * `?pain=chat-leads%2Cmanual-report` looks like an error. A comma is allowed
 * in a query, so we put it back in the finished string.
 */
function читаемо(qs: string): string {
  return qs.replace(/%2C/gi, SEP);
}

export interface LinkState {
  /** marked pains — in the order they arrived */
  pains: string[];
  /**
   * The whole zone, if `?zone=` arrived AND no pains did.
   *
   * 🔴 PAIN OUTRANKS ZONE. Together they produce a screen that lies four ways:
   * the summary talks about the zone, the map dims everything outside it, the
   * legend under the map names the affected areas (including dimmed ones), and
   * the breakdown on the right counts "6 of 18". The user sees "three areas in
   * sales, all fine" next to "six affected". We show one of the two, and
   * priority goes to what the user followed the video link for.
   */
  zone: string | null;
  /**
   * Language from the URL.
   *
   * 🔴 WITHOUT IT THE LINK OPENS DIFFERENTLY FOR DIFFERENT PEOPLE. Cross-check:
   * the sender chose Georgian and marked two pains, the recipient opened the same
   * URL in a clean context — seven of nine screen fields differed, because the
   * language was stored only in `localStorage`. That is exactly what the file
   * header forbids and the very promise the design exists for.
   */
  lang: string | null;
  /**
   * Selected area from `?node=`.
   *
   * 🔴 "LOOK RIGHT HERE" MUST BE SHAREABLE TOO. Clicking a cell used to highlight
   * the branch, the zone and the legend row while the URL stayed the same — the
   * very frame a user wants to show a colleague could not be sent as a link.
   */
  node: string | null;
  /** source tags: passed on AS IS, we do not interpret them */
  utm: Array<[string, string]>;
  /**
   * ALL OTHER URL parameters, except our `pain`/`zone`.
   *
   * 🔴 THEY MUST NOT BE LOST. Ads bring people in with `gclid`, `fbclid`, `ref` —
   * Google Ads auto-tagging does not ask permission. An earlier version rebuilt
   * the URL from our own keys only, and the very first click on the map erased
   * the attribution: the click was paid for, the source lost.
   */
  extra: Array<[string, string]>;
}

/** List separator in the URL. A comma is readable and needs no encoding. */
const SEP = ',';

function знаетБоль(id: string): boolean {
  return SYMPTOMS.some((s) => s.id === id);
}

function знаетЗону(id: string): boolean {
  return TREE_ZONES.some((z) => z.id === id);
}

function знаетУзел(id: string): boolean {
  return TREE_NODES.some((n) => n.id === id);
}

/**
 * Parses the URL. Input is the query string (`location.search` or a part of it).
 */
export function parseLink(search: string): LinkState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);

  /*
    🔴 KEY CASE DOES NOT MAKE IT FOREIGN. `?zone=sales` was consumed as ours,
    while `?ZONE=ops` stayed "foreign" and lingered in the URL. Our keys are
    recognised case-insensitively and read in canonical form.
  */
  const наш = (key: string): boolean => {
    const k = key.trim().toLowerCase();
    return k === 'pain' || k === 'zone' || k === 'lang' || k === 'node';
  };

  const сырые = (params.get('pain') ?? '')
    .split(SEP)
    .map((x) => x.trim())
    .filter(Boolean);
  const pains: string[] = [];
  for (const id of сырые) {
    // a duplicate in the URL is not "mark twice" but the same single choice
    if (знаетБоль(id) && !pains.includes(id)) pains.push(id);
  }

  const зона = (params.get('zone') ?? '').trim();
  const узел = (params.get('node') ?? '').trim();

  const utm: Array<[string, string]> = [];
  const extra: Array<[string, string]> = [];
  params.forEach((value, key) => {
    if (наш(key)) return;
    if (key.toLowerCase().startsWith('utm_')) utm.push([key, value]);
    extra.push([key, value]);
  });

  const язык = (params.get('lang') ?? '').trim().toLowerCase();

  return {
    pains,
    // pain outranks zone: together they produce a contradictory screen
    zone: pains.length === 0 && знаетЗону(зона) ? зона : null,
    node: знаетУзел(узел) ? узел : null,
    lang: язык === 'en' || язык === 'ka' || язык === 'ru' ? язык : null,
    utm,
    extra,
  };
}

/**
 * Diagnostic URL carrying the selection and the source tags.
 *
 * Pains travel in the same `?pain=` parameter: the slug is the same across all
 * languages and both products, so there is nothing to translate between the
 * landing page and the diagnostic — and nothing to drift apart.
 */
export function buildDiagnostUrl(
  base: string,
  pains: readonly string[],
  /*
    🔴 ALL TAGS TRAVEL, NOT ONLY `utm_*`. `gclid` was carefully preserved on the
    landing page and lost exactly at the transition — the one place where
    conversion is counted. Google Ads auto-tagging sets `gclid`, not `utm_`, and
    without it a paid click loses its source.
  */
  метки: ReadonlyArray<readonly [string, string]> = [],
  lang?: string,
): string {
  /*
    🔴 HTTP(S) ONLY — AND THIS IS NOT PEDANTRY. The URL comes from outside:
    `mountOpsMap` is exposed as a global on the production page. Two distinct
    problems: unparseable garbage makes `new URL` throw and takes the whole map
    render down with it; and `javascript:alert(1)` parses just fine — escaping
    does not help, because the danger is not the attribute but the scheme
    itself: the browser executes it on click. So a foreign scheme is dropped
    entirely, not repaired.

    An empty string on output means "the button has nowhere to lead" — the
    markup does not render such a button at all. A vanished button is noticed
    and fixed; a quietly living `javascript:` is not.
  */
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const годные = pains.filter((id) => знаетБоль(id));
  if (годные.length > 0) url.searchParams.set('pain', годные.join(SEP));
  for (const [k, v] of метки) url.searchParams.set(k, v);
  /*
    🔴 THE LANGUAGE TRAVELS WITH THE USER. Without this a Georgian-speaking
    visitor clicked the button on the Georgian page and landed on the Russian
    diagnostic: the page language is stored in their browser, not in the link,
    and the other side knows nothing about it.
  */
  if (lang) url.searchParams.set('lang', lang);
  return читаемо(url.toString());
}

/**
 * Query string for the page ITSELF: what is marked right now.
 *
 * An empty selection gives an empty string — the URL returns to its clean
 * form instead of accumulating a `?pain=` tail without a value.
 */
export function selfQuery(
  pains: readonly string[],
  zone: string | null,
  extra: ReadonlyArray<readonly [string, string]> = [],
  lang?: string | null,
  node?: string | null,
): string {
  const params = new URLSearchParams();
  const годные = pains.filter((id) => знаетБоль(id));
  if (годные.length > 0) params.set('pain', годные.join(SEP));
  if (годные.length === 0 && zone && знаетЗону(zone)) params.set('zone', zone);
  /*
    🔴 THE LANGUAGE IS IN THE LINK, NOT ONLY IN THE BROWSER. Cross-check: the
    sender chose Georgian, marked two pains and copied the URL — for the
    recipient in a clean context SEVEN of nine screen fields differed, because
    the language was stored only in `localStorage`. That is exactly what this
    file's header forbids and the very promise the link design exists for.
  */
  if (lang && lang !== 'ru') params.set('lang', lang);
  /*
    🔴 THE SELECTED AREA IS STATE TOO. Clicking a cell used to highlight the
    branch, the zone and the legend row while the URL stayed the same — "look at
    this area" could not be shared.
  */
  if (node) params.set('node', node);
  // everything the user arrived with stays with them: ad tags, referral, anything
  for (const [k, v] of extra) params.set(k, v);
  const s = params.toString();
  return s ? `?${читаемо(s)}` : '';
}
