/**
 * RESULT LINK: "forward it to a partner and they see the same number".
 *
 * People want to forward the result to a director or a partner. Before this,
 * only the ticks (`?pain=`) were written to the URL, and the recipient opened
 * an empty scale — i.e. saw a DIFFERENT number or none at all.
 *
 * 🔴 ONLY CHOICES GO INTO THE URL. Preset ids, the currency code and the
 * letter of a refinement option — no sums, no percentages, no text. The
 * recipient recomputes the number in their own browser with the same code; the
 * link carries "what was pressed", not "what came out". The lock
 * `result-link.test.ts` checks this over the whole grid: our part of the URL
 * has not a single digit or currency symbol.
 *
 * 🔴 EVERYTHING LIVES IN THE FRAGMENT (`#...`), NOT IN THE QUERY — TICKS TOO.
 * The browser never sends the fragment to the server: it appears neither in
 * Cloudflare and origin logs nor in the Referer header. The first screen
 * promises "nothing is sent", and `contact.ts` has already dropped GET
 * parameters with the estimate precisely because of logs.
 *
 * There used to be a hole in this promise: the ticks lived in `?pain=`, and
 * every opening of a forwarded link and every F5 put the user's LIST OF
 * TROUBLES into server logs. Now the ticks are written to the fragment
 * (`#pain=a,b&employees=...`).
 *
 * `?pain=` is a contract with the landing page and videos (`deep-link.ts`): we
 * still READ it (entry from the landing page arrives this way) but do not
 * write it — the very first URL write (`locationFor`) moves the ticks to the
 * fragment and removes `pain` from the query in any case. The first request
 * from the landing page does reach the server — that is the price of the
 * contract; F5 and a forwarded link no longer do.
 *
 * 🔴 FOREIGN AND BROKEN VALUES ARE SILENTLY DROPPED. A link lives in a
 * messenger longer than the code: a renamed preset, a typo, a truncated tail —
 * all of that arrives here. A broken value yields the default preset and does
 * not open the result screen right away: showing "your" estimate on answers we
 * substituted would be a forgery.
 */
import { CURRENCIES, REFINE_OPTIONS } from '../config/estimates.js';
import { SCALE_DEFAULTS, SCALE_QUESTIONS, type ScaleQuestion } from '../config/scale.js';
import { mappingFor } from '../config/symptom-to-node.js';
import type { Refinement, Refinements } from './estimate.js';
import { parseLink } from './deep-link.js';
import type { PresetChoice } from './scale-answers.js';

type QuestionId = ScaleQuestion['id'];

/** Key of the ticks — the same as in the landing page query: one slug for both URLs. */
const PAIN_KEY = 'pain';
/** Currency key in the fragment. Question keys are their `id` from the config. */
const CUR_KEY = 'cur';
/** Refinements key: `ref=chat-leads.b,manual-report.a`. */
const REF_KEY = 'ref';
const LIST_SEP = ',';
const PAIR_SEP = '.';

/**
 * A refinement option is encoded as a LETTER, not a number: `b`, not `0.07`.
 * This way no digit gets into the URL, and the "no money in the link" lock
 * stays simple and strict — any digit in our part of the URL is already a defect.
 */
const LETTERS = 'abcdefghij';

/** All keys this module treats as its own in the fragment. */
function ourKeys(): string[] {
  return [PAIN_KEY, ...SCALE_QUESTIONS.map((q) => q.id as string), CUR_KEY, REF_KEY];
}

/**
 * Refinement options for a symptom — IN THE SAME ORDER AND SHAPE as offered by
 * `Breakdown`: `{ share }`, `{ hoursPerWeek }`, `{ timesPerYear }`. Otherwise
 * a restored option would not be highlighted as a button even though the
 * number is computed.
 */
export function refineChoices(symptomId: string): Refinement[] {
  const mapping = mappingFor(symptomId);
  if (!mapping) return [];
  if (mapping.channel === 'leak') return REFINE_OPTIONS.leak.map((share) => ({ share }));
  if (mapping.channel === 'time') return REFINE_OPTIONS.time.map((hoursPerWeek) => ({ hoursPerWeek }));
  return REFINE_OPTIONS.riskPerYear.map((timesPerYear) => ({ timesPerYear }));
}

function sameRefinement(a: Refinement, b: Refinement): boolean {
  return a.share === b.share && a.hoursPerWeek === b.hoursPerWeek && a.timesPerYear === b.timesPerYear;
}

