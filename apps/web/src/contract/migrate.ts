/**
 * Migration of a constructor file 0.x (`ops-architect/sandbox-net`, version 1) ⇄ model package 1.0.0.
 *
 * Two requirements, both locked (`migrate.test.ts`):
 *  1. LOSSLESS: `unmigrate(migrate(x))` returns the same network, layout and people (deep equality and the same
 *     `hashNetwork`) — so the results of existing models do not change;
 *  2. HONEST MEANING: the live fields of a mark (`source/status/confidence/sources/note/date`) are what `originOf` says:
 *     a parameter corrected after a measurement goes out as "conditional" and without evidence of the earlier number; the source kind — by the table
 *     (observation → measurement, system → log, analytics → expert estimate). The raw 0.x mark is in the service field `legacy0x`.
 *
 * An agent's package (without `legacy0x`) is translated back BY MEANING; journal numbers without a mark (older files) —
 * in the package with `legacy0x.absent`; the time unit — from `costs.unitsPerWeek` if it is there.
 *
 * Determinism: no clock and no randomness inside — the caller passes the date and the package id.
 */
import { hashNetwork } from '@ops/core';
import type { SandboxNet, SandboxExport, PeopleExport, SandboxProvenance, XY } from '../logic/sandbox.js';
import { SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION } from '../logic/sandbox.js';
import type { ParamMark } from '../logic/param-marks.js';
import type { TrailEntry } from '../logic/mark-trail.js';
import { markedNumber, paramValue, sameMarkedNumber } from '../logic/param-marks.js';
import { originOf } from '../logic/origin.js';
import type { SourceKind, SourceTag } from '../logic/vars/types.js';
import { CONTRACT_VERSION } from './validate.js';
import { expandBlocks } from './blocks.js';

export const PACKAGE_KIND = 'ops-architect/model-package';
export const MIGRATION_TIME_UNIT_ID = 'migration-time-unit';

type Value = { kind: 'point'; value: number } | { kind: 'range'; min?: number; likely: number; max?: number } | null;
export type MarkSource = 'measurement' | 'log' | 'interview' | 'document' | 'expert' | 'assumed' | 'unset';
export type TimeUnit = 'minute' | 'hour' | 'day' | 'week';

export interface Legacy0x {
  tag?: ParamMark['tag'];
  absent?: true;
  decided?: true;
  lo?: number;
  hi?: number;
  note?: string;
  sources?: SourceTag[];
  at?: number;
  trail?: TrailEntry[];
}

export interface PackageMark {
  value: Value;
  source: MarkSource;
  status: 'confirmed' | 'gap' | 'assumed';
  confidence: 'draft' | 'confirmed' | 'decided';
  date?: string;
  question?: string;
  note?: string;
  sources?: SourceTag[];
  /** the trail of chain steps that changed the number */
  trail?: TrailEntry[];
  legacy0x?: Legacy0x;
}

export interface ModelPackage {
  kind: typeof PACKAGE_KIND;
  contractVersion: string;
  manifest: {
    packageId: string;
    createdAt: string;
    hashes: { model: string; parameters: string };
    migratedFrom?: { kind: string; version: number };
  };
  model: Record<string, unknown> & { timeUnit: TimeUnit };
  parameters: Record<string, PackageMark>;
  assumptions: Array<{ id: string; text: string; origin: 'log-import' | 'migration' | 'human' | 'agent' }>;
  journalImport?: Omit<SandboxProvenance, 'assumptions'>;
  view?: { positions?: Record<string, XY>; people?: PeopleExport };
}

export interface MigrateOpts { packageId: string; createdAt: string }

export const fnv = (x: unknown): string => `fnv64:${hashNetwork(x)}`;

/** The passport source kind → the contract source. */
const KIND_TO_SOURCE: Record<SourceKind, MarkSource> = {
  log: 'log', system: 'log', observation: 'measurement', document: 'document', analytics: 'expert', interview: 'interview',
};
/** the strongest kind if there are several sources */
const SOURCE_RANK: readonly MarkSource[] = ['log', 'measurement', 'document', 'expert', 'interview'];

/** `costs.unitsPerWeek` → the time unit (if recorded). */
export function timeUnitOfWeek(unitsPerWeek: number | undefined): TimeUnit | null {
  switch (unitsPerWeek) {
    case 10080: return 'minute';
    case 168: return 'hour';
    case 7: return 'day';
    case 1: return 'week';
    default: return null;
  }
}

