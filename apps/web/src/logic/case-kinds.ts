/**
 * Фаза 6 (§3в.3 плана): виды случаев — «80 % + прочее».
 *
 * Из счётчиков по видам (лог, выгрузка CRM) берутся самые массовые виды, пока
 * они покрывают долю `coverage` потока; хвост сливается в «прочее» — с явным
 * списком того, что в нём лежит (молча терять виды нельзя). Порядок детерминирован:
 * по объёму, при равенстве — по имени.
 *
 * Время «вид × станция» в DES — В5: `caseKindClasses` ниже превращает виды в классы ядра
 * с ОДНИМ приоритетом (общая очередь по приходу) и `serviceAt`.
 */
import type { ClassCfg, Dist } from '@ops/core';

export const OTHER_KIND = 'прочее';

export interface CaseKind {
  id: string;
  count: number;
  /** доля потока, 0..1 */
  share: number;
}

export interface CaseKindSplit {
  kinds: CaseKind[];
  /** хвост; undefined — хвоста нет */
  other?: CaseKind & { members: string[] };
  total: number;
  /** виды с нулём случаев — не вид, но названы (ревью Ф6: молча не пропадают) */
  zero: string[];
}

export function splitCaseKinds(counts: Record<string, number>, coverage = 0.8): CaseKindSplit {
  if (!(coverage > 0 && coverage <= 1)) throw new Error(`виды случаев: покрытие ${coverage} — нужно (0; 1]`);
  const rows = Object.entries(counts);
  for (const [k, n] of rows) {
    if (!(Number.isFinite(n) && n >= 0)) throw new Error(`виды случаев: у «${k}» число ${String(n)} — нужно ≥ 0`);
    if (k === OTHER_KIND) throw new Error(`виды случаев: имя «${OTHER_KIND}» занято под хвост — переименуй вид`);
  }
  const total = rows.reduce((s, [, n]) => s + n, 0);
  const zero = rows.filter(([, n]) => n === 0).map(([k]) => k).sort();
  if (total === 0) return { kinds: [], total: 0, zero };
  const sorted = rows
    .filter(([, n]) => n > 0)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const kinds: CaseKind[] = [];
  let acc = 0;
  let i = 0;
  // берём виды, пока покрытие НЕ достигнуто (вид, который его достигает, тоже берётся)
  while (i < sorted.length && acc / total < coverage) {
    const [id, n] = sorted[i]!;
    kinds.push({ id, count: n, share: n / total });
    acc += n;
    i++;
  }
  const tail = sorted.slice(i);
  if (tail.length === 0) return { kinds, total, zero };
  // хвост из ОДНОГО вида — это не «прочее», а вид со своим именем
  if (tail.length === 1) {
    const [id, n] = tail[0]!;
    return { kinds: [...kinds, { id, count: n, share: n / total }], total, zero };
  }
  const n = tail.reduce((s, [, c]) => s + c, 0);
  return { kinds, other: { id: OTHER_KIND, count: n, share: n / total, members: tail.map(([k]) => k) }, total, zero };
}

/**
 * В5: виды → классы заявок DES (`ClassCfg`). Все виды — ОДИН приоритет: вид отличается
 * временем на станциях, а не важностью, поэтому очередь у видов общая, по времени прихода,
 * без обгонов и вытеснения (ядро: равный приоритет = общая очередь FIFO).
 *
 * Доля вида = его счётчик (ядро нормирует сумму). «Прочее» — отдельный вид со своим временем
 * (ключ `OTHER_KIND`). `times[вид][станция]` — время «вид × станция» (`serviceAt`); станция,
 * которой нет в записи вида, работает своим временем.
 *
 * Время у вида, которого в разбиении НЕТ (опечатка или вид ушёл в «прочее»), — громкий
 * отказ: молча такой вид получил бы время станции, а число выглядело бы правдоподобно.
 */
export function caseKindClasses(
  split: CaseKindSplit,
  times: Record<string, Record<string, Dist>> = {},
  priority = 0,
): ClassCfg[] {
  if (!Number.isFinite(priority)) throw new Error(`виды случаев: приоритет ${String(priority)} — нужно конечное число`);
  const all: CaseKind[] = [...split.kinds, ...(split.other !== undefined ? [split.other] : [])];
  const ids = new Set(all.map((k) => k.id));
  for (const k of Object.keys(times)) {
    const rec: unknown = times[k];
    // ревью В5 (MED-2): запись — непустой объект «станция → время»; null, число, массив — громкий отказ
    if (typeof rec !== 'object' || rec === null || Array.isArray(rec) || Object.keys(rec).length === 0) {
      throw new Error(`виды случаев: время для «${k}» — нужен объект «станция → распределение», получено ${Array.isArray(rec) ? 'массив' : JSON.stringify(rec)}`);
    }
    if (ids.has(k)) continue;
    const inOther = split.other?.members.includes(k) === true;
    const isZero = split.zero.includes(k);
    throw new Error(
      `виды случаев: время задано для «${k}», а такого вида в разбиении нет`
      + (inOther ? ` — он слит в «${OTHER_KIND}», время задают ему` : '')
      + (isZero ? ' — у этого вида ноль случаев, в поток он не попадает' : ''),
    );
  }
  return all.map((k) => ({
    id: k.id,
    share: k.count,
    priority,
    ...(Object.hasOwn(times, k.id) ? { serviceAt: { ...times[k.id]! } } : {}),
  }));
}
