/**
 * EVENT LOG → WEEKLY RHYTHM, PEOPLE PRESENCE, TRANSITION SHARES.
 *
 * What the basic log import lacked: it estimated λ as one number for the whole log, while a real
 * flow — "dense by day, empty at night, a peak on Saturday" — is a profile over the 168 hours of a week.
 * People "work 9–18 on weekdays but are absent on 20% of days" — also by hour. Transition shares
 * between steps come from the sequence of events of one job.
 *
 * Limits stated out loud:
 *  - TOPOLOGY IS NOT INFERRED. Transition shares are computed only for nodes a human has already
 *    drawn; a transition missing from the scheme is returned in the list "in the log, not on the
 *    scheme" — it is never added to the network silently.
 *  - PRESENCE IS BY ACTIVITY. "No events in this hour" ≠ "the person was absent": in a quiet hour
 *    a present person leaves no trace. So presence is a LOWER bound; this
 *    assumption is returned in `assumptions`, and the number is marked "assumed", not "measured".
 *  - TIME ZONE. ISO timestamps are converted to hour of week using the offset `tzOffsetH` (0 = UTC by
 *    default); numeric timestamps are counted from Monday 00:00 (offset `weekStartH`).
 *  - SEASON. The profile is the average over the log window; for a peak and an off-season the log is cut by dates
 *    and a profile is built for each window separately (scenes).
 */
import { tr, trp, type RateProfile, type TextPair } from '@ops/core';

/** start of the warning about journal transitions missing from the scheme: discover leaves it out (its own line says so) */
export const LOG_MISSING_ON_NET: TextPair = ['в журнале есть переходы, которых нет на схеме (не добавлены): ', 'the journal has transitions that are not in the scheme (not added): '];
import type { LogRecord } from './import-log.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { setMark } from './param-marks.js';
import { cmpCode } from './cmp.js';

export const WEEK_H = 168;

export interface WeekClock {
  /** seconds in a model time unit (hours — 3600) */
  unitSec: number;
  /** ISO: time zone offset from UTC, h; numeric: where Monday 00:00 is (h from the log zero) */
  tzOffsetH?: number;
  weekStartH?: number;
  /** ISO timestamps (the epoch 1970-01-01 is a Thursday) or numeric ones */
  iso: boolean;
  /**
   * log parsing shifts time to the log zero (`ParseLogResult.originSec`) — without adding this
   * shift back, the hour of week of ISO timestamps would be counted from the first record, not from the calendar
   */
  originSec?: number;
}

/**
 * Absolute hour from Monday 00:00 of some week (without wrapping): both the hour of week and
 * the week number come from it — by ONE formula (the presence week number and the profile denominator
 * used to be computed differently, and the mismatch was hidden by clipping the share to 1).
 */
function absHour(tSec: number, c: WeekClock): number {
  // the Unix epoch is Thursday 00:00 UTC: 72 h from Monday to Thursday
  const shift = c.iso ? 72 + (c.tzOffsetH ?? 0) : -(c.weekStartH ?? 0);
  return (tSec + (c.originSec ?? 0)) / 3600 + shift;
}
const mod = (x: number, m: number): number => ((x % m) + m) % m;

/** Hour of week [0; 168) from Monday 00:00. */
export function hourOfWeek(tSec: number, c: WeekClock): number {
  return mod(absHour(tSec, c), WEEK_H);
}

/** At most five years of hour-by-hour traversal — a guard against "milliseconds taken for seconds". */
const MAX_WINDOW_H = 24 * 366 * 5;

/**
 * Hourly coverage of the window: how many hours (with fractions at the edges) each hour of week was in the window
 * and which of its occurrences ("week:hour") were observed. Counting whole occurrences of an hour lost
 * the partial hours at the window edges — an arrival in a partial hour entered the numerator but not the denominator.
 */
