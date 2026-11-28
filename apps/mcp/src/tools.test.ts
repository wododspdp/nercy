/**
 * MCP tools with a stubbed CLI: the tool list, argument validation, path-traversal rejection, envelope passthrough,
 * "command missing in this version" for next/start/view. A real SDK client talks to the server over an in-memory
 * transport; the CLI is never spawned here (the real end-to-end call is in e2e.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createNercyServer, TOOL_NAMES, TRUST_RULES, isMissingCommand } from './tools.js';
import type { Runner, RunOutcome, ViewOutcome } from './runner.js';
import { findLocalUrl } from './runner.js';

const ENVELOPE_OK = { status: 'ok', code: 0, meta: { tool: 'ops validate', engine: '1.1.0', contract: '1.0.0', file: 'model.json' }, errors: [], warnings: [{ code: 'L007_PARAM_NO_SOURCE', level: 'warn', path: '/parameters', text: 'x' }] };
/** what the real CLI prints for a command it does not know (captured from `ops next … --json` on 3fad8cc) */
const UNKNOWN = (cmd: string) => ({ status: 'error', code: 2, meta: { tool: 'ops', engine: '1.1.0', contract: '1.0.0' }, errors: [{ code: 'E_ARGS', level: 'error', path: '/', text: `первым словом ожидалась команда «run», «validate», получено «${cmd}»` }], warnings: [] });

class StubRunner implements Runner {
  calls: string[][] = [];
  detached: string[][] = [];
  reply: (args: readonly string[]) => RunOutcome = () => ({ exitCode: 0, stdout: JSON.stringify(ENVELOPE_OK), stderr: '', timedOut: false });
  view: (args: readonly string[]) => ViewOutcome = () => ({ kind: 'started', url: 'http://127.0.0.1:5173/?picture=1', pid: 4242, log: 'view.log' });
  async run(args: readonly string[]) { this.calls.push([...args]); return this.reply(args); }
  async startDetached(args: readonly string[]) { this.detached.push([...args]); return this.view(args); }
}

let dir: string;
let ws: string;
let outside: string;
let loose: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'nercy-mcp-'));
  ws = join(dir, 'ws');
  outside = join(dir, 'outside');
  loose = join(dir, 'loose');
  for (const d of [ws, join(ws, 'variants'), outside, loose]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ws, 'nercy.json'), JSON.stringify({ nercyWorkspace: 1, model: 'model.json', createdAt: '2026-11-28T00:00:00Z' }));
  writeFileSync(join(ws, 'model.json'), '{}');
  writeFileSync(join(ws, 'variants', 'v1.json'), '{}');
  writeFileSync(join(outside, 'evil.json'), '{}');
  writeFileSync(join(loose, 'm.json'), '{}');
  // a junction inside the workspace that points out of it
  symlinkSync(outside, join(ws, 'link'), 'junction');
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

