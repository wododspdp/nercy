/**
 * Pure functions of the mechanism editors in the "Scheme" window (no React, guarded by tests):
 *  - time windows of an edge: the text "22-6, 9-12" ⇄ [[22, 6], [9, 12]] (the cycle is a day or a week);
 *  - a person's schedule from rules such as "будни 9–18 на месте 0,8; 18–23 по звонку 30" (weekdays 9–18 on site
 *    with probability 0.8; 18–23 on call, 30 min) ⇄ 168 cells;
 *  - a schedule summary in words (hours on site, on call, block length).
 * An input error is loud and names the place (not a silent zero): "22-30" is outside the cycle, "a-b" is not a time.
 */
import type { SandboxNet, SandboxResource } from './sandbox.js';
import { toHours, fromHours } from './optimize.js';

// a decimal comma takes only ONE fraction digit ("9,5-12"); "9-12,13" is not 12.13 but two pieces (the second is an error)
const WIN = /^(\d+(?:\.\d+|,\d(?!\d))?)\s*[-–—]\s*(\d+(?:\.\d+|,\d(?!\d))?)$/;

/** "22-6, 9-12" → windows inside the cycle `period` (a day — hours of the day, a week — hours of the week 0–168 from Monday); "22-6" wraps over the end of the cycle. */
export function parseWindows(text: string, period: number): Array<[number, number]> {
  // "9,5-12" is a decimal comma, not two windows. Split by ";" and ", "; a piece that is not a window is split further by "," ("22-6,9-12")
  const parts = text.split(/\s*;\s*|,\s+/).map((x) => x.trim()).filter((x) => x !== '')
    .flatMap((p) => (WIN.test(p) ? [p] : p.split(',').map((x) => x.trim()).filter((x) => x !== '')));
  if (parts.length === 0) throw new Error('окон нет — пусто');
  const out: Array<[number, number]> = [];
  for (const p of parts) {
    const m = WIN.exec(p);
    if (m === null) throw new Error(`«${p}» — нужно «с-до» часами, например «22-6»`);
    const a = Number(m[1]!.replace(',', '.')); const b = Number(m[2]!.replace(',', '.'));
    if (a === b) throw new Error(`«${p}»: начало и конец совпадают`);
    if (a > period || b > period) throw new Error(`«${p}»: вне цикла 0–${period}`);
    if (a === period) throw new Error(`«${p}»: начало окна = конец цикла — пишите 0`);
    out.push([a, b]);
  }
  return out;
}

export const formatWindows = (w: Array<[number, number]>): string => w.map(([a, b]) => `${a}-${b}`).join(', ');

export type DayKind = 'all' | 'weekdays' | 'weekend';
export interface ShiftRule {
  days: DayKind;
  from: number;
  to: number;
  mode: 'present' | 'onCall' | 'off';
  /** probability of being "on site" (present), (0; 1] */
  presence?: number;
  /** on-call response time, h */
  response?: number;
}

const dayIn = (d: number, k: DayKind) => k === 'all' || (k === 'weekdays' ? d < 5 : d >= 5);

