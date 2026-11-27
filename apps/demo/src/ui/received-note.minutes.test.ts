/**
 * ЗАМОК НА СТЫК ВЕТОК: время прохождения называется ОДНО на всей странице.
 * При слиянии плашка получателя принесла «две минуты», а первый экран и превью
 * ссылки уже говорили «три» — рядом стоящие обещания расходились.
 */
import { describe, expect, it } from 'vitest';
import { COPY } from '../config/copy.js';

const WORDS = /(одн[ау]|две|два|три|четыре|пять)\s+минут/gi;

function minutesIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') for (const m of value.matchAll(WORDS)) out.push(m[1]!.toLowerCase());
  else if (typeof value === 'function') {
    try {
      minutesIn((value as (...a: string[]) => unknown)('X', 'X', 'X', 'X'), out);
    } catch {
      /* функция с нестроковыми аргументами — время прохождения в ней не называется */
    }
  } else if (value && typeof value === 'object') for (const v of Object.values(value)) minutesIn(v, out);
  return out;
}

describe('время прохождения', () => {
  it('названо одинаково во всех текстах страницы', () => {
    const все = minutesIn(COPY);
    expect(все.length, 'ни одного упоминания — замок ничего не стережёт').toBeGreaterThanOrEqual(3);
    expect(new Set(все), `разные числа: ${все.join(', ')}`).toEqual(new Set([все[0]]));
  });
});
