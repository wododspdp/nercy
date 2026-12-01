/**
 *   ops connect <workspace> [--repeat] [--json]
 *
 * Reads <workspace>/connect.json (contract/connect.schema.json).
 *  - version 2 (project section 3.2): for each source runs its adapter (built-in or a repository example) on the
 *    input — read-only — and writes the nercy_schema + manifest into the workspace; or (adapter "files") checks what
 *    an adapter of one's own already wrote. Every check of 3.2 must pass — the schema, a complete manifest, evidence
 *    on every record, no key-like strings, no names / phones in code fields, the same bytes twice (repeat) — or the
 *    source is not connected and does not reach ops signals.
 *  - version 1: checks normalised v1 files by data kind (as before).
 * Writes only inside the workspace: the adapters' output folders and the generated block of sources.md.
 * No network, no system APIs.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { tr } from '@ops/core';
import connectSchema from '../../../../contract/connect.schema.json';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { writeAtomic } from './ops-run.js';
import { loadScan } from './ops-signals.js';
import { EVIDENCE_KIND } from '../logic/intake.js';
import { parseManualMap } from '../logic/signals/maps.js';
import { DETECTORS } from '../logic/signals/detect.js';
import { plain } from '../logic/signals/run.js';
import { parseManifest, parseSchemaDoc, type Part } from '../logic/signals/load.js';
import { ADAPTERS } from '../logic/adapters/index.js';
import { checkOutput, type InputFile } from '../logic/adapters/common.js';
import type { BlindZone, DataKind, SchemaDoc, SignalCode } from '../logic/signals/types.js';

type AdapterV1 = 'automation_map' | 'manual_map' | 'ops_intake' | 'none';
interface SourceV1 { id: string; kind: DataKind; adapter: AdapterV1; path: string; note?: string }
interface SourceV2 { id: string; adapter: string; input?: string; out?: string; options?: Record<string, unknown>; repeat?: boolean; note?: string }
export type SourceStatus = 'connected' | 'missing' | 'invalid' | 'unchecked';
export type CheckName = 'schema' | 'manifest' | 'evidence' | 'secrets' | 'pii' | 'codes' | 'volume' | 'repeat';
export interface SourceRow { id: string; kind: string; adapter: string; path: string; status: SourceStatus; detail: string; checks?: Partial<Record<CheckName, 'ok' | 'fail' | 'skipped'>> }
export interface ConnectResult {
  version: 1 | 2;
  sources: SourceRow[];
  connected: DataKind[];
  signals: { ready: SignalCode[]; skeleton: SignalCode[]; blocked: Array<{ signal: SignalCode; missing: DataKind[] }> };
  written: string;
}

/** which data kind each v1 adapter can feed: an adapter's contract */
const FEEDS: Record<Exclude<AdapterV1, 'none'>, DataKind> = { automation_map: 'scan', manual_map: 'trace', ops_intake: 'intake' };
const BEGIN = '<!-- ops connect: begin -->';
const END = '<!-- ops connect: end -->';

export const CONNECT_USAGE = (): string => tr('usage: ops connect <рабочая-папка> [--repeat] [--json]   (источники из connect.json → адаптеры → проверки → sources.md)', 'usage: ops connect <workspace> [--repeat] [--json]   (the sources of connect.json → adapters → checks → sources.md)');

let check: ReturnType<Ajv2020['compile']> | null = null;

