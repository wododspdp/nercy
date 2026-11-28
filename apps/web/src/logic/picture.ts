/**
 * PICTURE MODE — the data behind the founder's one-screen view (`ops view`, `?picture=1`).
 *
 * Pure functions: a model package (+ the existing `ops explain` and `ops next --json` envelopes, when present) in,
 * a plain description of the map out. Nothing here computes a new number: values come from the model, findings
 * from the explain/next outputs as they are.
 *
 * EVIDENCE OF A NUMBER — the same rule as VOI, readiness and agent-fit (`isMeasured` / `meaningOf`):
 *   · gap      — `meaningOf(net, path).status === 'gap'` (marked "not set", or the mark has no number);
 *   · measured — `isMeasured(net, path)` (marked measured / from a log, or confirmed);
 *   · assumed  — everything else, including a number with no mark at all ("source not stated")
 *                and a number edited in this copy (an edit cuts the link to its source).
 *
 * EVIDENCE OF A STEP — the worst of its numbers: any gap → gap; all measured → measured; otherwise assumed.
 * A step without own numbers has no evidence colour (null). Numbers of a step: the step's paths from
 * `markablePaths` (`<id>.serviceMean`, `<id>.serviceCv`, `<id>.servers`, `<id>.to.<next>`, `<id>.rate`, transit
 * `<id>.meanTime/.cv`); the entry node gets the `source.*` and `class.*` paths.
 */
import type { SandboxNet } from './sandbox.js';
import { markablePaths } from './assumptions.js';
import { paramValue } from './param-marks.js';
import { isMeasured } from './search.js';
import { meaningOf, type ModelPackage } from '../contract/migrate.js';
import type { SourceTag } from './vars/types.js';

export type Evidence = 'measured' | 'assumed' | 'gap';
export const EVIDENCE_LABEL: Record<Evidence, string> = { measured: 'измерено', assumed: 'допущение', gap: 'пробел' };
export const EVIDENCE_HINT: Record<Evidence, string> = {
  measured: 'число из замера или журнала',
  assumed: 'число предположено, не измерено',
  gap: 'числа нет — его надо узнать',
};

/** where the number came from — what the package says, as is */
export interface NumberSource {
  /** `parameters[path]` exists in the package */
  marked: boolean;
  /** package `source` (measurement / log / interview / … / assumed / unset); null — the number has no mark */
  source: string | null;
  status: string | null;
  confidence: string | null;
  note?: string;
  date?: string;
  sources?: SourceTag[];
  evidenceIds?: string[];
  /** package assumptions that name this path */
  assumptions: Array<{ id: string; text: string }>;
  /** edited in this in-memory copy (not saved) */
  edited: boolean;
}

export interface PicNumber {
  path: string;
  label: string;
  value: number | undefined;
  display: string;
  /** what the raw value is measured in (the knob edits the raw value): "ч", "доля 0…1", "" */
  rawUnit: string;
  evidence: Evidence;
  source: NumberSource;
}

export type Counts = Record<Evidence, number>;
export type PicNodeKind = 'source' | 'step' | 'transit' | 'sink' | 'other';

export interface PicFinding { kind: string; text: string; from: 'explain' | 'next' }

export interface PicNode {
  id: string;
  label: string;
  kind: PicNodeKind;
  department?: string;
  evidence: Evidence | null;
  counts: Counts;
  numbers: PicNumber[];
  bottleneck: boolean;
  findings: PicFinding[];
  layer: number;
  order: number;
}

export interface PicEdge { from: string; to: string; share: number | undefined; back: boolean }

export interface HeadlineItem { key: string; label: string; value: string; note?: string; zone?: string }

export interface ExplainView {
  bottleneck: { id: string; label: string | null; rho: number | null } | null;
  headline: HeadlineItem[];
  /** how it was computed: tool, engine, replications, seed — the source of every explain number */
  basis: string;
}

export interface NextView {
  score: number | null;
  parts: Array<{ id: string; label: string; score: number | null; weight: number | null; why: string }>;
  quests: Array<{ title: string; steps: string[]; command?: string }>;
  missing: Array<{ what: string; why: string; askFounder?: string; howToGet?: string }>;
  locked: Array<{ claimId: string; claim: string; needs: string[] }>;
  sticksOut: Array<{ kind: string; step?: string; text: string }>;
  basis: string;
}

