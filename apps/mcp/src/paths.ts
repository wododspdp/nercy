/**
 * Path policy of the MCP server.
 *
 * Every path a tool receives is resolved to an absolute path BEFORE it reaches the CLI, and every secondary path
 * (compare variants, readiness variants, an event log, an agent-fit config) must lie inside the ROOT of the call:
 *   · `{workspace}` given — the root is the workspace directory; the model is the file named in its `nercy.json`;
 *   · `{model}` given — the root is the directory of the model file.
 * Containment is checked on real paths (symlinks and junctions resolved for the part that exists), so `..`, an
 * absolute path elsewhere or a link pointing out of the root are all rejected.
 *
 * Optional `NERCY_MCP_ROOT` (env): when set, the workspace / model itself must also lie inside it.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

export class PathError extends Error {}

/** real path of `p`: the deepest existing ancestor is resolved through links, the missing tail is appended as is */
export function realish(p: string): string {
  const abs = resolve(p);
  let head = abs;
  const tail: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) return abs;
    tail.unshift(basename(head));
    head = up;
  }
  return join(realpathSync.native(head), ...tail);
}

/** is `p` equal to `root` or inside it (on real paths; case-insensitive on Windows) */
export function isInside(root: string, p: string): boolean {
  const norm = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const rel = relative(norm(realish(root)), norm(realish(p)));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** a path from a tool argument → absolute; relative paths resolve against `base` */
export function absFrom(base: string, p: string): string {
  if (typeof p !== 'string' || p.trim() === '') throw new PathError('empty path');
  if (p.includes('\0')) throw new PathError('path contains a NUL character');
  return resolve(base, p);
}

export interface Target {
  /** the directory every secondary path must stay inside */
  root: string;
  /** the model file (absolute) */
  model: string;
  /** the workspace directory when the call named one */
  workspace?: string;
}

function checkEnvRoot(p: string, env: NodeJS.ProcessEnv): void {
  const r = env['NERCY_MCP_ROOT'];
  if (r !== undefined && r !== '' && !isInside(r, p)) throw new PathError(`path ${p} is outside NERCY_MCP_ROOT (${r})`);
}

/**
 * `{workspace}` or `{model}` (exactly one) → the target of the call. `cwd` is the base for relative paths.
 */
export function resolveTarget(input: { workspace?: string; model?: string }, cwd: string, env: NodeJS.ProcessEnv = process.env): Target {
  const hasW = input.workspace !== undefined;
  const hasM = input.model !== undefined;
  if (hasW === hasM) throw new PathError('give exactly one of "workspace" (a Nercy workspace directory) or "model" (a model.json file)');
  if (hasW) {
    const ws = absFrom(cwd, input.workspace!);
    checkEnvRoot(ws, env);
    if (!existsSync(ws) || !statSync(ws).isDirectory()) throw new PathError(`workspace ${ws} is not a directory — create one with nercy_start`);
    const marker = join(ws, 'nercy.json');
    if (!existsSync(marker)) throw new PathError(`${ws} is not a Nercy workspace (no nercy.json) — create one with nercy_start`);
    let name = 'model.json';
    try {
      const j = JSON.parse(readFileSync(marker, 'utf8')) as { model?: unknown };
      if (typeof j.model === 'string' && j.model !== '') name = j.model;
    } catch (e) {
      throw new PathError(`nercy.json in ${ws} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    const model = resolve(ws, name);
    if (!isInside(ws, model)) throw new PathError(`nercy.json points the model outside the workspace (${name}) — rejected`);
    return { root: ws, model, workspace: ws };
  }
  const model = absFrom(cwd, input.model!);
  checkEnvRoot(model, env);
  if (!existsSync(model) || !statSync(model).isFile()) throw new PathError(`model file ${model} does not exist`);
  return { root: dirname(model), model };
}

/** a secondary path (variant, log, config) → absolute, and it must stay inside the target root */
export function insideRoot(t: Target, p: string, what: string): string {
  const abs = absFrom(t.root, p);
  if (!isInside(t.root, abs)) throw new PathError(`${what} ${p} is outside ${t.workspace !== undefined ? 'the workspace' : 'the model directory'} (${t.root}) — rejected`);
  return abs;
}
