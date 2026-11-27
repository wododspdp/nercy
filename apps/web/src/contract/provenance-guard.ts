/**
 * END-TO-END PROVENANCE GUARD FOR OUTPUT NUMBERS.
 *
 * The rule: every number in the output of an `ops …` command has an interval or a legitimate reason to be a point (an exact number from data,
 * a counter, an echo of the input) — and a source. Earlier the rule was held by review; here is a machine check of the envelope:
 *
 *   1. `numericLeaves(doc)` — all numbers of the envelope with a path (array indices → `[]`, dictionary keys → `*`);
 *   2. `autoCover` — provenance forms that ALREADY exist in outputs (no new one is introduced, they are recognised):
 *        · a neighbour `<key>Ci` / `<key>CI` / `<key>Lo`+`<key>Hi` / `<key>Half` of the number `<key>`;
 *        · an object `{value|mean|perWeek|…, lo, hi}` or `{…, ci}` — a value number with an interval next to it;
 *        · interval edges: `lo`/`hi`/… inside a `ci`-like object or an object with a value;
 *        · the canonical form `provNum` (contract/output.schema.json `$defs/provNum`): `{value, ci | point, source}`;
 *   3. the whitelist (`provenance-whitelist.ts`) — legitimate points with a reason on EVERY row and known gaps
 *      (`kind: 'gap'`) with a backlog id. A number covered by neither a form nor the list fails the guard.
 *
 * What the guard does NOT prove: that the interval is RIGHT (only that it exists), that the source is named correctly, that a neighbouring `ci`
 * relates to this number by meaning (it is recognised by name). Text (Markdown/HTML pages, report lines) is not parsed —
 * numbers inside strings are outside the guard.
 */

/** "value" keys: in an object with `lo`/`hi` or `ci` this number is the estimated one */
export const VALUE_KEYS: ReadonlySet<string> = new Set(['value', 'mean', 'perWeek', 'est', 'estimate', 'point', 'median', 'delta', 'diff', 'p50', 'p95', 'share', 'rate', 'total', 'model', 'forecast']);
/** interval edges */
export const EDGE_KEYS: ReadonlySet<string> = new Set(['lo', 'hi', 'low', 'high', 'lower', 'upper', 'ciLo', 'ciHi']);
/** the spread next to a value (SD over replications / standard error) — the "value ± spread" form */
export const SPREAD_KEYS: ReadonlySet<string> = new Set(['sd', 'se']);
/** an interval object by key name */
const CI_CONTAINER = /^(ci|CI|interval|pred|range|band|noise)$|Ci$|CI$|Interval$|Range$/;
/** reasons for a legitimate point in the canonical form `provNum.point` */
export const POINT_REASONS = ['exact', 'count', 'input', 'definition'] as const;
/** source kinds in the canonical form `provNum.source.kind` */
export const SOURCE_KINDS = ['measured', 'journal', 'assumption', 'computed', 'input'] as const;

