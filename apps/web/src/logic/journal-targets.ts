/**
 * JOURNAL → CALIBRATION TARGETS. The targets of `ops calibrate` used to come only from `net.calibration` (typed in by
 * hand); now they are derived in code from the common event journal, each with its number of observations and a
 * tolerance from the sample.
 *
 * Targets (in model units; a share is between 0 and 1):
 *  - `<step>.wq` — mean waiting (start − arrival) at the step; tolerance — 1.96·s/√n (95 % CI of the mean);
 *  - `leadP50`, `leadP95` — lead time of a completed job (first arrival → last completion); tolerance — a 95 % CI of
 *    the quantile with no assumption about the shape (order statistics: ranks n·p ± 1.96·√(n·p·(1−p)));
 *  - `share.<person>@<steps>` (on request) — the share of visits at these steps taken by this person; tolerance —
 *    the 95 % Wilson interval.
 * Restored times do not enter the targets. Fewer than MIN_OBS observations — no target (with the reason).
 * ⚠ Neighbouring visits of a queue are correlated (the next one's waiting ≈ the previous one's): the formulas above
 * treat observations as independent and under load understate the CI several-fold (measured: at ρ = 0.75 windows of
 * one and the same model "did not match" each other). So the tolerance is at least the CI half-width by BATCHES
 * (batch means, the standard of DES output analysis): observations in time order — B = min(10, ⌊n/20⌋) batches, the
 * metric in each, a t-CI over batches; with B < 5 there are no batches and the CI is understated (this is reported).
 *
 * A single window may be atypical (one month's share of "> 3 h" can be far from the year's). So
 * the journal is cut into time windows (a job belongs to the window of its first arrival); the targets come from the
 * POOL of training windows, the check runs on hold-out windows, each separately; the metric values per window are in
 * the report (an atypical window is visible).
 */
import type { LogRecord } from './import-log.js';
import type { SandboxNet } from './sandbox.js';
import type { CalTarget } from './calibration.js';
import { parseRestored } from './event-journal.js';
import { casesOf, MIN_OBS } from './backtest.js';

export interface JTarget extends CalTarget { n: number; tol: number }

const norm = (s: string): string => s.trim().toLowerCase().replace(/ё/g, 'е');

/** journal stage → model step (id or label) */
export function stationOf(net: SandboxNet, name: string): string | null {
  const k = norm(name);
  return net.stations.find((s) => norm(s.id) === k || (s.label !== undefined && norm(s.label) === k))?.id ?? null;
}
/** journal person → model person (id or label) */
export function personOf(net: SandboxNet, name: string): string | null {
  const k = norm(name);
  return (net.resources ?? []).find((r) => norm(r.id) === k || (r.label !== undefined && norm(r.label) === k))?.id ?? null;
}

const restoredOf = (r: LogRecord): Set<string> => new Set(r.restored !== undefined ? parseRestored(r.restored).fields : []);

/** 95 % CI of the quantile p by order statistics (no assumption about the shape): the half-width is the larger of the two sides */
export function quantileTol(sorted: readonly number[], p: number): { q: number; tol: number } {
  const n = sorted.length;
  const at = (h: number): number => { const lo = Math.floor(h); return sorted[lo]! + (h - lo) * (sorted[Math.min(lo + 1, n - 1)]! - sorted[lo]!); };
  const q = at((n - 1) * p);
  const half = 1.96 * Math.sqrt(n * p * (1 - p));
  const lo = sorted[Math.max(0, Math.floor(n * p - half) - 1)]!;
  const hi = sorted[Math.min(n - 1, Math.ceil(n * p + half) - 1)]!;
  return { q, tol: Math.max(q - lo, hi - q) };
}

/** 95 % Wilson interval half-width for a share of k out of n */
export function wilsonHalf(k: number, n: number): number {
  const z = 1.96; const z2 = z * z; const p = k / n;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return Math.max(p - Math.max(0, c - h), Math.min(1, c + h) - p);
}

export interface ShareSpec { person: string; steps: string[] }

/** "person@step,step" → spec */
export function parseShareSpec(s: string): ShareSpec | string {
  const at = s.indexOf('@');
  if (at <= 0 || at === s.length - 1) return `--share: «человек@шаг[,шаг…]», получено «${s}»`;
  const steps = s.slice(at + 1).split(',').map((x) => x.trim());
  if (steps.some((x) => x === '')) return `--share: пустой шаг в «${s}»`;
  return { person: s.slice(0, at).trim(), steps };
}

const r6 = (x: number): number => +x.toPrecision(6);

/** t₀.₉₇₅ for 4…9 degrees of freedom */
const T975: Record<number, number> = { 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262 };

/**
 * Half-width of the 95 % CI by batches: `xs` in time order, `stat` is the batch metric. null — fewer than 5 batches.
 */
