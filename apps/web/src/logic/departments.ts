/**
 * DEPARTMENTS — several departments working in one diagram and the handoffs between them.
 *
 * A department is NOT physics: the engine knows nothing about it and it is not part of the scenario hash. Everything
 * below is computed from run results (the visit log `telemetry.eventLog` + pool people totals), not from guesses.
 * The list of departments is set by the user (`SandboxNet.departments`); there is no built-in list.
 *
 * Why not `business[].branch`: a branch is a domain of the GPI map; the GPI export replaces an unknown branch with
 * "system" (`export-gpi.ts`), and "branch = department" would break the domain map. A department is the process's
 * org structure: a step has one (`department`) and so does a person (the "home department",
 * `resources[].department`). Extensions (goals/KPIs, role income structure, role requirements) will go into
 * `DepartmentDef` and into people by id — without reworking this module.
 *
 * Methods (labelled in the output):
 *  • time in a department per pass — Σ (end − arrival) of the department's step visits in the window ÷ the number of
 *    requests that left in the window (Little's law on the visit log); the share is of the mean pass time of the
 *    same replication;
 *  • handoffs A → B — from the visit log: a visit's predecessor is the last completed visit of the same request
 *    before its arrival; "entry wait" = work start − arrival at step B; "at the joint" = arrival at B − end at A;
 *  • a person's work in another department — the number of requests taken per step (pool people totals) × the mean
 *    work time at the step from the log, corrected for the person's speed (`skills`).
 */
import { simulate, type RunResult, type NetworkCfg } from '@ops/core';
import { confidenceIntervalT } from '@ops/analytic';
import type { SandboxNet } from './sandbox.js';
import { toNetworkCfg } from './sandbox.js';
import { approvalOwner } from './approval.js';
import { timeUnit } from './system-headline.js';
import { cmpCode } from './cmp.js';

export type { DepartmentDef } from './sandbox.js';

/** pseudo-department for steps without a department (`null` in the output) */
const NONE = '\u0000none';

export const hasDepartments = (net: SandboxNet): boolean => (net.departments?.length ?? 0) > 0;

/**
 * The "step's department" edit from the screen: `name` is a department name or id. Empty — remove the department
 * from the step (the list is left alone). Such a department exists (by id or name, case-insensitive) — assign it;
 * not — create a new one with id `dep-N`. No such step — refusal (as with the business description: no ghost is created).
 */
/** an existing department by name or id (case-insensitive, edges trimmed); none — undefined */
export function findDepartment(net: SandboxNet, name: string): string | undefined {
  const low = name.trim().toLocaleLowerCase('ru');
  if (low === '') return undefined;
  return (net.departments ?? []).find((d) => d.id.toLocaleLowerCase('ru') === low || (d.title ?? '').trim().toLocaleLowerCase('ru') === low)?.id;
}

export function setStationDepartment(net: SandboxNet, stationId: string, name: string): SandboxNet {
  if (!net.stations.some((s) => s.id === stationId)) throw new Error(`шага «${stationId}» нет в модели`);
  const t = name.trim();
  const defs = net.departments ?? [];
  let id: string | undefined;
  let departments = defs;
  if (t !== '') {
    const hit = findDepartment(net, t);
    if (hit !== undefined) id = hit;
    else {
      let k = defs.length + 1;
      while (defs.some((d) => d.id === `dep-${k}`)) k++;
      id = `dep-${k}`;
      departments = [...defs, { id, title: t }];
    }
  }
  const stations = net.stations.map((s) => {
    if (s.id !== stationId) return s;
    const { department: _d, ...rest } = s;
    return id === undefined ? rest : { ...rest, department: id };
  });
  return { ...net, stations, ...(departments.length > 0 ? { departments } : {}) };
}

/** Markup problems — in plain Russian text; the path is in terms of the model package. */
export function departmentProblems(net: SandboxNet): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  const defs = net.departments ?? [];
  const known = new Set(defs.map((d) => d.id));
  const usesAny = defs.length > 0 || net.stations.some((s) => s.department !== undefined) || (net.resources ?? []).some((r) => r.department !== undefined) || (net.transits ?? []).some((t) => t.department !== undefined);
  if (!usesAny) return out;
  const seen = new Set<string>();
  defs.forEach((d, i) => {
    if (seen.has(d.id)) out.push({ path: `/model/departments/${i}/id`, text: `отдел «${d.id}» указан дважды` });
    seen.add(d.id);
  });
  net.stations.forEach((s, i) => {
    if (s.department !== undefined && !known.has(s.department)) out.push({ path: `/model/stations/${i}/department`, text: `у шага «${s.label ?? s.id}» отдел «${s.department}», которого нет в списке отделов` });
  });
  (net.transits ?? []).forEach((t, i) => {
    if (t.department !== undefined && !known.has(t.department)) out.push({ path: `/model/transits/${i}/department`, text: `у дороги «${t.label ?? t.id}» отдел «${t.department}», которого нет в списке отделов` });
  });
  if (defs.length > 0) {
    const noDept = net.stations.filter((s) => s.department === undefined).map((s) => `«${s.label ?? s.id}»`);
    if (noDept.length > 0) out.push({ path: '/model/stations', text: `шаги без отдела: ${noDept.join(', ')} — их время попадёт в «без отдела»` });
  }
  (net.resources ?? []).forEach((r, i) => {
    if (r.department === undefined) {
      if (defs.length > 0) out.push({ path: `/model/resources/${i}`, text: `у человека «${r.label ?? r.id}» не указан домашний отдел — его работу в чужих отделах не посчитать` });
    } else if (!known.has(r.department)) out.push({ path: `/model/resources/${i}/department`, text: `у человека «${r.label ?? r.id}» отдел «${r.department}», которого нет в списке отделов` });
  });
  defs.forEach((d, i) => {
    const steps = net.stations.some((s) => s.department === d.id);
    const people = (net.resources ?? []).some((r) => r.department === d.id);
    if (!steps && !people) out.push({ path: `/model/departments/${i}`, text: `отдел «${d.title ?? d.id}» пустой — в нём нет ни шагов, ни людей` });
  });
  return out;
}

