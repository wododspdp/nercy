/**
 * "Frame and versions": model snapshot, thin commit graph,
 * semantic diff. Versions are "minimal, in-app": one
 * "Fact" branch (main) per system, marks with the data period, rollback by a new commit.
 * Hypothesis branches and merging come later ("Fact/Hypothesis/Plan = versions").
 *
 * Everything here is pure functions: writing to Dexie and the store is in `db.ts`, `sandbox-store.ts`.
 */
import { canonicalJson, hashNetwork } from '@ops/core';
import type { SandboxNet, SandboxEdge } from './sandbox.js';
import type { LayerValues, LayerFields } from './layers/types.js';
import { rekeySystem } from './layers/system.js';
import { valuesForSystem, parseKeyFor } from './layers/values.js';
import type { VarDef } from './vars/types.js';
import { buildModel, computeAll, inputsOf, displayOf } from './vars/engine.js';

/** Neutral system inside a snapshot: values are not tied to the network's name. */
export const SNAPSHOT_SYSTEM = '@snapshot';

/**
 * Model snapshot v1: network (with edge keys and counters), variable catalogue,
 * system values (all namespaces — layers and variables), room for rules and
 * objects. Canvas layout is NOT part of the model: it lives separately.
 */
export interface ModelSnapshot {
  v: 1;
  net: SandboxNet;
  variables: VarDef[];
  values: LayerValues;
  rules: unknown[];
  objects: unknown[];
}

export function takeSnapshot(s: {
  net: SandboxNet;
  variables: readonly VarDef[];
  layerValues: LayerValues;
  systemId: string;
}): ModelSnapshot {
  // a copy via a JSON round-trip will NOT do: Infinity → null. structuredClone is lossless
  const net = structuredClone(s.net);
  const variables = structuredClone([...s.variables]).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const values = rekeySystem(structuredClone(valuesForSystem(s.layerValues, s.systemId)), s.systemId, SNAPSHOT_SYSTEM);
  return { v: 1, net, variables, values, rules: [], objects: [] };
}

/** Snapshot values under the system name `systemId`. */
export function snapshotValues(snap: ModelSnapshot, systemId: string): LayerValues {
  return rekeySystem(structuredClone(snap.values), SNAPSHOT_SYSTEM, systemId);
}

/**
 * Snapshot hash = address in storage. Numbers JSON cannot carry (Infinity, NaN)
 * are encoded explicitly: otherwise `canonicalJson` would turn them into null, and snapshots with
 * "buffer ∞" and "buffer not set" would get the same address.
 */
export function snapshotHash(snap: ModelSnapshot): string {
  return hashNetwork(tagNonFinite(snap));
}

function tagNonFinite(x: unknown): unknown {
  if (typeof x === 'number') return Number.isFinite(x) ? x : { '#num': String(x) };
  if (x === null || typeof x !== 'object') return x;
  if (Array.isArray(x)) return x.map(tagNonFinite);
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).map(([k, v]) => [k, tagNonFinite(v)]));
}

/** Canonical form of a snapshot — for the "snapshot → restore → snapshot" check. */
export function snapshotCanonical(snap: ModelSnapshot): string {
  return canonicalJson(tagNonFinite(snap));
}

/* ───────────────────────── commit graph ───────────────────────── */

export const MAIN_BRANCH = 'Факт';

export interface VersionCommit {
  /** hash of the commit's content (parents, snapshot, system, why, time) */
  id: string;
  systemId: string;
  parents: string[];
  snapshot: string;
  /** "why" — written by a person on "💾"; empty — loudly visible in the log */
  why: string;
  /** "what" — short summary of the semantic diff from the parent (computed at commit) */
  what: string;
  ts: number;
  /** revert commit: which commit was restored */
  revertOf?: string;
}

export interface VersionRef {
  /** `${systemId}|${kind}|${name}` */
  key: string;
  systemId: string;
  kind: 'branch' | 'tag';
  name: string;
  commit: string;
  /** snapshot mark: the period of the data it was built from (ISO dates) */
  period?: { from: string; to: string };
  note?: string;
}

export const refKey = (systemId: string, kind: VersionRef['kind'], name: string): string => `${systemId}|${kind}|${name}`;

export function makeCommit(c: Omit<VersionCommit, 'id'>): VersionCommit {
  return { ...c, id: hashNetwork({ ...c, parents: [...c.parents] }) };
}

/** Branch log: from the head along first parents, newest first. A cycle/gap is a loud error. */
export function commitLog(commits: readonly VersionCommit[], head: string | undefined): VersionCommit[] {
  const r = commitLogReport(commits, head);
  if (r.broken !== null) throw new Error(r.broken);
  return r.log;
}

