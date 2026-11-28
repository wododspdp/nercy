/**
 * REFERENCE CATALOG → VARIABLES: one quantity is one variable, the rest are aliases.
 *
 * An audit found name duplicates among the 456
 * reference entries (REF_TERMS, REF_FORMULAS, REF_METRICS, REF_PRINCIPLES,
 * GLOSSARY). Here the grouping is reproduced by DETERMINISTIC code; the reference
 * catalog itself (@ops/tasks) is only read, never modified.
 *
 * ── Identifiers ───────────────────────────────────────────────────────────
 * ids of REF_* entries are taken as is (t-/m-/f-/p-). Entries of the old GLOSSARY
 * get the prefix `core:` (as in the audit: core:little, core:wip): their bare ids
 * (`little`, `wip`) are a separate namespace.
 *
 * ── Entry names ───────────────────────────────────────────────────────────
 * REF_*: `en` and `ru`. GLOSSARY: `term` (one name, mixed language).
 *
 * ── Name normalization (normalizeName) ────────────────────────────────────
 *  1. NFKC, lower case, ё→е;
 *  2. the content of parentheses is CUT OUT together with the parentheses
 *     ("WIP (Work in Process)" → "wip"): parentheses hold expansions and
 *     clarifications, not the name;
 *  3. apostrophes are removed without a space ("Little's" → "littles");
 *  4. any run of non-letters and non-digits → one space
 *     ("Drum-Buffer-Rope" → "drum buffer rope", "Cp / Cpk" → "cp cpk");
 *  5. the articles `the`, `a`, `an` are dropped;
 *  6. an empty result is not a key.
 *
 * ── What gets merged ──────────────────────────────────────────────────────
 * Two entries form one group if at least one normalized key
 * matches. Groups are merged transitively (union-find): A~B by the EN name and B~C
 * by the RU name give one group {A,B,C}.
 *
 * Two exceptions (both against FALSE merging, both under test):
 *  · GENERIC_KEYS: a key made of one generic word ("law", «закон») does not merge.
 *    After cutting the parentheses, "Law (Utilization)", "Law (Capacity)" and two more
 *    Factory Physics laws turn into a bare "law", yet they are different laws.
 *  · KEY_EXCLUSIONS: an entry does not contribute a specific key. m-throughput-money
 *    ("Throughput (T, throughput accounting)", unit `$/time`) is ToC throughput in
 *    money; by the key "throughput" it would merge with m-throughput (TH, `units/time`).
 *    A different unit means different quantities.
 *
 * ── Why fewer than 61 (see the test) ──────────────────────────────────────
 * The audit counted as a "group" every DISTINCT set of entries sharing a name
 * (without transitive merging): under rules 1–6 and without exceptions there are
 * exactly 61 such sets. The same pair usually matches by both EN and RU, and
 * sets of different composition (e.g. {t-arl, m-arl} by "arl" and
 * {t-arl, m-arl, f-arl-shewhart} by the RU name) are one quantity. After
 * union-find 50 groups remain (119 entries); the exceptions do not change the
 * number of groups (50, 115 entries); see the test «ФАКТ после union-find».
 *
 * ── Canonical entry of a group ────────────────────────────────────────────
 * Kind priority: metric > formula > term > principle > core; on a tie the
 * smaller id (string comparison by code units, no locale).
 * Why a metric outranks a formula: a variable is a quantity with a UNIT and a
 * DEFINITION. Only a metric has both fields in the reference catalog (RefMetric.unit,
 * RefMetric.definition). A formula (RefFormula) is a relation between several
 * quantities and has neither a unit nor a definition. A term is a definition without
 * a unit; a principle is a law/heuristic; core is the old simplified glossary.
 *
 * ── variable / concept ───────────────────────────────────────────────────
 * A group is a `variable` if it contains a metric or a formula; otherwise a `concept`
 * (a notion, law or heuristic: not a quantity). concept groups do not enter the
 * variable catalog, but their aliases are still linked (canonicalOf works).
 */

import {
  GLOSSARY,
  REF_FORMULAS,
  REF_METRICS,
  REF_PRINCIPLES,
  REF_TERMS,
} from '@ops/tasks';
import type { VarDef } from './types.js';

/* ── reference entries in one shape ───────────────────────────────────── */

export type RefKind = 'metric' | 'formula' | 'term' | 'principle' | 'core';

