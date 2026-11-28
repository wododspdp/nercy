/**
 * WHEN items actually reach a step — for L004 ("0 people while items arrive").
 *
 * Earlier L004 compared the step's shift with arrival INTO THE SYSTEM (the source's `arrivalAt`): in a call-centre draft "second
 * line: 0 people from 0 to 9" — but from 0 to 8 the operators have no people either, and nothing reaches the second line at night.
 * With time-of-day routes (`when`) L004 was silent altogether, and so it was for shared-pool steps.
 *
 * Here — arrival windows in time, without flow numbers: the set of moments at which an item CAN arrive at a node.
 * We propagate through the network from the entry on the straight time axis [0; H) (the system starts empty, like a run), to a fixed point:
 *  · entry — moments where the profile rate > 0 (a class with its own profile is its own flow), minus the closed calendar;
 *  · step — releases only while it has people (its own shifts with breaks; for a pool step — at least one person with
 *    the skill on shift, "on call" counts too); what arrived without people accumulates and leaves in the very first interval with
 *    a shift (after that we assume the queue is cleared: the load is unknown here). Started work is finished —
 *    the release is extended past the shift end and past the arrival end by the support of the work duration (mean·(1 + 2·cv));
 *    `finishQueue` (how long the queue is worked off, unknown without the load) — no further than the same support;
 *  · road — a shift by the travel time (support: mean·(1 ± 2·cv)), a batch — plus waiting for a trip / timeout;
 *  · fork — every branch gets all that arrived; join — releases at the moments branches arrive;
 *  · an edge with time windows (`when`) passes only in its windows; an edge closed to a class does not pass.
 *
 * What is NOT here (so the windows are only narrower than real — L004 may stay silent but will not lie "items arrive" where
 * there are none — except roads with a very long tail): delays of approvals / stand-up meetings, retries with a pause, late
 * appointments, "hold the start" rules, schedules of shared resources. An interval with a shift after accumulation
 * is marked whole — with a long queue the release tail may go further (also narrower than real).
 *
 * No convergence (more than `MAX_ITER` passes) or the network cannot be parsed — `null`: the caller takes the earlier behaviour. If only
 * the computation with the work tail (`spill`) did not converge — `spill` = `at` (otherwise all of L004 vanished).
 */
import { calendarClosed, expandBreaks, inTimeWindows, type RateProfile } from '@ops/core';
import { sourceRoute, SANDBOX_SINK, SANDBOX_DLQ, type SandboxNet, type SandboxStation, type SandboxEdge } from '../logic/sandbox.js';

/** intervals [a; b) in ascending order, non-overlapping */
export type Iv = Array<[number, number]>;

const EPS = 1e-9;
const MAX_ITER = 400;
const LCM_CAP = 20_000;

function norm(xs: Iv): Iv {
  const s = xs.filter(([a, b]) => b - a > EPS).sort((x, y) => x[0] - y[0]);
  const out: Iv = [];
  for (const [a, b] of s) {
    const l = out[out.length - 1];
    if (l !== undefined && a <= l[1] + EPS) l[1] = Math.max(l[1], b);
    else out.push([a, b]);
  }
  return out;
}
const union = (a: Iv, b: Iv): Iv => norm([...a, ...b]);
export function intersect(a: Iv, b: Iv): Iv {
  const out: Iv = [];
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (hi - lo > EPS) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++; else j++;
  }
  return out;
}
function minus(a: Iv, b: Iv, H: number): Iv {
  const comp: Iv = [];
  let prev = 0;
  for (const [x, y] of b) { if (x > prev) comp.push([prev, x]); prev = Math.max(prev, y); }
  if (prev < H) comp.push([prev, H]);
  return intersect(a, comp);
}
const same = (a: Iv, b: Iv): boolean => a.length === b.length && a.every(([x, y], k) => Math.abs(x - b[k]![0]) < 1e-7 && Math.abs(y - b[k]![1]) < 1e-7);
const clip = (xs: Iv, H: number): Iv => norm(xs.map(([a, b]): [number, number] => [Math.max(0, a), Math.min(H, b)]));

