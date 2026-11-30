/**
 * English output (`--lang en`) per translated command: no Cyrillic in the human text, except user data
 * (model labels, ids). The fixtures here have Latin labels, so ANY Cyrillic is an untranslated string.
 * The envelope codes, fields and numbers are the same in both languages.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setLang, startsWithPair } from '@ops/core';
import { DEFAULT_ECONOMICS, NO_PRICES_NOTE, trainingPricesNote } from '../logic/economics.js';
import { opsMain } from './ops-run.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const TR: Record<string, string> = Object.fromEntries([...'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'].map((c, i) => [c, ['a', 'b', 'v', 'g', 'd', 'e', 'yo', 'zh', 'z', 'i', 'y', 'k', 'l', 'm', 'n', 'o', 'p', 'r', 's', 't', 'u', 'f', 'kh', 'ts', 'ch', 'sh', 'shch', '', 'y', '', 'e', 'yu', 'ya'][i]!]));
/** user data in Latin letters, character by character (so an id inside a longer string maps the same way) */
const latin = (s: string): string => [...s].map((c) => { const l = TR[c.toLowerCase()]; return l === undefined ? c : c === c.toLowerCase() ? l : l.toUpperCase(); }).join('');
const latinize = (v: unknown): unknown => typeof v === 'string' ? latin(v) : Array.isArray(v) ? v.map(latinize)
  : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [latin(k), latinize(x)])) : v;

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