export interface DepartmentRow {
  id: string | null;
  title: string;
  steps: string[];
  people: string[];
  /** mean time of a request in the department per pass (waiting + work), model units */
  timePerPass: number;
  waitPerPass: number;
  workPerPass: number;
  /** transits with this department's `department` and their time per pass (included in timePerPass); field absent — the department has no transits */
  transits?: string[];
  transitPerPass?: number;
  /** share of the mean pass time */
  leadShare: number;
  /** mean load of the department's people (share of shift time spent working); null — the department has no pool people */
  peopleLoad: number | null;
  /** 95 % CI over replications (t-interval); null — fewer than 2 replications */
  timePerPassCi?: Ci | null;
  waitPerPassCi?: Ci | null;
  /** visits to the department's steps not finished by the end of the window (queued or in work) — mean over replications; not included in the numbers above */
  openAtEnd?: number;
}

/** 95 % confidence interval over replications */
export interface Ci { lo: number; hi: number }

export interface HandoffRow {
  from: string | null;
  to: string | null;
  /** handoffs per week (null — the model's time unit is not set, see `perUnit`) */
  perWeek: number | null;
  /** handoffs per unit of model time */
  perUnit: number;
  /** mean wait at the entry of the receiving department (work start − arrival), model units */
  entryWait: number;
  /** mean time at the joint before arrival (transit, assembly, retry pause), model units */
  gap: number;
  /** losses at the joint: (entry wait + joint) × handoffs per unit of time — request-hours per unit of time */
  lossPerUnit: number;
  /** top joints by losses (up to three) */
  top: boolean;
  /** 95 % CI over replications; null — fewer than 2 replications */
  perUnitCi?: Ci | null;
  lossPerUnitCi?: Ci | null;
  /**
   * For a top joint — its losses exceed those of the next one in the list beyond replication noise (paired difference
   * over replications, 95 % CI above zero). false — the place in the top is within noise; null — cannot be checked
   * (fewer than 2 replications, or there is no next one)
   */
  aheadOfNext?: boolean | null;
  /**
   * Money of waiting at the entry of the receiving department = request-hours of waiting × the hourly price of the
   * request's class (`costs.waitPerHour[class]`, otherwise `["*"]`). Field absent — the model has no price per hour
   * of waiting (empty = empty). The joint (transit, assembly) is not priced — it is not a queue. `unpriced` — classes
   * without a price: their waiting is not counted.
   */
  money?: { perUnit: number; perWeek: number | null; perWeekCi: Ci | null; unpriced: string[] };
  /**
   * Such handoffs not finished by the end of the window (the request has already arrived at the receiving department
   * and is still waiting or in work) — mean over replications, and how long they have ALREADY waited at the entry
   * (mean; the wait continues — a lower bound). Not included in the numbers above (entry wait, losses). Field
   * absent — no log of open visits was kept.
   */
  openAtEnd?: number;
  openWaitSoFar?: number | null;
}

export interface PersonRow {
  id: string;
  label: string;
  home: string | null;
  /** load (share of shift time spent working) and share of the window on shift (presence) — from pool people totals */
  utilization: number;
  availableShare: number | null;
  /** share of the person's working time in OTHER departments (null — no home department set, or no work) */
  foreignShare: number | null;
  /** by step: requests taken in the window (mean over replications) and share of working time — the basis of a future piece-rate part of income */
  bySteps: Array<{ step: string; department: string | null; served: number; timeShare: number }>;
  /** 95 % CI of the load over replications; null — fewer than 2 replications */
  utilizationCi?: Ci | null;
  /**
   * How the time by step was computed: 'log' — from the log (the engine recorded the visit's performer: Σ end − start
   * of their visits), 'estimate' — an estimate (taken × mean time at the step × speed correction; the log has no performer)
   */
  timeBasis?: 'log' | 'estimate';
}

export interface DepartmentsResult {
  departments: DepartmentRow[];
  handoffs: HandoffRow[];
  people: PersonRow[];
  /** share of the pass time that fell into no step (transits, assembly, window edge effect) */
  unaccountedShare: number;
  unitsPerWeek: number | null;
  unitShort: string;
  replications: number;
  window: number;
  method: string[];
}

/**
 * Series over replications — for the CI of role income. Not in the output JSON: they live next to the result while
 * it is alive. `served[person][replication]` — taken by node in that replication.
 */