/** steps "until `until`" (with a period — over the cycle) → intervals where the value > 0 */
function stepsOn(steps: Array<{ until: number; on: boolean }>, period: number | undefined, H: number, tailOn = false): Iv {
  const out: Iv = [];
  const last = steps[steps.length - 1]?.until ?? 0;
  const cyc = period ?? last;
  for (let c = 0; ; c++) {
    const off = c * cyc;
    if (off >= H || (period === undefined && c > 0)) break;
    let from = 0;
    for (const s of steps) { if (s.on) out.push([off + from, off + s.until]); from = s.until; }
    if (cyc <= 0) break;
  }
  if (period === undefined && tailOn) out.push([last, H]);
  return clip(out, H);
}

function profileOn(p: RateProfile, H: number): Iv {
  if (p.kind !== 'piecewise') return [[0, H]]; // sinusoid: amp ≤ base — zeros only at points
  const steps = p.steps.map((s) => ({ until: s.until, on: s.rate > 0 }));
  const last = p.steps[p.steps.length - 1]!;
  if (p.after === 'repeat') return stepsOn(steps, last.until, H);
  return stepsOn(steps, undefined, H, p.after === 'hold' && last.rate > 0);
}

/** shift → intervals where at least someone is on shift (breaks counted; "on call" — available) */
function staffOn(s: { steps: Array<{ until: number; servers: number; onCall?: unknown }>; period?: number; breaks?: Array<{ from: number; to: number; servers?: number }> }, H: number): Iv {
  const x = expandBreaks(s as Parameters<typeof expandBreaks>[0]);
  return stepsOn(x.steps.map((st) => ({ until: st.until, on: st.servers > 0 || (st as { onCall?: unknown }).onCall !== undefined })), x.period, H);
}

function gcd(a: number, b: number): number { while (b > 0) [a, b] = [b, a % b]; return a; }
/** LCM of the periods (to 1/1000 precision); too long — the largest period */
function lcmOf(ps: number[]): number {
  const q = ps.filter((p) => p > 0).map((p) => Math.round(p * 1000));
  if (q.length === 0) return 0;
  let l = q[0]!;
  for (const p of q.slice(1)) { l = (l / gcd(l, p)) * p; if (l / 1000 > LCM_CAP) return Math.max(...ps); }
  return l / 1000;
}

export interface ArrivalWindows {
  H: number;
  /** arrival windows at a node (the union over flows) */
  at: Record<string, Iv>;
  /**
   * The same, but the step release is extended by the work tail (started work is finished after the shift / arrival end). Wider than
   * `at`; the parts absent from `at` are only "finished towards the end" (by DES — a few items over weeks).
   */
  spill: Record<string, Iv>;
  /** when the step has people (its own shifts / pool people with the skill), the closed calendar subtracted */
  staffed: Record<string, Iv>;
  /** the same without the calendar — shifts as they are (to find the hours "nobody has a shift") */
  crew: Record<string, Iv>;
}

/** intervals of the `when` window on [0; H) */
function whenOn(w: NonNullable<SandboxEdge['when']>, H: number): Iv {
  const out: Iv = [];
  for (let off = 0; off < H; off += w.period) {
    for (const [a, b] of w.windows) {
      if (a < b) out.push([off + a, off + b]);
      else { out.push([off + a, off + w.period]); out.push([off, off + b]); }
    }
  }
  return clip(out, H);
}

function edgePasses(e: SandboxEdge, cid: string | undefined): boolean {
  if (e.to === SANDBOX_SINK || e.to === SANDBOX_DLQ) return false;
  if (e.classes !== undefined && (cid === undefined || !e.classes.includes(cid))) return false;
  const own = cid !== undefined && e.probByClass !== undefined && Object.hasOwn(e.probByClass, cid) ? e.probByClass[cid]! : e.prob;
  const tag = Object.values(e.probByTag ?? {}).some((v) => v > 0);
  // an edge with a window may turn out to be the only open one — the engine takes it even with weight 0
  return own > 0 || tag || e.when !== undefined;
}

