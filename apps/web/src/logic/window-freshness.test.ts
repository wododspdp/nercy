/**
 * Ф51-Б2 (ревью MED-7): отчёт, посчитанный на другом окне, обязан себя выдавать.
 */
import { describe, it, expect } from 'vitest';
import { isStaleWindow, staleWindowNote } from './window-freshness.js';

const NOW = { warmup: 2_850, horizon: 9_850 };

describe('свежесть отчёта относительно окна прогона', () => {
  it('отчёта нет — протухать нечему', () => {
    expect(isStaleWindow(null, NOW)).toBe(false);
    expect(staleWindowNote(null, NOW)).toBeNull();
  });

  it('то же окно — молчим (иначе предупреждение станет фоном)', () => {
    expect(isStaleWindow({ ...NOW }, NOW)).toBe(false);
    expect(staleWindowNote({ ...NOW }, NOW)).toBeNull();
  });

  it('🔴 разный ПРОГРЕВ при том же горизонте ловится', () => {
    expect(isStaleWindow({ warmup: 1_000, horizon: 9_850 }, NOW)).toBe(true);
  });

  it('🔴 разный ГОРИЗОНТ при том же прогреве ловится', () => {
    expect(isStaleWindow({ warmup: 2_850, horizon: 8_000 }, NOW)).toBe(true);
  });

  it('в тексте стоят ОБА окна числами, а не «устарело»', () => {
    const note = staleWindowNote({ warmup: 1_000, horizon: 8_000 }, NOW)!;
    for (const n of ['1000', '8000', '2850', '9850']) expect(note).toContain(n);
    expect(note).toMatch(/пересчитай/);
  });
});