/** Rules (in order, a later one overrides an earlier one) → a person's weekly schedule. */
export function rulesToStaffing(rules: readonly ShiftRule[]): NonNullable<SandboxResource['staffing']> {
  const cells: Array<{ servers: number; presence?: number; onCall?: { kind: 'deterministic'; mean: number } }> = Array.from({ length: 168 }, () => ({ servers: 0 }));
  for (const [i, r] of rules.entries()) {
    if (!(r.from >= 0 && r.from <= 24 && r.to >= 0 && r.to <= 24 && r.from !== r.to)) throw new Error(`правило ${i + 1}: часы ${r.from}–${r.to} — нужно 0–24, начало ≠ конец`);
    // the schedule works in whole hours; "9.5-18" used to become 9–18 silently (an extra half hour a day)
    if (!Number.isInteger(r.from) || !Number.isInteger(r.to)) throw new Error(`правило ${i + 1}: часы ${r.from}–${r.to} — расписание по целым часам (например 9-18)`);
    if (r.mode === 'present' && r.presence !== undefined && !(r.presence > 0 && r.presence <= 1)) throw new Error(`правило ${i + 1}: вероятность «на месте» ${r.presence} — нужна доля в (0; 1]`);
    if (r.mode === 'onCall' && !(r.response !== undefined && r.response >= 0)) throw new Error(`правило ${i + 1}: «по звонку» без отклика — укажите, через сколько часов человек на месте`);
    for (let d = 0; d < 7; d++) {
      if (!dayIn(d, r.days)) continue;
      const hours = r.from < r.to ? range(r.from, r.to) : [...range(r.from, 24), ...range(0, r.to).map((h) => h + 24)];
      for (const h of hours) {
        const idx = (d * 24 + h) % 168;
        cells[idx] = r.mode === 'off' ? { servers: 0 }
          : r.mode === 'present' ? { servers: 1, ...(r.presence !== undefined && r.presence < 1 ? { presence: r.presence } : {}) }
            : { servers: 0, onCall: { kind: 'deterministic', mean: r.response! } };
      }
    }
  }
  if (!cells.some((c) => c.servers > 0 || c.onCall !== undefined)) throw new Error('по правилам человек не работает и не дежурит ни одного часа недели');
  return fromHours(cells) as NonNullable<SandboxResource['staffing']>;
}
const range = (a: number, b: number) => Array.from({ length: Math.max(0, Math.ceil(b) - Math.floor(a)) }, (_, k) => Math.floor(a) + k);

/** A schedule summary in words — for the person card. */
export function staffingSummary(r: SandboxResource): string {
  if (r.staffing === undefined) return 'круглосуточно на месте';
  let cells;
  try { cells = toHours(r.staffing as never); } catch { return `расписание с циклом ${r.staffing.period} ч`; }
  const on = cells.filter((c) => c.servers > 0);
  const expected = on.reduce((a, c) => a + (c.presence ?? 1), 0);
  const call = cells.filter((c) => c.onCall !== undefined).length;
  const parts = [`на месте ${on.length} ч/нед${on.some((c) => c.presence !== undefined) ? ` (в среднем ${Math.round(expected)} ч с учётом вероятности)` : ''}`];
  if (call > 0) parts.push(`по звонку ${call} ч/нед`);
  if (r.presenceBlock !== undefined) parts.push(`решение «вышел ли» — раз в ${r.presenceBlock} ч`);
  return parts.join(' · ');
}

/* ── founder input lines: a shift rule, "S.wq = 1 ± 0.1", "key = 40" ── */

const DAYS: Record<string, DayKind> = { 'все': 'all', 'ежедневно': 'all', 'будни': 'weekdays', 'выходные': 'weekend' };

/** A shift rule line: "<days> <from>-<to> <mode> [number]", e.g. "будни 9-18 на месте 0.8" (weekdays, on site, presence 0.8), "все 18-23 по звонку 30" (every day, on call, 30 min), "выходные 0-24 нет" (weekends, off). */
export function parseRuleLine(line: string): ShiftRule {
  const t = line.trim().toLowerCase().replace(/\s+/g, ' ');
  // a decimal comma ("0,8") is accepted, as in the other fields
  const m = /^(все|ежедневно|будни|выходные) (\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?) (на месте|по звонку|нет)(?: (\d+(?:[.,]\d+)?))?$/.exec(t);
  if (m === null) throw new Error(`«${line.trim()}» — нужно: «будни 9-18 на месте [доля]», «все 18-23 по звонку <минут>» или «выходные 0-24 нет»`);
  const [, d, a, b, mode, x] = m;
  const n = (s: string) => Number(s.replace(',', '.'));
  const base = { days: DAYS[d!]!, from: n(a!), to: n(b!) };
  if (mode === 'на месте') return { ...base, mode: 'present', ...(x !== undefined ? { presence: n(x) } : {}) };
  if (mode === 'по звонку') {
    if (x === undefined) throw new Error(`«${line.trim()}»: по звонку — через сколько минут человек на месте?`);
    return { ...base, mode: 'onCall', response: n(x) / 60 };
  }
  return { ...base, mode: 'off' };
}