/**
 * the step release by intervals: with a shift — what arrived plus what accumulated without people; without a shift — it accumulates.
 * Started work is finished (the engine does not take it away at the shift end, at lunch or under a closed calendar;
 * with `finishQueue` — all the more so), and an item taken at the last moment of arrival leaves later.
 * So the release is extended past the end of every work-start interval by `tail` — the support of the work duration (as for
 * a road: mean·(1 + 2·cv), with the slowest pace and performer). The tail is not taken beyond the support: the windows stay
 * narrower than real where the queue at the step is long (unknown without the load).
 */
function stationOut(inp: Iv, staffed: Iv, H: number, tail: number): Iv {
  const cuts = [...new Set([0, H, ...inp.flat(), ...staffed.flat()])].filter((x) => x >= 0 && x <= H).sort((a, b) => a - b);
  const has = (xs: Iv, m: number): boolean => xs.some(([a, b]) => m >= a && m < b);
  const start: Iv = [];
  let backlog = false;
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!; const b = cuts[k + 1]!;
    if (b - a <= EPS) continue;
    const m = (a + b) / 2;
    const s = has(staffed, m); const i = has(inp, m);
    if (s) {
      if (i || backlog) start.push([a, b]);
      backlog = false;
    } else if (i) backlog = true;
  }
  return clip(norm(start).map(([a, b]): [number, number] => [a, b + tail]), H);
}

/**
 * The support of the step's work duration for flow `cid` — mean·(1 + 2·cv) (as for a road), multiplied by the slowest
 * pace (`servicePace`, beyond its steps — 1) and divided by the lowest speed of a pool person with the step's skill.
 * The class time — as in the engine: the class's own (`serviceMean` / `serviceCv`) — at all steps, otherwise — the step's.
 */
function serviceTail(net: SandboxNet, st: SandboxStation, cid: string | undefined): number {
  const entry = net.stations.find((s) => s.id === sourceRoute(net));
  const c = cid === undefined ? undefined : (net.source.classes ?? []).find((x) => x.id === cid);
  const own = c !== undefined && (c.serviceMean !== undefined || c.serviceCv !== undefined);
  const mean = own ? (c!.serviceMean ?? entry?.serviceMean ?? 1) : st.serviceMean;
  const cv = own ? (c!.serviceCv ?? entry?.serviceCv ?? 1) : st.serviceCv;
  const pace = Math.max(1, ...(st.servicePace?.steps ?? []).map((x) => x.factor));
  const speeds = st.staffedBy === 'pool' ? (net.resources ?? []).map((r) => r.skills[st.id]).filter((v): v is number => v !== undefined && v > 0) : [];
  const speed = speeds.length > 0 ? Math.min(...speeds) : 1;
  const t = (mean * (1 + 2 * cv) * pace) / speed;
  return Number.isFinite(t) && t > 0 ? t : 0;
}

/** the step release by intervals (the earlier one, without the work tail): with a shift — what arrived plus what accumulated without people; without a shift — it accumulates */
function stationOutCore(inp: Iv, staffed: Iv, H: number, finishQueue: number): Iv {
  const cuts = [...new Set([0, H, ...inp.flat(), ...staffed.flat()])].filter((x) => x >= 0 && x <= H).sort((a, b) => a - b);
  const has = (xs: Iv, m: number): boolean => xs.some(([a, b]) => m >= a && m < b);
  const out: Iv = [];
  let backlog = false;
  let prevWork = false;
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k]!; const b = cuts[k + 1]!;
    if (b - a <= EPS) continue;
    const m = (a + b) / 2;
    const s = has(staffed, m); const i = has(inp, m);
    if (s) {
      if (i || backlog) out.push([a, b]);
      prevWork = i || backlog;
      backlog = false;
    } else {
      if (finishQueue > 0 && prevWork) out.push([a, Math.min(b, a + finishQueue)]);
      if (i) backlog = true;
      prevWork = false;
    }
  }
  return norm(out);
}