export interface DepartmentsSeries {
  served: Map<string, Array<Array<{ step: string; served: number }>>>;
  /** wait per pass of the department in each replication (NaN — no departures in the replication); the key is the department id */
  wait: Map<string, number[]>;
  /** share of the window the person was on shift in each replication (NaN — no data) */
  avail: Map<string, number[]>;
  /**
   * Wait at the department entry (a visit with no predecessor — an arrival — or one coming from another department)
   * in each replication (NaN — no entries) and over all replications (null — no entries). One measure for all
   * departments — they are comparable with each other
   */
  entry: Map<string, number[]>;
  entryMean: Map<string, number | null>;
}
const SERIES = new WeakMap<DepartmentsResult, DepartmentsSeries>();
/** series over replications for a `departmentsFromReps` result; undefined — the result was assembled by hand */
export const departmentsSeries = (r: DepartmentsResult): DepartmentsSeries | undefined => SERIES.get(r);

/** 95 % t-interval over replications; fewer than 2 replications — null (the spread is unknown, not zero) */
export function ciOf(xs: readonly number[]): Ci | null {
  const v = xs.filter(Number.isFinite);
  if (v.length < 2) return null;
  const c = confidenceIntervalT(v);
  return Number.isFinite(c.lo) && Number.isFinite(c.hi) ? { lo: c.lo, hi: c.hi } : null;
}

/**
 * CI of a NON-NEGATIVE quantity (time, losses, money, load, income) — the lower bound is clipped at zero: a
 * t-interval is symmetric and goes negative for a small mean with a large spread, and "−4 request-hours" does not
 * exist. Differences (paired difference, "role − source") go through `ciOf`: a minus is legitimate for them.
 */
export function ciOfNonNeg(xs: readonly number[]): Ci | null {
  const c = ciOf(xs);
  return c === null ? null : { lo: Math.max(0, c.lo), hi: c.hi };
}

/**
 * Direct successors of a step in the diagram — steps a request reaches from it through nodes without work (transit,
 * splitter, assembly). Log nodes are config stations (hidden approval/meeting steps too).
 */
function directNext(cfg: NetworkCfg): Map<string, Set<string>> {
  const byId = new Map(cfg.nodes.map((n) => [n.id, n] as const));
  const nextOf = (id: string): string[] => {
    const n = byId.get(id);
    if (n === undefined) return [];
    if (n.kind === 'fork') return [...n.branches];
    if (n.kind === 'station' || n.kind === 'transit' || n.kind === 'join') return n.out.map((e) => e.to);
    return [];
  };
  const out = new Map<string, Set<string>>();
  for (const n of cfg.nodes) {
    if (n.kind !== 'station') continue;
    const hit = new Set<string>();
    const seen = new Set<string>();
    const stack = nextOf(n.id);
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const m = byId.get(id);
      if (m === undefined) continue;
      if (m.kind === 'station') hit.add(id);
      else stack.push(...nextOf(id));
    }
    out.set(n.id, hit);
  }
  return out;
}

