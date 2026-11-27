/**
 * U3-П5 (Б-50): срез журнала, записанный в сети, и проверка утечки «строил и сверял на одном».
 *
 * discover/log --holdout пишут в сеть `logSplit` (доля, момент среза абсолютно, вид меток). backtest по сети со срезом:
 *  - без --holdout — сверяет ТОЛЬКО заявки, начавшиеся не раньше среза сети (срез берётся из сети, а не угадывается долей);
 *  - с --holdout — если его отложенная часть начинается раньше среза сети, часть заявок сверки — те, по которым строилась
 *    схема: отказ с причиной (утечка), а не тихое «похоже»;
 *  - журнал другого вида меток (ISO против чисел) — срез не сравнить: сказано, сверка как прежде.
 * Заявка относится к части по ПЕРВОМУ поступлению (как `splitLogByTime`): номер, без номера — строка.
 */
import type { LogRecord } from './import-log.js';
import type { LogSplit } from './holdout.js';
import type { SandboxLogSplit } from './sandbox.js';

/** Срез для записи в сеть. `originSec` — сдвиг меток разбора (ISO: эпоха), `label` — срез словами. */
export function splitMark(sp: LogSplit, iso: boolean, originSec: number, label: string, unit?: string): SandboxLogSplit {
  // ревью: без округления — заявка в пределах миллисекунды от среза не должна давать ложную «утечку»
  return { holdout: sp.holdout, cut: originSec + sp.cut, iso, ...(!iso ? { unit: unit ?? 'sec' } : {}), trainCases: sp.trainCases, testCases: sp.testCases, label };
}

const caseKey = (r: LogRecord, i: number): string => (r.id !== undefined ? `id:${r.id}` : `#${i}`);

/** Первое поступление каждой заявки, абсолютно (секунды). */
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
 * Что делать backtest с журналом при срезе в сети. `testRecords` — сверяемые записи после своего --holdout (или весь
 * журнал без флага), `all` — весь журнал (для отбора по срезу сети), `holdout` — доля флага (undefined — флага нет).
 */
export function guardSplit(s: SandboxLogSplit | undefined, all: readonly LogRecord[], testRecords: readonly LogRecord[], o: { iso: boolean; originSec: number; holdout?: number; unit?: string }): SplitGuard {
  if (s === undefined) return { kind: 'none' };
  if (s.iso !== o.iso) return { kind: 'mismatch', note: `в сети записан срез журнала (${s.label}, доля ${s.holdout}), но метки этого журнала ${o.iso ? 'ISO' : 'числовые'}, а у журнала постройки — ${s.iso ? 'ISO' : 'числовые'}: срез не сравнить, утечка не проверена` };
  // ревью: числовой журнал в другой единице (--unit) — моменты не сравнимы; сравнить молча — принять обучающие заявки за отложенные
  if (!o.iso && (s.unit ?? 'sec') !== (o.unit ?? 'sec')) return { kind: 'unit', error: `срез сети записан для числового журнала в единице «${s.unit ?? 'sec'}», а журнал сверки прочитан в «${o.unit ?? 'sec'}» — моменты не сравнимы; укажите --unit ${s.unit ?? 'sec'}` };
  if (o.holdout === undefined) {
    const t0 = firstArrival(all, o.originSec);
    const keep: LogRecord[] = []; const kept = new Set<string>(); const dropped = new Set<string>();
    all.forEach((r, i) => { const k = caseKey(r, i); if (t0.get(k)! >= s.cut) { keep.push(r); kept.add(k); } else dropped.add(k); });
    return {
      kind: 'net-cut', records: keep, cases: kept.size, trainCases: dropped.size,
      note: `сверка — по срезу, записанному в сети (${s.label}, доля ${s.holdout}): ${kept.size} заявок не раньше среза; ${dropped.size} ранних не сверяются — по ним (или до них) строилась схема`,
    };
  }
  const t0 = firstArrival(testRecords, o.originSec);
  let overlap = 0;
  for (const t of t0.values()) if (t < s.cut) overlap++;
  if (overlap > 0) {
    return {
      kind: 'leak', overlap, cases: t0.size,
      error: `утечка: ${overlap} из ${t0.size} заявок сверки (--holdout ${o.holdout}) начались раньше среза, записанного в сети (${s.label}, доля ${s.holdout}), — по ним строилась схема, совпадение ничего не доказало бы; `
        + `сверьте с --holdout ${s.holdout} или без --holdout (срез возьмётся из сети)`,
    };
  }
  return { kind: 'ok', note: `срез сети (${s.label}, доля ${s.holdout}) проверен: ни одна заявка сверки не из обучающей части` };
}
