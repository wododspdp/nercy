/**
 * Numbers in text and in JSON — deterministic, no LLM.
 *
 * Why: the rule "the LLM neither computes nor substitutes numbers" is enforced not by a request in the prompt but
 * by a check after the LLM: every number in an assembled command must literally appear in the owner's utterance
 * (or in the model / a previous step's output — by reference), and every number in a retelling must appear in the
 * command's JSON output (`ask-plan.ts`, `ask-retell.ts`).
 */

/** a number in text: as written, value, position; `pct` — immediately followed by "%" */
/** `kind`: num — a plain number; date — part of "12.11.2026"; time — part of "9:00"; glued — digits fused with a letter ("R100", "3x", "40min") */
export type TextNumberKind = 'num' | 'date' | 'time' | 'glued';
export interface TextNumber { raw: string; value: number; decimals: number; signed: boolean; pct: boolean; index: number; end: number; kind: TextNumberKind }

/** parse mode: `source` — the owner's utterance as the source (digits fused with letters are not a number); `strict` — LLM text (fused digits are a number unless the word is an identifier from `idents`) */
export interface ExtractOpts { strict?: boolean; idents?: ReadonlySet<string> }

/** thousands-separator spaces: regular, non-breaking (0xA0), narrow non-breaking (0x202F) — by code, not as literals */
const SP = ' ' + String.fromCharCode(0xa0) + String.fromCharCode(0x202f);
const NUM_RE = new RegExp(`(\\d{1,3}(?:[${SP}]\\d{3})+(?!\\d)|\\d+)(?:[.,](\\d+))?`, 'gu');
const SP_RE = new RegExp(`[${SP}]`, 'gu');
const PCT_RE = new RegExp(`^[${SP}]?%`, 'u');

/**
 * Numbers in text. Not a number: digits inside an identifier (`mech3`, `L005` — a letter/digit/underscore on the left).
 * A minus is a sign only if not preceded by a digit/letter (`12–21` is a range: 12 and 21, both positive).
 * Thousands separator — a space (incl. non-breaking) followed by exactly 3 digits (`1 200`); decimal mark — dot or
 * comma; `12.11.2026` is three integers, not a decimal.
 */
export function extractNumbers(text: string, opts: ExtractOpts = {}): TextNumber[] {
  const out: TextNumber[] = [];
  const re = new RegExp(NUM_RE.source, NUM_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const prev = start > 0 ? text[start - 1]! : '';
    const word = (): string => {
      let a = start; let b = start + m![0].length;
      while (a > 0 && /[\p{L}\p{N}_-]/u.test(text[a - 1]!)) a--;
      while (b < text.length && /[\p{L}\p{N}_]/u.test(text[b]!)) b++;
      return text.slice(a, b);
    };
    const gluedLeft = /[\p{L}\p{N}_]/u.test(prev);
    const gluedRight = /^[A-Za-z_]/.test(text.slice(start + m[0].length, start + m[0].length + 1));
    if (gluedLeft || gluedRight) {
      // tail of an identifier (`mech3`, `L005`) or digits fused with Latin letters (`3x`, `40min`, `R100`)
      if (!opts.strict || /^[\p{N}]/u.test(prev) || /^[pP]\d{1,3}$/.test(word()) || (opts.idents?.has(word()) ?? false)) { if (gluedLeft) continue; else { re.lastIndex = start + m[0].length; continue; } }
      const digits = m[0].replace(SP_RE, '').replace(',', '.');
      const v = Number(digits);
      if (Number.isFinite(v)) out.push({ raw: m[0], value: v, decimals: m[2]?.length ?? 0, signed: false, pct: false, index: start, end: start + m[0].length, kind: 'glued' });
      continue;
    }
    // date / version "12.11.2026": each group is a separate integer
    const dotted = /^\d+(?:\.\d+){2,}/.exec(text.slice(start));
    if (dotted) {
      let p = start;
      for (const g of dotted[0].split('.')) {
        out.push({ raw: g, value: Number(g), decimals: 0, signed: false, pct: false, index: p, end: p + g.length, kind: 'date' });
        p += g.length + 1;
      }
      re.lastIndex = start + dotted[0].length;
      continue;
    }
    const intPart = m[1]!;
    const frac = m[2];
    const end = start + m[0].length;
    // time "9:00": both hours and minutes are parts of a time, not standalone numbers
    const isTime = prev === ':' || (/^:\d\d/.test(text.slice(start + intPart.length, start + intPart.length + 3)) && frac === undefined);
    let signed = false;
    let s = start;
    if (prev === '-' || prev === '−') {
      const prev2 = start > 1 ? text[start - 2]! : '';
      if (!/[\p{L}\p{N}_)]/u.test(prev2)) { signed = true; s = start - 1; }
    }
    const v = Number(intPart.replace(SP_RE, '') + (frac !== undefined ? '.' + frac : ''));
    if (!Number.isFinite(v)) continue;
    out.push({ raw: text.slice(s, end), value: signed ? -v : v, decimals: frac?.length ?? 0, signed, pct: PCT_RE.test(text.slice(end, end + 3)), index: s, end, kind: isTime ? 'time' : 'num' });
  }
  return out;
}