export function arrivalWindows(net: SandboxNet): ArrivalWindows | null {
  try {
    const people = net.resources ?? [];
    const periods: number[] = [];
    let flat = 1;
    const prof = net.source.profile;
    const noteProfile = (p: RateProfile | undefined): void => {
      if (p === undefined) return;
      if (p.kind === 'sinusoid') { periods.push(p.period); return; }
      const last = p.steps[p.steps.length - 1]!.until;
      if (p.after === 'repeat') periods.push(last); else flat = Math.max(flat, last);
    };
    noteProfile(prof);
    for (const c of net.source.classes ?? []) noteProfile(c.profile);
    const noteStaff = (s: { steps: Array<{ until: number }>; period?: number } | undefined): void => {
      if (s === undefined) return;
      if (s.period !== undefined) periods.push(s.period); else flat = Math.max(flat, s.steps[s.steps.length - 1]?.until ?? 0);
    };
    for (const st of net.stations) noteStaff(st.staffing);
    for (const r of people) noteStaff(r.staffing);
    const allOut = [...net.stations.map((s) => s.out), ...(net.transits ?? []).map((t) => t.out), ...(net.joins ?? []).map((j) => j.out)];
    for (const out of allOut) for (const e of out) if (e.when !== undefined) periods.push(e.when.period);
    const L = lcmOf(periods);
    let delay = 0;
    for (const t of net.transits ?? []) {
      delay += t.meanTime * (1 + 2 * t.cv) + (t.batch !== undefined ? (t.batch.period ?? t.batch.timeout ?? 0) : 0);
    }
    const H = 4 * Math.max(L, flat, 1) + delay;
    const closed = net.calendar !== undefined ? clip(calendarClosed(net.calendar), H) : [];

    // step shifts: its own or the pool (at least one person with the skill)
    const staffed: Record<string, Iv> = Object.create(null) as Record<string, Iv>;
    const crew: Record<string, Iv> = Object.create(null) as Record<string, Iv>;
    for (const st of net.stations) {
      let on: Iv;
      if (st.staffedBy === 'pool') {
        on = [];
        for (const r of people) {
          if (r.skills[st.id] === undefined) continue; // speed > 0 is checked by the validator
          on = union(on, r.staffing === undefined ? [[0, H]] : staffOn(r.staffing, H));
        }
      } else on = st.staffing === undefined ? [[0, H]] : staffOn(st.staffing, H);
      crew[st.id] = on;
      staffed[st.id] = minus(on, closed, H);
    }

    // flows: without classes — one; with classes — each class (its own profile or the shared flow)
    const mainOn = (): Iv => (prof !== undefined ? profileOn(prof, H) : net.source.lambda > 0 ? [[0, H]] : []);
    const streams: Array<{ cid: string | undefined; src: Iv }> = [];
    const cls = net.source.classes ?? [];
    if (cls.length === 0) streams.push({ cid: undefined, src: mainOn() });
    else for (const c of cls) {
      if (c.profile !== undefined) streams.push({ cid: c.id, src: profileOn(c.profile, H) });
      else if (c.share > 0) streams.push({ cid: c.id, src: mainOn() });
    }

    const stById = new Map(net.stations.map((s) => [s.id, s] as const));
    const trById = new Map((net.transits ?? []).map((t) => [t.id, t] as const));
    const fkById = new Map((net.forks ?? []).map((f) => [f.id, f] as const));
    const jnById = new Map((net.joins ?? []).map((j) => [j.id, j] as const));
    const whenCache = new Map<SandboxEdge, Iv>();
    const entry = sourceRoute(net);
    // nodes on a loop (rework, return). The work tail on a loop was added on every pass —
    // the window grew by a tail per pass and with a long arrival pause did not converge within MAX_ITER. On a loop the arrival is limited
    // to the windows without the tail, extended by the sum of the tails of the steps UPSTREAM (except the node itself): each step adds
    // its tail once per release; chains without loops — as they were.
    const succ = (id: string): string[] => {
      const st = stById.get(id); if (st !== undefined) return st.out.map((e) => e.to);
      const tr = trById.get(id); if (tr !== undefined) return tr.out.map((e) => e.to);
      const jn = jnById.get(id); if (jn !== undefined) return jn.out.map((e) => e.to);
      const fk = fkById.get(id); if (fk !== undefined) return [...fk.branches];
      return [];
    };
    /** where each node reaches (without itself, unless it is on a loop) */
    const reach = new Map<string, Set<string>>();
    for (const id of [...stById.keys(), ...trById.keys(), ...jnById.keys(), ...fkById.keys()]) {
      const seen = new Set<string>(); const todo = succ(id);
      while (todo.length > 0) {
        const x = todo.pop()!;
        if (seen.has(x)) continue;
        seen.add(x); todo.push(...succ(x));
      }
      reach.set(id, seen);
    }
    const onLoop = (id: string): boolean => reach.get(id)?.has(id) === true;
    const tailOf = (st: SandboxStation, cid: string | undefined): number => Math.max(serviceTail(net, st, cid), st.finishQueue === true ? st.serviceMean : 0);
    /**
     * arrival windows over all flows (and per flow — arrival at nodes); `withTail` — the step release is extended by the
     * work tail; `base` — arrival without the tail per flow (for nodes on a loop)
     */
    const run = (withTail: boolean, base?: Array<Map<string, Iv>>): { at: Record<string, Iv>; per: Array<Map<string, Iv>> } | null => {
      const at: Record<string, Iv> = Object.create(null) as Record<string, Iv>;
      const per: Array<Map<string, Iv>> = [];
      for (const [si, { cid, src }] of streams.entries()) {
        const inp = new Map<string, Iv>([[entry, minus(src, closed, H)]]);
        const capOf = new Map<string, number>();
        const cap = (id: string, xs: Iv): Iv => {
          const b = base?.[si]?.get(id);
          if (!withTail || b === undefined || !onLoop(id)) return xs;
          if (!capOf.has(id)) capOf.set(id, net.stations.reduce((acc, st) => acc + (st.id !== id && reach.get(st.id)!.has(id) ? tailOf(st, cid) : 0), 0));
          const up = capOf.get(id)!;
          return intersect(xs, clip(b.map(([x, y]): [number, number] => [x, y + up]), H));
        };
        let changed = true;
        let iter = 0;
        while (changed) {
          if (++iter > MAX_ITER) return null;
          changed = false;
          const next = new Map<string, Iv>([[entry, inp.get(entry)!]]);
          const push = (to: string, xs: Iv): void => { next.set(to, union(next.get(to) ?? [], cap(to, xs))); };
          for (const [id, xs] of inp) {
            if (xs.length === 0) continue;
            const st: SandboxStation | undefined = stById.get(id);
            const tr = trById.get(id);
            const fk = fkById.get(id);
            const jn = jnById.get(id);
            let out: Iv; let edges: SandboxEdge[];
            if (st !== undefined) { out = withTail ? stationOut(xs, staffed[id]!, H, tailOf(st, cid)) : stationOutCore(xs, staffed[id]!, H, st.finishQueue === true ? st.serviceMean : 0); edges = st.out; }
            else if (tr !== undefined) {
              const lo = tr.meanTime * Math.max(0, 1 - 2 * tr.cv);
              const wait = tr.batch === undefined ? 0 : tr.batch.period ?? tr.batch.timeout ?? H;
              const hi = tr.meanTime * (1 + 2 * tr.cv) + wait;
              out = clip(xs.map(([a, b]): [number, number] => [a + lo, b + hi]), H);
              edges = tr.out;
            } else if (fk !== undefined) { for (const b of fk.branches) push(b, xs); continue; }
            else if (jn !== undefined) { out = xs; edges = jn.out; }
            else continue;
            for (const e of edges) {
              if (!edgePasses(e, cid)) continue;
              let w = out;
              if (e.when !== undefined) {
                if (!whenCache.has(e)) whenCache.set(e, whenOn(e.when, H));
                w = intersect(out, whenCache.get(e)!);
              }
              push(e.to, w);
            }
          }
          for (const [id, xs] of next) if (!same(xs, inp.get(id) ?? [])) changed = true;
          for (const id of inp.keys()) if (!next.has(id)) changed = true;
          // monotone: the windows only grow (what accumulated does not vanish) — otherwise there may be no fixed point
          for (const [id, xs] of inp) next.set(id, union(next.get(id) ?? [], xs));
          inp.clear();
          for (const [id, xs] of next) inp.set(id, xs);
        }
        for (const [id, xs] of inp) at[id] = union(at[id] ?? [], xs);
        per.push(inp);
      }
      return { at, per };
    };
    const core = run(false);
    if (core === null) return null;
    const at = core.at;
    // the tail computation did not converge — the windows without the tail (not null: otherwise all of L004 vanishes)
    const spill = run(true, core.per)?.at ?? at;
    // a check that inTimeWindows and whenOn agree (a cheap guard against an error in windows across midnight)
    for (const e of whenCache.keys()) {
      const w = whenCache.get(e)!;
      for (const t of [0.25, e.when!.period / 2]) if (inTimeWindows(e.when!, t) !== w.some(([a, b]) => t >= a && t < b)) return null;
    }
    return { H, at, spill, staffed, crew };
  } catch {
    return null;
  }
}

