/**
 * `ops view <model.json|workspace-dir> [--port N] [--no-open]` — the founder's picture in the browser.
 *
 * Starts the Vite dev server of apps/web on 127.0.0.1 and opens `/?picture=1`. The page reads the workspace through
 * READ-ONLY endpoints (GET only, nothing is ever written):
 *   /__nercy/info     — workspace name, model file, which outputs exist and whether they are older than the model
 *   /__nercy/model    — the model package (re-read on every request: the agent may have changed it)
 *   /__nercy/next     — out/next.json (`ops next --json`); 404 when absent — the page says "run ops next"
 *   /__nercy/explain  — out/explain.json; when absent — `ops explain --no-levers` computed once in this process (kept in
 *                       memory, NOT written to the workspace)
 *   /__nercy/file?path=<relative> — a text file inside the workspace (sources.md, journal.md, data/*.csv …)
 *
 * PATH RESTRICTION (`resolveInWorkspace`): relative paths only; no `..` escape; no dot-files/dot-dirs (`.env`, `.git`);
 * only text extensions; the real path (junctions/symlinks resolved) must stay inside the real workspace root.
 *
 * Workspace: a directory with `nercy.json` (docs/agent/INTERFACE.md) whose `model` names the model file inside it, or a
 * directory with `model.json`; a model file given directly — its directory is the workspace.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLang, tr } from '@ops/core';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface Workspace {
  /** real path of the workspace directory */
  root: string;
  /** model file, relative to root */
  model: string;
}

export const viewUsage = (): string => tr('usage: ops view <model.json | каталог-workspace> [--port N] [--no-open]', 'usage: ops view <model.json | workspace-dir> [--port N] [--no-open]');
export const VIEW_DEFAULT_PORT = 5180;
const TEXT_EXT = new Set(['.md', '.json', '.jsonl', '.csv', '.txt']);
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/* ── workspace and paths ────────────────────────────────────────────── */

/**
 * A path the page asks for → absolute path inside the workspace, or null (refused). `root` must be a real path.
 * The file does not have to exist (a missing file is a 404, not a refusal) — but if it exists, its real path is checked.
 */
export function resolveInWorkspace(root: string, rel: string): string | null {
  if (rel === '' || rel.includes('\0')) return null;
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('/') || rel.startsWith('\\')) return null;
  const segs = rel.split(/[\\/]+/);
  if (segs.some((s) => s === '..' || s.startsWith('.'))) return null;
  if (!TEXT_EXT.has(extname(rel).toLowerCase())) return null;
  const abs = resolve(root, rel);
  const inside = (p: string): boolean => { const r = relative(root, p); return r !== '' && !r.startsWith('..') && !isAbsolute(r); };
  if (!inside(abs)) return null;
  if (existsSync(abs)) {
    let real: string;
    try { real = realpathSync(abs); } catch { return null; }
    if (!inside(real)) return null;
  }
  return abs;
}

export function resolveWorkspace(arg: string): Workspace | { error: string } {
  let st;
  try { st = statSync(arg); } catch { return { error: tr(`нет такого файла или каталога: ${arg}`, `no such file or directory: ${arg}`) }; }
  if (st.isDirectory()) {
    const root = realpathSync(arg);
    const marker = join(root, 'nercy.json');
    let model = 'model.json';
    if (existsSync(marker)) {
      try {
        const m = (JSON.parse(readFileSync(marker, 'utf-8')) as { model?: unknown }).model;
        if (typeof m === 'string') model = m;
      } catch { return { error: tr('nercy.json не читается как JSON', 'nercy.json is not readable as JSON') }; }
    }
    if (resolveInWorkspace(root, model) === null) return { error: tr(`модель «${model}» из nercy.json — вне каталога workspace или не .json`, `model "${model}" from nercy.json is outside the workspace directory or not .json`) };
    if (!existsSync(join(root, model))) return { error: tr(`в каталоге нет модели «${model}» (создать — ops start <каталог>)`, `the directory has no model "${model}" (create one: ops start <dir>)`) };
    return { root, model: model.split(/[\\/]+/).join('/') };
  }
  const real = realpathSync(arg);
  if (extname(real).toLowerCase() !== '.json') return { error: tr(`ожидался файл модели .json или каталог workspace: ${arg}`, `expected a .json model file or a workspace directory: ${arg}`) };
  return { root: dirname(real), model: basename(real) };
}

