/**
 * Language over MCP: `NERCY_LANG` in the server's environment reaches the CLI it spawns, so the human text inside the
 * envelopes is English, while codes and fields are the same. Real server, real CLI (as in e2e.test.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { REPO_ROOT, TSX_CLI } from './runner.js';

const SERVER = join(REPO_ROOT, 'apps', 'mcp', 'src', 'server.ts');
const CYR = /[\u0400-\u04FF]/;

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const env = (lang: string): Record<string, string> => {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NERCY_MCP_ROOT') e[k] = v;
  e['NERCY_LANG'] = lang;
  return e;
};

describe('MCP: NERCY_LANG reaches the CLI', () => {
  it('nercy_start and nercy_next answer in English with NERCY_LANG=en', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nercy-mcp-lang-'));
    dirs.push(root);
    const ws = join(root, 'ws');
    const client = new Client({ name: 'lang-e2e', version: '0.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [TSX_CLI, SERVER], cwd: REPO_ROOT, stderr: 'ignore', env: env('en') }));
    try {
      const s = await client.callTool({ name: 'nercy_start', arguments: { workspace: ws } });
      expect(s.isError).toBe(false);
      const n = await client.callTool({ name: 'nercy_next', arguments: { workspace: ws } }, undefined, { timeout: 120_000 });
      expect(n.isError).toBe(false);
      const text = (n.content as Array<{ text: string }>)[0]!.text;
      const doc = JSON.parse(text) as { status: string; meta: { tool: string }; result: { text: string[] } };
      expect(doc.status).toBe('ok');
      expect(doc.meta.tool).toBe('ops next');
      expect(doc.result.text[0]).toMatch(/^Model completeness/);
      expect(text.split('\n').filter((l) => CYR.test(l))).toEqual([]);
    } finally {
      await client.close();
    }
  }, 180_000);
});