export interface Picture {
  title: string;
  timeUnit: string;
  nodes: PicNode[];
  edges: PicEdge[];
  layers: number;
  totals: Counts;
  explain: ExplainView | null;
  next: NextView | null;
}

export const SOURCE_WORD: Record<string, string> = {
  measurement: 'замер',
  log: 'журнал (выгрузка)',
  interview: 'со слов (интервью)',
  document: 'документ',
  expert: 'оценка эксперта',
  assumed: 'допущение',
  vendor_promise: 'обещание поставщика',
  unset: 'не задано',
  reconstructed: 'восстановлено',
};

/* ── evidence ───────────────────────────────────────────────────────── */

/** evidence of one number (see the header) */
export function numberEvidence(net: SandboxNet, path: string, edited = false): Evidence {
  if (meaningOf(net, path).status === 'gap') return 'gap';
  if (edited) return 'assumed';
  return isMeasured(net, path) ? 'measured' : 'assumed';
}

/** evidence of a step — the worst of its numbers; null when it has no numbers */
export function stepEvidence(ev: readonly Evidence[]): Evidence | null {
  if (ev.length === 0) return null;
  if (ev.includes('gap')) return 'gap';
  return ev.every((e) => e === 'measured') ? 'measured' : 'assumed';
}

export function countEvidence(ev: readonly Evidence[]): Counts {
  const c: Counts = { measured: 0, assumed: 0, gap: 0 };
  for (const e of ev) c[e] += 1;
  return c;
}

/* ── number labels ──────────────────────────────────────────────────── */

const MINUTES_PER: Record<string, number> = { minute: 1, hour: 60, day: 1440, week: 10080 };
const UNIT_WORD: Record<string, string> = { minute: 'мин', hour: 'ч', day: 'дн', week: 'нед' };

const fmt = (x: number, digits = 2): string => {
  const r = Number(x.toFixed(digits));
  return r.toLocaleString('ru-RU', { maximumFractionDigits: digits });
};

/** a duration in model time units → words a founder reads ("≈ 20 мин", "24 ч") */
export function durationWords(value: number, timeUnit: string): string {
  const per = MINUTES_PER[timeUnit];
  if (per === undefined) return `${fmt(value)} ${timeUnit}`;
  const min = value * per;
  if (min < 120) return `${fmt(min, min < 10 ? 1 : 0)} мин`;
  if (min < 48 * 60) return `${fmt(min / 60, 1)} ч`;
  return `${fmt(min / 1440, 1)} дн`;
}

function nodeLabelOf(net: SandboxNet, id: string): string {
  if (id === 'SINK') return 'Выход';
  return net.stations.find((s) => s.id === id)?.label
    ?? net.transits?.find((t) => t.id === id)?.label
    ?? id;
}

/** human label and display of a number by its path */
export function numberLabel(net: SandboxNet, path: string, value: number | undefined, timeUnit: string): { label: string; display: string } {
  const v = value;
  const none = '—';
  const per = UNIT_WORD[timeUnit] ?? timeUnit;
  const field = path.slice(path.lastIndexOf('.') + 1);
  const share = /\.to\.(.+)$/.exec(path);
  if (share !== null) return { label: `дальше → «${nodeLabelOf(net, share[1]!)}»`, display: v === undefined ? none : `${fmt(v * 100, 1)}%` };
  if (path === 'source.lambda') return { label: 'Сколько заявок приходит', display: v === undefined ? none : `${fmt(v)} в ${per}` };
  if (path === 'source.cv') return { label: 'Неровность прихода', display: v === undefined ? none : fmt(v) };
  if (/^class\..+\.share$/.test(path)) return { label: `Доля типа «${path.slice(6, -6)}»`, display: v === undefined ? none : `${fmt(v * 100, 1)}%` };
  if (/^class\..+\.lambda$/.test(path)) return { label: `Поток типа «${path.slice(6, -7)}»`, display: v === undefined ? none : `${fmt(v)} в ${per}` };
  if (/^class\..+\.serviceMean$/.test(path)) return { label: `Время типа «${path.slice(6, -12)}»`, display: v === undefined ? none : durationWords(v, timeUnit) };
  if (/^class\..+\.late(Shift|Scale)$/.test(path)) return { label: `Опоздания «${path.slice(6, path.lastIndexOf('.'))}» (${field === 'lateShift' ? 'сдвиг' : 'размах'})`, display: v === undefined ? none : durationWords(v, timeUnit) };
  if (path === 'costs.unitsPerWeek') return { label: 'Единиц времени в неделе', display: v === undefined ? none : fmt(v) };
  switch (field) {
    case 'serviceMean': return { label: 'Время на одну заявку', display: v === undefined ? none : durationWords(v, timeUnit) };
    case 'meanTime': return { label: 'Сколько длится', display: v === undefined ? none : durationWords(v, timeUnit) };
    case 'serviceCv': case 'cv': return { label: 'Разброс времени', display: v === undefined ? none : fmt(v) };
    case 'servers': return { label: 'Сколько мест работает', display: v === undefined ? none : fmt(v, 0) };
    case 'rate': return { label: 'Ставка', display: v === undefined ? none : fmt(v) };
    default: return { label: path, display: v === undefined ? none : fmt(v) };
  }
}

