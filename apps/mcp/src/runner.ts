/**
 * How the MCP server reaches the CLI: a child process `node <tsx cli> scripts/ops-run.ts <args…>` with the repository
 * root as cwd. Arguments go as an ARRAY to `spawn` (no shell, no string interpolation), so a path or a value can
 * never become a second command or an extra flag.
 */
import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** repository root, resolved relative to this file (apps/mcp/src → ../../..) */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const OPS_ENTRY = join(REPO_ROOT, 'scripts', 'ops-run.ts');
export const TSX_CLI = createRequire(import.meta.url).resolve('tsx/cli');

export interface RunOutcome { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }

export type ViewOutcome =
  | { kind: 'started'; url: string; pid: number; log: string }
  /** the process ended before printing a URL (e.g. the command does not exist in this version) */
  | { kind: 'exited'; exitCode: number | null; output: string }
  | { kind: 'timeout'; pid: number; log: string };

export interface Runner {
  /** run `ops <args>` to completion */
  run(args: readonly string[], opts?: { timeoutMs?: number }): Promise<RunOutcome>;
  /** start `ops <args>` detached (a long-running server) and wait for the first local URL in its output */
  startDetached(args: readonly string[], opts?: { waitMs?: number }): Promise<ViewOutcome>;
}

/** 20 minutes: a full explain/compare with the default R on a large model takes minutes, not hours */
export const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;

const URL_RE = /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?[^\s"'»<>]*/;

export function findLocalUrl(text: string): string | undefined {
  return URL_RE.exec(text)?.[0]?.replace(/[.,;)]+$/, '');
}

export function realRunner(): Runner {
  return {
    run(args, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      return new Promise((resolveP) => {
        const child = spawn(process.execPath, [TSX_CLI, OPS_ENTRY, ...args], { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
        child.stdout.on('data', (b: Buffer) => out.push(b));
        child.stderr.on('data', (b: Buffer) => err.push(b));
        const done = (exitCode: number | null) => {
          clearTimeout(timer);
          resolveP({ exitCode, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut });
        };
        child.on('error', (e) => { err.push(Buffer.from(String(e))); done(null); });
        child.on('close', (code) => done(code));
      });
    },
    startDetached(args, opts = {}) {
      const waitMs = opts.waitMs ?? 60_000;
      // output goes to a file, not a pipe: a detached server must outlive this process without a broken pipe
      const log = join(mkdtempSync(join(tmpdir(), 'nercy-view-')), 'view.log');
      const fd = openSync(log, 'a');
      const child = spawn(process.execPath, [TSX_CLI, OPS_ENTRY, ...args], { cwd: REPO_ROOT, detached: true, stdio: ['ignore', fd, fd], windowsHide: true, shell: false });
      closeSync(fd);
      return new Promise((resolveP) => {
        let exited: number | null | undefined;
        child.on('exit', (code) => { exited = code; });
        child.on('error', () => { exited = null; });
        const started = Date.now();
        const read = () => { try { return readFileSync(log, 'utf8'); } catch { return ''; } };
        const tick = () => {
          const text = read();
          const url = findLocalUrl(text);
          if (url !== undefined && exited === undefined) { child.unref(); return resolveP({ kind: 'started', url, pid: child.pid ?? -1, log }); }
          if (exited !== undefined) return resolveP({ kind: 'exited', exitCode: exited, output: text });
          if (Date.now() - started > waitMs) { child.unref(); return resolveP({ kind: 'timeout', pid: child.pid ?? -1, log }); }
          setTimeout(tick, 200);
        };
        tick();
      });
    },
  };
}