const mean = (xs: number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

/** Log node → model step (for a hidden approval / meeting / agent step — the owning step). */
function stepOf(net: SandboxNet, node: string): string | null {
  if (net.stations.some((s) => s.id === node)) return node;
  const at = node.indexOf('~');
  if (at > 0) {
    const owner = node.slice(0, at);
    if (net.stations.some((s) => s.id === owner)) return owner;
  }
  return null;
}

/** Department of a log node: an approval — the approver's department (it is their work), otherwise the step's department. */
function deptOfNode(net: SandboxNet, node: string): string {
  const own = approvalOwner(node);
  if (own !== null) {
    const by = net.stations.find((s) => s.id === own)?.approval?.by;
    const home = (net.resources ?? []).find((r) => r.id === by)?.department;
    if (home !== undefined) return home;
  }
  const step = stepOf(net, node);
  const d = step === null ? undefined : net.stations.find((s) => s.id === step)?.department;
  return d ?? NONE;
}

/**
 * The department of a TRANSIT between two visits. The visit log records only steps; a transit shows up as the gap
 * "arrival at B − end at A". The gap belongs to the transit's department only if the path is unambiguous: from step
 * A straight into a transit with a department and from it straight into step B, there is exactly one such transit,
 * and there is no direct edge A → B. Otherwise (no department, assembly, a chain of transits, a retry pause,
 * ambiguity) the time stays "at the joint" / "outside steps", as without the field.
 */
function transitDeptBetween(net: SandboxNet, from: string | null, to: string | null): string | undefined {
  if (from === null || to === null) return undefined;
  const src = net.stations.find((s) => s.id === from);
  if (src === undefined || src.out.some((e) => e.to === to && e.prob > 0)) return undefined;
  const hits = (net.transits ?? []).filter((t) => src.out.some((e) => e.to === t.id && e.prob > 0) && t.out.some((e) => e.to === to && e.prob > 0));
  return hits.length === 1 ? hits[0]!.department : undefined;
}

/**
 * Pure computation over ready replications (each has an `eventLog`). The window is [warmup, horizon].
 * The numbers are means over replications.
 */
export function departmentsFromReps(net: SandboxNet, reps: readonly RunResult[], w: { warmup: number; horizon: number }): DepartmentsResult {
  const defs = net.departments ?? [];
  const W = w.horizon - w.warmup;
  const tu = timeUnit(net.costs?.unitsPerWeek);
  const upw = tu.known ? net.costs!.unitsPerWeek! : null;
  const ids = [...defs.map((d) => d.id), NONE];
  const titleOf = (id: string): string => (id === NONE ? 'без отдела' : defs.find((d) => d.id === id)?.title ?? id);
  const cfg = toNetworkCfg(net);
  // in a network with parallel branches the predecessor comes from the diagram (without branches — the old rule, bit for bit)
  const direct = (net.forks?.length ?? 0) > 0 ? directNext(cfg) : null;
  // hourly price of waiting by request class; without prices there is no money (the field is absent)
  const prices = net.costs?.waitPerHour ?? {};
  const priced = Object.keys(prices).length > 0;
  const priceOf = (cls: string | undefined): number | undefined => (cls !== undefined && prices[cls] !== undefined ? prices[cls] : prices['*']);
  const openLogged = reps.some((r) => r.eventLogOpen !== undefined);

  type Visit = { id: number; cls?: string; node: string; arrival: number; start?: number; end?: number; by?: string };
  /** predecessor of visit y — the last visit of the same request FINISHED before its arrival (with branches — among the direct ones in the diagram) */
  const predOf = (vs: readonly Visit[], y: Visit): Visit | undefined => {
    let x: Visit | undefined;
    let xs: Visit | undefined;
    for (const c of vs) {
      if (c === y || c.end === undefined || !(c.end <= y.arrival + 1e-9)) continue;
      if (x === undefined || c.end >= x.end!) x = c;
      if (direct !== null && direct.get(c.node)?.has(y.node) === true && (xs === undefined || c.end >= xs.end!)) xs = c;
    }
    return xs ?? x;
  };
  type Hand = { n: number; entry: number; gap: number; money: number; open: number; openWait: number };

  const perRep = reps.map((rep) => {
    const log = rep.eventLog ?? [];
    const inWin = (e: { arrival: number; end: number }): boolean => e.end >= w.warmup && e.end <= w.horizon;
    const t = new Map<string, { wait: number; work: number; transit?: number }>();
    const workBy = new Map<string, { sum: number; n: number }>();
    /** performer's time by node — from the log (visits finished in the window) */
    const byTime = new Map<string, Map<string, number>>();
    for (const e of log) {
      const s = stepOf(net, e.node);
      if (s !== null) { const x = workBy.get(e.node) ?? { sum: 0, n: 0 }; x.sum += e.end - e.start; x.n++; workBy.set(e.node, x); }
      if (!inWin(e)) continue;
      if (e.by !== undefined) {
        const m = byTime.get(e.by) ?? new Map<string, number>();
        m.set(e.node, (m.get(e.node) ?? 0) + (e.end - e.start));
        byTime.set(e.by, m);
      }
      const d = deptOfNode(net, e.node);
      const x = t.get(d) ?? { wait: 0, work: 0 };
      x.wait += e.start - e.arrival; x.work += e.end - e.start;
      t.set(d, x);
    }
    // handoffs: per request, in arrival order; the predecessor is the last one completed before the arrival
    const byCase = new Map<number, Visit[]>();
    for (const e of log) { const a = byCase.get(e.id); if (a === undefined) byCase.set(e.id, [e]); else a.push(e); }
    const hand = new Map<string, Hand>();
    const unpriced = new Set<string>();
    const handOf = (key: string): Hand => {
      let h = hand.get(key);
      if (h === undefined) { h = { n: 0, entry: 0, gap: 0, money: 0, open: 0, openWait: 0 }; hand.set(key, h); }
      return h;
    };
    /** wait at the department entry — a visit with no predecessor (an arrival) or from another department: Σ and count */
    const entryIn = new Map<string, { s: number; n: number }>();
    const enter = (d: string, y: Visit): void => { const z = entryIn.get(d) ?? { s: 0, n: 0 }; z.s += y.start! - y.arrival; z.n++; entryIn.set(d, z); };
    for (const vs of byCase.values()) {
      vs.sort((a, b) => a.arrival - b.arrival || a.end! - b.end!);
      const y0 = vs[0];
      if (y0 !== undefined && y0.arrival >= w.warmup && y0.end! >= w.warmup && y0.end! <= w.horizon) enter(deptOfNode(net, y0.node), y0);
      for (let k = 1; k < vs.length; k++) {
        const y = vs[k]!;
        if (!(y.arrival >= w.warmup && y.end! >= w.warmup && y.end! <= w.horizon)) continue;
        const x = predOf(vs.slice(0, k), y);
        if (x === undefined) { enter(deptOfNode(net, y.node), y); continue; }
        if (deptOfNode(net, x.node) !== deptOfNode(net, y.node)) enter(deptOfNode(net, y.node), y);
        // the gap on a transit with a department is that department's time (the handoff below is counted as before)
        const td = transitDeptBetween(net, stepOf(net, x.node), stepOf(net, y.node));
        if (td !== undefined) {
          const z = t.get(td) ?? { wait: 0, work: 0 };
          z.transit = (z.transit ?? 0) + (y.arrival - x.end!);
          t.set(td, z);
        }
        const a = deptOfNode(net, x.node);
        const b = deptOfNode(net, y.node);
        if (a === b) continue;
        const h = handOf(`${a}\u0001${b}`);
        h.n++; h.entry += y.start! - y.arrival; h.gap += y.arrival - x.end!;
        if (priced) {
          const p = priceOf(y.cls);
          if (p === undefined) unpriced.add(y.cls ?? 'без класса');
          else h.money += (y.start! - y.arrival) * p;
        }
      }
    }
    // visits not finished by the end of the window — kept separately, not included in the finished numbers
    const openDept = new Map<string, number>();
    for (const o of rep.eventLogOpen ?? []) {
      if (o.arrival > w.horizon) continue;
      const b = deptOfNode(net, o.node);
      openDept.set(b, (openDept.get(b) ?? 0) + 1);
      const x = predOf(byCase.get(o.id) ?? [], o);
      if (x === undefined) continue;
      const a = deptOfNode(net, x.node);
      if (a === b) continue;
      const h = handOf(`${a}\u0001${b}`);
      h.open++; h.openWait += Math.min(o.start ?? w.horizon, w.horizon) - o.arrival;
    }
    return { t, hand, entryIn, workBy, byTime, unpriced, openDept, departures: rep.departures, leadMean: rep.leadMean, resources: rep.resources ?? [] };
  });

  const passSeries = (d: string, part: 'wait' | 'work' | 'transit'): number[] => perRep.map((r) => (r.departures > 0 ? (r.t.get(d)?.[part] ?? 0) / r.departures : NaN)).filter(Number.isFinite);
  const passTime = (d: string, part: 'wait' | 'work' | 'transit'): number => mean(passSeries(d, part));
  const leadMean = mean(perRep.map((r) => r.leadMean).filter(Number.isFinite));
  const res = net.resources ?? [];
  const utilSeries = (rid: string): number[] => perRep.map((r) => r.resources.find((x) => x.id === rid)?.utilization ?? NaN).filter(Number.isFinite);
  const utilOf = (rid: string): number => mean(utilSeries(rid));

  const departments: DepartmentRow[] = ids
    .filter((id) => id !== NONE || net.stations.some((s) => s.department === undefined) || perRep.some((r) => r.t.has(NONE)))
    .map((id) => {
      const wait = passTime(id, 'wait');
      const work = passTime(id, 'work');
      const people = res.filter((r) => (r.department ?? NONE) === id);
      const loads = people.map((p) => utilOf(p.id)).filter(Number.isFinite);
      // the department's transits — fields only for the department the transit was given to (without the field on transits the output is unchanged)
      const roads = id === NONE ? [] : (net.transits ?? []).filter((x) => x.department === id).map((x) => x.id);
      const transit = roads.length > 0 ? passTime(id, 'transit') : 0;
      // CI over replications — on the same series as the means
      const total = perRep.map((r) => {
        const x = r.t.get(id);
        return r.departures > 0 ? ((x?.wait ?? 0) + (x?.work ?? 0) + (roads.length > 0 ? (x?.transit ?? 0) : 0)) / r.departures : NaN;
      });
      return {
        id: id === NONE ? null : id,
        title: titleOf(id),
        steps: net.stations.filter((s) => (s.department ?? NONE) === id).map((s) => s.id),
        people: people.map((p) => p.id),
        timePerPass: wait + work + transit, waitPerPass: wait, workPerPass: work,
        ...(roads.length > 0 ? { transits: roads, transitPerPass: transit } : {}),
        leadShare: (wait + work + transit) / leadMean,
        peopleLoad: loads.length > 0 ? mean(loads) : null,
        timePerPassCi: ciOfNonNeg(total), waitPerPassCi: ciOfNonNeg(passSeries(id, 'wait')),
        ...(openLogged ? { openAtEnd: mean(perRep.map((r) => r.openDept.get(id) ?? 0)) } : {}),
      };
    });
  const unaccountedShare = 1 - departments.reduce((a, d) => a + (Number.isFinite(d.leadShare) ? d.leadShare : 0), 0);

  // a handoff row — only if there were finished handoffs (unfinished ones alone go to the department's "by the end of the window")
  const keys = [...new Set(perRep.flatMap((r) => [...r.hand.entries()].filter(([, h]) => h.n > 0).map(([k]) => k)))];
  const lossSeries = new Map(keys.map((key) => [key, perRep.map((r) => ((r.hand.get(key)?.entry ?? 0) + (r.hand.get(key)?.gap ?? 0)) / W)] as const));
  const unpricedAll = [...new Set(perRep.flatMap((r) => [...r.unpriced]))].sort();
  const handoffs: HandoffRow[] = keys.map((key) => {
    const [a, b] = key.split('\u0001') as [string, string];
    const n = mean(perRep.map((r) => r.hand.get(key)?.n ?? 0));
    const tot = perRep.reduce((s, r) => s + (r.hand.get(key)?.n ?? 0), 0);
    const entry = perRep.reduce((s, r) => s + (r.hand.get(key)?.entry ?? 0), 0) / tot;
    const gap = perRep.reduce((s, r) => s + (r.hand.get(key)?.gap ?? 0), 0) / tot;
    const perUnit = n / W;
    const money = perRep.map((r) => (r.hand.get(key)?.money ?? 0) / W);
    const mPerUnit = mean(money);
    const openN = perRep.reduce((s, r) => s + (r.hand.get(key)?.open ?? 0), 0);
    return {
      from: a === NONE ? null : a, to: b === NONE ? null : b, perUnit, perWeek: upw === null ? null : perUnit * upw, entryWait: entry, gap, lossPerUnit: (entry + gap) * perUnit, top: false,
      perUnitCi: ciOfNonNeg(perRep.map((r) => (r.hand.get(key)?.n ?? 0) / W)), lossPerUnitCi: ciOfNonNeg(lossSeries.get(key)!),
      ...(priced ? { money: { perUnit: mPerUnit, perWeek: upw === null ? null : mPerUnit * upw, perWeekCi: upw === null ? null : ciOfNonNeg(money.map((x) => x * upw)), unpriced: unpricedAll } } : {}),
      ...(openLogged ? { openAtEnd: openN / perRep.length, openWaitSoFar: openN > 0 ? perRep.reduce((s, r) => s + (r.hand.get(key)?.openWait ?? 0), 0) / openN : null } : {}),
    };
  }).sort((x, y) => y.lossPerUnit - x.lossPerUnit || cmpCode(String(x.from), String(y.from)) || cmpCode(String(x.to), String(y.to)));
  handoffs.filter((h) => h.lossPerUnit > 0).slice(0, 3).forEach((h) => { h.top = true; });
  // a place in the top beyond noise — paired difference of losses with the NEXT one in the list (same replications — the common noise cancels)
  const keyOf = (h: HandoffRow): string => `${h.from ?? NONE}\u0001${h.to ?? NONE}`;
  handoffs.forEach((h, i) => {
    if (!h.top) return;
    const next = handoffs[i + 1];
    if (next === undefined) { h.aheadOfNext = null; return; }
    const xa = lossSeries.get(keyOf(h))!;
    const xb = lossSeries.get(keyOf(next))!;
    const ci = ciOf(xa.map((v, k) => v - xb[k]!));
    h.aheadOfNext = ci === null ? null : ci.lo > 0;
  });

  // people: time by step = taken × mean work time at the node × (1/speed) / (weighted mean of 1/speed at the node)
  const cfgRes = cfg.resources ?? [];
  const speed = (rid: string, node: string): number => cfgRes.find((r) => r.id === rid)?.skills[node] ?? res.find((r) => r.id === rid)?.skills[node] ?? 1;
  const nodes = [...new Set(perRep.flatMap((r) => r.resources.flatMap((x) => x.servedByStation.map((y) => y.station))))];
  const servedRep = (r: (typeof perRep)[number], rid: string, node: string): number => r.resources.find((x) => x.id === rid)?.servedByStation.find((y) => y.station === node)?.served ?? 0;
  const servedOf = (rid: string, node: string): number => mean(perRep.map((r) => servedRep(r, rid, node)));
  const workMean = (node: string): number => {
    const s = perRep.reduce((a, r) => a + (r.workBy.get(node)?.sum ?? 0), 0);
    const k = perRep.reduce((a, r) => a + (r.workBy.get(node)?.n ?? 0), 0);
    return k > 0 ? s / k : 0;
  };
  const invAvg = new Map(nodes.map((node) => {
    const tot = res.reduce((a, r) => a + servedOf(r.id, node), 0);
    const inv = res.reduce((a, r) => a + servedOf(r.id, node) / speed(r.id, node), 0);
    return [node, tot > 0 ? inv / tot : 1];
  }));
  // the log knows the performer — the person's time by step comes from the log, not from an estimate
  const byLog = perRep.some((r) => r.byTime.size > 0);
  const people: PersonRow[] = res.map((r) => {
    const rows = nodes.map((node) => {
      const served = servedOf(r.id, node);
      const time = byLog ? mean(perRep.map((p) => p.byTime.get(r.id)?.get(node) ?? 0)) : served * workMean(node) / speed(r.id, node) / (invAvg.get(node) ?? 1);
      const d = deptOfNode(net, node);
      return { step: node, department: d === NONE ? null : d, served, time };
    }).filter((x) => x.served > 0);
    const total = rows.reduce((a, x) => a + x.time, 0);
    const foreign = rows.filter((x) => (x.department ?? NONE) !== (r.department ?? NONE)).reduce((a, x) => a + x.time, 0);
    const avail = mean(perRep.map((p) => p.resources.find((x) => x.id === r.id)?.availableShare ?? NaN).filter(Number.isFinite));
    return {
      id: r.id, label: r.label ?? r.id, home: r.department ?? null,
      utilization: utilOf(r.id),
      availableShare: Number.isFinite(avail) ? avail : null,
      foreignShare: r.department === undefined || total <= 0 ? null : foreign / total,
      bySteps: rows.map((x) => ({ step: x.step, department: x.department, served: x.served, timeShare: total > 0 ? x.time / total : 0 })),
      utilizationCi: ciOfNonNeg(utilSeries(r.id)),
      timeBasis: byLog ? 'log' as const : 'estimate' as const,
    };
  });

  const method = [
    'время в отделе — по журналу визитов: Σ (конец − поступление) на шагах отдела в окне ÷ ушедших заявок (закон Литтла); доля — от среднего времени прохода',
    openLogged
      ? 'передачи — по журналу визитов (предшественник — последний завершённый визит той же заявки до поступления); ожидание и потери — по законченным визитам, не законченные к концу окна показаны отдельно («к концу окна ещё ждут»: сколько и сколько уже прождали — их ожидание продолжается)'
      : 'передачи — по журналу визитов (предшественник — последний завершённый визит той же заявки до поступления); визиты, не законченные к концу окна, не видны — при растущей очереди ожидание занижено',
    byLog
      ? 'работа в чужом отделе — по журналу: исполнитель визита записан движком, время — Σ (конец − начало) его визитов на шагах; при многозадачности это время в руках (дела идут параллельно), при вытеснении визит целиком у доделавшего'
      : 'работа в чужом отделе — взятые заявки по шагам × среднее время работы на шаге из журнала с поправкой на скорость человека; многозадачность и подхваты не учтены',
    'согласование считается работой отдела согласующего; планёрка и агент — отдела шага',
  ];
  if ((net.transits ?? []).some((x) => x.department !== undefined)) method.push('дорога с отделом — её время (зазор между визитами) в отделе дороги, если путь шаг → дорога → шаг однозначен; передача при этом считается как была');
  if ((net.forks?.length ?? 0) > 0) method.push('в сети есть параллельные ветки: предшественник визита — последний законченный из шагов, откуда схема ведёт прямо в этот шаг (через дорогу, расщепитель или сборку); на сборке — ветвь, закончившая последней');
  method.push(reps.length >= 2 ? 'ДИ — 95 % t-интервал по повторам; место стыка в топе проверено парной разницей потерь со следующим (те же повторы)' : 'повтор один — ДИ нет (разброс неизвестен)');
  if (priced) method.push(`деньги стыка — ожидание на входе × цена часа ожидания класса заявки (costs.waitPerHour, иначе «*»); время на стыке (дорога, сборка) не оценено; это та же очередь, что в разделе денег, — не складывать${unpricedAll.length > 0 ? `; без цены: ${unpricedAll.join(', ')} — их ожидание не посчитано` : ''}`);
  const out: DepartmentsResult = { departments, handoffs, people, unaccountedShare, unitsPerWeek: upw, unitShort: tu.short, replications: reps.length, window: W, method };
  SERIES.set(out, {
    served: new Map(res.map((r) => [r.id, perRep.map((p) => nodes.map((node) => ({ step: node, served: servedRep(p, r.id, node) })).filter((x) => x.served > 0))])),
    wait: new Map(ids.filter((id) => id !== NONE).map((id) => [id, perRep.map((r) => (r.departures > 0 ? (r.t.get(id)?.wait ?? 0) / r.departures : NaN))])),
    avail: new Map(res.map((r) => [r.id, perRep.map((p) => { const a = p.resources.find((x) => x.id === r.id)?.availableShare; return typeof a === 'number' && Number.isFinite(a) ? a : NaN; })])),
    entry: new Map(ids.filter((id) => id !== NONE).map((id) => [id, perRep.map((r) => { const z = r.entryIn.get(id); return z !== undefined && z.n > 0 ? z.s / z.n : NaN; })])),
    entryMean: new Map(ids.filter((id) => id !== NONE).map((id) => {
      const s = perRep.reduce((a, r) => a + (r.entryIn.get(id)?.s ?? 0), 0);
      const n = perRep.reduce((a, r) => a + (r.entryIn.get(id)?.n ?? 0), 0);
      return [id, n > 0 ? s / n : null] as const;
    })),
  });
  return out;
}

/**
 * Visit logs of the MAIN run (the CLI `explain` / `report` writes them in the same run, `opsRunScene` with
 * `departmentsLog`) — the section takes them instead of running the same replications a second time. One record
 * per process: the network (the same object) and seed/R/window must match, otherwise — a separate run, as before.
 * The log is bookkeeping only, the physics is the same (locked by `departments-prime.test.ts`: the section from
 * the main run equals a separate run bit for bit).
 */
export type RepLogs = Pick<RunResult, 'eventLog' | 'eventLogOpen'>;
let primed: { net: SandboxNet; seed: number; warmup: number; horizon: number; reps: readonly RunResult[]; logs: readonly RepLogs[] } | null = null;
/** counter for the lock test: how many times the section took the main run's logs / ran the replications itself */
export const departmentsRunStats = { primed: 0, simulated: 0 };
/** reset the counter (lock tests — each scenario starts from zero, with no dependence on order) */
export function resetDepartmentsRunStats(): void { departmentsRunStats.primed = 0; departmentsRunStats.simulated = 0; }

/**
 * Remember the main run — the totals of replications 0…R−1 (seed `run.seed`) and their logs separately (the totals
 * carry no log: the `--full` output does not change).
 */
export function primeDepartmentsRun(net: SandboxNet, run: { seed: number; warmup: number; horizon: number }, reps: readonly RunResult[], logs: readonly RepLogs[]): void {
  primed = { net, seed: run.seed, warmup: run.warmup, horizon: run.horizon, reps, logs };
}
/** Forget the logs (a new run of the process). */
export function clearDepartmentsRun(): void { primed = null; }

/** Run for the section: the same seed, replications and window as the main run, + the visit log (bookkeeping only, the physics is the same). */
export function departmentsRun(net: SandboxNet, run: { seed: number; replications: number; warmup: number; horizon: number }): DepartmentsResult {
  // the main run's logs — only if it is the same run (same network, seed, R, window, a log for every replication)
  const p = primed;
  if (p !== null && p.net === net && p.seed === run.seed && p.warmup === run.warmup && p.horizon === run.horizon
    && p.reps.length === run.replications && p.logs.every((l) => l.eventLog !== undefined)) {
    departmentsRunStats.primed++;
    return departmentsFromReps(net, p.reps.map((r, k) => ({ ...r, ...p.logs[k]! })), run);
  }
  departmentsRunStats.simulated++;
  const cfg = toNetworkCfg(net);
  const reps: RunResult[] = [];
  for (let r = 0; r < run.replications; r++) {
    reps.push(simulate(cfg, { seed: run.seed, replication: r, warmup: run.warmup, horizon: run.horizon, telemetry: { bucket: run.horizon - run.warmup, eventLog: true } }));
  }
  return departmentsFromReps(net, reps, run);
}

/** digits depend on the absolute value: "−123,4" is rounded like "123,4" (negatives used to always get a fraction) */
const num = (x: number, digits = 1): string => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : digits }) : '—');
/** time: small values get three digits (otherwise "0 ч" for a rare department reads as "no time") */
const t2 = (x: number): string => num(x, Math.abs(x) < 0.1 ? 3 : 2);
const pct = (x: number | null): string => (x !== null && Number.isFinite(x) ? `${Math.round(x * 100)}%` : '—');
/** " [95% ДИ a–b]" (95% CI) — only when the interval exists and is non-zero (≥ 2 replications and there is spread) */
const ciText = (ci: Ci | null | undefined, f: (x: number) => string, k = 1): string =>
  (ci == null || !(ci.hi - ci.lo > 1e-12) ? '' : ` [95% ДИ ${f(ci.lo * k)}–${f(ci.hi * k)}]`);