/* ── layout ─────────────────────────────────────────────────────────── */

/** layered layout: BFS depth from the entry; an edge to a node at the same or an earlier layer is a "back" edge */
export function layout(ids: readonly string[], edges: ReadonlyArray<{ from: string; to: string }>, entry: string): { layer: Map<string, number>; order: Map<string, number>; back: Set<string> } {
  const out = new Map<string, string[]>();
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  const layer = new Map<string, number>([[entry, 0]]);
  const queue = [entry];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nx of out.get(cur) ?? []) {
      if (nx === 'SINK' || layer.has(nx)) continue;
      layer.set(nx, layer.get(cur)! + 1);
      queue.push(nx);
    }
  }
  // unreachable nodes go after the reachable ones (still shown — a broken route is a finding, not a reason to hide)
  let max = Math.max(0, ...layer.values());
  for (const id of ids) if (!layer.has(id) && id !== 'SINK') layer.set(id, ++max);
  if (ids.includes('SINK')) layer.set('SINK', max + 1);
  const order = new Map<string, number>();
  const filled = new Map<number, number>();
  for (const id of ids) {
    const l = layer.get(id)!;
    const k = filled.get(l) ?? 0;
    order.set(id, k);
    filled.set(l, k + 1);
  }
  const back = new Set<string>();
  for (const e of edges) if ((layer.get(e.to) ?? 0) <= (layer.get(e.from) ?? 0)) back.add(`${e.from}>${e.to}`);
  return { layer, order, back };
}

/* ── reading the explain / next envelopes (shape-tolerant: the files come from disk) ── */

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

function basisOf(doc: Record<string, unknown>, file: string): string {
  const m = isObj(doc['meta']) ? doc['meta'] : {};
  const parts = [str(m['tool']) ?? 'ops', `движок ${str(m['engine']) ?? '?'}`];
  if (num(m['replications']) !== null) parts.push(`повторов ${num(m['replications'])}`);
  if (num(m['seed']) !== null) parts.push(`seed ${num(m['seed'])}`);
  return `${parts.join(', ')} — ${file}`;
}

/** `ops explain` envelope → what the picture shows; null — no file, or not an ok envelope */
export function readExplain(doc: unknown, file = 'out/explain.json'): ExplainView | null {
  if (!isObj(doc) || doc['status'] !== 'ok' || !isObj(doc['result'])) return null;
  const r = doc['result'];
  const b = isObj(r['bottleneck']) ? r['bottleneck'] : null;
  const headline: HeadlineItem[] = [];
  for (const h of arr(r['headline'])) {
    if (!isObj(h) || str(h['label']) === undefined || str(h['value']) === undefined) continue;
    headline.push({ key: str(h['key']) ?? '', label: str(h['label'])!, value: str(h['value'])!, ...(str(h['note']) !== undefined ? { note: str(h['note'])! } : {}), ...(str(h['zone']) !== undefined ? { zone: str(h['zone'])! } : {}) });
  }
  return {
    bottleneck: b !== null && str(b['id']) !== undefined ? { id: str(b['id'])!, label: str(b['label']) ?? null, rho: num(b['rho']) } : null,
    headline,
    basis: basisOf(doc, file),
  };
}

