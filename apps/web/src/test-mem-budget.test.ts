/**
 * U2-П8 (этап 0): бюджет памяти полного прогона (`vitest.budget.ts`, `pnpm test:full`). Замки:
 *   · арифметика цели: худший пик каждой стадии (главный процесс + воркеры на бюджете файла) ≤ ~2,5 ГБ свободной;
 *   · потолок кучи воркера ниже бюджета RSS файла (иначе куча раздуется раньше, чем сработает потолок);
 *   · сторож: файл за бюджетом и файл без записи пробы (убит/упал) — нарушения, с подсказкой что делать;
 *   · стадии: тяжёлые файлы — только в heavy и по одному, в light их нет; каждый файл списка существует.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FREE_TARGET_MB, HEAVY_MEM_TESTS, HEAVY_SHARE, MAIN_MB, MEASURED, STAGES, checkMemRecords, isSkippedFile, relKey, stagePeakMb,
} from '../../../vitest.budget.js';
import { PERF_TESTS, SLOW_TESTS } from '../../../vitest.config.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('🔴 U2-П8: бюджет памяти полного прогона', () => {
  it('худший пик каждой стадии укладывается в цель свободной памяти', () => {
    expect(FREE_TARGET_MB).toBe(2500);
    for (const st of ['light', 'heavy'] as const) {
      expect(stagePeakMb(st), st).toBe(MAIN_MB + STAGES[st].workers * STAGES[st].fileMb);
      expect(stagePeakMb(st), `${st}: ${stagePeakMb(st)} МБ > ${FREE_TARGET_MB}`).toBeLessThanOrEqual(FREE_TARGET_MB);
    }
    expect(STAGES.heavy.workers).toBe(1);
  });

  it('потолок кучи воркера ниже бюджета RSS файла стадии', () => {
    for (const st of ['light', 'heavy'] as const) {
      expect(STAGES[st].heapMb).toBeGreaterThan(0);
      expect(STAGES[st].heapMb, st).toBeLessThan(STAGES[st].fileMb);
    }
  });

  it('сторож: за бюджетом и без записи — нарушения; ровно бюджет — нет; дубль записи — по максимуму', () => {
    const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'];
    const lim = STAGES.light.fileMb;
    const v = checkMemRecords('light', files, [
      { file: 'a.test.ts', maxRssMb: lim },
      { file: 'b.test.ts', maxRssMb: lim + 1 },
      { file: 'd.test.ts', maxRssMb: lim + 50 }, { file: 'd.test.ts', maxRssMb: 10 },
    ]);
    expect(v.map((x) => x.file)).toEqual(['b.test.ts', 'c.test.ts', 'd.test.ts']);
    expect(v[0]!.why).toContain('HEAVY_MEM_TESTS');
    expect(v[1]!.why).toContain('нет записи');
    // тяжёлая стадия — свой бюджет и другая подсказка
    const h = checkMemRecords('heavy', ['b.test.ts'], [{ file: 'b.test.ts', maxRssMb: lim + 1 }]);
    expect(h).toEqual([]);
    const h2 = checkMemRecords('heavy', ['b.test.ts'], [{ file: 'b.test.ts', maxRssMb: STAGES.heavy.fileMb + 1 }]);
    expect(h2[0]!.why).toContain('раздели файл');
    // NaN (битая запись) — не «в бюджете»
    expect(checkMemRecords('light', ['a.test.ts'], [{ file: 'a.test.ts', maxRssMb: NaN }])).toHaveLength(1);
    // отдельный бюджет файла
    expect(checkMemRecords('light', ['b.test.ts'], [{ file: 'b.test.ts', maxRssMb: lim + 1 }], { 'b.test.ts': lim + 10 })).toEqual([]);
  });

  it('🔴 ревью u2p8: файл, пропущенный целиком, без записи пробы — не нарушение; упавший при сборе — нарушение', () => {
    const t = (mode: string) => ({ type: 'test', mode });
    // describe.skipIf(нет данных) — все листья skip (вложенно), afterAll пробы не зовётся
    expect(isSkippedFile({ type: 'suite', tasks: [{ type: 'suite', mode: 'skip', tasks: [t('skip'), t('skip')] }, t('todo')] })).toBe(true);
    // хоть один тест в запуске — не пропущен (у него запись обязана быть)
    expect(isSkippedFile({ type: 'suite', tasks: [{ type: 'suite', tasks: [t('skip'), t('run')] }] })).toBe(false);
    // упал при сборе (импорт) — не пропущен, даже если тестов-листьев skip
    expect(isSkippedFile({ type: 'suite', result: { state: 'fail' }, tasks: [t('skip')] })).toBe(false);
    // без тестов — не пропущен
    expect(isSkippedFile({ type: 'suite', tasks: [] })).toBe(false);
    expect(isSkippedFile({ type: 'suite' })).toBe(false);
    const files = ['a.test.ts', 'skip.test.ts', 'dead.test.ts'];
    const recs = [{ file: 'a.test.ts', maxRssMb: 100 }];
    expect(checkMemRecords('light', files, recs, {}, new Set(['skip.test.ts'])).map((v) => v.file)).toEqual(['dead.test.ts']);
    // пропущенный, но ВСЁ ЖЕ оставивший запись за бюджетом — нарушение (skip не глушит бюджет)
    expect(checkMemRecords('light', ['skip.test.ts'], [{ file: 'skip.test.ts', maxRssMb: STAGES.light.fileMb + 1 }], {}, new Set(['skip.test.ts']))).toHaveLength(1);
  });

  it('тяжёлые не пересекаются с perf и slow (иначе файл гоняется не тем набором или дважды)', () => {
    const heavy = new Set(HEAVY_MEM_TESTS);
    expect(PERF_TESTS.length).toBeGreaterThan(0);
    // списки perf/slow — глобы: сверка по совпадению с шаблоном, не по равенству строк
    const hit = (globs: readonly string[]) => HEAVY_MEM_TESTS.filter((f) => globs.some((g) => f === g || matchesGlob(f, g)));
    expect(hit(PERF_TESTS)).toEqual([]);
    expect(hit(SLOW_TESTS)).toEqual([]);
    expect(heavy.size).toBe(HEAVY_MEM_TESTS.length);
  });

  it('ключ файла — от корня, прямой слэш, без учёта регистра диска', () => {
    expect(relKey('C:\\r\\ops', 'c:/r/ops/apps/x.test.ts')).toBe('apps/x.test.ts');
    expect(relKey('C:/r/ops/', 'C:\\r\\ops\\apps\\x.test.ts')).toBe('apps/x.test.ts');
    expect(relKey('C:/r/ops', 'D:/other/x.test.ts')).toBe('D:/other/x.test.ts');
  });

  it('каждый файл тяжёлой стадии существует и входит в общий набор (не perf, не slow)', () => {
    expect(HEAVY_MEM_TESTS.length).toBeGreaterThan(0);
    expect(new Set(HEAVY_MEM_TESTS).size).toBe(HEAVY_MEM_TESTS.length);
    for (const f of HEAVY_MEM_TESTS) {
      expect(existsSync(join(root, f)), `${f}: нет файла — уберите из HEAVY_MEM_TESTS`).toBe(true);
      expect(f, f).toMatch(/^(apps|packages)\/[^/]+\/src\/.+\.test\.ts$/);
      expect(f.endsWith('.slow.test.ts'), f).toBe(false);
    }
  });

  it('тяжёлая стадия = ровно замеренные выше HEAVY_SHARE бюджета лёгкой; замеренное влезает в бюджет своей стадии', () => {
    const lim = HEAVY_SHARE * STAGES.light.fileMb;
    const fromData = Object.entries(MEASURED).filter(([, m]) => m.rssMb > lim).map(([f]) => f).sort();
    expect([...HEAVY_MEM_TESTS].sort()).toEqual(fromData);
    for (const [f, m] of Object.entries(MEASURED)) {
      const st = HEAVY_MEM_TESTS.includes(f) ? 'heavy' : 'light';
      expect(m.rssMb, `${f}: ${m.rssMb} МБ в стадии ${st}`).toBeLessThanOrEqual(STAGES[st].fileMb);
      // куча файла — с запасом под потолком кучи стадии (иначе файл упадёт «heap out of memory» на шуме)
      expect(m.heapMb, `${f}: куча ${m.heapMb} МБ при потолке ${STAGES[st].heapMb}`).toBeLessThan(0.85 * STAGES[st].heapMb);
      expect(existsSync(join(root, f)), `${f}: замер по удалённому файлу`).toBe(true);
    }
    // 🔴 причина 26.11: два самых тяжёлых вместе не влезают в цель — потому и стадия heavy по одному
    const [a, b] = Object.values(MEASURED).map((m) => m.rssMb).sort((x, y) => y - x);
    expect(MAIN_MB + a! + b!).toBeGreaterThan(FREE_TARGET_MB);
    expect(MAIN_MB + a!).toBeLessThanOrEqual(stagePeakMb('heavy'));
  });

  it('pnpm test:full — раннер стадий', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:full']).toBe('tsx scripts/test-full.ts');
    expect(existsSync(join(root, 'scripts', 'test-full.ts'))).toBe(true);
  });
});

describe('🔴 U2-П8: стадии vitest.full.config.ts', () => {
  const prev = process.env['OPS_TEST_STAGE'];
  afterEach(() => { if (prev === undefined) delete process.env['OPS_TEST_STAGE']; else process.env['OPS_TEST_STAGE'] = prev; vi.resetModules(); });
  type T = { include?: string[]; exclude?: string[]; pool?: string; maxWorkers?: number; fileParallelism?: boolean; setupFiles?: string[]; poolOptions?: { forks?: { isolate?: boolean; execArgv?: string[] } }; testTimeout?: number; sequence?: unknown };
  const load = async (stage: string): Promise<T> => {
    process.env['OPS_TEST_STAGE'] = stage;
    vi.resetModules();
    return ((await import('../../../vitest.full.config.js')).default as { test: T }).test;
  };

  it('light: без тяжёлых, LIGHT_WORKERS воркеров, forks + isolate, потолок кучи; проверки — как у общего', async () => {
    const t = await load('light');
    const base = ((await import('../../../vitest.config.js')).default as { test: T }).test;
    for (const f of HEAVY_MEM_TESTS) expect(t.exclude, f).toContain(f);
    expect(t.include).toEqual(base.include);
    expect(t.maxWorkers).toBe(STAGES.light.workers);
    expect(t.fileParallelism).toBe(true);
    expect(t.pool).toBe('forks');
    expect(t.poolOptions?.forks?.isolate).toBe(true);
    expect(t.poolOptions?.forks?.execArgv).toEqual([`--max-old-space-size=${STAGES.light.heapMb}`]);
    expect(t.setupFiles).toContain('./scripts/test-mem-probe.ts');
    expect(t.testTimeout).toBe(base.testTimeout);
    expect(t.sequence).toBe(base.sequence);
    for (const e of base.exclude ?? []) expect(t.exclude, e).toContain(e);
  });

  it('heavy: только тяжёлые и строго по одному, свой потолок кучи', async () => {
    const t = await load('heavy');
    expect(t.include).toEqual([...HEAVY_MEM_TESTS]);
    expect(t.maxWorkers).toBe(1);
    expect(t.fileParallelism).toBe(false);
    expect(t.poolOptions?.forks?.execArgv).toEqual([`--max-old-space-size=${STAGES.heavy.heapMb}`]);
    for (const f of HEAVY_MEM_TESTS) expect(t.exclude, f).not.toContain(f);
  });
});
