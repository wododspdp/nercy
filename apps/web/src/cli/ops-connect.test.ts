/**
 * `ops connect` (v5 Э1, minimal): which sources of <workspace>/connect.json are reachable through their adapter's
 * contract; sources.md gets one generated block, the founder's notes around it stay; nothing is written outside.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain, toJson } from './ops-run.js';

const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const SCHEMA = fileURLToPath(new URL('../../../../schema/', import.meta.url));
const schema = (f: string): object => JSON.parse(readFileSync(join(existsSync(join(SCHEMA, f)) ? SCHEMA : CONTRACT, f), 'utf8')) as object;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const outCheck = ajv.compile(schema('output.schema.json'));
const connectCheck = ajv.compile(schema('connect.schema.json'));

interface Env { status: string; code: number; meta: { tool: string }; errors: Array<{ code: string; path?: string }>; warnings: Array<{ code: string }>; result?: Record<string, unknown> }
const run = async (argv: string[]): Promise<{ code: number; out: string; env: () => Env }> => {
  const out: string[] = [];
  const code = await opsMain(argv, () => undefined, (s) => out.push(s));
  return { code, out: out.join(''), env: () => JSON.parse(out.join('')) as Env };
};
const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'ops-con-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const MAP = JSON.stringify({ kind: 'automation_map', version: 1, automations: [{ id: 'a', trigger: 't', action: 'x', writes: [], notifies: [], account: 'service', evidence: [] }] });
const CONNECT = {
  kind: 'connect', version: 1, sources: [
    { id: 'crm-robots', kind: 'scan', adapter: 'automation_map', path: 'data/scan' },
    { id: 'manual', kind: 'trace', adapter: 'manual_map', path: 'data/trace.json' },
    { id: 'chat', kind: 'intake', adapter: 'ops_intake', path: 'data/evidence.json' },
    { id: 'till', kind: 'cash', adapter: 'none', path: 'data/cash.csv' },
  ],
};

function ws(): string {
  const d = tmp();
  mkdirSync(join(d, 'data', 'scan'), { recursive: true });
  writeFileSync(join(d, 'data', 'scan', 'crm.json'), MAP);
  writeFileSync(join(d, 'data', 'trace.json'), '{"kind":"manual_map","version":1,"entries":"nope"}');
  writeFileSync(join(d, 'connect.json'), JSON.stringify(CONNECT));
  writeFileSync(join(d, 'sources.md'), '# Sources\n\nfounder note: the till is a paper book\n');
  return d;
}

describe('ops connect', () => {
  it('the connect.json example conforms to the schema', () => {
    expect(connectCheck(CONNECT) ? true : ajv.errorsText(connectCheck.errors)).toBe(true);
  });
  it('statuses per source, runnable signals, envelope by the output schema', async () => {
    const d = ws();
    const r = await run(['connect', d, '--json']);
    expect(r.code).toBe(0);
    const e = r.env();
    expect(outCheck(JSON.parse(toJson(e))) ? true : ajv.errorsText(outCheck.errors)).toBe(true);
    expect(e.meta.tool).toBe('ops connect');
    const st = (e.result!['sources'] as Array<{ id: string; status: string }>).map((s) => [s.id, s.status]);
    expect(st).toEqual([['crm-robots', 'connected'], ['manual', 'invalid'], ['chat', 'missing'], ['till', 'unchecked']]);
    expect(e.result!['connected']).toEqual(['scan']);
    expect(e.result!['signals']).toMatchObject({ ready: ['P1', 'P7'] });
  });
  it('sources.md: one generated block between markers, the founder note kept; rerun replaces the block', async () => {
    const d = ws();
    await run(['connect', d]);
    writeFileSync(join(d, 'data', 'trace.json'), '{"kind":"manual_map","version":1,"entries":[]}');
    await run(['connect', d]);
    const md = readFileSync(join(d, 'sources.md'), 'utf8');
    expect(md).toContain('founder note: the till is a paper book');
    expect(md.match(/<!-- ops connect: begin -->/g)).toHaveLength(1);
    expect(md).toMatch(/manual.*connected/);
    expect(readdirSync(d).sort()).toEqual(['connect.json', 'data', 'sources.md']);
  });
  it('a path outside the workspace → E_CONNECT_PATH; no connect.json → E_CONNECT_MISSING; bad shape → E_CONNECT_SCHEMA', async () => {
    const d = ws();
    writeFileSync(join(d, 'connect.json'), JSON.stringify({ ...CONNECT, sources: [{ id: 'x', kind: 'scan', adapter: 'automation_map', path: '../secret' }] }));
    const p = await run(['connect', d, '--json']);
    expect([p.code, p.env().errors[0]!.code]).toEqual([1, 'E_CONNECT_PATH']);
    writeFileSync(join(d, 'connect.json'), JSON.stringify({ ...CONNECT, sources: [{ id: 'x', kind: 'scan', adapter: 'automation_map', path: 'C:/abs' }] }));
    expect((await run(['connect', d, '--json'])).env().errors[0]!.code).toBe('E_CONNECT_PATH');
    writeFileSync(join(d, 'connect.json'), JSON.stringify({ kind: 'connect', version: 1, sources: [{ id: 'x' }] }));
    expect((await run(['connect', d, '--json'])).env().errors[0]!.code).toBe('E_CONNECT_SCHEMA');
    const empty = tmp();
    const m = await run(['connect', empty, '--json']);
    expect([m.code, m.env().errors[0]!.code]).toEqual([2, 'E_CONNECT_MISSING']);
    expect((await run(['connect', '--json'])).env().errors[0]!.code).toBe('E_ARGS');
  });
});

/* ── v2: adapters and the checks of section 3.2 ─────────────────────── */

