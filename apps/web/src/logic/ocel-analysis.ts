/**
 * End-to-end analysis of OCEL 2.0: log → map, parameters, bottleneck, anomalies, replay,
 * people, loops.
 *
 * Module rules:
 *  • it knows nothing about a particular log: no type names, no activities, no thresholds tuned to a reference;
 *    everything is derived from the log itself by general rules written next to each function;
 *  • where the tool already has a mechanism, it is used (`routesOf`, `fitDistribution`,
 *    `peopleMatrixFromLog`, `serviceCandidates`, `logMetrics` + `loopCandidates`);
 *  • randomness comes only through a seed (mulberry32): the same seed gives the same answer.
 *
 * Time is in hours.
 */
import type { CoreRule, RuleCategory } from './core-rules.js';
import { resolveRules } from './core-rules.js';
import { mulberry32 } from '@ops/core';
import type { Ocel, OcelEvent } from './ocel.js';
import { ms, routesOf, actorValue } from './ocel.js';
import { fitDistribution, type Fit } from './log-map.js';
import { peopleMatrixFromLog } from './layers/people.js';
import { logMetrics, loopCandidates, laggedLinks, LITTLE_METRICS, type LogSeries, type LaggedLink, type LoopCandidate } from './log-loops.js';

const H = 3600 * 1000;
const WEEK_H = 24 * 7;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/* ───────────── basic computations ───────────── */

/** Percentile with linear interpolation (like numpy.percentile, method linear). */
export function percentile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const stats = (xs: readonly number[]) => ({ mean: mean(xs), p50: percentile(xs, 0.5), p90: percentile(xs, 0.9) });

export interface Step { t: number; type: string; id: string }

/**
 * The life of every object: events by E2O (an event listing the object twice counts once), in time order,
 * equal times — by event id (the definition of the "main route").
 */
export function lifelines(m: Ocel, keep: (e: OcelEvent) => boolean = () => true): Map<string, Step[]> {
  const out = new Map<string, Step[]>();
  for (const e of m.events) {
    if (!keep(e)) continue;
    const t = ms(e.time);
    for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      const l = out.get(oid);
      const s = { t, type: e.type, id: e.id };
      if (l === undefined) out.set(oid, [s]); else l.push(s);
    }
  }
  for (const l of out.values()) l.sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

export interface LogIndex {
  m: Ocel;
  typeOf: Map<string, string>;
  life: Map<string, Step[]>;
  /** object type → ids of the objects of this type that have at least one event */
  withEvents: Map<string, string[]>;
  t0: number;
  t1: number;
}

export function indexLog(m: Ocel): LogIndex {
  const typeOf = new Map(m.objects.map((o) => [o.id, o.type]));
  const life = lifelines(m);
  const withEvents = new Map<string, string[]>();
  for (const o of m.objects) if (life.has(o.id)) withEvents.set(o.type, [...(withEvents.get(o.type) ?? []), o.id]);
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const e of m.events) { const t = ms(e.time); if (t < t0) t0 = t; if (t > t1) t1 = t; }
  return { m, typeOf, life, withEvents, t0, t1 };
}

/* ───────────── map ───────────── */

/**
 * The main type is the type with the widest life cycle: the most DISTINCT activities;
 * ties — more events, then by name. A general rule: the flow that passes
 * through most of the process, not a reference list and not a resource.
 */
export function mainObjectType(ix: LogIndex): string {
  const acts = activitiesPerType(ix);
  const evs = new Map<string, number>();
  for (const [type, ids] of ix.withEvents) evs.set(type, ids.reduce((a, id) => a + ix.life.get(id)!.length, 0));
  return [...acts.keys()].sort((a, b) => acts.get(b)!.length - acts.get(a)!.length || evs.get(b)! - evs.get(a)! || (a < b ? -1 : 1))[0]!;
}

/**
 * Candidates for the main type — a hint for the human, not a decision. The order follows the rule "the widest
 * life cycle" (more distinct steps, then more events); the arguments are numbers from the log.
 */
export function mainTypeCandidates(ix: LogIndex, top = 5): Array<{ type: string; reasons: string[] }> {
  const acts = activitiesPerType(ix);
  const evs = new Map<string, number>();
  for (const [type, ids] of ix.withEvents) evs.set(type, ids.reduce((a, id) => a + ix.life.get(id)!.length, 0));
  return [...acts.keys()]
    .sort((a, b) => acts.get(b)!.length - acts.get(a)!.length || evs.get(b)! - evs.get(a)! || (a < b ? -1 : 1))
    .slice(0, top)
    .map((type) => ({
      type,
      reasons: [
        `${acts.get(type)!.length} разных шагов`,
        `${evs.get(type)} событий`,
        `${ix.withEvents.get(type)!.length} объектов с событиями`,
      ],
    }));
}

export function activitiesPerType(ix: LogIndex): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  for (const [type, ids] of ix.withEvents) {
    const s = new Set<string>();
    for (const id of ids) for (const st of ix.life.get(id)!) s.add(st.type);
    out.set(type, s);
  }
  return new Map([...out].map(([k, v]) => [k, [...v].sort()]));
}

/** The most frequent non-empty route variant (the tool's `routesOf` mechanism). */
export function mainRoute(ix: LogIndex, type: string): string[] {
  const { variants } = routesOf(ix.m, type);
  return variants.find((v) => v.route.length > 0)?.route ?? [];
}

/** Transitions "B right after A" for objects of a type. */
export function transitions(ix: LogIndex, type: string): Array<[string, string]> {
  const s = new Set<string>();
  for (const id of ix.withEvents.get(type) ?? []) {
    const l = ix.life.get(id)!;
    for (let i = 1; i < l.length; i++) s.add(JSON.stringify([l[i - 1]!.type, l[i]!.type]));
  }
  return [...s].sort().map((x) => JSON.parse(x) as [string, string]);
}

/**
 * Type links FROM THE DATA: O2O (both ends in the file) or a shared event. Unordered pairs of DIFFERENT
 * types (a "pair of types" is a type↔type link; a link between objects of the same type is not one).
 */
export function objectTypeLinks(ix: LogIndex): Array<{ a: string; b: string; source: 'data' }> {
  const s = new Set<string>();
  const add = (x: string, y: string): void => { if (x !== y) s.add(JSON.stringify(x < y ? [x, y] : [y, x])); };
  for (const o of ix.m.objects) for (const r of o.relationships) { const t = ix.typeOf.get(r.objectId); if (t !== undefined) add(o.type, t); }
  for (const e of ix.m.events) {
    const ts = [...new Set(e.relationships.map((r) => ix.typeOf.get(r.objectId)).filter((t): t is string => t !== undefined))];
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) add(ts[i]!, ts[j]!);
  }
  return [...s].sort().map((x) => { const [a, b] = JSON.parse(x) as [string, string]; return { a, b, source: 'data' as const }; });
}

/* ───────────── parameters ───────────── */

export interface DistOut { family: string; params: Record<string, unknown> }

/** Quantiles p1…p99 — a computable CDF for any sample. */
export function quantiles99(xs: readonly number[]): Record<string, number> {
  const q: Record<string, number> = {};
  // one sort instead of 99 — the same formula as `percentile`
  const s = [...xs].sort((a, b) => a - b);
  for (let p = 1; p <= 99; p++) {
    if (s.length === 0) { q[`p${p}`] = NaN; continue; }
    const pos = (s.length - 1) * (p / 100);
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, s.length - 1);
    q[`p${p}`] = s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
  }
  return q;
}

/**
 * Distribution: the tool's automatic fit (`fitDistribution`: exponential / lognormal / constant,
 * chosen by KS). If the best candidate is rejected by KS (α = 0.05) — "empirical". Quantiles p1…p99
 * are always attached. Fewer than 20 observations — quantiles only.
 */
