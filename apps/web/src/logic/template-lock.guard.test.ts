/**
 * Template lock registries — loud, not silent.
 *   · EVERY verified template has its own lock file `template-lock.<id>.test.ts` (its own worker in the full run) and
 *     there are no orphan files — a new template will not end up at the tail of someone else's file;
 *   · every exception (from the "one record × 5 seeds" lock — SLOW_LOCKED, from the budget — LOCK_BUDGET_EXCEPTIONS) is
 *     a verified template with a slow lock (`*.slow.test.ts`, which loads it through the button); otherwise an exception means it silently
 *     dropped out of the lock;
 *   · the lock cost budget is set (not zero, not infinity) — every lock file applies it.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUSINESS_TEMPLATES } from './business-templates.js';
import { SLOW_LOCKED, LOCK_BUDGET_EXCEPTIONS, LOCK_EVENT_BUDGET, lockFileName } from './template-lock.helper.js';

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here);
/** texts of all slow locks nearby (`*.slow.test.ts`) */
const slowTexts = files.filter((f) => f.endsWith('.slow.test.ts')).map((f) => readFileSync(join(here, f), 'utf-8'));

describe('🔴 Б-334: реестр замков заготовок', () => {
  it('у каждой проверенной заготовки — свой файл замков, и он зовёт набор именно этой заготовки', () => {
    expect(BUSINESS_TEMPLATES.length).toBeGreaterThan(0);
    for (const t of BUSINESS_TEMPLATES) {
      const f = lockFileName(t.id);
      expect(files, `${t.id}: нет файла ${f} — замки «× 5 сидов» этой заготовки нигде не идут`).toContain(f);
      expect(readFileSync(join(here, f), 'utf-8'), f).toContain(`templateLockSuite('${t.id}')`);
    }
  });

  it('файлов замков ровно столько, сколько проверенных заготовок (нет сирот)', () => {
    const lockFiles = files.filter((f) => /^template-lock\..+\.test\.ts$/.test(f) && f !== 'template-lock.guard.test.ts').sort();
    expect(lockFiles).toEqual(BUSINESS_TEMPLATES.map((t) => lockFileName(t.id)).sort());
  });

  it('Б-320: из замка «одна запись × 5 сидов» исключён только банк, и у каждого исключения есть медленный замок', () => {
    expect(SLOW_LOCKED).toEqual(['biz-bank']);
    for (const id of SLOW_LOCKED) {
      expect(BUSINESS_TEMPLATES.map((t) => t.id), `${id}: исключение не из проверенных`).toContain(id);
      // every excluded template must have a slow lock — otherwise an exception means it silently dropped out of the lock
      expect(slowTexts.some((s) => s.includes(`applyPreset('${id}')`)), `${id}: нет медленного замка (*.slow.test.ts)`).toBe(true);
    }
  });

  it('исключения из бюджета — проверенные заготовки с медленным замком', () => {
    for (const id of LOCK_BUDGET_EXCEPTIONS) {
      expect(BUSINESS_TEMPLATES.map((t) => t.id), `${id}: исключение не из проверенных`).toContain(id);
      expect(slowTexts.some((s) => s.includes(`applyPreset('${id}')`)), `${id}: исключён из бюджета, но медленного замка нет`).toBe(true);
    }
  });

  it('бюджет стоимости замка задан: конечное число больше нуля', () => {
    expect(Number.isFinite(LOCK_EVENT_BUDGET)).toBe(true);
    expect(LOCK_EVENT_BUDGET).toBeGreaterThan(0);
  });
});