/** The meaning of a number by path — what any screen sees (`originOf`). Without raw 0.x data. */
export function meaningOf(net: SandboxNet, path: string): Omit<PackageMark, 'legacy0x'> {
  const o = originOf(net, path);
  const m = net.params?.[path];
  const v = paramValue(net, path);
  const tag = o.tag ?? m?.tag;
  const orphan = v === undefined || !Number.isFinite(v);
  const gap = tag === 'gap' || orphan;
  const lo = o.lo; const hi = o.hi;
  const value: Value = gap ? null
    : lo !== undefined || hi !== undefined
      ? { kind: 'range', ...(lo !== undefined ? { min: lo } : {}), likely: v!, ...(hi !== undefined ? { max: hi } : {}) }
      : { kind: 'point', value: v! };
  const mapped = o.sources.map((s) => KIND_TO_SOURCE[s.kind]);
  const best = SOURCE_RANK.find((k) => mapped.includes(k));
  const source: MarkSource = tag === 'gap' ? 'unset'
    : best ?? (tag === 'interview' ? 'interview' : tag === 'measured' ? 'measurement' : 'assumed');
  const confidence = gap ? 'draft' : o.confidence;
  const status: PackageMark['status'] = gap ? 'gap' : tag === 'measured' && confidence !== 'draft' ? 'confirmed' : 'assumed';
  const dates = o.sources.map((s) => s.date).filter((d): d is string => d !== undefined).sort();
  return {
    value, source, status, confidence,
    ...(dates.length > 0 ? { date: dates[dates.length - 1]! } : {}),
    ...(orphan ? { question: `числа по пути «${path}» в модели нет — метка без числа` } : {}),
    ...(o.note !== undefined ? { note: o.note } : {}),
    ...(o.sources.length > 0 ? { sources: o.sources } : {}),
    ...(m?.trail !== undefined && m.trail.length > 0 ? { trail: m.trail } : {}),
  };
}

function legacyOf(m: ParamMark): Legacy0x {
  return {
    tag: m.tag,
    ...(m.decided === true ? { decided: true as const } : {}),
    ...(m.lo !== undefined ? { lo: m.lo } : {}),
    ...(m.hi !== undefined ? { hi: m.hi } : {}),
    ...(m.source !== undefined ? { note: m.source } : {}),
    ...(m.sources !== undefined ? { sources: m.sources } : {}),
    ...(m.at !== undefined ? { at: m.at } : {}),
    ...(m.trail !== undefined && m.trail.length > 0 ? { trail: m.trail } : {}),
  };
}

/** Mark 1.0 → mark 0.x: from the raw data if present; otherwise (an agent's package) — by meaning. null — there was no mark in 0.x. */
function unmark(p: PackageMark): ParamMark | null {
  const l = p.legacy0x;
  if (l?.absent === true) return null;
  if (l?.tag !== undefined) {
    return {
      tag: l.tag,
      ...(l.note !== undefined ? { source: l.note } : {}),
      ...(l.lo !== undefined ? { lo: l.lo } : {}),
      ...(l.hi !== undefined ? { hi: l.hi } : {}),
      ...(l.sources !== undefined ? { sources: l.sources } : {}),
      ...(l.decided === true ? { decided: true as const } : {}),
      ...(l.at !== undefined ? { at: l.at } : {}),
      ...(l.trail !== undefined ? { trail: l.trail } : {}),
    };
  }
  const tag: ParamMark['tag'] = p.status === 'gap' ? 'gap'
    : p.source === 'interview' ? 'interview'
      : (p.source === 'measurement' || p.source === 'log') && p.status === 'confirmed' ? 'measured' : 'assumed';
  const range = p.value !== null && p.value.kind === 'range' ? p.value : undefined;
  return {
    tag,
    ...(p.note !== undefined ? { source: p.note } : {}),
    ...(range?.min !== undefined ? { lo: range.min } : {}),
    ...(range?.max !== undefined ? { hi: range.max } : {}),
    ...(p.sources !== undefined ? { sources: p.sources } : {}),
    ...(p.confidence === 'decided' ? { decided: true as const } : {}),
    ...(p.trail !== undefined ? { trail: p.trail } : {}),
  };
}

/** Paths the journal describes without a mark (older files): there is a meaning but no mark. */
function journalOnlyPaths(net: SandboxNet): string[] {
  if (net.provenance === undefined) return [];
  const cand = ['source.lambda', 'source.cv', ...net.stations.flatMap((s) => [`${s.id}.serviceMean`, `${s.id}.serviceCv`])];
  return cand.filter((p) => net.params?.[p] === undefined && originOf(net, p).tag !== undefined);
}