export function distribution(xs: readonly number[]): DistOut {
  const q = quantiles99(xs);
  let best: Fit | undefined;
  try { best = fitDistribution(xs.filter((x) => x >= 0))[0]; } catch { best = undefined; }
  if (best === undefined || !best.fits) return { family: 'empirical', params: { quantiles_h: q } };
  if (best.kind === 'exponential') return { family: 'exponential', params: { mean_h: best.mean, quantiles_h: q } };
  if (best.kind === 'deterministic') return { family: 'deterministic', params: { value_h: best.mean, quantiles_h: q } };
  const sigma = Math.sqrt(Math.log(1 + best.cv * best.cv));
  return { family: 'lognormal', params: { mu: Math.log(best.mean) - sigma * sigma / 2, sigma, quantiles_h: q } };
}

/** Boundary of the fitting window: the first event + fraction × the window length. */
export const cutoffOf = (ix: LogIndex, fraction: number): number => ix.t0 + fraction * (ix.t1 - ix.t0);

/** A log of only the events strictly before `t` (all objects are kept): for conclusions over the fitting window. */
export function beforeLog(m: Ocel, t: number): Ocel {
  return { ...m, events: m.events.filter((e) => ms(e.time) < t) };
}

/** Neighbours of an object: shared events and O2O in both directions (dangling references were already removed by the import). */
export function neighbours(ix: LogIndex): Map<string, Set<string>> {
  const nb = new Map<string, Set<string>>();
  const link = (x: string, y: string): void => {
    if (x === y) return;
    const a = nb.get(x) ?? new Set<string>(); a.add(y); nb.set(x, a);
    const b = nb.get(y) ?? new Set<string>(); b.add(x); nb.set(y, b);
  };
  for (const o of ix.m.objects) for (const r of o.relationships) if (ix.typeOf.has(r.objectId)) link(o.id, r.objectId);
  for (const e of ix.m.events) { const os = [...new Set(e.relationships.map((r) => r.objectId))]; for (let i = 0; i < os.length; i++) for (let j = i + 1; j < os.length; j++) link(os[i]!, os[j]!); }
  return nb;
}

/**
 * Incoming flow: for every object of the main type, among itself and the objects related to
 * it, the one whose first event is the earliest is taken (a tie — the main-type object itself);
 * the type that wins by majority is what "arrives first" and starts the case.
 * Resource types are not candidates: a resource does not "arrive", it existed before the case (a test caught this:
 * a warehouse worker who lives through the whole log is always "earlier" than a new order).
 */
export function entryType(ix: LogIndex, main: string, before = Infinity, nb = neighbours(ix), exclude?: ReadonlySet<string>): string {
  const first = (id: string): number => ix.life.get(id)?.[0]?.t ?? Infinity;
  // what lives through the whole log does not "arrive" — neither a resource nor a reference list (product, customer):
  // a type with a median lifetime ≥ ½ of the window is not a candidate (the main type always is).
  // With the analyst's decisions ONLY what is confirmed is excluded (resources and "not a case") — a long-lived
  // type without confirmation is not dropped silently; without decisions — the heuristic (resources + long-lived, the fallback path)
  const res = new Set([...(exclude ?? [...resourceTypes(ix, main), ...longLived(ix)])].filter((t) => t !== main));
  const votes = new Map<string, number>();
  // only main-type objects that arrived before the boundary of the fitting window
  for (const id of (ix.withEvents.get(main) ?? []).filter((x) => first(x) < before)) {
    let best = id;
    for (const x of nb.get(id) ?? []) if (!res.has(ix.typeOf.get(x)!) && first(x) < first(best)) best = x;
    const t = ix.typeOf.get(best)!;
    votes.set(t, (votes.get(t) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1] || (a[0] === main ? -1 : b[0] === main ? 1 : a[0] < b[0] ? -1 : 1))[0]?.[0] ?? main;
}

/** Types whose objects live long: the median lifetime ≥ ½ of the log window. */
export function longLived(ix: LogIndex): string[] {
  const out: string[] = [];
  for (const [type, ids] of ix.withEvents) {
    const span = percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.at(-1)!.t - l[0]!.t; }), 0.5);
    if (span >= 0.5 * (ix.t1 - ix.t0)) out.push(type);
  }
  return out.sort();
}

/** Interarrival times: differences of neighbouring first events of objects of a type (first < `before`), h. */
export function interarrivals(ix: LogIndex, type: string, before = Infinity): number[] {
  return interarrivalSpans(ix, type, before).map((s) => (s.b - s.a) / H);
}

/** Waiting before an activity: time since the previous event of the same object (event < `before`), h. */
export function waitsBefore(ix: LogIndex, type: string, before = Infinity): Map<string, Array<{ id: string; h: number; a: number; b: number }>> {
  const out = new Map<string, Array<{ id: string; h: number; a: number; b: number }>>();
  for (const id of ix.withEvents.get(type) ?? []) {
    const l = ix.life.get(id)!;
    for (let i = 1; i < l.length; i++) {
      if (l[i]!.t >= before) break;
      out.set(l[i]!.type, [...(out.get(l[i]!.type) ?? []), { id, h: (l[i]!.t - l[i - 1]!.t) / H, a: l[i - 1]!.t, b: l[i]!.t }]);
    }
  }
  return out;
}

export interface Calendar { working_weekdays: string[]; working_hours: number[] }

/**
 * "Working hours since the epoch" by the calendar — W(t). Working hours between a and b are
 * W(b) − W(a): the length of the intersection of [a, b] with the working hours of working days (UTC). A weekly template of
 * 168 hours starting from hour 0 of the epoch (1970-01-01 is a Thursday), and prefix sums.
 */
export function workingClock(cal: Calendar): (t: number) => number {
  const days = new Set(cal.working_weekdays);
  const hours = new Set(cal.working_hours);
  const pat = Array.from({ length: 168 }, (_, i) => (days.has(WEEKDAYS[(4 + Math.floor(i / 24)) % 7]!) && hours.has(i % 24) ? 1 : 0));
  const pre = [0];
  for (const x of pat) pre.push(pre.at(-1)! + x);
  const perWeek = pre[168]!;
  return (t: number): number => {
    const hAbs = t / H;
    const h = Math.floor(hAbs);
    const w = Math.floor(h / 168);
    const r = h - w * 168;
    return w * perWeek + pre[r]! + pat[r]! * (hAbs - h);
  };
}

/** The calendar is partial — there are non-working weekdays or hours. */
export const partialCalendar = (cal: Calendar): boolean => cal.working_weekdays.length < 7 || cal.working_hours.length < 24;

/**
 * Distribution of the spans [a, b] taking the calendar into account. Fitted in working hours and in
 * calendar hours; `calendar_modulated` if the calendar is partial and in working time the model is not
 * rejected by KS and is better than the calendar one (or the calendar one is rejected). Quantiles are always in calendar hours.
 */
export function distributionCal(spans: ReadonlyArray<{ a: number; b: number }>, cal: Calendar): DistOut {
  const raw = spans.map((s) => (s.b - s.a) / H);
  const plain = distribution(raw);
  if (!partialCalendar(cal)) return plain;
  const W = workingClock(cal);
  const wt = spans.map((s) => W(s.b) - W(s.a));
  let bw: Fit | undefined;
  let br: Fit | undefined;
  try { bw = fitDistribution(wt)[0]; } catch { bw = undefined; }
  try { br = fitDistribution(raw)[0]; } catch { br = undefined; }
  if (bw === undefined || !preferWorkingTime(bw, br)) return plain;
  const base = bw.kind === 'exponential' ? { mean_h: bw.mean }
    : bw.kind === 'deterministic' ? { value_h: bw.mean }
      : (() => { const sg = Math.sqrt(Math.log(1 + bw.cv * bw.cv)); return { mu: Math.log(bw.mean) - sg * sg / 2, sigma: sg }; })();
  return { family: 'calendar_modulated', params: { base_family: bw.kind, base_params: base, calendar_ref: '3_params.calendar', quantiles_h: quantiles99(raw) } };
}