/** Order = priority of the canonical entry (lower is stronger). */
export const KIND_PRIORITY: readonly RefKind[] = ['metric', 'formula', 'term', 'principle', 'core'];

export interface RefRecord {
  id: string;
  kind: RefKind;
  names: string[];
  /** the definition AS IS (metric/term/core); a formula and a principle have none */
  definition?: string;
  unit?: string;
}

function collectRecords(): RefRecord[] {
  const out: RefRecord[] = [];
  for (const m of REF_METRICS) out.push({ id: m.id, kind: 'metric', names: [m.en, m.ru], definition: m.definition, unit: m.unit });
  for (const f of REF_FORMULAS) out.push({ id: f.id, kind: 'formula', names: [f.en, f.ru] });
  for (const t of REF_TERMS) out.push({ id: t.id, kind: 'term', names: [t.en, t.ru], definition: t.definition });
  for (const p of REF_PRINCIPLES) out.push({ id: p.id, kind: 'principle', names: [p.en, p.ru] });
  for (const g of GLOSSARY) out.push({ id: `core:${g.id}`, kind: 'core', names: [g.term], definition: g.definition });
  return out;
}

export const REF_RECORDS: readonly RefRecord[] = collectRecords();
const BY_ID = new Map(REF_RECORDS.map((r) => [r.id, r]));

/* ── normalization ────────────────────────────────────────────────────── */

const STOP_WORDS = new Set(['the', 'a', 'an']);

export function normalizeName(name: string): string {
  let s = name.normalize('NFKC').toLowerCase().replace(/ё/g, 'е');
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/['’ʼ`]/g, '');
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return s
    .split(' ')
    .filter((w) => w !== '' && !STOP_WORDS.has(w))
    .join(' ');
}

/** A key made of one generic word does not identify a quantity. */
export const GENERIC_KEYS: ReadonlySet<string> = new Set(['law', 'закон']);

/** Entry → the keys it does NOT contribute (with the reason). */
export const KEY_EXCLUSIONS: Readonly<Record<string, { keys: string[]; why: string }>> = {
  'm-throughput-money': {
    keys: ['throughput'],
    why: 'проход ToC в деньгах ($/time), а не поток штук TH (units/time) — разные величины',
  },
};

export interface GroupingOptions {
  /** apply GENERIC_KEYS and KEY_EXCLUSIONS (false = "as in the audit") */
  exclusions: boolean;
}

/** Normalized key → the set of ids of entries with that name. */
export function collectNameKeys(opts: GroupingOptions = { exclusions: true }): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  for (const r of REF_RECORDS) {
    for (const name of r.names) {
      const k = normalizeName(name);
      if (k === '') continue;
      if (opts.exclusions && GENERIC_KEYS.has(k)) continue;
      if (opts.exclusions && KEY_EXCLUSIONS[r.id]?.keys.includes(k)) continue;
      let set = keys.get(k);
      if (!set) keys.set(k, (set = new Set()));
      set.add(r.id);
    }
  }
  return keys;
}

/* ── union-find ───────────────────────────────────────────────────────── */

