/**
 * Server schedule c(t): shifts, days off, lunch breaks.
 *
 * A separate module because this is pure time arithmetic, and it has to be
 * verified independently of the simulator: `serversAt` (who is on shift now),
 * `nextChange` (when the next shift change is) and `capacityIntegral` (∫c(t)dt).
 * The last one is the reference for the utilization denominator: the DES
 * accumulates the same quantity event by event, and the agreement of two
 * DIFFERENT routes is the check.
 */
import type { StaffingSchedule } from './sim.js';
import { timeDistProblem } from './dist.js';

export class StaffingError extends Error {}

/** Time windows within a cycle. */
export interface TimeWindows {
  period: number;
  windows: Array<[number, number]>;
}

/** Whether a window is open at time `t` (a window `[a, b]` with a > b wraps across the end of the cycle). */
export function inTimeWindows(w: TimeWindows, t: number): boolean {
  let x = t % w.period;
  if (x < 0) x += w.period;
  for (const [a, b] of w.windows) {
    if (a < b ? x >= a && x < b : x >= a || x < b) return true;
  }
  return false;
}


/**
 * Schedule validation. It fails loudly: a schedule with zero total capacity or
 * with out-of-order steps silently yields "the queue grows forever", and after
 * the run it is impossible to tell that broken input, not demand, is to blame.
 */
export function validateStaffing(s: StaffingSchedule): void {
  if (!Array.isArray(s.steps) || s.steps.length === 0) {
    throw new StaffingError('расписание смен: нет ни одной ступени');
  }
  let prev = 0;
  for (const [i, st] of s.steps.entries()) {
    if (!Number.isFinite(st.until) || st.until <= prev) {
      throw new StaffingError(
        `расписание смен, ступень ${i + 1}: момент «до» (${st.until}) должен строго расти (предыдущий ${prev})`,
      );
    }
    if (!Number.isInteger(st.servers) || st.servers < 0) {
      throw new StaffingError(`расписание смен, ступень ${i + 1}: приборов ${st.servers} — нужно целое ≥ 0`);
    }
    // presence probability is a share in (0; 1]; zero means "not on shift" and is written as servers: 0
    if (st.presence !== undefined && !(typeof st.presence === 'number' && st.presence > 0 && st.presence <= 1)) {
      throw new StaffingError(`расписание смен, ступень ${i + 1}: вероятность «на месте» ${String(st.presence)} — нужна доля в (0; 1]`);
    }
    // on-call applies only off shift (on shift the person is already present, there is nobody to call)
    if (st.onCall !== undefined) {
      if (st.servers !== 0) {
        throw new StaffingError(`расписание смен, ступень ${i + 1}: «по звонку» задан при смене (${st.servers}) — дежурство бывает только вне смены, servers: 0`);
      }
      // kind/mean/cv/points — via the shared time check (mean 0 — "instant on call" — is allowed)
      if (timeDistProblem(st.onCall, { allowZeroMean: true }) !== undefined) {
        throw new StaffingError(`расписание смен, ступень ${i + 1}: время отклика «по звонку» — нужно распределение с конечным средним ≥ 0`);
      }
    }
    prev = st.until;
  }
  if (s.period !== undefined) {
    if (!Number.isFinite(s.period) || s.period <= 0) {
      throw new StaffingError(`расписание смен: период ${s.period} должен быть положительным`);
    }
    if (s.period < prev) {
      throw new StaffingError(
        `расписание смен: период ${s.period} короче последней ступени (${prev}) — часть смен никогда не наступит`,
      );
    }
  }
  if (s.steps.every((st) => st.servers === 0 && st.onCall === undefined)) {
    throw new StaffingError('расписание смен: приборов нет НИКОГДА — такая станция не обслужит ни одной заявки');
  }
  if (s.breaks !== undefined) {
    if (!Array.isArray(s.breaks)) throw new StaffingError('перерывы смен: нужен список { from, to, servers? }');
    let end = 0;
    for (const [i, b] of s.breaks.entries()) {
      const at = `перерыв ${i + 1}`;
      if (!(Number.isFinite(b.from) && Number.isFinite(b.to) && b.from >= 0 && b.to > b.from)) {
        throw new StaffingError(`расписание смен, ${at}: нужно 0 ≤ from < to (получено ${b.from}…${b.to})`);
      }
      if (b.from < end) throw new StaffingError(`расписание смен, ${at}: перерывы должны идти по порядку и не пересекаться`);
      // after the last step there are no people anyway — a break there would mean nothing (and with servers > 0 would add people at night)
      if (b.to > prev) throw new StaffingError(`расписание смен, ${at}: кончается (${b.to}) позже последней ступени (${prev})`);
      if (b.servers !== undefined && !(Number.isInteger(b.servers) && b.servers >= 0)) {
        throw new StaffingError(`расписание смен, ${at}: в смене на перерыве ${b.servers} — нужно целое ≥ 0`);
      }
      end = b.to;
    }
  }
  if (s.closed !== undefined) {
    let end = -Infinity;
    for (const [i, c] of s.closed.entries()) {
      if (!(Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && c[1] > c[0] && c[0] >= end)) {
        throw new StaffingError(`расписание смен: закрытый интервал ${i + 1} — нужно from < to, по порядку и без пересечений`);
      }
      end = c[1];
    }
  }
}

