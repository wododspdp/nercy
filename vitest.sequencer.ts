import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BaseSequencer, type WorkspaceSpec } from 'vitest/node';

/**
 * Б-332 (w3-speed 24.11): ПОРЯДОК файлов общего прогона — самые долгие первыми.
 *
 * 🔴 Что было. Vitest 2.1.9 НЕ читает свой кэш времён: `ResultsCache.readFromCache` берёт `results.json`, только если
 * минорная версия ≥ 30 (`Number('2.1.9'.split('.')[1]) >= 30` → ложь), — и сортирует файлы по РАЗМЕРУ (больше —
 * раньше). Тяжёлые замки в маленьких файлах (`compare-auto-bank.test.ts`, 10 строк, ~7 мин) стартовали ПОСЛЕДНИМИ
 * и держали хвост: замер 24.11 — банк начинался на 1066-й секунде из 1484.
 *
 * Теперь: тяжёлые замки без известного времени (`HEAVY_FIRST`) — самыми первыми; затем известное время
 * (`results.json` того же кэша) — по убыванию; прочие файлы без времени — в конце (в исходном порядке).
 * ⚠ vitest 2.1.9 ПЕРЕЗАПИСЫВАЕТ `results.json` только файлами последнего прогона (кэш он не читает, сливать не с
 * чем): после частичного прогона прочие файлы «без времени». Поэтому «без времени» ≠ «первым» — иначе 470 лёгких
 * файлов встали бы перед тяжёлыми (замер 24.11: после прогона одних замков банк стартовал в хвосте).
 * Порядок только меняет очередь воркеров: состав и проверки — те же.
 */
export const HEAVY_FIRST = /(?:^|[\\/])(?:template-lock\.[^\\/]+|precision-lock)\.test\.ts$/;

/** Ранг файла для очереди: больше — раньше. `known` — время из кэша (мс), если есть. */
export function orderRank(key: string, known: number | undefined): number {
  if (known !== undefined) return known;
  return HEAVY_FIRST.test(key) ? Number.MAX_VALUE : 0;
}

/** Стабильная сортировка `items` по рангу (по убыванию); равные — в исходном порядке. */
export function orderByCost<T>(items: readonly T[], key: (t: T) => string, durations: ReadonlyMap<string, number>): T[] {
  return items
    .map((t, i) => ({ t, i, r: orderRank(key(t), durations.get(key(t))) }))
    .sort((a, b) => (b.r - a.r) || (a.i - b.i))
    .map((x) => x.t);
}

/** `results.json` кэша vitest → время файла по ключу `проект:путь` (как пишет сам vitest). Нет/битый — пусто. */
export function readDurations(path: string | null): Map<string, number> {
  const out = new Map<string, number>();
  if (path === null) return out;
  try {
    const j = JSON.parse(readFileSync(path, 'utf-8')) as { results?: Array<[string, { duration?: number }]> };
    for (const [k, v] of j.results ?? []) if (typeof v?.duration === 'number' && Number.isFinite(v.duration)) out.set(k, v.duration);
  } catch { /* нет кэша — первый прогон: тяжёлые по HEAVY_FIRST, остальные по размеру */ }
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
