/**
 * Б-332 (w3-speed 24.11): очередь файлов общего прогона — самые долгие первыми (`vitest.sequencer.ts`). Без неё
 * vitest 2.1.9 ставит файлы по размеру, и тяжёлый замок в маленьком файле стартует последним — хвост прогона.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import config from '../../../vitest.config.js';
import { CostFirstSequencer, orderByCost, orderRank, readDurations, HEAVY_FIRST } from '../../../vitest.sequencer.js';

describe('🔴 Б-332: очередь файлов — самые долгие первыми', () => {
  it('общий прогон идёт через CostFirstSequencer', () => {
    expect((config as { test?: { sequence?: { sequencer?: unknown } } }).test?.sequence?.sequencer).toBe(CostFirstSequencer);
  });

  it('тяжёлые замки без времени — первыми; известное время — по убыванию; прочие новые — в конце; равные — как были', () => {
    const files = [':a.test.ts', ':apps/web/src/logic/template-lock.biz-bank.test.ts', ':b.test.ts', ':c.test.ts', ':new.test.ts', ':d.test.ts'];
    const dur = new Map([[':a.test.ts', 10], [':b.test.ts', 500], [':c.test.ts', 10], [':d.test.ts', 90]]);
    expect(orderByCost(files, (x) => x, dur)).toEqual([
      ':apps/web/src/logic/template-lock.biz-bank.test.ts', ':b.test.ts', ':d.test.ts', ':a.test.ts', ':c.test.ts', ':new.test.ts',
    ]);
    // vitest перезаписал кэш частичным прогоном: 470 лёгких «без времени» не встают перед известным тяжёлым
    const many = [...Array.from({ length: 470 }, (_, i) => `:light${i}.test.ts`), ':heavy.test.ts'];
    expect(orderByCost(many, (x) => x, new Map([[':heavy.test.ts', 250_000]]))[0]).toBe(':heavy.test.ts');
    // известное время тяжёлого замка — обычный ранг (кэш главнее шаблона)
    expect(orderRank(':apps/web/src/logic/template-lock.biz-bank.test.ts', 5)).toBe(5);
  });

  it('тяжёлые замки по шаблону: файлы замков заготовок и precision-lock; прочие — нет', () => {
    for (const f of ['apps/web/src/logic/template-lock.biz-cafe.test.ts', 'apps\\web\\src\\logic\\template-lock.biz-bank.test.ts', 'apps/web/src/logic/precision-lock.test.ts']) {
      expect(HEAVY_FIRST.test(f), f).toBe(true);
    }
    for (const f of ['apps/web/src/logic/template-lock.helper.ts', 'apps/web/src/logic/precision.test.ts', 'apps/web/src/logic/compare-auto.test.ts']) {
      expect(HEAVY_FIRST.test(f), f).toBe(false);
    }
  });

  it('кэш vitest читается без проверки версии (2.1.9 свой не читает); нет/битый — пусто', () => {
    const dir = mkdtempSync(join(tmpdir(), 'w3-order-'));
    try {
      const p = join(dir, 'results.json');
      writeFileSync(p, JSON.stringify({ version: '2.1.9', results: [[':x.test.ts', { duration: 12.5, failed: false }], [':y.test.ts', { failed: false }]] }));
      expect([...readDurations(p)]).toEqual([[':x.test.ts', 12.5]]);
      writeFileSync(p, '{не json');
      expect(readDurations(p).size).toBe(0);
      expect(readDurations(join(dir, 'нет.json')).size).toBe(0);
      expect(readDurations(null).size).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