/* ── endpoints ──────────────────────────────────────────────────────── */

export interface NercyResponse { status: number; type: string; body: string; headers?: Record<string, string> }
export interface NercyDeps {
  /** `ops explain` envelope text computed in memory (when out/explain.json is absent); null — could not compute */
  computeExplain?: () => Promise<string | null>;
}

const json = (status: number, x: unknown, headers?: Record<string, string>): NercyResponse => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(x), ...(headers !== undefined ? { headers } : {}) });
const mtime = (p: string): number | null => { try { return statSync(p).mtimeMs; } catch { return null; } };

function readText(abs: string): NercyResponse {
  let st;
  try { st = statSync(abs); } catch { return json(404, { error: tr('нет файла', 'no file'), missing: true }); }
  if (!st.isFile()) return json(404, { error: tr('не файл', 'not a file'), missing: true });
  if (st.size > MAX_FILE_BYTES) return json(413, { error: tr('файл больше 5 МБ', 'file larger than 5 MB') });
  const ext = extname(abs).toLowerCase();
  const type = ext === '.json' ? 'application/json; charset=utf-8' : ext === '.csv' ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8';
  return { status: 200, type, body: readFileSync(abs, 'utf-8') };
}

/** One request → response, or null when the URL is not a `/__nercy/` one (Vite serves it). */
export async function handleNercy(ws: Workspace, method: string, url: string, deps: NercyDeps = {}): Promise<NercyResponse | null> {
  const u = new URL(url, 'http://localhost');
  if (!u.pathname.startsWith('/__nercy/')) return null;
  if (method !== 'GET' && method !== 'HEAD') return json(405, { error: tr('только чтение: ops view ничего не записывает', 'read only: ops view writes nothing') }, { allow: 'GET, HEAD' });
  const at = (rel: string): string => join(ws.root, rel);
  switch (u.pathname) {
    case '/__nercy/info': {
      const m = mtime(at(ws.model));
      const has = (rel: string) => mtime(at(rel)) !== null;
      const older = (rel: string) => { const t = mtime(at(rel)); return t !== null && m !== null && t < m; };
      return json(200, {
        workspace: basename(ws.root),
        model: ws.model,
        files: { next: has('out/next.json'), explain: has('out/explain.json'), sources: has('sources.md'), journal: has('journal.md'), nercy: has('nercy.json') },
        olderThanModel: { next: older('out/next.json'), explain: older('out/explain.json') },
      });
    }
    case '/__nercy/model': return readText(at(ws.model));
    case '/__nercy/next': return readText(at('out/next.json'));
    case '/__nercy/explain': {
      const r = readText(at('out/explain.json'));
      if (r.status === 200) return { ...r, headers: { 'x-nercy-origin': 'file' } };
      if (deps.computeExplain === undefined) return r;
      const text = await deps.computeExplain();
      return text === null ? json(404, { error: tr('ops explain не посчитался', 'ops explain was not computed'), missing: true }) : { status: 200, type: 'application/json; charset=utf-8', body: text, headers: { 'x-nercy-origin': 'computed' } };
    }
    case '/__nercy/file': {
      const abs = resolveInWorkspace(ws.root, u.searchParams.get('path') ?? '');
      if (abs === null) return json(403, { error: tr('путь вне workspace или не текстовый файл', 'path outside the workspace or not a text file') });
      return readText(abs);
    }
    default: return json(404, { error: tr('нет такого адреса', 'no such address') });
  }
}

