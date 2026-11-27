/**
 * INTEGRATION TEST: the completion time is stated as ONE value across the page.
 * After a merge the recipient note said "two minutes" while the first screen
 * and the link preview already said "three" — adjacent promises disagreed.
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
      /* a function with non-string arguments — it does not state the completion time */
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
