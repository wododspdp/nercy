/**
 * English output (`--lang en`) per translated command: no Cyrillic in the human text, except user data
 * (model labels, ids). The fixtures here have Latin labels, so ANY Cyrillic is an untranslated string.
 * The envelope codes, fields and numbers are the same in both languages.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';

const CYR = /[\u0400-\u04FF]/;
const cyrLines = (s: string): string[] => s.split('\n').filter((l) => CYR.test(l));

const run = async (argv: string[]): Promise<{ code: number; err: string; out: string }> => {
  const err: string[] = []; const out: string[] = [];
  const code = await opsMain(argv, (s) => err.push(s), (s) => out.push(s));
  return { code, err: err.join('\n'), out: out.join('') };
};

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'ops-en-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe('--lang en: ops start', () => {
  it('summary, starter files and the refusal are English; the envelope is the same apart from text', async () => {
    const root = tmp();
    const ws = join(root, 'ws');
    const r = await run(['start', ws, '--lang', 'en']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Workspace created');
    expect(cyrLines(r.out + r.err)).toEqual([]);
    for (const f of ['model.json', 'sources.md', 'journal.md', 'nercy.json']) expect(cyrLines(readFileSync(join(ws, f), 'utf-8')), f).toEqual([]);
    // the starter model is the same model: numbers, paths and marks do not depend on the language
    const ruWs = join(root, 'ws-ru');
    expect((await run(['start', ruWs])).code).toBe(0);
    const strip = (m: { parameters: Record<string, Record<string, unknown>>; model: unknown }) => ({
      model: m.model, params: Object.fromEntries(Object.entries(m.parameters).map(([k, v]) => [k, { ...v, question: '', askWhom: '' }])),
    });
    expect(strip(JSON.parse(readFileSync(join(ws, 'model.json'), 'utf-8')))).toEqual(strip(JSON.parse(readFileSync(join(ruWs, 'model.json'), 'utf-8'))));

    const again = await run(['start', ws, '--lang', 'en', '--json']);
    expect(again.code).toBe(1);
    const doc = JSON.parse(again.out) as { status: string; errors: Array<{ code: string; text: string; hint?: string }> };
    expect(doc.status).toBe('refused');
    expect(doc.errors.map((e) => e.code)).toEqual(['E_WORKSPACE_EXISTS']);
    expect(cyrLines(again.out + again.err)).toEqual([]);
  });

  it('argument errors are English', async () => {
    const r = await run(['start', '--lang', 'en', '--force']);
    expect(r.code).toBe(2);
    expect(cyrLines(r.out + r.err)).toEqual([]);
  });

  it('without --lang the text stays Russian (the default)', async () => {
    const ws = join(tmp(), 'ws');
    const r = await run(['start', ws]);
    expect(r.out).toContain('Рабочая папка создана');
  });
});