export interface ResultLink {
  /** scale choice: valid ids that arrived, the rest are default presets */
  choice: PresetChoice;
  /** which questions arrived in the link with a valid answer */
  given: ReadonlySet<QuestionId>;
  /** currency code, if a known one arrived; otherwise `null` */
  currency: string | null;
  refinements: Refinements;
  /** all questions and the currency arrived valid — the result can be opened right away */
  complete: boolean;
}

function hashParams(hash: string): URLSearchParams {
  return new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
}

/** Value of the first key, case-insensitively (`null` — no such key at all). */
function getIgnoringCase(params: URLSearchParams, key: string): string | null {
  let found: string | null = null;
  params.forEach((v, k) => {
    if (found === null && k.trim().toLowerCase() === key) found = v.trim();
  });
  return found;
}

/** Known slugs only, without duplicates — via the same `parseLink` as the landing page. */
function knownPains(raw: string): string[] {
  return parseLink(new URLSearchParams({ pain: raw }).toString()).pains;
}

/**
 * Ticks from the fragment. `null` — there is no `pain` key in the fragment
 * (then the landing page's `?pain=` applies). Parsing and dropping of foreign
 * slugs use the same `parseLink`, so that two URLs do not have two rules.
 */
export function painsFromHash(hash: string): string[] | null {
  const raw = getIgnoringCase(hashParams(hash), PAIN_KEY);
  return raw === null ? null : knownPains(raw);
}

/**
 * Parses the fragment. `pains` are the already parsed ticks: a refinement
 * without its tick does not affect the estimate, so there is no point carrying
 * it further.
 */
export function parseResultHash(hash: string, pains: readonly string[]): ResultLink {
  const params = hashParams(hash);
  // key case does not make it foreign (the same lesson as in `deep-link.ts`)
  const get = (key: string): string => getIgnoringCase(params, key) ?? '';

  const choice: PresetChoice = { ...SCALE_DEFAULTS };
  const given = new Set<QuestionId>();
  for (const q of SCALE_QUESTIONS) {
    const raw = get(q.id).toLowerCase();
    if (q.presets.some((p) => p.id === raw)) {
      choice[q.id] = raw;
      given.add(q.id);
    }
  }

  const code = get(CUR_KEY).toUpperCase();
  const currency = CURRENCIES.some((c) => c.code === code) ? code : null;

  const refinements: Record<string, Refinement> = {};
  for (const item of get(REF_KEY).split(LIST_SEP)) {
    const cut = item.lastIndexOf(PAIR_SEP);
    if (cut <= 0) continue;
    const id = item.slice(0, cut).trim();
    const letter = item.slice(cut + 1).trim().toLowerCase();
    if (!pains.includes(id) || letter.length !== 1) continue;
    const option = refineChoices(id)[LETTERS.indexOf(letter)];
    if (option && !(id in refinements)) refinements[id] = option;
  }

  return {
    choice,
    given,
    currency,
    refinements,
    complete: given.size === SCALE_QUESTIONS.length && currency !== null,
  };
}

/**
 * Our part of the fragment: `employees=small&leads=some&check=m&margin=mid&cur=USD&ref=...`.
 * Without `#`. Refinements — only for ticked items and only from known
 * options; nothing else gets into the link.
 */
export function resultFragment(
  choice: PresetChoice,
  currencyCode: string,
  refinements: Refinements,
  pains: readonly string[],
): string {
  const params = new URLSearchParams();
  for (const q of SCALE_QUESTIONS) {
    const id = choice[q.id];
    if (q.presets.some((p) => p.id === id)) params.set(q.id, id);
  }
  if (CURRENCIES.some((c) => c.code === currencyCode)) params.set(CUR_KEY, currencyCode);

  const refs: string[] = [];
  for (const id of pains) {
    const r = refinements[id];
    if (!r) continue;
    const index = refineChoices(id).findIndex((o) => sameRefinement(o, r));
    if (index >= 0 && index < LETTERS.length) refs.push(`${id}${PAIR_SEP}${LETTERS[index]}`);
  }
  if (refs.length > 0) params.set(REF_KEY, refs.join(LIST_SEP));

  // a comma is readable in a messenger and allowed in a fragment — as in `deep-link.ts`
  return params.toString().replace(/%2C/gi, LIST_SEP);
}