/**
 * Not "all or nothing" but local: the log UP TO the gap/cycle + the reason it broke off (loud on screen), instead of an empty screen
 * with an error in place of the whole history.
 */
export function commitLogReport(commits: readonly VersionCommit[], head: string | undefined): { log: VersionCommit[]; broken: string | null } {
  const byId = new Map(commits.map((c) => [c.id, c]));
  const out: VersionCommit[] = [];
  const seen = new Set<string>();
  let cur = head;
  while (cur !== undefined) {
    if (seen.has(cur)) return { log: out, broken: `история: цикл на коммите ${cur}` };
    seen.add(cur);
    const c = byId.get(cur);
    if (c === undefined) return { log: out, broken: `история: нет коммита ${cur} (история повреждена)` };
    out.push(c);
    cur = c.parents[0];
  }
  return { log: out, broken: null };
}

/* ───────────────────────── semantic diff ───────────────────────── */

export interface FieldChange { id: string; field: string; from: unknown; to: unknown }

export interface SemanticDiff {
  nodes: { added: string[]; removed: string[]; changed: FieldChange[] };
  edges: { added: string[]; removed: string[]; changed: FieldChange[] };
  source: FieldChange[];
  people: { added: string[]; removed: string[]; changed: FieldChange[] };
  /**
   * Everything else in the network and the snapshot — "rope" rules, provenance, core
   * objects and any future field (otherwise the diff would not see them and would report "no
   * changes"). A new field lands here by itself, without changing the diff.
   */
  other: FieldChange[];
  variables: { added: string[]; removed: string[]; changed: FieldChange[] };
  values: FieldChange[];
  /** shift of computed variable values (the model's key figures), "variable@target" */
  figures: FieldChange[];
  /** nothing but service counters changed */
  empty: boolean;
}

type Holder = { id: string; out: SandboxEdge[] };

/** edge id in the diff: the key, or for a network without keys — "from→to#n" (n — index among parallel edges). */
function edgesById(net: SandboxNet): Map<string, { from: string; e: SandboxEdge }> {
  const out = new Map<string, { from: string; e: SandboxEdge }>();
  const holders: Holder[] = [...net.stations, ...(net.transits ?? []), ...(net.joins ?? [])];
  for (const h of holders) {
    const n = new Map<string, number>();
    for (const e of h.out) {
      const k = n.get(e.to) ?? 0;
      n.set(e.to, k + 1);
      out.set(e.key ?? `${h.id}→${e.to}#${k}`, { from: h.id, e });
    }
  }
  return out;
}

function nodesById(net: SandboxNet): Map<string, Record<string, unknown>> {
  const m = new Map<string, Record<string, unknown>>();
  const put = (x: { id: string }, kind: string): void => {
    const { out: _o, ...rest } = x as { id: string; out?: unknown };
    m.set(x.id, { kind, ...rest, ...(net.business?.[x.id] !== undefined ? { business: net.business[x.id] } : {}) });
  };
  for (const s of net.stations) put(s, 'станция');
  for (const t of net.transits ?? []) put(t, 'дорога');
  for (const f of net.forks ?? []) put(f, 'расщепитель');
  for (const j of net.joins ?? []) put(j, 'барьер');
  return m;
}

const same = (a: unknown, b: unknown): boolean => canonicalJson(tagNonFinite(a)) === canonicalJson(tagNonFinite(b));

function fieldDiff(id: string, a: Record<string, unknown>, b: Record<string, unknown>, skip: readonly string[] = []): FieldChange[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !skip.includes(k)).sort();
  return keys.filter((k) => !same(a[k], b[k])).map((k) => ({ id, field: k, from: a[k], to: b[k] }));
}

function mapDiff<T>(a: Map<string, T>, b: Map<string, T>, fields: (x: T) => Record<string, unknown>, skip: readonly string[] = []) {
  const added = [...b.keys()].filter((k) => !a.has(k)).sort();
  const removed = [...a.keys()].filter((k) => !b.has(k)).sort();
  const changed: FieldChange[] = [];
  for (const [k, x] of a) {
    const y = b.get(k);
    if (y !== undefined) changed.push(...fieldDiff(k, fields(x), fields(y), skip));
  }
  return { added, removed, changed };
}

