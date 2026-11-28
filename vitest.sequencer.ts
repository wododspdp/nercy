import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BaseSequencer, type WorkspaceSpec } from 'vitest/node';

/**
 * ORDER of files in the common run — the longest first.
 *
 * Why. Vitest 2.1.9 does NOT read its own timing cache: `ResultsCache.readFromCache` takes `results.json` only if
 * the minor version is ≥ 30 (`Number('2.1.9'.split('.')[1]) >= 30` → false), and sorts files by SIZE (larger —
 * earlier). Heavy locks in small files (`compare-auto-bank.test.ts`, 10 lines, ~7 min) started LAST and held the
 * tail: in one measurement the bank started at second 1066 of 1484.
 *
 * Now: heavy locks without a known time (`HEAVY_FIRST`) go first; then files with a known time (`results.json` of
 * the same cache) in descending order; the remaining files without a time go last (in their original order).
 * ⚠ vitest 2.1.9 OVERWRITES `results.json` with the files of the last run only (it does not read the cache, so
 * there is nothing to merge with): after a partial run the other files have "no time". That is why "no time" ≠
 * "first" — otherwise 470 light files would line up before the heavy ones (measured: after running the locks alone
 * the bank started at the tail).
 * The order only changes the worker queue: the set of files and the checks stay the same.
 */
export const HEAVY_FIRST = /(?:^|[\\/])(?:template-lock\.[^\\/]+|precision-lock)\.test\.ts$/;

/** Queue rank of a file: larger — earlier. `known` is the time from the cache (ms), if any. */
export function orderRank(key: string, known: number | undefined): number {
  if (known !== undefined) return known;
  return HEAVY_FIRST.test(key) ? Number.MAX_VALUE : 0;
}

/** Stable sort of `items` by rank (descending); equal ranks keep their original order. */
export function orderByCost<T>(items: readonly T[], key: (t: T) => string, durations: ReadonlyMap<string, number>): T[] {
  return items
    .map((t, i) => ({ t, i, r: orderRank(key(t), durations.get(key(t))) }))
    .sort((a, b) => (b.r - a.r) || (a.i - b.i))
    .map((x) => x.t);
}

/** vitest cache `results.json` → file time by the key `project:path` (as vitest writes it). Missing/broken — empty. */
export function readDurations(path: string | null): Map<string, number> {
  const out = new Map<string, number>();
  if (path === null) return out;
  try {
    const j = JSON.parse(readFileSync(path, 'utf-8')) as { results?: Array<[string, { duration?: number }]> };
    for (const [k, v] of j.results ?? []) if (typeof v?.duration === 'number' && Number.isFinite(v.duration)) out.set(k, v.duration);
  } catch { /* no cache — first run: heavy files by HEAVY_FIRST, the rest by size */ }
  return out;
}

export class CostFirstSequencer extends BaseSequencer {
  override async sort(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const base = await super.sort(files);
    const ctx = this.ctx as unknown as { cache?: { results?: { getCachePath?: () => string | null } }; config: { root: string } };
    const path = ctx.cache?.results?.getCachePath?.() ?? join(ctx.config.root, 'node_modules/.vite/vitest/results.json');
    const durations = readDurations(path);
    const root = ctx.config.root.replace(/\\/g, '/').replace(/\/$/, '');
    const keyOf = (s: WorkspaceSpec): string => {
      const spec = s as unknown as { project: { name?: string }; moduleId: string };
      const rel = spec.moduleId.replace(/\\/g, '/').slice(root.length + 1);
      return `${spec.project.name ?? ''}:${rel}`;
    };
    return orderByCost(base, keyOf, durations);
  }
}
