/**
 * TIME-BASED HOLD-OUT SPLIT OF A LOG. In the CSV path the model used to be built and checked on the same log —
 * "model = history" then proves nothing (the model repeats what it was assembled from). Here the log is cut into a
 * TRAINING part (the model numbers come from it) and a HOLD-OUT part (used for reconciliation only).
 *
 * Rule (the default):
 *  - cut `cut = from + (1 − share)·(to − from)`, where from is the first arrival in the log and to is the last
 *    event (a completion, or an arrival if there is none);
 *  - a job goes entirely to the part containing its FIRST arrival: started before the cut — training, even if it
 *    finished after. So one job cannot land in both parts — by construction, not by a check;
 *  - a row without a job id is its own job (the key is the row number), same rule.
 * The cut is computed over the WHOLE log, so the same share in `discover/log` and `backtest` gives the same split
 * (different shares give no such guarantee).
 */
import type { LogRecord } from './import-log.js';

export const HOLDOUT_DEFAULT = 0.25;
export const HOLDOUT_MIN = 0.05;
export const HOLDOUT_MAX = 0.5;

export interface LogSplit {
  holdout: number;
  /** cut moment (in the log's timestamp units — seconds) */
  cut: number;
  from: number;
  to: number;
  train: LogRecord[];
  test: LogRecord[];
  trainCases: number;
  testCases: number;
  /** training jobs that finished after the cut (they occupy servers at the start of the hold-out part but are not visible in it) */
  straddling: number;
}

/** Job key: the id from the log, or the row number without one (like `casesOf` in the backtest). */
const caseKey = (r: LogRecord, i: number): string => (r.id !== undefined ? `id:${r.id}` : `#${i}`);

export function holdoutProblem(h: number): string | null {
  if (!Number.isFinite(h)) return `доля отложенной части — не число: ${h}`;
  if (h < HOLDOUT_MIN || h > HOLDOUT_MAX) return `доля отложенной части ${h} вне ${HOLDOUT_MIN}…${HOLDOUT_MAX} (обычно ${HOLDOUT_DEFAULT} — последняя четверть по времени)`;
  return null;
}

export function splitLogByTime(records: readonly LogRecord[], holdout: number = HOLDOUT_DEFAULT): LogSplit {
  const bad = holdoutProblem(holdout);
  if (bad !== null) throw new Error(bad);
  if (records.length === 0) throw new Error('журнал пуст — делить нечего');
  let from = Infinity; let to = -Infinity;
  for (const r of records) {
    from = Math.min(from, r.arrival);
    to = Math.max(to, r.end ?? r.arrival, r.arrival);
  }
  if (!(to > from)) throw new Error('у журнала нулевая длина по времени — по времени не разделить');
  const cut = from + (1 - holdout) * (to - from);
  // first arrival of every job
  const t0 = new Map<string, number>();
  records.forEach((r, i) => { const k = caseKey(r, i); const v = t0.get(k); if (v === undefined || r.arrival < v) t0.set(k, r.arrival); });
  const train: LogRecord[] = []; const test: LogRecord[] = [];
  const trainKeys = new Set<string>(); const testKeys = new Set<string>();
  const lastEnd = new Map<string, number>();
  records.forEach((r, i) => {
    const k = caseKey(r, i);
    if (t0.get(k)! < cut) { train.push(r); trainKeys.add(k); lastEnd.set(k, Math.max(lastEnd.get(k) ?? -Infinity, r.end ?? r.arrival)); }
    else { test.push(r); testKeys.add(k); }
  });
  // the training part is never empty: the earliest job is always before the cut (cut > from)
  if (test.length === 0) throw new Error(`после среза одна из частей пуста (обучающая ${trainKeys.size}, отложенная 0 заявок) — все заявки начались до среза: журнал слишком короткий или это одна долгая заявка`);
  let straddling = 0;
  for (const e of lastEnd.values()) if (e > cut) straddling++;
  return { holdout, cut, from, to, train, test, trainCases: trainKeys.size, testCases: testKeys.size, straddling };
}

/** The cut in words for the report: an ISO timestamp (parsed timestamps are seconds from `originSec`) or a number of seconds. */
export function cutLabel(s: LogSplit, iso: boolean, originSec = 0): string {
  return iso ? new Date(Math.round((originSec + s.cut) * 1000)).toISOString() : `${+s.cut.toPrecision(10)} с`;
}
