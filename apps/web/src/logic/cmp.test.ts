/**
 * Row order does not depend on the locale/ICU of the environment. Two locks: behaviour (code-unit comparison puts Latin upper case < Latin lower case < Cyrillic,
 * which no ICU locale gives) and sources (no `localeCompare` without an explicit locale in the application code).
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
          // a call with one argument or with the locale undefined
          if (/\.localeCompare\(([^(),]|\([^()]*\))*\)|\.localeCompare\([^,]*,\s*undefined/.test(line)) bad.push(`${relative(roots[0]!, p)}:${i + 1}`);
        });
      }
    };
    for (const r of roots) walk(r);
    expect(bad).toEqual([]);
  });
});