const TG = (msgs: unknown[]): string => JSON.stringify({ name: 'ops', type: 'private_group', id: 7, messages: msgs });
const tgMsg = (id: number, from: string, fromId: string, o: Record<string, unknown> = {}): Record<string, unknown> => ({ id, type: 'message', date: `2026-11-0${1 + (id % 8)}T10:00:00`, from, from_id: fromId, text: 'x', ...o });
// key-like strings are built at run time: no literal that looks like a key ever sits in the repository
const FAKE_BEARER = `Be${'arer'} ${'abcd'.repeat(8)}0123`;
const FAKE_BOT = `${'12345'.repeat(2)}:${'AAEh'.repeat(8)}x1`;

function ws2(extra: Array<Record<string, unknown>> = []): string {
  const d = tmp();
  mkdirSync(join(d, 'in'), { recursive: true });
  writeFileSync(join(d, 'in', 'chat.json'), TG([tgMsg(1, 'Alert bot', 'user9'), tgMsg(2, 'Ann Lee', 'user1', { reply_to_message_id: 1 })]));
  writeFileSync(join(d, 'connect.json'), JSON.stringify({ kind: 'connect', version: 2, sources: [{ id: 'chat', adapter: 'telegram_json', input: 'in/chat.json', repeat: true }, ...extra] }));
  return d;
}
const ok2 = (): { schema: Record<string, unknown>; manifest: Record<string, unknown> } => ({
  schema: { kind: 'nercy_schema', version: 2, source: 'own', automations: [{ id: 'job', kind: 'cron', trigger: 't', action: 'a', writes: [], notifies: [], account: 'unknown', volume: null, evidence: [{ source: 'own', ref: 'crontab:1', fact: 'f' }] }], performers: [], accounts: [], recipients: [], events: [] },
  manifest: { kind: 'adapter_manifest', version: 1, adapter: { name: 'own', version: '1' }, deterministic: true, period: { from: '2026-11-01', to: '2026-11-30' }, files: ['schema.json'], read: [{ what: 'crontab', ref: 'crontab', count: 1 }], not_read: [], volume: { records: 1 }, masking: { persons: 'none', secrets: 'none' }, flow: null },
});
const ownFiles = (d: string, f: (x: ReturnType<typeof ok2>) => void = () => undefined): void => {
  const x = ok2(); f(x);
  mkdirSync(join(d, 'adapters', 'own'), { recursive: true });
  writeFileSync(join(d, 'adapters', 'own', 'schema.json'), JSON.stringify(x.schema));
  writeFileSync(join(d, 'adapters', 'own', 'manifest.json'), JSON.stringify(x.manifest));
};
type Row = { id: string; status: string; kind: string; detail: string; checks: Record<string, string> };
const rows = (e: Env): Row[] => e.result!['sources'] as Row[];
const auto0 = (x: ReturnType<typeof ok2>): Record<string, unknown> => (x.schema['automations'] as Array<Record<string, unknown>>)[0]!;