export function formatRuleLine(r: ShiftRule): string {
  const d = r.days === 'all' ? 'все' : r.days === 'weekdays' ? 'будни' : 'выходные';
  const tail = r.mode === 'present' ? `на месте${r.presence !== undefined ? ` ${r.presence}` : ''}` : r.mode === 'onCall' ? `по звонку ${Math.round((r.response ?? 0) * 60)}` : 'нет';
  return `${d} ${r.from}-${r.to} ${tail}`;
}

/** "S.wq = 1 ± 0.1 (source)" → a calibration target; the tolerance and the source are optional. */
export function parseTargetLine(line: string): { metric: string; target: number; tol?: number; source?: string } {
  const m = /^\s*([^\s=]+)\s*=\s*(-?\d+(?:[.,]\d+)?)\s*(?:±\s*(\d+(?:[.,]\d+)?))?\s*(?:\((.+)\))?\s*$/.exec(line);
  if (m === null) throw new Error(`«${line.trim()}» — нужно «показатель = число [± допуск] [(источник)]», например «S.wq = 1 ± 0.1»`);
  const num = (x: string) => Number(x.replace(',', '.'));
  return { metric: m[1]!, target: num(m[2]!), ...(m[3] !== undefined ? { tol: num(m[3]) } : {}), ...(m[4] !== undefined ? { source: m[4].trim() } : {}) };
}

/** Lines "key = number" → an object; empty lines are skipped, malformed ones are an error that names the place. */
export function parseKeyValueLines(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const m = /^(.+?)\s*=\s*(\d+(?:[.,]\d+)?)$/.exec(line);
    if (m === null) throw new Error(`«${line}» — нужно «название = число»`);
    out[m[1]!.trim()] = Number(m[2]!.replace(',', '.'));
  }
  return out;
}

/* ── edits from the window: pure functions called by the field handlers ── */

/** A number from a field: empty → undefined ("clear"); garbage ("abc", "50%", "0x10", "1e2") is a loud error, not a silent zero. */
export function numIn(s: string, what: string): number | undefined {
  const t = s.trim();
  if (t === '') return undefined;
  // a minus is not accepted — a negative price/budget silently corrupted the money and was lost on load
  if (!/^\d+(?:[.,]\d+)?$/.test(t)) throw new Error(`${what}: «${t}» — нужно число ≥ 0, например 0.8`);
  return Number(t.replace(',', '.'));
}

type Costs = NonNullable<SandboxNet['costs']>;
export type CostField = 'currency' | 'wait' | 'lost' | 'perTag' | 'unit';

/** The model time unit as a word → units per week (`costs.unitsPerWeek`). */
export const UNIT_PER_WEEK: Readonly<Record<string, number>> = { мин: 10080, ч: 168, дн: 7 };

/**
 * An edit of one price field. Returns `null` — no edit (the field did not change: a blur without input does not touch
 * the network and does not reset the run); `undefined` — no prices are left (remove costs); otherwise — the new prices.
 * An empty field CLEARS the value (the old one used to stay under the empty field and kept being counted).
 */