function computedFigures(snap: ModelSnapshot): Map<string, number | string> {
  const model = buildModel(snap.variables, snap.net);
  const res = computeAll(model, inputsOf(snap.values, SNAPSHOT_SYSTEM));
  const out = new Map<string, number | string>();
  // figures are shown in the passport unit (displayOf), not the canonical one: otherwise 100 ₾/month
  // would show as 0.136986301369863 (₾/h with a tail)
  for (const k of res.keys()) {
    const c = displayOf(model, k, res);
    out.set(k, c.ok ? c.value : `ошибка: ${c.error.code}`);
  }
  return out;
}

/**
 * Semantic diff of two snapshots: which nodes, edges, people, variables, values
 * changed (was → now) and how the computed variable figures shifted.
 * Canvas layout is not part of a snapshot — "moved a node" produces no diff.
 */
export function semanticDiff(a: ModelSnapshot, b: ModelSnapshot): SemanticDiff {
  const nodes = mapDiff(nodesById(a.net), nodesById(b.net), (x) => x);
  const edges = mapDiff(edgesById(a.net), edgesById(b.net), (x) => ({ from: x.from, ...x.e }), ['key']);
  const source = fieldDiff('источник', a.net.source as unknown as Record<string, unknown>, b.net.source as unknown as Record<string, unknown>);
  const people = mapDiff(
    new Map((a.net.resources ?? []).map((r) => [r.id, r as unknown as Record<string, unknown>])),
    new Map((b.net.resources ?? []).map((r) => [r.id, r as unknown as Record<string, unknown>])),
    (x) => x,
  );
  const variables = mapDiff(
    new Map(a.variables.map((v) => [v.id, v as unknown as Record<string, unknown>])),
    new Map(b.variables.map((v) => [v.id, v as unknown as Record<string, unknown>])),
    (x) => x,
  );
  const values: FieldChange[] = [];
  for (const k of [...new Set([...Object.keys(a.values), ...Object.keys(b.values)])].sort()) {
    const fa: LayerFields = a.values[k] ?? {};
    const fb: LayerFields = b.values[k] ?? {};
    const pk = parseKeyFor(SNAPSHOT_SYSTEM, k);
    values.push(...fieldDiff(pk === null ? k : `${pk.layer}|${pk.targetId}`, fa, fb));
  }
  const ca = computedFigures(a);
  const cb = computedFigures(b);
  const figures: FieldChange[] = [];
  for (const k of [...new Set([...ca.keys(), ...cb.keys()])].sort()) {
    if (!same(ca.get(k), cb.get(k))) figures.push({ id: k, field: 'значение', from: ca.get(k), to: cb.get(k) });
  }
  // service fields and those handled above are skipped; the rest is compared whole, field by field
  const HANDLED = ['stations', 'transits', 'forks', 'joins', 'resources', 'source', 'business', 'idSeq', 'edgeSeq', 'personSeq'];
  const rest = (n: SandboxNet): Record<string, unknown> =>
    Object.fromEntries(Object.entries(n).filter(([k]) => !HANDLED.includes(k)));
  const other = [
    ...fieldDiff('сеть', rest(a.net), rest(b.net)),
    ...fieldDiff('снимок', { rules: a.rules, objects: a.objects }, { rules: b.rules, objects: b.objects }),
  ];
  const empty = other.length + nodes.added.length + nodes.removed.length + nodes.changed.length
    + edges.added.length + edges.removed.length + edges.changed.length + source.length
    + people.added.length + people.removed.length + people.changed.length
    + variables.added.length + variables.removed.length + variables.changed.length
    + values.length + figures.length === 0;
  return { nodes, edges, source, people, other, variables, values, figures, empty };
}

/** One "what changed" line — for the log. */
export function diffSummary(d: SemanticDiff): string {
  if (d.empty) return 'без изменений модели';
  const parts: string[] = [];
  const cnt = (label: string, x: { added: string[]; removed: string[]; changed: FieldChange[] }): void => {
    const p: string[] = [];
    if (x.added.length) p.push(`+${x.added.length}`);
    if (x.removed.length) p.push(`−${x.removed.length}`);
    const ch = new Set(x.changed.map((c) => c.id)).size;
    if (ch) p.push(`~${ch}`);
    if (p.length) parts.push(`${label} ${p.join(' ')}`);
  };
  cnt('узлы', d.nodes);
  cnt('рёбра', d.edges);
  if (d.source.length) parts.push(`источник ~${d.source.length}`);
  cnt('люди', d.people);
  if (d.other.length) parts.push(`прочее ~${d.other.length} (${[...new Set(d.other.map((c) => c.field))].join(', ')})`);
  cnt('переменные', d.variables);
  if (d.values.length) parts.push(`значения ~${d.values.length}`);
  if (d.figures.length) parts.push(`цифры ~${d.figures.length}`);
  return parts.join(', ');
}