describe('--lang en: ops next', () => {
  const W = ['--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '600'];
  const clinicLatin = (): string => {
    const f = join(tmp(), 'model.json');
    writeFileSync(f, JSON.stringify(latinize(JSON.parse(readFileSync(join(CASES, 'clinic', 'model.json'), 'utf-8')))));
    return f;
  };
  /** the envelope without its human text: what must not depend on the language */
  const skeleton = (doc: { result: Record<string, unknown> }) => {
    const r = doc.result as { completeness: { score: number; parts: Array<{ id: string; score: number; checks: Array<{ id: string; score: number }> }> };
      sticksOut: Array<{ kind: string; step?: string; hypothesis: boolean; numbers: Array<{ value: number; ci?: unknown; point?: string }> }>;
      missing: Array<{ key: string; howToGet: string; unlocks: string[] }>; locked: Array<{ claimId: string; needs: string[] }>; quests: unknown[]; gaps: unknown; inputs: Record<string, string> };
    return {
      score: r.completeness.score, parts: r.completeness.parts.map((p) => [p.id, p.score, p.checks.map((c) => [c.id, c.score])]),
      sticksOut: r.sticksOut.map((s) => [s.kind, s.step, s.hypothesis, s.numbers.map((n) => [n.value, n.ci, n.point])]),
      missing: r.missing.map((m) => [m.key, m.howToGet, m.unlocks]), locked: r.locked.map((l) => [l.claimId, l.needs.length]),
      quests: r.quests.length, inputs: Object.keys(r.inputs),
    };
  };

  it('clinic (labels in Latin letters): the summary has no Cyrillic; numbers and ids are the same as in Russian', async () => {
    const f = clinicLatin();
    const en = await run(['next', f, ...W, '--lang', 'en']);
    expect(en.code).toBe(0);
    expect(en.out).toContain('Model completeness');
    expect(en.out).toContain('Next:');
    expect(cyrLines(en.out)).toEqual([]);
    const ej = await run(['next', f, ...W, '--json', '--lang', 'en']);
    const rj = await run(['next', f, ...W, '--json']);
    expect(cyrLines(ej.out)).toEqual([]);
    const e = JSON.parse(ej.out); const r = JSON.parse(rj.out);
    expect(e.status).toBe(r.status);
    expect(e.meta).toEqual(r.meta);
    expect(e.warnings.map((w: { code: string }) => w.code)).toEqual(r.warnings.map((w: { code: string }) => w.code));
    expect(skeleton(e)).toEqual(skeleton(r));
  }, 120_000);

  it('the ops start workspace: English summary, numbers the same', async () => {
    const ws = join(tmp(), 'ws');
    expect((await run(['start', ws, '--lang', 'en'])).code).toBe(0);
    const en = await run(['next', ws, ...W, '--lang', 'en']);
    expect(en.code).toBe(0);
    expect(cyrLines(en.out + en.err)).toEqual([]);
  }, 120_000);

  it('argument and read errors are English', async () => {
    const a = await run(['next', '--lang', 'en', '--bogus']);
    expect(a.code).toBe(2);
    expect(cyrLines(a.out + a.err)).toEqual([]);
    const b = await run(['next', join(tmp(), 'missing'), '--lang', 'en']);
    expect(cyrLines(b.out + b.err)).toEqual([]);
  });
});

describe('--lang en: ops view (without starting the server)', () => {
  it('argument and workspace errors are English', async () => {
    const a = await run(['view', '--lang', 'en', '--bogus']);
    expect(a.code).toBe(2);
    expect(cyrLines(a.out + a.err)).toEqual([]);
    const b = await run(['view', join(tmp(), 'missing'), '--lang', 'en']);
    expect(b.code).toBe(1);
    expect(b.err).toContain('no such file or directory');
    expect(cyrLines(b.out + b.err)).toEqual([]);
  });

  it('endpoint errors follow the language; the status codes are the same', async () => {
    const { handleNercy, resolveWorkspace } = await import('./ops-view.js');
    const root = join(tmp(), 'ws');
    expect((await run(['start', root])).code).toBe(0);
    const ws = resolveWorkspace(root);
    if ('error' in ws) throw new Error(ws.error);
    const ru = [await handleNercy(ws, 'POST', '/__nercy/info'), await handleNercy(ws, 'GET', '/__nercy/nope'), await handleNercy(ws, 'GET', '/__nercy/file?path=../x.md')];
    setLang('en');
    try {
      const en = [await handleNercy(ws, 'POST', '/__nercy/info'), await handleNercy(ws, 'GET', '/__nercy/nope'), await handleNercy(ws, 'GET', '/__nercy/file?path=../x.md')];
      expect(en.map((r) => r!.status)).toEqual(ru.map((r) => r!.status));
      for (const r of en) expect(cyrLines(String(r!.body))).toEqual([]);
      for (const r of ru) expect(String(r!.body)).toMatch(/[а-я]/);
    } finally { setLang('ru'); }
  });
});

describe('--lang en: ops import', () => {
  const FX = fileURLToPath(new URL('./__fixtures__/import/', import.meta.url));
  /** the clinic export and its mapping in Latin letters: user data (stages, statuses, reasons) carries no Cyrillic */
  const prepare = (dir: string): { src: string; map: string } => {
    const src = join(dir, 'visits.csv'); writeFileSync(src, latin(readFileSync(join(FX, 'clinic-visits.synth.csv'), 'utf-8')));
    const map = join(dir, 'visits.map.json'); writeFileSync(map, JSON.stringify(latinize(JSON.parse(readFileSync(join(FX, 'clinic-visits.map.json'), 'utf-8')))));
    return { src, map };
  };
  type Rep = { status: string; code: number; warnings: Array<{ code: string; text: string }>; result: { next: string; report: { rows: unknown; events: unknown; cases: number; rejected: Array<{ code: string; n: number }>; daily?: unknown; tz: unknown; missing: unknown; assumptions: string[]; warnings: string[]; questions: string[] } } };

  it('the report lines and the envelope texts are English; the journal and every number are the same as in ru', async () => {
    const dir = tmp();
    const { src, map } = prepare(dir);
    const en = await run(['import', src, '--adapter', 'csv', '--map', map, '--out', join(dir, 'en.csv'), '--report', join(dir, 'en.json'), '--lang', 'en']);
    const ru = await run(['import', src, '--adapter', 'csv', '--map', map, '--out', join(dir, 'ru.csv'), '--report', join(dir, 'ru.json')]);
    expect(en.code).toBe(0);
    expect(ru.code).toBe(0);
    expect(en.err).toContain('event journal');
    expect(cyrLines(en.err + en.out)).toEqual([]);
    expect(cyrLines(ru.err).length).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'en.csv'), 'utf-8')).toBe(readFileSync(join(dir, 'ru.csv'), 'utf-8'));
    const e = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf-8')) as Rep;
    const r = JSON.parse(readFileSync(join(dir, 'ru.json'), 'utf-8')) as Rep;
    for (const t of [...e.warnings.map((w) => w.text), ...e.result.report.assumptions, ...e.result.report.warnings, ...e.result.report.questions, e.result.next]) expect(t).not.toMatch(CYR);
    const nums = (d: Rep) => ({ s: d.status, c: d.code, w: d.warnings.map((w) => w.code), rows: d.result.report.rows, ev: d.result.report.events, cases: d.result.report.cases, rej: d.result.report.rejected.map((x) => [x.code, x.n]), tz: d.result.report.tz, miss: d.result.report.missing, n: [d.result.report.assumptions.length, d.result.report.warnings.length, d.result.report.questions.length] });
    expect(nums(e)).toEqual(nums(r));
  });

  it('argument errors and mapping refusals are English', async () => {
    const dir = tmp();
    const { src } = prepare(dir);
    const a = await run(['import', src, '--out', join(dir, 'j.csv'), '--lang', 'en']);
    expect(a.code).toBe(2);
    expect(cyrLines(a.err + a.out)).toEqual([]);
    const bad = join(dir, 'bad.map.json'); writeFileSync(bad, JSON.stringify({ case: 'x', bogus: 1, time: { format: 'number' } }));
    const b = await run(['import', src, '--adapter', 'csv', '--map', bad, '--out', join(dir, 'j.csv'), '--lang', 'en']);
    const doc = JSON.parse(b.out) as { status: string; errors: Array<{ code: string; text: string }> };
    expect(doc.status).toBe('refused');
    expect(doc.errors.length).toBeGreaterThan(1);
    expect(cyrLines(b.out + b.err)).toEqual([]);
  });
});