const money = (x: number, cur: string | undefined): string => `${Math.round(x).toLocaleString('ru-RU')}${cur !== undefined ? ` ${cur}` : ''}`;

/** Lines of the report section "Отделы и передачи между ними" (departments and handoffs). `who` — the person's name (an alias in an anonymised report). */
export function departmentsLines(net: SandboxNet, r: DepartmentsResult, who: (id: string) => string = (id) => (net.resources ?? []).find((x) => x.id === id)?.label ?? id): string[] {
  const u = r.unitShort;
  const title = (id: string | null): string => (id === null ? 'без отдела' : (net.departments ?? []).find((d) => d.id === id)?.title ?? id);
  const step = (id: string): string => net.stations.find((s) => s.id === id)?.label ?? id;
  const L: string[] = [];
  for (const d of r.departments) {
    const open = d.openAtEnd !== undefined && d.openAtEnd >= 0.05 ? `; к концу окна не закончено визитов ${num(d.openAtEnd)} (в среднем по повторам; в числа выше не вошли)` : '';
    L.push(`Отдел «${d.title}»: ${t2(d.timePerPass)} ${u} на проход${ciText(d.timePerPassCi, t2)} (ожидание ${t2(d.waitPerPass)} + работа ${t2(d.workPerPass)}${d.transitPerPass !== undefined ? ` + в пути ${t2(d.transitPerPass)}` : ''}) — ${pct(d.leadShare)} времени прохода; шагов ${d.steps.length}, людей ${d.people.length}${d.peopleLoad !== null ? `, загрузка людей ${pct(d.peopleLoad)}` : ''}${open}`);
  }
  if (Math.abs(r.unaccountedShare) >= 0.005) L.push(`Вне шагов (дороги, сборка, край окна): ${pct(r.unaccountedShare)} времени прохода`);
  if (r.handoffs.length === 0) L.push('Передач между отделами в окне нет');
  let rank = 0;
  for (const h of r.handoffs) {
    const wk = h.perWeek !== null;
    const rate = wk ? `${num(h.perWeek!)} в неделю` : `${num(h.perUnit, 3)} за ${u} (сколько ${u} в неделе — не задано: costs.unitsPerWeek)`;
    const loss = wk ? `${num(h.lossPerUnit * r.unitsPerWeek!)} заявко-${u} ожидания в неделю${ciText(h.lossPerUnitCi, (x) => num(x), r.unitsPerWeek!)}` : `${num(h.lossPerUnit, 3)} заявко-${u} ожидания за ${u}${ciText(h.lossPerUnitCi, (x) => num(x, 3))}`;
    const tag = h.top ? `⚠ стык №${++rank} по потерям${h.aheadOfNext === false ? ' (от следующего не отличим — в пределах шума повторов)' : ''} — ` : '';
    const cur = net.costs?.currency;
    const m = h.money === undefined ? '' : h.money.perWeek !== null
      ? `; ожидание на входе в деньгах ≈ ${money(h.money.perWeek, cur)} в неделю${ciText(h.money.perWeekCi, (x) => money(x, undefined))}`
      : `; ожидание на входе в деньгах ≈ ${num(h.money.perUnit, 3)}${cur !== undefined ? ` ${cur}` : ''} за ${u}`;
    const open = h.openAtEnd !== undefined && h.openAtEnd >= 0.05
      ? `; к концу окна ещё не закончено ${num(h.openAtEnd)} таких передач (уже прождали на входе в среднем ${t2(h.openWaitSoFar ?? NaN)} ${u} и ждут дальше — в числа выше не вошли)` : '';
    L.push(`${tag}Передача «${title(h.from)}» → «${title(h.to)}»: ${rate}; ожидание на входе ${t2(h.entryWait)} ${u}${h.gap > 1e-9 ? `, на стыке ещё ${t2(h.gap)} ${u}` : ''}; потери ${loss}${m}${open}`);
  }
  for (const p of r.people) {
    if (p.home === null) { L.push(`${who(p.id)}: домашний отдел не указан — работа в чужих отделах не посчитана`); continue; }
    const shift = p.availableShare !== null ? `, в смене ${pct(p.availableShare)} окна` : '';
    const alien = p.bySteps.filter((x) => (x.department ?? null) !== p.home && x.timeShare >= 0.005)
      .map((x) => `${step(x.step.includes('~') ? x.step.slice(0, x.step.indexOf('~')) : x.step)} ${pct(x.timeShare)}`);
    const foreign = p.foreignShare === null ? 'работы в окне нет' : p.foreignShare < 0.005 ? 'в чужих отделах не работает' : `${pct(p.foreignShare)} рабочего времени в чужих отделах: ${alien.join(', ')}`;
    L.push(`${who(p.id)} (отдел «${title(p.home)}»): загрузка ${pct(p.utilization)}${shift}; ${foreign}`);
  }
  L.push(`Метод: ${r.method.join('; ')}. Повторов ${r.replications}, окно ${num(r.window)} ${u}.`);
  return L;
}