export function windowExposure(window: { from: number; to: number }, c: WeekClock): { hours: number[]; seen: Set<string> } {
  const hours = new Array<number>(WEEK_H).fill(0);
  const seen = new Set<string>();
  const a = absHour(window.from, c);
  const b = absHour(window.to, c);
  if (b - a > MAX_WINDOW_H) throw new Error(tr(`окно журнала ${((b - a) / 24).toFixed(0)} сут. — больше 5 лет; проверьте единицы времени (--unit)`, `the journal window is ${((b - a) / 24).toFixed(0)} days, more than 5 years; check the time units (--unit)`));
  for (let x = a; x < b;) {
    const next = Math.floor(x) + 1;
    const bin = mod(Math.floor(x), WEEK_H);
    hours[bin]! += Math.min(next, b) - x;
    seen.add(`${Math.floor(Math.floor(x) / WEEK_H)}:${bin}`);
    x = next;
  }
  return { hours, seen };
}

export interface ArrivalProfileResult {
  /** λ(t) profile in model units: 168 hourly steps, the cycle is a week */
  profile: RateProfile;
  /** mean rate over the week */
  mean: number;
  /** jobs in the log (by the first event of a job) */
  cases: number;
  /** how many full weeks the window covers — fewer than 2 gives a profile with one observation per hour */
  weeks: number;
  warnings: string[];
}

/** First event of every job (by id; without an id every record is its own job). */
export function caseStarts(records: readonly LogRecord[]): Array<{ id: string; t: number; cls?: string }> {
  const first = new Map<string, { t: number; cls?: string }>();
  records.forEach((r, i) => {
    const id = r.id ?? `#${i}`;
    const prev = first.get(id);
    if (prev === undefined || r.arrival < prev.t) first.set(id, { t: r.arrival, ...(r.cls !== undefined ? { cls: r.cls } : prev?.cls !== undefined ? { cls: prev.cls } : {}) });
    else if (prev.cls === undefined && r.cls !== undefined) prev.cls = r.cls;
  });
  return [...first.entries()].map(([id, v]) => ({ id, ...v }));
}

/**
 * Arrival profile by hour of week: λ(hour) = jobs that arrived in this hour of week / how many times
 * this hour was in the log window. The window is [first event; last event] of the log (over all
 * records), not of arrivals: otherwise a tail without arrivals would fall out of the denominator.
 */
export function arrivalProfile(
  starts: ReadonlyArray<{ t: number }>, window: { from: number; to: number }, c: WeekClock,
): ArrivalProfileResult {
  const warnings: string[] = [];
  const counts = new Array<number>(WEEK_H).fill(0);
  for (const s of starts) counts[Math.floor(hourOfWeek(s.t, c))]!++;
  const weeks = (window.to - window.from) / (WEEK_H * 3600);
  if (weeks < 2) warnings.push(tr(`журнал покрывает ${weeks.toFixed(1)} нед. — каждый час недели наблюдался ≤ 2 раз, профиль шумный; нужен журнал за 4+ недели (или проверьте единицы времени)`, `the journal covers ${weeks.toFixed(1)} weeks: each hour of the week was seen ≤ 2 times, the profile is noisy; a journal of 4+ weeks is needed (or check the time units)`));
  const perUnit = c.unitSec / 3600; // jobs per hour → per model unit
  const { hours } = windowExposure(window, c);
  // λ of an hour of week = arrivals / observed hours of that hour of week (with fractions at the window edges)
  const rates = counts.map((n, bin) => (hours[bin]! > 0 ? (n / hours[bin]!) * perUnit : 0));
  const hToUnit = 3600 / c.unitSec;
  const steps = rates.map((rate, bin) => ({ until: (bin + 1) * hToUnit, rate }));
  const mean = rates.reduce((a, b) => a + b, 0) / WEEK_H;
  if (!(mean > 0)) warnings.push(tr('в окне журнала нет ни одного прихода — профиль нулевой', 'no arrivals in the journal window: the profile is zero'));
  return { profile: { kind: 'piecewise', steps, after: 'repeat' }, mean, cases: starts.length, weeks, warnings };
}