/** Choice of working time: the model in working hours is not rejected by KS and is no worse than a fitting calendar one. */
export function preferWorkingTime(working: Fit, calendarTime?: Fit): boolean {
  return working.fits && !(calendarTime !== undefined && calendarTime.fits && calendarTime.ks <= working.ks);
}

/** Arrival spans: neighbouring first events of objects of a type (first < `before`), ms. */
export function interarrivalSpans(ix: LogIndex, type: string, before = Infinity): Array<{ a: number; b: number }> {
  const firsts = (ix.withEvents.get(type) ?? []).map((id) => ix.life.get(id)![0]!.t).filter((t) => t < before).sort((a, b) => a - b);
  return firsts.slice(1).map((b, i) => ({ a: firsts[i]!, b }));
}

/** Calendar: weekdays and hours (UTC) with a share of events ≥ 2 % (event < `before`). */
export function calendar(ix: LogIndex, before = Infinity): { working_weekdays: string[]; working_hours: number[] } {
  const d = new Array<number>(7).fill(0);
  const h = new Array<number>(24).fill(0);
  let n = 0;
  for (const e of ix.m.events) {
    const t = ms(e.time);
    if (t >= before) continue;
    const dt = new Date(t);
    d[dt.getUTCDay()]!++;
    h[dt.getUTCHours()]!++;
    n++;
  }
  const order = [1, 2, 3, 4, 5, 6, 0];
  return {
    working_weekdays: order.filter((i) => n > 0 && d[i]! / n >= 0.02).map((i) => WEEKDAYS[i]!),
    working_hours: h.map((c, i) => (n > 0 && c / n >= 0.02 ? i : -1)).filter((i) => i >= 0),
  };
}

/**
 * Resource types: an object of the type repeatedly takes part in events of DIFFERENT objects of other types
 * (on average ≥ 5 distinct "neighbours" and ≥ 5 events per object) AND is reused over time —
 * the median lifetime of an object ≥ 50 % of the log window (a batch carrier —
 * a trip, an order — also collects many neighbours but lives briefly). The main type is never a resource.
 * A reference list must not become a resource, hence two more conditions:
 *  R1 "one per event" — in ≥ 90 % of the type's events there is exactly one object of this type (a reference list
 *     is enumerated as a list: several products in one event);
 *  R2 "does not start a case" — the share of pairs "object of the type × object of the MAIN type in the same event" where the event
 *     is the FIRST for the main-type object is ≤ 5 % (a performer carries out a step; a customer is present when the case
 *     is opened). Only the main type counts: a performer may create documents (an invoice at shipment).
 */
const resourceCache = new WeakMap<LogIndex, Map<string, string[]>>();

export function resourceTypes(ix: LogIndex, main: string): string[] {
  const cached = resourceCache.get(ix)?.get(main);
  if (cached !== undefined) return [...cached];
  const out: string[] = [];
  const byEvent = new Map<string, string[]>();
  for (const e of ix.m.events) byEvent.set(e.id, [...new Set(e.relationships.map((r) => r.objectId))].filter((o) => ix.typeOf.has(o)));
  const firstEv = new Map<string, string>();
  for (const [id, l] of ix.life) if (l.length > 0) firstEv.set(id, l[0]!.id);
  // R1 and R2 over events: type → [events with the type, of those with one object of the type, pairs, pairs at the opening]
  const r12 = new Map<string, [number, number, number, number]>();
  for (const [eid, objs] of byEvent) {
    const byType = new Map<string, number>();
    for (const o of objs) byType.set(ix.typeOf.get(o)!, (byType.get(ix.typeOf.get(o)!) ?? 0) + 1);
    for (const [t, k] of byType) {
      const acc = r12.get(t) ?? [0, 0, 0, 0];
      acc[0]++;
      if (k === 1) acc[1]++;
      for (const c of objs) {
        // the opening of a CASE is the first event of a main-type object (a performer may create documents)
        if (ix.typeOf.get(c) === t || ix.typeOf.get(c) !== main) continue;
        acc[2] += k;
        if (firstEv.get(c) === eid) acc[3] += k;
      }
      r12.set(t, acc);
    }
  }
  for (const [type, ids] of ix.withEvents) {
    if (type === main) continue;
    let nb = 0;
    let ev = 0;
    for (const id of ids) {
      const l = ix.life.get(id)!;
      ev += l.length;
      const s = new Set<string>();
      for (const st of l) for (const o of byEvent.get(st.id) ?? []) if (ix.typeOf.get(o) !== type) s.add(o);
      nb += s.size;
    }
    const span = percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.at(-1)!.t - l[0]!.t; }), 0.5);
    const [evN, oneN, pairN, startN] = r12.get(type) ?? [0, 0, 0, 0];
    const r1 = evN > 0 && oneN / evN >= 0.9;
    // no shared events with the main type — NOT recognized as a resource (a reference list must not become
    // a resource; "no pairs = satisfied" let a reference list in depending on the main type)
    const r2 = pairN > 0 && startN / pairN <= 0.05;
    if (nb / ids.length >= 5 && ev / ids.length >= 5 && span >= 0.5 * (ix.t1 - ix.t0) && r1 && r2) out.push(type);
  }
  out.sort();
  const m = resourceCache.get(ix) ?? new Map<string, string[]>();
  m.set(main, out);
  resourceCache.set(ix, m);
  return [...out];
}

/**
 * "Not a case" — a resource or a long-lived type (a reference list), other than the main one. For it
 * no rework cycle, anomalies or waiting before steps are reported: its "steps" are events of DIFFERENT cases.
 */
/** Types whose objects pass through their steps many times (the median of "events / distinct steps of the object" ≥ 5). */
export function repetitiveTypes(ix: LogIndex): string[] {
  return [...ix.withEvents].filter(([, ids]) => ids.length > 0 && percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.length / new Set(l.map((x) => x.type)).size; }), 0.5) >= 5).map(([t]) => t).sort();
}

/** "Not a case" candidates (a hint for the human): long-lived and repetitive types. */
export function nonCaseCandidates(ix: LogIndex, main?: string): string[] {
  const rep = new Set(repetitiveTypes(ix));
  return longLived(ix).filter((t) => rep.has(t) && t !== main);
}

export function nonCaseTypes(ix: LogIndex, main: string, confirmed: readonly string[] = []): Set<string> {
  // a long-lived type is "not a case" only if it also passes through its steps MANY TIMES
  // (the median over objects of "events of the object / distinct steps of THE OBJECT" ≥ 5: it serves many cases); otherwise
  // it is a long case. The denominator is the object's own steps: a rare step of one object does not lower the ratio for all
  const repetitive = (t: string): boolean => {
    const ids = ix.withEvents.get(t) ?? [];
    return ids.length > 0 && percentile(ids.map((id) => { const l = ix.life.get(id)!; return l.length / new Set(l.map((x) => x.type)).size; }), 0.5) >= 5;
  };
  // a resource type confirmed by a human is "not a case" (rework is not looked for in a resource)
  return new Set([...resourceTypes(ix, main), ...longLived(ix).filter(repetitive), ...confirmed].filter((t) => t !== main));
}

/* ───────────── bottleneck ───────────── */