async function connect(stub: StubRunner, extra: { env?: NodeJS.ProcessEnv } = {}) {
  const server = createNercyServer({ runner: stub, cwd: dir, env: extra.env ?? {}, viewWaitMs: 50 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(b);
  return client;
}

const textOf = (r: unknown) => ((r as { content: Array<{ text: string }> }).content[0]!.text);

/** the SDK reports rejected arguments either as an isError result or as a thrown protocol error — both count */
async function rejects(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const r = await client.callTool({ name, arguments: args });
    expect(r.isError).toBe(true);
    return textOf(r);
  } catch (e) {
    return (e as Error).message;
  }
}

describe('tool list', () => {
  it('exposes exactly the INTERFACE.md tools, each with the trust rules and a schema', async () => {
    const client = await connect(new StubRunner());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect([...TOOL_NAMES].sort()).toEqual(['nercy_agent_fit', 'nercy_compare', 'nercy_explain', 'nercy_next', 'nercy_readiness', 'nercy_start', 'nercy_validate', 'nercy_view']);
    for (const t of tools) {
      expect(t.description).toContain(TRUST_RULES);
      expect(t.description).toMatch(/interval/);
      expect(t.description).toMatch(/gap is not zero/);
      expect(t.inputSchema.type).toBe('object');
    }
    const cmp = tools.find((t) => t.name === 'nercy_compare')!;
    expect(cmp.inputSchema.required).toContain('variants');
  });
});

describe('argument validation', () => {
  it('rejects wrong types and out-of-range numbers before spawning anything', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    await rejects(client, 'nercy_explain', { workspace: ws, R: 0 });
    await rejects(client, 'nercy_explain', { workspace: ws, R: 2.5 });
    await rejects(client, 'nercy_explain', { workspace: ws, seed: 'abc' });
    await rejects(client, 'nercy_compare', { workspace: ws, variants: [] });
    await rejects(client, 'nercy_compare', { workspace: ws, variants: ['variants/v1.json'], metric: '--out=x' });
    await rejects(client, 'nercy_agent_fit', { workspace: ws, metric: 'throughput' });
    await rejects(client, 'nercy_view', { workspace: ws, port: 80 });
    expect(stub.calls).toEqual([]);
  });

  it('requires exactly one of workspace / model', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    expect(await rejects(client, 'nercy_validate', {})).toMatch(/exactly one/);
    expect(await rejects(client, 'nercy_validate', { workspace: ws, model: join(ws, 'model.json') })).toMatch(/exactly one/);
    expect(await rejects(client, 'nercy_validate', { workspace: loose })).toMatch(/no nercy\.json/);
    expect(await rejects(client, 'nercy_validate', { model: join(ws, 'nope.json') })).toMatch(/does not exist/);
    expect(await rejects(client, 'nercy_readiness', { workspace: ws, metric: 'leadP95' })).toMatch(/voi=true/);
    expect(stub.calls).toEqual([]);
  });

  it('builds the CLI argument arrays (absolute paths, flags as separate items)', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    await client.callTool({ name: 'nercy_validate', arguments: { workspace: 'ws' } });
    await client.callTool({ name: 'nercy_explain', arguments: { model: join(ws, 'model.json'), noLevers: true, R: 3, seed: 7 } });
    await client.callTool({ name: 'nercy_compare', arguments: { workspace: ws, variants: ['variants/v1.json'], metric: 'leadP95', minEffect: 5 } });
    await client.callTool({ name: 'nercy_readiness', arguments: { workspace: ws, voi: true, variants: ['variants/v1.json'], R: 4 } });
    await client.callTool({ name: 'nercy_agent_fit', arguments: { workspace: ws, metric: 'leadMean', exception: 'rework' } });
    await client.callTool({ name: 'nercy_next', arguments: { workspace: ws } });
    await client.callTool({ name: 'nercy_start', arguments: { workspace: 'new-ws' } });
    const m = join(ws, 'model.json');
    const v = join(ws, 'variants', 'v1.json');
    expect(stub.calls).toEqual([
      ['validate', m],
      ['explain', m, '--no-levers', '--R', '3', '--seed', '7'],
      ['compare', m, v, '--metric', 'leadP95', '--min-effect', '5'],
      ['readiness', m, v, '--voi', '--R', '4'],
      ['agent-fit', m, '--metric', 'leadMean', '--exception', 'rework'],
      ['next', ws, '--json'],
      ['start', join(dir, 'new-ws'), '--json'],
    ]);
  });
});

describe('path traversal', () => {
  it('rejects variants, logs and configs outside the workspace (.., absolute, junction)', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    expect(await rejects(client, 'nercy_compare', { workspace: ws, variants: ['../outside/evil.json'] })).toMatch(/outside the workspace/);
    expect(await rejects(client, 'nercy_compare', { workspace: ws, variants: [join(outside, 'evil.json')] })).toMatch(/outside the workspace/);
    expect(await rejects(client, 'nercy_compare', { workspace: ws, variants: ['link/evil.json'] })).toMatch(/outside the workspace/);
    expect(await rejects(client, 'nercy_compare', { workspace: ws, variants: ['variants/../../outside/evil.json'] })).toMatch(/outside the workspace/);
    expect(await rejects(client, 'nercy_next', { workspace: ws, log: '../outside/evil.json' })).toMatch(/outside the workspace/);
    expect(await rejects(client, 'nercy_agent_fit', { workspace: ws, config: '..\\outside\\evil.json' })).toMatch(/outside the workspace/);
    expect(await rejects(client, 'nercy_compare', { model: join(loose, 'm.json'), variants: [join(ws, 'model.json')] })).toMatch(/outside the model directory/);
    expect(stub.calls).toEqual([]);
  });

  it('rejects a nercy.json that points the model out of the workspace', async () => {
    const bad = join(dir, 'badws');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'nercy.json'), JSON.stringify({ nercyWorkspace: 1, model: '../outside/evil.json' }));
    const stub = new StubRunner();
    const client = await connect(stub);
    expect(await rejects(client, 'nercy_validate', { workspace: bad })).toMatch(/outside the workspace/);
    expect(stub.calls).toEqual([]);
  });

  it('honours NERCY_MCP_ROOT for the workspace and for nercy_start', async () => {
    const stub = new StubRunner();
    const client = await connect(stub, { env: { NERCY_MCP_ROOT: ws } });
    expect(await rejects(client, 'nercy_validate', { model: join(loose, 'm.json') })).toMatch(/NERCY_MCP_ROOT/);
    expect(await rejects(client, 'nercy_start', { workspace: join(dir, 'elsewhere') })).toMatch(/NERCY_MCP_ROOT/);
    await client.callTool({ name: 'nercy_validate', arguments: { workspace: ws } });
    expect(stub.calls.length).toBe(1);
  });
});

