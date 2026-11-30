/**
 * CHECKING THE MODEL AGAINST THE PAST (backtest). Calibration fits a couple of numbers; this module answers an
 * earlier question — "does the model resemble this business at all?". A log for a period gives the OBSERVED,
 * the model run over the same window gives the PREDICTED; each indicator gets a verdict, and the share of
 * matches comes at the end.
 *
 * Indicators (computed from the log by code, not by eye):
 *  - request lead time (first arrival → last completion): p50, p95 — overall and per class;
 *  - wait at a step (taken into work − arrived) and work (completed − taken), mean per step;
 *  - throughput: completed requests per week.
 * A match is |model − log| ≤ max(tolerance × |log|, ½ the width of the model's 95% CI) (tolerance 15% — a spread
 * below which the difference does not change a founder's decision; configurable). Requests not completed within
 * the window are excluded from lead time (otherwise the tail is understated) — their count is reported.
 * What the check does NOT prove: a match on the past does not guarantee a forecast of changes — only that the
 * model reproduces what has already happened.
 */
import { confidenceIntervalT, quantileUnsorted } from '@ops/analytic';
import { tr, type RunResult } from '@ops/core';
import type { LogRecord } from './import-log.js';
import type { SandboxNet } from './sandbox.js';
import { isSpanRecord } from './event-journal.js';

export interface BacktestRow {
  metric: string;
  /** fewer than MIN_OBS log observations — the row is shown but does not count towards the match score */
  lowN?: boolean;
  /** what it is — for a human */
  label: string;
  log: number;
  /** number of log observations the value is built on */
  n: number;
  model: number;
  lo: number;
  hi: number;
  /** (model / log − 1), % */
  diffPct: number;
  match: boolean;
}

export interface BacktestReport {
  rows: BacktestRow[];
  matched: number;
  total: number;
  /** share of matching indicators — "resembles / does not resemble" */
  score: number;
  verdict: 'похоже' | 'частично' | 'не похоже' | 'нечего сверять';
  /** requests not completed within the window — excluded from lead time */
  incompleteCases: number;
  notes: string[];
  tolPct: number;
}

interface CaseObs { id: string; t0: number; t1: number; cls?: string; complete: boolean }

/** Requests in the log: start, end, class, whether completed (all steps closed). */
export function casesOf(records: readonly LogRecord[]): CaseObs[] {
  const m = new Map<string, CaseObs>();
  records.forEach((r, i) => {
    const id = r.id ?? `#${i}`;
    const end = r.end ?? -Infinity;
    const c = m.get(id);
    if (c === undefined) m.set(id, { id, t0: r.arrival, t1: end, ...(r.cls !== undefined ? { cls: r.cls } : {}), complete: r.end !== undefined && !r.censored });
    else {
      c.t0 = Math.min(c.t0, r.arrival);
      c.t1 = Math.max(c.t1, end);
      if (c.cls === undefined && r.cls !== undefined) c.cls = r.cls;
      if (r.end === undefined || r.censored) c.complete = false;
    }
  });
  return [...m.values()];
}