export function editCosts(c: Costs | undefined, field: CostField, raw: string): Costs | undefined | null {
  const cur: Costs = c ?? {};
  let next: Costs;
  if (field === 'currency') {
    const t = raw.trim();
    if (t === (cur.currency ?? '')) return null;
    const { currency: _c, ...rest } = cur;
    next = t === '' ? rest : { ...rest, currency: t };
  } else if (field === 'wait') {
    const v = numIn(raw, 'цена часа ожидания');
    if (v === cur.waitPerHour?.['*']) return null;
    const { '*': _s, ...others } = cur.waitPerHour ?? {};
    const wph = v !== undefined ? { ...others, '*': v } : others;
    const { waitPerHour: _w, ...rest } = cur;
    next = Object.keys(wph).length > 0 ? { ...rest, waitPerHour: wph } : rest;
  } else if (field === 'lost') {
    const v = numIn(raw, 'цена потери');
    if (v === cur.perLost) return null;
    const { perLost: _p, ...rest } = cur;
    next = v !== undefined ? { ...rest, perLost: v } : rest;
  } else if (field === 'unit') {
    const t = raw.trim();
    if (t !== '' && UNIT_PER_WEEK[t] === undefined) throw new Error(`единица времени «${t}» — нужна мин, ч или дн`);
    const v = t === '' ? undefined : UNIT_PER_WEEK[t];
    if (v === cur.unitsPerWeek) return null;
    const { unitsPerWeek: _u, ...rest } = cur;
    next = v !== undefined ? { ...rest, unitsPerWeek: v } : rest;
  } else {
    const m = parseKeyValueLines(raw);
    if (JSON.stringify(m) === JSON.stringify(cur.perTag ?? {})) return null;
    const { perTag: _t, ...rest } = cur;
    next = Object.keys(m).length > 0 ? { ...rest, perTag: m } : rest;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Whether the schedule has hours with an "on site" probability (only then does the block length mean anything). */
export const hasPresence = (st: SandboxResource['staffing']): boolean =>
  st !== undefined && st.steps.some((s) => (s as { presence?: number }).presence !== undefined);

/**
 * Shift lines → a person's new schedule (REPLACES the current one). Empty text — `null` (no edit).
 * If the person had a block length and the new schedule has no "on site" probability, the block length is removed
 * (the core rejects such a network: "the field would mean nothing"), and this is reported.
 */
export function applyShiftText(person: SandboxResource, text: string): { staffing: NonNullable<SandboxResource['staffing']>; dropBlock: boolean; note?: string } | null {
  const lines = text.split('\n').map((x) => x.trim()).filter((x) => x !== '');
  if (lines.length === 0) return null;
  const staffing = rulesToStaffing(lines.map(parseRuleLine));
  const dropBlock = person.presenceBlock !== undefined && !hasPresence(staffing);
  return { staffing, dropBlock, ...(dropBlock ? { note: `${person.id}: в новом расписании нет вероятности «на месте» — связность снята` } : {}) };
}

/** Block length choice: an error in words if the schedule has no "on site" probability. */
export function blockChoiceError(person: SandboxResource, block: number | undefined): string | undefined {
  if (block === undefined || hasPresence(person.staffing)) return undefined;
  return `${person.id}: связность имеет смысл только при вероятности «на месте» < 1 — задайте её в сменах, например «будни 9-18 на месте 0.8»`;
}

/**
 * Changing the cycle of an edge's time windows (the windows used to be only re-validated, and "22-6" in a day became
 * one weekly window "Mon 22:00 → over the end of the week", ≈152 h instead of 56). Day → week: the window repeats
 * every day (the meaning is the same). Week → day — only if the week is exactly "the same every day"
 * (otherwise the way back after one's own conversion was closed); otherwise — a loud error.
 */
export function changePeriod(windows: ReadonlyArray<readonly [number, number]>, from: number, to: number): Array<[number, number]> {
  if (from === to) return windows.map(([a, b]) => [a, b]);
  if (from === 24 && to === 168) return daily(windows);
  if (from === 168 && to === 24) {
    const day: Array<[number, number]> = windows.filter(([a]) => a < 24).map(([a, b]) => [a, b > 24 ? b - 24 : b]);
    const key = (w: ReadonlyArray<readonly [number, number]>) => JSON.stringify([...w].map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]));
    if (day.length > 0 && key(daily(day)) === key(windows)) return day;
    throw new Error('окна недели разные по дням — в сутки без потери смысла не перевести; очистите окна и задайте заново');
  }
  throw new Error(`окна цикла ${from} ч нельзя перевести в цикл ${to} ч без потери смысла — очистите окна и задайте заново`);
}

/** daily windows → the same windows on every day of the week */
function daily(windows: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let d = 0; d < 7; d++) for (const [a, b] of windows) out.push([a + 24 * d, (b + 24 * d + (b < a ? 24 : 0)) % 168]);
  return out;
}

/** Whether the windows are the same (a blur without an edit must not patch the network and reset the run). */
export const sameWhen = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
