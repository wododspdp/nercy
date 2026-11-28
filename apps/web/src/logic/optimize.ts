/**
 * LEVER OPTIMIZATION — the tool itself searches for the best combination of changes within a budget and puts
 * the results side by side for comparison (the goal: scenarios that can really be compared, and
 * optimization results that can be compared).
 *
 * A lever (`net.levers`) is a set of edits with a price per week:
 *  - numbers: `{set: path, value}` / `{scale: path, by}` — the same paths as in scenes and marks;
 *  - a person's hours: `{resource, hours: [[from, to], …], mode: 'present' | 'onCall', presence?, response?}` —
 *    in these hours of the week (0–168, Monday 00:00) the person is present (with a probability) or on call;
 *  - hiring: `{hire: {like: id, id: new, hours?: [[from, to], …]}}` — a copy of a person (skills), present in
 *    the given hours (without hours — as the model person).
 * The objective (`net.optimize.objective`): `leadP95` | `leadP50` | `money` (the total per week) | `<station>.wq`;
 * smaller is better. The budget is the limit on the total price of levers per week.
 *
 * Comparability is the main point: every variant is computed on THE SAME random numbers (seed), so
 * the difference between variants comes from the levers, not from noise; each has a 95% CI over replications. Search: all
 * combinations with ≤ 8 levers (≤ 256 runs), otherwise greedy by "effect per unit of price".
 * Result: a table of all computed variants, the "price — effect" Pareto frontier and the best one within the budget.
 */
import { carryMarks, type TrailStepKind } from './mark-trail.js';
import { confidenceIntervalT } from '@ops/analytic';
import { hashSeed, type RunResult } from '@ops/core';
import { applyOps, netPathsHint, type SceneOp } from './scenes.js';
import { deadCvProblem, paramValue } from './param-marks.js';
import { moneyOfFindings } from './findings-money.js';
import type { SandboxNet } from './sandbox.js';

/**
 * `hours` — hours of the WEEK 0–168 (Monday 00:00); with `daily: true` — hours of the DAY 0–24, repeated
 * on all 7 days. Without the flag the meaning is the week-hours one, bit for bit (backward compatibility); `[[9, 18]]` without
 * the flag is Monday only, and the linter warns (`L043_LEVER_WEEK_HOURS`).
 */
export type HoursOp = { resource: string; hours: Array<[number, number]>; daily?: boolean; mode: 'present' | 'onCall'; presence?: number; response?: number };
export type HireOp = { hire: { like: string; id: string; hours?: Array<[number, number]>; daily?: boolean } };
export type LeverOp = SceneOp | HoursOp | HireOp;
export interface Lever { id: string; label?: string; cost: number; ops: LeverOp[] }
/**
 * The constraint "share of jobs within the deadline ≥ p" (SLO). `within` — the deadline in model units, `share` — the share (0; 1].
 * The share is among jobs COMPLETED within the window (the replication's `leadTimes`); those who left without waiting are not in the denominator.
 */
export interface SloSpec { within: number; share: number }
/**
 * Recheck of the `top` best on a NEW seed and KN selection. `R` — the first batch of the recheck (n0),
 * `maxR` — the cap on additional replications, `confidence` — 1 − α, `indifference` — the indifference zone δ in objective units.
 */
export interface RecheckSpec { top: number; R?: number; maxR?: number; confidence?: number; indifference?: number }
export interface OptimizeSpec { objective: string; budget?: number; slo?: SloSpec; recheck?: RecheckSpec }

export interface OptRow {
  levers: string[];
  cost: number;
  mean: number;
  lo: number;
  hi: number;
  /** change of the objective against the base (no levers), %; negative is better */
  deltaPct: number;
  /** on the Pareto frontier: nothing is cheaper with the same or a better effect */
  pareto: boolean;
  /** fits the budget */
  inBudget: boolean;
  /** share within the deadline (only with `optimize.slo`); `ok:false` — the variant is cut, the reason is in `report.cut` */
  slo?: SloBand;
}
/** `edge` — the CI of the share within the deadline covers the threshold (ok / not ok by the mean, but within the noise); the key is present only when true */
export interface SloBand { share: number; lo: number; hi: number; ok: boolean; edge?: true }
export interface OptCut { levers: string[]; reason: string }
export interface OptReport {
  objective: string;
  budget?: number;
  base: { mean: number; lo: number; hi: number };
  rows: OptRow[];
  best?: OptRow;
  search: 'полный перебор' | 'жадный';
  evals: number;
  notes: string[];
  /** the constraint the computation used (the field is present only with an SLO) */
  slo?: SloSpec;
  /** variants cut by the SLO, with the reason in numbers */
  cut?: OptCut[];
  /** recheck of the best on a new seed (the field is present only with `optimize.recheck`) */
  recheck?: RecheckReport;
  /** the FINAL result — only after the recheck; `best` stays "the best by the first runs" */
  final?: FinalRow;
}
type Band = { mean: number; lo: number; hi: number };
export interface RecheckCand {
  levers: string[];
  cost: number;
  /** numbers of the first runs (the search) */
  screening: Band;
  /** recheck numbers on the last batch the variant took part in */
  mean: number;
  lo: number;
  hi: number;
  R: number;
  slo?: SloBand;
  /** why it dropped out (absent — it reached the end) */
  out?: string;
}
export interface RecheckRound { R: number; alive: string[]; out: OptCut[] }
export interface RecheckReport {
  /** recheck seed: hashSeed(seed, 'p4-recheck') — a stream that does not overlap with the first runs */
  seed: number;
  /** the first runs — R per variant; the recheck — the first batch and the cap */
  screenR: number;
  R0: number;
  maxR: number;
  confidence: number;
  indifference: number;
  method: string;
  candidates: RecheckCand[];
  rounds: RecheckRound[];
  /** runs (variant × batch) in the recheck; replications in total */
  evals: number;
  replications: number;
  selected?: string[];
  /** the final result differs from the best by the first runs */
  changed: boolean;
  /** the confidence is reached (otherwise the result is by the mean, as the verdict says) */
  guaranteed: boolean;
  verdict: string;
  /** what the selection guarantees (or why not) — in words built from the computed numbers */
  guarantee: string;
}
export interface FinalRow extends Band { levers: string[]; cost: number; R: number; slo?: SloBand; screening: Band }

/**
 * A run of a variant. `opts` — only for the recheck: another seed and exactly this many replications.
 * Without `opts` — the seed and R of the run set from outside.
 * `from` — the number of the first replication: a run that understands it returns only replications from…R−1 (R − from
 * of them); one that does not returns all R (the extra ones are dropped). Replication r has its own RNG stream by (seed, r), so
 * adding "only the new ones" gives the same numbers as running the batch from scratch.
 */