/** a relative path that stays inside the workspace, also through symlinks; null — fine */
function pathError(ws: string, p: string): string | null {
  if (isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.startsWith('\\\\')) return tr(`«${p}»: путь должен быть относительным к рабочей папке`, `"${p}": the path must be relative to the workspace`);
  const inside = (root: string, target: string): boolean => { const r = relative(root, target); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  const full = resolve(ws, p);
  if (!inside(resolve(ws), full)) return tr(`«${p}»: путь выходит за рабочую папку`, `"${p}": the path leaves the workspace`);
  if (existsSync(full)) { try { if (!inside(realpathSync(ws), realpathSync(full))) return tr(`«${p}»: ссылка ведёт за рабочую папку`, `"${p}": a link leads outside the workspace`); } catch { /* checked below as missing */ } }
  return null;
}

/* ── v1 ───────────────────────────────────────────────────────────────── */

function probe(ws: string, s: SourceV1): Pick<SourceRow, 'status' | 'detail'> {
  if (s.adapter === 'none') return { status: 'unchecked', detail: tr('адаптера нет — источник записан, но не проверяется', 'no adapter yet — the source is listed but not checked') };
  if (FEEDS[s.adapter] !== s.kind) return { status: 'invalid', detail: tr(`адаптер ${s.adapter} даёт ${FEEDS[s.adapter]}, а не ${s.kind}`, `adapter ${s.adapter} feeds ${FEEDS[s.adapter]}, not ${s.kind}`) };
  const full = join(ws, s.path);
  if (!existsSync(full)) return { status: 'missing', detail: tr('файла нет', 'no file') };
  if (s.adapter === 'automation_map') {
    const l = loadScan(full);
    return l.ok ? { status: 'connected', detail: tr(`автоматизаций: ${l.value.map.automations.length}`, `automations: ${l.value.map.automations.length}`) }
      : { status: 'invalid', detail: l.errors.map((e) => e.text).slice(0, 3).join('; ') };
  }
  let text: string;
  try { if (statSync(full).isDirectory()) return { status: 'invalid', detail: tr('ожидался файл, а не папка', 'a file was expected, not a folder') }; text = readFileSync(full, 'utf-8'); } catch (e) { return { status: 'missing', detail: String((e as { code?: unknown }).code ?? e) }; }
  if (s.adapter === 'manual_map') {
    const r = parseManualMap(text, s.path);
    return 'errors' in r ? { status: 'invalid', detail: r.errors.map((e) => e.text).slice(0, 3).join('; ') } : { status: 'connected', detail: tr(`записей: ${r.map.entries.length}`, `entries: ${r.map.entries.length}`) };
  }
  let raw: unknown;
  try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch { raw = null; }
  const d = raw as { kind?: unknown; version?: unknown; items?: unknown } | null;
  if (d === null || typeof d !== 'object' || d.kind !== EVIDENCE_KIND || d.version !== 1 || !Array.isArray(d.items)) return { status: 'invalid', detail: tr(`не evidence.json от ops intake (kind "${EVIDENCE_KIND}")`, `not an evidence.json from ops intake (kind "${EVIDENCE_KIND}")`) };
  return { status: 'connected', detail: tr(`свидетельств: ${d.items.length}`, `items: ${d.items.length}`) };
}

/* ── v2 ───────────────────────────────────────────────────────────────── */

const outOf = (s: SourceV2): string => s.out ?? `adapters/${s.id}`;
const dataOf = (d: SchemaDoc): DataKind[] => [
  ...(d.automations.length > 0 ? ['scan' as const] : []),
  ...(d.events.some((e) => e.kind === 'edit' || e.kind === 'action') ? ['trace' as const] : []),
  ...(d.events.some((e) => e.kind === 'signal' || e.kind === 'message') ? ['chat' as const] : []),
];

/** every file under a path (a file, or a folder recursively), sorted, with paths relative to it */
function readInput(path: string): InputFile[] | string {
  let st;
  try { st = statSync(path); } catch { return tr(`нет входа ${path}`, `no input ${path}`); }
  if (!st.isDirectory()) return [{ path: path.replace(/\\/g, '/').split('/').pop()!, text: readFileSync(path, 'utf-8') }];
  const out: InputFile[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const n of readdirSync(dir).sort()) {
      const full = join(dir, n); const r = rel === '' ? n : `${rel}/${n}`;
      if (statSync(full).isDirectory()) walk(full, r); else out.push({ path: r, text: readFileSync(full, 'utf-8') });
    }
  };
  walk(path, '');
  return out;
}

interface Verified { status: SourceStatus; detail: string; checks: NonNullable<SourceRow['checks']>; doc?: SchemaDoc; kinds: DataKind[] }

