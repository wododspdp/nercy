/**
 * Import settings.
 *
 * `duplicateConflictMax` — the share of ids with DIFFERENT records relative to the number of records of that kind in
 * the input; above it the export is considered broken and refused as a whole. Up to the threshold: identical records
 * under one id are collapsed, different ones — all versions of the id are dropped.
 */
export const IMPORT_CONFIG = {
  duplicateConflictMax: 0.01,
} as const;

/** Canonical JSON: object key order does not matter (identical records give equal strings). */
export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(x) ?? 'undefined';
}

/**
 * Duplicate ids: indices of the records to keep, plus the collapsed and the conflicting ids. A record without a
 * string id is not a duplicate (parsing catches that defect). Order is by first occurrence. The threshold is applied
 * outside (`overThreshold`).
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

/** More conflicts than the threshold — the export is broken (strict comparison). */
export function overThreshold(conflicts: number, records: number, max: number = IMPORT_CONFIG.duplicateConflictMax): boolean {
  return records > 0 && conflicts / records > max;
}
