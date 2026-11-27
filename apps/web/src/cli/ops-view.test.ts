/**
 * `ops view` endpoints: read-only, and never outside the workspace (`..`, absolute paths, dot-files, a junction/symlink
 * pointing out, non-text files). The Vite server itself is not started here — the handler is a pure function of the URL.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleNercy, parseViewArgs, resolveInWorkspace, resolveWorkspace, type Workspace } from './ops-view.js';

let base: string;
let ws: Workspace;
let linked = false;

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'nercy-view-')));
  const root = join(base, 'ws');
  mkdirSync(join(root, 'out'), { recursive: true });
  mkdirSync(join(root, 'data'));
  copyFileSync(new URL('../../../../docs/cases/clinic/model.json', import.meta.url), join(root, 'model.json'));
  writeFileSync(join(root, 'nercy.json'), JSON.stringify({ nercyWorkspace: 1, model: 'model.json', createdAt: '2026-11-28T00:00:00Z' }));
  writeFileSync(join(root, 'sources.md'), '# sources\n');
  writeFileSync(join(root, 'data', 'a.csv'), 'x,y\n1,2\n');
  writeFileSync(join(root, '.env'), 'SECRET=1\n');
  writeFileSync(join(base, 'outside.md'), 'outside\n');
  mkdirSync(join(base, 'elsewhere'));
  writeFileSync(join(base, 'elsewhere', 'leak.md'), 'leak\n');
  try { symlinkSync(join(base, 'elsewhere'), join(root, 'data', 'link'), 'junction'); linked = true; } catch { linked = false; }
  const w = resolveWorkspace(root);
  if ('error' in w) throw new Error(w.error);
  ws = w;
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

describe('resolveInWorkspace — the path restriction', () => {
  it('allows text files inside', () => {
    expect(resolveInWorkspace(ws.root, 'sources.md')).toBe(join(ws.root, 'sources.md'));
    expect(resolveInWorkspace(ws.root, 'data/a.csv')).toBe(join(ws.root, 'data', 'a.csv'));
    expect(resolveInWorkspace(ws.root, 'out/next.json')).toBe(join(ws.root, 'out', 'next.json')); // may not exist yet
  });
  it.each([
    ['../outside.md'], ['..\\outside.md'], ['data/../../outside.md'], ['data/..\\..\\outside.md'],
    [join('C:', 'Windows', 'win.ini')], ['C:outside.md'], ['/etc/passwd.txt'], ['\\\\server\\share\\x.md'],
    ['.env'], ['.git/config.txt'], ['data/.hidden.csv'], ['model.exe'], ['data'], [''], ['a\0.md'],
  ])('refuses %j', (rel) => {
    expect(resolveInWorkspace(ws.root, rel)).toBeNull();
  });
  it('refuses a junction inside the workspace that points outside it', () => {
    if (!linked) return; // the OS did not allow creating the link — nothing to check
    expect(resolveInWorkspace(ws.root, 'data/link/leak.md')).toBeNull();
  });
});

describe('handleNercy — read-only endpoints', () => {
  const get = (url: string, deps = {}) => handleNercy(ws, 'GET', url, deps);
  it('not a /__nercy/ URL → null (Vite serves it)', async () => {
    expect(await get('/src/main.tsx')).toBeNull();
    expect(await get('/?picture=1')).toBeNull();
  });
  it('info and model', async () => {
    const info = JSON.parse((await get('/__nercy/info'))!.body) as { workspace: string; model: string; files: Record<string, boolean> };
    expect(info).toMatchObject({ workspace: 'ws', model: 'model.json', files: { next: false, explain: false, sources: true, nercy: true } });
    const m = await get('/__nercy/model');
    expect(m!.status).toBe(200);
    expect((JSON.parse(m!.body) as { kind: string }).kind).toBe('ops-architect/model-package');
  });
  it('absent out/next.json → 404 "missing"; present → served as is', async () => {
    expect((await get('/__nercy/next'))!.status).toBe(404);
    writeFileSync(join(ws.root, 'out', 'next.json'), '{"status":"ok","result":{}}');
    const r = await get('/__nercy/next');
    expect(r!.status).toBe(200);
    expect(r!.body).toBe('{"status":"ok","result":{}}');
    rmSync(join(ws.root, 'out', 'next.json'));
  });
  it('explain: absent file → computed in memory (not written); file present → the file', async () => {
    let calls = 0;
    const deps = { computeExplain: async () => { calls++; return '{"status":"ok"}'; } };
    const r = await get('/__nercy/explain', deps);
    expect(r).toMatchObject({ status: 200, body: '{"status":"ok"}', headers: { 'x-nercy-origin': 'computed' } });
    expect(calls).toBe(1);
    expect((await get('/__nercy/info'))!.body).toContain('"explain":false');
    writeFileSync(join(ws.root, 'out', 'explain.json'), '{"status":"ok","from":"file"}');
    expect(await get('/__nercy/explain', deps)).toMatchObject({ status: 200, headers: { 'x-nercy-origin': 'file' } });
    expect(calls).toBe(1);
    rmSync(join(ws.root, 'out', 'explain.json'));
  });
  it('file endpoint: inside — 200; traversal (plain and URL-encoded), dot-files, absolute — 403', async () => {
    expect((await get('/__nercy/file?path=sources.md'))!.body).toBe('# sources\n');
    expect((await get('/__nercy/file?path=data%2Fa.csv'))!.status).toBe(200);
    for (const bad of ['../outside.md', '..%2Foutside.md', '%2e%2e%2foutside.md', '%2E%2E%5Coutside.md', '.env', 'data%2F..%2F..%2Foutside.md', encodeURIComponent(join(base, 'outside.md'))]) {
      const r = await get(`/__nercy/file?path=${bad}`);
      expect(r!.status, bad).toBe(403);
      expect(r!.body).not.toContain('outside');
    }
    if (linked) expect((await get('/__nercy/file?path=data/link/leak.md'))!.status).toBe(403);
    expect((await get('/__nercy/file?path=nothing.md'))!.status).toBe(404);
  });
  it('anything but GET/HEAD → 405 (nothing is ever written)', async () => {
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) expect((await handleNercy(ws, m, '/__nercy/model'))!.status).toBe(405);
  });
});

describe('resolveWorkspace and arguments', () => {
  it('a model file → its directory is the workspace', () => {
    const w = resolveWorkspace(join(ws.root, 'model.json'));
    expect(w).toEqual({ root: ws.root, model: 'model.json' });
  });
  it('nercy.json naming a model outside the workspace is refused', () => {
    const root = join(base, 'evil');
    mkdirSync(root);
    writeFileSync(join(root, 'nercy.json'), JSON.stringify({ nercyWorkspace: 1, model: '../ws/model.json' }));
    expect(resolveWorkspace(root)).toMatchObject({ error: expect.stringContaining('вне каталога') });
  });
  it('a directory without a model → a clear error', () => {
    const root = join(base, 'empty');
    mkdirSync(root);
    expect(resolveWorkspace(root)).toMatchObject({ error: expect.stringContaining('ops start') });
  });
  it('parseViewArgs', () => {
    expect(parseViewArgs(['view', 'ws', '--port', '5200', '--no-open'])).toEqual({ ok: true, args: { target: 'ws', port: 5200, open: false } });
    expect(parseViewArgs(['view', 'ws'])).toEqual({ ok: true, args: { target: 'ws', port: 5180, open: true } });
    expect(parseViewArgs(['view'])).toMatchObject({ ok: false });
    expect(parseViewArgs(['view', 'ws', '--port', 'x'])).toMatchObject({ ok: false });
    expect(parseViewArgs(['view', 'ws', '--write'])).toMatchObject({ ok: false });
  });
});