/**
 * New URL fragment: foreign pairs are kept, ours are replaced with `ours`
 * (or removed if `ours === null`). Returns `''` or a string with `#`.
 *
 * 🔴 OUR KEY IS RECOGNISED IN ANY CASE AND REMOVED ENTIRELY. The parser
 * (`parseResultHash`) reads keys case-insensitively and takes the FIRST one:
 * leave `Employees=xl` here as "foreign" and it will sit before our fresh pair
 * and silently win after the very first edit, i.e. the recipient opens the old
 * answer. We normalise rather than keep: everything the parser would treat as
 * ours is removed, and the fragment holds one pair of ours per key.
 */
export function mergeHash(currentHash: string, ours: string | null): string {
  const mine = new Set(ourKeys());
  const foreign: string[] = [];
  const raw = currentHash.startsWith('#') ? currentHash.slice(1) : currentHash;
  for (const part of raw.split('&')) {
    if (!part) continue;
    const rawKey = part.split('=')[0]!.replace(/\+/g, ' ');
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey);
    } catch {
      // a broken `%` in a foreign tail is not our key and no reason to crash the screen
    }
    if (!mine.has(key.trim().toLowerCase())) foreign.push(part);
  }
  const all = [...foreign, ...(ours ? [ours] : [])].join('&');
  return all ? `#${all}` : '';
}

/** Keeps the comma in the URL readable, as in `deep-link.ts`. */
export function readableQuery(qs: string): string {
  return qs.replace(/%2C/gi, LIST_SEP);
}

/**
 * WHERE A PAGE OPENED VIA A LINK STARTS. A pure function: `Diagnostic` only
 * distributes its answer across states, and the lock tests it directly.
 */
export interface StartState {
  pains: string[];
  choice: PresetChoice;
  /** questions whose answer arrived in the link — treated as answered */
  touched: Set<QuestionId>;
  currency: string;
  refinements: Refinements;
  /** a complete valid set + at least one tick: go straight to the result screen */
  openResult: boolean;
}

export function startFromLocation(search: string, hash: string, fallbackCurrency: string): StartState {
  // the fragment is written by the page itself — it takes precedence; `?pain=` is the entry from the landing page
  const pains = painsFromHash(hash) ?? parseLink(search).pains;
  const link = parseResultHash(hash, pains);
  return {
    pains,
    choice: link.choice,
    touched: new Set(link.given),
    currency: link.currency ?? fallbackCurrency,
    refinements: link.refinements,
    // without ticks the result screen has nothing to show — the first screen is more honest
    openResult: link.complete && pains.length > 0,
  };
}

export interface LocationParts {
  pathname: string;
  search: string;
  hash: string;
}

/**
 * 🔴 LEADING SLASHES ARE COLLAPSED INTO ONE. Consider `https://host//evil.example/x`:
 * `pathname` there is `//evil.example/x`, and the URL without a query went into
 * `replaceState` as is — but a browser reads `//evil.example/...` as ANOTHER
 * DOMAIN. `replaceState` to a foreign origin throws SecurityError, React
 * crashes entirely, `#root` is empty: a white screen from one extra slash in
 * the link. A browser treats a backslash in an http(s) path as a forward
 * slash — it is collapsed too.
 */
export function safePathname(pathname: string): string {
  return `/${pathname.replace(/^[/\\]+/, '')}`;
}

/**
 * URL for `replaceState`. Ticks and choices go into the fragment; `pain` is
 * removed from the query (in any case); foreign query and fragment parameters
 * stay as they were. Scale choices are written ONLY when `withResult`: a link
 * copied from the first screen must not open for the recipient a result on
 * default presets nobody chose.
 */
export function locationFor(
  loc: LocationParts,
  state: {
    pains: readonly string[];
    choice: PresetChoice;
    currency: string;
    refinements: Refinements;
    withResult: boolean;
  },
): string {
  const params = new URLSearchParams(loc.search.startsWith('?') ? loc.search.slice(1) : loc.search);
  // `?pain=` is only read (entry from the landing page); after reading it is gone from the URL
  for (const key of [...params.keys()]) {
    if (key.trim().toLowerCase() === PAIN_KEY) params.delete(key);
  }
  const q = readableQuery(params.toString());

  const ours: string[] = [];
  const pains = knownPains(state.pains.join(LIST_SEP));
  if (pains.length > 0) ours.push(`${PAIN_KEY}=${pains.join(LIST_SEP)}`);
  if (state.withResult) {
    const frag = resultFragment(state.choice, state.currency, state.refinements, pains);
    if (frag) ours.push(frag);
  }
  const hash = mergeHash(loc.hash, ours.length > 0 ? ours.join('&') : null);
  // the path is always written, already collapsed (see `safePathname`)
  return safePathname(loc.pathname) + (q ? `?${q}` : '') + hash;
}
