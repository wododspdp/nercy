/**
 * Nercy MCP server — stdio entry point.
 *
 *   pnpm mcp            (from the repository root)
 *   node <repo>/node_modules/tsx/dist/cli.mjs <repo>/apps/mcp/src/server.ts
 *
 * stdout is the MCP channel: nothing else may be written there (diagnostics go to stderr).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createNercyServer } from './tools.js';
import { realRunner } from './runner.js';

const server = createNercyServer({ runner: realRunner(), cwd: process.env['NERCY_MCP_CWD'] ?? process.cwd() });
server.connect(new StdioServerTransport()).catch((e: unknown) => {
  process.stderr.write(`nercy-mcp: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
  process.exitCode = 1;
});