describe('ops connect v2', () => {
  it('a built-in adapter runs on the input, every check passes, the output lands in adapters/<id>; names stay in codes.json', async () => {
    const d = ws2();
    const r = await run(['connect', d, '--json']);
    expect(r.code).toBe(0);
    const e = r.env();
    expect(outCheck(JSON.parse(toJson(e))) ? true : ajv.errorsText(outCheck.errors)).toBe(true);
    expect(rows(e)[0]).toMatchObject({ id: 'chat', status: 'connected', kind: 'scan+chat', checks: { schema: 'ok', manifest: 'ok', evidence: 'ok', secrets: 'ok', pii: 'ok', codes: 'ok', volume: 'ok', repeat: 'ok' } });
    expect(e.result!['signals']).toMatchObject({ ready: ['P1', 'P2', 'P7'] });
    expect(readdirSync(join(d, 'adapters', 'chat')).sort()).toEqual(['codes.json', 'manifest.json', 'schema.json']);
    expect(readFileSync(join(d, 'adapters', 'chat', 'schema.json'), 'utf8')).not.toContain('Ann');
    expect(readFileSync(join(d, 'adapters', 'chat', 'codes.json'), 'utf8')).toContain('user1');
  });
  it('"files": an adapter of one\'s own is checked, not run; a key-like string, a name in a code field, a manifest gap → invalid, not in signals', async () => {
    const d = ws2([{ id: 'own', adapter: 'files' }]);
    ownFiles(d);
    expect(rows((await run(['connect', d, '--json'])).env())[1]).toMatchObject({ status: 'connected', checks: { repeat: 'skipped' } });
    const cases: Array<[string, (x: ReturnType<typeof ok2>) => void]> = [
      ['secrets', (x) => { auto0(x)['action'] = `curl -H "${FAKE_BEARER}"`; }],
      ['secrets', (x) => { auto0(x)['action'] = `bot ${FAKE_BOT}`; }],
      ['codes', (x) => { x.schema['performers'] = [{ code: 'Olga', kind: 'person', evidence: [{ source: 'own', ref: 'r', fact: 'f' }] }]; }],
      ['pii', (x) => { auto0(x)['title'] = `call +${'995'}${'555'}123456`; }],
      ['volume', (x) => { (x.manifest['volume'] as Record<string, unknown>)['records'] = 7; }],
      ['manifest', (x) => { delete x.manifest['not_read']; }],
      ['schema', (x) => { auto0(x)['evidence'] = []; }],
    ];
    for (const [check, f] of cases) {
      ownFiles(d, f);
      const row = rows((await run(['connect', d, '--json'])).env())[1]!;
      expect([check, row.status, row.checks[check]]).toEqual([check, 'invalid', 'fail']);
      // signals --ws re-checks and keeps the source out; it becomes a blind zone
      const s = await run(['signals', '--ws', d, '--json']);
      const doc = (s.env().result!['signals']) as { inputs: { sources: Array<{ id: string; status: string }> }; blind: Array<{ kind: string; source?: string }>; cards: Array<{ subject: string }> };
      expect(doc.inputs.sources.find((x) => x.id === 'own')!.status).toBe('invalid');
      expect(doc.blind.some((b) => b.kind === 'source' && b.source === 'own')).toBe(true);
      expect(doc.cards.some((c) => c.subject === 'job')).toBe(false);
    }
  });
  it('an adapter error or a missing input → not connected, and an earlier output is removed (never read stale)', async () => {
    const d = ws2();
    expect(rows((await run(['connect', d, '--json'])).env())[0]!.status).toBe('connected');
    writeFileSync(join(d, 'in', 'chat.json'), '{"nope": 1}');
    const r = rows((await run(['connect', d, '--json'])).env())[0]!;
    expect([r.status, r.detail]).toEqual(['invalid', expect.stringContaining('not a Telegram export')]);
    expect(readdirSync(join(d, 'adapters', 'chat'))).toEqual([]);
    rmSync(join(d, 'in'), { recursive: true });
    expect(rows((await run(['connect', d, '--json'])).env())[0]!.status).toBe('missing');
  });
  it('out outside the workspace → E_CONNECT_PATH; a v2 shape error → E_CONNECT_SCHEMA', async () => {
    const d = tmp();
    writeFileSync(join(d, 'connect.json'), JSON.stringify({ kind: 'connect', version: 2, sources: [{ id: 'x', adapter: 'files', out: '../x' }] }));
    expect((await run(['connect', d, '--json'])).env().errors[0]!.code).toBe('E_CONNECT_PATH');
    writeFileSync(join(d, 'connect.json'), JSON.stringify({ kind: 'connect', version: 2, sources: [{ id: 'x', adapter: 'teletype' }] }));
    expect((await run(['connect', d, '--json'])).env().errors[0]!.code).toBe('E_CONNECT_SCHEMA');
  });
});