/** Activities of the main type by their share of total waiting (load = the share). */
export function bottlenecks(ix: LogIndex, main: string, before = Infinity): Array<{ activity: string; load: number; totalH: number; n: number }> {
  const w = waitsBefore(ix, main, before);
  const tot = new Map([...w].map(([a, xs]) => [a, xs.reduce((s, x) => s + x.h, 0)]));
  const all = [...tot.values()].reduce((a, b) => a + b, 0);
  return [...tot].map(([activity, totalH]) => ({ activity, totalH, load: all > 0 ? totalH / all : 0, n: w.get(activity)!.length }))
    .sort((a, b) => b.totalH - a.totalH || (a.activity < b.activity ? -1 : 1));
}

/* ───────────── anomalies ───────────── */

export interface Anomaly { label: string; object_type: string; object_ids: string[]; count: number; evidence: string }

/**
 * Label of a system finding: by default —
 * "this is how the process works"; "the rule is not followed" — only with an EXTERNAL norm from the "Rules" layer (a procedure,
 * a contract, an interview) matched with the finding by subject (rule category ↔ detector) and by place (case kind / step / system).
 */
export type SystemKind = 'правило не соблюдается' | 'так устроен процесс';
const RULE: SystemKind = 'правило не соблюдается';
const PROC: SystemKind = 'так устроен процесс';
export type DetectorId = 'repeat' | 'skip' | 'tentacle' | 'wait' | 'order' | 'after-close' | 'unfinished' | 'multiplicity' | 'no-link' | 'sod';
/** Subject: which rule categories are matched against which detector. */
export const DETECTOR_CATEGORIES: Record<DetectorId, readonly RuleCategory[]> = {
  repeat: ['limit'], skip: ['order', 'routing'], tentacle: ['routing'], wait: ['deadline'], order: ['order'],
  'after-close': ['order'], unfinished: ['routing'], multiplicity: ['limit'], 'no-link': ['limit'], sod: ['sod'],
};
const DETECTOR = new WeakMap<Anomaly, DetectorId>();
/** Steps of a finding — as an explicit field: the quoted part of a label may also hold object types (multiplicity, "no related object"). */
const STEPS = new WeakMap<Anomaly, readonly string[]>();
/** Adjacent steps (for a skip — the subsequent ones): for them a rule is only a candidate, not a norm. */
const RELATED = new WeakMap<Anomaly, readonly string[]>();
export const stepsOf = (a: Anomaly): readonly string[] => STEPS.get(a) ?? [];
/** Which detector produced the finding (for matching with a norm); undefined — the object is not from anomalyScan. */
export const detectorOf = (a: Anomaly): DetectorId | undefined => DETECTOR.get(a);
/** An external source of a norm — a procedure/contract (document) or an interview; the log and analytics are the same data, a circle. */
const EXTERNAL_SOURCES: ReadonlySet<string> = new Set(['document', 'interview']);

/** The external norm for a finding: a written rule with a source that matched by subject and by place; otherwise undefined. */
export function matchNorm(a: Anomaly, det: DetectorId, norms: readonly CoreRule[], steps: readonly string[] = STEPS.get(a) ?? []): CoreRule | undefined {
  return normMatch(a, det, norms, steps).norm;
}

/**
 * Matching with a norm: a rule is usable if it is written, its source is external, its interpretation is confirmed, it is not
 * a recommendation, its reason is not dead, and its category belongs to this detector. A match by PLACE: the case kind = the object type
 * of the finding or a step of the finding (the explicit field, not the label), and the rule is not overridden by a senior one on that target.
 * A rule "for the whole system" does not label a finding by itself — it is only a candidate "check manually".
 */
export interface NormCandidate { rule: CoreRule; reason: string }
export function normMatch(a: Anomaly, det: DetectorId, norms: readonly CoreRule[], steps: readonly string[] = STEPS.get(a) ?? [], related: readonly string[] = RELATED.get(a) ?? []): { norm?: CoreRule; candidates: NormCandidate[] } {
  // a usable rule — written, the source is external, the interpretation is confirmed, not a recommendation, the reason is not dead
  const fit = norms.filter((r) => r.written && r.sources.some((x) => EXTERNAL_SOURCES.has(x.kind))
    && (r.interpretation === undefined || r.interpretationConfirmed === true)
    && r.hardness !== 'advice' && r.reasonAlive !== false);
  const usable = fit.filter((r) => DETECTOR_CATEGORIES[det].includes(r.category));
  // only usable rules override (of any category); "overridden" is per target and subject
  const overridden = new Map<string, string[]>();
  for (const g of resolveRules(fit)) for (const o of g.overridden) overridden.set(`${g.scope}␟${o.id}`, o.by);
  // places of the finding: the case kind and each of its steps; a norm targets at least one of them and is NOT overridden on any
  const places = [`case-kind:${a.object_type}`, ...steps.map((x) => `node:${x}`)];
  const targets = (r: CoreRule): boolean => r.where.some((w) => places.includes(`${w.kind}:${w.id}`));
  const beaten = (r: CoreRule): boolean => places.some((p) => overridden.has(`${p}␟${r.id}`));
  // among the matching ones — the senior one (ties — by id), not the first in the list
  const byRank = (x: CoreRule, y: CoreRule): number => y.precedence - x.precedence || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  const norm = usable.filter((r) => targets(r) && !beaten(r)).sort(byRank)[0];
  if (norm !== undefined) return { norm, candidates: [] };
  // candidates for manual checking — with a reason; the trace of a rule is not lost
  const textOf = (id: string): string => fit.find((r) => r.id === id)?.text ?? id;
  const candidates: NormCandidate[] = [];
  for (const r of usable) {
    const by = places.flatMap((p) => overridden.get(`${p}␟${r.id}`) ?? []);
    if ((targets(r) || r.where.some((w) => w.kind === 'system')) && by.length > 0) candidates.push({ rule: r, reason: `перебито «${[...new Set(by)].map(textOf).join('», «')}»` });
    else if (r.where.some((w) => w.kind === 'system') && !beaten(r)) candidates.push({ rule: r, reason: 'вся система' });
    else {
      // a rule is not lost at the first matching step — the reason lists all subsequent steps where it is usable
      const rels = related.filter((x) => r.where.some((w) => w.kind === 'node' && w.id === x) && !overridden.has(`node:${x}␟${r.id}`));
      if (rels.length > 0 && !beaten(r)) candidates.push({ rule: r, reason: `последующий шаг ${rels.map((x) => `«${x}»`).join(', ')}` });
    }
  }
  // candidates — by rule seniority (the senior first, ties — by id)
  return { candidates: candidates.sort((x, y) => byRank(x.rule, y.rule)) };
}
/** The share is of the population the detector looked at (by default — objects of the type with events). */
const BASE = new WeakMap<Anomaly, number>();

const anomaly = (det: DetectorId, steps: readonly string[], label: string, type: string, ids: Iterable<string>, evidence: string, base?: number, related: readonly string[] = []): Anomaly => {
  const s = [...new Set(ids)].sort();
  const a = { label, object_type: type, object_ids: s, count: s.length, evidence };
  DETECTOR.set(a, det);
  STEPS.set(a, steps);
  if (related.length > 0) RELATED.set(a, related);
  if (base !== undefined) BASE.set(a, base);
  return a;
};

/** The base of long waiting — objects with waiting, if there are ≥ 20 of them; otherwise — objects of the type. */
const waitBase = (xs: ReadonlyArray<{ id: string }>): number | undefined => { const n = new Set(xs.map((x) => x.id)).size; return n >= 20 ? n : undefined; };

/** A finding in the majority of objects of a type is not an anomaly but a system finding; "the rule is not followed" — only by an external norm. */
export interface SystemFinding extends Anomaly { share: number; kind: SystemKind; note: string; norm?: { rule: string; source: string }; norm_candidates?: Array<{ rule: string; source: string; reason: string }> }
export const SYSTEM_NOTE = 'системно; внешнего правила (регламент, договор, интервью) нет — так устроен процесс';

