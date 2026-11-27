/**
 * Б-9: порядок строк не зависит от локали/ICU среды. Два замка: поведение (кодовое сравнение — «B» < «b» < «а»,
 * чего не даёт ни одна локаль ICU) и исходники (нет `localeCompare` без явной локали в коде приложения).
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { cmpCode } from './cmp.js';
import { principleProfile } from './profile.js';
import type { JournalEntry } from '../db.js';

describe('Б-9: детерминированное сравнение строк', () => {
  it('cmpCode — по кодовым единицам: «B» < «b» < «а» (кириллица), равные — 0', () => {
    expect(['а', 'b', 'B'].sort(cmpCode)).toEqual(['B', 'b', 'а']);
    expect(cmpCode('x', 'x')).toBe(0);
  });

  it('профиль принципов: ничьи по тегу — кодовый порядок, а не порядок ICU среды', () => {
    const e = (tag: string) => ({ principleTags: [tag], passed: true }) as unknown as JournalEntry;
    expect(principleProfile([e('а'), e('b'), e('B')]).map((s) => s.tag)).toEqual(['B', 'b', 'а']);
  });

  it('в коде приложения и пакетов нет localeCompare без явной локали', () => {
    const roots = [join(__dirname, '..'), join(__dirname, '../../../../packages')];
    const bad: string[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        if (n === 'node_modules' || n === 'dist') continue;
        const p = join(d, n);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(n) || /\.test\.tsx?$/.test(n)) continue;
        readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          // вызов с одним аргументом или с локалью undefined
          if (/\.localeCompare\(([^(),]|\([^()]*\))*\)|\.localeCompare\([^,]*,\s*undefined/.test(line)) bad.push(`${relative(roots[0]!, p)}:${i + 1}`);
        });
      }
    };
    for (const r of roots) walk(r);
    expect(bad).toEqual([]);
  });
});
