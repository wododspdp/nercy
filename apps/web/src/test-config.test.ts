/**
 * Slow tests (`*.slow.test.ts`) and perf locks (`perf.test.ts`) run as SEPARATE launches —
 * they are not part of the common run. Earlier only the `exclude` line in `vitest.config.ts` guarded this: remove it — and ~10 min
 * of the bank accuracy lock silently enter the common run. Here — the same file selection as vitest's (include minus
 * exclude, glob patterns), over the real repository tree.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, matchesGlob, relative, sep } from 'node:path';
import config, { PERF_TESTS, SLOW_TESTS } from '../../../vitest.config.js';
import slowConfig from '../../../vitest.slow.config.js';
import perfConfig from '../../../vitest.perf.config.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** All *.test.ts of the repository (without node_modules/dist/.git) — paths from the root with "/". */
function allTestFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
        walk(join(dir, e.name));
      } else if (e.name.endsWith('.test.ts')) out.push(relative(ROOT, join(dir, e.name)).split(sep).join('/'));
    }
  };
  walk(ROOT);
  return out.sort();
}

type TestCfg = { test?: { include?: string[]; exclude?: string[] } };
const any = (f: string, pats: string[] | undefined): boolean => (pats ?? []).some((p) => matchesGlob(f, p));
const picked = (cfg: TestCfg, files: string[]): string[] =>
  files.filter((f) => any(f, cfg.test?.include) && !any(f, cfg.test?.exclude));

describe('🔴 Б-325: общий прогон без медленных и перф-замков', () => {
  const files = allTestFiles();
  const general = picked(config as TestCfg, files);

  it('медленные файлы есть, и ни один не попадает в общий прогон', () => {
    const slow = files.filter((f) => f.endsWith('.slow.test.ts'));
    expect(slow.length).toBeGreaterThanOrEqual(2); // otherwise the lock is empty
    expect(general.filter((f) => f.endsWith('.slow.test.ts'))).toEqual([]);
    // and their separate launch (`pnpm test:slow`) picks them — all of them
    expect(picked(slowConfig as TestCfg, files)).toEqual(slow);
    expect(slow.every((f) => any(f, SLOW_TESTS))).toBe(true);
  });

  it('перф-замок — только отдельным запуском (`pnpm test:perf`)', () => {
    expect(PERF_TESTS.every((p) => files.includes(p))).toBe(true);
    expect(general.filter((f) => PERF_TESTS.includes(f))).toEqual([]);
    const perf = picked(perfConfig as TestCfg, files);
    expect(PERF_TESTS.every((p) => perf.includes(p))).toBe(true);
  });

  it('общий прогон — не пустой и включает этот файл (отбор не сломан целиком)', () => {
    expect(general.length).toBeGreaterThan(400);
    expect(general).toContain('apps/web/src/test-config.test.ts');
  });
});
