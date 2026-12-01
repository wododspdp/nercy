/**
 * `ops connect` (v5 Э1, minimal): which sources of <workspace>/connect.json are reachable through their adapter's
 * contract; sources.md gets one generated block, the founder's notes around it stay; nothing is written outside.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain, toJson } from './ops-run.js';

const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const schema = (f: string): object => JSON.parse(readFileSync(join(CONTRACT, f), 'utf8')) as object;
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