/** the checks of section 3.2 on a schema + manifest text */
function verify(schemaText: string, manifestText: string, sourceId: string): Verified {
  const checks: NonNullable<SourceRow['checks']> = {};
  const s = parseSchemaDoc(schemaText, 'schema.json');
  checks.schema = 'doc' in s ? 'ok' : 'fail';
  const m = parseManifest(manifestText, 'manifest.json');
  checks.manifest = 'manifest' in m && m.manifest.files.includes('schema.json') ? 'ok' : 'fail';
  if (!('doc' in s) || !('manifest' in m)) {
    const errs = [...('errors' in s ? s.errors : []), ...('errors' in m ? m.errors : [])].map((e) => e.text);
    return { status: 'invalid', detail: errs.slice(0, 3).join('; '), checks, kinds: [] };
  }
  if (checks.manifest === 'fail') return { status: 'invalid', detail: tr('manifest.files не называет schema.json', 'manifest.files does not name schema.json'), checks, kinds: [] };
  if (s.doc.source !== sourceId) return { status: 'invalid', detail: tr(`schema.source «${s.doc.source}» ≠ id источника «${sourceId}»`, `schema.source "${s.doc.source}" ≠ the source id "${sourceId}"`), checks: { ...checks, schema: 'fail' }, kinds: [] };
  const c = checkOutput(s.doc, m.manifest);
  for (const k of ['evidence', 'secrets', 'pii', 'codes', 'volume'] as const) checks[k] = c.problems.some((p) => p.check === k) ? 'fail' : 'ok';
  if (!c.ok) return { status: 'invalid', detail: c.problems.slice(0, 3).map((p) => `${p.check} ${p.where}: ${p.what}`).join('; '), checks, kinds: [] };
  return { status: 'connected', detail: tr(`автоматизаций ${s.doc.automations.length}, событий ${s.doc.events.length}; не прочитано: ${m.manifest.not_read.length}`, `${s.doc.automations.length} automation(s), ${s.doc.events.length} event(s); not read: ${m.manifest.not_read.length}`), checks, doc: s.doc, kinds: dataOf(s.doc) };
}

/** what an adapter (or an agent) left in the source's out folder */
function verifyOut(ws: string, s: SourceV2): Verified {
  const dir = join(ws, outOf(s));
  let st: string; let mt: string;
  try { st = readFileSync(join(dir, 'schema.json'), 'utf-8'); mt = readFileSync(join(dir, 'manifest.json'), 'utf-8'); } catch {
    return { status: 'missing', detail: tr(`в ${outOf(s)} нет schema.json и manifest.json`, `${outOf(s)} holds no schema.json and manifest.json`), checks: {}, kinds: [] };
  }
  return verify(st, mt, s.id);
}

function connectV2Source(ws: string, s: SourceV2, repeatAll: boolean): SourceRow {
  const base = { id: s.id, adapter: s.adapter, path: outOf(s) };
  const row = (v: Verified): SourceRow => ({ ...base, kind: v.kinds.join('+') || '—', status: v.status, detail: v.detail, checks: v.checks });
  if (s.adapter === 'none') return { ...base, kind: '—', status: 'unchecked', detail: tr('адаптера нет — источник записан, но не проверяется', 'no adapter yet — the source is listed but not checked') };
  const pe = pathError(ws, outOf(s));
  if (pe !== null) return { ...base, kind: '—', status: 'invalid', detail: pe };
  if (s.adapter === 'files') {
    const v = verifyOut(ws, s);
    return row({ ...v, checks: { ...v.checks, repeat: 'skipped' } });
  }
  const adapter = ADAPTERS[s.adapter];
  if (adapter === undefined) return { ...base, kind: '—', status: 'invalid', detail: tr(`нет адаптера ${s.adapter}`, `no adapter ${s.adapter}`) };
  if (s.input === undefined) return { ...base, kind: '—', status: 'invalid', detail: tr('нужен input: файл или папка, которую читает адаптер', 'input is required: the file or folder the adapter reads') };
  const files = readInput(resolve(ws, s.input));
  if (typeof files === 'string') return { ...base, kind: '—', status: 'missing', detail: files };
  const dir = join(ws, outOf(s));
  const drop = (): void => { for (const f of ['schema.json', 'manifest.json', 'codes.json']) rmSync(join(dir, f), { force: true }); };
  const runOnce = (): { schema: string; manifest: string; codes?: string } | string => {
    const r = adapter.run({ id: s.id, files, options: s.options ?? {} });
    if ('error' in r) return r.error;
    return { schema: JSON.stringify(r.schema, null, 2) + '\n', manifest: JSON.stringify(r.manifest, null, 2) + '\n', ...(r.codes !== undefined ? { codes: JSON.stringify(r.codes, null, 2) + '\n' } : {}) };
  };
  const first = runOnce();
  if (typeof first === 'string') { drop(); return { ...base, kind: '—', status: 'invalid', detail: `${s.adapter}: ${first}` }; }
  const v = verify(first.schema, first.manifest, s.id);
  if (s.repeat === true || repeatAll) {
    const second = runOnce();
    v.checks.repeat = typeof second !== 'string' && second.schema === first.schema && second.manifest === first.manifest ? 'ok' : 'fail';
    if (v.checks.repeat === 'fail') { drop(); return row({ ...v, status: 'invalid', detail: tr('повторный прогон дал другие байты — адаптер недетерминирован', 'a second run gave other bytes — the adapter is not deterministic') }); }
  } else v.checks.repeat = 'skipped';
  // a refused output is not left in the workspace: signals must never read a stale or a leaking schema
  if (v.status !== 'connected') { drop(); return row(v); }
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, 'schema.json'), first.schema);
  writeAtomic(join(dir, 'manifest.json'), first.manifest);
  if (first.codes !== undefined) writeAtomic(join(dir, 'codes.json'), first.codes);
  return row(v);
}