describe('envelope passthrough', () => {
  it('returns the CLI envelope unchanged; status error → isError, invalid/ok → not', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    const ok = await client.callTool({ name: 'nercy_validate', arguments: { workspace: ws } });
    expect(ok.isError).toBe(false);
    expect(JSON.parse(textOf(ok))).toEqual(ENVELOPE_OK);

    const invalid = { ...ENVELOPE_OK, status: 'invalid', code: 1, errors: [{ code: 'L005', level: 'error', path: '/', text: 'bad' }] };
    stub.reply = () => ({ exitCode: 1, stdout: JSON.stringify(invalid) + '\n', stderr: 'ops: invalid', timedOut: false });
    const r1 = await client.callTool({ name: 'nercy_validate', arguments: { workspace: ws } });
    expect(r1.isError).toBe(false);
    expect(JSON.parse(textOf(r1))).toEqual(invalid);

    const err = { ...ENVELOPE_OK, status: 'error', code: 2, meta: { ...ENVELOPE_OK.meta, tool: 'ops explain' } };
    stub.reply = () => ({ exitCode: 2, stdout: JSON.stringify(err), stderr: '', timedOut: false });
    const r2 = await client.callTool({ name: 'nercy_explain', arguments: { workspace: ws } });
    expect(r2.isError).toBe(true);
    expect(JSON.parse(textOf(r2))).toEqual(err);
  });

  it('reports a crash (no JSON on stdout) and a timeout as errors, with the stderr tail', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    stub.reply = () => ({ exitCode: 1, stdout: '', stderr: 'ops: внутренняя ошибка: boom', timedOut: false });
    const r = await client.callTool({ name: 'nercy_explain', arguments: { workspace: ws } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no JSON envelope[\s\S]*boom/);
    stub.reply = () => ({ exitCode: null, stdout: '', stderr: '', timedOut: true });
    expect(textOf(await client.callTool({ name: 'nercy_explain', arguments: { workspace: ws } }))).toMatch(/did not finish in time/);
  });
});

describe('commands missing in this version', () => {
  it('nercy_next / nercy_start → "not available in this version"', async () => {
    const stub = new StubRunner();
    stub.reply = (a) => ({ exitCode: 2, stdout: JSON.stringify(UNKNOWN(a[0]!)), stderr: '', timedOut: false });
    const client = await connect(stub);
    for (const [name, args] of [['nercy_next', { workspace: ws }], ['nercy_start', { workspace: 'fresh' }]] as const) {
      const r = await client.callTool({ name, arguments: args });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/not available in this version/);
    }
  });

  it('an unknown-command envelope for a DIFFERENT word is passed through, not mislabelled', () => {
    expect(isMissingCommand(UNKNOWN('next'), 'next')).toBe(true);
    expect(isMissingCommand(UNKNOWN('nextx'), 'next')).toBe(false);
    expect(isMissingCommand({ ...UNKNOWN('next'), meta: { tool: 'ops next' } }, 'next')).toBe(false);
  });
});

describe('nercy_view', () => {
  it('starts ops view detached and returns the URL', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    const r = await client.callTool({ name: 'nercy_view', arguments: { workspace: ws, port: 5199, open: false } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(textOf(r)).result).toEqual({ url: 'http://127.0.0.1:5173/?picture=1', pid: 4242, log: 'view.log' });
    expect(stub.detached).toEqual([['view', ws, '--port', '5199', '--no-open']]);
    expect(stub.calls).toEqual([]);
  });

  it('is graceful when ops view does not exist yet, or exits / prints no URL', async () => {
    const stub = new StubRunner();
    const client = await connect(stub);
    stub.view = () => ({ kind: 'exited', exitCode: 2, output: JSON.stringify(UNKNOWN('view'), null, 2) + '\nops: первым словом ожидалась команда …\n' });
    // the real CLI writes the envelope to stdout and usage to stderr; in the log file both are mixed — still detected
    let r = await client.callTool({ name: 'nercy_view', arguments: { workspace: ws } });
    expect(textOf(r)).toMatch(/not available in this version/);
    expect(r.isError).toBe(true);
    stub.view = () => ({ kind: 'exited', exitCode: 2, output: JSON.stringify(UNKNOWN('view')) });
    r = await client.callTool({ name: 'nercy_view', arguments: { workspace: ws } });
    expect(textOf(r)).toMatch(/not available in this version/);
    stub.view = () => ({ kind: 'timeout', pid: 1, log: 'x.log' });
    r = await client.callTool({ name: 'nercy_view', arguments: { workspace: ws } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no local URL/);
  });

  it('finds a local URL in server output', () => {
    expect(findLocalUrl('ops: picture at http://127.0.0.1:5199/?model=x.json.\n')).toBe('http://127.0.0.1:5199/?model=x.json');
    expect(findLocalUrl('Local:   http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(findLocalUrl('see https://example.com')).toBeUndefined();
  });
});