/** value of an argument string as a number (dot or comma; sign); not a number — null */
export function parseArgNumber(s: string): number | null {
  const t = s.trim().replace('−', '-').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

export const sameNumber = (a: number, b: number): boolean => a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));

/** leaf of a JSON document: path `a.b[2].c`, parent and key (to look for an interval next to it) */
export interface JsonLeaf { path: string; value: number; parent: Record<string, unknown> | unknown[]; key: string | number }
export interface JsonTextLeaf { path: string; text: string }

/** all numeric leaves and all strings (strings separately: numbers inside ready-made output text, a report's `markdown`, etc.) */
export function jsonLeaves(doc: unknown): { nums: JsonLeaf[]; texts: JsonTextLeaf[] } {
  const nums: JsonLeaf[] = [];
  const texts: JsonTextLeaf[] = [];
  const visit = (parent: Record<string, unknown> | unknown[], key: string | number, v: unknown, path: string): void => {
    if (typeof v === 'number') { if (Number.isFinite(v)) nums.push({ path, value: v, parent, key }); return; }
    if (typeof v === 'string') { texts.push({ path, text: v }); return; }
    walk(v, path);
  };
  const walk = (o: unknown, path: string): void => {
    if (Array.isArray(o)) { o.forEach((v, i) => { visit(o, i, v, `${path}[${i}]`); }); return; }
    if (o !== null && typeof o === 'object') {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) visit(o as Record<string, unknown>, k, v, path === '' ? k : `${path}.${k}`);
    }
  };
  walk(doc, '');
  return { nums, texts };
}

const PATH_RE = /^[\p{L}\p{N}_$-]+(?:\.[\p{L}\p{N}_$-]+|\[\d+\])*$/u;
export const isJsonPath = (p: string): boolean => PATH_RE.test(p);

/** value at path `a.b[2].c` (same syntax as `jsonLeaves`); no such path — undefined */
export function getPath(doc: unknown, path: string): unknown {
  if (!PATH_RE.test(path)) return undefined;
  let cur: unknown = doc;
  for (const part of path.match(/[^.[\]]+|\[\d+\]/gu) ?? []) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (part.startsWith('[')) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(part.slice(1, -1))];
    } else {
      if (Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
      cur = (cur as Record<string, unknown>)[part];
    }
  }
  return cur;
}

/** leaf at a path — with its parent (for the interval); not a number — null */
export function leafAt(doc: unknown, path: string): JsonLeaf | null {
  const v = getPath(doc, path);
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const m = /^(.*?)(?:\.([^.[\]]+)|\[(\d+)\])$/u.exec(path);
  const parentPath = m ? m[1]! : '';
  const key: string | number = m ? (m[2] ?? Number(m[3])) : path;
  const parent = parentPath === '' ? doc : getPath(doc, parentPath);
  if (parent === null || typeof parent !== 'object') return null;
  return { path, value: v, parent: parent as Record<string, unknown>, key };
}

/** interval next to a number in the output: `{lo, hi}` or a half-width `±` */
export type Interval = { lo: number; hi: number } | { pm: number; se?: boolean };

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const ciObj = (v: unknown): { lo: number; hi: number } | null => {
  if (Array.isArray(v) && v.length === 2 && num(v[0]) && num(v[1])) return { lo: v[0], hi: v[1] };
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (num(o['lo']) && num(o['hi'])) return { lo: o['lo'], hi: o['hi'] };
  }
  return null;
};

/** keys that are THEMSELVES interval bounds (they may be quoted without their pair) */
const BOUND_KEY = /^(lo|hi|ciLo|ciHi|low|high|hw)$|(Lo|Hi|Se|Hw|HalfWidth)$/;

/**
 * Interval conventions of ops output (contract/output.schema.json, cases in docs/cases/*\/out):
 * `<x>Ci: {lo,hi}` (departments), `diff` + `ciLo/ciHi` (compare), `<x>Lo/<x>Hi`, `<x>Se` / `<x>Hw` — half-width;
 * for `value`/`mean`/`estimate` — sibling `lo/hi`, `ci` or `hw`.
 */