/**
 * Where the step's intake window overlaps the arrival: parts of [a; b) in cycle coordinates (with a period — over all copies
 * of the cycle on the axis; without a period — only [a; b) itself). Empty — nothing arrives at the step in these hours.
 */
export function arrivingIn(w: ArrivalWindows, id: string, a: number, b: number, period: number | undefined): Iv {
  const xs = w.at[id] ?? [];
  const pieces: Iv = [];
  const n = period !== undefined && period > 0 ? Math.ceil(w.H / period) : 1;
  for (let c = 0; c < n; c++) {
    const off = period !== undefined ? c * period : 0;
    for (const [x, y] of intersect(xs, [[a + off, Math.min(b + off, w.H)]])) pieces.push([x - off, y - off]);
  }
  return norm(pieces);
}

/**
 * Like `arrivingIn`, but part of the arrival is extended by the work tail upstream (`spill`): started work is finished after
 * the shift end, and an item reaches the step later ("from 18 to 22.3", not "to 22"). Only the `spill` intervals that
 * touch the `at` arrival are taken: a window reached only by "finished towards the end" (by DES — a few items over weeks) gives
 * no new finding. No arrival by `at` — empty, as before.
 */
export function arrivingWithTail(w: ArrivalWindows, id: string, a: number, b: number, period: number | undefined): Iv {
  const core = arrivingIn(w, id, a, b, period);
  const full = arrivingIn({ ...w, at: w.spill }, id, a, b, period);
  const touches = ([x, y]: [number, number]): boolean => core.some(([c, d]) => c <= y + EPS && x <= d + EPS);
  return union(core, full.filter(touches));
}

/**
 * The shift cycle of pool people with the step's skill — the LCM of their periods; if someone has a shift without a period (after the last
 * step it is absent until the end of the run) — `undefined`, there is no cycle.
 */
export function poolCycle(net: SandboxNet, stationId: string): number | undefined {
  const ps: number[] = [];
  for (const r of net.resources ?? []) {
    if (r.skills[stationId] === undefined || r.staffing === undefined) continue;
    if (r.staffing.period === undefined) return undefined;
    ps.push(r.staffing.period);
  }
  return ps.length === 0 ? 0 : lcmOf(ps);
}

/** the complement of the intervals on [a; b) */
export function gaps(xs: Iv, a: number, b: number): Iv {
  const out: Iv = [];
  let prev = a;
  for (const [x, y] of intersect(xs, [[a, b]])) { if (x > prev + EPS) out.push([prev, x]); prev = Math.max(prev, y); }
  if (b > prev + EPS) out.push([prev, b]);
  return out;
}
