/**
 * End to end: the SDK client spawns the real server (`node tsx apps/mcp/src/server.ts`) over stdio, and the server
 * spawns the real CLI on docs/cases/clinic/model.json. The expected envelope is compared with a direct CLI run, so the
 * test checks passthrough against the real producer, not a hand-written shape.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { OPS_ENTRY, REPO_ROOT, TSX_CLI } from './runner.js';
import { TOOL_NAMES } from './tools.js';

const SERVER = join(REPO_ROOT, 'apps', 'mcp', 'src', 'server.ts');
const CLINIC = join(REPO_ROOT, 'docs', 'cases', 'clinic', 'model.json');

function cliEnvelope(args: string[]): unknown {
  const r = spawnSync(process.execPath, [TSX_CLI, OPS_ENTRY, ...args], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });
  return JSON.parse(r.stdout);
}

describe('stdio end to end (real server, real CLI)', () => {
  it('lists the tools and runs nercy_validate and nercy_explain on the clinic case', async () => {
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    // stderr of the server is not part of the MCP channel; keep it out of the test output
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [TSX_CLI, SERVER], cwd: REPO_ROOT, stderr: 'ignore' }));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());

      const v = await client.callTool({ name: 'nercy_validate', arguments: { model: CLINIC } });
      expect(v.isError).toBe(false);
      const vDoc = JSON.parse((v.content as Array<{ text: string }>)[0]!.text) as { status: string; meta: { tool: string; input: string } };
      expect(vDoc.status).toBe('ok');
      expect(vDoc.meta.tool).toBe('ops validate');
      expect(vDoc.meta.input).toBe('package');
      expect(vDoc).toEqual(cliEnvelope(['validate', CLINIC]));

      const args = ['--no-levers', '--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '1500'];
      const e = await client.callTool({ name: 'nercy_explain', arguments: { model: CLINIC, noLevers: true, R: 2, seed: 1, warmup: 100, horizon: 1500 } }, undefined, { timeout: 120_000 });
      expect(e.isError).toBe(false);
      const eDoc = JSON.parse((e.content as Array<{ text: string }>)[0]!.text) as { status: string; meta: { tool: string; replications: number }; result: Record<string, unknown> };
      expect(eDoc.status).toBe('ok');
      expect(eDoc.meta.tool).toBe('ops explain');
      expect(eDoc.meta.replications).toBe(2);
      expect(eDoc.result).toHaveProperty('bottleneck');
      // same seed, same R — the numbers through MCP are the CLI's numbers, byte for byte
      expect(eDoc).toEqual(cliEnvelope(['explain', CLINIC, ...args]));

      // a traversal attempt through the real server never reaches the CLI
      const t = await client.callTool({ name: 'nercy_compare', arguments: { model: CLINIC, variants: ['../../../package.json'] } });
      expect(t.isError).toBe(true);
      expect((t.content as Array<{ text: string }>)[0]!.text).toMatch(/outside the model directory/);
    } finally {
      await client.close();
    }
  }, 180_000);
});
