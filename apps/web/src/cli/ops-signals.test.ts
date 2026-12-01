/**
 * `ops scan`, `ops signals`, `ops rescan`, `ops answers` (v5 Э1): the envelope per contract/output.schema.json,
 * signals.json per schema/signals.schema.json, cards.md (blind zones first, escaped source text), --json / text,
 * --lang en, argument and input errors, and the synthetic case docs/cases/synthetic-signals reproduced bit for bit.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain, toJson } from './ops-run.js';
import { exportOf, rolesOf, type Msg } from '../logic/signals/__fixtures__/chat.js';

const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const CASE = fileURLToPath(new URL('../../../../docs/cases/synthetic-signals/', import.meta.url));
const SCHEMA = fileURLToPath(new URL('../../../../schema/', import.meta.url));
const schema = (f: string): object => JSON.parse(readFileSync(join(existsSync(join(SCHEMA, f)) ? SCHEMA : CONTRACT, f), 'utf8')) as object;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
ajv.addSchema(schema('signal-card.schema.json'));
const outCheck = ajv.compile(schema('output.schema.json'));
const signalsCheck = ajv.compile(schema('signals.schema.json'));
const conforms = (d: unknown): string | true => (outCheck(JSON.parse(toJson(d))) ? true : ajv.errorsText(outCheck.errors));
const CYR = /[Ѐ-ӿ]/;

interface Env { status: string; code: number; meta: { tool: string }; errors: Array<{ code: string; path?: string }>; warnings: Array<{ code: string; text: string; path: string }>; result?: Record<string, unknown> }
const run = async (argv: string[]): Promise<{ code: number; err: string; out: string; env: () => Env }> => {
  const err: string[] = []; const out: string[] = [];
  const code = await opsMain(argv, (s) => err.push(s), (s) => out.push(s));
  const o = out.join('');
  return { code, err: err.join('\n'), out: o, env: () => JSON.parse(o) as Env };
};

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'ops-sig-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const A = (id: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ id, trigger: 'stage changed', action: 'sends reminder', writes: [], notifies: [], account: 'service', evidence: [{ source: 'crm', ref: `robot:${id}`, fact: 'robot card' }], ...o });
const MAP = (autos: unknown[]): string => JSON.stringify({ kind: 'automation_map', version: 1, automations: autos });
const BASE = [
  A('watch-pay', { title: 'payment watch', kind: 'watch', notifies: [{ kind: 'person', id: 'OWN' }], account: 'OWN' }),
  A('sheet-sync', { title: 'sheet sync', kind: 'integration', notifies: [{ kind: 'chat', id: 'CH-work' }, { kind: 'person', id: 'M1' }], account: 'OWN' }),
  A('nightly', { title: 'nightly export', kind: 'cron', account: 'unknown' }),
];

describe('ops scan', () => {
  it('a file: ok, summary counts, the normalised map in result; envelope by the output schema', async () => {
    const d = tmp(); const f = join(d, 'map.json'); writeFileSync(f, MAP(BASE));
    const r = await run(['scan', '--in', f, '--json']);
    expect(r.code).toBe(0);
    const e = r.env();
    expect([e.status, e.meta.tool]).toEqual(['ok', 'ops scan']);
    expect(e.result!['summary']).toMatchObject({ automations: 3, noRecipient: 1, singleRecipient: 1, personalAccount: 2, unknownAccount: 1, accounts: ['OWN'] });
    expect((e.result!['map'] as { automations: Array<{ id: string }> }).automations.map((a) => a.id)).toEqual(['nightly', 'sheet-sync', 'watch-pay']);
    expect(conforms(e)).toBe(true);
  });
  it('a folder: maps merged, other JSON skipped with W_SCAN_SKIPPED; --out writes the normalised map', async () => {
    const d = tmp(); const src = join(d, 'scan'); mkdirSync(src);
    writeFileSync(join(src, 'crm.json'), MAP(BASE.slice(0, 2)));
    writeFileSync(join(src, 'server.json'), MAP(BASE.slice(2)));
    writeFileSync(join(src, 'trace.json'), JSON.stringify({ kind: 'manual_map', version: 1, entries: [] }));
    const out = join(d, 'automation_map.json');
    const r = await run(['scan', '--in', src, '--out', out, '--json']);
    const e = r.env();
    expect(e.status).toBe('ok');
    expect(e.result!['files']).toEqual(['crm.json', 'server.json']);
    expect(e.warnings.map((w) => w.code)).toContain('W_SCAN_SKIPPED');
    expect((JSON.parse(readFileSync(out, 'utf8')) as { automations: unknown[] }).automations).toHaveLength(3);
    expect(e.result!['map']).toBeUndefined();
  });
  it('text mode by default prints the summary in words', async () => {
    const d = tmp(); const f = join(d, 'map.json'); writeFileSync(f, MAP(BASE));
    const r = await run(['scan', '--in', f]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('3');
    expect(r.out).toMatch(/учётк/);
  });
  it('errors: no --in (2), unreadable (2), bad shape (1), duplicate id across files (1), empty folder (refused)', async () => {
    expect((await run(['scan', '--json'])).env().errors[0]!.code).toBe('E_ARGS');
    const miss = await run(['scan', '--in', 'no-such.json', '--json']);
    expect([miss.code, miss.env().errors[0]!.code]).toEqual([2, 'E_READ']);
    const d = tmp(); const f = join(d, 'bad.json'); writeFileSync(f, MAP([A('x', { account: 'Ann Lee' })]));
    const bad = await run(['scan', '--in', f, '--json']);
    expect([bad.code, bad.env().errors[0]!.code, bad.env().errors[0]!.path]).toEqual([1, 'E_SCAN_SCHEMA', '/automations/0/account']);
    const two = join(d, 'two'); mkdirSync(two);
    writeFileSync(join(two, 'a.json'), MAP([A('x')])); writeFileSync(join(two, 'b.json'), MAP([A('x')]));
    expect((await run(['scan', '--in', two, '--json'])).env().errors[0]!.code).toBe('E_SCAN_DUP_ID');
    const empty = join(d, 'empty'); mkdirSync(empty);
    const em = await run(['scan', '--in', empty, '--json']);
    expect([em.code, em.env().status, em.env().errors[0]!.code]).toEqual([1, 'refused', 'E_SCAN_EMPTY']);
  });
});

const ROLES = rolesOf({ OWN: { role: 'owner', chat: ['Olga Owner'] }, M1: { role: 'master', chat: ['Mark One'] }, ACC: { role: 'acc', chat: ['@acc_synth'] } });
const CHAT: Msg[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ id: i + 1, from: 'OrderBot', text: `order ${i} overdue` })),
  ...Array.from({ length: 6 }, (_, i) => ({ id: 50 + i, from: i % 2 === 0 ? 'Olga Owner' : 'Mark One', text: 'ask', mention: '@acc_synth' })),
];

async function intakeFile(d: string): Promise<string> {
  writeFileSync(join(d, 'result.json'), exportOf(CHAT)); writeFileSync(join(d, 'roles.json'), ROLES);
  const ev = join(d, 'evidence.json');
  const r = await run(['intake', 'chat', join(d, 'result.json'), '--roles', join(d, 'roles.json'), '--work-days', '1-7', '--out', ev]);
  expect(r.code).toBe(0);
  return ev;
}

describe('ops signals', () => {
  it('scan + intake → signals.json (schema) and cards.md in --out; envelope summary and E_SIGNAL_NO_DATA warnings', async () => {
    const d = tmp(); const f = join(d, 'map.json'); writeFileSync(f, MAP(BASE));
    const ev = await intakeFile(d);
    const out = join(d, 'out');
    const r = await run(['signals', '--scan', f, '--intake', ev, '--out', out, '--json']);
    expect(r.code).toBe(0);
    const e = r.env();
    expect(conforms(e)).toBe(true);
    const doc = JSON.parse(readFileSync(join(out, 'signals.json'), 'utf8')) as { cards: Array<{ signal: string }>; coverage: Array<{ signal: string; status: string }> };
    expect(signalsCheck(doc) ? true : ajv.errorsText(signalsCheck.errors)).toBe(true);
    // only P1 and P7 are implemented (the owner's "depth first"); the intake signals are a skeleton without cards
    expect([...new Set(doc.cards.map((c) => c.signal))].sort()).toEqual(['P1', 'P7']);
    expect(existsSync(join(out, 'cards.md'))).toBe(true);
    // P2 needs the chat events themselves (who signalled, who answered): an intake evidence.json is not enough
    expect(e.warnings.filter((w) => w.code === 'E_SIGNAL_NO_DATA').map((w) => w.path)).toEqual(['/P2', '/P3', '/P4', '/P8', '/P9', '/P10', '/P11', '/P12']);
    expect(e.warnings.filter((w) => w.code === 'W_SIGNAL_SKELETON').map((w) => w.path)).toEqual(['/P5', '/P6']);
    expect(e.result!['summary']).toMatchObject({ cards: doc.cards.length, status: { fixedShare: 0, acceptedRiskShare: 0 } });
    const md = readFileSync(join(out, 'cards.md'), 'utf8');
    expect(md.split('\n').find((l) => l.startsWith('## '))).toBe('## Слепые зоны');
    expect(md).toMatch(/данных нет:\*\*\n {2}- журнал действий \\\(trace\\\) — не подключено/);
  });
  it('without --out the document and the markdown are in the result; --top limits cards.md', async () => {
    const d = tmp(); const f = join(d, 'map.json'); writeFileSync(f, MAP(BASE));
    const r = await run(['signals', '--scan', f, '--top', '1', '--json']);
    const e = r.env();
    expect((e.result!['signals'] as { kind: string }).kind).toBe('signals');
    expect((e.result!['markdown'] as string).match(/^### /gm)).toHaveLength(1);
  });
  it('--params overrides a threshold; a bad params file is invalid', async () => {
    const d = tmp(); const f = join(d, 'map.json'); writeFileSync(f, MAP(BASE));
    const pf = join(d, 'p.json'); writeFileSync(pf, JSON.stringify({ P7: { includeUnknown: false } }));
    const r = await run(['signals', '--scan', f, '--params', pf, '--json']);
    const cards = (r.env().result!['signals'] as { cards: Array<{ key: string }> }).cards.map((c) => c.key);
    expect(cards).not.toContain('P7:unknown');
    writeFileSync(pf, JSON.stringify({ P7: { nope: 1 } }));
    const b = await run(['signals', '--scan', f, '--params', pf, '--json']);
    expect([b.code, b.env().errors[0]!.code]).toEqual([1, 'E_SIGNALS_PARAMS']);
  });
  it('no input at all → E_ARGS; a non-evidence file as --intake → E_SIGNALS_INTAKE', async () => {
    expect((await run(['signals', '--json'])).env().errors[0]!.code).toBe('E_ARGS');
    const d = tmp(); const f = join(d, 'x.json'); writeFileSync(f, '{"kind":"nope"}');
    expect((await run(['signals', '--intake', f, '--json'])).env().errors[0]!.code).toBe('E_SIGNALS_INTAKE');
  });
  it('--lang en: text, cards.md and card texts carry no Cyrillic (Latin fixtures)', async () => {
    const d = tmp(); const f = join(d, 'map.json'); writeFileSync(f, MAP(BASE));
    const ev = await intakeFile(d);
    const out = join(d, 'out');
    const r = await run(['signals', '--scan', f, '--intake', ev, '--out', out, '--lang', 'en']);
    expect(r.code).toBe(0);
    expect(r.out.split('\n').filter((l) => CYR.test(l))).toEqual([]);
    expect(readFileSync(join(out, 'cards.md'), 'utf8').split('\n').filter((l) => CYR.test(l))).toEqual([]);
    expect(readFileSync(join(out, 'signals.json'), 'utf8').split('\n').filter((l) => CYR.test(l))).toEqual([]);
    const s = await run(['scan', '--in', f, '--lang', 'en']);
    expect(s.out.split('\n').filter((l) => CYR.test(l))).toEqual([]);
  });
});

describe('ops rescan', () => {
  it('a fixed automation disappears, a new one appears; a run without scan leaves cards unchecked', async () => {
    const d = tmp();
    const f1 = join(d, 'm1.json'); writeFileSync(f1, MAP(BASE));
    const fixed = BASE.map((a) => (a['id'] === 'watch-pay' ? { ...a, notifies: [{ kind: 'chat', id: 'CH-work' }, { kind: 'person', id: 'OWN' }] } : a));
    const f2 = join(d, 'm2.json'); writeFileSync(f2, MAP([...fixed, A('new-hook', { kind: 'webhook', notifies: [{ kind: 'chat', id: 'CH-work' }], account: 'M1' })]));
    await run(['signals', '--scan', f1, '--out', join(d, 'a')]);
    await run(['signals', '--scan', f2, '--out', join(d, 'b')]);
    const r = await run(['rescan', '--before', join(d, 'a', 'signals.json'), '--after', join(d, 'b', 'signals.json'), '--json']);
    expect(r.code).toBe(0);
    const e = r.env();
    expect(conforms(e)).toBe(true);
    const keys = (k: string): string[] => (e.result![k] as Array<{ key: string }>).map((c) => c.key);
    expect(keys('gone')).toEqual(['P1:watch-pay']);
    expect(keys('appeared')).toEqual(['P7:M1']);
    expect(keys('unchecked')).toEqual([]);
    const ev = await intakeFile(d);
    await run(['signals', '--intake', ev, '--out', join(d, 'c')]);
    const u = (await run(['rescan', '--before', join(d, 'a', 'signals.json'), '--after', join(d, 'c', 'signals.json'), '--json'])).env();
    expect((u.result!['gone'] as unknown[]).length).toBe(0);
    expect((u.result!['unchecked'] as unknown[]).length).toBeGreaterThan(0);
    expect(u.warnings.map((w) => w.code)).toContain('W_RESCAN_UNCHECKED');
  });
  it('errors: missing flags (2), not a signals.json (1)', async () => {
    expect((await run(['rescan', '--before', 'x.json', '--json'])).env().errors[0]!.code).toBe('E_ARGS');
    const d = tmp(); const f = join(d, 'x.json'); writeFileSync(f, MAP(BASE));
    const r = await run(['rescan', '--before', f, '--after', f, '--json']);
    expect([r.code, r.env().errors[0]!.code]).toEqual([1, 'E_RESCAN_SHAPE']);
  });
});

describe('ops answers', () => {
  const HEAD = 'card,status,reason,by,date,decided_by,why,review_by\n';
  async function before(d: string): Promise<string> {
    const f = join(d, 'm1.json'); writeFileSync(f, MAP(BASE));
    expect((await run(['signals', '--scan', f, '--out', join(d, 'a')])).code).toBe(0);
    return join(d, 'a', 'signals.json');
  }
  it('statuses change with a reason; rejected rows are warnings; cards stay; output is valid and the input untouched', async () => {
    const d = tmp(); const s = await before(d);
    const form = join(d, 'answers.csv');
    writeFileSync(form, `${HEAD}P1:watch-pay,confirmed,owner says only he gets it,OWN,2026-12-02,,,\nP7:unknown,false,,OWN,2026-12-02,,,\nP7:OWN,fixed,moved to service,OWN,2026-12-02,,,\nP1:nightly,accepted_risk,export nobody reads,OWN,2026-12-02,OWN,a weekly export,2027-03-01\n`);
    const inBefore = readFileSync(s, 'utf8');
    const r = await run(['answers', '--signals', s, '--form', form, '--out', join(d, 'b'), '--json']);
    expect(r.code).toBe(0);
    const e = r.env();
    expect(conforms(e)).toBe(true);
    expect(e.meta.tool).toBe('ops answers');
    expect(e.warnings.map((w) => w.code)).toEqual(['E_ANSWERS_REASON', 'E_ANSWERS_FIXED']);
    expect(e.result!['summary']).toMatchObject({ applied: 2, rejected: 2, status: { fixedShare: 0, acceptedRiskShare: 0.25 } });
    const doc = JSON.parse(readFileSync(join(d, 'b', 'signals.json'), 'utf8')) as { cards: Array<{ key: string; status: string }> };
    expect(signalsCheck(doc) ? true : ajv.errorsText(signalsCheck.errors)).toBe(true);
    expect(doc.cards).toHaveLength((JSON.parse(inBefore) as { cards: unknown[] }).cards.length);
    expect(readFileSync(s, 'utf8')).toBe(inBefore);
    expect(readFileSync(join(d, 'b', 'cards.md'), 'utf8')).toContain('accepted_risk): 1 (25 %)');
  });
  it('fixed is accepted only with a rescan envelope where the key is gone', async () => {
    const d = tmp(); const s = await before(d);
    const fixed = BASE.map((a) => (a['id'] === 'watch-pay' ? { ...a, notifies: [{ kind: 'chat', id: 'CH-work' }, { kind: 'person', id: 'OWN' }] } : a));
    const f2 = join(d, 'm2.json'); writeFileSync(f2, MAP(fixed));
    await run(['signals', '--scan', f2, '--out', join(d, 'c')]);
    const rs = join(d, 'rescan.json');
    expect((await run(['rescan', '--before', s, '--after', join(d, 'c', 'signals.json'), '--out', rs])).code).toBe(0);
    const form = join(d, 'answers.csv'); writeFileSync(form, `${HEAD}P1:watch-pay,fixed,work chat added,OWN,2026-12-09,,,\n`);
    const e = (await run(['answers', '--signals', s, '--form', form, '--rescan', rs, '--json'])).env();
    expect(e.result!['summary']).toMatchObject({ applied: 1, rejected: 0, status: { fixedShare: 0.25 } });
    const bad = await run(['answers', '--signals', s, '--form', form, '--rescan', form, '--json']);
    expect([bad.code, bad.env().errors[0]!.code]).toEqual([1, 'E_ANSWERS_RESCAN']);
  });
  it('errors: missing flags (2); --out onto the input folder (2); a bad form (1)', async () => {
    expect((await run(['answers', '--signals', 'x.json', '--json'])).env().errors[0]!.code).toBe('E_ARGS');
    const d = tmp(); const s = await before(d);
    const form = join(d, 'f.csv'); writeFileSync(form, 'card,status\nP1:watch-pay,asked\n');
    const same = await run(['answers', '--signals', s, '--form', form, '--out', join(d, 'a'), '--json']);
    expect([same.code, same.env().errors[0]!.code]).toEqual([2, 'E_ARGS']);
    const bad = await run(['answers', '--signals', s, '--form', form, '--json']);
    expect([bad.code, bad.env().errors[0]!.code]).toEqual([1, 'E_ANSWERS_FORM']);
  });
  it('source text is data: markdown/HTML in a title is escaped in cards.md, control characters gone from the terminal', async () => {
    const d = tmp(); const f = join(d, 'm.json');
    writeFileSync(f, MAP([A('evil', { title: '<script>alert(1)</script> [x](http://e.test)\u001b[2J', notifies: [{ kind: 'person', id: 'OWN' }] })]));
    const r = await run(['signals', '--scan', f, '--out', join(d, 'o')]);
    expect(r.out).not.toContain('\u001b');
    const md = readFileSync(join(d, 'o', 'cards.md'), 'utf8');
    expect(md).not.toContain('<script>');
    expect(md).not.toContain('](http');
    expect(md).toContain('&lt;script&gt;');
  });
});

describe('synthetic case docs/cases/synthetic-signals', () => {
  const rec = (...p: string[]): string => readFileSync(join(CASE, ...p), 'utf8').replace(/\r\n/g, '\n');
  it('the recorded outputs equal a live run of scan → signals → rescan → answers; only P1 and P7 fire', async () => {
    const d = tmp();
    const a = join(d, 'before'); const b = join(d, 'after'); const ans = join(d, 'answered');
    expect((await run(['signals', '--scan', join(CASE, 'automation_map.json'), '--out', a])).code).toBe(0);
    expect(readFileSync(join(a, 'signals.json'), 'utf8')).toBe(rec('out', 'before', 'signals.json'));
    expect(readFileSync(join(a, 'cards.md'), 'utf8')).toBe(rec('out', 'before', 'cards.md'));
    expect((await run(['signals', '--scan', join(CASE, 'automation_map.after.json'), '--out', b])).code).toBe(0);
    const rs = join(d, 'rescan.json');
    expect((await run(['rescan', '--before', join(a, 'signals.json'), '--after', join(b, 'signals.json'), '--out', rs])).code).toBe(0);
    const r = await run(['answers', '--signals', join(a, 'signals.json'), '--form', join(CASE, 'answers.csv'), '--rescan', rs, '--out', ans]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(rec('out', 'answers.txt'));
    expect(readFileSync(join(ans, 'signals.json'), 'utf8')).toBe(rec('out', 'answered', 'signals.json'));
    expect(readFileSync(join(ans, 'cards.md'), 'utf8')).toBe(rec('out', 'answered', 'cards.md'));
    const doc = JSON.parse(readFileSync(join(a, 'signals.json'), 'utf8')) as { cards: Array<{ signal: string }> };
    expect([...new Set(doc.cards.map((c) => c.signal))].sort()).toEqual(['P1', 'P7']);
  });
  it('v2 workspace ws/: connect --repeat → signals --ws equals the recorded ws.out/; severity from the volume and the flow', async () => {
    const d = tmp(); const w = join(d, 'ws');
    cpSync(join(CASE, 'ws'), w, { recursive: true });
    const c = await run(['connect', w, '--repeat', '--json']);
    expect(c.code).toBe(0);
    expect((c.env().result!['sources'] as Array<{ id: string; status: string }>).map((s) => [s.id, s.status])).toEqual([['crm', 'connected'], ['chat', 'connected'], ['till', 'unchecked']]);
    expect(readFileSync(join(w, 'sources.md'), 'utf8')).toBe(rec('ws.out', 'sources.md'));
    const out = join(d, 'out');
    expect((await run(['signals', '--ws', w, '--date', '2026-11-30', '--out', out])).code).toBe(0);
    expect(readFileSync(join(out, 'signals.json'), 'utf8')).toBe(rec('ws.out', 'signals.json'));
    expect(readFileSync(join(out, 'cards.md'), 'utf8')).toBe(rec('ws.out', 'cards.md'));
    const doc = JSON.parse(readFileSync(join(out, 'signals.json'), 'utf8')) as { cards: Array<{ key: string; severity: string }>; blind: Array<{ kind: string; source?: string }> };
    expect(signalsCheck(doc) ? true : ajv.errorsText(signalsCheck.errors)).toBe(true);
    expect(doc.cards.map((c) => `${c.key}:${c.severity}`)).toEqual(expect.arrayContaining(['P7:OWN:high', 'P1:pay-watch:high', 'P1:nightly-backup:high', 'P7:M2:medium', 'P2:B1:unknown']));
    expect(doc.blind[0]).toMatchObject({ kind: 'source', source: 'till' });
    // the chat export's names never reach the schema; only the local code map holds them
    expect(readFileSync(join(w, 'adapters', 'chat', 'schema.json'), 'utf8')).not.toMatch(/Olga|Mark|Maya|Stock Alert|lunch/);
  });
});