export interface PresenceResult {
  resource: string;
  /** the person's schedule in model units: steps by hour of week, servers 0/1, presence — the share of weeks */
  staffing: { period: number; steps: Array<{ until: number; servers: number; presence?: number }> };
  /** hours of week in which the person was active at least once */
  activeHours: number;
}

/**
 * Presence by hour of week: in what share of weeks the person had activity in this hour
 * (a start, completion or arrival event with their name). Share 0 → off shift; share p > 0
 * → on shift with probability p of being "on site". Neighbouring hours with the same share are merged.
 */
export function presenceFromLog(
  records: readonly LogRecord[], window: { from: number; to: number }, c: WeekClock,
): PresenceResult[] {
  const { seen } = windowExposure(window, c);
  const occ = new Array<number>(WEEK_H).fill(0);
  for (const k of seen) occ[Number(k.split(':')[1])]!++;
  const byRes = new Map<string, Set<string>>(); // person → "week:hour" — the same key as the window uses
  for (const r of records) {
    if (r.resource === undefined) continue;
    const set = byRes.get(r.resource) ?? new Set<string>();
    for (const t of [r.start, r.end, r.start === undefined ? r.arrival : undefined]) {
      if (t === undefined) continue;
      const h = Math.floor(absHour(t, c));
      const key = `${Math.floor(h / WEEK_H)}:${mod(h, WEEK_H)}`;
      // an event exactly on the right edge of the window is outside the observed occurrences and is not counted
      if (seen.has(key)) set.add(key);
    }
    byRes.set(r.resource, set);
  }
  const hToUnit = 3600 / c.unitSec;
  const out: PresenceResult[] = [];
  for (const [resource, set] of byRes) {
    const hits = new Array<number>(WEEK_H).fill(0);
    for (const k of set) hits[Number(k.split(':')[1])]!++;
    // the share is ≤ 1 by construction (activity keys ⊂ observed occurrences) — no clipping that would hide an error
    const share = hits.map((n, bin) => (occ[bin]! > 0 ? n / occ[bin]! : 0));
    // rounding to 0.05: an estimate from ~10 weeks has no more digits, and merged steps are easier to read
    const q = share.map((p) => Math.round(p * 20) / 20);
    const steps: Array<{ until: number; servers: number; presence?: number }> = [];
    for (let bin = 0; bin < WEEK_H; bin++) {
      const p = q[bin]!;
      const servers = p > 0 ? 1 : 0;
      const presence = p > 0 && p < 1 ? p : undefined;
      const last = steps[steps.length - 1];
      if (last !== undefined && last.servers === servers && last.presence === presence) last.until = (bin + 1) * hToUnit;
      else steps.push({ until: (bin + 1) * hToUnit, servers, ...(presence !== undefined ? { presence } : {}) });
    }
    out.push({ resource, staffing: { period: WEEK_H * hToUnit, steps }, activeHours: q.filter((p) => p > 0).length });
  }
  return out.sort((a, b) => cmpCode(a.resource, b.resource));
}

export interface RouteShares {
  /** node → (next node → number of transitions); the last step of a job leads to SINK */
  counts: Record<string, Record<string, number>>;
  /** transitions from the log between nodes that are NOT on the scheme — never added silently */
  missingOnNet: Array<{ from: string; to: string; n: number }>;
  /** shares by scheme node: node → target → share (over the edges that exist on the scheme) */
  shares: Record<string, Record<string, number>>;
  /** the same by job class (if the log has a job type) */
  sharesByClass?: Record<string, Record<string, Record<string, number>>>;
}