/** `ops next --json` envelope (docs/agent/INTERFACE.md) → what the side panel shows; null — no file / not ok */
export function readNext(doc: unknown, file = 'out/next.json'): NextView | null {
  if (!isObj(doc) || !isObj(doc['result'])) return null;
  const r = doc['result'];
  const c = isObj(r['completeness']) ? r['completeness'] : {};
  return {
    score: num(c['score']),
    parts: arr(c['parts']).filter(isObj).map((p) => ({ id: str(p['id']) ?? '', label: str(p['label']) ?? str(p['id']) ?? '', score: num(p['score']), weight: num(p['weight']), why: str(p['why']) ?? '' })),
    quests: arr(r['quests']).filter(isObj).map((q) => ({
      title: str(q['title']) ?? '',
      steps: arr(q['steps']).map((s) => (typeof s === 'string' ? s : isObj(s) ? str(s['text']) ?? JSON.stringify(s) : String(s))),
      ...(str(q['command']) !== undefined ? { command: str(q['command'])! } : {}),
    })),
    missing: arr(r['missing']).filter(isObj).map((m) => ({
      what: str(m['what']) ?? '', why: str(m['why']) ?? '',
      ...(str(m['askFounder']) !== undefined ? { askFounder: str(m['askFounder'])! } : {}),
      ...(str(m['howToGet']) !== undefined ? { howToGet: str(m['howToGet'])! } : {}),
    })),
    locked: arr(r['locked']).filter(isObj).map((l) => ({ claimId: str(l['claimId']) ?? '', claim: str(l['claim']) ?? '', needs: arr(l['needs']).map(String) })),
    sticksOut: arr(r['sticksOut']).filter(isObj).map((s) => ({ kind: str(s['kind']) ?? 'other', ...(str(s['step']) !== undefined ? { step: str(s['step'])! } : {}), text: str(s['text']) ?? '' })),
    basis: basisOf(doc, file),
  };
}

/* ── the picture ────────────────────────────────────────────────────── */

export interface PictureInput {
  pkg: ModelPackage;
  /** the network of the package (unmigrate) — possibly with edits made in this copy */
  net: SandboxNet;
  edited?: ReadonlySet<string>;
  explain?: ExplainView | null;
  next?: NextView | null;
}

function sourceOf(pkg: ModelPackage, path: string, edited: boolean): NumberSource {
  const m = pkg.parameters?.[path] as unknown as (Record<string, unknown> | undefined);
  const assumptions = (pkg.assumptions ?? [])
    .filter((a) => { const ps = (a as unknown as { paths?: unknown }).paths; return Array.isArray(ps) && ps.includes(path); })
    .map((a) => ({ id: a.id, text: a.text }));
  if (m === undefined) return { marked: false, source: null, status: null, confidence: null, assumptions, edited };
  return {
    marked: true,
    source: str(m['source']) ?? null,
    status: str(m['status']) ?? null,
    confidence: str(m['confidence']) ?? null,
    ...(str(m['note']) !== undefined ? { note: str(m['note'])! } : {}),
    ...(str(m['date']) !== undefined ? { date: str(m['date'])! } : {}),
    ...(Array.isArray(m['sources']) ? { sources: m['sources'] as SourceTag[] } : {}),
    ...(Array.isArray(m['evidence']) ? { evidenceIds: (m['evidence'] as unknown[]).map(String) } : {}),
    assumptions,
    edited,
  };
}

/** paths of a node: `<id>.` prefix; the entry gets `source.*` and `class.*` */
function ownerOf(path: string, ids: ReadonlySet<string>): string | null {
  if (path.startsWith('source.') || path.startsWith('class.')) return 'IN';
  const dot = path.indexOf('.');
  if (dot < 0) return null;
  const id = path.slice(0, dot);
  return ids.has(id) ? id : null;
}

export function picturePaths(net: SandboxNet): string[] {
  const paths = markablePaths(net);
  // with a λ(t) profile `markablePaths` leaves the flow out; the flow is still the number the founder asks about (as in search.ts)
  if (!paths.includes('source.lambda')) paths.push('source.lambda');
  // a pool step gets its people from the pool: its own `servers` is not used by the run — not shown as a number
  return paths.filter((p) => {
    const m = /^(.+)\.servers$/.exec(p);
    return m === null || net.stations.find((s) => s.id === m[1])?.staffedBy !== 'pool';
  });
}