/**
 * General detectors for every type with events:
 *  1. step repeat — an activity occurs ≥ 2 times for an object;
 *  2. step skip with continuation — activity A is missing, while there is a step that, for objects with both
 *     steps, comes after A in ≥ 90 % of cases (A occurs for ≥ 50 % of the objects of the type);
 *  3. relationship multiplicity above the norm — ≥ 90 % of objects A have exactly one related B, and these have ≥ 2;
 *  4. long waiting before a step — above Q3 + 1.5·IQR, ≥ 20 observations;
 *  5. unfinished — the last step is not the last step of the type's main route;
 *  6. tentacle — a step outside the type's main route.
 * Catalogue of business anomalies:
 *  A3 order violation — B before A, when for ≥ 90 % of objects with both steps A comes before B (≥ 20);
 *  A4 step after closing — an event after the final of the main route, when ≥ 90 % of those that reached the final have nothing after it;
 *  A8 no mandatory related object — no link to a type that ≥ 95 % of the objects of the type are linked to (≥ 20);
 *  A9 segregation of duties — one performer did two steps in a case that in ≥ 95 % of cases with both steps are done by different people (≥ 20).
 */
/**
 * `resources` — resource types CONFIRMED by a human: only their objects
 * count as performers in A9. The `resourceTypes` heuristic does not assign a performer.
 */
export function anomalies(ix: LogIndex, main?: string, resources: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = []): Anomaly[] {
  return anomalyScan(ix, main, resources, nonCase, service).anomalies;
}

/** All detector findings: in a minority (< 50 % of the objects of the type) — anomalies, in the majority — system findings. */
export function anomalyScan(ix: LogIndex, main?: string, resources: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = [], norms: readonly CoreRule[] = []): { anomalies: Anomaly[]; system: SystemFinding[] } {
  const out: Anomaly[] = [];
  const acts = activitiesPerType(ix);
  // for a resource type a step repeat is its work, not rework; the same holds for a reference list ("not a case").
  // With the analyst's decisions — ONLY a confirmed "not a case"; without them — the heuristic (the fallback path)
  const res = nonCase ?? (main === undefined ? new Set<string>() : nonCaseTypes(ix, main, resources));
  for (const [type, ids] of [...ix.withEvents].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    // anomalies are not looked for in a "not a case" type at all
    if (res.has(type)) continue;
    // 1. repeats
    const rep = new Map<string, string[]>();
    const has = new Map<string, Set<string>>();
    for (const id of ids) {
      const c = new Map<string, number>();
      for (const st of ix.life.get(id)!) c.set(st.type, (c.get(st.type) ?? 0) + 1);
      for (const [a, k] of c) {
        if (k >= 2) rep.set(a, [...(rep.get(a) ?? []), id]);
        const h = has.get(a) ?? new Set<string>(); h.add(id); has.set(a, h);
      }
    }
    for (const [a, xs] of rep) out.push(anomaly('repeat', [a], `повтор «${a}»`, type, xs, `${xs.length} из ${ids.length} объектов «${type}» — «${a}» ≥ 2 раз`));
    // 2. skip with continuation
    for (const a of acts.get(type) ?? []) {
      const withA = has.get(a)!;
      if (withA.size < 0.5 * ids.length || withA.size === ids.length) continue;
      const later: string[] = [];
      for (const b of acts.get(type) ?? []) {
        if (b === a) continue;
        let both = 0; let after = 0;
        for (const id of withA) {
          const l = ix.life.get(id)!;
          const ia = l.findIndex((s) => s.type === a);
          const ib = l.findIndex((s) => s.type === b);
          if (ib < 0) continue;
          both++;
          if (ib > ia) after++;
        }
        if (both >= 20 && after / both >= 0.9) later.push(b);
      }
      if (later.length === 0) continue;
      const miss = ids.filter((id) => !withA.has(id) && ix.life.get(id)!.some((s) => later.includes(s.type)));
      if (miss.length > 0) out.push(anomaly('skip', [a], `пропущен «${a}», процесс пошёл дальше`, type, miss, `нет «${a}», но есть ${later.map((x) => `«${x}»`).join(', ')} (обычно после «${a}»)`, undefined, later));
    }
    // 6. tentacles: a step outside the type's main route — the `logMap.tentacles` mechanism
    const mainline = new Set(mainRoute(ix, type));
    if (mainline.size > 0) {
      for (const a of acts.get(type) ?? []) {
        if (mainline.has(a)) continue;
        const xs = [...(has.get(a) ?? [])];
        if (xs.length > 0 && xs.length < ids.length) out.push(anomaly('tentacle', [a], `щупальце: «${a}» вне главного маршрута`, type, xs, `${xs.length} из ${ids.length} объектов «${type}» — шаг «${a}», которого нет в главном маршруте`));
      }
    }
    // 4. long waiting
    for (const [a, xs] of waitsBefore(ix, type)) {
      if (xs.length < 20) continue;
      const q1 = percentile(xs.map((x) => x.h), 0.25);
      const q3 = percentile(xs.map((x) => x.h), 0.75);
      const hi = q3 + 1.5 * (q3 - q1);
      const strict = xs.filter((x) => x.h > hi).map((x) => x.id);
      // there is no "> Q3" record — a quarter of all cases is not an anomaly in any meaningful sense
      if (strict.length > 0) out.push(anomaly('wait', [a], `долгое ожидание перед «${a}» (> Q3 + 1.5·IQR)`, type, strict, `порог ${hi.toFixed(2)} ч, Q3 ${q3.toFixed(2)} ч`, waitBase(xs)));
    }
    // A3 order violation: only adjacent steps of the main route of a case type, by first occurrences
    const firstPos = new Map<string, Map<string, number>>();
    for (const id of ids) {
      const fp = new Map<string, number>();
      ix.life.get(id)!.forEach((s, i) => { if (!fp.has(s.type)) fp.set(s.type, i); });
      firstPos.set(id, fp);
    }
    const ml = mainRoute(ix, type);
    const seenPair = new Set<string>();
    for (let q = 1; q < ml.length; q++) {
      const a = ml[q - 1]!; const b = ml[q]!;
      // a step repeated non-consecutively in the route — the same pair, one record
      if (a === b || seenPair.has(`${a}\u0000${b}`)) continue;
      seenPair.add(`${a}\u0000${b}`);
      let both = 0; let ab = 0;
      const bad: string[] = [];
      for (const id of ids) {
        const fp = firstPos.get(id)!;
        const ia = fp.get(a); const ib = fp.get(b);
        if (ia === undefined || ib === undefined) continue;
        both++;
        if (ia < ib) ab++; else bad.push(id);
      }
      if (both >= 20 && ab / both >= 0.9 && bad.length > 0) out.push(anomaly('order', [b, a], `порядок нарушен: «${b}» раньше «${a}»`, type, bad, `у ${ab} из ${both} объектов «${a}» раньше «${b}»`, both));
    }
    // 5. unfinished
    const route = mainRoute(ix, type);
    // A4 step after closing
    if (route.length >= 2) {
      const fin = route.at(-1)!;
      const reached = ids.filter((id) => ix.life.get(id)!.some((s) => s.type === fin));
      const after = reached.filter((id) => { const l = ix.life.get(id)!; let k = l.length - 1; while (k >= 0 && l[k]!.type !== fin) k--; return k < l.length - 1; });
      if (reached.length >= 20 && after.length > 0 && (reached.length - after.length) / reached.length >= 0.9) out.push(anomaly('after-close', [fin], `шаг после закрытия «${fin}»`, type, after, `у ${reached.length - after.length} из ${reached.length} дошедших до «${fin}» после него ничего нет`, reached.length));
    }
    if (route.length >= 2) {
      const fin = route.at(-1)!;
      const un = ids.filter((id) => ix.life.get(id)!.at(-1)!.type !== fin);
      if (un.length > 0 && un.length < ids.length) out.push(anomaly('unfinished', [fin], `не дошёл до «${fin}»`, type, un, `последний шаг главного маршрута — «${fin}»`));
    }
  }
  // 3. relationship multiplicity: neighbours through O2O (both directions) and shared events
  const nb = neighbours(ix);
  const types = [...new Set(ix.typeOf.values())].sort();
  for (const ta of types) for (const tb of types) {
    if (ta === tb || res.has(ta)) continue;
    const per: Array<[string, number]> = [];
    for (const o of ix.m.objects) {
      if (o.type !== ta) continue;
      const k = [...(nb.get(o.id) ?? [])].filter((x) => ix.typeOf.get(x) === tb).length;
      if (k > 0) per.push([o.id, k]);
    }
    if (per.length < 20) continue;
    const one = per.filter(([, k]) => k === 1).length;
    if (one / per.length < 0.9) continue;
    const many = per.filter(([, k]) => k >= 2).map(([id]) => id);
    if (many.length > 0) out.push(anomaly('multiplicity', [], `у «${ta}» несколько «${tb}» при норме один`, ta, many, `${one} из ${per.length} связаны ровно с одним «${tb}»`, per.length));
  }
  // A8 no mandatory related object (over objects WITH events)
  for (const ta of types) {
    if (res.has(ta)) continue;
    // only objects that reached the final of the main route — those that did not may lack the link
    // simply because the log ended (censoring)
    const route = mainRoute(ix, ta);
    const fin = route.length >= 2 ? route.at(-1)! : null;
    const own = (ix.withEvents.get(ta) ?? []).filter((id) => fin === null || ix.life.get(id)!.some((s) => s.type === fin));
    if (own.length < 20) continue;
    for (const tb of types) {
      if (ta === tb) continue;
      const without = own.filter((id) => ![...(nb.get(id) ?? [])].some((x) => ix.typeOf.get(x) === tb));
      if (without.length > 0 && (own.length - without.length) / own.length >= 0.95) out.push(anomaly('no-link', [], `нет связанного «${tb}»`, ta, without, `${own.length - without.length} из ${own.length} объектов «${ta}» связаны с «${tb}»`, own.length));
    }
  }
  // A9 segregation of duties: the performer of an event is the resource attribute or an object of a resource type
  if (main !== undefined) {
    const rset = new Set(resources);
    // a confirmed service account is not a human performer and takes no part in segregation of duties
    const svc = new Set(service);
    const doer = new Map<string, string>();
    for (const e of ix.m.events) {
      const attr = actorValue(e.attributes.find((x) => x.name === 'resource')?.value);
      const who = attr !== '' ? attr : e.relationships.map((r) => r.objectId).find((o) => rset.has(ix.typeOf.get(o) ?? ''));
      if (who !== undefined && !svc.has(who)) doer.set(e.id, who);
    }
    if (doer.size > 0) for (const [type, ids] of ix.withEvents) {
      // A9 — only for case types (neither a confirmed resource nor "not a case")
      if (rset.has(type) || res.has(type)) continue;
      const tacts = acts.get(type) ?? [];
      for (let i = 0; i < tacts.length; i++) for (let j = i + 1; j < tacts.length; j++) {
        const a = tacts[i]!; const b = tacts[j]!;
        let both = 0; let diff = 0;
        const same: string[] = [];
        for (const id of ids) {
          const l = ix.life.get(id)!;
          const wa = new Set(l.filter((s) => s.type === a).map((s) => doer.get(s.id)).filter((x): x is string => x !== undefined));
          const wb = new Set(l.filter((s) => s.type === b).map((s) => doer.get(s.id)).filter((x): x is string => x !== undefined));
          if (wa.size === 0 || wb.size === 0) continue;
          both++;
          if ([...wa].some((x) => wb.has(x))) same.push(id); else diff++;
        }
        if (both >= 20 && diff / both >= 0.95 && same.length > 0) out.push(anomaly('sod', [a, b], `один исполнитель на «${a}» и «${b}»`, type, same, `у ${diff} из ${both} объектов «${type}» эти шаги делают разные исполнители`, both));
      }
    }
  }
  // a finding in the majority of objects of a type is not an anomaly; it is not lost either:
  // it goes to system findings labelled with the detector class
  const n = (a: Anomaly): number => BASE.get(a) ?? ix.withEvents.get(a.object_type)?.length ?? Infinity;
  return {
    anomalies: out.filter((a) => a.count < 0.5 * n(a)),
    system: out.filter((a) => a.count >= 0.5 * n(a)).map((a) => {
      const share = `у ${a.count} из ${n(a)} объектов «${a.object_type}» (${((a.count / n(a)) * 100).toFixed(0)} %)`;
      const { norm, candidates } = normMatch(a, DETECTOR.get(a)!, norms);
      const cand = candidates.length === 0 ? {} : {
        norm_candidates: candidates.map((c) => ({ rule: c.rule.id, source: c.rule.sources.map((x) => x.note ?? x.kind).join('; '), reason: c.reason })),
      };
      const candNote = candidates.length === 0 ? '' : `; правила той же категории для ручной сверки: ${candidates.map((c) => `«${c.rule.text}» (${c.reason})`).join('; ')}`;
      const sf: SystemFinding = norm === undefined
        ? { ...a, share: a.count / n(a), kind: PROC, note: `${share} — ${SYSTEM_NOTE}${candNote}`, ...cand }
        : { ...a, share: a.count / n(a), kind: RULE, note: `${share} — не соблюдается правило «${norm.text}» (${norm.sources.map((x) => x.note ?? x.kind).join('; ')})`, norm: { rule: norm.id, source: norm.sources.map((x) => x.note ?? x.kind).join('; ') } };
      // a system finding is a copy: the detector and the steps are carried over to it (otherwise matching on the copy is blind)
      DETECTOR.set(sf, DETECTOR.get(a)!);
      STEPS.set(sf, STEPS.get(a) ?? []);
      if (RELATED.has(a)) RELATED.set(sf, RELATED.get(a)!);
      return sf;
    }),
  };
}