export interface NumLeaf {
  /** the normalised path: `.result.perStation[].wq` */
  path: string;
  value: number;
  /** the key of the number (for `[]` — the array key) */
  key: string;
  /** the object holding the number (for an array element — undefined) */
  parent: Record<string, unknown> | undefined;
  /** the key under which `parent` lies (for the "edge inside ci" rule) */
  parentKey: string | undefined;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number';

/**
 * A dictionary key (an id of a step, person, parameter, metric) → `*`. The envelope's own fields are Latin camelCase
 * (`leadP95`, `perStation`); everything else (Cyrillic, dots, colons, `_`, `-`, leading digits, `@`) is a dictionary.
 * Dictionaries with camelCase keys (step id `reg`) are listed in `MAP_CONTAINERS`.
 */
export const MAP_CONTAINERS: ReadonlySet<string> = new Set(['byStation', 'byPerson', 'byStep', 'byParam', 'byMetric', 'byKind', 'byTag', 'byCls', 'perParam', 'metrics', 'labels', 'people', 'display']);
const FIELD = /^[a-z][A-Za-z0-9]*$/;
/** envelope fields that are not camelCase: R (replications) */
const FIELD_EXTRA: ReadonlySet<string> = new Set(['R']);
/** `parentKey` — the key of the parent object; for array elements it has `[]` (an array element is never a dictionary) */
export function normKey(key: string, parentKey: string | undefined): string {
  if (parentKey !== undefined && MAP_CONTAINERS.has(parentKey)) return '*';
  if (/^v\d+$/.test(key)) return '*'; // ids of compare variants (v0, v1, …)
  return FIELD.test(key) || FIELD_EXTRA.has(key) ? key : '*';
}

export function numericLeaves(doc: unknown): NumLeaf[] {
  const out: NumLeaf[] = [];
  const walk = (x: unknown, path: string, key: string, parent: Record<string, unknown> | undefined, parentKey: string | undefined): void => {
    if (isNum(x)) { out.push({ path, value: x, key, parent, parentKey }); return; }
    if (Array.isArray(x)) { for (const v of x) walk(v, `${path}[]`, key, undefined, `${key}[]`); return; }
    if (isObj(x)) for (const [k, v] of Object.entries(x)) walk(v, `${path}.${normKey(k, key)}`, k, x, key);
  };
  walk(doc, '', '', undefined, undefined);
  return out;
}

const hasInterval = (o: unknown): boolean => o === null /* the CI is declared unknown (replications < 2) — an honest form */
  || (isObj(o) && isNum(o['lo']) && isNum(o['hi']))
  || (isObj(o) && (o['lo'] === null || o['hi'] === null) && 'lo' in o && 'hi' in o)
  || (Array.isArray(o) && o.length === 2 && o.every(isNum));

/** What covers a number by output forms; null — not covered. */
export function autoCover(l: NumLeaf): string | null {
  const p = l.parent;
  if (p === undefined) return null;
  const k = l.key;
  // the canonical provNum form
  if (k === 'value' && isObj(p['source']) && typeof (p['source'] as Record<string, unknown>)['kind'] === 'string' && ('ci' in p ? hasInterval(p['ci']) : typeof p['point'] === 'string')) return 'provNum';
  // a neighbouring interval by name
  for (const s of ['Ci', 'CI', 'Interval', 'Range']) if (`${k}${s}` in p && hasInterval(p[`${k}${s}`])) return `сосед ${k}${s}`;
  if (isNum(p[`${k}Lo`]) && isNum(p[`${k}Hi`])) return `сосед ${k}Lo/${k}Hi`;
  if (isNum(p[`${k}Half`]) || isNum(p[`${k}HalfWidth`])) return `сосед ${k}Half`;
  if (isNum(p[`${k}Se`]) || isNum(p[`${k}Sd`])) return `сосед ${k}Se`;
  // value ± spread over replications ({mean, sd} / {mean, se}); the spread itself is a measure of uncertainty
  // (in a description of a run distribution — `hist` next to it — sd is about the spread of items, not the precision of the mean: not a form)
  const spreadObj = !('hist' in p) && isNum(p['mean']) && [...SPREAD_KEYS].some((x) => isNum(p[x]));
  if (k === 'mean' && spreadObj) return 'значение ± разброс';
  if (SPREAD_KEYS.has(k) && spreadObj) return 'разброс значения';
  if (/(Se|Sd)$/.test(k) && isNum(p[k.slice(0, -2)])) return 'разброс значения';
  // edges
  if (EDGE_KEYS.has(k) && l.parentKey !== undefined && CI_CONTAINER.test(l.parentKey)) return 'край интервала';
  const objHasLoHi = (isNum(p['lo']) && isNum(p['hi'])) || (isNum(p['ciLo']) && isNum(p['ciHi']));
  if (EDGE_KEYS.has(k) && objHasLoHi && Object.keys(p).some((x) => VALUE_KEYS.has(x) && isNum(p[x]))) return 'край интервала';
  // ciLo/ciHi — the CI of the difference (`diff`) in a comparison row; the other numbers of the row are NOT covered by them
  if (k === 'diff' && isNum(p['ciLo']) && isNum(p['ciHi'])) return 'значение с интервалом';
  // a value with an interval next to it
  if (VALUE_KEYS.has(k) && k !== 'diff' && ((isNum(p['lo']) && isNum(p['hi'])) || ('ci' in p && hasInterval(p['ci'])))) return 'значение с интервалом';
  // value + `noise` {lo, hi} — 95 % over replications; null (replications < 2) — not a form
  if (VALUE_KEYS.has(k) && k !== 'diff' && isObj(p['noise']) && isNum((p['noise'] as Record<string, unknown>)['lo']) && isNum((p['noise'] as Record<string, unknown>)['hi'])) return 'значение с интервалом (noise)';
  return null;
}

/* ── whitelist ───────────────────────────────────────────────────────── */

export type WhyKind =
  /** an exact number from data (a row count, a sum over the journal) — no interval needed */
  | 'exact'
  /** a counter of run/input events — an integer, an interval makes no sense for it */
  | 'count'
  /** an echo of the input or a setting (seed, R, window, threshold) — the source = the input */
  | 'input'
  /** service data (exit code, version, budget, index) — not a conclusion about the business */
  | 'meta'
  /** a description of a run distribution/series (a histogram, quantiles of one run) — the spread is visible from the form itself */
  | 'shape'
  /** a part of a number that has an interval one level up (a breakdown by causes of a sum with a CI) */
  | 'part'
  /** A KNOWN GAP: output without an interval/source — with a backlog id; not a legitimate point */
  | 'gap';

export interface WhiteRow {
  /** the command (`meta.tool` without "ops "); `*` — any */
  cmd: string;
  /** a path pattern: `*` — one segment, `**` — any (`.result.**.n`) */
  path: string;
  kind: WhyKind;
  why: string;
  /** the backlog id (required for `gap`) */
  b?: string;
  /** who fixes it (for a `gap` owned by another work stream) */
  owner?: string;
  /**
   * a wide row (`**`) has an exact list of paths seen on the cases; a path outside the list is
   * NOT covered by the row (the guard will name a new number under a wide row rather than let it through silently)
   */
  only?: readonly string[];
}

/** a path pattern → RegExp: segments `.x`, `[]`; `*` — one name, `**` — anything */
export function pathRe(glob: string): RegExp {
  let s = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') { s += '.*'; i++; continue; }
    if (c === '*') { s += '[^.\\[\\]]+'; continue; }
    s += c.replace(/[.[\]()+?^$|\\{}]/g, '\\$&');
  }
  return new RegExp(`^${s}$`);
}