/**
 * Breaks → ordinary steps. A step cut by a break is split into "before / break / after" (the step's fields other
 * than headcount stay the same; there is no on-call during a break); untouched steps are the same objects. A break
 * lying across a step boundary remains ONE step. Without breaks — the same schedule (the same object).
 */
export function expandBreaks(s: StaffingSchedule): StaffingSchedule {
  const breaks = s.breaks;
  if (breaks === undefined || breaks.length === 0) return s;
  // segment boundaries: step ends and break edges (all ≤ the last step — validated earlier)
  const pts = [...new Set([...s.steps.map((x) => x.until), ...breaks.flatMap((b) => [b.from, b.to])])]
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  const steps: StaffingSchedule['steps'] = [];
  const tag: number[] = []; // break index of each emitted step (−1 — a regular one)
  let q = 0;
  let si = 0;
  for (const p of pts) {
    while (s.steps[si]!.until <= q) si++;
    const orig = s.steps[si]!;
    const lower = si === 0 ? 0 : s.steps[si - 1]!.until;
    const bi = breaks.findIndex((b) => b.from <= q && q < b.to);
    if (bi >= 0) {
      if (tag[tag.length - 1] === bi) {
        // the same break across a step boundary — one step, not two identical ones
        steps[steps.length - 1] = { ...steps[steps.length - 1]!, until: p };
      } else {
        const servers = breaks[bi]!.servers ?? 0;
        const { onCall: _oc, ...keep } = orig;
        steps.push(servers > 0 ? { ...keep, until: p, servers } : { until: p, servers: 0 });
        tag.push(bi);
      }
    } else {
      steps.push(q === lower && p === orig.until ? orig : { ...orig, until: p });
      tag.push(-1);
    }
    q = p;
  }
  const { breaks: _b, ...rest } = s;
  return { ...rest, steps };
}

/** The step in effect at time `t` (after the last step — `undefined`: no shift). */
export function stepAt(s: StaffingSchedule, t: number): StaffingSchedule['steps'][number] | undefined {
  if (s.closed !== undefined && isClosed(s.closed, t)) return undefined;
  const x = phase(s, t);
  for (const st of stepsOf(s)) if (x < st.until) return st;
  return undefined;
}

/** Expanded steps (with breaks); cached per object — recomputed only if steps/breaks were replaced. */
const expanded = new WeakMap<StaffingSchedule, { steps: unknown; breaks: unknown; out: StaffingSchedule['steps'] }>();
function stepsOf(s: StaffingSchedule): StaffingSchedule['steps'] {
  if (s.breaks === undefined) return s.steps;
  const c = expanded.get(s);
  if (c !== undefined && c.steps === s.steps && c.breaks === s.breaks) return c.out;
  const out = expandBreaks(s).steps;
  expanded.set(s, { steps: s.steps, breaks: s.breaks, out });
  return out;
}

