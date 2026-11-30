/**
 * `--lang ru|en` / `NERCY_LANG` at the CLI entry: the flag is taken out before any command parses its arguments,
 * a bad value is exit 2, and the language is set only for the duration of the call.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getLang } from '@ops/core';
import { opsMain } from './ops-run.js';

const CYR = /[\u0400-\u04FF]/;

const run = async (argv: string[]): Promise<{ code: number; err: string; out: string; langAfter: string }> => {
  const err: string[] = []; const out: string[] = [];
  const code = await opsMain(argv, (s) => err.push(s), (s) => out.push(s));
  return { code, err: err.join('\n'), out: out.join(''), langAfter: getLang() };
};

let saved: string | undefined;
beforeEach(() => { saved = process.env['NERCY_LANG']; delete process.env['NERCY_LANG']; });
afterEach(() => { if (saved === undefined) delete process.env['NERCY_LANG']; else process.env['NERCY_LANG'] = saved; });

describe('ops --lang', () => {
  it('the flag is not an "unknown flag" for a command with its own argument parsing', async () => {
    const r = await run(['next', 'no-such-model.json', '--lang', 'en', '--json']);
    const doc = JSON.parse(r.out) as { errors: Array<{ code: string }> };
    expect(doc.errors.map((e) => e.code)).toEqual(['E_READ']);
  });

  it('--help with --lang still prints the usage', async () => {
    const r = await run(['--help', '--lang', 'en']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('usage:');
  });

  it('a bad value is exit 2 with a message; NERCY_LANG is checked the same way', async () => {
    const r = await run(['next', 'x.json', '--lang', 'de']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--lang');
    process.env['NERCY_LANG'] = 'fr';
    const e = await run(['next', 'x.json']);
    expect(e.code).toBe(2);
    expect(e.err).toContain('NERCY_LANG');
  });

  it('the language is restored after the call (the default stays ru)', async () => {
    const r = await run(['next', 'no-such-model.json', '--lang', 'en']);
    expect(r.langAfter).toBe('ru');
    process.env['NERCY_LANG'] = 'en';
    const e = await run(['next', 'no-such-model.json']);
    expect(e.langAfter).toBe('ru');
  });

  it('a nested call (ops draft runs ops import) inherits the language of the caller, not NERCY_LANG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-lang-nest-'));
    try {
      writeFileSync(join(dir, 'x.csv'), ['a;b', '1;2', ''].join('\n'));
      writeFileSync(join(dir, 'bad.map.json'), JSON.stringify({ case: 'a', bogus: 1 }));
      process.env['NERCY_LANG'] = 'ru';
      const r = await run(['draft', join(dir, 'x.csv'), '--adapter', 'csv', '--map', join(dir, 'bad.map.json'), '--dir', join(dir, 'd'), '--no-voi', '--lang', 'en']);
      expect(r.langAfter).toBe('ru');
      const imp = JSON.parse(readFileSync(join(dir, 'd', '01-import.json'), 'utf-8')) as { status: string; errors: Array<{ text: string }> };
      expect(imp.status).toBe('refused');
      expect(imp.errors.length).toBeGreaterThan(0);
      for (const e of imp.errors) expect(e.text).not.toMatch(CYR);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