/** Constructor file 0.x → package 1.0.0. */
export function migrate(exp: SandboxExport, opts: MigrateOpts): ModelPackage {
  const { params, provenance, idSeq, edgeSeq, personSeq, ...rest } = exp.net;
  const counters = {
    ...(idSeq !== undefined ? { idSeq } : {}),
    ...(edgeSeq !== undefined ? { edgeSeq } : {}),
    ...(personSeq !== undefined ? { personSeq } : {}),
  };
  const known = timeUnitOfWeek(exp.net.costs?.unitsPerWeek);
  const model = { timeUnit: known ?? 'hour', ...rest, ...(Object.keys(counters).length > 0 ? { counters } : {}) };
  const parameters: Record<string, PackageMark> = {};
  // the order of marks is as in the 0.x file (not alphabetical). Consumers (`ops report` "not checked", the search) walk
  // `net.params` in key order: sorting during translation changed which range was named first — the same numbers, another
  // text. Journal paths without a mark (absent from `params` in 0.x) follow, alphabetically; they do not travel back (`absent`)
  const own = Object.keys(params ?? {});
  const paths = [...own, ...journalOnlyPaths(exp.net).filter((p) => !own.includes(p)).sort()];
  for (const path of paths) {
    const m = params?.[path];
    parameters[path] = { ...meaningOf(exp.net, path), legacy0x: m !== undefined ? legacyOf(m) : { absent: true } };
  }
  const assumptions: ModelPackage['assumptions'] = [
    ...(provenance?.assumptions ?? []).map((text, i) => ({ id: `log-import-${i + 1}`, text, origin: 'log-import' as const })),
    ...(known === null ? [{ id: MIGRATION_TIME_UNIT_ID, text: 'Единица времени модели — час: в файле конструктора 0.x она не записана', origin: 'migration' as const }] : []),
  ];
  let journalImport: ModelPackage['journalImport'];
  if (provenance !== undefined) { const { assumptions: _a, ...j } = provenance; journalImport = j; }
  const hasPeople = exp.people !== undefined && Object.keys(exp.people).length > 0;
  const hasPos = Object.keys(exp.positions ?? {}).length > 0;
  return {
    kind: PACKAGE_KIND,
    contractVersion: CONTRACT_VERSION,
    manifest: {
      packageId: opts.packageId,
      createdAt: opts.createdAt,
      hashes: { model: fnv(model), parameters: fnv(parameters) },
      migratedFrom: { kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION },
    },
    model,
    parameters,
    assumptions,
    ...(journalImport !== undefined ? { journalImport } : {}),
    ...(hasPos || hasPeople ? { view: { ...(hasPos ? { positions: exp.positions } : {}), ...(hasPeople ? { people: exp.people! } : {}) } } : {}),
  };
}

/** Package 1.0.0 → constructor file 0.x (for a migrated one — the same as before migration). */
export function unmigrate(pkg0: ModelPackage): SandboxExport {
  // the constructor has no blocks — it gets the expanded model (the same primitives as a manual assembly)
  const ex = expandBlocks(pkg0);
  if (ex.issues.length > 0) throw new Error(`составные блоки не раскрыты: ${ex.issues.map((i) => `${i.code} ${i.path}: ${i.text}`).join(' | ')}`);
  const pkg = ex.pkg;
  const { timeUnit: _t, counters, ...rest } = pkg.model as Record<string, unknown> & { counters?: Record<string, number> };
  const net = { ...rest, ...(counters ?? {}) } as unknown as SandboxNet;
  const marks: Array<[string, ParamMark]> = [];
  for (const p of Object.keys(pkg.parameters)) {
    const pm = pkg.parameters[p]!;
    const m = unmark(pm);
    if (m === null) continue;
    // a mark in an agent's package says which number it refers to (`value`) — that is the
    // measured number. Without `at` the import bound EVERY mark to the file's number with a warning "marks without their own number".
    // The binding happens only if the model number matches the mark value (otherwise — the earlier warning); `at` is
    // the effective number (with a λ profile — the profile mean), as for constructor marks
    const v = paramValue(net, p);
    if (m.at === undefined && pm.legacy0x?.tag === undefined && pm.value?.kind === 'point' && v !== undefined && sameMarkedNumber(p, v, pm.value.value)) {
      const at = markedNumber(net, p);
      if (at !== undefined) m.at = at;
    }
    marks.push([p, m]);
  }
  if (marks.length > 0) net.params = Object.fromEntries(marks);
  if (pkg.journalImport !== undefined) {
    net.provenance = {
      ...pkg.journalImport,
      assumptions: pkg.assumptions.filter((a) => a.origin === 'log-import').map((a) => a.text),
    } as SandboxProvenance;
  }
  return {
    kind: SANDBOX_EXPORT_KIND,
    version: SANDBOX_EXPORT_VERSION,
    net,
    positions: pkg.view?.positions ?? {},
    ...(pkg.view?.people !== undefined ? { people: pkg.view.people } : {}),
  };
}