/** Whether `t` falls into a closed interval (the list is ordered). */
export function isClosed(closed: ReadonlyArray<readonly [number, number]>, t: number): boolean {
  for (const [a, b] of closed) {
    if (t < a) return false;
    if (t < b) return true;
  }
  return false;
}

/** The nearest edge of a closed interval strictly after `t` (or `Infinity`). */
function nextClosedEdge(closed: ReadonlyArray<readonly [number, number]>, t: number): number {
  for (const [a, b] of closed) {
    if (a > t) return a;
    if (b > t) return b;
  }
  return Infinity;
}

/**
 * Network calendar → closed intervals of absolute time, ordered and merged. Fails loudly on broken input: a
 * "holiday" with a negative day or an empty interval would silently close nothing.
 */
export function calendarClosed(cal: { closedDays?: number[]; day?: number; closed?: Array<[number, number]> }): Array<[number, number]> {
  const day = cal.day ?? 24;
  if (!(Number.isFinite(day) && day > 0)) throw new StaffingError(`календарь: длина суток ${String(cal.day)} — нужно число > 0`);
  const raw: Array<[number, number]> = [];
  for (const d of cal.closedDays ?? []) {
    if (!(Number.isInteger(d) && d >= 0)) throw new StaffingError(`календарь: закрытый день ${String(d)} — нужен номер дня от старта, целое ≥ 0`);
    raw.push([d * day, (d + 1) * day]);
  }
  for (const c of cal.closed ?? []) {
    if (!(Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && c[0] >= 0 && c[1] > c[0])) {
      throw new StaffingError(`календарь: закрытый интервал ${JSON.stringify(c)} — нужно [from, to], 0 ≤ from < to`);
    }
    raw.push([c[0], c[1]]);
  }
  if (raw.length === 0) throw new StaffingError('календарь: ни одного закрытого дня или интервала — поле ничего не значило бы');
  raw.sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const c of raw) {
    const last = out[out.length - 1];
    if (last !== undefined && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]);
    else out.push([c[0], c[1]]);
  }
  return out;
}

/**
 * Step PACE by time of day — a multiplier of the work duration taken at the moment it STARTS ("appointments
 * take longer towards the evening", "the night shift is slower"). Steps as in shifts: the multiplier `factor`
 * applies UNTIL `until`; with `period` — cyclically. After the last step — 1 (normal pace; unlike shifts, where
 * there are no people after the last step): a missing step must not silently stop the work.
 */
export interface ServicePace {
  period?: number;
  steps: Array<{ until: number; factor: number }>;
}

export function validateServicePace(p: ServicePace): void {
  if (!Array.isArray(p.steps) || p.steps.length === 0) throw new StaffingError('темп шага: нет ни одной ступени');
  if (p.period !== undefined && !(Number.isFinite(p.period) && p.period > 0)) throw new StaffingError(`темп шага: период ${p.period} — нужно число > 0`);
  let prev = 0;
  for (const [i, st] of p.steps.entries()) {
    if (!Number.isFinite(st.until) || st.until <= prev) throw new StaffingError(`темп шага, ступень ${i + 1}: момент «до» (${st.until}) должен строго расти (предыдущий ${prev})`);
    if (!(Number.isFinite(st.factor) && st.factor > 0)) throw new StaffingError(`темп шага, ступень ${i + 1}: множитель ${st.factor} — нужно число > 0`);
    prev = st.until;
  }
  if (p.period !== undefined && prev > p.period) throw new StaffingError(`темп шага: последняя ступень (${prev}) позже периода (${p.period})`);
}