export function batchHalf<T>(xs: readonly T[], stat: (b: readonly T[]) => number): number | null {
  const B = Math.min(10, Math.floor(xs.length / 20));
  if (B < 5) return null;
  const size = Math.floor(xs.length / B);
  const v: number[] = [];
  for (let b = 0; b < B; b++) v.push(stat(xs.slice(b * size, b === B - 1 ? xs.length : (b + 1) * size)));
  const m = v.reduce((a, x) => a + x, 0) / B;
  const sd = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (B - 1));
  return T975[B - 1]! * sd / Math.sqrt(B);
}
const mean = (b: readonly number[]): number => b.reduce((a, x) => a + x, 0) / b.length;
const qOf = (p: number) => (b: readonly number[]): number => quantileTol([...b].sort((x, y) => x - y), p).q;

/**
 * Calibration targets are built from journal records (record times are seconds; `unitSec` is seconds per model unit).
 * `notes` explains why a target is missing.
 */
export interface Censored { openVisits: number; openCases: number }

export function journalTargets(records: readonly LogRecord[], net: SandboxNet, o: { unitSec: number; share?: readonly ShareSpec[]; source: string }): { targets: JTarget[]; notes: string[]; censored: Censored } {
  const targets: JTarget[] = []; const notes: string[] = [];
  const u = o.unitSec;
  // 1. waiting by step
  const byStep = new Map<string, Array<{ t: number; w: number }>>();
  const unmatched = new Set<string>();
  // what is excluded is reported with a reason and a count. Visits still open at the end of the journal are the
  // longest ones: without them the waiting of a window near the end of the journal is understated (right-censoring) —
  // this is made visible rather than silent
  const noStart = new Map<string, { open: number; left: number }>();
  const negative = new Map<string, number>();
  let openVisits = 0;
  for (const r of records) {
    const st = stationOf(net, r.node);
    if (st === null) { if (r.start !== undefined) unmatched.add(r.node); continue; }
    if (r.start === undefined) {
      const c = noStart.get(st) ?? noStart.set(st, { open: 0, left: 0 }).get(st)!;
      if (r.end === undefined) { c.open++; openVisits++; } else c.left++;
      continue;
    }
    const rs = restoredOf(r);
    if (rs.has('arrival') || rs.has('start')) continue;
    const w = (r.start - r.arrival) / u;
    if (w >= 0) (byStep.get(st) ?? byStep.set(st, []).get(st)!).push({ t: r.arrival, w });
    else negative.set(st, (negative.get(st) ?? 0) + 1);
  }
  for (const s of unmatched) notes.push(`этап «${s}» не найден среди шагов модели (id или подпись) — его ожидание не цель`);
  for (const [st, c] of noStart) notes.push(`${st}.wq: визитов без «взято» ${c.open + c.left} (открыто к концу журнала ${c.open}, закрыто без взятия ${c.left}) — не в цели${c.open > 0 ? '; открытые — самые долгие, ожидание у конца журнала занижено' : ''}`);
  for (const [st, k] of negative) notes.push(`${st}.wq: у ${k} визитов «взято» раньше «поступления» — ошибка журнала, не в цели`);
  for (const st of net.stations) {
    const ws = byStep.get(st.id);
    if (ws === undefined) continue;
    const xs = ws.sort((a, b) => a.t - b.t).map((x) => x.w);
    if (xs.length < MIN_OBS) { notes.push(`${st.id}.wq: в журнале ${xs.length} ожиданий < ${MIN_OBS} — не цель`); continue; }
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
    const bh = batchHalf(xs, mean);
    if (bh === null) notes.push(`${st.id}.wq: наблюдений ${xs.length} — на пачки не делится, допуск считает их независимыми (занижен при загрузке)`);
    targets.push({ metric: `${st.id}.wq`, target: r6(m), tol: r6(Math.max(1.96 * sd / Math.sqrt(xs.length), bh ?? 0)), n: xs.length, source: `${o.source}: ${xs.length} ожиданий` });
  }
  let openCases = 0;
  // 2. lead time (completed jobs only, without restored times)
  if (records.some((r) => r.id !== undefined)) {
    // the key is the same as in casesOf (a row without an id is "#i"): a restored row without an id cannot slip into a target
    const bad = new Set(records.flatMap((r, i) => (restoredOf(r).size > 0 ? [r.id ?? `#${i}`] : [])));
    const all = casesOf(records);
    const done = all.filter((c) => c.complete && Number.isFinite(c.t1) && !bad.has(c.id));
    openCases = all.filter((c) => !c.complete).length;
    if (openCases > 0) notes.push(`время прохода: незавершённых заявок ${openCases} — не в цели; у конца журнала это самые долгие, leadP* там занижены`);
    const inTime = [...done].sort((a, b) => a.t0 - b.t0).map((c) => (c.t1 - c.t0) / u);
    const lead = [...inTime].sort((a, b) => a - b);
    if (lead.length < MIN_OBS) notes.push(`время прохода: завершённых заявок ${lead.length} < ${MIN_OBS} — не цель`);
    else for (const [metric, p] of [['leadP50', 0.5], ['leadP95', 0.95]] as const) {
      const { q, tol } = quantileTol(lead, p);
      const bh = batchHalf(inTime, qOf(p));
      targets.push({ metric, target: r6(q), tol: r6(Math.max(tol, bh ?? 0)), n: lead.length, source: `${o.source}: ${lead.length} завершённых заявок` });
    }
  } else notes.push('в журнале нет номера заявки — время прохода не цель');
  // 3. a person's share at steps
  for (const sp of o.share ?? []) {
    const pid = personOf(net, sp.person);
    const sts = sp.steps.map((x) => stationOf(net, x));
    if (pid === null) { notes.push(`--share ${sp.person}: человека нет в модели (id или подпись) — не цель`); continue; }
    if (sts.some((x) => x === null)) { notes.push(`--share ${sp.person}@${sp.steps.join(',')}: шага ${sp.steps.filter((_, i) => sts[i] === null).join(', ')} нет в модели — не цель`); continue; }
    const set = new Set(sts as string[]);
    let n = 0; let k = 0; let noBy = 0;
    const seq: Array<{ t: number; x: number }> = [];
    for (const r of records) {
      if (r.start === undefined || restoredOf(r).has('start')) continue;
      const st = stationOf(net, r.node);
      if (st === null || !set.has(st)) continue;
      if (r.resource === undefined) { noBy++; continue; }
      const hit = personOf(net, r.resource) === pid;
      n++; if (hit) k++;
      seq.push({ t: r.start, x: hit ? 1 : 0 });
    }
    if (noBy > 0) notes.push(`--share ${sp.person}: у ${noBy} визитов нет исполнителя — не в доле`);
    if (n < MIN_OBS) { notes.push(`share.${pid}: визитов с исполнителем ${n} < ${MIN_OBS} — не цель`); continue; }
    const bh = batchHalf(seq.sort((a, b) => a.t - b.t).map((x) => x.x), mean);
    targets.push({ metric: `share.${pid}@${[...set].join(',')}`, target: r6(k / n), tol: r6(Math.max(wilsonHalf(k, n), bh ?? 0)), n, source: `${o.source}: ${k} из ${n} визитов` });
  }
  return { targets, notes, censored: { openVisits, openCases } };
}