export function intervalOf(leaf: JsonLeaf): Interval | null {
  if (Array.isArray(leaf.parent) || typeof leaf.key !== 'string') return null;
  const p = leaf.parent;
  const k = leaf.key;
  if (BOUND_KEY.test(k)) return null;
  const ci = ciObj(p[`${k}Ci`]) ?? ciObj(p[`${k.replace(/Rate$/, '')}Ci`]); // hitRate ↔ hitCi
  if (ci) return ci;
  if (num(p[`${k}Lo`]) && num(p[`${k}Hi`])) return { lo: p[`${k}Lo`] as number, hi: p[`${k}Hi`] as number };
  if (k === 'diff' && num(p['ciLo']) && num(p['ciHi'])) return { lo: p['ciLo'], hi: p['ciHi'] };
  if (num(p[`${k}Se`])) return { pm: p[`${k}Se`] as number, se: true }; // a standard error is not a 95% half-width, and it is labelled as such
  for (const pm of [`${k}Hw`, `${k}HalfWidth`]) if (num(p[pm])) return { pm: p[pm] as number };
  if (k === 'value' || k === 'mean' || k === 'estimate') {
    if (num(p['lo']) && num(p['hi'])) return { lo: p['lo'], hi: p['hi'] };
    if (num(p['hw'])) return { pm: p['hw'] };
  }
  const c = ciObj(p['ci']); // `coverage` + `ci` and the like: the object's shared interval applies to any of its numbers except counters
  if (c && !/^(n|count|reps|replications|hits|total|windows)$/.test(k)) return c;
  return null;
}

/** interval bound (`lo`/`hi`, `ciLo`/`ciHi`, `<x>Lo`/`<x>Hi`) → value of the paired bound; not a bound — null */
export function boundPartner(leaf: JsonLeaf): number | null {
  if (Array.isArray(leaf.parent) || typeof leaf.key !== 'string') return null;
  const p = leaf.parent;
  const k = leaf.key;
  const pair: Record<string, string> = { lo: 'hi', hi: 'lo', low: 'high', high: 'low', ciLo: 'ciHi', ciHi: 'ciLo' };
  const other = pair[k] ?? (k.endsWith('Lo') ? k.slice(0, -2) + 'Hi' : k.endsWith('Hi') ? k.slice(0, -2) + 'Lo' : undefined);
  return other !== undefined && num(p[other]) ? p[other] as number : null;
}

/**
 * A written number matches an output value if it is that value rounded to the written precision
 * (`61,99` ← 61.988…); the sign is literal (without a minus — non-negative only: "−2,08" ← −2.08, but "2,08" ← −2.08
 * does not match); for "N %" a ×100 share also matches (`17 %` ← 0.1702).
 */
export function writtenMatches(t: Pick<TextNumber, 'value' | 'decimals' | 'signed' | 'pct'>, v: number): boolean {
  const tol = 0.5 * 10 ** -t.decimals + 1e-9;
  const cands = t.pct ? [v, v * 100] : [v];
  for (const c of cands) {
    // without an explicit minus — non-negative values only: "grew by 2.08" will not pass for −2.08 (the direction cannot be flipped)
    if (!t.signed && c < -tol) continue;
    if (Math.abs(c - t.value) <= tol) return true;
  }
  return false;
}

/** number format for the retelling: deterministic, Russian style (decimal comma, minus "−"), ≈ 3 significant digits */
export function fmtNumber(v: number): string {
  const a = Math.abs(v);
  const d = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : a === 0 ? 0 : Math.min(6, 2 - Math.floor(Math.log10(a)));
  const s = a.toFixed(d).replace('.', ',');
  return (v < 0 && Number(a.toFixed(d)) !== 0 ? '−' : '') + s;
}

/**
 * Numbers that `extractNumbers` does not see: multiplier and fraction words ("вдвое" — twice, "на треть" — by a
 * third, "в три раза" — threefold, "половина" — half) and non-ASCII digits ("３０", "٣", "½"). In LLM text these
 * are a computed or substituted number that cannot be checked against the output → the text is rejected.
 * Ordinals ("третий курьер" — the third courier) are not numbers.
 */
const NUMBER_WORDS = /(?<![\p{L}])(вдвое|втрое|вчетверо|впятеро|вшестеро|вдесятеро|полтора|полторы|половин\p{L}*|трет(?:ь|и|ью)|четверт(?:ь|и|ью)|(?:в|на)\s+(?:два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|сто)\s+раз\p{L}*|(?:одн[аиу]|две|три|четыре|пять)\s+(?:трет\p{L}*|четверт\p{L}*|пят\p{L}*|десят\p{L}*))(?![\p{L}])/giu;
export function hiddenNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(NUMBER_WORDS)) out.push(m[0]);
  for (const m of text.matchAll(/[\p{Nd}\p{No}\p{Nl}]/gu)) if (!/[0-9]/.test(m[0])) out.push(m[0]);
  return out;
}