/** Transition shares from job sequences, checked against the scheme (the topology comes from a human). */
export function routeShares(records: readonly LogRecord[], net: SandboxNet): RouteShares {
  const byCase = new Map<string, LogRecord[]>();
  records.forEach((r, i) => {
    const id = r.id ?? `#${i}`;
    const list = byCase.get(id) ?? [];
    list.push(r);
    byCase.set(id, list);
  });
  const counts: Record<string, Record<string, number>> = {};
  const clsCounts: Record<string, Record<string, Record<string, number>>> = {};
  const bump = (m: Record<string, Record<string, number>>, a: string, b: string): void => {
    (m[a] ??= {})[b] = ((m[a] ??= {})[b] ?? 0) + 1;
  };
  for (const list of byCase.values()) {
    const seq = [...list].sort((a, b) => (a.start ?? a.arrival) - (b.start ?? b.arrival));
    const cls = seq.find((r) => r.cls !== undefined)?.cls;
    for (let k = 0; k < seq.length; k++) {
      const from = seq[k]!.node;
      const to = k + 1 < seq.length ? seq[k + 1]!.node : SANDBOX_SINK;
      // a job whose last step has no completion is still in progress: its "exit to SINK" was not observed
      if (k + 1 === seq.length && seq[k]!.censored) continue;
      bump(counts, from, to);
      if (cls !== undefined) bump((clsCounts[cls] ??= {}), from, to);
    }
  }
  const onNet = new Map(net.stations.map((s) => [s.id, new Set(s.out.map((e) => e.to))]));
  const missingOnNet: RouteShares['missingOnNet'] = [];
  const toShares = (m: Record<string, Record<string, number>>, report: boolean): Record<string, Record<string, number>> => {
    const res: Record<string, Record<string, number>> = {};
    for (const [from, tos] of Object.entries(m)) {
      const edges = onNet.get(from);
      if (edges === undefined) continue; // the node is not on the scheme — leave it alone
      let total = 0;
      for (const [to, n] of Object.entries(tos)) {
        if (edges.has(to)) total += n;
        else if (report) missingOnNet.push({ from, to, n });
      }
      if (total === 0) continue;
      res[from] = {};
      for (const [to, n] of Object.entries(tos)) if (edges.has(to)) res[from]![to] = n / total;
    }
    return res;
  };
  const shares = toShares(counts, true);
  const classes = Object.keys(clsCounts);
  return {
    counts,
    missingOnNet: missingOnNet.sort((a, b) => b.n - a.n),
    shares,
    ...(classes.length > 0 ? { sharesByClass: Object.fromEntries(classes.map((c) => [c, toShares(clsCounts[c]!, false)])) } : {}),
  };
}

export interface ApplyLogResult {
  net: SandboxNet;
  /** what was changed — shown to the human before applying */
  changes: string[];
  /** what is ASSUMED rather than measured */
  assumptions: string[];
  warnings: string[];
  missingOnNet: RouteShares['missingOnNet'];
}

/**
 * Applies a log to a scheme: the arrival profile (by class — shares and own profiles), edge shares
 * of existing nodes, schedules of existing people. It creates and deletes nothing:
 * nodes, edges and people come from a human; the log supplies only numbers.
 */