export type RunReps = (net: SandboxNet, opts?: { seed: number; replications: number; from?: number }) => Promise<RunResult[]>;
/** settings outside the network file — the seed (for the recheck seed) and CLI flags on top of `net.optimize` */
export interface OptimizeCtx { seed?: number; slo?: SloSpec; recheck?: RecheckSpec }

const isHours = (o: LeverOp): o is HoursOp => typeof o === 'object' && o !== null && 'resource' in o;
const isHire = (o: LeverOp): o is HireOp => typeof o === 'object' && o !== null && 'hire' in o;

/** Parses levers from a file: broken ones are named and dropped (not silently "a lever with no effect"). */
export function parseLevers(raw: unknown, warnings: string[]): Lever[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warnings.push('net.levers — не список, рычаги не загружены'); return undefined; }
  const out: Lever[] = [];
  const ids = new Set<string>();
  raw.forEach((x, i) => {
    const o = x as Record<string, unknown>;
    const bad = (why: string) => warnings.push(`net.levers[${i}]: ${why} — рычаг не загружен`);
    if (typeof o !== 'object' || o === null) return bad('не объект');
    if (typeof o['id'] !== 'string' || o['id'].trim() === '' || ids.has(o['id'])) return bad('id пуст или повторяется');
    if (typeof o['cost'] !== 'number' || !Number.isFinite(o['cost']) || o['cost'] < 0) return bad('цена — нужно число ≥ 0 в неделю');
    if (!Array.isArray(o['ops']) || o['ops'].length === 0) return bad('нет правок');
    ids.add(o['id']);
    out.push({ id: o['id'], ...(typeof o['label'] === 'string' ? { label: o['label'] } : {}), cost: o['cost'], ops: o['ops'] as LeverOp[] });
  });
  return out.length > 0 ? out : undefined;
}

export function parseOptimize(raw: unknown, warnings: string[]): OptimizeSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o !== 'object' || typeof o['objective'] !== 'string') { warnings.push('net.optimize — нужна цель objective'); return undefined; }
  const slo = o['slo'] === undefined ? undefined : checkSlo(o['slo'], 'net.optimize.slo', warnings);
  const recheck = o['recheck'] === undefined ? undefined : checkRecheck(o['recheck'], 'net.optimize.recheck', warnings);
  const extra = { ...(slo !== undefined ? { slo } : {}), ...(recheck !== undefined ? { recheck } : {}) };
  if (o['budget'] !== undefined && !(typeof o['budget'] === 'number' && o['budget'] >= 0)) { warnings.push('net.optimize.budget — нужно число ≥ 0, бюджет не задан'); return { objective: o['objective'], ...extra }; }
  return { objective: o['objective'], ...(typeof o['budget'] === 'number' ? { budget: o['budget'] } : {}), ...extra };
}

/** A broken constraint is named and dropped (not silently "no SLO"). */
export function checkSlo(raw: unknown, where: string, warnings: string[]): SloSpec | undefined {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) { warnings.push(`${where} — нужен объект {within, share}, ограничение не задано`); return undefined; }
  const w = o['within'];
  const s = o['share'];
  if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) { warnings.push(`${where}.within — нужен срок > 0 (в единицах модели), ограничение не задано`); return undefined; }
  if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0 || s > 1) { warnings.push(`${where}.share — нужна доля в (0; 1], ограничение не задано`); return undefined; }
  return { within: w, share: s };
}

/** A broken recheck spec is named and dropped. */
export function checkRecheck(raw: unknown, where: string, warnings: string[]): RecheckSpec | undefined {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) { warnings.push(`${where} — нужен объект {top, R?, maxR?, confidence?, indifference?}, перепроверка не задана`); return undefined; }
  const int = (v: unknown, min: number) => typeof v === 'number' && Number.isInteger(v) && v >= min;
  const bad = (why: string) => { warnings.push(`${where}.${why}, перепроверка не задана`); return undefined; };
  if (!int(o['top'], 1)) return bad('top — нужно целое ≥ 1 (сколько лучших перепроверить)');
  if (o['R'] !== undefined && !int(o['R'], 2)) return bad('R — нужно целое ≥ 2');
  if (o['maxR'] !== undefined && !int(o['maxR'], 2)) return bad('maxR — нужно целое ≥ 2');
  if (o['R'] !== undefined && o['maxR'] !== undefined && (o['maxR'] as number) < (o['R'] as number)) return bad('maxR — меньше R');
  const c = o['confidence'];
  if (c !== undefined && !(typeof c === 'number' && c > 0 && c < 1)) return bad('confidence — нужна уверенность в (0; 1)');
  const d = o['indifference'];
  if (d !== undefined && !(typeof d === 'number' && Number.isFinite(d) && d > 0)) return bad('indifference — нужна зона безразличия > 0 (в единицах цели)');
  return {
    top: o['top'] as number,
    ...(o['R'] !== undefined ? { R: o['R'] as number } : {}),
    ...(o['maxR'] !== undefined ? { maxR: o['maxR'] as number } : {}),
    ...(c !== undefined ? { confidence: c } : {}),
    ...(d !== undefined ? { indifference: d } : {}),
  };
}

/** The share completed within the deadline — per replication. No lead times — a loud failure, not "0%". */
export function sloSharesOf(reps: readonly RunResult[], slo: SloSpec): number[] {
  return reps.map((r) => {
    if (!Array.isArray(r.leadTimes)) throw new Error('ограничение SLO требует времена прохода заявок (leadTimes) у прогона');
    if (r.leadTimes.length === 0) return 0;
    let n = 0;
    for (const t of r.leadTimes) if (t <= slo.within) n++;
    return n / r.leadTimes.length;
  });
}

export function sloBandOf(shares: number[], slo: SloSpec): SloBand {
  const m = shares.reduce((a, b) => a + b, 0) / shares.length;
  const ci = shares.length < 2 ? { lo: NaN, hi: NaN } : confidenceIntervalT(shares);
  const lo = Number.isFinite(ci.lo) ? Math.max(0, ci.lo) : NaN;
  const hi = Number.isFinite(ci.hi) ? Math.min(1, ci.hi) : NaN;
  // on the edge — the threshold is inside the CI (lo < threshold ≤ hi)
  const edge = Number.isFinite(lo) && Number.isFinite(hi) && lo < slo.share && slo.share <= hi;
  return { share: m, lo, hi, ok: m >= slo.share, ...(edge ? { edge: true as const } : {}) };
}