/** Vite plugin: the `/__nercy/*` endpoints as dev-server middleware */
export function nercyPlugin(ws: Workspace, deps: NercyDeps): { name: string; configureServer: (server: { middlewares: { use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void } }) => void } {
  return {
    name: 'nercy-workspace',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        void handleNercy(ws, req.method ?? 'GET', req.url ?? '/', deps).then((r) => {
          if (r === null) { next(); return; }
          res.statusCode = r.status;
          res.setHeader('content-type', r.type);
          res.setHeader('cache-control', 'no-store');
          for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
          res.end(req.method === 'HEAD' ? undefined : r.body);
        }, (e: unknown) => { res.statusCode = 500; res.end(String(e)); });
      });
    },
  };
}

/* ── command ────────────────────────────────────────────────────────── */

export interface ViewArgs { target: string; port: number; open: boolean }

export function parseViewArgs(argv: readonly string[]): { ok: true; args: ViewArgs } | { ok: false; error: string } {
  const rest = argv.slice(1);
  let target: string | undefined;
  let port = VIEW_DEFAULT_PORT;
  let open = true;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--no-open') open = false;
    else if (a === '--port') {
      const v = Number(rest[++i]);
      if (!Number.isInteger(v) || v < 1 || v > 65535) return { ok: false, error: tr(`--port: нужно целое 1…65535, получено «${rest[i] ?? ''}»`, `--port: an integer 1…65535 expected, got "${rest[i] ?? ''}"`) };
      port = v;
    } else if (a.startsWith('--')) return { ok: false, error: tr(`неизвестный флаг ${a}`, `unknown flag ${a}`) };
    else if (target === undefined) target = a;
    else return { ok: false, error: tr(`лишний аргумент «${a}»`, `extra argument "${a}"`) };
  }
  if (target === undefined) return { ok: false, error: tr('нужен файл модели или каталог workspace', 'a model file or a workspace directory is needed') };
  return { ok: true, args: { target, port, open } };
}

/** Starts the server and resolves when it is closed (Ctrl+C). */
export async function opsViewMain(argv: readonly string[], log: (s: string) => void, _stdout: (s: string) => void): Promise<number> {
  const p = parseViewArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${viewUsage()}`); return 2; }
  const ws = resolveWorkspace(p.args.target);
  if ('error' in ws) { log(`ops view: ${ws.error}`); return 1; }
  let explainOnce: Promise<string | null> | null = null;
  const computeExplain = (): Promise<string | null> => {
    explainOnce ??= (async () => {
      log(tr('ops view: out/explain.json нет — считаю ops explain --no-levers (в памяти, в workspace не пишется)…', 'ops view: no out/explain.json; computing ops explain --no-levers (in memory, nothing is written to the workspace)…'));
      const { opsMain } = await import('./ops-run.js');
      let out = '';
      // a refusal envelope is passed on too: the page shows why there are no findings
      // the nested call takes its language from argv/env: pass the current one explicitly
      await opsMain(['explain', join(ws.root, ws.model), '--no-levers', '--out', '-', '--lang', getLang()], (s) => log(s), (s) => { out += s; });
      return out.trim() === '' ? null : out;
    })();
    return explainOnce;
  };
  const webRoot = fileURLToPath(new URL('../..', import.meta.url));
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: join(webRoot, 'vite.config.ts'),
    root: webRoot,
    clearScreen: false,
    plugins: [nercyPlugin(ws, { computeExplain })],
    server: { host: '127.0.0.1', port: p.args.port, strictPort: false, open: p.args.open ? '/?picture=1' : false },
  });
  await server.listen();
  const addr = server.resolvedUrls?.local[0] ?? `http://127.0.0.1:${p.args.port}/`;
  log(`ops view: ${basename(ws.root)}${sep}${ws.model} → ${addr}?picture=1  ${tr('(только чтение; Ctrl+C — остановить)', '(read only; Ctrl+C to stop)')}`);
  return new Promise<number>((done) => {
    const stop = (): void => { void server.close().then(() => done(0)); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