/* ── sources.md ───────────────────────────────────────────────────────── */

function sourcesBlock(r: Omit<ConnectResult, 'written'>): string {
  const L = [BEGIN, tr('## Подключение источников (ops connect)', '## Connected sources (ops connect)'), '',
    tr('Блок пишет ops connect и перезаписывает при каждом запуске; заметки вне блока не трогаются.', 'ops connect writes this block and replaces it on every run; notes outside the block are left alone.'), ''];
  const cell = (s: string): string => plain(s).replace(/[|\\`<>]/g, (c) => `\\${c}`);
  if (r.version === 1) {
    L.push(tr('| Источник | Данные | Адаптер | Путь | Статус | Подробно |', '| Source | Data | Adapter | Path | Status | Detail |'), '|---|---|---|---|---|---|');
    for (const s of r.sources) L.push(`| ${cell(s.id)} | ${s.kind} | ${s.adapter} | ${cell(s.path)} | ${s.status} | ${cell(s.detail)} |`);
  } else {
    L.push(tr('| Источник | Адаптер | Данные | Папка | Статус | Проверки | Подробно |', '| Source | Adapter | Data | Folder | Status | Checks | Detail |'), '|---|---|---|---|---|---|---|');
    for (const s of r.sources) L.push(`| ${cell(s.id)} | ${s.adapter} | ${s.kind} | ${cell(s.path)} | ${s.status} | ${Object.entries(s.checks ?? {}).map(([k, v]) => `${k} ${v}`).join(', ') || '—'} | ${cell(s.detail)} |`);
  }
  L.push('', tr(`Можно запускать: ${r.signals.ready.join(', ') || '—'}; каркас (данные есть, правила нет): ${r.signals.skeleton.join(', ') || '—'}`, `Ready: ${r.signals.ready.join(', ') || '—'}; skeleton (data there, no rule yet): ${r.signals.skeleton.join(', ') || '—'}`));
  L.push(tr(`Не хватает данных: ${r.signals.blocked.map((b) => `${b.signal} (${b.missing.join(', ')})`).join('; ') || '—'}`, `Data missing: ${r.signals.blocked.map((b) => `${b.signal} (${b.missing.join(', ')})`).join('; ') || '—'}`), END);
  return L.join('\n');
}

/* ── connect.json ─────────────────────────────────────────────────────── */

type Parsed = { version: 1; sources: SourceV1[] } | { version: 2; sources: SourceV2[] };

function readConnect(ws: string): { parsed: Parsed } | { status: 'error' | 'invalid'; errors: OpsIssue[] } {
  let text: string;
  try { text = readFileSync(join(ws, 'connect.json'), 'utf-8'); } catch { return { status: 'error', errors: [issue('E_CONNECT_MISSING', tr('в рабочей папке нет connect.json (формат: contract/connect.schema.json)', 'the workspace has no connect.json (format: contract/connect.schema.json)'))] }; }
  let raw: unknown;
  try { raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { return { status: 'invalid', errors: [issue('E_CONNECT_SCHEMA', tr(`connect.json: не JSON (${e instanceof Error ? e.message : String(e)})`, `connect.json: not JSON (${e instanceof Error ? e.message : String(e)})`))] }; }
  check ??= new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true }).compile(connectSchema);
  if (!check(raw)) {
    // one of v1 / v2: report the errors of the version the file names
    const v = (raw as { version?: unknown } | null)?.version;
    const errs = (check.errors ?? []).filter((e) => e.schemaPath.startsWith(v === 2 ? '#/$defs/v2' : '#/$defs/v1'));
    return { status: 'invalid', errors: (errs.length > 0 ? errs : check.errors ?? []).slice(0, 20).map((e) => issue('E_CONNECT_SCHEMA', `${e.instancePath || '/'}: ${e.message ?? e.keyword}`, e.instancePath || '/')) };
  }
  const r = raw as Parsed;
  const ids = new Set<string>(); const dup = (r.sources as Array<{ id: string }>).find((s) => (ids.has(s.id) ? true : (ids.add(s.id), false)));
  if (dup !== undefined) return { status: 'invalid', errors: [issue('E_CONNECT_SCHEMA', tr(`источник ${dup.id} повторён`, `source ${dup.id} repeated`), '/sources')] };
  const pathErrs: OpsIssue[] = [];
  if (r.version === 1) r.sources.forEach((s, i) => { const e = pathError(ws, s.path); if (e !== null) pathErrs.push(issue('E_CONNECT_PATH', e, `/sources/${i}/path`)); });
  else r.sources.forEach((s, i) => { const e = pathError(ws, outOf(s)); if (e !== null) pathErrs.push(issue('E_CONNECT_PATH', e, `/sources/${i}/out`)); });
  if (pathErrs.length > 0) return { status: 'invalid', errors: pathErrs };
  return { parsed: r };
}

export function opsConnect(ws: string, repeat = false): { doc: OpsDoc<ConnectResult>; sourcesMd?: string } {
  const meta = opsMeta('connect');
  const c = readConnect(ws);
  if (!('parsed' in c)) return { doc: envelope(c.status, meta, c.errors) };
  const p = c.parsed;
  let rows: SourceRow[]; let connected: DataKind[];
  if (p.version === 1) {
    rows = p.sources.map((s) => ({ id: s.id, kind: s.kind, adapter: s.adapter, path: s.path, ...probe(ws, s) }));
    connected = [...new Set(rows.filter((r) => r.status === 'connected').map((r) => r.kind as DataKind))];
  } else {
    rows = p.sources.map((s) => connectV2Source(ws, s, repeat));
    connected = [...new Set(rows.filter((r) => r.status === 'connected').flatMap((r) => r.kind.split('+') as DataKind[]))];
  }
  const ready: SignalCode[] = []; const skeleton: SignalCode[] = []; const blocked: Array<{ signal: SignalCode; missing: DataKind[] }> = [];
  for (const d of DETECTORS) {
    const missing = d.needs.filter((n) => !connected.includes(n));
    if (missing.length > 0) blocked.push({ signal: d.code, missing });
    else (d.implemented ? ready : skeleton).push(d.code);
  }
  const partial = { version: p.version, sources: rows, connected, signals: { ready, skeleton, blocked } };
  const warnings = rows.filter((r) => r.status === 'invalid' || r.status === 'missing').map((r) => warnIssue(r.status === 'invalid' ? 'W_CONNECT_INVALID' : 'W_CONNECT_MISSING', `${plain(r.id)}: ${plain(r.detail)}`, `/sources/${rows.indexOf(r)}`));
  let md = '';
  try { md = readFileSync(join(ws, 'sources.md'), 'utf-8'); } catch { md = ''; }
  const block = sourcesBlock(partial);
  const b = md.indexOf(BEGIN); const e = md.indexOf(END);
  const next = b >= 0 && e > b ? md.slice(0, b) + block + md.slice(e + END.length) : `${md}${md === '' || md.endsWith('\n\n') ? '' : md.endsWith('\n') ? '\n' : '\n\n'}${block}\n`;
  return { doc: envelope('ok', meta, [], warnings, { ...partial, written: 'sources.md' }), sourcesMd: next };
}

/**
 * For `ops signals --ws`: the sources of a workspace, re-checked WITHOUT running adapters; only connected ones give
 * parts. Sources that are not connected, or listed without an adapter, become blind zones.
 */
export function workspaceParts(ws: string): { parts: Part[]; sources: Array<{ id: string; status: SourceStatus; adapter: string }>; blind: BlindZone[] } | { error: OpsIssue } {
  const c = readConnect(ws);
  if (!('parsed' in c)) return { error: c.errors[0]! };
  const p = c.parsed;
  const parts: Part[] = []; const sources: Array<{ id: string; status: SourceStatus; adapter: string }> = []; const blind: BlindZone[] = [];
  const refuse = (id: string, adapter: string, status: SourceStatus, detail: string): void => {
    sources.push({ id, status, adapter });
    blind.push({ kind: 'source', source: id, what: adapter, why: `${status}: ${detail}` });
  };
  if (p.version === 1) {
    for (const s of p.sources) {
      const pr = probe(ws, s);
      if (pr.status !== 'connected' || s.adapter === 'ops_intake') { if (pr.status !== 'connected') refuse(s.id, s.adapter, pr.status, pr.detail); else sources.push({ id: s.id, status: pr.status, adapter: s.adapter }); continue; }
      sources.push({ id: s.id, status: 'connected', adapter: s.adapter });
      const full = join(ws, s.path);
      const files = statSync(full).isDirectory() ? readdirSync(full).filter((f) => f.toLowerCase().endsWith('.json')).sort().map((f) => join(full, f)) : [full];
      for (const f of files) parts.push({ file: `${s.id}/${f.replace(/\\/g, '/').split('/').pop()!}`, text: readFileSync(f, 'utf-8'), group: s.id });
    }
    return { parts, sources, blind };
  }
  for (const s of p.sources) {
    if (s.adapter === 'none') { refuse(s.id, s.adapter, 'unchecked', tr('адаптера нет', 'no adapter')); continue; }
    const v = verifyOut(ws, s);
    if (v.status !== 'connected') { refuse(s.id, s.adapter, v.status, v.detail); continue; }
    sources.push({ id: s.id, status: 'connected', adapter: s.adapter });
    const dir = join(ws, outOf(s));
    parts.push({ file: `${s.id}/schema.json`, text: readFileSync(join(dir, 'schema.json'), 'utf-8'), group: s.id });
    parts.push({ file: `${s.id}/manifest.json`, text: readFileSync(join(dir, 'manifest.json'), 'utf-8'), group: s.id });
  }
  return { parts, sources, blind };
}

function connectText(r: ConnectResult): string {
  const L = r.sources.map((s) => `  ${s.status.padEnd(9)} ${plain(s.id)} (${s.kind}, ${s.adapter}): ${plain(s.detail)}`);
  L.unshift(tr(`Источников: ${r.sources.length}; подключены данные: ${r.connected.join(', ') || '—'}`, `Sources: ${r.sources.length}; data connected: ${r.connected.join(', ') || '—'}`));
  L.push(tr(`Можно запускать: ${r.signals.ready.join(', ') || '—'}`, `Ready to run: ${r.signals.ready.join(', ') || '—'}`));
  L.push(tr(`Записано: ${r.written}`, `Written: ${r.written}`));
  return L.join('\n') + '\n';
}

export function opsConnectMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  if (argv.length === 2 && (argv[1] === '--help' || argv[1] === '-h')) { stdout(CONNECT_USAGE() + '\n'); return 0; }
  const json = argv.includes('--json');
  const repeat = argv.includes('--repeat');
  const rest = argv.slice(1).filter((a) => a !== '--json' && a !== '--repeat');
  const emit = (doc: OpsDoc): number => {
    stdout(json || doc.result === undefined ? JSON.stringify(doc, null, 2) + '\n' : connectText(doc.result as ConnectResult));
    if (doc.errors.some((x) => x.code === 'E_ARGS')) log(CONNECT_USAGE());
    log(`ops: ops connect — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((x) => `${x.code} ${x.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  if (rest.length !== 1 || rest[0]!.startsWith('--')) return emit(envelope('error', opsMeta('connect'), [issue('E_ARGS', tr('нужна ровно одна рабочая папка', 'exactly one workspace is required'))]));
  const ws = rest[0]!;
  try { if (!statSync(ws).isDirectory()) throw new Error('not a dir'); } catch { return emit(envelope('error', opsMeta('connect'), [issue('E_ARGS', tr(`нет рабочей папки ${ws}`, `no workspace ${ws}`))])); }
  const r = opsConnect(ws, repeat);
  if (r.doc.status === 'ok' && r.sourcesMd !== undefined) {
    try { writeAtomic(join(ws, 'sources.md'), r.sourcesMd); } catch (e) { log(tr(`ops: sources.md не записан: ${e instanceof Error ? e.message : String(e)}`, `ops: sources.md not written: ${e instanceof Error ? e.message : String(e)}`)); return 3; }
  }
  return emit(r.doc);
}