/** Duration multiplier at time `t` (after the last step — 1). */
export function paceAt(p: ServicePace, t: number): number {
  const x = p.period === undefined ? t : ((t % p.period) + p.period) % p.period;
  for (const st of p.steps) if (x < st.until) return st.factor;
  return 1;
}

/** Time within the schedule cycle. */
function phase(s: StaffingSchedule, t: number): number {
  if (s.period === undefined) return t;
  const p0 = t % s.period;
  const p = p0 < 0 ? p0 + s.period : p0;
  /*
   * On the second and later cycles the floating-point remainder lands JUST BELOW a step boundary
   * (7.4167 mod 7 = 0.41669999…96 < 0.4167): at the moment of a shift change the previous step was picked, and
   * "the next shift change" came out as the same moment — the shift event rescheduled itself forever (the engine
   * hung). A remainder within 1e-9 of the period below a boundary IS the boundary. Exact remainders (hours with a
   * period of 24/168) are unaffected.
   */
  const eps = 1e-9 * s.period;
  for (const st of stepsOf(s)) {
    if (st.until > p) {
      if (st.until - p <= eps) return st.until >= s.period ? 0 : st.until; // boundary = end of period → start of the cycle
      break;
    }
  }
  return s.period - p <= eps ? 0 : p;
}

/**
 * How many servers are working at time `t`.
 *
 * A step applies UNTIL its `until`. After the last step (and to the end of the
 * period) there are NO servers: "no shift after 18:00" is zero, not "as many as
 * before". Silently extending the last shift to infinity would turn the night
 * into working time.
 */
export function serversAt(s: StaffingSchedule, t: number): number {
  if (s.closed !== undefined && isClosed(s.closed, t)) return 0;
  const x = phase(s, t);
  for (const st of stepsOf(s)) if (x < st.until) return st.servers;
  return 0;
}

/**
 * Time of the next shift change strictly after `t` (or `Infinity` if there is
 * none). The simulator schedules shift-change events from it — without RNG, so
 * the determinism of existing runs does not shift.
 */
export function nextChange(s: StaffingSchedule, t: number): number {
  const own = nextStep(s, t);
  // edges of closed intervals are shift changes too (without the field — the previous value, to the bit)
  return s.closed === undefined ? own : Math.min(own, nextClosedEdge(s.closed, t));
}

function nextStep(s: StaffingSchedule, t: number): number {
  const x = phase(s, t);
  const base = t - x;
  // the next shift change is strictly LATER than t (otherwise the shift event reschedules itself at the same instant)
  for (const st of stepsOf(s)) if (st.until > x && base + st.until > t) return base + st.until;
  if (s.period === undefined) return Infinity;
  const end = base + s.period; // end of the period = start of the next cycle
  return end > t ? end : nextStep(s, end + 1e-9 * s.period);
}

/**
 * ∫c(t)dt on [a, b] — ANALYTICALLY, as a sum of rectangles over the steps.
 *
 * This is an independent route to the same quantity the DES accumulates event
 * by event. Their agreement is checked by a test: if they diverge, exactly one
 * is wrong, and that has to be known before ρ reaches the screen.
 */
export function capacityIntegral(s: StaffingSchedule, a: number, b: number): number {
  if (!(b > a)) return 0;
  let acc = 0;
  let t = a;
  // guard against an infinite loop on a degenerate schedule: no more iterations
  // than shift changes on the interval, plus a margin
  const guard = 10_000_000;
  let iter = 0;
  while (t < b) {
    if (++iter > guard) throw new StaffingError('расписание смен: слишком много пересменок на окне наблюдения');
    const c = serversAt(s, t);
    const next = Math.min(nextChange(s, t), b);
    acc += c * (next - t);
    if (!(next > t)) break; // protection against looping on zero length
    t = next;
  }
  return acc;
}

/** Mean capacity over an interval — the "2.6 people on shift on average" figure. */
export function meanServers(s: StaffingSchedule, a: number, b: number): number {
  return b > a ? capacityIntegral(s, a, b) / (b - a) : 0;
}