/** a share → "82,0%" (code, not the model: the reason text is built from computed numbers) */
export const pctText = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1).replace('.', ',')}%` : '—');
export const numText = (x: number): string => (Number.isFinite(x) ? (Math.abs(x) >= 100 ? String(Math.round(x)) : x.toFixed(2).replace('.', ',')) : '—');
export const comboText = (ids: readonly string[]): string => (ids.length === 0 ? 'без изменений' : ids.join(' + '));
export function sloReason(b: SloBand, slo: SloSpec): string {
  return `доля в сроке ≤ ${numText(slo.within)}: ${pctText(b.share)} < ${pctText(slo.share)}${Number.isFinite(b.lo) ? ` (ДИ ${pctText(b.lo)}–${pctText(b.hi)})` : ''}`;
}

type Step = { until: number; servers: number; presence?: number; onCall?: { kind: 'deterministic'; mean: number } };
/**
 * A schedule cycle that fits into a week a whole number of times (a day of 24, 12, 8 …): the warehouse and bank
 * templates keep shifts with a cycle of 24, and the hours lever must not refuse them.
 */
const tilesWeek = (period: number): boolean => Number.isInteger(period) && period > 0 && 168 % period === 0;
/**
 * schedule → 168 hourly cells (for editing hours) and back with merging. A cycle that divides the week (a day) is
 * repeated over the whole week: the same function of time (t mod 24 = (t mod 168) mod 24).
 */
export function toHours(st: { period: number; steps: Step[] } | undefined): Array<Omit<Step, 'until'>> {
  if (st === undefined) return Array.from({ length: 168 }, () => ({ servers: 1 }));
  if (!tilesWeek(st.period)) throw new Error(`правка часов человека: расписание с циклом ${st.period} — в неделю (168) целым числом раз не ложится`);
  const cells: Array<Omit<Step, 'until'>> = [];
  for (let h = 0; h < 168; h++) {
    const x = h % st.period;
    const s = st.steps.find((y) => x < y.until);
    cells.push(s === undefined ? { servers: 0 } : { servers: s.servers, ...(s.presence !== undefined ? { presence: s.presence } : {}), ...(s.onCall !== undefined ? { onCall: s.onCall } : {}) });
  }
  return cells;
}
const sameCell = (a: Omit<Step, 'until'>, b: Omit<Step, 'until'>): boolean =>
  a.servers === b.servers && a.presence === b.presence && JSON.stringify(a.onCall) === JSON.stringify(b.onCall);
type Break = { from: number; to: number; servers?: number };
/**
 * A person's original schedule for editing hours — its 168 cells (before the edit), the step
 * boundaries within the cycle (`cuts`, 0 — the start of the cycle) and the breaks. `fromHours` needs it so that untouched hours
 * stay the same steps: the engine draws presence (presence < 1) at EVERY onset of a step, and merging "21–24 + 0–09
 * of the next day" would change both the physics and the `presRng` stream.
 */
export interface HoursOrigin { cells: Array<Omit<Step, 'until'>>; cuts: ReadonlySet<number>; period: number; breaks?: readonly Break[] }
export function hoursOrigin(st: { period: number; steps: Step[]; breaks?: Break[] }): HoursOrigin {
  return { cells: toHours(st), cuts: new Set([0, ...st.steps.map((x) => x.until % st.period)]), period: st.period, ...(st.breaks !== undefined ? { breaks: st.breaks } : {}) };
}
/**
 * Breaks of the original schedule — onto the result of the edit, for every cycle within the result (`len` — 168 or the cycle).
 * A break none of whose hours the edit touched stays as it was; a touched one — only where the person is present after
 * the edit (servers ≥ 1): lunch where the person is no longer present means nothing, and a break with people (`servers` > 0) in
 * removed hours would bring the person back.
 */
function carryBreaks(o: HoursOrigin, cells: ReadonlyArray<Omit<Step, 'until'>>, len: number): Break[] {
  const out: Break[] = [];
  for (let k = 0; k * o.period < len; k++) {
    for (const b of o.breaks ?? []) {
      const from = b.from + k * o.period;
      const to = b.to + k * o.period;
      const h0 = Math.floor(from);
      const h1 = Math.min(Math.ceil(to), 168);
      let touched = false;
      for (let h = h0; h < h1; h++) if (!sameCell(o.cells[h]!, cells[h]!)) touched = true;
      if (!touched) { out.push({ ...b, from, to }); continue; }
      let a: number | null = null;
      for (let h = h0; h <= h1; h++) {
        const on = h < h1 && cells[h]!.servers >= 1;
        if (on && a === null) a = Math.max(h, from);
        if (!on && a !== null) { out.push({ ...b, from: a, to: Math.min(h, to) }); a = null; }
      }
    }
  }
  return out;
}
/**
 * 168 cells → schedule. `period` (the cycle of the original schedule, e.g. 24) — if the week after the edit
 * repeats this cycle (a `daily` lever on a daily shift), the schedule keeps its cycle; otherwise it becomes weekly.
 * With `origin`, a boundary of an original step (and the start of the cycle) is kept if the edit touched no hour on
 * either side of it (untouched hours are the same steps as in the base, bit for bit); breaks are carried over (`carryBreaks`).
 */
export function fromHours(cells: Array<Omit<Step, 'until'>>, period = 168, origin?: HoursOrigin): { period: number; steps: Step[]; breaks?: Break[] } {
  const keep = (h: number): boolean => origin !== undefined && origin.cuts.has(h % origin.period)
    && sameCell(origin.cells[h - 1]!, cells[h - 1]!) && sameCell(origin.cells[h]!, cells[h]!);
  const len = period !== 168 && tilesWeek(period) && cells.every((c, h) => sameCell(c, cells[h % period]!)) ? period : 168;
  const steps: Step[] = [];
  for (let h = 0; h < len; h++) {
    const c = cells[h]!;
    const last = steps[steps.length - 1];
    if (last !== undefined && sameCell(last, c) && !keep(h)) last.until = h + 1; else steps.push({ until: h + 1, ...c });
  }
  const breaks = origin === undefined ? [] : carryBreaks(origin, cells, len);
  return { period: len, steps, ...(breaks.length > 0 ? { breaks } : {}) };
}
const inHours = (h: number, hours: Array<[number, number]>, daily = false): boolean => {
  const x = daily ? h % 24 : h;
  return hours.some(([a, b]) => (a < b ? x >= a && x < b : x >= a || x < b));
};
/** with `daily` the window bounds are hours of the day (0–24); otherwise — of the week (0–168, checked by the schema) */
function hoursProblem(hours: unknown, daily: unknown): string | null {
  if (daily !== undefined && typeof daily !== 'boolean') return `daily — true | false, получено «${String(daily)}»`;
  if (daily === true && Array.isArray(hours) && hours.some((w) => Array.isArray(w) && w.some((x) => typeof x === 'number' && (x < 0 || x > 24)))) {
    return `при "daily": true часы — суток, 0–24 (получено ${JSON.stringify(hours)}); часы недели 0–168 — без daily`;
  }
  return null;
}
/**
 * Lever hours are hours of the week (0–168); this is right only if the model's time unit is the hour.
 * A cycle of 7 (a model in days) "fits" into 168, and without this check the lever would silently write hours into days.
 */
function unitsProblem(net: SandboxNet): string | null {
  const u = net.costs?.unitsPerWeek;
  return u === undefined || u === 168 ? null
    : `модель не в часах (costs.unitsPerWeek = ${u}), а часы рычага — часы недели (168); задайте смену числами модели (staffing) или переведите модель в часы`;
}

/**
 * The hours lever edits a schedule by WHOLE hours (`toHours` → 168 cells), and a step with a fractional boundary
 * (`until: 8.5`) would shift to a whole hour after the edit — even in hours the edit did not touch. An honest refusal
 * in words, not silently another shift. Breaks (`breaks`) with fractional bounds are carried over as they are — not a reason.
 */
function fractionalStepsProblem(staffing: unknown): string | null {
  const st = staffing as { period?: unknown; steps?: unknown } | undefined;
  if (st === undefined || st === null || !Array.isArray(st.steps)) return null;
  const bad = (st.steps as Array<{ until?: unknown }>).map((s) => s.until).filter((u): u is number => typeof u === 'number' && !Number.isInteger(u));
  if (bad.length === 0) return null;
  const list = bad.map((u) => String(u).replace('.', ',')).join(', ');
  return `граница ступени смены не на целом часе (until: ${list}) — рычаг часов правит смену по целым часам и сдвинул бы её к целому часу (и в нетронутых часах); задайте границы ступеней целыми часами или правьте смену (staffing) числами модели`;
}

/** hours per week: present (servers ≥ 1) and on call; a cycle other than 168 — null */
function weekHoursOf(staffing: unknown): { present: number; onCall: number } | null {
  let cells: Array<Omit<Step, 'until'>>;
  try { cells = toHours(staffing as never); } catch { return null; }
  return { present: cells.filter((c) => c.servers >= 1).length, onCall: cells.filter((c) => c.onCall !== undefined).length };
}

/**
 * Hours of the week where the person was PRESENT and after the edit is only on call.
 * This is how the engine works (a senior's present hours can drop when a lever moves them on call) — correct but unexpected; it is
 * printed in words where the change of hours is printed. A cycle that does not divide the week — 0 (nothing to compare).
 */
function callReplacedPresence(before: unknown, after: unknown): number {
  let b: Array<Omit<Step, 'until'>>, a: Array<Omit<Step, 'until'>>;
  try { b = toHours(before as never); a = toHours(after as never); } catch { return 0; }
  return a.filter((c, h) => c.onCall !== undefined && c.servers < 1 && b[h]!.servers >= 1).length;
}

/**
 * What a lever did to people's HOURS — in words, per person (hours of the week; an hours lever changes
 * the schedule, not the `parameters` numbers, so a list of changed numbers alone would show nothing). Empty — hours are untouched.
 */
export function staffingChanges(before: SandboxNet, after: SandboxNet): string[] {
  const was = new Map((before.resources ?? []).map((r) => [r.id, r]));
  const out: string[] = [];
  const fmt = (h: { present: number; onCall: number } | null): string => (h === null ? 'расписание не по неделе' : `на месте ${h.present} ч/нед${h.onCall > 0 ? `, по вызову ${h.onCall} ч/нед` : ''}`);
  for (const r of after.resources ?? []) {
    const b = was.get(r.id);
    if (b === undefined) { out.push(`${r.id}: новый, ${fmt(weekHoursOf(r.staffing))}`); continue; }
    if (JSON.stringify(b.staffing) === JSON.stringify(r.staffing)) continue;
    const x = fmt(weekHoursOf(b.staffing));
    const y = fmt(weekHoursOf(r.staffing));
    const replaced = callReplacedPresence(b.staffing, r.staffing);
    out.push((x === y ? `${r.id}: ${y} (часы те же, изменены присутствие или вызов)` : `${r.id}: ${x} → ${y}`)
      + (replaced > 0 ? ` — «по вызову» ЗАМЕНЯЕТ присутствие на месте в эти часы (не сверх смены): ${replaced} ч/нед на месте стали дежурством` : ''));
  }
  return out;
}

/**
 * Windows of WEEK hours that lie entirely within the first day (0–24) are almost always meant as "every day" but give only
 * Monday. The warning text or null.
 */
export function weekHoursHint(hours: unknown, daily: unknown): string | null {
  if (daily === true || !Array.isArray(hours) || hours.length === 0) return null;
  const flat = (hours as unknown[]).flat();
  if (!flat.every((x) => typeof x === 'number' && x >= 0 && x <= 24)) return null;
  return `часы ${JSON.stringify(hours)} — часы НЕДЕЛИ (0–168, с понедельника 00:00): это только понедельник; если задумано каждый день — добавь "daily": true`;
}

const peopleHint = (net: SandboxNet): string => `люди схемы: ${(net.resources ?? []).map((r) => r.id).join(', ') || '—'}`;

/**
 * What is wrong with ONE edit of a lever on this network (null — valid). The form — the same four kinds as `LeverOp`
 * (and the contract's `leverOp` schema); the meaning — the number's path exists in THIS network, the person / the model person exists, the hired id is not taken.
 */
export function leverOpProblem(net: SandboxNet, op: unknown): string | null {
  if (typeof op !== 'object' || op === null || Array.isArray(op)) return 'правка — не объект';
  const o = op as Record<string, unknown>;
  if ('resource' in o) {
    if (!(net.resources ?? []).some((r) => r.id === o['resource'])) return `человека «${String(o['resource'])}» нет на схеме (${peopleHint(net)})`;
    if (!Array.isArray(o['hours'])) return 'часы человека: hours — список [[с, до], …]';
    if (o['mode'] !== 'present' && o['mode'] !== 'onCall') return `часы человека: mode — present | onCall, получено «${String(o['mode'])}»`;
    const hp = hoursProblem(o['hours'], o['daily']);
    if (hp !== null) return `часы человека: ${hp}`;
    const up = unitsProblem(net);
    if (up !== null) return `часы человека: ${up}`;
    const fp = fractionalStepsProblem((net.resources ?? []).find((r) => r.id === o['resource'])!.staffing);
    if (fp !== null) return `часы человека: ${fp}`;
    return null;
  }
  if ('hire' in o) {
    const h = o['hire'] as Record<string, unknown> | null;
    if (typeof h !== 'object' || h === null || typeof h['like'] !== 'string' || typeof h['id'] !== 'string') return 'найм: ожидалось { "hire": { "id": новый, "like": образец, "hours"?: [[с, до], …] } }';
    if (!(net.resources ?? []).some((r) => r.id === h['like'])) return `образца «${h['like']}» для найма нет на схеме (${peopleHint(net)})`;
    if ((net.resources ?? []).some((r) => r.id === h['id'])) return `человек «${h['id']}» уже есть`;
    const hp = hoursProblem(h['hours'], h['daily']);
    if (hp !== null) return `найм: ${hp}`;
    if (h['hours'] !== undefined) {
      const up = unitsProblem(net);
      if (up !== null) return `найм: ${up}`;
    }
    return null;
  }
  let path: string;
  if (typeof o['set'] === 'string' && typeof o['value'] === 'number' && Number.isFinite(o['value'])) path = o['set'];
  else if (typeof o['scale'] === 'string' && typeof o['by'] === 'number' && o['by'] > 0) path = o['scale'];
  else return `правка ${JSON.stringify(op)} — ожидалось { "set": путь, "value": число } | { "scale": путь, "by": число > 0 } | { "hire": {…} } | { "resource", "hours", "mode" }`;
  if (paramValue(net, path) === undefined) return `в сети нет «${path}» (${netPathsHint(net)})`;
  // editing a dead number (cv when the shape is given by quantiles) is a refusal, not "changed" — as for dead servers
  return deadServersProblem(net, path) ?? deadCvProblem(net, path);
}

/**
 * `set|scale <step>.servers` on a step where the number of people is NOT set by this field does not change the
 * physics — `ops variant` would report "numbers changed" while `compare` gave the base bit for bit. The same refusal with the same reason
 * as in the tornado (`sensitivity.ts`, `blocked`): with shifts the number of people comes from the shift steps (core: `serversAt`),
 * and a step served from the pool has no servers of its own. There is nothing to apply "meaningfully": the steps differ by hour, and "set 4"
 * does not say in which hours. The remedy is named: people's hours — the lever { resource, hours, mode } (people in the pool);
 * the shift steps of a step — by editing the model (the grammar has no lever for them).
 */
function deadServersProblem(net: SandboxNet, path: string): string | null {
  const m = /^(.+)\.servers$/.exec(path);
  if (m === null) return null;
  const st = net.stations.find((s) => s.id === m[1]);
  if (st === undefined) return null;
  if (st.staffedBy === 'pool') {
    return `«${path}» не действует: шаг «${st.id}» берёт людей из пула, своих приборов у него нет — меняйте людей: найм { "hire": … } или часы { "resource", "hours", "mode" }`;
  }
  if (st.staffing !== undefined) {
    return `«${path}» не действует: у шага «${st.id}» смены (staffing) — число людей по часам берётся из ступеней смены, а не из servers; `
      + 'меняйте ступени смены в модели (рычага на смены шага нет) или ведите людей пулом и меняйте их часы рычагом { "resource", "hours", "mode" }';
  }
  return null;
}

/** All broken edits of a lever — in order, each on the network after the preceding valid ones (hiring, then the hire's rate). */
export function leverProblems(net: SandboxNet, lever: Lever): Array<{ op: number; text: string }> {
  const out: Array<{ op: number; text: string }> = [];
  let n = net;
  lever.ops.forEach((op, k) => {
    const why = leverOpProblem(n, op);
    if (why !== null) { out.push({ op: k, text: why }); return; }
    try { n = applyLever(n, { ...lever, ops: [op] }); } catch (e) { out.push({ op: k, text: e instanceof Error ? e.message : String(e) }); }
  });
  return out;
}

/** Applies the lever's edits to the network (a copy). An error is loud: a lever that silently did nothing would lie in the table. */
export function applyLever(net: SandboxNet, lever: Lever): SandboxNet {
  let next: SandboxNet = structuredClone(net);
  const where = `рычаг «${lever.id}»`;
  for (const op of lever.ops) {
    const why = leverOpProblem(next, op);
    if (why !== null) throw new Error(`${where}: ${why}`);
    if (isHours(op)) {
      const r = (next.resources ?? []).find((x) => x.id === op.resource);
      if (r === undefined) throw new Error(`${where}: человека «${op.resource}» нет на схеме`);
      const st0 = r.staffing as { period: number; steps: Step[]; breaks?: Break[] } | undefined;
      const cells = toHours(st0);
      const origin = st0 === undefined ? undefined : hoursOrigin(st0);
      for (let h = 0; h < 168; h++) {
        if (!inHours(h, op.hours, op.daily === true)) continue;
        cells[h] = op.mode === 'present'
          ? { servers: 1, ...(op.presence !== undefined && op.presence < 1 ? { presence: op.presence } : {}) }
          : { servers: 0, onCall: { kind: 'deterministic', mean: op.response ?? 0.5 } };
      }
      // a daily shift after a daily edit stays daily (cycle 24), otherwise — weekly;
      // untouched hours are the same steps, breaks are carried over (`hoursOrigin`)
      r.staffing = fromHours(cells, st0?.period ?? 168, origin) as never;
    } else if (isHire(op)) {
      const like = (next.resources ?? []).find((x) => x.id === op.hire.like);
      if (like === undefined) throw new Error(`${where}: образца «${op.hire.like}» для найма нет на схеме`);
      if ((next.resources ?? []).some((x) => x.id === op.hire.id)) throw new Error(`${where}: человек «${op.hire.id}» уже есть`);
      const copy = structuredClone(like);
      copy.id = op.hire.id;
      delete copy.label;
      if (op.hire.hours !== undefined) {
        const cells = Array.from({ length: 168 }, (_, h) => (inHours(h, op.hire.hours!, op.hire.daily === true) ? { servers: 1 } : { servers: 0 }));
        copy.staffing = fromHours(cells) as never;
        delete copy.presenceBlock;
      }
      next.resources = [...(next.resources ?? []), copy];
    } else {
      next = applyOps(next, [op], `${where}: `);
    }
  }
  return next;
}

export function objectiveOf(net: SandboxNet, reps: readonly RunResult[], objective: string, windowLen: number): number[] {
  if (objective === 'money') {
    const m = moneyOfFindings(net, reps, windowLen);
    if (m === undefined) throw new Error('цель «money» требует цен находок net.costs');
    // the series over replications: recomputed per replication — the same rule as for the money total
    return reps.map((r) => moneyOfFindings(net, [r], windowLen)!.total.perWeek);
  }
  if (objective === 'leadP95') return reps.map((r) => r.leadP95);
  if (objective === 'leadP50') return reps.map((r) => r.leadP50);
  const m = /^(.+)\.wq$/.exec(objective);
  if (m !== null) {
    return reps.map((r) => {
      const st = r.stations.find((s) => s.id === m[1]);
      if (st === undefined) throw new Error(`цель «${objective}»: станции нет в модели`);
      return st.Wq;
    });
  }
  throw new Error(`цель «${objective}» — нужно leadP95 / leadP50 / money / <станция>.wq`);
}

function band(xs: number[]): { mean: number; lo: number; hi: number } {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(xs);
  return { mean: m, lo: Math.max(0, ci.lo), hi: ci.hi };
}

export const FULL_SEARCH_MAX = 8;

export async function optimize(net: SandboxNet, run: RunReps, windowLen: number, ctx: OptimizeCtx = {}): Promise<OptReport> {
  const levers = net.levers ?? [];
  const spec: OptimizeSpec = {
    ...(net.optimize ?? { objective: 'leadP95' }),
    ...(ctx.slo !== undefined ? { slo: ctx.slo } : {}),
    ...(ctx.recheck !== undefined ? { recheck: ctx.recheck } : {}),
  };
  const slo = spec.slo;
  const notes: string[] = [];
  if (levers.length === 0) throw new Error('рычагов нет — задайте net.levers (правки с ценой в неделю)');
  if (net.optimize === undefined) notes.push('цель не задана — взята leadP95 (p95 времени прохода)');
  // levers are checked BEFORE the runs: each must apply to the base (a typo is a refusal, not an empty table row)
  for (const l of levers) applyLever(net, l);

  let evals = 0;
  const cache = new Map<string, { mean: number; lo: number; hi: number; slo?: SloBand }>();
  let screenR = 0;
  const evalCombo = async (ids: string[]) => {
    const key = [...ids].sort().join('+');
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const n = ids.reduce((acc, id) => applyLever(acc, levers.find((l) => l.id === id)!), net);
    const reps = await run(n);
    evals++;
    if (screenR === 0) screenR = reps.length;
    const b = { ...band(objectiveOf(n, reps, spec.objective, windowLen)), ...(slo !== undefined ? { slo: sloBandOf(sloSharesOf(reps, slo), slo) } : {}) };
    cache.set(key, b);
    return b;
  };
  const base = await evalCombo([]);
  const costOf = (ids: string[]) => ids.reduce((a, id) => a + levers.find((l) => l.id === id)!.cost, 0);

  let search: OptReport['search'];
  const combos: string[][] = [];
  if (levers.length <= FULL_SEARCH_MAX) {
    search = 'полный перебор';
    for (let mask = 1; mask < 1 << levers.length; mask++) combos.push(levers.filter((_, i) => mask & (1 << i)).map((l) => l.id));
    for (const c of combos) await evalCombo(c);
  } else {
    search = 'жадный';
    notes.push(`рычагов ${levers.length} > ${FULL_SEARCH_MAX}: полный перебор (${2 ** levers.length} прогонов) заменён жадным — добавляется рычаг с лучшим «эффект на единицу цены»; лучший найденный не гарантированно лучший из всех`);
    let cur: string[] = [];
    let curVal = base.mean;
    for (;;) {
      let pick: { id: string; val: number; score: number } | undefined;
      for (const l of levers) {
        if (cur.includes(l.id)) continue;
        const c = [...cur, l.id];
        if (spec.budget !== undefined && costOf(c) > spec.budget) continue;
        const v = (await evalCombo(c)).mean;
        combos.push(c);
        const gain = curVal - v;
        const score = gain / Math.max(l.cost, 1e-9);
        if (gain > 0 && (pick === undefined || score > pick.score)) pick = { id: l.id, val: v, score };
      }
      if (pick === undefined) {
        /* Levers that work only TOGETHER (a "night line" alone — 0%, with a "senior in the evening" —
        −45%) are never taken by a single greedy step. If no lever helps by itself — pairs are tried. */
        let pair: { ids: string[]; val: number; score: number } | undefined;
        const rest = levers.filter((l) => !cur.includes(l.id));
        for (let i = 0; i < rest.length; i++) {
          for (let j = i + 1; j < rest.length; j++) {
            const c = [...cur, rest[i]!.id, rest[j]!.id];
            if (spec.budget !== undefined && costOf(c) > spec.budget) continue;
            const v = (await evalCombo(c)).mean;
            combos.push(c);
            const gain = curVal - v;
            const score = gain / Math.max(rest[i]!.cost + rest[j]!.cost, 1e-9);
            if (gain > 0 && (pair === undefined || score > pair.score)) pair = { ids: [rest[i]!.id, rest[j]!.id], val: v, score };
          }
        }
        if (pair === undefined) break;
        cur = [...cur, ...pair.ids];
        curVal = pair.val;
        continue;
      }
      cur = [...cur, pick.id];
      curVal = pick.val;
    }
  }

  const rows: OptRow[] = [[], ...combos].filter((c, i, arr) => arr.findIndex((x) => [...x].sort().join('+') === [...c].sort().join('+')) === i).map((c) => {
    const b = cache.get([...c].sort().join('+'))!;
    const cost = costOf(c);
    return { levers: c, cost, ...b, deltaPct: base.mean !== 0 ? (b.mean / base.mean - 1) * 100 : NaN, pareto: false, inBudget: spec.budget === undefined || cost <= spec.budget };
  });
  // Pareto frontier: no variant is cheaper-or-equal AND better-or-equal (strictly in at least one)
  for (const r of rows) r.pareto = !rows.some((o) => o !== r && o.cost <= r.cost && o.mean <= r.mean && (o.cost < r.cost || o.mean < r.mean));
  rows.sort((a, b) => a.cost - b.cost || a.mean - b.mean);
  // eligible — within the budget AND holds the SLO (without an SLO the second condition is always true)
  const inB = rows.filter((r) => r.inBudget && (r.slo === undefined || r.slo.ok));
  const best = inB.reduce<OptRow | undefined>((acc, r) => (acc === undefined || r.mean < acc.mean ? r : acc), undefined);
  if (best !== undefined && best.levers.length > 0 && Number.isFinite(base.hi) && best.hi >= base.lo && best.lo <= base.hi) {
    notes.push('ДИ лучшего варианта пересекается с ДИ базы — выигрыш в пределах шума; нужно больше репликаций (--R)');
  }
  const cut: OptCut[] | undefined = slo === undefined ? undefined : rows.filter((r) => r.slo !== undefined && !r.slo.ok).map((r) => ({ levers: r.levers, reason: sloReason(r.slo!, slo) }));
  // variants on the edge — in words (the CI of the share within the deadline covers the threshold: eligibility by the mean is within the noise)
  const edgeRows = slo === undefined ? [] : rows.filter((r) => r.inBudget && r.slo?.edge === true);
  if (edgeRows.length > 0) {
    notes.push(`на грани SLO (ДИ доли в сроке накрывает ${pctText(slo!.share)} — годность в пределах шума, нужно больше репликаций): ${edgeRows.map((r) => comboText(r.levers)).join('; ')}`);
  }
  if (slo !== undefined && best === undefined && rows.some((r) => r.inBudget)) {
    notes.push(`ни один вариант в бюджете не держит SLO «доля в сроке ≤ ${numText(slo.within)} ≥ ${pctText(slo.share)}» — лучшего нет; причины — в cut`);
  }
  let recheck: RecheckReport | undefined;
  let final: FinalRow | undefined;
  if (spec.recheck !== undefined) {
    const eligible = [...inB].sort((a, b) => a.mean - b.mean || a.cost - b.cost);
    const netOf = (ids: string[]) => ids.reduce((acc, id) => applyLever(acc, levers.find((l) => l.id === id)!), net);
    ({ recheck, final } = await recheckTop(eligible, best, spec.recheck, {
      seed: hashSeed(ctx.seed ?? 0, 'p4-recheck'), screenR, baseMean: base.mean, slo,
      values: async (ids, R, seed, from) => {
        const n = netOf(ids);
        const got = await run(n, { seed, replications: R, ...(from > 0 ? { from } : {}) });
        // a run without `from` support returned the batch from scratch — only the new ones are taken
        const reps = got.length === R && from > 0 ? got.slice(from) : got;
        return { xs: objectiveOf(n, reps, spec.objective, windowLen), ...(slo !== undefined ? { shares: sloSharesOf(reps, slo) } : {}) };
      },
    }));
  }
  return {
    objective: spec.objective, ...(spec.budget !== undefined ? { budget: spec.budget } : {}), base, rows, ...(best !== undefined ? { best } : {}), search, evals, notes,
    ...(slo !== undefined ? { slo, cut: cut! } : {}),
    ...(recheck !== undefined ? { recheck } : {}),
    ...(final !== undefined ? { final } : {}),
  };
}

/**
 * The KN constant h² = 2η(n0 − 1), η = ½[(2α/(k − 1))^(−2/(n0 − 1)) − 1] (Kim, Nelson 2001, ACM TOMACS 11(3)).
 * α — 1 − confidence, k — the number of systems, n0 — replications in the first batch.
 */
export function knH2(alpha: number, k: number, n0: number): number {
  const eta = 0.5 * (Math.pow((2 * alpha) / (k - 1), -2 / (n0 - 1)) - 1);
  return 2 * eta * (n0 - 1);
}
const varianceOf = (d: readonly number[]): number => {
  const m = d.reduce((a, b) => a + b, 0) / d.length;
  return d.reduce((a, b) => a + (b - m) * (b - m), 0) / (d.length - 1);
};

type RecheckEnv = {
  seed: number;
  screenR: number;
  baseMean: number;
  slo: SloSpec | undefined;
  /**
   * the series of the objective (and of the share within the deadline) of a variant on the recheck seed — replications from…R−1
   * (the already computed 0…from−1 are not rerun). Returning all R (from scratch) is also allowed — the extra ones are dropped.
   */
  values: (ids: string[], R: number, seed: number, from: number) => Promise<{ xs: number[]; shares?: number[] }>;
};

/**
 * Recheck of the `top` best (by the first runs, among the eligible) on a NEW seed, all candidates on one seed
 * (common random numbers). The result is by the recheck data; if it differs from the leader of the first runs — `changed` and a phrase.
 */
export async function recheckTop(eligible: readonly OptRow[], best: OptRow | undefined, rs: RecheckSpec, env: RecheckEnv): Promise<{ recheck: RecheckReport; final?: FinalRow }> {
  const R0 = rs.R ?? Math.max(10, 2 * env.screenR);
  const maxR = Math.max(R0, rs.maxR ?? 4 * R0);
  const confidence = rs.confidence ?? 0.95;
  const indifference = rs.indifference ?? (Math.abs(env.baseMean) > 0 ? 0.01 * Math.abs(env.baseMean) : 1e-9);
  const top = eligible.slice(0, rs.top);
  const cands: RecheckCand[] = top.map((r) => ({ levers: r.levers, cost: r.cost, screening: { mean: r.mean, lo: r.lo, hi: r.hi }, mean: NaN, lo: NaN, hi: NaN, R: 0 }));
  const rounds: RecheckRound[] = [];
  let evalsN = 0;
  let repsN = 0;
  const alive = cands.map((_, i) => i);
  const k = cands.length;
  const xs: number[][] = cands.map(() => []);
  const shares: number[][] = cands.map(() => []);
  // S²ᵢₗ — the variance of the pair difference on the first batch (n0 = R0), h² — the KN constant
  const S2: number[][] = cands.map(() => cands.map(() => 0));
  const h2 = k >= 2 ? knH2(1 - confidence, k, R0) : NaN;
  const delta = indifference;
  let guaranteed = false;
  let R = R0;
  while (k > 0) {
    const round: RecheckRound = { R, alive: [], out: [] };
    for (const i of alive) {
      /*
       * Additional replications — only NEW ones (rerunning the batch R = n0, 2·n0, … from scratch would recompute
       * replications 0…n0−1 — ≈ 2× the runs). Replication r has its own RNG stream, so the series "old + new" is the same as a batch from scratch, bit for bit.
       */
      const from = xs[i]!.length;
      const v = await env.values(cands[i]!.levers, R, env.seed, from);
      const fresh = v.xs.length === R && from > 0 ? v.xs.slice(from) : v.xs;
      const freshShares = v.shares === undefined ? undefined : v.shares.length === R && from > 0 ? v.shares.slice(from) : v.shares;
      // a run may silently take another R (extra precision, a setter's refusal) — then the numbers and the KN guarantee would be wrong
      if (fresh.length !== R - from) throw new Error(`перепроверка «${comboText(cands[i]!.levers)}»: просили ${R - from} повторов, получено ${v.xs.length}${from > 0 ? ` (добор повторов ${from}…${R - 1})` : ''}`);
      evalsN++; repsN += fresh.length;
      xs[i] = [...xs[i]!, ...fresh];
      if (freshShares !== undefined) shares[i] = [...shares[i]!, ...freshShares];
      Object.assign(cands[i]!, band(xs[i]!), { R }, freshShares !== undefined && env.slo !== undefined ? { slo: sloBandOf(shares[i]!, env.slo) } : {});
    }
    if (R === R0) {
      for (let i = 0; i < k; i++) for (let l = 0; l < k; l++) if (i !== l) S2[i]![l] = varianceOf(xs[i]!.slice(0, R0).map((x, r) => x - xs[l]![r]!));
    }
    // the SLO on the recheck data — before KN: an ineligible variant takes no part in the selection
    for (const i of [...alive]) {
      const c = cands[i]!;
      if (c.slo !== undefined && !c.slo.ok) {
        c.out = `SLO на перепроверке: ${sloReason(c.slo, env.slo!)}`;
        round.out.push({ levers: c.levers, reason: c.out });
        alive.splice(alive.indexOf(i), 1);
      }
    }
    // KN: i drops out if X̄ᵢ > X̄ₗ + W for some l among those remaining at the start of the step (smaller is better)
    const W = (i: number, l: number) => Math.max(0, (delta / (2 * R)) * ((h2 * S2[i]![l]!) / (delta * delta) - R));
    const snap = [...alive];
    const gone: Array<{ i: number; reason: string }> = [];
    for (const i of snap) {
      for (const l of snap) {
        if (l === i) continue;
        const w = W(i, l);
        if (cands[i]!.mean > cands[l]!.mean + w) {
          gone.push({ i, reason: `KN: хуже «${comboText(cands[l]!.levers)}» — ${numText(cands[i]!.mean)} > ${numText(cands[l]!.mean)} + допуск ${numText(w)} (R=${R})` });
          break;
        }
      }
    }
    for (const g of gone) {
      cands[g.i]!.out = g.reason;
      round.out.push({ levers: cands[g.i]!.levers, reason: g.reason });
      alive.splice(alive.indexOf(g.i), 1);
    }
    round.alive = alive.map((i) => comboText(cands[i]!.levers));
    rounds.push(round);
    if (alive.length <= 1) { guaranteed = alive.length === 1; break; }
    // the KN triangle is closed for all pairs (W = 0) and nobody dropped out — exact equality of means: nothing to tell apart, the result is within δ
    if (alive.every((i) => alive.every((l) => l === i || W(i, l) === 0))) { guaranteed = true; break; }
    if (R >= maxR) break;
    R = Math.min(2 * R, maxR);
  }
  // the result: the smaller recheck mean; a tie — the cheaper one, then the order of the first runs
  const win = alive.reduce<number | undefined>((acc, i) => {
    if (acc === undefined) return i;
    const a = cands[acc]!, c = cands[i]!;
    return c.mean < a.mean || (c.mean === a.mean && c.cost < a.cost) ? i : acc;
  }, undefined);
  const sel = win !== undefined ? cands[win]! : undefined;
  const key = (ids: readonly string[]) => [...ids].sort().join('+');
  const changed = sel !== undefined && best !== undefined && key(sel.levers) !== key(best.levers);
  let verdict: string;
  if (sel === undefined) verdict = cands.length === 0 ? 'перепроверять нечего: годных вариантов нет' : 'после перепроверки ни один кандидат не годен — итога нет';
  else if (changed) {
    const was = cands.find((c) => key(c.levers) === key(best!.levers));
    verdict = `по первым прогонам (R=${env.screenR}) лучшим был «${comboText(best!.levers)}» (${numText(best!.mean)}), после перепроверки на новом сиде — «${comboText(sel.levers)}» (${numText(sel.mean)}${was !== undefined && Number.isFinite(was.mean) ? ` против ${numText(was.mean)} у «${comboText(best!.levers)}»` : ''}, R=${sel.R})`;
  } else verdict = `перепроверка на новом сиде (R=${sel.R}) подтвердила «${comboText(sel.levers)}» (${numText(sel.mean)})`;
  const guarantee = sel === undefined ? 'итога нет'
    : k === 1 ? 'кандидат один — отбирать не из чего; перепроверены только его числа'
      : guaranteed ? `отбор KN: лучший с уверенностью ${pctText(confidence)}, если он лучше остальных хотя бы на δ = ${numText(indifference)}; иначе — не хуже лучшего более чем на δ`
        : `уверенность ${pctText(confidence)} не достигнута к R=${maxR}: ${alive.length} кандидатов не разделились — итог по среднему; нужно больше повторов (maxR) или шире δ`;
  const recheck: RecheckReport = {
    seed: env.seed, screenR: env.screenR, R0, maxR, confidence, indifference,
    method: 'KN (Kim–Nelson, 2001): последовательное отсечение по разностям пар на общих случайных числах, зона безразличия δ; проверки на R = n0, 2·n0, … ≤ maxR; допущение — цель по репликациям близка к нормальной',
    candidates: cands, rounds, evals: evalsN, replications: repsN,
    ...(sel !== undefined ? { selected: sel.levers } : {}), changed, guaranteed, verdict, guarantee,
  };
  const final: FinalRow | undefined = sel === undefined ? undefined : { levers: sel.levers, cost: sel.cost, mean: sel.mean, lo: sel.lo, hi: sel.hi, R: sel.R, ...(sel.slo !== undefined ? { slo: sel.slo } : {}), screening: sel.screening };
  return { recheck, ...(final !== undefined ? { final } : {}) };
}

/**
 * A network with levers applied — for the output of a chain (`ops variant`, `ops optimize --net-out`). Every number a lever
 * changed gets a trail record (`carryMarks`): the step, was → now, the lever, the previous mark. In the optimizer's search
 * (`evalCombo`) — without a trail: marks do not affect a run, and nobody reads the trail there.
 */
export function applyLeversMarked(net: SandboxNet, ids: readonly string[], step: TrailStepKind): SandboxNet {
  let out = net;
  for (const id of ids) {
    const lever = (net.levers ?? []).find((l) => l.id === id);
    if (lever === undefined) throw new Error(`рычага «${id}» нет в net.levers (есть: ${(net.levers ?? []).map((l) => l.id).join(', ') || '—'})`);
    // the rate of the hired person is a copy of the model person's rate; the "before" mark is the model person's mark, not "no mark"
    const hired = new Map<string, string>();
    // the hired person's per-step speeds are also a copy of the model person's (the hiring trail of a person without a rate goes on them)
    for (const op of lever.ops) {
      if (!isHire(op)) continue;
      hired.set(`person.${op.hire.id}.rate`, `person.${op.hire.like}.rate`);
      for (const s of Object.keys((out.resources ?? []).find((r) => r.id === op.hire.like)?.skills ?? {})) hired.set(`person.${op.hire.id}.skill.${s}`, `person.${op.hire.like}.skill.${s}`);
    }
    out = carryMarks(out, applyLever(out, lever), step, `рычаг «${id}»${lever.label !== undefined ? ` (${lever.label})` : ''}, цена ${lever.cost}/нед`, undefined, (p) => hired.get(p));
  }
  return out;
}