export interface LogWindow { index: number; from: number; to: number; role: 'train' | 'test'; records: LogRecord[]; cases: number }

const caseKey = (r: LogRecord, i: number): string => (r.id !== undefined ? `id:${r.id}` : `#${i}`);

/** Journal → k windows of equal time length; a job belongs to the window of its first arrival. `test` — numbers (from 1) of the hold-out windows. */
export function splitWindows(records: readonly LogRecord[], k: number, test: readonly number[]): LogWindow[] | string {
  if (!(Number.isInteger(k) && k >= 2)) return `--windows: нужно целое ≥ 2, получено ${k}`;
  const bad = test.filter((t) => !(Number.isInteger(t) && t >= 1 && t <= k));
  if (bad.length > 0) return `--test-windows: номера окон 1…${k}, получено ${bad.join(', ')}`;
  if (test.length === 0 || test.length >= k) return `--test-windows: отложить нужно хотя бы одно и не все ${k} окон`;
  let from = Infinity; let to = -Infinity;
  for (const r of records) { from = Math.min(from, r.arrival); to = Math.max(to, r.end ?? r.arrival, r.arrival); }
  if (!(to > from)) return 'у журнала нулевая длина по времени — на окна не разделить';
  const len = (to - from) / k;
  const t0 = new Map<string, number>();
  records.forEach((r, i) => { const key = caseKey(r, i); const v = t0.get(key); if (v === undefined || r.arrival < v) t0.set(key, r.arrival); });
  const tests = new Set(test);
  const ws: LogWindow[] = Array.from({ length: k }, (_, i) => ({ index: i + 1, from: from + i * len, to: from + (i + 1) * len, role: tests.has(i + 1) ? 'test' : 'train', records: [], cases: 0 }));
  const keys = ws.map(() => new Set<string>());
  records.forEach((r, i) => {
    const key = caseKey(r, i);
    const w = Math.min(k - 1, Math.floor((t0.get(key)! - from) / len));
    ws[w]!.records.push(r); keys[w]!.add(key);
  });
  ws.forEach((w, i) => { w.cases = keys[i]!.size; });
  const empty = ws.filter((w) => w.records.length === 0).map((w) => w.index);
  if (empty.length > 0) return `окна ${empty.join(', ')} пусты — окон слишком много для этого журнала`;
  return ws;
}