/* ───────────── replay ───────────── */

export interface ReplayMetrics { cycle_time_h: { mean: number; p50: number; p90: number }; throughput_per_week: number; wip: number }

/** Metrics of a type from the log: cycle time, throughput, WIP. */
export function logMetricsOf(ix: LogIndex, type: string): ReplayMetrics {
  const ids = ix.withEvents.get(type) ?? [];
  const cyc = ids.map((id) => { const l = ix.life.get(id)!; return (l.at(-1)!.t - l[0]!.t) / H; });
  const win = (ix.t1 - ix.t0) / H;
  return { cycle_time_h: stats(cyc), throughput_per_week: ids.length / (win / WEEK_H), wip: cyc.reduce((a, b) => a + b, 0) / win };
}

/**
 * Replay along the log TRACE, without competition for resources (the waits already contain the queue):
 *  • arrivals — the times of the first events of the log as they are (trace-driven); so the throughput
 *    of the replay equals the log BY CONSTRUCTION — this is stated in the output (`REPLAY_NOTE`) and not
 *    presented as a model result (a renewal process built from the intervals overstated it
 *    by 19–33 % with batch arrivals and inflated the spread across seeds on small logs);
 *  • the cycle time of a case — by sampling WHOLE cases of the log (a donor: the route variant is taken with
 *    the log's frequency, and the link "a long step ↔ a long next one" is not broken);
 *  • WIP — Σ(cycle time) / window.
 * The seed is mulberry32; `reps` replications (20 by default) — the noise falls as 1/√reps.
 */
export const REPLAY_REPS = 20;

export const REPLAY_NOTE = 'обратный прогон по трассе: поступления — времена лога (пропускная способность равна логу по построению), время цикла — выборкой случаев лога целиком; конкуренции за ресурсы в модели нет';