export interface GuardFinding { cmd: string; path: string; sample: number }
export interface GuardResult {
  /** covered by neither a form nor the list */
  uncovered: GuardFinding[];
  /** path → what covers it (for the report and the inventory table) */
  covered: Map<string, string>;
  /** whitelist rows that fired (indices) */
  used: Set<number>;
  /** gap rows ALL of whose numbers are now covered by a form — the gap is closed, time to remove the row */
  closedGaps: Set<number>;
  /** gap rows that fired at least once on a number NOT covered */
  openGaps: Set<number>;
}

export function newGuardResult(): GuardResult {
  return { uncovered: [], covered: new Map(), used: new Set(), closedGaps: new Set(), openGaps: new Set() };
}

/** Checks the envelope of command `cmd` and accumulates into `acc`. */
export function guardDoc(cmd: string, doc: unknown, rows: readonly WhiteRow[], acc: GuardResult = newGuardResult()): GuardResult {
  const res = rows.map((r): { test(p: string): boolean } | null => {
    if (r.cmd !== '*' && r.cmd !== cmd) return null;
    const re = pathRe(r.path);
    if (r.only === undefined) return re;
    const known = new Set(r.only);
    return { test: (p) => re.test(p) && known.has(p) };
  });
  const seenUncovered = new Set(acc.uncovered.map((u) => `${u.cmd} ${u.path}`));
  for (const l of numericLeaves(doc)) {
    const auto = autoCover(l);
    const idx = res.findIndex((re) => re !== null && re.test(l.path));
    if (auto !== null) {
      acc.covered.set(`${cmd} ${l.path}`, auto);
      if (idx >= 0 && rows[idx]!.kind === 'gap' && !acc.openGaps.has(idx)) acc.closedGaps.add(idx);
      continue;
    }
    if (idx >= 0) {
      acc.used.add(idx);
      acc.covered.set(`${cmd} ${l.path}`, `${rows[idx]!.kind}: ${rows[idx]!.why}`);
      if (rows[idx]!.kind === 'gap') { acc.openGaps.add(idx); acc.closedGaps.delete(idx); }
      continue;
    }
    const key = `${cmd} ${l.path}`;
    if (!seenUncovered.has(key)) { seenUncovered.add(key); acc.uncovered.push({ cmd, path: l.path, sample: l.value }); }
  }
  return acc;
}