describe('ops draft reads the discover report in both languages', () => {
  it('the "from data" and "assumption" lines are recognized by the pair prefixes', async () => {
    const { DISCOVER_LINE, isDiscoverDataLine } = await import('./ops-run.js');
    for (const k of ['train', 'journal', 'step', 'edge', 'change'] as const) for (const p of DISCOVER_LINE[k]) expect(isDiscoverDataLine(`${p}x`)).toBe(true);
    for (const l of ['⚠ x', 'допущение: x', 'assumption: x', 'форма работы x', 'work shape x']) expect(isDiscoverDataLine(l)).toBe(false);
  });
});

describe('--lang en: ops discover', () => {
  const FX = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
  /** a journal with Latin user data: the clinic export (4 weeks) in Latin letters → ops import */
  const journal = async (dir: string): Promise<string> => {
    const src = join(dir, 'visits.csv'); writeFileSync(src, latin(readFileSync(join(FX, 'draft', 'clinic-4w.synth.csv'), 'utf-8')));
    const map = join(dir, 'visits.map.json'); writeFileSync(map, JSON.stringify(latinize(JSON.parse(readFileSync(join(FX, 'import', 'clinic-visits.map.json'), 'utf-8')))));
    const j = join(dir, 'journal.csv');
    expect((await run(['import', src, '--adapter', 'csv', '--map', map, '--out', j, '--report', join(dir, 'imp.json')])).code).toBe(0);
    return j;
  };

  it('the report, the shape fit and the plot are English; the draft and every number are the same as in ru', async () => {
    const dir = tmp();
    const j = await journal(dir);
    const go = (lang: string[], tag: string) => run(['discover', j, '--out', join(dir, `${tag}.json`), '--holdout', '0.25', '--fit-out', join(dir, `${tag}-fits.json`), '--plot', join(dir, `${tag}.svg`), ...lang]);
    const en = await go(['--lang', 'en'], 'en');
    const ru = await go([], 'ru');
    expect(en.code).toBe(0);
    expect(ru.code).toBe(0);
    expect(cyrLines(en.err)).toEqual([]);
    expect(cyrLines(ru.err).length).toBeGreaterThan(0);
    const e = JSON.parse(en.out) as { status: string; warnings: Array<{ code: string; text: string }>; result: { report: string[] } };
    const r = JSON.parse(ru.out) as typeof e;
    expect(e.result.report.filter((l) => CYR.test(l))).toEqual([]);
    expect(cyrLines(readFileSync(join(dir, 'en.svg'), 'utf-8'))).toEqual([]);
    expect([e.status, e.warnings.map((w) => w.code), e.result.report.length]).toEqual([r.status, r.warnings.map((w) => w.code), r.result.report.length]);
    // the draft scheme: the same numbers and structure; only the human text of the marks differs
    const scheme = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf-8'), (k, v: unknown) => (k === 'source' || k === 'note' || k === 'label' ? '' : v)) as unknown;
    expect(scheme('en.json')).toEqual(scheme('ru.json'));
    const fits = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf-8'), (k, v: unknown) => (k === 'notes' || k === 'why' || k === 'skipped' || k === 'part' || k === 'refused' ? '' : v)) as unknown;
    expect(fits('en-fits.json')).toEqual(fits('ru-fits.json'));
    // ops draft sorts the English report the same way as the Russian one
    const { isDiscoverDataLine } = await import('./ops-run.js');
    expect(e.result.report.filter(isDiscoverDataLine).length).toBe(r.result.report.filter(isDiscoverDataLine).length);
  });
});

