/**
 * Case kinds — "80 % + other".
 *
 * From per-kind counts (a log, a CRM export) the most frequent kinds are taken
 * while they cover the `coverage` share of the flow; the tail is merged into
 * "other" — with an explicit list of what it contains (kinds must not be lost
 * silently). The order is deterministic: by volume, ties by name.
 *
 * "Kind × station" time in the DES: `caseKindClasses` below turns kinds into core classes
 * with ONE priority (a shared queue by arrival) and `serviceAt`.
 */
import type { ClassCfg, Dist } from '@ops/core';

export const OTHER_KIND = 'прочее';

export interface CaseKind {
  id: string;
  count: number;
  /** share of the flow, 0..1 */
  share: number;
}

export interface CaseKindSplit {
  kinds: CaseKind[];
  /** the tail; undefined — there is no tail */
  other?: CaseKind & { members: string[] };
  total: number;
  /** kinds with zero cases — not a kind, but still named (they do not vanish silently) */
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
  // take kinds while the coverage is NOT yet reached (the kind that reaches it is taken too)
  while (i < sorted.length && acc / total < coverage) {
    const [id, n] = sorted[i]!;
    kinds.push({ id, count: n, share: n / total });
    acc += n;
    i++;
  }
  const tail = sorted.slice(i);
  if (tail.length === 0) return { kinds, total, zero };
  // a tail of ONE kind is not "other" but a kind with its own name
  if (tail.length === 1) {
    const [id, n] = tail[0]!;
    return { kinds: [...kinds, { id, count: n, share: n / total }], total, zero };
  }
  const n = tail.reduce((s, [, c]) => s + c, 0);
  return { kinds, other: { id: OTHER_KIND, count: n, share: n / total, members: tail.map(([k]) => k) }, total, zero };
}

/**
 * Kinds → DES request classes (`ClassCfg`). All kinds share ONE priority: a kind differs by
 * its time at stations, not by importance, so the kinds share one queue ordered by arrival
 * time, with no overtaking and no preemption (core: equal priority = a shared FIFO queue).
 *
 * A kind's share = its count (the core normalises the sum). "Other" is a separate kind with its
 * own time (key `OTHER_KIND`). `times[kind][station]` is the "kind × station" time (`serviceAt`);
 * a station missing from a kind's record uses its own time.
 *
 * A time for a kind that is NOT in the split (a typo, or the kind went into "other") is a loud
 * refusal: silently such a kind would get the station's time, and the number would look plausible.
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
    // a record is a non-empty object "station → time"; null, a number or an array is a loud refusal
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