const band = (xs: number[]) => {
  const v = xs.filter(Number.isFinite);
  if (v.length === 0) return { mean: NaN, lo: NaN, hi: NaN };
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  if (v.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(v);
  return { mean: m, lo: ci.lo, hi: ci.hi };
};

export const MIN_OBS = 20;
/** with fewer replications the model's 95% CI is too wide for the comparison */
export const MIN_REPS = 5;

/**
 * Compares the log with a model run over the same window. `unitSec` — seconds per model unit (hours — 3600).
 * The model must be run with the same set of steps (station ids = stage names in the log).
 */
export function backtest(net: SandboxNet, records: readonly LogRecord[], reps: readonly RunResult[], opts: { unitSec: number; windowLen: number; tolPct?: number }): BacktestReport {
  const tol = (opts.tolPct ?? 15) / 100;
  const u = opts.unitSec;
  const notes: string[] = [];
  const rows: BacktestRow[] = [];
  const push = (metric: string, label: string, log: number, n: number, modelXs: number[]) => {
    if (!Number.isFinite(log) || n === 0) return;
    const b = band(modelXs);
    if (!Number.isFinite(b.mean)) { notes.push(tr(`${label}: в модели нет этого показателя — не сравнивается`, `${label}: the model has no such measure; not compared`)); return; }
    // at R < 5 the t-interval is so wide (R = 2: ×12.7) that a "match" is almost guaranteed —
    // in that case only the tolerance counts
    const half = Number.isFinite(b.hi) && reps.length >= MIN_REPS ? (b.hi - b.lo) / 2 : 0;
    const match = Math.abs(b.mean - log) <= Math.max(tol * Math.abs(log), half);
    const lowN = n < MIN_OBS;
    rows.push({ metric, label, log, n, model: b.mean, lo: b.lo, hi: b.hi, diffPct: log !== 0 ? (b.mean / log - 1) * 100 : NaN, match, ...(lowN ? { lowN } : {}) });
    if (lowN) notes.push(tr(`${label}: в журнале всего ${n} наблюдений — показан, но в счёт «похоже» не идёт`, `${label}: the journal has only ${n} observations; shown, but not counted for "similar"`));
  };

  if (reps.length < MIN_REPS) notes.push(tr(`репликаций ${reps.length} < ${MIN_REPS}: ДИ модели не используется, совпадение — только по допуску ${opts.tolPct ?? 15}%`, `replications ${reps.length} < ${MIN_REPS}: the model CI is not used, a match is only by the ${opts.tolPct ?? 15}% tolerance`));
  // without a request id the steps of one request cannot be linked — lead time and throughput would be a lie
  const withId = records.some((r) => r.id !== undefined);
  if (!withId) notes.push(tr('в журнале нет номера заявки — время прохода и поток не сверяются (каждая строка выглядела бы заявкой)', 'the journal has no item number: lead time and flow are not checked (each row would look like an item)'));
  notes.push(tr('журнал начинается без прогрева и обрезан справа: при сильной загрузке его ожидание в начале и p95 могут быть занижены относительно модели', 'the journal starts without warm-up and is cut on the right: under heavy load its early wait and p95 may be understated against the model'));
  // 1. lead time: overall and per class (completed requests only)
  const cases = withId ? casesOf(records) : [];
  const done = cases.filter((c) => c.complete && Number.isFinite(c.t1));
  const incomplete = cases.length - done.length;
  if (incomplete > 0) notes.push(tr(`${incomplete} заявок не завершены в окне журнала — в время прохода не входят`, `${incomplete} items are not finished in the journal window; not part of the lead time`));
  const lead = (cs: CaseObs[]) => cs.map((c) => (c.t1 - c.t0) / u);
  const all = lead(done);
  push('leadP50', tr('время прохода, медиана', 'lead time, median'), quantileUnsorted(all, 0.5), all.length, reps.map((r) => r.leadP50));
  push('leadP95', tr('время прохода, p95', 'lead time, p95'), quantileUnsorted(all, 0.95), all.length, reps.map((r) => r.leadP95));
  const classes = [...new Set(done.map((c) => c.cls).filter((x): x is string => x !== undefined))];
  for (const k of classes) {
    const xs = lead(done.filter((c) => c.cls === k));
    const modelK = reps.map((r) => r.leadByClass?.find((c) => c.id === k)?.p95 ?? NaN);
    push(`${k}.leadP95`, tr(`время прохода класса «${k}», p95`, `lead time of class "${k}", p95`), quantileUnsorted(xs, 0.95), xs.length, modelK);
  }

  // 2. steps: wait and work
  const ids = new Set(net.stations.map((s) => s.id));
  const steps = [...new Set(records.map((r) => r.node))];
  const spanSteps: string[] = [];
  for (const s of steps) {
    if (!ids.has(s)) { notes.push(tr(`этап «${s}» есть в журнале, но нет на схеме — не сравнивается`, `stage "${s}" is in the journal but not in the scheme; not compared`)); continue; }
    const all0 = records.filter((r) => r.node === s && r.start !== undefined);
    // milestone visits (ops import --spans): the log has no wait/work split, only the time between marks — compared
    // with the model's time on the step (wait + work), never as "work"
    const spans = all0.filter(isSpanRecord);
    if (spans.length > 0) {
      const xs = spans.filter((r) => r.end !== undefined).map((r) => (r.end! - r.arrival) / u);
      const st = net.stations.find((x) => x.id === s)!;
      push(`${s}.span`, tr(`время между отметками на шаге «${s}» (ожидание + работа), среднее`, `time between timestamps at step "${s}" (wait + work), mean`), xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN, xs.length,
        reps.map((r) => (r.stations.find((x) => x.id === s)?.Wq ?? NaN) + st.serviceMean));
      spanSteps.push(s);
    }
    const rs = all0.filter((r) => !isSpanRecord(r));
    if (rs.length === 0) continue;
    const waits = rs.map((r) => (r.start! - r.arrival) / u).filter((x) => x >= 0);
    push(`${s}.wq`, tr(`ожидание на шаге «${s}», среднее`, `wait at step "${s}", mean`), waits.length > 0 ? waits.reduce((a, b) => a + b, 0) / waits.length : NaN, waits.length,
      reps.map((r) => r.stations.find((x) => x.id === s)?.Wq ?? NaN));
    const work = rs.filter((r) => r.end !== undefined).map((r) => (r.end! - r.start!) / u);
    const st = net.stations.find((x) => x.id === s)!;
    // in the model "work" is a parameter; with pool people (speed, multitasking) or a class-specific time the
    // actual work differs — the comparison is conditional
    if (st.staffedBy === 'pool' || (net.source.classes ?? []).some((c) => c.serviceMean !== undefined)) {
      notes.push(tr(`работа на шаге «${s}»: у модели это заданный параметр, а шаг ведут люди пула или у класса своё время — сверка условна`, `work at step "${s}": in the model it is a set parameter, while pool people run the step or a class has its own time; the check is conditional`));
    }
    // work time in the model is a configured parameter (the same in every replication): no CI, compared by tolerance
    push(`${s}.service`, tr(`работа на шаге «${s}», среднее`, `work at step "${s}", mean`), work.length > 0 ? work.reduce((a, b) => a + b, 0) / work.length : NaN, work.length, reps.map(() => st.serviceMean));
  }

  if (spanSteps.length > 0) notes.push(tr(`журнал отметок (--spans) на шагах ${spanSteps.map((x) => `«${x}»`).join(', ')}: ожидание и работа порознь не видны — сверено время между отметками против ожидания + работы модели`, `timestamp journal (--spans) at steps ${spanSteps.map((x) => `"${x}"`).join(', ')}: wait and work are not seen apart; the time between timestamps is checked against the model wait + work`));

  // 3. throughput: completed requests per week
  const span = (Math.max(...records.map((r) => r.end ?? r.arrival)) - Math.min(...records.map((r) => r.arrival))) / u;
  const perWeekUnits = 168 * 3600 / u;
  if (span > 0 && withId) push('throughput', tr('завершённых заявок в неделю', 'finished items per week'), done.length / span * perWeekUnits, done.length, reps.map((r) => r.throughput * perWeekUnits));

  const counted = rows.filter((r) => !r.lowN);
  const matched = counted.filter((r) => r.match).length;
  const score = counted.length > 0 ? matched / counted.length : NaN;
  // an empty score is not "does not resemble" but "nothing to compare"
  const verdict = counted.length === 0 ? 'нечего сверять' : score >= 0.8 ? 'похоже' : score >= 0.5 ? 'частично' : 'не похоже';
  return { rows, matched, total: counted.length, score, verdict, incompleteCases: incomplete, notes, tolPct: tol * 100 };
}

/**
 * The MODEL's event log (`telemetry.eventLog`) → log records in the parser's format (seconds).
 * A reference for backtesting and for drafting a schema: a log with a known truth.
 */
export function modelLogRecords(rep: RunResult, unitSec: number): LogRecord[] {
  return (rep.eventLog ?? []).map((e) => ({
    id: String(e.id), node: e.node, ...(e.cls !== undefined ? { cls: e.cls } : {}),
    arrival: e.arrival * unitSec, start: e.start * unitSec, end: e.end * unitSec,
    service: (e.end - e.start) * unitSec, lead: (e.end - e.arrival) * unitSec, censored: false,
  }));
}

/** header of the "visit not finished by the end of the window" column (the log parser does not bind it — shows it as is) */
export const OPEN_AT_END_COLUMN = 'незаконченный к концу окна';

/**
 * Model log → CSV in the format the log parser reads (times as numbers in model units).
 * `full` additionally writes the pool executor (`by`) and visits NOT finished by the end of the window
 * (`eventLogOpen`): their "completed" is empty (and "taken into work" too, if not started) — the parser reads
 * them as right-censored. Without `full` the format is bit-for-bit the previous one (backtest and parser
 * references depend on it).
 */
export function modelLogCsv(rep: RunResult, opts: { full?: boolean } = {}): string {
  if (opts.full !== true) {
    const rows = ['заявка,класс,этап,поступление,взято в работу,завершено'];
    for (const e of rep.eventLog ?? []) rows.push(`${e.id},${e.cls ?? ''},${e.node},${e.arrival},${e.start},${e.end}`);
    return rows.join('\n') + '\n';
  }
  const rows = [`заявка,класс,этап,исполнитель,поступление,взято в работу,завершено,${OPEN_AT_END_COLUMN}`];
  for (const e of rep.eventLog ?? []) rows.push(`${e.id},${e.cls ?? ''},${e.node},${e.by ?? ''},${e.arrival},${e.start},${e.end},`);
  for (const e of rep.eventLogOpen ?? []) rows.push(`${e.id},${e.cls ?? ''},${e.node},${e.by ?? ''},${e.arrival},${e.start ?? ''},,да`);
  return rows.join('\n') + '\n';
}

/** header of the replication number column in the all-replications log */
export const REP_COLUMN = 'повтор';

/**
 * Model log of ALL replications of a run — the `modelLogCsv(…, { full: true })` rows of each replication, with the
 * replication number (from 1) as the first column. Request ids are per replication (each starts from zero) — a
 * request is identified by the pair (replication, request). For parsing (`ops log` / `ops backtest`) use the log
 * of a single replication: replications run in parallel, not one after another, and gluing them into one log
 * would make the flow R times denser.
 */
export function modelLogCsvReps(reps: readonly RunResult[]): string {
  const rows: string[] = [];
  reps.forEach((rep, k) => {
    const lines = modelLogCsv(rep, { full: true }).split('\n').filter((l) => l !== '');
    if (k === 0) rows.push(`${REP_COLUMN},${lines[0]!}`);
    for (const l of lines.slice(1)) rows.push(`${k + 1},${l}`);
  });
  return rows.join('\n') + '\n';
}
