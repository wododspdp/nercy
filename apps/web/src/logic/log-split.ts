/**
 * The log split recorded in the network, and the check for the leak "built and validated on the same data".
 *
 * discover/log --holdout write `logSplit` into the network (the share, the absolute cut moment, the timestamp kind).
 * backtest on a network with a split:
 *  - without --holdout — validates ONLY the jobs that started no earlier than the network's cut (the cut is taken from
 *    the network, not guessed from a share);
 *  - with --holdout — if its hold-out part starts earlier than the network's cut, some of the validation jobs are the
 *    ones the scheme was built from: a refusal with a reason (a leak), not a silent "looks similar";
 *  - a log with another timestamp kind (ISO versus numbers) — the cut cannot be compared: this is reported and validation
 *    runs as before.
 * A job belongs to a part by its FIRST arrival (as in `splitLogByTime`): by id, or without an id — by row.
 */
import type { LogRecord } from './import-log.js';
import type { LogSplit } from './holdout.js';
import type { SandboxLogSplit } from './sandbox.js';
import { tr, trp, type TextPair } from '@ops/core';
/** start of the note «the check uses the split recorded in the network»: ops backtest recognises it in both languages */
export const NET_SPLIT_NOTE: TextPair = ['сверка — по срезу, записанному в сети', 'the check uses the split recorded in the network'];

/** The split to write into the network. `originSec` — the timestamp shift from parsing (ISO: the epoch), `label` — the cut in words. */
export function splitMark(sp: LogSplit, iso: boolean, originSec: number, label: string, unit?: string): SandboxLogSplit {
  // no rounding — a job within a millisecond of the cut must not produce a false "leak"
  return { holdout: sp.holdout, cut: originSec + sp.cut, iso, ...(!iso ? { unit: unit ?? 'sec' } : {}), trainCases: sp.trainCases, testCases: sp.testCases, label };
}

const caseKey = (r: LogRecord, i: number): string => (r.id !== undefined ? `id:${r.id}` : `#${i}`);

/** First arrival of every job, absolute (seconds). */
function firstArrival(records: readonly LogRecord[], originSec: number): Map<string, number> {
  const t0 = new Map<string, number>();
  records.forEach((r, i) => { const k = caseKey(r, i); const v = t0.get(k); const t = originSec + r.arrival; if (v === undefined || t < v) t0.set(k, t); });
  return t0;
}

export type SplitGuard =
  | { kind: 'none' }
  | { kind: 'mismatch'; note: string }
  | { kind: 'net-cut'; records: LogRecord[]; cases: number; trainCases: number; note: string }
  | { kind: 'ok'; note: string }
  | { kind: 'leak'; error: string; overlap: number; cases: number }
  | { kind: 'unit'; error: string };

/**
 * What backtest should do with a log when the network has a split. `testRecords` — the records to validate after the
 * command's own --holdout (or the whole log without the flag), `all` — the whole log (for selection by the network's cut),
 * `holdout` — the share from the flag (undefined — no flag).
 */
export function guardSplit(s: SandboxLogSplit | undefined, all: readonly LogRecord[], testRecords: readonly LogRecord[], o: { iso: boolean; originSec: number; holdout?: number; unit?: string }): SplitGuard {
  if (s === undefined) return { kind: 'none' };
  if (s.iso !== o.iso) return { kind: 'mismatch', note: tr(`в сети записан срез журнала (${s.label}, доля ${s.holdout}), но метки этого журнала ${o.iso ? 'ISO' : 'числовые'}, а у журнала постройки — ${s.iso ? 'ISO' : 'числовые'}: срез не сравнить, утечка не проверена`, `the network records a journal split (${s.label}, share ${s.holdout}), but this journal has ${o.iso ? 'ISO' : 'numeric'} timestamps and the build journal has ${s.iso ? 'ISO' : 'numeric'}: the split cannot be compared, a leak is not checked`) };
  // a numeric log in another unit (--unit) — the moments are not comparable; comparing silently would take training jobs for hold-out ones
  if (!o.iso && (s.unit ?? 'sec') !== (o.unit ?? 'sec')) return { kind: 'unit', error: tr(`срез сети записан для числового журнала в единице «${s.unit ?? 'sec'}», а журнал сверки прочитан в «${o.unit ?? 'sec'}» — моменты не сравнимы; укажите --unit ${s.unit ?? 'sec'}`, `the network split is recorded for a numeric journal in the unit "${s.unit ?? 'sec'}", and the check journal is read in "${o.unit ?? 'sec'}": the moments are not comparable; give --unit ${s.unit ?? 'sec'}`) };
  if (o.holdout === undefined) {
    const t0 = firstArrival(all, o.originSec);
    const keep: LogRecord[] = []; const kept = new Set<string>(); const dropped = new Set<string>();
    all.forEach((r, i) => { const k = caseKey(r, i); if (t0.get(k)! >= s.cut) { keep.push(r); kept.add(k); } else dropped.add(k); });
    return {
      kind: 'net-cut', records: keep, cases: kept.size, trainCases: dropped.size,
      note: `${trp(NET_SPLIT_NOTE)}${tr(` (${s.label}, доля ${s.holdout}): ${kept.size} заявок не раньше среза; ${dropped.size} ранних не сверяются — по ним (или до них) строилась схема`, ` (${s.label}, share ${s.holdout}): ${kept.size} items not before the split; ${dropped.size} earlier ones are not checked: the scheme was built on them (or before them)`)}`,
    };
  }
  const t0 = firstArrival(testRecords, o.originSec);
  let overlap = 0;
  for (const t of t0.values()) if (t < s.cut) overlap++;
  if (overlap > 0) {
    return {
      kind: 'leak', overlap, cases: t0.size,
      error: tr(`утечка: ${overlap} из ${t0.size} заявок сверки (--holdout ${o.holdout}) начались раньше среза, записанного в сети (${s.label}, доля ${s.holdout}), — по ним строилась схема, совпадение ничего не доказало бы; `
        + `сверьте с --holdout ${s.holdout} или без --holdout (срез возьмётся из сети)`,
        `leak: ${overlap} of ${t0.size} check items (--holdout ${o.holdout}) started before the split recorded in the network (${s.label}, share ${s.holdout}); the scheme was built on them, a match would prove nothing; `
        + `check with --holdout ${s.holdout} or without --holdout (the split is taken from the network)`),
    };
  }
  return { kind: 'ok', note: tr(`срез сети (${s.label}, доля ${s.holdout}) проверен: ни одна заявка сверки не из обучающей части`, `the network split (${s.label}, share ${s.holdout}) is checked: no check item is from the training part`) };
}