export function buildPicture(inp: PictureInput): Picture {
  const { pkg, net } = inp;
  const edited = inp.edited ?? new Set<string>();
  const timeUnit = String((pkg.model as { timeUnit?: unknown }).timeUnit ?? 'hour');
  const explain = inp.explain ?? null;
  const next = inp.next ?? null;

  const ids: string[] = ['IN', ...net.stations.map((s) => s.id), ...(net.transits ?? []).map((t) => t.id)];
  const edges: Array<{ from: string; to: string; share: number | undefined }> = [];
  const route = net.source.route ?? net.stations[0]?.id;
  if (route !== undefined) edges.push({ from: 'IN', to: route, share: undefined });
  const multi = (outs: ReadonlyArray<{ to: string }>) => outs.length >= 2;
  for (const s of net.stations) for (const e of s.out) edges.push({ from: s.id, to: e.to, share: multi(s.out) ? e.prob : undefined });
  for (const t of net.transits ?? []) for (const e of t.out) edges.push({ from: t.id, to: e.to, share: multi(t.out) ? e.prob : undefined });
  for (const e of edges) if (!ids.includes(e.to)) ids.push(e.to);

  const known = new Set(ids);
  const byNode = new Map<string, PicNumber[]>();
  for (const path of picturePaths(net)) {
    const owner = ownerOf(path, known);
    if (owner === null) continue;
    const value = paramValue(net, path);
    const isEdited = edited.has(path);
    const { label, display } = numberLabel(net, path, value, timeUnit);
    const rawUnit = /\.(serviceMean|meanTime|late(Shift|Scale))$/.test(path) ? `${UNIT_WORD[timeUnit] ?? timeUnit}`
      : /\.to\.|\.share$/.test(path) ? 'доля 0…1' : /^(source|class\..+)\.lambda$/.test(path) ? `в ${UNIT_WORD[timeUnit] ?? timeUnit}` : '';
    const n: PicNumber = { path, label, value, display, rawUnit, evidence: numberEvidence(net, path, isEdited), source: sourceOf(pkg, path, isEdited) };
    byNode.set(owner, [...(byNode.get(owner) ?? []), n]);
  }

  const { layer, order, back } = layout(ids, edges, 'IN');
  const findingsOf = (id: string): PicFinding[] => {
    const f: PicFinding[] = [];
    if (explain?.bottleneck?.id === id) f.push({ kind: 'bottleneck', text: explain.headline.find((h) => h.key === 'bottleneck')?.note ?? 'затор по прогону', from: 'explain' });
    for (const s of next?.sticksOut ?? []) if (s.step === id) f.push({ kind: s.kind, text: s.text, from: 'next' });
    return f;
  };
  const nodes: PicNode[] = ids.map((id) => {
    const st = net.stations.find((s) => s.id === id);
    const tr = net.transits?.find((t) => t.id === id);
    const kind: PicNodeKind = id === 'IN' ? 'source' : id === 'SINK' ? 'sink' : st !== undefined ? 'step' : tr !== undefined ? 'transit' : 'other';
    const numbers = byNode.get(id) ?? [];
    const ev = numbers.map((n) => n.evidence);
    const findings = findingsOf(id);
    const department = st?.department ?? tr?.department;
    return {
      id,
      label: id === 'IN' ? 'Вход: заявки' : nodeLabelOf(net, id),
      kind,
      ...(department !== undefined ? { department } : {}),
      evidence: stepEvidence(ev),
      counts: countEvidence(ev),
      numbers,
      bottleneck: findings.some((f) => f.kind === 'bottleneck'),
      findings,
      layer: layer.get(id) ?? 0,
      order: order.get(id) ?? 0,
    };
  });
  const all = nodes.flatMap((n) => n.numbers.map((x) => x.evidence));
  return {
    title: String((pkg.manifest as { title?: unknown }).title ?? pkg.manifest.packageId),
    timeUnit,
    nodes,
    edges: edges.map((e) => ({ ...e, back: back.has(`${e.from}>${e.to}`) })),
    layers: Math.max(0, ...nodes.map((n) => n.layer)) + 1,
    totals: countEvidence(all),
    explain,
    next,
  };
}