describe('--lang en: ops apply-fit', () => {
  const FX = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
  it('the step lines and warnings are English; the model is the same as in ru apart from text', async () => {
    const dir = tmp();
    const src = join(dir, 'visits.csv'); writeFileSync(src, latin(readFileSync(join(FX, 'draft', 'clinic-4w.synth.csv'), 'utf-8')));
    const map = join(dir, 'visits.map.json'); writeFileSync(map, JSON.stringify(latinize(JSON.parse(readFileSync(join(FX, 'import', 'clinic-visits.map.json'), 'utf-8')))));
    const j = join(dir, 'journal.csv');
    expect((await run(['import', src, '--adapter', 'csv', '--map', map, '--out', j, '--report', join(dir, 'imp.json')])).code).toBe(0);
    expect((await run(['discover', j, '--out', join(dir, 'draft.json'), '--holdout', '0.25', '--fit-out', join(dir, 'fits.json'), '--lang', 'en'])).code).toBe(0);
    const go = (lang: string[], tag: string) => run(['apply-fit', join(dir, 'draft.json'), '--fits', join(dir, 'fits.json'), '--out', join(dir, `${tag}.json`), '--shape', 'auto', ...lang]);
    const en = await go(['--lang', 'en'], 'en');
    const ru = await go([], 'ru');
    expect(en.code).toBe(ru.code);
    expect(cyrLines(en.err)).toEqual([]);
    expect(cyrLines(ru.err).length).toBeGreaterThan(0);
    const e = JSON.parse(en.out) as { status: string; warnings: Array<{ code: string; text: string }>; result: { rows: Array<{ step: string; status: string; to?: string; why: string }> } };
    const r = JSON.parse(ru.out) as typeof e;
    expect(e.result.rows.map((x) => x.why).filter((w) => CYR.test(w))).toEqual([]);
    expect(e.result.rows.map((x) => [x.step, x.status, x.to])).toEqual(r.result.rows.map((x) => [x.step, x.status, x.to]));
    expect([e.status, e.warnings.map((w) => w.code)]).toEqual([r.status, r.warnings.map((w) => w.code)]);
    const model = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf-8'), (k, v: unknown) => (k === 'source' || k === 'note' || k === 'text' || k === 'label' ? '' : v)) as unknown;
    expect(model('en.json')).toEqual(model('ru.json'));
    expect(cyrLines(readFileSync(join(dir, 'en.json'), 'utf-8'))).toEqual([]);
  });
});

describe('--lang en: ops draft', () => {
  const FX = fileURLToPath(new URL('./__fixtures__/', import.meta.url));
  it('the stage lines and the draft report are English; numbers, statuses and the model package match ru', async () => {
    const dir = tmp();
    const src = join(dir, 'visits.csv'); writeFileSync(src, latin(readFileSync(join(FX, 'draft', 'clinic-4w.synth.csv'), 'utf-8')));
    const map = join(dir, 'visits.map.json'); writeFileSync(map, JSON.stringify(latinize(JSON.parse(readFileSync(join(FX, 'import', 'clinic-visits.map.json'), 'utf-8')))));
    const go = (lang: string[], tag: string) => run(['draft', src, '--adapter', 'csv', '--map', map, '--dir', join(dir, tag), '--R', '3', '--no-voi', ...lang]);
    const en = await go(['--lang', 'en'], 'en');
    const ru = await go([], 'ru');
    expect(en.code).toBe(ru.code);
    expect(cyrLines(en.err)).toEqual([]);
    expect(cyrLines(ru.err).length).toBeGreaterThan(0);
    // backtest verdict values are stored codes (Russian); everything else in the report is English
    const report = (tag: string) => readFileSync(join(dir, tag, 'draft-report.json'), 'utf-8');
    expect(cyrLines(report('en')).filter((l) => !/"verdict": "/.test(l))).toEqual([]);
    // the same structure, numbers and codes: only the text differs
    const shape = (f: string) => JSON.parse(f, (k, v: unknown) => (k === 'ms' || k === 'totalMs' || k === 'withinDay' ? undefined : typeof v === 'string' && k !== 'status' && k !== 'verdict' && k !== 'kind' && k !== 'id' && k !== 'path' ? '' : v)) as unknown;
    expect(shape(report('en'))).toEqual(shape(report('ru')));
    const pkg = (tag: string) => shape(readFileSync(join(dir, tag, 'model-package.json'), 'utf-8'));
    expect(pkg('en')).toEqual(pkg('ru'));
  }, 120_000);
});

describe('--lang en: texts other code recognises', () => {
  it('the "no prices set" note is recognised in both languages (onepager hides tutorial money by it)', () => {
    for (const lang of ['ru', 'en'] as const) {
      setLang(lang);
      const note = trainingPricesNote(DEFAULT_ECONOMICS);
      expect(note !== null && startsWithPair(note, NO_PRICES_NOTE)).toBe(true);
    }
    setLang('ru');
  });
});