export class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    let root = x;
    while (true) {
      const p = this.parent.get(root) ?? root;
      if (p === root) break;
      root = p;
    }
    // path compression
    let cur = x;
    while (cur !== root) {
      const next = this.parent.get(cur) ?? cur;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/** Equivalence classes (size ≥ 2 only), each a sorted list of ids. */
export function groupIds(opts: GroupingOptions = { exclusions: true }): string[][] {
  const uf = new UnionFind();
  for (const ids of collectNameKeys(opts).values()) {
    const arr = [...ids];
    for (let i = 1; i < arr.length; i++) uf.union(arr[0]!, arr[i]!);
  }
  const byRoot = new Map<string, string[]>();
  for (const r of REF_RECORDS) {
    const root = uf.find(r.id);
    let g = byRoot.get(root);
    if (!g) byRoot.set(root, (g = []));
    g.push(r.id);
  }
  return [...byRoot.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort(cmp))
    .sort((a, b) => cmp(a[0]!, b[0]!));
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ── canonical entry ──────────────────────────────────────────────────── */

export function pickCanonical(ids: readonly string[]): string {
  let best = ids[0]!;
  for (const id of ids.slice(1)) {
    const pa = KIND_PRIORITY.indexOf(BY_ID.get(id)!.kind);
    const pb = KIND_PRIORITY.indexOf(BY_ID.get(best)!.kind);
    if (pa < pb || (pa === pb && id < best)) best = id;
  }
  return best;
}

/* ── exporting groups ─────────────────────────────────────────────────── */

export interface ReferenceGroup {
  canonical: string;
  aliases: string[];
  kind: 'variable' | 'concept';
  /** original names of all entries of the group (deduplicated, in id order) */
  names: string[];
}

function buildGroups(): ReferenceGroup[] {
  return groupIds().map((ids) => {
    const canonical = pickCanonical(ids);
    const hasQuantity = ids.some((id) => {
      const k = BY_ID.get(id)!.kind;
      return k === 'metric' || k === 'formula';
    });
    const names: string[] = [];
    for (const id of ids) for (const n of BY_ID.get(id)!.names) if (!names.includes(n)) names.push(n);
    return {
      canonical,
      aliases: ids.filter((id) => id !== canonical),
      kind: hasQuantity ? 'variable' : 'concept',
      names,
    };
  });
}

export const REFERENCE_GROUPS: ReferenceGroup[] = buildGroups();

const GROUP_OF = new Map<string, ReferenceGroup>();
for (const g of REFERENCE_GROUPS) for (const id of [g.canonical, ...g.aliases]) GROUP_OF.set(id, g);

/** Canonical entry for an id; outside groups, the id itself. Idempotent. */
export function canonicalOf(id: string): string {
  return GROUP_OF.get(id)?.canonical ?? id;
}

/** All NON-canonical entries of the group containing id ([] outside groups). */
export function aliasesOf(id: string): string[] {
  return [...(GROUP_OF.get(id)?.aliases ?? [])];
}

/* ── draft variable definitions ───────────────────────────────────────── */

export type ReferenceVarSeed = Pick<VarDef, 'id' | 'name' | 'meaning' | 'unit' | 'scope' | 'kind' | 'aliases'> & {
  /** the reference entry the definition was taken from */
  source: string;
  /** where the meaning text was taken from (entry id), if not from the canonical entry */
  meaningFrom?: string;
  /** what the owner should clarify */
  notes: string[];
};

/** reference id → variable id: [a-z0-9_]. */
export function toVarId(refId: string): string {
  return refId.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function ruName(r: RefRecord): string {
  // REF_*: names = [en, ru]; core: names = [term]
  return r.kind === 'core' ? r.names[0]! : r.names[1]!;
}

/**
 * Draft definitions: one variable per variable group and per
 * metric/formula outside groups. concept groups and standalone terms/principles are not
 * included. The definition and the unit are taken VERBATIM from the reference catalog; with no unit,
 * an empty string and a note. Nothing is invented.
 */
export function REFERENCE_VARIABLE_SEEDS(): ReferenceVarSeed[] {
  const out: ReferenceVarSeed[] = [];
  const seen = new Set<string>();
  for (const r of REF_RECORDS) {
    if (r.kind !== 'metric' && r.kind !== 'formula') continue;
    const canonical = canonicalOf(r.id);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const c = BY_ID.get(canonical)!;
    const group = GROUP_OF.get(canonical);
    const members = group ? [group.canonical, ...group.aliases] : [canonical];
    const notes: string[] = ['scope=system по умолчанию — уточнить'];

    let meaning = c.definition ?? '';
    let meaningFrom: string | undefined;
    if (meaning === '') {
      // a formula has no definition: take it verbatim from an entry of the same group, by priority
      const donor = members
        .filter((id) => id !== canonical && BY_ID.get(id)!.definition)
        .sort((a, b) => KIND_PRIORITY.indexOf(BY_ID.get(a)!.kind) - KIND_PRIORITY.indexOf(BY_ID.get(b)!.kind) || cmp(a, b))[0];
      if (donor) {
        meaning = BY_ID.get(donor)!.definition!;
        meaningFrom = donor;
      } else {
        notes.push('определения в справочнике нет — смысл пишет владелец');
      }
    }

    const unit = c.unit ?? '';
    if (unit === '') notes.push('единицы в справочнике нет — указать');

    out.push({
      id: toVarId(canonical),
      name: ruName(c),
      meaning,
      unit,
      scope: 'system',
      kind: 'input',
      aliases: group ? [...group.aliases] : [],
      source: canonical,
      ...(meaningFrom ? { meaningFrom } : {}),
      notes,
    });
  }
  return out;
}