export function applyLogToNet(net: SandboxNet, records: readonly LogRecord[], c: WeekClock): ApplyLogResult {
  if (records.length === 0) throw new Error(tr('журнал пуст — применять нечего (пустая выгрузка не затирает схему)', 'the journal is empty: nothing to apply (an empty export does not overwrite the scheme)'));
  const next: SandboxNet = structuredClone(net);
  const changes: string[] = [];
  const assumptions: string[] = [
    tr('присутствие людей — по следам в журнале: «нет событий в этот час» засчитано как «не было», это оценка снизу', 'presence of people is from their traces in the journal: "no events this hour" counts as "absent", a lower bound'),
    tr(`час недели — по ${c.iso ? `UTC${(c.tzOffsetH ?? 0) >= 0 ? '+' : ''}${c.tzOffsetH ?? 0}` : 'отсчёту от понедельника 00:00'}`, `hour of the week by ${c.iso ? `UTC${(c.tzOffsetH ?? 0) >= 0 ? '+' : ''}${c.tzOffsetH ?? 0}` : 'counting from Monday 00:00'}`),
  ];
  const warnings: string[] = [];
  const from = Math.min(...records.map((r) => r.arrival));
  const to = Math.max(...records.map((r) => Math.max(r.arrival, r.start ?? -Infinity, r.end ?? -Infinity)));
  const window = { from, to };
  /* a WEEKLY rhythm from a log shorter than a day is not an estimate but an invention. The typical
  cause is units: hours read as seconds squeeze 4 weeks into 11 minutes, and the flow
  comes out thousands of times larger. A refusal with a hint, not a scheme with insane numbers. */
  if (to - from < 24 * 3600) {
    throw new Error(tr(`журнал покрывает ${((to - from) / 3600).toFixed(2)} ч — для ритма недели нужно хотя бы неделя; если время записано числами, проверьте единицы (--unit hour|min|sec|ms)`, `the journal covers ${((to - from) / 3600).toFixed(2)} h; the weekly rhythm needs at least a week; if time is written as numbers, check the units (--unit hour|min|sec|ms)`));
  }
  const starts = caseStarts(records);

  // 1. arrivals: the overall profile and, with job types, the shares and the profile of each class
  const all = arrivalProfile(starts, window, c);
  warnings.push(...all.warnings);
  const known = new Set((next.source.classes ?? []).map((x) => x.id));
  const logCls = [...new Set(starts.map((s) => s.cls).filter((x): x is string => x !== undefined))];
  if (logCls.length > 0 && known.size > 0) {
    for (const k of logCls) if (!known.has(k)) warnings.push(tr(`тип заявки «${k}» есть в журнале, но нет в схеме — его заявки не учтены в профилях классов`, `item type "${k}" is in the journal but not in the scheme; its items are not counted in the class profiles`));
    next.source.classes = next.source.classes!.map((cl) => {
      const mine = starts.filter((s) => s.cls === cl.id);
      if (mine.length === 0) return cl;
      const p = arrivalProfile(mine, window, c);
      changes.push(tr(`класс «${cl.id}»: свой профиль прихода по 168 ч, в среднем ${p.mean.toFixed(3)}/ед. (${mine.length} заявок)`, `class "${cl.id}": its own arrival profile over 168 h, mean ${p.mean.toFixed(3)}/unit (${mine.length} items)`));
      return { ...cl, share: mine.length / starts.length, profile: p.profile };
    });
  } else {
    next.source.profile = all.profile;
    next.source.lambda = all.mean;
    /*
     * λ now comes from the log — the mark about the previous number no longer applies to it. It becomes a
     * measurement from the log with the measured number. The range held absolute bounds for the PREVIOUS λ
     * (0.6–0.9 with a new 2.0 was swept as a "measurement"), so it is removed and this is reported.
     */
    const old = next.params?.['source.lambda'];
    if (old?.lo !== undefined || old?.hi !== undefined) {
      warnings.push(tr(`вилка λ ${old.lo ?? '…'}–${old.hi ?? '…'} снята: она была о прежнем числе, λ теперь из журнала (${all.mean.toFixed(3)}/ед.) — задай вилку заново, если нужна`, `the λ range ${old.lo ?? '…'}–${old.hi ?? '…'} is removed: it was about the old number, λ now comes from the journal (${all.mean.toFixed(3)}/unit); set the range again if needed`));
    }
    Object.assign(next, setMark(next, 'source.lambda', { tag: 'measured', sources: [{ kind: 'log', note: tr(`журнал: ${all.cases} заявок`, `journal: ${all.cases} items`) }] }));
    changes.push(tr(`приход: профиль по 168 ч недели, в среднем ${all.mean.toFixed(3)}/ед. (${all.cases} заявок, ${all.weeks.toFixed(1)} нед.)`, `arrivals: a profile over the 168 h of the week, mean ${all.mean.toFixed(3)}/unit (${all.cases} items, ${all.weeks.toFixed(1)} weeks)`));
  }

  // 2. edge shares — only for edges that exist on the scheme, and only if a job can be traced
  const withId = records.some((r) => r.id !== undefined);
  const nodesInLog = new Set(records.map((r) => r.node)).size;
  const rs = withId ? routeShares(records, next) : { counts: {}, missingOnNet: [], shares: {} } as RouteShares;
  // without a job id the steps of one job cannot be linked — every row would look like
  // a "one-step job" exiting to SINK, and edge shares would become 100% "exit"
  if (!withId && nodesInLog > 1) {
    warnings.push(tr('в журнале нет номера заявки — шаги одной заявки не связать: доли переходов НЕ применены, а профиль прихода считает строки (шаги), а не заявки', 'the journal has no item number: the steps of one item cannot be linked; transition shares are NOT applied, and the arrival profile counts rows (steps), not items'));
  }
  for (const st of next.stations) {
    const sh = rs.shares[st.id];
    if (sh === undefined) continue;
    st.out = st.out.map((e) => ({ ...e, prob: sh[e.to] ?? 0 }));
    changes.push(tr(`«${st.id}»: доли выходов из журнала — ${st.out.map((e) => `${e.to} ${(e.prob * 100).toFixed(0)}%`).join(', ')}`, `"${st.id}": exit shares from the journal: ${st.out.map((e) => `${e.to} ${(e.prob * 100).toFixed(0)}%`).join(', ')}`));
    if (rs.sharesByClass !== undefined && known.size > 0) {
      /* a class share is written only to edges OPEN to that class (`classes`)
      and is normalized over them — otherwise the scheme received a class share on an edge closed to it and rejected
      itself ("a share for class R, but the edge is closed to it"). */
      for (const [cl, m] of Object.entries(rs.sharesByClass)) {
        if (!known.has(cl) || m[st.id] === undefined) continue;
        const open = st.out.filter((e) => e.classes === undefined || e.classes.includes(cl));
        const total = open.reduce((a, e) => a + (m[st.id]![e.to] ?? 0), 0);
        const closedUse = st.out.filter((e) => !open.includes(e) && (m[st.id]![e.to] ?? 0) > 0);
        if (closedUse.length > 0) warnings.push(tr(`«${st.id}»: в журнале класс «${cl}» шёл по ${closedUse.map((e) => `→${e.to}`).join(', ')}, а на схеме это ребро ему закрыто — эти переходы не учтены`, `"${st.id}": in the journal class "${cl}" went ${closedUse.map((e) => `→${e.to}`).join(', ')}, but this edge is closed to it in the scheme; these transitions are not counted`));
        if (!(total > 0)) continue;
        for (const e of open) (e.probByClass ??= {})[cl] = (m[st.id]![e.to] ?? 0) / total;
      }
    }
  }
  if (rs.missingOnNet.length > 0) {
    warnings.push(`${trp(LOG_MISSING_ON_NET)}${rs.missingOnNet.slice(0, 5).map((m) => `${m.from}→${m.to} ×${m.n}`).join(', ')}${rs.missingOnNet.length > 5 ? '…' : ''}`);
  }

  // 3. people: a schedule by hour of week — only for those who exist on the scheme
  const pres = presenceFromLog(records, window, c);
  const people = new Set((next.resources ?? []).map((r) => r.id));
  for (const p of pres) {
    if (!people.has(p.resource)) { warnings.push(tr(`исполнитель «${p.resource}» есть в журнале, но не на схеме — его расписание не применено`, `performer "${p.resource}" is in the journal but not in the scheme; their schedule is not applied`)); continue; }
    next.resources = next.resources!.map((r) => (r.id === p.resource ? { ...r, staffing: p.staffing } : r));
    changes.push(tr(`«${p.resource}»: расписание по журналу — активен ${p.activeHours} ч недели`, `"${p.resource}": schedule from the journal, active ${p.activeHours} h of the week`));
  }
  return { net: next, changes, assumptions, warnings, missingOnNet: rs.missingOnNet };
}