export function replay(ix: LogIndex, type: string, seed: number, reps = REPLAY_REPS): ReplayMetrics {
  const ids = ix.withEvents.get(type) ?? [];
  const rng = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const win = (ix.t1 - ix.t0) / H;
  if (ids.length === 0) return { cycle_time_h: stats([]), throughput_per_week: 0, wip: 0 };
  // a log case = (variant, the full vector of durations) — the donor is taken whole
  const cycles = ids.map((id) => { const l = ix.life.get(id)!; return (l.at(-1)!.t - l[0]!.t) / H; });
  const cyc: number[] = [];
  let sum = 0;
  for (let rep = 0; rep < reps; rep++) {
    // along the trace: as many cases as arrived in the log
    for (let i = 0; i < ids.length; i++) {
      const c = pick(cycles);
      cyc.push(c);
      sum += c;
    }
  }
  return { cycle_time_h: stats(cyc), throughput_per_week: ids.length / (win / WEEK_H), wip: sum / reps / win };
}

/** A sub-log: a random `fraction` of the main-type objects (seed) and all events they take part in. */
export function sampleLog(m: Ocel, main: string, fraction: number, seed: number): Ocel {
  const rng = mulberry32(seed);
  const ids = m.objects.filter((o) => o.type === main).map((o) => o.id).sort();
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [ids[i], ids[j]] = [ids[j]!, ids[i]!]; }
  const keep = new Set(ids.slice(0, Math.round(fraction * ids.length)));
  const drop = new Set(ids.filter((id) => !keep.has(id)));
  const events = m.events.filter((e) => {
    const mains = e.relationships.filter((r) => keep.has(r.objectId) || drop.has(r.objectId));
    // an event without main-type objects stays — it is not related to the dropped ones
    return mains.length === 0 || mains.some((r) => keep.has(r.objectId));
  });
  // objects NOT of the main type are not dropped (otherwise an object without events disappeared
  // and the O2O links of kept orders to it dangled); only 20 % of the main type is dropped
  const objects = m.objects.filter((o) => o.type !== main || keep.has(o.id))
    .map((o) => ({ ...o, relationships: o.relationships.filter((r) => !drop.has(r.objectId)) }));
  // references of kept events to dropped objects are removed — no dangling E2O
  return { ...m, objects, events: events.map((e) => ({ ...e, relationships: e.relationships.filter((r) => !drop.has(r.objectId)) })) };
}

/* ───────────── people ───────────── */

export interface People { resources: string[]; rare_resources: string[]; matrix: Array<{ resource: string; activity: string; count: number }>; service_accounts: string[] }

/**
 * A resource is the event attribute `resource` if the log has it (the matrix is built by the tool's
 * `peopleMatrixFromLog`, and service accounts STAY in the matrix: the matrix is data); otherwise objects of resource types.
 * Service accounts — ONLY by the explicit `service` list confirmed
 * by a human; the `serviceCandidates` hint does not go to the output. No list — `[]`.
 * Resource types work the same way: only the explicit `confirmedTypes` list; without it there are no performer objects.
 */
export function people(ix: LogIndex, main: string, service: readonly string[] = [], confirmedTypes: readonly string[] = []): People {
  const hasAttr = ix.m.events.some((e) => e.attributes.some((a) => a.name === 'resource' && actorValue(a.value) !== ''));
  const cells = new Map<string, number>();
  if (hasAttr) {
    const lm = peopleMatrixFromLog(ix.m, { actorAttr: 'resource', processOf: (e) => e.type, isService: () => false });
    for (const [who, row] of Object.entries(lm.people)) for (const [act, k] of Object.entries(row)) cells.set(JSON.stringify([who, act]), k);
  } else {
    // performer objects — only of types from the CONFIRMED list; the heuristic gives candidates only
    const rt = new Set(confirmedTypes);
    for (const e of ix.m.events) for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      if (!rt.has(ix.typeOf.get(oid) ?? '')) continue;
      const k = JSON.stringify([oid, e.type]);
      cells.set(k, (cells.get(k) ?? 0) + 1);
    }
  }
  const matrix = [...cells].map(([k, count]) => { const [resource, activity] = JSON.parse(k) as [string, string]; return { resource, activity, count }; })
    .sort((a, b) => (a.resource < b.resource ? -1 : a.resource > b.resource ? 1 : a.activity < b.activity ? -1 : 1));
  const resources = [...new Set(matrix.map((c) => c.resource))].sort();
  const confirmed = new Set(service);
  return { resources, rare_resources: [], matrix, service_accounts: resources.filter((r) => confirmed.has(r)) };
}

/* ───────────── loops ───────────── */

export const STABILITY_SUBSAMPLES = 10;
export const STABILITY_KEEP = 8;
/** The first seed of the selection subsamples: 11…20, which does not overlap with the 7_stability runs (1…6). */
export const STABILITY_SEED0 = 11;

/** A link between two metrics of Little's identity (`LITTLE_METRICS` from log-loops) is probably mechanical. */
export const LITTLE_NOTE = 'вероятна механическая связь: обе метрики — из тождества Литтла (WIP = объём × время цикла)';

/** Key of a link "from → to". */
export const linkKey = (l: { from: string; to: string; sign?: number }): string => `${l.from}\u0000${l.to}\u0000${l.sign === undefined ? '' : Math.sign(l.sign)}`;

/**
 * Selection by stability: a link is stable if it is found in ≥ `keep` of the link sets of the subsamples.
 * A pure count — the caller builds the subsamples.
 */
export function stableLinkKeys(sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>, keep = STABILITY_KEEP): Set<string> {
  return new Set([...linkHits(sets)].filter(([, c]) => c >= keep).map(([k]) => k));
}

/** How many subsamples found each link (a duplicate within one set counts once). */
export function linkHits(sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>): Map<string, number> {
  const hits = new Map<string, number>();
  for (const links of sets) for (const key of new Set(links.map(linkKey))) hits.set(key, (hits.get(key) ?? 0) + 1);
  return hits;
}

export type MetricsOpts = Parameters<typeof logMetrics>[2];

/**
 * Series of subsample k: 80 % of the main-type objects, seed k, the series are recomputed from scratch.
 * The selection runs on seeds 11…20 — no subsample coincides with the 7_stability runs. An earlier approach with NaN days
 * tested robustness to gaps instead: a series with 15–30 % of its own gaps crossed the "more than half missing" threshold and dropped out.
 */
export function subsampleSeries(m: Ocel, main: string, opts: MetricsOpts, k: number): LogSeries {
  return logMetrics(sampleLog(m, main, 0.8, k), main, opts);
}

export interface LoopOut { id: string; kind: 'feedback' | 'rework' | 'link'; object_type: string; from: string | null; to: string | null; activities: string[]; strength: number | null; description: string; sign?: number; loop_type?: 'reinforcing' | 'balancing'; link_signs?: number[] }

/** "The same" link/loop means the same id AND the same link sign / loop type. */
export const loopMatchKey = (l: Pick<LoopOut, 'id' | 'sign' | 'loop_type' | 'link_signs'>): string =>
  `${l.id}\u0000${l.sign === undefined ? '' : Math.sign(l.sign)}\u0000${l.loop_type ?? ''}\u0000${(l.link_signs ?? []).map((x) => Math.sign(x)).join(',')}`;

/**
 * Rework cycles — a step repeat for an object (≥ 1 % of the objects of the type, so that a single failure does not
 * become a "cycle"); links and candidate loops — the tool's `loopCandidates` mechanism on
 * the daily series of the main type (numeric attributes of the main type with a time are series too).
 */
export function loops(ix: LogIndex, main: string, confirmed: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = []): LoopOut[] {
  return loopScan(ix, main, confirmed, nonCase, service).loops;
}

