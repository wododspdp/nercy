/**
 * Настройки импорта (решение владельца 01.10, docs/plans/rationale-owner-answers-1001.md).
 *
 * `duplicateConflictMax` — доля id с РАЗНЫМИ записями от числа записей этого вида во входе; больше — выгрузка битая,
 * отказ целиком. До порога: одинаковые записи под одним id схлопываются, разные — отбрасываются все версии id.
 */
export const IMPORT_CONFIG = {
  duplicateConflictMax: 0.01,
} as const;

/** Канонический JSON: порядок ключей объекта не важен (одинаковые записи — равные строки). */
export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(x) ?? 'undefined';
}

/**
 * Дубли id: индексы записей, которые оставить, схлопнутые и конфликтующие id. Запись без строкового id — не дубль
 * (её дефект ловит разбор). Порядок — первое вхождение. Порог — снаружи (`overThreshold`).
 */
export function dedupeById<T>(list: readonly T[], idOf: (x: T) => string | undefined): {
  keep: Set<number>; collapsed: string[]; conflicts: string[];
} {
  const groups = new Map<string, number[]>();
  list.forEach((x, i) => {
    const id = idOf(x);
    if (id === undefined) return;
    const g = groups.get(id);
    if (g === undefined) groups.set(id, [i]); else g.push(i);
  });
  const keep = new Set<number>(list.map((_, i) => i));
  const collapsed: string[] = [];
  const conflicts: string[] = [];
  for (const [id, idx] of groups) {
    if (idx.length < 2) continue;
    const first = canonicalJson(list[idx[0]!]);
    const same = idx.every((i) => canonicalJson(list[i]) === first);
    if (same) {
      collapsed.push(id);
      for (const i of idx.slice(1)) keep.delete(i);
    } else {
      conflicts.push(id);
      for (const i of idx) keep.delete(i);
    }
  }
  return { keep, collapsed, conflicts };
}

/** Конфликтов больше порога — выгрузка битая (сравнение строгое). */
export function overThreshold(conflicts: number, records: number, max: number = IMPORT_CONFIG.duplicateConflictMax): boolean {
  return records > 0 && conflicts / records > max;
}