/** Loop findings and unstable links/loops (an unstable one is not a finding but carries the label "unstable"). */
export function loopScan(ix: LogIndex, main: string, confirmed: readonly string[] = [], nonCase?: ReadonlySet<string>, service: readonly string[] = []): { loops: LoopOut[]; unstable: UnstableLoop[] } {
  const out: LoopOut[] = [];
  const res = nonCase ?? nonCaseTypes(ix, main, confirmed);
  for (const [type, ids] of [...ix.withEvents].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    // for a resource type a step repeat is work, not a rework cycle; the same holds for a reference list
    if (res.has(type)) continue;
    const rep = new Map<string, number>();
    for (const id of ids) {
      const c = new Map<string, number>();
      for (const st of ix.life.get(id)!) c.set(st.type, (c.get(st.type) ?? 0) + 1);
      for (const [a, k] of c) if (k >= 2) rep.set(a, (rep.get(a) ?? 0) + 1);
    }
    for (const [a, k] of [...rep].sort()) {
      if (k / ids.length < 0.01) continue;
      out.push({ id: `rework:${type}:${a}`, kind: 'rework', object_type: type, from: a, to: a, activities: [a], strength: k / ids.length, description: `«${a}» повторяется у ${k} из ${ids.length} объектов «${type}»` });
    }
  }
  const opts = loopMetricsOpts(ix, main, service);
  const lc = loopCandidates(logMetrics(ix.m, main, opts));
  const sets = stabilitySeries(ix.m, main, opts).map((sub) => (sub.periods.length === 0 ? [] : laggedLinks(sub).links));
  return { loops: [...out, ...stableLoopOut(lc, sets, main)], unstable: unstableLoopOut(lc, sets, main) };
}

export const UNSTABLE = 'нестабильно';
export interface UnstableLoop extends LoopOut { stability: typeof UNSTABLE; hits: number | null; of: number | null }
/** Stable across subsamples but absent from the run on 80 % (seed 6) — not a finding. */
export const NOT_IN_80 = `${UNSTABLE}: нет в прогоне на подвыборке 80 % (seed 6) — не находка`;

/**
 * Loop/link findings = stable AND repeated in the run on 80 %. The other candidates go to the unstable ones.
 * Rework cycles are a count over objects, not a candidate: the rule does not apply to them.
 */
export function requireIn80(loopsFull: readonly LoopOut[], unstable: readonly UnstableLoop[], in80: readonly LoopOut[]): { loops: LoopOut[]; unstable: UnstableLoop[] } {
  const seen = new Set(in80.map(loopMatchKey));
  const miss = loopsFull.filter((l) => l.kind !== 'rework' && !seen.has(loopMatchKey(l)));
  return {
    loops: loopsFull.filter((l) => !miss.includes(l)),
    unstable: [...unstable, ...miss.map((l): UnstableLoop => ({ ...l, description: `${l.description}; ${NOT_IN_80}`, stability: UNSTABLE, hits: null, of: null }))],
  };
}

/**
 * The complement of `stableLoopOut`: links and loops that did NOT pass the stability selection. Not findings — the label
 * "unstable" and the argument "in k of N subsamples" (for a loop — by its weakest link).
 */
export function unstableLoopOut(
  lc: { links: LaggedLink[]; candidates: LoopCandidate[] },
  sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>,
  main: string,
): UnstableLoop[] {
  const out: UnstableLoop[] = [];
  const stable = stableLinkKeys(sets);
  const hits = linkHits(sets);
  const of = sets.length;
  const why = (k: number): string => `${UNSTABLE}: в ${k} из ${of} подвыборок 80 % (нужно ≥ ${STABILITY_KEEP}) — не находка`;
  for (const l of lc.links.filter((x) => !stable.has(linkKey(x)))) {
    const k = hits.get(linkKey(l)) ?? 0;
    out.push({ id: `link:${l.from}->${l.to}`, kind: 'link', object_type: main, from: l.from, to: l.to, activities: [], strength: l.r, description: `${linkText(l)}; ${why(k)}`, sign: l.sign, stability: UNSTABLE, hits: k, of });
  }
  for (const c of lc.candidates) {
    if (c.links.every((l) => stable.has(linkKey(l)))) continue;
    const k = Math.min(...c.links.map((l) => hits.get(linkKey(l)) ?? 0));
    out.push({ id: c.id, kind: 'feedback', object_type: main, from: c.nodes[0] ?? null, to: c.nodes.at(-1) ?? null, activities: [], strength: null, description: `${loopText(c)}; ${why(k)}`, loop_type: c.type, link_signs: c.links.map((l) => l.sign), stability: UNSTABLE, hits: k, of });
  }
  return out;
}

/** Series settings for loops: daily, all steps, numeric attributes of the main type; (confirmed) service accounts are not people. */
export function loopMetricsOpts(ix: LogIndex, main: string, service: readonly string[] = []): MetricsOpts {
  const mt = ix.m.objectTypes.find((t) => t.name === main);
  const attrs = (mt?.attributes ?? []).filter((a) => a.type === 'float' || a.type === 'integer').map((a) => a.name);
  const hasActor = ix.m.events.some((e) => e.attributes.some((a) => a.name === 'resource' && actorValue(a.value) !== ''));
  const svc = new Set(service);
  return { period: 'day', route: { kind: 'all' }, attrs, ...(hasActor ? { actorAttr: 'resource', isService: (w: string) => svc.has(w) } : {}) };
}

/** Series of 10 subsamples (80 % of the main-type objects, seeds 11…20) — for the stability selection. */
export function stabilitySeries(m: Ocel, main: string, opts: MetricsOpts): LogSeries[] {
  return Array.from({ length: STABILITY_SUBSAMPLES }, (_, i) => subsampleSeries(m, main, opts, STABILITY_SEED0 + i));
}

/**
 * Applying the stability selection (extracted so that tests can guard the PLACE where it is applied):
 * a link is reported if it is stable; a loop — if ALL its links are stable. Notes: the link's own note,
 * "probably a mechanical link" if both metrics come from Little's identity; for a loop — its note.
 */
const linkText = (l: LaggedLink): string => {
  const notes = [...(l.note !== undefined ? [l.note] : []), ...(LITTLE_METRICS.has(l.from) && LITTLE_METRICS.has(l.to) ? [LITTLE_NOTE] : [])];
  return `${l.from} опережает ${l.to} на ${l.lag} дн., знак ${l.sign > 0 ? '+' : '−'}, p = ${l.p.toExponential(1)}${notes.map((x) => `; ${x}`).join('')}`;
};
const loopText = (c: LoopCandidate): string =>
  `петля-кандидат (${c.type === 'reinforcing' ? 'усиливающая' : 'балансирующая'}): ${c.nodes.join(' → ')}${c.note !== undefined ? `; ${c.note}` : ''}`;

export function stableLoopOut(
  lc: { links: LaggedLink[]; candidates: LoopCandidate[] },
  sets: ReadonlyArray<ReadonlyArray<{ from: string; to: string }>>,
  main: string,
): LoopOut[] {
  const out: LoopOut[] = [];
  const stable = stableLinkKeys(sets);
  for (const l of lc.links.filter((x) => stable.has(linkKey(x)))) {
    out.push({ id: `link:${l.from}->${l.to}`, kind: 'link', object_type: main, from: l.from, to: l.to, activities: [], strength: l.r, description: linkText(l), sign: l.sign });
  }
  for (const c of lc.candidates) {
    if (!c.links.every((l) => stable.has(linkKey(l)))) continue;
    out.push({ id: c.id, kind: 'feedback', object_type: main, from: c.nodes[0] ?? null, to: c.nodes.at(-1) ?? null, activities: [], strength: null, description: loopText(c), loop_type: c.type, link_signs: c.links.map((l) => l.sign) });
  }
  return out;
}
